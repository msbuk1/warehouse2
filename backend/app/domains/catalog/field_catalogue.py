"""Field declarations for products (INS-05, feature 40)."""

from __future__ import annotations

from app.domains.catalog.models import Product
from app.domains.catalog.schemas import ProductOut
from app.domains.reporting.field_catalogue import (
    FieldKind,
    FieldSpec,
    RecordLink,
    RecordTypeSpec,
    RelationSpec,
    master_data_fields,
)

_VIEW = "catalog:product:view"


def _order_line_fields(table: str, view_permission: str, price: FieldSpec) -> tuple[FieldSpec, ...]:
    """Declare an order line's columns, starting with a link to its order."""

    order = RecordLink(
        table,
        table,
        name_column="document_number",
        code_column=None,
        view_permission=view_permission,
    )
    return (
        FieldSpec(f"{table}_id", "Order", FieldKind.ID, link=order),
        FieldSpec("line_number", "Line", FieldKind.INTEGER),
        FieldSpec("quantity", "Quantity", FieldKind.QUANTITY),
        price,
        FieldSpec("net_amount", "Net amount", FieldKind.MONEY),
        FieldSpec("created_at", "Created", FieldKind.TIMESTAMP),
    )


_RELATIONS = (
    RelationSpec(
        "barcodes",
        "Barcodes",
        "product_barcode",
        "product_id",
        _VIEW,
        (
            FieldSpec("barcode", "Barcode"),
            FieldSpec("is_primary", "Primary", FieldKind.BOOLEAN),
            FieldSpec("is_active", "Active", FieldKind.BOOLEAN),
        ),
    ),
    RelationSpec(
        "suppliers",
        "Suppliers",
        "item_supplier",
        "product_id",
        _VIEW,
        (
            FieldSpec(
                "supplier_id",
                "Supplier",
                FieldKind.ID,
                link=RecordLink("supplier", "supplier", view_permission="partners:supplier:view"),
            ),
            FieldSpec("supplier_part_number", "Supplier part number"),
            FieldSpec("unit_cost", "Unit cost", FieldKind.MONEY),
            FieldSpec("lead_time_days", "Lead time (days)", FieldKind.INTEGER),
            FieldSpec("is_default", "Default supplier", FieldKind.BOOLEAN),
            FieldSpec("is_active", "Active", FieldKind.BOOLEAN),
        ),
    ),
    RelationSpec(
        "stock_balances",
        "Stock by location",
        "inventory_balance",
        "product_id",
        "inventory:stock:view",
        (
            FieldSpec(
                "location_id",
                "Location",
                FieldKind.ID,
                link=RecordLink("location", "location", view_permission="warehouse:location:view"),
            ),
            FieldSpec("on_hand", "On hand", FieldKind.QUANTITY),
            FieldSpec("allocated", "Allocated", FieldKind.QUANTITY),
        ),
    ),
    RelationSpec(
        "lots",
        "Lots and serial numbers",
        "inventory_lot",
        "product_id",
        "inventory:lot:view",
        (
            FieldSpec("lot_number", "Lot"),
            FieldSpec("serial_number", "Serial number"),
            FieldSpec("expiry_date", "Expiry date", FieldKind.DATE),
            FieldSpec("status", "Status", FieldKind.STATUS),
        ),
    ),
    RelationSpec(
        "sales_order_lines",
        "Sales order lines",
        "sales_order_line",
        "product_id",
        "sales:order:view",
        _order_line_fields(
            "sales_order",
            "sales:order:view",
            FieldSpec("unit_price", "Unit price", FieldKind.MONEY),
        ),
    ),
    RelationSpec(
        "purchase_order_lines",
        "Purchase order lines",
        "purchase_order_line",
        "product_id",
        "purchasing:order:view",
        _order_line_fields(
            "purchase_order",
            "purchasing:order:view",
            FieldSpec("unit_cost", "Unit cost", FieldKind.MONEY),
        ),
    ),
)

PRODUCT_RECORD = RecordTypeSpec(
    key="product",
    label="Product",
    view_name="reporting_products",
    model=Product,
    api_schema=ProductOut,
    view_permission=_VIEW,
    fields=(
        FieldSpec("id", "Product ID", FieldKind.ID, view_column="product_id", in_view=False),
        FieldSpec("sku", "SKU", view_column="product_code"),
        FieldSpec("description", "Description", view_column="product_name"),
        FieldSpec(
            "category_code",
            "Category",
            link=RecordLink(
                "product_category",
                "category",
                join_column="code",
                view_permission=_VIEW,
            ),
        ),
        FieldSpec(
            "type_code",
            "Product type",
            link=RecordLink("product_type", "type", join_column="code", view_permission=_VIEW),
        ),
        FieldSpec(
            "uom_id",
            "Stock unit of measure",
            FieldKind.ID,
            link=RecordLink(
                "uom", "uom", name_column="description", view_permission="catalog:uom:view"
            ),
            in_view=False,
        ),
        FieldSpec(
            "sales_uom_id",
            "Sales unit of measure",
            FieldKind.ID,
            link=RecordLink(
                "uom", "sales_uom", name_column="description", view_permission="catalog:uom:view"
            ),
            in_view=False,
        ),
        FieldSpec("sales_uom_conversion", "Sales unit conversion", FieldKind.QUANTITY),
        FieldSpec("retail_price", "Retail price", FieldKind.MONEY),
        FieldSpec("wac", "Weighted average cost", FieldKind.MONEY),
        FieldSpec(
            "vat_code_id",
            "Default VAT code",
            FieldKind.ID,
            link=RecordLink("vat_code", "vat_code", view_permission="accounting:vat:view"),
            in_view=False,
        ),
        FieldSpec("lead_time_days", "Lead time (days)", FieldKind.INTEGER),
        FieldSpec("net_weight_kg", "Net weight (kg)", FieldKind.MEASUREMENT),
        FieldSpec("gross_weight_kg", "Gross weight (kg)", FieldKind.MEASUREMENT),
        FieldSpec("unit_volume_m3", "Unit volume (m³)", FieldKind.MEASUREMENT),
        FieldSpec("lot_tracked", "Lot tracked", FieldKind.BOOLEAN),
        FieldSpec("lot_policy", "Lot picking policy"),
        FieldSpec("serial_tracked", "Serial tracked", FieldKind.BOOLEAN),
        FieldSpec("expiry_tracked", "Expiry tracked", FieldKind.BOOLEAN),
        *master_data_fields(_VIEW),
    ),
    api_only={"default_supplier_id": "worked out from the product's supplier links"},
    relations=_RELATIONS,
)
