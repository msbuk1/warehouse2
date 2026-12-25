"""Bank of England daily spot-rate feed (feature 32 slice 1, FX-03).

The fetch captures every mapped series regardless of activation: activation
gates use, not capture, so a currency activated later already has rate history
for period-end revaluation. Rates are units of foreign currency per £1.
"""

from __future__ import annotations

import csv
import io
import logging
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.core.errors import ConflictError
from app.domains.finance.currency.iso4217 import BOE_SERIES_BY_CURRENCY
from app.domains.finance.currency.models import CompanyCurrencySetting, Currency, ExchangeRate
from app.domains.platform.audit import AuditService
from app.domains.platform.jobs import JobService
from app.domains.platform.models import Job

logger = logging.getLogger(__name__)

EXCHANGE_RATES_FETCH_JOB_TYPE = "exchange_rates.fetch"

BOE_URL = "https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp"
BOE_TIMEOUT_SECONDS = 10.0
FEED_WINDOW_DAYS = 7
BOE_USER_AGENT = "warehouse2/1.0 (+https://github.com/msbuk1/warehouse2)"

SERIES_TO_CURRENCY: dict[str, str] = {
    series: currency for currency, series in BOE_SERIES_BY_CURRENCY.items()
}

Fetcher = Callable[[date, date, list[str]], str]


def fetch_boe_csv(start: date, end: date, series: list[str]) -> str:
    """Fetch the Bank of England IADB CSV for a date window and series list."""

    query = urllib.parse.urlencode(
        {
            "csv.x": "yes",
            "Datefrom": start.strftime("%d/%b/%Y"),
            "Dateto": end.strftime("%d/%b/%Y"),
            "SeriesCodes": ",".join(series),
            "CSVF": "TN",
            "UsingCodes": "Y",
            "VPD": "Y",
            "VFD": "N",
        },
        safe=",",
    )
    request = urllib.request.Request(f"{BOE_URL}?{query}", headers={"User-Agent": BOE_USER_AGENT})
    with urllib.request.urlopen(request, timeout=BOE_TIMEOUT_SECONDS) as response:
        body: bytes = response.read()
    return body.decode("utf-8", errors="replace")


def parse_boe_csv(
    payload: str, series_to_currency: dict[str, str] | None = None
) -> list[tuple[str, date, Decimal]]:
    """Parse a BoE IADB CSV into ``(currency_code, rate_date, rate)`` rows."""

    mapping = SERIES_TO_CURRENCY if series_to_currency is None else series_to_currency
    reader = csv.DictReader(io.StringIO(payload))
    if reader.fieldnames is None:
        raise ValueError("The Bank of England response has no CSV header.")
    fieldnames = [name.strip() for name in reader.fieldnames]
    if "DATE" not in fieldnames:
        raise ValueError("The Bank of England response has no DATE column.")
    rows: list[tuple[str, date, Decimal]] = []
    for raw_row in reader:
        row = {(key or "").strip(): (value or "").strip() for key, value in raw_row.items()}
        raw_date = row.get("DATE", "")
        if not raw_date:
            continue
        try:
            rate_date = datetime.strptime(raw_date, "%d %b %Y").date()
        except ValueError:
            continue
        for column in fieldnames:
            if column == "DATE":
                continue
            currency_code = mapping.get(column)
            if currency_code is None:
                continue
            raw_value = row.get(column, "")
            if not raw_value:
                continue
            try:
                value = Decimal(raw_value)
            except InvalidOperation:
                continue
            if value.is_finite() and value > 0:
                rows.append((currency_code, rate_date, value))
    return rows


@dataclass(frozen=True)
class FeedResult:
    """Outcome of one feed run, stored in the job result."""

    status: str
    requested_series: int
    rows_parsed: int
    rows_stored: int
    rows_skipped: int
    window_from: date
    window_to: date
    skipped_currencies: list[str]
    error: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "requested_series": self.requested_series,
            "rows_parsed": self.rows_parsed,
            "rows_stored": self.rows_stored,
            "rows_skipped": self.rows_skipped,
            "window": {"from": self.window_from.isoformat(), "to": self.window_to.isoformat()},
            "skipped_currencies": self.skipped_currencies,
            **({"error": self.error} if self.error is not None else {}),
        }


class ExchangeRateFeedService:
    """Fetch, parse and store the Bank of England daily spot rates."""

    def __init__(self, session: Session, *, fetcher: Fetcher | None = None) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._fetcher: Fetcher = fetcher if fetcher is not None else fetch_boe_csv

    def queue_fetch(self, *, actor: str, request_id_value: str | None = None) -> Job:
        """Queue one fetch job (409 while a fetch job is QUEUED/RUNNING)."""

        existing = self._session.execute(
            select(Job)
            .where(
                Job.job_type == EXCHANGE_RATES_FETCH_JOB_TYPE,
                Job.status.in_(("QUEUED", "RUNNING")),
            )
            .order_by(Job.created_at, Job.id)
            .limit(1)
        ).scalar_one_or_none()
        if existing is not None:
            raise ConflictError(
                "An exchange-rate fetch job is already in progress.",
                details={"job_id": str(existing.id), "status": existing.status},
            )
        job = JobService(self._session).create(
            job_type=EXCHANGE_RATES_FETCH_JOB_TYPE, requested_by=actor
        )
        self._audit.record(
            actor=actor,
            action="finance.exchange_rate_fetch_queued",
            entity_type="job",
            entity_id=str(job.id),
            after={"job_id": str(job.id), "job_type": job.job_type},
            request_id=request_id_value,
        )
        self._session.flush()
        return job

    def fetch_daily(self, *, on_date: date | None = None) -> FeedResult:
        """Fetch the trailing window ending ``on_date`` (default today) and store it."""

        target = on_date if on_date is not None else datetime.now(UTC).date()
        window_from = target - timedelta(days=FEED_WINDOW_DAYS)
        series = [BOE_SERIES_BY_CURRENCY[code] for code in sorted(BOE_SERIES_BY_CURRENCY)]
        requested = len(series)
        skipped = self._skipped_currencies()
        try:
            payload = self._fetcher(window_from, target, series)
            rows = parse_boe_csv(payload)
        except Exception as exc:
            logger.warning("exchange_rate_feed_unavailable error=%s", exc)
            return FeedResult(
                status="DEGRADED",
                requested_series=requested,
                rows_parsed=0,
                rows_stored=0,
                rows_skipped=0,
                window_from=window_from,
                window_to=target,
                skipped_currencies=skipped,
                error=str(exc),
            )
        stored = 0
        for currency_code, rate_date, rate in rows:
            statement = (
                pg_insert(ExchangeRate)
                .values(
                    currency_code=currency_code,
                    rate_date=rate_date,
                    rate=rate,
                    source="FEED",
                    entered_by="system",
                )
                .on_conflict_do_nothing(index_elements=["currency_code", "rate_date"])
                .returning(ExchangeRate.currency_code)
            )
            stored += len(self._session.execute(statement).scalars().all())
        self._session.flush()
        return FeedResult(
            status="OK",
            requested_series=requested,
            rows_parsed=len(rows),
            rows_stored=stored,
            rows_skipped=len(rows) - stored,
            window_from=window_from,
            window_to=target,
            skipped_currencies=skipped,
        )

    def _skipped_currencies(self) -> list[str]:
        """Activated currencies with no BoE series (base currency excluded)."""

        setting = self._session.get(CompanyCurrencySetting, 1)
        base = setting.base_currency_code if setting is not None else "GBP"
        codes = (
            self._session.execute(
                select(Currency.code).where(Currency.is_active.is_(True)).order_by(Currency.code)
            )
            .scalars()
            .all()
        )
        return [code for code in codes if code not in BOE_SERIES_BY_CURRENCY and code != base]
