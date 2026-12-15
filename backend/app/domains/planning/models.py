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
from sqlalchemy.orm import Mapped, mapped_column

from app.domains.platform.quantity import Quantity
from app.models.base import Base, TimestampMixin

FORECAST_PERIOD_TYPES = ("MONTH", "WEEK")
FORECAST_SOURCES = ("MANUAL", "STATISTICAL", "PROMOTIONAL")
REORDER_SUGGESTION_STATUSES = ("OPEN", "SUPPRESSED", "REVIEWED", "CONVERTED")
SUPPRESSION_REASONS = ("OPEN_PO_COVERS_GAP", "PLANNED_PO_ACTIVE")

_PERIOD_TYPE_SQL = ", ".join(f"'{value}'" for value in FORECAST_PERIOD_TYPES)
_SOURCE_SQL = ", ".join(f"'{value}'" for value in FORECAST_SOURCES)
_STATUS_SQL = ", ".join(f"'{value}'" for value in REORDER_SUGGESTION_STATUSES)
_SUPPRESSION_SQL = ", ".join(f"'{value}'" for value in SUPPRESSION_REASONS)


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
    )


__all__ = [
    "FORECAST_PERIOD_TYPES",
    "FORECAST_SOURCES",
    "REORDER_SUGGESTION_STATUSES",
    "SUPPRESSION_REASONS",
    "DemandForecast",
    "ReorderSuggestion",
]
