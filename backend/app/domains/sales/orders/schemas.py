"""Pydantic request/response models for sales-order endpoints (feature 15).

Request models forbid extra fields, so a client that sends authoritative
totals, a `status` on PATCH or any other undeclared field gets a 422: totals
are always recomputed server-side and status changes only through the named
commands (enter/plan/acknowledge/cancel/close-short).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import PageMeta
from app.domains.sales.orders.models import STATUS_LABELS

_ADDRESS_200 = Field(default=None, max_length=200)
_CITY_100 = Field(default=None, max_length=100)
_POSTCODE_20 = Field(default=None, max_length=20)
_COUNTRY_2 = Field(default=None, max_length=2)


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _DeliveryFields(_StrictModel):
    """Pick a saved delivery address, or type a one-off one (CDA-04).

    Without either, a new order takes the customer's default address.
    """

    delivery_address_id: uuid.UUID | None = None
    delivery_address_line1: str | None = _ADDRESS_200
    delivery_address_line2: str | None = _ADDRESS_200
    delivery_city: str | None = _CITY_100
    delivery_county: str | None = _CITY_100
    delivery_postcode: str | None = _POSTCODE_20
    delivery_country_code: str | None = _COUNTRY_2


class SalesOrderLineRequest(_StrictModel):
    """One order line; `id` echoes an existing line on PATCH (guard matching)."""

    id: uuid.UUID | None = None
    product_id: uuid.UUID
    quantity: Decimal = Field(gt=0)
    unit_price: Decimal | None = Field(default=None, ge=0)
    discount_percent: Decimal | None = Field(default=None, ge=0, le=100)
    vat_code_id: uuid.UUID | None = None
    dimensions: dict[str, Any] | list[dict[str, Any]] | None = None
    dimension_override_reason: str | None = Field(default=None, max_length=500)


class SalesOrderChargeRequest(_StrictModel):
    """One header charge input, mirroring the charges panel's snapshot contract."""

    charge_definition_id: uuid.UUID
    override_amount: Decimal | None = Field(default=None, ge=0)
    override_reason: str | None = Field(default=None, max_length=255)
    is_overridden: bool | None = None


class SalesOrderCreateRequest(_DeliveryFields):
    """Create a sales order at 20 Entered (default) or 10 Planned."""

    initial_status: Literal[10, 20] = 20
    customer_id: uuid.UUID | None = None
    warehouse_id: uuid.UUID | None = None
    order_date: date | None = None
    required_date: date | None = None
    payment_term_id: uuid.UUID | None = None
    price_list_id: uuid.UUID | None = None
    fulfilment_method_id: uuid.UUID | None = None
    reference: str | None = Field(default=None, max_length=100)
    lines: list[SalesOrderLineRequest] = Field(default_factory=list)
    charges: list[SalesOrderChargeRequest] = Field(default_factory=list)
    # Feature 32 slice 2 (FX-04): the document currency and, optionally, an
    # explicit rate. Omitted means "resolve from the feed for the order
    # date"; an explicit rate needs rate_source MANUAL or FORWARD and the
    # accounting:currency:edit scope (32B section 5.2).
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    exchange_rate: Decimal | None = Field(default=None, gt=0, decimal_places=12)
    rate_source: Literal["MANUAL", "FORWARD"] | None = None
    forward_contract_ref: str | None = Field(default=None, max_length=50)


class SalesOrderUpdateRequest(_DeliveryFields):
    """PATCH a sales order; omitted fields are unchanged, lines/charges replace wholesale."""

    customer_id: uuid.UUID | None = None
    warehouse_id: uuid.UUID | None = None
    order_date: date | None = None
    required_date: date | None = None
    payment_term_id: uuid.UUID | None = None
    price_list_id: uuid.UUID | None = None
    # Omitted keeps the order's method; null is refused (FFM-13).
    fulfilment_method_id: uuid.UUID | None = None
    reference: str | None = Field(default=None, max_length=100)
    lines: list[SalesOrderLineRequest] | None = None
    charges: list[SalesOrderChargeRequest] | None = None
    # Omitted = unchanged (32B D-B5: these lock once acknowledged).
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    exchange_rate: Decimal | None = Field(default=None, gt=0, decimal_places=12)
    rate_source: Literal["MANUAL", "FORWARD"] | None = None
    forward_contract_ref: str | None = Field(default=None, max_length=50)


class SalesOrderReasonRequest(_StrictModel):
    """Cancel / close-short body; the service trims and requires non-empty."""

    reason: str = Field(max_length=500)


class SalesOrderCommandRequest(_StrictModel):
    """Empty body for enter/plan commands."""


class SalesOrderAcknowledgeRequest(_StrictModel):
    """Acknowledge body; an override reason is only read when over the limit."""

    credit_override_reason: str | None = Field(default=None, max_length=500)


class CustomerHoldRequest(_StrictModel):
    """Hold/unhold body; the service trims and requires a non-empty reason (R2R-74)."""

    reason: str = Field(max_length=500)


class SalesOrderLineOut(BaseModel):
    """One order line with its frozen snapshots and fulfilment counters."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    product_id: uuid.UUID
    product_sku: str
    product_description: str
    product_type_code: str
    uom_id: uuid.UUID
    uom_code: str
    stock_uom_id: uuid.UUID
    stock_uom_code: str
    sales_uom_conversion: Decimal
    gross_weight_kg: Decimal
    unit_volume_m3: Decimal
    warehouse_id: uuid.UUID | None
    warehouse_code: str | None
    quantity: Decimal
    unit_price: Decimal
    discount_percent: Decimal
    price_source: str | None
    is_price_override: bool
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal | None
    net_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal
    fulfilment_status: str
    quantity_allocated: Decimal
    quantity_fulfilled: Decimal
    quantity_invoiced: Decimal
    quantity_invoiced_stock_uom: Decimal = Decimal("0")
    quantity_closed: Decimal
    closed_by: str | None
    closed_at: datetime | None
    close_reason: str | None
    dimensions: dict[str, Any] | list[dict[str, Any]] | None
    source_document_type: str | None
    source_document_id: str | None
    source_line_id: str | None


class SalesOrderChargeOut(BaseModel):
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


class SalesOrderOut(BaseModel):
    """A sales order header with lines, charges and recomputed totals."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    status: int
    status_label: str
    version: int
    currency_code: str
    customer_id: uuid.UUID | None
    customer_code: str | None
    customer_name: str | None
    customer_address_line1: str | None
    customer_address_line2: str | None
    customer_city: str | None
    customer_county: str | None
    customer_postcode: str | None
    customer_country_code: str | None
    # The saved address used; null means a one-off address (CDA-04).
    delivery_address_id: uuid.UUID | None = None
    delivery_address_name: str | None = None
    delivery_address_line1: str | None
    delivery_address_line2: str | None
    delivery_city: str | None
    delivery_county: str | None
    delivery_postcode: str | None
    delivery_country_code: str | None
    warehouse_id: uuid.UUID | None
    warehouse_code: str | None
    warehouse_name: str | None
    # Feature 47: required method reference and the settings frozen at entry.
    fulfilment_method_id: uuid.UUID
    fulfilment_method_code: str
    fulfilment_method_name: str
    fulfilment_allocation_mode: str
    fulfilment_ship_complete: bool
    fulfilment_non_stock_invoicing: str
    fulfilment_invoice_timing: str
    fulfilment_despatch_method_id: uuid.UUID | None = None
    fulfilment_default_warehouse_id: uuid.UUID | None = None
    order_date: date
    required_date: date | None
    due_date: date | None
    payment_term_id: uuid.UUID | None
    payment_term_code: str | None = None
    price_list_id: uuid.UUID | None
    reference: str | None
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
    # FX-10 / 32B D-P4: an advisory warning, never a conversion.
    currency_mismatch: bool = False
    price_list_currency_code: str | None = None
    acknowledged_by: str | None
    acknowledged_at: datetime | None
    credit_exposure_at_acknowledgement: Decimal | None
    credit_override_reason: str | None
    credit_override_by: str | None
    credit_override_at: datetime | None
    approval_id: uuid.UUID | None
    cancelled_by: str | None
    cancelled_at: datetime | None
    cancel_reason: str | None
    closed_by: str | None
    closed_at: datetime | None
    created_by: str
    created_at: datetime
    updated_at: datetime
    lines: list[SalesOrderLineOut] = Field(default_factory=list)
    charges: list[SalesOrderChargeOut] = Field(default_factory=list)


class SalesOrderAcknowledgeOut(SalesOrderOut):
    """The acknowledged order plus the credit/allocation decision detail."""

    credit_exposure: Decimal
    credit_limit: Decimal
    credit_warning: str | None
    credit_override_used: bool
    allocation_requested_lines: int
    allocation_allocated_lines: int
    allocation_shortfall_lines: int


class SalesOrderListOut(BaseModel):
    """One list row: header and totals (no lines)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_number: str
    status: int
    status_label: str
    version: int
    customer_id: uuid.UUID | None
    customer_code: str | None
    customer_name: str | None
    warehouse_id: uuid.UUID | None
    warehouse_code: str | None
    warehouse_name: str | None
    order_date: date
    required_date: date | None
    due_date: date | None
    payment_term_id: uuid.UUID | None
    price_list_id: uuid.UUID | None
    reference: str | None
    line_net_total: Decimal
    line_vat_total: Decimal
    charge_net_total: Decimal
    charge_vat_total: Decimal
    grand_total: Decimal
    created_at: datetime
    updated_at: datetime


class SalesOrderSummaryOut(BaseModel):
    """Open-order league figures over ALL sales orders (unfiltered)."""

    open_so_count: int
    open_customer_count: int
    value_on_order: Decimal
    overdue_count: int


class SalesOrderPageOut(BaseModel):
    """List envelope: paged rows plus the all-orders summary."""

    data: list[SalesOrderListOut]
    pagination: PageMeta
    summary: SalesOrderSummaryOut


def status_label(status: int) -> str:
    """Return the display label for a shared order status code (X-25)."""
    return STATUS_LABELS.get(status, str(status))


__all__ = [
    "CustomerHoldRequest",
    "SalesOrderAcknowledgeOut",
    "SalesOrderAcknowledgeRequest",
    "SalesOrderChargeOut",
    "SalesOrderChargeRequest",
    "SalesOrderCommandRequest",
    "SalesOrderCreateRequest",
    "SalesOrderLineOut",
    "SalesOrderLineRequest",
    "SalesOrderListOut",
    "SalesOrderOut",
    "SalesOrderPageOut",
    "SalesOrderReasonRequest",
    "SalesOrderSummaryOut",
    "SalesOrderUpdateRequest",
    "status_label",
]
