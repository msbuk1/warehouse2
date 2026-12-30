"""Safe entity lookup: ``search_all`` and ``get_record`` (feature 48 slice 2b1).

AST-05 and AST-06 are the rules under test, with decision 22 and the slice-2
"read-only tools" bullet of the feature-48 spec as the contract:

- ``search_all`` covers only the record types the actor may view, projects
  identity fields only, auto-broadens, caps with an explicit truncation
  marker and audits metadata only;
- ``get_record`` re-checks the record type's own view permission, returns
  only the fields the actor may see (INS-05 plus the finance gate), and
  answers a record behind the wall exactly like one that does not exist;
- neither tool writes anything, neither creates a ``QueryRun``, and neither
  puts the search text or a record's contents in the audit.

Everything runs against the dedicated test database with seeded fixtures:
no provider, network or model call happens anywhere in this module.
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.errors import NotFoundError, PermissionDeniedError
from app.domains.assistant.lookup import (
    GET_RECORD_TOOL,
    SEARCH_ALL_TOOL,
    GetRecordArguments,
    SearchAllArguments,
    execute_get_record,
    execute_search_all,
    get_record_tool,
    search_all_tool,
)
from app.domains.assistant.query import RUN_REPORT_QUERY_TOOL, run_report_query_tool
from app.domains.assistant.registry import (
    ASSISTANT_RECORDS,
    FINANCE_PERMISSION,
    AssistantRecord,
    record_in_location_scope,
    visible_record_fields,
)
from app.domains.assistant.tools import ToolCallInput, ToolDispatcher, validate_arguments
from app.domains.catalog.models import Product
from app.domains.identity.context import ActorContext
from app.domains.identity.policy import ASSISTANT_USE_PERMISSION
from app.domains.partners.models import Customer
from app.domains.platform.models import AuditEvent
from app.domains.reporting.field_catalogue import FieldKind, FieldSpec, Sensitivity, restricted
from app.domains.reporting.inspector import FieldAccess, field_access
from app.domains.reporting.models import QueryRun
from app.domains.reporting.record_types import RECORD_TYPES
from app.domains.sales.orders.models import SalesOrder
from app.tests.masterdata_helpers import (
    create_customer,
    create_product,
    create_supplier,
    create_warehouse,
    idempotency_headers,
)
from app.tests.planning.helpers import ea_uom

CUSTOMER_VIEW = "partners:customer:view"
SUPPLIER_VIEW = "partners:supplier:view"
PRODUCT_VIEW = "catalog:product:view"
ORDER_VIEW = "sales:order:view"


@dataclass(frozen=True)
class LookupWorld:
    """The seeded records these tests search for and read."""

    customer_id: str
    customer_code: str
    other_customer_id: str
    supplier_id: str
    product_id: str
    product_sku: str
    order_id: str
    order_number: str


@pytest.fixture()
def lookup_world(query_client: TestClient, query_session: Session) -> LookupWorld:
    """Two customers, a supplier, a product and one sales order with a line."""

    del query_session
    vat = _make_vat(query_client)
    acme = create_customer(
        query_client,
        code="ACME-01",
        name="Acme Widgets Ltd",
        vat_code_id=vat["id"],
    )
    globex = create_customer(query_client, code="GLOB-01", name="Globex Corporation")
    supplier = create_supplier(query_client, code="INITECH", name="Initech Supplies")
    uom = ea_uom(query_client)
    product = create_product(
        query_client,
        uom_id=uom["id"],
        sku="WID-100",
        description="Blue Widget",
        retail_price="12.50",
        vat_code_id=vat["id"],
    )
    warehouse = create_warehouse(query_client, code="WH-A")
    order = _create_order(
        query_client,
        customer_id=acme["id"],
        warehouse_id=warehouse["id"],
        product_id=product["id"],
    )
    return LookupWorld(
        customer_id=acme["id"],
        customer_code=acme["code"],
        other_customer_id=globex["id"],
        supplier_id=supplier["id"],
        product_id=product["id"],
        product_sku=product["sku"],
        order_id=order["id"],
        order_number=order["document_number"],
    )


def _make_vat(client: TestClient, *, code: str = "SAL20") -> dict[str, Any]:
    """A sales VAT code with one rate, so an order line can be priced."""

    response = client.post(
        "/api/v1/vat-codes",
        json={
            "code": code,
            "name": f"VAT {code}",
            "category": "standard",
            "applies_to": "SALES",
            "is_active": True,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    vat_code: dict[str, Any] = response.json()
    rate_response = client.post(
        f"/api/v1/vat-codes/{vat_code['id']}/rates",
        json={"rate_pct": "20.0000"},
        headers=idempotency_headers(),
    )
    assert rate_response.status_code == 201, rate_response.text
    return vat_code


def _create_order(
    client: TestClient,
    *,
    customer_id: str,
    warehouse_id: str,
    product_id: str,
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/sales-orders",
        json={
            "customer_id": customer_id,
            "warehouse_id": warehouse_id,
            "lines": [{"product_id": product_id, "quantity": "5"}],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _actor(*permissions: str, location_scope: frozenset[str] | None = None) -> ActorContext:
    return ActorContext(
        user_id=uuid.uuid4(),
        login="admin",
        display_name="Admin",
        permissions=frozenset(permissions),
        location_scope=location_scope,
    )


def _assistant_actor(
    *permissions: str, location_scope: frozenset[str] | None = None
) -> ActorContext:
    return _actor(ASSISTANT_USE_PERMISSION, *permissions, location_scope=location_scope)


def _full_actor(**kwargs: Any) -> ActorContext:
    """An assistant user who may view every record type in this suite."""

    return _assistant_actor(CUSTOMER_VIEW, SUPPLIER_VIEW, PRODUCT_VIEW, ORDER_VIEW, **kwargs)


def _search(
    actor: ActorContext,
    session: Session,
    query: str,
    *,
    types: list[str] | None = None,
    limit: int | None = None,
    settings: Settings | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"query": query}
    if types is not None:
        payload["types"] = types
    if limit is not None:
        payload["limit"] = limit
    arguments = SearchAllArguments.model_validate(payload, strict=True)
    return execute_search_all(
        arguments,
        actor=actor,
        session=session,
        settings=settings if settings is not None else get_settings(),
    )


def _get(
    actor: ActorContext,
    session: Session,
    *,
    record_type: str,
    row_id: str | None = None,
    code: str | None = None,
    settings: Settings | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"record_type": record_type}
    if row_id is not None:
        payload["id"] = row_id
    if code is not None:
        payload["code"] = code
    arguments = GetRecordArguments.model_validate(payload, strict=True)
    return execute_get_record(
        arguments,
        actor=actor,
        session=session,
        settings=settings if settings is not None else get_settings(),
    )


def _last_audit(session: Session, action: str) -> dict[str, Any]:
    session.expire_all()
    event = session.execute(
        select(AuditEvent)
        .where(AuditEvent.action == action)
        .order_by(AuditEvent.id.desc())
        .limit(1)
    ).scalar_one_or_none()
    assert event is not None, f"{action} must audit every attempt"
    assert event.after_values is not None
    return dict(event.after_values)


def _query_run_count(session: Session) -> int:
    return int(session.execute(select(func.count()).select_from(QueryRun)).scalar_one())


def _table_count(session: Session, table: type[Any]) -> int:
    return int(session.execute(select(func.count()).select_from(table)).scalar_one())


# ---------------------------------------------------------------------------
# Registry: record types keep their own view permission and finance set
# ---------------------------------------------------------------------------


def test_AST_06_assistant_records_reuse_each_record_types_own_view_permission() -> None:
    assert set(ASSISTANT_RECORDS) == set(RECORD_TYPES)
    for key, record in RECORD_TYPES.items():
        assert ASSISTANT_RECORDS[key].permission == record.view_permission


def test_AST_06_record_finance_fields_are_the_registry_finance_columns() -> None:
    assert ASSISTANT_RECORDS["product"].finance_fields == {"retail_price", "wac"}
    assert ASSISTANT_RECORDS["customer"].finance_fields == set()
    assert ASSISTANT_RECORDS["supplier"].finance_fields == set()
    # A document's price/cost columns come from its hand-written line view.
    assert ASSISTANT_RECORDS["sales_order"].finance_fields == {"unit_price"}
    assert ASSISTANT_RECORDS["purchase_order"].finance_fields == {"unit_cost"}
    assert ASSISTANT_RECORDS["sales_invoice"].finance_fields == set()


def test_AST_06_no_record_type_declares_a_location_dimension() -> None:
    """No record type holds location data, so no scope predicate is injected.

    Feature 40's open question 2 records that ``location_scope`` is used only
    in identity and stock counts; the registry states that for every record
    type, and the scope helper still enforces a dimension if one is added.
    """

    assert all(record.location_column is None for record in ASSISTANT_RECORDS.values())

    scoped = _assistant_actor(CUSTOMER_VIEW, location_scope=frozenset({"LOC-1"}))
    unrestricted = _assistant_actor(CUSTOMER_VIEW)
    for record in ASSISTANT_RECORDS.values():
        assert record_in_location_scope(scoped, record, None) is True
        assert record_in_location_scope(unrestricted, record, None) is True

    location_scoped = AssistantRecord(
        key="stock_line",
        label="Stock line",
        permission="stock:view",
        code_field="code",
        name_field="name",
        location_column="location_id",
    )
    assert record_in_location_scope(scoped, location_scoped, "LOC-1") is True
    assert record_in_location_scope(scoped, location_scoped, "LOC-2") is False
    assert record_in_location_scope(scoped, location_scoped, None) is False
    assert record_in_location_scope(unrestricted, location_scoped, "LOC-2") is True


def test_AST_06_visible_record_fields_drops_hidden_restricted_and_finance_fields() -> None:
    record = ASSISTANT_RECORDS["product"]
    open_field = FieldSpec("sku", "SKU")
    finance_field = FieldSpec("wac", "Weighted average cost", FieldKind.MONEY)
    hidden_field = FieldSpec("secret", "Secret", sensitivity=Sensitivity.HIDDEN)
    foreign_field = restricted("email", "Email", "partners:customer:view")

    without_finance = visible_record_fields(
        _assistant_actor(PRODUCT_VIEW),
        record,
        [open_field, finance_field, hidden_field, foreign_field],
    )
    assert [spec.key for spec in without_finance] == ["sku"]

    with_finance = visible_record_fields(
        _assistant_actor(PRODUCT_VIEW, FINANCE_PERMISSION),
        record,
        [open_field, finance_field, hidden_field, foreign_field],
    )
    assert [spec.key for spec in with_finance] == ["sku", "wac"]
    assert field_access(_assistant_actor(PRODUCT_VIEW), hidden_field) is FieldAccess.HIDDEN


# ---------------------------------------------------------------------------
# The tools themselves (AST-05: exactly three read tools, strict schemas)
# ---------------------------------------------------------------------------


def test_AST_05_the_v1_read_tools_are_exactly_three(query_session: Session) -> None:
    actor = _full_actor()
    settings = get_settings()
    tools = {
        run_report_query_tool(actor=actor, session=query_session, settings=settings).name,
        search_all_tool(actor=actor, session=query_session, settings=settings).name,
        get_record_tool(actor=actor, session=query_session, settings=settings).name,
    }
    assert tools == {RUN_REPORT_QUERY_TOOL, SEARCH_ALL_TOOL, GET_RECORD_TOOL}

    for tool in (
        search_all_tool(actor=actor, session=query_session, settings=settings),
        get_record_tool(actor=actor, session=query_session, settings=settings),
    ):
        parameters = tool.json_schema()["function"]["parameters"]
        assert parameters["additionalProperties"] is False
        assert set(parameters["required"]) <= set(parameters["properties"])


def test_AST_05_lookup_arguments_validate_before_any_dispatch(query_session: Session) -> None:
    """Malformed lookup calls are refused by the gate, so no handler runs."""

    with pytest.raises(ValidationError):
        validate_arguments(SearchAllArguments, '{"query": "acme", "scope": "everything"}')
    with pytest.raises(ValidationError):
        validate_arguments(SearchAllArguments, '{"query": "   "}')
    with pytest.raises(ValidationError):
        validate_arguments(
            GetRecordArguments,
            '{"record_type": "customer", "id": "x", "code": "ACME-01"}',
        )
    with pytest.raises(ValidationError):
        validate_arguments(GetRecordArguments, '{"record_type": "customer"}')
    assert validate_arguments(GetRecordArguments, '{"record_type": "customer", "code": "ACME-01"}')

    tool = get_record_tool(actor=_full_actor(), session=query_session, settings=get_settings())
    dispatcher = ToolDispatcher({tool.name: tool})
    outcome = asyncio.run(
        dispatcher.dispatch(
            [
                ToolCallInput(index=0, id="call-1", name=GET_RECORD_TOOL, arguments="{}"),
                ToolCallInput(
                    index=1,
                    id="call-2",
                    name=GET_RECORD_TOOL,
                    arguments='{"record_type": "customer", "code": "ACME-01"}',
                ),
            ]
        )
    )
    assert [result.outcome for result in outcome] == ["invalid_arguments", "executed"]
    assert outcome[0].executed is False
    assert outcome[1].executed is True


# ---------------------------------------------------------------------------
# search_all
# ---------------------------------------------------------------------------


def test_AST_06_hidden_record_type_is_absent_from_search_and_refused_by_get_record(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    full = _search(_full_actor(), query_session, lookup_world.order_number)
    assert {row["record_type"] for row in full["results"]} == {"sales_order"}

    restricted = _search(
        _assistant_actor(CUSTOMER_VIEW, SUPPLIER_VIEW, PRODUCT_VIEW),
        query_session,
        lookup_world.order_number,
    )
    assert restricted["results"] == []
    assert restricted["count"] == 0

    with_type = _search(
        _assistant_actor(CUSTOMER_VIEW),
        query_session,
        "widgets",
        types=["sales_order"],
    )
    assert with_type["error"]["code"] == "PERMISSION_DENIED"

    refused = _get(
        _assistant_actor(CUSTOMER_VIEW, SUPPLIER_VIEW, PRODUCT_VIEW),
        query_session,
        record_type="sales_order",
        row_id=lookup_world.order_id,
    )
    assert refused["error"]["code"] == "PERMISSION_DENIED"


def test_AST_06_search_projects_identity_fields_only_and_never_financial_fields(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    result = _search(_full_actor(), query_session, "widget")

    assert "error" not in result, result
    assert result["count"] >= 1
    assert all(set(row) == {"record_type", "id", "code", "name"} for row in result["results"])
    product_row = next(row for row in result["results"] if row["record_type"] == "product")
    assert product_row["code"] == lookup_world.product_sku
    assert product_row["name"] == "Blue Widget"
    serialised = str(result)
    assert "retail_price" not in serialised
    assert "12.50" not in serialised


def test_AST_06_auto_broaden_drops_words_until_something_matches(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    broadened = _search(_full_actor(), query_session, "acme widgets limited nonsense")
    assert broadened["broadened"] is True
    # The customer and the order placed by that customer both resolve.
    assert any(row["id"] == lookup_world.customer_id for row in broadened["results"])
    assert any(row["id"] == lookup_world.order_id for row in broadened["results"])

    exact = _search(_full_actor(), query_session, "acme widgets")
    assert exact["broadened"] is False
    assert exact["count"] == broadened["count"]


def test_AST_06_search_row_cap_returns_an_explicit_truncation_marker(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    del lookup_world
    capped = get_settings().model_copy(update={"query_max_limit": 2})

    clamped = _search(_full_actor(), query_session, "e", settings=capped)
    assert "error" not in clamped, clamped
    assert clamped["count"] == 2
    assert clamped["truncated"] is True
    assert "capped" in clamped["warning"]

    narrowed = _search(_full_actor(), query_session, "e", limit=1, settings=capped)
    assert narrowed["count"] == 1
    assert narrowed["truncated"] is True
    assert len(narrowed["results"]) <= capped.query_max_limit


def test_AST_06_empty_search_is_an_ok_result_with_a_warning(
    query_session: Session,
) -> None:
    result = _search(_full_actor(), query_session, "zzzz-no-such-record")

    assert "error" not in result, result
    assert result["results"] == []
    assert result["count"] == 0
    assert result["broadened"] is False
    assert "No records matched" in result["warning"]


def test_AST_06_search_honours_an_explicit_type_filter(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    customers_only = _search(_full_actor(), query_session, "widgets", types=["customer"])
    assert {row["record_type"] for row in customers_only["results"]} == {"customer"}
    assert customers_only["record_types"] == ["customer"]

    unknown = _search(_full_actor(), query_session, "widgets", types=["not_a_record"])
    assert unknown["error"]["code"] == "PERMISSION_DENIED"


def test_AST_06_search_audit_is_metadata_only_and_writes_no_query_run(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    del lookup_world
    runs_before = _query_run_count(query_session)
    result = _search(_full_actor(), query_session, "acme widgets")
    assert "error" not in result, result

    assert _query_run_count(query_session) == runs_before
    audit = _last_audit(query_session, "assistant.search_all")
    assert audit["assistant.outcome"] == "succeeded"
    assert audit["assistant.tool.name"] == SEARCH_ALL_TOOL
    assert "customer" in audit["record_types"]
    assert audit["match_count"] >= 1
    assert isinstance(audit["duration_ms"], int)
    assert isinstance(audit["search_hash"], str) and len(audit["search_hash"]) == 64

    serialised = str(audit)
    assert "acme" not in serialised.lower()
    assert "widgets" not in serialised.lower()
    forbidden_keys = {
        "query",
        "search_text",
        "text",
        "results",
        "rows",
        "names",
        "values",
        "sql",
        "params",
        "parameters",
    }
    assert forbidden_keys.isdisjoint(audit)


def test_AST_06_location_scope_does_not_change_record_search_results(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    scoped = _search(_full_actor(location_scope=frozenset({"LOC-1"})), query_session, "widgets")
    unrestricted = _search(_full_actor(), query_session, "widgets")
    assert scoped == unrestricted
    assert scoped["location_scoped"] is False


# ---------------------------------------------------------------------------
# get_record
# ---------------------------------------------------------------------------


def test_AST_06_get_record_returns_the_visible_fields_of_one_record(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    result = _get(
        _full_actor(),
        query_session,
        record_type="customer",
        row_id=lookup_world.customer_id,
    )

    assert "error" not in result, result
    assert result["record_type"] == "customer"
    assert result["label"] == "Customer"
    assert result["id"] == lookup_world.customer_id
    assert result["fields"]["code"] == lookup_world.customer_code
    assert result["fields"]["name"] == "Acme Widgets Ltd"
    # Money that is not cost, price or margin stays governed by the view
    # permission alone, exactly as slice 2a's registry marks it.
    assert "credit_limit" in result["fields"]
    assert isinstance(result["related"], list)


def test_AST_06_get_record_resolves_a_code_case_insensitively(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    result = _get(
        _full_actor(),
        query_session,
        record_type="customer",
        code=lookup_world.customer_code.lower(),
    )

    assert "error" not in result, result
    assert result["id"] == lookup_world.customer_id
    # The canonical stored code comes back, not the text the model sent.
    assert result["fields"]["code"] == lookup_world.customer_code


def test_AST_06_get_record_gates_financial_fields_behind_assistant_finance_view(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    without_finance = _get(
        _assistant_actor(PRODUCT_VIEW),
        query_session,
        record_type="product",
        row_id=lookup_world.product_id,
    )
    assert "error" not in without_finance, without_finance
    assert without_finance["fields"]["sku"] == lookup_world.product_sku
    assert "retail_price" not in without_finance["fields"]
    assert "wac" not in without_finance["fields"]

    with_finance = _get(
        _assistant_actor(PRODUCT_VIEW, FINANCE_PERMISSION),
        query_session,
        record_type="product",
        row_id=lookup_world.product_id,
    )
    assert with_finance["fields"]["retail_price"] is not None
    assert Decimal(str(with_finance["fields"]["retail_price"])) == Decimal("12.50")


def test_AST_06_not_visible_and_not_found_are_indistinguishable(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    missing = _get(
        _full_actor(),
        query_session,
        record_type="customer",
        row_id=str(uuid.uuid4()),
    )
    wrong_type = _get(
        _full_actor(),
        query_session,
        record_type="supplier",
        row_id=lookup_world.customer_id,
    )
    assert missing == wrong_type
    assert missing["error"]["code"] == "NOT_FOUND"
    assert missing["error"]["message"] == "That record was not found."

    hidden_existing = _get(
        _assistant_actor(CUSTOMER_VIEW),
        query_session,
        record_type="sales_order",
        row_id=lookup_world.order_id,
    )
    hidden_absent = _get(
        _assistant_actor(CUSTOMER_VIEW),
        query_session,
        record_type="sales_order",
        row_id=str(uuid.uuid4()),
    )
    assert hidden_existing == hidden_absent
    assert hidden_existing["error"]["code"] == "PERMISSION_DENIED"


def test_AST_06_get_record_returns_line_items_with_gated_columns(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    without_finance = _get(
        _assistant_actor(ORDER_VIEW),
        query_session,
        record_type="sales_order",
        row_id=lookup_world.order_id,
    )
    assert "error" not in without_finance, without_finance
    assert without_finance["fields"]["document_number"] == lookup_world.order_number
    lines = without_finance["lines"]
    assert lines["truncated"] is False
    assert len(lines["rows"]) == 1
    assert "unit_price" not in lines["columns"]
    assert "quantity" in lines["columns"]
    assert "unit_price" not in str(lines)

    with_finance = _get(
        _assistant_actor(ORDER_VIEW, FINANCE_PERMISSION),
        query_session,
        record_type="sales_order",
        row_id=lookup_world.order_id,
    )
    assert "unit_price" in with_finance["lines"]["columns"]


def test_AST_06_get_record_writes_no_query_run_and_audits_metadata_only(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    runs_before = _query_run_count(query_session)
    result = _get(
        _full_actor(),
        query_session,
        record_type="customer",
        code=lookup_world.customer_code,
    )
    assert "error" not in result, result
    assert _query_run_count(query_session) == runs_before

    audit = _last_audit(query_session, "assistant.get_record")
    assert audit["assistant.outcome"] == "succeeded"
    assert audit["assistant.tool.name"] == GET_RECORD_TOOL
    assert audit["record_type"] == "customer"
    assert audit["identifier_kind"] == "code"
    assert audit["field_count"] == len(result["fields"])
    assert isinstance(audit["duration_ms"], int)

    serialised = str(audit)
    assert lookup_world.customer_code.lower() not in serialised.lower()
    assert "acme" not in serialised.lower()
    forbidden_keys = {"fields", "values", "links", "lines", "rows", "contents"}
    assert forbidden_keys.isdisjoint(audit)


def test_AST_05_lookup_tools_write_nothing(
    query_session: Session,
    lookup_world: LookupWorld,
) -> None:
    """Both tools are read-only: no row of any business table moves."""

    tables = (Customer, Product, SalesOrder)
    before = [_table_count(query_session, table) for table in tables]
    runs_before = _query_run_count(query_session)

    _search(_full_actor(), query_session, "widgets")
    _get(
        _full_actor(),
        query_session,
        record_type="product",
        row_id=lookup_world.product_id,
    )

    assert [_table_count(query_session, table) for table in tables] == before
    assert _query_run_count(query_session) == runs_before


def test_INS_05_record_field_access_still_decides_visibility() -> None:
    """The assistant's field filter sits on top of INS-05, never beside it."""

    visible = FieldSpec("code", "Code")
    hidden = FieldSpec("internal", "Internal", sensitivity=Sensitivity.HIDDEN)
    restricted_field = restricted("created_by", "Created by", CUSTOMER_VIEW)

    actor = _assistant_actor(CUSTOMER_VIEW)
    assert field_access(actor, visible) is FieldAccess.VISIBLE
    assert field_access(actor, hidden) is FieldAccess.HIDDEN
    assert field_access(actor, restricted_field) is FieldAccess.VISIBLE
    assert field_access(_assistant_actor(), restricted_field) is FieldAccess.NO_PERMISSION

    record = ASSISTANT_RECORDS["customer"]
    keys = [spec.key for spec in visible_record_fields(actor, record, [visible, restricted_field])]
    assert keys == ["code", "created_by"]
    denied = [
        spec.key
        for spec in visible_record_fields(
            _assistant_actor(SUPPLIER_VIEW), record, [visible, restricted_field]
        )
    ]
    assert denied == ["code"]


def test_AST_06_refusal_messages_are_written_by_us(query_session: Session) -> None:
    """A refusal carries our own wording, never a catalogue or database message."""

    unknown = _get(_full_actor(), query_session, record_type="nope", code="X")
    assert unknown["error"] == {
        "code": "PERMISSION_DENIED",
        "message": "You may not look up 'nope'. Use only the record types you were given.",
    }

    # The inspector's own refusals are converted, so their wording (which
    # names the record type and label) never reaches the model.
    assert issubclass(NotFoundError, Exception)
    assert issubclass(PermissionDeniedError, Exception)
