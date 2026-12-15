"""Credit-control API schemas (feature 25: preview + statement runs)."""

from __future__ import annotations

import uuid
from datetime import date as date_type
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StatementLineOut(BaseModel):
    """One statement line in preview JSON."""

    model_config = ConfigDict(from_attributes=True)

    type: str
    date: date_type
    reference: str
    due_date: date_type | None
    debit: Decimal
    credit: Decimal
    running_balance: Decimal


class StatementAgeingOut(BaseModel):
    """Ageing buckets as at the statement end date."""

    model_config = ConfigDict(from_attributes=True)

    current: Decimal
    days_1_30: Decimal
    days_31_60: Decimal
    days_61_90: Decimal
    days_91_120: Decimal
    over_120: Decimal
    total: Decimal
    as_at: date_type


class StatementPreviewOut(BaseModel):
    """Built statement preview: opening, lines, closing and ageing."""

    model_config = ConfigDict(from_attributes=True)

    customer_id: uuid.UUID
    period_from: date_type
    period_to: date_type
    opening_balance: Decimal
    closing_balance: Decimal
    lines: list[StatementLineOut]
    ageing: StatementAgeingOut
    credit_held_footer: Decimal


# ---------------------------------------------------------------------------
# Statement runs (chunk 2)
# ---------------------------------------------------------------------------


class StatementSelectionIn(BaseModel):
    """Who a run covers: ALL customers, one GROUP, or an explicit LIST."""

    kind: Literal["ALL", "GROUP", "LIST"]
    customer_group_id: uuid.UUID | None = None
    customer_ids: list[uuid.UUID] = Field(default_factory=list)

    @model_validator(mode="after")
    def _kind_fields(self) -> StatementSelectionIn:
        if self.kind == "GROUP" and self.customer_group_id is None:
            raise ValueError("GROUP selection requires customer_group_id.")
        if self.kind == "LIST" and not self.customer_ids:
            raise ValueError("LIST selection requires customer_ids.")
        return self


class StatementRunCreate(BaseModel):
    """Create a statement run for an inclusive period."""

    period_from: date_type
    period_to: date_type
    selection: StatementSelectionIn

    @model_validator(mode="after")
    def _period_order(self) -> StatementRunCreate:
        if self.period_from > self.period_to:
            raise ValueError("period_from must be on or before period_to.")
        return self


class StatementRunCreatedOut(BaseModel):
    """202 acknowledgement for a queued statement run."""

    run_id: uuid.UUID
    job_id: uuid.UUID
    statement_count: int
    period_from: date_type
    period_to: date_type


class StatementRunRetryOut(BaseModel):
    """202 acknowledgement for a retry of the failed statements."""

    run_id: uuid.UUID
    job_id: uuid.UUID
    reset_count: int


class StatementCountsOut(BaseModel):
    """Per-status statement counts inside one run."""

    total: int
    rendered: int
    failed: int
    pending: int


class StatementOut(BaseModel):
    """Stored statement snapshot (summary shape for lists and run detail)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    statement_run_id: uuid.UUID
    customer_id: uuid.UUID
    version: int
    period_from: date_type
    period_to: date_type
    opening_balance: Decimal
    closing_balance: Decimal
    ageing: StatementAgeingOut
    customer_name: str | None = None
    customer_address_line1: str | None = None
    customer_address_line2: str | None = None
    customer_city: str | None = None
    customer_county: str | None = None
    customer_postcode: str | None = None
    customer_country_code: str | None = None
    sha256: str | None = None
    byte_size: int | None = None
    status: str
    error_text: str | None = None


class StatementDetailOut(StatementOut):
    """Stored snapshot plus freshly rebuilt lines and credit-held footer."""

    lines: list[StatementLineOut]
    credit_held_footer: Decimal


class StatementRunOut(BaseModel):
    """Run fields plus linked-job state, statement summaries and counts."""

    id: uuid.UUID
    run_id: uuid.UUID
    job_id: uuid.UUID | None = None
    period_from: date_type
    period_to: date_type
    selection_kind: str
    customer_group_id: uuid.UUID | None = None
    customer_ids: list[uuid.UUID] | None = None
    job_status: str | None = None
    job_progress: int | None = None
    job_error: str | None = None
    statements: list[StatementOut]
    counts: StatementCountsOut


__all__: list[str] = [
    "StatementAgeingOut",
    "StatementCountsOut",
    "StatementDetailOut",
    "StatementLineOut",
    "StatementOut",
    "StatementPreviewOut",
    "StatementRunCreate",
    "StatementRunCreatedOut",
    "StatementRunOut",
    "StatementRunRetryOut",
    "StatementSelectionIn",
]
