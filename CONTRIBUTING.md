# Contributing to Warehouse²

Warehouse² is an open ERP for small distributors: stock, purchasing,
sales and the financial consequences, self-hostable, no per-seat
licence. Contributions of code, specs, tests and documentation are
welcome.

## Before you start

1. Read `CONTEXT.md` (what exists, what is planned) and the feature
   spec you want to work on in `plans/warehouse2-erp-core/features/`.
2. Read `AGENTS.md` — it is the operating manual for humans and AI
   agents alike: stack, skills, testing and quality gates.
3. Pick work from the contributor menu
   (`plans/warehouse2-erp-core/CONTRIBUTOR-WORK-MENU.md`): Tier A is
   safe to pick up unsupervised, Tier B needs maintainer review,
   Tier C needs a design/ADR first. Comment on the issue before
   starting so two people don't build the same thing.
4. One feature at a time. Disjoint write scopes: don't touch another
   feature's domain module in your PR.

## Working on a feature

- The feature spec is the contract. Rule IDs in the spec (e.g.
  `O2C-18`) each get a test named for the rule:
  `test_O2C_18_credit_limit_blocks_confirmation`.
- If the spec is wrong or incomplete, open an issue or PR against the
  spec first. Don't silently diverge; don't duplicate detail across
  documents (it drifts) — link instead.
- Architectural decisions go in `docs/adr/` as a new ADR. Supersede
  documents; never delete them.
- Money and quantities are `Decimal`; no floats across the API
  boundary. One aggregate, one write path: routes and integrations
  call use cases; nothing writes tables directly.
- Schema changes only through Alembic migrations: reversible,
  reviewed, tested from empty and from the previous revision.
- Reference data with a standard natural key uses the natural key
  (ISO currency code), not a UUID.

## Testing

- Before pushing, run what your change can affect:
  `python scripts/test_affected.py` from `backend/` (or pass explicit
  paths). It maps changed paths to test directories and always adds the
  shared set (identity, platform, top-level tests, migration test modules)
  and the invariant set (trial-balance and control-account reconciliation
  tests). Any unmapped backend path falls back to the full suite; the
  mapping table is the script's (`scripts/test_affected.py`,
  `--show-mapping` prints it), with rationale in
  `plans/warehouse2-erp-core/TEST-SUITE-SPEED-DESIGN.md`.
- The full suite is the CI gate on `main` and in the nightly run; pull
  requests run only what the change affects. On a PR, CI runs the affected
  backend tests (`scripts/test_affected.py` against the PR base), and for
  frontend changes the lint/typecheck/build checks plus every Playwright spec
  on one viewport (`desktop-1440x900`), sharded four ways. Merges to `main`
  run the full `scripts/run_backend_tests.sh` suite and all three Playwright
  viewports; the nightly workflow does the same. A docs-only PR runs no tests
  but still reports the required `backend` and `frontend` checks through the
  summary jobs, so it can merge. Run the full suite locally with
  `scripts/run_backend_tests.sh` when you want to — one full run at a time.
  Design: `plans/warehouse2-erp-core/CI-SPEED-DESIGN.md`.
- The runner is parallel (pytest-xdist): every worker creates and uses its
  own database (`warehouse2_test_gw0..N`), so fixture isolation holds.
  Tests marked `@pytest.mark.serial(reason="…")` run alone first, on the
  base database — never add the marker without a written reason in the
  source, and never buy speed with skips.
- Plain `pytest` runs the whole suite serially on `warehouse2_test`
  (debugging fallback). Two plain runs at once share that database and
  corrupt each other's fixtures — never run them side by side.

## AI agents and skills

This project is built with AI coding agents and expects contributors
may use them. Rules:

- `AGENTS.md` binds agents exactly as it binds humans. Point your
  agent at it first.
- Skills in `.agents/skills/` are mandatory for matching work
  (fastapi, sqlalchemy-alembic, postgresql-table-design,
  pytest-coverage, playwright, shadcn, tanstack-*, audit-app,
  plan-to-features). Load them before planning or coding; if no
  skill matches, say so in the PR.
- You are responsible for everything your agent produces. Review it
  as if you wrote it; "the agent did it" is not a review response.
- Disclose agent assistance in the PR description (tool + model).
  Undisclosed bulk-generated PRs will be closed.
- Small, reviewable PRs. An agent generating 3,000 lines is not a
  contribution until a human has shaped it.

## Pull requests

- Branch from `main`: `feature/<nn>-<slug>`, `fix/<slug>`,
  `docs/<slug>`, `chore/<slug>`.
- PR title: conventional style — `feat(23): data load dry run`,
  `fix(stock): reservation race`, `docs: contributor guide`.
- Fill in the PR template: what, why, spec/rule IDs covered, tests
  run, agent disclosure.
- Quality gates must pass locally before review is requested:
  backend formatter/linter + mypy + pytest (chunked by directory),
  frontend linter + `tsc --noEmit` + production build, migrations
  from empty database. CI must be green; docs-only changes skip CI
  by design.
- Size PRs for review: split large features by slice
  (schema → service → API → UI) where practical. Larger PRs are fine
  when the work belongs together — say why in the PR description.
- No drive-by refactors in a feature PR. Separate PR, separate
  discussion.

## Review and merge rules

- At least one approving review; maintainer approval required for
  Tier B/C work, schema changes, permission scopes, money paths
  (ledger, pricing, tax, payments) and anything touching
  authentication.
- Reviewers check: spec compliance, rule-ID tests present and
  meaningful, migration reversibility, no duplicated detail, no
  float money, audit/permission coverage on new write paths.
- Squash merge to `main`; commit message from PR title + body.
  Force-push to your own branch freely; never to `main`.
- Address review comments with new commits (not force-push) once
  review has started, so reviewers can see what changed. Resolve
  conversations when addressed; the reviewer un-resolves if not
  satisfied.
- Stale PRs (no activity 30 days) may be closed with a note; reopen
  anytime.

## Best practices

- Tests first for money paths; property/invariant tests where the
  spec states an invariant (trial balance, control accounts).
- Never commit secrets, `.env` files, or real customer data. Demo
  data is synthetic.
- British English in user-facing text and docs.
- Accessibility: keyboard-operable, labelled controls, contrast —
  see `DESIGN.md`.
- If a gate, script or skill doesn't exist, say so rather than
  inventing it.

## Licence and conduct

Licence: see `LICENSE` (decision pending — until it lands,
contributions are accepted on the understanding they will be
released under the project's chosen open-source licence).
Be direct, be kind, assume competence. Technical disagreement is
welcome; personal remarks are not.
