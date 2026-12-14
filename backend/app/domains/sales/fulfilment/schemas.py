"""Pydantic request/response models for allocation and shipment endpoints (feature 16).

Quantities on the wire for allocations, picks and shipments are stock-UoM
quantities (sales quantities convert through the SO line's snapshotted
O2C-38 conversion inside the services). Request models forbid extra fields.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import PageMeta


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


# -- allocations -------------------------------------------------------------------


class AllocationOut(BaseModel):
    """One allocation row with location/lot display fields and derived line state."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    sales_order_id: uuid.UUID
    sales_order_line_id: uuid.UUID
    line_number: int | None = None
    product_id: uuid.UUID
    warehouse_id: uuid.UUID
    location_id: uuid.UUID
    location_code: str | None = None
    lot_id: uuid.UUID | None
    lot_number: str | None
    serial_number: str | None
    quantity: Decimal
    state: str
    line_allocation_state: str | None = None
    created_by: str
    created_at: datetime
    released_at: datetime | None
    released_by: str | None
    fulfilled_at: datetime | None
    fulfilled_by: str | None


class AllocationPageOut(BaseModel):
    data: list[AllocationOut]
    pagination: PageMeta


class AllocationLineResultOut(_StrictModel):
    """Per-line allocation outcome (stock quantities)."""

    line_id: uuid.UUID
    line_number: int
    requested_quantity: Decimal
    allocated_quantity: Decimal
    shortfall_quantity: Decimal


class AllocationRunOut(_StrictModel):
    """Outcome of a manual allocate run for one sales order."""

    sales_order_id: uuid.UUID
    version: int | None = None
    results: list[AllocationLineResultOut] = Field(default_factory=list)


class AllocationReleaseRequest(_StrictModel):
    """Release body; the release itself needs no extra input today."""

    reason: str | None = Field(default=None, max_length=500)


# -- shipments ----------------------------------------------------------------------


class ShipmentCreateRequest(_StrictModel):
    """Create shipment(s) from a sales order's ACTIVE allocations."""

    sales_order_id: uuid.UUID
    warehouse_id: uuid.UUID | None = None


class PickLineRequest(_StrictModel):
    shipment_line_id: uuid.UUID
    quantity_picked: Decimal = Field(ge=0)
    short_pick_reason: str | None = Field(default=None, max_length=500)
    barcode: str | None = Field(default=None, max_length=100)


class PickRequest(_StrictModel):
    lines: list[PickLineRequest] = Field(min_length=1)


class PackageRequest(_StrictModel):
    weight_kg: Decimal = Field(gt=0)
    length_m: Decimal | None = Field(default=None, ge=0)
    width_m: Decimal | None = Field(default=None, ge=0)
    height_m: Decimal | None = Field(default=None, ge=0)
    dimensions_text: str | None = Field(default=None, max_length=200)


class PackagesRequest(_StrictModel):
    packages: list[PackageRequest] = Field(min_length=1)


class DispatchRequest(_StrictModel):
    carrier: str | None = Field(default=None, max_length=100)
    tracking_number: str | None = Field(default=None, max_length=100)
    dispatch_date: date | None = None


class ShipmentLineOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    sales_order_id: uuid.UUID
    sales_order_line_id: uuid.UUID
    sales_order_allocation_id: uuid.UUID
    product_id: uuid.UUID
    product_sku: str
    product_type_code: str
    quantity_allocated: Decimal
    quantity_picked: Decimal | None
    quantity_shipped: Decimal | None
    short_pick_reason: str | None
    scanned_barcode: str | None
    stock_document_line_id: uuid.UUID | None


class ShipmentPackageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    package_index: int
    weight_kg: Decimal
    length_m: Decimal | None
    width_m: Decimal | None
    height_m: Decimal | None
    dimensions_text: str | None


class ShipmentChargeOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    charge_definition_id: uuid.UUID | None
    definition_code: str
    definition_name: str | None
    side: str
    basis: str
    applies_per: str
    rate: Decimal
    basis_quantity: Decimal
    amount: Decimal
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal | None
    account_role: str
    source_charge_id: uuid.UUID | None
    source_fulfilment_type: str | None
    source_fulfilment_id: str | None


class ShipmentOut(BaseModel):
    """One shipment with lines, packages and charges; invoiceable is derived."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    status: str
    version: int
    sales_order_id: uuid.UUID
    customer_id: uuid.UUID | None
    customer_name: str | None
    warehouse_id: uuid.UUID
    warehouse_code: str | None
    carrier: str | None
    tracking_number: str | None
    dispatch_date: date | None
    delivery_address_line1: str | None
    delivery_address_line2: str | None
    delivery_city: str | None
    delivery_county: str | None
    delivery_postcode: str | None
    delivery_country_code: str | None
    stock_document_id: uuid.UUID | None
    journal_entry_id: uuid.UUID | None
    is_invoiceable: bool
    dispatched_at: datetime | None
    dispatched_by: str | None
    created_by: str
    created_at: datetime
    updated_at: datetime
    lines: list[ShipmentLineOut] = Field(default_factory=list)
    packages: list[ShipmentPackageOut] = Field(default_factory=list)
    charges: list[ShipmentChargeOut] = Field(default_factory=list)


class ShipmentListOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_number: str
    status: str
    version: int
    sales_order_id: uuid.UUID
    customer_name: str | None
    warehouse_id: uuid.UUID
    warehouse_code: str | None
    carrier: str | None
    tracking_number: str | None
    dispatch_date: date | None
    stock_document_id: uuid.UUID | None
    journal_entry_id: uuid.UUID | None
    is_invoiceable: bool
    created_at: datetime
    updated_at: datetime


class ShipmentPageOut(BaseModel):
    data: list[ShipmentListOut]
    pagination: PageMeta


class ShipmentCreateOut(BaseModel):
    """Shipments created by one command (one per warehouse, O2C-25)."""

    data: list[ShipmentOut] = Field(default_factory=list)


__all__: list[str] = [
    "AllocationLineResultOut",
    "AllocationOut",
    "AllocationPageOut",
    "AllocationReleaseRequest",
    "AllocationRunOut",
    "DispatchRequest",
    "PackageRequest",
    "PackagesRequest",
    "PickLineRequest",
    "PickRequest",
    "ShipmentChargeOut",
    "ShipmentCreateOut",
    "ShipmentCreateRequest",
    "ShipmentLineOut",
    "ShipmentListOut",
    "ShipmentOut",
    "ShipmentPackageOut",
    "ShipmentPageOut",
]
