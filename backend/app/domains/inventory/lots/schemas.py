"""Pydantic request and response models for lot endpoints (feature 08)."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

LotStatus = Literal["SELLABLE", "QC_HOLD", "EXPIRED", "BLOCKED"]


class LotCreateRequest(BaseModel):
    """Create one lot or serial record for a tracked product (P2I-27/30)."""

    product_id: uuid.UUID
    lot_number: str | None = Field(default=None, max_length=100)
    serial_number: str | None = Field(default=None, max_length=100)
    expiry_date: date | None = None
    supplier_id: uuid.UUID | None = None
    received_date: date | None = None
    status: LotStatus = "SELLABLE"


class LotStatusUpdateRequest(BaseModel):
    """Change a lot's status (hold, release, block, expire) with If-Match."""

    status: LotStatus


class LotBalanceOut(BaseModel):
    """One lot balance row: quantity of the lot at one location."""

    id: uuid.UUID
    lot_id: uuid.UUID
    location_id: uuid.UUID
    location_code: str | None = None
    warehouse_id: uuid.UUID | None = None
    warehouse_code: str | None = None
    qty: Decimal


class LotOut(BaseModel):
    """One lot/serial master record."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    product_id: uuid.UUID
    lot_number: str | None
    serial_number: str | None
    expiry_date: date | None
    supplier_id: uuid.UUID | None
    received_date: date
    status: LotStatus
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class LotDetailOut(LotOut):
    """A lot/serial record with its per-location balances."""

    balances: list[LotBalanceOut] = Field(default_factory=list)


class TraceDocumentOut(BaseModel):
    """One stock document touching the traced lot/serial."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_number: str
    document_type: str
    status: str
    warehouse_id: uuid.UUID
    source_type: str | None
    source_id: str | None
    reverses_id: uuid.UUID | None
    created_by: str
    created_at: datetime


class TraceMovementOut(BaseModel):
    """One stock log movement of the traced lot/serial, oldest first."""

    id: uuid.UUID
    movement_type: str
    quantity_delta: Decimal
    location_id: uuid.UUID
    location_code: str | None = None
    lot_id: uuid.UUID | None = None
    stock_document_id: uuid.UUID
    document_number: str | None = None
    source_type: str | None = None
    source_id: str | None = None
    unit_cost: Decimal | None = None
    created_by: str
    created_at: datetime


class LotTraceOut(BaseModel):
    """Forward/backward trace for one lot or serial (P2I-33).

    ``documents`` are the distinct stock documents that moved the lot
    (receipts are the IN documents -- the backward origin of the trace) and
    ``movements`` are the chronological stock log rows behind them; the
    OUT/MOVE movements are the forward path, carrying the caller's
    ``source_type``/``source_id`` (shipment links arrive with feature 16).
    """

    lot: LotOut
    balances: list[LotBalanceOut]
    documents: list[TraceDocumentOut]
    movements: list[TraceMovementOut]


class ReconciliationRowOut(BaseModel):
    """One product/location where lot balances disagree with inventory."""

    product_id: uuid.UUID
    sku: str
    location_id: uuid.UUID
    location_code: str
    inventory_on_hand: Decimal
    lot_on_hand: Decimal
    difference: Decimal


class ReconciliationOut(BaseModel):
    """Lot-vs-inventory reconciliation report (P2I-34)."""

    rows: list[ReconciliationRowOut]
    checked: int
    mismatches: int


__all__ = [
    "LotBalanceOut",
    "LotCreateRequest",
    "LotDetailOut",
    "LotOut",
    "LotStatus",
    "LotStatusUpdateRequest",
    "LotTraceOut",
    "ReconciliationOut",
    "ReconciliationRowOut",
    "TraceDocumentOut",
    "TraceMovementOut",
]
