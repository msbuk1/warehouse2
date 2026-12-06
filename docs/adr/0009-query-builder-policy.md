# ADR 0009: Permissioned Read-Only Query Builder

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` X-23 and implementation guardrail 10, `plans/warehouse2-erp-core/features/22 - query report writer.md`

## Context

The legacy application had a visual query builder with a raw SQL mode, saved queries, parameters and CSV export. It was gated by a `query:run` permission that was never seeded, and some endpoints had no authentication. The API-first review recommended that arbitrary SQL should not be exposed to ordinary users, and that any query builder should run under a dedicated reporting role with a statement timeout and row cap.

The product owner chose to keep the capability, but only as a controlled reporting tool.

## Decision

The query report writer is a permissioned, read-only reporting feature:

- Access is limited to the dedicated reporting role through `reports:query:view`, `reports:query:run`, `reports:query:save` and `reports:query:manage`.
- It supports a visual field/filter/join builder and a raw `SELECT`/`WITH` mode.
- It runs through a separate database role with `default_transaction_read_only = on`, a role-level statement timeout and a hard row cap. The application role is never used for raw SQL.
- The reporting role can select from approved reporting views only. It cannot see identity, session, MFA, bank-detail, audit or secret tables.
- Every run, export, save, update and delete is audited. Blocked statements, timeouts and cap hits are audit events.
- Saved queries are owner-private by default; sharing requires `reports:query:manage`.
- There are no writes, scheduled reports or dashboard dashlets in v1.

This supersedes the legacy `query:run` model and the review recommendation to remove the builder entirely.

## Consequences

- Ordinary users use the curated reports in feature 21. The query builder is a separate, specialist tool.
- The reporting views and grants become part of the reporting slice and must be reviewed with the schema.
- Query results are not a source of truth for postings or financial statements.
- A query that needs data outside the reporting views must become a curated report or a new approved view.

## Alternatives considered

- **Remove the query builder entirely** — rejected: the product owner wants the capability.
- **Expose arbitrary SQL through the application role** — rejected: too much access and no write protection.
- **Allow the builder to query every base table** — rejected: it would expose identity, bank and audit data and undermine the read-only contract.
