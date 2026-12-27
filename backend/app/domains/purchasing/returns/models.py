"""Purchase return and debit-note tables (P2P-23, R2R-26, R2R-48, R2R-52/54, X-27).

A ``PurchaseReturn`` is created only by ``PurchaseReturnService.post``
together with its stock OUT (through ``StockPostingService``), its
``DebitNote`` and the debit-note journal (feature 06 through 06A
determination) in one transaction. Posted rows are immutable: corrections
are ``PurchaseReturnService.reverse`` (stock IN back plus a linked journal
reversal), never edits.

Every ``PurchaseReturnLine`` references the original goods-receipt line
AND the original purchase-invoice line it corrects (X-27); the receipt
line and invoice line must sit on the same purchase order line. The debit
note reduces AP and VAT Input at the original invoice cost (R2R-26);
inventory is credited at the original receipt cost (R2R-48) and the signed
difference (invoice net minus receipt net) posts to PPV — credit PPV when
the invoice cost was higher, debit PPV when lower, mirroring the invoice
journal's sign convention in reverse. Dates follow the AP cutoff: the
document date is preserved and a late flag is set when the accounting
date moves to the current open period (R2R-52/54).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.platform.models import DocumentRateMixin, document_rate_checks
from app.domains.platform.money import ZERO, Money
from app.domains.platform.quantity import Quantity
from app.models.base import Base, TimestampMixin

PURCHASE_RETURN_STATUSES = ("POSTED", "REVERSED")
_return_status_sql = ", ".join(f"'{value}'" for value in PURCHASE_RETURN_STATUSES)

DEBIT_NOTE_STATUSES = ("POSTED", "REVERSED")
_debit_note_status_sql = ", ".join(f"'{value}'" for value in DEBIT_NOTE_STATUSES)

STATUS_LABELS: dict[str, str] = {
    "POSTED": "Posted",
    "REVERSED": "Reversed",
}


class PurchaseReturn(Base, DocumentRateMixin, TimestampMixin):
    """One posted purchase return against a received/invoiced PO (P2P-23)."""

    __tablename__ = "purchase_return"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    # DocumentMixin columns replicated with a string status (like invoices).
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

    purchase_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_order.id", ondelete="RESTRICT"),
        nullable=False,
    )
    # The single original invoice every line corrects (v1: a return may not
    # span invoices; the debit note links to it at header level, R2R-26).
    purchase_invoice_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_invoice.id", ondelete="RESTRICT"),
        nullable=False,
    )
    supplier_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=False,
    )
    warehouse_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    document_date: Mapped[date] = mapped_column(Date, nullable=False)
    accounting_date: Mapped[date] = mapped_column(Date, nullable=False)
    is_late: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    total_quantity: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )
    # Debit-note totals at original invoice cost (AP/VAT reduction, R2R-26).
    net_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    vat_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    grand_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # Inventory credited at receipt cost and the signed PPV difference
    # (invoice net minus receipt net, R2R-48).
    inventory_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    ppv_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # Base-currency twin totals (32B D-B6/D-B7): net, VAT and grand total
    # follow rule A at the return's header rate; inventory and PPV are
    # stock-valued and keep the receipt rate (rule B, never restated).
    # ``default=ZERO`` matches the other headers: the service writes the real
    # twin right after the first flush, and it lets a header be constructed
    # directly (fixtures) without tripping the NOT NULL columns.
    net_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    vat_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    grand_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    inventory_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    ppv_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    stock_document_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document.id", ondelete="RESTRICT"),
        nullable=True,
    )
    journal_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reversal_stock_document_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document.id", ondelete="RESTRICT"),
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

    lines: Mapped[list[PurchaseReturnLine]] = relationship(
        back_populates="purchase_return",
        cascade="all, delete-orphan",
        order_by="PurchaseReturnLine.line_number",
    )
    debit_note: Mapped[DebitNote | None] = relationship(
        back_populates="purchase_return",
        uselist=False,
    )

    __table_args__ = (
        UniqueConstraint(
            "document_type",
            "document_number",
            name="uq_purchase_return_document_type_document_number",
        ),
        CheckConstraint(f"status IN ({_return_status_sql})", name="status_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        *document_rate_checks(),
        CheckConstraint(
            "reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 100",
            name="reference_present",
        ),
        CheckConstraint("total_quantity >= 0", name="total_quantity_non_negative"),
        CheckConstraint("net_total >= 0", name="net_total_non_negative"),
        CheckConstraint("vat_total >= 0", name="vat_total_non_negative"),
        CheckConstraint("grand_total >= 0", name="grand_total_non_negative"),
        CheckConstraint("inventory_total >= 0", name="inventory_total_non_negative"),
        CheckConstraint(
            "net_total = inventory_total + ppv_total",
            name="totals_consistent",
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
        Index("ix_purchase_return_purchase_order_id", "purchase_order_id"),
        Index("ix_purchase_return_purchase_invoice_id", "purchase_invoice_id"),
        Index("ix_purchase_return_supplier_id", "supplier_id"),
        Index("ix_purchase_return_warehouse_id", "warehouse_id"),
        Index("ix_purchase_return_status", "status"),
        Index("ix_purchase_return_document_date", "document_date"),
        Index("ix_purchase_return_accounting_date", "accounting_date"),
        Index("ix_purchase_return_stock_document_id", "stock_document_id"),
        Index("ix_purchase_return_journal_entry_id", "journal_entry_id"),
        Index("ix_purchase_return_reversal_stock_document_id", "reversal_stock_document_id"),
        Index("ix_purchase_return_reversal_journal_entry_id", "reversal_journal_entry_id"),
    )

    @property
    def status_label(self) -> str:
        """Human label for the return status."""
        return STATUS_LABELS.get(self.status, str(self.status))


class PurchaseReturnLine(Base, TimestampMixin):
    """One returned line, linked to its receipt line and invoice line (X-27)."""

    __tablename__ = "purchase_return_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    purchase_return_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_return.id", ondelete="CASCADE"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    goods_receipt_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("goods_receipt_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    purchase_invoice_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_invoice_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    purchase_order_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_order_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_sku: Mapped[str] = mapped_column(String(40), nullable=False)
    product_description: Mapped[str] = mapped_column(String(200), nullable=False)
    product_type_code: Mapped[str] = mapped_column(String(20), nullable=False)
    uom_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("uom.id", ondelete="RESTRICT"),
        nullable=False,
    )
    uom_code: Mapped[str] = mapped_column(String(20), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    # Original costs: invoiced (AP basis) and recorded receipt cost.
    invoice_unit_cost: Mapped[Decimal] = mapped_column(Money, nullable=False)
    receipt_unit_cost: Mapped[Decimal] = mapped_column(Money, nullable=False)
    net_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    vat_code_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("vat_code.id", ondelete="RESTRICT"),
        nullable=True,
    )
    vat_rate_pct: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    vat_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    gross_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    inventory_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    # Signed difference: invoice net minus receipt net for this line. The
    # debit-note journal credits PPV when positive and debits it when
    # negative (R2R-48), opposite in sign to the original invoice journal.
    price_variance_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    location_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("location.id", ondelete="RESTRICT"),
        nullable=True,
    )
    lot_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("inventory_lot.id", ondelete="RESTRICT"),
        nullable=True,
    )
    lot_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    serial_number: Mapped[str | None] = mapped_column(String(100), nullable=True)

    purchase_return: Mapped[PurchaseReturn] = relationship(back_populates="lines")

    __table_args__ = (
        UniqueConstraint(
            "purchase_return_id",
            "line_number",
            name="uq_purchase_return_line_return_line_number",
        ),
        CheckConstraint("line_number > 0", name="line_number_positive"),
        CheckConstraint("quantity > 0", name="quantity_positive"),
        CheckConstraint("invoice_unit_cost >= 0", name="invoice_unit_cost_non_negative"),
        CheckConstraint("receipt_unit_cost >= 0", name="receipt_unit_cost_non_negative"),
        CheckConstraint("vat_rate_pct >= 0", name="vat_rate_non_negative"),
        CheckConstraint("net_amount >= 0", name="net_non_negative"),
        CheckConstraint("vat_amount >= 0", name="vat_non_negative"),
        CheckConstraint("gross_amount >= 0", name="gross_non_negative"),
        CheckConstraint("inventory_amount >= 0", name="inventory_non_negative"),
        CheckConstraint(
            "net_amount = inventory_amount + price_variance_amount",
            name="amounts_consistent",
        ),
        CheckConstraint(
            "length(btrim(product_sku)) BETWEEN 1 AND 40",
            name="product_sku_present",
        ),
        CheckConstraint(
            "length(btrim(product_description)) BETWEEN 1 AND 200",
            name="product_description_present",
        ),
        Index("ix_purchase_return_line_purchase_return_id", "purchase_return_id"),
        Index("ix_purchase_return_line_goods_receipt_line_id", "goods_receipt_line_id"),
        Index("ix_purchase_return_line_purchase_invoice_line_id", "purchase_invoice_line_id"),
        Index("ix_purchase_return_line_purchase_order_line_id", "purchase_order_line_id"),
        Index("ix_purchase_return_line_product_id", "product_id"),
        Index("ix_purchase_return_line_location_id", "location_id"),
        Index("ix_purchase_return_line_lot_id", "lot_id"),
    )


class DebitNote(Base, DocumentRateMixin, TimestampMixin):
    """The AP/VAT reduction issued with a purchase return (R2R-26)."""

    __tablename__ = "debit_note"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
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

    purchase_return_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_return.id", ondelete="RESTRICT"),
        nullable=False,
    )
    purchase_invoice_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_invoice.id", ondelete="RESTRICT"),
        nullable=False,
    )
    supplier_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=False,
    )
    document_date: Mapped[date] = mapped_column(Date, nullable=False)
    accounting_date: Mapped[date] = mapped_column(Date, nullable=False)
    is_late: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    net_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    vat_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    grand_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    inventory_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    ppv_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # Base-currency twin totals (32B D-B6/D-B7): net, VAT and grand total
    # follow rule A at the return's header rate; inventory and PPV are
    # stock-valued and keep the receipt rate (rule B, never restated).
    # ``default=ZERO`` matches the other headers: the service writes the real
    # twin right after the first flush, and it lets a header be constructed
    # directly (fixtures) without tripping the NOT NULL columns.
    net_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    vat_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    grand_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    inventory_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    ppv_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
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

    purchase_return: Mapped[PurchaseReturn] = relationship(back_populates="debit_note")
    lines: Mapped[list[DebitNoteLine]] = relationship(
        back_populates="debit_note",
        cascade="all, delete-orphan",
        order_by="DebitNoteLine.line_number",
    )

    __table_args__ = (
        UniqueConstraint(
            "document_type",
            "document_number",
            name="uq_debit_note_document_type_document_number",
        ),
        UniqueConstraint(
            "purchase_return_id",
            name="uq_debit_note_purchase_return_id",
        ),
        CheckConstraint(f"status IN ({_debit_note_status_sql})", name="status_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        *document_rate_checks(),
        CheckConstraint("net_total >= 0", name="net_total_non_negative"),
        CheckConstraint("vat_total >= 0", name="vat_total_non_negative"),
        CheckConstraint("grand_total >= 0", name="grand_total_non_negative"),
        CheckConstraint("inventory_total >= 0", name="inventory_total_non_negative"),
        CheckConstraint(
            "net_total = inventory_total + ppv_total",
            name="totals_consistent",
        ),
        CheckConstraint(
            "(reversed_by IS NULL AND reversed_at IS NULL) "
            "OR (length(btrim(reversed_by)) > 0 AND reversed_at IS NOT NULL)",
            name="reversed_consistent",
        ),
        Index("ix_debit_note_purchase_return_id", "purchase_return_id"),
        Index("ix_debit_note_purchase_invoice_id", "purchase_invoice_id"),
        Index("ix_debit_note_supplier_id", "supplier_id"),
        Index("ix_debit_note_status", "status"),
        Index("ix_debit_note_document_date", "document_date"),
        Index("ix_debit_note_accounting_date", "accounting_date"),
        Index("ix_debit_note_journal_entry_id", "journal_entry_id"),
        Index("ix_debit_note_reversal_journal_entry_id", "reversal_journal_entry_id"),
    )

    @property
    def status_label(self) -> str:
        """Human label for the debit-note status."""
        return STATUS_LABELS.get(self.status, str(self.status))


class DebitNoteLine(Base, TimestampMixin):
    """One debit-note line mirroring its purchase-return line (X-27)."""

    __tablename__ = "debit_note_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    debit_note_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("debit_note.id", ondelete="CASCADE"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    purchase_return_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_return_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    goods_receipt_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("goods_receipt_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    purchase_invoice_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_invoice_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    purchase_invoice_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_invoice.id", ondelete="RESTRICT"),
        nullable=False,
    )
    purchase_order_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_order_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_sku: Mapped[str] = mapped_column(String(40), nullable=False)
    product_description: Mapped[str] = mapped_column(String(200), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    invoice_unit_cost: Mapped[Decimal] = mapped_column(Money, nullable=False)
    receipt_unit_cost: Mapped[Decimal] = mapped_column(Money, nullable=False)
    net_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    vat_code_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("vat_code.id", ondelete="RESTRICT"),
        nullable=True,
    )
    vat_rate_pct: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    vat_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    gross_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    inventory_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    price_variance_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )

    debit_note: Mapped[DebitNote] = relationship(back_populates="lines")

    __table_args__ = (
        UniqueConstraint(
            "debit_note_id",
            "line_number",
            name="uq_debit_note_line_note_line_number",
        ),
        UniqueConstraint(
            "purchase_return_line_id",
            name="uq_debit_note_line_purchase_return_line_id",
        ),
        CheckConstraint("line_number > 0", name="line_number_positive"),
        CheckConstraint("quantity > 0", name="quantity_positive"),
        CheckConstraint("invoice_unit_cost >= 0", name="invoice_unit_cost_non_negative"),
        CheckConstraint("receipt_unit_cost >= 0", name="receipt_unit_cost_non_negative"),
        CheckConstraint("vat_rate_pct >= 0", name="vat_rate_non_negative"),
        CheckConstraint("net_amount >= 0", name="net_non_negative"),
        CheckConstraint("vat_amount >= 0", name="vat_non_negative"),
        CheckConstraint("gross_amount >= 0", name="gross_non_negative"),
        CheckConstraint("inventory_amount >= 0", name="inventory_non_negative"),
        CheckConstraint(
            "net_amount = inventory_amount + price_variance_amount",
            name="amounts_consistent",
        ),
        CheckConstraint(
            "length(btrim(product_sku)) BETWEEN 1 AND 40",
            name="product_sku_present",
        ),
        CheckConstraint(
            "length(btrim(product_description)) BETWEEN 1 AND 200",
            name="product_description_present",
        ),
        Index("ix_debit_note_line_debit_note_id", "debit_note_id"),
        Index("ix_debit_note_line_purchase_return_line_id", "purchase_return_line_id"),
        Index("ix_debit_note_line_goods_receipt_line_id", "goods_receipt_line_id"),
        Index("ix_debit_note_line_purchase_invoice_line_id", "purchase_invoice_line_id"),
        Index("ix_debit_note_line_purchase_invoice_id", "purchase_invoice_id"),
        Index("ix_debit_note_line_purchase_order_line_id", "purchase_order_line_id"),
        Index("ix_debit_note_line_product_id", "product_id"),
    )


__all__ = [
    "DEBIT_NOTE_STATUSES",
    "PURCHASE_RETURN_STATUSES",
    "STATUS_LABELS",
    "DebitNote",
    "DebitNoteLine",
    "PurchaseReturn",
    "PurchaseReturnLine",
]
