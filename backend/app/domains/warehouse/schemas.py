"""Pydantic request and response models for warehouse and location endpoints."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field


class WarehouseOut(BaseModel):
    """A warehouse as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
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
    is_active: bool = True


class WarehouseUpdateRequest(BaseModel):
    """Change an editable warehouse field; omitted fields are unchanged."""

    code: str | None = Field(default=None, min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=100)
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
    is_virtual: bool | None = None
    is_active: bool | None = None


class ProductWarehouseOut(BaseModel):
    """A product/warehouse link."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    product_id: uuid.UUID
    warehouse_id: uuid.UUID
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ProductWarehouseCreateRequest(BaseModel):
    """Link a product to a warehouse."""

    product_id: uuid.UUID
    warehouse_id: uuid.UUID
