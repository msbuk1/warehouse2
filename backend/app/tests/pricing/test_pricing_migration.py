"""Migration 20261217_0048 pricing hierarchy data mapping and round trip."""

from __future__ import annotations

import os
import uuid
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import Engine, create_engine, text

_BACKEND_DIR = Path(__file__).resolve().parents[3]


def _alembic_config() -> Any:
    from alembic.config import Config

    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    return config


def _hierarchy(
    connection: Any,
) -> dict[str, list[dict[str, Any]]]:
    """Return ranges with nested product/break rows keyed by price-list name."""

    result: dict[str, list[dict[str, Any]]] = {}
    lists = list(
        connection.execute(
            text("SELECT id, name, customer_id, is_active, version FROM price_list")
        ).mappings()
    )
    for row in lists:
        result[row["name"]] = []
    ranges = connection.execute(
        text(
            "SELECT r.id, r.price_list_id, r.valid_from, r.valid_to "
            "FROM price_list_range r ORDER BY r.valid_from NULLS FIRST, r.id"
        )
    ).mappings()
    by_list_id = {row["id"]: row["name"] for row in lists}
    range_name: dict[Any, str] = {}
    range_entry: dict[Any, dict[str, Any]] = {}
    for row in ranges:
        name = by_list_id[row["price_list_id"]]
        entry: dict[str, Any] = {
            "valid_from": row["valid_from"],
            "valid_to": row["valid_to"],
            "products": [],
        }
        result[name].append(entry)
        range_name[row["id"]] = name
        range_entry[row["id"]] = entry
    products = connection.execute(
        text(
            "SELECT id, range_id, product_id, unit_price "
            "FROM price_list_product ORDER BY product_id"
        )
    ).mappings()
    product_entry: dict[Any, dict[str, Any]] = {}
    for row in products:
        entry = {
            "product_id": row["product_id"],
            "unit_price": row["unit_price"],
            "breaks": [],
        }
        range_entry[row["range_id"]]["products"].append(entry)
        product_entry[row["id"]] = entry
    breaks = connection.execute(
        text(
            "SELECT price_list_product_id, min_qty, unit_price "
            "FROM price_list_break ORDER BY min_qty"
        )
    ).mappings()
    for row in breaks:
        product_entry[row["price_list_product_id"]]["breaks"].append(
            {
                "min_qty": row["min_qty"],
                "unit_price": row["unit_price"],
            }
        )
    return result


def test_20261217_0048_pricing_hierarchy_migration_and_round_trip(
    test_database_url: str, platform_engine: Engine
) -> None:
    """Legacy flat rows map into the hierarchy and downgrade/upgrade round trips."""

    from alembic import command

    from app.core.config import get_settings

    _ = platform_engine
    config = _alembic_config()
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    ids = {
        name: uuid.uuid4()
        for name in (
            "uom",
            "category",
            "ptype",
            "product1",
            "product2",
            "customer",
            "pl_general",
            "pl_empty",
            "line1",
            "line2",
            "line3",
            "line4",
            "cp1",
            "cp2",
            "cp3",
            "cp4",
        )
    }
    try:
        command.downgrade(config, "20261217_0047")
        with engine.begin() as connection:
            connection.execute(
                text(
                    "TRUNCATE price_list_line, customer_price, price_list, customer, "
                    "product, product_category, product_type, uom CASCADE"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO uom (id, code, description, precision) "
                    "VALUES (:id, 'MIG', 'Migration Unit', 0)"
                ),
                {"id": ids["uom"]},
            )
            connection.execute(
                text(
                    "INSERT INTO product_category (id, code, name) "
                    "VALUES (:id, 'MIGCAT', 'Migration Category')"
                ),
                {"id": ids["category"]},
            )
            connection.execute(
                text(
                    "INSERT INTO product_type (id, code, name) "
                    "VALUES (:id, 'MIGTYP', 'Migration Type')"
                ),
                {"id": ids["ptype"]},
            )
            for key, sku in (("product1", "MIG-1"), ("product2", "MIG-2")):
                connection.execute(
                    text(
                        "INSERT INTO product (id, sku, description, category_id, "
                        "type_id, uom_id, lead_time_days) "
                        "VALUES (:id, :sku, :sku, :cat, :typ, :uom, 3)"
                    ),
                    {
                        "id": ids[key],
                        "sku": sku,
                        "cat": ids["category"],
                        "typ": ids["ptype"],
                        "uom": ids["uom"],
                    },
                )
            connection.execute(
                text(
                    "INSERT INTO customer (id, code, name) "
                    "VALUES (:id, 'MIGCUS', 'Migration Customer')"
                ),
                {"id": ids["customer"]},
            )
            connection.execute(
                text(
                    "INSERT INTO price_list (id, name, valid_from, valid_to, "
                    "version, is_active) VALUES "
                    "(:general, 'Mig General', DATE '2026-01-01', DATE '2026-12-31', 3, true), "
                    "(:empty, 'Mig Empty', DATE '2026-01-01', NULL, 1, true)"
                ),
                {"general": ids["pl_general"], "empty": ids["pl_empty"]},
            )
            connection.execute(
                text(
                    "INSERT INTO price_list_line "
                    "(id, price_list_id, product_id, line_number, min_qty, unit_price, "
                    "valid_from, valid_to) VALUES "
                    "(:l1, :pl, :p1, 1, 1, 10.0000, NULL, NULL), "
                    "(:l2, :pl, :p1, 2, 10, 9.0000, DATE '2026-01-01', DATE '2026-12-31'), "
                    "(:l3, :pl, :p2, 3, 5, 7.5000, DATE '2026-03-01', DATE '2026-06-30'), "
                    "(:l4, :pl, :p2, 4, 20, 6.0000, DATE '2026-03-01', DATE '2026-06-30')"
                ),
                {
                    "l1": ids["line1"],
                    "l2": ids["line2"],
                    "l3": ids["line3"],
                    "l4": ids["line4"],
                    "pl": ids["pl_general"],
                    "p1": ids["product1"],
                    "p2": ids["product2"],
                },
            )
            connection.execute(
                text(
                    "INSERT INTO customer_price "
                    "(id, customer_id, product_id, min_qty, unit_price, valid_from, "
                    "valid_to, version, is_active) VALUES "
                    "(:cp1, :cust, :p1, 1, 5.0000, DATE '2026-01-01', "
                    "DATE '2026-06-30', 1, true), "
                    "(:cp2, :cust, :p1, 10, 4.5000, DATE '2026-01-01', "
                    "DATE '2026-06-30', 1, true), "
                    "(:cp3, :cust, :p2, 2, 3.2500, DATE '2026-07-01', NULL, 1, false), "
                    "(:cp4, :cust, :p2, 5, 2.5000, DATE '2026-07-01', NULL, 1, true)"
                ),
                {
                    "cp1": ids["cp1"],
                    "cp2": ids["cp2"],
                    "cp3": ids["cp3"],
                    "cp4": ids["cp4"],
                    "cust": ids["customer"],
                    "p1": ids["product1"],
                    "p2": ids["product2"],
                },
            )

        command.upgrade(config, "head")

        with engine.connect() as connection:
            assert (
                connection.execute(text("SELECT to_regclass('price_list_line')")).scalar_one()
                is None
            )
            assert (
                connection.execute(text("SELECT to_regclass('customer_price')")).scalar_one()
                is None
            )
            columns = {
                row[0]
                for row in connection.execute(
                    text(
                        "SELECT column_name FROM information_schema.columns "
                        "WHERE table_name = 'price_list'"
                    )
                )
            }
            assert "valid_from" not in columns
            assert "valid_to" not in columns
            assert "customer_id" in columns
            lists = {
                row["name"]: row
                for row in connection.execute(
                    text("SELECT name, customer_id, is_active, version FROM price_list")
                ).mappings()
            }
            assert set(lists) == {"Mig General", "Mig Empty", "MIGCUS customer prices"}
            assert lists["Mig General"]["customer_id"] is None
            assert lists["MIGCUS customer prices"]["customer_id"] == ids["customer"]
            assert lists["MIGCUS customer prices"]["is_active"] is True
            assert lists["MIGCUS customer prices"]["version"] == 1

            hierarchy = _hierarchy(connection)
            general_ranges = {
                (entry["valid_from"], entry["valid_to"]): entry
                for entry in hierarchy["Mig General"]
            }
            assert set(general_ranges) == {
                (date(2026, 1, 1), date(2026, 12, 31)),
                (date(2026, 3, 1), date(2026, 6, 30)),
            }
            inherited = general_ranges[(date(2026, 1, 1), date(2026, 12, 31))]
            assert len(inherited["products"]) == 1
            assert inherited["products"][0]["product_id"] == ids["product1"]
            assert inherited["products"][0]["unit_price"] == Decimal("10.0000")
            assert inherited["products"][0]["breaks"] == [
                {"min_qty": Decimal("10.0000"), "unit_price": Decimal("9.0000")}
            ]
            promoted = general_ranges[(date(2026, 3, 1), date(2026, 6, 30))]
            assert len(promoted["products"]) == 1
            assert promoted["products"][0]["product_id"] == ids["product2"]
            assert promoted["products"][0]["unit_price"] == Decimal("7.5000")
            assert promoted["products"][0]["breaks"] == [
                {"min_qty": Decimal("20.0000"), "unit_price": Decimal("6.0000")}
            ]
            assert hierarchy["Mig Empty"] == []

            customer_ranges = {
                (entry["valid_from"], entry["valid_to"]): entry
                for entry in hierarchy["MIGCUS customer prices"]
            }
            assert set(customer_ranges) == {
                (date(2026, 1, 1), date(2026, 6, 30)),
                (date(2026, 7, 1), None),
            }
            first_customer_range = customer_ranges[(date(2026, 1, 1), date(2026, 6, 30))]
            assert first_customer_range["products"][0]["product_id"] == ids["product1"]
            assert first_customer_range["products"][0]["unit_price"] == Decimal("5.0000")
            assert first_customer_range["products"][0]["breaks"] == [
                {"min_qty": Decimal("10.0000"), "unit_price": Decimal("4.5000")}
            ]
            second_customer_range = customer_ranges[(date(2026, 7, 1), None)]
            assert second_customer_range["products"][0]["product_id"] == ids["product2"]
            assert second_customer_range["products"][0]["unit_price"] == Decimal("3.2500")
            assert second_customer_range["products"][0]["breaks"] == [
                {"min_qty": Decimal("5.0000"), "unit_price": Decimal("2.5000")}
            ]

        # Downgrade recreates flat rows with a deterministic lossy mapping.
        command.downgrade(config, "20261217_0047")
        with engine.connect() as connection:
            old_lists = {
                row["name"]: row
                for row in connection.execute(
                    text("SELECT name, valid_from, valid_to FROM price_list")
                ).mappings()
            }
            assert set(old_lists) == {"Mig General", "Mig Empty"}
            assert old_lists["Mig General"]["valid_from"] == date(2026, 1, 1)
            assert old_lists["Mig General"]["valid_to"] == date(2026, 12, 31)
            assert old_lists["Mig Empty"]["valid_from"] is None
            assert old_lists["Mig Empty"]["valid_to"] is None

            lines = (
                connection.execute(
                    text(
                        "SELECT pl.name, l.product_id, l.min_qty, l.unit_price, "
                        "l.valid_from, l.valid_to, l.line_number "
                        "FROM price_list_line l JOIN price_list pl ON pl.id = l.price_list_id "
                        "ORDER BY l.line_number"
                    )
                )
                .mappings()
                .all()
            )
            assert len(lines) == 4
            assert [row["line_number"] for row in lines] == [1, 2, 3, 4]
            mapped = {
                (row["product_id"], row["min_qty"]): (
                    row["unit_price"],
                    row["valid_from"],
                    row["valid_to"],
                )
                for row in lines
            }
            assert mapped[(ids["product1"], Decimal("1.0000"))] == (
                Decimal("10.0000"),
                date(2026, 1, 1),
                date(2026, 12, 31),
            )
            assert mapped[(ids["product1"], Decimal("10.0000"))] == (
                Decimal("9.0000"),
                date(2026, 1, 1),
                date(2026, 12, 31),
            )
            assert mapped[(ids["product2"], Decimal("1.0000"))] == (
                Decimal("7.5000"),
                date(2026, 3, 1),
                date(2026, 6, 30),
            )
            assert mapped[(ids["product2"], Decimal("20.0000"))] == (
                Decimal("6.0000"),
                date(2026, 3, 1),
                date(2026, 6, 30),
            )

            customer_rows = (
                connection.execute(
                    text(
                        "SELECT product_id, min_qty, unit_price, valid_from, valid_to "
                        "FROM customer_price"
                    )
                )
                .mappings()
                .all()
            )
            assert len(customer_rows) == 4
            mapped_customer = {
                (row["product_id"], row["min_qty"]): (
                    row["unit_price"],
                    row["valid_from"],
                    row["valid_to"],
                )
                for row in customer_rows
            }
            assert mapped_customer[(ids["product1"], Decimal("1.0000"))] == (
                Decimal("5.0000"),
                date(2026, 1, 1),
                date(2026, 6, 30),
            )
            assert mapped_customer[(ids["product1"], Decimal("10.0000"))] == (
                Decimal("4.5000"),
                date(2026, 1, 1),
                date(2026, 6, 30),
            )
            assert mapped_customer[(ids["product2"], Decimal("1.0000"))] == (
                Decimal("3.2500"),
                date(2026, 7, 1),
                None,
            )
            assert mapped_customer[(ids["product2"], Decimal("5.0000"))] == (
                Decimal("2.5000"),
                date(2026, 7, 1),
                None,
            )

        # Re-upgrade maps the flattened rows back into the hierarchy.
        command.upgrade(config, "head")
        with engine.connect() as connection:
            counts = {
                table: connection.execute(text(f"SELECT count(*) FROM {table}")).scalar_one()
                for table in (
                    "price_list",
                    "price_list_range",
                    "price_list_product",
                    "price_list_break",
                )
            }
            assert counts == {
                "price_list": 3,
                "price_list_range": 4,
                "price_list_product": 4,
                "price_list_break": 4,
            }
            hierarchy = _hierarchy(connection)
            customer_ranges = {
                (entry["valid_from"], entry["valid_to"]): entry
                for entry in hierarchy["MIGCUS customer prices"]
            }
            assert customer_ranges[(date(2026, 7, 1), None)]["products"][0][
                "unit_price"
            ] == Decimal("3.2500")
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
