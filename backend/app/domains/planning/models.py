"""Demand forecasts and reorder suggestions (feature 18, P2I-01..11).

A forecast is unique per product + warehouse + period (DEC-12) and its
history is retained. A reorder suggestion is a snapshot of every input
used to generate it (P2I-11): the inventory-position inputs, the reorder
point actually used, the policy values and the forecast relied on. This
chunk creates the tables only; generation, suppression and grouping are
chunk 2.

Nullable choices on ``reorder_suggestion``: ``rop_used`` and
``recommended_qty`` are nullable so flagged rows (for example a product
with no supplier) can be recorded before a reorder point or a quantity
exists. The position snapshot inputs, ``safety_stock`` and ``moq`` are
NOT NULL because generation always has them. There is no stored
``no_supplier`` flag: it is derived from ``supplier_id IS NULL`` (the
supplier is the default ``item_supplier`` row at generation time, P2I-36).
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

from app.domains.platform.money import Money
from app.domains.platform.quantity import Quantity
from app.domains.purchasing.orders.models import PRICE_SOURCE_CHECK
from app.models.base import Base, TimestampMixin

FORECAST_PERIOD_TYPES = ("MONTH", "WEEK")
FORECAST_SOURCES = ("MANUAL", "STATISTICAL", "PROMOTIONAL")
REORDER_SUGGESTION_STATUSES = ("OPEN", "SUPPRESSED", "REVIEWED", "CONVERTED")
SUPPRESSION_REASONS = ("OPEN_PO_COVERS_GAP", "PLANNED_PO_ACTIVE")
PLANNED_PO_STATUSES = ("DRAFT", "APPROVED", "ORDERED", "CANCELLED")

_PERIOD_TYPE_SQL = ", ".join(f"'{value}'" for value in FORECAST_PERIOD_TYPES)
_SOURCE_SQL = ", ".join(f"'{value}'" for value in FORECAST_SOURCES)
_STATUS_SQL = ", ".join(f"'{value}'" for value in REORDER_SUGGESTION_STATUSES)
_SUPPRESSION_SQL = ", ".join(f"'{value}'" for value in SUPPRESSION_REASONS)
_PLANNED_PO_STATUS_SQL = ", ".join(f"'{value}'" for value in PLANNED_PO_STATUSES)


class DemandForecast(Base, TimestampMixin):
    """Forecast demand for one product/warehouse/period (P2I-01)."""

    __tablename__ = "demand_forecast"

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
    period_type: Mapped[str] = mapped_column(String(10), nullable=False)
    period_start: Mapped[date] = mapped_column(Date, nullable=False)
    quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    confidence: Mapped[int | None] = mapped_column(Integer, nullable=True)
    source: Mapped[str] = mapped_column(String(20), nullable=False)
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
            "period_type",
            "period_start",
            name="uq_demand_forecast_product_warehouse_period",
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        CheckConstraint(f"period_type IN ({_PERIOD_TYPE_SQL})", name="period_type_allowed"),
        CheckConstraint(f"source IN ({_SOURCE_SQL})", name="source_allowed"),
        CheckConstraint("quantity >= 0", name="quantity_non_negative"),
        CheckConstraint(
            "confidence IS NULL OR (confidence >= 0 AND confidence <= 100)",
            name="confidence_range",
        ),
        Index("ix_demand_forecast_warehouse_id", "warehouse_id"),
        Index("ix_demand_forecast_period_start", "period_start"),
    )


class ReorderSuggestion(Base, TimestampMixin):
    """A generated reorder suggestion with its full input snapshot (P2I-09..11)."""

    __tablename__ = "reorder_suggestion"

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
    supplier_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=True,
    )
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="OPEN", server_default=text("'OPEN'")
    )
    suppression_reason: Mapped[str | None] = mapped_column(String(30), nullable=True)
    sellable_on_hand: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    allocated: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    backordered: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    committed: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    on_order: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    inventory_position: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    rop_used: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    safety_stock: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    moq: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    order_multiple: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    lead_time_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    forecast_period_type: Mapped[str | None] = mapped_column(String(10), nullable=True)
    forecast_period_start: Mapped[date | None] = mapped_column(Date, nullable=True)
    forecast_quantity: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    recommended_qty: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)
    generated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    generated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    horizon_as_at: Mapped[date] = mapped_column(Date, nullable=False)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    # Stamped by feature 19 conversion (chunk B); nullable until then.
    planned_po_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("planned_purchase_order.id", ondelete="RESTRICT"),
        nullable=True,
    )

    __table_args__ = (
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        CheckConstraint("length(btrim(generated_by)) > 0", name="generated_by_present"),
        CheckConstraint(f"status IN ({_STATUS_SQL})", name="status_allowed"),
        CheckConstraint(
            f"suppression_reason IS NULL OR suppression_reason IN ({_SUPPRESSION_SQL})",
            name="suppression_reason_allowed",
        ),
        CheckConstraint("sellable_on_hand >= 0", name="sellable_on_hand_non_negative"),
        CheckConstraint("allocated >= 0", name="allocated_non_negative"),
        CheckConstraint("backordered >= 0", name="backordered_non_negative"),
        CheckConstraint("committed >= 0", name="committed_non_negative"),
        CheckConstraint("on_order >= 0", name="on_order_non_negative"),
        CheckConstraint("rop_used IS NULL OR rop_used >= 0", name="rop_used_non_negative"),
        CheckConstraint("safety_stock >= 0", name="safety_stock_non_negative"),
        CheckConstraint("moq >= 0", name="moq_non_negative"),
        CheckConstraint(
            "order_multiple IS NULL OR order_multiple > 0",
            name="order_multiple_positive",
        ),
        CheckConstraint(
            "lead_time_days IS NULL OR lead_time_days >= 1",
            name="lead_time_days_at_least_one",
        ),
        CheckConstraint(
            f"forecast_period_type IS NULL OR forecast_period_type IN ({_PERIOD_TYPE_SQL})",
            name="forecast_period_type_allowed",
        ),
        CheckConstraint(
            "forecast_quantity IS NULL OR forecast_quantity >= 0",
            name="forecast_quantity_non_negative",
        ),
        CheckConstraint(
            "recommended_qty IS NULL OR recommended_qty >= 0",
            name="recommended_qty_non_negative",
        ),
        Index(
            "uq_reorder_suggestion_open_product_warehouse",
            "product_id",
            "warehouse_id",
            unique=True,
            postgresql_where=text("status IN ('OPEN', 'SUPPRESSED')"),
        ),
        Index("ix_reorder_suggestion_supplier_warehouse", "supplier_id", "warehouse_id"),
        Index("ix_reorder_suggestion_product_id", "product_id"),
        Index("ix_reorder_suggestion_warehouse_id", "warehouse_id"),
        Index("ix_reorder_suggestion_planned_po_id", "planned_po_id"),
    )


class PlannedPurchaseOrder(Base, TimestampMixin):
    """A planned PO proposal header (feature 19, P2I-12/13) — not a PO.

    Hand-copied document columns (not ``DocumentMixin``): the status is a
    string (``DRAFT``/``APPROVED``/``ORDERED``/``CANCELLED``), never the
    shared integer order statuses. ``requested_date`` is a nullable header
    earliest-need hint; each line's ``required_date`` is authoritative.
    ``synced_approval_id`` records the last approval decision already
    reflected here, making approval sync idempotent.
    """

    __tablename__ = "planned_purchase_order"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    document_type: Mapped[str] = mapped_column(
        String(40),
        nullable=False,
        default="PLANNED_PURCHASE_ORDER",
        server_default=text("'PLANNED_PURCHASE_ORDER'"),
    )
    document_number: Mapped[str] = mapped_column(String(40), nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="DRAFT", server_default=text("'DRAFT'")
    )
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    currency_code: Mapped[str] = mapped_column(
        String(3), nullable=False, default="GBP", server_default=text("'GBP'")
    )
    supplier_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=False,
    )
    warehouse_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=False,
    )
    notes: Mapped[str | None] = mapped_column(String(500), nullable=True)
    requested_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    approval_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("approval.id", ondelete="RESTRICT"),
        nullable=True,
    )
    synced_approval_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("approval.id", ondelete="RESTRICT"),
        nullable=True,
    )
    released_po_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_order.id", ondelete="RESTRICT"),
        nullable=True,
    )
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    cancel_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    lines: Mapped[list[PlannedPurchaseOrderLine]] = relationship(
        back_populates="planned_purchase_order",
        cascade="all, delete-orphan",
        order_by="PlannedPurchaseOrderLine.line_number",
    )

    __table_args__ = (
        UniqueConstraint(
            "document_type",
            "document_number",
            name="uq_planned_purchase_order_document_type_document_number",
        ),
        UniqueConstraint("released_po_id", name="uq_planned_purchase_order_released_po_id"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        CheckConstraint(
            "document_type = 'PLANNED_PURCHASE_ORDER'", name="document_type_planned_po"
        ),
        CheckConstraint(f"status IN ({_PLANNED_PO_STATUS_SQL})", name="status_allowed"),
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        CheckConstraint(
            "(status = 'ORDERED') = (released_po_id IS NOT NULL)",
            name="ordered_consistent",
        ),
        CheckConstraint(
            "notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND 500", name="notes_present"
        ),
        CheckConstraint(
            "(cancelled_by IS NULL AND cancelled_at IS NULL AND cancel_reason IS NULL) "
            "OR (length(btrim(cancelled_by)) > 0 AND cancelled_at IS NOT NULL "
            "AND length(btrim(cancel_reason)) BETWEEN 1 AND 500)",
            name="cancel_consistent",
        ),
        Index(
            "ix_planned_purchase_order_supplier_warehouse_status",
            "supplier_id",
            "warehouse_id",
            "status",
        ),
        Index("ix_planned_purchase_order_approval_id", "approval_id"),
        Index("ix_planned_purchase_order_created_by_user_id", "created_by_user_id"),
    )


class PlannedPurchaseOrderLine(Base, TimestampMixin):
    """One planned PO line (feature 19): product, quantity, need date, estimate.

    The header FK is RESTRICT (not CASCADE): lines never outlive their
    header, and headers are never deleted — RESTRICT keeps that explicit.
    """

    __tablename__ = "planned_purchase_order_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    planned_purchase_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "planned_purchase_order.id",
            ondelete="RESTRICT",
            name="fk_planned_po_line_planned_po",
        ),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    required_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    estimated_unit_cost: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    price_source: Mapped[str | None] = mapped_column(String(20), nullable=True)
    notes: Mapped[str | None] = mapped_column(String(500), nullable=True)
    source_suggestion_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "reorder_suggestion.id",
            ondelete="RESTRICT",
            name="fk_ppo_line_source_suggestion",
        ),
        nullable=True,
    )

    planned_purchase_order: Mapped[PlannedPurchaseOrder] = relationship(back_populates="lines")

    __table_args__ = (
        UniqueConstraint(
            "planned_purchase_order_id",
            "line_number",
            name="uq_planned_purchase_order_line_ppo_line_number",
        ),
        CheckConstraint("line_number > 0", name="line_number_positive"),
        CheckConstraint("quantity > 0", name="quantity_positive"),
        CheckConstraint(
            "estimated_unit_cost IS NULL OR estimated_unit_cost >= 0",
            name="estimated_non_negative",
        ),
        CheckConstraint(PRICE_SOURCE_CHECK, name="price_source_allowed"),
        CheckConstraint(
            "notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND 500", name="notes_present"
        ),
        Index(
            "ix_planned_purchase_order_line_ppo_product",
            "planned_purchase_order_id",
            "product_id",
        ),
        Index(
            "ix_planned_purchase_order_line_source_suggestion_id",
            "source_suggestion_id",
        ),
    )


__all__ = [
    "FORECAST_PERIOD_TYPES",
    "FORECAST_SOURCES",
    "PLANNED_PO_STATUSES",
    "REORDER_SUGGESTION_STATUSES",
    "SUPPRESSION_REASONS",
    "DemandForecast",
    "PlannedPurchaseOrder",
    "PlannedPurchaseOrderLine",
    "ReorderSuggestion",
]
