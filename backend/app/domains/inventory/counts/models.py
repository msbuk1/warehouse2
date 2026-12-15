"""Stock count sessions and lines (feature 20, P2I-22..24, R2R-46).

A stock count is a session in one warehouse, never an adjustment until it
posts (DEC-13, ADR-0037): starting snapshots the in-scope balances into
``stock_count_line`` rows, counters fill ``counted_quantity`` while the
governing API payloads stay blind to the snapshot, and posting recomputes
the expected quantity from the snapshot plus stock-log movements up to
each line's counted-at bound before one ``post_adjust`` call moves stock.

Scope is stored resolved: ``scope_location_ids`` is the JSONB list of
location ids (explicit ids, or every sellable location in the warehouse
when none were given) and ``scope_product_ids`` is a JSONB subset or NULL
for "all products". ``snapshot_qty`` may be negative (a negative balance
is counted, never adjusted away silently) so it carries no ``>= 0`` check.
At most one session per warehouse may be COUNTING/SUBMITTED/APPROVED at a
time, enforced at START by a service pre-check and the partial unique
index below. The submit/posting freeze columns are written exactly once
per submission/posting and cleared when an approval rejection (or a
segregation-of-duties sync-back) returns the session to COUNTING.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.platform.money import Money
from app.domains.platform.quantity import Quantity
from app.models.base import Base, TimestampMixin

STOCK_COUNT_STATUSES = ("DRAFT", "COUNTING", "SUBMITTED", "APPROVED", "POSTED", "CANCELLED")
_status_sql = ", ".join(f"'{value}'" for value in STOCK_COUNT_STATUSES)


class StockCount(Base, TimestampMixin):
    """One stock-count session for one warehouse (P2I-22)."""

    __tablename__ = "stock_count"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    document_number: Mapped[str] = mapped_column(String(30), nullable=False)
    warehouse_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=False,
    )
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="DRAFT", server_default=text("'DRAFT'")
    )
    scope_location_ids: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    scope_product_ids: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)
    snapshot_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    approval_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("approval.id", ondelete="RESTRICT"),
        nullable=True,
    )
    stock_document_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_document.id", ondelete="RESTRICT"),
        nullable=True,
    )
    variance_value_at_submit: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    cancelled_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    cancelled_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancellation_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )

    lines: Mapped[list[StockCountLine]] = relationship(back_populates="session")

    __table_args__ = (
        UniqueConstraint("document_number", name="uq_stock_count_document_number"),
        CheckConstraint(f"status IN ({_status_sql})", name="status_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        CheckConstraint(
            "variance_value_at_submit IS NULL OR variance_value_at_submit >= 0",
            name="variance_value_at_submit_non_negative",
        ),
        CheckConstraint(
            "cancelled_by IS NULL OR length(btrim(cancelled_by)) > 0",
            name="cancelled_by_present",
        ),
        CheckConstraint(
            "cancellation_reason IS NULL OR length(btrim(cancellation_reason)) BETWEEN 1 AND 500",
            name="cancellation_reason_present",
        ),
        Index(
            "uq_stock_count_one_active_warehouse",
            "warehouse_id",
            unique=True,
            postgresql_where=text("status IN ('COUNTING', 'SUBMITTED', 'APPROVED')"),
        ),
        Index("ix_stock_count_warehouse_id_status", "warehouse_id", "status"),
        Index("ix_stock_count_approval_id", "approval_id"),
        Index("ix_stock_count_stock_document_id", "stock_document_id"),
        Index("ix_stock_count_created_by_user_id", "created_by_user_id"),
        Index("ix_stock_count_cancelled_by_user_id", "cancelled_by_user_id"),
    )


class StockCountLine(Base, TimestampMixin):
    """One snapshot/count line of a stock-count session (P2I-22..24)."""

    __tablename__ = "stock_count_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    stock_count_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("stock_count.id", ondelete="RESTRICT"),
        nullable=False,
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
    lot_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("inventory_lot.id", ondelete="RESTRICT"),
        nullable=True,
    )
    snapshot_qty: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    counted_quantity: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    counted_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    counted_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    counted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    expected_at_submit: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    variance_at_submit: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    variance_value_at_submit: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    expected_at_posting: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    variance_at_posting: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    allocated_at_submit: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )

    session: Mapped[StockCount] = relationship(back_populates="lines")

    __table_args__ = (
        CheckConstraint(
            "counted_quantity IS NULL OR counted_quantity >= 0",
            name="counted_quantity_non_negative",
        ),
        CheckConstraint(
            "variance_value_at_submit IS NULL OR variance_value_at_submit >= 0",
            name="variance_value_at_submit_non_negative",
        ),
        CheckConstraint(
            "allocated_at_submit IS NULL OR allocated_at_submit >= 0",
            name="allocated_at_submit_non_negative",
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        CheckConstraint(
            "counted_by IS NULL OR length(btrim(counted_by)) > 0",
            name="counted_by_present",
        ),
        CheckConstraint(
            "note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500",
            name="note_present",
        ),
        Index(
            "uq_stock_count_line_session_product_location_no_lot",
            "stock_count_id",
            "product_id",
            "location_id",
            unique=True,
            postgresql_where=text("lot_id IS NULL"),
        ),
        Index(
            "uq_stock_count_line_session_product_location_lot",
            "stock_count_id",
            "product_id",
            "location_id",
            "lot_id",
            unique=True,
            postgresql_where=text("lot_id IS NOT NULL"),
        ),
        Index("ix_stock_count_line_stock_count_id_location_id", "stock_count_id", "location_id"),
        Index("ix_stock_count_line_stock_count_id_product_id", "stock_count_id", "product_id"),
        Index("ix_stock_count_line_lot_id", "lot_id"),
    )


__all__ = [
    "STOCK_COUNT_STATUSES",
    "StockCount",
    "StockCountLine",
]
