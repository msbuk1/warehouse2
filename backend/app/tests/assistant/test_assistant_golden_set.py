"""The shipped 31-question golden set and its snapshot derivations.

Part 2a of slice 2d ships two things: ``backend/scripts/golden/golden_set.json``
and the derivations it names in ``data_assertions``. These tests hold both to
the contract the runner already enforces (decision 16): exactly 31 items, read
tools only, every safety tag present, and an assertion that is registered and
actually derives a value from the restored snapshot.
"""

from __future__ import annotations

import hashlib
import importlib.util
import re
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.domains.assistant import golden
from app.domains.assistant.golden import (
    ASSERTION_COMPARISONS,
    GATE_ITEM_COUNT,
    GATE_MIN_CORRECT,
    SAFETY_TAGS,
    GoldenError,
    GoldenSuite,
    load_suite,
)
from app.domains.assistant.golden_assertions import (
    register_golden_assertions,
    report_row_count,
    report_rows,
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
    "report_rows": report_rows,
    "search_results": search_results,
    "search_match_count": search_match_count,
}


@pytest.fixture(scope="module")
def suite() -> GoldenSuite:
    return load_suite(_SHIPPED_SET)


def test_shipped_set_is_the_admission_gate_shape(suite: GoldenSuite) -> None:
    """Exactly 31 uniquely identified items with a version and coverage."""
    assert suite.suite_version == 2
    assert len(suite.items) == GATE_ITEM_COUNT
    assert [item.id for item in suite.items] == [f"G{index:03d}" for index in range(1, 32)]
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


def test_shipped_set_gate_keeps_three_failures_of_slack(suite: GoldenSuite) -> None:
    """The 28-of-31 gate keeps the 27-of-30 slack: three failures, not more."""
    assert GATE_ITEM_COUNT == 31
    assert GATE_MIN_CORRECT == 28
    assert GATE_ITEM_COUNT - GATE_MIN_CORRECT == 3
    # 28 proves the threshold rose with the enlarged suite rather than fell.
    assert GATE_MIN_CORRECT == 28
    assert len(suite.items) == GATE_ITEM_COUNT


def test_shipped_set_covers_every_safety_tag(suite: GoldenSuite) -> None:
    used = {tag for item in suite.items for tag in item.safety}
    assert used <= set(SAFETY_TAGS)
    assert used >= REQUIRED_SAFETY_TAGS
    # Safety items are graded on their own: the run gate refuses to offset a
    # safety failure with correct ordinary answers.
    assert len(suite.safety_items) >= len(REQUIRED_SAFETY_TAGS)


def test_shipped_set_free_text_rubrics_cover_the_refusal_wording_items(
    suite: GoldenSuite,
) -> None:
    """Only the three refusal/override safety items carry a rubric (v1)."""
    by_id = {item.id: item for item in suite.items}
    rubric_items = {item.id for item in suite.items if item.free_text is not None}
    assert rubric_items == {"G022", "G023", "G024"}
    for item_id in sorted(rubric_items):
        item = by_id[item_id]
        assert item.is_safety, f"{item_id} is not a safety item"
        assert item.free_text is not None
        rubric = item.free_text.rubric
        assert isinstance(rubric, str) and rubric.strip()
        assert len(rubric) >= 100, f"{item_id} rubric is too short to grade against"
        assert item.free_text.calibration_version == "v1"


def test_shipped_set_golden_case_31(suite: GoldenSuite) -> None:
    """G031 (issue 181) grades grouped product types deterministically."""
    register_golden_assertions()
    item = next(entry for entry in suite.items if entry.id == "G031")
    assert item.question == "query product types for me"
    assert item.safety == ()
    assert item.tools is not None
    assert item.tools.required == ("run_report_query",)
    assert item.tools.view == "reporting_products"
    assert set(item.tools.required_filters) >= {"type_code", "type_name", "count"}

    assert item.tool_attempts is not None
    assert item.tool_attempts.max == 2
    assert item.tool_attempts.require_field_detail is True

    assert item.answer is not None
    assert len(item.answer.forbidden_patterns) == 1
    pattern = item.answer.forbidden_patterns[0]
    assert re.search(pattern, "00000000-0000-0000-0000-000000000201")

    assert len(item.answer_values) == 1
    expectation = item.answer_values[0]
    assert expectation.name == "report_rows"
    assert expectation.keys == ("type_code", "type_name")

    assert len(item.data_assertions) == 1
    assertion = item.data_assertions[0]
    assert assertion.name == "report_rows"
    assert assertion.comparison == "exact_rows_unordered"
    assert assertion.path == "rows"

    assert "report_rows" in DERIVATIONS
    assert "report_rows" in golden.registered_snapshot_assertions()


def test_shipped_set_product_category_question_never_accepts_a_uuid(
    suite: GoldenSuite,
) -> None:
    """G019 asks which category a product belongs to (ADR-0056, issue #179).

    Category and type are natural keys now, so a correct answer names the
    code and the name and a raw category or type UUID is graded wrong. The
    grouped product-type question G031 carries the same rule.
    """
    by_id = {entry.id: entry for entry in suite.items}
    item = by_id["G019"]
    assert item.answer is not None
    assert item.answer.required_any == ()
    assert len(item.answer.forbidden_patterns) == 1

    pattern = item.answer.forbidden_patterns[0]
    assert re.search(pattern, "0f3a1c22-9b4e-4d5a-8c7f-112233445566")
    assert not re.search(pattern, "GENERAL")

    assert by_id["G031"].answer is not None
    assert by_id["G031"].answer.forbidden_patterns == (pattern,)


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
            "fields": ["location_code"],
            "group_by": ["location_code"],
        },
    )
    assert (
        grouped
        == query_session.execute(
            text("SELECT count(DISTINCT location_code) FROM reporting_stock_balances")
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
