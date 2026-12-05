# ADR 0005: Rebuild the Database from the Canonical Model

- **Status:** Accepted
- **Date:** 2026-12-05
- **Deciders:** Product owner
- **Related:** `CONTEXT.md`, `docs/01-requirements/README.md`, `docs/00-domain/ERP_DOMAIN_MODEL.md`, `docs/adr/0001-transactional-integrity-and-wac-valuation.md`

## Context

A populated PostgreSQL database named `warehouse` exists on the development machine. It was created from the legacy Flask application and carries 41 public tables plus 2 registry tables, with Alembic revision `b44e0dfd0001` and operational data. Its schema encodes legacy choices that the canonical model has already superseded, including integer stock quantities (DEC-19), a different lot/balance model (DEC-05 and DEC-06), global WAC handling (DEC-02 and DEC-29) and a single-role permission model (DEC-20).

Reusing the database would carry those decisions into the new build and make the canonical model subordinate to the legacy schema. Migrating the data would also preserve test and reference records that are not part of the v1 baseline.

## Decision

Treat the existing `warehouse` database as reference only. Build a new database from the canonical model through Alembic migrations. The new database is a separate PostgreSQL database (working name `warehouse2`) with its own Alembic history; it is not a restore, rename or extension of `warehouse`.

Do not migrate operational data. Seed only the reference data the new build needs, deliberately and through versioned scripts or migrations. Keep `warehouse` available read-only for comparison while building and testing.

## Consequences

- The schema starts clean and follows the canonical model, not the legacy implementation.
- No data migration, backfill or dual-write work is required for v1.
- Seed data and reference records must be recreated; they are not inherited.
- `.env` must point to the new database at scaffold time; the current `warehouse` connection remains a reference connection.
- Developers must not copy legacy table names or columns without checking the model.
- The existing database is not modified by the new build; any needed comparison is read-only.
- The new database name is a working name; confirm it when the project is scaffolded.

## Alternatives considered

- **Reuse or rename `warehouse`** — rejected: legacy schema and data would carry superseded decisions into the new build.
- **Copy the schema and prune** — rejected: hidden legacy constraints and naming would survive, and the canonical model would be harder to enforce.
- **Migrate the existing data** — rejected: v1 is a greenfield build; the existing records are reference/test data, not a production dataset.
