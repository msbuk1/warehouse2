"""Payment run tables (feature 24, R2R-66..70, ADR-0017).

A ``PaymentRun`` is a reviewed proposal: it snapshots the due purchase
invoices it selected (``payment_run_supplier`` -> ``payment_run_line``, each
line carrying its DN/credit/cash split plan), the invoices and balances it
could not select (``payment_run_exception``), and — from chunk 2 — the
allocations its confirmation posts (``payment_run_line_allocation``). The
run never writes payments itself: confirmation posts through the feature-12
payment aggregate, so a run holds no payment rows of its own beyond the
``resulting_payment_id`` link on each supplier row.

Money totals are stored on both the run and each supplier row and always
satisfy ``cash = invoice - debit_note - credit`` over *included* lines
(``adjusted_amount`` sums for included lines), so a user reduction shrinks
every level consistently. A confirmed run must carry its BACS file stamp
(``file_sha256``/``file_byte_size`` and a positive ``payment_count``).

Chunk 1 (foundation) covers propose/adjust/cancel; confirm and the BACS/
remittance outputs land in chunk 2 and read these same tables.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.platform.money import ZERO, Money
from app.models.base import Base, TimestampMixin

PAYMENT_RUN_STATUSES = ("PROPOSED", "CONFIRMED", "CANCELLED")
_run_status_sql = ", ".join(f"'{value}'" for value in PAYMENT_RUN_STATUSES)

EXCEPTION_TYPES = (
    "INACTIVE_SUPPLIER",
    "MISSING_BANK_DETAILS",
    "MISSING_DUE_DATE",
    "UNSUPPORTED_CURRENCY",
    "USER_EXCLUDED",
    "UNAPPLIED_DEBIT_NOTE",
    "UNAPPLIED_CREDIT",
    "ZERO_NET_SUPPLIER",
)
_exception_type_sql = ", ".join(f"'{value}'" for value in EXCEPTION_TYPES)

LINE_ALLOCATION_SOURCE_TYPES = ("CASH", "PARTY_CREDIT", "DEBIT_NOTE")
_line_source_sql = ", ".join(f"'{value}'" for value in LINE_ALLOCATION_SOURCE_TYPES)

STATUS_LABELS: dict[str, str] = {
    "PROPOSED": "Proposed",
    "CONFIRMED": "Confirmed",
    "CANCELLED": "Cancelled",
}


def _totals_table_args() -> tuple[CheckConstraint, ...]:
    return (
        CheckConstraint("total_invoice_amount >= 0", name="total_invoice_amount_non_negative"),
        CheckConstraint(
            "total_debit_note_amount >= 0", name="total_debit_note_amount_non_negative"
        ),
        CheckConstraint("total_credit_amount >= 0", name="total_credit_amount_non_negative"),
        CheckConstraint("total_cash_amount >= 0", name="total_cash_amount_non_negative"),
        CheckConstraint(
            "total_cash_amount = total_invoice_amount "
            "- total_debit_note_amount - total_credit_amount",
            name="totals_consistent",
        ),
    )


class PaymentRun(Base, TimestampMixin):
    """One proposed/confirmed batch of supplier payments (R2R-66)."""

    __tablename__ = "payment_run"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    # DocumentMixin columns replicated with a string status (like payments).
    document_type: Mapped[str] = mapped_column(String(40), nullable=False)
    document_number: Mapped[str] = mapped_column(String(40), nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="PROPOSED", server_default=text("'PROPOSED'")
    )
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

    bank_account_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("bank_account.id", ondelete="RESTRICT"),
        nullable=False,
    )
    # Optional single-supplier filter the proposal was scoped to (R2R-66).
    supplier_filter_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=True,
    )
    run_date: Mapped[date] = mapped_column(Date, nullable=False)
    total_invoice_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    total_debit_note_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    total_credit_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    total_cash_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # Suppliers with a positive cash total (the payments confirm will post).
    payment_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    # BACS file stamp, written synchronously at confirmation (chunk 2).
    file_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    file_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    file_byte_size: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    confirmed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    cancelled_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)

    suppliers: Mapped[list[PaymentRunSupplier]] = relationship(
        back_populates="run",
        cascade="all, delete-orphan",
        order_by="PaymentRunSupplier.supplier_id",
    )
    exceptions: Mapped[list[PaymentRunException]] = relationship(
        back_populates="run", cascade="all, delete-orphan", order_by="PaymentRunException.id"
    )

    __table_args__ = (
        UniqueConstraint(
            "document_type", "document_number", name="uq_payment_run_document_type_document_number"
        ),
        CheckConstraint(f"status IN ({_run_status_sql})", name="status_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        *_totals_table_args(),
        CheckConstraint("payment_count >= 0", name="payment_count_non_negative"),
        CheckConstraint(
            "file_name IS NULL OR length(btrim(file_name)) BETWEEN 1 AND 255",
            name="file_name_present",
        ),
        CheckConstraint(
            "file_sha256 IS NULL OR file_sha256 ~ '^[0-9a-f]{64}$'", name="file_sha256_format"
        ),
        CheckConstraint(
            "file_byte_size IS NULL OR file_byte_size >= 0", name="file_byte_size_non_negative"
        ),
        CheckConstraint(
            "status <> 'CONFIRMED' OR (file_sha256 IS NOT NULL AND payment_count > 0 "
            "AND file_byte_size IS NOT NULL)",
            name="confirmed_file_consistent",
        ),
        CheckConstraint(
            "(confirmed_by IS NULL AND confirmed_at IS NULL) "
            "OR (length(btrim(confirmed_by)) > 0 AND confirmed_at IS NOT NULL)",
            name="confirmed_consistent",
        ),
        CheckConstraint(
            "(cancelled_by IS NULL AND cancelled_at IS NULL) "
            "OR (length(btrim(cancelled_by)) > 0 AND cancelled_at IS NOT NULL)",
            name="cancelled_consistent",
        ),
        CheckConstraint(
            "cancelled_reason IS NULL OR length(btrim(cancelled_reason)) BETWEEN 1 AND 500",
            name="cancelled_reason_present",
        ),
        Index("ix_payment_run_status_run_date", "status", "run_date"),
        Index("ix_payment_run_bank_account_id_run_date", "bank_account_id", "run_date"),
        Index("ix_payment_run_supplier_filter_id", "supplier_filter_id"),
    )

    @property
    def status_label(self) -> str:
        """Human label for the run status."""
        return STATUS_LABELS.get(self.status, str(self.status))


class PaymentRunSupplier(Base, TimestampMixin):
    """One supplier's slice of a run: mirrored totals and its payment link."""

    __tablename__ = "payment_run_supplier"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    run_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment_run.id", ondelete="RESTRICT"),
        nullable=False,
    )
    supplier_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=False,
    )
    total_invoice_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    total_debit_note_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    total_credit_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    total_cash_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # The feature-12 payment this row confirmed into (chunk 2); null while
    # proposed, and stays null for a zero-net supplier (no cash payment).
    resulting_payment_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Remittance advice stamp, written at confirmation (chunk 2).
    remittance_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    remittance_byte_size: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    remittance_file_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    run: Mapped[PaymentRun] = relationship(back_populates="suppliers")
    lines: Mapped[list[PaymentRunLine]] = relationship(
        back_populates="supplier_row",
        cascade="all, delete-orphan",
        order_by="PaymentRunLine.purchase_invoice_id",
    )

    __table_args__ = (
        UniqueConstraint("run_id", "supplier_id", name="uq_payment_run_supplier_run_supplier"),
        CheckConstraint("version >= 1", name="version_positive"),
        *_totals_table_args(),
        CheckConstraint(
            "remittance_sha256 IS NULL OR remittance_sha256 ~ '^[0-9a-f]{64}$'",
            name="remittance_sha256_format",
        ),
        CheckConstraint(
            "remittance_byte_size IS NULL OR remittance_byte_size >= 0",
            name="remittance_byte_size_non_negative",
        ),
        CheckConstraint(
            "remittance_file_name IS NULL OR length(btrim(remittance_file_name)) BETWEEN 1 AND 255",
            name="remittance_file_name_present",
        ),
        Index("ix_payment_run_supplier_supplier_id", "supplier_id"),
        Index("ix_payment_run_supplier_resulting_payment_id", "resulting_payment_id"),
    )


class PaymentRunLine(Base, TimestampMixin):
    """One snapshotted invoice in a run, with its planned DN/credit/cash split."""

    __tablename__ = "payment_run_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    supplier_row_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment_run_supplier.id", ondelete="RESTRICT"),
        nullable=False,
    )
    purchase_invoice_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_invoice.id", ondelete="RESTRICT"),
        nullable=False,
    )
    invoice_number: Mapped[str] = mapped_column(String(40), nullable=False)
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    document_date: Mapped[date] = mapped_column(Date, nullable=False)
    open_balance_at_proposal: Mapped[Decimal] = mapped_column(Money, nullable=False)
    adjusted_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    included: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    exclusion_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    dn_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    credit_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    cash_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    supplier_row: Mapped[PaymentRunSupplier] = relationship(back_populates="lines")
    line_allocations: Mapped[list[PaymentRunLineAllocation]] = relationship(
        back_populates="run_line", cascade="all, delete-orphan"
    )

    __table_args__ = (
        UniqueConstraint(
            "supplier_row_id", "purchase_invoice_id", name="uq_payment_run_line_supplier_invoice"
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("open_balance_at_proposal >= 0", name="open_balance_non_negative"),
        CheckConstraint("adjusted_amount >= 0", name="adjusted_amount_non_negative"),
        CheckConstraint("dn_amount >= 0", name="dn_amount_non_negative"),
        CheckConstraint("credit_amount >= 0", name="credit_amount_non_negative"),
        CheckConstraint("cash_amount >= 0", name="cash_amount_non_negative"),
        CheckConstraint(
            "NOT included OR dn_amount + credit_amount + cash_amount = adjusted_amount",
            name="splits_consistent",
        ),
        CheckConstraint(
            "exclusion_reason IS NULL OR length(btrim(exclusion_reason)) BETWEEN 1 AND 500",
            name="exclusion_reason_present",
        ),
        Index("ix_payment_run_line_purchase_invoice_id", "purchase_invoice_id"),
    )


class PaymentRunException(Base, TimestampMixin):
    """One proposal exception: why an invoice/balance is not being paid."""

    __tablename__ = "payment_run_exception"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    run_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment_run.id", ondelete="RESTRICT"),
        nullable=False,
    )
    exception_type: Mapped[str] = mapped_column(String(30), nullable=False)
    supplier_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=True,
    )
    purchase_invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_invoice.id", ondelete="RESTRICT"),
        nullable=True,
    )
    debit_note_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("debit_note.id", ondelete="RESTRICT"),
        nullable=True,
    )
    party_credit_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("party_credit.id", ondelete="RESTRICT"),
        nullable=True,
    )
    amount: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    run: Mapped[PaymentRun] = relationship(back_populates="exceptions")

    __table_args__ = (
        CheckConstraint(
            f"exception_type IN ({_exception_type_sql})", name="exception_type_allowed"
        ),
        CheckConstraint("amount IS NULL OR amount >= 0", name="amount_non_negative"),
        CheckConstraint("length(btrim(message)) > 0", name="message_present"),
        Index("ix_payment_run_exception_run_type", "run_id", "exception_type"),
        Index("ix_payment_run_exception_supplier_id", "supplier_id"),
    )


class PaymentRunLineAllocation(Base, TimestampMixin):
    """Chunk-2 link: one line to the payment allocation confirmation made."""

    __tablename__ = "payment_run_line_allocation"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    run_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment_run_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    allocation_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment_allocation.id", ondelete="RESTRICT"),
        nullable=False,
    )
    source_type: Mapped[str] = mapped_column(String(20), nullable=False)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    run_line: Mapped[PaymentRunLine] = relationship(back_populates="line_allocations")

    __table_args__ = (
        UniqueConstraint("allocation_id", name="uq_payment_run_line_allocation_allocation_id"),
        CheckConstraint(f"source_type IN ({_line_source_sql})", name="source_type_allowed"),
        Index("ix_payment_run_line_allocation_run_line_id", "run_line_id"),
    )


__all__ = [
    "EXCEPTION_TYPES",
    "LINE_ALLOCATION_SOURCE_TYPES",
    "PAYMENT_RUN_STATUSES",
    "STATUS_LABELS",
    "PaymentRun",
    "PaymentRunException",
    "PaymentRunLine",
    "PaymentRunLineAllocation",
    "PaymentRunSupplier",
]
