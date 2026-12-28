"""Shared payment aggregate tables (P2P-21/22, R2R-27..34, R2R-53, R2R-84, X-27).

``Payment`` is the shared aggregate for feature 17 (AR receipts): the
direction is ``payment_type`` (``PAYMENT`` now, ``RECEIPT`` reserved), the
counterparty is ``party_type`` (``SUPPLIER`` now, ``CUSTOMER`` reserved)
with exactly one of ``supplier_id``/``customer_id`` set to match, and
``source_type`` records how the payment arose (``MANUAL_ENTRY`` now,
``PAYMENT_RUN`` reserved for feature 24) alongside the usual
``source_document_type``/``source_document_id`` lineage pair. Every payment
carries ``payment_method_id`` (R2R-84), the bank (document) date preserved
as entered, the resolved accounting date and a late flag when the close
moved the posting into the current open period (R2R-53/54), and the
AP/bank GL accounts resolved through feature 06A at posting.

A ``Payment`` is created only by ``PaymentService.post`` together with its
journal (Dr AP / Cr Bank, R2R-30), its ``PaymentAllocation`` rows and any
``PartyCredit`` for the unallocated remainder, in one transaction. Posted
payments are immutable: corrections are ``PaymentService.reverse`` with a
linked reversal journal (R2R-33), never edits or deletes.

An allocation settles a purchase invoice only when reconciled to it
(DEC-17, ADR-0041): ``source_type`` is ``CASH`` for money from this
payment's bank amount, ``PARTY_CREDIT`` for held credit applied to the
invoice, or ``DEBIT_NOTE`` for a posted debit note settled against its
linked invoice (feature 24; ADR-0017 addendum). Credit-sourced allocations
decrement the ``PartyCredit`` row they draw on; cash-sourced allocations
are bounded by the payment amount; debit-note-sourced allocations are
bounded by the note's remaining total. Reversal marks allocations
``REVERSED`` (rows stay visible) and restores any credit they consumed.
Allocations written by the stand-alone credit/debit-note apply paths
carry no payment row.

``PartyCredit`` is unapplied money held on account (DEC-16, ADR-0040):
created from a payment's unallocated remainder, drawn down as it is
applied to invoices, never income or expense until applied (R2R-34). The
cash for a credit already posted Dr AP at its origin payment, so applying
it posts no journal; reversing the origin payment reverses the credit and
every live allocation drawn on it.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import TYPE_CHECKING

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.platform.models import DocumentRateMixin, document_rate_checks
from app.domains.platform.money import ZERO, Money
from app.models.base import Base, TimestampMixin

if TYPE_CHECKING:
    from app.domains.sales.invoices.models import SalesInvoice

PAYMENT_TYPES = ("PAYMENT", "RECEIPT")
_payment_type_sql = ", ".join(f"'{value}'" for value in PAYMENT_TYPES)

PARTY_TYPES = ("SUPPLIER", "CUSTOMER")
_party_type_sql = ", ".join(f"'{value}'" for value in PARTY_TYPES)

PAYMENT_STATUSES = ("POSTED", "REVERSED")
_payment_status_sql = ", ".join(f"'{value}'" for value in PAYMENT_STATUSES)

PAYMENT_SOURCE_TYPES = ("MANUAL_ENTRY", "PAYMENT_RUN")
_source_type_sql = ", ".join(f"'{value}'" for value in PAYMENT_SOURCE_TYPES)

ALLOCATION_SOURCE_TYPES = ("CASH", "PARTY_CREDIT", "DEBIT_NOTE")
_allocation_source_sql = ", ".join(f"'{value}'" for value in ALLOCATION_SOURCE_TYPES)

ALLOCATION_STATUSES = ("ACTIVE", "REVERSED")
_allocation_status_sql = ", ".join(f"'{value}'" for value in ALLOCATION_STATUSES)

PARTY_CREDIT_STATUSES = ("OPEN", "EXHAUSTED", "REVERSED")
_credit_status_sql = ", ".join(f"'{value}'" for value in PARTY_CREDIT_STATUSES)

STATUS_LABELS: dict[str, str] = {
    "POSTED": "Posted",
    "REVERSED": "Reversed",
}


class Payment(Base, DocumentRateMixin, TimestampMixin):
    """One posted supplier payment (shared aggregate; AR receipts reuse it).

    Slice 4 (32C D-C1) transplants the document rate pattern: the header
    carries ``currency_code`` with the three rate columns resolved at the
    payment's resolved cash/accounting date, and ``amount_base`` freezes the
    base-currency twin of the cash amount at posting.
    """

    __tablename__ = "payment"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    # DocumentMixin columns replicated with a string status (the payment
    # states in R2R-29 read as words, like purchase invoices).
    document_type: Mapped[str] = mapped_column(String(40), nullable=False)
    document_number: Mapped[str] = mapped_column(String(40), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    currency_code: Mapped[str] = mapped_column(
        String(3), nullable=False, default="GBP", server_default=text("'GBP'")
    )
    source_document_type: Mapped[str | None] = mapped_column(String(40), nullable=True)
    source_document_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)
    posted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Shared-aggregate direction/counterparty (feature 17 reuses these).
    payment_type: Mapped[str] = mapped_column(
        String(20), nullable=False, default="PAYMENT", server_default=text("'PAYMENT'")
    )
    party_type: Mapped[str] = mapped_column(
        String(20), nullable=False, default="SUPPLIER", server_default=text("'SUPPLIER'")
    )
    source_type: Mapped[str] = mapped_column(
        String(40), nullable=False, default="MANUAL_ENTRY", server_default=text("'MANUAL_ENTRY'")
    )
    supplier_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=True,
    )
    customer_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=True,
    )
    payment_method_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment_method.id", ondelete="RESTRICT"),
        nullable=False,
    )
    # GL accounts resolved through feature 06A at posting (R2R-30): the AP
    # control account and the bank GL account. Feature 13 owns company bank
    # accounts; until then the BANK role carries the company-default bank.
    ap_gl_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Feature 17: the customer's AR control account resolved at posting
    # (the default the unallocated remainder credits; allocated portions
    # credit each invoice's own snapshotted control instead).
    ar_gl_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )
    bank_gl_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Company bank account this payment settled through (feature 13,
    # R2R-30): explicit pick, else the party default, else null when the
    # generic BANK determination fallback carried the posting.
    # bank_gl_account_id remains the resolved GL snapshot either way.
    bank_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("bank_account.id", ondelete="RESTRICT"),
        nullable=True,
    )
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    # 32C D-C1: the base-currency twin of the cash amount, frozen at
    # posting from the header rate (NULL rate = base currency = identical).
    amount_base: Mapped[Decimal] = mapped_column(Money, nullable=False)
    # Cash-sourced allocations only; credit-sourced portions draw on
    # PartyCredit rows instead and never count against this amount.
    allocated_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # Remainder of the cash amount held as supplier credit (R2R-27).
    unallocated_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # Explicit prepayment/credit recording (P2P-22): only a flagged payment
    # may exceed open AP plus existing credit.
    is_prepayment: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Bank/document date as entered, preserved even when the accounting
    # date moves into the current open period after a close (R2R-53).
    document_date: Mapped[date] = mapped_column(Date, nullable=False)
    accounting_date: Mapped[date] = mapped_column(Date, nullable=False)
    is_late: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    journal_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reversal_journal_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reversed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    reversed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reversal_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)

    allocations: Mapped[list[PaymentAllocation]] = relationship(
        back_populates="payment",
        cascade="all, delete-orphan",
        order_by="PaymentAllocation.created_at",
    )
    party_credit: Mapped[PartyCredit | None] = relationship(
        back_populates="source_payment",
        uselist=False,
    )

    __table_args__ = (
        UniqueConstraint(
            "document_type",
            "document_number",
            name="uq_payment_document_type_document_number",
        ),
        CheckConstraint(f"status IN ({_payment_status_sql})", name="status_allowed"),
        CheckConstraint(f"payment_type IN ({_payment_type_sql})", name="payment_type_allowed"),
        CheckConstraint(f"party_type IN ({_party_type_sql})", name="party_type_allowed"),
        CheckConstraint(f"source_type IN ({_source_type_sql})", name="source_type_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        *document_rate_checks(),
        CheckConstraint(
            "(party_type = 'SUPPLIER' AND supplier_id IS NOT NULL AND customer_id IS NULL) "
            "OR (party_type = 'CUSTOMER' AND customer_id IS NOT NULL AND supplier_id IS NULL)",
            name="party_consistent",
        ),
        CheckConstraint("amount > 0", name="amount_positive"),
        CheckConstraint("allocated_amount >= 0", name="allocated_non_negative"),
        CheckConstraint("unallocated_amount >= 0", name="unallocated_non_negative"),
        CheckConstraint(
            "allocated_amount + unallocated_amount = amount",
            name="amount_split_consistent",
        ),
        CheckConstraint(
            "reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 100",
            name="reference_present",
        ),
        CheckConstraint(
            "(reversed_by IS NULL AND reversed_at IS NULL) "
            "OR (length(btrim(reversed_by)) > 0 AND reversed_at IS NOT NULL)",
            name="reversed_consistent",
        ),
        CheckConstraint(
            "reversal_reason IS NULL OR length(btrim(reversal_reason)) BETWEEN 1 AND 500",
            name="reversal_reason_present",
        ),
        Index("ix_payment_supplier_id", "supplier_id"),
        Index("ix_payment_customer_id", "customer_id"),
        Index("ix_payment_payment_method_id", "payment_method_id"),
        Index("ix_payment_status", "status"),
        Index("ix_payment_payment_type", "payment_type"),
        Index("ix_payment_party_type", "party_type"),
        Index("ix_payment_source_type", "source_type"),
        Index("ix_payment_document_date", "document_date"),
        Index("ix_payment_accounting_date", "accounting_date"),
        Index("ix_payment_journal_entry_id", "journal_entry_id"),
        Index("ix_payment_reversal_journal_entry_id", "reversal_journal_entry_id"),
        Index("ix_payment_ap_gl_account_id", "ap_gl_account_id"),
        Index("ix_payment_ar_gl_account_id", "ar_gl_account_id"),
        Index("ix_payment_bank_gl_account_id", "bank_gl_account_id"),
        Index("ix_payment_bank_account_id", "bank_account_id"),
    )

    @property
    def status_label(self) -> str:
        """Human label for the payment status."""
        return STATUS_LABELS.get(self.status, str(self.status))


class PartyCredit(Base, TimestampMixin):
    """Unapplied money held on account for a supplier (R2R-27/34, DEC-16/17)."""

    __tablename__ = "party_credit"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    party_type: Mapped[str] = mapped_column(
        String(20), nullable=False, default="SUPPLIER", server_default=text("'SUPPLIER'")
    )
    supplier_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=True,
    )
    customer_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=True,
    )
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    # 32C D-C7: unapplied credit is a monetary item from birth — the origin
    # currency and rate are frozen here, and ``amount_base`` is the base
    # value the credit was born with (slice 6 revalues the open remainder).
    currency_code: Mapped[str] = mapped_column(
        String(3), nullable=False, default="GBP", server_default=text("'GBP'")
    )
    exchange_rate: Mapped[Decimal | None] = mapped_column(Numeric(28, 12), nullable=True)
    amount_base: Mapped[Decimal] = mapped_column(Money, nullable=False)
    applied_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # The payment whose unallocated remainder created this credit (null for
    # credits arising any other way in later features).
    source_payment_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)
    reversed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    reversed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    source_payment: Mapped[Payment | None] = relationship(back_populates="party_credit")

    __table_args__ = (
        UniqueConstraint(
            "source_payment_id",
            name="uq_party_credit_source_payment_id",
        ),
        CheckConstraint(f"status IN ({_credit_status_sql})", name="status_allowed"),
        CheckConstraint(f"party_type IN ({_party_type_sql})", name="party_type_allowed"),
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint(
            "(party_type = 'SUPPLIER' AND supplier_id IS NOT NULL AND customer_id IS NULL) "
            "OR (party_type = 'CUSTOMER' AND customer_id IS NOT NULL AND supplier_id IS NULL)",
            name="party_consistent",
        ),
        CheckConstraint("amount > 0", name="amount_positive"),
        CheckConstraint("applied_amount >= 0", name="applied_non_negative"),
        CheckConstraint("applied_amount <= amount", name="applied_bounded"),
        CheckConstraint(
            "reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 100",
            name="reference_present",
        ),
        CheckConstraint(
            "(reversed_by IS NULL AND reversed_at IS NULL) "
            "OR (length(btrim(reversed_by)) > 0 AND reversed_at IS NOT NULL)",
            name="reversed_consistent",
        ),
        Index("ix_party_credit_supplier_id", "supplier_id"),
        Index("ix_party_credit_customer_id", "customer_id"),
        Index("ix_party_credit_status", "status"),
        Index("ix_party_credit_party_type", "party_type"),
        Index("ix_party_credit_source_payment_id", "source_payment_id"),
    )

    @property
    def remaining_amount(self) -> Decimal:
        """Credit still available to apply (zero once reversed/exhausted)."""
        if self.status == "REVERSED":
            return ZERO
        return self.amount - self.applied_amount


class PaymentAllocation(Base, TimestampMixin):
    """One reconciliation of payment money (or held credit) to an invoice."""

    __tablename__ = "payment_allocation"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    # Null only on stand-alone credit applications (no cash movement).
    payment_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment.id", ondelete="RESTRICT"),
        nullable=True,
    )
    party_credit_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("party_credit.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Feature 24: the posted debit note this allocation settles (only on
    # DEBIT_NOTE-sourced rows; its linked invoice must be the invoice here).
    debit_note_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("debit_note.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Exactly one side is set (feature 17): purchase invoices for PAYMENTs,
    # sales invoices for RECEIPTs.
    purchase_invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_invoice.id", ondelete="RESTRICT"),
        nullable=True,
    )
    sales_invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_invoice.id", ondelete="RESTRICT"),
        nullable=True,
    )
    source_type: Mapped[str] = mapped_column(String(20), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    # 32C D-C2: the two base sides of one allocation. ``amount_base`` is the
    # booked base released from the target invoice (remainder-ruled so a
    # settled invoice's rows sum exactly to its header twin, D-C3);
    # ``funding_base`` is the base consumed from the funding source (D-C4).
    # Their difference is the realised exchange difference (D-C5).
    amount_base: Mapped[Decimal] = mapped_column(Money, nullable=False)
    funding_base: Mapped[Decimal] = mapped_column(Money, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    reversed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    reversed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    payment: Mapped[Payment | None] = relationship(back_populates="allocations")
    sales_invoice: Mapped[SalesInvoice | None] = relationship(back_populates="payment_allocations")

    __table_args__ = (
        CheckConstraint(f"source_type IN ({_allocation_source_sql})", name="source_type_allowed"),
        CheckConstraint(f"status IN ({_allocation_status_sql})", name="status_allowed"),
        CheckConstraint("amount > 0", name="amount_positive"),
        CheckConstraint(
            "(source_type = 'CASH' AND payment_id IS NOT NULL AND party_credit_id IS NULL "
            "AND debit_note_id IS NULL) "
            "OR (source_type = 'PARTY_CREDIT' AND party_credit_id IS NOT NULL "
            "AND debit_note_id IS NULL) "
            "OR (source_type = 'DEBIT_NOTE' AND debit_note_id IS NOT NULL "
            "AND party_credit_id IS NULL)",
            name="source_consistent",
        ),
        CheckConstraint(
            "(purchase_invoice_id IS NOT NULL AND sales_invoice_id IS NULL) "
            "OR (purchase_invoice_id IS NULL AND sales_invoice_id IS NOT NULL)",
            name="invoice_consistent",
        ),
        CheckConstraint(
            "(reversed_by IS NULL AND reversed_at IS NULL) "
            "OR (length(btrim(reversed_by)) > 0 AND reversed_at IS NOT NULL)",
            name="reversed_consistent",
        ),
        # Feature 24: credit/debit-note ids join the key (NULLS NOT DISTINCT,
        # so two cash lines on one invoice still collide while different
        # credits/notes on the same invoice coexist).
        Index(
            "uq_payment_allocation_payment_invoice_source",
            "payment_id",
            "purchase_invoice_id",
            "source_type",
            "party_credit_id",
            "debit_note_id",
            unique=True,
            postgresql_nulls_not_distinct=True,
            postgresql_where=text("payment_id IS NOT NULL AND status = 'ACTIVE'"),
        ),
        Index(
            "uq_payment_allocation_payment_sales_invoice_source",
            "payment_id",
            "sales_invoice_id",
            "source_type",
            unique=True,
            postgresql_where=text("payment_id IS NOT NULL AND status = 'ACTIVE'"),
        ),
        Index("ix_payment_allocation_payment_id", "payment_id"),
        Index("ix_payment_allocation_party_credit_id", "party_credit_id"),
        Index("ix_payment_allocation_debit_note_id", "debit_note_id"),
        Index("ix_payment_allocation_purchase_invoice_id", "purchase_invoice_id"),
        Index("ix_payment_allocation_sales_invoice_id", "sales_invoice_id"),
        Index("ix_payment_allocation_status", "status"),
        Index("ix_payment_allocation_source_type", "source_type"),
    )


__all__ = [
    "ALLOCATION_SOURCE_TYPES",
    "ALLOCATION_STATUSES",
    "PARTY_CREDIT_STATUSES",
    "PARTY_TYPES",
    "PAYMENT_SOURCE_TYPES",
    "PAYMENT_STATUSES",
    "PAYMENT_TYPES",
    "STATUS_LABELS",
    "PartyCredit",
    "Payment",
    "PaymentAllocation",
]
