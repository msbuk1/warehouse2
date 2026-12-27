"""Use cases for currency reference data, exchange rates and the base setting.

Feature 32 slice 1 (ADR-0048): routes call these services; nothing else writes
the currency tables. The services own the validations, the audit record and
the base-currency guard, and they flush without committing so the route can
complete the idempotency record in the same transaction.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.finance.currency.iso4217 import ISO_4217_CURRENCIES
from app.domains.finance.currency.models import (
    CompanyCurrencySetting,
    Currency,
    ExchangeRate,
)
from app.domains.finance.ledger.models import JournalEntry
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort
from app.domains.platform.money import RATE_SCALE

_CURRENCY_SORT_COLUMNS: dict[str, Any] = {
    "code": Currency.code,
    "name": Currency.name,
    "symbol": Currency.symbol,
    "minor_units": Currency.minor_units,
    "created_at": Currency.created_at,
}
_CURRENCY_FILTER_FIELDS = frozenset({"code", "name", "is_active", "minor_units"})

_RATE_SORT_COLUMNS: dict[str, Any] = {
    "currency_code": ExchangeRate.currency_code,
    "rate_date": ExchangeRate.rate_date,
    "rate": ExchangeRate.rate,
    "source": ExchangeRate.source,
    "entered_at": ExchangeRate.entered_at,
}
_RATE_FILTER_FIELDS = frozenset({"currency_code", "source", "entered_by", "rate_date"})

_RATE_SOURCES = frozenset({"FEED", "MANUAL"})


def seed_currency_defaults(session: Session) -> None:
    """Insert the ISO 4217 currencies and the base-currency row if absent.

    Mirrors migration 20261225_0052 after the test truncate (the
    ``seed_ledger_defaults`` pattern). GBP is the only active currency.
    """

    existing = session.execute(select(func.count()).select_from(Currency)).scalar_one()
    if existing == 0:
        for code, name, symbol, minor_units in ISO_4217_CURRENCIES:
            session.add(
                Currency(
                    code=code,
                    name=name,
                    symbol=symbol,
                    minor_units=minor_units,
                    is_active=code == "GBP",
                    created_by="system",
                    updated_by="system",
                )
            )
    if session.get(CompanyCurrencySetting, 1) is None:
        session.add(
            CompanyCurrencySetting(
                id=1,
                base_currency_code="GBP",
                created_by="system",
                updated_by="system",
            )
        )
    session.flush()


def _normalise_code(value: str, *, field: str = "currency_code") -> str:
    code = value.strip().upper()
    if len(code) != 3 or not code.isascii() or not code.isalpha():
        raise UnprocessableError(
            f"{field} must be a three-letter ISO 4217 code.",
            details={"field": field},
        )
    return code


def _currency_snapshot(currency: Currency) -> dict[str, object]:
    return {
        "code": currency.code,
        "name": currency.name,
        "symbol": currency.symbol,
        "minor_units": currency.minor_units,
        "is_active": currency.is_active,
        "version": currency.version,
    }


def _rate_snapshot(rate: ExchangeRate) -> dict[str, object]:
    return {
        "currency_code": rate.currency_code,
        "rate_date": rate.rate_date.isoformat(),
        "rate": str(rate.rate),
        "source": rate.source,
        "entered_by": rate.entered_by,
    }


def _validate_rate(rate: Decimal) -> None:
    if not rate.is_finite() or rate <= 0:
        raise UnprocessableError("rate must be greater than zero.", details={"field": "rate"})
    exponent = rate.as_tuple().exponent
    if not isinstance(exponent, int) or -exponent > RATE_SCALE:
        raise UnprocessableError(
            f"rate may have at most {RATE_SCALE} decimal places.",
            details={"field": "rate"},
        )


class CurrencyService:
    """Currency reference data: read, activate and deactivate (FX-11)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, code: str) -> Currency:
        currency = self._session.get(Currency, _normalise_code(code, field="code"))
        if currency is None:
            raise NotFoundError("Currency not found.", details={"code": code})
        return currency

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[Currency], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(Currency.code.ilike(pattern), Currency.name.ilike(pattern)))
        if is_active is not None:
            filters.append(Currency.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _CURRENCY_FILTER_FIELDS):
            if field == "code":
                filters.append(Currency.code == _normalise_code(value, field="code"))
            elif field == "name":
                filters.append(Currency.name == value)
            elif field == "is_active":
                filters.append(Currency.is_active.is_(parse_bool(value, field="is_active")))
            elif field == "minor_units":
                try:
                    filters.append(Currency.minor_units == int(value))
                except ValueError as exc:
                    raise UnprocessableError("minor_units must be an integer.") from exc
        total = self._session.execute(
            select(func.count()).select_from(Currency).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _CURRENCY_SORT_COLUMNS, default=[Currency.code.asc()])
        currencies = (
            self._session.execute(
                select(Currency).where(*filters).order_by(*ordering).offset(offset).limit(limit)
            )
            .scalars()
            .all()
        )
        return list(currencies), int(total)

    def activate(self, *, actor: str, code: str, request_id: str | None = None) -> Currency:
        currency = self.get(code)
        if currency.is_active:
            return currency
        if currency.minor_units is None:
            raise UnprocessableError(
                "A currency without a minor unit cannot be activated.",
                details={"code": currency.code},
            )
        before = _currency_snapshot(currency)
        currency.is_active = True
        currency.version += 1
        currency.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.currency_activated",
            entity_type="currency",
            entity_id=currency.code,
            before=before,
            after=_currency_snapshot(currency),
            request_id=request_id,
        )
        self._session.flush()
        return currency

    def deactivate(self, *, actor: str, code: str, request_id: str | None = None) -> Currency:
        currency = self.get(code)
        setting = self._session.get(CompanyCurrencySetting, 1)
        if setting is not None and setting.base_currency_code == currency.code:
            raise ConflictError(
                "The base currency cannot be deactivated.",
                details={"code": currency.code},
            )
        if not currency.is_active:
            return currency
        before = _currency_snapshot(currency)
        currency.is_active = False
        currency.version += 1
        currency.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.currency_deactivated",
            entity_type="currency",
            entity_id=currency.code,
            before=before,
            after=_currency_snapshot(currency),
            request_id=request_id,
        )
        self._session.flush()
        return currency


class ExchangeRateService:
    """Manual exchange-rate entry and rate listing (FX-02, FX-03)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def list(
        self,
        *,
        offset: int,
        limit: int,
        currency_code: str | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[ExchangeRate], int]:
        if date_from is not None and date_to is not None and date_from > date_to:
            raise UnprocessableError("date_from must be on or before date_to.")
        filters: list[Any] = []
        if currency_code:
            filters.append(ExchangeRate.currency_code == _normalise_code(currency_code))
        if date_from is not None:
            filters.append(ExchangeRate.rate_date >= date_from)
        if date_to is not None:
            filters.append(ExchangeRate.rate_date <= date_to)
        for field, value in parse_filter_terms(filter, _RATE_FILTER_FIELDS):
            if field == "currency_code":
                filters.append(ExchangeRate.currency_code == _normalise_code(value))
            elif field == "source":
                source = value.strip().upper()
                if source not in _RATE_SOURCES:
                    raise UnprocessableError(
                        "source must be FEED or MANUAL.", details={"field": "source"}
                    )
                filters.append(ExchangeRate.source == source)
            elif field == "entered_by":
                filters.append(ExchangeRate.entered_by == value)
            elif field == "rate_date":
                try:
                    filters.append(ExchangeRate.rate_date == date.fromisoformat(value))
                except ValueError as exc:
                    raise UnprocessableError(
                        "rate_date must be an ISO date.", details={"field": "rate_date"}
                    ) from exc
        total = self._session.execute(
            select(func.count()).select_from(ExchangeRate).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _RATE_SORT_COLUMNS,
            default=[ExchangeRate.rate_date.desc(), ExchangeRate.currency_code.asc()],
        )
        rates = (
            self._session.execute(
                select(ExchangeRate).where(*filters).order_by(*ordering).offset(offset).limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rates), int(total)

    def enter_manual(
        self,
        *,
        actor: str,
        currency_code: str,
        rate_date: date,
        rate: Decimal,
        request_id: str | None = None,
    ) -> ExchangeRate:
        """Upsert a manual rate; manual entry always wins over the feed for the date."""

        code = _normalise_code(currency_code)
        currency = self._session.get(Currency, code)
        if currency is None:
            raise NotFoundError("Currency not found.", details={"currency_code": code})
        setting = self._session.get(CompanyCurrencySetting, 1)
        base = setting.base_currency_code if setting is not None else "GBP"
        if code == base:
            raise UnprocessableError(
                "The base currency has no exchange rate.",
                details={"currency_code": code},
            )
        if not currency.is_active:
            raise UnprocessableError("Currency is not active.", details={"currency_code": code})
        _validate_rate(rate)
        existing = self._session.get(ExchangeRate, (code, rate_date))
        before = _rate_snapshot(existing) if existing is not None else None
        now = datetime.now(UTC)
        if existing is None:
            existing = ExchangeRate(
                currency_code=code,
                rate_date=rate_date,
                rate=rate,
                source="MANUAL",
                entered_by=actor,
                entered_at=now,
            )
            self._session.add(existing)
        else:
            existing.rate = rate
            existing.source = "MANUAL"
            existing.entered_by = actor
            existing.entered_at = now
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="finance.exchange_rate_entered",
            entity_type="exchange_rate",
            entity_id=f"{code}:{rate_date.isoformat()}",
            before=before,
            after=_rate_snapshot(existing),
            request_id=request_id,
        )
        return existing


def transactions_exist(session: Session) -> bool:
    """Return True when any journal entry exists (base-currency change guard).

    Slice 1 reads only the ledger's own posting rows. Later slices widen this
    helper, not the call site.
    """

    return session.execute(select(JournalEntry.id).limit(1)).first() is not None


class CurrencySettingService:
    """Company base-currency setting, default GBP (feature 32 requirement 4)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self) -> CompanyCurrencySetting:
        row = self._session.get(CompanyCurrencySetting, 1)
        if row is None:
            row = CompanyCurrencySetting(
                id=1,
                base_currency_code="GBP",
                created_by="system",
                updated_by="system",
            )
            self._session.add(row)
            self._session.flush()
        return row

    def update_base_currency(
        self,
        *,
        actor: str,
        base_currency_code: str,
        request_id: str | None = None,
    ) -> CompanyCurrencySetting:
        row = self.get()
        code = _normalise_code(base_currency_code)
        currency = self._session.get(Currency, code)
        if currency is None:
            raise NotFoundError("Currency not found.", details={"currency_code": code})
        if not currency.is_active:
            raise UnprocessableError("Currency is not active.", details={"currency_code": code})
        if code == row.base_currency_code:
            return row
        if transactions_exist(self._session):
            raise ConflictError(
                "The base currency cannot be changed once transactions exist.",
                details={"base_currency_code": row.base_currency_code},
            )
        before = {"base_currency_code": row.base_currency_code, "version": row.version}
        row.base_currency_code = code
        row.version += 1
        row.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.base_currency_updated",
            entity_type="company_currency_setting",
            entity_id="1",
            before=before,
            after={"base_currency_code": row.base_currency_code, "version": row.version},
            request_id=request_id,
        )
        self._session.flush()
        return row
