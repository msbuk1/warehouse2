"""Sales invoice, credit note, return and write-off tables (feature 17).

O2C-29..37, R2R-10..20, R2R-29..34 (AR side), R2R-49, R2R-51, R2R-53/54,
R2R-82/83, X-27, X-28, GLD-05/08.

A ``SalesInvoice`` (type ``INVOICE`` or ``CREDIT_NOTE`` — one aggregate,
DEC-14/ADR-0038) is created only by ``SalesInvoiceService.issue`` /
``issue_credit_note`` together with its journal (Dr AR / Cr Revenue /
Cr VAT Output through feature 06A; COGS never posts here, R2R-15) and the
sales-order invoiced counters (through the sales-order write path) in one
transaction. ``document_date == accounting_date`` always (R2R-54/DEC-28):
the AR resolver rejects a prior-period date after month end (R2R-51), so
there is no late posting.

Status is derived by the sales-invoice write path from live allocations:
``ISSUED`` at entry, ``PARTIALLY_PAID``/``PAID`` from receipt and
credit-note applications plus write-offs (R2R-13/32), ``WRITTEN_OFF`` on a
full write-off (R2R-83) and ``VOID`` from ``void()`` (reversal journal,
excluded from VAT and aging, R2R-16). Credit notes link the original
invoice; ``applied_amount`` is the portion applied to that invoice's open
balance first (R2R-18) and any excess sits in ``unapplied_amount`` held as
a customer ``PartyCredit`` (DEC-17, ADR-0041).

``SalesReturn`` is the RMA document (O2C-33): a stocked line carries a
disposition (``RESTOCK``/``QUARANTINE``/``SCRAP``, DEC-24/ADR-0042), a
non-stocked line never does. Stock receipt and credit note are separate
commands; the return is complete only when both are recorded (R2R-20),
which ``SalesReturnService`` derives into ``status``.

``WriteOffAllocation`` reconciles a fixed two-line write-off journal
(Dr WRITE_OFF expense / Cr AR control, R2R-82) to one invoice; reason code
and text are NOT NULL by check constraint.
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

if TYPE_CHECKING:
    from app.domains.finance.payments.models import PaymentAllocation

INVOICE_TYPES = ("INVOICE", "CREDIT_NOTE")
_invoice_type_sql = ", ".join(f"'{value}'" for value in INVOICE_TYPES)

SALES_INVOICE_STATUSES = ("ISSUED", "PARTIALLY_PAID", "PAID", "WRITTEN_OFF", "VOID")
_status_sql = ", ".join(f"'{value}'" for value in SALES_INVOICE_STATUSES)

RETURN_STATUSES = ("OPEN", "RECEIVED", "CREDITED", "COMPLETE", "CANCELLED")
_return_status_sql = ", ".join(f"'{value}'" for value in RETURN_STATUSES)

DISPOSITIONS = ("RESTOCK", "QUARANTINE", "SCRAP")
_disposition_sql = ", ".join(f"'{value}'" for value in DISPOSITIONS)

WRITEOFF_STATUSES = ("ACTIVE", "REVERSED")
_writeoff_status_sql = ", ".join(f"'{value}'" for value in WRITEOFF_STATUSES)

STATUS_LABELS: dict[str, str] = {
    "ISSUED": "Issued",
    "PARTIALLY_PAID": "Partly Paid",
    "PAID": "Paid",
    "WRITTEN_OFF": "Written Off",
    "VOID": "Void",
}

RETURN_STATUS_LABELS: dict[str, str] = {
    "OPEN": "Open",
    "RECEIVED": "Received",
    "CREDITED": "Credited",
    "COMPLETE": "Complete",
    "CANCELLED": "Cancelled",
}


class SalesInvoice(Base, DocumentRateMixin, TimestampMixin):
    """One issued sales invoice or credit note against a sales order."""

    __tablename__ = "sales_invoice"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    # DocumentMixin columns replicated with a string status (the AR states
    # in R2R-13/16 read as words).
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

    invoice_type: Mapped[str] = mapped_column(String(20), nullable=False)
    sales_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order.id", ondelete="RESTRICT"),
        nullable=False,
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=False,
    )
    warehouse_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Customer snapshot frozen at issue (X-33), copied from the sales order.
    customer_code: Mapped[str | None] = mapped_column(String(30), nullable=True)
    customer_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    customer_address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    customer_address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    customer_city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    customer_county: Mapped[str | None] = mapped_column(String(100), nullable=True)
    customer_postcode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    customer_country_code: Mapped[str | None] = mapped_column(String(2), nullable=True)
    payment_term_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment_term.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # The shipment that caused this invoice (DEC-14): the first stock
    # line's shipment; every line keeps its own shipment-line link (X-27)
    # and presenters derive the full shipment set from the lines.
    shipment_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("shipment.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Credit notes link the invoice they credit (R2R-17).
    original_invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_invoice.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # AR control account resolved through 06A at issue and snapshotted
    # (GLD-05): aging and every later AR journal use this account.
    ar_control_account_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=False,
    )
    document_date: Mapped[date] = mapped_column(Date, nullable=False)
    accounting_date: Mapped[date] = mapped_column(Date, nullable=False)
    due_date: Mapped[date] = mapped_column(Date, nullable=False)
    # Opening-balance cutover marker (feature 21, R2R-62): the VAT return
    # excludes opening items; no write path sets it yet (feature 00 owns it).
    is_opening: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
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
    # Credit notes only (R2R-18/DEC-17): applied to the original invoice
    # first; the excess is held as unapplied customer credit.
    applied_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    unapplied_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # 32C D-C8: the credit note's applied/unapplied bases. The applied twin
    # stores the original invoice's booked base released (remainder-ruled);
    # the unapplied twin stores the note-rate base held as customer credit.
    applied_amount_base: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    unapplied_amount_base: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    party_credit_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("party_credit.id", ondelete="RESTRICT"),
        nullable=True,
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
    voided_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    void_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)

    lines: Mapped[list[SalesInvoiceLine]] = relationship(
        back_populates="sales_invoice",
        cascade="all, delete-orphan",
        order_by="SalesInvoiceLine.line_number",
    )
    charges: Mapped[list[SalesInvoiceCharge]] = relationship(
        back_populates="sales_invoice",
        cascade="all, delete-orphan",
        order_by="SalesInvoiceCharge.line_number",
    )
    # Receipt allocations written by the shared payment aggregate
    # (feature 12/17); the string target avoids a models import cycle.
    payment_allocations: Mapped[list[PaymentAllocation]] = relationship(
        "PaymentAllocation",
        back_populates="sales_invoice",
        order_by="PaymentAllocation.created_at",
    )

    __table_args__ = (
        UniqueConstraint(
            "document_type",
            "document_number",
            name="uq_sales_invoice_document_type_document_number",
        ),
        UniqueConstraint("party_credit_id", name="uq_sales_invoice_party_credit_id"),
        CheckConstraint(f"invoice_type IN ({_invoice_type_sql})", name="invoice_type_allowed"),
        CheckConstraint(f"status IN ({_status_sql})", name="status_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        *document_rate_checks(),
        CheckConstraint(
            "(invoice_type = 'CREDIT_NOTE' AND original_invoice_id IS NOT NULL) "
            "OR (invoice_type = 'INVOICE' AND original_invoice_id IS NULL)",
            name="original_consistent",
        ),
        CheckConstraint("accounting_date = document_date", name="dates_match"),
        CheckConstraint("due_date >= document_date", name="due_date_consistent"),
        CheckConstraint("line_net_total >= 0", name="line_net_total_non_negative"),
        CheckConstraint("line_vat_total >= 0", name="line_vat_total_non_negative"),
        CheckConstraint("charge_net_total >= 0", name="charge_net_total_non_negative"),
        CheckConstraint("charge_vat_total >= 0", name="charge_vat_total_non_negative"),
        CheckConstraint("grand_total >= 0", name="grand_total_non_negative"),
        CheckConstraint("applied_amount >= 0", name="applied_non_negative"),
        CheckConstraint("unapplied_amount >= 0", name="unapplied_non_negative"),
        CheckConstraint(
            "applied_amount + unapplied_amount <= grand_total", name="application_bounded"
        ),
        CheckConstraint(
            "(voided_by IS NULL AND voided_at IS NULL) "
            "OR (length(btrim(voided_by)) > 0 AND voided_at IS NOT NULL)",
            name="voided_consistent",
        ),
        CheckConstraint(
            "void_reason IS NULL OR length(btrim(void_reason)) BETWEEN 1 AND 500",
            name="void_reason_present",
        ),
        Index("ix_sales_invoice_sales_order_id", "sales_order_id"),
        Index("ix_sales_invoice_customer_id", "customer_id"),
        Index("ix_sales_invoice_warehouse_id", "warehouse_id"),
        Index("ix_sales_invoice_shipment_id", "shipment_id"),
        Index("ix_sales_invoice_original_invoice_id", "original_invoice_id"),
        Index("ix_sales_invoice_ar_control_account_id", "ar_control_account_id"),
        Index("ix_sales_invoice_status", "status"),
        Index("ix_sales_invoice_invoice_type", "invoice_type"),
        Index("ix_sales_invoice_document_date", "document_date"),
        Index("ix_sales_invoice_due_date", "due_date"),
        Index(
            "ix_sales_invoice_is_opening",
            "is_opening",
            postgresql_where=text("is_opening"),
        ),
        Index("ix_sales_invoice_journal_entry_id", "journal_entry_id"),
        Index("ix_sales_invoice_reversal_journal_entry_id", "reversal_journal_entry_id"),
        Index("ix_sales_invoice_party_credit_id", "party_credit_id"),
    )

    @property
    def status_label(self) -> str:
        """Human label for the invoice status."""
        return STATUS_LABELS.get(self.status, str(self.status))


class SalesInvoiceLine(Base, TimestampMixin):
    """One invoiced line linked to its SO line and (stock) shipment line."""

    __tablename__ = "sales_invoice_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    sales_invoice_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_invoice.id", ondelete="CASCADE"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    sales_order_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    # Credit-note lines reference the exact original invoice line (X-27).
    original_invoice_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_invoice_line.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Stock lines must name the dispatched shipment line they bill (X-27,
    # R2R-10); non-stock lines carry none (ADR-0010 exception).
    shipment_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("shipment_line.id", ondelete="RESTRICT"),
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
    stock_uom_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("uom.id", ondelete="RESTRICT"),
        nullable=False,
    )
    stock_uom_code: Mapped[str] = mapped_column(String(20), nullable=False)
    sales_uom_conversion: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=Decimal("1"), server_default=text("1")
    )
    quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    quantity_stock_uom: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(Money, nullable=False)
    discount_percent: Mapped[Decimal] = mapped_column(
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
    # Revenue account resolved through 06A at issue (snapshotted).
    revenue_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )

    sales_invoice: Mapped[SalesInvoice] = relationship(back_populates="lines")

    __table_args__ = (
        UniqueConstraint(
            "sales_invoice_id",
            "line_number",
            name="uq_sales_invoice_line_invoice_line_number",
        ),
        CheckConstraint("line_number > 0", name="line_number_positive"),
        CheckConstraint("quantity > 0", name="quantity_positive"),
        CheckConstraint("quantity_stock_uom > 0", name="quantity_stock_positive"),
        CheckConstraint("unit_price >= 0", name="unit_price_non_negative"),
        CheckConstraint(
            "discount_percent >= 0 AND discount_percent <= 100", name="discount_percent_range"
        ),
        CheckConstraint("sales_uom_conversion > 0", name="sales_uom_conversion_positive"),
        CheckConstraint("vat_rate_pct >= 0", name="vat_rate_non_negative"),
        CheckConstraint("net_amount >= 0", name="net_non_negative"),
        CheckConstraint("vat_amount >= 0", name="vat_non_negative"),
        CheckConstraint("gross_amount >= 0", name="gross_non_negative"),
        CheckConstraint(
            "(is_stock_line AND shipment_line_id IS NOT NULL) "
            "OR (NOT is_stock_line AND shipment_line_id IS NULL)",
            name="shipment_link_consistent",
        ),
        CheckConstraint("length(btrim(product_sku)) BETWEEN 1 AND 40", name="product_sku_present"),
        CheckConstraint(
            "length(btrim(product_description)) BETWEEN 1 AND 200",
            name="product_description_present",
        ),
        Index("ix_sales_invoice_line_sales_invoice_id", "sales_invoice_id"),
        Index("ix_sales_invoice_line_sales_order_line_id", "sales_order_line_id"),
        Index("ix_sales_invoice_line_original_invoice_line_id", "original_invoice_line_id"),
        Index("ix_sales_invoice_line_shipment_line_id", "shipment_line_id"),
        Index("ix_sales_invoice_line_product_id", "product_id"),
        Index("ix_sales_invoice_line_revenue_account_id", "revenue_account_id"),
    )


class SalesInvoiceCharge(Base, DocumentChargeMixin, TimestampMixin):
    """One copied order/shipment charge billed on this invoice (X-28)."""

    __tablename__ = "sales_invoice_charge"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    sales_invoice_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_invoice.id", ondelete="CASCADE"),
        nullable=False,
    )
    # Repointed from the mixin's per-table self-FK: links to the source
    # sales-order charge (X-27/X-28). Shipment-level copies also link the
    # exact ``shipment_charge`` row (like feature 11's receipt charges).
    source_charge_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "sales_order_charge.id",
            ondelete="RESTRICT",
            name="fk_sales_invoice_charge_src_charge_so",
        ),
        nullable=True,
    )
    source_shipment_charge_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "shipment_charge.id",
            ondelete="RESTRICT",
            name="fk_sales_invoice_charge_src_shipment_charge",
        ),
        nullable=True,
    )

    sales_invoice: Mapped[SalesInvoice] = relationship(back_populates="charges")

    __table_args__ = document_charge_table_args(
        "sales_invoice_charge",
        UniqueConstraint(
            "sales_invoice_id",
            "line_number",
            name="uq_sales_invoice_charge_invoice_line_number",
        ),
        CheckConstraint(
            "source_charge_id IS NOT NULL OR source_shipment_charge_id IS NOT NULL",
            name="source_link_present",
        ),
        Index("ix_sales_invoice_charge_sales_invoice_id", "sales_invoice_id"),
        Index("ix_sales_invoice_charge_source_shipment_charge_id", "source_shipment_charge_id"),
    )

    @property
    def source_sales_order_charge_id(self) -> uuid.UUID | None:
        """The source SO charge this invoice charge was copied from."""
        return self.source_charge_id


class SalesReturn(Base, DocumentRateMixin, TimestampMixin):
    """One RMA document against a sales order/invoice (O2C-33)."""

    __tablename__ = "sales_return"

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

    sales_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order.id", ondelete="RESTRICT"),
        nullable=False,
    )
    sales_invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_invoice.id", ondelete="RESTRICT"),
        nullable=True,
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=False,
    )
    warehouse_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # The customer's RMA/return reference (mandatory, O2C-33).
    rma_reference: Mapped[str] = mapped_column(String(100), nullable=False)
    reason_code: Mapped[str] = mapped_column(String(50), nullable=False)
    reason_text: Mapped[str | None] = mapped_column(String(500), nullable=True)
    stock_document_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document.id", ondelete="RESTRICT"),
        nullable=True,
    )
    stock_journal_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=True,
    )
    credit_note_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_invoice.id", ondelete="RESTRICT"),
        nullable=True,
    )
    received_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    received_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    credited_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    credited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    lines: Mapped[list[SalesReturnLine]] = relationship(
        back_populates="sales_return",
        cascade="all, delete-orphan",
        order_by="SalesReturnLine.line_number",
    )

    __table_args__ = (
        UniqueConstraint(
            "document_type",
            "document_number",
            name="uq_sales_return_document_type_document_number",
        ),
        CheckConstraint(f"status IN ({_return_status_sql})", name="status_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        *document_rate_checks(),
        CheckConstraint(
            "length(btrim(rma_reference)) BETWEEN 1 AND 100", name="rma_reference_present"
        ),
        CheckConstraint("length(btrim(reason_code)) BETWEEN 1 AND 50", name="reason_code_present"),
        CheckConstraint(
            "reason_text IS NULL OR length(btrim(reason_text)) BETWEEN 1 AND 500",
            name="reason_text_present",
        ),
        CheckConstraint(
            "(received_by IS NULL AND received_at IS NULL) "
            "OR (length(btrim(received_by)) > 0 AND received_at IS NOT NULL)",
            name="received_consistent",
        ),
        CheckConstraint(
            "(credited_by IS NULL AND credited_at IS NULL) "
            "OR (length(btrim(credited_by)) > 0 AND credited_at IS NOT NULL)",
            name="credited_consistent",
        ),
        Index("ix_sales_return_sales_order_id", "sales_order_id"),
        Index("ix_sales_return_sales_invoice_id", "sales_invoice_id"),
        Index("ix_sales_return_customer_id", "customer_id"),
        Index("ix_sales_return_status", "status"),
        Index("ix_sales_return_stock_document_id", "stock_document_id"),
        Index("ix_sales_return_stock_journal_entry_id", "stock_journal_entry_id"),
        Index("ix_sales_return_credit_note_id", "credit_note_id"),
    )

    @property
    def status_label(self) -> str:
        """Human label for the return status."""
        return RETURN_STATUS_LABELS.get(self.status, str(self.status))

    @property
    def requires_stock_receipt(self) -> bool:
        """Whether any stocked line must be physically received (R2R-20).

        RESTOCK and QUARANTINE lines receive stock; SCRAP lines do not
        restock and non-stocked lines never move stock, so a return of
        only those completes on its credit note alone.
        """
        return any(
            line.is_stocked and line.disposition in ("RESTOCK", "QUARANTINE") for line in self.lines
        )

    @property
    def is_complete(self) -> bool:
        """Both halves recorded (stock receipt where required + credit)."""
        if self.status == "CANCELLED":
            return False
        stock_done = not self.requires_stock_receipt or self.stock_document_id is not None
        return bool(stock_done and self.credit_note_id is not None)


class SalesReturnLine(Base, TimestampMixin):
    """One returned line with stocked/non-stocked disposition (DEC-24)."""

    __tablename__ = "sales_return_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    sales_return_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_return.id", ondelete="CASCADE"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    sales_order_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    sales_invoice_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_invoice_line.id", ondelete="RESTRICT"),
        nullable=True,
    )
    shipment_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("shipment_line.id", ondelete="RESTRICT"),
        nullable=True,
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_sku: Mapped[str] = mapped_column(String(40), nullable=False)
    product_type_code: Mapped[str] = mapped_column(String(20), nullable=False)
    is_stocked: Mapped[bool] = mapped_column(Boolean, nullable=False)
    disposition: Mapped[str | None] = mapped_column(String(20), nullable=True)
    quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    quantity_stock_uom: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    warehouse_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=True,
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
    # Mandatory when a traceable item is returned without its lot/serial
    # (O2C-36): the operator's reason, audited with the return.
    untraceable_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Original COGS unit cost the receipt valued stock at (R2R-49).
    unit_cost: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    stock_document_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document_line.id", ondelete="RESTRICT"),
        nullable=True,
    )
    credited_quantity: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )

    sales_return: Mapped[SalesReturn] = relationship(back_populates="lines")

    __table_args__ = (
        UniqueConstraint(
            "sales_return_id",
            "line_number",
            name="uq_sales_return_line_return_line_number",
        ),
        CheckConstraint("line_number > 0", name="line_number_positive"),
        CheckConstraint("quantity > 0", name="quantity_positive"),
        CheckConstraint("quantity_stock_uom > 0", name="quantity_stock_positive"),
        CheckConstraint(
            f"disposition IS NULL OR disposition IN ({_disposition_sql})",
            name="disposition_allowed",
        ),
        CheckConstraint(
            "(is_stocked AND disposition IS NOT NULL) OR (NOT is_stocked AND disposition IS NULL)",
            name="disposition_consistent",
        ),
        CheckConstraint("credited_quantity >= 0", name="credited_non_negative"),
        CheckConstraint("unit_cost IS NULL OR unit_cost >= 0", name="unit_cost_non_negative"),
        CheckConstraint(
            "lot_number IS NULL OR length(btrim(lot_number)) BETWEEN 1 AND 100",
            name="lot_number_present",
        ),
        CheckConstraint(
            "serial_number IS NULL OR length(btrim(serial_number)) BETWEEN 1 AND 100",
            name="serial_number_present",
        ),
        CheckConstraint(
            "untraceable_reason IS NULL OR length(btrim(untraceable_reason)) BETWEEN 1 AND 255",
            name="untraceable_reason_present",
        ),
        CheckConstraint("length(btrim(product_sku)) BETWEEN 1 AND 40", name="product_sku_present"),
        Index("ix_sales_return_line_sales_return_id", "sales_return_id"),
        Index("ix_sales_return_line_sales_order_line_id", "sales_order_line_id"),
        Index("ix_sales_return_line_sales_invoice_line_id", "sales_invoice_line_id"),
        Index("ix_sales_return_line_shipment_line_id", "shipment_line_id"),
        Index("ix_sales_return_line_product_id", "product_id"),
        Index("ix_sales_return_line_location_id", "location_id"),
        Index("ix_sales_return_line_lot_id", "lot_id"),
        Index("ix_sales_return_line_stock_document_line_id", "stock_document_line_id"),
    )


class WriteOffAllocation(Base, TimestampMixin):
    """One write-off journal reconciled to one sales invoice (R2R-82)."""

    __tablename__ = "write_off_allocation"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    journal_entry_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=False,
    )
    reversal_journal_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=True,
    )
    sales_invoice_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_invoice.id", ondelete="RESTRICT"),
        nullable=False,
    )
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    # 32C D-C10: booked base released from the invoice by this write-off.
    amount_base: Mapped[Decimal] = mapped_column(Money, nullable=False)
    reason_code: Mapped[str] = mapped_column(String(50), nullable=False)
    reason_text: Mapped[str] = mapped_column(String(500), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    # Accounts resolved at posting: company WRITE_OFF role + the invoice's
    # snapshotted AR control (R2R-82).
    write_off_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )
    ar_control_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reversed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    reversed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reversal_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    __table_args__ = (
        CheckConstraint(f"status IN ({_writeoff_status_sql})", name="status_allowed"),
        CheckConstraint("amount > 0", name="amount_positive"),
        CheckConstraint("length(btrim(reason_code)) BETWEEN 1 AND 50", name="reason_code_present"),
        CheckConstraint("length(btrim(reason_text)) BETWEEN 1 AND 500", name="reason_text_present"),
        CheckConstraint(
            "(reversed_by IS NULL AND reversed_at IS NULL) "
            "OR (length(btrim(reversed_by)) > 0 AND reversed_at IS NOT NULL)",
            name="reversed_consistent",
        ),
        CheckConstraint(
            "reversal_reason IS NULL OR length(btrim(reversal_reason)) BETWEEN 1 AND 500",
            name="reversal_reason_present",
        ),
        Index("ix_write_off_allocation_journal_entry_id", "journal_entry_id"),
        Index("ix_write_off_allocation_reversal_journal_entry_id", "reversal_journal_entry_id"),
        Index("ix_write_off_allocation_sales_invoice_id", "sales_invoice_id"),
        Index("ix_write_off_allocation_status", "status"),
    )


__all__ = [
    "DISPOSITIONS",
    "INVOICE_TYPES",
    "RETURN_STATUSES",
    "RETURN_STATUS_LABELS",
    "SALES_INVOICE_STATUSES",
    "STATUS_LABELS",
    "WRITEOFF_STATUSES",
    "SalesInvoice",
    "SalesInvoiceCharge",
    "SalesInvoiceLine",
    "SalesReturn",
    "SalesReturnLine",
    "WriteOffAllocation",
]
