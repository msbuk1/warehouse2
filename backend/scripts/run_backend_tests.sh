#!/usr/bin/env bash
# Full backend test suite: serial pass first, then the parallel pass.
#
# Pass 1 runs the tests marked @pytest.mark.serial(reason="...") alone on the
# base database (warehouse2_test). Exit code 5 ("no tests selected") is
# success there — nothing is marked serial yet. Pass 2 runs everything else
# with pytest-xdist; each worker migrates and uses its own database
# (warehouse2_test_gw0..N). This is the single documented full-suite command
# for local runs and CI; plain `pytest` stays valid as the serial debugging
# fallback. Run one full suite at a time locally.
#
# Usage: scripts/run_backend_tests.sh [-n WORKERS] [extra pytest args...]
#   -n WORKERS   worker count for the parallel pass (default: auto = nproc)
#   PYTHON=...   interpreter to use (default: .venv/bin/python if present,
#                else python from PATH — CI uses PATH)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

WORKERS="auto"
if [[ "${1:-}" == "-n" ]]; then
  WORKERS="${2:?run_backend_tests.sh -n requires a worker count}"
  shift 2
fi

if [[ -n "${PYTHON:-}" ]]; then
  PY="$PYTHON"
elif [[ -x .venv/bin/python ]]; then
  PY=".venv/bin/python"
else
  PY="python"
fi

echo "run_backend_tests: nproc=$(nproc) workers=-n ${WORKERS} python=${PY}"

set +e
"$PY" -m pytest -m serial "$@"
serial_rc=$?
set -e
if [[ $serial_rc -ne 0 && $serial_rc -ne 5 ]]; then
  echo "run_backend_tests: serial pass failed (exit ${serial_rc})" >&2
  exit "$serial_rc"
fi

exec "$PY" -m pytest -m "not serial" -n "$WORKERS" "$@"
