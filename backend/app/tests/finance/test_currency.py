"""Feature 32 slice 1 — currency reference data, exchange rates and the BoE feed.

Rule IDs from feature 32: FX-02 (rate convention, full precision), FX-03
(daily feed, manual override) and FX-11 (ISO 4217 currencies, minor units).
Also covers the base-currency immutability guard and permission denials.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import date
from decimal import Decimal

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session, sessionmaker

from app import worker as worker_module
from app.domains.finance.currency import feed as currency_feed
from app.domains.finance.currency.feed import ExchangeRateFeedService
from app.domains.finance.currency.models import Currency, ExchangeRate
from app.domains.finance.currency.service import (
    CurrencyService,
    ExchangeRateService,
)
from app.domains.finance.ledger.models import JournalEntry
from app.domains.platform.models import AuditEvent, Job
from app.tests.identity.conftest import ADMIN_LOGIN, create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers

PASSWORD = "password-123456"

SAMPLE_CSV = (
    "DATE,XUDLUSS,XUDLERS,XUDLJYS\r\n"
    "01 Dec 2025,1.3252,1.1396,205.5385\r\n"
    "02 Dec 2025,1.3201,1.1374,205.7706\r\n"
)

Fetcher = Callable[[date, date, list[str]], str]

ON_DATE = date(2025, 12, 3)


def _csv_fetcher(payload: str) -> Fetcher:
    def fetch(start: date, end: date, series: list[str]) -> str:
        return payload

    return fetch


def _factory(platform_engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=platform_engine, expire_on_commit=False)


def _currency(session: Session, code: str) -> Currency:
    row = session.get(Currency, code)
    assert row is not None, code
    return row


# ---------------------------------------------------------------------------
# Seed data (FX-11)
# ---------------------------------------------------------------------------


def test_FX_11_currency_seed_complete(currency_session: Session) -> None:
    total = currency_session.execute(select(func.count()).select_from(Currency)).scalar_one()
    assert total == 178

    codes = set(currency_session.execute(select(Currency.code)).scalars())
    for expected in ("GBP", "USD", "EUR", "JPY", "BHD", "XAU"):
        assert expected in codes

    gbp = _currency(currency_session, "GBP")
    assert gbp.name == "Pound Sterling"
    assert gbp.symbol == "£"
    assert gbp.is_active is True

    active = currency_session.execute(
        select(func.count()).select_from(Currency).where(Currency.is_active.is_(True))
    ).scalar_one()
    assert active == 1
    assert _currency(currency_session, "USD").is_active is False


def test_FX_11_minor_units_jpy_zero_bhd_three(currency_session: Session) -> None:
    assert _currency(currency_session, "JPY").minor_units == 0
    assert _currency(currency_session, "BHD").minor_units == 3
    assert _currency(currency_session, "KWD").minor_units == 3
    assert _currency(currency_session, "CLF").minor_units == 4
    assert _currency(currency_session, "XAU").minor_units is None


# ---------------------------------------------------------------------------
# Rate convention and manual entry (FX-02, FX-03)
# ---------------------------------------------------------------------------


def test_FX_02_rate_is_units_of_fc_per_gbp_full_precision(
    currency_admin_client: TestClient, currency_session: Session
) -> None:
    activate = currency_admin_client.post(
        "/api/v1/currencies/EUR/activate", headers=idempotency_headers()
    )
    assert activate.status_code == 200, activate.text

    response = currency_admin_client.post(
        "/api/v1/exchange-rates",
        json={"currency_code": "EUR", "rate_date": "2025-12-01", "rate": "1.139612345678"},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["currency_code"] == "EUR"
    assert body["rate"] == "1.139612345678"
    assert body["source"] == "MANUAL"
    assert body["entered_by"] == ADMIN_LOGIN

    listed = currency_admin_client.get("/api/v1/exchange-rates", params={"currency_code": "EUR"})
    assert listed.status_code == 200, listed.text
    rows = listed.json()["data"]
    assert len(rows) == 1
    assert rows[0]["rate"] == "1.139612345678"
    actions = set(currency_session.execute(select(AuditEvent.action)).scalars())
    assert "finance.exchange_rate_entered" in actions


def test_FX_03_manual_rate_wins_over_feed_for_same_date(currency_session: Session) -> None:
    session = currency_session
    CurrencyService(session).activate(actor="admin", code="EUR")
    session.commit()

    feed = ExchangeRateFeedService(session, fetcher=_csv_fetcher(SAMPLE_CSV))
    first = feed.fetch_daily(on_date=ON_DATE)
    assert first.status == "OK"
    assert first.rows_stored == 6  # USD, EUR, JPY on two dates
    session.commit()

    eur = session.get(ExchangeRate, ("EUR", date(2025, 12, 1)))
    assert eur is not None
    assert eur.source == "FEED"
    assert eur.rate == Decimal("1.1396")

    manual = ExchangeRateService(session).enter_manual(
        actor="admin",
        currency_code="EUR",
        rate_date=date(2025, 12, 1),
        rate=Decimal("1.1500"),
    )
    assert manual.source == "MANUAL"
    assert manual.rate == Decimal("1.1500")
    session.commit()

    later = ExchangeRateFeedService(session, fetcher=_csv_fetcher(SAMPLE_CSV)).fetch_daily(
        on_date=ON_DATE
    )
    assert later.rows_stored == 0
    assert later.rows_skipped == 6
    session.expire_all()
    latest = session.get(ExchangeRate, ("EUR", date(2025, 12, 1)))
    assert latest is not None
    assert latest.source == "MANUAL"
    assert latest.rate == Decimal("1.1500")


def test_FX_03_feed_captures_inactive_currencies(currency_session: Session) -> None:
    """Activation gates use, not capture: only GBP is active after a seed."""

    session = currency_session
    result = ExchangeRateFeedService(session, fetcher=_csv_fetcher(SAMPLE_CSV)).fetch_daily(
        on_date=ON_DATE
    )
    assert result.status == "OK"
    assert result.requested_series == 27
    assert result.rows_stored == 6
    assert result.skipped_currencies == []

    stored = set(
        session.execute(
            select(ExchangeRate.currency_code).where(ExchangeRate.rate_date == date(2025, 12, 1))
        ).scalars()
    )
    assert {"USD", "EUR", "JPY"} <= stored
    assert _currency(session, "USD").is_active is False


def test_FX_03_feed_fetch_is_idempotent(
    app: FastAPI,
    currency_admin_client: TestClient,
    currency_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.domains.finance.currency.feed.fetch_boe_csv", _csv_fetcher(SAMPLE_CSV))
    first = currency_admin_client.post(
        "/api/v1/exchange-rates/fetch", headers=idempotency_headers()
    )
    assert first.status_code == 202, first.text
    first_body = first.json()
    assert first.headers["Location"] == f"/api/v1/jobs/{first_body['job_id']}"

    duplicate = currency_admin_client.post(
        "/api/v1/exchange-rates/fetch", headers=idempotency_headers()
    )
    assert duplicate.status_code == 409, duplicate.text

    run = worker_module.process_once(
        session_factory=_factory(platform_engine),
        publish=lambda _message: None,
        settings=app.state.settings,
    )
    assert run.jobs_processed == 1
    currency_session.expire_all()
    job = currency_session.get(Job, uuid.UUID(first_body["job_id"]))
    assert job is not None
    assert job.status == "SUCCEEDED"
    assert job.result is not None
    assert job.result["status"] == "OK"
    assert job.result["rows_stored"] == 6
    assert job.result["requested_series"] == 27
    total_after_first = currency_session.execute(
        select(func.count()).select_from(ExchangeRate)
    ).scalar_one()
    assert total_after_first == 6

    second = currency_admin_client.post(
        "/api/v1/exchange-rates/fetch", headers=idempotency_headers()
    )
    assert second.status_code == 202, second.text
    run_again = worker_module.process_once(
        session_factory=_factory(platform_engine),
        publish=lambda _message: None,
        settings=app.state.settings,
    )
    assert run_again.jobs_processed == 1
    currency_session.expire_all()
    job_again = currency_session.get(Job, uuid.UUID(second.json()["job_id"]))
    assert job_again is not None
    assert job_again.status == "SUCCEEDED"
    assert job_again.result is not None
    assert job_again.result["rows_stored"] == 0
    assert job_again.result["rows_skipped"] == 6
    total_after_second = currency_session.execute(
        select(func.count()).select_from(ExchangeRate)
    ).scalar_one()
    assert total_after_second == 6


def test_FX_03_feed_degrades_gracefully_offline(
    app: FastAPI,
    currency_admin_client: TestClient,
    currency_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def offline(start: date, end: date, series: list[str]) -> str:
        raise OSError("network is unreachable")

    monkeypatch.setattr("app.domains.finance.currency.feed.fetch_boe_csv", offline)
    warnings: list[str] = []
    monkeypatch.setattr(
        currency_feed.logger,
        "warning",
        lambda message, *args: warnings.append(message % args),
    )
    queued = currency_admin_client.post(
        "/api/v1/exchange-rates/fetch", headers=idempotency_headers()
    )
    assert queued.status_code == 202, queued.text
    job_id = uuid.UUID(queued.json()["job_id"])

    run = worker_module.process_once(
        session_factory=_factory(platform_engine),
        publish=lambda _message: None,
        settings=app.state.settings,
    )
    assert run.jobs_processed == 1

    currency_session.expire_all()
    job = currency_session.get(Job, job_id)
    assert job is not None
    assert job.status == "SUCCEEDED"
    assert job.result is not None
    assert job.result["status"] == "DEGRADED"
    assert "network is unreachable" in job.result["error"]
    assert (
        currency_session.execute(select(func.count()).select_from(ExchangeRate)).scalar_one() == 0
    )
    assert any("exchange_rate_feed_unavailable" in message for message in warnings)


def test_FX_03_manual_rate_rejects_base_and_inactive(
    currency_admin_client: TestClient,
) -> None:
    inactive = currency_admin_client.post(
        "/api/v1/exchange-rates",
        json={"currency_code": "EUR", "rate_date": "2025-12-01", "rate": "1.14"},
        headers=idempotency_headers(),
    )
    assert inactive.status_code == 422, inactive.text

    activate = currency_admin_client.post(
        "/api/v1/currencies/EUR/activate", headers=idempotency_headers()
    )
    assert activate.status_code == 200
    base = currency_admin_client.post(
        "/api/v1/exchange-rates",
        json={"currency_code": "GBP", "rate_date": "2025-12-01", "rate": "1"},
        headers=idempotency_headers(),
    )
    assert base.status_code == 422, base.text
    unknown = currency_admin_client.post(
        "/api/v1/exchange-rates",
        json={"currency_code": "XYZ", "rate_date": "2025-12-01", "rate": "1.14"},
        headers=idempotency_headers(),
    )
    assert unknown.status_code == 404, unknown.text


def test_currency_rate_list_filters_by_currency_and_date_range(
    currency_admin_client: TestClient,
) -> None:
    activate = currency_admin_client.post(
        "/api/v1/currencies/EUR/activate", headers=idempotency_headers()
    )
    assert activate.status_code == 200
    for rate_date, rate in (("2025-12-01", "1.14"), ("2025-12-05", "1.15")):
        created = currency_admin_client.post(
            "/api/v1/exchange-rates",
            json={"currency_code": "EUR", "rate_date": rate_date, "rate": rate},
            headers=idempotency_headers(),
        )
        assert created.status_code == 200, created.text

    response = currency_admin_client.get(
        "/api/v1/exchange-rates",
        params={"currency_code": "EUR", "date_from": "2025-12-02", "date_to": "2025-12-31"},
    )
    assert response.status_code == 200, response.text
    rows = response.json()["data"]
    assert [row["rate_date"] for row in rows] == ["2025-12-05"]
    assert Decimal(rows[0]["rate"]) == Decimal("1.15")


# ---------------------------------------------------------------------------
# Currency activation, base currency, audit, permissions
# ---------------------------------------------------------------------------


def test_currency_activate_deactivate_audited(
    currency_admin_client: TestClient, currency_session: Session
) -> None:
    activated = currency_admin_client.post(
        "/api/v1/currencies/EUR/activate", headers=idempotency_headers()
    )
    assert activated.status_code == 200, activated.text
    assert activated.json()["is_active"] is True
    assert activated.json()["version"] == 2
    assert activated.headers["ETag"] == '"2"'

    deactivated = currency_admin_client.post(
        "/api/v1/currencies/EUR/deactivate", headers=idempotency_headers()
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False
    assert deactivated.json()["version"] == 3

    actions = set(currency_session.execute(select(AuditEvent.action)).scalars())
    assert "finance.currency_activated" in actions
    assert "finance.currency_deactivated" in actions

    base = currency_admin_client.post(
        "/api/v1/currencies/GBP/deactivate", headers=idempotency_headers()
    )
    assert base.status_code == 409, base.text

    no_minor = currency_admin_client.post(
        "/api/v1/currencies/XAU/activate", headers=idempotency_headers()
    )
    assert no_minor.status_code == 422, no_minor.text


def test_currency_base_currency_defaults_to_gbp(currency_admin_client: TestClient) -> None:
    response = currency_admin_client.get("/api/v1/currency-settings")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["base_currency_code"] == "GBP"
    assert body["version"] == 1


def test_base_currency_immutable_once_transactions_exist(
    currency_admin_client: TestClient, currency_session: Session
) -> None:
    activate = currency_admin_client.post(
        "/api/v1/currencies/EUR/activate", headers=idempotency_headers()
    )
    assert activate.status_code == 200

    changed = currency_admin_client.patch(
        "/api/v1/currency-settings",
        json={"base_currency_code": "EUR"},
        headers=idempotency_headers(),
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["base_currency_code"] == "EUR"
    actions = set(currency_session.execute(select(AuditEvent.action)).scalars())
    assert "finance.base_currency_updated" in actions

    currency_session.add(
        JournalEntry(
            id=uuid.uuid4(),
            document_date=date(2026, 1, 2),
            accounting_date=date(2026, 1, 2),
        )
    )
    currency_session.commit()

    blocked = currency_admin_client.patch(
        "/api/v1/currency-settings",
        json={"base_currency_code": "GBP"},
        headers=idempotency_headers(),
    )
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["error"]["code"] == "conflict"

    currency_session.expire_all()
    listed = currency_admin_client.get("/api/v1/currency-settings")
    assert listed.status_code == 200
    assert listed.json()["base_currency_code"] == "EUR"


def test_currency_permission_denied_without_scope(
    currency_client: TestClient, currency_session: Session, platform_engine: Engine
) -> None:
    suffix = uuid.uuid4().hex[:8]
    nobody = create_user(currency_session, login=f"nobody-{suffix}", password=PASSWORD)
    sign_in(currency_client, platform_engine, nobody.login, PASSWORD)

    denied = currency_client.get("/api/v1/currencies")
    assert denied.status_code == 403, denied.text
    assert denied.json()["error"]["details"]["required_scope"] == "accounting:currency:view"

    denied_write = currency_client.post(
        "/api/v1/currencies/EUR/activate", headers=idempotency_headers()
    )
    assert denied_write.status_code == 403, denied_write.text
    assert denied_write.json()["error"]["details"]["required_scope"] == "accounting:currency:edit"
    assert currency_client.post("/api/v1/auth/sign-out").status_code == 204

    viewer = create_user(
        currency_session,
        login=f"viewer-{suffix}",
        password=PASSWORD,
        permission_codes=["accounting:currency:view"],
    )
    sign_in(currency_client, platform_engine, viewer.login, PASSWORD)

    assert currency_client.get("/api/v1/currencies").status_code == 200
    assert currency_client.get("/api/v1/currency-settings").status_code == 200
    assert currency_client.get("/api/v1/exchange-rates").status_code == 200

    denied_edit = currency_client.post(
        "/api/v1/currencies/EUR/activate", headers=idempotency_headers()
    )
    assert denied_edit.status_code == 403, denied_edit.text
    denied_rate = currency_client.post(
        "/api/v1/exchange-rates",
        json={"currency_code": "EUR", "rate_date": "2025-12-01", "rate": "1.14"},
        headers=idempotency_headers(),
    )
    assert denied_rate.status_code == 403, denied_rate.text
    denied_patch = currency_client.patch(
        "/api/v1/currency-settings",
        json={"base_currency_code": "EUR"},
        headers=idempotency_headers(),
    )
    assert denied_patch.status_code == 403, denied_patch.text
