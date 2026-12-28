"""Pydantic request/response models for payment endpoints (feature 12).

Request models forbid extra fields. An allocation names the purchase
invoice it settles and may source its portion from held party credit
(``party_credit_id``, DEC-17) instead of this payment's cash. Amounts are
Decimal throughout; the service re-validates every bound.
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


class PaymentAllocationRequest(_StrictModel):
    """Allocate part of a payment/receipt (or held credit) to one invoice.

    Exactly one of ``purchase_invoice_id`` (PAYMENT) or
    ``sales_invoice_id`` (RECEIPT) must be set; the route enforces the
    pairing with ``payment_type``.
    """

    purchase_invoice_id: uuid.UUID | None = None
    sales_invoice_id: uuid.UUID | None = None
    amount: Decimal = Field(gt=0)
    party_credit_id: uuid.UUID | None = None


class PaymentCreateRequest(_StrictModel):
    """Post a supplier payment or a customer receipt (feature 17).

    ``payment_type`` PAYMENT (default) keeps feature-12 behaviour exactly;
    RECEIPT posts against a customer and sales invoices.
    """

    payment_type: str = "PAYMENT"
    supplier_id: uuid.UUID | None = None
    customer_id: uuid.UUID | None = None
    # Company bank account to settle through (R2R-30): explicit pick wins,
    # else the party's default company bank account, else the generic
    # BANK determination fallback.
    bank_account_id: uuid.UUID | None = Field(default=None, description="Company bank account")
    payment_method_id: uuid.UUID
    amount: Decimal = Field(gt=0)
    document_date: date | None = None
    reference: str | None = Field(default=None, max_length=100)
    is_prepayment: bool = False
    allocations: list[PaymentAllocationRequest] = Field(default_factory=list)
    # 32C section 5 (FX-06): the payment currency and, optionally, an
    # explicit rate. Omitted means "resolve from the feed for the resolved
    # cash date"; an explicit rate needs rate_source MANUAL or FORWARD and
    # the accounting:currency:edit scope on top of the route's own scope.
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    exchange_rate: Decimal | None = Field(default=None, gt=0, decimal_places=12)
    rate_source: Literal["MANUAL", "FORWARD"] | None = None
    forward_contract_ref: str | None = Field(default=None, max_length=50)


class PaymentReverseRequest(_StrictModel):
    """Reverse a posted payment; the reason is optional and audited."""

    reason: str | None = Field(default=None, max_length=500)


class PartyCreditApplyRequest(_StrictModel):
    """Apply held party credit to one invoice (DEC-17).

    Exactly one of ``purchase_invoice_id`` (supplier credit) or
    ``sales_invoice_id`` (customer credit) must be set.
    """

    purchase_invoice_id: uuid.UUID | None = None
    sales_invoice_id: uuid.UUID | None = None
    amount: Decimal = Field(gt=0)


class PartyCreditApplyOldestFirstRequest(_StrictModel):
    """Apply held customer credit across open invoices oldest-first (DEC-17)."""

    amount: Decimal = Field(gt=0)


class PaymentAllocationOut(BaseModel):
    """One allocation row with its sourcing and live/reversed state."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    payment_id: uuid.UUID | None
    party_credit_id: uuid.UUID | None
    debit_note_id: uuid.UUID | None = None
    purchase_invoice_id: uuid.UUID | None
    sales_invoice_id: uuid.UUID | None = None
    source_type: str
    amount: Decimal
    # 32C D-C2: the two base sides whose difference is the realised FX.
    amount_base: Decimal
    funding_base: Decimal
    status: str
    reversed_by: str | None
    reversed_at: datetime | None


class PaymentOut(BaseModel):
    """A posted payment with allocations, dates and journal links."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    status: str
    status_label: str
    version: int
    currency_code: str
    # 32C D-C1: the snapshotted rate and its source (NULL/NULL means base
    # currency), the base twin frozen at posting, and the advisory FX-04
    # tolerance warning this payment's rate carries, if any.
    exchange_rate: Decimal | None = None
    rate_source: str | None = None
    forward_contract_ref: str | None = None
    amount_base: Decimal
    rate_feed_variance_pct: Decimal | None = None
    payment_type: str
    party_type: str
    source_type: str
    source_document_type: str | None = None
    source_document_id: str | None = None
    supplier_id: uuid.UUID | None
    customer_id: uuid.UUID | None
    payment_method_id: uuid.UUID
    ap_gl_account_id: uuid.UUID | None
    ar_gl_account_id: uuid.UUID | None = None
    bank_gl_account_id: uuid.UUID | None
    bank_account_id: uuid.UUID | None = None
    amount: Decimal
    allocated_amount: Decimal
    unallocated_amount: Decimal
    is_prepayment: bool
    reference: str | None
    document_date: date
    accounting_date: date
    is_late: bool
    journal_entry_id: uuid.UUID | None
    reversal_journal_entry_id: uuid.UUID | None
    party_credit_id: uuid.UUID | None = None
    reversed_by: str | None
    reversed_at: datetime | None
    reversal_reason: str | None
    created_by: str
    created_at: datetime
    updated_at: datetime
    allocations: list[PaymentAllocationOut] = Field(default_factory=list)


class PaymentListOut(BaseModel):
    """One list row: header and amounts (no allocations)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_number: str
    status: str
    status_label: str
    version: int
    # 32C D-C1: header rate fields and the frozen base twin (section 9).
    currency_code: str
    exchange_rate: Decimal | None = None
    rate_source: str | None = None
    forward_contract_ref: str | None = None
    payment_type: str
    party_type: str
    source_type: str
    supplier_id: uuid.UUID | None
    customer_id: uuid.UUID | None = None
    payment_method_id: uuid.UUID
    amount: Decimal
    amount_base: Decimal
    allocated_amount: Decimal
    unallocated_amount: Decimal
    is_prepayment: bool
    document_date: date
    accounting_date: date
    is_late: bool
    journal_entry_id: uuid.UUID | None
    created_at: datetime
    updated_at: datetime


class PaymentPageOut(BaseModel):
    """List envelope for payments."""

    data: list[PaymentListOut]
    pagination: PageMeta


class PartyCreditOut(BaseModel):
    """Held credit on account with its drawn-down remainder."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    party_type: str
    supplier_id: uuid.UUID | None
    customer_id: uuid.UUID | None
    status: str
    version: int
    amount: Decimal
    applied_amount: Decimal
    remaining_amount: Decimal
    source_payment_id: uuid.UUID | None
    reference: str | None
    created_by: str
    created_at: datetime
    updated_at: datetime


class PartyCreditPageOut(BaseModel):
    """List envelope for party credits."""

    data: list[PartyCreditOut]
    pagination: PageMeta


class PartyCreditApplyOut(BaseModel):
    """Result of applying held credit: updated credit plus invoice effect."""

    id: uuid.UUID
    status: str
    amount: Decimal
    applied_amount: Decimal
    remaining_amount: Decimal
    allocation_id: uuid.UUID
    purchase_invoice_id: uuid.UUID | None
    sales_invoice_id: uuid.UUID | None = None
    invoice_status: str
    invoice_open_balance: Decimal


class PartyCreditOldestFirstApplicationOut(BaseModel):
    """One invoice application inside an oldest-first credit apply."""

    allocation_id: uuid.UUID
    sales_invoice_id: uuid.UUID
    document_number: str
    invoice_status: str
    invoice_open_balance: Decimal
    amount: Decimal


class PartyCreditApplyOldestFirstOut(BaseModel):
    """Result of applying held customer credit across open invoices."""

    id: uuid.UUID
    status: str
    amount: Decimal
    applied_amount: Decimal
    remaining_amount: Decimal
    amount_requested: Decimal
    amount_applied: Decimal
    applications: list[PartyCreditOldestFirstApplicationOut] = Field(default_factory=list)


__all__ = [
    "PartyCreditApplyOldestFirstOut",
    "PartyCreditApplyOldestFirstRequest",
    "PartyCreditApplyOut",
    "PartyCreditApplyRequest",
    "PartyCreditOldestFirstApplicationOut",
    "PartyCreditOut",
    "PartyCreditPageOut",
    "PaymentAllocationOut",
    "PaymentAllocationRequest",
    "PaymentCreateRequest",
    "PaymentListOut",
    "PaymentOut",
    "PaymentPageOut",
    "PaymentReverseRequest",
]
