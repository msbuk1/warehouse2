"""Warehouse, location and product/warehouse link master data (P2I-26, P2I-14).

Location codes are unique **per warehouse**, not globally: each warehouse has
its own layout and may reuse aisle/shelf labels. The database enforces
``UNIQUE (warehouse_id, code)`` and the service checks the same scope, so the
API and the constraint agree. Codes are immutable once used and records are
deactivated, never hard-deleted. The virtual flag marks damaged, QC-hold and
in-transit locations that are excluded from sellable-stock queries (DEC-21,
P2I-08).
"""

from __future__ import annotations

import uuid
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.domains.catalog.models import Product
from app.domains.platform.quantity import Quantity
from app.models.base import Base, MasterDataMixin, TimestampMixin, master_data_table_args

LOCATION_TYPES = (
    "STANDARD",
    "BULK",
    "PICKING",
    "STAGING",
    "DAMAGED",
    "QC_HOLD",
    "IN_TRANSIT",
)
VIRTUAL_LOCATION_TYPES = frozenset({"DAMAGED", "QC_HOLD", "IN_TRANSIT"})
_LOCATION_TYPE_SQL = ", ".join(f"'{value}'" for value in LOCATION_TYPES)

PLANNING_METHODS = ("MANUAL", "CALCULATED")
_PLANNING_METHOD_SQL = ", ".join(f"'{value}'" for value in PLANNING_METHODS)

# Free text for suppliers, such as opening hours. Purchase orders copy it (SIT-05).
GOODS_IN_INSTRUCTIONS_MAX_LENGTH = 500


class Warehouse(Base, MasterDataMixin):
    """A physical warehouse."""

    __tablename__ = "warehouse"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(30), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    address: Mapped[str | None] = mapped_column(Text, nullable=True)
    goods_in_instructions: Mapped[str | None] = mapped_column(
        String(GOODS_IN_INSTRUCTIONS_MAX_LENGTH), nullable=True
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_warehouse_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="code_present"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        CheckConstraint(
            "goods_in_instructions IS NULL OR length(btrim(goods_in_instructions)) >= 1",
            name="goods_in_instructions_present",
        ),
    )


class Location(Base, MasterDataMixin):
    """A storage location inside one warehouse."""

    __tablename__ = "location"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    warehouse_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=False,
    )
    code: Mapped[str] = mapped_column(String(30), nullable=False)
    name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    zone: Mapped[str | None] = mapped_column(String(20), nullable=True)
    rack: Mapped[str | None] = mapped_column(String(20), nullable=True)
    shelf: Mapped[str | None] = mapped_column(String(20), nullable=True)
    capacity_weight_kg: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    capacity_volume_m3: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    location_type: Mapped[str] = mapped_column(
        String(20), nullable=False, default="STANDARD", server_default=text("'STANDARD'")
    )
    is_virtual: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("warehouse_id", "code", name="uq_location_warehouse_id_code"),
        CheckConstraint(f"location_type IN ({_LOCATION_TYPE_SQL})", name="location_type_allowed"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="code_present"),
        CheckConstraint(
            "capacity_weight_kg IS NULL OR capacity_weight_kg >= 0",
            name="capacity_weight_non_negative",
        ),
        CheckConstraint(
            "capacity_volume_m3 IS NULL OR capacity_volume_m3 >= 0",
            name="capacity_volume_non_negative",
        ),
        Index(
            "ix_location_sellable",
            "warehouse_id",
            postgresql_where=text("is_active AND NOT is_virtual"),
        ),
        Index("ix_location_location_type", "location_type"),
    )


class ProductWarehouse(Base, TimestampMixin):
    """The unique product/warehouse planning key.

    Feature 18 stores the reorder policy values (reorder point, safety
    stock, MOQ, order multiple, lead time and planning method, P2I-03) on
    this row; the planning write path is
    ``ProductWarehouseService.update_planning_values`` and the effective
    reorder point derivation is feature 18 chunk 2. ``on_order_qty``
    (feature 09, P2I-14) is maintained transactionally by the
    purchase-order service only — it is not exposed by the warehouse
    schemas and cannot be written through this API.
    """

    __tablename__ = "product_warehouse"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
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
    allow_negative_stock: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    on_order_qty: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    default_location_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("location.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reorder_point: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    safety_stock: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    moq: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    order_multiple: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    lead_time_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    planning_method: Mapped[str] = mapped_column(
        Text, nullable=False, default="MANUAL", server_default=text("'MANUAL'")
    )
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )

    __table_args__ = (
        UniqueConstraint(
            "product_id",
            "warehouse_id",
            name="uq_product_warehouse_product_id_warehouse_id",
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("on_order_qty >= 0", name="on_order_qty_non_negative"),
        CheckConstraint(
            f"planning_method IN ({_PLANNING_METHOD_SQL})", name="planning_method_allowed"
        ),
        CheckConstraint("safety_stock >= 0", name="safety_stock_non_negative"),
        CheckConstraint("moq >= 0", name="moq_non_negative"),
        CheckConstraint(
            "reorder_point IS NULL OR reorder_point >= 0", name="reorder_point_non_negative"
        ),
        CheckConstraint(
            "order_multiple IS NULL OR order_multiple > 0", name="order_multiple_positive"
        ),
        CheckConstraint(
            "lead_time_days IS NULL OR lead_time_days >= 1", name="lead_time_days_at_least_one"
        ),
        CheckConstraint(
            "planning_method <> 'MANUAL' OR reorder_point IS NULL OR safety_stock <= reorder_point",
            name="manual_safety_within_reorder_point",
        ),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_product_warehouse_warehouse_id", "warehouse_id"),
        Index("ix_product_warehouse_default_location_id", "default_location_id"),
    )


__all__ = [
    "LOCATION_TYPES",
    "PLANNING_METHODS",
    "VIRTUAL_LOCATION_TYPES",
    "Location",
    "ProductWarehouse",
    "Warehouse",
]
_ = Product
