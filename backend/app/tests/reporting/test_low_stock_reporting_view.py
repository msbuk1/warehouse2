"""reporting_stock_balances low-stock columns (feature 48 slice 2, decision 21).

The reviewed slice-2 view change: ``available = on_hand - allocated`` and a
nullable ``reorder_point`` left-joined from ``product_warehouse`` on product
and warehouse. These tests prove the formula, the join, that a balance
without a planning row survives with a NULL reorder point, that the join
cannot duplicate a stock row, and that the low-stock filter built on
``column_ref`` behaves the way the feature spec's example requires.
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

import psycopg
import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.domains.reporting.querywriter import (
    BuilderDefinition,
    compile_builder,
    introspect_views,
)
from app.domains.warehouse.models import ProductWarehouse
from app.tests.planning.helpers import ea_uom, make_location, make_product_warehouse, set_balance

COLUMNS_SQL = """
    SELECT column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'reporting_stock_balances'
    ORDER BY ordinal_position
"""


def _seed(client: Any, session: Session) -> dict[str, str]:
    """Product A planned at WH-A with two balances; product B unplanned."""

    uom = ea_uom(client)
    product_a, warehouse_a = make_product_warehouse(
        client, uom_id=uom["id"], sku="VIEW-A", code="VWH-A"
    )
    product_b, warehouse_b = make_product_warehouse(
        client, uom_id=uom["id"], sku="VIEW-B", code="VWH-B"
    )
    location_a1 = make_location(client, warehouse_id=warehouse_a["id"], code="V-01")
    location_a2 = make_location(client, warehouse_id=warehouse_a["id"], code="V-02")
    location_b1 = make_location(client, warehouse_id=warehouse_b["id"], code="V-03")

    set_balance(
        session,
        product_id=product_a["id"],
        location_id=location_a1["id"],
        on_hand="10",
        allocated="4",
    )
    set_balance(
        session,
        product_id=product_a["id"],
        location_id=location_a2["id"],
        on_hand="50",
        allocated="0",
    )
    set_balance(
        session,
        product_id=product_b["id"],
        location_id=location_b1["id"],
        on_hand="7",
        allocated="2",
    )
    session.add(
        ProductWarehouse(
            product_id=uuid.UUID(product_a["id"]),
            warehouse_id=uuid.UUID(warehouse_a["id"]),
            reorder_point=Decimal("20"),
            planning_method="MANUAL",
        )
    )
    session.commit()

    return {
        "product_a": product_a["id"],
        "product_b": product_b["id"],
        "wh_a": "VWH-A",
        "loc_a1": "V-01",
        "loc_b1": "V-03",
    }


def _view_rows(session: Session, product_id: str) -> list[dict[str, Any]]:
    rows = (
        session.execute(
            text(
                "SELECT product_code, location_code, on_hand, allocated, available, "
                "reorder_point, warehouse_code FROM reporting_stock_balances "
                "WHERE product_id = :product ORDER BY location_code"
            ),
            {"product": uuid.UUID(product_id)},
        )
        .mappings()
        .all()
    )
    return [dict(row) for row in rows]


def test_reporting_stock_balances_exposes_available_and_reorder_point(
    reporting_session: Session,
) -> None:
    columns = {
        row.column_name: (row.data_type, row.is_nullable)
        for row in reporting_session.execute(text(COLUMNS_SQL)).all()
    }

    # PostgreSQL reports view columns as nullable (a view carries no NOT
    # NULL constraint), so the data tests below prove the real behaviour:
    # available is always computed, reorder_point is NULL without a
    # planning row.
    assert columns["available"][0] == "numeric"
    assert columns["reorder_point"][0] == "numeric"
    # The existing columns are untouched and the new ones are appended.
    assert columns["on_hand"][0] == "numeric"
    assert columns["allocated"][0] == "numeric"
    assert list(columns).index("available") > list(columns).index("allocated")
    assert list(columns).index("reorder_point") > list(columns).index("allocated")


def test_reporting_stock_balances_available_is_on_hand_minus_allocated(
    admin_client: Any,
    reporting_session: Session,
) -> None:
    world = _seed(admin_client, reporting_session)

    rows = _view_rows(reporting_session, world["product_a"])
    assert len(rows) == 2
    for row in rows:
        assert row["available"] == row["on_hand"] - row["allocated"]
    assert rows[0]["available"] == Decimal("6")
    assert rows[1]["available"] == Decimal("50")


def test_reporting_stock_balances_left_join_never_duplicates_a_stock_row(
    admin_client: Any,
    reporting_session: Session,
) -> None:
    world = _seed(admin_client, reporting_session)

    balance_count = reporting_session.execute(
        text("SELECT count(*) FROM inventory_balance")
    ).scalar_one()
    view_count = reporting_session.execute(
        text("SELECT count(*) FROM reporting_stock_balances")
    ).scalar_one()
    assert view_count == balance_count == 3

    # Product A has a planning row for WH-A: its two balances each still
    # appear exactly once with that reorder point.
    rows = _view_rows(reporting_session, world["product_a"])
    assert [row["reorder_point"] for row in rows] == [Decimal("20"), Decimal("20")]


def test_reporting_stock_balances_keeps_a_balance_without_a_planning_row(
    admin_client: Any,
    reporting_session: Session,
) -> None:
    world = _seed(admin_client, reporting_session)

    rows = _view_rows(reporting_session, world["product_b"])
    assert len(rows) == 1
    assert rows[0]["reorder_point"] is None
    assert rows[0]["available"] == Decimal("5")
    assert rows[0]["warehouse_code"] == "VWH-B"


def test_low_stock_filter_excludes_null_reorder_points_and_compares_available(
    admin_client: Any,
    reporting_session: Session,
) -> None:
    """The feature-48 spec's low-stock query over the migrated view."""

    _seed(admin_client, reporting_session)
    definition = BuilderDefinition.model_validate(
        {
            "view": "reporting_stock_balances",
            "fields": ["product_code", "location_code", "available", "reorder_point"],
            "filters": [
                {"field": "reorder_point", "operator": "is_not_null"},
                {"field": "available", "operator": "lt", "column_ref": "reorder_point"},
            ],
            "sort": [{"key": "available", "direction": "asc"}],
            "limit": 50,
        }
    )
    compiled = compile_builder(definition, introspect_views(reporting_session), effective_limit=50)
    assert '"available" < "reorder_point"' in compiled.sql

    dsn = get_settings().test_database_dsn
    assert dsn, "the test database URL must be configured"
    with (
        psycopg.connect(dsn.replace("postgresql+psycopg://", "postgresql://", 1)) as connection,
        connection.cursor() as cursor,
    ):
        cursor.execute(compiled.sql, compiled.params)
        rows = cursor.fetchall()
        columns = [description.name for description in (cursor.description or [])]

    results = [dict(zip(columns, row, strict=True)) for row in rows]
    # Product A at V-01 (6 < 20) is low; V-02 (50) is not, and product B has
    # no reorder point at all, so the null filter excludes it.
    assert [(row["product_code"], row["location_code"]) for row in results] == [("VIEW-A", "V-01")]
    assert results[0]["reorder_point"] == Decimal("20")
    assert results[0]["available"] == Decimal("6")


def test_low_stock_view_is_one_of_the_approved_reporting_views() -> None:
    from app.domains.reporting.querywriter import APPROVED_VIEWS

    assert "reporting_stock_balances" in APPROVED_VIEWS


@pytest.mark.parametrize("column", ["available", "reorder_point"])
def test_low_stock_columns_are_not_hidden_keys(column: str, reporting_session: Session) -> None:
    from app.domains.reporting.querywriter import ViewColumn, introspect_views

    views = introspect_views(reporting_session)
    stock_columns = {col.name: col for col in views["reporting_stock_balances"]}
    assert column in stock_columns
    assert stock_columns[column].is_key is False
    assert isinstance(stock_columns[column], ViewColumn)
