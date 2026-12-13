"""Lot and serial master data plus per-location lot balances (P2I-27..34).

One lot row per ``(product, lot_number)`` (DEC-05, ADR-0032); the same lot
may hold quantity at several locations on ``InventoryLotBalance`` rows keyed
by ``(lot_id, location_id)`` (P2I-28). Serial-tracked products use one lot
row per unit: ``serial_number`` is set (unique per product, never reused,
P2I-30) and ``lot_number`` stays NULL, while lot-tracked products set
``lot_number`` and leave ``serial_number`` NULL. PostgreSQL unique
constraints allow the NULL half to repeat, so both uniques can coexist.

``InventoryLotBalance.qty`` deliberately has no ``>= 0`` database check: the
stock service enforces non-negative lot quantities on every normal posting,
but a reversal must exactly undo its original posting even if stock has
since moved (P2I-18) -- the same reason ``InventoryBalance.on_hand`` carries
no such check. The reconciliation report (P2I-34) surfaces any negative lot
balance that a reversal leaves behind.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    Date,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.platform.quantity import Quantity
from app.models.base import Base, TimestampMixin

LOT_STATUSES = ("SELLABLE", "QC_HOLD", "EXPIRED", "BLOCKED")
BLOCKED_LOT_STATUSES = frozenset({"QC_HOLD", "EXPIRED", "BLOCKED"})
_status_sql = ", ".join(f"'{value}'" for value in LOT_STATUSES)


class InventoryLot(Base, TimestampMixin):
    """One lot (or one serialised unit) of a tracked product (P2I-27, P2I-30)."""

    __tablename__ = "inventory_lot"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    lot_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    serial_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    expiry_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    supplier_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=True,
    )
    received_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="SELLABLE", server_default=text("'SELLABLE'")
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

    balances: Mapped[list[InventoryLotBalance]] = relationship(
        back_populates="lot", order_by="InventoryLotBalance.location_id"
    )

    __table_args__ = (
        UniqueConstraint("product_id", "lot_number", name="uq_inventory_lot_product_id_lot_number"),
        UniqueConstraint(
            "product_id", "serial_number", name="uq_inventory_lot_product_id_serial_number"
        ),
        CheckConstraint(f"status IN ({_status_sql})", name="status_allowed"),
        CheckConstraint(
            "lot_number IS NOT NULL OR serial_number IS NOT NULL", name="lot_ref_present"
        ),
        CheckConstraint(
            "lot_number IS NULL OR length(btrim(lot_number)) BETWEEN 1 AND 100",
            name="lot_number_present",
        ),
        CheckConstraint(
            "serial_number IS NULL OR length(btrim(serial_number)) BETWEEN 1 AND 100",
            name="serial_number_present",
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_inventory_lot_product_id", "product_id"),
        Index("ix_inventory_lot_supplier_id", "supplier_id"),
        Index("ix_inventory_lot_status", "status"),
        Index("ix_inventory_lot_expiry_date", "expiry_date"),
        Index("ix_inventory_lot_serial_number", "serial_number"),
    )

    def is_sellable(self, today: date) -> bool:
        """Whether this lot may be issued on ``today`` (P2I-32).

        Stored status must be SELLABLE and any expiry date must not have
        passed; a lot expiring today is still sellable today.
        """

        if self.status != "SELLABLE":
            return False
        return self.expiry_date is None or self.expiry_date >= today


class InventoryLotBalance(Base, TimestampMixin):
    """Quantity of one lot at one location; written only with the stock log."""

    __tablename__ = "inventory_lot_balance"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    lot_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("inventory_lot.id", ondelete="RESTRICT"),
        nullable=False,
    )
    location_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("location.id", ondelete="RESTRICT"),
        nullable=False,
    )
    qty: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=Decimal("0"), server_default=text("0")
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

    lot: Mapped[InventoryLot] = relationship(back_populates="balances")

    __table_args__ = (
        UniqueConstraint(
            "lot_id", "location_id", name="uq_inventory_lot_balance_lot_id_location_id"
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_inventory_lot_balance_lot_id", "lot_id"),
        Index("ix_inventory_lot_balance_location_id", "location_id"),
    )


__all__ = [
    "BLOCKED_LOT_STATUSES",
    "LOT_STATUSES",
    "InventoryLot",
    "InventoryLotBalance",
]
