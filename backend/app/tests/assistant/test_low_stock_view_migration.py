"""Migration 20261229_0076 round trips (feature 48 slice 2, decision 21).

Upgrades from the previous revision with a stock row already in place, so
the test proves the view replacement keeps every existing row, computes
``available`` and picks up the nullable ``reorder_point`` from
``product_warehouse``, then downgrades cleanly back to the previous column
set. Every destructive round trip runs only against the dedicated test
database selected by the shared fixtures.
"""

from __future__ import annotations

import os
import uuid
from collections.abc import Callable
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text

_BACKEND_DIR = Path(__file__).resolve().parents[3]
PREVIOUS_REVISION = "20261229_0075"
REVISION = "20261229_0076"

NEW_COLUMNS = {"available", "reorder_point"}
BASE_COLUMNS = {"balance_id", "product_code", "on_hand", "allocated", "location_code"}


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


def _seed_stock_row(url: str) -> dict[str, str]:
    """Insert one product/warehouse/location/balance/planning-row chain.

    Every natural key carries a fresh suffix: migration 0013 seeds the
    ``EA`` unit and the round trips do not truncate, so fixed codes would
    collide on the second run.
    """

    suffix = uuid.uuid4().hex[:8].upper()
    ids = {
        "uom": str(uuid.uuid4()),
        "product_type": str(uuid.uuid4()),
        "product_category": str(uuid.uuid4()),
        "product": str(uuid.uuid4()),
        "warehouse": str(uuid.uuid4()),
        "location": str(uuid.uuid4()),
        "balance": str(uuid.uuid4()),
        "link": str(uuid.uuid4()),
        "sku": f"MIG-{suffix}",
    }
    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            connection.execute(
                text("INSERT INTO uom (id, code, description) VALUES (:id, :code, :description)"),
                {"id": ids["uom"], "code": f"U{suffix}", "description": f"Unit {suffix}"},
            )
            connection.execute(
                text("INSERT INTO product_type (id, code, name) VALUES (:id, :code, :name)"),
                {"id": ids["product_type"], "code": f"T{suffix}", "name": f"Standard {suffix}"},
            )
            connection.execute(
                text("INSERT INTO product_category (id, code, name) VALUES (:id, :code, :name)"),
                {"id": ids["product_category"], "code": f"C{suffix}", "name": f"General {suffix}"},
            )
            connection.execute(
                text(
                    "INSERT INTO product "
                    "(id, sku, description, uom_id, category_id, type_id, lead_time_days) "
                    "VALUES (:id, :sku, :description, :uom, :category, :type, 3)"
                ),
                {
                    "id": ids["product"],
                    "sku": f"MIG-{suffix}",
                    "description": f"Product {suffix}",
                    "uom": ids["uom"],
                    "category": ids["product_category"],
                    "type": ids["product_type"],
                },
            )
            connection.execute(
                text("INSERT INTO warehouse (id, code, name) VALUES (:id, :code, :name)"),
                {"id": ids["warehouse"], "code": f"W{suffix}", "name": f"Warehouse {suffix}"},
            )
            connection.execute(
                text(
                    "INSERT INTO location (id, warehouse_id, code) VALUES (:id, :warehouse, :code)"
                ),
                {
                    "id": ids["location"],
                    "warehouse": ids["warehouse"],
                    "code": f"L{suffix}",
                },
            )
            connection.execute(
                text(
                    "INSERT INTO inventory_balance "
                    "(id, product_id, location_id, on_hand, allocated) "
                    "VALUES (:id, :product, :location, 10, 4)"
                ),
                {"id": ids["balance"], "product": ids["product"], "location": ids["location"]},
            )
            connection.execute(
                text(
                    "INSERT INTO product_warehouse "
                    "(id, product_id, warehouse_id, reorder_point) "
                    "VALUES (:id, :product, :warehouse, 20)"
                ),
                {"id": ids["link"], "product": ids["product"], "warehouse": ids["warehouse"]},
            )
    finally:
        engine.dispose()
    return ids


def _view_state(url: str, product_id: str) -> dict[str, object]:
    """The stock row for ``product_id`` plus the view's total row count.

    At the previous revision the view keys rows by ``product_id``; at the
    current head (issue 198) it keys them by ``product_code`` instead, and
    ``product_id`` here is the seeded product's SKU in that case.
    """

    engine = create_engine(url)
    try:
        with engine.connect() as connection:
            view_columns = _columns(url, "reporting_stock_balances")
            has_new_columns = {"available", "reorder_point"} <= view_columns
            selected = "on_hand, allocated"
            if has_new_columns:
                selected = "on_hand, allocated, available, reorder_point"
            # At the current head the view keys by product_code (issue 198).
            key_column = "product_id" if "product_id" in view_columns else "product_code"
            row = (
                connection.execute(
                    text(
                        f"SELECT {selected} FROM reporting_stock_balances "
                        f"WHERE {key_column} = :product"
                    ),
                    {"product": product_id},
                )
                .mappings()
                .one()
            )
            count = connection.execute(
                text("SELECT count(*) FROM reporting_stock_balances")
            ).scalar_one()
            state: dict[str, object] = dict(row)
            state["row_count"] = int(count)
            return state
    finally:
        engine.dispose()


def _round_trip(config: Config, test_database_url: str, body: Callable[[], None]) -> None:
    """Run ``body`` between a base→previous upgrade and a base→head restore."""

    from app.core.config import get_settings

    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    try:
        command.downgrade(config, "base")
        command.upgrade(config, PREVIOUS_REVISION)
        body()
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


def test_low_stock_view_migration_upgrades_from_previous_revision(
    test_database_url: str,
) -> None:
    """A pre-existing stock row keeps its values and gains the two columns."""

    config = _alembic_config()

    def body() -> None:
        columns_before = _columns(test_database_url, "reporting_stock_balances")
        assert NEW_COLUMNS.isdisjoint(columns_before)
        ids = _seed_stock_row(test_database_url)
        count_before = _view_state(test_database_url, ids["product"])["row_count"]

        command.upgrade(config, "head")

        columns_after = _columns(test_database_url, "reporting_stock_balances")
        assert columns_after >= NEW_COLUMNS
        state = _view_state(test_database_url, ids["sku"])
        # Every existing row survives the replacement, exactly once.
        assert state["row_count"] == count_before == 1
        assert state["on_hand"] == 10
        assert state["allocated"] == 4
        # available = on_hand - allocated; reorder_point comes from the
        # product x warehouse planning row.
        assert state["available"] == 6
        assert state["reorder_point"] == 20

    _round_trip(config, test_database_url, body)


def test_low_stock_view_migration_downgrade_restores_the_previous_view(
    test_database_url: str,
) -> None:
    """Downgrading drops only the two new columns and keeps the stock row."""

    config = _alembic_config()

    def body() -> None:
        ids = _seed_stock_row(test_database_url)
        command.upgrade(config, "head")
        assert _columns(test_database_url, "reporting_stock_balances") >= NEW_COLUMNS

        command.downgrade(config, PREVIOUS_REVISION)

        columns_after = _columns(test_database_url, "reporting_stock_balances")
        assert NEW_COLUMNS.isdisjoint(columns_after)
        assert columns_after >= BASE_COLUMNS
        state = _view_state(test_database_url, ids["product"])
        assert state["row_count"] == 1
        assert state["on_hand"] == 10

    _round_trip(config, test_database_url, body)


def test_low_stock_view_migration_keeps_a_balance_without_a_planning_row(
    test_database_url: str,
) -> None:
    """A balance with no planning row keeps its stock row and a NULL value."""

    config = _alembic_config()

    def body() -> None:
        ids = _seed_stock_row(test_database_url)
        # Remove the planning row: the left join must not drop the stock row.
        engine = create_engine(test_database_url)
        try:
            with engine.begin() as connection:
                connection.execute(
                    text("DELETE FROM product_warehouse WHERE id = :link"),
                    {"link": ids["link"]},
                )
        finally:
            engine.dispose()

        command.upgrade(config, "head")

        state = _view_state(test_database_url, ids["sku"])
        assert state["row_count"] == 1
        assert state["available"] == 6
        assert state["reorder_point"] is None

    _round_trip(config, test_database_url, body)


def test_low_stock_view_migration_is_in_a_linear_chain() -> None:
    """The revision chain is linear and sits on the slice-1 revision."""

    script = ScriptDirectory.from_config(_alembic_config())
    revision = script.get_revision(REVISION)
    assert revision is not None
    assert revision.down_revision == PREVIOUS_REVISION
    # get_current_head() raises when the chain has more than one head. Later
    # migrations may follow this one, so check it is on the way to the head.
    head = script.get_current_head()
    assert head is not None
    assert REVISION in {item.revision for item in script.iterate_revisions(head, "base")}
