# Feature 23 — Bulk Master Data Import

**Depends on:** 01, 04, 05, 06C, 14
**Goal:** Load master data from spreadsheets through one validated, audited import path so setup and migration are not typed by hand.

**Rules:** X-29, X-30; X-20, X-21
**Gates:** none. ADR-0016 records the policy.

## Requirements

- **One engine, shared.** Use the CSV reader, `ImportBatch` model, validation contract, dry run, atomic commit and checksum idempotency from feature 01. Do not add a second parser. Features 00 and 06 already consume the same engine.
- **Importable entities.** Units of measure; product categories; products; `product_barcodes`; warehouses and locations; payment terms; `payment_methods`; customer groups; suppliers; `item_supplier`; customers; price lists and price lines; customer prices; charge definitions.
- **New columns.** Import definitions also carry the amendment columns: sales UoM, VAT defaults, postal addresses, `expiry_tracked`, `location_type`, `allow_negative_stock` and `default_location`.
- **Templates.** One downloadable template per entity, generated from the same definition that validates it, with a sample row and the allowed values for enumerated columns. The file and the rules cannot drift. Legacy `tax_exempt=true` maps to partner default VAT EXEMPT (R2R-85) in templates.
- **Dependency order.** Imports are applied in the order listed above. A row that references a code that does not exist fails at validation, naming the missing code and the column. A batch cannot be committed out of order.
- **Create and update.** Create is the default and fails a row whose immutable code already exists. Update matches on the immutable code, only changes fields the entity's update command allows, and reports the before and after value for every change. Import never deletes; `active` deactivates.
- **Whole-file validation.** Every row is validated before anything is written. One invalid row blocks the batch. Errors carry row number, column and message, and download as CSV. Nothing is dropped silently.
- **Dry run.** Validate without writing; the result is the same as a commit except that nothing is stored.
- **Atomic commit.** A valid batch commits in one transaction through the entity's normal create/update commands, so domain rules, audit and permissions apply. The importer never writes tables directly.
- **Idempotency.** A batch is identified by entity, mode and file checksum; replaying the same file returns the original batch.
- **Size.** Up to 20,000 rows runs synchronously; larger files return `202` and a job. Files are streamed, not loaded whole into memory.
- **Scope.** Master data only. Bank details, chart of accounts, VAT codes and rates, opening balances and documents are excluded; they use their permissioned screens or the cutover path.
- **Permissions.** `imports:run` and `imports:view`, plus the entity's create or edit permission. A dry run needs `imports:run`; viewing batches and errors needs `imports:view`.
- **UI:** an import centre listing the entities with template download, mode, upload, dry run, the validation result and an error table; commit only when validation passes; batch history with row counts, actor, checksum and outcome. Use the master-data and transactional-document patterns in `DESIGN.md`.
- **Out of scope:** native XLSX parsing, scheduled imports, importing documents or balances, deleting records, and matching updates on anything other than the immutable code.

## Technical Implementation Steps

1. Extend feature 01's import engine with an `ImportDefinition` registry. Each definition declares the entity, import order, columns, required fields, lookups, enumerated values, row validator and the create/update callables. Definitions live with their owning domain module; the registry lives in the platform package.
2. Add or extend models: `ImportBatch` (entity, mode, file name, checksum, status, row counts, `error_count`, errors JSON, actor, timestamps). Feature 01 creates the table; this feature adds the entity and mode columns if they are not already there. Keep the migration reversible.
3. Implement `ImportBatchService`: parse and validate the whole file, persist errors, run the dry run, commit atomically, replay by checksum and enforce the dependency order. It calls the entity commands; it never writes tables.
4. Implement per-entity definitions for the eleven entities, reusing the existing validators from features 04, 05, 06C and 14. Do not duplicate validation logic.
5. Add endpoints under `/api/v1/imports`: `GET /definitions`, `GET /definitions/{entity}/template`, `POST /{entity}/batches`, `GET /batches`, `GET /batches/{id}`, `POST /batches/{id}/validate`, `POST /batches/{id}/commit`, `GET /batches/{id}/errors.csv`. Use `Idempotency-Key` on upload and commit.
6. Add the import centre, batch detail and error table screens; download the template and the error CSV through the generated client. Show the mode and the dependency order on the upload form.
7. Add tests:
   - `test_X_29_import_validates_whole_file_before_writing`
   - `test_X_29_import_dry_run_writes_nothing`
   - `test_X_29_import_is_idempotent_by_checksum`
   - `test_X_29_import_returns_row_and_field_errors`
   - `test_X_29_import_batch_is_audited`
   - `test_X_29_import_large_file_returns_job`
   - `test_X_30_import_runs_in_dependency_order`
   - `test_X_30_import_create_rejects_existing_code`
   - `test_X_30_import_update_matches_on_immutable_code`
   - `test_X_30_import_update_reports_changed_fields`
   - `test_X_30_import_never_deletes`
   - `test_X_30_import_unknown_reference_fails_validation`
   - one happy-path test per entity, plus an update-mode test per entity.
8. Add property tests for error counts and checksum stability, and a browser check of the import centre, template download and error report.

## Acceptance Criteria

- [ ] Every importable entity has a template generated from its validator, with a sample row and allowed values.
- [ ] A single invalid row blocks the batch and nothing is written.
- [ ] Errors report row number, column and message, and download as CSV.
- [ ] Replaying the same file returns the original batch and imports nothing twice.
- [ ] Create mode rejects an existing immutable code; update mode matches on it and reports every changed field.
- [ ] Imports run in dependency order; an unknown reference fails at validation.
- [ ] A valid batch commits atomically through the entity commands and is audited.
- [ ] Import never deletes a record; `active` deactivates.
- [ ] Bank details, chart of accounts, VAT setup, opening balances and documents are not importable through this path.
- [ ] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration round trip.
