"""Pydantic request/response models for purchase-return endpoints (feature 12).

A return line must name both original lines it corrects (X-27): the goods
receipt line and the purchase invoice line. Request models forbid extra
fields; quantities and amounts are Decimal and re-validated server-side.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import PageMeta


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PurchaseReturnLineRequest(_StrictModel):
    """One returned line against original receipt + invoice lines (X-27)."""

    goods_receipt_line_id: uuid.UUID
    purchase_invoice_line_id: uuid.UUID
    quantity: Decimal = Field(gt=0)
    location_id: uuid.UUID | None = None
    lot_id: uuid.UUID | None = None


class PurchaseReturnCreateRequest(_StrictModel):
    """Post a purchase return (stock OUT) with its debit note."""

    lines: list[PurchaseReturnLineRequest] = Field(min_length=1)
    document_date: date | None = None
    reference: str | None = Field(default=None, max_length=100)
    # Feature 32 slice 2 (FX-04): the return takes its currency from the
    # purchase invoice it corrects; an explicit rate needs rate_source
    # MANUAL or FORWARD and the accounting:currency:edit scope (32B 5.2).
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    exchange_rate: Decimal | None = Field(default=None, gt=0, decimal_places=12)
    rate_source: Literal["MANUAL", "FORWARD"] | None = None
    forward_contract_ref: str | None = Field(default=None, max_length=50)


class PurchaseReturnReverseRequest(_StrictModel):
    """Reverse a posted purchase return; the reason is optional and audited."""

    reason: str | None = Field(default=None, max_length=500)


class PurchaseReturnLineOut(BaseModel):
    """One return line with lineage, original costs and PPV difference."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    goods_receipt_line_id: uuid.UUID
    purchase_invoice_line_id: uuid.UUID
    purchase_order_line_id: uuid.UUID
    product_id: uuid.UUID
    product_sku: str
    product_description: str
    product_type_code: str
    uom_id: uuid.UUID
    uom_code: str
    quantity: Decimal
    invoice_unit_cost: Decimal
    receipt_unit_cost: Decimal
    net_amount: Decimal
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal
    vat_amount: Decimal
    gross_amount: Decimal
    inventory_amount: Decimal
    price_variance_amount: Decimal
    location_id: uuid.UUID | None
    lot_id: uuid.UUID | None
    lot_number: str | None
    serial_number: str | None


class DebitNoteLineOut(BaseModel):
    """One debit-note line mirroring its purchase-return line (X-27)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    purchase_return_line_id: uuid.UUID
    goods_receipt_line_id: uuid.UUID
    purchase_invoice_line_id: uuid.UUID
    purchase_invoice_id: uuid.UUID
    purchase_order_line_id: uuid.UUID
    product_id: uuid.UUID
    product_sku: str
    product_description: str
    quantity: Decimal
    invoice_unit_cost: Decimal
    receipt_unit_cost: Decimal
    net_amount: Decimal
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal
    vat_amount: Decimal
    gross_amount: Decimal
    inventory_amount: Decimal
    price_variance_amount: Decimal


class DebitNoteOut(BaseModel):
    """The debit note issued with a purchase return (R2R-26)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    status: str
    status_label: str
    version: int
    currency_code: str
    purchase_return_id: uuid.UUID
    purchase_invoice_id: uuid.UUID
    supplier_id: uuid.UUID
    document_date: date
    accounting_date: date
    is_late: bool
    net_total: Decimal
    vat_total: Decimal
    grand_total: Decimal
    inventory_total: Decimal
    ppv_total: Decimal
    # Feature 32 slice 2 (FX-02/FX-04): the snapshotted rate and its source
    # (NULL/NULL means base currency) plus the base-currency twin totals
    # frozen with the return (32B D-B6/section 4.2).
    exchange_rate: Decimal | None = None
    rate_source: str | None = None
    forward_contract_ref: str | None = None
    # 32B section 5.3 (FX-04): advisory tolerance warning, non-null only when
    # the stored rate sits beyond FX_RATE_TOLERANCE_PCT from the feed rate for
    # the document date; null for base currency and inside tolerance.
    rate_feed_variance_pct: Decimal | None = None
    net_total_base: Decimal
    vat_total_base: Decimal
    grand_total_base: Decimal
    inventory_total_base: Decimal
    ppv_total_base: Decimal
    base_currency_code: str
    journal_entry_id: uuid.UUID | None
    reversal_journal_entry_id: uuid.UUID | None
    created_at: datetime
    updated_at: datetime
    lines: list[DebitNoteLineOut] = Field(default_factory=list)


class PurchaseReturnOut(BaseModel):
    """A posted purchase return with lines and its debit note."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    status: str
    status_label: str
    version: int
    currency_code: str
    purchase_order_id: uuid.UUID
    purchase_invoice_id: uuid.UUID
    supplier_id: uuid.UUID
    warehouse_id: uuid.UUID | None
    reference: str | None
    document_date: date
    accounting_date: date
    is_late: bool
    total_quantity: Decimal
    net_total: Decimal
    vat_total: Decimal
    grand_total: Decimal
    inventory_total: Decimal
    ppv_total: Decimal
    # Feature 32 slice 2 (FX-02/FX-04): rate fields plus the base-currency
    # twin totals; `inventory_total_base` and `ppv_total_base` convert at the
    # receipt rate snapshotted on the linked goods receipt (32B D-B7).
    exchange_rate: Decimal | None = None
    rate_source: str | None = None
    forward_contract_ref: str | None = None
    # 32B section 5.3 (FX-04): advisory tolerance warning, non-null only when
    # the stored rate sits beyond FX_RATE_TOLERANCE_PCT from the feed rate for
    # the document date; null for base currency and inside tolerance.
    rate_feed_variance_pct: Decimal | None = None
    net_total_base: Decimal
    vat_total_base: Decimal
    grand_total_base: Decimal
    inventory_total_base: Decimal
    ppv_total_base: Decimal
    base_currency_code: str
    stock_document_id: uuid.UUID | None
    journal_entry_id: uuid.UUID | None
    reversal_stock_document_id: uuid.UUID | None
    reversal_journal_entry_id: uuid.UUID | None
    reversed_by: str | None
    reversed_at: datetime | None
    reversal_reason: str | None
    created_by: str
    created_at: datetime
    updated_at: datetime
    lines: list[PurchaseReturnLineOut] = Field(default_factory=list)
    debit_note: DebitNoteOut | None = None


class PurchaseReturnListOut(BaseModel):
    """One list row: header and totals (no lines)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_number: str
    status: str
    status_label: str
    version: int
    purchase_order_id: uuid.UUID
    purchase_invoice_id: uuid.UUID
    supplier_id: uuid.UUID
    document_date: date
    accounting_date: date
    is_late: bool
    total_quantity: Decimal
    grand_total: Decimal
    ppv_total: Decimal
    journal_entry_id: uuid.UUID | None
    debit_note_id: uuid.UUID | None = None
    debit_note_number: str | None = None
    created_at: datetime
    updated_at: datetime


class PurchaseReturnPageOut(BaseModel):
    """List envelope for purchase returns."""

    data: list[PurchaseReturnListOut]
    pagination: PageMeta


class SupplierPerformanceOut(BaseModel):
    """Derived supplier performance (P2P-24); rates are 0..1 fractions."""

    model_config = ConfigDict(from_attributes=True)

    supplier_id: uuid.UUID
    on_time_rate: Decimal | None
    on_time_receipt_lines: int
    receipt_lines_with_expected_date: int
    fill_rate: Decimal | None
    ordered_quantity: Decimal
    received_quantity: Decimal
    price_variance_amount: Decimal
    invoiced_quantity: Decimal
    price_variance_lines: int
    return_rate: Decimal | None
    returned_quantity: Decimal
    credit_on_account: Decimal


__all__ = [
    "DebitNoteLineOut",
    "DebitNoteOut",
    "PurchaseReturnCreateRequest",
    "PurchaseReturnLineOut",
    "PurchaseReturnLineRequest",
    "PurchaseReturnListOut",
    "PurchaseReturnOut",
    "PurchaseReturnPageOut",
    "PurchaseReturnReverseRequest",
    "SupplierPerformanceOut",
]
