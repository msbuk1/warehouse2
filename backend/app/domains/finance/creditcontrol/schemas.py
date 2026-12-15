"""Credit-control API schemas (feature 25, chunk 1: statement preview)."""

from __future__ import annotations

import uuid
from datetime import date as date_type
from decimal import Decimal

from pydantic import BaseModel, ConfigDict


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


__all__ = [
    "StatementAgeingOut",
    "StatementLineOut",
    "StatementPreviewOut",
]
