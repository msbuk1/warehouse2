"""Pydantic request and response models for pricing endpoints (feature 14).

The frontend contract (``frontend/src/features/pricing/api.ts``) carries
amounts and quantities as decimal strings end to end, never floats.
Inputs therefore accept decimal strings (Pydantic parses them to
``Decimal``) and outputs serialize ``Decimal`` values back to strings
with :data:`DecimalString`. Dates are ``YYYY-MM-DD`` or null (unbounded).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer

PricingSource = Literal[
    "LINE_OVERRIDE",
    "CUSTOMER_PRICE",
    "HEADER_PRICE_LIST",
    "GROUP_DEFAULT_PRICE_LIST",
    "RETAIL_PRICE",
]
DiscountScopeType = Literal["PRODUCT", "TYPE", "CATEGORY"]


def _decimal_to_string(value: Decimal) -> str:
    return format(value, "f")


DecimalString = Annotated[
    Decimal, PlainSerializer(_decimal_to_string, return_type=str, when_used="json")
]


class PriceListLineOut(BaseModel):
    """One quantity-break line of a price list as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    product_id: uuid.UUID
    product_code: str | None
    product_name: str | None
    min_qty: DecimalString
    unit_price: DecimalString
    valid_from: date | None
    valid_to: date | None
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class PriceListOut(BaseModel):
    """A price list as returned by the API; lines ride along (feature 14)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    is_active: bool
    valid_from: date | None
    valid_to: date | None
    lines: list[PriceListLineOut]
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class PriceListLineInput(BaseModel):
    """One quantity-break line supplied on create or wholesale replace."""

    product_id: uuid.UUID
    min_qty: Decimal = Field(gt=0)
    unit_price: Decimal = Field(ge=0)
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool = True


class PriceListCreateRequest(BaseModel):
    """Create a price list with its quantity-break lines."""

    name: str = Field(min_length=1, max_length=200)
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool = True
    lines: list[PriceListLineInput] = Field(default_factory=list)


class PriceListUpdateRequest(BaseModel):
    """Change editable price-list fields; omitted fields are unchanged.

    ``lines`` omitted means unchanged; supplied (even empty) replaces the
    lines wholesale. ``valid_from``/``valid_to`` supplied as null clear the
    bound (unbounded).
    """

    name: str | None = Field(default=None, min_length=1, max_length=200)
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool | None = None
    lines: list[PriceListLineInput] | None = None


class CustomerPriceOut(BaseModel):
    """A negotiated customer price as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    customer_id: uuid.UUID
    customer_code: str | None
    customer_name: str | None
    product_id: uuid.UUID
    product_code: str | None
    product_name: str | None
    min_qty: DecimalString
    unit_price: DecimalString
    valid_from: date | None
    valid_to: date | None
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class CustomerPriceCreateRequest(BaseModel):
    """Create a negotiated customer price."""

    customer_id: uuid.UUID
    product_id: uuid.UUID
    min_qty: Decimal = Field(gt=0)
    unit_price: Decimal = Field(ge=0)
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool = True


class CustomerPriceUpdateRequest(BaseModel):
    """Change editable customer-price fields; omitted fields are unchanged.

    ``valid_from``/``valid_to`` supplied as null clear the bound.
    """

    customer_id: uuid.UUID | None = None
    product_id: uuid.UUID | None = None
    min_qty: Decimal | None = Field(default=None, gt=0)
    unit_price: Decimal | None = Field(default=None, ge=0)
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool | None = None


class DiscountOut(BaseModel):
    """A percentage discount as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    scope_type: DiscountScopeType
    product_id: uuid.UUID | None
    product_code: str | None
    product_name: str | None
    product_type_id: uuid.UUID | None
    product_type_name: str | None
    category_id: uuid.UUID | None
    category_name: str | None
    discount_pct: DecimalString
    valid_from: date | None
    valid_to: date | None
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class DiscountCreateRequest(BaseModel):
    """Create a discount; exactly the scope's target id must be supplied."""

    scope_type: DiscountScopeType
    product_id: uuid.UUID | None = None
    product_type_id: uuid.UUID | None = None
    category_id: uuid.UUID | None = None
    discount_pct: Decimal = Field(ge=0, le=100)
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool = True


class DiscountUpdateRequest(BaseModel):
    """Change editable discount fields; omitted fields are unchanged.

    The resulting (scope_type, target) pair must name exactly one target:
    supply the new scope's id (other target ids clear with the scope) or
    leave the scope untouched.
    """

    scope_type: DiscountScopeType | None = None
    product_id: uuid.UUID | None = None
    product_type_id: uuid.UUID | None = None
    category_id: uuid.UUID | None = None
    discount_pct: Decimal | None = Field(default=None, ge=0, le=100)
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool | None = None


class PricingPreviewRequest(BaseModel):
    """Preview one resolution without writing anything (O2C-15).

    ``quantity`` is the sales-UoM quantity the breaks compare against
    (O2C-38; conversion from stock quantity happens in order entry).
    """

    product_id: uuid.UUID
    customer_id: uuid.UUID | None = None
    quantity: Decimal = Field(ge=0)
    header_price_list_id: uuid.UUID | None = None
    document_date: date
    line_override_price: Decimal | None = None
    line_override_discount_pct: Decimal | None = None


class PricingPreviewOut(BaseModel):
    """The resolved price, discount and line total as decimal strings."""

    unit_price: DecimalString
    discount_pct: DecimalString
    line_total: DecimalString
    source: PricingSource
    matched_min_qty: DecimalString | None
    price_list_id: uuid.UUID | None
    customer_price_id: uuid.UUID | None
