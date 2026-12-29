"""Purchase order tables (P2P-02..08, X-25, X-28, P2I-14; feature 09).

``PurchaseOrder`` uses the shared ``DocumentMixin`` (unique
``(document_type, document_number)``, integer status, version/ETag, GBP
currency, login-string audit fields) with the shared order statuses
``10 Planned, 20 Entered, 30 Confirmed, 40 Partially Received, 50 Received,
90 Closed, 99 Cancelled`` — there is no 25. A 10 Planned order may be
incomplete (nullable supplier/warehouse, zero lines) as editable
work-in-progress; ``enter`` applies full validation. ``20`` and ``30`` are
editable (a confirmed order stays at 30 and its on-order quantities adjust);
from 40 onward the order is locked.

Lines snapshot the product, UoM, type, weight/volume, VAT code/rate and the
rounded money amounts at entry (P2P-07, X-06); receipts compare against the
snapshot, never the live master. `quantity_received` is maintained by
feature 10 through this service and `quantity_closed` by close-short here.
The three nullable ``source_*`` columns reserve the typed lineage link
feature 19 will stamp when a planned PO is released onto a PO line (X-27).

Charges use ``DocumentChargeMixin`` with one row per charge definition per
order (partial unique index where the definition id is not null).

``product_warehouse.on_order_qty`` (added by the same migration) is
maintained transactionally by ``PurchaseOrderService`` only (P2I-14).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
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
from app.domains.finance.dimensions.models import DimensionedLineMixin
from app.domains.partners.models import IncotermMixin, incoterm_table_args
from app.domains.platform.models import DocumentMixin, document_table_args
from app.domains.platform.money import ZERO, Money
from app.domains.platform.quantity import Measurement, Quantity
from app.domains.warehouse.models import GOODS_IN_INSTRUCTIONS_MAX_LENGTH
from app.models.base import Base, TimestampMixin

PURCHASE_ORDER_STATUSES = (10, 20, 30, 40, 50, 90, 99)
_status_sql = ", ".join(str(value) for value in PURCHASE_ORDER_STATUSES)
# Product types that never move stock, so they never touch on-order or a
# weight/volume charge basis (X-28, P2I-35).
NON_STOCK_PRODUCT_TYPE_CODES = frozenset({"SERVICE", "CHARGE"})

STATUS_LABELS: dict[int, str] = {
    10: "Planned",
    20: "Entered",
    30: "Confirmed",
    40: "Partially Received",
    50: "Received",
    90: "Closed",
    99: "Cancelled",
}

# Where a line's price came from (SIT-04). NULL means it was not recorded.
PRICE_TYPED = "TYPED"
PRICE_SUPPLIER_ITEM = "SUPPLIER_ITEM"
PRICE_LAST_PURCHASE = "LAST_PURCHASE"
PRICE_SOURCE_CHECK = "price_source IN ('TYPED', 'SUPPLIER_ITEM', 'LAST_PURCHASE')"


class PurchaseOrder(Base, DocumentMixin, TimestampMixin, IncotermMixin):
    """One purchase order header with frozen supplier/warehouse snapshots."""

    __tablename__ = "purchase_order"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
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
    order_date: Mapped[date] = mapped_column(Date, nullable=False)
    payment_term_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment_term.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Supplier snapshot, refreshed only when the supplier changes (P2P-07).
    supplier_code: Mapped[str | None] = mapped_column(String(30), nullable=True)
    supplier_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    supplier_address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    supplier_address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    supplier_city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    supplier_county: Mapped[str | None] = mapped_column(String(100), nullable=True)
    supplier_postcode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    supplier_country_code: Mapped[str | None] = mapped_column(String(2), nullable=True)
    # Warehouse snapshot, refreshed only when the warehouse changes.
    warehouse_code: Mapped[str | None] = mapped_column(String(30), nullable=True)
    warehouse_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    goods_in_instructions: Mapped[str | None] = mapped_column(
        String(GOODS_IN_INSTRUCTIONS_MAX_LENGTH), nullable=True
    )
    # Server-recomputed totals: sums of the rounded line/charge amounts.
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
    # without a default the NOT NULL columns reject that INSERT (it also lets
    # a fixture build a zero-total PO directly, which is what the reporting
    # and planning tests do).
    line_net_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    line_vat_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    charge_net_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    charge_vat_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    grand_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    # Typed link back to the source planned PO (feature 19, chunk B stamps
    # it at release); UNIQUE so a planned PO releases onto at most one PO.
    planned_po_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("planned_purchase_order.id", ondelete="RESTRICT"),
        nullable=True,
    )
    confirmed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    confirmed_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancel_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    closed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    lines: Mapped[list[PurchaseOrderLine]] = relationship(
        back_populates="purchase_order",
        cascade="all, delete-orphan",
        order_by="PurchaseOrderLine.line_number",
    )
    charges: Mapped[list[PurchaseOrderCharge]] = relationship(
        back_populates="purchase_order",
        cascade="all, delete-orphan",
        order_by="PurchaseOrderCharge.line_number",
    )

    __table_args__ = document_table_args(
        UniqueConstraint("planned_po_id", name="uq_purchase_order_planned_po_id"),
        CheckConstraint(f"status IN ({_status_sql})", name="status_allowed"),
        CheckConstraint(
            "reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 100",
            name="reference_present",
        ),
        CheckConstraint(
            "supplier_code IS NULL OR length(btrim(supplier_code)) BETWEEN 1 AND 30",
            name="supplier_code_present",
        ),
        CheckConstraint(
            "supplier_name IS NULL OR length(btrim(supplier_name)) BETWEEN 1 AND 200",
            name="supplier_name_present",
        ),
        CheckConstraint(
            "warehouse_code IS NULL OR length(btrim(warehouse_code)) BETWEEN 1 AND 30",
            name="warehouse_code_present",
        ),
        CheckConstraint(
            "warehouse_name IS NULL OR length(btrim(warehouse_name)) BETWEEN 1 AND 100",
            name="warehouse_name_present",
        ),
        CheckConstraint(
            "goods_in_instructions IS NULL OR length(btrim(goods_in_instructions)) >= 1",
            name="goods_in_instructions_present",
        ),
        *incoterm_table_args("purchase_order"),
        CheckConstraint("line_net_total >= 0", name="line_net_total_non_negative"),
        CheckConstraint("line_vat_total >= 0", name="line_vat_total_non_negative"),
        CheckConstraint("charge_net_total >= 0", name="charge_net_total_non_negative"),
        CheckConstraint("charge_vat_total >= 0", name="charge_vat_total_non_negative"),
        CheckConstraint("grand_total >= 0", name="grand_total_non_negative"),
        CheckConstraint(
            "(confirmed_by IS NULL AND confirmed_at IS NULL) "
            "OR (length(btrim(confirmed_by)) > 0 AND confirmed_at IS NOT NULL)",
            name="confirmed_consistent",
        ),
        CheckConstraint(
            "(cancelled_by IS NULL AND cancelled_at IS NULL AND cancel_reason IS NULL) "
            "OR (length(btrim(cancelled_by)) > 0 AND cancelled_at IS NOT NULL "
            "AND length(btrim(cancel_reason)) BETWEEN 1 AND 500)",
            name="cancel_consistent",
        ),
        CheckConstraint(
            "(closed_by IS NULL AND closed_at IS NULL) "
            "OR (length(btrim(closed_by)) > 0 AND closed_at IS NOT NULL)",
            name="closed_consistent",
        ),
        Index("ix_purchase_order_supplier_id", "supplier_id"),
        Index("ix_purchase_order_warehouse_id", "warehouse_id"),
        Index("ix_purchase_order_status", "status"),
        Index("ix_purchase_order_order_date", "order_date"),
        Index("ix_purchase_order_payment_term_id", "payment_term_id"),
        Index("ix_purchase_order_created_by_user_id", "created_by_user_id"),
        Index("ix_purchase_order_confirmed_by_user_id", "confirmed_by_user_id"),
        Index("ix_purchase_order_planned_po_id", "planned_po_id"),
        table_name="purchase_order",
    )

    @property
    def status_label(self) -> str:
        """Human label for the shared order status code (X-25)."""
        return STATUS_LABELS.get(self.status, str(self.status))


class PurchaseOrderLine(Base, DimensionedLineMixin, TimestampMixin, IncotermMixin):
    """One purchase order line with entry-time product/VAT/money snapshots."""

    __tablename__ = "purchase_order_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    purchase_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_order.id", ondelete="CASCADE"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_sku: Mapped[str] = mapped_column(String(40), nullable=False)
    product_description: Mapped[str] = mapped_column(String(200), nullable=False)
    product_type_code: Mapped[str] = mapped_column(String(20), nullable=False)
    # What the supplier item said when the line was saved (SIT-05). The delivery
    # terms are held only when they differ from the order's.
    supplier_part_number: Mapped[str | None] = mapped_column(String(50), nullable=True)
    uom_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("uom.id", ondelete="RESTRICT"),
        nullable=False,
    )
    uom_code: Mapped[str] = mapped_column(String(20), nullable=False)
    gross_weight_kg: Mapped[Decimal] = mapped_column(
        Measurement, nullable=False, default=ZERO, server_default=text("0")
    )
    unit_volume_m3: Mapped[Decimal] = mapped_column(
        Measurement, nullable=False, default=ZERO, server_default=text("0")
    )
    quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    unit_cost: Mapped[Decimal] = mapped_column(Money, nullable=False)
    price_source: Mapped[str | None] = mapped_column(String(20), nullable=True)
    discount_percent: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    expected_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    vat_code_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("vat_code.id", ondelete="RESTRICT"),
        nullable=True,
    )
    vat_rate_pct: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    net_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    vat_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    gross_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    quantity_received: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )
    quantity_closed: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )
    # Cumulative quantity invoiced against this line (feature 11, P2P-17),
    # maintained only by ``PurchaseOrderService.record_invoice_progress``.
    quantity_invoiced: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )
    closed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    close_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # Typed lineage to the source line (X-27); stamped by feature 19 release.
    source_document_type: Mapped[str | None] = mapped_column(String(40), nullable=True)
    source_document_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    source_line_id: Mapped[str | None] = mapped_column(String(64), nullable=True)

    purchase_order: Mapped[PurchaseOrder] = relationship(back_populates="lines")

    __table_args__ = (
        UniqueConstraint(
            "purchase_order_id", "line_number", name="uq_purchase_order_line_po_line_number"
        ),
        CheckConstraint("line_number > 0", name="line_number_positive"),
        CheckConstraint("quantity > 0", name="quantity_positive"),
        CheckConstraint("unit_cost >= 0", name="unit_cost_non_negative"),
        CheckConstraint(PRICE_SOURCE_CHECK, name="price_source_allowed"),
        CheckConstraint(
            "supplier_part_number IS NULL OR length(btrim(supplier_part_number)) > 0",
            name="supplier_part_number_present",
        ),
        *incoterm_table_args("purchase_order_line"),
        CheckConstraint(
            "discount_percent >= 0 AND discount_percent <= 100", name="discount_percent_range"
        ),
        CheckConstraint("gross_weight_kg >= 0", name="gross_weight_non_negative"),
        CheckConstraint("unit_volume_m3 >= 0", name="unit_volume_non_negative"),
        CheckConstraint("vat_rate_pct IS NULL OR vat_rate_pct >= 0", name="vat_rate_non_negative"),
        CheckConstraint("quantity_received >= 0", name="quantity_received_non_negative"),
        CheckConstraint("quantity_closed >= 0", name="quantity_closed_non_negative"),
        CheckConstraint("quantity_invoiced >= 0", name="quantity_invoiced_non_negative"),
        CheckConstraint(
            "(closed_by IS NULL AND closed_at IS NULL AND close_reason IS NULL) "
            "OR (length(btrim(closed_by)) > 0 AND closed_at IS NOT NULL "
            "AND length(btrim(close_reason)) BETWEEN 1 AND 500)",
            name="close_consistent",
        ),
        Index("ix_purchase_order_line_purchase_order_id", "purchase_order_id"),
        Index("ix_purchase_order_line_product_id", "product_id"),
        Index("ix_purchase_order_line_uom_id", "uom_id"),
        Index("ix_purchase_order_line_vat_code_id", "vat_code_id"),
        Index("ix_purchase_order_line_expected_date", "expected_date"),
    )

    @property
    def is_stock_line(self) -> bool:
        """Whether this line moves stock (service/charge types never do)."""
        return self.product_type_code.upper() not in NON_STOCK_PRODUCT_TYPE_CODES

    @property
    def open_quantity(self) -> Decimal:
        """Ordered quantity not yet received or closed short.

        Floored at zero: an over-receipt (received beyond ordered) must
        never report negative open quantity.
        """
        return max(self.quantity - self.quantity_received - self.quantity_closed, ZERO)

    @property
    def is_closed_short(self) -> bool:
        """Whether close-short has frozen this line."""
        return self.quantity_closed > 0


class PurchaseOrderCharge(Base, DocumentChargeMixin, TimestampMixin):
    """One snapshotted header charge on a purchase order (X-28)."""

    __tablename__ = "purchase_order_charge"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    purchase_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_order.id", ondelete="CASCADE"),
        nullable=False,
    )

    purchase_order: Mapped[PurchaseOrder] = relationship(back_populates="charges")

    __table_args__ = document_charge_table_args(
        "purchase_order_charge",
        UniqueConstraint(
            "purchase_order_id", "line_number", name="uq_purchase_order_charge_po_line_number"
        ),
        Index(
            "ix_purchase_order_charge_purchase_order_id",
            "purchase_order_id",
        ),
        # At most one row per charge definition per order (partial: manual
        # rows without a definition are not expected, but stay unconstrained).
        Index(
            "uq_purchase_order_charge_definition",
            "purchase_order_id",
            "charge_definition_id",
            unique=True,
            postgresql_where=text("charge_definition_id IS NOT NULL"),
        ),
    )


__all__ = [
    "NON_STOCK_PRODUCT_TYPE_CODES",
    "PURCHASE_ORDER_STATUSES",
    "STATUS_LABELS",
    "PurchaseOrder",
    "PurchaseOrderCharge",
    "PurchaseOrderLine",
]
