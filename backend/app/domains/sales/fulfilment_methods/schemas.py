"""Pydantic schemas for fulfilment method settings (feature 47 slice 1)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

AllocationMode = Literal["AUTOMATIC", "MANUAL"]
NonStockInvoicing = Literal["STRAIGHT_TO_INVOICE", "WITH_GOODS"]
InvoiceTiming = Literal["ON_DESPATCH", "ON_ACKNOWLEDGEMENT"]


class FulfilmentMethodOut(BaseModel):
    """A fulfilment method as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    is_active: bool
    allocation_mode: str
    ship_complete: bool
    non_stock_invoicing: str
    invoice_timing: str
    despatch_method_id: uuid.UUID | None
    default_warehouse_id: uuid.UUID | None
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class FulfilmentMethodCreateRequest(BaseModel):
    """Create a fulfilment method; omitted settings default to Standard's."""

    code: str = Field(min_length=1, max_length=30)
    name: str = Field(min_length=1, max_length=200)
    allocation_mode: AllocationMode = "AUTOMATIC"
    ship_complete: bool = False
    non_stock_invoicing: NonStockInvoicing = "WITH_GOODS"
    invoice_timing: InvoiceTiming = "ON_DESPATCH"
    despatch_method_id: uuid.UUID | None = None
    default_warehouse_id: uuid.UUID | None = None
    is_active: bool = True


class FulfilmentMethodUpdateRequest(BaseModel):
    """Change an editable fulfilment-method setting; omitted fields are unchanged."""

    name: str | None = Field(default=None, min_length=1, max_length=200)
    allocation_mode: AllocationMode | None = None
    ship_complete: bool | None = None
    non_stock_invoicing: NonStockInvoicing | None = None
    invoice_timing: InvoiceTiming | None = None
    # Supplied null clears the reference; omitted leaves it unchanged.
    despatch_method_id: uuid.UUID | None = None
    default_warehouse_id: uuid.UUID | None = None
    is_active: bool | None = None


class CompanyDefaultFulfilmentMethodUpdateRequest(BaseModel):
    """Pick the company's default fulfilment method for customers with none."""

    fulfilment_method_id: uuid.UUID


__all__ = [
    "CompanyDefaultFulfilmentMethodUpdateRequest",
    "FulfilmentMethodCreateRequest",
    "FulfilmentMethodOut",
    "FulfilmentMethodUpdateRequest",
]
