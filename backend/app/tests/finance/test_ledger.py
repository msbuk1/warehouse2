"""Ledger core tests (R2R-01..09, R2R-38, R2R-40, R2R-45, R2R-50..59, R2R-65, feature 06).

R2R-51/R2R-52/R2R-54 are asserted at ``FiscalCalendarService`` level: the
sales/purchase invoice aggregates do not exist yet (features 11/17), so the
cutoff resolution those aggregates will consume is tested directly with
explicit ``today`` values. R2R-45's "closing requires all journals posted"
is interpreted under the post-at-entry model (there is no draft journal
state to flushout): period close is blocked before the AP cutoff and out of
order, which the R2R-45/R2R-53 tests assert.
"""

from __future__ import annotations

import os
import uuid
from datetime import date, timedelta
from decimal import Decimal
from itertools import pairwise
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.finance.dimensions.models import Dimension, DimensionValue, JournalLineDimension
from app.domains.finance.dimensions.services import DimensionRegistry
from app.domains.finance.ledger.models import (
    Account,
    AccountingPeriod,
    FiscalYear,
    JournalEntry,
)
from app.domains.finance.ledger.service import (
    CHART_SEED,
    SYSTEM_ACCOUNTS,
    AccountService,
    FiscalCalendarService,
    JournalPostingService,
    VatRateService,
)
from app.domains.identity.models import Permission, Role, RolePermission
from app.domains.identity.policy import PERMISSION_CATALOGUE_VERSION
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers

LEDGER_SCOPES = {
    "accounting:account:view",
    "accounting:account:edit",
    "accounting:journal:view",
    "accounting:journal:create",
    "accounting:journal:post",
    "accounting:journal:reverse",
    "accounting:period:close",
    "accounting:period:reopen",
    "accounting:settings:view",
    "accounting:settings:edit",
    "accounting:fiscalyear:close",
    "accounting:vat:view",
    "accounting:vat:edit",
}


def _account(session: Session, code: str) -> Account:
    account = AccountService(session).get_by_code(code)
    assert account is not None, code
    return account


def _manual_account(session: Session, code: str) -> Account:
    """Non-system mirror of a seeded account for manual-journal tests.

    R2R-86 rejects manual lines to system accounts, so journal-posting
    fixtures use a ``<code>T`` mirror with the same type created through the
    account service; system-account behaviour itself is asserted separately.
    """

    source = _account(session, code)
    if not source.is_system:
        return source
    mirror = AccountService(session).get_by_code(f"{code}T")
    if mirror is not None:
        return mirror
    return AccountService(session).create(
        actor="test", code=f"{code}T", name=source.name, account_type=source.account_type
    )


def _line(
    session: Session, code: str, debit: str = "0", credit: str = "0", description: str | None = None
) -> dict[str, object]:
    return {
        "account_id": _manual_account(session, code).id,
        "debit": Decimal(debit),
        "credit": Decimal(credit),
        "description": description,
    }


def _generate(
    session: Session, *, start_month: int | None = 4, today: date = date(2026, 4, 15)
) -> FiscalYear:
    year = FiscalCalendarService(session).generate_fiscal_year(
        start_month, actor="admin", today=today
    )
    session.commit()
    return year


def _generate_for_today(session: Session) -> FiscalYear:
    today = date.today()
    return _generate(session, start_month=today.month, today=today)


def _period(session: Session, fiscal_year_id: uuid.UUID, number: int) -> AccountingPeriod:
    period = session.execute(
        select(AccountingPeriod).where(
            AccountingPeriod.fiscal_year_id == fiscal_year_id,
            AccountingPeriod.period_number == number,
        )
    ).scalar_one()
    return period


def _close_period_on(session: Session, period: AccountingPeriod, today: date) -> None:
    FiscalCalendarService(session).close_period(actor="admin", period_id=period.id, today=today)
    session.commit()


def _close_all_periods(session: Session, fiscal_year: FiscalYear) -> None:
    for number in range(1, 13):
        period = _period(session, fiscal_year.id, number)
        _close_period_on(session, period, period.ap_cutoff_date + timedelta(days=1))


def _post(
    session: Session,
    lines: list[dict[str, object]],
    *,
    document_date: date = date(2026, 4, 10),
    today: date = date(2026, 4, 10),
    source: object = None,
) -> JournalEntry:
    entry = JournalPostingService(session).post(
        "admin", lines, document_date, "Test journal", today=today, source=source
    )
    session.commit()
    return entry


def _simple_lines(
    session: Session, debit_code: str, credit_code: str, amount: str
) -> list[dict[str, object]]:
    return [
        _line(session, debit_code, debit=amount),
        _line(session, credit_code, credit=amount),
    ]


def _all_accounts(client: TestClient) -> list[dict[str, Any]]:
    """Every account row, paging past the first 100 (issue 112 seeds 105)."""

    rows: list[dict[str, Any]] = []
    page = 1
    while True:
        response = client.get("/api/v1/accounts", params={"page_size": 100, "page": page})
        assert response.status_code == 200, response.text
        rows.extend(response.json()["data"])
        if len(rows) >= response.json()["pagination"]["total"]:
            return rows
        page += 1


def _api_account_id(client: TestClient, code: str) -> str:
    for row in _all_accounts(client):
        if row["code"] == code:
            return str(row["id"])
    raise AssertionError(f"account {code} not listed")


def _api_manual_account_id(client: TestClient, code: str) -> str:
    """API mirror of :func:`_manual_account` for journal payloads (R2R-86)."""

    rows = {row["code"]: row for row in _all_accounts(client)}
    if f"{code}T" in rows:
        return str(rows[f"{code}T"]["id"])
    source = rows[code]
    if not source["is_system"]:
        return str(source["id"])
    created = client.post(
        "/api/v1/accounts",
        json={"code": f"{code}T", "name": source["name"], "account_type": source["account_type"]},
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    return str(created.json()["id"])


def _api_journal(
    client: TestClient,
    *,
    debit_code: str,
    credit_code: str,
    amount: str = "100.00",
    credit_amount: str | None = None,
) -> dict[str, Any]:
    return {
        "document_date": date.today().isoformat(),
        "description": "API journal",
        "lines": [
            {
                "account_id": _api_manual_account_id(client, debit_code),
                "debit": amount,
                "credit": "0",
                "description": None,
            },
            {
                "account_id": _api_manual_account_id(client, credit_code),
                "debit": "0",
                "credit": credit_amount or amount,
                "description": None,
            },
        ],
    }


def _close_year_with_activity(session: Session) -> tuple[FiscalYear, JournalEntry | None]:
    """Post Sales 1000 / COGS 600 in Apr 2026, close all periods and the year."""

    fiscal_year = _generate(session)
    _post(session, _simple_lines(session, "1100", "4100", "1000"))
    _post(session, _simple_lines(session, "5100", "1100", "600"))
    _close_all_periods(session, fiscal_year)
    FiscalCalendarService(session).close_fiscal_year("admin", fiscal_year.id)
    session.commit()
    session.expire_all()
    fiscal_year = FiscalCalendarService(session).get_fiscal_year(fiscal_year.id)
    closing = FiscalCalendarService(session).get_closing_journal(fiscal_year.id)
    return fiscal_year, closing


def _role_permissions(session: Session, role_code: str) -> set[str]:
    role_id = session.execute(select(Role.id).where(Role.code == role_code)).scalar_one()
    return set(
        session.execute(
            select(RolePermission.permission_code).where(RolePermission.role_id == role_id)
        )
        .scalars()
        .all()
    )


# ---------------------------------------------------------------------------
# Journals: balance, line shape, immutability, source idempotency, periods
# ---------------------------------------------------------------------------


def test_R2R_04_journal_must_balance(admin_client: TestClient, ledger_session: Session) -> None:
    _generate_for_today(ledger_session)
    unbalanced = admin_client.post(
        "/api/v1/journals",
        json=_api_journal(
            admin_client, debit_code="1100", credit_code="4100", credit_amount="90.00"
        ),
        headers=idempotency_headers(),
    )
    assert unbalanced.status_code == 422, unbalanced.text

    one_line = _api_journal(admin_client, debit_code="1100", credit_code="4100")
    one_line["lines"] = one_line["lines"][:1]
    too_few = admin_client.post("/api/v1/journals", json=one_line, headers=idempotency_headers())
    assert too_few.status_code == 422, too_few.text
    listed = admin_client.get("/api/v1/journals")
    assert listed.json()["pagination"]["total"] == 0


def test_R2R_05_zero_or_two_sided_line_is_rejected(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate_for_today(ledger_session)
    two_sided = _api_journal(admin_client, debit_code="1100", credit_code="4100")
    two_sided["lines"][0]["debit"] = "100.00"
    two_sided["lines"][0]["credit"] = "100.00"
    response = admin_client.post("/api/v1/journals", json=two_sided, headers=idempotency_headers())
    assert response.status_code == 422, response.text

    zero_line = _api_journal(admin_client, debit_code="1100", credit_code="4100")
    zero_line["lines"].append(
        {
            "account_id": _api_manual_account_id(admin_client, "5100"),
            "debit": "0",
            "credit": "0",
            "description": None,
        }
    )
    response = admin_client.post("/api/v1/journals", json=zero_line, headers=idempotency_headers())
    assert response.status_code == 422, response.text

    # Amounts beyond 2 decimal places are rejected at the boundary and in
    # the service (journal line amounts carry scale <= 2).
    scaled = _api_journal(admin_client, debit_code="1100", credit_code="4100")
    scaled["lines"][0]["debit"] = "10.005"
    scaled["lines"][1]["credit"] = "10.005"
    response = admin_client.post("/api/v1/journals", json=scaled, headers=idempotency_headers())
    assert response.status_code == 422, response.text


def test_R2R_06_posted_journal_is_immutable_and_reversal_is_linked(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate_for_today(ledger_session)
    created = admin_client.post(
        "/api/v1/journals",
        json=_api_journal(admin_client, debit_code="1100", credit_code="4100"),
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    journal = created.json()
    assert journal["status"] == "POSTED"
    assert journal["journal_number"] is not None and journal["journal_number"].startswith("JNL-")
    assert Decimal(journal["total_debit"]) == Decimal("100.00")

    patched = admin_client.patch(
        f"/api/v1/journals/{journal['id']}",
        json={"description": "edited"},
        headers=idempotency_headers(),
    )
    assert patched.status_code == 405

    reversed_response = admin_client.post(
        f"/api/v1/journals/{journal['id']}/reverse",
        json={"description": "Posted in error"},
        headers=idempotency_headers(),
    )
    assert reversed_response.status_code == 200, reversed_response.text
    reversal = reversed_response.json()
    assert reversal["reverses_id"] == journal["id"]
    assert reversal["status"] == "POSTED"
    # Mirrored lines: the revenue account is now debited, cash credited.
    by_code = {line["account_code"]: line for line in reversal["lines"]}
    assert Decimal(by_code["4100T"]["debit"]) == Decimal("100.00")
    assert Decimal(by_code["1100T"]["credit"]) == Decimal("100.00")

    original = admin_client.get(f"/api/v1/journals/{journal['id']}")
    assert original.status_code == 200
    assert original.json()["status"] == "REVERSED"
    assert original.json()["reversed_by_id"] == reversal["id"]

    again = admin_client.post(
        f"/api/v1/journals/{journal['id']}/reverse",
        json={},
        headers=idempotency_headers(),
    )
    assert again.status_code == 422, again.text


def test_R2R_07_same_source_event_does_not_duplicate_journal(ledger_session: Session) -> None:
    _generate(ledger_session)
    lines = _simple_lines(ledger_session, "1100", "4100", "250.00")
    first = _post(ledger_session, lines, source=("SALES_INVOICE", "INV-7001"))
    second = _post(ledger_session, lines, source=("SALES_INVOICE", "INV-7001"))
    assert second.id == first.id
    count = ledger_session.execute(
        select(func.count()).select_from(JournalEntry).where(JournalEntry.source_id == "INV-7001")
    ).scalar_one()
    assert count == 1


def test_R2R_08_posting_to_closed_period_is_rejected(ledger_session: Session) -> None:
    fiscal_year = _generate(ledger_session)
    _post(ledger_session, _simple_lines(ledger_session, "1100", "4100", "10.00"))
    period1 = _period(ledger_session, fiscal_year.id, 1)
    _close_period_on(ledger_session, period1, date(2026, 5, 6))
    with pytest.raises(UnprocessableError):
        _post(
            ledger_session,
            _simple_lines(ledger_session, "1100", "4100", "10.00"),
            document_date=date(2026, 4, 15),
            today=date(2026, 5, 6),
        )
    ledger_session.rollback()


# ---------------------------------------------------------------------------
# VAT setup
# ---------------------------------------------------------------------------


def test_R2R_38_vat_rate_is_effective_dated(
    admin_client: TestClient, ledger_session: Session
) -> None:
    service = VatRateService(ledger_session)
    standard = service.get_by_code("STANDARD")
    assert standard is not None
    assert standard.category == "standard"
    service.create_rate(
        actor="admin",
        vat_code_id=standard.id,
        rate_pct="20",
        valid_from=date(2026, 1, 1),
        valid_to=date(2026, 3, 31),
    )
    service.create_rate(
        actor="admin",
        vat_code_id=standard.id,
        rate_pct="17.5",
        valid_from=date(2026, 4, 1),
    )
    ledger_session.commit()
    assert service.rate_on(standard.id, date(2026, 2, 15)) == Decimal("20.0000")
    assert service.rate_on(standard, date(2026, 5, 15)) == Decimal("17.5000")
    assert service.rate_on("STANDARD", date(2025, 12, 31)) is None

    created = admin_client.post(
        f"/api/v1/vat-codes/{standard.id}/rates",
        json={"rate_pct": "5", "valid_from": "2027-01-01", "valid_to": None},
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    assert Decimal(created.json()["rate_pct"]) == Decimal("5")
    listed = admin_client.get("/api/v1/vat-codes")
    assert listed.status_code == 200, listed.text
    standard_row = next(row for row in listed.json()["data"] if row["code"] == "STANDARD")
    assert len(standard_row["rates"]) == 3


# ---------------------------------------------------------------------------
# Fiscal calendar and cutoffs
# ---------------------------------------------------------------------------


def test_R2R_45_closing_requires_all_journals_posted(ledger_session: Session) -> None:
    # Interpretation (see module docstring): journals post at entry, so there
    # is no draft state to flush; closing is blocked until the AP cutoff has
    # passed and earlier periods are closed.
    fiscal_year = _generate(ledger_session)
    period1 = _period(ledger_session, fiscal_year.id, 1)
    with pytest.raises(UnprocessableError):
        _close_period_on(ledger_session, period1, date(2026, 4, 30))
    ledger_session.rollback()
    period2 = _period(ledger_session, fiscal_year.id, 2)
    with pytest.raises(UnprocessableError):
        _close_period_on(ledger_session, period2, date(2026, 6, 6))
    ledger_session.rollback()


def test_R2R_45_periods_close_in_order(admin_client: TestClient, ledger_session: Session) -> None:
    fiscal_year = _generate(ledger_session)
    period2 = _period(ledger_session, fiscal_year.id, 2)
    with pytest.raises(UnprocessableError):
        _close_period_on(ledger_session, period2, date(2026, 6, 6))
    ledger_session.rollback()

    _close_period_on(ledger_session, _period(ledger_session, fiscal_year.id, 1), date(2026, 5, 6))
    _close_period_on(ledger_session, _period(ledger_session, fiscal_year.id, 2), date(2026, 6, 6))
    ledger_session.expire_all()
    assert _period(ledger_session, fiscal_year.id, 1).status == "CLOSED"
    assert _period(ledger_session, fiscal_year.id, 2).status == "CLOSED"

    reopened = FiscalCalendarService(ledger_session).reopen_period(
        actor="admin",
        period_id=_period(ledger_session, fiscal_year.id, 2).id,
        reason="Late supplier invoice",
    )
    ledger_session.commit()
    assert reopened.status == "OPEN"
    assert reopened.reopen_reason == "Late supplier invoice"

    # The same close is available over the API (today is past the AP cutoff).
    ledger_session.expire_all()
    period2_id = _period(ledger_session, fiscal_year.id, 2).id
    closed_via_api = admin_client.post(
        f"/api/v1/periods/{period2_id}/close",
        json={},
        headers=idempotency_headers(),
    )
    assert closed_via_api.status_code == 200, closed_via_api.text
    assert closed_via_api.json()["status"] == "CLOSED"
    periods = admin_client.get("/api/v1/periods", params={"status": "CLOSED"})
    assert periods.status_code == 200, periods.text
    assert periods.json()["pagination"]["total"] == 2
    years = admin_client.get("/api/v1/fiscal-years")
    assert years.status_code == 200, years.text
    assert len(years.json()["data"][0]["periods"]) == 12


def test_R2R_50_fiscal_year_has_12_monthly_periods(
    admin_client: TestClient, ledger_session: Session
) -> None:
    fiscal_year = _generate(ledger_session)
    assert fiscal_year.start_month == 4
    assert fiscal_year.start_date == date(2026, 4, 1)
    assert fiscal_year.end_date == date(2027, 3, 31)
    periods = [_period(ledger_session, fiscal_year.id, number) for number in range(1, 13)]
    assert [period.period_number for period in periods] == list(range(1, 13))
    assert periods[0].start_date == date(2026, 4, 1)
    assert periods[0].end_date == date(2026, 4, 30)
    assert periods[-1].start_date == date(2027, 3, 1)
    assert periods[-1].end_date == date(2027, 3, 31)
    for previous, current in pairwise(periods):
        assert current.start_date == previous.end_date + timedelta(days=1)
        assert current.ar_cutoff_date == current.end_date
        assert current.ap_cutoff_date == current.end_date + timedelta(days=5)

    # The next year is generated sequentially over the API, with its periods.
    generated = admin_client.post(
        "/api/v1/fiscal-years",
        json={"start_month": 4},
        headers=idempotency_headers(),
    )
    assert generated.status_code == 201, generated.text
    assert generated.json()["start_date"] == "2027-04-01"
    assert len(generated.json()["periods"]) == 12


def test_R2R_50_fiscal_year_start_month_is_a_setting(
    admin_client: TestClient, ledger_session: Session
) -> None:
    settings = admin_client.get("/api/v1/accounting-settings")
    assert settings.status_code == 200, settings.text
    body = settings.json()
    assert body["fiscal_year_start_month"] == 4
    assert body["ap_cutoff_days"] == 5
    # Feature 06A company-account/payment-origin fields ride the same row;
    # GRNI and year-end clearing are seeded to the canonical accounts.
    assert body["grni_account_id"] is not None
    assert body["year_end_clearing_account_id"] is not None
    # Issue 112 seeds the VAT clearing setting to account 2210.
    assert body["vat_clearing_account_id"] == str(_account(ledger_session, "2210").id)
    assert body["payment_run_sun"] is None
    assert body["originating_sort_code"] is None
    assert body["originating_account_number"] is None

    updated = admin_client.patch(
        "/api/v1/accounting-settings",
        json={"fiscal_year_start_month": 1, "ap_cutoff_days": 5},
        headers=idempotency_headers(),
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["fiscal_year_start_month"] == 1

    ledger_session.expire_all()
    fiscal_year = FiscalCalendarService(ledger_session).generate_fiscal_year(
        actor="admin", today=date(2026, 6, 15)
    )
    ledger_session.commit()
    assert fiscal_year.start_month == 1
    assert fiscal_year.start_date == date(2026, 1, 1)
    assert fiscal_year.end_date == date(2026, 12, 31)

    following = FiscalCalendarService(ledger_session).generate_fiscal_year(
        actor="admin", today=date(2026, 6, 15)
    )
    ledger_session.commit()
    assert following.start_date == date(2027, 1, 1)
    assert following.end_date == date(2027, 12, 31)


def test_R2R_50_fiscal_years_follow_on_from_one_another(ledger_session: Session) -> None:
    service = FiscalCalendarService(ledger_session)
    years = [
        service.generate_fiscal_year(4, actor="admin", today=date(2026, 4, 15)) for _ in range(3)
    ]
    ledger_session.commit()

    assert [(year.start_date, year.end_date) for year in years] == [
        (date(2026, 4, 1), date(2027, 3, 31)),
        (date(2027, 4, 1), date(2028, 3, 31)),
        (date(2028, 4, 1), date(2029, 3, 31)),
    ]


def test_R2R_51_sales_invoice_after_month_end_is_rejected(ledger_session: Session) -> None:
    # Resolve-level (no sales invoice aggregate yet): AR family.
    _generate(ledger_session)
    calendar_service = FiscalCalendarService(ledger_session)
    accepted = calendar_service.resolve_accounting_date(
        "AR", date(2026, 4, 30), today=date(2026, 4, 30)
    )
    assert accepted.is_late is False
    assert accepted.accounting_date == date(2026, 4, 30)
    with pytest.raises(UnprocessableError):
        calendar_service.resolve_accounting_date("AR", date(2026, 4, 30), today=date(2026, 5, 1))
    ledger_session.rollback()


def test_R2R_51_sales_credit_note_after_month_end_is_rejected(ledger_session: Session) -> None:
    # Credit notes resolve through the same AR family until feature 17.
    _generate(ledger_session)
    calendar_service = FiscalCalendarService(ledger_session)
    with pytest.raises(UnprocessableError):
        calendar_service.resolve_accounting_date("AR", date(2026, 4, 15), today=date(2026, 5, 1))
    ledger_session.rollback()


def test_R2R_52_purchase_invoice_within_ap_window_is_accepted(ledger_session: Session) -> None:
    _generate(ledger_session)
    resolved = FiscalCalendarService(ledger_session).resolve_accounting_date(
        "AP", date(2026, 4, 20), today=date(2026, 5, 5)
    )
    assert resolved.accounting_date == date(2026, 4, 20)
    assert resolved.period.period_number == 1
    assert resolved.is_late is False


def test_R2R_52_purchase_invoice_after_ap_window_is_rejected_from_period(
    ledger_session: Session,
) -> None:
    _generate(ledger_session)
    resolved = FiscalCalendarService(ledger_session).resolve_accounting_date(
        "AP", date(2026, 4, 20), today=date(2026, 5, 6)
    )
    # Rejected from the April period: it moves to the current open period.
    assert resolved.period.period_number == 2
    assert resolved.accounting_date == date(2026, 5, 6)
    assert resolved.is_late is True


def test_R2R_53_cash_and_gl_post_while_period_is_open(ledger_session: Session) -> None:
    _generate(ledger_session)
    resolved = FiscalCalendarService(ledger_session).resolve_accounting_date(
        "CASH_GL", date(2026, 4, 10), today=date(2026, 4, 10)
    )
    assert resolved.period.period_number == 1
    entry = _post(ledger_session, _simple_lines(ledger_session, "1100", "4100", "42.00"))
    assert entry.status == "POSTED"


def test_R2R_53_cash_and_gl_are_blocked_when_period_closes(ledger_session: Session) -> None:
    fiscal_year = _generate(ledger_session)
    _close_period_on(ledger_session, _period(ledger_session, fiscal_year.id, 1), date(2026, 5, 6))
    with pytest.raises(UnprocessableError):
        _post(
            ledger_session,
            _simple_lines(ledger_session, "1100", "4100", "42.00"),
            document_date=date(2026, 4, 10),
            today=date(2026, 5, 6),
        )
    ledger_session.rollback()


def test_R2R_53_period_cannot_close_before_ap_cutoff(ledger_session: Session) -> None:
    fiscal_year = _generate(ledger_session)
    period1 = _period(ledger_session, fiscal_year.id, 1)
    assert period1.ap_cutoff_date == date(2026, 5, 5)
    with pytest.raises(UnprocessableError):
        _close_period_on(ledger_session, period1, date(2026, 5, 5))
    ledger_session.rollback()
    _close_period_on(ledger_session, _period(ledger_session, fiscal_year.id, 1), date(2026, 5, 6))
    ledger_session.expire_all()
    assert _period(ledger_session, fiscal_year.id, 1).status == "CLOSED"


def test_R2R_54_late_purchase_invoice_posts_in_current_period_and_keeps_document_date(
    ledger_session: Session,
) -> None:
    # Resolve-level: the caller (the future purchase-invoice service) keeps
    # its document_date and stores this accounting_date + is_late flag.
    _generate(ledger_session)
    document_date = date(2026, 4, 20)
    resolved = FiscalCalendarService(ledger_session).resolve_accounting_date(
        "AP", document_date, today=date(2026, 5, 10)
    )
    assert document_date == date(2026, 4, 20)
    assert resolved.period.period_number == 2
    assert resolved.period.start_date <= resolved.accounting_date <= resolved.period.end_date
    assert resolved.accounting_date == date(2026, 5, 10)


def test_R2R_54_late_purchase_invoice_is_flagged(ledger_session: Session) -> None:
    _generate(ledger_session)
    calendar_service = FiscalCalendarService(ledger_session)
    within = calendar_service.resolve_accounting_date(
        "AP", date(2026, 4, 20), today=date(2026, 5, 3)
    )
    assert within.is_late is False
    late = calendar_service.resolve_accounting_date(
        "AP", date(2026, 4, 20), today=date(2026, 5, 10)
    )
    assert late.is_late is True


# ---------------------------------------------------------------------------
# Year-end close
# ---------------------------------------------------------------------------


def test_R2R_59_year_end_close_is_user_initiated(
    admin_client: TestClient, ledger_session: Session
) -> None:
    fiscal_year = _generate(ledger_session)
    _post(ledger_session, _simple_lines(ledger_session, "1100", "4100", "1000"))
    _close_all_periods(ledger_session, fiscal_year)
    ledger_session.expire_all()
    assert FiscalCalendarService(ledger_session).get_fiscal_year(fiscal_year.id).status == "OPEN"
    assert FiscalCalendarService(ledger_session).get_closing_journal(fiscal_year.id) is None

    # Nothing has closed the year automatically; the API command does it.
    closed = admin_client.post(
        f"/api/v1/fiscal-years/{fiscal_year.id}/close",
        json={},
        headers=idempotency_headers(),
    )
    assert closed.status_code == 200, closed.text
    assert closed.json()["status"] == "CLOSED"
    ledger_session.expire_all()
    assert FiscalCalendarService(ledger_session).get_fiscal_year(fiscal_year.id).status == "CLOSED"
    assert FiscalCalendarService(ledger_session).get_closing_journal(fiscal_year.id) is not None


def test_R2R_59_year_end_requires_all_periods_closed(ledger_session: Session) -> None:
    fiscal_year = _generate(ledger_session)
    for number in range(1, 12):
        _close_period_on(
            ledger_session,
            _period(ledger_session, fiscal_year.id, number),
            _period(ledger_session, fiscal_year.id, number).ap_cutoff_date + timedelta(days=1),
        )
    with pytest.raises(UnprocessableError):
        FiscalCalendarService(ledger_session).close_fiscal_year("admin", fiscal_year.id)
    ledger_session.rollback()
    ledger_session.expire_all()
    assert FiscalCalendarService(ledger_session).get_fiscal_year(fiscal_year.id).status == "OPEN"


def test_R2R_59_year_end_posts_pl_through_clearing_to_retained_earnings(
    ledger_session: Session,
) -> None:
    fiscal_year, closing = _close_year_with_activity(ledger_session)
    assert closing is not None
    ledger_session.expire_all()
    entry = JournalPostingService(ledger_session).get(closing.id)
    assert entry.total_debit == entry.total_credit == Decimal("2000.0000")

    def total_for(code: str, *, debit_side: bool) -> Decimal:
        account = _account(ledger_session, code)
        total = Decimal("0")
        for line in entry.lines:
            if line.account_id == account.id:
                total += line.debit if debit_side else line.credit
        return total

    # Net profit 400 lands as a credit on Retained Earnings; the clearing
    # account nets to zero across the closing journal.
    assert total_for("3200", debit_side=False) == Decimal("400.0000")
    clearing_debit = total_for("3900", debit_side=True)
    clearing_credit = total_for("3900", debit_side=False)
    assert clearing_debit == clearing_credit

    years = (
        ledger_session.execute(select(FiscalYear).order_by(FiscalYear.start_date)).scalars().all()
    )
    assert [year.status for year in years] == ["CLOSED", "OPEN"]
    assert years[1].start_date == date(2027, 4, 1)
    assert fiscal_year.status == "CLOSED"


def test_R2R_59_year_end_is_idempotent(ledger_session: Session) -> None:
    fiscal_year, closing = _close_year_with_activity(ledger_session)
    assert closing is not None
    FiscalCalendarService(ledger_session).close_fiscal_year("admin", fiscal_year.id)
    ledger_session.commit()
    ledger_session.expire_all()
    closing_count = ledger_session.execute(
        select(func.count())
        .select_from(JournalEntry)
        .where(JournalEntry.closing_fiscal_year_id == fiscal_year.id)
    ).scalar_one()
    assert closing_count == 1
    year_count = ledger_session.execute(select(func.count()).select_from(FiscalYear)).scalar_one()
    assert year_count == 2


def test_R2R_59_closing_entry_is_flagged_and_linked_to_fiscal_year(
    ledger_session: Session,
) -> None:
    fiscal_year, closing = _close_year_with_activity(ledger_session)
    assert closing is not None
    ledger_session.expire_all()
    entry = JournalPostingService(ledger_session).get(closing.id)
    assert entry.is_closing is True
    assert entry.closing_fiscal_year_id == fiscal_year.id
    assert entry.status == "POSTED"


def test_R2R_59_closing_entry_posts_to_final_closed_period(ledger_session: Session) -> None:
    fiscal_year, closing = _close_year_with_activity(ledger_session)
    assert closing is not None
    ledger_session.expire_all()
    final_period = _period(ledger_session, fiscal_year.id, 12)
    assert final_period.status == "CLOSED"
    entry = JournalPostingService(ledger_session).get(closing.id)
    assert entry.accounting_date == date(2027, 3, 31)
    assert entry.accounting_date == final_period.end_date


def test_R2R_59_ordinary_postings_stay_blocked_in_closed_year(ledger_session: Session) -> None:
    _fiscal_year, closing = _close_year_with_activity(ledger_session)
    assert closing is not None
    with pytest.raises(UnprocessableError):
        _post(
            ledger_session,
            _simple_lines(ledger_session, "1100", "4100", "5.00"),
            document_date=date(2026, 4, 10),
            today=date(2027, 4, 10),
        )
    ledger_session.rollback()
    # The next (open) fiscal year takes ordinary postings again.
    entry = _post(
        ledger_session,
        _simple_lines(ledger_session, "1100", "4100", "5.00"),
        document_date=date(2027, 4, 10),
        today=date(2027, 4, 10),
    )
    assert entry.status == "POSTED"


def test_R2R_59_closed_fiscal_year_blocks_posting(ledger_session: Session) -> None:
    fiscal_year, closing = _close_year_with_activity(ledger_session)
    assert closing is not None
    with pytest.raises(UnprocessableError):
        FiscalCalendarService(ledger_session).resolve_accounting_date(
            "CASH_GL", date(2027, 3, 15), today=date(2027, 4, 10)
        )
    ledger_session.rollback()
    period12 = _period(ledger_session, fiscal_year.id, 12)
    with pytest.raises(UnprocessableError):
        FiscalCalendarService(ledger_session).reopen_period(
            actor="admin", period_id=period12.id, reason="Too late"
        )
    ledger_session.rollback()
    # Closing entries themselves are never reversed through the journal path.
    with pytest.raises(UnprocessableError):
        JournalPostingService(ledger_session).reverse(
            "admin", closing.id, date(2027, 4, 10), today=date(2027, 4, 10)
        )
    ledger_session.rollback()


# ---------------------------------------------------------------------------
# CSV journal import
# ---------------------------------------------------------------------------


def _import_csv(client: TestClient, content: str) -> Any:
    return client.post(
        "/api/v1/journals/import",
        files={"file": ("journal.csv", content.encode("utf-8"), "text/csv")},
        headers=idempotency_headers(),
    )


def test_R2R_65_journal_import_must_balance(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate_for_today(ledger_session)
    _manual_account(ledger_session, "1100")
    _manual_account(ledger_session, "4100")
    ledger_session.commit()
    response = _import_csv(
        admin_client,
        "account_code,debit,credit,description\n1100T,100.00,0,Bank\n4100T,0,90.00,Sales\n",
    )
    assert response.status_code == 422, response.text
    assert "balance" in response.text.lower()
    listed = admin_client.get("/api/v1/journals")
    assert listed.json()["pagination"]["total"] == 0


def test_R2R_65_journal_import_returns_row_errors_for_unknown_account(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate_for_today(ledger_session)
    _manual_account(ledger_session, "1100")
    _manual_account(ledger_session, "4100")
    ledger_session.commit()
    response = _import_csv(
        admin_client,
        "account_code,debit,credit,description,dimension\n"
        "1100T,10.00,0,Bank,\n"
        "9999,0,10.00,Unknown account,\n"
        "4100T,0,10.00,Sales,\n",
    )
    assert response.status_code == 422, response.text
    rows = response.json()["error"]["details"]["rows"]
    by_row = {row["row"]: row["message"] for row in rows}
    assert "does not exist" in by_row[3]
    assert 4 not in by_row
    listed = admin_client.get("/api/v1/journals")
    assert listed.json()["pagination"]["total"] == 0


def _csv_dimension(
    session: Session, code: str, values: tuple[str, ...]
) -> tuple[Dimension, dict[str, DimensionValue]]:
    registry = DimensionRegistry(session)
    dimension = registry.create(
        actor="test", code=code, name=f"Dimension {code}", required_for="NONE"
    )
    created = {
        value_code: registry.create_value(
            actor="test",
            dimension_id=dimension.id,
            code=value_code,
            name=f"Value {value_code}",
        )
        for value_code in values
    }
    session.commit()
    return dimension, created


def test_csv_import_dimensions_roundtrip(admin_client: TestClient, ledger_session: Session) -> None:
    _generate_for_today(ledger_session)
    _manual_account(ledger_session, "1100")
    _manual_account(ledger_session, "4100")
    ledger_session.commit()
    dept, dept_values = _csv_dimension(ledger_session, "DEPT", ("OPS", "FIN"))
    proj, proj_values = _csv_dimension(ledger_session, "PROJ", ("X1", "X2"))

    response = _import_csv(
        admin_client,
        "account_code,debit,credit,description,dimension\n"
        "1100T,100.00,0,Bank,dept=ops;PROJ=X1\n"
        "4100T,0,100.00,Sales,DEPT=FIN\n",
    )
    assert response.status_code == 201, response.text
    journal = response.json()
    assert journal["lines"][0]["dimensions"] == [
        {
            "dimension_id": str(dept.id),
            "dimension_code": "DEPT",
            "value_id": str(dept_values["OPS"].id),
            "value_code": "OPS",
            "source": "LINE",
        },
        {
            "dimension_id": str(proj.id),
            "dimension_code": "PROJ",
            "value_id": str(proj_values["X1"].id),
            "value_code": "X1",
            "source": "LINE",
        },
    ]
    assert journal["lines"][1]["dimensions"] == [
        {
            "dimension_id": str(dept.id),
            "dimension_code": "DEPT",
            "value_id": str(dept_values["FIN"].id),
            "value_code": "FIN",
            "source": "LINE",
        }
    ]

    # And the rows landed as JournalLineDimension snapshots on the lines.
    ledger_session.expunge_all()
    rows = list(
        ledger_session.execute(
            select(JournalLineDimension)
            .where(
                JournalLineDimension.journal_line_id == journal["lines"][0]["id"],
            )
            .order_by(JournalLineDimension.dimension_code)
        )
        .scalars()
        .all()
    )
    assert [(row.dimension_code, row.value_code, row.source) for row in rows] == [
        ("DEPT", "OPS", "LINE"),
        ("PROJ", "X1", "LINE"),
    ]


def test_csv_import_unknown_dimension_is_row_error(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate_for_today(ledger_session)
    _manual_account(ledger_session, "1100")
    _manual_account(ledger_session, "4100")
    ledger_session.commit()
    dept, _dept_values = _csv_dimension(ledger_session, "DEPT", ("OPS",))
    inactive_value = DimensionRegistry(ledger_session).create_value(
        actor="test", dimension_id=dept.id, code="OLD", name="Old value"
    )
    DimensionRegistry(ledger_session).deactivate_value(
        actor="test", dimension_id=dept.id, value_id=inactive_value.id
    )
    ledger_session.commit()

    unknown_dimension = _import_csv(
        admin_client,
        "account_code,debit,credit,description,dimension\n"
        "1100T,10.00,0,Bank,UNKNOWN=OPS\n"
        "4100T,0,10.00,Sales,\n",
    )
    assert unknown_dimension.status_code == 422, unknown_dimension.text
    rows = unknown_dimension.json()["error"]["details"]["rows"]
    by_row = {row["row"]: row for row in rows}
    assert by_row[2]["column"] == "dimension"
    assert "does not exist" in by_row[2]["message"]
    assert "UNKNOWN" in by_row[2]["message"]

    unknown_value = _import_csv(
        admin_client,
        "account_code,debit,credit,description,dimension\n"
        "1100T,10.00,0,Bank,DEPT=NOPE\n"
        "4100T,0,10.00,Sales,\n",
    )
    assert unknown_value.status_code == 422, unknown_value.text
    value_rows = unknown_value.json()["error"]["details"]["rows"]
    value_by_row = {row["row"]: row for row in value_rows}
    assert value_by_row[2]["column"] == "dimension"
    assert "does not exist" in value_by_row[2]["message"]

    malformed = _import_csv(
        admin_client,
        "account_code,debit,credit,description,dimension\n"
        "1100T,10.00,0,Bank,DEPT-OPS\n"
        "4100T,0,10.00,Sales,\n",
    )
    assert malformed.status_code == 422, malformed.text
    malformed_rows = malformed.json()["error"]["details"]["rows"]
    assert "CODE=VALUE" in {row["row"]: row["message"] for row in malformed_rows}[2]

    duplicate = _import_csv(
        admin_client,
        "account_code,debit,credit,description,dimension\n"
        "1100T,10.00,0,Bank,DEPT=OPS;DEPT=OPS\n"
        "4100T,0,10.00,Sales,\n",
    )
    assert duplicate.status_code == 422, duplicate.text
    duplicate_rows = duplicate.json()["error"]["details"]["rows"]
    assert "more than once" in {row["row"]: row["message"] for row in duplicate_rows}[2]

    trailing = _import_csv(
        admin_client,
        "account_code,debit,credit,description,dimension\n"
        "1100T,10.00,0,Bank,DEPT=OPS;\n"
        "4100T,0,10.00,Sales,\n",
    )
    assert trailing.status_code == 422, trailing.text
    trailing_rows = trailing.json()["error"]["details"]["rows"]
    assert "CODE=VALUE" in {row["row"]: row["message"] for row in trailing_rows}[2]

    inactive = _import_csv(
        admin_client,
        "account_code,debit,credit,description,dimension\n"
        "1100T,10.00,0,Bank,DEPT=OLD\n"
        "4100T,0,10.00,Sales,\n",
    )
    assert inactive.status_code == 422, inactive.text
    inactive_rows = inactive.json()["error"]["details"]["rows"]
    inactive_by_row = {row["row"]: row for row in inactive_rows}
    assert inactive_by_row[2]["column"] == "dimension"
    assert "inactive" in inactive_by_row[2]["message"]

    # Nothing posted from any rejected file.
    listed = admin_client.get("/api/v1/journals")
    assert listed.json()["pagination"]["total"] == 0


def test_R2R_65_journal_import_posts_no_drafts(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate_for_today(ledger_session)
    _manual_account(ledger_session, "1100")
    _manual_account(ledger_session, "4100")
    ledger_session.commit()
    response = _import_csv(
        admin_client,
        "account_code,debit,credit,description\n1100T,75.00,0,Bank\n4100T,0,75.00,Sales\n",
    )
    assert response.status_code == 201, response.text
    journal = response.json()
    assert journal["status"] == "POSTED"
    assert len(journal["lines"]) == 2
    assert Decimal(journal["total_debit"]) == Decimal("75.00")
    detail = admin_client.get(f"/api/v1/journals/{journal['id']}")
    assert detail.status_code == 200
    assert detail.json()["status"] == "POSTED"


# ---------------------------------------------------------------------------
# System protections, permissions and the migration
# ---------------------------------------------------------------------------


def test_system_accounts_cannot_be_retyped_or_deactivated(
    admin_client: TestClient, ledger_session: Session
) -> None:
    all_rows: list[dict[str, Any]] = []
    page = 1
    while True:
        accounts = admin_client.get("/api/v1/accounts", params={"page_size": 100, "page": page})
        assert accounts.status_code == 200, accounts.text
        all_rows.extend(accounts.json()["data"])
        if len(all_rows) >= accounts.json()["pagination"]["total"]:
            break
        page += 1
    seeded = [row for row in all_rows if row["is_system"]]
    # Issue 112: the full standard chart seeds headers plus every
    # determination-pointed account as system accounts (41 rows), and
    # SYSTEM_ACCOUNTS keeps the pre-112 non-header system view (25).
    assert {row["code"] for row in seeded} == {seed.code for seed in CHART_SEED if seed.is_system}
    assert {code for code, _name, _t, _c in SYSTEM_ACCOUNTS} == {
        seed.code for seed in CHART_SEED if seed.is_system and not seed.is_header
    }
    assert len(seeded) == 41

    cash_id = _api_account_id(admin_client, "1100")
    retyped = admin_client.patch(
        f"/api/v1/accounts/{cash_id}",
        json={"account_type": "LIABILITY"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert retyped.status_code == 422, retyped.text
    deactivated = admin_client.patch(
        f"/api/v1/accounts/{cash_id}",
        json={"is_active": False},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert deactivated.status_code == 422, deactivated.text
    # System accounts can never be hard-deleted (R2R-01); unused user
    # accounts can — see the delete tests in test_amendments.py.
    system_delete = admin_client.delete(f"/api/v1/accounts/{cash_id}")
    assert system_delete.status_code == 409
    assert system_delete.json()["error"]["details"]["reason"] == "system_account"

    # User accounts: code immutable, duplicate refused, header/control rules.
    created = admin_client.post(
        "/api/v1/accounts",
        json={"code": "1190", "name": "Petty Cash", "account_type": "ASSET"},
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    duplicate = admin_client.post(
        "/api/v1/accounts",
        json={"code": "1190", "name": "Copy", "account_type": "ASSET"},
        headers=idempotency_headers(),
    )
    assert duplicate.status_code == 409
    renamed_code = admin_client.patch(
        f"/api/v1/accounts/{created.json()['id']}",
        json={"code": "1191"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert renamed_code.status_code == 422
    assert "immutable" in renamed_code.json()["error"]["message"].lower()

    _generate_for_today(ledger_session)
    ledger_session.expire_all()
    header = _account(ledger_session, "1000")  # seeded Assets header (issue 112)
    control = AccountService(ledger_session).create(
        actor="admin", code="1199", name="Control", account_type="ASSET", is_control=True
    )
    ledger_session.commit()
    today = date.today()
    with pytest.raises(UnprocessableError):
        JournalPostingService(ledger_session).post(
            "admin",
            [
                {"account_id": header.id, "debit": Decimal("1"), "credit": Decimal("0")},
                _line(ledger_session, "4100", credit="1"),
            ],
            today,
            "header posting",
            today=today,
        )
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        JournalPostingService(ledger_session).post(
            "admin",
            [
                {"account_id": control.id, "debit": Decimal("1"), "credit": Decimal("0")},
                _line(ledger_session, "4100", credit="1"),
            ],
            today,
            "control posting",
            today=today,
        )
    ledger_session.rollback()


def test_journal_create_requires_create_and_post_permissions(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
) -> None:
    _generate_for_today(ledger_session)
    cash_id = _api_account_id(admin_client, "1100")
    sales_id = _api_account_id(admin_client, "4100")
    create_user(
        ledger_session,
        login="ledger-viewer",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    sign_in(admin_client, platform_engine, "ledger-viewer", "password-123456")
    denied = admin_client.post(
        "/api/v1/journals",
        json={
            "document_date": date.today().isoformat(),
            "lines": [
                {"account_id": str(uuid.uuid4()), "debit": "1", "credit": "0"},
                {"account_id": str(uuid.uuid4()), "debit": "0", "credit": "1"},
            ],
        },
        headers=idempotency_headers(),
    )
    assert denied.status_code == 403, denied.text

    # A create-only grant still cannot post (R2R-09: both scopes required).
    create_user(
        ledger_session,
        login="ledger-creator",
        password="password-123456",
        permission_codes=["accounting:journal:create"],
    )
    sign_in(admin_client, platform_engine, "ledger-creator", "password-123456")
    create_only = admin_client.post(
        "/api/v1/journals",
        json={
            "document_date": date.today().isoformat(),
            "lines": [
                {"account_id": cash_id, "debit": "1", "credit": "0"},
                {"account_id": sales_id, "debit": "0", "credit": "1"},
            ],
        },
        headers=idempotency_headers(),
    )
    assert create_only.status_code == 403, create_only.text
    assert create_only.json()["error"]["details"]["required_scope"] == "accounting:journal:post"


def test_permission_catalogue_includes_ledger_scopes_and_roles(
    ledger_session: Session,
) -> None:
    catalogue = set(ledger_session.execute(select(Permission.code)).scalars().all())
    assert catalogue >= LEDGER_SCOPES
    assert PERMISSION_CATALOGUE_VERSION == "2026-12-30.23"

    finance = _role_permissions(ledger_session, "FINANCE")
    assert finance >= {
        "accounting:account:view",
        "accounting:journal:create",
        "accounting:journal:post",
        "accounting:journal:reverse",
        "accounting:vat:edit",
        "accounting:settings:view",
    }
    supervisor = _role_permissions(ledger_session, "SUPERVISOR")
    assert supervisor >= {
        "accounting:period:close",
        "accounting:period:reopen",
        "accounting:settings:edit",
    }
    viewer = _role_permissions(ledger_session, "VIEWER")
    assert "accounting:journal:create" not in viewer
    assert "accounting:journal:post" not in viewer
    administrator = _role_permissions(ledger_session, "ADMINISTRATOR")
    assert administrator >= LEDGER_SCOPES


def test_R2R_01_standard_chart_seeded_with_headers_and_categories(
    ledger_session: Session,
) -> None:
    """Issue 112: every chart code seeds once, headers flagged, renumbered."""
    accounts = list(ledger_session.execute(select(Account)).scalars().all())
    by_code = {account.code: account for account in accounts}
    assert len(by_code) == len(accounts)  # each code present exactly once
    assert set(by_code) == {seed.code for seed in CHART_SEED}
    for seed in CHART_SEED:
        account = by_code[seed.code]
        assert account.name == seed.name
        assert account.account_type == seed.account_type
        assert account.is_header is seed.is_header
        assert account.is_control is seed.is_control
        assert account.is_system is seed.is_system
        assert account.report_category == seed.report_category
        if seed.parent_code is None:
            assert account.parent_id is None
        else:
            assert account.parent_id == by_code[seed.parent_code].id
    # Renumbered pre-v1 codes present; the out-of-band codes are gone.
    assert {"1420", "4160", "5620", "5720", "5730", "5735"} <= set(by_code)
    assert not ({"2300", "4110", "5160", "5170", "5180", "5185"} & set(by_code))
    assert by_code["5105"].parent_id == by_code["5010"].id


def test_account_parent_must_be_same_type_header(ledger_session: Session) -> None:
    """Issue 112: parent must be a header of the same account type."""
    service = AccountService(ledger_session)
    plain = service.create(actor="test", code="1093", name="Plain", account_type="ASSET")
    ledger_session.commit()
    with pytest.raises(UnprocessableError):
        service.create(
            actor="test",
            code="1094",
            name="Child",
            account_type="ASSET",
            parent_id=plain.id,
        )
    ledger_session.rollback()

    liability_header = service.create(
        actor="test",
        code="2091",
        name="Liability Header",
        account_type="LIABILITY",
        is_header=True,
    )
    ledger_session.commit()
    with pytest.raises(UnprocessableError):
        service.create(
            actor="test",
            code="1096",
            name="Wrong Type Child",
            account_type="ASSET",
            parent_id=liability_header.id,
        )
    ledger_session.rollback()

    # A same-type header parent is accepted (create and reparent).
    asset_header = service.create(
        actor="test",
        code="1095",
        name="Asset Header",
        account_type="ASSET",
        is_header=True,
    )
    child = service.create(actor="test", code="1097", name="Child", account_type="ASSET")
    ledger_session.commit()
    updated = service.update(actor="test", account_id=child.id, parent_id=asset_header.id)
    assert updated.parent_id == asset_header.id
    ledger_session.commit()
    # Reparenting onto a non-header is refused on update too.
    with pytest.raises(UnprocessableError):
        service.update(actor="test", account_id=child.id, parent_id=plain.id)
    ledger_session.rollback()


def test_account_reparent_rejects_cycle(ledger_session: Session) -> None:
    """Issue 112: reparenting beneath a descendant would create a cycle."""
    service = AccountService(ledger_session)
    top = service.create(
        actor="test", code="1098", name="Top", account_type="ASSET", is_header=True
    )
    middle = service.create(
        actor="test",
        code="1099",
        name="Middle",
        account_type="ASSET",
        is_header=True,
        parent_id=top.id,
    )
    leaf = service.create(
        actor="test",
        code="1090",
        name="Leaf Header",
        account_type="ASSET",
        is_header=True,
        parent_id=middle.id,
    )
    ledger_session.commit()
    with pytest.raises(UnprocessableError):
        service.update(actor="test", account_id=top.id, parent_id=leaf.id)
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.update(actor="test", account_id=top.id, parent_id=middle.id)
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.update(actor="test", account_id=top.id, parent_id=top.id)
    ledger_session.rollback()
    # Type change on a header with children is refused as well.
    with pytest.raises(UnprocessableError):
        service.update(actor="test", account_id=top.id, account_type="LIABILITY")
    ledger_session.rollback()


def test_0017_migration_reversibility_and_seeds(test_database_url: str) -> None:
    """0017 upgrades and downgrades cleanly; seeds land; line check refuses
    a two-sided journal line at the database boundary."""

    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, text

    backend_dir = Path(__file__).resolve().parents[3]
    config = Config(str(backend_dir / "alembic.ini"))
    config.set_main_option("script_location", str(backend_dir / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    from app.core.config import get_settings

    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "base")
        command.upgrade(config, "20261208_0016")
        with engine.connect() as connection:
            present = connection.execute(
                text("SELECT count(*) FROM information_schema.tables WHERE table_name = 'account'")
            ).scalar_one()
            assert present == 0

        command.upgrade(config, "head")
        with engine.begin() as connection:
            system_accounts = connection.execute(
                text("SELECT count(*) FROM account WHERE is_system")
            ).scalar_one()
            # Issue 112 standard chart: 16 headers + 25 determination accounts.
            assert system_accounts == 41
            vat_codes = connection.execute(text("SELECT count(*) FROM vat_code")).scalar_one()
            assert vat_codes == 5
            settings_row = connection.execute(
                text(
                    "SELECT fiscal_year_start_month, ap_cutoff_days "
                    "FROM company_accounting_setting WHERE id = 1"
                )
            ).one()
            assert tuple(settings_row) == (4, 5)

            account_id = connection.execute(
                text("SELECT id FROM account WHERE code = '1100'")
            ).scalar_one()
            entry_id = connection.execute(
                text(
                    "INSERT INTO journal_entry "
                    "(id, journal_number, document_date, accounting_date) "
                    "VALUES (gen_random_uuid(), 'JNL-TEST', '2026-04-10', '2026-04-10') "
                    "RETURNING id"
                )
            ).scalar_one()
            try:
                connection.execute(
                    text(
                        "INSERT INTO journal_line "
                        "(id, journal_entry_id, line_number, account_id, debit, credit) "
                        "VALUES (gen_random_uuid(), :entry_id, 1, :account_id, 5, 5)"
                    ),
                    {"entry_id": entry_id, "account_id": account_id},
                )
            except Exception as exc:
                assert "exactly_one_side" in str(exc) or "check" in str(exc).lower()
            else:  # pragma: no cover - the assertion is the test
                raise AssertionError("A two-sided journal line was accepted.")

        command.downgrade(config, "20261208_0016")
        with engine.connect() as connection:
            present = connection.execute(
                text("SELECT count(*) FROM information_schema.tables WHERE table_name = 'account'")
            ).scalar_one()
            assert present == 0
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
