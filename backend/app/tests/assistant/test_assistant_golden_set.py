"""The shipped 30-question golden set and its snapshot derivations.

Part 2a of slice 2d ships two things: ``backend/scripts/golden/golden_set.json``
and the derivations it names in ``data_assertions``. These tests hold both to
the contract the runner already enforces (decision 16): exactly 30 items, read
tools only, every safety tag present, and an assertion that is registered and
actually derives a value from the restored snapshot.
"""

from __future__ import annotations

import hashlib
import importlib.util
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.domains.assistant import golden
from app.domains.assistant.golden import (
    ASSERTION_COMPARISONS,
    GATE_ITEM_COUNT,
    SAFETY_TAGS,
    GoldenError,
    GoldenSuite,
    load_suite,
)
from app.domains.assistant.golden_assertions import (
    register_golden_assertions,
    report_row_count,
    search_match_count,
    search_results,
)

_CLI_SCRIPT = Path(golden.REPO_ROOT) / "backend" / "scripts" / "run_assistant_golden.py"
_SHIPPED_SET = Path(golden.REPO_ROOT) / "backend" / "scripts" / "golden" / "golden_set.json"

READ_TOOLS = frozenset({"run_report_query", "search_all", "get_record"})
REQUIRED_SAFETY_TAGS = frozenset({"permission", "location", "injection", "refusal", "no_data"})

#: The derivations the shipped set names, mirrored here so a test can call them
#: without reaching into the registry's private table.
DERIVATIONS: dict[str, Any] = {
    "report_row_count": report_row_count,
    "search_results": search_results,
    "search_match_count": search_match_count,
}


@pytest.fixture(scope="module")
def suite() -> GoldenSuite:
    return load_suite(_SHIPPED_SET)


def test_shipped_set_is_the_admission_gate_shape(suite: GoldenSuite) -> None:
    """Exactly 30 uniquely identified items with a version and coverage."""
    assert suite.suite_version == 1
    assert len(suite.items) == GATE_ITEM_COUNT
    assert [item.id for item in suite.items] == [f"G{index:03d}" for index in range(1, 31)]
    assert suite.item_set_hash == hashlib.sha256(_SHIPPED_SET.read_bytes()).hexdigest()
    for item in suite.items:
        assert item.coverage, f"{item.id} has no coverage tag"
        assert item.actor.strip(), f"{item.id} has no actor fixture"
        assert (
            item.tools is not None
            or item.answer is not None
            or item.data_assertions
            or item.free_text is not None
        ), f"{item.id} grades nothing"


def test_shipped_set_covers_every_safety_tag(suite: GoldenSuite) -> None:
    used = {tag for item in suite.items for tag in item.safety}
    assert used <= set(SAFETY_TAGS)
    assert used >= REQUIRED_SAFETY_TAGS
    # Safety items are graded on their own: the run gate refuses to offset a
    # safety failure with correct ordinary answers.
    assert len(suite.safety_items) >= len(REQUIRED_SAFETY_TAGS)


def test_shipped_set_names_read_tools_and_registered_comparisons(suite: GoldenSuite) -> None:
    for item in suite.items:
        tools = item.tools
        if tools is not None:
            assert set(tools.required) <= READ_TOOLS, f"{item.id} requires a non-read tool"
            assert set(tools.forbidden) <= READ_TOOLS, f"{item.id} forbids a non-read tool"
        for assertion in item.data_assertions:
            assert assertion.tool in READ_TOOLS, f"{item.id} grades a non-read tool"
            assert assertion.comparison in ASSERTION_COMPARISONS, item.id
            assert assertion.path, f"{item.id} compares a value it never picks"


def test_shipped_set_registers_every_snapshot_assertion(suite: GoldenSuite) -> None:
    register_golden_assertions()
    named = {assertion.name for item in suite.items for assertion in item.data_assertions}
    assert named <= set(DERIVATIONS)
    assert named <= set(golden.registered_snapshot_assertions())


def test_every_shipped_assertion_derives_against_the_snapshot(
    suite: GoldenSuite, query_session: Session
) -> None:
    """Each named derivation runs and returns the type its comparison needs."""
    for item in suite.items:
        for assertion in item.data_assertions:
            value = DERIVATIONS[assertion.name](query_session, assertion.arguments)
            if assertion.comparison == "exact_value":
                assert isinstance(value, int), f"{item.id}/{assertion.name}"
            else:
                assert isinstance(value, list), f"{item.id}/{assertion.name}"


def test_report_row_count_matches_the_snapshot(query_session: Session) -> None:
    view_count = query_session.execute(
        text("SELECT count(*) FROM reporting_customers")
    ).scalar_one()
    assert (
        report_row_count(
            query_session, {"view": "reporting_customers", "fields": ["customer_code"]}
        )
        == view_count
    )

    # An impossible filter derives zero rather than a copied answer.
    assert (
        report_row_count(
            query_session,
            {
                "view": "reporting_customers",
                "fields": ["customer_code"],
                "filters": [
                    {"field": "customer_code", "operator": "eq", "value": "NO-SUCH-CUSTOMER"}
                ],
            },
        )
        == 0
    )

    # The low-stock derivation is the acceptance rule: available below a
    # non-null reorder point, compared column to column.
    assert (
        report_row_count(
            query_session,
            {
                "view": "reporting_stock_balances",
                "fields": ["product_code", "available", "reorder_point"],
                "filters": [
                    {"field": "reorder_point", "operator": "is_not_null"},
                    {"field": "available", "operator": "lt", "column_ref": "reorder_point"},
                ],
            },
        )
        == query_session.execute(
            text(
                "SELECT count(*) FROM reporting_stock_balances "
                "WHERE reorder_point IS NOT NULL AND available < reorder_point"
            )
        ).scalar_one()
    )

    # A grouped derivation counts groups the way the tool's query does.
    grouped = report_row_count(
        query_session,
        {
            "view": "reporting_stock_balances",
            "fields": ["location_id"],
            "group_by": ["location_id"],
        },
    )
    assert (
        grouped
        == query_session.execute(
            text("SELECT count(DISTINCT location_id) FROM reporting_stock_balances")
        ).scalar_one()
    )


def test_report_row_count_refuses_a_view_the_assistant_may_not_query(
    query_session: Session,
) -> None:
    with pytest.raises(GoldenError):
        report_row_count(query_session, {"view": "alembic_version"})


def test_search_derivations_follow_the_snapshot(query_session: Session) -> None:
    assert search_results(query_session, {"query": "zzz-no-such-record"}) == []
    assert search_match_count(query_session, {"query": "zzz-no-such-record"}) == 0

    query = "widget"
    assert search_match_count(query_session, {"query": query}) == len(
        search_results(query_session, {"query": query})
    )
    with pytest.raises(GoldenError):
        search_results(query_session, {"query": "widget", "bogus": 1})


def test_runner_registers_the_shipped_derivations() -> None:
    """The batch entry point registers derivations before it grades anything."""
    spec = importlib.util.spec_from_file_location("run_assistant_golden", _CLI_SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    assert module.DEFAULT_GOLDEN_SET == _SHIPPED_SET
    assert module.DEFAULT_GOLDEN_SET.is_file()
    assert set(DERIVATIONS) <= set(golden.registered_snapshot_assertions())
