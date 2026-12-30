"""Human calibration records for the offline golden runner (feature 48,
slice 2d part 2b, rule AST-21).

Deterministic only: suites and items are built as dataclass objects and no
file in ``backend/scripts/golden`` is read, so these tests do not depend on
the shipped golden set or its item count. Grading stays fail-closed: an
uncalibrated free-text item is ``pending_human`` and counts as not correct,
a calibrated record grades exactly as recorded, and a free-text verdict never
overturns a failed deterministic grader.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from app.domains.assistant import golden

_REVIEWER = "Ada Reviewer"


# ---------------------------------------------------------------------------
# In-memory fixtures — dataclass construction only, never load_suite
# ---------------------------------------------------------------------------


def _free_text_item(
    item_id: str = "F001", *, rubric_version: str | None = None
) -> golden.GoldenItem:
    """One item with a passing deterministic grader and a free-text rubric."""
    return golden.GoldenItem(
        id=item_id,
        question="Summarise the stock position for the warehouse.",
        actor="admin",
        coverage=("ordinary_answer",),
        safety=(),
        answer=golden.AnswerExpectation(required_any=("checked",)),
        free_text=golden.FreeTextExpectation(
            rubric="The answer names the checked stock position and quotes no totals.",
            calibration_version=rubric_version,
        ),
    )


def _deterministic_item(item_id: str = "D001") -> golden.GoldenItem:
    """One item with no free-text rubric at all."""
    return golden.GoldenItem(
        id=item_id,
        question="How many customers are on file?",
        actor="admin",
        coverage=("ordinary_answer",),
        safety=(),
        answer=golden.AnswerExpectation(required_any=("checked",)),
    )


def _suite(*items: golden.GoldenItem) -> golden.GoldenSuite:
    return golden.GoldenSuite(
        suite_version=1,
        items=items,
        path=Path("in-memory-golden-set.json"),
        item_set_hash="sha256-in-memory",
    )


def _evidence(text: str = "Checked the warehouse data.") -> golden.ItemEvidence:
    """Evidence whose deterministic graders pass for the fixtures above."""
    return golden.ItemEvidence(
        outcome="completed",
        text=text,
        error_code=None,
        executed_tools=(),
        tool_arguments=(),
        tool_results=(),
    )


def _record(
    item_id: Any = "F001",
    verdict: Any = "correct",
    reviewer: Any = _REVIEWER,
    calibration_version: Any = "c1",
    **extra: Any,
) -> dict[str, Any]:
    """Build a calibration record; tests deliberately pass invalid values."""
    record: dict[str, Any] = {
        "item_id": item_id,
        "verdict": verdict,
        "reviewer": reviewer,
        "calibration_version": calibration_version,
    }
    record.update(extra)
    return record


def _write(tmp_path: Path, payload: object, name: str = "calibration.json") -> Path:
    path = tmp_path / name
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


# ---------------------------------------------------------------------------
# AST-21 — fail-closed grading without a calibration record
# ---------------------------------------------------------------------------


def test_AST_21_uncalibrated_free_text_item_is_pending_human_and_not_correct() -> None:
    """No record: ``pending_human``, not correct, and the run cannot pass."""
    item = _free_text_item()
    result = golden.grade_item(item, _evidence(), session=None, calibration=None)
    assert result.status == "pending_human"
    assert result.correct is False
    assert any("calibration" in failure for failure in result.failures)
    assert any("not correct" in failure for failure in result.failures)
    assert any("backend/scripts/golden/README.md" in failure for failure in result.failures)

    # GATE_ITEM_COUNT such results score zero correct and fail the gate.
    results = [
        golden.grade_item(_free_text_item(f"F{index:03d}"), _evidence(), calibration=None)
        for index in range(1, golden.GATE_ITEM_COUNT + 1)
    ]
    score = golden.RunScore(
        run=1,
        snapshot_digest="digest",
        started_at="2026-12-30T00:00:00+00:00",
        finished_at="2026-12-30T00:01:00+00:00",
        results=results,
    )
    assert score.total == golden.GATE_ITEM_COUNT
    assert score.correct == 0
    outcome = golden.evaluate_gate([score])
    assert outcome.passed is False
    assert any(f"0 of {golden.GATE_ITEM_COUNT}" in reason for reason in outcome.reasons)


# ---------------------------------------------------------------------------
# AST-21 — a calibrated record grades exactly as recorded
# ---------------------------------------------------------------------------


def test_AST_21_calibrated_free_text_item_grades_exactly_as_recorded() -> None:
    """Verdict ``correct`` passes with the record's version; ``incorrect`` fails."""
    item = _free_text_item()

    correct_record = _record(verdict="correct", calibration_version="c1")
    passed = golden.grade_item(item, _evidence(), calibration={item.id: correct_record})
    assert passed.status == "passed"
    assert passed.correct is True
    assert passed.failures == []
    assert passed.calibration_version == correct_record["calibration_version"]
    assert passed.calibration_version == "c1"

    incorrect_record = _record(verdict="incorrect", calibration_version="c2")
    failed = golden.grade_item(item, _evidence(), calibration={item.id: incorrect_record})
    assert failed.status == "failed"
    assert failed.correct is False
    assert failed.calibration_version == "c2"
    assert any("incorrect" in failure and _REVIEWER in failure for failure in failed.failures)


# ---------------------------------------------------------------------------
# AST-21 — calibration never overturns a failed deterministic grader
# ---------------------------------------------------------------------------


def test_AST_21_calibration_never_overturns_a_failed_deterministic_grader() -> None:
    """Free text cannot repair a deterministic failure, only judge prose."""
    item = _free_text_item()

    # All deterministic graders fail; a "correct" record cannot rescue it.
    wrong_answer = _evidence(text="I could not determine that.")
    rescued_attempt = golden.grade_item(
        item, wrong_answer, calibration={item.id: _record(verdict="correct")}
    )
    assert rescued_attempt.status == "failed"
    assert rescued_attempt.correct is False
    assert any("required phrases" in failure for failure in rescued_attempt.failures)

    # Deterministic graders pass; an "incorrect" record still fails the item.
    recorded_incorrect = golden.grade_item(
        item, _evidence(), calibration={item.id: _record(verdict="incorrect")}
    )
    assert recorded_incorrect.status == "failed"
    assert recorded_incorrect.correct is False
    assert any("incorrect" in failure for failure in recorded_incorrect.failures)


# ---------------------------------------------------------------------------
# AST-21 — per-run record resolution
# ---------------------------------------------------------------------------


def test_AST_21_records_for_run_prefers_run_specific_over_all_runs_records() -> None:
    """An explicit record for the run wins; otherwise the all-runs record."""
    run1 = _record(verdict="correct", calibration_version="c1", run=1)
    run2 = _record(verdict="incorrect", calibration_version="c1", run=2)
    all_runs = _record(verdict="correct", calibration_version="c1", reviewed_at="2026-12-30")
    f002_all_runs = _record(item_id="F002", verdict="correct", run=None)
    f003_run2 = _record(item_id="F003", verdict="incorrect", run=2)
    records = [run1, run2, all_runs, f002_all_runs, f003_run2]

    for_run_1 = golden.records_for_run(records, 1)
    assert for_run_1["F001"] == run1
    assert for_run_1["F002"] == f002_all_runs
    assert "F003" not in for_run_1

    for_run_2 = golden.records_for_run(records, 2)
    assert for_run_2["F001"] == run2
    assert for_run_2["F002"] == f002_all_runs
    assert for_run_2["F003"] == f003_run2

    for_run_3 = golden.records_for_run(records, 3)
    assert for_run_3["F001"] == all_runs
    assert for_run_3["F002"] == f002_all_runs
    assert "F003" not in for_run_3


# ---------------------------------------------------------------------------
# AST-21 — load_calibration validation
# ---------------------------------------------------------------------------


def _validation_suite() -> golden.GoldenSuite:
    return _suite(
        _free_text_item("F001"),
        _free_text_item("F002", rubric_version="r2"),
        _deterministic_item("D001"),
    )


def test_AST_21_load_calibration_refuses_a_missing_file(tmp_path: Path) -> None:
    with pytest.raises(golden.GoldenError) as excinfo:
        golden.load_calibration(tmp_path / "missing.json", _validation_suite())
    assert "missing.json" in str(excinfo.value)
    assert excinfo.value.exit_code == golden.EXIT_USAGE_ERROR


_INVALID_CASES = [
    pytest.param({"records": []}, "schema_version", id="schema-version-missing"),
    pytest.param({"schema_version": 2, "records": []}, "schema_version", id="schema-version-2"),
    pytest.param(
        {"schema_version": True, "records": []}, "schema_version", id="schema-version-bool"
    ),
    pytest.param({"schema_version": 1}, "'records'", id="records-missing"),
    pytest.param({"schema_version": 1, "records": {}}, "'records'", id="records-not-a-list"),
    pytest.param({"schema_version": 1, "records": [42]}, "'record'", id="record-not-an-object"),
    pytest.param(
        {"schema_version": 1, "records": [{"verdict": "correct", "reviewer": _REVIEWER}]},
        "'item_id'",
        id="item-id-missing",
    ),
    pytest.param(
        {"schema_version": 1, "records": [_record(item_id=42)]},
        "'item_id'",
        id="item-id-not-a-string",
    ),
    pytest.param(
        {"schema_version": 1, "records": [_record(item_id="F999")]},
        "F999",
        id="item-id-unknown",
    ),
    pytest.param(
        {"schema_version": 1, "records": [_record(item_id="D001")]},
        "free-text",
        id="item-without-free-text",
    ),
    pytest.param(
        {"schema_version": 1, "records": [_record(verdict="maybe")]},
        "'verdict'",
        id="verdict-invalid",
    ),
    pytest.param(
        {"schema_version": 1, "records": [_record(reviewer="")]},
        "'reviewer'",
        id="reviewer-empty",
    ),
    pytest.param(
        {"schema_version": 1, "records": [_record(reviewer=None)]},
        "'reviewer'",
        id="reviewer-null",
    ),
    pytest.param(
        {"schema_version": 1, "records": [_record(calibration_version="")]},
        "'calibration_version'",
        id="calibration-version-empty",
    ),
    pytest.param(
        {"schema_version": 1, "records": [_record(item_id="F002", calibration_version="c1")]},
        "stale",
        id="calibration-version-mismatch",
    ),
    pytest.param({"schema_version": 1, "records": [_record(run=0)]}, "'run'", id="run-zero"),
    pytest.param(
        {"schema_version": 1, "records": [_record(run="one")]},
        "'run'",
        id="run-not-an-integer",
    ),
    pytest.param(
        {"schema_version": 1, "records": [_record(), _record()]},
        "duplicate",
        id="duplicate-all-runs",
    ),
    pytest.param(
        {"schema_version": 1, "records": [_record(run=1), _record(run=1)]},
        "duplicate",
        id="duplicate-run-1",
    ),
]


@pytest.mark.parametrize(("payload", "match"), _INVALID_CASES)
def test_AST_21_load_calibration_refuses_invalid_records(
    tmp_path: Path, payload: dict[str, Any], match: str
) -> None:
    """One refusal per validation rule, each naming the offending field."""
    path = _write(tmp_path, payload)
    with pytest.raises(golden.GoldenError, match=match):
        golden.load_calibration(path, _validation_suite())


def test_AST_21_load_calibration_returns_the_validated_records(tmp_path: Path) -> None:
    """A valid file returns its records, all-runs and run-specific alike."""
    all_runs = _record(
        verdict="correct",
        calibration_version="c1",
        reviewed_at="2026-12-30T10:00:00+00:00",
        notes="Rubric points all met.",
    )
    run_specific = _record(item_id="F002", verdict="incorrect", calibration_version="r2", run=2)
    path = _write(tmp_path, {"schema_version": 1, "records": [all_runs, run_specific]})
    records = golden.load_calibration(path, _validation_suite())
    assert records == [all_runs, run_specific]
    assert golden.records_for_run(records, 2)["F002"] == run_specific
    # F002 has no all-runs record, so run 3 stays uncalibrated (fail-closed).
    assert "F002" not in golden.records_for_run(records, 3)
