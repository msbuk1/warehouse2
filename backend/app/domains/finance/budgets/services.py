"""Budget versions, rows, spreading, copying and activation (R2R-76..78).

Amounts cross this module's boundary in the account's normal balance, so
income and cost are both positive. They are stored debit-positive, matching
the ledger. ``_flip`` is the only place that converts, in both directions.

Lock order is fiscal year, then budget. Taking the fiscal year row serialises
version numbering and activation, so one active budget for each year holds
under concurrent requests; the partial unique index is the backstop. Services
flush without committing so routes complete the idempotency record in the
same transaction (X-10).
"""

from __future__ import annotations

import builtins
import uuid
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session, contains_eager, joinedload

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.finance.budgets.models import (
    BUDGET_NAME_MAX_LENGTH,
    BUDGET_NOTES_MAX_LENGTH,
    BUDGET_STATUSES,
    Budget,
    BudgetLine,
)
from app.domains.finance.budgets.spreading import (
    PERIOD_COUNT,
    spread_by_percentages,
    spread_evenly,
)
from app.domains.finance.dimensions.models import (
    PL_ACCOUNT_TYPES,
    Dimension,
    DimensionValue,
    dimension_map_key,
    read_dimension_map,
    write_dimension_map,
)
from app.domains.finance.dimensions.services import DimensionValidationService
from app.domains.finance.ledger.models import Account, AccountingPeriod, FiscalYear
from app.domains.finance.ledger.service import UNSET, _optional_text, _text, _Unset
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_sort
from app.domains.platform.money import HUNDRED, ZERO, round_line_money

# The largest amount NUMERIC(18,4) can hold at two decimal places.
MAX_BUDGET_AMOUNT = Decimal("99999999999999.99")

type DimensionKey = tuple[tuple[str, str], ...]
type RowKey = tuple[uuid.UUID, DimensionKey]
type RowAmounts = Sequence[Decimal | None]

_SORT_COLUMNS: dict[str, Any] = {
    "fiscal_year": FiscalYear.start_date,
    "version_number": Budget.version_number,
    "name": Budget.name,
    "status": Budget.status,
    "created_at": Budget.created_at,
}


@dataclass(frozen=True)
class BudgetRow:
    """One row to write: 12 amounts in the account's normal balance."""

    account_id: uuid.UUID
    dimensions: DimensionKey
    amounts: RowAmounts


@dataclass(frozen=True)
class RowDimensionView:
    dimension_id: uuid.UUID
    dimension_code: str
    value_id: uuid.UUID
    value_code: str
    value_name: str


@dataclass(frozen=True)
class RowView:
    account_id: uuid.UUID
    account_code: str
    account_name: str
    account_type: str
    dimensions: list[RowDimensionView]
    amounts: list[Decimal | None]
    total: Decimal


@dataclass(frozen=True)
class PeriodView:
    period_id: uuid.UUID
    period_number: int
    start_date: date
    end_date: date
    income: Decimal
    expenses: Decimal
    profit: Decimal


@dataclass(frozen=True)
class BudgetView:
    """The grid behind one budget version."""

    periods: list[PeriodView]
    rows: list[RowView]


@dataclass(frozen=True)
class BudgetAmount:
    """One stored line in the account's normal balance, for reports."""

    account_id: uuid.UUID
    period_number: int
    dimensions: dict[uuid.UUID, uuid.UUID]
    amount: Decimal


def dimension_key(pairs: Iterable[tuple[uuid.UUID, uuid.UUID]]) -> DimensionKey:
    """Canonical key for (dimension, value) pairs; a repeated dimension is a 422."""

    mapping: dict[str, str] = {}
    for dimension_id, value_id in pairs:
        if str(dimension_id) in mapping:
            raise UnprocessableError(
                "A budget row can hold only one value for each dimension.",
                details={"field": "dimensions", "reason": "duplicate_dimension"},
            )
        mapping[str(dimension_id)] = str(value_id)
    return dimension_map_key(mapping)


def _stored_dimensions(key: DimensionKey) -> list[dict[str, str]]:
    holder = SimpleNamespace(dimensions=None)
    write_dimension_map(holder, dict(key))
    return list(holder.dimensions or [])


def _flip(account: Account, amount: Decimal) -> Decimal:
    """Convert between normal balance and the stored debit-positive sign (R2R-77)."""

    # ``ZERO -`` rather than unary minus, so zero never becomes -0.
    return ZERO - amount if account.account_type == "REVENUE" else amount


def _require_in_range(amount: Decimal) -> Decimal:
    if abs(amount) > MAX_BUDGET_AMOUNT:
        raise UnprocessableError(
            "A budget amount is too large.", details={"field": "amount", "reason": "out_of_range"}
        )
    return amount


class BudgetService:
    """Owns every write to ``budget`` and ``budget_line``."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._dimensions = DimensionValidationService(session)

    # -- reads ---------------------------------------------------------------

    def list(
        self,
        *,
        offset: int,
        limit: int,
        fiscal_year_id: uuid.UUID | None = None,
        status: str | None = None,
        sort: str | None = None,
    ) -> tuple[builtins.list[Budget], int]:
        filters: builtins.list[Any] = []
        if fiscal_year_id is not None:
            filters.append(Budget.fiscal_year_id == fiscal_year_id)
        if status is not None:
            if status not in BUDGET_STATUSES:
                raise UnprocessableError(
                    "status is not a recognised budget status.", details={"field": "status"}
                )
            filters.append(Budget.status == status)
        total = self._session.execute(
            select(func.count()).select_from(Budget).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _SORT_COLUMNS,
            default=(FiscalYear.start_date.desc(), Budget.version_number.desc()),
        )
        rows = (
            self._session.execute(
                select(Budget)
                .join(Budget.fiscal_year)
                .options(contains_eager(Budget.fiscal_year))
                .where(*filters)
                .order_by(*ordering, Budget.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return [*rows], total

    def get(self, budget_id: uuid.UUID) -> Budget:
        budget = self._session.get(Budget, budget_id)
        if budget is None:
            raise NotFoundError("Budget not found.")
        return budget

    def view(self, budget: Budget) -> BudgetView:
        """The budget's rows and period totals, in the accounts' normal balance."""

        periods = self._periods(budget.fiscal_year_id)
        lines = (
            self._session.execute(
                select(BudgetLine)
                .join(BudgetLine.account)
                .options(contains_eager(BudgetLine.account), joinedload(BudgetLine.period))
                .where(BudgetLine.budget_id == budget.id)
                .order_by(Account.code)
            )
            .scalars()
            .all()
        )
        accounts: dict[uuid.UUID, Account] = {}
        grid: dict[RowKey, builtins.list[Decimal | None]] = {}
        income = [ZERO] * PERIOD_COUNT
        expenses = [ZERO] * PERIOD_COUNT
        for line in lines:
            accounts[line.account_id] = line.account
            key = (line.account_id, dimension_map_key(read_dimension_map(line)))
            index = line.period.period_number - 1
            amount = round_line_money(_flip(line.account, line.amount))
            grid.setdefault(key, [None] * PERIOD_COUNT)[index] = amount
            target = income if line.account.account_type == "REVENUE" else expenses
            target[index] += amount

        labels = self._dimension_labels(key for _, key in grid)
        rows = [
            RowView(
                account_id=account_id,
                account_code=accounts[account_id].code,
                account_name=accounts[account_id].name,
                account_type=accounts[account_id].account_type,
                dimensions=sorted(
                    (labels[pair] for pair in key), key=lambda label: label.dimension_code
                ),
                amounts=amounts,
                total=sum((amount for amount in amounts if amount is not None), ZERO),
            )
            for (account_id, key), amounts in grid.items()
        ]
        rows.sort(
            key=lambda row: (
                row.account_code,
                [(label.dimension_code, label.value_code) for label in row.dimensions],
            )
        )
        return BudgetView(
            periods=[
                PeriodView(
                    period_id=period.id,
                    period_number=period.period_number,
                    start_date=period.start_date,
                    end_date=period.end_date,
                    income=income[index],
                    expenses=expenses[index],
                    profit=income[index] - expenses[index],
                )
                for index, period in enumerate(periods)
            ],
            rows=rows,
        )

    def amounts(self, budget: Budget) -> builtins.list[BudgetAmount]:
        """Every line of the budget, in the accounts' normal balance."""

        lines = self._session.execute(
            select(BudgetLine)
            .options(joinedload(BudgetLine.account), joinedload(BudgetLine.period))
            .where(BudgetLine.budget_id == budget.id)
        ).scalars()
        return [
            BudgetAmount(
                account_id=line.account_id,
                period_number=line.period.period_number,
                dimensions={
                    uuid.UUID(dimension_id): uuid.UUID(value_id)
                    for dimension_id, value_id in dimension_map_key(read_dimension_map(line))
                },
                amount=_flip(line.account, line.amount),
            )
            for line in lines
        ]

    # -- drafts --------------------------------------------------------------

    def create(
        self,
        *,
        actor: str,
        fiscal_year_id: uuid.UUID,
        name: str,
        notes: str | None = None,
        request_id: str | None = None,
    ) -> Budget:
        """Start an empty draft as the fiscal year's next version (R2R-76)."""

        budget = self._new_version(
            actor=actor, fiscal_year_id=fiscal_year_id, name=name, notes=notes, copied_from=None
        )
        self._record(actor, "created", budget, after=self._snapshot(budget), request_id=request_id)
        return budget

    def update(
        self,
        *,
        actor: str,
        budget_id: uuid.UUID,
        check_version: Callable[[int], None],
        name: str | None = None,
        notes: str | _Unset | None = UNSET,
        rows: Sequence[BudgetRow] = (),
        request_id: str | None = None,
    ) -> Budget:
        """Change a draft's name, notes or rows; an active budget is read-only."""

        budget = self._lock_draft(budget_id, check_version)
        before = self._snapshot(budget)
        if name is not None:
            budget.name = _text(name, field="name", max_length=BUDGET_NAME_MAX_LENGTH)
        if not isinstance(notes, _Unset):
            budget.notes = _optional_text(notes, field="notes", max_length=BUDGET_NOTES_MAX_LENGTH)
        changes = self._write_rows(budget, rows)
        self._touch(budget, actor)
        self._record(
            actor,
            "updated",
            budget,
            before={**before, "lines": [change[0] for change in changes]},
            after={**self._snapshot(budget), "lines": [change[1] for change in changes]},
            request_id=request_id,
        )
        return budget

    def spread(
        self,
        *,
        actor: str,
        budget_id: uuid.UUID,
        check_version: Callable[[int], None],
        account_id: uuid.UUID,
        dimensions: DimensionKey,
        method: str,
        amount: Decimal,
        percentages: Sequence[Decimal] | None = None,
        period_numbers: Sequence[int] | None = None,
        request_id: str | None = None,
    ) -> Budget:
        """Fill one row evenly, by a percentage pattern or by repeating (R2R-78)."""

        budget = self._lock_draft(budget_id, check_version)
        amounts: builtins.list[Decimal | None]
        if method == "EVEN":
            amounts = [*spread_evenly(amount)]
        elif method == "PATTERN":
            amounts = [*spread_by_percentages(amount, percentages or ())]
        elif method == "REPEAT":
            amounts = self._current_amounts(budget, account_id, dimensions)
            for number in period_numbers or ():
                amounts[number - 1] = amount
        else:
            raise UnprocessableError(
                "method must be EVEN, PATTERN or REPEAT.", details={"field": "method"}
            )
        changes = self._write_rows(budget, [BudgetRow(account_id, dimensions, amounts)])
        self._touch(budget, actor)
        self._record(
            actor,
            "spread",
            budget,
            before={"lines": [change[0] for change in changes]},
            after={
                "method": method,
                "amount": str(amount),
                "lines": [change[1] for change in changes],
            },
            request_id=request_id,
        )
        return budget

    def copy(
        self,
        *,
        actor: str,
        budget_id: uuid.UUID,
        fiscal_year_id: uuid.UUID | None = None,
        name: str | None = None,
        notes: str | None = None,
        uplift_percentage: Decimal = ZERO,
        request_id: str | None = None,
    ) -> Budget:
        """Copy any version to a new draft, re-rounding each uplifted line (R2R-78).

        Periods map by number, so a copy into another fiscal year keeps its
        monthly shape. Lines are copied as they stand, including those for an
        account that has since been made inactive.
        """

        source = self.get(budget_id)
        target = self._new_version(
            actor=actor,
            fiscal_year_id=fiscal_year_id or source.fiscal_year_id,
            name=source.name if name is None else name,
            notes=notes,
            copied_from=source,
        )
        period_ids = {
            period.period_number: period.id for period in self._periods(target.fiscal_year_id)
        }
        factor = (HUNDRED + uplift_percentage) / HUNDRED
        lines = self._session.execute(
            select(BudgetLine, AccountingPeriod.period_number)
            .join(BudgetLine.period)
            .where(BudgetLine.budget_id == source.id)
        ).all()
        self._session.add_all(
            BudgetLine(
                budget_id=target.id,
                account_id=line.account_id,
                period_id=period_ids[number],
                dimensions=[dict(entry) for entry in line.dimensions],
                amount=_require_in_range(round_line_money(line.amount * factor)),
            )
            for line, number in lines
        )
        self._session.flush()
        self._record(
            actor,
            "copied",
            target,
            after={
                **self._snapshot(target),
                "uplift_percentage": str(uplift_percentage),
                "line_count": len(lines),
            },
            request_id=request_id,
        )
        return target

    # -- lifecycle (R2R-76) --------------------------------------------------

    def activate(
        self,
        *,
        actor: str,
        budget_id: uuid.UUID,
        check_version: Callable[[int], None],
        request_id: str | None = None,
    ) -> Budget:
        """Make a draft the fiscal year's active budget, archiving the previous one."""

        self._lock_fiscal_year(self.get(budget_id).fiscal_year_id)
        budget = self._lock_draft(budget_id, check_version)
        self._require_ready_to_activate(budget)
        previous = self._session.execute(
            select(Budget)
            .where(Budget.fiscal_year_id == budget.fiscal_year_id, Budget.status == "ACTIVE")
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if previous is not None:
            # Flushed first: the partial unique index allows one active row.
            self._archive(actor, previous, request_id=request_id)
        budget.status = "ACTIVE"
        budget.activated_by = actor
        budget.activated_at = datetime.now(UTC)
        self._touch(budget, actor)
        self._record_status(actor, "activated", budget, "DRAFT", request_id=request_id)
        return budget

    def archive(
        self,
        *,
        actor: str,
        budget_id: uuid.UUID,
        check_version: Callable[[int], None],
        request_id: str | None = None,
    ) -> Budget:
        """Put away a draft that is no longer wanted.

        The active budget is archived only by activating its replacement, so
        a fiscal year that has an active budget always keeps one.
        """

        budget = self._lock_draft(budget_id, check_version)
        self._archive(actor, budget, request_id=request_id)
        return budget

    # -- internals -----------------------------------------------------------

    def _lock_fiscal_year(self, fiscal_year_id: uuid.UUID) -> FiscalYear:
        # NO KEY UPDATE: postings that only reference the year are not blocked.
        year = self._session.execute(
            select(FiscalYear)
            .where(FiscalYear.id == fiscal_year_id)
            .with_for_update(key_share=True)
        ).scalar_one_or_none()
        if year is None:
            raise UnprocessableError(
                "Fiscal year does not exist.", details={"field": "fiscal_year_id"}
            )
        return year

    def _lock_draft(self, budget_id: uuid.UUID, check_version: Callable[[int], None]) -> Budget:
        budget = self._session.execute(
            select(Budget)
            .where(Budget.id == budget_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if budget is None:
            raise NotFoundError("Budget not found.")
        check_version(budget.version)
        if budget.status != "DRAFT":
            raise ConflictError(
                f"An {budget.status.lower()} budget cannot be changed. "
                "Copy it to a new draft version instead.",
                details={"field": "status", "reason": "budget_not_draft"},
            )
        return budget

    def _new_version(
        self,
        *,
        actor: str,
        fiscal_year_id: uuid.UUID,
        name: str,
        notes: str | None,
        copied_from: Budget | None,
    ) -> Budget:
        year = self._lock_fiscal_year(fiscal_year_id)
        latest = self._session.execute(
            select(func.max(Budget.version_number)).where(Budget.fiscal_year_id == year.id)
        ).scalar_one()
        budget = Budget(
            fiscal_year=year,
            version_number=(latest or 0) + 1,
            name=_text(name, field="name", max_length=BUDGET_NAME_MAX_LENGTH),
            notes=_optional_text(notes, field="notes", max_length=BUDGET_NOTES_MAX_LENGTH),
            status="DRAFT",
            copied_from_id=copied_from.id if copied_from is not None else None,
            version=1,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(budget)
        self._session.flush()
        return budget

    def _periods(self, fiscal_year_id: uuid.UUID) -> builtins.list[AccountingPeriod]:
        periods = (
            self._session.execute(
                select(AccountingPeriod)
                .where(AccountingPeriod.fiscal_year_id == fiscal_year_id)
                .order_by(AccountingPeriod.period_number)
            )
            .scalars()
            .all()
        )
        return [*periods]

    def _lines_by_cell(
        self, budget: Budget, account_ids: Iterable[uuid.UUID]
    ) -> dict[tuple[RowKey, uuid.UUID], BudgetLine]:
        lines = self._session.execute(
            select(BudgetLine).where(
                BudgetLine.budget_id == budget.id, BudgetLine.account_id.in_(set(account_ids))
            )
        ).scalars()
        return {
            (
                (line.account_id, dimension_map_key(read_dimension_map(line))),
                line.period_id,
            ): line
            for line in lines
        }

    def _current_amounts(
        self, budget: Budget, account_id: uuid.UUID, dimensions: DimensionKey
    ) -> builtins.list[Decimal | None]:
        account = self._session.get(Account, account_id)
        if account is None:
            return [None] * PERIOD_COUNT  # rejected by the row validation that follows
        cells = self._lines_by_cell(budget, [account_id])
        row_key = (account_id, dimensions)
        return [
            _flip(account, line.amount)
            if (line := cells.get((row_key, period.id))) is not None
            else None
            for period in self._periods(budget.fiscal_year_id)
        ]

    def _write_rows(
        self, budget: Budget, rows: Sequence[BudgetRow]
    ) -> builtins.list[tuple[dict[str, object], dict[str, object]]]:
        """Replace each supplied row; return (before, after) for changed cells."""

        if not rows:
            return []
        accounts = {
            account.id: account
            for account in self._session.execute(
                select(Account).where(Account.id.in_({row.account_id for row in rows}))
            ).scalars()
        }
        periods = self._periods(budget.fiscal_year_id)
        cells = self._lines_by_cell(budget, accounts)
        seen: set[RowKey] = set()
        changes: builtins.list[tuple[dict[str, object], dict[str, object]]] = []
        for number, row in enumerate(rows, start=1):
            label = f"Row {number}"
            key: RowKey = (row.account_id, row.dimensions)
            if key in seen:
                raise UnprocessableError(
                    f"{label}: this account and dimension combination appears more than once.",
                    details={"field": "rows", "line": label, "reason": "duplicate_row"},
                )
            seen.add(key)
            account = accounts.get(row.account_id)
            if account is None:
                raise UnprocessableError(
                    f"{label}: account does not exist.",
                    details={"field": "account_id", "line": label},
                )
            # A row can always be cleared, even once its account or dimension
            # value has been made inactive.
            if any(amount is not None for amount in row.amounts):
                self._require_budgetable(account, label=label)
                self._dimensions.validate_map(_stored_dimensions(row.dimensions), line_label=label)
            for period, amount in zip(periods, row.amounts, strict=True):
                line = cells.get((key, period.id))
                stored = None if amount is None else _flip(account, _require_in_range(amount))
                previous = None if line is None else line.amount
                if stored == previous:
                    continue
                if stored is None:
                    self._session.delete(line)
                elif line is not None:
                    line.amount = stored
                else:
                    self._session.add(
                        BudgetLine(
                            budget_id=budget.id,
                            account_id=account.id,
                            period_id=period.id,
                            dimensions=_stored_dimensions(row.dimensions),
                            amount=stored,
                        )
                    )
                cell: dict[str, object] = {
                    "account_code": account.code,
                    "period_number": period.period_number,
                    "dimensions": _stored_dimensions(row.dimensions),
                }
                changes.append(
                    (
                        {**cell, "stored_amount": None if previous is None else str(previous)},
                        {**cell, "stored_amount": None if stored is None else str(stored)},
                    )
                )
        self._session.flush()
        return changes

    @staticmethod
    def _budget_blocker(account: Account) -> str | None:
        """Why the account cannot carry a budget at all (R2R-77), or ``None``."""

        if account.is_header:
            return "is a header account"
        if account.is_control:
            return "is a control account"
        if account.account_type not in PL_ACCOUNT_TYPES:
            return "is not an income or expense account"
        return None

    def _require_budgetable(self, account: Account, *, label: str) -> None:
        blocker = self._budget_blocker(account)
        if blocker is None and not account.is_active:
            blocker = "is inactive"
        if blocker is not None:
            raise UnprocessableError(
                f"{label}: account {account.code} {blocker} and cannot be budgeted.",
                details={"field": "account_id", "line": label, "account_code": account.code},
            )

    def _require_ready_to_activate(self, budget: Budget) -> None:
        accounts = (
            self._session.execute(
                select(Account)
                .where(
                    Account.id.in_(
                        select(BudgetLine.account_id).where(BudgetLine.budget_id == budget.id)
                    )
                )
                .order_by(Account.code)
            )
            .scalars()
            .all()
        )
        if not accounts:
            raise UnprocessableError(
                "A budget needs at least one amount before it can be activated.",
                details={"field": "rows", "reason": "empty_budget"},
            )
        # An account's type or flags can change after it was budgeted.
        for account in accounts:
            blocker = self._budget_blocker(account)
            if blocker is not None:
                raise UnprocessableError(
                    f"Account {account.code} {blocker}. Clear its row before activating.",
                    details={"field": "rows", "account_code": account.code},
                )

    def _archive(self, actor: str, budget: Budget, *, request_id: str | None) -> None:
        previous_status = budget.status
        budget.status = "ARCHIVED"
        self._touch(budget, actor)
        self._record_status(actor, "archived", budget, previous_status, request_id=request_id)

    def _touch(self, budget: Budget, actor: str) -> None:
        budget.version += 1
        budget.updated_by = actor
        self._session.flush()

    def _dimension_labels(
        self, keys: Iterable[DimensionKey]
    ) -> dict[tuple[str, str], RowDimensionView]:
        value_ids = {uuid.UUID(value_id) for key in keys for _, value_id in key}
        if not value_ids:
            return {}
        rows = self._session.execute(
            select(DimensionValue, Dimension)
            .join(Dimension, DimensionValue.dimension_id == Dimension.id)
            .where(DimensionValue.id.in_(value_ids))
        ).all()
        return {
            (str(dimension.id), str(value.id)): RowDimensionView(
                dimension_id=dimension.id,
                dimension_code=dimension.code,
                value_id=value.id,
                value_code=value.code,
                value_name=value.name,
            )
            for value, dimension in rows
        }

    @staticmethod
    def _snapshot(budget: Budget) -> dict[str, object]:
        return {
            "fiscal_year_id": str(budget.fiscal_year_id),
            "version_number": budget.version_number,
            "name": budget.name,
            "status": budget.status,
            "notes": budget.notes,
            "copied_from_id": str(budget.copied_from_id) if budget.copied_from_id else None,
        }

    def _record(
        self,
        actor: str,
        event: str,
        budget: Budget,
        *,
        before: dict[str, object] | None = None,
        after: dict[str, object],
        request_id: str | None,
    ) -> None:
        self._audit.record(
            actor=actor,
            action=f"finance.budget_{event}",
            entity_type="budget",
            entity_id=str(budget.id),
            before=before,
            after=after,
            request_id=request_id,
        )
        self._session.flush()

    def _record_status(
        self, actor: str, event: str, budget: Budget, from_status: str, *, request_id: str | None
    ) -> None:
        self._audit.record_state_change(
            actor=actor,
            entity_type="budget",
            entity_id=str(budget.id),
            from_status=from_status,
            to_status=budget.status,
            action=f"finance.budget_{event}",
            request_id=request_id,
        )
        self._session.flush()


__all__ = [
    "BudgetRow",
    "BudgetService",
    "BudgetView",
    "dimension_key",
]
