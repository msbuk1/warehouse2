"""Pydantic models for the stock-count endpoints (feature 20).

The ``*Out`` payloads are built by the single blind presenter in
``routes.py``: while the actor lacks ``inventory:count:approve`` and the
session has not been submitted, every snapshot-derived quantity is null.
Inside the service the ORM rows always carry the real values; only the
governing API payloads are blinded.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

StockCountStatus = Literal["DRAFT", "COUNTING", "SUBMITTED", "APPROVED", "POSTED", "CANCELLED"]


class StockCountOut(BaseModel):
    """One stock-count session as presented to the API (blind-aware)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_number: str
    warehouse_id: uuid.UUID
    warehouse_code: str | None = None
    status: StockCountStatus
    scope_location_ids: list[uuid.UUID]
    scope_product_ids: list[uuid.UUID] | None
    snapshot_at: datetime | None
    submitted_at: datetime | None
    approval_id: uuid.UUID | None
    stock_document_id: uuid.UUID | None
    # Null while blind (see routes presenter), otherwise the frozen sum.
    variance_value_at_submit: Decimal | None
    counted_line_count: int = 0
    blank_line_count: int = 0
    # Populated only on the POST /post response: blank lines that were
    # skipped (counted as nothing, never as zero).
    skipped_blank_line_ids: list[uuid.UUID] = []
    cancelled_by: str | None
    cancelled_by_user_id: uuid.UUID | None
    cancelled_at: datetime | None
    cancellation_reason: str | None
    version: int
    created_by: str
    created_by_user_id: uuid.UUID | None
    updated_by: str
    created_at: datetime
    updated_at: datetime


class StockCountLineOut(BaseModel):
    """One count line as presented to the API (blind-aware)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    stock_count_id: uuid.UUID
    product_id: uuid.UUID
    product_sku: str | None = None
    product_description: str | None = None
    location_id: uuid.UUID
    location_code: str | None = None
    lot_id: uuid.UUID | None
    lot_number: str | None = None
    serial_number: str | None = None
    # Null while blind (see routes presenter).
    snapshot_qty: Decimal | None
    counted_quantity: Decimal | None
    note: str | None
    counted_by: str | None
    counted_by_user_id: uuid.UUID | None
    counted_at: datetime | None
    expected_at_submit: Decimal | None
    variance_at_submit: Decimal | None
    variance_value_at_submit: Decimal | None
    expected_at_posting: Decimal | None
    variance_at_posting: Decimal | None
    allocated_at_submit: Decimal | None
    allocated_exceeds_counted: bool = False
    version: int
    created_at: datetime
    updated_at: datetime


class StockCountCreateRequest(BaseModel):
    """Open a count in DRAFT; omitted scope means sellable locations / all products."""

    warehouse_id: uuid.UUID
    scope_location_ids: list[uuid.UUID] | None = None
    scope_product_ids: list[uuid.UUID] | None = None


class StockCountPatchRequest(BaseModel):
    """DRAFT-only scope changes (the warehouse is immutable); omitted = unchanged."""

    warehouse_id: uuid.UUID | None = None
    scope_location_ids: list[uuid.UUID] | None = None
    scope_product_ids: list[uuid.UUID] | None = None


class StockCountLinePutRequest(BaseModel):
    """Enter or overwrite one counted quantity (audited when another user recounts)."""

    counted_quantity: Decimal
    note: str | None = Field(default=None, max_length=500)


class StockCountLineAddRequest(BaseModel):
    """Add a found-stock line at snapshot zero; optionally count it in the same call."""

    product_id: uuid.UUID
    location_id: uuid.UUID
    lot_id: uuid.UUID | None = None
    counted_quantity: Decimal | None = None
    note: str | None = Field(default=None, max_length=500)


class StockCountSubmitRequest(BaseModel):
    """Submit for approval; ``reason`` becomes the approval request reason."""

    reason: str | None = Field(default=None, max_length=500)


class StockCountDecisionRequest(BaseModel):
    """Approve or reject through the wrapper endpoints (re-authenticated)."""

    reason: str = Field(min_length=3, max_length=500)


class StockCountCancelRequest(BaseModel):
    """Cancel before posting; the reason is stamped on the session."""

    reason: str = Field(min_length=1, max_length=500)


class StockCountPostRequest(BaseModel):
    """Post the approved variance; ``reason`` defaults to the count number."""

    reason: str | None = None
