#!/usr/bin/env python3
"""Classify changed repository paths into CI areas (CI-SPEED-DESIGN.md §3).

On a pull request the workflow runs this script against the PR's changed
files and reads the ``backend=`` / ``frontend=`` lines from ``$GITHUB_OUTPUT``.
It decides *which* pipelines run; it never decides test selection inside a
pipeline (backend uses ``backend/scripts/test_affected.py`` for that).

Rules:
  * ``backend/**`` (non-Markdown)  -> backend only
  * ``frontend/**`` (non-Markdown) -> frontend only
  * ``docs/**``, ``plans/**``, any ``*.md`` -> neither (docs run nothing)
  * anything else (workflows, root config, unknown paths) -> both (fail open:
    a shared/unknown change must exercise every gate)

Usage:
  scripts/ci_changed_areas.py --base <git-ref>    # diff <ref>...HEAD
  scripts/ci_changed_areas.py --full              # both areas (main/nightly)
  scripts/ci_changed_areas.py backend/a.py frontend/b.ts   # explicit paths
  scripts/ci_changed_areas.py --stdin             # paths, one per line
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from collections.abc import Iterable
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]

DOC_PREFIXES = ("docs/", "plans/")


def classify(paths: Iterable[str]) -> dict[str, bool]:
    """Return ``{"backend": bool, "frontend": bool}`` for repo-relative paths."""
    backend = False
    frontend = False
    for raw in paths:
        path = raw.strip().replace("\\", "/")
        while path.startswith("./"):
            path = path[2:]
        if not path:
            continue
        if path.endswith(".md") or path.startswith(DOC_PREFIXES):
            continue
        if path.startswith("backend/"):
            backend = True
        elif path.startswith("frontend/"):
            frontend = True
        else:
            # Shared or unknown path (workflows, root config, scripts): fail
            # open so every gate runs.
            backend = True
            frontend = True
    return {"backend": backend, "frontend": frontend}


def changed_paths(base: str) -> list[str]:
    """Paths changed on this branch relative to ``base`` (three-dot diff)."""
    result = subprocess.run(
        ["git", "diff", "--name-only", f"{base}...HEAD"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    return [line for line in result.stdout.splitlines() if line.strip()]


def format_output(areas: dict[str, bool]) -> str:
    """GitHub Actions ``$GITHUB_OUTPUT`` lines, also readable in logs."""
    return "\n".join(f"{name}={'true' if value else 'false'}" for name, value in areas.items())


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--base", help="git ref to diff against (<ref>...HEAD)")
    source.add_argument("--full", action="store_true", help="mark both areas changed")
    source.add_argument("--stdin", action="store_true", help="read paths from stdin")
    parser.add_argument("paths", nargs="*", help="explicit changed paths")
    args = parser.parse_args(argv)

    if args.full:
        print(format_output({"backend": True, "frontend": True}))
        return 0
    if args.base:
        paths = changed_paths(args.base)
    elif args.stdin:
        paths = sys.stdin.read().splitlines()
    else:
        paths = args.paths

    print(format_output(classify(paths)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
