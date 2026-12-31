"""Assistant query path: registry, schema and guarded executor (feature 48 slice 2).

AST-06 and AST-05 are the rules under test here, with the feature-48 spec's
slice-2 bullets (assistant query path, low-stock reporting view, builder
contract) as the contract:

- the registry maps every approved view to its existing domain view scope
  and marks financial columns as also needing ``assistant:finance:view``;
- the per-actor schema omits hidden views and columns, and execution
  refuses the same items again in code;
- the actor's location scope is injected server-side and cannot be widened;
- the executor runs on the reporting read-only connection with row caps and
  a statement timeout, never requires ``reports:query:run``, never writes a
  ``QueryRun``, and audits metadata only — no SQL, no bound parameters.

Execution tests take the ``reporting_dsn`` fixture and skip when no
reporting-role DSN is configured (the same rule as the Query Writer suite);
on this box the role exists, so they run.
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.domains.assistant.query import (
    _QUERY_TOOL_DESCRIPTION,
    RUN_REPORT_QUERY_TOOL,
    execute_run_report_query,
    run_report_query_tool,
)
from app.domains.assistant.registry import (
    ASSISTANT_VIEWS,
    FINANCE_PERMISSION,
    per_actor_schema,
)
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.identity.policy import ASSISTANT_USE_PERMISSION
from app.domains.platform.models import AuditEvent
from app.domains.reporting.models import QueryRun
from app.domains.reporting.querywriter import (
    APPROVED_VIEWS,
    BuilderDefinition,
    QueryBlockedError,
    QueryWriterService,
    ViewColumn,
    compile_builder,
)
from app.domains.reporting.record_types import RECORD_TYPES
from app.domains.warehouse.models import ProductWarehouse

# The Query Writer suite owns the session-scoped re-grant of the approved
# views to the reporting role; the shared fixture in app/tests/conftest.py
# now provides it to every suite, so no import is needed here.
from app.tests.planning.helpers import ea_uom, make_location, make_product_warehouse, set_balance

OPERATIONAL = "reports:operational:view"
FINANCIAL = "reports:financial:view"


@pytest.fixture(scope="session")
def reporting_dsn(reporting_role_grants: str | None) -> str:
    """The reporting-role DSN for this test database, or skip."""

    dsn: str = reporting_role_grants or ""
    if not dsn:
        pytest.skip("no reporting-role DSN configured")
    return dsn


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


def _query(payload: dict[str, Any]) -> BuilderDefinition:
    return BuilderDefinition.model_validate(payload)


def _last_audit(session: Session) -> dict[str, Any]:
    session.expire_all()
    event = session.execute(
        select(AuditEvent)
        .where(AuditEvent.action == "assistant.report_query")
        .order_by(AuditEvent.id.desc())
        .limit(1)
    ).scalar_one_or_none()
    assert event is not None, "the assistant query path must audit every attempt"
    assert event.after_values is not None
    return dict(event.after_values)


# ---------------------------------------------------------------------------
# Registry: every approved view, its existing domain scope, its finance set
# ---------------------------------------------------------------------------


def test_AST_06_registry_covers_every_approved_reporting_view() -> None:
    assert set(ASSISTANT_VIEWS) == set(APPROVED_VIEWS)


def test_AST_06_record_views_reuse_their_own_domain_view_permission() -> None:
    for record in RECORD_TYPES.values():
        if record.view_name is None:
            continue
        assert record.view_name in ASSISTANT_VIEWS
        assert ASSISTANT_VIEWS[record.view_name].permission == record.view_permission


def test_AST_06_financial_columns_are_the_cost_price_and_margin_columns() -> None:
    assert ASSISTANT_VIEWS["reporting_stock_balances"].finance_columns == {"wac"}
    assert ASSISTANT_VIEWS["reporting_sales_order_lines"].finance_columns == {"unit_price"}
    assert ASSISTANT_VIEWS["reporting_shipment_lines"].finance_columns == {"cogs_unit_cost"}
    # Non-cost money columns stay governed by the view scope alone.
    assert ASSISTANT_VIEWS["reporting_journal_lines"].finance_columns == set()


def test_AST_06_every_view_names_its_location_dimension_or_is_company_wide() -> None:
    with_location = {
        view for view, entry in ASSISTANT_VIEWS.items() if entry.location_column is not None
    }
    assert with_location == {
        "reporting_stock_balances",
        "reporting_stock_movements",
        "reporting_goods_receipt_lines",
    }


# ---------------------------------------------------------------------------
# Per-actor schema: hidden views and columns are absent, not merely refused
# ---------------------------------------------------------------------------


def _introspected_stub() -> dict[str, list[ViewColumn]]:
    return {
        "reporting_stock_balances": [
            ViewColumn("product_code", "text", "text", False),
            ViewColumn("available", "numeric", "numeric", False),
            ViewColumn("reorder_point", "numeric", "numeric", True),
            ViewColumn("wac", "numeric", "numeric", False),
            ViewColumn("location_code", "text", "text", False),
        ],
        "reporting_journal_lines": [
            ViewColumn("journal_number", "text", "text", False),
            ViewColumn("debit", "numeric", "numeric", False),
        ],
    }


def test_AST_06_hidden_view_is_absent_from_the_per_actor_schema() -> None:
    introspected = _introspected_stub()

    operational_only = per_actor_schema(_assistant_actor(OPERATIONAL), introspected)
    assert "reporting_stock_balances" in operational_only
    assert "reporting_journal_lines" not in operational_only

    with_financial = per_actor_schema(_assistant_actor(OPERATIONAL, FINANCIAL), introspected)
    assert "reporting_journal_lines" in with_financial


def test_AST_06_finance_column_is_absent_from_the_schema_without_assistant_finance_view() -> None:
    introspected = _introspected_stub()

    without = per_actor_schema(_assistant_actor(OPERATIONAL), introspected)[
        "reporting_stock_balances"
    ]
    assert [column["name"] for column in without] == [
        "product_code",
        "available",
        "reorder_point",
        "location_code",
    ]

    with_finance = per_actor_schema(
        _assistant_actor(OPERATIONAL, FINANCE_PERMISSION), introspected
    )["reporting_stock_balances"]
    assert "wac" in [column["name"] for column in with_finance]


def test_AST_06_the_schema_carries_the_column_types_the_builder_needs() -> None:
    schema = per_actor_schema(_assistant_actor(OPERATIONAL), _introspected_stub())
    available = next(
        column for column in schema["reporting_stock_balances"] if column["name"] == "available"
    )
    assert available == {
        "name": "available",
        "category": "numeric",
        "data_type": "numeric",
    }


# ---------------------------------------------------------------------------
# Execution refusals
# ---------------------------------------------------------------------------


def test_AST_06_execution_refuses_a_view_the_actor_may_not_see(
    query_session: Session,
) -> None:
    result = execute_run_report_query(
        _query({"view": "reporting_journal_lines", "fields": ["journal_number"]}),
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )

    assert result["error"]["code"] == "PERMISSION_DENIED"
    audit = _last_audit(query_session)
    assert audit["assistant.outcome"] == "blocked"
    assert audit["view"] == "reporting_journal_lines"


def test_AST_06_execution_refuses_a_view_without_assistant_use(
    query_session: Session,
) -> None:
    result = execute_run_report_query(
        _query({"view": "reporting_stock_balances", "fields": ["product_code"]}),
        actor=_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )

    assert result["error"]["code"] == "PERMISSION_DENIED"


def test_AST_06_execution_refuses_an_unregistered_view(query_session: Session) -> None:
    result = execute_run_report_query(
        _query({"view": "app_user", "fields": ["login"]}),
        actor=_assistant_actor(OPERATIONAL, FINANCIAL),
        session=query_session,
        settings=get_settings(),
    )

    assert result["error"]["code"] == "PERMISSION_DENIED"


def test_AST_06_execution_refuses_a_hidden_finance_column(query_session: Session) -> None:
    result = execute_run_report_query(
        _query({"view": "reporting_stock_balances", "fields": ["product_code", "wac"]}),
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )

    assert result["error"]["code"] == "PERMISSION_DENIED"
    assert "wac" in result["error"]["message"]


def test_AST_06_execution_refuses_a_hidden_column_in_a_filter(query_session: Session) -> None:
    result = execute_run_report_query(
        _query(
            {
                "view": "reporting_stock_balances",
                "fields": ["product_code"],
                "filters": [{"field": "wac", "operator": "gt", "value": 1}],
            }
        ),
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )

    assert result["error"]["code"] == "PERMISSION_DENIED"


def test_AST_06_execution_refuses_a_hidden_column_ref_target(
    query_session: Session,
) -> None:
    result = execute_run_report_query(
        _query(
            {
                "view": "reporting_stock_balances",
                "fields": ["product_code", "available"],
                "filters": [{"field": "available", "operator": "lt", "column_ref": "wac"}],
            }
        ),
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )

    assert result["error"]["code"] == "PERMISSION_DENIED"
    assert "wac" in result["error"]["message"]


def test_AST_06_builder_refuses_a_hidden_column_it_is_asked_to_compile() -> None:
    """Visibility is enforced in the shared builder as well as the executor."""

    definition = _query({"view": "reporting_stock_balances", "fields": ["product_code", "wac"]})
    with pytest.raises(QueryBlockedError) as excinfo:
        compile_builder(
            definition,
            _introspected_stub(),
            effective_limit=10,
            visible_columns=frozenset({"product_code", "available", "reorder_point"}),
        )
    assert excinfo.value.code == "HIDDEN_FIELD"


# ---------------------------------------------------------------------------
# Execution on the reporting read-only connection
# ---------------------------------------------------------------------------


def test_AST_06_assistant_execution_never_requires_reports_query_run(
    query_client: Any,
    query_session: Session,
    reporting_dsn: str,
) -> None:
    del reporting_dsn
    world = _seed_stock(query_client, query_session)
    actor = _assistant_actor(OPERATIONAL, FINANCE_PERMISSION)
    assert "reports:query:run" not in actor.permissions

    result = execute_run_report_query(
        _query(
            {
                "view": "reporting_stock_balances",
                "fields": ["product_code", "available"],
                "filters": [{"field": "product_code", "operator": "eq", "value": world["sku_a"]}],
            }
        ),
        actor=actor,
        session=query_session,
        settings=get_settings(),
    )

    assert "error" not in result, result
    assert result["row_count"] == 2
    assert {row["product_code"] for row in result["rows"]} == {world["sku_a"]}


def test_AST_06_low_stock_column_ref_excludes_rows_without_a_reorder_point(
    query_client: Any,
    query_session: Session,
    reporting_dsn: str,
) -> None:
    del reporting_dsn
    world = _seed_stock(query_client, query_session)

    result = execute_run_report_query(
        _query(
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
        ),
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )

    assert "error" not in result, result
    # Product A at A-01 is below its reorder point; A-02 is not, and product
    # B has no planning row at all so the null filter excludes it.
    assert result["row_count"] == 1
    row = result["rows"][0]
    assert row["product_code"] == world["sku_a"]
    assert row["location_code"] == world["loc_a1"]
    assert Decimal(str(row["available"])) == Decimal("6")
    assert Decimal(str(row["reorder_point"])) == Decimal("20")


def test_AST_06_grouping_aggregation_and_sorting_still_work(
    query_client: Any,
    query_session: Session,
    reporting_dsn: str,
) -> None:
    del reporting_dsn
    world = _seed_stock(query_client, query_session)

    result = execute_run_report_query(
        _query(
            {
                "view": "reporting_stock_balances",
                "fields": ["warehouse_code"],
                "group_by": ["warehouse_code"],
                "aggregates": [
                    {"field": "available", "function": "sum"},
                    {"field": "product_code", "function": "count"},
                ],
                "sort": [{"key": "sum_available", "direction": "desc"}],
            }
        ),
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )

    assert "error" not in result, result
    by_warehouse = {row["warehouse_code"]: row for row in result["rows"]}
    assert Decimal(str(by_warehouse[world["wh_a"]]["sum_available"])) == Decimal("106")
    assert by_warehouse[world["wh_a"]]["count_product_code"] == 2
    assert Decimal(str(by_warehouse[world["wh_b"]]["sum_available"])) == Decimal("5")
    assert result["columns"] == ["warehouse_code", "sum_available", "count_product_code"]


def _shipped_worked_example() -> str:
    """The worked grouped-count example embedded in the shipped description."""
    description = _QUERY_TOOL_DESCRIPTION
    start = description.index('{"view":"reporting_products"')
    end = description.index('"limit":50', start)
    end = description.index("}", end) + 1
    return description[start:end]


def test_AST_06_worked_grouped_count_example_still_succeeds(
    query_client: Any,
    query_session: Session,
    reporting_dsn: str,
) -> None:
    """Issue 181: the shipped worked example parses strictly and runs (AST-06).

    PR #187 added the example to the description but only ever parsed it;
    this executes it against the reporting read-only connection so the
    documented builder shape (sort as key/direction objects, aggregates as
    field/function objects) cannot drift into something that fails at run
    time.
    """
    del reporting_dsn
    _seed_stock(query_client, query_session)

    definition = BuilderDefinition.model_validate_json(
        _shipped_worked_example(), strict=True, extra="forbid"
    )
    result = execute_run_report_query(
        definition,
        actor=_assistant_actor("catalog:product:view"),
        session=query_session,
        settings=get_settings(),
    )

    assert "error" not in result, result
    assert result["columns"] == ["type_code", "type_name", "count_all"]
    assert result["row_count"] >= 1
    assert all(row["count_all"] >= 1 for row in result["rows"])


def test_AST_06_location_scope_is_injected_and_cannot_be_widened(
    query_client: Any,
    query_session: Session,
    reporting_dsn: str,
) -> None:
    del reporting_dsn
    world = _seed_stock(query_client, query_session)
    scoped = _assistant_actor(OPERATIONAL, location_scope=frozenset({world["loc_a1_id"]}))

    # The model asks for every row of the product: the injected scope wins.
    everything = execute_run_report_query(
        _query(
            {
                "view": "reporting_stock_balances",
                "fields": ["location_code", "available"],
                "filters": [{"field": "product_code", "operator": "eq", "value": world["sku_a"]}],
            }
        ),
        actor=scoped,
        session=query_session,
        settings=get_settings(),
    )
    assert "error" not in everything, everything
    assert [row["location_code"] for row in everything["rows"]] == [world["loc_a1"]]

    # A model filter naming another location narrows further; it never widens.
    widened = execute_run_report_query(
        _query(
            {
                "view": "reporting_stock_balances",
                "fields": ["location_code", "available"],
                "filters": [
                    {"field": "product_code", "operator": "eq", "value": world["sku_a"]},
                    {"field": "location_code", "operator": "eq", "value": world["loc_a2"]},
                ],
            }
        ),
        actor=scoped,
        session=query_session,
        settings=get_settings(),
    )
    assert "error" not in widened, widened
    assert widened["rows"] == []
    assert _last_audit(query_session)["location_scoped"] is True

    # An unrestricted actor sees both locations.
    unrestricted = execute_run_report_query(
        _query(
            {
                "view": "reporting_stock_balances",
                "fields": ["location_code"],
                "filters": [{"field": "product_code", "operator": "eq", "value": world["sku_a"]}],
            }
        ),
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )
    assert {row["location_code"] for row in unrestricted["rows"]} == {
        world["loc_a1"],
        world["loc_a2"],
    }


def test_AST_06_row_cap_returns_an_explicit_truncation_marker(
    query_client: Any,
    query_session: Session,
    reporting_dsn: str,
) -> None:
    del reporting_dsn
    _seed_stock(query_client, query_session)
    capped = get_settings().model_copy(update={"query_max_limit": 2})

    result = execute_run_report_query(
        _query({"view": "reporting_stock_balances", "fields": ["product_code", "available"]}),
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=capped,
    )

    assert "error" not in result, result
    assert result["row_count"] == 2
    assert result["truncated"] is True
    assert "Narrow the filters" in result["warning"]


# ---------------------------------------------------------------------------
# No QueryRun, no SQL or parameters in audit (AST-06, QRY-05 untouched)
# ---------------------------------------------------------------------------


def test_AST_06_executor_writes_no_query_run_and_audits_metadata_only(
    query_client: Any,
    query_session: Session,
    reporting_dsn: str,
) -> None:
    del reporting_dsn
    world = _seed_stock(query_client, query_session)
    runs_before = query_session.execute(select(func.count()).select_from(QueryRun)).scalar_one()

    result = execute_run_report_query(
        _query(
            {
                "view": "reporting_stock_balances",
                "fields": ["product_code", "available"],
                "filters": [{"field": "location_code", "operator": "eq", "value": world["loc_a1"]}],
            }
        ),
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )
    assert "error" not in result, result

    runs_after = query_session.execute(select(func.count()).select_from(QueryRun)).scalar_one()
    assert runs_after == runs_before

    audit = _last_audit(query_session)
    assert audit["view"] == "reporting_stock_balances"
    assert audit["columns"] == ["product_code", "available"]
    assert audit["row_count"] == 1
    assert audit["truncated"] is False
    # This actor has no location scope, so nothing was injected; the scoped
    # test above proves the flag flips when a predicate is added.
    assert audit["location_scoped"] is False
    assert audit["assistant.outcome"] == "succeeded"
    assert isinstance(audit["filter_hash"], str) and len(audit["filter_hash"]) == 64
    assert isinstance(audit["duration_ms"], int)

    serialised = str(audit)
    assert "SELECT" not in serialised.upper()
    assert world["loc_a1"] not in serialised  # the bound parameter value
    forbidden_keys = {"sql", "params", "parameters", "statement", "rows", "result", "value"}
    assert forbidden_keys.isdisjoint(audit)


def test_AST_06_blocked_attempts_are_audited_without_query_details(
    query_session: Session,
) -> None:
    execute_run_report_query(
        _query({"view": "reporting_journal_lines", "fields": ["journal_number"]}),
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )

    audit = _last_audit(query_session)
    assert audit["assistant.outcome"] == "blocked"
    assert audit["error_code"] == "PERMISSION_DENIED"
    assert "SELECT" not in str(audit).upper()


def test_QRY_05_query_writer_history_is_untouched_by_the_assistant_path(
    query_client: Any,
    query_session: Session,
    reporting_dsn: str,
) -> None:
    """The assistant executor is not a Query Writer run (AST-06 / QRY-05)."""

    del reporting_dsn
    _seed_stock(query_client, query_session)
    admin_id = query_session.execute(
        select(AppUser.id).where(AppUser.login == "admin")
    ).scalar_one()

    runs_before = query_session.execute(select(func.count()).select_from(QueryRun)).scalar_one()
    execute_run_report_query(
        _query({"view": "reporting_stock_balances", "fields": ["product_code"]}),
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )
    runs_after = query_session.execute(select(func.count()).select_from(QueryRun)).scalar_one()
    assert runs_after == runs_before

    # The Query Writer path still records history exactly as before.
    service = QueryWriterService(query_session, get_settings())
    query_writer_result = service.run_builder(
        actor_user_id=admin_id,
        actor_label="admin",
        definition={"view": "reporting_stock_balances", "fields": ["product_code"], "limit": 5},
    )
    assert query_writer_result.run.outcome == "SUCCEEDED"
    runs_final = query_session.execute(select(func.count()).select_from(QueryRun)).scalar_one()
    assert runs_final == runs_after + 1
    query_session.delete(query_writer_result.run)
    query_session.commit()


# ---------------------------------------------------------------------------
# The tool definition itself (AST-05: read only, shared builder shape)
# ---------------------------------------------------------------------------


def test_AST_05_run_report_query_is_the_shared_builder_shape(query_session: Session) -> None:
    tool = run_report_query_tool(
        actor=_assistant_actor(OPERATIONAL),
        session=query_session,
        settings=get_settings(),
    )

    assert tool.name == RUN_REPORT_QUERY_TOOL
    assert tool.arguments_model is BuilderDefinition
    parameters = tool.json_schema()["function"]["parameters"]
    assert {"view", "fields", "filters", "group_by", "aggregates", "sort", "limit"} <= set(
        parameters["properties"]
    )
    # The filter schema carries the slice-2 column_ref capability.
    assert "column_ref" in parameters["$defs"]["BuilderFilter"]["properties"]


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _seed_stock(client: Any, session: Session) -> dict[str, str]:
    """Two products, three balances and one planning row (feature 48 low stock)."""

    uom = ea_uom(client)
    product_a, warehouse_a = make_product_warehouse(
        client, uom_id=uom["id"], sku="LOW-A", code="WH-A"
    )
    product_b, warehouse_b = make_product_warehouse(
        client, uom_id=uom["id"], sku="LOW-B", code="WH-B"
    )
    location_a1 = make_location(client, warehouse_id=warehouse_a["id"], code="A-01")
    location_a2 = make_location(client, warehouse_id=warehouse_a["id"], code="A-02")
    location_b1 = make_location(client, warehouse_id=warehouse_b["id"], code="B-01")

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
        on_hand="100",
        allocated="0",
    )
    set_balance(
        session,
        product_id=product_b["id"],
        location_id=location_b1["id"],
        on_hand="5",
        allocated="0",
    )

    # Only product A has a planning row, so product B's reorder point is NULL.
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
        "sku_a": "LOW-A",
        "sku_b": "LOW-B",
        "wh_a": "WH-A",
        "wh_b": "WH-B",
        "loc_a1": "A-01",
        "loc_a2": "A-02",
        "loc_a1_id": str(location_a1["id"]),
    }
