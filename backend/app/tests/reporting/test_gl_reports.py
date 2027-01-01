"""GL financial report tests (feature 21, chunk 1: R2R-41/44/59, DIM-07).

Journals are posted through ``JournalPostingService`` on non-system
mirror accounts (manual postings to system accounts are refused, R2R-86),
exactly as the finance ledger tests seed their worlds.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.finance.dimensions.models import Dimension, DimensionValue
from app.domains.finance.dimensions.services import (
    DimensionRegistry,
    DimensionReportingService,
)
from app.domains.finance.ledger.models import AccountingPeriod, FiscalYear, JournalEntry
from app.domains.finance.ledger.service import (
    AccountService,
    FiscalCalendarService,
    JournalPostingService,
)
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_user, sign_in

TB_URL = "/api/v1/reports/financial/trial-balance"
PL_URL = "/api/v1/reports/financial/profit-loss"
BS_URL = "/api/v1/reports/financial/balance-sheet"
APR_10 = date(2026, 4, 10)
APR_30 = date(2026, 4, 30)
PASSWORD = "gl-report-password-123"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _dec(value: Any) -> Decimal:
    return Decimal(str(value))


def _fy(session: Session, *, today: date = date(2026, 4, 15)) -> FiscalYear:
    year = FiscalCalendarService(session).generate_fiscal_year(4, actor="admin", today=today)
    session.commit()
    return year


def _fy_from_2025(session: Session) -> None:
    _fy(session, today=date(2025, 4, 15))
    # Sequential generation chains the next year (2026-27) off the first.
    FiscalCalendarService(session).generate_fiscal_year(4, actor="admin", today=date(2026, 4, 15))
    session.commit()


def _account(
    session: Session,
    code: str,
    account_type: str,
    *,
    parent_id: uuid.UUID | None = None,
    is_header: bool = False,
    name: str | None = None,
    report_category: str | None = None,
) -> Any:
    existing = AccountService(session).get_by_code(code)
    if existing is not None:
        return existing
    account = AccountService(session).create(
        actor="test",
        code=code,
        name=name or f"Account {code}",
        account_type=account_type,
        parent_id=parent_id,
        is_header=is_header,
        report_category=report_category,
    )
    session.commit()
    return account


def _manual(session: Session, system_code: str) -> Any:
    """Non-system mirror of a seeded system account (R2R-86)."""
    source = AccountService(session).get_by_code(system_code)
    assert source is not None
    mirror = AccountService(session).get_by_code(f"{system_code}T")
    if mirror is not None:
        return mirror
    account = AccountService(session).create(
        actor="test", code=f"{system_code}T", name=source.name, account_type=source.account_type
    )
    session.commit()
    return account


def _line(
    account: Any,
    *,
    debit: str = "0",
    credit: str = "0",
    dimensions: list[dict[str, object]] | None = None,
) -> dict[str, Any]:
    line: dict[str, Any] = {
        "account_id": account.id,
        "debit": Decimal(debit),
        "credit": Decimal(credit),
        "description": None,
    }
    if dimensions is not None:
        line["dimensions"] = dimensions
    return line


def _post(
    session: Session,
    lines: list[dict[str, Any]],
    *,
    document_date: date = APR_10,
    today: date | None = None,
) -> JournalEntry:
    entry = JournalPostingService(session).post(
        "admin", lines, document_date, "GL report test", today=today or document_date
    )
    session.commit()
    return entry


def _trade(
    session: Session,
    *,
    sale: str = "1000.00",
    expense: str = "600.00",
    sale_date: date = APR_10,
    expense_date: date = date(2026, 4, 11),
) -> tuple[Any, Any, Any]:
    """Dr Cash / Cr Revenue, then Dr Expense / Cr Cash. Returns the accounts."""
    cash = _manual(session, "1100")
    revenue = _manual(session, "4100")
    expense_acct = _manual(session, "5100")
    _post(
        session,
        [_line(cash, debit=sale), _line(revenue, credit=sale)],
        document_date=sale_date,
    )
    _post(
        session,
        [_line(expense_acct, debit=expense), _line(cash, credit=expense)],
        document_date=expense_date,
    )
    return cash, revenue, expense_acct


def _dimension(
    session: Session, code: str = "DEPT", values: tuple[str, ...] = ("A", "B")
) -> tuple[Dimension, dict[str, DimensionValue]]:
    registry = DimensionRegistry(session)
    dimension = registry.create(
        actor="test", code=code, name=f"Dimension {code}", required_for="NONE"
    )
    created = {
        value_code: registry.create_value(
            actor="test", dimension_id=dimension.id, code=value_code, name=f"Value {value_code}"
        )
        for value_code in values
    }
    session.commit()
    return dimension, created


def _dim_map(dimension: Dimension, value: DimensionValue) -> list[dict[str, object]]:
    return [{"dimension_id": str(dimension.id), "value_id": str(value.id)}]


def _get(client: TestClient, url: str, **params: Any) -> dict[str, Any]:
    response = client.get(url, params=params)
    assert response.status_code == 200, response.text
    return response.json()  # type: ignore[no-any-return]


def _account_row(body: dict[str, Any], code: str, *, label: str | None = None) -> dict[str, Any]:
    matches = [
        row
        for row in body["data"]
        if row["account_code"] == code and row["dimension_bucket_label"] == label
    ]
    assert len(matches) == 1, f"expected one row for {code!r} label={label!r}: {matches}"
    result: dict[str, Any] = matches[0]
    return result


def _named_row(body: dict[str, Any], name: str) -> dict[str, Any]:
    matches = [
        row for row in body["data"] if row["account_id"] is None and row["account_name"] == name
    ]
    assert len(matches) == 1, f"expected one named row {name!r}: {matches}"
    result: dict[str, Any] = matches[0]
    return result


def _bucket_totals(body: dict[str, Any]) -> dict[str | None, dict[str, Any]]:
    return {
        bucket["dimension_bucket_label"]: bucket for bucket in body["totals"]["per_bucket_totals"]
    }


def _close_all_periods(session: Session, fiscal_year: FiscalYear) -> None:
    for number in range(1, 13):
        period = session.execute(
            select(AccountingPeriod).where(
                AccountingPeriod.fiscal_year_id == fiscal_year.id,
                AccountingPeriod.period_number == number,
            )
        ).scalar_one()
        FiscalCalendarService(session).close_period(
            actor="admin", period_id=period.id, today=period.ap_cutoff_date + timedelta(days=1)
        )
        session.commit()


def _closed_year_world(session: Session) -> FiscalYear:
    """Apr 2026 sale 1000 / expense 600, then a full year-end close."""
    fiscal_year = _fy(session)
    _trade(session)
    _close_all_periods(session, fiscal_year)
    FiscalCalendarService(session).close_fiscal_year("admin", fiscal_year.id)
    session.commit()
    return fiscal_year


# ---------------------------------------------------------------------------
# R2R-41: posted records only; reversals
# ---------------------------------------------------------------------------


def test_R2R_41_reports_use_posted_records_only(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    _trade(reporting_session)
    statuses = set(reporting_session.execute(select(JournalEntry.status)).scalars().all())
    # Journals post at entry (no draft state exists to leak into a report).
    assert statuses == {"POSTED"}
    tb = _get(admin_client, TB_URL, as_at="2026-04-30")
    assert _dec(tb["totals"]["total_debit"]) == Decimal("1600.00")
    assert _dec(tb["totals"]["total_credit"]) == Decimal("1600.00")
    pl = _get(
        admin_client,
        PL_URL,
        from_date="2026-04-01",
        to_date="2026-04-30",
    )
    assert _dec(pl["totals"]["profit_for_period"]) == Decimal("400.00")
    bs = _get(admin_client, BS_URL, as_at="2026-04-30")
    assert _dec(bs["totals"]["profit_for_period_to_date"]) == Decimal("400.00")


def test_R2R_41_reversed_source_is_excluded_and_reversal_is_included(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    cash = _manual(reporting_session, "1100")
    revenue = _manual(reporting_session, "4100")
    expense = _manual(reporting_session, "5100")
    sale = _post(
        reporting_session, [_line(cash, debit="1000.00"), _line(revenue, credit="1000.00")]
    )
    _post(
        reporting_session,
        [_line(expense, debit="600.00"), _line(cash, credit="600.00")],
        document_date=date(2026, 4, 11),
    )
    posting = JournalPostingService(reporting_session)
    posting.reverse("admin", sale.id, accounting_date=date(2026, 4, 12), today=date(2026, 4, 12))
    reporting_session.commit()

    tb = _get(admin_client, TB_URL, as_at="2026-04-30")
    # Original + mirror reversal both counted (gross activity), netting to zero.
    revenue_row = _account_row(tb, "4100T")
    assert _dec(revenue_row["debit"]) == Decimal("1000.00")
    assert _dec(revenue_row["credit"]) == Decimal("1000.00")
    assert _dec(tb["totals"]["total_debit"]) == Decimal("2600.00")
    assert _dec(tb["totals"]["total_credit"]) == Decimal("2600.00")

    pl = _get(admin_client, PL_URL, from_date="2026-04-01", to_date="2026-04-30")
    assert _dec(pl["totals"]["income_total"]) == Decimal("0")
    assert _dec(pl["totals"]["profit_for_period"]) == Decimal("-600.00")

    bs = _get(admin_client, BS_URL, as_at="2026-04-30")
    totals = bs["totals"]
    assert _dec(totals["total_assets"]) == Decimal("-600.00")
    assert _dec(totals["profit_for_period_to_date"]) == Decimal("-600.00")
    assert _dec(totals["total_assets"]) == (
        _dec(totals["total_liabilities"])
        + _dec(totals["total_equity"])
        + _dec(totals["profit_for_period_to_date"])
    )


# ---------------------------------------------------------------------------
# R2R-41/59: closing entries
# ---------------------------------------------------------------------------


def test_R2R_41_closing_entries_excluded_from_profit_and_loss(
    admin_client: TestClient, reporting_session: Session
) -> None:
    fiscal_year = _closed_year_world(reporting_session)
    assert fiscal_year.end_date == date(2027, 3, 31)
    pl = _get(
        admin_client,
        PL_URL,
        from_date="2026-04-01",
        to_date="2027-03-31",
    )
    # The closing journal (dated 2027-03-31) would zero both lines if counted.
    assert _dec(pl["totals"]["income_total"]) == Decimal("1000.00")
    assert _dec(pl["totals"]["expenses_total"]) == Decimal("600.00")
    assert _dec(pl["totals"]["profit_for_period"]) == Decimal("400.00")


def test_R2R_41_closing_entries_excluded_from_standard_trial_balance(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _closed_year_world(reporting_session)
    tb = _get(admin_client, TB_URL, as_at="2027-03-31")
    assert tb["meta"]["include_closing"] is False
    assert _dec(tb["totals"]["total_debit"]) == Decimal("1600.00")
    assert _dec(tb["totals"]["total_credit"]) == Decimal("1600.00")
    revenue_row = _account_row(tb, "4100T")
    assert _dec(revenue_row["debit"]) == Decimal("0")
    assert _dec(revenue_row["credit"]) == Decimal("1000.00")
    # Retained earnings only receives the closing credit: absent when excluded.
    assert not [row for row in tb["data"] if row["account_code"] == "3200"]


def test_R2R_59_post_closing_trial_balance_includes_closing_entries(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _closed_year_world(reporting_session)
    tb = _get(admin_client, TB_URL, as_at="2027-03-31", include_closing="true")
    assert tb["meta"]["include_closing"] is True
    # Trading 1600/side plus closing journal 2000/side.
    assert _dec(tb["totals"]["total_debit"]) == Decimal("3600.00")
    assert _dec(tb["totals"]["total_credit"]) == Decimal("3600.00")
    retained = _account_row(tb, "3200")
    assert _dec(retained["credit"]) == Decimal("400.00")
    revenue_row = _account_row(tb, "4100T")
    assert _dec(revenue_row["debit"]) == Decimal("1000.00")
    assert _dec(revenue_row["credit"]) == Decimal("1000.00")
    # The balance sheet still always excludes closing entries.
    bs = _get(admin_client, BS_URL, as_at="2027-03-31")
    assert _dec(bs["totals"]["total_equity"]) == Decimal("0")
    assert _dec(bs["totals"]["profit_for_period_to_date"]) == Decimal("400.00")


# ---------------------------------------------------------------------------
# R2R-44: as-of dates, balancing, comparatives
# ---------------------------------------------------------------------------


def test_R2R_44_financial_reports_support_as_of_date(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    _trade(
        reporting_session,
        sale_date=date(2026, 4, 10),
        expense_date=date(2026, 4, 20),
    )
    tb_early = _get(admin_client, TB_URL, as_at="2026-04-15")
    assert _dec(tb_early["totals"]["total_debit"]) == Decimal("1000.00")
    tb_late = _get(admin_client, TB_URL, as_at="2026-04-30")
    assert _dec(tb_late["totals"]["total_debit"]) == Decimal("1600.00")

    bs_early = _get(admin_client, BS_URL, as_at="2026-04-15")
    assert _dec(bs_early["totals"]["total_assets"]) == Decimal("1000.00")
    assert _dec(bs_early["totals"]["profit_for_period_to_date"]) == Decimal("1000.00")
    bs_late = _get(admin_client, BS_URL, as_at="2026-04-30")
    assert _dec(bs_late["totals"]["total_assets"]) == Decimal("400.00")
    assert _dec(bs_late["totals"]["profit_for_period_to_date"]) == Decimal("400.00")

    pl_early = _get(admin_client, PL_URL, from_date="2026-04-01", to_date="2026-04-15")
    assert _dec(pl_early["totals"]["profit_for_period"]) == Decimal("1000.00")
    pl_late = _get(admin_client, PL_URL, from_date="2026-04-01", to_date="2026-04-30")
    assert _dec(pl_late["totals"]["profit_for_period"]) == Decimal("400.00")


def test_trial_balance_balances_and_balance_sheet_ties_with_cye(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    _trade(reporting_session)
    tb = _get(admin_client, TB_URL, as_at="2026-04-30")
    assert _dec(tb["totals"]["total_debit"]) == _dec(tb["totals"]["total_credit"])

    bs = _get(admin_client, BS_URL, as_at="2026-04-30")
    totals = bs["totals"]
    assert _dec(totals["total_assets"]) == Decimal("400.00")
    assert _dec(totals["profit_for_period_to_date"]) == Decimal("400.00")
    assert _dec(totals["total_assets"]) == (
        _dec(totals["total_liabilities"])
        + _dec(totals["total_equity"])
        + _dec(totals["profit_for_period_to_date"])
    )
    assert _dec(totals["total_liabilities_and_equity"]) == Decimal("400.00")
    cye_row = _named_row(bs, "Profit for the period to date")
    assert _dec(cye_row["amount"]) == Decimal("400.00")
    assert _dec(_named_row(bs, "Total assets")["amount"]) == Decimal("400.00")

    pl = _get(admin_client, PL_URL, from_date="2026-04-01", to_date="2026-04-30")
    assert _dec(_named_row(pl, "Total income")["amount"]) == Decimal("1000.00")
    assert _dec(_named_row(pl, "Total expenses")["amount"]) == Decimal("600.00")
    assert _dec(_named_row(pl, "Profit for the period")["amount"]) == Decimal("400.00")


def test_header_rollup_rolls_descendants_into_subtotal(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    revenue = _manual(reporting_session, "4100")
    header = _account(reporting_session, "1000", "ASSET", is_header=True)
    child_a = _account(reporting_session, "1001", "ASSET", parent_id=header.id)
    child_b = _account(reporting_session, "1002", "ASSET", parent_id=header.id)
    _post(reporting_session, [_line(child_a, debit="100.00"), _line(revenue, credit="100.00")])
    _post(
        reporting_session,
        [_line(child_b, debit="50.00"), _line(revenue, credit="50.00")],
        document_date=date(2026, 4, 11),
    )
    tb = _get(admin_client, TB_URL, as_at="2026-04-30")
    header_row = _account_row(tb, "1000")
    assert header_row["row_kind"] == "SUBTOTAL"
    assert header_row["depth"] == 0
    assert _dec(header_row["debit"]) == Decimal("150.00")
    child_row = _account_row(tb, "1001")
    assert child_row["row_kind"] == "DETAIL"
    assert child_row["depth"] == 1
    # Grand totals count own lines once (150, not 150 + 150 again).
    assert _dec(tb["totals"]["total_debit"]) == Decimal("150.00")
    bs = _get(admin_client, BS_URL, as_at="2026-04-30")
    assert _dec(_account_row(bs, "1000")["amount"]) == Decimal("150.00")
    assert _dec(bs["totals"]["total_assets"]) == Decimal("150.00")


def test_profit_loss_comparatives_prior_year(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy_from_2025(reporting_session)
    _trade(
        reporting_session,
        sale="800.00",
        expense="500.00",
        sale_date=date(2025, 4, 10),
        expense_date=date(2025, 4, 11),
    )
    _trade(
        reporting_session,
        sale="1000.00",
        expense="600.00",
        sale_date=date(2026, 4, 10),
        expense_date=date(2026, 4, 11),
    )
    pl = _get(
        admin_client,
        PL_URL,
        from_date="2026-04-01",
        to_date="2026-04-30",
        show_comparatives="true",
    )
    assert pl["meta"]["comparative_from_date"] == "2025-04-01"
    assert pl["meta"]["comparative_to_date"] == "2025-04-30"
    totals = pl["totals"]
    assert _dec(totals["income_total"]) == Decimal("1000.00")
    assert _dec(totals["comparative_income_total"]) == Decimal("800.00")
    assert _dec(totals["comparative_expenses_total"]) == Decimal("500.00")
    assert _dec(totals["comparative_profit_for_period"]) == Decimal("300.00")
    revenue_row = _account_row(pl, "4100T")
    assert _dec(revenue_row["amount"]) == Decimal("1000.00")
    assert _dec(revenue_row["comparative_amount"]) == Decimal("800.00")


def test_balance_sheet_comparatives_prior_year(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy_from_2025(reporting_session)
    _trade(
        reporting_session,
        sale="800.00",
        expense="500.00",
        sale_date=date(2025, 4, 10),
        expense_date=date(2025, 4, 11),
    )
    _trade(
        reporting_session,
        sale="1000.00",
        expense="600.00",
        sale_date=date(2026, 4, 10),
        expense_date=date(2026, 4, 11),
    )
    bs = _get(admin_client, BS_URL, as_at="2026-04-30", show_comparatives="true")
    assert bs["meta"]["comparative_as_at"] == "2025-04-30"
    totals = bs["totals"]
    # Cumulative: 2025 net cash 300 + 2026 net cash 400.
    assert _dec(totals["total_assets"]) == Decimal("700.00")
    assert _dec(totals["profit_for_period_to_date"]) == Decimal("700.00")
    assert _dec(totals["comparative_total_assets"]) == Decimal("300.00")
    assert _dec(totals["comparative_profit_for_period_to_date"]) == Decimal("300.00")
    assert _dec(totals["comparative_total_assets"]) == (
        _dec(totals["comparative_total_liabilities"])
        + _dec(totals["comparative_total_equity"])
        + _dec(totals["comparative_profit_for_period_to_date"])
    )
    cash_row = _account_row(bs, "1100T")
    assert _dec(cash_row["amount"]) == Decimal("700.00")
    assert _dec(cash_row["comparative_amount"]) == Decimal("300.00")


def test_comparatives_feb29_shifts_to_feb28_with_labels(
    admin_client: TestClient, reporting_session: Session
) -> None:
    bs = _get(admin_client, BS_URL, as_at="2028-02-29", show_comparatives="true")
    assert bs["meta"]["comparative_as_at"] == "2027-02-28"
    pl = _get(
        admin_client,
        PL_URL,
        from_date="2028-02-29",
        to_date="2028-02-29",
        show_comparatives="true",
    )
    assert pl["meta"]["comparative_from_date"] == "2027-02-28"
    assert pl["meta"]["comparative_to_date"] == "2027-02-28"


def test_default_profit_loss_period_uses_current_fiscal_period(
    admin_client: TestClient, reporting_session: Session
) -> None:
    today = date.today()
    period = FiscalCalendarService(reporting_session).period_containing(today)
    if period is None:
        FiscalCalendarService(reporting_session).generate_fiscal_year(
            today.month, actor="admin", today=today
        )
        reporting_session.commit()
        period = FiscalCalendarService(reporting_session).period_containing(today)
    assert period is not None
    pl = _get(admin_client, PL_URL)
    assert pl["meta"]["from_date"] == period.start_date.isoformat()
    assert pl["meta"]["to_date"] == period.end_date.isoformat()


# ---------------------------------------------------------------------------
# DIM-07: dimension group / filter modes
# ---------------------------------------------------------------------------


def _dimensioned_trade(session: Session) -> tuple[Dimension, dict[str, DimensionValue]]:
    dimension, values = _dimension(session)
    cash = _manual(session, "1100")
    revenue = _manual(session, "4100")
    expense = _manual(session, "5100")
    map_a = _dim_map(dimension, values["A"])
    _post(
        session,
        [
            _line(cash, debit="1000.00", dimensions=map_a),
            _line(revenue, credit="1000.00", dimensions=map_a),
        ],
    )
    _post(
        session,
        [
            _line(expense, debit="250.00", dimensions=map_a),
            _line(cash, credit="250.00", dimensions=map_a),
        ],
        document_date=date(2026, 4, 11),
    )
    _post(
        session,
        [_line(cash, debit="300.00"), _line(revenue, credit="300.00")],
        document_date=date(2026, 4, 12),
    )
    return dimension, values


def test_DIM_07_pnl_groups_by_dimension(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    dimension, _values = _dimensioned_trade(reporting_session)
    pl = _get(
        admin_client,
        PL_URL,
        from_date="2026-04-01",
        to_date="2026-04-30",
        dimension_id=str(dimension.id),
        dimension_mode="group",
    )
    buckets = _bucket_totals(pl)
    assert set(buckets) == {"A", "UNASSIGNED"}
    assert _dec(buckets["A"]["income_total"]) == Decimal("1000.00")
    assert _dec(buckets["A"]["expenses_total"]) == Decimal("250.00")
    assert _dec(buckets["A"]["profit_for_period"]) == Decimal("750.00")
    assert _dec(buckets["UNASSIGNED"]["income_total"]) == Decimal("300.00")
    assert _dec(buckets["UNASSIGNED"]["profit_for_period"]) == Decimal("300.00")
    # Group totals reconcile to the undimensioned report.
    undimensioned = _get(admin_client, PL_URL, from_date="2026-04-01", to_date="2026-04-30")
    assert _dec(pl["totals"]["income_total"]) == _dec(undimensioned["totals"]["income_total"])
    assert _dec(pl["totals"]["profit_for_period"]) == _dec(
        undimensioned["totals"]["profit_for_period"]
    )
    assert _dec(pl["totals"]["income_total"]) == Decimal("1300.00")
    revenue_a = _account_row(pl, "4100T", label="A")
    assert revenue_a["dimension_value_code"] == "A"
    assert _dec(revenue_a["amount"]) == Decimal("1000.00")
    assert _account_row(pl, "4100T", label="UNASSIGNED")["dimension_value_id"] is None


def test_DIM_07_trial_balance_groups_by_dimension(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    dimension, _values = _dimensioned_trade(reporting_session)
    tb = _get(
        admin_client,
        TB_URL,
        as_at="2026-04-30",
        dimension_id=str(dimension.id),
        dimension_mode="group",
    )
    buckets = _bucket_totals(tb)
    assert _dec(buckets["A"]["total_debit"]) == Decimal("1250.00")
    assert _dec(buckets["A"]["total_credit"]) == Decimal("1250.00")
    assert _dec(buckets["UNASSIGNED"]["total_debit"]) == Decimal("300.00")
    assert _dec(buckets["UNASSIGNED"]["total_credit"]) == Decimal("300.00")
    undimensioned = _get(admin_client, TB_URL, as_at="2026-04-30")
    assert _dec(tb["totals"]["total_debit"]) == _dec(undimensioned["totals"]["total_debit"])
    assert _dec(tb["totals"]["total_debit"]) == Decimal("1550.00")


def test_DIM_07_balance_sheet_groups_by_dimension(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    dimension, _values = _dimensioned_trade(reporting_session)
    bs = _get(
        admin_client,
        BS_URL,
        as_at="2026-04-30",
        dimension_id=str(dimension.id),
        dimension_mode="group",
    )
    buckets = _bucket_totals(bs)
    assert _dec(buckets["A"]["total_assets"]) == Decimal("750.00")
    assert _dec(buckets["A"]["profit_for_period_to_date"]) == Decimal("750.00")
    assert _dec(buckets["UNASSIGNED"]["total_assets"]) == Decimal("300.00")
    assert _dec(buckets["UNASSIGNED"]["profit_for_period_to_date"]) == Decimal("300.00")
    for bucket in buckets.values():
        assert _dec(bucket["total_assets"]) == (
            _dec(bucket["total_liabilities"])
            + _dec(bucket["total_equity"])
            + _dec(bucket["profit_for_period_to_date"])
        )
    undimensioned = _get(admin_client, BS_URL, as_at="2026-04-30")
    assert _dec(bs["totals"]["total_assets"]) == _dec(undimensioned["totals"]["total_assets"])
    assert _dec(bs["totals"]["profit_for_period_to_date"]) == Decimal("1050.00")


def test_DIM_07_dimension_filter_mode_selects_one_bucket(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    dimension, values = _dimensioned_trade(reporting_session)
    value_a = str(values["A"].id)
    pl = _get(
        admin_client,
        PL_URL,
        from_date="2026-04-01",
        to_date="2026-04-30",
        dimension_id=str(dimension.id),
        dimension_mode="filter",
        dimension_value_id=value_a,
    )
    assert _dec(pl["totals"]["profit_for_period"]) == Decimal("750.00")
    assert all(row["dimension_value_code"] == "A" for row in pl["data"])
    tb = _get(
        admin_client,
        TB_URL,
        as_at="2026-04-30",
        dimension_mode="filter",
        dimension_value_id=value_a,
    )
    assert _dec(tb["totals"]["total_debit"]) == Decimal("1250.00")
    assert _dec(tb["totals"]["total_credit"]) == Decimal("1250.00")
    bs = _get(
        admin_client,
        BS_URL,
        as_at="2026-04-30",
        dimension_mode="filter",
        dimension_value_id=value_a,
    )
    assert _dec(bs["totals"]["total_assets"]) == Decimal("750.00")
    assert _dec(bs["totals"]["profit_for_period_to_date"]) == Decimal("750.00")


def test_dimension_matrix_groups_by_value_id_not_code(
    reporting_session: Session,
) -> None:
    """A renamed value must not split its bucket (grouping is by ID)."""
    _fy(reporting_session)
    dimension, values = _dimensioned_trade(reporting_session)
    value_a = values["A"]
    stored = reporting_session.get(DimensionValue, value_a.id)
    assert stored is not None
    stored.code = "A2"
    reporting_session.commit()
    rows = DimensionReportingService(reporting_session).account_dimension_matrix(
        dimension_id=dimension.id, as_at=APR_30
    )
    a_rows = [row for row in rows if row.dimension_value_id == value_a.id]
    # Cash (1000 Dr spans both journals with A) and revenue/expense: one row each.
    assert len(a_rows) == 3
    assert all(row.dimension_value_id == value_a.id for row in a_rows)


# ---------------------------------------------------------------------------
# Zero rows, inactive accounts, flipped headers, pagination
# ---------------------------------------------------------------------------


def test_zero_rows_hidden_unless_show_zeros(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    _trade(reporting_session)
    untouched = _account(reporting_session, "6010", "EXPENSE")

    def _all_rows(url: str, **params: Any) -> dict[str, Any]:
        # Issue 112 seeds 105 accounts, so a show_zeros report no longer
        # fits the first page (100 rows max): page through every row.
        collected: list[dict[str, Any]] = []
        body: dict[str, Any] = {}
        page = 1
        while True:
            body = _get(admin_client, url, page_size=100, page=page, **params)
            collected.extend(body["data"])
            if len(collected) >= body["pagination"]["total"]:
                break
            page += 1
        return {**body, "data": collected}

    tb_default = _get(admin_client, TB_URL, as_at="2026-04-30")
    assert not [row for row in tb_default["data"] if row["account_code"] == "6010"]
    tb_zeros = _all_rows(TB_URL, as_at="2026-04-30", show_zeros="true")
    zero_row = _account_row(tb_zeros, "6010")
    assert _dec(zero_row["debit"]) == Decimal("0")
    pl_default = _get(admin_client, PL_URL, from_date="2026-04-01", to_date="2026-04-30")
    assert not [row for row in pl_default["data"] if row["account_code"] == "6010"]
    pl_zeros = _all_rows(
        PL_URL,
        from_date="2026-04-01",
        to_date="2026-04-30",
        show_zeros="true",
    )
    assert _dec(_account_row(pl_zeros, "6010")["amount"]) == Decimal("0")
    _ = untouched


def test_inactive_account_with_balance_is_included(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    revenue = _manual(reporting_session, "4100")
    dormant = _account(reporting_session, "1009", "ASSET")
    _post(
        reporting_session,
        [_line(dormant, debit="50.00"), _line(revenue, credit="50.00")],
    )
    AccountService(reporting_session).update(actor="test", account_id=dormant.id, is_active=False)
    reporting_session.commit()
    tb = _get(admin_client, TB_URL, as_at="2026-04-30")
    assert _dec(_account_row(tb, "1009")["debit"]) == Decimal("50.00")
    bs = _get(admin_client, BS_URL, as_at="2026-04-30")
    assert _dec(_account_row(bs, "1009")["amount"]) == Decimal("50.00")


def test_header_flipped_account_own_lines_still_count(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    revenue = _manual(reporting_session, "4100")
    account = _account(reporting_session, "1003", "ASSET")
    _post(
        reporting_session,
        [_line(account, debit="70.00"), _line(revenue, credit="70.00")],
    )
    AccountService(reporting_session).update(actor="test", account_id=account.id, is_header=True)
    reporting_session.commit()
    tb = _get(admin_client, TB_URL, as_at="2026-04-30")
    row = _account_row(tb, "1003")
    assert row["row_kind"] == "SUBTOTAL"
    assert _dec(row["debit"]) == Decimal("70.00")
    assert _dec(tb["totals"]["total_debit"]) == Decimal("70.00")
    assert _dec(tb["totals"]["total_debit"]) == _dec(tb["totals"]["total_credit"])
    bs = _get(admin_client, BS_URL, as_at="2026-04-30")
    assert _dec(_account_row(bs, "1003")["amount"]) == Decimal("70.00")
    assert _dec(bs["totals"]["total_assets"]) == Decimal("70.00")


def test_pagination_slices_rows_but_totals_are_full_set(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    _trade(reporting_session)
    page_one = _get(admin_client, TB_URL, as_at="2026-04-30", page=1, page_size=2)
    page_two = _get(admin_client, TB_URL, as_at="2026-04-30", page=2, page_size=2)
    assert len(page_one["data"]) == 2
    assert len(page_two["data"]) == 1  # three active accounts in this world
    assert page_one["pagination"]["total"] == 3
    # Totals are the full-set own-line sums on every page, not the page slice.
    assert _dec(page_one["totals"]["total_debit"]) == Decimal("1600.00")
    assert _dec(page_two["totals"]["total_debit"]) == Decimal("1600.00")
    assert _dec(page_one["totals"]["total_credit"]) == Decimal("1600.00")
    codes_one = {row["account_code"] for row in page_one["data"]}
    codes_two = {row["account_code"] for row in page_two["data"]}
    assert codes_one.isdisjoint(codes_two)


# ---------------------------------------------------------------------------
# Audit, permissions, validation
# ---------------------------------------------------------------------------


def test_financial_report_runs_are_audited(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    _fy(reporting_session)
    _trade(reporting_session)
    _get(admin_client, TB_URL, as_at="2026-04-30")
    _get(admin_client, PL_URL, from_date="2026-04-01", to_date="2026-04-30")
    _get(admin_client, BS_URL, as_at="2026-04-30")
    reporting_session.expire_all()
    events = list(
        reporting_session.execute(
            select(AuditEvent).where(
                AuditEvent.action == "report.financial_run",
                AuditEvent.entity_type == "report",
            )
        )
        .scalars()
        .all()
    )
    by_key = {event.entity_id: event for event in events}
    assert {"trial_balance", "profit_loss", "balance_sheet"} <= set(by_key)
    assert by_key["trial_balance"].actor == "admin"
    tb_after = by_key["trial_balance"].after_values
    pl_after = by_key["profit_loss"].after_values
    bs_after = by_key["balance_sheet"].after_values
    assert tb_after is not None and pl_after is not None and bs_after is not None
    assert tb_after["as_at"] == "2026-04-30"
    assert tb_after["include_closing"] is False
    assert pl_after["from_date"] == "2026-04-01"
    assert bs_after["as_at"] == "2026-04-30"
    _ = platform_engine


def test_financial_reports_require_financial_view_permission(
    reporting_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    create_user(reporting_session, login="ops-gl", password=PASSWORD, role_codes=["OPERATIONS"])
    create_user(reporting_session, login="finance-gl", password=PASSWORD, role_codes=["FINANCE"])
    sign_in(reporting_client, platform_engine, "ops-gl", PASSWORD)
    for url, params in (
        (TB_URL, {"as_at": "2026-04-30"}),
        (PL_URL, {"from_date": "2026-04-01", "to_date": "2026-04-30"}),
        (BS_URL, {"as_at": "2026-04-30"}),
    ):
        response = reporting_client.get(url, params=params)
        assert response.status_code == 403, (url, response.text)
    sign_in(reporting_client, platform_engine, "finance-gl", PASSWORD)
    response = reporting_client.get(TB_URL, params={"as_at": "2026-04-30"})
    assert response.status_code == 200, response.text


def test_financial_report_dimension_validation_and_ranges_are_422(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _fy(reporting_session)
    dimension, values = _dimension(reporting_session)
    other_dimension, other_values = _dimension(reporting_session, code="PROJ", values=("X1",))
    unknown = str(uuid.uuid4())
    cases = [
        (TB_URL, {"dimension_id": unknown}),
        (TB_URL, {"dimension_value_id": unknown}),
        (TB_URL, {"dimension_mode": "filter", "dimension_id": str(dimension.id)}),
        (
            TB_URL,
            {
                "dimension_id": str(dimension.id),
                "dimension_mode": "group",
                "dimension_value_id": str(values["A"].id),
            },
        ),
        (
            TB_URL,
            {
                "dimension_id": str(other_dimension.id),
                "dimension_value_id": str(values["A"].id),
            },
        ),
        (PL_URL, {"from_date": "2026-04-30", "to_date": "2026-04-01"}),
        (TB_URL, {"dimension_mode": "group"}),
        (TB_URL, {"dimension_mode": "bogus", "dimension_id": str(dimension.id)}),
    ]
    for url, params in cases:
        response = admin_client.get(url, params=params)
        assert response.status_code == 422, (url, params, response.text)
    _ = other_values


def test_R2R_41_profit_loss_gross_profit_subtotal(
    admin_client: TestClient, reporting_session: Session
) -> None:
    """Issue 112: Gross profit = Turnover less Cost of Sales (own lines only)."""
    _fy(reporting_session)
    cash = _manual(reporting_session, "1100")
    revenue = _account(
        reporting_session, "9100", "REVENUE", report_category="TURNOVER", name="Sales 9100"
    )
    cos = _account(
        reporting_session, "9500", "EXPENSE", report_category="COST_OF_SALES", name="COS 9500"
    )
    overhead = _account(
        reporting_session, "9510", "EXPENSE", report_category="OVERHEAD", name="Overhead 9510"
    )
    _post(reporting_session, [_line(cash, debit="1000.00"), _line(revenue, credit="1000.00")])
    _post(
        reporting_session,
        [_line(cos, debit="400.00"), _line(cash, credit="400.00")],
        document_date=date(2026, 4, 11),
    )
    _post(
        reporting_session,
        [_line(overhead, debit="100.00"), _line(cash, credit="100.00")],
        document_date=date(2026, 4, 12),
    )

    pl = _get(admin_client, PL_URL, from_date="2026-04-01", to_date="2026-04-30")
    totals = pl["totals"]
    assert _dec(totals["income_total"]) == Decimal("1000.00")
    assert _dec(totals["turnover_total"]) == Decimal("1000.00")
    assert _dec(totals["cost_of_sales_total"]) == Decimal("400.00")
    assert _dec(totals["gross_profit"]) == Decimal("600.00")
    assert _dec(totals["expenses_total"]) == Decimal("500.00")
    assert _dec(totals["profit_for_period"]) == Decimal("500.00")
    assert _dec(_named_row(pl, "Gross profit")["amount"]) == Decimal("600.00")
    assert _named_row(pl, "Gross profit")["section"] == "GROSS_PROFIT"


def test_R2R_44_balance_sheet_fixed_current_splits(
    admin_client: TestClient, reporting_session: Session
) -> None:
    """Issue 112: balance sheet splits fixed/current and current/long-term."""
    _fy(reporting_session)
    cash = _manual(reporting_session, "1100")  # unset category -> current assets
    revenue = _manual(reporting_session, "4100")
    expense = _manual(reporting_session, "5100")
    fixed = _account(
        reporting_session,
        "9150",
        "ASSET",
        report_category="FIXED_ASSET",
        name="Fixed asset 9150",
    )
    current_liab = _account(
        reporting_session,
        "9200",
        "LIABILITY",
        report_category="CURRENT_LIABILITY",
        name="Current liability 9200",
    )
    long_term = _account(
        reporting_session,
        "9250",
        "LIABILITY",
        report_category="LONG_TERM_LIABILITY",
        name="Long term 9250",
    )
    _post(reporting_session, [_line(cash, debit="1000.00"), _line(revenue, credit="1000.00")])
    _post(
        reporting_session,
        [_line(fixed, debit="300.00"), _line(cash, credit="300.00")],
        document_date=date(2026, 4, 11),
    )
    _post(
        reporting_session,
        [_line(cash, debit="200.00"), _line(current_liab, credit="200.00")],
        document_date=date(2026, 4, 12),
    )
    _post(
        reporting_session,
        [_line(cash, debit="150.00"), _line(long_term, credit="150.00")],
        document_date=date(2026, 4, 13),
    )
    _post(
        reporting_session,
        [_line(expense, debit="400.00"), _line(cash, credit="400.00")],
        document_date=date(2026, 4, 14),
    )

    bs = _get(admin_client, BS_URL, as_at="2026-04-30")
    totals = bs["totals"]
    assert _dec(totals["total_current_assets"]) == Decimal("650.00")
    assert _dec(totals["total_fixed_assets"]) == Decimal("300.00")
    assert _dec(totals["total_assets"]) == Decimal("950.00")
    assert _dec(totals["total_current_assets"]) + _dec(totals["total_fixed_assets"]) == _dec(
        totals["total_assets"]
    )
    assert _dec(totals["total_current_liabilities"]) == Decimal("200.00")
    assert _dec(totals["total_long_term_liabilities"]) == Decimal("150.00")
    assert _dec(totals["total_liabilities"]) == Decimal("350.00")
    assert _dec(_named_row(bs, "Total current assets")["amount"]) == Decimal("650.00")
    assert _dec(_named_row(bs, "Total fixed assets")["amount"]) == Decimal("300.00")
    assert _dec(_named_row(bs, "Total current liabilities")["amount"]) == Decimal("200.00")
    assert _dec(_named_row(bs, "Total long-term liabilities")["amount"]) == Decimal("150.00")
