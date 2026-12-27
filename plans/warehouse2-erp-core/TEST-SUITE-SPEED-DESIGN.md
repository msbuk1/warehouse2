# Test suite speed and selection — design

Status: approved by Matt 2026-12-25; implemented in this PR (evidence
in the PR body). Branch: `chore/test-suite-speed`. Task brief: agreed
with Matt 2026-12-25 (`~/warehouse2-task-test-suite.md`). Related:
`PRE-V2-TEST-PLAN.md` §4 (suite health, exit criterion "backend suite
< 8 min").

## 1. Problem

- Backend pytest takes ~19 minutes serial. The CI backend job timeout is
  20 minutes; the last run was cancelled at 81 %, so CI proves nothing
  past that point.
- Local full runs retest domains a change cannot affect (a currency
  change retesting catalog/partners/charges is waste).
- There is no selection tooling and no parallelisation today: one shared
  test database (`warehouse2_test`), so two concurrent pytest runs corrupt
  each other's fixtures (observed 2026-12-25: simultaneous runs produced
  mass `UniqueViolation` errors on seeded permission rows).

## 2. Goals and non-goals

Goals:

1. pytest-xdist parallelisation with per-worker test databases
   (`warehouse2_test_gw0..n`), fixture isolation verified. Full backend
   suite under 8 minutes locally and in CI. No test weakening, no skips
   bought with speed; flaky-under-parallel tests fixed or marked serial
   with a reason.
2. Documented affected-area mapping (domain → test dirs) plus a
   `test-affected` runner that takes changed paths from git and runs only
   the mapped tests plus shared and invariant tests.
3. CONTRIBUTING policy: affected areas locally, full suite = CI gate.
4. CI keeps the full suite; the backend job timeout is raised only if
   xdist cannot get under 20 minutes — report first, Matt decides.

Non-goals: coverage targets, new invariant tests (separate test-plan
work), frontend test changes beyond CI timeout evidence.

## 3. Current state (measured facts)

- 1,237 tests in 96 files under `app/tests/`; collection alone takes
  ~7 s.
- Root `app/tests/conftest.py` derives the test URL
  (`warehouse2_test` from the `.env` development URL, or the explicit
  `WAREHOUSE2_TEST_DATABASE_URL`), refuses development-database use, and
  sets a dummy URL for DB-free API tests.
- `platform_engine` (session-scoped) runs `alembic downgrade base` +
  `upgrade head` on the one test database at the start of every run, then
  domain fixtures `TRUNCATE` shared tables per test. This is safe only
  while exactly one pytest process runs at a time.
- No pytest-xdist installed, no serial marker, no Makefile, no test
  scripts. CI runs `python -m pytest` against a single Postgres 17
  service; the alembic round-trip is a separate step.
- Parallel-hazard scan of the suite: no advisory locks, no
  `pg_stat_activity`/backend-killing tests, no subprocesses or fixed
  ports, no database/role creation in tests. Attachments use `tmp_path`
  except the default `attachment_root` (`data/attachments`, CWD-relative)
  — one contingency in §7. Password seeding uses scrypt (CPU cost per
  seed), which parallel workers spread across cores.

## 4. Design

### 4.1 Parallelisation (pytest-xdist)

**Dependency.** Add `pytest-xdist>=3.6,<4` to the `dev` extra of
`backend/pyproject.toml`.

**Per-worker databases.** Worker identity comes from the
`PYTEST_XDIST_WORKER` environment variable, which xdist sets in each
worker process (absent on the controller and in plain pytest runs):

- If `PYTEST_XDIST_WORKER` is set, append `_<worker>` to the database
  name: `warehouse2_test` → `warehouse2_test_gw0 .. gw3`. The suffix is
  applied to `_test_url` itself (the module variable every fixture reads)
  *and* written back to `WAREHOUSE2_TEST_DATABASE_URL`, immediately after
  the URL is determined and **before** the development/test equality
  guard — so `test_database_url` (used by the ten `test_migration_*`
  and theme-migration tests that run Alembic without `platform_engine`)
  and every engine/override in that process target the worker's own
  database. Plain pytest and the dummy-URL (DB-free) case are never
  suffixed: `warehouse2_test` stays `warehouse2_test`.
- Controller-inherited environment defence: the controller may import
  the root conftest before spawning workers and leaves
  `WAREHOUSE2_DATABASE_URL` pointing at the dummy URL; a worker that
  inherits it must treat a development URL equal to the dummy as "no
  development URL" instead of tripping the equality guard. With the
  suffix applied before the guard, both orders (controller imports
  conftest first, or workers collect from a clean environment) resolve
  to the same worker URL.
- Guard relaxation (generic, not hard-coded to one database name):
  accept names matching `.+_test` (as today) or `.+_test_gw<NN>`, and
  say so in the error message.
- `_ensure_database_exists(url)` runs from **both** session fixtures
  that hand out the URL — `platform_engine` and `test_database_url` —
  because a worker's first database touch may be a migration test that
  never requests `platform_engine`. It connects to the maintenance
  database (`postgres`, falling back to `template1`) with the same
  host/port/credentials on an **AUTOCOMMIT** connection (psycopg opens
  implicit transactions; `CREATE DATABASE` cannot run inside one), and
  creates the database when `pg_database` does not contain the name. On
  insufficient privilege, fail with the exact one-time SQL an
  administrator can run (risk §7). Idempotent: two workers create two
  different names, never the same one.
- The controller process never executes tests, so it never needs a
  worker database.

**Runner script.** `backend/scripts/run_backend_tests.sh` — the single
documented full-suite command:

1. pass 1: `python -m pytest -m serial` (no xdist, base database);
2. pass 2: `python -m pytest -m "not serial" -n auto` (worker databases).

Pytest exit code 5 ("no tests selected") on pass 1 is treated as
success (nothing marked serial yet); any other failure propagates.
CI and the local full-suite command both call this script. The script
prints `nproc` and the worker count it chose, so CI evidence records the
actual runner size. Plain `pytest` remains valid: serial, whole suite,
base database — the debugging fallback.

**Serial marker.** Register `serial` in `[tool.pytest.ini_options]
markers` (`--strict-markers` is on), used as
`@pytest.mark.serial(reason="…")` so every marking carries its written
reason in the source. Triage procedure for slice 2:
run the parallel suite three times consecutively; a test that fails only
under parallel is either fixed at root cause or marked serial with a
written reason. Every serial-marked test and its
reason goes in the PR evidence. No skips to buy speed.

**Worker count and distribution.** `-n auto` (4 on the dev box),
overridable by passing `-n` through the runner script. The actual CI
runner size is recorded as evidence (`nproc` printed by the script): a
public-repo `ubuntu-latest` runner is 4 vCPU, a private one typically
2 — with 2 workers the 19-minute serial suite projects to ~9.5
minutes: under the 20-minute timeout but over the 8-minute target, in
which case the numbers are reported before any timeout change (Matt
decides). xdist's default `load` distribution balances function-level;
revisit only if measurements show skew.

**Isolation verification (evidence, PR).** `\l` shows
`warehouse2_test_gw0..3`, each migrated from empty by its own worker;
three consecutive green full parallel runs; timings per run.

**Known limitation (documented in CONTRIBUTING).** Two simultaneous
*plain* pytest runs still share `warehouse2_test`. Per-run unique
database names are out of scope; the policy is "one full run at a time
locally".

**Schema-migration lock (implementation addendum, 2026-12-26).** The
first evidence runs exposed a parallel hazard the design's scan missed:
on the *second* consecutive local full run, all four workers open their
worker databases with a full-schema `downgrade base` + `upgrade head`
cycle, and four concurrent cycles exhaust PostgreSQL's cluster-wide
lock table — `psycopg.errors.OutOfMemory: out of shared memory`
(`HINT: You might need to increase "max_locks_per_transaction"`) while
dropping indexes; 1,115 of 1,237 tests errored at fixture setup. The
first run survived only because two of its four databases were
still empty (upgrade-only). CI never shows this: every runner gets a
fresh server where the worker databases are created empty once. Fix
(root cause, no skips): `alembic/env.py` takes a PostgreSQL advisory
lock (`0x57324D47`, "W2MG") on a dedicated connection to the
maintenance database around every online migration cycle. Every alembic
entry point — `platform_engine`, the migration tests and the CLI —
runs through `env.py`, so exactly one schema cycle runs cluster-wide at
a time; others wait instead of multiplying lock demand. Advisory locks
are scoped to the database holding them, so the lock never interacts
with application advisory locks in the target database, and a killed
process releases it with its session. Cost: worker migrations
serialise at session start (impact visible in the PR's run timings).

### 4.2 Affected-area selection

**Runner.** `backend/scripts/test_affected.py` (Python, stdlib only,
invokes pytest through the runner script so serial/parallel policy
applies):

- Inputs: explicit paths as arguments, otherwise `--base <ref>`
  (default `origin/main`, falling back to `main`) via
  `git diff --name-only <base>` — covers committed and uncommitted
  changes against the base. `--show-mapping` prints the table and exits.
- Selection = mapped dirs ∪ shared ∪ invariant, deduplicated. The script
  prints its trace (changed path → area → selected test dirs) before
  running, and its exit code is pytest's.
- Fail-safe rule: any changed backend path with no explicit mapping →
  full suite, shown as `FULL` in the trace. Frontend/docs-only changes →
  nothing to run, exit 0.

**Shared (always run):** `app/tests/identity`, `app/tests/platform`
(includes the worker tests), top-level `app/tests/test_*.py`, and every
migration test module wherever it lives — `app/tests/**/*migration*`
(e.g. `catalog/test_migration_0014.py`, `identity/test_theme_migration.py`;
the brief places migrations in the shared set and these tests are
scattered across the domain dirs rather than living in one folder).

**Invariant (always run):** the cross-domain financial reconciliation
tests — trial balance ties and control-account agreement:
`app/tests/reporting/test_gl_reports.py`,
`app/tests/reporting/test_aged_vat.py`, and the account-balance
invariants in `app/tests/finance/test_account_balances.py` (final list
confirmed by test name at implementation; new invariant tests stay out
of scope).

**Mapping (draft — from import analysis of every test dir; the script's
table is the source of truth):**

| Changed path (under `backend/`) | Test dirs |
| --- | --- |
| `app/domains/catalog/` | `catalog` |
| `app/domains/charges/` | `charges` |
| `app/domains/documents/` | `documents` |
| `app/domains/finance/creditcontrol/` | `creditcontrol` |
| `app/domains/finance/` (rest) | `finance`, `creditcontrol` |
| `app/domains/identity/` | `identity` (shared anyway) |
| `app/domains/inventory/` | `stock`, `lots`, `counts` |
| `app/domains/partners/` | `partners` |
| `app/domains/planning/` | `planning` |
| `app/domains/platform/` | `platform` (shared anyway) |
| `app/domains/purchasing/` | `purchasing` |
| `app/domains/reporting/` | `reporting` |
| `app/domains/sales/` | `sales`, `pricing`, `creditcontrol` |
| `app/domains/warehouse/` | `warehouse` |
| `app/worker.py` | `platform` |
| `app/api/v1/routes/documents.py` | `documents` |
| `app/api/v1/routes/imports.py`, `jobs.py` | `platform` |
| `app/api/v1/routes/health.py` | top-level `test_*.py` |
| `app/tests/<dir>/**` | `<dir>` |
| `alembic/**` | shared + invariant (now including every migration test module). A migration rebuilds the whole schema from empty in each DB-backed test run, so the migration tests and shared areas exercise it; cross-domain schema breakage that only another domain's tests would catch is the CI full suite's job — the brief's motivating example (a currency change must not re-run catalog/partners/charges locally) requires exactly this, with CI as the gate |
| `app/core/**`, `app/models/**`, `app/api/**` (rest), `app/main.py`, root `conftest.py`, `masterdata_helpers.py`, `pyproject.toml`, `alembic.ini`, `scripts/**`, `.github/workflows/**` | FULL suite (fail-safe) |
| `frontend/**`, `docs/**`, `*.md` | none |

Rationale notes: `creditcontrol` tests read sales invoices and payments,
so sales/finance changes pull them in; inventory sub-domains share
conftest helpers, so any inventory change runs all three stock-adjacent
dirs; alembic changes are covered everywhere by construction (every
DB-backed test migrates from empty), with CI as the full gate.

### 4.3 CONTRIBUTING policy

New short "Testing" section (linking, not duplicating, the mapping):

- Before pushing: `python scripts/test_affected.py` (or with explicit
  paths) — affected areas plus shared and invariant tests.
- Full suite is the CI gate; local full runs via
  `scripts/run_backend_tests.sh` when you want them, one at a time.
- How parallel works (worker databases), the `serial` marker rule
  (never without a written reason), and that plain concurrent runs share
  `warehouse2_test` and must not be run side by side.

`PRE-V2-TEST-PLAN.md` §4 gets a one-line link to this design instead of
restating it (no duplicated detail).

### 4.4 CI

- The pytest step calls `scripts/run_backend_tests.sh` — full suite,
  now parallel; worker databases `warehouse2_test_gw0..3` are created
  on the Postgres service automatically (service user is superuser).
- Pull-request vs main/nightly selection, frontend sharding and the summary
  jobs are specified in `CI-SPEED-DESIGN.md`; on PRs this job now runs
  `scripts/test_affected.py --base <pr base>` instead of the full suite.
- Alembic round-trip step unchanged (`warehouse2_test`).
- `timeout-minutes: 20` stays for this PR. Expected wall clock ~5–7
  minutes; if the measured CI run cannot get under 20 minutes, stop and
  report — Matt decides on raising it. Lowering the timeout (e.g. to 10)
  is a follow-up decision once proven.

## 5. Evidence plan (PR)

- **Before:** local serial full-suite timing (baseline run on this box);
  CI: backend job cancelled at 81 % of the 20-minute timeout,
  2026-12-25.
- **After:** runner-script wall clock locally (three runs: min/median),
  worker count, database listing (`warehouse2_test_gw0..3`), three
  consecutive green parallel runs, CI timing from this PR's own run.
- Serial-marked tests table (test, reason) or "none marked".
- Gates: ruff, ruff format, mypy, `test-affected` run against this
  PR's own diff, alembic migration from an empty database.
- PR follows the template: agent disclosure (tool + model, skills
  loaded — `pytest-coverage` and `fastapi` per AGENTS.md, plus
  `postgresql-table-design` / `sqlalchemy-alembic-expert` for the
  conftest and Alembic-adjacent work), tests run, checklist.

## 6. Slices (commits in one PR)

The brief mandates one design-first PR on `chore/test-suite-speed`
(32A precedent); that overrides CONTRIBUTING's ~500-line preference
("where possible"), so commits stay individually reviewable in order:

1. Design doc (this commit) — reviewed before implementation starts.
2. pytest-xdist + per-worker databases + runner script + serial marker
   — with timing/isolation evidence; any flaky-under-parallel fixes or
   serial markings live here.
3. `test_affected.py` + mapping (script table as source of truth).
4. CONTRIBUTING testing policy + `chore/` branch prefix allowed in the
   branch list + AGENTS.md TESTING section updated (it still mandates
   "one area at a time, sequentially — the test database is shared",
   which this design makes obsolete) + CI wiring + PRE-V2-TEST-PLAN
   link.

## 7. Risks and unknowns

- **Local role privileges:** creating `warehouse2_test_gwN` needs
  `CREATEDB` (or superuser). If the development role lacks it, the
  script fails with the exact one-time SQL to run; probe before slice 2.
- **Conftest environment ordering:** the worker-suffix rules in §4.1
  (suffix before the guard, dummy URL never suffixed, inherited dummy
  treated as "no dev URL") are designed for both xdist spawn orders;
  slice 2 verifies each rule with a smoke run before the full parallel
  run.
- **Flaky-under-parallel tests:** unknown until the first parallel runs;
  the triage loop (fix or mark serial with reason) is budgeted in
  slice 2. No test weakening.
- **Postgres contention:** four workers plus the app against one
  Postgres instance (CI service shares runner CPU). If scaling falls
  short of the 8-minute target, report measured numbers before changing
  worker counts or raising the timeout.
- **Migration cost per worker:** each worker re-runs the full alembic
  cycle on its own database (parallel, ~4× CPU). If this dominates wall
  clock, contingency is template-based database creation
  (`CREATE DATABASE … TEMPLATE warehouse2_test`) — noting a template
  cannot be copied while any connection is open to it; only if measured.
- **Shared attachment root:** a test relying on the default
  `data/attachments` under CWD would race across workers; contingency is
  a per-worker root via environment. Detected only if a parallel run
  fails on it.
- **Concurrent local runs:** plain pytest runs still collide on
  `warehouse2_test` (documented policy; per-run unique names out of
  scope). Observed 2026-12-25: two simultaneous runs on the shared
  database produced mass `UniqueViolation` fixture errors.

## 8. Out of scope

Coverage targets; new invariant tests (PRE-V2-TEST-PLAN §1, separate
work); frontend test changes beyond CI timeout evidence; raising the CI
timeout (report first, Matt decides).
