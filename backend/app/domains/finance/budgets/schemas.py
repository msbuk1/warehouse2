"""API schemas for budgets (feature 26).

Amounts are always in the account's normal balance: budgeted income and
budgeted cost are both positive figures (R2R-77).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.domains.finance.budgets.models import BUDGET_NAME_MAX_LENGTH, BUDGET_NOTES_MAX_LENGTH
from app.domains.finance.budgets.spreading import PERIOD_COUNT

BudgetStatus = Literal["DRAFT", "ACTIVE", "ARCHIVED"]
SpreadMethod = Literal["EVEN", "PATTERN", "REPEAT"]

BudgetAmount = Annotated[Decimal, Field(max_digits=16, decimal_places=2)]
SpreadPercentage = Annotated[Decimal, Field(ge=0, le=100, decimal_places=4)]
PeriodNumber = Annotated[int, Field(ge=1, le=PERIOD_COUNT)]


class BudgetDimensionInput(BaseModel):
    """One dimension value on a budget row."""

    dimension_id: uuid.UUID
    value_id: uuid.UUID


class BudgetRowInput(BaseModel):
    """One account and dimension combination with its 12 period amounts.

    A null amount means the period is not budgeted; zero is a budget of
    nothing. A row of 12 nulls removes the row from the budget.
    """

    account_id: uuid.UUID
    dimensions: list[BudgetDimensionInput] = Field(default_factory=list, max_length=50)
    amounts: list[BudgetAmount | None] = Field(min_length=PERIOD_COUNT, max_length=PERIOD_COUNT)


class BudgetCreateRequest(BaseModel):
    """Start an empty draft version for a fiscal year."""

    fiscal_year_id: uuid.UUID
    name: str = Field(min_length=1, max_length=BUDGET_NAME_MAX_LENGTH)
    notes: str | None = Field(default=None, max_length=BUDGET_NOTES_MAX_LENGTH)


class BudgetUpdateRequest(BaseModel):
    """Change a draft. Each supplied row replaces that row; other rows stay."""

    name: str | None = Field(default=None, min_length=1, max_length=BUDGET_NAME_MAX_LENGTH)
    notes: str | None = Field(default=None, max_length=BUDGET_NOTES_MAX_LENGTH)
    rows: list[BudgetRowInput] = Field(default_factory=list, max_length=2000)


class BudgetSpreadRequest(BaseModel):
    """Fill one row from a single amount (R2R-78).

    ``EVEN`` splits the amount over all 12 periods. ``PATTERN`` splits it by
    ``percentages``, one for each period, totalling 100. ``REPEAT`` puts the
    whole amount in each of ``period_numbers`` and leaves the others alone.
    """

    account_id: uuid.UUID
    dimensions: list[BudgetDimensionInput] = Field(default_factory=list, max_length=50)
    method: SpreadMethod
    amount: BudgetAmount
    percentages: list[SpreadPercentage] | None = Field(
        default=None, min_length=PERIOD_COUNT, max_length=PERIOD_COUNT
    )
    period_numbers: list[PeriodNumber] | None = Field(
        default=None, min_length=1, max_length=PERIOD_COUNT
    )

    @model_validator(mode="after")
    def _fields_match_method(self) -> Self:
        if (self.percentages is not None) != (self.method == "PATTERN"):
            raise ValueError("percentages must be given for PATTERN and only for PATTERN.")
        if (self.period_numbers is not None) != (self.method == "REPEAT"):
            raise ValueError("period_numbers must be given for REPEAT and only for REPEAT.")
        return self


class BudgetCopyRequest(BaseModel):
    """Copy a version to a new draft, in the same or another fiscal year."""

    fiscal_year_id: uuid.UUID | None = Field(
        default=None, description="Fiscal year of the new draft; the same year when omitted."
    )
    name: str | None = Field(default=None, min_length=1, max_length=BUDGET_NAME_MAX_LENGTH)
    notes: str | None = Field(default=None, max_length=BUDGET_NOTES_MAX_LENGTH)
    uplift_percentage: Decimal = Field(default=Decimal("0"), ge=-100, le=1000, decimal_places=4)


class BudgetOut(BaseModel):
    """A budget version without its rows."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    fiscal_year_id: uuid.UUID
    fiscal_year_name: str | None
    version_number: int
    name: str
    status: BudgetStatus
    notes: str | None
    copied_from_id: uuid.UUID | None
    activated_by: str | None
    activated_at: datetime | None
    created_by: str
    created_at: datetime
    updated_by: str
    updated_at: datetime


class BudgetRowDimensionOut(BaseModel):
    """One resolved dimension value on a budget row."""

    model_config = ConfigDict(from_attributes=True)

    dimension_id: uuid.UUID
    dimension_code: str
    value_id: uuid.UUID
    value_code: str
    value_name: str


class BudgetRowOut(BaseModel):
    """One account and dimension combination across the 12 periods."""

    model_config = ConfigDict(from_attributes=True)

    account_id: uuid.UUID
    account_code: str
    account_name: str
    account_type: str
    dimensions: list[BudgetRowDimensionOut]
    amounts: list[Decimal | None]
    total: Decimal


class BudgetPeriodOut(BaseModel):
    """One period with its budgeted income, costs and profit."""

    model_config = ConfigDict(from_attributes=True)

    period_id: uuid.UUID
    period_number: int
    start_date: date
    end_date: date
    income: Decimal
    expenses: Decimal
    profit: Decimal


class BudgetDetailOut(BudgetOut):
    """A budget version with its periods and rows."""

    periods: list[BudgetPeriodOut]
    rows: list[BudgetRowOut]


class BudgetImportErrorOut(BaseModel):
    """One problem in an import file; ``row`` is the line in the file."""

    model_config = ConfigDict(from_attributes=True)

    row: int
    column: str
    message: str
    value: str | None = None


class BudgetImportCheckOut(BaseModel):
    """What a file would do to a draft. A file with errors cannot be imported."""

    line_count: int
    added: int
    changed: int
    cleared: int
    unchanged: int
    error_count: int
    errors: list[BudgetImportErrorOut] = Field(description="The first 200 errors.")
