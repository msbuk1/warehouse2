# Feature 22 — Query Report Writer

**Depends on:** 01, 03, 21
**Goal:** Give the dedicated reporting role a permissioned, read-only query builder and raw SQL tool that cannot write or see sensitive data.

**Rules:** QRY-01…QRY-09; X-13, X-14, X-19, X-23
**Gates:** none. ADR-0009 records the policy.

## Requirements

- **Policy source.** ADR-0009 is the decision record. This feature does not re-open it: the query
  writer is a controlled reporting tool, not general SQL access.
- **Permissions.** Access is limited to the dedicated reporting role through
  `reports:query:view`, `reports:query:run`, `reports:query:save` and `reports:query:manage`.
  Ordinary users use the curated reports from feature 21.
- **Two modes.** A visual field/filter/join builder and a raw `SELECT`/`WITH` mode. Both run through
  the same read-only execution path. The visual builder compiles to parameterised SQL; user values
  are always bound parameters, never string-concatenated.
- **Read-only database role.** Queries run through a separate database role with
  `default_transaction_read_only = on`, a role-level `statement_timeout` and a hard row cap. The
  application role is never used for user SQL.
- **Approved views only.** The reporting role may select only from approved reporting views
  published by feature 21. It cannot see identity, session, MFA, bank-detail, audit or secret
  tables. A query that needs other data becomes a curated report or a new approved view.
- **Raw SQL validation.** One statement only, starting with `SELECT` or `WITH`. Reject DML, DDL,
  transaction control, `COPY`, `CALL`, `DO`, multiple statements and comments that could hide a
  second statement. Apply the same allowlist when resolving referenced relations.
- **Limits.** Enforce the configured default and maximum row limits and the statement timeout.
  A timeout or cap hit returns a clear error and is audited; the connection is discarded.
- **Audit.** Every run, export, save, update and delete is audited with actor, statement, bound
  parameters, duration, row count and outcome. Blocked statements, timeouts and cap hits are audit
  events. Audit records never store result rows.
- **Saved queries.** Saved queries are owner-private by default. Sharing requires
  `reports:query:manage`. Save, update, delete and share actions are audited.
- **Exports.** Results can be exported as CSV through the asynchronous job pattern; export jobs are
  permission-filtered and audited. There are no writes, scheduled reports or dashboard dashlets in
  v1.
- **UI:** a query workspace with schema/approved-view browser, visual builder, SQL editor, bound
  parameter panel, results grid with truncation notice, save/share controls and run history.

## Technical Implementation Steps

1. Reference ADR-0009. Add `QRY-01…QRY-09` to the canonical model and update `X-23` and
   implementation guardrail 10 to allow the dedicated read-only reporting role exception. Do not
   change the domain model's read-only report rule.
2. Add settings `WAREHOUSE2_REPORTING_DATABASE_URL`, `WAREHOUSE2_QUERY_DEFAULT_LIMIT`,
   `WAREHOUSE2_QUERY_MAX_LIMIT` and `WAREHOUSE2_QUERY_TIMEOUT_MS`. Validate that the reporting URL
   is present before enabling the feature and that max limit ≥ default limit.
3. Create the reporting database role and grants in a deployment step, not in an application
   migration: `default_transaction_read_only = on`, `statement_timeout`, `CONNECT` and `SELECT`
   only on the approved reporting views. Document the SQL in the operations notes.
4. Add models: `SavedQuery` (owner, name, description, mode, definition JSON or SQL text, shared
   flag, audit) and `QueryRun` (actor, statement text, bound parameters, duration, row count,
   outcome, error code, timestamp). Add checks and indexes; keep result rows out of the audit.
5. Implement `QueryBuilderService` that compiles fields, filters, joins, grouping and sorting into
   a `SELECT`/`WITH` statement with bound parameters over approved views only. Reject relations not
   on the allowlist at compile time.
6. Implement `RawQueryService` with the single-statement validator and relation allowlist. Execute
   through an engine created from `WAREHOUSE2_REPORTING_DATABASE_URL` with a fresh connection per
   run, `default_transaction_read_only` verified, timeout applied and a hard row cap. Discard the
   connection after timeout or cap.
7. Implement audit for every run and mutation, including blocked statements. Expose run history to
   the owner and to `reports:query:manage`.
8. Implement save/share/delete with owner privacy; sharing requires `reports:query:manage`.
9. Reuse the feature-21 export job for CSV output; no separate export path.
10. Build the frontend query workspace on the table/form patterns in `DESIGN.md`. Show the
    truncation notice when the row cap is hit and a clear blocked-query message.
11. Add tests:
    - `test_QRY_01_query_access_requires_reporting_permission`
    - `test_QRY_01_ordinary_user_cannot_open_query_workspace`
    - `test_QRY_02_visual_builder_uses_bound_parameters`
    - `test_QRY_02_visual_builder_rejects_unapproved_view`
    - `test_QRY_03_raw_sql_allows_select_and_with`
    - `test_QRY_03_raw_sql_rejects_dml_ddl_and_multiple_statements`
    - `test_QRY_03_raw_sql_cannot_read_identity_or_bank_tables`
    - `test_QRY_04_runs_use_read_only_reporting_role`
    - `test_QRY_04_statement_timeout_is_enforced`
    - `test_QRY_04_row_cap_is_enforced`
    - `test_QRY_05_every_run_is_audited`
    - `test_QRY_05_blocked_statement_is_audited`
    - `test_QRY_06_saved_query_is_owner_private`
    - `test_QRY_06_sharing_requires_manage_permission`
    - `test_QRY_07_export_is_an_audited_async_job`
    - `test_QRY_07_query_cannot_write`
    - `test_QRY_08_query_can_only_reference_approved_views`
12. Add a deployment check that the reporting role cannot `INSERT`, `UPDATE`, `DELETE` or read the
    excluded schemas, and a browser check of the builder, raw SQL, save/share and run history.

## Acceptance Criteria

- [x] Only the reporting role permissions can reach the query workspace.
- [x] Visual queries are parameterised and restricted to approved views.
- [x] Raw SQL accepts one `SELECT`/`WITH` statement and rejects writes, DDL and multiple statements.
- [x] Execution uses the dedicated read-only role with a statement timeout and hard row cap.
- [x] Identity, session, MFA, bank-detail, audit and secret data are unreachable.
- [x] Every run and mutation is audited; blocked statements, timeouts and caps are audited.
- [x] Saved queries are owner-private; sharing requires `reports:query:manage`.
- [x] Exports reuse the audited asynchronous job path; there are no writes or scheduled queries.
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration
      round trip.

## Implementation note (2026-12-16)

Built in three chunks on `main` plus a docs/hardening pass. Product-owner
decisions beyond the spec: the visual builder handles **one approved view per
query** (fields, group-by + aggregates, filters, sort); joins between views
live in raw SQL only. Access is the seeded **Reporting** role — unassigned,
MFA-required, holding exactly `reports:query:view/run/save/manage`, withheld
from ADMINISTRATOR and BREAK_GLASS so seed sync never grants them. Limits
default to 1,000 rows / 5,000 max / 30 s and are settings
(`WAREHOUSE2_QUERY_*`); an unset `WAREHOUSE2_REPORTING_DATABASE_URL`
disables the writer gracefully (`NOT_CONFIGURED`, the app still boots).
Raw SQL validation is a hand-rolled scanner (single statement, no comments,
no writes/DDL/transaction control/dangerous functions, approved views or
statement CTEs only) with the role's database grants as the hard backstop
(QRY-08 deployment check test). Every execution attempt — succeeded, blocked,
timed out, errored, not configured — writes a `query_run` history row and an
audit event on the application session; result rows are never stored. CSV
export reuses the feature-21 `report_export` job: the worker re-runs the
query through the reporting role (labelled "as at export time", columns
filled from the cursor), with expiry and download auditing unchanged. Run
history is owner-scoped unless the actor holds `reports:query:manage`.
Migration
`20261215_0045`; permission catalogue `2026-12-13.15`; the reporting role SQL
is `docs/reporting-role.sql`, run by the product owner as `postgres` on the
dev database and verified live. Frontend is route `/query-writer` (Finance →
Query Writer), a single workspace with builder, CodeMirror 6 raw editor +
`:name` parameter panel, results grid with local pagination and truncation
notice, saved queries (row click loads; share/delete actions), and run
history detail dialog; Playwright `e2e/query-writer.spec.ts` 14 tests × 3
viewports.

## Implementation note (2026-12-17, follow-up)

The seven reporting views were enriched with business-readable columns (codes,
names, document numbers, lot/serial details, dimension value names, debit-note
numbers) in migration `20261217_0046` (QRY-09); quoted UUID keys remain for
joins and dimension grouping. The query schema (`GET
/api/v1/reports/query/schema`) now marks key columns with `is_key` (`uuid`
columns and `*_ids` maps such as `dimension_value_ids` and
`debit_note_ids`); the visual builder hides these by default while still
accepting an explicitly selected key field for backward compatibility. The
single-approved-view-per-query rule is unchanged. Permission catalogue
`2026-12-13.15` unchanged.

## Implementation note (2026-12-17, document cubes)

Migration `20261217_0047_reporting_document_cubes` adds the four core process
cubes to `APPROVED_VIEWS` (11 approved views total): sales order lines,
purchase order lines, goods receipt lines and shipment lines, each a
LINE/CHARGE union with readable business columns and `is_key` auto-detection
unchanged. Deployments must re-run `docs/reporting-role.sql` so the existing
`warehouse2_reporting` role gains SELECT on the four new views; schema/API
contract shape is unchanged (runtime view list only).
