"""Budget amounts from and to a CSV file (R2R-77).

One line holds one amount: ``account_code``, ``period`` (1 to 12), ``amount``
and an optional ``dimension`` cell written as in a journal import, for example
``DEPT=OPS;PROJ=X1``. A line sets that amount in the draft and a blank amount
clears it. Amounts the file does not mention stay as they are.

The whole file is read before anything is written, and one bad line stops it
all. Reading and row errors come from the shared import engine.
"""

from __future__ import annotations

import builtins
import csv
import io
import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import Decimal

from sqlalchemy import select

from app.core.errors import ConflictError, UnprocessableError
from app.domains.finance.budgets.models import Budget
from app.domains.finance.budgets.services import (
    MAX_BUDGET_AMOUNT,
    BudgetRow,
    BudgetService,
    DimensionKey,
    RowKey,
    _flip,
    _stored_dimensions,
    dimension_key,
)
from app.domains.finance.budgets.spreading import PERIOD_COUNT
from app.domains.finance.dimensions.models import Dimension, DimensionValue
from app.domains.finance.ledger.models import Account
from app.domains.platform.imports.definition import parse_decimal_string
from app.domains.platform.imports.errors import ImportRowError
from app.domains.platform.imports.reader import CsvReader, CsvRow
from app.domains.platform.money import round_line_money

REQUIRED_COLUMNS = ("account_code", "period", "amount")
# account_name makes a downloaded file readable; an import does not use it.
COLUMNS = ("account_code", "account_name", "period", "dimension", "amount")
# The same size as the largest saved change: 2,000 rows of 12 periods.
MAX_LINES = 24_000
# A file of the wrong kind fails on every line; the count still covers them all.
MAX_LISTED_ERRORS = 200

_PERIOD = re.compile(r"0?[1-9]|1[0-2]")


@dataclass
class ImportPlan:
    """What a file would do to a draft; ``rows`` holds only rows that change."""

    line_count: int = 0
    added: int = 0
    changed: int = 0
    cleared: int = 0
    unchanged: int = 0
    rows: list[BudgetRow] = field(default_factory=list)
    errors: list[ImportRowError] = field(default_factory=list)


@dataclass
class _FileRow:
    """The lines of one account and dimension combination, by period index."""

    account: Account
    lines: dict[int, tuple[int, Decimal | None]] = field(default_factory=dict)


class _LineError(ValueError):
    def __init__(self, column: str, message: str, value: str | None = None) -> None:
        super().__init__(message)
        self.column = column
        self.value = value


class BudgetImportService(BudgetService):
    """Checks and saves budget files; every write goes through ``BudgetService``."""

    def check(self, *, budget_id: uuid.UUID, content: bytes) -> ImportPlan:
        """Say what the file would change, without changing it."""

        budget = self.get(budget_id)
        if budget.status != "DRAFT":
            raise ConflictError(
                "Only a draft budget can take an import.",
                details={"field": "status", "reason": "budget_not_draft"},
            )
        return self._plan(budget, content)

    def import_csv(
        self,
        *,
        actor: str,
        budget_id: uuid.UUID,
        check_version: Callable[[int], None],
        content: bytes,
        request_id: str | None = None,
    ) -> Budget:
        """Save the whole file into a draft, or nothing at all."""

        budget = self._lock_draft(budget_id, check_version)
        plan = self._plan(budget, content)
        if plan.errors:
            raise UnprocessableError(
                "The file has errors. Nothing was imported.",
                details={
                    "reason": "import_errors",
                    "error_count": len(plan.errors),
                    "errors": [error.as_dict() for error in plan.errors[:MAX_LISTED_ERRORS]],
                },
            )
        changes = self._write_rows(budget, plan.rows)
        self._touch(budget, actor)
        self._record(
            actor,
            "imported",
            budget,
            before={"lines": [change[0] for change in changes]},
            after={"line_count": plan.line_count, "lines": [change[1] for change in changes]},
            request_id=request_id,
        )
        return budget

    def export_csv(self, budget: Budget) -> bytes:
        """The budget as a file that can be edited and imported again.

        An empty budget gives a line for every period of every account that
        can be budgeted, ready to fill in.
        """

        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer)
        writer.writerow(COLUMNS)
        rows = self.view(budget).rows
        for row in rows:
            dimension = ";".join(
                f"{entry.dimension_code}={entry.value_code}" for entry in row.dimensions
            )
            for number, amount in enumerate(row.amounts, start=1):
                shown = "" if amount is None else f"{amount:.2f}"
                writer.writerow((row.account_code, row.account_name, number, dimension, shown))
        if not rows:
            for account in self._accounts():
                if account.is_active and self._budget_blocker(account) is None:
                    for number in range(1, PERIOD_COUNT + 1):
                        writer.writerow((account.code, account.name, number, "", ""))
        # The byte order mark makes a spreadsheet read accented names correctly.
        return buffer.getvalue().encode("utf-8-sig")

    # -- reading -------------------------------------------------------------

    def _accounts(self) -> builtins.list[Account]:
        return [*self._session.execute(select(Account).order_by(Account.code)).scalars()]

    def _plan(self, budget: Budget, content: bytes) -> ImportPlan:
        document = CsvReader(max_rows=MAX_LINES).read(content)
        errors = [*document.errors, *_column_errors(document.headers)]
        if not errors and not document.rows:
            errors.append(ImportRowError(row=1, column="", message="The file has no lines."))
        plan = ImportPlan(line_count=len(document.rows), errors=errors)
        if any(error.row <= 1 for error in errors):
            return plan  # without good columns, every line would be an error

        accounts = {account.code.upper(): account for account in self._accounts()}
        dimensions = {
            dimension.code.upper(): dimension
            for dimension in self._session.execute(select(Dimension)).scalars()
        }
        values: dict[tuple[uuid.UUID, str], DimensionValue | None] = {}
        rows: dict[RowKey, _FileRow] = {}
        for line in document.rows:
            cells = {header.lower(): value for header, value in line.values.items()}
            found: builtins.list[_LineError] = []
            account = _try(found, _account, cells["account_code"], accounts)
            period = _try(found, _period, cells["period"])
            amount = _try(found, _amount, cells["amount"])
            key = _try(found, self._dimension_key, cells.get("dimension", ""), dimensions, values)
            if not found and account is not None and period is not None and key is not None:
                row = rows.setdefault((account.id, key), _FileRow(account))
                if period in row.lines:
                    first = row.lines[period][0]
                    found.append(
                        _LineError("period", f"This amount is already given in row {first}.")
                    )
                else:
                    row.lines[period] = (line.row_number, amount)
            errors.extend(_row_error(line, error) for error in found)

        self._merge(budget, rows, plan)
        errors.sort(key=lambda error: error.row)
        return plan

    def _merge(self, budget: Budget, rows: dict[RowKey, _FileRow], plan: ImportPlan) -> None:
        """Lay the file's lines over the draft's amounts and count the difference."""

        periods = self._periods(budget.fiscal_year_id)
        stored = self._lines_by_cell(budget, {account_id for account_id, _ in rows})
        for (account_id, dimensions), row in rows.items():
            key = (account_id, dimensions)
            amounts: builtins.list[Decimal | None] = [
                _flip(row.account, line.amount) if (line := stored.get((key, period.id))) else None
                for period in periods
            ]
            before = [*amounts]
            for index, (_, amount) in row.lines.items():
                previous = amounts[index]
                amounts[index] = amount
                if amount == previous:
                    plan.unchanged += 1
                elif amount is None:
                    plan.cleared += 1
                elif previous is None:
                    plan.added += 1
                else:
                    plan.changed += 1
            if amounts == before:
                continue
            if any(amount is not None for amount in amounts):
                problem = self._row_problem(row.account, dimensions)
                if problem is not None:
                    column, message = problem
                    plan.errors.extend(
                        ImportRowError(row=number, column=column, message=message)
                        for number, _ in row.lines.values()
                    )
                    continue
            plan.rows.append(BudgetRow(account_id, dimensions, amounts))

    def _row_problem(self, account: Account, dimensions: DimensionKey) -> tuple[str, str] | None:
        """Why the row cannot hold amounts, by the rules the grid follows too."""

        try:
            self._require_budgetable(account, label="Row")
        except UnprocessableError as exc:
            return "account_code", _without_label(exc.message)
        try:
            self._dimensions.validate_map(_stored_dimensions(dimensions), line_label="Row")
        except UnprocessableError as exc:
            return "dimension", _without_label(exc.message)
        return None

    def _dimension_key(
        self,
        text: str,
        dimensions: dict[str, Dimension],
        values: dict[tuple[uuid.UUID, str], DimensionValue | None],
    ) -> DimensionKey:
        """Read ``CODE=VALUE;CODE=VALUE``, the format of a journal import."""

        pairs: dict[uuid.UUID, uuid.UUID] = {}
        for part in text.split(";") if text else ():
            code, _, value_code = (piece.strip().upper() for piece in part.partition("="))
            if not code or not value_code:
                raise _LineError("dimension", "Write dimensions as CODE=VALUE;CODE=VALUE.", text)
            dimension = dimensions.get(code)
            if dimension is None:
                raise _LineError("dimension", f"Dimension {code} does not exist.", text)
            if dimension.id in pairs:
                raise _LineError("dimension", f"Dimension {code} is given twice.", text)
            key = (dimension.id, value_code)
            if key not in values:
                values[key] = self._session.execute(
                    select(DimensionValue).where(
                        DimensionValue.dimension_id == dimension.id,
                        DimensionValue.code == value_code,
                    )
                ).scalar_one_or_none()
            value = values[key]
            if value is None:
                raise _LineError("dimension", f"Dimension {code} has no value {value_code}.", text)
            pairs[dimension.id] = value.id
        return dimension_key(pairs.items())


def _column_errors(headers: tuple[str, ...]) -> list[ImportRowError]:
    names = [header.lower() for header in headers]
    if not names:
        return []  # the reader has already said why
    errors = [
        ImportRowError(row=1, column=name, message=f"The column {name} is missing.")
        for name in REQUIRED_COLUMNS
        if name not in names
    ]
    errors.extend(
        ImportRowError(
            row=1, column=name, message=f"The column {name} is not used. Remove or rename it."
        )
        for name in names
        if name not in COLUMNS
    )
    if len(set(names)) != len(names):
        errors.append(ImportRowError(row=1, column="", message="A column is given twice."))
    return errors


def _try[**P, T](
    found: list[_LineError], reader: Callable[P, T], *args: P.args, **kwargs: P.kwargs
) -> T | None:
    """Read one cell, so that one line can report all of its errors."""

    try:
        return reader(*args, **kwargs)
    except _LineError as exc:
        found.append(exc)
        return None


def _row_error(line: CsvRow, error: _LineError) -> ImportRowError:
    return ImportRowError(
        row=line.row_number, column=error.column, message=str(error), value=error.value
    )


def _without_label(message: str) -> str:
    text = message.removeprefix("Row: ")
    return text[:1].upper() + text[1:]


def _account(code: str, accounts: dict[str, Account]) -> Account:
    if not code:
        raise _LineError("account_code", "Enter an account code.")
    account = accounts.get(code.upper())
    if account is None:
        raise _LineError("account_code", f"Account {code} does not exist.", code)
    return account


def _period(text: str) -> int:
    """The period's position in the year, from 0."""

    if not _PERIOD.fullmatch(text):
        raise _LineError("period", "Enter a period from 1 to 12.", text or None)
    return int(text) - 1


def _amount(text: str) -> Decimal | None:
    if not text:
        return None
    try:
        amount = parse_decimal_string(text)
    except ValueError as exc:
        raise _LineError(
            "amount", "Enter a plain number, without a currency sign or thousands commas.", text
        ) from exc
    if abs(amount) > MAX_BUDGET_AMOUNT:
        raise _LineError("amount", "The amount is too large.", text)
    if amount != round_line_money(amount):
        raise _LineError("amount", "Enter an amount with up to 2 decimals.", text)
    # Adding zero turns -0 into 0.
    return round_line_money(amount) + 0


__all__ = ["MAX_LISTED_ERRORS", "BudgetImportService", "ImportPlan"]
