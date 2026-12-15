"""Pydantic models for the planning endpoints (feature 18)."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict

PlanningMethod = Literal["MANUAL", "CALCULATED"]
ForecastPeriodType = Literal["MONTH", "WEEK"]
ForecastSource = Literal["MANUAL", "STATISTICAL", "PROMOTIONAL"]
SuggestionStatus = Literal["OPEN", "SUPPRESSED", "REVIEWED", "CONVERTED"]
SuppressionReason = Literal["OPEN_PO_COVERS_GAP", "PLANNED_PO_ACTIVE"]


class ProductWarehousePolicyOut(BaseModel):
    """A product/warehouse reorder policy as returned by the planning API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    product_id: uuid.UUID
    warehouse_id: uuid.UUID
    reorder_point: Decimal | None
    safety_stock: Decimal
    moq: Decimal
    order_multiple: Decimal | None
    lead_time_days: int | None
    planning_method: PlanningMethod
    # Derived by the route presenter: a MANUAL policy without a reorder
    # point is incomplete. The effective reorder point is derived at read
    # time (chunk 2): MANUAL uses the stored point; CALCULATED uses
    # safety stock + forecast daily demand x lead time, flagged when the
    # inputs are missing. ``actual_lead_time_days`` is display-only.
    is_incomplete: bool = False
    effective_reorder_point: Decimal | None = None
    rop_flags: list[str] = []
    actual_lead_time_days: Decimal | None = None
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ProductWarehousePolicyUpdateRequest(BaseModel):
    """Change planning values; omitted fields are unchanged.

    A field sent as explicit null clears it (``reorder_point``,
    ``order_multiple``, ``lead_time_days``) except where the service
    rejects nulls (``safety_stock``, ``moq``, ``planning_method`` are
    NOT NULL columns). Mode-switch rules are enforced by
    ``ProductWarehouseService.update_planning_values``.
    """

    reorder_point: Decimal | None = None
    safety_stock: Decimal | None = None
    moq: Decimal | None = None
    order_multiple: Decimal | None = None
    lead_time_days: int | None = None
    planning_method: PlanningMethod | None = None


class ForecastOut(BaseModel):
    """One demand forecast row."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    product_id: uuid.UUID
    warehouse_id: uuid.UUID
    period_type: ForecastPeriodType
    period_start: date
    quantity: Decimal
    confidence: int | None
    source: ForecastSource
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ForecastUpsertRequest(BaseModel):
    """Create or update the live forecast for its unique key (P2I-01)."""

    product_id: uuid.UUID
    warehouse_id: uuid.UUID
    period_type: ForecastPeriodType
    period_start: date
    quantity: Decimal
    confidence: int | None = None
    source: ForecastSource


class ForecastUpdateRequest(BaseModel):
    """Patch quantity/confidence/source; omitted fields are unchanged."""

    quantity: Decimal | None = None
    confidence: int | None = None
    source: ForecastSource | None = None


class ForecastImportRejectedOut(BaseModel):
    row: int
    message: str


class ForecastImportOut(BaseModel):
    created: int
    updated: int
    unchanged: int
    rejected: list[ForecastImportRejectedOut]


class ForecastAccuracyOut(BaseModel):
    product_id: uuid.UUID
    product_code: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    period_type: ForecastPeriodType
    period_start: date
    forecast_quantity: Decimal
    actual_quantity: Decimal
    accuracy: Decimal | None


class ReorderSuggestionOut(BaseModel):
    """A generated suggestion with its full input snapshot (P2I-11)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    product_id: uuid.UUID
    warehouse_id: uuid.UUID
    supplier_id: uuid.UUID | None
    status: SuggestionStatus
    suppression_reason: SuppressionReason | None
    sellable_on_hand: Decimal
    allocated: Decimal
    backordered: Decimal
    committed: Decimal
    on_order: Decimal
    inventory_position: Decimal
    rop_used: Decimal | None
    safety_stock: Decimal
    moq: Decimal
    order_multiple: Decimal | None
    lead_time_days: int | None
    forecast_period_type: ForecastPeriodType | None
    forecast_period_start: date | None
    forecast_quantity: Decimal | None
    recommended_qty: Decimal | None
    generated_at: datetime
    generated_by: str
    horizon_as_at: date
    # Derived by the route presenter from the stored snapshot.
    available: Decimal = Decimal("0")
    no_supplier: bool = False
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class SuggestionGenerateRequest(BaseModel):
    warehouse_id: uuid.UUID | None = None
    supplier_id: uuid.UUID | None = None


class SuggestionGenerateOut(BaseModel):
    horizon_as_at: date
    open: int
    suppressed: int
    deleted_stale: int
    skipped_no_rop: int
