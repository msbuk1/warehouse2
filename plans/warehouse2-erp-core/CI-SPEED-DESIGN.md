# CI speed — PR selection, frontend sharding, viewport trim

Status: proposed for Wizbit review, 2026-12-27. Branch: `chore/ci-speed`.
Task: Matt's priority change (via Wizbit, 2026-12-27): CI wall-clock is the
most important job. Builds on `TEST-SUITE-SPEED-DESIGN.md` (backend xdist and
the affected-area selector are already on `main`); this slice fixes what that
one left: the CI workflow still runs both full jobs on every pull request, and
the frontend e2e job is the long pole.

Related: `CONTRIBUTING.md` (Testing), `PRE-V2-TEST-PLAN.md` §4.

## 1. Measured baseline (before)

From the Actions API, 2026-12-26/27:

| Run | Event | Backend job | Frontend job | Frontend e2e step |
| --- | --- | --- | --- | --- |
| 52025749675 (PR #21, feature/39) | pull_request | 11m42s | 19m50s | 18m00s |
| 52067668109 (main, 2aefe68) | push | 12m52s | 17m20s | 15m31s |

- 1,237 backend tests; 34 Playwright specs, ~474 test cases per project ×
  3 viewport projects = ~1,422 browser runs, serially on one runner.
- `pull_request` and `push` share one `paths-ignore` filter (`docs/**`,
  `**/*.md`), so a docs-only PR runs nothing at all — and a required check on
  such a PR stays pending unless branch protection has a summary gate (today
  the workflow is simply skipped; no summary check exists).
- Recent main runs have been **cancelled at the 20-minute job timeout**
  (e.g. 52024598309, 52021682348, 52017819412) — CI proves nothing past 81 %.
- setup-python (pip) and setup-node (npm) caches are already configured;
  Playwright's Chromium download is not cached.
- Branch protection on `main` requires two contexts: `backend` and `frontend`.

## 2. Goals

On a pull request:

1. Backend-only change → affected backend tests only; no frontend job.
2. Frontend-only change → frontend checks + Playwright e2e only; no backend
   job.
3. Docs-only change → neither; both required checks still report (green).
4. Frontend e2e: one viewport project (desktop-1440x900) sharded across four
   parallel jobs so wall clock drops; all three viewports still run on `main`
   and nightly.
5. On merge to `main` (non-doc push) and nightly: full backend suite, full
   frontend checks, all three viewport projects, sharded.
6. Required checks keep working: job names `backend` and `frontend` stay the
   required contexts, implemented as **summary jobs** that always run.

Non-goals / out of scope: changing backend xdist or the affected-area map
(already done), coverage targets, new tests, frontend spec-to-source fine
mapping (see §4.2), frontend test changes beyond viewport/shard wiring,
lowering timeouts, fork PR handling beyond the same-repo default.

## 3. Change classification

A `changes` job runs first on every PR, checks out the PR merge commit with
full history, and classifies the PR's file list with a small stdlib script,
`scripts/ci_changed_areas.py` (unit-tested from
`backend/app/tests/test_ci_changed_areas.py`):

| Changed paths | backend | frontend |
| --- | --- | --- |
| `backend/**` (non-`.md`) | true | false |
| `frontend/**` (non-`.md`) | false | true |
| `docs/**`, `plans/**`, `**/*.md` | false | false |
| anything else (`.github/**`, root configs, scripts, unknown) | true | true |

Shared/unknown paths fail **open** (both jobs run): a workflow or root-file
change must exercise every gate. The `changes` job takes seconds; it is the
only job that checks out full history.

For `push` to `main`, `schedule` (02:00 UTC nightly) and `workflow_dispatch`,
the workflow sets both flags true unconditionally — full runs. `push` keeps a
`paths-ignore` for `docs/**`, `plans/**`, `**/*.md` so a docs-only merge does
not start a full suite (docs run nothing).

## 4. Pull-request jobs

### 4.1 Backend — affected tests only

`backend-tests` runs when backend is true. Lint, format check, mypy and the
Alembic round-trip run as today (fast, always wanted when backend changed).
The pytest step calls the existing selector instead of the full runner:

    cd backend
    python scripts/test_affected.py --base "${PR_BASE_SHA}"

The script maps changed paths to affected domains, always adds the shared
set (identity, platform, top-level tests, migration modules) and the
invariant set, and falls back to the full suite for any unmapped backend
path (including `.github/workflows/**`, so this PR's own CI run exercises
the full backend). On `main`/nightly the step calls
`bash scripts/run_backend_tests.sh` unchanged.

### 4.2 Frontend — one viewport, four shards

Two jobs run when frontend is true, in parallel:

- `frontend-checks`: `npm ci`, lint, typecheck, production build (as today).
- `frontend-e2e`: matrix `shard: [1, 2, 3, 4]`, `fail-fast: false`, each job
  runs `npx playwright test --shard=<i>/4` on the PR's **one** viewport
  project: `--project=desktop-1440x900`. `main`, nightly and dispatch run the
  command without `--project` (all three projects), still sharded.

Why all specs on one viewport rather than a source→spec mapping: frontend
features share `components/ui`, `lib/api`, `routes` and cross-feature
query/format helpers; a path-based spec mapping either over-selects almost
everything or silently misses a consequence. The suite is already mocked and
viewports are the axis the brief names, so viewport trim + sharding is the
correct lever. No test is skipped and no spec is dropped: PRs run every spec
once, main/nightly run every spec three times (all projects). The known
conditional skips inside specs (desktop-only layout assertions) are unchanged
and behave exactly as they do today on the desktop project.

Sharding is per test (`playwright test --shard`), not per spec file, so one
spec being slow does not unbalance a shard. Each shard starts its own Vite dev
server (`playwright.config.ts` `webServer`), as the single job does today.
The webServer `reuseExistingServer` stays false in CI, so shards do not share
state.

### 4.3 Caching

- Keep setup-python `cache: pip` and setup-node `cache: npm` (already
  present, keyed on `backend/pyproject.toml` and
  `frontend/package-lock.json`).
- Add `actions/cache@v4` for `~/.cache/ms-playwright`, keyed on
  `${{ runner.os }}-playwright-${{ hashFiles('frontend/package-lock.json') }}`
  with `restore-keys: ${{ runner.os }}-playwright-`. `playwright install
  --with-deps chromium` still runs (OS libraries are per-runner); the cache
  removes the browser download on hits. Key tracks the pinned Playwright
  version through the lock file.

## 5. Full runs (main, nightly, dispatch)

`push` (non-docs), `schedule` and `workflow_dispatch` set backend + frontend
true, so:

- `backend-tests` runs `bash scripts/run_backend_tests.sh` (serial pass +
  xdist, per-worker DBs, as today).
- `frontend-checks` runs as today; `frontend-e2e` runs all three projects,
  sharded four ways: wall clock ≈ one third of today's e2e step per shard.
- Cron: `schedule: - cron: "0 3 * * *"` (UTC). Nightly is the safety net for
  anything a PR path filter could have missed; all three viewports and the
  full backend run there regardless of recent changes.

## 6. Branch protection and the summary jobs

`main` requires the status-check contexts `backend` and `frontend`. Path
filters can skip a job, and a skipped workflow does not create the required
check — merges then block forever. Two summary jobs are added, **with the
exact job names the protection requires**:

```yaml
backend:
  name: backend
  needs: [changes, backend-tests]
  if: always()
  runs-on: ubuntu-latest
  steps: [check results; exit 1 on failure/cancelled, or if backend was
          selected but tests did not succeed]
frontend:
  name: frontend
  needs: [changes, frontend-checks, frontend-e2e]
  if: always()
  steps: [check results; exit 1 on failure/cancelled, or if frontend was
          selected but checks/e2e did not succeed]
```

Rules for a summary job:

- `changes` failed/cancelled → summary fails (nothing is silently green).
- Area selected (`true`) but its upstream job was skipped or failed → summary
  fails (a broken condition cannot hide a gap).
- Area not selected (`false`) → upstream jobs are expected to be skipped;
  summary passes. This is what lets a docs-only PR report green checks with
  no tests run, and a backend-only PR pass the `frontend` check with no
  frontend job.
- No branch-protection setting changes are needed: contexts stay `backend`
  and `frontend`; the old monolithic job names move to the summaries. This
  PR will verify the check names on its own run before asking for review.

## 7. Slices (commits in this PR)

1. `scripts/ci_changed_areas.py` + its unit test (classification rules).
2. `.github/workflows/ci.yml`: changes job, area conditionals, summary jobs,
   backend affected-vs-full selection, nightly + dispatch.
3. Frontend e2e sharding (`--shard=i/4`) and PR viewport trim
   (`--project=desktop-1440x900`), Playwright browser cache.
4. Docs: this design, `CONTRIBUTING.md` testing policy, pointer from
   `TEST-SUITE-SPEED-DESIGN.md`.
5. Evidence in the PR body from real runs (see §8).

## 8. Evidence plan

Before numbers are the two runs in §1 (and a cancelled 20-minute run). After:
the same three shapes on the new workflow:

- **Backend-only PR**: a small probe PR branched from this branch with only a
  backend change (e.g. one comment line under `backend/app/`); expected:
  `backend-tests` affected only (minutes), `frontend` summary green with the
  frontend jobs skipped.
- **Frontend PR**: a probe PR with only a frontend change; expected:
  `frontend-checks` + four one-viewport e2e shards, `backend` summary green
  with backend skipped.
- **Full run**: `workflow_dispatch` on this branch before merge and the
  first push on `main` after merge; expected: full backend + all-viewport
  sharded e2e, wall clock well under the 20-minute timeout.

Probe PRs are marked "timing probe — do not merge" and closed once the
numbers are captured; their runs and timestamps go in the PR body.

## 9. Risks and answers

- **GitHub uses the PR's workflow file for pull_request**: same-repo PRs
  evaluate the workflow from the PR merge commit, so this PR's own run
  exercises the new layout; a probe PR branched from it does too.
- **Sharding empties**: all 34 specs run on every shard job selection, so no
  shard is empty. If a future path filter narrows specs, revisit shard count.
- **Required checks**: verify on the PR that the reported check names are
  exactly `backend` and `frontend` (summary jobs), and that both appear on a
  docs-only probe. If GitHub appends a suffix, fix the job names before
  merge — do not change branch protection silently.
- **Nightly failures**: a red nightly is actionable (it runs the same full
  command as a main push); no auto-issue needed in this slice.
- **Public repo minutes**: symmetric matrix (4) adds runner jobs but reduces
  wall clock; the repo is public, minutes are free, wall clock is the goal.
- **Caching staleness**: Playwright cache is keyed on the lock file hash and
  falls back only to older browser builds, which `playwright install` tops
  up; OS deps still install per runner.
