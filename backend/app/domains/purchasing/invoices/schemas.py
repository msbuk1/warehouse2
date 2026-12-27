"""Pydantic request/response models for purchase-invoice endpoints (feature 11).

Request models forbid extra fields. A stock invoice line must name its PO
line and its GRN line (X-27); a non-stock line names only its PO line.
``unit_cost`` is the supplier's invoiced net unit cost. Charge overrides
identify a copied charge by its source PO charge or source receipt charge
and always require a reason (X-28).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import PageMeta
from app.domains.purchasing.invoices.models import STATUS_LABELS


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PurchaseInvoiceLineRequest(_StrictModel):
    """One invoiced line against a PO line (and its GRN line for stock)."""

    purchase_order_line_id: uuid.UUID
    goods_receipt_line_id: uuid.UUID | None = None
    quantity: Decimal = Field(gt=0)
    unit_cost: Decimal = Field(ge=0)
    vat_code_id: uuid.UUID | None = None


class PurchaseChargeOverrideRequest(_StrictModel):
    """Override one copied charge's amount; a reason is mandatory (X-28)."""

    source_charge_id: uuid.UUID | None = None
    source_receipt_charge_id: uuid.UUID | None = None
    override_amount: Decimal = Field(ge=0)
    override_reason: str | None = Field(default=None, max_length=255)


class PurchaseInvoiceCreateRequest(_StrictModel):
    """Record a supplier invoice against one received purchase order."""

    purchase_order_id: uuid.UUID
    invoice_reference: str = Field(min_length=1, max_length=100)
    document_date: date | None = None
    lines: list[PurchaseInvoiceLineRequest] = Field(min_length=1)
    charge_overrides: list[PurchaseChargeOverrideRequest] = Field(default_factory=list)
    # Feature 32 slice 2 (FX-04): the invoice takes its currency from the
    # purchase order; an explicit rate needs rate_source MANUAL or FORWARD
    # and the accounting:currency:edit scope (32B section 5.2).
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    exchange_rate: Decimal | None = Field(default=None, gt=0, decimal_places=12)
    rate_source: Literal["MANUAL", "FORWARD"] | None = None
    forward_contract_ref: str | None = Field(default=None, max_length=50)


class PurchaseInvoiceVoidRequest(_StrictModel):
    """Void a recorded invoice; the reason is optional and audited."""

    reason: str | None = Field(default=None, max_length=500)


class PurchaseInvoiceLineOut(BaseModel):
    """One invoiced line with lineage, snapshots and its match result."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    purchase_order_line_id: uuid.UUID
    goods_receipt_line_id: uuid.UUID | None
    product_id: uuid.UUID
    product_sku: str
    product_description: str
    product_type_code: str
    is_stock_line: bool
    uom_id: uuid.UUID
    uom_code: str
    quantity: Decimal
    unit_cost: Decimal
    expected_unit_cost: Decimal
    price_variance_amount: Decimal
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal
    net_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal
    match_result: str
    purchase_expense_account_id: uuid.UUID | None


class PurchaseInvoiceChargeOut(BaseModel):
    """One charge copied onto this invoice and posted to expense (X-28)."""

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
    source_charge_id: uuid.UUID | None
    source_purchase_order_charge_id: uuid.UUID | None = None
    source_receipt_charge_id: uuid.UUID | None
    source_fulfilment_type: str | None
    source_fulfilment_id: str | None
    is_overridden: bool
    effective_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal


class PurchaseInvoiceOut(BaseModel):
    """A recorded purchase invoice with lines, charges and match result."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    status: str
    status_label: str
    version: int
    currency_code: str
    purchase_order_id: uuid.UUID
    purchase_order_number: str | None = None
    supplier_id: uuid.UUID
    warehouse_id: uuid.UUID | None
    invoice_reference: str
    document_date: date
    due_date: date | None
    ap_control_account_id: uuid.UUID | None
    is_opening: bool
    accounting_date: date
    is_late: bool
    match_result: str
    line_net_total: Decimal
    line_vat_total: Decimal
    charge_net_total: Decimal
    charge_vat_total: Decimal
    grand_total: Decimal
    # Feature 32 slice 2 (FX-02/FX-04): the snapshotted rate and its source
    # (NULL/NULL means base currency) and the base-currency twin totals
    # frozen on the header (32B D-B6).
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
    journal_entry_id: uuid.UUID | None
    reversal_journal_entry_id: uuid.UUID | None
    voided_by: str | None
    voided_at: datetime | None
    void_reason: str | None
    created_by: str
    created_at: datetime
    updated_at: datetime
    lines: list[PurchaseInvoiceLineOut] = Field(default_factory=list)
    charges: list[PurchaseInvoiceChargeOut] = Field(default_factory=list)


class PurchaseInvoiceListOut(BaseModel):
    """One list row: header and totals (no lines)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_number: str
    status: str
    status_label: str
    version: int
    purchase_order_id: uuid.UUID
    purchase_order_number: str | None = None
    supplier_id: uuid.UUID
    warehouse_id: uuid.UUID | None
    invoice_reference: str
    document_date: date
    accounting_date: date
    is_late: bool
    match_result: str
    grand_total: Decimal
    journal_entry_id: uuid.UUID | None
    created_at: datetime
    updated_at: datetime


class PurchaseInvoicePageOut(BaseModel):
    """List envelope for purchase invoices."""

    data: list[PurchaseInvoiceListOut]
    pagination: PageMeta


class PurchaseInvoiceMatchLineOut(BaseModel):
    """One line's stored three-way match outcome (P2P-19)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    purchase_order_line_id: uuid.UUID
    goods_receipt_line_id: uuid.UUID | None
    product_id: uuid.UUID
    product_sku: str
    is_stock_line: bool
    quantity: Decimal
    unit_cost: Decimal
    expected_unit_cost: Decimal
    price_variance_amount: Decimal
    match_result: str


class PurchaseInvoiceMatchOut(BaseModel):
    """The stored overall and per-line match results for one invoice."""

    purchase_invoice_id: uuid.UUID
    document_number: str
    status: str
    match_result: str
    is_late: bool | None = None
    lines: list[PurchaseInvoiceMatchLineOut] = Field(default_factory=list)


def status_label(status: str) -> str:
    """Return the display label for a purchase-invoice status."""
    return STATUS_LABELS.get(status, str(status))


__all__ = [
    "PurchaseChargeOverrideRequest",
    "PurchaseInvoiceChargeOut",
    "PurchaseInvoiceCreateRequest",
    "PurchaseInvoiceLineOut",
    "PurchaseInvoiceLineRequest",
    "PurchaseInvoiceListOut",
    "PurchaseInvoiceMatchLineOut",
    "PurchaseInvoiceMatchOut",
    "PurchaseInvoiceOut",
    "PurchaseInvoicePageOut",
    "PurchaseInvoiceVoidRequest",
    "status_label",
]
