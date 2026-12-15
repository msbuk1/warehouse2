"""Pydantic models for the planning policy endpoints (feature 18 chunk 1)."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict

PlanningMethod = Literal["MANUAL", "CALCULATED"]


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
    # point is incomplete (generation skips it; chunk 2). Calculated-mode
    # completeness is judged when the effective reorder point is derived.
    is_incomplete: bool = False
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
