"""Migration 20261231_0081 natural keys for category and type (ADR-0056).

Round trips against the dedicated test database selected by the shared
fixtures: the previous-head test seeds rows at ``20261230_0080`` and proves
the backfills, the empty-string scope sentinel, the text ``owner_id`` and the
recreated views; the downgrade test proves the best-effort rollback restores
the UUID schema (with regenerated lookup ids, as ADR-0056 accepts); the
from-empty test covers the empty-database path. Every destructive round trip
runs only against the dedicated test database.

The seeded determination rules use ``GOODS_RECEIPT``/``COGS``: the migrations
seed one company-default rule per role for ``GENERIC``, so a ``GENERIC`` scope
would collide with the seeded rows. Money values are ``Decimal``.
"""

from __future__ import annotations

import os
import uuid
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import IntegrityError

_BACKEND_DIR = Path(__file__).resolve().parents[3]
PREVIOUS_REVISION = "20261230_0080"
REVISION = "20261231_0081"

_NULL_UUID_SENTINEL = "COALESCE(product_category_id, '00000000-0000-0000-0000-000000000000'::uuid)"
_CODE_SENTINEL = "COALESCE(product_category_code, ''::character varying)"


def _alembic_config() -> Config:
    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    return config


def _columns(url: str, table: str) -> set[str]:
    engine = create_engine(url)
    try:
        with engine.connect() as connection:
            rows = connection.execute(
                text(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_schema = 'public' AND table_name = :table"
                ),
                {"table": table},
            )
            return {row.column_name for row in rows}
    finally:
        engine.dispose()


def _seed(url: str) -> dict[str, str]:
    """Insert a category, a type, two products, three discounts, two
    determination rules and two dimension defaults at the previous revision.

    Every code carries a fresh suffix: the round trips do not truncate, and
    several reference rows carry unique codes, so fixed codes would collide on
    the second run.
    """
    suffix = uuid.uuid4().hex[:8].upper()
    ids = {
        "uom": str(uuid.uuid4()),
        "category": str(uuid.uuid4()),
        "ptype": str(uuid.uuid4()),
        "product1": str(uuid.uuid4()),
        "product2": str(uuid.uuid4()),
        "customer": str(uuid.uuid4()),
        "account": str(uuid.uuid4()),
        "discount_category": str(uuid.uuid4()),
        "discount_type": str(uuid.uuid4()),
        "discount_product": str(uuid.uuid4()),
        "adr_with_category": str(uuid.uuid4()),
        "adr_without_category": str(uuid.uuid4()),
        "dimension": str(uuid.uuid4()),
        "value": str(uuid.uuid4()),
        "default_category": str(uuid.uuid4()),
        "default_customer": str(uuid.uuid4()),
    }
    ids["category_code"] = f"C{suffix}"
    ids["ptype_code"] = f"T{suffix}"
    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            connection.execute(
                text("INSERT INTO uom (id, code, description) VALUES (:id, :code, :name)"),
                {"id": ids["uom"], "code": f"U{suffix}", "name": f"Unit {suffix}"},
            )
            connection.execute(
                text("INSERT INTO product_category (id, code, name) VALUES (:id, :code, :name)"),
                {
                    "id": ids["category"],
                    "code": ids["category_code"],
                    "name": f"Category {suffix}",
                },
            )
            connection.execute(
                text("INSERT INTO product_type (id, code, name) VALUES (:id, :code, :name)"),
                {"id": ids["ptype"], "code": ids["ptype_code"], "name": f"Type {suffix}"},
            )
            for key, sku in (("product1", f"MIG1-{suffix}"), ("product2", f"MIG2-{suffix}")):
                connection.execute(
                    text(
                        "INSERT INTO product (id, sku, description, category_id, type_id, "
                        "uom_id, lead_time_days) "
                        "VALUES (:id, :sku, :sku, :category, :ptype, :uom, 3)"
                    ),
                    {
                        "id": ids[key],
                        "sku": sku,
                        "category": ids["category"],
                        "ptype": ids["ptype"],
                        "uom": ids["uom"],
                    },
                )
            connection.execute(
                text("INSERT INTO customer (id, code, name) VALUES (:id, :code, :name)"),
                {"id": ids["customer"], "code": f"M{suffix}", "name": f"Customer {suffix}"},
            )
            connection.execute(
                text(
                    "INSERT INTO account (id, code, name, account_type) "
                    "VALUES (:id, :code, :name, 'EXPENSE')"
                ),
                {"id": ids["account"], "code": f"A{suffix}", "name": f"Account {suffix}"},
            )
            connection.execute(
                text(
                    "INSERT INTO discount (id, scope_type, category_id, discount_pct) "
                    "VALUES (:id, 'CATEGORY', :category, :pct)"
                ),
                {
                    "id": ids["discount_category"],
                    "category": ids["category"],
                    "pct": Decimal("5.00"),
                },
            )
            connection.execute(
                text(
                    "INSERT INTO discount (id, scope_type, product_type_id, discount_pct) "
                    "VALUES (:id, 'TYPE', :ptype, :pct)"
                ),
                {"id": ids["discount_type"], "ptype": ids["ptype"], "pct": Decimal("7.00")},
            )
            connection.execute(
                text(
                    "INSERT INTO discount (id, scope_type, product_id, discount_pct) "
                    "VALUES (:id, 'PRODUCT', :product, :pct)"
                ),
                {
                    "id": ids["discount_product"],
                    "product": ids["product1"],
                    "pct": Decimal("10.00"),
                },
            )
            connection.execute(
                text(
                    "INSERT INTO account_determination_rule "
                    "(id, transaction_type, role, product_category_id, account_id) "
                    "VALUES (:id, 'GOODS_RECEIPT', 'COGS', :category, :account)"
                ),
                {
                    "id": ids["adr_with_category"],
                    "category": ids["category"],
                    "account": ids["account"],
                },
            )
            connection.execute(
                text(
                    "INSERT INTO account_determination_rule "
                    "(id, transaction_type, role, account_id) "
                    "VALUES (:id, 'GOODS_RECEIPT', 'COGS', :account)"
                ),
                {"id": ids["adr_without_category"], "account": ids["account"]},
            )
            connection.execute(
                text(
                    "INSERT INTO dimension (id, code, name, required_for) "
                    "VALUES (:id, :code, :name, 'NONE')"
                ),
                {"id": ids["dimension"], "code": f"D{suffix}", "name": f"Dimension {suffix}"},
            )
            connection.execute(
                text(
                    "INSERT INTO dimension_value (id, dimension_id, code, name) "
                    "VALUES (:id, :dimension, :code, :name)"
                ),
                {
                    "id": ids["value"],
                    "dimension": ids["dimension"],
                    "code": f"V{suffix}",
                    "name": f"Value {suffix}",
                },
            )
            connection.execute(
                text(
                    "INSERT INTO dimension_default (id, owner_type, owner_id, dimension_id, "
                    "value_id) VALUES (:id, 'product_category', :category, :dimension, :value)"
                ),
                {
                    "id": ids["default_category"],
                    "category": ids["category"],
                    "dimension": ids["dimension"],
                    "value": ids["value"],
                },
            )
            connection.execute(
                text(
                    "INSERT INTO dimension_default (id, owner_type, owner_id, dimension_id, "
                    "value_id) VALUES (:id, 'customer', :customer, :dimension, :value)"
                ),
                {
                    "id": ids["default_customer"],
                    "customer": ids["customer"],
                    "dimension": ids["dimension"],
                    "value": ids["value"],
                },
            )
    finally:
        engine.dispose()
    return ids


def _clear_newer_dimension_default_owners(url: str) -> None:
    """Remove dimension defaults with the newer owner types.

    Migration 20261209_0023's downgrade restores the original four-value
    ``owner_type`` check, so rows owned by a product category or customer
    group cannot survive the fixture's ``downgrade base``. The rows have
    served their purpose by then (every assertion runs before this).
    """
    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            connection.execute(
                text(
                    "DELETE FROM dimension_default WHERE owner_type NOT IN "
                    "('customer', 'supplier', 'product', 'warehouse')"
                )
            )
    finally:
        engine.dispose()


def _round_trip(config: Config, test_database_url: str, body: Any) -> None:
    """Run ``body`` between a base→previous upgrade and a base→head restore."""
    from app.core.config import get_settings

    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    try:
        _clear_newer_dimension_default_owners(test_database_url)
        command.downgrade(config, "base")
        command.upgrade(config, PREVIOUS_REVISION)
        body()
    finally:
        try:
            _clear_newer_dimension_default_owners(test_database_url)
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


def test_20261231_0081_migrates_from_the_previous_head(
    test_database_url: str, platform_engine: Engine
) -> None:
    """Rows seeded at 20261230_0080 are remapped to codes and the views lose
    the raw UUID columns."""
    _ = platform_engine
    config = _alembic_config()

    def body() -> None:
        ids = _seed(test_database_url)
        assert {"category_id", "type_id"} <= _columns(test_database_url, "product")
        assert {"category_code", "type_code"}.isdisjoint(_columns(test_database_url, "product"))

        command.upgrade(config, "head")
        engine = create_engine(test_database_url)
        try:
            with engine.connect() as connection:
                # Backfills.
                rows = connection.execute(
                    text(
                        "SELECT sku, category_code, type_code FROM product "
                        "WHERE sku LIKE :sku ORDER BY sku"
                    ),
                    {"sku": f"%-{ids['category_code'][1:]}"},
                ).all()
                assert [(sku, cat, typ) for sku, cat, typ in rows] == [
                    (f"MIG1-{ids['category_code'][1:]}", ids["category_code"], ids["ptype_code"]),
                    (f"MIG2-{ids['category_code'][1:]}", ids["category_code"], ids["ptype_code"]),
                ]
                discounts = {
                    scope: (category, ptype)
                    for scope, category, ptype in connection.execute(
                        text(
                            "SELECT scope_type, category_code, product_type_code "
                            "FROM discount WHERE id::text IN (:a, :b, :c)"
                        ),
                        {
                            "a": ids["discount_category"],
                            "b": ids["discount_type"],
                            "c": ids["discount_product"],
                        },
                    )
                }
                assert discounts == {
                    "CATEGORY": (ids["category_code"], None),
                    "TYPE": (None, ids["ptype_code"]),
                    "PRODUCT": (None, None),
                }
                rules = {
                    rule: category
                    for rule, category in connection.execute(
                        text(
                            "SELECT id::text, product_category_code "
                            "FROM account_determination_rule WHERE id::text IN (:a, :b)"
                        ),
                        {"a": ids["adr_with_category"], "b": ids["adr_without_category"]},
                    )
                }
                assert rules == {
                    ids["adr_with_category"]: ids["category_code"],
                    ids["adr_without_category"]: None,
                }

                # The scope unique index now coalesces to '' for the category.
                indexdef = connection.execute(
                    text(
                        "SELECT indexdef FROM pg_indexes "
                        "WHERE indexname = 'uq_account_determination_rule_scope'"
                    )
                ).scalar_one()
                assert _CODE_SENTINEL in indexdef
                assert "product_category_id" not in indexdef

                # dimension_default.owner_id holds the code for a category row
                # and the plain UUID text for every other owner type.
                owners = {
                    row[0]: row[1]
                    for row in connection.execute(
                        text(
                            "SELECT owner_type, owner_id FROM dimension_default "
                            "WHERE dimension_id = :dimension"
                        ),
                        {"dimension": ids["dimension"]},
                    )
                }
                assert owners == {
                    "product_category": ids["category_code"],
                    "customer": ids["customer"],
                }
                assert (
                    connection.execute(
                        text(
                            "SELECT count(*) FROM pg_indexes WHERE tablename = 'dimension_default' "
                            "AND indexname IN ('uq_dimension_default_owner_dimension', "
                            "'ix_dimension_default_owner')"
                        )
                    ).scalar_one()
                    == 2
                )

                # The lookup primary keys are code; the id columns are gone.
                for table in ("product_category", "product_type"):
                    pk = connection.execute(
                        text(
                            "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                            "WHERE conrelid = to_regclass(:table) AND conname = :name"
                        ),
                        {"table": table, "name": f"pk_{table}"},
                    ).scalar_one()
                    assert pk == "PRIMARY KEY (code)"
                assert "id" not in _columns(test_database_url, "product_category")
                assert "id" not in _columns(test_database_url, "product_type")

                # The views expose codes and names, never the raw UUID columns.
                product_columns = _columns(test_database_url, "reporting_products")
                assert {
                    "category_code",
                    "category_name",
                    "type_code",
                    "type_name",
                } <= product_columns
                assert {"category_id", "type_id"}.isdisjoint(product_columns)
                stock_columns = _columns(test_database_url, "reporting_stock_balances")
                assert "category_id" not in stock_columns

                # The reporting role keeps SELECT on both recreated views.
                if connection.execute(
                    text("SELECT count(*) FROM pg_roles WHERE rolname = 'warehouse2_reporting'")
                ).scalar_one():
                    granted = {
                        row.table_name
                        for row in connection.execute(
                            text(
                                "SELECT table_name FROM information_schema.role_table_grants "
                                "WHERE grantee = 'warehouse2_reporting' "
                                "AND privilege_type = 'SELECT' "
                                "AND table_name IN "
                                "('reporting_products', 'reporting_stock_balances')"
                            )
                        )
                    }
                    assert granted == {"reporting_products", "reporting_stock_balances"}

                # The scope unique index still enforces one active rule per
                # scope: a second no-category rule must fail through the ''
                # sentinel.
                with pytest.raises(IntegrityError), engine.begin() as duplicate:
                    duplicate.execute(
                        text(
                            "INSERT INTO account_determination_rule "
                            "(id, transaction_type, role, account_id) "
                            "VALUES (:id, 'GOODS_RECEIPT', 'COGS', :account)"
                        ),
                        {"id": str(uuid.uuid4()), "account": ids["account"]},
                    )
        finally:
            engine.dispose()

    _round_trip(config, test_database_url, body)


def test_20261231_0081_downgrade_restores_the_previous_schema(
    test_database_url: str, platform_engine: Engine
) -> None:
    """The best-effort downgrade brings back the UUID schema and the old views,
    remapping references to regenerated lookup ids (ADR-0056's accepted loss)."""
    _ = platform_engine
    config = _alembic_config()

    def body() -> None:
        ids = _seed(test_database_url)
        command.upgrade(config, "head")
        command.downgrade(config, PREVIOUS_REVISION)

        assert {"category_id", "type_id"} <= _columns(test_database_url, "product")
        assert {"category_code", "type_code"}.isdisjoint(_columns(test_database_url, "product"))
        engine = create_engine(test_database_url)
        try:
            with engine.connect() as connection:
                # References are remapped by code to the regenerated lookup ids.
                rows = connection.execute(
                    text(
                        "SELECT p.sku, p.category_id = pc.id, p.type_id = pt.id "
                        "FROM product p JOIN product_category pc ON pc.code = :category "
                        "JOIN product_type pt ON pt.code = :ptype WHERE p.sku LIKE :sku"
                    ),
                    {
                        "category": ids["category_code"],
                        "ptype": ids["ptype_code"],
                        "sku": f"%-{ids['category_code'][1:]}",
                    },
                ).all()
                assert rows and all(category_ok and type_ok for _, category_ok, type_ok in rows)
                rule_ok = connection.execute(
                    text(
                        "SELECT adr.product_category_id = pc.id "
                        "FROM account_determination_rule adr, product_category pc "
                        "WHERE adr.id::text = :rule AND pc.code = :category"
                    ),
                    {"rule": ids["adr_with_category"], "category": ids["category_code"]},
                ).scalar_one()
                assert rule_ok is True
                owners = {
                    row[0]: row[1]
                    for row in connection.execute(
                        text(
                            "SELECT dd.owner_type, dd.owner_id = pc.id FROM dimension_default dd "
                            "JOIN product_category pc ON pc.code = :category "
                            "WHERE dd.dimension_id = :dimension "
                            "AND dd.owner_type = 'product_category'"
                        ),
                        {"category": ids["category_code"], "dimension": ids["dimension"]},
                    )
                }
                assert owners == {"product_category": True}
                customer_owner = connection.execute(
                    text("SELECT owner_id::text FROM dimension_default WHERE id::text = :id"),
                    {"id": ids["default_customer"]},
                ).scalar_one()
                assert customer_owner == ids["customer"]

                # Old primary keys, unique constraints and foreign keys.
                for table in ("product_category", "product_type"):
                    pk = connection.execute(
                        text(
                            "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                            "WHERE conrelid = to_regclass(:table) AND conname = :name"
                        ),
                        {"table": table, "name": f"pk_{table}"},
                    ).scalar_one()
                    assert pk == "PRIMARY KEY (id)"
                    assert (
                        connection.execute(
                            text(
                                "SELECT count(*) FROM pg_constraint "
                                "WHERE conrelid = to_regclass(:table) AND conname = :name"
                            ),
                            {"table": table, "name": f"uq_{table}_code"},
                        ).scalar_one()
                        == 1
                    )
                foreign_keys = {
                    row.conname
                    for row in connection.execute(
                        text(
                            "SELECT conname FROM pg_constraint WHERE contype = 'f' AND conrelid IN "
                            "(to_regclass('product'), to_regclass('discount'), "
                            "to_regclass('account_determination_rule'))"
                        )
                    )
                }
                assert {
                    "fk_product_category_id_product_category",
                    "fk_product_type_id_product_type",
                    "fk_discount_category_id_product_category",
                    "fk_discount_product_type_id_product_type",
                    "fk_adr_product_category_id_product_category",
                } <= foreign_keys

                # The null-UUID sentinel scope index and the old scope CHECK.
                indexdef = connection.execute(
                    text(
                        "SELECT indexdef FROM pg_indexes "
                        "WHERE indexname = 'uq_account_determination_rule_scope'"
                    )
                ).scalar_one()
                assert _NULL_UUID_SENTINEL in indexdef
                assert "product_category_code" not in indexdef

                # Both views are back on their pre-179b definitions.
                assert {"category_id", "type_id"} <= _columns(
                    test_database_url, "reporting_products"
                )
                assert "category_id" in _columns(test_database_url, "reporting_stock_balances")
                definition = connection.execute(
                    text("SELECT pg_get_viewdef('reporting_products'::regclass)")
                ).scalar_one()
                assert "category_ref.id = r.category_id" in definition

        finally:
            engine.dispose()

        # Round trip: upgrading again remaps the rows back to codes.
        command.upgrade(config, "head")
        engine = create_engine(test_database_url)
        try:
            with engine.connect() as connection:
                category_code = connection.execute(
                    text("SELECT category_code FROM product WHERE sku = :sku"),
                    {"sku": f"MIG1-{ids['category_code'][1:]}"},
                ).scalar_one()
                assert category_code == ids["category_code"]
        finally:
            engine.dispose()

    _round_trip(config, test_database_url, body)


def test_20261231_0081_migration_is_in_a_linear_chain() -> None:
    """The revision chain is linear and sits on the 20261230_0080 revision."""
    script = ScriptDirectory.from_config(_alembic_config())
    revision = script.get_revision(REVISION)
    assert revision is not None
    assert revision.down_revision == PREVIOUS_REVISION
    # get_current_head() raises when the chain has more than one head. Later
    # migrations may follow this one, so check it is on the way to the head.
    head = script.get_current_head()
    assert head is not None
    assert REVISION in {item.revision for item in script.iterate_revisions(head, "base")}


def test_20261231_0081_upgrades_from_an_empty_database(
    test_database_url: str, platform_engine: Engine
) -> None:
    """From base the upgrade runs cleanly: the empty-database path."""
    _ = platform_engine
    config = _alembic_config()
    from app.core.config import get_settings

    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    try:
        command.downgrade(config, "base")
        command.upgrade(config, "head")
    finally:
        os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
        get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        with engine.connect() as connection:
            pk = connection.execute(
                text(
                    "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                    "WHERE conrelid = 'product_category'::regclass "
                    "AND conname = 'pk_product_category'"
                )
            ).scalar_one()
            assert pk == "PRIMARY KEY (code)"
    finally:
        engine.dispose()
