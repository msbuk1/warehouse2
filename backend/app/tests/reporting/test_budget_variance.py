"""Budget-vs-actual tests (feature 26, R2R-79 and R2R-80)."""

from __future__ import annotations

import random
import uuid
from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.domains.finance.budgets.models import Budget
from app.domains.finance.budgets.services import BudgetRow, BudgetService, dimension_key
from app.domains.finance.ledger.models import FiscalYear, JournalEntry
from app.domains.platform.models import AuditEvent
from app.domains.reporting.budget_variance import BudgetVarianceService, variance_figures
from app.domains.reporting.gl_reports import GlFinancialReportService
from app.tests.identity.conftest import create_user, sign_in
from app.tests.reporting.test_exports import _create_ok, _csv_rows, _download, _run_worker
from app.tests.reporting.test_gl_reports import (
    _account,
    _account_row,
    _closed_year_world,
    _dec,
    _dim_map,
    _dimension,
    _fy,
    _get,
    _line,
    _manual,
    _named_row,
    _post,
    _trade,
)

URL = "/api/v1/reports/financial/budget-vs-actual"
PASSWORD = "variance-password-123"


def _any_version(_current: int) -> None:
    """The If-Match comparison has its own tests."""


def _budget(
    session: Session,
    year: FiscalYear,
    rows: Sequence[tuple[Any, Sequence[str | None], Any]],
    *,
    activate: bool = True,
) -> Budget:
    """``rows`` holds (account, amounts from period 1, dimension pairs)."""

    service = BudgetService(session)
    budget = service.create(actor="test", fiscal_year_id=year.id, name="Plan")
    service.update(
        actor="test",
        budget_id=budget.id,
        check_version=_any_version,
        rows=[
            BudgetRow(
                account.id,
                dimension_key(pairs),
                [
                    None if amount is None else Decimal(amount)
                    for amount in (*amounts, *[None] * (12 - len(amounts)))
                ],
            )
            for account, amounts, pairs in rows
        ],
    )
    if activate:
        service.activate(actor="test", budget_id=budget.id, check_version=_any_version)
    session.commit()
    return budget


def _figures(figures: dict[str, Any]) -> tuple[Any, ...]:
    numbers = (figures[key] for key in ("actual", "budget", "variance", "variance_percentage"))
    return (*(None if value is None else _dec(value) for value in numbers), figures["outcome"])


# ---------------------------------------------------------------------------
# R2R-79: variance, outcome and percentage
# ---------------------------------------------------------------------------


def test_R2R_79_variance_is_actual_minus_budget(
    admin_client: TestClient, reporting_session: Session
) -> None:
    year = _fy(reporting_session)
    _, revenue, expense = _trade(reporting_session)
    _budget(
        reporting_session,
        year,
        [(revenue, ["800.00", "900.00"], ()), (expense, ["500.00", "100.00"], ())],
    )
    body = _get(admin_client, URL, fiscal_year_id=year.id, period_from=1, period_to=2)
    sale = _account_row(body, revenue.code)
    assert _figures(sale["period"]) == (
        Decimal("1000"),
        Decimal("1700"),
        Decimal("-700"),
        Decimal("-41.18"),
        "ADVERSE",
    )
    # May alone has no sale; the year to date still covers April.
    may = _get(admin_client, URL, fiscal_year_id=year.id, period_from=2, period_to=2)
    sale = _account_row(may, revenue.code)
    assert _figures(sale["period"])[:3] == (Decimal("0"), Decimal("900"), Decimal("-900"))
    assert _figures(sale["year_to_date"])[:3] == (Decimal("1000"), Decimal("1700"), Decimal("-700"))
    assert may["meta"]["from_date"] == "2026-05-01"
    assert may["meta"]["to_date"] == "2026-05-31"
    profit = _named_row(may, "Profit for the period")
    assert _figures(profit["year_to_date"]) == (
        Decimal("400"),
        Decimal("1100"),
        Decimal("-700"),
        Decimal("-63.64"),
        "ADVERSE",
    )
    assert may["totals"]["year_to_date_profit"] == profit["year_to_date"]


@pytest.mark.parametrize(
    ("actual", "budget", "income", "outcome"),
    [
        ("120", "100", True, "FAVOURABLE"),
        ("80", "100", True, "ADVERSE"),
        ("120", "100", False, "ADVERSE"),
        ("80", "100", False, "FAVOURABLE"),
        ("100", "100", True, None),
        ("-20", "-50", True, "FAVOURABLE"),
    ],
)
def test_R2R_79_variance_is_favourable_for_revenue_over_budget(
    actual: str, budget: str, income: bool, outcome: str | None
) -> None:
    figures = variance_figures(Decimal(actual), Decimal(budget), higher_is_better=income)
    assert figures.outcome == outcome


def test_R2R_79_percentage_keeps_the_sign_of_the_variance() -> None:
    figures = variance_figures(Decimal("-20"), Decimal("-50"), higher_is_better=True)
    assert (figures.variance, figures.variance_percentage) == (Decimal("30"), Decimal("60.00"))


@pytest.mark.parametrize("budget", [None, Decimal("0")])
def test_R2R_79_variance_percentage_blank_when_budget_is_zero(budget: Decimal | None) -> None:
    figures = variance_figures(Decimal("25"), budget, higher_is_better=False)
    assert figures.budget == budget
    assert figures.variance == Decimal("25")
    assert figures.variance_percentage is None


def test_R2R_79_uses_the_active_budget_unless_another_is_chosen(
    admin_client: TestClient, reporting_session: Session
) -> None:
    year = _fy(reporting_session)
    expense = _manual(reporting_session, "5100")
    active = _budget(reporting_session, year, [(expense, ["10.00"], ())])
    draft = _budget(reporting_session, year, [(expense, ["20.00"], ())], activate=False)
    params = {"fiscal_year_id": year.id, "period_from": 1, "period_to": 1}

    default = _get(admin_client, URL, **params)
    assert default["meta"]["budget_id"] == str(active.id)
    assert _dec(_account_row(default, expense.code)["period"]["budget"]) == Decimal("10")
    chosen = _get(admin_client, URL, **params, budget_id=draft.id)
    assert chosen["meta"]["budget_status"] == "DRAFT"
    assert _dec(_account_row(chosen, expense.code)["period"]["budget"]) == Decimal("20")


def test_R2R_79_covers_whole_periods_and_defaults_to_the_current_one(
    reporting_session: Session,
) -> None:
    year = _fy(reporting_session)
    expense = _manual(reporting_session, "5100")
    _budget(reporting_session, year, [(expense, ["10.00"], ())])
    service = BudgetVarianceService(reporting_session)
    meta = service.variance(today=date(2026, 6, 17)).meta
    assert (meta["period_from"], meta["period_to"]) == (3, 3)
    assert (meta["from_date"], meta["to_date"]) == (date(2026, 6, 1), date(2026, 6, 30))
    # Once the year has gone, its last period is the default.
    meta = service.variance(fiscal_year_id=year.id, today=date(2030, 1, 1)).meta
    assert (meta["period_from"], meta["period_to"]) == (12, 12)


def test_R2R_79_refuses_choices_it_cannot_report(
    admin_client: TestClient, reporting_session: Session
) -> None:
    year = _fy(reporting_session)
    other_year = _fy(reporting_session)
    expense = _manual(reporting_session, "5100")
    draft = _budget(reporting_session, year, [(expense, ["10.00"], ())], activate=False)

    def refused(**params: Any) -> dict[str, Any]:
        response = admin_client.get(URL, params=params)
        assert response.status_code == 422, response.text
        details: dict[str, Any] = response.json()["error"]["details"]
        return details

    assert refused(fiscal_year_id=year.id)["reason"] == "no_active_budget"
    assert (
        refused(fiscal_year_id=other_year.id, budget_id=draft.id)["reason"] == "other_fiscal_year"
    )
    assert refused(budget_id=draft.id, period_from=3, period_to=2)["field"] == "period_from"
    missing = admin_client.get(URL, params={"budget_id": str(uuid.uuid4())})
    assert missing.status_code == 404


# ---------------------------------------------------------------------------
# R2R-80: agrees with the profit and loss, never posts
# ---------------------------------------------------------------------------


def test_R2R_80_account_without_budget_shows_actual(
    admin_client: TestClient, reporting_session: Session
) -> None:
    year = _fy(reporting_session)
    _, revenue, expense = _trade(reporting_session)
    planned_only = _account(reporting_session, "7990", "EXPENSE")
    _budget(reporting_session, year, [(planned_only, ["0.00"], ())])
    body = _get(admin_client, URL, fiscal_year_id=year.id, period_from=1, period_to=1)
    assert _figures(_account_row(body, expense.code)["period"]) == (
        Decimal("600"),
        None,
        Decimal("600"),
        None,
        "ADVERSE",
    )
    # A budget of zero is still a budget, so its account shows.
    assert _figures(_account_row(body, planned_only.code)["period"])[:2] == (0, 0)
    assert _named_row(body, "Total income")["period"]["budget"] is None
    assert {row["account_code"] for row in body["data"] if row["row_kind"] == "DETAIL"} == {
        revenue.code,
        expense.code,
        planned_only.code,
    }


def test_R2R_80_headers_add_up_the_accounts_below(
    admin_client: TestClient, reporting_session: Session
) -> None:
    year = _fy(reporting_session)
    header = _account(reporting_session, "7900", "EXPENSE", is_header=True)
    first = _account(reporting_session, "7910", "EXPENSE", parent_id=header.id)
    second = _account(reporting_session, "7920", "EXPENSE", parent_id=header.id)
    cash = _manual(reporting_session, "1100")
    _post(reporting_session, [_line(first, debit="70.00"), _line(cash, credit="70.00")])
    _budget(reporting_session, year, [(first, ["50.00"], ()), (second, ["30.00"], ())])
    body = _get(admin_client, URL, fiscal_year_id=year.id, period_from=1, period_to=1)
    row = _account_row(body, "7900")
    assert (row["row_kind"], row["depth"]) == ("SUBTOTAL", 0)
    assert _figures(row["period"])[:3] == (Decimal("70"), Decimal("80"), Decimal("-10"))
    assert _account_row(body, "7910")["depth"] == 1
    assert _dec(body["totals"]["period_expenses"]["budget"]) == Decimal("80")


def test_R2R_80_variance_reconciles_to_the_pnl(reporting_session: Session) -> None:
    session = reporting_session
    year = _fy(session)
    dimension, values = _dimension(session)
    cash = _manual(session, "1100")
    header = _account(session, "7900", "EXPENSE", is_header=True)
    accounts = [
        _manual(session, "4100"),
        _account(session, "4910", "REVENUE"),
        _account(session, "7910", "EXPENSE", parent_id=header.id),
        _account(session, "7920", "EXPENSE", parent_id=header.id),
    ]
    picker = random.Random(26)
    choices = [None, *values.values()]
    for _ in range(30):
        amount = f"{picker.randint(1, 99999) / 100:.2f}"
        value = picker.choice(choices)
        debit = picker.random() < 0.5
        day = date(2026, picker.randint(4, 6), picker.randint(1, 28))
        _post(
            session,
            [
                _line(
                    picker.choice(accounts),
                    debit=amount if debit else "0",
                    credit="0" if debit else amount,
                    dimensions=_dim_map(dimension, value) if value else None,
                ),
                _line(cash, debit="0" if debit else amount, credit=amount if debit else "0"),
            ],
            document_date=day,
        )
    rows = [
        (
            account,
            [f"{picker.randint(-9999, 99999) / 100:.2f}" for _ in range(12)],
            [(dimension.id, value.id)] if value else (),
        )
        for account in accounts
        for value in choices
        if picker.random() < 0.7
    ]
    _budget(session, year, rows)

    selections: list[dict[str, Any]] = [
        {},
        {"dimension_id": dimension.id, "dimension_mode": "group"},
        *({"dimension_value_id": value.id} for value in values.values()),
    ]
    grouped_budget = Decimal("0")
    for selection in selections:
        report = BudgetVarianceService(session).variance(
            fiscal_year_id=year.id, period_from=2, period_to=3, **selection
        )
        for start, side_name in ((date(2026, 5, 1), "period"), (date(2026, 4, 1), "year_to_date")):
            pnl = GlFinancialReportService(session).profit_loss(
                from_date=start, to_date=date(2026, 6, 30), **selection
            )
            totals = report.totals
            assert getattr(totals, f"{side_name}_income").actual == pnl.totals.income_total
            assert getattr(totals, f"{side_name}_expenses").actual == pnl.totals.expenses_total
            assert getattr(totals, f"{side_name}_profit").actual == pnl.totals.profit_for_period
            expected = {
                (row.account_id, row.account_name, row.dimension_bucket_label): row.amount
                for row in pnl.rows
                # Issue 112: the P&L gained a Gross profit computed subtotal
                # that budget-vs-actual does not present.
                if row.account_name != "Gross profit"
            }
            shown = {
                (row.account_id, row.account_name, row.dimension_bucket_label): getattr(
                    row, side_name
                )
                for row in report.rows
            }
            for key, expected_amount in expected.items():
                # The profit and loss may hold a bucket that nets to nothing.
                assert shown[key].actual == expected_amount, key
            for key, figures in shown.items():
                assert figures.actual == expected.get(key, Decimal("0")), key
                assert figures.variance == figures.actual - (figures.budget or Decimal("0"))
        # Accounts add up to the section totals, for budget and variance alike.
        for section, total in (("INCOME", "income"), ("EXPENSES", "expenses")):
            leaves = [r for r in report.rows if r.row_kind == "DETAIL" and r.section == section]
            figures = getattr(report.totals, f"year_to_date_{total}")
            assert sum(r.year_to_date.budget or 0 for r in leaves) == (figures.budget or 0)
            assert sum(r.year_to_date.variance for r in leaves) == figures.variance
        if selection.get("dimension_mode") == "group":
            grouped_budget = report.totals.period_profit.budget or Decimal("0")
        elif not selection:
            whole_budget = report.totals.period_profit.budget
    assert grouped_budget == whole_budget


def test_R2R_80_closing_entries_are_left_out(
    admin_client: TestClient, reporting_session: Session
) -> None:
    year = _closed_year_world(reporting_session)
    expense = _manual(reporting_session, "5100")
    _budget(reporting_session, year, [(expense, ["500.00"], ())])
    body = _get(admin_client, URL, fiscal_year_id=year.id, period_from=1, period_to=12)
    assert _dec(body["totals"]["period_profit"]["actual"]) == Decimal("400")


def test_R2R_80_running_the_report_posts_nothing(
    admin_client: TestClient, reporting_session: Session
) -> None:
    year = _fy(reporting_session)
    _, revenue, _ = _trade(reporting_session)
    _budget(reporting_session, year, [(revenue, ["1.00"], ())])
    journals = select(func.count()).select_from(JournalEntry)
    before = reporting_session.execute(journals).scalar_one()
    _get(admin_client, URL, fiscal_year_id=year.id, period_from=1, period_to=1)
    assert reporting_session.execute(journals).scalar_one() == before
    runs = reporting_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "report.financial_run",
            AuditEvent.entity_id == "budget_vs_actual",
        )
    ).scalars()
    assert [run.after_values["period_to"] for run in runs if run.after_values] == [1]


# ---------------------------------------------------------------------------
# Permissions, paging and export
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("missing", ["reports:financial:view", "accounting:budget:view"])
def test_report_and_export_need_both_permissions(
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    missing: str,
) -> None:
    held = {"reports:financial:view", "accounting:budget:view", "reports:export"} - {missing}
    create_user(reporting_session, login="reader", password=PASSWORD, permission_codes=sorted(held))
    reporting_session.commit()
    sign_in(reporting_client, platform_engine, "reader", PASSWORD)
    assert reporting_client.get(URL).status_code == 403
    response = reporting_client.post(
        "/api/v1/reports/exports",
        json={"report_key": "budget_vs_actual", "params": {}},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert response.status_code == 403
    assert response.json()["error"]["details"]["required_scope"] == missing


def test_totals_cover_every_page(admin_client: TestClient, reporting_session: Session) -> None:
    year = _fy(reporting_session)
    accounts = [_account(reporting_session, f"79{n:02}", "EXPENSE") for n in range(10, 15)]
    _budget(reporting_session, year, [(account, ["5.00"], ()) for account in accounts])
    params = {"fiscal_year_id": year.id, "period_from": 1, "period_to": 1, "page_size": 3}
    first, second = (_get(admin_client, URL, **params, page=page) for page in (1, 2))
    assert len(first["data"]) == 3
    assert first["pagination"]["total"] == 8  # five accounts, two totals and the profit
    assert first["totals"] == second["totals"]
    assert _dec(first["totals"]["period_expenses"]["budget"]) == Decimal("25")


def test_export_holds_the_same_figures_as_the_screen(
    app: FastAPI,
    admin_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    year = _fy(reporting_session)
    _, revenue, _ = _trade(reporting_session)
    _budget(reporting_session, year, [(revenue, ["800.00"], ())])
    params = {"fiscal_year_id": str(year.id), "period_from": 1, "period_to": 1}
    created = _create_ok(admin_client, "budget_vs_actual", params)
    _run_worker(app, platform_engine)
    rows = _csv_rows(_download(admin_client, created["export_id"]), "budget_vs_actual")
    screen = _get(admin_client, URL, **params)
    assert len(rows) == screen["pagination"]["total"]
    sale = next(row for row in rows if row["account_code"] == revenue.code)
    assert (sale["period_actual"], sale["period_budget"]) == ("1000.00", "800.00")
    assert (sale["ytd_variance"], sale["ytd_variance_percentage"]) == ("200.00", "25")
    assert sale["period_outcome"] == "FAVOURABLE"
    cost = next(row for row in rows if row["account_code"] == "5100T")
    assert (cost["period_budget"], cost["period_variance_percentage"]) == ("", "")
