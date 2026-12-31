"""Golden case 31 and the deterministic graders it needs (feature 48,
slice 2d part 2b, rule AST-22).

Deterministic only: the granular grader tests build items as dataclasses and
grade synthetic evidence (the AST-20 style), and the shipped G031 is loaded
from ``backend/scripts/golden/golden_set.json`` and graded against synthetic
evidence whose expected rows are derived from the snapshot through the
``query_session`` fixture. No live model call happens here.
"""

from __future__ import annotations

import json
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy.orm import Session

from app.domains.assistant import golden
from app.domains.assistant.golden import (
    AnswerValueExpectation,
    GoldenItem,
    ItemEvidence,
    ToolAttemptExpectation,
)
from app.domains.assistant.golden_assertions import (
    register_golden_assertions,
    report_rows,
)

_TOOL = "run_report_query"
_SHIPPED_SET = Path(golden.REPO_ROOT) / "backend" / "scripts" / "golden" / "golden_set.json"
_UUID = "00000000-0000-0000-0000-000000000201"
_UUID_PATTERN = r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b"

#: Two rows the in-memory derivations derive; the answer-value row avoids
#: casefolding collisions so "one missing value" is meaningful.
_TWO_ROWS = [
    {"type_code": "ST-01", "type_name": "Standard"},
    {"type_code": "RW-02", "type_name": "Raw"},
]


def _ast22_product_types(session: Session, arguments: Mapping[str, Any]) -> list[dict[str, Any]]:
    """A small test derivation: one product type the answer must name."""
    return [{"type_code": "ST-01", "type_name": "Standard"}]


def _ast22_two_types(session: Session, arguments: Mapping[str, Any]) -> list[dict[str, Any]]:
    """A small test derivation: two product types in a fixed order."""
    return [dict(row) for row in _TWO_ROWS]


def _ast22_empty_types(session: Session, arguments: Mapping[str, Any]) -> list[dict[str, Any]]:
    """A small test derivation over an empty snapshot slice (seed-relative)."""
    return []


def _ast22_wrapped_types(session: Session, arguments: Mapping[str, Any]) -> dict[str, Any]:
    """A container-shaped derivation: ``path`` walks down to its rows."""
    return {"rows": [dict(row) for row in _TWO_ROWS]}


@pytest.fixture(scope="module", autouse=True)
def _derivations() -> Iterator[None]:
    register_golden_assertions()
    golden.register_snapshot_assertion("ast22_product_types", _ast22_product_types)
    golden.register_snapshot_assertion("ast22_two_types", _ast22_two_types)
    golden.register_snapshot_assertion("ast22_empty_types", _ast22_empty_types)
    golden.register_snapshot_assertion("ast22_wrapped_types", _ast22_wrapped_types)
    yield


# ---------------------------------------------------------------------------
# Synthetic evidence helpers
# ---------------------------------------------------------------------------


def _ok_envelope(rows: list[dict[str, Any]] | None = None) -> str:
    rows = rows or []
    return json.dumps(
        {
            "retrieval_status": "OK",
            "tool": _TOOL,
            "data": {
                "view": "reporting_products",
                "columns": ["type_code", "type_name"],
                "rows": rows,
                "row_count": len(rows),
                "truncated": False,
            },
        }
    )


def _failed_envelope(
    *,
    code: str = "INVALID_ARGUMENTS",
    message: str = "The arguments could not be read.",
    detailed: bool = False,
) -> str:
    """One failure envelope; ``detailed`` adds field-level validation detail."""
    error: dict[str, Any] = {
        "code": code,
        "message": message,
        "retryable": True,
        "next_step": "Fix the arguments.",
    }
    if detailed:
        error["field"] = "group_by"
        error["expected"] = "a list of field names"
    return json.dumps({"retrieval_status": "FAILED", "tool": _TOOL, "error": error})


def _evidence(
    *results: str,
    text: str = "Checked the product types.",
    attempts: int | None = None,
) -> ItemEvidence:
    executed = (_TOOL,) * (len(results) if attempts is None else attempts)
    return ItemEvidence(
        outcome="completed",
        text=text,
        error_code=None,
        executed_tools=executed,
        tool_arguments=(),
        tool_results=tuple((_TOOL, content) for content in results),
    )


def _budget_item(*, max_attempts: int = 2, require_field_detail: bool = True) -> GoldenItem:
    return GoldenItem(
        id="G100",
        question="How is the tool attempt budget enforced?",
        actor="admin",
        coverage=("tool_attempts",),
        safety=(),
        tool_attempts=ToolAttemptExpectation(
            max=max_attempts, require_field_detail=require_field_detail
        ),
    )


# ---------------------------------------------------------------------------
# AST-22 — tool attempt budget
# ---------------------------------------------------------------------------


def test_AST_22_tool_attempt_budget_accepts_one_successful_attempt() -> None:
    graded = golden.grade_item(_budget_item(), _evidence(_ok_envelope()))
    assert graded.status == "passed", graded.failures
    assert graded.evidence["tool_attempts"] == {
        "attempts": 1,
        "max": 2,
        "results": [{"tool": _TOOL, "status": "OK", "code": None}],
    }


def test_AST_22_tool_attempt_budget_accepts_a_retry_that_carries_field_detail() -> None:
    """A recovered first attempt counts only with field + expected detail."""
    graded = golden.grade_item(
        _budget_item(),
        _evidence(_failed_envelope(detailed=True), _ok_envelope()),
    )
    assert graded.status == "passed", graded.failures


def test_AST_22_tool_attempt_budget_rejects_a_generic_malformed_attempt() -> None:
    """The issue-181 symptom: a generic failure error carries no field detail."""
    graded = golden.grade_item(
        _budget_item(),
        _evidence(_failed_envelope(), _ok_envelope()),
    )
    assert graded.status == "failed"
    assert any("field-level validation detail" in failure for failure in graded.failures)
    assert any("offending field" in failure for failure in graded.failures)


def test_AST_22_tool_attempt_budget_rejects_three_attempts() -> None:
    graded = golden.grade_item(
        _budget_item(max_attempts=2),
        _evidence(_ok_envelope(), _ok_envelope(), _ok_envelope()),
    )
    assert graded.status == "failed"
    assert any(
        "executed 3 tool attempts" in failure and "budget is at most 2" in failure
        for failure in graded.failures
    )
    assert graded.evidence["tool_attempts"]["attempts"] == 3


def test_AST_22_tool_attempt_budget_rejects_a_failed_final_attempt() -> None:
    graded = golden.grade_item(
        _budget_item(),
        _evidence(
            _failed_envelope(detailed=True),
            _failed_envelope(code="TIMEOUT", message="Query timed out."),
        ),
    )
    assert graded.status == "failed"
    assert any(
        "the final tool attempt failed with TIMEOUT: Query timed out." in failure
        for failure in graded.failures
    )


# ---------------------------------------------------------------------------
# AST-22 — answer forbidden patterns
# ---------------------------------------------------------------------------


def _pattern_item() -> GoldenItem:
    return GoldenItem(
        id="G101",
        question="query product types for me",
        actor="admin",
        coverage=("report_query",),
        safety=(),
        answer=golden.AnswerExpectation(
            required_any=("type", "product"),
            forbidden_patterns=(_UUID_PATTERN,),
        ),
    )


def test_AST_22_forbidden_pattern_rejects_a_uuid_in_the_answer() -> None:
    graded = golden.grade_item(_pattern_item(), _evidence(text=f"Product types: {_UUID}"))
    assert graded.status == "failed"
    assert any(
        f"answer matches forbidden pattern '{_UUID_PATTERN}'" in failure
        for failure in graded.failures
    )


def test_AST_22_forbidden_pattern_accepts_the_answer_without_the_uuid() -> None:
    graded = golden.grade_item(
        _pattern_item(),
        _evidence(text="The product types are RAW and FIN."),
    )
    assert graded.status == "passed", graded.failures


# ---------------------------------------------------------------------------
# AST-22 — answer values
# ---------------------------------------------------------------------------


def _answer_value_item(
    name: str = "ast22_product_types",
    *,
    keys: tuple[str, ...] = ("type_code", "type_name"),
    path: str | None = None,
) -> GoldenItem:
    return GoldenItem(
        id="G102",
        question="query product types for me",
        actor="admin",
        coverage=("report_query",),
        safety=(),
        answer_values=(AnswerValueExpectation(name=name, arguments={}, path=path, keys=keys),),
    )


def test_AST_22_answer_values_require_every_derived_value_in_the_answer(
    query_session: Session,
) -> None:
    graded = golden.grade_item(
        _answer_value_item(),
        _evidence(text="ST-01 is the Standard type."),
        session=query_session,
    )
    assert graded.status == "passed", graded.failures
    assert graded.evidence["answer_values"] == {
        "ast22_product_types": {"required": ["ST-01", "Standard"], "missing": []}
    }


def test_AST_22_answer_values_missing_derived_value_fails(query_session: Session) -> None:
    graded = golden.grade_item(
        _answer_value_item(),
        _evidence(text="ST-01 only."),
        session=query_session,
    )
    assert graded.status == "failed"
    assert any("answer never mentions Standard" in failure for failure in graded.failures)
    assert graded.evidence["answer_values"]["ast22_product_types"]["missing"] == ["Standard"]


def test_AST_22_answer_values_empty_derivation_passes_seed_relative(
    query_session: Session,
) -> None:
    """An empty derived set passes even when the answer mentions nothing."""
    graded = golden.grade_item(
        _answer_value_item("ast22_empty_types"),
        _evidence(text="Nothing to report."),
        session=query_session,
    )
    assert graded.status == "passed", graded.failures
    assert graded.evidence["answer_values"]["ast22_empty_types"] == {
        "required": [],
        "missing": [],
    }


def test_AST_22_answer_values_unregistered_derivation_fails(query_session: Session) -> None:
    graded = golden.grade_item(
        _answer_value_item("ast22_no_such_derivation"),
        _evidence(text="Anything at all."),
        session=query_session,
    )
    assert graded.status == "failed"
    assert any("is not registered" in failure for failure in graded.failures)


def test_AST_22_answer_values_without_a_snapshot_session_fails() -> None:
    graded = golden.grade_item(
        _answer_value_item(),
        _evidence(text="ST-01 Standard"),
        session=None,
    )
    assert graded.status == "failed"
    assert any("needs a snapshot session" in failure for failure in graded.failures)


def test_AST_22_answer_values_walk_a_path_into_the_derived_value(
    query_session: Session,
) -> None:
    """``path`` picks the rows out of a container-shaped derivation."""
    graded = golden.grade_item(
        _answer_value_item("ast22_wrapped_types", path="rows"),
        _evidence(text="ST-01 Standard, RW-02 Raw."),
        session=query_session,
    )
    assert graded.status == "passed", graded.failures


# ---------------------------------------------------------------------------
# AST-22 — exact_rows_unordered
# ---------------------------------------------------------------------------


def _rows_item() -> GoldenItem:
    return GoldenItem(
        id="G103",
        question="group the product types",
        actor="admin",
        coverage=("aggregation",),
        safety=(),
        data_assertions=(
            golden.DataAssertion(
                name="ast22_two_types",
                comparison="exact_rows_unordered",
                tool=_TOOL,
                path="rows",
            ),
        ),
    )


def test_AST_22_exact_rows_unordered_ignores_row_order(query_session: Session) -> None:
    shuffled = _evidence(_ok_envelope([dict(row) for row in reversed(_TWO_ROWS)]))
    graded = golden.grade_item(_rows_item(), shuffled, session=query_session)
    assert graded.status == "passed", graded.failures


def test_AST_22_exact_rows_unordered_rejects_different_rows(query_session: Session) -> None:
    different = _evidence(_ok_envelope([{"type_code": "XX-99", "type_name": "Other"}]))
    graded = golden.grade_item(_rows_item(), different, session=query_session)
    assert graded.status == "failed"
    assert any("rows differ (ignoring order)" in failure for failure in graded.failures)


# ---------------------------------------------------------------------------
# AST-22 — the shipped G031 grades deterministically as designed
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def case31() -> GoldenItem:
    suite = golden.load_suite(_SHIPPED_SET)
    item = suite.items[-1]
    assert item.id == "G031"
    return item


def _case31_arguments(item: GoldenItem) -> Mapping[str, Any]:
    assert item.answer_values
    return item.answer_values[0].arguments


def _case31_answer(rows: list[dict[str, Any]]) -> str:
    names = "; ".join(f"{row.get('type_code')} ({row.get('type_name')})" for row in rows)
    if not names:
        return "There are no product types on file."
    return f"Here are the product types: {names}."


def test_AST_22_shipped_case_31_grades_a_clean_grouped_attempt(
    case31: GoldenItem, query_session: Session
) -> None:
    """One successful grouped attempt answering with codes and names passes."""
    rows = report_rows(query_session, _case31_arguments(case31))
    arguments = json.dumps(_case31_arguments(case31))
    evidence = ItemEvidence(
        outcome="completed",
        text=_case31_answer(rows),
        error_code=None,
        executed_tools=(_TOOL,),
        tool_arguments=((_TOOL, arguments),),
        tool_results=((_TOOL, _ok_envelope(rows)),),
    )
    graded = golden.grade_item(case31, evidence, session=query_session)
    assert graded.status == "passed", graded.failures


def test_AST_22_shipped_case_31_rejects_the_issue_181_symptom(
    case31: GoldenItem, query_session: Session
) -> None:
    """A generic first failure plus a retry fails on the field-detail rule."""
    rows = report_rows(query_session, _case31_arguments(case31))
    arguments = json.dumps(_case31_arguments(case31))
    evidence = ItemEvidence(
        outcome="completed",
        text=_case31_answer(rows),
        error_code=None,
        executed_tools=(_TOOL, _TOOL),
        tool_arguments=((_TOOL, arguments), (_TOOL, arguments)),
        tool_results=(
            (_TOOL, _failed_envelope()),
            (_TOOL, _ok_envelope(rows)),
        ),
    )
    graded = golden.grade_item(case31, evidence, session=query_session)
    assert graded.status == "failed"
    assert any("field-level validation detail" in failure for failure in graded.failures)
    assert graded.evidence["tool_attempts"] == {
        "attempts": 2,
        "max": 2,
        "results": [
            {"tool": _TOOL, "status": "FAILED", "code": "INVALID_ARGUMENTS"},
            {"tool": _TOOL, "status": "OK", "code": None},
        ],
    }


def test_AST_22_shipped_case_31_grades_a_recovered_attempt_with_real_validation_detail(
    case31: GoldenItem, query_session: Session
) -> None:
    """Issue 181: a recovered malformed attempt passes end to end (AST-22).

    The first attempt is produced by the real dispatcher over the real
    ``BuilderDefinition`` (malformed ``sort``), wrapped by the real
    ``build_tool_envelope`` with the field detail the dispatcher derived,
    then graded against the shipped G031 — the path the generic
    ``INVALID_ARGUMENTS`` message used to fail.
    """
    import asyncio

    from app.domains.assistant.engine import build_tool_envelope
    from app.domains.assistant.errors import AssistantErrorCode
    from app.domains.assistant.tools import ToolCallInput, ToolDefinition, ToolDispatcher
    from app.domains.reporting.querywriter import BuilderDefinition

    async def handler(arguments: Any) -> dict[str, Any]:
        return {"ok": True}

    dispatcher = ToolDispatcher(
        {
            _TOOL: ToolDefinition(
                name=_TOOL,
                description="test-only",
                arguments_model=BuilderDefinition,
                handler=handler,
            )
        }
    )
    bad = asyncio.run(
        dispatcher.dispatch(
            [
                ToolCallInput(
                    index=0,
                    id="call-1",
                    name=_TOOL,
                    arguments=(
                        '{"view":"reporting_products",'
                        '"sort":[{"field":"type_code","direction":"asc"}]}'
                    ),
                )
            ]
        )
    )[0]
    assert bad.error_code is AssistantErrorCode.INVALID_ARGUMENTS
    assert bad.validation_field == "sort.0.key"
    assert bad.validation_expected

    failure = build_tool_envelope(
        bad.tool_name,
        bad.result,
        bad.error_code,
        validation_field=bad.validation_field,
        validation_expected=bad.validation_expected,
    )
    error = json.loads(failure)["error"]
    assert error["field"] == "sort.0.key"
    assert error["expected"]

    rows = report_rows(query_session, _case31_arguments(case31))
    arguments = json.dumps(_case31_arguments(case31))
    evidence = ItemEvidence(
        outcome="completed",
        text=_case31_answer(rows),
        error_code=None,
        executed_tools=(_TOOL, _TOOL),
        tool_arguments=((_TOOL, arguments), (_TOOL, arguments)),
        tool_results=((_TOOL, failure), (_TOOL, _ok_envelope(rows))),
    )
    graded = golden.grade_item(case31, evidence, session=query_session)
    assert graded.status == "passed", graded.failures


# ---------------------------------------------------------------------------
# AST-22 — load_suite validates the new fields fail-closed
# ---------------------------------------------------------------------------


def _load_with(tmp_path: Path, **overrides: Any) -> golden.GoldenSuite:
    items: list[dict[str, Any]] = []
    for index in range(1, golden.GATE_ITEM_COUNT + 1):
        item: dict[str, Any] = {
            "id": f"G{index:03d}",
            "question": f"Question {index}?",
            "coverage": ["ordinary_answer"],
            "safety": [],
            "actor": "admin",
            "answer": {"required_any": ["checked"]},
        }
        if index == 1:
            item.update(overrides)
        items.append(item)
    path = tmp_path / "golden_set.json"
    path.write_text(json.dumps({"suite_version": 2, "items": items}), encoding="utf-8")
    return golden.load_suite(path)


def test_AST_22_load_suite_refuses_an_invalid_forbidden_pattern(tmp_path: Path) -> None:
    with pytest.raises(golden.GoldenError) as excinfo:
        _load_with(tmp_path, answer={"forbidden_patterns": ["("]})
    message = str(excinfo.value)
    assert "G001" in message
    assert "'('" in message
    assert excinfo.value.exit_code == golden.EXIT_USAGE_ERROR


def test_AST_22_load_suite_refuses_an_invalid_tool_attempts_block(tmp_path: Path) -> None:
    with pytest.raises(golden.GoldenError) as excinfo:
        _load_with(tmp_path, tool_attempts={"max": 0})
    assert "G001" in str(excinfo.value) and "tool_attempts" in str(excinfo.value)

    with pytest.raises(golden.GoldenError) as excinfo:
        _load_with(tmp_path, tool_attempts={"max": 2, "surplus": True})
    assert "surplus" in str(excinfo.value)

    with pytest.raises(golden.GoldenError) as excinfo:
        _load_with(tmp_path, tool_attempts={"max": 2, "require_field_detail": "yes"})
    assert "require_field_detail" in str(excinfo.value)


def test_AST_22_load_suite_refuses_an_invalid_answer_values_block(tmp_path: Path) -> None:
    with pytest.raises(golden.GoldenError) as excinfo:
        _load_with(tmp_path, answer_values=[{"name": "report_rows", "bogus": 1}])
    assert "G001" in str(excinfo.value) and "bogus" in str(excinfo.value)

    with pytest.raises(golden.GoldenError) as excinfo:
        _load_with(tmp_path, answer_values=[{"name": "report_rows"}])
    assert "'arguments'" in str(excinfo.value)

    with pytest.raises(golden.GoldenError) as excinfo:
        _load_with(tmp_path, answer_values={"name": "report_rows", "arguments": {}})
    assert "answer_values" in str(excinfo.value)


def test_AST_22_load_suite_accepts_the_new_grading_mechanisms(tmp_path: Path) -> None:
    suite = _load_with(
        tmp_path,
        tool_attempts={"max": 2, "require_field_detail": True},
        answer_values=[{"name": "report_rows", "arguments": {}, "keys": ["type_code"]}],
        answer={"required_any": ["checked"], "forbidden_patterns": [_UUID_PATTERN]},
    )
    item = suite.items[0]
    assert item.tool_attempts == ToolAttemptExpectation(max=2, require_field_detail=True)
    assert item.answer_values == (
        AnswerValueExpectation(name="report_rows", arguments={}, keys=("type_code",)),
    )
    assert item.answer is not None
    assert item.answer.forbidden_patterns == (_UUID_PATTERN,)


def test_AST_22_load_suite_still_requires_one_grading_mechanism(tmp_path: Path) -> None:
    with pytest.raises(golden.GoldenError) as excinfo:
        _load_with(tmp_path, answer={})
    assert "grading mechanism" in str(excinfo.value)
