"""Unit tests for scripts/ci_changed_areas.py (CI-SPEED-DESIGN.md §3)."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[3]
_SCRIPT = _REPO_ROOT / "scripts" / "ci_changed_areas.py"

_spec = importlib.util.spec_from_file_location("ci_changed_areas", _SCRIPT)
assert _spec is not None and _spec.loader is not None
ci_changed_areas = importlib.util.module_from_spec(_spec)
sys.modules["ci_changed_areas"] = ci_changed_areas
_spec.loader.exec_module(ci_changed_areas)

classify = ci_changed_areas.classify


def test_backend_only_change_selects_backend_only() -> None:
    assert classify(["backend/app/domains/catalog/models.py"]) == {
        "backend": True,
        "frontend": False,
    }


def test_frontend_only_change_selects_frontend_only() -> None:
    assert classify(["frontend/src/features/banking/bank-account-list-page.tsx"]) == {
        "backend": False,
        "frontend": True,
    }


def test_docs_markdown_and_plans_run_nothing() -> None:
    assert classify(
        [
            "docs/adr/0050-modern-look-themes-and-spacing.md",
            "plans/warehouse2-erp-core/REQUIREMENTS.md",
            "README.md",
        ]
    ) == {"backend": False, "frontend": False}


def test_markdown_inside_frontend_or_backend_runs_nothing() -> None:
    assert classify(["backend/README.md", "frontend/README.md"]) == {
        "backend": False,
        "frontend": False,
    }


def test_workflow_change_fails_open_to_both() -> None:
    assert classify([".github/workflows/ci.yml"]) == {"backend": True, "frontend": True}


def test_unknown_root_path_fails_open_to_both() -> None:
    assert classify(["skills-lock.json"]) == {"backend": True, "frontend": True}


def test_mixed_backend_and_frontend_selects_both() -> None:
    assert classify(["backend/app/main.py", "frontend/src/app/router.tsx"]) == {
        "backend": True,
        "frontend": True,
    }


def test_non_code_change_alongside_backend_does_not_turn_on_frontend() -> None:
    assert classify(["backend/app/main.py", "plans/warehouse2-erp-core/REQUIREMENTS.md"]) == {
        "backend": True,
        "frontend": False,
    }


def test_empty_change_list_selects_nothing() -> None:
    assert classify([]) == {"backend": False, "frontend": False}


def test_cli_full_prints_github_output_lines(capsys: pytest.CaptureFixture[str]) -> None:
    assert ci_changed_areas.main(["--full"]) == 0
    assert capsys.readouterr().out.splitlines() == ["backend=true", "frontend=true"]


def test_cli_explicit_paths_prints_github_output_lines(capsys: pytest.CaptureFixture[str]) -> None:
    assert ci_changed_areas.main(["--", "docs/x.md"]) == 0
    assert capsys.readouterr().out.splitlines() == ["backend=false", "frontend=false"]
