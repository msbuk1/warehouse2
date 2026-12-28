"""Pydantic request/response models for purchase-order endpoints (feature 09).

Request models forbid extra fields, so a client that sends authoritative
totals, a `status` on PATCH or any other undeclared field gets a 422: totals
are always recomputed server-side and status changes only through the named
commands (enter/confirm/cancel/close-short).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import PageMeta
from app.domains.purchasing.orders.models import STATUS_LABELS

PriceSource = Literal["TYPED", "SUPPLIER_ITEM", "LAST_PURCHASE"]


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PurchaseOrderLineRequest(_StrictModel):
    """One order line; `id` echoes an existing line on PATCH (closed-line matching)."""

    id: uuid.UUID | None = None
    product_id: uuid.UUID
    quantity: Decimal = Field(gt=0)
    unit_cost: Decimal | None = Field(
        default=None,
        ge=0,
        description=(
            "Send a price only when the buyer typed it. Leave it out to find the price, "
            "or to keep the price of an existing line. Null finds the price again."
        ),
    )
    discount_percent: Decimal = Field(default=Decimal("0"), ge=0, le=100)
    expected_date: date | None = None
    vat_code_id: uuid.UUID | None = None
    dimensions: dict[str, Any] | list[dict[str, Any]] | None = None
    # Optional lineage stamps (X-27): all three together or none; the
    # service rejects changes to an existing line's stamps on PATCH.
    source_document_type: str | None = None
    source_document_id: str | None = None
    source_line_id: str | None = None


class PurchaseOrderChargeRequest(_StrictModel):
    """One header charge input, mirroring the charges panel's snapshot contract."""

    charge_definition_id: uuid.UUID
    override_amount: Decimal | None = Field(default=None, ge=0)
    override_reason: str | None = Field(default=None, max_length=255)
    is_overridden: bool | None = None


class PurchaseOrderCreateRequest(_StrictModel):
    """Create a purchase order at 20 Entered (default) or 10 Planned."""

    initial_status: Literal[10, 20] = 20
    supplier_id: uuid.UUID | None = None
    warehouse_id: uuid.UUID | None = None
    order_date: date | None = None
    payment_term_id: uuid.UUID | None = None
    reference: str | None = Field(default=None, max_length=100)
    # The three term fields are one choice: sending any replaces all three.
    incoterm_code: str | None = Field(default=None, max_length=3)
    incoterm_version: str | None = Field(default=None, max_length=4)
    incoterm_location: str | None = Field(default=None, max_length=100)
    lines: list[PurchaseOrderLineRequest] = Field(default_factory=list)
    charges: list[PurchaseOrderChargeRequest] = Field(default_factory=list)
    # Feature 32 slice 2 (FX-04): the document currency and, optionally, an
    # explicit rate. Omitted means "resolve from the feed for the order
    # date"; an explicit rate needs rate_source MANUAL or FORWARD and the
    # accounting:currency:edit scope (32B section 5.2).
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    exchange_rate: Decimal | None = Field(default=None, gt=0, decimal_places=12)
    rate_source: Literal["MANUAL", "FORWARD"] | None = None
    forward_contract_ref: str | None = Field(default=None, max_length=50)


class PurchaseOrderCopyRequest(_StrictModel):
    """Copy body: a copy is a new document and may choose its own currency."""

    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    exchange_rate: Decimal | None = Field(default=None, gt=0, decimal_places=12)
    rate_source: Literal["MANUAL", "FORWARD"] | None = None
    forward_contract_ref: str | None = Field(default=None, max_length=50)


class PurchaseOrderUpdateRequest(_StrictModel):
    """PATCH a purchase order; omitted fields are unchanged, lines/charges replace wholesale."""

    supplier_id: uuid.UUID | None = None
    warehouse_id: uuid.UUID | None = None
    order_date: date | None = None
    payment_term_id: uuid.UUID | None = None
    reference: str | None = Field(default=None, max_length=100)
    # The three term fields are one choice: sending any replaces all three.
    incoterm_code: str | None = Field(default=None, max_length=3)
    incoterm_version: str | None = Field(default=None, max_length=4)
    incoterm_location: str | None = Field(default=None, max_length=100)
    lines: list[PurchaseOrderLineRequest] | None = None
    charges: list[PurchaseOrderChargeRequest] | None = None
    # Omitted = unchanged (32B D-B5: these lock once the order is confirmed).
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    exchange_rate: Decimal | None = Field(default=None, gt=0, decimal_places=12)
    rate_source: Literal["MANUAL", "FORWARD"] | None = None
    forward_contract_ref: str | None = Field(default=None, max_length=50)


class PurchaseOrderReasonRequest(_StrictModel):
    """Cancel / close-short body; the service trims and requires non-empty."""

    reason: str = Field(max_length=500)


class PurchaseOrderCommandRequest(_StrictModel):
    """Empty body for enter/confirm commands."""


class PurchaseOrderExportRequest(_StrictModel):
    """Export body: explicit ids win; otherwise the filtered set applies."""

    ids: list[uuid.UUID] | None = None
    status: int | None = None
    supplier_id: uuid.UUID | None = None
    warehouse_id: uuid.UUID | None = None
    search: str | None = Field(default=None, max_length=100)
    date_from: date | None = None
    date_to: date | None = None


class PurchaseOrderLineOut(BaseModel):
    """One order line with its frozen snapshots."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    product_id: uuid.UUID
    product_sku: str
    product_description: str
    product_type_code: str
    uom_id: uuid.UUID
    uom_code: str
    gross_weight_kg: Decimal
    unit_volume_m3: Decimal
    quantity: Decimal
    unit_cost: Decimal
    price_source: PriceSource | None
    supplier_part_number: str | None
    # Set only when the line's delivery terms differ from the order's.
    incoterm_code: str | None
    incoterm_version: str | None
    incoterm_location: str | None
    discount_percent: Decimal
    expected_date: date | None
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal | None
    net_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal
    quantity_received: Decimal
    quantity_closed: Decimal
    quantity_invoiced: Decimal
    closed_by: str | None
    closed_at: datetime | None
    close_reason: str | None
    dimensions: dict[str, Any] | list[dict[str, Any]] | None
    source_document_type: str | None
    source_document_id: str | None
    source_line_id: str | None


class PurchaseOrderChargeOut(BaseModel):
    """One snapshotted header charge with its effective amount and VAT."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    charge_definition_id: uuid.UUID | None
    definition_code: str
    definition_name: str | None
    side: str
    basis: str
    applies_per: str
    rate: Decimal
    basis_quantity: Decimal
    amount: Decimal
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal | None
    account_role: str
    resolved_account_id: uuid.UUID | None
    determination_rule_id: uuid.UUID | None
    override_amount: Decimal | None
    override_reason: str | None
    override_by: str | None
    override_at: datetime | None
    is_overridden: bool
    effective_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal


class PurchaseOrderOut(BaseModel):
    """A purchase order header with lines, charges and recomputed totals."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    status: int
    status_label: str
    version: int
    currency_code: str
    supplier_id: uuid.UUID | None
    supplier_code: str | None
    supplier_name: str | None
    supplier_address_line1: str | None
    supplier_address_line2: str | None
    supplier_city: str | None
    supplier_county: str | None
    supplier_postcode: str | None
    supplier_country_code: str | None
    warehouse_id: uuid.UUID | None
    warehouse_code: str | None
    warehouse_name: str | None
    order_date: date
    payment_term_id: uuid.UUID | None
    payment_term_code: str | None = None
    reference: str | None
    incoterm_code: str | None
    incoterm_version: str | None
    incoterm_location: str | None
    goods_in_instructions: str | None
    line_net_total: Decimal
    line_vat_total: Decimal
    charge_net_total: Decimal
    charge_vat_total: Decimal
    grand_total: Decimal
    # Feature 32 slice 2 (FX-02/FX-04): the snapshotted rate and its source
    # (NULL/NULL means base currency), the base-currency twin totals frozen
    # on the header, and the base currency itself.
    exchange_rate: Decimal | None = None
    rate_source: str | None = None
    forward_contract_ref: str | None = None
    # 32B section 5.3 (FX-04): advisory tolerance warning, non-null only when
    # the stored rate sits beyond FX_RATE_TOLERANCE_PCT from the feed rate for
    # the document date; null for base currency and inside tolerance.
    rate_feed_variance_pct: Decimal | None = None
    line_net_total_base: Decimal
    line_vat_total_base: Decimal
    charge_net_total_base: Decimal
    charge_vat_total_base: Decimal
    grand_total_base: Decimal
    base_currency_code: str
    received_pct: Decimal = Decimal("0")
    earliest_expected_date: date | None = None
    confirmed_by: str | None
    confirmed_at: datetime | None
    cancelled_by: str | None
    cancelled_at: datetime | None
    cancel_reason: str | None
    closed_by: str | None
    closed_at: datetime | None
    created_by: str
    created_at: datetime
    updated_at: datetime
    lines: list[PurchaseOrderLineOut] = Field(default_factory=list)
    charges: list[PurchaseOrderChargeOut] = Field(default_factory=list)


class PurchaseOrderListOut(BaseModel):
    """One list row: header, totals and received percentage (no lines)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_number: str
    status: int
    status_label: str
    version: int
    supplier_id: uuid.UUID | None
    supplier_code: str | None
    supplier_name: str | None
    warehouse_id: uuid.UUID | None
    warehouse_code: str | None
    warehouse_name: str | None
    order_date: date
    payment_term_id: uuid.UUID | None
    reference: str | None
    currency_code: str
    line_net_total: Decimal
    line_vat_total: Decimal
    charge_net_total: Decimal
    charge_vat_total: Decimal
    grand_total: Decimal
    exchange_rate: Decimal | None = None
    rate_source: str | None = None
    forward_contract_ref: str | None = None
    line_net_total_base: Decimal
    line_vat_total_base: Decimal
    charge_net_total_base: Decimal
    charge_vat_total_base: Decimal
    grand_total_base: Decimal
    base_currency_code: str
    received_pct: Decimal = Decimal("0")
    earliest_expected_date: date | None = None
    created_at: datetime
    updated_at: datetime


class PurchaseOrderSummaryOut(BaseModel):
    """Open-order league figures over ALL purchase orders (unfiltered)."""

    open_po_count: int
    open_warehouse_count: int
    value_on_order: Decimal
    late_count: int
    # Receipt dates do not exist in this slice (feature 10); always zero here.
    received_this_month_total: Decimal = Decimal("0")
    received_this_month_count: int = 0


class PurchaseOrderPageOut(BaseModel):
    """List envelope: paged rows plus the all-orders summary."""

    data: list[PurchaseOrderListOut]
    pagination: PageMeta
    summary: PurchaseOrderSummaryOut


def status_label(status: int) -> str:
    """Return the display label for a shared order status code (X-25)."""
    return STATUS_LABELS.get(status, str(status))


__all__ = [
    "PurchaseOrderChargeOut",
    "PurchaseOrderChargeRequest",
    "PurchaseOrderCommandRequest",
    "PurchaseOrderCopyRequest",
    "PurchaseOrderCreateRequest",
    "PurchaseOrderExportRequest",
    "PurchaseOrderLineOut",
    "PurchaseOrderLineRequest",
    "PurchaseOrderListOut",
    "PurchaseOrderOut",
    "PurchaseOrderPageOut",
    "PurchaseOrderReasonRequest",
    "PurchaseOrderSummaryOut",
    "PurchaseOrderUpdateRequest",
    "status_label",
]


class PurchasePricePreviewRequest(_StrictModel):
    """Ask what lines for a supplier's products would take when the order is saved."""

    supplier_id: uuid.UUID
    warehouse_id: uuid.UUID | None = None
    order_date: date | None = Field(
        default=None, description="Lead times count from this date, or from today"
    )
    product_ids: list[uuid.UUID] = Field(min_length=1, max_length=100)
    currency_code: str = Field(default="GBP", pattern="^[A-Z]{3}$")
    purchase_order_id: uuid.UUID | None = Field(
        default=None, description="The order being edited, which is not its own last purchase"
    )


class PurchasePricePreviewOut(BaseModel):
    """One product as this supplier sells it, with nulls for what is not agreed."""

    product_id: uuid.UUID
    unit_cost: Decimal | None
    price_source: PriceSource | None
    source_order_number: str | None
    source_order_date: date | None
    supplier_part_number: str | None
    incoterm_code: str | None
    incoterm_version: str | None
    incoterm_location: str | None
    moq: Decimal | None
    order_multiple: Decimal | None
    expected_date: date | None
