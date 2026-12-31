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


class ProductCategoryOut(BaseModel):
    """A product category as returned by the API (ADR 0056: code is the key)."""

    model_config = ConfigDict(from_attributes=True)

    code: str
    name: str
    description: str | None
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ProductCategoryCreateRequest(BaseModel):
    """Create a product category."""

    code: str = Field(min_length=1, max_length=10)
    name: str = Field(min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=200)
    is_active: bool = True


class ProductCategoryUpdateRequest(BaseModel):
    """Change an editable product-category field; omitted fields are unchanged."""

    code: str | None = Field(default=None, min_length=1, max_length=10)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=200)
    is_active: bool | None = None


class ProductTypeOut(BaseModel):
    """A product type as returned by the API (ADR 0056: code is the key)."""

    model_config = ConfigDict(from_attributes=True)

    code: str
    name: str
    requires_refrigeration: bool
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ProductTypeCreateRequest(BaseModel):
    """Create a product type."""

    code: str = Field(min_length=1, max_length=20)
    name: str = Field(min_length=1, max_length=100)
    requires_refrigeration: bool = False
    is_active: bool = True


class ProductTypeUpdateRequest(BaseModel):
    """Change an editable product-type field; omitted fields are unchanged."""

    code: str | None = Field(default=None, min_length=1, max_length=20)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    requires_refrigeration: bool | None = None
    is_active: bool | None = None


class ProductOut(BaseModel):
    """A product as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    sku: str
    description: str
    category_code: str
    category_name: str
    type_code: str
    type_name: str
    uom_id: uuid.UUID
    retail_price: Decimal
    wac: Decimal
    lead_time_days: int
    net_weight_kg: Decimal
    gross_weight_kg: Decimal
    unit_volume_m3: Decimal
    lot_tracked: bool
    lot_policy: LotPolicy | None
    serial_tracked: bool
    expiry_tracked: bool
    sales_uom_id: uuid.UUID | None
    sales_uom_conversion: Decimal | None
    vat_code_id: uuid.UUID | None
    default_supplier_id: uuid.UUID | None = None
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
    category_code: str = Field(min_length=1, max_length=10)
    type_code: str = Field(min_length=1, max_length=20)
    uom_id: uuid.UUID
    retail_price: Decimal = Field(default=Decimal("0"), ge=0)
    lead_time_days: int = Field(default=1, gt=0)
    net_weight_kg: Decimal = Field(default=Decimal("0"), ge=0, max_digits=18, decimal_places=3)
    gross_weight_kg: Decimal = Field(default=Decimal("0"), ge=0, max_digits=18, decimal_places=3)
    unit_volume_m3: Decimal = Field(default=Decimal("0"), ge=0, max_digits=18, decimal_places=3)
    lot_tracked: bool = False
    lot_policy: LotPolicy | None = None
    serial_tracked: bool = False
    expiry_tracked: bool = False
    sales_uom_id: uuid.UUID | None = None
    sales_uom_conversion: Decimal | None = Field(default=None, gt=0, decimal_places=4)
    vat_code_id: uuid.UUID | None = None
    is_active: bool = True


class ProductUpdateRequest(BaseModel):
    """Change an editable product field; omitted fields are unchanged."""

    sku: str | None = Field(default=None, min_length=1, max_length=40)
    description: str | None = Field(default=None, min_length=1, max_length=200)
    category_code: str | None = Field(default=None, min_length=1, max_length=10)
    type_code: str | None = Field(default=None, min_length=1, max_length=20)
    uom_id: uuid.UUID | None = None
    retail_price: Decimal | None = Field(default=None, ge=0)
    lead_time_days: int | None = Field(default=None, gt=0)
    net_weight_kg: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=3)
    gross_weight_kg: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=3)
    unit_volume_m3: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=3)
    lot_tracked: bool | None = None
    lot_policy: LotPolicy | None = None
    serial_tracked: bool | None = None
    expiry_tracked: bool | None = None
    sales_uom_id: uuid.UUID | None = None
    sales_uom_conversion: Decimal | None = Field(default=None, gt=0, decimal_places=4)
    vat_code_id: uuid.UUID | None = None
    is_active: bool | None = None


class ProductBarcodeOut(BaseModel):
    """A product barcode as returned by the API (P2I-37)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    product_id: uuid.UUID
    barcode: str
    uom_id: uuid.UUID | None
    is_primary: bool
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ProductBarcodeCreateRequest(BaseModel):
    """Attach a barcode to a product."""

    barcode: str = Field(min_length=1, max_length=100)
    uom_id: uuid.UUID | None = None
    is_primary: bool = False


class BarcodeLookupOut(BaseModel):
    """The product a scanned barcode resolves to (P2I-37)."""

    barcode_id: uuid.UUID
    barcode: str
    barcode_uom_id: uuid.UUID | None
    is_primary: bool
    product_id: uuid.UUID
    sku: str
    description: str
    product_uom_id: uuid.UUID


class ItemSupplierOut(BaseModel):
    """A product/supplier link as returned by the API (P2I-36)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    product_id: uuid.UUID
    supplier_id: uuid.UUID
    supplier_part_number: str | None
    lead_time_days: int | None
    unit_cost: Decimal | None
    currency_code: str
    moq: Decimal | None
    order_multiple: Decimal | None
    incoterm_code: str | None
    incoterm_version: str | None
    incoterm_location: str | None
    is_default: bool
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class SupplierItemOut(ItemSupplierOut):
    """A supplier item with the names a list needs (SIT-01)."""

    product_sku: str
    product_description: str
    supplier_code: str
    supplier_name: str
    # Other products of this supplier with the same part number: allowed, but a
    # warning, because one bought part can be stocked in two ways.
    repeated_part_number_skus: list[str]


class ItemSupplierCreateRequest(BaseModel):
    """Link a supplier to a product."""

    supplier_id: uuid.UUID
    supplier_part_number: str | None = Field(default=None, max_length=50)
    lead_time_days: int | None = Field(default=None, ge=0)
    # Needs catalog:supplier-price:edit (SIT-07).
    unit_cost: Decimal | None = Field(default=None, ge=0, decimal_places=4)
    moq: Decimal | None = Field(default=None, ge=0, decimal_places=4)
    order_multiple: Decimal | None = Field(default=None, gt=0, decimal_places=4)
    # Blank uses the supplier's own terms.
    # The three change together: sending any one of them replaces all three.
    incoterm_code: str | None = Field(default=None, max_length=3)
    incoterm_version: str | None = Field(default=None, max_length=4)
    incoterm_location: str | None = Field(default=None, max_length=100)
    is_default: bool = False
    is_active: bool = True


class SupplierItemCreateRequest(ItemSupplierCreateRequest):
    """Create a supplier item for any product."""

    product_id: uuid.UUID


class ItemSupplierUpdateRequest(BaseModel):
    """Change a supplier item: a null clears a field, a field left out is unchanged."""

    supplier_part_number: str | None = Field(default=None, max_length=50)
    lead_time_days: int | None = Field(default=None, ge=0)
    # Changing or clearing it needs catalog:supplier-price:edit (SIT-07).
    unit_cost: Decimal | None = Field(default=None, ge=0, decimal_places=4)
    moq: Decimal | None = Field(default=None, ge=0, decimal_places=4)
    order_multiple: Decimal | None = Field(default=None, gt=0, decimal_places=4)
    # Blank uses the supplier's own terms.
    # The three change together: sending any one of them replaces all three.
    incoterm_code: str | None = Field(default=None, max_length=3)
    incoterm_version: str | None = Field(default=None, max_length=4)
    incoterm_location: str | None = Field(default=None, max_length=100)
    is_default: bool | None = None
    is_active: bool | None = None
