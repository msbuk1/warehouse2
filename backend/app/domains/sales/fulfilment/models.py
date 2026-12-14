"""Allocation and shipment tables (O2C-18..28, O2C-32, X-27, X-28; feature 16).

``SalesOrderAllocation`` is a reservation row: it references the stock-engine
balance through the reserve/release primitive and never writes a ``StockLog``
row itself (O2C-18). Its ``quantity`` is always in stock-UoM units (the sales
quantity converted through the SO line's snapshotted O2C-38 conversion);
``lot_id`` is set for lot-tracked allocations, serial-tracked allocations pin
the serial's lot row and snapshot ``serial_number`` beside it.

``Shipment`` carries its own string status (``PACKED``/``DISPATCHED``) rather
than the shared integer order codes, plus a unique number from
``DocumentNumberService`` (X-09), carrier/tracking/dispatch details and the
delivery-address snapshot defaulted from the sales order (X-33 at entry).
``is_invoiceable`` is derived - a packed shipment is never invoiceable
(O2C-27). One shipment covers one warehouse (O2C-25): an order fanning out to
several warehouses produces one shipment (and one Stock OUT) per warehouse.

``ShipmentLine`` references its source ``SalesOrderLine`` and
``SalesOrderAllocation`` immutably (X-27); the allocation unique constraint
stops one reservation appearing on two shipments. Quantities are stock UoM.

``ShipmentCharge`` uses the shared ``DocumentChargeMixin`` snapshot with its
``source_charge_id`` repointed at ``sales_order_charge.id`` (the GoodsReceipt
precedent, feature 10) so each recalculated shipment charge links to the
source SO charge (X-28). Shipment charges post no GL at shipment.

``ShipmentPackage`` records packed weight/dimensions; package weights feed
the shipment-charge recalculation at dispatch where captured.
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
from app.domains.platform.money import ZERO, Money
from app.domains.platform.quantity import Measurement, Quantity
from app.models.base import Base, TimestampMixin

ALLOCATION_STATES = ("ACTIVE", "RELEASED", "FULFILLED")
_state_sql = ", ".join(f"'{value}'" for value in ALLOCATION_STATES)

SHIPMENT_STATUSES = ("PACKED", "DISPATCHED")
_shipment_status_sql = ", ".join(f"'{value}'" for value in SHIPMENT_STATUSES)
STATUS_PACKED = "PACKED"
STATUS_DISPATCHED = "DISPATCHED"


class SalesOrderAllocation(Base, TimestampMixin):
    """One reserved chunk of stock against a sales order line (O2C-18..22)."""

    __tablename__ = "sales_order_allocation"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    sales_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order.id", ondelete="RESTRICT"),
        nullable=False,
    )
    sales_order_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    warehouse_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=False,
    )
    location_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("location.id", ondelete="RESTRICT"),
        nullable=False,
    )
    lot_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("inventory_lot.id", ondelete="RESTRICT"),
        nullable=True,
    )
    lot_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    serial_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    state: Mapped[str] = mapped_column(
        String(20), nullable=False, default="ACTIVE", server_default=text("'ACTIVE'")
    )
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    released_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    released_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    fulfilled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    fulfilled_by: Mapped[str | None] = mapped_column(String(100), nullable=True)

    __table_args__ = (
        CheckConstraint(f"state IN ({_state_sql})", name="state_allowed"),
        CheckConstraint("quantity > 0", name="quantity_positive"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint(
            "lot_number IS NULL OR length(btrim(lot_number)) BETWEEN 1 AND 100",
            name="lot_number_present",
        ),
        CheckConstraint(
            "serial_number IS NULL OR length(btrim(serial_number)) BETWEEN 1 AND 100",
            name="serial_number_present",
        ),
        CheckConstraint(
            "(state != 'RELEASED') OR (released_at IS NOT NULL AND length(btrim(released_by)) > 0)",
            name="released_consistent",
        ),
        CheckConstraint(
            "(state != 'FULFILLED') OR (fulfilled_at IS NOT NULL "
            "AND length(btrim(fulfilled_by)) > 0)",
            name="fulfilled_consistent",
        ),
        Index("ix_sales_order_allocation_sales_order_id", "sales_order_id"),
        Index("ix_sales_order_allocation_sales_order_line_id", "sales_order_line_id"),
        Index("ix_sales_order_allocation_product_id", "product_id"),
        Index("ix_sales_order_allocation_warehouse_id", "warehouse_id"),
        Index("ix_sales_order_allocation_location_id", "location_id"),
        Index("ix_sales_order_allocation_lot_id", "lot_id"),
        Index("ix_sales_order_allocation_state", "state"),
        Index(
            "ix_sales_order_allocation_line_state",
            "sales_order_line_id",
            "state",
        ),
        Index(
            "ix_sales_order_allocation_product_warehouse_state",
            "product_id",
            "warehouse_id",
            "state",
        ),
        Index("ix_sales_order_allocation_created_by_user_id", "created_by_user_id"),
    )


class Shipment(Base, TimestampMixin):
    """One warehouse shipment against a sales order (O2C-25..28, X-33)."""

    __tablename__ = "shipment"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    document_type: Mapped[str] = mapped_column(
        String(40), nullable=False, default="SHIPMENT", server_default=text("'SHIPMENT'")
    )
    document_number: Mapped[str] = mapped_column(String(40), nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="PACKED", server_default=text("'PACKED'")
    )
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    sales_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order.id", ondelete="RESTRICT"),
        nullable=False,
    )
    customer_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=True,
    )
    customer_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    warehouse_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=False,
    )
    warehouse_code: Mapped[str | None] = mapped_column(String(30), nullable=True)
    carrier: Mapped[str | None] = mapped_column(String(100), nullable=True)
    tracking_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    dispatch_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    # Delivery-address snapshot from the sales order at creation (X-33).
    delivery_address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    delivery_address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    delivery_city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    delivery_county: Mapped[str | None] = mapped_column(String(100), nullable=True)
    delivery_postcode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    delivery_country_code: Mapped[str | None] = mapped_column(String(2), nullable=True)
    # The Stock OUT document dispatch posted (O2C-25) and the COGS journal
    # (R2R-15; one journal per shipment, so a single link suffices).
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
    dispatched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    dispatched_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )

    lines: Mapped[list[ShipmentLine]] = relationship(
        back_populates="shipment",
        cascade="all, delete-orphan",
        order_by="ShipmentLine.line_number",
    )
    packages: Mapped[list[ShipmentPackage]] = relationship(
        back_populates="shipment",
        cascade="all, delete-orphan",
        order_by="ShipmentPackage.package_index",
    )
    charges: Mapped[list[ShipmentCharge]] = relationship(
        back_populates="shipment",
        cascade="all, delete-orphan",
        order_by="ShipmentCharge.line_number",
    )

    __table_args__ = (
        UniqueConstraint("document_number", name="uq_shipment_document_number"),
        CheckConstraint(f"status IN ({_shipment_status_sql})", name="status_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        CheckConstraint(
            "carrier IS NULL OR length(btrim(carrier)) BETWEEN 1 AND 100",
            name="carrier_present",
        ),
        CheckConstraint(
            "tracking_number IS NULL OR length(btrim(tracking_number)) BETWEEN 1 AND 100",
            name="tracking_number_present",
        ),
        CheckConstraint(
            "(dispatched_by IS NULL AND dispatched_at IS NULL) "
            "OR (length(btrim(dispatched_by)) > 0 AND dispatched_at IS NOT NULL)",
            name="dispatched_consistent",
        ),
        CheckConstraint(
            "status != 'DISPATCHED' OR dispatched_at IS NOT NULL",
            name="dispatched_status_consistent",
        ),
        Index("ix_shipment_sales_order_id", "sales_order_id"),
        Index("ix_shipment_customer_id", "customer_id"),
        Index("ix_shipment_warehouse_id", "warehouse_id"),
        Index("ix_shipment_status", "status"),
        Index("ix_shipment_dispatch_date", "dispatch_date"),
        Index("ix_shipment_stock_document_id", "stock_document_id"),
        Index("ix_shipment_journal_entry_id", "journal_entry_id"),
        Index("ix_shipment_created_by_user_id", "created_by_user_id"),
    )

    @property
    def is_invoiceable(self) -> bool:
        """A shipment is invoiceable only when dispatched (O2C-27)."""
        return self.status == STATUS_DISPATCHED


class ShipmentLine(Base, TimestampMixin):
    """One picked/shipped allocation chunk against a sales order line (X-27)."""

    __tablename__ = "shipment_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("shipment.id", ondelete="CASCADE"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    sales_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order.id", ondelete="RESTRICT"),
        nullable=False,
    )
    sales_order_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    sales_order_allocation_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order_allocation.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_sku: Mapped[str] = mapped_column(String(40), nullable=False)
    product_type_code: Mapped[str] = mapped_column(String(20), nullable=False)
    quantity_allocated: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    quantity_picked: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    quantity_shipped: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    short_pick_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    scanned_barcode: Mapped[str | None] = mapped_column(String(100), nullable=True)
    stock_document_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document_line.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # The COGS unit cost (product WAC) this line shipped at, snapshotted
    # at dispatch (feature 17 restock valuation, R2R-49); null on shipments
    # dispatched before feature 17, where returns fall back to the stock
    # document line cost or the product's current WAC.
    cogs_unit_cost: Mapped[Decimal | None] = mapped_column(Money, nullable=True)

    shipment: Mapped[Shipment] = relationship(back_populates="lines")

    __table_args__ = (
        UniqueConstraint("shipment_id", "line_number", name="uq_shipment_line_shipment_number"),
        UniqueConstraint("sales_order_allocation_id", name="uq_shipment_line_allocation_id"),
        CheckConstraint("line_number > 0", name="line_number_positive"),
        CheckConstraint("quantity_allocated > 0", name="quantity_allocated_positive"),
        CheckConstraint(
            "quantity_picked IS NULL OR quantity_picked >= 0",
            name="quantity_picked_non_negative",
        ),
        CheckConstraint(
            "quantity_shipped IS NULL OR quantity_shipped >= 0",
            name="quantity_shipped_non_negative",
        ),
        CheckConstraint(
            "quantity_shipped IS NULL OR quantity_picked IS NULL "
            "OR quantity_shipped <= quantity_picked",
            name="quantity_shipped_within_picked",
        ),
        CheckConstraint(
            "cogs_unit_cost IS NULL OR cogs_unit_cost >= 0", name="cogs_unit_cost_non_negative"
        ),
        CheckConstraint(
            "short_pick_reason IS NULL OR length(btrim(short_pick_reason)) BETWEEN 1 AND 500",
            name="short_pick_reason_present",
        ),
        CheckConstraint(
            "scanned_barcode IS NULL OR length(btrim(scanned_barcode)) BETWEEN 1 AND 100",
            name="scanned_barcode_present",
        ),
        CheckConstraint("length(btrim(product_sku)) BETWEEN 1 AND 40", name="product_sku_present"),
        Index("ix_shipment_line_shipment_id", "shipment_id"),
        Index("ix_shipment_line_sales_order_id", "sales_order_id"),
        Index("ix_shipment_line_sales_order_line_id", "sales_order_line_id"),
        Index("ix_shipment_line_product_id", "product_id"),
        Index("ix_shipment_line_stock_document_line_id", "stock_document_line_id"),
    )


class ShipmentCharge(Base, DocumentChargeMixin, TimestampMixin):
    """One shipment-level charge recalculated on the shipped lines (X-28)."""

    __tablename__ = "shipment_charge"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("shipment.id", ondelete="CASCADE"),
        nullable=False,
    )
    # Repointed from the mixin's per-table self-FK: this column links to the
    # source sales-order charge row (X-27/X-28).
    source_charge_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "sales_order_charge.id",
            ondelete="RESTRICT",
            name="fk_shipment_charge_source_charge_id_sales_order_charge",
        ),
        nullable=True,
    )

    shipment: Mapped[Shipment] = relationship(back_populates="charges")

    __table_args__ = document_charge_table_args(
        "shipment_charge",
        UniqueConstraint(
            "shipment_id", "line_number", name="uq_shipment_charge_shipment_line_number"
        ),
        Index("ix_shipment_charge_shipment_id", "shipment_id"),
        Index(
            "uq_shipment_charge_source",
            "shipment_id",
            "source_charge_id",
            unique=True,
            postgresql_where=text("source_charge_id IS NOT NULL"),
        ),
    )

    @property
    def source_sales_order_charge_id(self) -> uuid.UUID | None:
        """The source SO charge this shipment charge was recalculated from."""
        return self.source_charge_id


class ShipmentPackage(Base, TimestampMixin):
    """One packed package on a shipment, with its weight and dimensions (O2C-27)."""

    __tablename__ = "shipment_package"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("shipment.id", ondelete="CASCADE"),
        nullable=False,
    )
    package_index: Mapped[int] = mapped_column(Integer, nullable=False)
    weight_kg: Mapped[Decimal] = mapped_column(
        Measurement, nullable=False, default=ZERO, server_default=text("0")
    )
    length_m: Mapped[Decimal | None] = mapped_column(Measurement, nullable=True)
    width_m: Mapped[Decimal | None] = mapped_column(Measurement, nullable=True)
    height_m: Mapped[Decimal | None] = mapped_column(Measurement, nullable=True)
    dimensions_text: Mapped[str | None] = mapped_column(String(200), nullable=True)

    shipment: Mapped[Shipment] = relationship(back_populates="packages")

    __table_args__ = (
        UniqueConstraint("shipment_id", "package_index", name="uq_shipment_package_shipment_index"),
        CheckConstraint("package_index > 0", name="package_index_positive"),
        CheckConstraint("weight_kg > 0", name="weight_positive"),
        CheckConstraint("length_m IS NULL OR length_m >= 0", name="length_non_negative"),
        CheckConstraint("width_m IS NULL OR width_m >= 0", name="width_non_negative"),
        CheckConstraint("height_m IS NULL OR height_m >= 0", name="height_non_negative"),
        CheckConstraint(
            "dimensions_text IS NULL OR length(btrim(dimensions_text)) BETWEEN 1 AND 200",
            name="dimensions_text_present",
        ),
        Index("ix_shipment_package_shipment_id", "shipment_id"),
    )

    @property
    def volume_m3(self) -> Decimal | None:
        """Packed volume in m3 when all three dimensions are captured."""
        if self.length_m is None or self.width_m is None or self.height_m is None:
            return None
        return self.length_m * self.width_m * self.height_m


__all__ = [
    "ALLOCATION_STATES",
    "SHIPMENT_STATUSES",
    "STATUS_DISPATCHED",
    "STATUS_PACKED",
    "SalesOrderAllocation",
    "Shipment",
    "ShipmentCharge",
    "ShipmentLine",
    "ShipmentPackage",
]
