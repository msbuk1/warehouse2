"""Catalog import definitions: UoMs, categories, types, products (feature 04)."""

from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.catalog.models import ItemSupplier, Product, ProductBarcode, Uom
from app.domains.catalog.service import (
    ItemSupplierService,
    ProductBarcodeService,
    ProductCategoryService,
    ProductService,
    ProductTypeService,
    UomService,
)
from app.domains.partners.models import Supplier
from app.domains.platform.imports.definition import (
    ImportColumn,
    ImportContext,
    ImportDefinition,
    ImportMode,
    ImportRow,
    command_error,
    parse_decimal_string,
)
from app.domains.platform.imports.definitions._common import (
    code_for_id,
    decide_operation,
    lock_by_code,
    lock_by_sku,
    parse_bool,
    parse_code,
    parse_int,
    permission_allowed,
    require_create_value,
    resolve_code_id,
    resolve_product_id,
    run_command,
    sku_for_id,
    values_to_apply,
)

_PRODUCT_VIEW = "catalog:product:view"
_PRODUCT_EDIT = "catalog:product:edit"


def _bool_or(value: Any, default: bool) -> bool:
    return value if isinstance(value, bool) else default


# ---------------------------------------------------------------------------
# Units of measure
# ---------------------------------------------------------------------------


def _uom_find_existing(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    row = lock_by_code(session, Uom, parsed.get("code"))
    if row is None:
        return None
    return {
        "description": row.description,
        "precision": row.precision,
        "base_uom_code": code_for_id(session, Uom, row.base_uom_id),
        "conversion_factor": row.conversion_factor,
        "is_active": row.is_active,
    }


def _uom_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    code_value = row.parsed.get("code") or values.get("code")
    existing = lock_by_code(context.session, Uom, code_value)
    operation = decide_operation(context, exists=existing is not None)
    service = UomService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"UoM code {str(code_value).upper()!r} already exists.", column="code"
            )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "code": require_create_value(values, "code"),
            "description": require_create_value(values, "description"),
            "precision": require_create_value(values, "precision"),
            "is_active": _bool_or(values.get("is_active"), True),
        }
        if values.get("base_uom_code") is not None:
            kwargs["base_uom_id"] = resolve_code_id(
                context.session,
                Uom,
                values["base_uom_code"],
                column="base_uom_code",
                label="base UoM",
            )
        if values.get("conversion_factor") is not None:
            kwargs["conversion_factor"] = values["conversion_factor"]
        run_command("code", lambda: service.create(**kwargs))
        return
    if existing is None:
        raise command_error(f"UoM code {str(code_value).upper()!r} not found.", column="code")
    kwargs = {}
    if values.get("description") is not None:
        kwargs["description"] = values["description"]
    if values.get("precision") is not None:
        kwargs["precision"] = values["precision"]
    if values.get("base_uom_code") is not None:
        kwargs["base_uom_id"] = resolve_code_id(
            context.session, Uom, values["base_uom_code"], column="base_uom_code", label="base UoM"
        )
    if values.get("conversion_factor") is not None:
        kwargs["conversion_factor"] = values["conversion_factor"]
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command("code", lambda: service.update(actor=context.actor, uom_id=existing.id, **kwargs))


def units_of_measure_definition() -> ImportDefinition:
    return ImportDefinition(
        key="units-of-measure",
        label="Units of measure",
        columns=(
            ImportColumn("code", parser=parse_code, description="Unique UoM code, for example EA."),
            ImportColumn("description", description="Unit description."),
            ImportColumn("precision", parser=parse_int, description="Quantity precision, 0 to 4."),
            ImportColumn(
                "base_uom_code",
                required=False,
                parser=parse_code,
                description="Code of the base UoM this unit converts from.",
            ),
            ImportColumn(
                "conversion_factor",
                required=False,
                parser=parse_decimal_string,
                description="Positive conversion factor to the base UoM.",
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_uom_handler,
        version="1",
        natural_key_columns=("code",),
        view_permission="catalog:uom:view",
        create_permission="catalog:uom:edit",
        edit_permission="catalog:uom:edit",
        sample_row={
            "code": "EA",
            "description": "Each",
            "precision": "0",
            "base_uom_code": "",
            "conversion_factor": "",
            "is_active": "true",
        },
        mutable_fields=(
            "description",
            "precision",
            "base_uom_code",
            "conversion_factor",
            "is_active",
        ),
        find_existing=_uom_find_existing,
        parent_references_of=lambda parsed: (
            (("units-of-measure", (parsed.get("base_uom_code"),)),)
            if parsed.get("base_uom_code")
            else ()
        ),
    )


# ---------------------------------------------------------------------------
# Product categories and types (product permissions, ADR 0024)
# ---------------------------------------------------------------------------


def _category_find_existing(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    from app.domains.catalog.models import ProductCategory

    row = lock_by_code(session, ProductCategory, parsed.get("code"))
    if row is None:
        return None
    return {"name": row.name, "description": row.description, "is_active": row.is_active}


def _category_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    code_value = row.parsed.get("code") or values.get("code")
    existing = _category_find_existing(context.session, {"code": code_value})
    operation = decide_operation(context, exists=existing is not None)
    service = ProductCategoryService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"Product category code {str(code_value).upper()!r} already exists.", column="code"
            )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "code": require_create_value(values, "code"),
            "name": require_create_value(values, "name"),
            "is_active": _bool_or(values.get("is_active"), True),
        }
        if values.get("description") is not None:
            kwargs["description"] = values["description"]
        run_command("code", lambda: service.create(**kwargs))
        return
    from app.domains.catalog.models import ProductCategory

    locked = lock_by_code(context.session, ProductCategory, code_value)
    if locked is None:
        raise command_error(
            f"Product category code {str(code_value).upper()!r} not found.", column="code"
        )
    kwargs = {}
    if values.get("name") is not None:
        kwargs["name"] = values["name"]
    # The category service treats a None description as "unchanged" and
    # rejects a blank one, so a blank cell cannot clear a description here.
    if values.get("description") is not None:
        kwargs["description"] = values["description"]
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command(
        "code", lambda: service.update(actor=context.actor, category_id=locked.id, **kwargs)
    )


def product_categories_definition() -> ImportDefinition:
    return ImportDefinition(
        key="product-categories",
        label="Product categories",
        columns=(
            ImportColumn(
                "code", parser=parse_code, description="Unique category code (max 10 chars)."
            ),
            ImportColumn("name", description="Category name."),
            ImportColumn(
                "description", required=False, description="Optional category description."
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_category_handler,
        version="1",
        natural_key_columns=("code",),
        view_permission=_PRODUCT_VIEW,
        create_permission=_PRODUCT_EDIT,
        edit_permission=_PRODUCT_EDIT,
        sample_row={"code": "GEN", "name": "General", "description": "", "is_active": "true"},
        mutable_fields=("name", "description", "is_active"),
        find_existing=_category_find_existing,
    )


def _type_find_existing(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    from app.domains.catalog.models import ProductType

    row = lock_by_code(session, ProductType, parsed.get("code"))
    if row is None:
        return None
    return {
        "name": row.name,
        "requires_refrigeration": row.requires_refrigeration,
        "is_active": row.is_active,
    }


def _type_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    code_value = row.parsed.get("code") or values.get("code")
    existing = _type_find_existing(context.session, {"code": code_value})
    operation = decide_operation(context, exists=existing is not None)
    service = ProductTypeService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"Product type code {str(code_value).upper()!r} already exists.", column="code"
            )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "code": require_create_value(values, "code"),
            "name": require_create_value(values, "name"),
            "is_active": _bool_or(values.get("is_active"), True),
        }
        if values.get("requires_refrigeration") is not None:
            kwargs["requires_refrigeration"] = values["requires_refrigeration"]
        run_command("code", lambda: service.create(**kwargs))
        return
    from app.domains.catalog.models import ProductType

    locked = lock_by_code(context.session, ProductType, code_value)
    if locked is None:
        raise command_error(
            f"Product type code {str(code_value).upper()!r} not found.", column="code"
        )
    kwargs = {}
    if values.get("name") is not None:
        kwargs["name"] = values["name"]
    if values.get("requires_refrigeration") is not None:
        kwargs["requires_refrigeration"] = values["requires_refrigeration"]
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command("code", lambda: service.update(actor=context.actor, type_id=locked.id, **kwargs))


def product_types_definition() -> ImportDefinition:
    return ImportDefinition(
        key="product-types",
        label="Product types",
        columns=(
            ImportColumn("code", parser=parse_code, description="Unique product type code."),
            ImportColumn("name", description="Product type name."),
            ImportColumn(
                "requires_refrigeration",
                required=False,
                parser=parse_bool,
                description="True if this type requires refrigeration.",
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_type_handler,
        version="1",
        natural_key_columns=("code",),
        view_permission=_PRODUCT_VIEW,
        create_permission=_PRODUCT_EDIT,
        edit_permission=_PRODUCT_EDIT,
        sample_row={
            "code": "STANDARD",
            "name": "Standard",
            "requires_refrigeration": "false",
            "is_active": "true",
        },
        mutable_fields=("name", "requires_refrigeration", "is_active"),
        find_existing=_type_find_existing,
    )


# ---------------------------------------------------------------------------
# Products
# ---------------------------------------------------------------------------


def _product_find_existing(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    from app.domains.catalog.models import ProductCategory, ProductType

    row = lock_by_sku(session, parsed.get("sku"))
    if row is None:
        return None
    return {
        "description": row.description,
        "category_code": row.category.code
        if row.category is not None
        else code_for_id(session, ProductCategory, row.category_id),
        "type_code": row.product_type.code
        if row.product_type is not None
        else code_for_id(session, ProductType, row.type_id),
        "uom_code": code_for_id(session, Uom, row.uom_id),
        "retail_price": row.retail_price,
        "lead_time_days": row.lead_time_days,
        "net_weight_kg": row.net_weight_kg,
        "gross_weight_kg": row.gross_weight_kg,
        "unit_volume_m3": row.unit_volume_m3,
        "lot_tracked": row.lot_tracked,
        "lot_policy": row.lot_policy,
        "serial_tracked": row.serial_tracked,
        "expiry_tracked": row.expiry_tracked,
        "sales_uom_code": code_for_id(session, Uom, row.sales_uom_id),
        "sales_uom_conversion": row.sales_uom_conversion,
        "is_active": row.is_active,
    }


def _product_handler(row: ImportRow, context: ImportContext) -> None:
    from app.domains.catalog.models import ProductCategory, ProductType

    values = values_to_apply(row, context)
    sku_value = row.parsed.get("sku") or values.get("sku")
    existing = _product_find_existing(context.session, {"sku": sku_value})
    operation = decide_operation(context, exists=existing is not None)
    service = ProductService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"Product SKU {str(sku_value).upper()!r} already exists.", column="sku"
            )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "sku": require_create_value(values, "sku"),
            "description": require_create_value(values, "description"),
            "category_id": resolve_code_id(
                context.session,
                ProductCategory,
                require_create_value(values, "category_code"),
                column="category_code",
                label="product category",
            ),
            "type_id": resolve_code_id(
                context.session,
                ProductType,
                require_create_value(values, "type_code"),
                column="type_code",
                label="product type",
            ),
            "uom_id": resolve_code_id(
                context.session,
                Uom,
                require_create_value(values, "uom_code"),
                column="uom_code",
                label="UoM",
            ),
        }
        for field_name in (
            "retail_price",
            "lead_time_days",
            "net_weight_kg",
            "gross_weight_kg",
            "unit_volume_m3",
            "lot_tracked",
            "lot_policy",
            "serial_tracked",
            "expiry_tracked",
            "sales_uom_conversion",
        ):
            if values.get(field_name) is not None:
                kwargs[field_name] = values[field_name]
        if values.get("sales_uom_code") is not None:
            kwargs["sales_uom_id"] = resolve_code_id(
                context.session,
                Uom,
                values["sales_uom_code"],
                column="sales_uom_code",
                label="sales UoM",
            )
        kwargs["is_active"] = _bool_or(values.get("is_active"), True)
        run_command("sku", lambda: service.create(**kwargs))
        return
    locked = lock_by_sku(context.session, sku_value)
    if locked is None:
        raise command_error(f"Product SKU {str(sku_value).upper()!r} not found.", column="sku")
    kwargs = {}
    if values.get("description") is not None:
        kwargs["description"] = values["description"]
    if values.get("category_code") is not None:
        kwargs["category_id"] = resolve_code_id(
            context.session,
            ProductCategory,
            values["category_code"],
            column="category_code",
            label="product category",
        )
    if values.get("type_code") is not None:
        kwargs["type_id"] = resolve_code_id(
            context.session,
            ProductType,
            values["type_code"],
            column="type_code",
            label="product type",
        )
    if values.get("uom_code") is not None:
        kwargs["uom_id"] = resolve_code_id(
            context.session, Uom, values["uom_code"], column="uom_code", label="UoM"
        )
    for field_name in (
        "retail_price",
        "lead_time_days",
        "net_weight_kg",
        "gross_weight_kg",
        "unit_volume_m3",
        "lot_tracked",
        "serial_tracked",
        "expiry_tracked",
        "sales_uom_conversion",
    ):
        if values.get(field_name) is not None:
            kwargs[field_name] = values[field_name]
    # Blank lot_policy reaches the command as None (clears when untracked);
    # a present value is only valid together with lot tracking (service).
    if "lot_policy" in values:
        kwargs["lot_policy"] = values["lot_policy"]
    if values.get("sales_uom_code") is not None:
        kwargs["sales_uom_id"] = resolve_code_id(
            context.session,
            Uom,
            values["sales_uom_code"],
            column="sales_uom_code",
            label="sales UoM",
        )
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command("sku", lambda: service.update(actor=context.actor, product_id=locked.id, **kwargs))


def _product_parent_references(parsed: dict[str, Any]) -> tuple[tuple[str, tuple[Any, ...]], ...]:
    refs: list[tuple[str, tuple[Any, ...]]] = []
    if parsed.get("uom_code"):
        refs.append(("units-of-measure", (parsed["uom_code"],)))
    if parsed.get("category_code"):
        refs.append(("product-categories", (parsed["category_code"],)))
    if parsed.get("type_code"):
        refs.append(("product-types", (parsed["type_code"],)))
    if parsed.get("sales_uom_code"):
        refs.append(("units-of-measure", (parsed["sales_uom_code"],)))
    return tuple(refs)


def products_definition() -> ImportDefinition:
    return ImportDefinition(
        key="products",
        label="Products",
        columns=(
            ImportColumn("sku", parser=parse_code, description="Unique product SKU."),
            ImportColumn("description", description="Product description."),
            ImportColumn("category_code", parser=parse_code, description="Product category code."),
            ImportColumn("type_code", parser=parse_code, description="Product type code."),
            ImportColumn("uom_code", parser=parse_code, description="Base unit of measure code."),
            ImportColumn(
                "retail_price",
                required=False,
                parser=parse_decimal_string,
                description="Retail price.",
            ),
            ImportColumn(
                "lead_time_days",
                required=False,
                parser=parse_int,
                description="Lead time in days (positive).",
            ),
            ImportColumn(
                "net_weight_kg",
                required=False,
                parser=parse_decimal_string,
                description="Net weight in kg.",
            ),
            ImportColumn(
                "gross_weight_kg",
                required=False,
                parser=parse_decimal_string,
                description="Gross weight in kg (at least the net weight).",
            ),
            ImportColumn(
                "unit_volume_m3",
                required=False,
                parser=parse_decimal_string,
                description="Unit volume in cubic metres.",
            ),
            ImportColumn(
                "lot_tracked", required=False, parser=parse_bool, description="True if lot tracked."
            ),
            ImportColumn(
                "lot_policy",
                required=False,
                choices=("FEFO", "FIFO"),
                description="Lot policy for lot-tracked products.",
            ),
            ImportColumn(
                "serial_tracked",
                required=False,
                parser=parse_bool,
                description="True if serial tracked.",
            ),
            ImportColumn(
                "expiry_tracked",
                required=False,
                parser=parse_bool,
                description="True if expiry tracked.",
            ),
            ImportColumn(
                "sales_uom_code",
                required=False,
                parser=parse_code,
                description="Sales UoM code, if any.",
            ),
            ImportColumn(
                "sales_uom_conversion",
                required=False,
                parser=parse_decimal_string,
                description="Sales UoM conversion factor (with sales_uom_code).",
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_product_handler,
        dependencies=("units-of-measure", "product-categories", "product-types"),
        version="1",
        natural_key_columns=("sku",),
        view_permission=_PRODUCT_VIEW,
        create_permission=_PRODUCT_EDIT,
        edit_permission=_PRODUCT_EDIT,
        sample_row={
            "sku": "SKU-001",
            "description": "Example product",
            "category_code": "GEN",
            "type_code": "STANDARD",
            "uom_code": "EA",
            "retail_price": "12.5000",
            "lead_time_days": "3",
            "net_weight_kg": "0.500",
            "gross_weight_kg": "0.600",
            "unit_volume_m3": "0.001",
            "lot_tracked": "true",
            "lot_policy": "FEFO",
            "serial_tracked": "false",
            "expiry_tracked": "false",
            "sales_uom_code": "",
            "sales_uom_conversion": "",
            "is_active": "true",
        },
        mutable_fields=(
            "description",
            "category_code",
            "type_code",
            "uom_code",
            "retail_price",
            "lead_time_days",
            "net_weight_kg",
            "gross_weight_kg",
            "unit_volume_m3",
            "lot_tracked",
            "lot_policy",
            "serial_tracked",
            "expiry_tracked",
            "sales_uom_code",
            "sales_uom_conversion",
            "is_active",
        ),
        find_existing=_product_find_existing,
        parent_references_of=_product_parent_references,
    )


# ---------------------------------------------------------------------------
# Product barcodes (create-only)
# ---------------------------------------------------------------------------


def _barcode_find_existing(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    barcode = str(parsed.get("barcode") or "").strip()
    if not barcode:
        return None
    row = session.execute(
        select(ProductBarcode).where(ProductBarcode.barcode == barcode).with_for_update()
    ).scalar_one_or_none()
    if row is None:
        return None
    return {
        "product_sku": sku_for_id(session, row.product_id),
        "uom_code": code_for_id(session, Uom, row.uom_id),
        "is_primary": row.is_primary,
    }


def _barcode_handler(row: ImportRow, context: ImportContext) -> None:
    if context.apply_values is not None or context.mode is not ImportMode.CREATE:
        raise command_error(
            "Product barcodes are create-only; update and upsert are not allowed.",
            column="barcode",
        )
    values = values_to_apply(row, context)
    barcode_value = values.get("barcode") or row.parsed.get("barcode")
    if _barcode_find_existing(context.session, {"barcode": barcode_value}) is not None:
        raise command_error(
            f"Barcode {str(barcode_value).strip()!r} already exists.", column="barcode"
        )
    kwargs: dict[str, Any] = {
        "actor": context.actor,
        "product_id": resolve_product_id(
            context.session, require_create_value(values, "product_sku")
        ),
        "barcode": require_create_value(values, "barcode"),
        "is_primary": _bool_or(values.get("is_primary"), False),
    }
    if values.get("uom_code") is not None:
        kwargs["uom_id"] = resolve_code_id(
            context.session, Uom, values["uom_code"], column="uom_code", label="UoM"
        )
    run_command("barcode", lambda: ProductBarcodeService(context.session).create(**kwargs))


def product_barcodes_definition() -> ImportDefinition:
    return ImportDefinition(
        key="product-barcodes",
        label="Product barcodes",
        columns=(
            ImportColumn("barcode", description="Scanned barcode value (unique)."),
            ImportColumn(
                "product_sku", parser=parse_code, description="Product SKU the barcode resolves to."
            ),
            ImportColumn(
                "uom_code",
                required=False,
                parser=parse_code,
                description="Optional UoM code scope.",
            ),
            ImportColumn(
                "is_primary",
                required=False,
                parser=parse_bool,
                description="True if the primary barcode.",
            ),
        ),
        handler=_barcode_handler,
        dependencies=("products", "units-of-measure"),
        version="1",
        natural_key_columns=("barcode",),
        view_permission=_PRODUCT_VIEW,
        create_permission=_PRODUCT_EDIT,
        edit_permission=_PRODUCT_EDIT,
        create_only=True,
        sample_row={
            "barcode": "5012345678900",
            "product_sku": "SKU-001",
            "uom_code": "",
            "is_primary": "false",
        },
        mutable_fields=("product_sku", "uom_code", "is_primary"),
        find_existing=_barcode_find_existing,
        parent_references_of=lambda parsed: tuple(
            ref
            for ref in (
                (("products", (parsed["product_sku"],)) if parsed.get("product_sku") else None),
                (("units-of-measure", (parsed["uom_code"],)) if parsed.get("uom_code") else None),
            )
            if ref is not None
        ),
    )


# ---------------------------------------------------------------------------
# Supplier items (item_supplier, feature 41 / SIT-07)
# ---------------------------------------------------------------------------


def _item_supplier_row(session: Session, parsed: dict[str, Any]) -> ItemSupplier | None:
    supplier_id = None
    supplier_code = parsed.get("supplier_code")
    if supplier_code:
        supplier_id = session.execute(
            select(Supplier.id).where(Supplier.code == str(supplier_code).strip().upper())
        ).scalar_one_or_none()
    product_id = None
    product_sku = parsed.get("product_sku")
    if product_sku:
        product_id = session.execute(
            select(Product.id).where(Product.sku == str(product_sku).strip().upper())
        ).scalar_one_or_none()
    if supplier_id is None or product_id is None:
        return None
    return session.execute(
        select(ItemSupplier)
        .where(ItemSupplier.supplier_id == supplier_id, ItemSupplier.product_id == product_id)
        .with_for_update()
    ).scalar_one_or_none()


def _item_supplier_find_existing(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    row = _item_supplier_row(session, parsed)
    if row is None:
        return None
    return {
        "supplier_part_number": row.supplier_part_number,
        "lead_time_days": row.lead_time_days,
        "unit_cost": row.unit_cost,
        "moq": row.moq,
        "order_multiple": row.order_multiple,
        "incoterm_code": row.incoterm_code,
        "incoterm_version": row.incoterm_version,
        "incoterm_location": row.incoterm_location,
        "is_default": row.is_default,
        "is_active": row.is_active,
    }


def _incoterm_present(values: dict[str, Any]) -> bool:
    return any(
        values.get(field) is not None
        for field in ("incoterm_code", "incoterm_version", "incoterm_location")
    ) or any(
        field in values for field in ("incoterm_code", "incoterm_version", "incoterm_location")
    )


def _merged_incoterm(values: dict[str, Any], current: Any) -> dict[str, Any]:
    return {
        field: (values[field] if field in values else getattr(current, field, None))
        for field in ("incoterm_code", "incoterm_version", "incoterm_location")
    }


def _item_supplier_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    key_parsed = {
        "supplier_code": row.parsed.get("supplier_code") or values.get("supplier_code"),
        "product_sku": row.parsed.get("product_sku") or values.get("product_sku"),
    }
    existing_row = _item_supplier_row(context.session, key_parsed)
    operation = decide_operation(context, exists=existing_row is not None)
    service = ItemSupplierService(context.session)
    can_edit_price = permission_allowed(context, "catalog:supplier-price:edit")
    if operation == "create":
        if existing_row is not None:
            raise command_error(
                "This supplier is already linked to the product.", column="supplier_code"
            )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "product_id": resolve_product_id(
                context.session, require_create_value(values, "product_sku")
            ),
            "supplier_id": resolve_code_id(
                context.session,
                Supplier,
                require_create_value(values, "supplier_code"),
                column="supplier_code",
                label="supplier",
            ),
            "can_edit_price": can_edit_price,
        }
        for field_name in (
            "supplier_part_number",
            "lead_time_days",
            "unit_cost",
            "moq",
            "order_multiple",
        ):
            if values.get(field_name) is not None:
                kwargs[field_name] = values[field_name]
        if _incoterm_present(values):
            kwargs["incoterm_code"] = values.get("incoterm_code")
            kwargs["incoterm_version"] = values.get("incoterm_version")
            kwargs["incoterm_location"] = values.get("incoterm_location")
        if values.get("is_default") is not None:
            kwargs["is_default"] = values["is_default"]
        if values.get("is_active") is not None:
            kwargs["is_active"] = values["is_active"]
        run_command("supplier_code", lambda: service.create(**kwargs))
        return
    if existing_row is None:
        raise command_error(
            "Supplier item not found for this supplier and product.", column="supplier_code"
        )
    # Null in the changes mapping clears an optional field (SIT-02).
    changes: dict[str, Any] = {}
    for field_name in (
        "supplier_part_number",
        "lead_time_days",
        "unit_cost",
        "moq",
        "order_multiple",
        "is_default",
        "is_active",
    ):
        if field_name in values:
            changes[field_name] = values[field_name]
    if any(field in values for field in ("incoterm_code", "incoterm_version", "incoterm_location")):
        changes.update(_merged_incoterm(values, existing_row))
    run_command(
        "supplier_code",
        lambda: service.update(
            actor=context.actor,
            link_id=existing_row.id,
            changes=changes,
            can_edit_price=can_edit_price,
        ),
    )


def item_supplier_definition() -> ImportDefinition:
    return ImportDefinition(
        key="item_supplier",
        label="Supplier items",
        columns=(
            ImportColumn("supplier_code", parser=parse_code, description="Supplier code."),
            ImportColumn("product_sku", parser=parse_code, description="Product SKU."),
            ImportColumn(
                "supplier_part_number", required=False, description="Supplier's own part number."
            ),
            ImportColumn(
                "lead_time_days", required=False, parser=parse_int, description="Lead time in days."
            ),
            ImportColumn(
                "unit_cost",
                required=False,
                parser=parse_decimal_string,
                description="Agreed purchase price (needs the supplier-price edit scope).",
            ),
            ImportColumn(
                "moq",
                required=False,
                parser=parse_decimal_string,
                description="Minimum order quantity.",
            ),
            ImportColumn(
                "order_multiple",
                required=False,
                parser=parse_decimal_string,
                description="Order quantity multiple.",
            ),
            ImportColumn(
                "incoterm_code", required=False, parser=parse_code, description="Incoterm code."
            ),
            ImportColumn(
                "incoterm_version",
                required=False,
                description="Incoterm version, for example 2020.",
            ),
            ImportColumn(
                "incoterm_location",
                required=False,
                description="Incoterm named place, if required.",
            ),
            ImportColumn(
                "is_default",
                required=False,
                parser=parse_bool,
                description="True if default supplier.",
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_item_supplier_handler,
        dependencies=("suppliers", "products"),
        version="1",
        natural_key_columns=("supplier_code", "product_sku"),
        view_permission=_PRODUCT_VIEW,
        create_permission=_PRODUCT_EDIT,
        edit_permission=_PRODUCT_EDIT,
        sample_row={
            "supplier_code": "SUP-001",
            "product_sku": "SKU-001",
            "supplier_part_number": "",
            "lead_time_days": "5",
            "unit_cost": "4.5000",
            "moq": "",
            "order_multiple": "",
            "incoterm_code": "",
            "incoterm_version": "",
            "incoterm_location": "",
            "is_default": "false",
            "is_active": "true",
        },
        mutable_fields=(
            "supplier_part_number",
            "lead_time_days",
            "unit_cost",
            "moq",
            "order_multiple",
            "incoterm_code",
            "incoterm_version",
            "incoterm_location",
            "is_default",
            "is_active",
        ),
        find_existing=_item_supplier_find_existing,
        parent_references_of=lambda parsed: tuple(
            ref
            for ref in (
                (
                    ("suppliers", (parsed["supplier_code"],))
                    if parsed.get("supplier_code")
                    else None
                ),
                (("products", (parsed["product_sku"],)) if parsed.get("product_sku") else None),
            )
            if ref is not None
        ),
    )
