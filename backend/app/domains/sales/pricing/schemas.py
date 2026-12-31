"""Pydantic request and response models for pricing endpoints (feature 14/31).

The frontend contract carries amounts and quantities as decimal strings end to
end, never floats. Inputs therefore accept decimal strings (Pydantic parses
them to ``Decimal``) and outputs serialize ``Decimal`` values back to strings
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
PriceListKind = Literal["GENERAL", "CUSTOMER", "ALL"]


def _decimal_to_string(value: Decimal) -> str:
    return format(value, "f")


DecimalString = Annotated[
    Decimal, PlainSerializer(_decimal_to_string, return_type=str, when_used="json")
]


class PriceListBreakOut(BaseModel):
    """One optional quantity break of a product price."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    min_qty: DecimalString
    unit_price: DecimalString


class PriceListProductOut(BaseModel):
    """One product in a price-list range with its base price and breaks."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    product_id: uuid.UUID
    product_code: str | None
    product_name: str | None
    product_rrp: DecimalString | None
    unit_price: DecimalString
    breaks: list[PriceListBreakOut]


class PriceListRangeOut(BaseModel):
    """One effective date range of a price list with its products.

    ``product_count`` and ``break_count`` always cover the whole range, even
    when ``products`` is omitted by a summary read (``include_products=false``)
    or the range-products grid is filtered to one page.
    """

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    valid_from: date | None
    valid_to: date | None
    products: list[PriceListProductOut]
    product_count: int = 0
    break_count: int = 0


class PriceListOut(BaseModel):
    """A general price list or customer-specific price structure."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    customer_id: uuid.UUID | None
    customer_code: str | None
    customer_name: str | None
    is_active: bool
    # Feature 32 slice 3 (32B D-P1): one currency per list, and whether the
    # stored prices are gross (tax-inclusive RRP) or net.
    currency_code: str
    prices_include_tax: bool
    ranges: list[PriceListRangeOut]
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class PriceListBreakInput(BaseModel):
    """One optional quantity break supplied on create or wholesale replace."""

    model_config = ConfigDict(extra="forbid")

    min_qty: Decimal = Field(gt=1)
    unit_price: Decimal = Field(ge=0)


class PriceListProductInput(BaseModel):
    """One product supplied in a price-list range."""

    model_config = ConfigDict(extra="forbid")

    product_id: uuid.UUID
    unit_price: Decimal = Field(ge=0)
    breaks: list[PriceListBreakInput] = Field(default_factory=list)


class PriceListRangeInput(BaseModel):
    """One effective date range supplied on create or range replacement."""

    model_config = ConfigDict(extra="forbid")

    valid_from: date | None = None
    valid_to: date | None = None
    products: list[PriceListProductInput] = Field(default_factory=list)


class PriceListCreateRequest(BaseModel):
    """Create a general price list or a customer-specific price structure.

    ``name`` is required for general lists and optional for customer
    structures (auto-generated from the customer code when omitted/blank).
    """

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, max_length=200)
    customer_id: uuid.UUID | None = None
    is_active: bool = True
    currency_code: str = Field(default="GBP", min_length=3, max_length=3)
    prices_include_tax: bool = False
    ranges: list[PriceListRangeInput] = Field(default_factory=list)


class PriceListUpdateRequest(BaseModel):
    """Change editable price-list fields; omitted fields are unchanged.

    ``ranges`` omitted means unchanged; supplied (even empty) replaces the
    ranges tree wholesale. ``customer_id`` is immutable and rejected as an
    unknown field.
    """

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, max_length=200)
    is_active: bool | None = None
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    prices_include_tax: bool | None = None
    ranges: list[PriceListRangeInput] | None = None


class PriceListRangeCreateRequest(BaseModel):
    """Add one effective date range to an existing price list."""

    model_config = ConfigDict(extra="forbid")

    valid_from: date | None = None
    valid_to: date | None = None


class PriceListRangeUpdateRequest(BaseModel):
    """Change one range's effective dates; omitted fields are unchanged."""

    model_config = ConfigDict(extra="forbid")

    valid_from: date | None = None
    valid_to: date | None = None


class PriceListRangeProductsAddRequest(BaseModel):
    """Bulk-add product rows to one range."""

    model_config = ConfigDict(extra="forbid")

    products: list[PriceListProductInput] = Field(min_length=1)


class PriceListRangeProductsAddOut(BaseModel):
    """Products added to a range and requested products already present."""

    added: list[PriceListProductOut]
    skipped_product_ids: list[uuid.UUID]


class PriceListRangeProductUpdateRequest(BaseModel):
    """Inline edit of one product row in a range (base price only)."""

    model_config = ConfigDict(extra="forbid")

    unit_price: Decimal = Field(ge=0)


class PriceListRangeProductBreaksUpdateRequest(BaseModel):
    """Replace every quantity break for one product row as one unit."""

    model_config = ConfigDict(extra="forbid")

    breaks: list[PriceListBreakInput] = Field(default_factory=list)


class DiscountOut(BaseModel):
    """A percentage discount as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    scope_type: DiscountScopeType
    product_id: uuid.UUID | None
    product_code: str | None
    product_name: str | None
    product_type_code: str | None
    product_type_name: str | None
    category_code: str | None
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
    product_type_code: str | None = Field(default=None, max_length=20)
    category_code: str | None = Field(default=None, max_length=10)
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
    product_type_code: str | None = Field(default=None, max_length=20)
    category_code: str | None = Field(default=None, max_length=10)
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
    price_list_name: str | None
    # 32B section 9: the preview is currency- and tax-inclusive-aware so the
    # caller can warn on a mismatch (D-P4) and derive net/VAT (D-P3).
    price_list_currency_code: str | None = None
    prices_include_tax: bool = False


class RepriceRequest(BaseModel):
    """Reprice one list from the base-currency list of the same scope (32B §8).

    ``rate`` omitted resolves from the feed against ``rate_date`` (default
    today) and 422s with ``missing_exchange_rate`` when no rate exists in
    the seven-day look-back. ``dry_run`` reports the same numbers and
    writes nothing. ``price_point_rounding`` is the optional retail ladder
    from feature 32 answer 1 — a major-unit tail such as ``0.99`` snapped to
    the nearest price point — and is accepted only on a tax-inclusive (RRP)
    price list; trade lists round to the currency's minor units.
    """

    model_config = ConfigDict(extra="forbid")
    rate: Decimal | None = None
    rate_date: date | None = None
    dry_run: bool = False
    price_point_rounding: str | None = Field(default=None, max_length=10)


class RepriceSkippedOut(BaseModel):
    """One product left untouched because the base list has no matching row."""

    product_id: uuid.UUID
    reason: str


class RepriceOut(BaseModel):
    """What a reprice did — or would do, when ``dry_run`` is set."""

    updated: int
    skipped: list[RepriceSkippedOut]
    rate: DecimalString
    rate_source: str | None
    dry_run: bool
