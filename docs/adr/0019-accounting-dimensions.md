# ADR 0019: Accounting Dimensions

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` DIM-01…DIM-08; `plans/warehouse2-erp-core/features/04 - product uom and warehouse master.md`, `05 - supplier and customer master.md`, `06 - ledger core.md`, `06A - gl account determination.md`, `06D - accounting dimensions.md`, `21 - reporting and dashboard.md`

## Context

The ledger currently analyses postings by account only. A P&L can be read by revenue or expense type, but not by department, cost centre or project. Missing segments is one of the common complaints about systems this size, and it is the most expensive gap to fix later: dimensions attach to every posting line, every document line that feeds a posting, every report and every account-determination rule.

Two shapes are possible. Fixed columns for department, cost centre and project are simple and fast, but a fourth dimension is a schema migration under live data. A generic registry makes a new dimension configuration, not code, at the cost of a slightly more complex posting line and report query.

## Decision

- **New slice 06D — accounting dimensions**, depending on features 04, 05, 06 and 06A. It is built before the stock and order slices so they capture dimensions from the start.
- **Generic registry.** A `Dimension` has a unique code and name; a `DimensionValue` has a unique code within its dimension, a name and an active flag. Values are flat in v1; hierarchies are deferred. A used value is deactivated, not deleted, and its code is immutable.
- **Journal capture.** Each posted journal line stores at most one value per dimension in `JournalLineDimension`, with the dimension and value codes, the value IDs and the source of the resolution. The rows are immutable after posting; corrections reverse.
- **Requirement.** A dimension can be required for all postings or for P&L accounts only. A posting missing a required dimension is rejected, naming the dimension and the line. Control and balance-sheet accounts are not forced by default.
- **Defaults.** The value resolves in a fixed order: explicit line value, source document line, source document header, master-record default (customer or supplier for AR/AP lines; product and warehouse for stock lines), then the dimension default. First match wins; the resolved value and the source are stored.
- **Documents.** Sales order, purchase order, receipt, shipment, invoice, credit note and stock adjustment lines carry a dimension map validated against the active registry. Downstream documents copy it and the journal snapshots it. Manual journals capture dimensions directly.
- **Overrides.** A default never overwrites an explicit value. Changing a resolved value on a document line requires `accounting:dimension:override`, a reason and audit.
- **Reporting.** Trial balance, P&L and account analysis filter and group by any dimension. Unassigned lines appear as their own bucket, and the dimensioned totals reconcile to the undimensioned report.
- **Out of scope for v1:** dimension hierarchies and roll-ups, dimension-level budgets, and per-dimension security.

## Consequences

- New rules DIM-01…DIM-08 are added to the canonical model.
- New slice 06D owns the registry, resolution service, journal-line dimension table and the shared dimension panel. It also adds the default-dimension columns to customers, suppliers, products and warehouses through a mixin.
- Features 06 and 06A call the resolution service when posting; document features 09, 10, 11, 15, 16, 17 and 20 carry the map and copy it downstream.
- Features 07, 09 and 15 gain 06D as a dependency; the rest inherit it through those slices.
- Feature 21 adds dimension filters and the unassigned bucket to its reports.
- Document lines store the map as a validated JSON snapshot; posted journals use the relational table, which is the reporting source. No polymorphic document-line table is created.
- Tests are named for the rules, for example `test_DIM_04_resolution_order_first_match_wins` and `test_DIM_07_dimensioned_totals_reconcile`.

## Alternatives considered

- **Fixed department, cost-centre and project columns** — rejected: a fourth dimension becomes a migration under live data.
- **Free-text analysis codes** — rejected: no validation, typos, no dependable reporting.
- **Dimensions on the account rather than the line** — rejected: the same account must be split across departments and projects.
- **Capture only at posting time** — rejected: a user cannot tag a sales or purchase line to a project.
- **Hierarchies in v1** — deferred: flat values cover the reported need; roll-ups can be added without changing the posting line.
- **A polymorphic document-line dimension table** — rejected: it breaks the typed-link pattern and is hard to constrain.
