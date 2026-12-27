"""Field declarations for products (INS-05, feature 40)."""

from __future__ import annotations

from app.domains.catalog.models import Product
from app.domains.catalog.schemas import ProductOut
from app.domains.reporting.field_catalogue import (
    FieldKind,
    FieldSpec,
    RecordLink,
    RecordTypeSpec,
    master_data_fields,
)

PRODUCT_RECORD = RecordTypeSpec(
    key="product",
    label="Product",
    view_name="reporting_products",
    model=Product,
    api_schema=ProductOut,
    view_permission="catalog:product:view",
    fields=(
        FieldSpec("id", "Product ID", FieldKind.ID, view_column="product_id"),
        FieldSpec("sku", "SKU", view_column="product_code"),
        FieldSpec("description", "Description", view_column="product_name"),
        FieldSpec(
            "category_id",
            "Category",
            FieldKind.ID,
            link=RecordLink("product_category", "category"),
        ),
        FieldSpec("type_id", "Product type", FieldKind.ID, link=RecordLink("product_type", "type")),
        FieldSpec(
            "uom_id",
            "Stock unit of measure",
            FieldKind.ID,
            link=RecordLink("uom", "uom", name_column="description"),
        ),
        FieldSpec(
            "sales_uom_id",
            "Sales unit of measure",
            FieldKind.ID,
            link=RecordLink("uom", "sales_uom", name_column="description"),
        ),
        FieldSpec("sales_uom_conversion", "Sales unit conversion", FieldKind.QUANTITY),
        FieldSpec("retail_price", "Retail price", FieldKind.MONEY),
        FieldSpec("wac", "Weighted average cost", FieldKind.MONEY),
        FieldSpec(
            "vat_code_id",
            "Default VAT code",
            FieldKind.ID,
            link=RecordLink("vat_code", "vat_code"),
        ),
        FieldSpec("lead_time_days", "Lead time (days)", FieldKind.INTEGER),
        FieldSpec("net_weight_kg", "Net weight (kg)", FieldKind.MEASUREMENT),
        FieldSpec("gross_weight_kg", "Gross weight (kg)", FieldKind.MEASUREMENT),
        FieldSpec("unit_volume_m3", "Unit volume (m³)", FieldKind.MEASUREMENT),
        FieldSpec("lot_tracked", "Lot tracked", FieldKind.BOOLEAN),
        FieldSpec("lot_policy", "Lot picking policy"),
        FieldSpec("serial_tracked", "Serial tracked", FieldKind.BOOLEAN),
        FieldSpec("expiry_tracked", "Expiry tracked", FieldKind.BOOLEAN),
        *master_data_fields("catalog:product:view"),
    ),
    api_only={"default_supplier_id": "worked out from the product's supplier links"},
)
