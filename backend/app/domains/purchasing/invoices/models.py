"""Purchase invoice tables (P2P-17..20, P2P-25, R2R-21..25, R2R-52/54, X-27, X-28).

A ``PurchaseInvoice`` is created only by ``PurchaseInvoiceService.record``
together with its journal (feature 06 through 06A determination) and the PO
invoiced-quantity rollup (through
``PurchaseOrderService.record_invoice_progress``) in one transaction.
Recorded rows are immutable: there is no edit or delete path; correction is
``PurchaseInvoiceService.void`` with a linked reversal journal (R2R-23).

Status is the string ``RECORDED`` at entry (no draft or approval, ADR-0007);
``PARTIALLY_PAID``/``PAID`` are payment-driven (feature 12 records those
transitions) and ``VOID`` comes from the void command. The supplier
reference is unique per supplier among non-VOID invoices (partial unique
index), so a voided reference can be reissued (P2P-18/R2R-22).

Every ``PurchaseInvoiceLine`` references its PO line and, for stock lines,
its GRN line (X-27); non-stock lines carry no GRN line and snapshot the
resolved purchase-expense account (ADR-0010). ``PurchaseInvoiceCharge``
uses the shared ``DocumentChargeMixin`` snapshot repointed so
``source_charge_id`` links to ``purchase_order_charge.id`` and
``source_receipt_charge_id`` links to ``goods_receipt_charge.id`` (X-28).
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

from app.domains.charges.models import DocumentChargeMixin, document_charge_table_args
from app.domains.platform.models import DocumentRateMixin, document_rate_checks
from app.domains.platform.money import ZERO, Money
from app.domains.platform.quantity import Quantity
from app.models.base import Base, TimestampMixin

PURCHASE_INVOICE_STATUSES = ("RECORDED", "PARTIALLY_PAID", "PAID", "VOID")
_status_sql = ", ".join(f"'{value}'" for value in PURCHASE_INVOICE_STATUSES)

MATCH_RESULTS = ("MATCHED", "PRICE_VARIANCE", "QUANTITY_VARIANCE", "UNMATCHED")
_match_sql = ", ".join(f"'{value}'" for value in MATCH_RESULTS)

STATUS_LABELS: dict[str, str] = {
    "RECORDED": "Recorded",
    "PARTIALLY_PAID": "Partly Paid",
    "PAID": "Paid",
    "VOID": "Void",
}


class PurchaseInvoice(Base, DocumentRateMixin, TimestampMixin):
    """One recorded supplier invoice against a received purchase order."""

    __tablename__ = "purchase_invoice"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    # DocumentMixin columns replicated with a string status (the payment
    # states in R2R-23 read as words, unlike the shared integer order codes).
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
    invoice_reference: Mapped[str] = mapped_column(String(100), nullable=False)
    document_date: Mapped[date] = mapped_column(Date, nullable=False)
    accounting_date: Mapped[date] = mapped_column(Date, nullable=False)
    # Due date snapshotted at recording (feature 21): document date plus the
    # supplier's payment terms (fallback 0 days). Nullable only for rows
    # recorded before migration 0042 that the backfill could not date.
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    # AP control account resolved through 06A at posting and snapshotted
    # (mirrors the sales AR snapshot): aged AP groups by this account.
    ap_control_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Opening-balance cutover marker (feature 21, R2R-62): the VAT return
    # excludes opening items; no write path sets it yet (feature 00 owns it).
    is_opening: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    is_late: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    match_result: Mapped[str] = mapped_column(String(20), nullable=False)
    line_net_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    line_vat_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    charge_net_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    charge_vat_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    grand_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # Base-currency twin totals (32B D-B6): frozen on the header, converted
    # from the document-currency total at the header rate (rule A).
    # ``default=ZERO`` so the header can be flushed before the twins are
    # populated — the service fills them straight after the first flush, and
    # without a default the NOT NULL columns reject that INSERT.
    line_net_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    line_vat_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    charge_net_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    charge_vat_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    grand_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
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
    voided_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    void_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)

    lines: Mapped[list[PurchaseInvoiceLine]] = relationship(
        back_populates="purchase_invoice",
        cascade="all, delete-orphan",
        order_by="PurchaseInvoiceLine.line_number",
    )
    charges: Mapped[list[PurchaseInvoiceCharge]] = relationship(
        back_populates="purchase_invoice",
        cascade="all, delete-orphan",
        order_by="PurchaseInvoiceCharge.line_number",
    )

    __table_args__ = (
        UniqueConstraint(
            "document_type",
            "document_number",
            name="uq_purchase_invoice_document_type_document_number",
        ),
        CheckConstraint(f"status IN ({_status_sql})", name="status_allowed"),
        CheckConstraint(f"match_result IN ({_match_sql})", name="match_result_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        *document_rate_checks(),
        CheckConstraint(
            "due_date IS NULL OR due_date >= document_date", name="due_date_consistent"
        ),
        CheckConstraint(
            "length(btrim(invoice_reference)) BETWEEN 1 AND 100",
            name="invoice_reference_present",
        ),
        CheckConstraint("line_net_total >= 0", name="net_total_non_negative"),
        CheckConstraint("line_vat_total >= 0", name="vat_total_non_negative"),
        CheckConstraint("charge_net_total >= 0", name="charge_net_total_non_negative"),
        CheckConstraint("charge_vat_total >= 0", name="charge_vat_total_non_negative"),
        CheckConstraint("grand_total >= 0", name="grand_total_non_negative"),
        CheckConstraint(
            "(voided_by IS NULL AND voided_at IS NULL) "
            "OR (length(btrim(voided_by)) > 0 AND voided_at IS NOT NULL)",
            name="voided_consistent",
        ),
        CheckConstraint(
            "void_reason IS NULL OR length(btrim(void_reason)) BETWEEN 1 AND 500",
            name="void_reason_present",
        ),
        Index(
            "uq_purchase_invoice_supplier_reference",
            "supplier_id",
            "invoice_reference",
            unique=True,
            postgresql_where=text("status <> 'VOID'"),
        ),
        Index("ix_purchase_invoice_purchase_order_id", "purchase_order_id"),
        Index("ix_purchase_invoice_supplier_id", "supplier_id"),
        Index("ix_purchase_invoice_warehouse_id", "warehouse_id"),
        Index("ix_purchase_invoice_status", "status"),
        Index("ix_purchase_invoice_document_date", "document_date"),
        Index("ix_purchase_invoice_accounting_date", "accounting_date"),
        Index("ix_purchase_invoice_match_result", "match_result"),
        Index("ix_purchase_invoice_ap_control_account_id", "ap_control_account_id"),
        Index("ix_purchase_invoice_due_date", "due_date"),
        Index(
            "ix_purchase_invoice_is_opening",
            "is_opening",
            postgresql_where=text("is_opening"),
        ),
        Index("ix_purchase_invoice_journal_entry_id", "journal_entry_id"),
        Index("ix_purchase_invoice_reversal_journal_entry_id", "reversal_journal_entry_id"),
    )

    @property
    def status_label(self) -> str:
        """Human label for the invoice status."""
        return STATUS_LABELS.get(self.status, str(self.status))


class PurchaseInvoiceLine(Base, TimestampMixin):
    """One invoiced line, linked immutably to its PO line and GRN line (X-27)."""

    __tablename__ = "purchase_invoice_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    purchase_invoice_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_invoice.id", ondelete="CASCADE"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    purchase_order_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_order_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    # Stock lines must name the GRN line they bill (X-27); non-stock lines
    # have no GRN line by design (ADR-0010 non-stock exception).
    goods_receipt_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("goods_receipt_line.id", ondelete="RESTRICT"),
        nullable=True,
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_sku: Mapped[str] = mapped_column(String(40), nullable=False)
    product_description: Mapped[str] = mapped_column(String(200), nullable=False)
    product_type_code: Mapped[str] = mapped_column(String(20), nullable=False)
    is_stock_line: Mapped[bool] = mapped_column(Boolean, nullable=False)
    uom_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("uom.id", ondelete="RESTRICT"),
        nullable=False,
    )
    uom_code: Mapped[str] = mapped_column(String(20), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    # The supplier's invoiced unit cost (net of VAT).
    unit_cost: Mapped[Decimal] = mapped_column(Money, nullable=False)
    # The three-way-match comparator: the GRN line's recorded receipt cost
    # when linked, else the PO line's discounted snapshot cost (P2P-16/17).
    expected_unit_cost: Mapped[Decimal] = mapped_column(Money, nullable=False)
    # Signed price variance on this line: invoiced net minus receipt net at
    # the expected cost (Dr PPV when positive, Cr PPV when negative, R2R-25).
    price_variance_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    vat_code_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("vat_code.id", ondelete="RESTRICT"),
        nullable=True,
    )
    vat_rate_pct: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    net_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    vat_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    gross_amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    match_result: Mapped[str] = mapped_column(String(20), nullable=False)
    # Resolved purchase-expense account for non-stock lines (06A, ADR-0010);
    # null on stock lines, which clear GRNI instead.
    purchase_expense_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )

    purchase_invoice: Mapped[PurchaseInvoice] = relationship(back_populates="lines")

    __table_args__ = (
        UniqueConstraint(
            "purchase_invoice_id",
            "line_number",
            name="uq_purchase_invoice_line_invoice_line_number",
        ),
        CheckConstraint("line_number > 0", name="line_number_positive"),
        CheckConstraint("quantity > 0", name="quantity_positive"),
        CheckConstraint("unit_cost >= 0", name="unit_cost_non_negative"),
        CheckConstraint(
            "expected_unit_cost >= 0",
            name="expected_unit_cost_non_negative",
        ),
        CheckConstraint("vat_rate_pct >= 0", name="vat_rate_non_negative"),
        CheckConstraint("net_amount >= 0", name="net_non_negative"),
        CheckConstraint("vat_amount >= 0", name="vat_non_negative"),
        CheckConstraint("gross_amount >= 0", name="gross_non_negative"),
        CheckConstraint(
            f"match_result IN ({_match_sql})",
            name="match_result_allowed",
        ),
        CheckConstraint(
            "(is_stock_line AND goods_receipt_line_id IS NOT NULL) "
            "OR (NOT is_stock_line AND goods_receipt_line_id IS NULL)",
            name="grn_link_consistent",
        ),
        CheckConstraint(
            "length(btrim(product_sku)) BETWEEN 1 AND 40",
            name="product_sku_present",
        ),
        CheckConstraint(
            "length(btrim(product_description)) BETWEEN 1 AND 200",
            name="product_description_present",
        ),
        Index("ix_purchase_invoice_line_purchase_invoice_id", "purchase_invoice_id"),
        Index("ix_purchase_invoice_line_purchase_order_line_id", "purchase_order_line_id"),
        Index("ix_purchase_invoice_line_goods_receipt_line_id", "goods_receipt_line_id"),
        Index("ix_purchase_invoice_line_product_id", "product_id"),
        Index(
            "ix_purchase_invoice_line_purchase_expense_account_id", "purchase_expense_account_id"
        ),
    )


class PurchaseInvoiceCharge(Base, DocumentChargeMixin, TimestampMixin):
    """One copied PO/receipt charge billed on this invoice (X-28, P2P-25)."""

    __tablename__ = "purchase_invoice_charge"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    purchase_invoice_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_invoice.id", ondelete="CASCADE"),
        nullable=False,
    )
    # Repointed from the mixin's per-table self-FK: this column links to the
    # source purchase-order charge row (X-27/X-28). Receipt-level copies also
    # link the exact ``goods_receipt_charge`` row they were copied from.
    source_charge_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "purchase_order_charge.id",
            ondelete="RESTRICT",
            name="fk_purchase_invoice_charge_src_charge_po",
        ),
        nullable=True,
    )
    source_receipt_charge_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "goods_receipt_charge.id",
            ondelete="RESTRICT",
            name="fk_purchase_invoice_charge_src_receipt_grn",
        ),
        nullable=True,
    )

    purchase_invoice: Mapped[PurchaseInvoice] = relationship(back_populates="charges")

    __table_args__ = document_charge_table_args(
        "purchase_invoice_charge",
        UniqueConstraint(
            "purchase_invoice_id",
            "line_number",
            name="uq_purchase_invoice_charge_invoice_line_number",
        ),
        Index(
            "ix_purchase_invoice_charge_purchase_invoice_id",
            "purchase_invoice_id",
        ),
        Index(
            "ix_purchase_invoice_charge_source_receipt_charge_id",
            "source_receipt_charge_id",
        ),
    )

    @property
    def source_purchase_order_charge_id(self) -> uuid.UUID | None:
        """The source PO charge this invoice charge was copied from."""
        return self.source_charge_id


__all__ = [
    "MATCH_RESULTS",
    "PURCHASE_INVOICE_STATUSES",
    "STATUS_LABELS",
    "PurchaseInvoice",
    "PurchaseInvoiceCharge",
    "PurchaseInvoiceLine",
]
