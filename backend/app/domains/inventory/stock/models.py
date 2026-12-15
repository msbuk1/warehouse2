"""Stock engine tables (P2I-17..21, P2I-25, R2R-43/46/47, X-02..04).

``InventoryBalance`` is unique per ``(product, location)`` and is only ever
written by ``StockPostingService`` in the same transaction as the matching
``StockLog`` row (P2I-17). ``StockLog`` is append-only: migration 0024 adds a
database trigger blocking UPDATE/DELETE (mirroring the ``audit_event``
trigger from migration 0004) and the ORM listeners below block the same
writes through SQLAlchemy. Its ``lot_id`` is a RESTRICT foreign key to
``inventory_lot`` (feature 08); non-tracked movements leave it NULL.
``StockDocument`` rows are posted
on entry and immutable; corrections post a linked reversal document
(P2I-18), mirroring journals. Lines carry the 06D dimension map via
``DimensionedLineMixin`` and the same lot foreign key.

Quantities use the shared ``Quantity`` type (``NUMERIC(18,4)``, X-04) and
money the shared ``Money`` type (``NUMERIC(18,4)``). Document lines store
``quantity`` as the counted quantity for ADJUST documents (which may be
zero), so the check is ``>= 0``; the service enforces ``> 0`` for
IN/OUT/MOVE lines and mirrors the counted value into ``counted_quantity``.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    event,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.finance.dimensions.models import DimensionedLineMixin
from app.domains.platform.money import Money
from app.domains.platform.quantity import Quantity
from app.models.base import Base, TimestampMixin

STOCK_DOCUMENT_TYPES = ("IN", "OUT", "MOVE", "ADJUST")
STOCK_DOCUMENT_STATUSES = ("POSTED", "REVERSED")
MOVEMENT_TYPES = ("IN", "OUT", "MOVE", "ADJUST")
_document_type_sql = ", ".join(f"'{value}'" for value in STOCK_DOCUMENT_TYPES)
_status_sql = ", ".join(f"'{value}'" for value in STOCK_DOCUMENT_STATUSES)
_movement_type_sql = ", ".join(f"'{value}'" for value in MOVEMENT_TYPES)


class InventoryBalance(Base, TimestampMixin):
    """On-hand and allocated quantity for one product at one location (P2I-17)."""

    __tablename__ = "inventory_balance"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    location_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("location.id", ondelete="RESTRICT"),
        nullable=False,
    )
    on_hand: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    allocated: Mapped[Decimal] = mapped_column(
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

    __table_args__ = (
        UniqueConstraint(
            "product_id", "location_id", name="uq_inventory_balance_product_id_location_id"
        ),
        CheckConstraint("allocated >= 0", name="allocated_non_negative"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_inventory_balance_product_id", "product_id"),
        Index("ix_inventory_balance_location_id", "location_id"),
    )


class StockDocument(Base, TimestampMixin):
    """A posted stock document; immutable, corrected by reversal (P2I-18)."""

    __tablename__ = "stock_document"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    document_number: Mapped[str] = mapped_column(String(30), nullable=False)
    document_type: Mapped[str] = mapped_column(String(10), nullable=False)
    status: Mapped[str] = mapped_column(
        String(10), nullable=False, default="POSTED", server_default=text("'POSTED'")
    )
    reverses_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reversed_by_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document.id", ondelete="RESTRICT"),
        nullable=True,
    )
    warehouse_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=False,
    )
    source_type: Mapped[str | None] = mapped_column(String(30), nullable=True)
    source_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    journal_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=True,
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

    lines: Mapped[list[StockDocumentLine]] = relationship(
        back_populates="document", order_by="StockDocumentLine.line_number"
    )

    __table_args__ = (
        UniqueConstraint("document_number", name="uq_stock_document_document_number"),
        CheckConstraint(f"document_type IN ({_document_type_sql})", name="document_type_allowed"),
        CheckConstraint(f"status IN ({_status_sql})", name="status_allowed"),
        CheckConstraint(
            "document_type != 'ADJUST' OR length(btrim(reason)) > 0",
            name="adjust_reason_present",
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_stock_document_warehouse_id", "warehouse_id"),
        Index("ix_stock_document_status", "status"),
        Index("ix_stock_document_reverses_id", "reverses_id"),
        Index("ix_stock_document_reversed_by_id", "reversed_by_id"),
        Index("ix_stock_document_journal_entry_id", "journal_entry_id"),
        Index("ix_stock_document_source", "source_type", "source_id"),
    )


class StockDocumentLine(Base, DimensionedLineMixin, TimestampMixin):
    """One posted stock-document line with its dimension map snapshot (06D)."""

    __tablename__ = "stock_document_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    stock_document_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document.id", ondelete="CASCADE"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    source_location_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("location.id", ondelete="RESTRICT"),
        nullable=True,
    )
    destination_location_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("location.id", ondelete="RESTRICT"),
        nullable=True,
    )
    quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    counted_quantity: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    unit_cost: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    # Feature 08: FK to the lot master (RESTRICT); NULL for untracked stock.
    lot_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("inventory_lot.id", ondelete="RESTRICT"),
        nullable=True,
    )

    document: Mapped[StockDocument] = relationship(back_populates="lines")

    __table_args__ = (
        UniqueConstraint(
            "stock_document_id", "line_number", name="uq_stock_document_line_document_number"
        ),
        CheckConstraint("line_number > 0", name="line_number_positive"),
        CheckConstraint("quantity >= 0", name="quantity_non_negative"),
        CheckConstraint(
            "counted_quantity IS NULL OR counted_quantity >= 0",
            name="counted_quantity_non_negative",
        ),
        Index("ix_stock_document_line_stock_document_id", "stock_document_id"),
        Index("ix_stock_document_line_product_id", "product_id"),
        Index("ix_stock_document_line_source_location_id", "source_location_id"),
        Index("ix_stock_document_line_destination_location_id", "destination_location_id"),
        Index("ix_stock_document_line_lot_id", "lot_id"),
    )


class StockLog(Base):
    """Append-only record of every quantity change (P2I-17).

    One row per balance movement, written in the same transaction as the
    balance update by ``StockPostingService``. The database trigger from
    migration 0024 and the ORM listeners below reject UPDATE/DELETE.
    """

    __tablename__ = "stock_log"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    location_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("location.id", ondelete="RESTRICT"),
        nullable=False,
    )
    # Feature 08: FK to the lot master (RESTRICT); NULL for untracked stock.
    lot_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("inventory_lot.id", ondelete="RESTRICT"),
        nullable=True,
    )
    quantity_delta: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    movement_type: Mapped[str] = mapped_column(String(10), nullable=False)
    stock_document_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document.id", ondelete="RESTRICT"),
        nullable=False,
    )
    stock_document_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document_line.id", ondelete="RESTRICT"),
        nullable=True,
    )
    unit_cost: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    source_type: Mapped[str | None] = mapped_column(String(30), nullable=True)
    source_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (
        CheckConstraint(f"movement_type IN ({_movement_type_sql})", name="movement_type_allowed"),
        CheckConstraint("quantity_delta != 0", name="quantity_delta_non_zero"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        Index("ix_stock_log_product_id", "product_id"),
        Index("ix_stock_log_location_id", "location_id"),
        Index("ix_stock_log_stock_document_id", "stock_document_id"),
        Index("ix_stock_log_stock_document_line_id", "stock_document_line_id"),
        Index("ix_stock_log_lot_id", "lot_id"),
        Index("ix_stock_log_created_at", "created_at"),
        Index(
            "ix_stock_log_product_location_lot_created_at",
            "product_id",
            "location_id",
            "lot_id",
            "created_at",
        ),
    )


class StockLogError(RuntimeError):
    """A stock log row cannot be changed after it is written."""


def _prevent_stock_log_update(mapper: Any, connection: Any, target: Any) -> None:
    raise StockLogError("Stock log entries are append-only and cannot be updated.")


def _prevent_stock_log_delete(mapper: Any, connection: Any, target: Any) -> None:
    raise StockLogError("Stock log entries are append-only and cannot be deleted.")


event.listen(StockLog, "before_update", _prevent_stock_log_update)
event.listen(StockLog, "before_delete", _prevent_stock_log_delete)

__all__ = [
    "MOVEMENT_TYPES",
    "STOCK_DOCUMENT_STATUSES",
    "STOCK_DOCUMENT_TYPES",
    "InventoryBalance",
    "StockDocument",
    "StockDocumentLine",
    "StockLog",
    "StockLogError",
]
