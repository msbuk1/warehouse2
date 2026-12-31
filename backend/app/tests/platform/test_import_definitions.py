"""Feature 23 stage 1 master-data import definitions (DL-05, DL-06, SIT-07)."""

from __future__ import annotations

import csv
import io
import uuid
from collections.abc import Iterator
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from app.domains.catalog.models import ItemSupplier, Product
from app.domains.catalog.service import (
    ProductCategoryService,
    ProductService,
    ProductTypeService,
    UomService,
)
from app.domains.identity.context import ActorContext
from app.domains.identity.policy import PERMISSION_CATALOGUE
from app.domains.partners.service import SupplierService
from app.domains.platform.imports.definition import (
    ImportDefinitionRegistry,
    ImportMode,
    ImportRow,
)
from app.domains.platform.imports.definitions import register_import_definitions
from app.domains.platform.imports.loads.session_service import (
    CommitResult,
    LoadSessionService,
)
from app.domains.sales.pricing.service import PriceListService
from app.tests.masterdata_helpers import truncate_master_data
from app.tests.platform.conftest import truncate_platform_tables

EXPECTED_KEYS = [
    "units-of-measure",
    "product-categories",
    "product-types",
    "products",
    "product-barcodes",
    "warehouses",
    "locations",
    "payment-terms",
    "payment-methods",
    "customer-groups",
    "fulfilment-methods",
    "suppliers",
    "item_supplier",
    "customers",
    "price-lists",
    "charge-definitions",
    "stock-adjustments",
    "sales-orders",
    "purchase-orders",
]

ALL_PERMISSIONS = frozenset(item.code for item in PERMISSION_CATALOGUE)


@pytest.fixture()
def definitions_session(platform_engine: Engine) -> Iterator[Session]:
    truncate_master_data(platform_engine)
    truncate_platform_tables(platform_engine)
    with platform_engine.begin() as connection:
        exists = connection.execute(text("SELECT to_regclass('public.load_session_file')")).scalar()
        if exists is not None:
            connection.execute(
                text(
                    "TRUNCATE TABLE load_session_file, load_session, "
                    "import_batch_change, import_mapping_profile, import_code_alias "
                    "RESTART IDENTITY CASCADE"
                )
            )
    with Session(platform_engine, expire_on_commit=False) as session:
        yield session
        session.rollback()
    truncate_master_data(platform_engine)
    truncate_platform_tables(platform_engine)


def _registry() -> ImportDefinitionRegistry:
    registry = ImportDefinitionRegistry()
    register_import_definitions(registry)
    return registry


def _actor(
    login: str = "import-defs-test", permissions: frozenset[str] | None = None
) -> ActorContext:
    return ActorContext(
        user_id=uuid.UUID(int=97531),
        login=login,
        display_name=login,
        permissions=permissions if permissions is not None else ALL_PERMISSIONS,
    )


def _service(
    session: Session,
    registry: ImportDefinitionRegistry,
    *,
    actor_ctx: ActorContext | None = None,
) -> LoadSessionService:
    ctx = actor_ctx or _actor()
    return LoadSessionService(session, registry=registry, actor=ctx.login, actor_context=ctx)


def _csv_bytes(headers: list[str], rows: list[dict[str, Any]]) -> bytes:
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(headers)
    for row in rows:
        writer.writerow([row.get(header, "") for header in headers])
    return buffer.getvalue().encode()


def _full_headers(registry: ImportDefinitionRegistry, key: str) -> list[str]:
    return list(registry.require(key).column_names)


def _load_one(
    db: Session,
    registry: ImportDefinitionRegistry,
    *,
    key: str,
    mode: ImportMode,
    headers: list[str],
    rows: list[dict[str, Any]],
    actor_ctx: ActorContext | None = None,
) -> tuple[CommitResult, Any, LoadSessionService]:
    service = _service(db, registry, actor_ctx=actor_ctx)
    load_session = service.create_session()
    load_file = service.add_file(
        load_session.id,
        definition_key=key,
        mode=mode,
        file_name=f"{key}.csv",
        chunks=[_csv_bytes(headers, rows)],
    )
    db.commit()
    service.validate_file(load_session.id, load_file.id)
    db.commit()
    result = service.commit_session(load_session.id)
    db.commit()
    return result, load_file, service


def _seed_product(db: Session, sku: str = "SKU-001") -> Product:
    actor = "import-defs-test"
    uom = UomService(db).get_by_code("EA") or UomService(db).create(
        actor=actor, code="EA", description="Each", precision=0
    )
    category = ProductCategoryService(db).get_by_code("GEN") or ProductCategoryService(db).create(
        actor=actor, code="GEN", name="General"
    )
    product_type = ProductTypeService(db).get_by_code("STANDARD") or ProductTypeService(db).create(
        actor=actor, code="STANDARD", name="Standard"
    )
    product = ProductService(db).create(
        actor=actor,
        sku=sku,
        description=f"Product {sku}",
        category_code=category.code,
        type_code=product_type.code,
        uom_id=uom.id,
        lead_time_days=3,
    )
    db.commit()
    return product


def _kinds(load_file: Any) -> list[str]:
    return [str(issue.get("kind")) for issue in (load_file.issues or [])]


# ---------------------------------------------------------------------------
# Registry, permissions and templates (no database)
# ---------------------------------------------------------------------------


def test_registry_contains_all_definitions_in_dependency_order() -> None:
    registry = _registry()
    assert [d.key for d in registry.all()] == EXPECTED_KEYS
    assert [d.key for d in registry.order()] == EXPECTED_KEYS

    catalogue = {item.code for item in PERMISSION_CATALOGUE}
    for definition in registry.all():
        assert definition.version == "1"
        assert definition.view_permission in catalogue
        assert definition.create_permission in catalogue
        assert definition.edit_permission in catalogue
        if definition.kind == "MASTER":
            assert definition.find_existing is not None
            assert definition.natural_key_columns
        else:
            assert definition.kind == "TRANSACTIONAL"
            assert definition.handler is None
            assert definition.group_key_of is not None
            assert definition.validate_document is not None
            assert definition.plan_document is not None
            assert definition.execute_document is not None
            assert definition.reverse_document is not None

    by_key = {d.key: d for d in registry.all()}
    assert by_key["products"].dependencies == (
        "units-of-measure",
        "product-categories",
        "product-types",
    )
    assert by_key["product-barcodes"].dependencies == ("products", "units-of-measure")
    assert by_key["product-barcodes"].create_only is True
    assert by_key["locations"].dependencies == ("warehouses",)
    assert by_key["locations"].natural_key_columns == ("warehouse_code", "code")
    assert by_key["item_supplier"].natural_key_columns == ("supplier_code", "product_sku")
    assert by_key["item_supplier"].dependencies == ("suppliers", "products")
    assert by_key["item_supplier"].view_permission == "catalog:product:view"
    assert by_key["item_supplier"].edit_permission == "catalog:product:edit"
    assert by_key["customers"].dependencies == (
        "payment-terms",
        "customer-groups",
        "fulfilment-methods",
    )
    assert by_key["price-lists"].dependencies == ("products", "customers")
    assert by_key["price-lists"].view_permission == "sales:pricing:view"
    assert by_key["price-lists"].edit_permission == "sales:pricing:edit"
    assert by_key["price-lists"].mutable_fields == ("unit_price",)
    assert by_key["price-lists"].natural_key_columns == (
        "list_name",
        "customer_code",
        "valid_from",
        "valid_to",
        "product_sku",
        "minimum_quantity",
    )
    assert by_key["charge-definitions"].view_permission == "charges:definition:view"


def test_template_sample_rows_parse_against_own_columns() -> None:
    registry = _registry()
    catalogue_choices_checked = 0
    for definition in registry.all():
        assert definition.sample_row is not None, definition.key
        sample = definition.sample_row or {}
        row = ImportRow(
            row_number=2,
            values={name: str(sample.get(name, "")) for name in definition.column_names},
            parsed={},
        )
        parsed_row, errors = definition.validate_row(row)
        assert errors == [], (definition.key, errors)
        assert set(parsed_row.parsed) == set(definition.column_names)
        for column in definition.columns:
            if column.choices is not None:
                catalogue_choices_checked += 1
                assert str(sample.get(column.name, "")) in column.choices
    assert catalogue_choices_checked > 0


# ---------------------------------------------------------------------------
# One migration-set load creating every entity through the engine
# ---------------------------------------------------------------------------


def test_migration_set_creates_every_master_entity(
    definitions_session: Session,
) -> None:
    registry = _registry()
    db = definitions_session
    service = _service(db, registry)
    load_session = service.create_session()

    def sample(key: str, **overrides: Any) -> dict[str, Any]:
        row = dict(registry.require(key).sample_row or {})
        row.update(overrides)
        return row

    files: list[tuple[str, list[dict[str, Any]]]] = [
        ("units-of-measure", [sample("units-of-measure")]),
        ("product-categories", [sample("product-categories")]),
        ("product-types", [sample("product-types")]),
        ("products", [sample("products")]),
        ("product-barcodes", [sample("product-barcodes")]),
        ("warehouses", [sample("warehouses")]),
        ("locations", [sample("locations")]),
        ("payment-terms", [sample("payment-terms")]),
        ("payment-methods", [sample("payment-methods", code="TESTPM", name="Test payment method")]),
        ("customer-groups", [sample("customer-groups")]),
        ("fulfilment-methods", [sample("fulfilment-methods")]),
        ("suppliers", [sample("suppliers", payment_term_code="NET30")]),
        ("item_supplier", [sample("item_supplier")]),
        (
            "customers",
            [
                sample(
                    "customers",
                    payment_term_code="NET30",
                    customer_group_code="RETAIL",
                    fulfilment_method_code="DELIVERY",
                )
            ],
        ),
        (
            "price-lists",
            [
                sample("price-lists"),
                sample("price-lists", minimum_quantity="10", unit_price="11.7500"),
                sample("price-lists", minimum_quantity="25", unit_price="10.9000"),
            ],
        ),
        ("charge-definitions", [sample("charge-definitions")]),
    ]
    for key, rows in files:
        service.add_file(
            load_session.id,
            definition_key=key,
            mode=ImportMode.CREATE,
            file_name=f"{key}.csv",
            chunks=[_csv_bytes(_full_headers(registry, key), rows)],
        )
    db.commit()

    result = service.commit_session(load_session.id)
    db.commit()

    assert result.failed_file_id is None, result.issues
    # The migration set holds only the master files (the first 16 keys);
    # transactional definitions register after them but are not loaded here.
    assert [batch.definition_key for batch in result.batches] == EXPECTED_KEYS[:16]

    # Real rows landed through the owning services.
    assert UomService(db).get_by_code("EA") is not None
    assert ProductCategoryService(db).get_by_code("GEN") is not None
    assert ProductTypeService(db).get_by_code("STANDARD") is not None
    assert ProductService(db).get_by_sku("SKU-001") is not None
    assert db.execute(select(Product).where(Product.sku == "SKU-001")).scalar_one() is not None
    price_list = PriceListService(db).get_general_by_name("General")
    assert price_list is not None
    assert len(price_list.ranges) == 1
    product_row = price_list.ranges[0].products[0]
    assert product_row.unit_price == Decimal("12.5000")
    assert [(b.min_qty, b.unit_price) for b in product_row.breaks] == [
        (Decimal("10.0000"), Decimal("11.7500")),
        (Decimal("25.0000"), Decimal("10.9000")),
    ]


def test_barcodes_are_create_only_mode_not_allowed(definitions_session: Session) -> None:
    registry = _registry()
    db = definitions_session
    service = _service(db, registry)
    load_session = service.create_session()
    load_file = service.add_file(
        load_session.id,
        definition_key="product-barcodes",
        mode=ImportMode.UPDATE,
        file_name="barcodes.csv",
        chunks=[b"barcode,product_sku\n5012345678900,SKU-001\n"],
    )
    db.commit()
    service.validate_file(load_session.id, load_file.id)
    db.commit()
    assert load_file.status == "FAILED"
    assert "MODE_NOT_ALLOWED" in _kinds(load_file)


# ---------------------------------------------------------------------------
# Supplier items: natural key upsert and agreed-price permission (SIT-07)
# ---------------------------------------------------------------------------


def test_item_supplier_upsert_updates_in_place_and_needs_price_permission(
    definitions_session: Session,
) -> None:
    registry = _registry()
    db = definitions_session
    _seed_product(db)
    supplier = SupplierService(db).create(actor="import-defs-test", code="SUP-001", name="Supplier")
    link = db.execute(
        select(ItemSupplier).where(ItemSupplier.supplier_id == supplier.id)
    ).scalar_one_or_none()
    assert link is None
    db.commit()

    headers = _full_headers(registry, "item_supplier")
    create_row = dict(registry.require("item_supplier").sample_row or {})
    result, load_file, _service_obj = _load_one(
        db,
        registry,
        key="item_supplier",
        mode=ImportMode.UPSERT,
        headers=headers,
        rows=[create_row],
    )
    assert load_file.status == "COMMITTED", (result.issues, load_file.issues)
    created = db.execute(select(ItemSupplier)).scalar_one()
    assert created.unit_cost == Decimal("4.5000")

    update_row = dict(create_row)
    update_row["unit_cost"] = "6.2500"
    update_row["supplier_part_number"] = "PN-1"
    result, load_file, _ = _load_one(
        db,
        registry,
        key="item_supplier",
        mode=ImportMode.UPSERT,
        headers=headers,
        rows=[update_row],
    )
    assert load_file.status == "COMMITTED", (result.issues, load_file.issues)
    db.refresh(created)
    assert created.unit_cost == Decimal("6.2500")
    assert created.supplier_part_number == "PN-1"
    assert db.execute(select(ItemSupplier)).scalar_one().id == created.id

    # Without catalog:supplier-price:edit a price change is refused by the
    # owning command (the real checker result is passed, never True).
    limited = _actor(
        login="no-price-edit",
        permissions=frozenset(
            code for code in ALL_PERMISSIONS if code != "catalog:supplier-price:edit"
        ),
    )
    denied_row = dict(update_row)
    denied_row["unit_cost"] = "7.0000"
    result, load_file, _ = _load_one(
        db,
        registry,
        key="item_supplier",
        mode=ImportMode.UPSERT,
        headers=headers,
        rows=[denied_row],
        actor_ctx=limited,
    )
    db.refresh(created)
    assert load_file.status == "FAILED"
    assert result.failed_file_id is not None
    assert created.unit_cost == Decimal("6.2500")


# ---------------------------------------------------------------------------
# Subset update: omitted unchanged, blank nullable clears
# ---------------------------------------------------------------------------


def test_subset_update_omitted_unchanged_and_blank_clears(
    definitions_session: Session,
) -> None:
    registry = _registry()
    db = definitions_session
    supplier = SupplierService(db).create(
        actor="import-defs-test",
        code="SUP-100",
        name="Keep this name",
        email="old@example.com",
        phone="01234",
        address_line1="1 Street",
    )
    db.commit()

    result, load_file, _service_obj = _load_one(
        db,
        registry,
        key="suppliers",
        mode=ImportMode.UPDATE,
        headers=["code", "email", "phone"],
        rows=[{"code": "SUP-100", "email": "new@example.com", "phone": ""}],
    )
    assert load_file.status == "COMMITTED", (result.issues, load_file.issues)
    refreshed = SupplierService(db).get(supplier.id)
    assert refreshed.email == "new@example.com"
    assert refreshed.phone is None
    assert refreshed.name == "Keep this name"
    assert refreshed.address_line1 == "1 Street"


# ---------------------------------------------------------------------------
# Price lists (DL-06)
# ---------------------------------------------------------------------------


def _price_row(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "list_name": "General",
        "customer_code": "",
        "valid_from": "2027-01-01",
        "valid_to": "",
        "product_sku": "SKU-001",
        "minimum_quantity": "1",
        "unit_price": "12.5000",
    }
    row.update(overrides)
    return row


def test_DL_06_price_base_and_breaks_create_together_regardless_of_order(
    definitions_session: Session,
) -> None:
    registry = _registry()
    db = definitions_session
    _seed_product(db)
    headers = _full_headers(registry, "price-lists")
    rows = [
        _price_row(minimum_quantity="25", unit_price="10.9000"),
        _price_row(minimum_quantity="10", unit_price="11.7500"),
        _price_row(),
    ]
    result, load_file, _ = _load_one(
        db, registry, key="price-lists", mode=ImportMode.CREATE, headers=headers, rows=rows
    )
    assert load_file.status == "COMMITTED", (result.issues, load_file.issues)
    price_list = PriceListService(db).get_general_by_name("General")
    assert price_list is not None
    product_row = price_list.ranges[0].products[0]
    assert product_row.unit_price == Decimal("12.5000")
    assert [b.min_qty for b in product_row.breaks] == [Decimal("10.0000"), Decimal("25.0000")]


def test_DL_06_price_break_without_base_is_base_price_required(
    definitions_session: Session,
) -> None:
    registry = _registry()
    db = definitions_session
    _seed_product(db)
    headers = _full_headers(registry, "price-lists")
    _result, load_file, _ = _load_one(
        db,
        registry,
        key="price-lists",
        mode=ImportMode.CREATE,
        headers=headers,
        rows=[_price_row(minimum_quantity="10", unit_price="11.7500")],
    )
    assert load_file.status == "FAILED"
    assert "BASE_PRICE_REQUIRED" in _kinds(load_file)
    assert PriceListService(db).get_general_by_name("General") is None


def test_DL_06_price_duplicate_leaf_existing_base_and_new_break(
    definitions_session: Session,
) -> None:
    registry = _registry()
    db = definitions_session
    _seed_product(db)
    headers = _full_headers(registry, "price-lists")

    # Duplicate surviving leaf keys in one file are rejected.
    _result, duplicate_file, _ = _load_one(
        db,
        registry,
        key="price-lists",
        mode=ImportMode.CREATE,
        headers=headers,
        rows=[_price_row(), _price_row(unit_price="13.0000")],
    )
    assert duplicate_file.status == "FAILED"
    assert "DUPLICATE_KEY" in _kinds(duplicate_file)

    # Create base + one break.
    _result, load_file, _ = _load_one(
        db,
        registry,
        key="price-lists",
        mode=ImportMode.CREATE,
        headers=headers,
        rows=[_price_row(), _price_row(minimum_quantity="10", unit_price="11.7500")],
    )
    assert load_file.status == "COMMITTED", load_file.issues

    # Creating the existing base leaf again conflicts.
    _result, conflict_file, _ = _load_one(
        db,
        registry,
        key="price-lists",
        mode=ImportMode.CREATE,
        headers=headers,
        rows=[_price_row(unit_price="99.0000")],
    )
    assert conflict_file.status == "FAILED"
    assert "PRICE_LEAF_EXISTS" in _kinds(conflict_file)

    # A new break is allowed while the product exists in the range.
    _result, break_file, _ = _load_one(
        db,
        registry,
        key="price-lists",
        mode=ImportMode.CREATE,
        headers=headers,
        rows=[_price_row(minimum_quantity="15", unit_price="11.2500")],
    )
    assert break_file.status == "COMMITTED", break_file.issues
    price_list = PriceListService(db).get_general_by_name("General")
    assert price_list is not None
    breaks = {b.min_qty: b.unit_price for b in price_list.ranges[0].products[0].breaks}
    assert breaks[Decimal("15.0000")] == Decimal("11.2500")
    assert breaks[Decimal("10.0000")] == Decimal("11.7500")


def test_DL_06_price_update_changes_unit_price_only(
    definitions_session: Session,
) -> None:
    registry = _registry()
    db = definitions_session
    _seed_product(db)
    headers = _full_headers(registry, "price-lists")
    _result, load_file, _ = _load_one(
        db,
        registry,
        key="price-lists",
        mode=ImportMode.CREATE,
        headers=headers,
        rows=[_price_row(), _price_row(minimum_quantity="10", unit_price="11.7500")],
    )
    assert load_file.status == "COMMITTED", load_file.issues
    price_list_before = PriceListService(db).get_general_by_name("General")
    assert price_list_before is not None
    range_id_before = price_list_before.ranges[0].id

    _result, load_file, _ = _load_one(
        db,
        registry,
        key="price-lists",
        mode=ImportMode.UPDATE,
        headers=headers,
        rows=[
            _price_row(unit_price="20.0000"),
            _price_row(minimum_quantity="10", unit_price="18.0000"),
        ],
    )
    assert load_file.status == "COMMITTED", load_file.issues
    price_list = PriceListService(db).get_general_by_name("General")
    assert price_list is not None
    assert price_list.ranges[0].id == range_id_before
    product_row = price_list.ranges[0].products[0]
    assert product_row.unit_price == Decimal("20.0000")
    assert product_row.breaks[0].unit_price == Decimal("18.0000")


def test_DL_06_price_ranges_cannot_overlap_in_db_or_file(
    definitions_session: Session,
) -> None:
    registry = _registry()
    db = definitions_session
    _seed_product(db)
    _seed_product(db, sku="SKU-002")
    headers = _full_headers(registry, "price-lists")
    _result, load_file, _ = _load_one(
        db,
        registry,
        key="price-lists",
        mode=ImportMode.CREATE,
        headers=headers,
        rows=[_price_row(valid_from="2027-01-01", valid_to="2027-12-31")],
    )
    assert load_file.status == "COMMITTED", load_file.issues

    # Overlapping the existing database range is rejected.
    _result, overlap_file, _ = _load_one(
        db,
        registry,
        key="price-lists",
        mode=ImportMode.CREATE,
        headers=headers,
        rows=[
            _price_row(
                product_sku="SKU-002",
                valid_from="2027-06-01",
                valid_to="2028-05-31",
            )
        ],
    )
    assert overlap_file.status == "FAILED"
    assert any(
        "overlap" in str(issue.get("message", "")).lower() for issue in (overlap_file.issues or [])
    )

    # Two overlapping ranges inside one file are rejected too.
    _result, file_overlap, _ = _load_one(
        db,
        registry,
        key="price-lists",
        mode=ImportMode.CREATE,
        headers=headers,
        rows=[
            _price_row(
                list_name="Seasonal",
                product_sku="SKU-002",
                valid_from="2028-01-01",
                valid_to="2028-06-30",
            ),
            _price_row(
                list_name="Seasonal",
                product_sku="SKU-002",
                valid_from="2028-06-01",
                valid_to="",
            ),
        ],
    )
    assert file_overlap.status == "FAILED"
    assert any(
        "overlap" in str(issue.get("message", "")).lower() for issue in (file_overlap.issues or [])
    )
