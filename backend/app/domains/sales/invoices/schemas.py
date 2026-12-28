"""Pydantic request/response models for sales-invoice endpoints (feature 17).

Request models forbid extra fields. A stock invoice line names its SO line
and dispatched shipment line (X-27); a non-stock line names only its SO
line. Credit-note lines name the original invoice line. Amounts and
quantities are Decimal throughout; services re-validate every bound.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import PageMeta
from app.domains.sales.invoices.models import STATUS_LABELS


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SalesInvoiceLineRequest(_StrictModel):
    """One invoiced line: SO line, plus shipment line for stock lines."""

    sales_order_line_id: uuid.UUID
    quantity: Decimal = Field(gt=0)
    shipment_line_id: uuid.UUID | None = None
    vat_code_id: uuid.UUID | None = None


class SalesInvoiceCreateRequest(_StrictModel):
    """Issue a sales invoice against one sales order."""

    sales_order_id: uuid.UUID
    document_date: date | None = None
    lines: list[SalesInvoiceLineRequest] = Field(min_length=1)
    # Feature 32 slice 2 (FX-04): the invoice takes its currency from the
    # sales order; an explicit rate needs rate_source MANUAL or FORWARD and
    # the accounting:currency:edit scope (32B section 5.2).
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    exchange_rate: Decimal | None = Field(default=None, gt=0, decimal_places=12)
    rate_source: Literal["MANUAL", "FORWARD"] | None = None
    forward_contract_ref: str | None = Field(default=None, max_length=50)


class CreditNoteLineRequest(_StrictModel):
    """One credited line against an original invoice line (X-27)."""

    sales_invoice_line_id: uuid.UUID
    quantity: Decimal = Field(gt=0)


class CreditNoteCreateRequest(_StrictModel):
    """Issue a credit note against one original sales invoice."""

    original_invoice_id: uuid.UUID
    document_date: date | None = None
    lines: list[CreditNoteLineRequest] = Field(min_length=1)
    # A credit note keeps the original invoice's currency (32B section 5).
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    exchange_rate: Decimal | None = Field(default=None, gt=0, decimal_places=12)
    rate_source: Literal["MANUAL", "FORWARD"] | None = None
    forward_contract_ref: str | None = Field(default=None, max_length=50)


class SalesInvoiceVoidRequest(_StrictModel):
    """Void a sales invoice / credit note; the reason is optional and audited."""

    reason: str | None = Field(default=None, max_length=500)


class WriteOffCreateRequest(_StrictModel):
    """Write off part or all of an invoice's open balance (R2R-82)."""

    amount: Decimal = Field(gt=0)
    reason_code: str = Field(min_length=1, max_length=50)
    reason_text: str = Field(min_length=1, max_length=500)
    document_date: date | None = None


class WriteOffReverseRequest(_StrictModel):
    """Reverse a write-off allocation; the reason is optional and audited."""

    reason: str | None = Field(default=None, max_length=500)


class ReturnLineRequest(_StrictModel):
    """One return line: stocked (disposition) or non-stocked RMA (DEC-24)."""

    sales_order_line_id: uuid.UUID
    quantity: Decimal = Field(gt=0)
    is_stocked: bool = True
    disposition: str | None = None
    sales_invoice_line_id: uuid.UUID | None = None
    shipment_line_id: uuid.UUID | None = None
    location_id: uuid.UUID | None = None
    lot_id: uuid.UUID | None = None
    lot_number: str | None = Field(default=None, max_length=100)
    serial_number: str | None = Field(default=None, max_length=100)
    untraceable_reason: str | None = Field(default=None, max_length=255)


class SalesReturnCreateRequest(_StrictModel):
    """Open an RMA against a sales order."""

    sales_order_id: uuid.UUID
    rma_reference: str = Field(min_length=1, max_length=100)
    reason_code: str = Field(min_length=1, max_length=50)
    reason_text: str | None = Field(default=None, max_length=500)
    sales_invoice_id: uuid.UUID | None = None
    lines: list[ReturnLineRequest] = Field(min_length=1)


class ReturnReceiptLineRequest(_StrictModel):
    """One physical receipt against a stocked return line."""

    sales_return_line_id: uuid.UUID
    location_id: uuid.UUID
    lot_id: uuid.UUID | None = None
    lot_number: str | None = Field(default=None, max_length=100)
    serial_number: str | None = Field(default=None, max_length=100)


class SalesReturnReceiptRequest(_StrictModel):
    """Record the stock receipt for a return (R2R-20)."""

    document_date: date | None = None
    lines: list[ReturnReceiptLineRequest] = Field(min_length=1)


class SalesReturnCreditRequest(_StrictModel):
    """Issue the linked credit note for a return (R2R-20)."""

    document_date: date | None = None


class SalesInvoiceLineOut(BaseModel):
    """One invoiced line with lineage and snapshots (X-27)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    sales_order_line_id: uuid.UUID
    original_invoice_line_id: uuid.UUID | None
    shipment_line_id: uuid.UUID | None
    product_id: uuid.UUID
    product_sku: str
    product_description: str
    product_type_code: str
    is_stock_line: bool
    uom_id: uuid.UUID
    uom_code: str
    stock_uom_id: uuid.UUID
    stock_uom_code: str
    sales_uom_conversion: Decimal
    quantity: Decimal
    quantity_stock_uom: Decimal
    unit_price: Decimal
    discount_percent: Decimal
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal
    net_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal
    revenue_account_id: uuid.UUID | None


class SalesInvoiceChargeOut(BaseModel):
    """One charge copied onto this invoice and posted to charge income."""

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
    source_sales_order_charge_id: uuid.UUID | None = None
    source_shipment_charge_id: uuid.UUID | None
    source_fulfilment_type: str | None
    source_fulfilment_id: str | None
    is_overridden: bool
    effective_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal


class SalesInvoiceReceiptAllocationOut(BaseModel):
    """A receipt-funded allocation against one sales invoice.

    ``source_payment_id`` is the receipt that funded the allocation: the
    payment itself for a CASH allocation, or the receipt that created the
    customer credit for a PARTY_CREDIT allocation (null when that credit
    came from a credit note). ``receipt_unallocated_amount`` is the
    funding receipt's current unallocated balance after later credit
    applications.
    """

    id: uuid.UUID
    source_payment_id: uuid.UUID | None
    source_document_number: str | None
    party_credit_id: uuid.UUID | None
    source_type: str
    amount: Decimal
    status: str
    receipt_amount: Decimal | None
    receipt_unallocated_amount: Decimal | None


class SalesInvoiceOut(BaseModel):
    """An issued sales invoice / credit note with lines and charges."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    invoice_type: str
    status: str
    status_label: str
    version: int
    currency_code: str
    sales_order_id: uuid.UUID
    customer_id: uuid.UUID
    warehouse_id: uuid.UUID | None
    customer_code: str | None
    customer_name: str | None
    shipment_id: uuid.UUID | None
    shipment_ids: list[uuid.UUID] = Field(default_factory=list)
    original_invoice_id: uuid.UUID | None
    ar_control_account_id: uuid.UUID
    document_date: date
    accounting_date: date
    due_date: date
    is_opening: bool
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
    open_balance: Decimal
    applied_amount: Decimal
    unapplied_amount: Decimal
    party_credit_id: uuid.UUID | None
    journal_entry_id: uuid.UUID | None
    reversal_journal_entry_id: uuid.UUID | None
    voided_by: str | None
    voided_at: datetime | None
    void_reason: str | None
    created_by: str
    created_at: datetime
    updated_at: datetime
    lines: list[SalesInvoiceLineOut] = Field(default_factory=list)
    charges: list[SalesInvoiceChargeOut] = Field(default_factory=list)
    receipt_allocations: list[SalesInvoiceReceiptAllocationOut] = Field(default_factory=list)


class SalesInvoiceListOut(BaseModel):
    """One list row: header, totals and live open balance (no lines)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    invoice_type: str
    status: str
    status_label: str
    version: int
    sales_order_id: uuid.UUID
    customer_id: uuid.UUID
    customer_code: str | None
    customer_name: str | None
    shipment_id: uuid.UUID | None
    original_invoice_id: uuid.UUID | None
    ar_control_account_id: uuid.UUID
    document_date: date
    accounting_date: date
    due_date: date
    grand_total: Decimal
    open_balance: Decimal
    applied_amount: Decimal
    unapplied_amount: Decimal
    journal_entry_id: uuid.UUID | None
    created_at: datetime
    updated_at: datetime


class SalesInvoicePageOut(BaseModel):
    """List envelope for sales invoices."""

    data: list[SalesInvoiceListOut]
    pagination: PageMeta


class WriteOffAllocationOut(BaseModel):
    """One write-off allocation reconciling a journal to an invoice."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    journal_entry_id: uuid.UUID
    reversal_journal_entry_id: uuid.UUID | None
    sales_invoice_id: uuid.UUID
    amount: Decimal
    # 32C D-C10: booked base released from the invoice by this write-off.
    amount_base: Decimal
    reason_code: str
    reason_text: str
    status: str
    write_off_account_id: uuid.UUID | None
    ar_control_account_id: uuid.UUID | None
    reversed_by: str | None
    reversed_at: datetime | None
    reversal_reason: str | None
    created_by: str
    created_at: datetime
    updated_at: datetime


class SalesReturnLineOut(BaseModel):
    """One return line with disposition and traceability (X-27)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    sales_order_line_id: uuid.UUID
    sales_invoice_line_id: uuid.UUID | None
    shipment_line_id: uuid.UUID | None
    product_id: uuid.UUID
    product_sku: str
    product_type_code: str
    is_stocked: bool
    disposition: str | None
    quantity: Decimal
    quantity_stock_uom: Decimal
    warehouse_id: uuid.UUID | None
    location_id: uuid.UUID | None
    lot_id: uuid.UUID | None
    lot_number: str | None
    serial_number: str | None
    untraceable_reason: str | None
    unit_cost: Decimal | None
    stock_document_line_id: uuid.UUID | None
    credited_quantity: Decimal


class SalesReturnOut(BaseModel):
    """An RMA with lines, stock-document and credit-note links."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    status: str
    status_label: str
    version: int
    currency_code: str
    sales_order_id: uuid.UUID
    sales_invoice_id: uuid.UUID | None
    customer_id: uuid.UUID
    warehouse_id: uuid.UUID | None
    rma_reference: str
    reason_code: str
    reason_text: str | None
    requires_stock_receipt: bool
    is_complete: bool
    stock_document_id: uuid.UUID | None
    stock_journal_entry_id: uuid.UUID | None
    credit_note_id: uuid.UUID | None
    received_by: str | None
    received_at: datetime | None
    credited_by: str | None
    credited_at: datetime | None
    created_by: str
    created_at: datetime
    updated_at: datetime
    # Feature 32 slice 2 (FX-02/FX-04, 32B section 9): the header's four rate
    # fields. The RMA carries no totals of its own (32B section 4.2), so it has
    # no ``_base`` twins to return; it has no ``document_date`` either, so the
    # advisory section 5.3 ``rate_feed_variance_pct`` cannot be computed for it.
    exchange_rate: Decimal | None = None
    rate_source: str | None = None
    forward_contract_ref: str | None = None
    base_currency_code: str
    lines: list[SalesReturnLineOut] = Field(default_factory=list)


class SalesReturnListOut(BaseModel):
    """One list row: header and completeness (no lines)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_number: str
    status: str
    status_label: str
    version: int
    sales_order_id: uuid.UUID
    sales_invoice_id: uuid.UUID | None
    customer_id: uuid.UUID
    rma_reference: str
    reason_code: str
    stock_document_id: uuid.UUID | None
    credit_note_id: uuid.UUID | None
    created_at: datetime
    updated_at: datetime


class SalesReturnPageOut(BaseModel):
    """List envelope for sales returns."""

    data: list[SalesReturnListOut]
    pagination: PageMeta


class AgingInvoiceOut(BaseModel):
    """One open invoice in the aging report."""

    invoice_id: uuid.UUID
    document_number: str
    status: str
    due_date: date
    open_balance: Decimal
    is_overdue: bool


class AgingCustomerOut(BaseModel):
    """One customer's open invoices within a control-account group."""

    customer_id: uuid.UUID
    customer_code: str | None
    customer_name: str | None
    total_open: Decimal
    invoices: list[AgingInvoiceOut] = Field(default_factory=list)


class AgingControlGroupOut(BaseModel):
    """Open balances for one snapshotted AR control account (GLD-05)."""

    ar_control_account_id: uuid.UUID
    ar_control_account_code: str | None
    total_open: Decimal
    customers: list[AgingCustomerOut] = Field(default_factory=list)


class AgingOut(BaseModel):
    """AR aging grouped by snapshotted control account."""

    groups: list[AgingControlGroupOut] = Field(default_factory=list)
    grand_total_open: Decimal


def status_label(status: str) -> str:
    """Return the display label for a sales-invoice status."""
    return STATUS_LABELS.get(status, str(status))


__all__ = [
    "AgingControlGroupOut",
    "AgingCustomerOut",
    "AgingInvoiceOut",
    "AgingOut",
    "CreditNoteCreateRequest",
    "CreditNoteLineRequest",
    "ReturnLineRequest",
    "ReturnReceiptLineRequest",
    "SalesInvoiceChargeOut",
    "SalesInvoiceCreateRequest",
    "SalesInvoiceLineOut",
    "SalesInvoiceLineRequest",
    "SalesInvoiceListOut",
    "SalesInvoiceOut",
    "SalesInvoicePageOut",
    "SalesInvoiceVoidRequest",
    "SalesReturnCreateRequest",
    "SalesReturnCreditRequest",
    "SalesReturnLineOut",
    "SalesReturnListOut",
    "SalesReturnOut",
    "SalesReturnPageOut",
    "SalesReturnReceiptRequest",
    "WriteOffAllocationOut",
    "WriteOffCreateRequest",
    "WriteOffReverseRequest",
    "status_label",
]
