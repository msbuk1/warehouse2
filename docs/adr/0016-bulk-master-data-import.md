# ADR 0016: Bulk Master Data Import

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` X-29, X-30; `plans/warehouse2-erp-core/features/01 - domain foundation and api conventions.md`, `04 - product uom and warehouse master.md`, `05 - supplier and customer master.md`, `06C - document charges.md`, `14 - customer pricing.md`, `23 - bulk master data import.md`

## Context

Setting up a new ERP by typing products, suppliers, customers and prices one screen at a time is the most common reason a go-live slips. The data already exists in spreadsheets, usually exported from the old system. The cutover imports (ADR-0015) and the journal import (R2R-65) already need a CSV reader, row validation and an auditable batch, so the same machinery can carry master data.

The risk is that a bulk upload creates thousands of wrong or duplicate records faster than anyone can correct them. Imports must fail whole files, not rows halfway through, and must never silently overwrite a record someone has since edited.

## Decision

- **One import engine.** Feature 01 provides the CSV reader, the `ImportBatch` record, the validation contract, the dry run, atomic commit, checksum idempotency, the per-row error format and batch audit. Features 00, 06 and 23 use it; no second parser is built.
- **CSV only.** UTF-8, one header row, decimal strings without currency symbols, dates as `YYYY-MM-DD`. Excel users save as CSV; there is no native XLSX parsing.
- **Whole-file validation.** Every row is parsed and validated before anything is written. A single invalid row blocks the batch and nothing is committed. Errors carry the row number, the column and the message, and can be downloaded as CSV.
- **Dry run.** A batch can be validated without writing. The result is identical to a commit except that nothing is stored.
- **Atomic commit.** A valid batch commits in one transaction, or not at all. Each row goes through the owning entity's normal create or update command, so domain rules, audit and permissions apply; the importer never writes tables directly.
- **Idempotency.** A batch is identified by entity, mode and file checksum. Replaying the same file returns the original batch instead of importing twice.
- **Create and update modes.** Create is the default and fails on an existing immutable code. Update matches on the immutable code, only changes fields the entity's update command allows, and reports the before and after value for every change. Import never deletes; deactivate with the `active` column.
- **Dependency order.** Templates are applied in this order: units of measure, product categories, products, warehouses and locations, payment terms, customer groups, suppliers, customers, price lists and price lines, customer prices, charge definitions. A row referencing a code that does not exist fails at validation, before anything is written.
- **Templates from the validator.** Each entity's downloadable template is generated from the same definition that validates it, so the file and the rules cannot drift. The template includes a sample row and the allowed values for enumerated columns.
- **Scope.** Master data only: the entities above. Bank details, the chart of accounts, VAT codes and rates, opening balances and documents are out of scope for this import path; they have their own permissioned screens or the cutover path.
- **Size.** Up to 20,000 rows per batch runs synchronously; larger files return `202` and a job. Batches are streamed, not held in memory as whole files.

## Consequences

- New rules X-29 and X-30 are added to the canonical model.
- New slice **23 — bulk master data import** owns the per-entity templates and the import centre. It depends on 01, 04, 05, 06C and 14.
- Feature 01 adds the shared reader and the `ImportBatch` model; feature 00 and feature 06 reuse them instead of building their own.
- Each master-data feature exposes a validator and an import definition; the importer calls the same create/update commands as the screens.
- Import batches and row-level changes are audited; the batch records actor, file name, checksum, counts and outcome.
- Permissions: `imports:run` and `imports:view`, in addition to the entity's create or edit permission.
- Tests are named for the rules, for example `test_X_29_import_validates_whole_file_before_writing` and `test_X_30_import_never_overwrites_without_update_mode`.

## Alternatives considered

- **A separate importer on each master-data screen** — rejected: five parsers, five error formats and five audit behaviours that drift apart.
- **Native XLSX parsing** — rejected: adds a dependency for no benefit over save-as CSV.
- **Overwrite on matching code by default** — rejected: a stale spreadsheet would silently undo later edits.
- **Partial commit of valid rows** — rejected: it leaves the data half-loaded and the error report meaningless.
- **Direct database load or bulk COPY** — rejected: bypasses domain rules, audit and permissions.
- **Import the chart of accounts and VAT setup here** — deferred: finance setup is seeded through feature 06 and imported only if a real migration needs it.
