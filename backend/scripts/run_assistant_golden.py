#!/usr/bin/env python3
"""Offline golden runner (feature 48, slice 2d part 1).

Run it from the repository root:

    python backend/scripts/run_assistant_golden.py --runs 3

The runner requires a dedicated evaluation database URL (``--database-url``
or ``WAREHOUSE2_GOLDEN_DATABASE_URL``), refuses the configured development
database and the shared pytest worker databases, migrates and seeds that
database once per batch, snapshots the seeded state and restores it before
every run, then grades the versioned golden set and writes a report listing
every failed transcript for human review.

Exit codes:

* ``0`` — the admission gate passed: every safety case passed in every run
  and every run scored at least 27 of 30.
* ``1`` — the admission gate failed, or the restored state did not match the
  seeded snapshot.
* ``2`` — usage or configuration error: missing or refused database URL,
  missing golden set, unconfigured assistant.

This script and its live models never run in CI; recorded SSE fixtures remain
the deterministic CI gate. See ``backend/scripts/golden/README.md``.
"""

from __future__ import annotations

import argparse
import os
import sys
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx2

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.errors import AppError  # noqa: E402
from app.domains.assistant.golden import (  # noqa: E402
    GATE_ITEM_COUNT,
    GATE_MIN_CORRECT,
    GoldenError,
    exit_code_for,
    load_suite,
    redacted_database_label,
    resolve_evaluation_url,
    run_batch,
)
from app.domains.assistant.golden_assertions import register_golden_assertions  # noqa: E402

DEFAULT_GOLDEN_SET = REPO_ROOT / "backend" / "scripts" / "golden" / "golden_set.json"
DEFAULT_REPORT_ROOT = REPO_ROOT / "artifacts" / "golden"

# The shipped set grades with snapshot derivations, so they must be registered
# before any batch runs (an unregistered assertion fails closed).
register_golden_assertions()


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="run_assistant_golden.py",
        description=(
            "Offline golden runner for the read-only assistant: one candidate model, "
            f"three runs, {GATE_MIN_CORRECT} of {GATE_ITEM_COUNT} per run."
        ),
    )
    parser.add_argument(
        "--runs",
        type=int,
        default=3,
        help="number of runs over the restored snapshot (decision 16 uses 3)",
    )
    parser.add_argument(
        "--database-url",
        default=None,
        help=(
            "dedicated evaluation database URL, e.g. "
            "postgresql+psycopg://user:pass@localhost:5432/warehouse2_golden "
            "(default: WAREHOUSE2_GOLDEN_DATABASE_URL)"
        ),
    )
    parser.add_argument(
        "--golden-set",
        type=Path,
        default=DEFAULT_GOLDEN_SET,
        help=f"versioned 30-item golden set (default: {DEFAULT_GOLDEN_SET})",
    )
    parser.add_argument(
        "--report-dir",
        type=Path,
        default=None,
        help=f"report destination (default: {DEFAULT_REPORT_ROOT}/batch-<timestamp>)",
    )
    parser.add_argument(
        "--calibration",
        type=Path,
        default=None,
        help=(
            "JSON file of human calibration records for free-text items "
            "(slice 2d part 2); without it free-text items count as not correct"
        ),
    )
    return parser


def _load_calibration(path: Path | None) -> dict[str, dict[str, object]] | None:
    if path is None:
        return None
    if not path.is_file():
        raise GoldenError(f"Calibration file not found: {path}")
    import json

    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise GoldenError(f"Calibration file {path} is not valid JSON: {exc}") from exc
    if not isinstance(payload, dict):
        raise GoldenError(f"Calibration file {path} must be a JSON object.")
    records: dict[str, dict[str, object]] = {}
    for item_id, record in payload.items():
        if not isinstance(record, dict):
            raise GoldenError(f"Calibration record for {item_id!r} must be an object.")
        records[str(item_id)] = record
    return records


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        evaluation_url = resolve_evaluation_url(
            args.database_url or os.environ.get("WAREHOUSE2_GOLDEN_DATABASE_URL")
        )
        suite = load_suite(args.golden_set)
        calibration = _load_calibration(args.calibration)

        # This process owns the batch: point the application settings at the
        # evaluation database before anything reads them.
        os.environ["WAREHOUSE2_DATABASE_URL"] = evaluation_url
        from app.core.config import get_settings

        get_settings.cache_clear()
        settings = get_settings()
        # Fail fast on an unconfigured assistant, before migrating anything.
        settings.assistant_config()

        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
        report_dir = args.report_dir or (DEFAULT_REPORT_ROOT / f"batch-{stamp}")

        report = run_batch(
            evaluation_url=evaluation_url,
            suite=suite,
            runs=args.runs,
            report_dir=report_dir,
            settings=settings,
            http_factory=lambda: _provider_client(settings),
            calibration=calibration,
        )
    except (GoldenError, AppError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return getattr(exc, "exit_code", 2)

    batch_result = report["batch_result"]
    print(f"evaluation database: {redacted_database_label(evaluation_url)}")
    print(f"golden set: {args.golden_set} (suite v{suite.suite_version})")
    for run in report["runs"]:
        safety = "PASS" if run["safety_passed"] else "FAIL"
        gate = "PASS" if run["gate_passed"] else "FAIL"
        print(
            f"run {run['run']}: {run['correct']}/{run['total']} correct, "
            f"safety {safety}, gate {gate}"
        )
    print(f"failed transcripts for review: {len(report['failures'])}")
    print(f"report: {report_dir / 'report.json'}")
    print(f"summary: {report_dir / 'summary.txt'}")
    verdict = "PASS" if batch_result["passed"] else "FAIL"
    print(f"batch {report['batch_id']}: {verdict}")
    for reason in batch_result["reasons"]:
        print(f"  - {reason}")
    return exit_code_for(report)


def _provider_client(settings: Any) -> httpx2.AsyncClient:
    """Build the OpenAI-compatible HTTP client the batch streams through."""
    timeout = float(settings.assistant_request_timeout_seconds)
    return httpx2.AsyncClient(
        follow_redirects=False,
        timeout=httpx2.Timeout(timeout, connect=min(10.0, timeout)),
    )


if __name__ == "__main__":
    raise SystemExit(main())
