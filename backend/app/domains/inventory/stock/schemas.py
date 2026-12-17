"""Pydantic request and response models for stock endpoints (feature 07)."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

MovementType = Literal["IN", "OUT", "MOVE"]
DocumentType = Literal["IN", "OUT", "MOVE", "ADJUST"]
DocumentStatus = Literal["POSTED", "REVERSED"]


class StockMovementLineRequest(BaseModel):
    """One IN/OUT line (``location_id``) or MOVE line (source/destination)."""

    product_id: uuid.UUID
    location_id: uuid.UUID | None = None
    source_location_id: uuid.UUID | None = None
    destination_location_id: uuid.UUID | None = None
    quantity: Decimal = Field(gt=0)
    unit_cost: Decimal | None = Field(default=None, ge=0)
    lot_id: uuid.UUID | None = None
    lot_number: str | None = Field(default=None, max_length=100)
    expiry_date: date | None = None
    serial_number: str | None = Field(default=None, max_length=100)
    supplier_id: uuid.UUID | None = None
    received_date: date | None = None
    dimensions: dict[str, Any] | list[dict[str, Any]] | None = None


class StockMovementRequest(BaseModel):
    """Post an IN, OUT or intra-warehouse MOVE document.

    ``lot_override`` with ``lot_override_reason`` requests the audited
    supervisor override for issuing a blocked lot (P2I-32); the caller
    must hold ``inventory:lot:override`` and the reason is mandatory.
    """

    movement_type: MovementType
    warehouse_id: uuid.UUID
    source_type: str | None = Field(default=None, max_length=30)
    source_id: str | None = Field(default=None, max_length=100)
    lines: list[StockMovementLineRequest] = Field(min_length=1)
    capacity_override: bool = Field(default=False)
    lot_override: bool = Field(default=False)
    lot_override_reason: str | None = Field(default=None, max_length=255)


class StockTransferRequest(BaseModel):
    """Post an inter-warehouse MOVE; ``warehouse_id`` is the source warehouse."""

    warehouse_id: uuid.UUID
    source_type: str | None = Field(default=None, max_length=30)
    source_id: str | None = Field(default=None, max_length=100)
    lines: list[StockMovementLineRequest] = Field(min_length=1)
    capacity_override: bool = Field(default=False)


class StockAdjustmentLineRequest(BaseModel):
    """One adjustment line carrying an absolute counted quantity."""

    product_id: uuid.UUID
    location_id: uuid.UUID
    counted_quantity: Decimal = Field(ge=0)
    lot_id: uuid.UUID | None = None
    dimensions: dict[str, Any] | list[dict[str, Any]] | None = None


class StockAdjustmentRequest(BaseModel):
    """Post an ADJUST document; ``reason`` is required by the service."""

    warehouse_id: uuid.UUID
    reason: str | None = Field(default=None, max_length=255)
    source_type: str | None = Field(default=None, max_length=30)
    source_id: str | None = Field(default=None, max_length=100)
    lines: list[StockAdjustmentLineRequest] = Field(min_length=1)


class StockDimensionOut(BaseModel):
    """One resolved accounting dimension on a stock document line."""

    model_config = ConfigDict(from_attributes=True)

    dimension_id: uuid.UUID
    dimension_code: str
    dimension_name: str
    value_id: uuid.UUID
    value_code: str
    value_name: str


class StockDocumentLineOut(BaseModel):
    """A posted stock document line."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    product_id: uuid.UUID
    source_location_id: uuid.UUID | None
    destination_location_id: uuid.UUID | None
    quantity: Decimal
    counted_quantity: Decimal | None
    unit_cost: Decimal | None
    lot_id: uuid.UUID | None
    dimensions: list[StockDimensionOut]


class StockDocumentOut(BaseModel):
    """A posted (immutable) stock document with its lines."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_number: str
    document_type: DocumentType
    status: DocumentStatus
    warehouse_id: uuid.UUID
    source_type: str | None
    source_id: str | None
    source_document_number: str | None = None
    reason: str | None
    reverses_id: uuid.UUID | None
    reversed_by_id: uuid.UUID | None
    journal_entry_id: uuid.UUID | None
    version: int
    created_by: str
    created_at: datetime
    updated_at: datetime
    lines: list[StockDocumentLineOut]


class BalanceOut(BaseModel):
    """One stock-on-hand row: on-hand, allocated and available separately."""

    product_id: uuid.UUID
    sku: str
    product_name: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    location_id: uuid.UUID
    location_code: str
    location_type: str
    on_hand: Decimal
    allocated: Decimal
    available: Decimal


class StockLogOut(BaseModel):
    """One append-only stock log row."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    product_id: uuid.UUID
    location_id: uuid.UUID
    lot_id: uuid.UUID | None
    quantity_delta: Decimal
    movement_type: Literal["IN", "OUT", "MOVE", "ADJUST"]
    stock_document_id: uuid.UUID
    stock_document_line_id: uuid.UUID | None
    unit_cost: Decimal | None
    source_type: str | None
    source_id: str | None
    created_by: str
    created_at: datetime


class ValuationRowOut(BaseModel):
    """One valuation row at on-hand x WAC; negatives are flagged."""

    product_id: uuid.UUID
    sku: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    location_id: uuid.UUID
    location_code: str
    location_type: str
    on_hand: Decimal
    allocated: Decimal
    wac: Decimal
    value: Decimal
    negative_quantity: bool


class ValuationOut(BaseModel):
    """Valuation rows plus the total (sum of the rounded row values)."""

    rows: list[ValuationRowOut]
    total: Decimal


class StockReverseRequest(BaseModel):
    """Reverse a posted stock document; no body fields are needed."""

    reason: str | None = Field(default=None, max_length=255)


__all__ = [
    "BalanceOut",
    "StockAdjustmentLineRequest",
    "StockAdjustmentRequest",
    "StockDimensionOut",
    "StockDocumentLineOut",
    "StockDocumentOut",
    "StockLogOut",
    "StockMovementLineRequest",
    "StockMovementRequest",
    "StockReverseRequest",
    "StockTransferRequest",
    "ValuationOut",
    "ValuationRowOut",
]
