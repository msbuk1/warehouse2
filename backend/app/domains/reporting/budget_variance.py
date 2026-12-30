"""Budget-vs-actual report (feature 26, R2R-79 and R2R-80).

The actuals come from the same matrix, bucket rules and account tree as the
profit and loss report, so the two agree for the same periods and dimension
filter. The budget side is added to that tree. Nothing here writes.

Every figure is in the account's normal balance. A blank budget is ``None``,
which is different from a budget of zero. For the variance a blank budget
counts as nothing, so the variances still add up to the totals.
"""

from __future__ import annotations

import builtins
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import select

from app.core.errors import UnprocessableError
from app.domains.finance.budgets.models import Budget
from app.domains.finance.budgets.services import BudgetAmount, BudgetService
from app.domains.finance.ledger.models import Account, AccountingPeriod, FiscalYear
from app.domains.platform.money import HUNDRED, ZERO, round_line_money
from app.domains.reporting.gl_reports import (
    DimensionBucket,
    DimensionSelection,
    GlFinancialReportService,
)

type _Amounts = dict[uuid.UUID, Decimal]

_ONE = Decimal("1")


@dataclass(frozen=True)
class VarianceFigures:
    """One budget, actual and variance set."""

    actual: Decimal
    budget: Decimal | None
    variance: Decimal
    variance_percentage: Decimal | None
    outcome: str | None  # FAVOURABLE | ADVERSE | None when there is no variance


@dataclass(frozen=True)
class VarianceRow:
    account_id: uuid.UUID | None
    account_code: str | None
    account_name: str
    account_type: str | None
    row_kind: str  # DETAIL | SUBTOTAL | SECTION_TOTAL | COMPUTED
    section: str | None
    depth: int
    dimension_value_id: uuid.UUID | None
    dimension_value_code: str | None
    dimension_value_name: str | None
    dimension_bucket_label: str | None
    period: VarianceFigures
    year_to_date: VarianceFigures


@dataclass(frozen=True)
class VarianceTotals:
    """Income, expenses and profit over every bucket."""

    period_income: VarianceFigures
    period_expenses: VarianceFigures
    period_profit: VarianceFigures
    year_to_date_income: VarianceFigures
    year_to_date_expenses: VarianceFigures
    year_to_date_profit: VarianceFigures


@dataclass(frozen=True)
class VarianceResult:
    rows: builtins.list[VarianceRow]
    totals: VarianceTotals
    meta: dict[str, Any]


@dataclass(frozen=True)
class _Side:
    """Each account's own actual and budget over one range of periods."""

    actual: _Amounts
    budget: _Amounts

    def total(self, accounts: Iterable[Account]) -> tuple[Decimal, Decimal | None]:
        ids = [account.id for account in accounts]
        return (
            sum((self.actual.get(account_id, ZERO) for account_id in ids), ZERO),
            _sum_or_blank(self.budget.get(account_id) for account_id in ids),
        )


def _sum_or_blank(amounts: Iterable[Decimal | None]) -> Decimal | None:
    present = [amount for amount in amounts if amount is not None]
    return sum(present, ZERO) if present else None


def variance_figures(
    actual: Decimal, budget: Decimal | None, *, higher_is_better: bool
) -> VarianceFigures:
    """Variance is actual minus budget; income over budget is favourable (R2R-79)."""

    planned = budget if budget is not None else ZERO
    variance = actual - planned
    outcome = None
    if variance != ZERO:
        outcome = "FAVOURABLE" if (variance > ZERO) == higher_is_better else "ADVERSE"
    return VarianceFigures(
        actual=actual,
        budget=budget,
        variance=variance,
        # Divided by the size of the budget, so the sign matches the variance.
        variance_percentage=(
            round_line_money(variance * HUNDRED / abs(planned)) if planned != ZERO else None
        ),
        outcome=outcome,
    )


def _roll_up(accounts: Iterable[Account], own: Mapping[uuid.UUID, Decimal]) -> _Amounts:
    """Add each account's own amount to itself and to every account above it."""

    parents = {account.id: account.parent_id for account in accounts}
    rolled: _Amounts = {}
    for account_id, amount in own.items():
        current: uuid.UUID | None = account_id
        seen: builtins.set[uuid.UUID] = set()
        while current is not None and current in parents and current not in seen:
            seen.add(current)
            rolled[current] = rolled.get(current, ZERO) + amount
            current = parents[current]
    return rolled


class BudgetVarianceService(GlFinancialReportService):
    """Compares one budget version with the profit and loss actuals."""

    def variance(
        self,
        *,
        fiscal_year_id: uuid.UUID | None = None,
        budget_id: uuid.UUID | None = None,
        period_from: int | None = None,
        period_to: int | None = None,
        show_zeros: bool = False,
        dimension_id: uuid.UUID | None = None,
        dimension_mode: str | None = None,
        dimension_value_id: uuid.UUID | None = None,
        today: date | None = None,
    ) -> VarianceResult:
        budget = self._resolve_budget(fiscal_year_id, budget_id, today or date.today())
        first, last, year_start = self._resolve_periods(
            budget, period_from, period_to, today or date.today()
        )
        selection = self.resolve_dimension(
            dimension_id=dimension_id,
            dimension_mode=dimension_mode,
            dimension_value_id=dimension_value_id,
        )
        accounts = [a for a in self._load_accounts() if a.account_type in {"REVENUE", "EXPENSE"}]
        revenue = [a for a in accounts if a.account_type == "REVENUE"]
        expenses = [a for a in accounts if a.account_type == "EXPENSE"]

        account_ids = [a.id for a in accounts]
        period_matrix = self._matrix(
            selection, account_ids=account_ids, from_date=first.start_date, to_date=last.end_date
        )
        year_matrix = self._matrix(
            selection, account_ids=account_ids, from_date=year_start, to_date=last.end_date
        )
        planned = [
            line
            for line in BudgetService(self._session).amounts(budget)
            if line.period_number <= last.period_number and _in_selection(line, selection)
        ]
        buckets = self._buckets(
            selection,
            {row.dimension_value_id for row in year_matrix}
            | {_bucket_value(line, selection) for line in planned},
        )

        rows: builtins.list[VarianceRow] = []
        grand: dict[str, builtins.list[tuple[Decimal, Decimal | None]]] = {
            key: [] for key in ("period_income", "period_expenses", "ytd_income", "ytd_expenses")
        }
        for bucket in buckets:
            value_id = bucket.dimension_value_id
            lines = [line for line in planned if _bucket_value(line, selection) == value_id]
            sides = (
                _Side(
                    self._actual_by_account(accounts, self._own_map(period_matrix, value_id)),
                    _budget_by_account(
                        line for line in lines if line.period_number >= first.period_number
                    ),
                ),
                _Side(
                    self._actual_by_account(accounts, self._own_map(year_matrix, value_id)),
                    _budget_by_account(lines),
                ),
            )
            rows.extend(self._section(revenue, sides, bucket, "INCOME", show_zeros))
            rows.extend(self._section(expenses, sides, bucket, "EXPENSES", show_zeros))
            income = [side.total(revenue) for side in sides]
            cost = [side.total(expenses) for side in sides]
            grand["period_income"].append(income[0])
            grand["ytd_income"].append(income[1])
            grand["period_expenses"].append(cost[0])
            grand["ytd_expenses"].append(cost[1])
            rows.append(
                self._variance_row(
                    bucket,
                    name="Profit for the period",
                    account_type=None,
                    row_kind="COMPUTED",
                    section="PROFIT",
                    period=_profit(income[0], cost[0]),
                    year_to_date=_profit(income[1], cost[1]),
                )
            )

        year = budget.fiscal_year
        return VarianceResult(
            rows=rows,
            totals=_grand_totals(grand),
            meta={
                **self._meta_base("budget_vs_actual", selection, show_zeros),
                "fiscal_year_id": year.id,
                "budget_id": budget.id,
                "budget_name": budget.name,
                "budget_version_number": budget.version_number,
                "budget_status": budget.status,
                "period_from": first.period_number,
                "period_to": last.period_number,
                "from_date": first.start_date,
                "to_date": last.end_date,
                "year_start_date": year_start,
            },
        )

    # -- parameters ----------------------------------------------------------

    def _resolve_budget(
        self, fiscal_year_id: uuid.UUID | None, budget_id: uuid.UUID | None, today: date
    ) -> Budget:
        """The chosen version, or the active budget of the year (R2R-79)."""

        if budget_id is not None:
            budget = BudgetService(self._session).get(budget_id)
            if fiscal_year_id is not None and budget.fiscal_year_id != fiscal_year_id:
                raise UnprocessableError(
                    "The chosen budget belongs to another fiscal year.",
                    details={"field": "budget_id", "reason": "other_fiscal_year"},
                )
            return budget
        if fiscal_year_id is None:
            fiscal_year_id = self._session.execute(
                select(FiscalYear.id)
                .where(FiscalYear.start_date <= today, FiscalYear.end_date >= today)
                .limit(1)
            ).scalar_one_or_none()
            if fiscal_year_id is None:
                raise UnprocessableError(
                    "There is no fiscal year for today. Choose a fiscal year.",
                    details={"field": "fiscal_year_id"},
                )
        active = self._session.execute(
            select(Budget).where(Budget.fiscal_year_id == fiscal_year_id, Budget.status == "ACTIVE")
        ).scalar_one_or_none()
        if active is None:
            raise UnprocessableError(
                "This fiscal year has no active budget. Choose a budget version.",
                details={"field": "budget_id", "reason": "no_active_budget"},
            )
        return active

    def _resolve_periods(
        self, budget: Budget, period_from: int | None, period_to: int | None, today: date
    ) -> tuple[AccountingPeriod, AccountingPeriod, date]:
        """Whole periods of the budget's year; the current one unless chosen."""

        periods = {
            period.period_number: period
            for period in self._session.execute(
                select(AccountingPeriod)
                .where(AccountingPeriod.fiscal_year_id == budget.fiscal_year_id)
                .order_by(AccountingPeriod.period_number)
            ).scalars()
        }
        if period_to is None:
            current = [
                number
                for number, period in periods.items()
                if period.start_date <= today <= period.end_date
            ]
            period_to = max(current or periods, default=0)
            if period_from is not None:
                period_to = max(period_to, period_from)
        if period_from is None:
            period_from = period_to
        for field, number in (("period_from", period_from), ("period_to", period_to)):
            if number not in periods:
                raise UnprocessableError(
                    "The fiscal year has no such period.", details={"field": field}
                )
        if period_from > period_to:
            raise UnprocessableError(
                "The first period must not be after the last.", details={"field": "period_from"}
            )
        return periods[period_from], periods[period_to], periods[min(periods)].start_date

    # -- rows ----------------------------------------------------------------

    def _actual_by_account(
        self, accounts: Iterable[Account], own: dict[uuid.UUID, tuple[Decimal, Decimal]]
    ) -> _Amounts:
        return {account.id: self._presented(account, own) for account in accounts}

    def _section(
        self,
        accounts: builtins.list[Account],
        sides: tuple[_Side, _Side],
        bucket: DimensionBucket,
        section: str,
        show_zeros: bool,
    ) -> builtins.list[VarianceRow]:
        """The section's accounts, laid out as in the profit and loss, and its total."""

        # The shared tree decides which accounts show and where. Any budget
        # line or actual in the year to date is enough for an account to show.
        year_to_date = sides[1]
        present = {
            account.id: (_ONE, ZERO)
            for account in accounts
            if account.id in year_to_date.budget
            or any(side.actual.get(account.id, ZERO) != ZERO for side in sides)
        }
        layout = self._render_accounts(
            accounts=accounts,
            own=present,
            comparative_own=None,
            show_zeros=show_zeros,
            bucket=bucket,
            section=section,
            visibility="ACTIVITY",
        )
        income = section == "INCOME"
        rolled = [
            (_roll_up(accounts, side.actual), _roll_up(accounts, side.budget)) for side in sides
        ]

        def figures(index: int, account_id: uuid.UUID) -> VarianceFigures:
            actual, budget = rolled[index]
            return variance_figures(
                actual.get(account_id, ZERO), budget.get(account_id), higher_is_better=income
            )

        rows = [
            self._variance_row(
                bucket,
                account_id=row.account_id,
                account_code=row.account_code,
                name=row.account_name,
                account_type=row.account_type,
                row_kind=row.row_kind,
                section=section,
                depth=row.depth,
                period=figures(0, row.account_id),
                year_to_date=figures(1, row.account_id),
            )
            for row in layout
            if row.account_id is not None
        ]
        period, year = (
            variance_figures(*side.total(accounts), higher_is_better=income) for side in sides
        )
        rows.append(
            self._variance_row(
                bucket,
                name="Total income" if income else "Total expenses",
                account_type="REVENUE" if income else "EXPENSE",
                row_kind="SECTION_TOTAL",
                section=section,
                period=period,
                year_to_date=year,
            )
        )
        return rows

    @staticmethod
    def _variance_row(
        bucket: DimensionBucket,
        *,
        name: str,
        account_type: str | None,
        row_kind: str,
        section: str,
        period: VarianceFigures,
        year_to_date: VarianceFigures,
        account_id: uuid.UUID | None = None,
        account_code: str | None = None,
        depth: int = 0,
    ) -> VarianceRow:
        return VarianceRow(
            account_id=account_id,
            account_code=account_code,
            account_name=name,
            account_type=account_type,
            row_kind=row_kind,
            section=section,
            depth=depth,
            dimension_value_id=bucket.dimension_value_id,
            dimension_value_code=bucket.dimension_value_code,
            dimension_value_name=bucket.dimension_value_name,
            dimension_bucket_label=bucket.bucket_label,
            period=period,
            year_to_date=year_to_date,
        )


def _budget_by_account(lines: Iterable[BudgetAmount]) -> _Amounts:
    amounts: _Amounts = {}
    for line in lines:
        amounts[line.account_id] = amounts.get(line.account_id, ZERO) + line.amount
    return amounts


def _bucket_value(line: BudgetAmount, selection: DimensionSelection) -> uuid.UUID | None:
    """The value the line falls under, or ``None`` for the unassigned bucket."""

    if selection.dimension_id is None:
        return None
    return line.dimensions.get(selection.dimension_id)


def _in_selection(line: BudgetAmount, selection: DimensionSelection) -> bool:
    return (
        selection.dimension_mode != "filter"
        or _bucket_value(line, selection) == selection.dimension_value_id
    )


def _profit(
    income: tuple[Decimal, Decimal | None], expenses: tuple[Decimal, Decimal | None]
) -> VarianceFigures:
    budget = _sum_or_blank((income[1], None if expenses[1] is None else ZERO - expenses[1]))
    return variance_figures(income[0] - expenses[0], budget, higher_is_better=True)


def _grand_totals(
    grand: Mapping[str, builtins.list[tuple[Decimal, Decimal | None]]],
) -> VarianceTotals:
    summed = {
        key: (sum((actual for actual, _ in pairs), ZERO), _sum_or_blank(b for _, b in pairs))
        for key, pairs in grand.items()
    }
    return VarianceTotals(
        period_income=variance_figures(*summed["period_income"], higher_is_better=True),
        period_expenses=variance_figures(*summed["period_expenses"], higher_is_better=False),
        period_profit=_profit(summed["period_income"], summed["period_expenses"]),
        year_to_date_income=variance_figures(*summed["ytd_income"], higher_is_better=True),
        year_to_date_expenses=variance_figures(*summed["ytd_expenses"], higher_is_better=False),
        year_to_date_profit=_profit(summed["ytd_income"], summed["ytd_expenses"]),
    )


__all__ = [
    "BudgetVarianceService",
    "VarianceFigures",
    "VarianceResult",
    "VarianceRow",
    "VarianceTotals",
    "variance_figures",
]
