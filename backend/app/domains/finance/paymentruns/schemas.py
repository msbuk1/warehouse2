"""Pydantic request/response models for payment-run endpoints (feature 24).

Request models forbid extra fields. Adjustments always carry a reason
(R2R-67); the service re-validates every bound against the proposal
snapshot. Amounts are Decimal throughout.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import PageMeta


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PaymentRunProposeRequest(_StrictModel):
    """Propose a run for one bank account as at ``run_date`` (R2R-66)."""

    bank_account_id: uuid.UUID
    run_date: date
    supplier_id: uuid.UUID | None = Field(
        default=None, description="Optional single-supplier filter"
    )


class PaymentRunLineAdjustRequest(_StrictModel):
    """Adjust one proposed line: include/exclude and/or reduce it (R2R-67).

    ``included`` omitted keeps the current flag; ``adjusted_amount``
    omitted keeps the current target. A non-blank reason is always
    required by the service.
    """

    included: bool | None = None
    adjusted_amount: Decimal | None = None
    reason: str = Field(max_length=500)


class PaymentRunSupplierAdjustRequest(_StrictModel):
    """Include or exclude every line of one supplier in a run (R2R-67)."""

    included: bool
    reason: str = Field(max_length=500)


class PaymentRunCancelRequest(_StrictModel):
    """Cancel a proposed run with a reason (R2R-66)."""

    reason: str = Field(max_length=500)


class PaymentRunStandaloneReverseRequest(_StrictModel):
    """Reverse one stand-alone allocation a confirmation created (R2R-68)."""

    reason: str = Field(max_length=500)


class PaymentRunLineAllocationOut(BaseModel):
    """Link from a run line to the allocation confirmation made for it."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    run_line_id: uuid.UUID
    allocation_id: uuid.UUID
    source_type: str


class PaymentRunLineOut(BaseModel):
    """One snapshotted invoice line with its planned split."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    supplier_row_id: uuid.UUID
    purchase_invoice_id: uuid.UUID
    invoice_number: str
    due_date: date | None
    document_date: date
    open_balance_at_proposal: Decimal
    adjusted_amount: Decimal
    included: bool
    exclusion_reason: str | None
    dn_amount: Decimal
    credit_amount: Decimal
    cash_amount: Decimal
    version: int
    allocations: list[PaymentRunLineAllocationOut] = Field(default_factory=list)


class PaymentRunSupplierOut(BaseModel):
    """One supplier's slice of a run, with its lines in proposal order."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    run_id: uuid.UUID
    supplier_id: uuid.UUID
    total_invoice_amount: Decimal
    total_debit_note_amount: Decimal
    total_credit_amount: Decimal
    total_cash_amount: Decimal
    resulting_payment_id: uuid.UUID | None
    remittance_sha256: str | None
    remittance_byte_size: int | None
    remittance_file_name: str | None
    version: int
    lines: list[PaymentRunLineOut] = Field(default_factory=list)


class PaymentRunExceptionOut(BaseModel):
    """One proposal exception row."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    run_id: uuid.UUID
    exception_type: str
    supplier_id: uuid.UUID | None
    purchase_invoice_id: uuid.UUID | None
    debit_note_id: uuid.UUID | None
    party_credit_id: uuid.UUID | None
    amount: Decimal | None
    message: str


class PaymentRunOut(BaseModel):
    """A payment run in detail: suppliers, lines, exceptions and totals."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    status: str
    status_label: str
    version: int
    currency_code: str
    bank_account_id: uuid.UUID
    supplier_filter_id: uuid.UUID | None
    run_date: date
    total_invoice_amount: Decimal
    total_debit_note_amount: Decimal
    total_credit_amount: Decimal
    total_cash_amount: Decimal
    payment_count: int
    file_name: str | None
    file_sha256: str | None
    file_byte_size: int | None
    confirmed_at: datetime | None
    confirmed_by: str | None
    cancelled_at: datetime | None
    cancelled_by: str | None
    cancelled_reason: str | None
    created_by: str
    created_at: datetime
    updated_at: datetime
    suppliers: list[PaymentRunSupplierOut] = Field(default_factory=list)
    exceptions: list[PaymentRunExceptionOut] = Field(default_factory=list)


class PaymentRunListOut(BaseModel):
    """One list row: header and totals (no suppliers or exceptions)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_number: str
    status: str
    status_label: str
    version: int
    bank_account_id: uuid.UUID
    supplier_filter_id: uuid.UUID | None
    run_date: date
    total_invoice_amount: Decimal
    total_debit_note_amount: Decimal
    total_credit_amount: Decimal
    total_cash_amount: Decimal
    payment_count: int
    created_at: datetime
    updated_at: datetime


class PaymentRunPageOut(BaseModel):
    """List envelope for payment runs."""

    data: list[PaymentRunListOut]
    pagination: PageMeta


__all__ = [
    "PaymentRunCancelRequest",
    "PaymentRunExceptionOut",
    "PaymentRunLineAdjustRequest",
    "PaymentRunLineAllocationOut",
    "PaymentRunLineOut",
    "PaymentRunListOut",
    "PaymentRunOut",
    "PaymentRunPageOut",
    "PaymentRunProposeRequest",
    "PaymentRunStandaloneReverseRequest",
    "PaymentRunSupplierAdjustRequest",
    "PaymentRunSupplierOut",
]
