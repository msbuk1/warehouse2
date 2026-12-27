"""Goods receipt tables (P2P-09..16, X-27, X-28; feature 10).

A ``GoodsReceipt`` is created only by ``GoodsReceiptService.post`` together
with its Stock IN document (through ``StockPostingService``), its GRNI
journal (feature 06 through 06A determination) and the PO received-quantity
rollup (through ``PurchaseOrderService.record_receipt_progress``) in one
transaction (P2P-10). Posted rows are immutable: there is no edit or delete
path; correction is ``GoodsReceiptService.reverse`` (P2P-15).

Every ``GoodsReceiptLine`` references its purchase order line (X-27) and
snapshots the ordered/received quantities and the recorded unit cost at
posting (P2P-07, P2P-16). Because a receipt line must name a PO line, this
API does not accept unmatched ("unexpected item") lines as receipt lines: a
wrong item delivered against a PO line is recorded as a wrong-item
``ReceivingDiscrepancy`` on that line instead (P2P-11/P2P-14).

``GoodsReceiptCharge`` uses the shared ``DocumentChargeMixin`` snapshot, but
its ``source_charge_id`` is repointed at ``purchase_order_charge.id`` (the
mixin's per-table self-FK would point at this table) so each recalculated
receipt charge links to the source PO charge it was recalculated from
(X-28). Receipt charges are stored, never posted at receipt, and never
change WAC; the purchase invoice posts them to expense.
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
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.charges.models import DocumentChargeMixin, document_charge_table_args
from app.domains.platform.models import DocumentMixin, document_table_args
from app.domains.platform.money import ZERO, Money
from app.domains.platform.quantity import Quantity
from app.models.base import Base, TimestampMixin

GOODS_RECEIPT_STATUSES = (30, 99)
_status_sql = ", ".join(str(value) for value in GOODS_RECEIPT_STATUSES)

STATUS_POSTED = 30
STATUS_REVERSED = 99

STATUS_LABELS: dict[int, str] = {
    STATUS_POSTED: "Posted",
    STATUS_REVERSED: "Reversed",
}

DISCREPANCY_TYPES = ("QUANTITY", "PRICE", "CONDITION", "WRONG_ITEM")
_discrepancy_type_sql = ", ".join(f"'{value}'" for value in DISCREPANCY_TYPES)
DISCREPANCY_STATUSES = ("OPEN",)
_discrepancy_status_sql = ", ".join(f"'{value}'" for value in DISCREPANCY_STATUSES)


class GoodsReceipt(Base, DocumentMixin, TimestampMixin):
    """One posted goods receipt against a confirmed purchase order (P2P-09)."""

    __tablename__ = "goods_receipt"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    purchase_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_order.id", ondelete="RESTRICT"),
        nullable=False,
    )
    supplier_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=True,
    )
    warehouse_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=True,
    )
    receipt_date: Mapped[date] = mapped_column(Date, nullable=False)
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # The Stock IN document this receipt posted (null when every line is a
    # service/charge line, which never moves stock).
    stock_document_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # The first GRNI journal (Dr Inventory / Cr GRNI, R2R-25); further
    # journals for other resolved inventory accounts are found by source.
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
    # Sum of every line quantity received under this receipt.
    total_quantity: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )
    # Sum of the rounded stock-line nets: the GRNI journal amount (R2R-25).
    # Service/charge lines contribute nothing (no GRNI, no stock).
    receipt_net_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # Base-currency twin (32B D-B6): the receipt accrues at the receipt-date
    # rate, so this is rule B territory — converted at that same rate.
    receipt_net_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)

    lines: Mapped[list[GoodsReceiptLine]] = relationship(
        back_populates="goods_receipt",
        cascade="all, delete-orphan",
        order_by="GoodsReceiptLine.line_number",
    )
    charges: Mapped[list[GoodsReceiptCharge]] = relationship(
        back_populates="goods_receipt",
        cascade="all, delete-orphan",
        order_by="GoodsReceiptCharge.line_number",
    )
    discrepancies: Mapped[list[ReceivingDiscrepancy]] = relationship(
        back_populates="goods_receipt",
        cascade="all, delete-orphan",
        order_by="ReceivingDiscrepancy.created_at",
    )

    __table_args__ = document_table_args(
        CheckConstraint(f"status IN ({_status_sql})", name="status_allowed"),
        CheckConstraint(
            "reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 100",
            name="reference_present",
        ),
        CheckConstraint("total_quantity >= 0", name="total_quantity_non_negative"),
        CheckConstraint("receipt_net_total >= 0", name="receipt_net_total_non_negative"),
        CheckConstraint(
            "(reversed_by IS NULL AND reversed_at IS NULL) "
            "OR (length(btrim(reversed_by)) > 0 AND reversed_at IS NOT NULL)",
            name="reversed_consistent",
        ),
        Index("ix_goods_receipt_purchase_order_id", "purchase_order_id"),
        Index("ix_goods_receipt_supplier_id", "supplier_id"),
        Index("ix_goods_receipt_warehouse_id", "warehouse_id"),
        Index("ix_goods_receipt_status", "status"),
        Index("ix_goods_receipt_receipt_date", "receipt_date"),
        Index("ix_goods_receipt_stock_document_id", "stock_document_id"),
        Index("ix_goods_receipt_journal_entry_id", "journal_entry_id"),
        Index("ix_goods_receipt_reversal_stock_document_id", "reversal_stock_document_id"),
        Index("ix_goods_receipt_reversal_journal_entry_id", "reversal_journal_entry_id"),
        table_name="goods_receipt",
    )

    @property
    def status_label(self) -> str:
        """Human label for the receipt status code."""
        return STATUS_LABELS.get(self.status, str(self.status))


class GoodsReceiptLine(Base, TimestampMixin):
    """One received line, linked immutably to its PO line (X-27, P2P-16)."""

    __tablename__ = "goods_receipt_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    goods_receipt_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("goods_receipt.id", ondelete="CASCADE"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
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
    # Recorded receipt cost: the PO line snapshot unless the receipt line
    # recorded a different cost (which raises a price discrepancy, P2P-16).
    unit_cost: Mapped[Decimal] = mapped_column(Money, nullable=False)
    line_net_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    ordered_quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    quantity_received_before: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )
    quantity_received_after: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    is_stock_line: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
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
    expiry_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    serial_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    stock_document_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document_line.id", ondelete="RESTRICT"),
        nullable=True,
    )

    goods_receipt: Mapped[GoodsReceipt] = relationship(back_populates="lines")

    __table_args__ = (
        UniqueConstraint(
            "goods_receipt_id", "line_number", name="uq_goods_receipt_line_grn_line_number"
        ),
        CheckConstraint("line_number > 0", name="line_number_positive"),
        CheckConstraint("quantity > 0", name="quantity_positive"),
        CheckConstraint("unit_cost >= 0", name="unit_cost_non_negative"),
        CheckConstraint("line_net_amount >= 0", name="line_net_amount_non_negative"),
        CheckConstraint("ordered_quantity >= 0", name="ordered_quantity_non_negative"),
        CheckConstraint(
            "quantity_received_before >= 0", name="quantity_received_before_non_negative"
        ),
        CheckConstraint(
            "quantity_received_after >= 0", name="quantity_received_after_non_negative"
        ),
        CheckConstraint("length(btrim(product_sku)) BETWEEN 1 AND 40", name="product_sku_present"),
        CheckConstraint(
            "length(btrim(product_description)) BETWEEN 1 AND 200",
            name="product_description_present",
        ),
        CheckConstraint(
            "lot_number IS NULL OR length(btrim(lot_number)) BETWEEN 1 AND 100",
            name="lot_number_present",
        ),
        CheckConstraint(
            "serial_number IS NULL OR length(btrim(serial_number)) BETWEEN 1 AND 100",
            name="serial_number_present",
        ),
        CheckConstraint(
            "(is_stock_line AND location_id IS NOT NULL) "
            "OR (NOT is_stock_line AND location_id IS NULL)",
            name="stock_line_location_consistent",
        ),
        Index("ix_goods_receipt_line_goods_receipt_id", "goods_receipt_id"),
        Index("ix_goods_receipt_line_purchase_order_line_id", "purchase_order_line_id"),
        Index("ix_goods_receipt_line_product_id", "product_id"),
        Index("ix_goods_receipt_line_location_id", "location_id"),
        Index("ix_goods_receipt_line_lot_id", "lot_id"),
        Index("ix_goods_receipt_line_stock_document_line_id", "stock_document_line_id"),
    )


class GoodsReceiptCharge(Base, DocumentChargeMixin, TimestampMixin):
    """One receipt-level charge recalculated on the received stock lines (X-28)."""

    __tablename__ = "goods_receipt_charge"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    goods_receipt_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("goods_receipt.id", ondelete="CASCADE"),
        nullable=False,
    )
    # Repointed from the mixin's per-table self-FK: this column links to the
    # source purchase-order charge row (X-27/X-28).
    source_charge_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "purchase_order_charge.id",
            ondelete="RESTRICT",
            name="fk_goods_receipt_charge_source_charge_id_purchase_order_charge",
        ),
        nullable=True,
    )

    goods_receipt: Mapped[GoodsReceipt] = relationship(back_populates="charges")

    __table_args__ = document_charge_table_args(
        "goods_receipt_charge",
        UniqueConstraint(
            "goods_receipt_id", "line_number", name="uq_goods_receipt_charge_grn_line_number"
        ),
        Index("ix_goods_receipt_charge_goods_receipt_id", "goods_receipt_id"),
        Index(
            "uq_goods_receipt_charge_source",
            "goods_receipt_id",
            "source_charge_id",
            unique=True,
            postgresql_where=text("source_charge_id IS NOT NULL"),
        ),
    )

    @property
    def source_purchase_order_charge_id(self) -> uuid.UUID | None:
        """The source PO charge this receipt charge was recalculated from."""
        return self.source_charge_id


class ReceivingDiscrepancy(Base, TimestampMixin):
    """An informational receiving discrepancy; it never blocks posting (P2P-14)."""

    __tablename__ = "receiving_discrepancy"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    goods_receipt_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("goods_receipt.id", ondelete="CASCADE"),
        nullable=False,
    )
    goods_receipt_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("goods_receipt_line.id", ondelete="CASCADE"),
        nullable=True,
    )
    purchase_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_order.id", ondelete="RESTRICT"),
        nullable=False,
    )
    purchase_order_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_order_line.id", ondelete="RESTRICT"),
        nullable=True,
    )
    product_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=True,
    )
    discrepancy_type: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="OPEN", server_default=text("'OPEN'")
    )
    ordered_quantity: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    received_quantity: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    quantity_variance: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    expected_unit_cost: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    recorded_unit_cost: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    notes: Mapped[str] = mapped_column(Text, nullable=False)
    evidence_reference: Mapped[str | None] = mapped_column(String(255), nullable=True)
    recorded_by: Mapped[str] = mapped_column(String(100), nullable=False)
    recorded_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )

    goods_receipt: Mapped[GoodsReceipt] = relationship(back_populates="discrepancies")

    __table_args__ = (
        CheckConstraint(
            f"discrepancy_type IN ({_discrepancy_type_sql})", name="discrepancy_type_allowed"
        ),
        CheckConstraint(f"status IN ({_discrepancy_status_sql})", name="status_allowed"),
        CheckConstraint("length(btrim(notes)) BETWEEN 1 AND 1000", name="notes_present"),
        CheckConstraint(
            "evidence_reference IS NULL OR length(btrim(evidence_reference)) BETWEEN 1 AND 255",
            name="evidence_reference_present",
        ),
        CheckConstraint("length(btrim(recorded_by)) > 0", name="recorded_by_present"),
        CheckConstraint(
            "expected_unit_cost IS NULL OR expected_unit_cost >= 0",
            name="expected_unit_cost_non_negative",
        ),
        CheckConstraint(
            "recorded_unit_cost IS NULL OR recorded_unit_cost >= 0",
            name="recorded_unit_cost_non_negative",
        ),
        Index("ix_receiving_discrepancy_goods_receipt_id", "goods_receipt_id"),
        Index("ix_receiving_discrepancy_goods_receipt_line_id", "goods_receipt_line_id"),
        Index("ix_receiving_discrepancy_purchase_order_id", "purchase_order_id"),
        Index("ix_receiving_discrepancy_purchase_order_line_id", "purchase_order_line_id"),
        Index("ix_receiving_discrepancy_product_id", "product_id"),
        Index("ix_receiving_discrepancy_type", "discrepancy_type"),
        Index("ix_receiving_discrepancy_status", "status"),
        Index("ix_receiving_discrepancy_created_at", "created_at"),
    )


__all__ = [
    "DISCREPANCY_STATUSES",
    "DISCREPANCY_TYPES",
    "GOODS_RECEIPT_STATUSES",
    "STATUS_LABELS",
    "STATUS_POSTED",
    "STATUS_REVERSED",
    "GoodsReceipt",
    "GoodsReceiptCharge",
    "GoodsReceiptLine",
    "ReceivingDiscrepancy",
]
