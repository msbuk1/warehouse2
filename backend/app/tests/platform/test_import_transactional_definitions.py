"""Feature 23 stage 2 transactional import definitions (DL-07).

The document rules (duplicate targets, file-wide serials, header agreement,
order-source reuse) run through the real load-session engine where it has
landed; reversal hooks are exercised directly against the persisted
document results because no transactional reversal caller exists in the
engine yet.
"""

from __future__ import annotations

import csv
import io
import uuid
from collections.abc import Iterator
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from app.domains.catalog.models import Product
from app.domains.catalog.service import (
    ProductCategoryService,
    ProductService,
    ProductTypeService,
    UomService,
)
from app.domains.finance.ledger.models import AccountDeterminationRule, VatCode, VatRate
from app.domains.finance.ledger.service import FiscalCalendarService, seed_ledger_defaults
from app.domains.identity.context import ActorContext
from app.domains.identity.policy import PERMISSION_CATALOGUE
from app.domains.inventory.lots.models import InventoryLot, InventoryLotBalance
from app.domains.inventory.lots.services import LotService
from app.domains.inventory.stock.models import InventoryBalance, StockDocument
from app.domains.inventory.stock.services import AdjustmentLine, StockPostingService
from app.domains.partners.models import Customer
from app.domains.partners.service import CustomerService, PaymentTermService, SupplierService
from app.domains.platform.imports.definition import (
    DocumentReversalRefused,
    ImportContext,
    ImportDefinitionRegistry,
    ImportMode,
    ImportRow,
)
from app.domains.platform.imports.definitions import register_import_definitions
from app.domains.platform.imports.load_models import ImportDocumentResult, ImportOrderSource
from app.domains.platform.imports.loads.session_service import LoadSessionService
from app.domains.sales.orders.models import SalesOrder
from app.domains.warehouse.models import Location, Warehouse
from app.domains.warehouse.service import LocationService, WarehouseService
from app.tests.masterdata_helpers import truncate_master_data
from app.tests.platform.conftest import truncate_platform_tables

ALL_PERMISSIONS = frozenset(item.code for item in PERMISSION_CATALOGUE)
ACTOR = "import-txn-test"


def _seed_adjustment_expense(db: Session) -> None:
    rule = db.execute(
        select(AccountDeterminationRule).where(
            AccountDeterminationRule.transaction_type == "STOCK_ADJUSTMENT",
            AccountDeterminationRule.role == "STOCK_ADJUSTMENT_EXPENSE",
        )
    ).scalar_one_or_none()
    if rule is not None:
        return
    from app.domains.finance.ledger.models import Account

    account = db.execute(select(Account).where(Account.code == "5190")).scalar_one()
    db.add(
        AccountDeterminationRule(
            transaction_type="STOCK_ADJUSTMENT",
            role="STOCK_ADJUSTMENT_EXPENSE",
            account_id=account.id,
            priority=0,
            is_active=True,
            created_by="system",
            updated_by="system",
        )
    )
    db.flush()


def _truncate_load_tables(engine: Engine) -> None:
    with engine.begin() as connection:
        for table in (
            "load_session_file",
            "load_session",
            "import_batch_change",
            "import_mapping_profile",
            "import_code_alias",
            "import_document_result",
            "import_row_result",
            "import_order_source",
        ):
            exists = connection.execute(
                text("SELECT to_regclass(:name)"), {"name": f"public.{table}"}
            ).scalar()
            if exists is not None:
                connection.execute(text(f"TRUNCATE TABLE {table} RESTART IDENTITY CASCADE"))


@pytest.fixture()
def transactional_session(platform_engine: Engine) -> Iterator[Session]:
    truncate_master_data(platform_engine)
    truncate_platform_tables(platform_engine)
    _truncate_load_tables(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        seed_ledger_defaults(session)
        _seed_adjustment_expense(session)
        standard_vat = session.execute(
            select(VatCode).where(VatCode.code == "STANDARD")
        ).scalar_one()
        session.add(
            VatRate(
                vat_code_id=standard_vat.id,
                rate_pct=Decimal("20.0000"),
                created_by="system",
                updated_by="system",
            )
        )
        FiscalCalendarService(session).generate_fiscal_year(actor="system")
        session.commit()
        yield session
        session.rollback()
    _truncate_load_tables(platform_engine)
    truncate_master_data(platform_engine)
    truncate_platform_tables(platform_engine)


def _registry() -> ImportDefinitionRegistry:
    registry = ImportDefinitionRegistry()
    register_import_definitions(registry)
    return registry


def _actor_context(login: str = ACTOR) -> ActorContext:
    return ActorContext(
        user_id=uuid.UUID(int=97532),
        login=login,
        display_name=login,
        permissions=ALL_PERMISSIONS,
    )


def _service(db: Session, registry: ImportDefinitionRegistry) -> LoadSessionService:
    ctx = _actor_context()
    return LoadSessionService(db, registry=registry, actor=ctx.login, actor_context=ctx)


def _csv_bytes(headers: list[str], rows: list[dict[str, Any]]) -> bytes:
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(headers)
    for row in rows:
        writer.writerow([row.get(header, "") for header in headers])
    return buffer.getvalue().encode()


def _load_one(
    db: Session,
    registry: ImportDefinitionRegistry,
    *,
    key: str,
    rows: list[dict[str, Any]],
    all_or_nothing: bool = False,
) -> tuple[Any, Any]:
    service = _service(db, registry)
    load_session = service.create_session()
    definition = registry.require(key)
    load_file = service.add_file(
        load_session.id,
        definition_key=key,
        mode=ImportMode.CREATE,
        file_name=f"{key}.csv",
        chunks=[_csv_bytes(list(definition.column_names), rows)],
        all_or_nothing=all_or_nothing,
    )
    db.commit()
    service.validate_file(load_session.id, load_file.id)
    db.commit()
    result = service.commit_session(load_session.id)
    db.commit()
    return result, load_file


def _kinds(load_file: Any) -> list[str]:
    return [str(issue.get("kind")) for issue in (load_file.issues or [])]


def _issues_for(load_file: Any, kind: str) -> list[dict[str, Any]]:
    return [i for i in (load_file.issues or []) if str(i.get("kind")) == kind]


def _context(db: Session, registry: ImportDefinitionRegistry, key: str) -> ImportContext:
    return ImportContext(
        session=db,
        actor=ACTOR,
        mode=ImportMode.CREATE,
        definition=registry.require(key),
        permission_checker=lambda scope: scope in ALL_PERMISSIONS,
    )


# ---------------------------------------------------------------------------
# Seeding
# ---------------------------------------------------------------------------


def _seed_product(db: Session, sku: str = "SKU-001", **overrides: Any) -> Product:
    uom = UomService(db).get_by_code("EA") or UomService(db).create(
        actor=ACTOR, code="EA", description="Each", precision=0
    )
    category = ProductCategoryService(db).get_by_code("GEN") or ProductCategoryService(db).create(
        actor=ACTOR, code="GEN", name="General"
    )
    product_type = ProductTypeService(db).get_by_code("STANDARD") or ProductTypeService(db).create(
        actor=ACTOR, code="STANDARD", name="Standard"
    )
    vat = db.execute(select(VatCode).where(VatCode.code == "STANDARD")).scalar_one()
    kwargs: dict[str, Any] = {
        "actor": ACTOR,
        "sku": sku,
        "description": f"Product {sku}",
        "category_code": category.code,
        "type_code": product_type.code,
        "uom_id": uom.id,
        "lead_time_days": 3,
        "retail_price": Decimal("10.0000"),
        "vat_code_id": vat.id,
    }
    kwargs.update(overrides)
    product = ProductService(db).create(**kwargs)
    db.commit()
    return product


def _seed_warehouse(db: Session, code: str = "WH-1") -> tuple[Warehouse, Location]:
    warehouse = WarehouseService(db).create(actor=ACTOR, code=code, name=f"Warehouse {code}")
    location = LocationService(db).create(actor=ACTOR, warehouse_id=warehouse.id, code="A-01")
    location2 = LocationService(db).create(actor=ACTOR, warehouse_id=warehouse.id, code="A-02")
    db.commit()
    _ = location2
    return warehouse, location


def _seed_customer(db: Session, code: str = "CUS-001") -> Customer:
    term = PaymentTermService(db).get_by_code("NET30") or PaymentTermService(db).create(
        actor=ACTOR, code="NET30", name="Net 30", days=30
    )
    vat = db.execute(select(VatCode).where(VatCode.code == "STANDARD")).scalar_one()
    customer = CustomerService(db).create(
        actor=ACTOR,
        code=code,
        name=f"Customer {code}",
        payment_term_id=term.id,
        credit_limit=Decimal("100000.0000"),
        vat_code_id=vat.id,
        address_line1="1 High Street",
        city="Townsworth",
        postcode="AB1 2CD",
        country_code="GB",
    )
    db.commit()
    return customer


def _seed_supplier(db: Session, code: str = "SUP-001") -> Any:
    term = PaymentTermService(db).get_by_code("NET30") or PaymentTermService(db).create(
        actor=ACTOR, code="NET30", name="Net 30", days=30
    )
    vat = db.execute(select(VatCode).where(VatCode.code == "STANDARD")).scalar_one()
    supplier = SupplierService(db).create(
        actor=ACTOR,
        code=code,
        name=f"Supplier {code}",
        payment_term_id=term.id,
        vat_code_id=vat.id,
    )
    db.commit()
    return supplier


def _stock_row(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "warehouse_code": "WH-1",
        "location_code": "A-01",
        "product_sku": "SKU-001",
        "counted_quantity": "10",
        "reason": "Stocktake",
        "lot_number": "",
        "serial_number": "",
        "expiry_date": "",
    }
    row.update(overrides)
    return row


def _sales_row(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "import_source_reference": "SRC-001",
        "customer_code": "CUS-001",
        "warehouse_code": "WH-1",
        "order_date": "2027-01-15",
        "required_date": "2027-01-22",
        "reference": "",
        "payment_term_code": "NET30",
        "fulfilment_method_code": "",
        "product_sku": "SKU-001",
        "quantity": "2",
        "unit_price": "10.0000",
    }
    row.update(overrides)
    return row


def _purchase_row(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "import_source_reference": "PSRC-001",
        "supplier_code": "SUP-001",
        "warehouse_code": "WH-1",
        "order_date": "2027-01-15",
        "reference": "",
        "payment_term_code": "NET30",
        "product_sku": "SKU-001",
        "quantity": "5",
        "unit_price": "4.0000",
        "expected_date": "2027-01-20",
    }
    row.update(overrides)
    return row


def _balance_on_hand(db: Session, product_id: uuid.UUID, location_id: uuid.UUID) -> Decimal | None:
    row = db.execute(
        select(InventoryBalance).where(
            InventoryBalance.product_id == product_id,
            InventoryBalance.location_id == location_id,
        )
    ).scalar_one_or_none()
    return None if row is None else Decimal(str(row.on_hand))


# ---------------------------------------------------------------------------
# Registry (no database)
# ---------------------------------------------------------------------------


def test_registry_registers_transactional_definitions() -> None:
    registry = _registry()
    keys = [d.key for d in registry.all()]
    assert keys[-3:] == ["stock-adjustments", "sales-orders", "purchase-orders"]
    # Dependency order still resolves with no master dependencies.
    assert [d.key for d in registry.order()][-3:] == keys[-3:]

    catalogue = {item.code for item in PERMISSION_CATALOGUE}
    stock = registry.require("stock-adjustments")
    sales = registry.require("sales-orders")
    purchase = registry.require("purchase-orders")
    for definition in (stock, sales, purchase):
        assert definition.kind == "TRANSACTIONAL"
        assert definition.handler is None
        assert definition.dependencies == ()
        assert definition.view_permission in catalogue
        assert definition.create_permission in catalogue
        assert definition.group_key_of is not None
        assert definition.validate_document is not None
        assert definition.plan_document is not None
        assert definition.execute_document is not None
        assert definition.reverse_document is not None
        sample = definition.sample_row or {}
        parsed_row, errors = definition.validate_row(
            ImportRow(
                row_number=2,
                values={name: str(sample.get(name, "")) for name in definition.column_names},
                parsed={},
            )
        )
        assert errors == [], (definition.key, errors)
        assert set(parsed_row.parsed) == set(definition.column_names)
    assert stock.document_group_column == "warehouse_code"
    assert stock.view_permission == "inventory:stock:view"
    assert stock.create_permission == "inventory:stock:adjust"
    assert sales.document_group_column == "import_source_reference"
    assert sales.view_permission == "sales:order:view"
    assert sales.create_permission == "sales:order:create"
    assert purchase.view_permission == "purchasing:order:view"
    assert purchase.create_permission == "purchasing:order:create"
    assert sales.order_source_fields is not None
    assert purchase.order_source_fields is not None


# ---------------------------------------------------------------------------
# Stock adjustments
# ---------------------------------------------------------------------------


def test_DL_07_stock_adjustment_posts_absolute_quantities(
    transactional_session: Session,
) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    product_one = _seed_product(db, sku="SKU-001")
    product_two = _seed_product(db, sku="SKU-002")
    warehouse = db.execute(select(Warehouse).where(Warehouse.code == "WH-1")).scalar_one()

    _result, load_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[
            _stock_row(product_sku="SKU-001", counted_quantity="10"),
            _stock_row(product_sku="SKU-002", counted_quantity="3"),
        ],
    )
    assert load_file.status == "COMMITTED", load_file.issues
    documents = (
        db.execute(select(StockDocument).where(StockDocument.document_type == "ADJUST"))
        .scalars()
        .all()
    )
    assert len(documents) == 1  # one warehouse+reason group, one document
    location = db.execute(select(Location).where(Location.code == "A-01")).scalar_one()
    assert _balance_on_hand(db, product_one.id, location.id) == Decimal("10")
    assert _balance_on_hand(db, product_two.id, location.id) == Decimal("3")
    assert warehouse.id == documents[0].warehouse_id


def test_DL_07_duplicate_adjustment_target_rejects_document(
    transactional_session: Session,
) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_product(db, sku="SKU-001")

    _result, load_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[
            _stock_row(counted_quantity="10"),
            _stock_row(counted_quantity="10"),
        ],
    )
    duplicates = _issues_for(load_file, "DUPLICATE_ADJUSTMENT_TARGET")
    assert sorted(int(i["source_row"]) for i in duplicates) == [2, 3]
    assert all(i["before"] == "10" for i in duplicates)
    assert db.execute(select(StockDocument)).scalars().all() == []


def test_DL_07_repeated_serial_invalidates_every_affected_document(
    transactional_session: Session,
) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    product = _seed_product(db, sku="SER-001", serial_tracked=True)

    _result, load_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[
            _stock_row(
                product_sku="SER-001", serial_number="SN-1", counted_quantity="1", reason="Count A"
            ),
            _stock_row(
                product_sku="SER-001", serial_number="SN-1", counted_quantity="1", reason="Count B"
            ),
            _stock_row(
                product_sku="SER-001", serial_number="SN-2", counted_quantity="1", reason="Count C"
            ),
        ],
    )
    duplicates = _issues_for(load_file, "DUPLICATE_SERIAL")
    assert sorted(int(i["source_row"]) for i in duplicates) == [2, 3]
    # The independent third document still commits in partial mode.
    location = db.execute(select(Location).where(Location.code == "A-01")).scalar_one()
    assert _balance_on_hand(db, product.id, location.id) == Decimal("1")
    created_serials = (
        db.execute(select(InventoryLot).where(InventoryLot.product_id == product.id))
        .scalars()
        .all()
    )
    assert [lot.serial_number for lot in created_serials] == ["SN-2"]


def test_DL_07_missing_zero_count_target_is_unknown_zero_count_target(
    transactional_session: Session,
) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_product(db, sku="SKU-001")

    _result, load_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[_stock_row(counted_quantity="0")],
    )
    issues = _issues_for(load_file, "UNKNOWN_ZERO_COUNT_TARGET")
    assert [int(i["source_row"]) for i in issues] == [2]
    assert db.execute(select(StockDocument)).scalars().all() == []


def test_DL_07_existing_target_may_count_to_zero(transactional_session: Session) -> None:
    db = transactional_session
    registry = _registry()
    warehouse, location = _seed_warehouse(db)
    product = _seed_product(db, sku="SKU-001")
    StockPostingService(db).post_adjust(
        ACTOR,
        warehouse_id=warehouse.id,
        lines=[
            AdjustmentLine(
                product_id=product.id, location_id=location.id, counted_quantity=Decimal("5")
            )
        ],
        reason="Seed count",
    )
    db.commit()

    _result, load_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[_stock_row(counted_quantity="0")],
    )
    assert _issues_for(load_file, "UNKNOWN_ZERO_COUNT_TARGET") == []
    assert _balance_on_hand(db, product.id, location.id) == Decimal("0")


def test_DL_07_adjustment_creates_missing_lot_for_positive_count(
    transactional_session: Session,
) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    product = _seed_product(db, sku="LOT-001", lot_tracked=True, lot_policy="FEFO")
    location = db.execute(select(Location).where(Location.code == "A-01")).scalar_one()

    _result, load_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[_stock_row(product_sku="LOT-001", lot_number="LOT-1", counted_quantity="5")],
    )
    assert load_file.status == "COMMITTED", load_file.issues
    lot = db.execute(
        select(InventoryLot).where(
            InventoryLot.product_id == product.id, InventoryLot.lot_number == "LOT-1"
        )
    ).scalar_one()
    lot_balance = db.execute(
        select(InventoryLotBalance).where(
            InventoryLotBalance.lot_id == lot.id, InventoryLotBalance.location_id == location.id
        )
    ).scalar_one()
    assert Decimal(str(lot_balance.qty)) == Decimal("5")


def test_DL_07_expiry_tracked_lot_requires_expiry_date(transactional_session: Session) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_product(db, sku="EXP-001", lot_tracked=True, lot_policy="FEFO", expiry_tracked=True)

    _result, load_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[_stock_row(product_sku="EXP-001", lot_number="LOT-9", counted_quantity="2")],
    )
    missing = _issues_for(load_file, "MISSING_REQUIRED")
    assert any(i["field"] == "expiry_date" for i in missing), load_file.issues
    assert db.execute(select(InventoryLot)).scalars().all() == []

    _result, ok_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[
            _stock_row(
                product_sku="EXP-001",
                lot_number="LOT-9",
                counted_quantity="2",
                expiry_date="2027-06-30",
            )
        ],
    )
    assert ok_file.status == "COMMITTED", ok_file.issues
    lot = db.execute(select(InventoryLot)).scalar_one()
    assert lot.expiry_date == date(2027, 6, 30)


def test_DL_07_lot_belonging_to_another_product_rejected(transactional_session: Session) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    owner = _seed_product(db, sku="LOT-001", lot_tracked=True, lot_policy="FEFO")
    _seed_product(db, sku="LOT-002", lot_tracked=True, lot_policy="FEFO")
    LotService(db).create_lot(ACTOR, product_id=owner.id, lot_number="SHARED-1")
    db.commit()

    _result, load_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[_stock_row(product_sku="LOT-002", lot_number="SHARED-1", counted_quantity="1")],
    )
    invalid = [i for i in _issues_for(load_file, "INVALID_VALUE") if i["field"] == "lot_number"]
    assert invalid, load_file.issues
    assert db.execute(select(StockDocument)).scalars().all() == []


def test_DL_07_untracked_product_rejects_lot_number(transactional_session: Session) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_product(db, sku="SKU-001")

    _result, load_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[_stock_row(lot_number="LOT-1", counted_quantity="1")],
    )
    invalid = [i for i in _issues_for(load_file, "INVALID_VALUE") if i["field"] == "lot_number"]
    assert invalid, load_file.issues


def test_DL_07_different_lots_same_location_valid(transactional_session: Session) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    product = _seed_product(db, sku="LOT-001", lot_tracked=True, lot_policy="FEFO")
    location = db.execute(select(Location).where(Location.code == "A-01")).scalar_one()

    _result, load_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[
            _stock_row(product_sku="LOT-001", lot_number="LOT-A", counted_quantity="2"),
            _stock_row(product_sku="LOT-001", lot_number="LOT-B", counted_quantity="3"),
        ],
    )
    assert load_file.status == "COMMITTED", load_file.issues
    assert _balance_on_hand(db, product.id, location.id) == Decimal("5")
    lot_balances = db.execute(select(InventoryLotBalance)).scalars().all()
    assert sorted(Decimal(str(b.qty)) for b in lot_balances) == [Decimal("2"), Decimal("3")]


def test_DL_07_stock_group_key_fallbacks(transactional_session: Session) -> None:
    db = transactional_session
    registry = _registry()
    warehouse, _location = _seed_warehouse(db)
    definition = registry.require("stock-adjustments")
    assert definition.group_key_of is not None

    def row(values: dict[str, Any]) -> ImportRow:
        return ImportRow(row_number=2, values=values, parsed=dict(values))

    resolved = row({"warehouse_code": "WH-1", "reason": " Stocktake "})
    assert definition.group_key_of(db, resolved) == f"{warehouse.id}:Stocktake"
    unknown = row({"warehouse_code": "NOPE", "reason": "Stocktake"})
    assert definition.group_key_of(db, unknown) == "bad-warehouse:NOPE:Stocktake"
    blank = row({"warehouse_code": "WH-1", "reason": "   "})
    assert definition.group_key_of(db, blank) is None


# ---------------------------------------------------------------------------
# Sales orders
# ---------------------------------------------------------------------------


def test_DL_07_order_template_creates_strict_validated_planned_order(
    transactional_session: Session,
) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_customer(db)
    _seed_product(db, sku="SKU-001")
    _seed_product(db, sku="SKU-002")

    _result, load_file = _load_one(
        db,
        registry,
        key="sales-orders",
        rows=[
            _sales_row(),
            _sales_row(product_sku="SKU-002", quantity="3", unit_price="5.0000"),
        ],
    )
    assert load_file.status == "COMMITTED", load_file.issues
    orders = db.execute(select(SalesOrder)).scalars().all()
    assert len(orders) == 1
    order = orders[0]
    assert order.status == 10
    assert len(order.lines) == 2
    assert all(line.quantity_allocated == 0 for line in order.lines)
    sources = db.execute(select(ImportOrderSource)).scalars().all()
    assert [(s.order_definition_key, s.normalised_source_reference) for s in sources] == [
        ("sales-orders", "SRC-001")
    ]
    assert sources[0].sales_order_id == order.id
    results = db.execute(select(ImportDocumentResult)).scalars().all()
    assert [(r.document_type, r.outcome) for r in results] == [("SALES_ORDER", "COMMITTED")]


def test_DL_07_header_mismatch_rejects_group(transactional_session: Session) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_customer(db, code="CUS-001")
    _seed_customer(db, code="CUS-002")
    _seed_product(db, sku="SKU-001")
    _seed_product(db, sku="SKU-002")

    _result, load_file = _load_one(
        db,
        registry,
        key="sales-orders",
        rows=[_sales_row(), _sales_row(customer_code="CUS-002", product_sku="SKU-002")],
    )
    mismatches = _issues_for(load_file, "HEADER_MISMATCH")
    assert {int(i["source_row"]) for i in mismatches} == {2, 3}
    assert all(i["field"] == "customer_code" for i in mismatches)
    assert db.execute(select(SalesOrder)).scalars().all() == []


def test_DL_07_blank_source_reference_ungrouped(transactional_session: Session) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_customer(db)
    _seed_product(db, sku="SKU-001")

    _result, load_file = _load_one(
        db,
        registry,
        key="sales-orders",
        rows=[_sales_row(import_source_reference="")],
    )
    assert "MISSING_REQUIRED" in _kinds(load_file)
    assert db.execute(select(SalesOrder)).scalars().all() == []


def test_DL_07_reused_order_source_reference_is_rejected(transactional_session: Session) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_customer(db)
    _seed_product(db, sku="SKU-001")

    _first_result, first_file = _load_one(db, registry, key="sales-orders", rows=[_sales_row()])
    assert first_file.status == "COMMITTED", first_file.issues

    _second_result, second_file = _load_one(
        db, registry, key="sales-orders", rows=[_sales_row(quantity="9")]
    )
    reused = _issues_for(second_file, "ORDER_SOURCE_EXISTS")
    assert [int(i["source_row"]) for i in reused] == [2]
    assert len(db.execute(select(SalesOrder)).scalars().all()) == 1


def test_DL_07_sales_and_purchase_may_share_source_reference(
    transactional_session: Session,
) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_customer(db)
    _seed_supplier(db)
    _seed_product(db, sku="SKU-001")

    _sales_result, sales_file = _load_one(
        db,
        registry,
        key="sales-orders",
        rows=[_sales_row(import_source_reference="SHARED-1")],
    )
    assert sales_file.status == "COMMITTED", sales_file.issues
    _purchase_result, purchase_file = _load_one(
        db,
        registry,
        key="purchase-orders",
        rows=[_purchase_row(import_source_reference="SHARED-1")],
    )
    assert purchase_file.status == "COMMITTED", purchase_file.issues
    sources = (
        db.execute(select(ImportOrderSource).order_by(ImportOrderSource.order_definition_key))
        .scalars()
        .all()
    )
    assert [(s.order_definition_key, s.normalised_source_reference) for s in sources] == [
        ("purchase-orders", "SHARED-1"),
        ("sales-orders", "SHARED-1"),
    ]


def test_DL_07_strict_validation_unknown_customer_creates_nothing(
    transactional_session: Session,
) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_product(db, sku="SKU-001")

    _result, load_file = _load_one(
        db,
        registry,
        key="sales-orders",
        rows=[_sales_row(customer_code="NOPE")],
    )
    assert "UNKNOWN_REFERENCE" in _kinds(load_file)
    assert db.execute(select(SalesOrder)).scalars().all() == []


# ---------------------------------------------------------------------------
# Purchase orders
# ---------------------------------------------------------------------------


def test_DL_07_purchase_order_creates_planned(transactional_session: Session) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_supplier(db)
    _seed_product(db, sku="SKU-001")

    _result, load_file = _load_one(
        db,
        registry,
        key="purchase-orders",
        rows=[_purchase_row()],
    )
    assert load_file.status == "COMMITTED", load_file.issues
    from app.domains.purchasing.orders.models import PurchaseOrder

    orders = db.execute(select(PurchaseOrder)).scalars().all()
    doc_issues = [
        (r.outcome, [i.get("message") for i in (r.issues or [])])
        for r in db.execute(select(ImportDocumentResult)).scalars().all()
    ]
    assert len(orders) == 1, doc_issues
    assert orders[0].status == 10
    assert len(orders[0].lines) == 1
    assert Decimal(str(orders[0].lines[0].unit_cost)) == Decimal("4.0000")


# ---------------------------------------------------------------------------
# Reversal hooks (direct; no engine caller yet)
# ---------------------------------------------------------------------------


def test_DL_07_reverse_stock_adjustment_hook(transactional_session: Session) -> None:
    db = transactional_session
    registry = _registry()
    warehouse, location = _seed_warehouse(db)
    product = _seed_product(db, sku="SKU-001")

    _result, load_file = _load_one(
        db,
        registry,
        key="stock-adjustments",
        rows=[_stock_row(counted_quantity="7")],
    )
    assert load_file.status == "COMMITTED", load_file.issues
    assert _balance_on_hand(db, product.id, location.id) == Decimal("7")

    definition = registry.require("stock-adjustments")
    assert definition.reverse_document is not None
    document_result = db.execute(select(ImportDocumentResult)).scalar_one()
    outcome = definition.reverse_document(
        db, document_result, _context(db, registry, "stock-adjustments")
    )
    db.commit()
    assert outcome["reversed"] is True
    assert _balance_on_hand(db, product.id, location.id) == Decimal("0")

    with pytest.raises(DocumentReversalRefused):
        definition.reverse_document(
            db, document_result, _context(db, registry, "stock-adjustments")
        )
    db.rollback()
    _ = warehouse


def test_DL_07_reverse_planned_sales_order_and_refuse_progressed(
    transactional_session: Session,
) -> None:
    db = transactional_session
    registry = _registry()
    _seed_warehouse(db)
    _seed_customer(db)
    _seed_product(db, sku="SKU-001")

    _result, load_file = _load_one(db, registry, key="sales-orders", rows=[_sales_row()])
    assert load_file.status == "COMMITTED", load_file.issues

    definition = registry.require("sales-orders")
    assert definition.reverse_document is not None
    document_result = db.execute(select(ImportDocumentResult)).scalar_one()
    outcome = definition.reverse_document(
        db, document_result, _context(db, registry, "sales-orders")
    )
    db.commit()
    assert outcome["reversed"] is True
    order = db.execute(select(SalesOrder)).scalar_one()
    assert order.status == 99

    # A progressed (Entered) order is refused rather than forced.
    _result, second_file = _load_one(
        db,
        registry,
        key="sales-orders",
        rows=[_sales_row(import_source_reference="SRC-002")],
    )
    assert second_file.status == "COMMITTED", second_file.issues
    second_result = db.execute(
        select(ImportDocumentResult).where(ImportDocumentResult.document_group_key == "SRC-002")
    ).scalar_one()
    progressed = db.get(SalesOrder, second_result.document_id)
    assert progressed is not None
    progressed.status = 20
    db.commit()
    with pytest.raises(DocumentReversalRefused):
        definition.reverse_document(db, second_result, _context(db, registry, "sales-orders"))
    db.rollback()
    refreshed = db.get(SalesOrder, second_result.document_id)
    assert refreshed is not None
    assert refreshed.status == 20
