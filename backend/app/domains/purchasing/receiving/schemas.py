"""Pydantic request/response models for goods-receipt endpoints (feature 10).

Request models forbid extra fields. A receipt line must name a purchase
order line (X-27); there is deliberately no unmatched-line shape, so an
"unexpected item" is recorded as a wrong-item discrepancy on the PO line it
arrived against (P2P-11). ``unit_cost`` is optional: omitted, the PO line's
snapshotted cost is used; supplied and different, a price discrepancy is
raised and the recorded cost drives WAC and GRNI (P2P-16).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import PageMeta
from app.domains.purchasing.receiving.models import STATUS_LABELS


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class GoodsReceiptLineRequest(_StrictModel):
    """One received line against a PO line (lot/serial per feature 08)."""

    purchase_order_line_id: uuid.UUID
    quantity: Decimal = Field(gt=0)
    location_id: uuid.UUID | None = None
    unit_cost: Decimal | None = Field(default=None, ge=0)
    lot_number: str | None = Field(default=None, max_length=100)
    expiry_date: date | None = None
    serial_number: str | None = Field(default=None, max_length=100)
    # Manual discrepancies a receiver can flag on entry (P2P-14). Quantity
    # and price discrepancies are raised automatically by the service.
    discrepancy_type: Literal["CONDITION", "WRONG_ITEM"] | None = None
    discrepancy_notes: str | None = Field(default=None, max_length=1000)
    evidence_reference: str | None = Field(default=None, max_length=255)


class GoodsReceiptCreateRequest(_StrictModel):
    """Post a goods receipt against one confirmed/partial PO."""

    purchase_order_id: uuid.UUID
    receipt_date: date | None = None
    reference: str | None = Field(default=None, max_length=100)
    lines: list[GoodsReceiptLineRequest] = Field(min_length=1)
    # Feature 32 slice 2 (FX-04): the document currency and, optionally, an
    # explicit rate. Omitted means "resolve from the feed for the receipt
    # date"; an explicit rate needs rate_source MANUAL or FORWARD and the
    # accounting:currency:edit scope (32B section 5.2).
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    exchange_rate: Decimal | None = Field(default=None, gt=0, decimal_places=12)
    rate_source: Literal["MANUAL", "FORWARD"] | None = None
    forward_contract_ref: str | None = Field(default=None, max_length=50)


class GoodsReceiptReverseRequest(_StrictModel):
    """Empty body for the reverse command."""


class GoodsReceiptLineOut(BaseModel):
    """One received line with its PO-line lineage and cost snapshot."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    purchase_order_line_id: uuid.UUID
    product_id: uuid.UUID
    product_sku: str
    product_description: str
    product_type_code: str
    uom_id: uuid.UUID
    uom_code: str
    quantity: Decimal
    unit_cost: Decimal
    line_net_amount: Decimal
    ordered_quantity: Decimal
    quantity_received_before: Decimal
    quantity_received_after: Decimal
    is_stock_line: bool
    location_id: uuid.UUID | None
    lot_id: uuid.UUID | None
    lot_number: str | None
    expiry_date: date | None
    serial_number: str | None
    stock_document_line_id: uuid.UUID | None


class GoodsReceiptChargeOut(BaseModel):
    """One recalculated receipt-level charge (stored, not posted)."""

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
    source_fulfilment_type: str | None
    source_fulfilment_id: str | None
    is_overridden: bool
    effective_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal


class ReceivingDiscrepancyOut(BaseModel):
    """One informational receiving discrepancy (P2P-14)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    goods_receipt_id: uuid.UUID
    goods_receipt_number: str | None = None
    goods_receipt_status: int | None = None
    goods_receipt_line_id: uuid.UUID | None
    purchase_order_id: uuid.UUID
    purchase_order_number: str | None = None
    purchase_order_line_id: uuid.UUID | None
    product_id: uuid.UUID | None
    discrepancy_type: str
    status: str
    ordered_quantity: Decimal | None
    received_quantity: Decimal | None
    quantity_variance: Decimal | None
    expected_unit_cost: Decimal | None
    recorded_unit_cost: Decimal | None
    notes: str
    evidence_reference: str | None
    recorded_by: str
    created_at: datetime


class GoodsReceiptOut(BaseModel):
    """A posted goods receipt with lines, charges and discrepancies."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    status: int
    status_label: str
    version: int
    currency_code: str
    purchase_order_id: uuid.UUID
    purchase_order_number: str | None = None
    supplier_id: uuid.UUID | None
    warehouse_id: uuid.UUID | None
    receipt_date: date
    reference: str | None
    stock_document_id: uuid.UUID | None
    journal_entry_id: uuid.UUID | None
    reversal_stock_document_id: uuid.UUID | None
    reversal_journal_entry_id: uuid.UUID | None
    reversed_by: str | None
    reversed_at: datetime | None
    total_quantity: Decimal
    receipt_net_total: Decimal
    # Feature 32 slice 2 (FX-02/FX-04): the snapshotted rate and its source
    # (NULL/NULL means base currency), the base-currency twin frozen on the
    # header, and the base currency itself.
    exchange_rate: Decimal | None = None
    rate_source: str | None = None
    forward_contract_ref: str | None = None
    # 32B section 5.3 (FX-04): advisory tolerance warning, non-null only when
    # the stored rate sits beyond FX_RATE_TOLERANCE_PCT from the feed rate for
    # the document date; null for base currency and inside tolerance.
    rate_feed_variance_pct: Decimal | None = None
    receipt_net_total_base: Decimal
    base_currency_code: str
    created_by: str
    created_at: datetime
    updated_at: datetime
    lines: list[GoodsReceiptLineOut] = Field(default_factory=list)
    charges: list[GoodsReceiptChargeOut] = Field(default_factory=list)
    discrepancies: list[ReceivingDiscrepancyOut] = Field(default_factory=list)


class GoodsReceiptListOut(BaseModel):
    """One list row: header and totals (no lines)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_number: str
    status: int
    status_label: str
    version: int
    purchase_order_id: uuid.UUID
    purchase_order_number: str | None = None
    supplier_id: uuid.UUID | None
    warehouse_id: uuid.UUID | None
    receipt_date: date
    reference: str | None
    stock_document_id: uuid.UUID | None
    journal_entry_id: uuid.UUID | None
    total_quantity: Decimal
    receipt_net_total: Decimal
    created_at: datetime
    updated_at: datetime


class GoodsReceiptPageOut(BaseModel):
    """List envelope for goods receipts."""

    data: list[GoodsReceiptListOut]
    pagination: PageMeta


class ReceivingDiscrepancyPageOut(BaseModel):
    """List envelope for receiving discrepancies."""

    data: list[ReceivingDiscrepancyOut]
    pagination: PageMeta


def status_label(status: int) -> str:
    """Return the display label for a goods-receipt status code."""
    return STATUS_LABELS.get(status, str(status))


__all__ = [
    "GoodsReceiptChargeOut",
    "GoodsReceiptCreateRequest",
    "GoodsReceiptLineOut",
    "GoodsReceiptLineRequest",
    "GoodsReceiptListOut",
    "GoodsReceiptOut",
    "GoodsReceiptPageOut",
    "GoodsReceiptReverseRequest",
    "ReceivingDiscrepancyOut",
    "ReceivingDiscrepancyPageOut",
    "status_label",
]
