#!/usr/bin/env python3
"""Run only the pytest chunks a change can affect (design §4.2).

Selection = mapped test dirs for each changed path, union the shared set
(identity, platform, top-level tests, every migration test module) and the
invariant set (cross-domain financial reconciliation tests), deduplicated.
Any changed backend path with no explicit mapping falls back to the FULL
suite (fail-safe); frontend/docs/Markdown-only changes run nothing.

Changed paths come from explicit arguments, otherwise from
``git diff --name-only <base>`` (default ``origin/main``, falling back to
``main``) plus untracked files, so committed and uncommitted work is
covered. The pytest invocation goes through ``run_backend_tests.sh`` so the
serial/parallel policy applies; this script's exit code is the runner's.

Usage:
  scripts/test_affected.py                       # changes vs origin/main
  scripts/test_affected.py --base main           # explicit base ref
  scripts/test_affected.py backend/app/...       # explicit paths
  scripts/test_affected.py --show-mapping        # print the mapping table
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parent
RUNNER = BACKEND_DIR / "scripts" / "run_backend_tests.sh"

# Special selectors.
FULL = "@full"  # fail-safe: run the whole suite
SHARED = "@shared"  # identity + platform + top-level + migration modules
INVARIANT = "@invariant"  # cross-domain financial reconciliation tests
TOPLEVEL = "@toplevel"  # top-level app/tests/test_*.py modules

SHARED_DIRS = ("identity", "platform")
INVARIANT_FILES = (
    "app/tests/reporting/test_gl_reports.py",
    "app/tests/reporting/test_aged_vat.py",
    "app/tests/finance/test_account_balances.py",
)
TOPLEVEL_GLOB = "test_*.py"
MIGRATION_GLOB = "*migration*"

# Mapping: changed path (relative to backend/ unless noted) -> test areas.
# The table in plans/warehouse2-erp-core/TEST-SUITE-SPEED-DESIGN.md §4.2
# documents the rationale; THIS table is the source of truth. Order matters:
# the first matching prefix wins, so specific paths precede their parents.
MAPPING: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("app/api/v1/routes/documents.py", ("documents",)),
    ("app/api/v1/routes/imports.py", ("platform",)),
    ("app/api/v1/routes/jobs.py", ("platform",)),
    ("app/api/v1/routes/health.py", (TOPLEVEL,)),
    ("app/domains/finance/creditcontrol/", ("creditcontrol",)),
    ("app/domains/finance/", ("finance", "creditcontrol")),
    ("app/domains/assistant/", ("assistant",)),
    ("app/domains/catalog/", ("catalog",)),
    ("app/domains/charges/", ("charges",)),
    ("app/domains/documents/", ("documents",)),
    ("app/domains/emailing/", ("emailing",)),
    ("app/domains/identity/", ("identity",)),
    ("app/domains/inventory/", ("stock", "lots", "counts")),
    ("app/domains/labels/", ("labels",)),
    ("app/domains/partners/", ("partners",)),
    ("app/domains/planning/", ("planning",)),
    ("app/domains/platform/", ("platform",)),
    ("app/domains/purchasing/", ("purchasing",)),
    ("app/domains/reporting/", ("reporting",)),
    ("app/domains/sales/", ("sales", "pricing", "creditcontrol")),
    ("app/domains/warehouse/", ("warehouse",)),
    ("app/worker.py", ("platform",)),
    ("app/core/", (FULL,)),
    ("app/models/", (FULL,)),
    ("app/api/", (FULL,)),
    ("app/main.py", (FULL,)),
    ("app/tests/conftest.py", (FULL,)),
    ("app/tests/masterdata_helpers.py", (FULL,)),
    ("alembic/", (SHARED, INVARIANT)),
    ("pyproject.toml", (FULL,)),
    ("alembic.ini", (FULL,)),
    ("scripts/", (FULL,)),
)

# Repo-relative mappings (paths not under backend/), checked before the strip.
REPO_MAPPING: tuple[tuple[str, tuple[str, ...]], ...] = ((".github/workflows/", (FULL,)),)

NONE_PREFIXES = ("frontend/", "docs/")


def _print_mapping() -> None:
    print("Affected-area mapping (changed path -> test areas; first match wins)")
    print("Paths are relative to backend/ unless shown otherwise.\n")
    for prefix, areas in (*MAPPING, *REPO_MAPPING):
        print(f"  {prefix:<42} -> {', '.join(areas)}")
    print(f"  {'app/tests/<dir>/**':<42} -> <dir>")
    print(f"  {'app/tests/test_*.py, app/tests/__init__.py':<42} -> {TOPLEVEL}")
    print(f"  {'frontend/**, docs/**, *.md':<42} -> none")
    print(f"  {'anything else':<42} -> {FULL} (fail-safe)")
    print("\nAlways added: shared (identity, platform, top-level, migration modules)")
    print(f"Always added: invariant ({', '.join(INVARIANT_FILES)})")


def _resolve_areas(path: str) -> tuple[str, ...]:
    """Map one changed repo-relative path to its test areas."""
    if path.endswith(".md") or path.startswith(NONE_PREFIXES):
        return ()
    for prefix, areas in REPO_MAPPING:
        if path == prefix.rstrip("/") or path.startswith(prefix):
            return areas
    if not path.startswith("backend/"):
        return (FULL,)  # unmapped non-backend path: fail-safe
    relative = path[len("backend/") :]
    for prefix, areas in MAPPING:
        if relative == prefix.rstrip("/") or relative.startswith(prefix):
            return areas
    if relative.startswith("app/tests/"):
        first = relative[len("app/tests/") :].split("/", 1)[0]
        if (BACKEND_DIR / "app" / "tests" / first).is_dir():
            return (first,)  # a domain test directory (or a file inside one)
        if first.startswith("test_") or first == "__init__.py":
            return (TOPLEVEL,)
        return (FULL,)  # unknown file at the tests root: fail-safe
    return (FULL,)  # unmapped backend path: fail-safe


def _git_output(*args: str) -> str:
    result = subprocess.run(
        ["git", *args], cwd=REPO_ROOT, capture_output=True, text=True, check=True
    )
    return result.stdout or ""


def _changed_paths(base: str | None) -> list[str]:
    if base is None:
        for candidate in ("origin/main", "main"):
            if (
                subprocess.run(
                    ["git", "rev-parse", "--verify", "--quiet", candidate],
                    cwd=REPO_ROOT,
                    capture_output=True,
                ).returncode
                == 0
            ):
                base = candidate
                break
        else:
            sys.exit("test_affected: no base ref found (origin/main or main)")
    # git diff <base> compares the base against the working tree, so staged,
    # unstaged and committed-but-unmerged work is covered; untracked files
    # are added separately because git diff does not know about them.
    diffed = _git_output("diff", "--name-only", base).splitlines()
    untracked = _git_output("ls-files", "--others", "--exclude-standard").splitlines()
    return sorted(set(diffed + untracked))


def _glob(pattern: str) -> list[str]:
    """Repo-relative ``.py`` file paths under backend/ matching a pathlib glob."""
    return sorted(
        str(path.relative_to(BACKEND_DIR))
        for path in BACKEND_DIR.glob(pattern)
        if path.is_file() and path.suffix == ".py" and "__pycache__" not in path.parts
    )


def _collect_pytest_args(areas: set[str]) -> list[str]:
    """Turn the selected areas into deduplicated pytest path arguments."""
    dir_areas = sorted(a for a in areas if not a.startswith("@"))
    dir_args = [f"app/tests/{name}" for name in dir_areas]
    file_args: list[str] = []
    if TOPLEVEL in areas:
        file_args += _glob(f"app/tests/{TOPLEVEL_GLOB}")
    if SHARED in areas:
        dir_args += [f"app/tests/{name}" for name in SHARED_DIRS]
        file_args += _glob(f"app/tests/**/{MIGRATION_GLOB}")
        # The shared set always includes the top-level modules (design §4.2),
        # not only when a changed path happens to map to TOPLEVEL.
        file_args += _glob(f"app/tests/{TOPLEVEL_GLOB}")
    if INVARIANT in areas:
        file_args += INVARIANT_FILES
    # Deduplicate; a selected directory already collects the files inside it.
    unique_dirs = sorted(set(dir_args))
    unique_files = sorted(
        {p for p in file_args if not any(p.startswith(d + "/") for d in unique_dirs)}
    )
    return unique_dirs + unique_files


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("paths", nargs="*", help="changed paths (default: git diff vs base)")
    parser.add_argument("--base", help="git ref to diff against (default: origin/main, else main)")
    parser.add_argument(
        "--show-mapping", action="store_true", help="print the mapping table and exit"
    )
    args = parser.parse_args(argv)

    if args.show_mapping:
        _print_mapping()
        return 0

    changed = args.paths if args.paths else _changed_paths(args.base)
    if not changed:
        print("test_affected: no changed paths — nothing to run.")
        return 0

    areas: set[str] = set()
    full = False
    print("test_affected: changed path -> area")
    for path in changed:
        resolved = _resolve_areas(path)
        if not resolved:
            print(f"  {path} -> none (docs/frontend)")
            continue
        if FULL in resolved:
            print(f"  {path} -> FULL (fail-safe: unmapped backend path)")
            full = True
            continue
        areas.update(resolved)
        print(f"  {path} -> {', '.join(resolved)}")

    if full:
        print("test_affected: FULL suite selected (fail-safe).")
        pytest_args: list[str] = []
    else:
        if not areas:
            print("test_affected: no backend tests affected — nothing to run.")
            return 0
        areas.update({SHARED, INVARIANT})
        pytest_args = _collect_pytest_args(areas)
        print(f"test_affected: selected areas: {', '.join(sorted(areas))}")
        print(f"test_affected: pytest paths: {' '.join(pytest_args)}")

    result = subprocess.run(["bash", str(RUNNER), *pytest_args], cwd=BACKEND_DIR)
    return result.returncode


if __name__ == "__main__":
    sys.exit(main())
