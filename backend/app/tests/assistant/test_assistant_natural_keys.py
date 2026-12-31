"""Assistant-facing natural keys (issue #179, slice 179c; QRY-09, AST-06).

Migration ``20261231_0081`` dropped the raw ``category_id``/``type_id``
columns from ``reporting_products`` and ``reporting_stock_balances`` and
recreated both views with the category and type joins on ``code`` (ADR-0056,
decision 4). This module holds the assistant half of that contract, which the
migration tests in ``app/tests/catalog`` do not reach:

- the column metadata the registry offers the model is read from the migrated
  views, so the schema summary carries ``category_code``/``category_name``
  and ``type_code``/``type_name`` and never a category or type UUID (AST-06);
- the code columns are ordinary text, not key columns, so the query-writer
  schema does not hide them behind the visual builder's key-column rule
  (QRY-09). Since issue 198 no UUID join keys remain in any reporting view.
"""

from __future__ import annotations

import uuid

from sqlalchemy.orm import Session

from app.domains.assistant.registry import ASSISTANT_VIEWS, location_scope_values, per_actor_schema
from app.domains.identity.context import ActorContext
from app.domains.identity.policy import ASSISTANT_USE_PERMISSION
from app.domains.reporting.querywriter import ViewColumn, introspect_views
from app.domains.warehouse.models import Location, Warehouse

CATEGORY_TYPE_COLUMNS = {"category_code", "category_name", "type_code", "type_name"}
UUID_COLUMNS = {"category_id", "type_id"}


def _model_actor() -> ActorContext:
    """An administrator who may use the assistant and read products and stock."""
    return ActorContext(
        user_id=uuid.uuid4(),
        login="admin",
        display_name="Admin",
        permissions=frozenset(
            {
                ASSISTANT_USE_PERMISSION,
                "catalog:product:view",
                "reports:operational:view",
            }
        ),
    )


def _columns(session: Session, view: str) -> dict[str, ViewColumn]:
    return {column.name: column for column in introspect_views(session)[view]}


def test_QRY_09_reporting_products_offers_codes_and_names_not_uuids(
    query_session: Session,
) -> None:
    """The product view identifies category and type by code and name."""
    columns = _columns(query_session, "reporting_products")
    assert set(columns) >= CATEGORY_TYPE_COLUMNS
    assert UUID_COLUMNS.isdisjoint(columns)


def test_QRY_09_the_code_columns_are_text_and_are_not_key_columns(
    query_session: Session,
) -> None:
    """The code columns are ordinary text, so the builder cannot hide them."""
    columns = _columns(query_session, "reporting_products")
    for name in ("category_code", "type_code"):
        assert columns[name].category == "text"
        assert columns[name].data_type == "text"
        assert columns[name].is_key is False
    # Issue 198: no UUID columns remain, so nothing is marked as a key.
    assert "uom_id" not in columns
    assert all(not column.is_key for column in columns.values())


def test_QRY_09_reporting_stock_balances_drops_the_raw_category_uuid(
    query_session: Session,
) -> None:
    """The stock view keeps the readable category pair and loses the UUID."""
    columns = _columns(query_session, "reporting_stock_balances")
    assert {"category_code", "category_name"} <= set(columns)
    assert "category_id" not in columns


def test_AST_06_location_scope_uuids_translate_to_codes_and_fail_closed(
    query_session: Session,
) -> None:
    """Stored scope holds location UUIDs; the views now key by code (198).

    A UUID in scope becomes its location code, a UUID naming no location
    drops out (leaving an empty, refused scope), and a code shared with a
    location outside the scope drops out rather than widening it.
    """
    entry = ASSISTANT_VIEWS["reporting_stock_balances"]
    assert entry.location_column == "location_code"

    warehouse = Warehouse(code="WH-198", name="Scope warehouse")
    other = Warehouse(code="WH-199", name="Other warehouse")
    query_session.add_all([warehouse, other])
    query_session.flush()
    inside = Location(warehouse_id=warehouse.id, code="A-01")
    shared_outside = Location(warehouse_id=other.id, code="A-01")
    unique = Location(warehouse_id=warehouse.id, code="A-02")
    query_session.add_all([inside, shared_outside, unique])
    query_session.commit()

    def scoped(*values: str) -> ActorContext:
        actor = _model_actor()
        return ActorContext(
            user_id=actor.user_id,
            login=actor.login,
            display_name=actor.display_name,
            permissions=actor.permissions,
            location_scope=frozenset(values),
        )

    # The unique location translates; the shared code fails closed.
    assert location_scope_values(scoped(str(unique.id)), entry, query_session) == ["A-02"]
    assert location_scope_values(scoped(str(inside.id)), entry, query_session) == []
    # An unknown UUID names nothing, so the scope is empty, never widened.
    assert location_scope_values(scoped(str(uuid.uuid4())), entry, query_session) == []
    # A code already in the scope passes through unchanged.
    assert location_scope_values(scoped("A-02"), entry, query_session) == ["A-02"]
    # Unrestricted actors get no predicate at all.
    assert location_scope_values(_model_actor(), entry, query_session) is None


def test_AST_06_the_model_schema_carries_the_code_columns(query_session: Session) -> None:
    """The per-actor schema summary the model is offered is built from codes."""
    schema = per_actor_schema(_model_actor(), introspect_views(query_session))
    products = {column["name"] for column in schema["reporting_products"]}
    assert products >= CATEGORY_TYPE_COLUMNS
    assert UUID_COLUMNS.isdisjoint(products)

    stock = {column["name"] for column in schema["reporting_stock_balances"]}
    assert {"category_code", "category_name"} <= stock
    assert "category_id" not in stock

    # The metadata the model is graded against describes a text code, not a key.
    category_code = next(
        column for column in schema["reporting_products"] if column["name"] == "category_code"
    )
    assert category_code == {
        "name": "category_code",
        "category": "text",
        "data_type": "text",
    }
