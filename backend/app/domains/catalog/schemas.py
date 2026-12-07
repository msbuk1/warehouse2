"""Pydantic request and response models for catalog endpoints."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

LotPolicy = Literal["FEFO", "FIFO"]


class UomOut(BaseModel):
    """A unit of measure as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    description: str
    precision: int
    base_uom_id: uuid.UUID | None
    conversion_factor: Decimal | None
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class UomCreateRequest(BaseModel):
    """Create a unit of measure."""

    code: str = Field(min_length=1, max_length=20)
    description: str = Field(min_length=1, max_length=200)
    precision: int = Field(ge=0, le=4)
    base_uom_id: uuid.UUID | None = None
    conversion_factor: Decimal | None = Field(default=None, gt=0)


class UomUpdateRequest(BaseModel):
    """Change an editable unit-of-measure field."""

    description: str | None = Field(default=None, min_length=1, max_length=200)
    precision: int | None = Field(default=None, ge=0, le=4)
    base_uom_id: uuid.UUID | None = None
    conversion_factor: Decimal | None = Field(default=None, gt=0)
    is_active: bool | None = None


class QuantityValidationRequest(BaseModel):
    """Validate a quantity against the UoM precision (X-04)."""

    value: Decimal


class QuantityValidationOut(BaseModel):
    """The canonical quantity and the precision it was checked against."""

    value: Decimal
    precision: int
    uom: str


class ProductOut(BaseModel):
    """A product as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    sku: str
    description: str
    category: str | None
    uom_id: uuid.UUID
    retail_price: Decimal
    wac: Decimal
    lead_time_days: int
    unit_weight_kg: Decimal
    unit_volume_m3: Decimal
    lot_tracked: bool
    lot_policy: LotPolicy | None
    serial_tracked: bool
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ProductCreateRequest(BaseModel):
    """Create a product."""

    sku: str = Field(min_length=1, max_length=40)
    description: str = Field(min_length=1, max_length=200)
    category: str | None = Field(default=None, max_length=50)
    uom_id: uuid.UUID
    retail_price: Decimal = Field(default=Decimal("0"), ge=0)
    lead_time_days: int = Field(default=1, gt=0)
    unit_weight_kg: Decimal = Field(default=Decimal("0"), ge=0)
    unit_volume_m3: Decimal = Field(default=Decimal("0"), ge=0)
    lot_tracked: bool = False
    lot_policy: LotPolicy | None = None
    serial_tracked: bool = False
    is_active: bool = True


class ProductUpdateRequest(BaseModel):
    """Change an editable product field; omitted fields are unchanged."""

    sku: str | None = Field(default=None, min_length=1, max_length=40)
    description: str | None = Field(default=None, min_length=1, max_length=200)
    category: str | None = Field(default=None, max_length=50)
    uom_id: uuid.UUID | None = None
    retail_price: Decimal | None = Field(default=None, ge=0)
    lead_time_days: int | None = Field(default=None, gt=0)
    unit_weight_kg: Decimal | None = Field(default=None, ge=0)
    unit_volume_m3: Decimal | None = Field(default=None, ge=0)
    lot_tracked: bool | None = None
    lot_policy: LotPolicy | None = None
    serial_tracked: bool | None = None
    is_active: bool | None = None
