"""Pydantic request and response models for charge definition endpoints."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

ChargeSide = Literal["SALES", "PURCHASE"]
ChargeBasis = Literal["FLAT", "WEIGHT", "VOLUME"]
ChargeAppliesPer = Literal["ORDER", "SHIPMENT", "RECEIPT"]
ChargeAccountRole = Literal["PURCHASE_EXPENSE", "FREIGHT_IN", "SALES_REVENUE"]


class ChargeDefinitionOut(BaseModel):
    """A charge definition as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    description: str | None
    side: str
    basis: str
    applies_per: str
    rate: Decimal
    vat_code_id: uuid.UUID | None
    account_role: str
    valid_from: date | None
    valid_to: date | None
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ChargeDefinitionCreateRequest(BaseModel):
    """Create a charge definition."""

    code: str = Field(min_length=1, max_length=30)
    description: str | None = Field(default=None, max_length=500)
    side: ChargeSide
    basis: ChargeBasis
    applies_per: ChargeAppliesPer
    rate: Decimal = Field(ge=0)
    vat_code_id: uuid.UUID | None = None
    account_role: ChargeAccountRole
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool = True


class ChargeDefinitionUpdateRequest(BaseModel):
    """Change editable charge-definition fields; omitted fields are unchanged.

    ``code`` may be echoed back unchanged but never altered (X-20).
    """

    code: str | None = Field(default=None, min_length=1, max_length=30)
    description: str | None = Field(default=None, max_length=500)
    side: ChargeSide | None = None
    basis: ChargeBasis | None = None
    applies_per: ChargeAppliesPer | None = None
    rate: Decimal | None = Field(default=None, ge=0)
    vat_code_id: uuid.UUID | None = None
    account_role: ChargeAccountRole | None = None
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool | None = None


class ChargeCalculateLineRequest(BaseModel):
    """One stock-converted line for the calculate preview.

    ``quantity_stock`` is the stock-converted quantity (O2C-38), sent as a
    decimal string; ``is_stock`` overrides the product-type stock exclusion.
    """

    product_id: uuid.UUID
    quantity_stock: Decimal
    is_stock: bool | None = None


class ChargeCalculateRequest(BaseModel):
    """Preview a charge calculation without writing anything (X-28)."""

    definition_id: uuid.UUID
    document_date: date | None = None
    lines: list[ChargeCalculateLineRequest] = Field(default_factory=list)
    fulfilled_quantities: dict[str, Decimal] | None = None


class ChargeCalculateOut(BaseModel):
    """The authoritative preview: calculated amounts as decimal strings plus
    the effective account (UNRESOLVED shape when nothing resolves)."""

    definition_id: uuid.UUID
    basis_quantity: str
    amount: str
    vat_code_id: uuid.UUID | None
    vat_rate_pct: str | None
    account_id: uuid.UUID | None
    account_code: str | None
    account_name: str | None
    account_role: str
    source: str
    rule_id: uuid.UUID | None
    trace: list[dict[str, Any]] = Field(default_factory=list)
