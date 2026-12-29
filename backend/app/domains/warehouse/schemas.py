"""Pydantic request and response models for warehouse and location endpoints."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.domains.warehouse.models import GOODS_IN_INSTRUCTIONS_MAX_LENGTH

LocationType = Literal["STANDARD", "BULK", "PICKING", "STAGING", "DAMAGED", "QC_HOLD", "IN_TRANSIT"]


class WarehouseOut(BaseModel):
    """A warehouse as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    address: str | None
    goods_in_instructions: str | None
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class WarehouseCreateRequest(BaseModel):
    """Create a warehouse."""

    code: str = Field(min_length=1, max_length=30)
    name: str = Field(min_length=1, max_length=100)
    address: str | None = Field(default=None, max_length=1000)
    goods_in_instructions: str | None = Field(
        default=None, max_length=GOODS_IN_INSTRUCTIONS_MAX_LENGTH
    )
    is_active: bool = True


class WarehouseUpdateRequest(BaseModel):
    """Change an editable warehouse field; omitted fields are unchanged."""

    code: str | None = Field(default=None, min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    address: str | None = Field(default=None, max_length=1000)
    goods_in_instructions: str | None = Field(
        default=None, max_length=GOODS_IN_INSTRUCTIONS_MAX_LENGTH
    )
    is_active: bool | None = None


class LocationOut(BaseModel):
    """A location as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    warehouse_id: uuid.UUID
    code: str
    name: str | None
    zone: str | None
    rack: str | None
    shelf: str | None
    capacity_weight_kg: Decimal | None
    capacity_volume_m3: Decimal | None
    location_type: LocationType
    is_virtual: bool
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class LocationCreateRequest(BaseModel):
    """Create a location inside a warehouse."""

    warehouse_id: uuid.UUID
    code: str = Field(min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    zone: str | None = Field(default=None, min_length=1, max_length=20)
    rack: str | None = Field(default=None, min_length=1, max_length=20)
    shelf: str | None = Field(default=None, min_length=1, max_length=20)
    capacity_weight_kg: Decimal | None = Field(default=None, ge=0)
    capacity_volume_m3: Decimal | None = Field(default=None, ge=0)
    location_type: LocationType | None = None
    is_virtual: bool = False
    is_active: bool = True


class LocationUpdateRequest(BaseModel):
    """Change an editable location field; omitted fields are unchanged.

    ``code`` may be sent unchanged, but a different code is rejected with 409
    because location codes are immutable after creation.
    """

    code: str | None = Field(default=None, min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    zone: str | None = Field(default=None, min_length=1, max_length=20)
    rack: str | None = Field(default=None, min_length=1, max_length=20)
    shelf: str | None = Field(default=None, min_length=1, max_length=20)
    capacity_weight_kg: Decimal | None = Field(default=None, ge=0)
    capacity_volume_m3: Decimal | None = Field(default=None, ge=0)
    location_type: LocationType | None = None
    is_virtual: bool | None = None
    is_active: bool | None = None


class ProductWarehouseOut(BaseModel):
    """A product/warehouse link."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    product_id: uuid.UUID
    warehouse_id: uuid.UUID
    allow_negative_stock: bool
    default_location_id: uuid.UUID | None
    # Derived from the default Location row by the route presenter; null
    # when there is no default location (or it no longer resolves).
    default_location_code: str | None = None
    default_location_name: str | None = None
    # Planning values (feature 18, P2I-03); written only through the
    # planning policy endpoints, never the product-warehouse PATCH.
    reorder_point: Decimal | None
    safety_stock: Decimal
    moq: Decimal
    order_multiple: Decimal | None
    lead_time_days: int | None
    planning_method: str
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ProductWarehouseCreateRequest(BaseModel):
    """Link a product to a warehouse."""

    product_id: uuid.UUID
    warehouse_id: uuid.UUID
    # Nullable-with-None-default (not ``= False``) so generated clients treat
    # it as optional; the service coerces None to the server default False.
    allow_negative_stock: bool | None = None
    default_location_id: uuid.UUID | None = None


class ProductWarehouseUpdateRequest(BaseModel):
    """Change an editable product/warehouse field; omitted fields are unchanged.

    ``default_location_id`` may be sent as null (with the field present) to
    clear the default location.
    """

    allow_negative_stock: bool | None = None
    default_location_id: uuid.UUID | None = None
