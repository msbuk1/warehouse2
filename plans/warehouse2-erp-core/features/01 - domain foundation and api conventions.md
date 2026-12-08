# Feature 01 — Domain Foundation and API Conventions

**Depends on:** none
**Goal:** Provide the shared primitives every domain slice uses: decimal money and UoM precision, document state and numbering, idempotency and ETags, audit, outbox and job handling, and one API convention.

**Rules:** X-01…X-12, X-19…X-25, X-27, X-29, X-30
**Gates:** DEC-19 (decimal quantities with UoM precision). DEC-02/03 are recorded in `CONTEXT.md`; this feature reconciles the stale model §11 wording.

## Requirements

- **Money and quantities.** Use `Decimal` in code and `NUMERIC(18,4)` for money, costs and unit prices. Round line net, VAT and gross to 2 dp with `ROUND_HALF_UP`; document totals are the sum of rounded lines. Quantities are exact decimals governed by `Uom.precision` (EA = 0, KG = 3); the same precision applies to stock, allocations, counts and conversions.
- **Currency and tax snapshots.** Every monetary document stores its currency (GBP in v1) and the tax-rate snapshot used at calculation time. Master-data edits never change a posted document.
- **Document base.** A shared document model carries type, number, status code, version, source and audit fields. Status is an integer with a per-type allowed set. State changes happen only through named commands; a generic status update is not exposed.
- **Numbering.** `PREFIX-YYYYMMDD-NNN`, unique per type and day. Creation consumes the number; cancellation does not release it. Use a row-locked sequence table, not `MAX(number)+1`.
- **Editable vs event documents.** `20 Entered` purchase/sales orders and `DRAFT` planned POs are editable and carry an ETag. GRNs, stock documents, journals, invoices and payments post on entry and are immutable; corrections use reversal, credit note or return. Stock counts and planned POs keep their own workflows.
- **Idempotency.** Every write accepts `Idempotency-Key`; a replay returns the original result. Store the key, request fingerprint, status and response body. A different payload for the same key is a `409`.
- **ETag.** Editable aggregates expose a version; `If-Match` mismatch returns `409` and nothing is written.
- **Document lineage.** Every generated document line stores a typed foreign key to the source document line it fulfils, bills or corrects, plus a foreign key to the source header. The child line must belong to the source header. Links are immutable after posting; reversals, credit notes and returns link to the document they correct. Parent quantity counters are rollups of the child lines, which are authoritative. Define the shared `document_chain` read-model contract and query interface; each document slice adds its branch to the view in its own migration. The view is derived from the typed links and is never written directly.
- **Audit.** Append-only `AuditEvent` records actor, timestamp, action, source document and before/after values for non-financial fields. Privileged actions are audited separately.
- **Master-data lifecycle.** Deactivate, never hard-delete, once referenced. Codes are immutable after use. Effective-dated records carry `valid_from`/`valid_to` and are read against the document date.
- **Outbox and jobs.** Domain events are written to `OutboxMessage` in the same transaction as the state change. A dispatcher publishes them idempotently. Long-running work returns `202 Accepted` and a `Job` that reports progress and result.
- **Import engine.** A CSV reader and `ImportBatch` shared by every import: UTF-8 with a header row, decimal strings without currency symbols, dates as `YYYY-MM-DD`. The whole file is validated before anything is written; errors carry row number, column and message; a dry run writes nothing; a valid batch commits atomically; replaying the same checksum is idempotent; batches are audited. Domain features register an `ImportDefinition` (columns, lookups, validator, create/update callables); the engine calls their commands and never writes tables. Feature 23 builds the master-data definitions and the import centre; features 00 and 06 reuse the engine.
- **API conventions.** Implement the conventions in `REQUIREMENTS.md`: `/api/v1`, error envelope, pagination, `ETag`/`If-Match`, `Idempotency-Key`, explicit command endpoints, permission placeholders, generated OpenAPI client compatibility.
- **Decision record.** Update model §11 and `docs/01-requirements/README.md` so DEC-02/03/04/26/27 are recorded as decided (with their ADR/CONTEXT references) and the remaining gates are listed once. Do not change behaviour in this step.

## Technical Implementation Steps

1. Create `backend/app/domains/platform/` with `money.py`, `quantity.py`, `documents.py`, `audit.py`, `outbox.py`, `idempotency.py`, `jobs.py` and `imports/` (`reader.py`, `definition.py`, `batch_service.py`, `errors.py`).
2. Add models in `backend/app/domains/platform/models.py`: `DocumentSequence`, `IdempotencyKey`, `AuditEvent`, `OutboxMessage`, `Job`, `ImportBatch`, plus the shared document columns or mixin. Export them from `app/models/__init__.py` so Alembic sees them.
3. Add one Alembic revision after the `20261205_0001` baseline. Include unique indexes and check constraints for status, money precision and sequence keys. Keep the downgrade reversible.
4. Add shared FastAPI dependencies in `backend/app/api/deps.py`: idempotency handling, ETag check, pagination, permission placeholder. Add `GET /api/v1/jobs/{id}`.
5. Define `DocumentChainService` and the `document_chain` read-model contract in `backend/app/domains/platform/documents.py`. The view returns upstream and downstream links with document type, header ID, line ID, relationship and quantity. Create the initial view scaffold; each document slice adds its branch in its own migration. Never write the view directly. Add the related-documents endpoint contract that features 10, 11, 12, 16, 17 and 19 will populate.
6. Implement the import engine: `CsvReader` returning rows plus typed errors, the `ImportDefinition` registry, `ImportBatchService` with validate, dry run, commit, replay by checksum and dependency order. Add `GET/POST` batch endpoints under `/api/v1/imports` and the error CSV. Feature 23 supplies the entity definitions.
7. Add `backend/app/tests/platform/` with tests named for the rules, including `test_X_02_money_is_decimal_not_float`, `test_X_04_uom_precision_applies_to_stock`, `test_X_09_document_number_is_unique_and_not_reused`, `test_X_10_idempotent_retry_returns_original_result`, `test_X_11_concurrent_edit_returns_409`, `test_X_19_state_change_is_audited`, `test_X_22_outbox_written_in_same_transaction`, `test_X_27_generated_line_references_source_line`, `test_X_27_child_line_must_belong_to_source_header`, `test_X_27_posted_link_is_immutable`, `test_X_27_parent_counter_matches_child_lines`, `test_X_27_document_chain_traverses_upstream_and_downstream`, `test_X_27_chain_view_is_derived_not_written`, `test_X_29_import_validates_whole_file_before_writing`, `test_X_29_import_dry_run_writes_nothing`, `test_X_29_import_is_idempotent_by_checksum`, `test_X_29_import_returns_row_and_field_errors`, `test_X_29_import_batch_is_audited`.
8. Add property tests for rounding and totals; add a concurrency test for the number sequence.
9. Update the model and requirements README decision text as described above.

## Acceptance Criteria

- [x] Money and quantity columns are `NUMERIC(18,4)`; no float column or float conversion exists on the API boundary.
- [x] `Uom.precision` is enforced in the quantity primitive and covered by a test.
- [x] Document numbers are unique per type/day and survive a concurrent create test.
- [x] A replayed write with the same `Idempotency-Key` returns the stored result; a different payload returns `409`.
- [x] An `If-Match` mismatch returns `409` and writes nothing.
- [ ] State changes produce an audit record; stock and journal tables are append-only by construction.
- [x] A generated line cannot reference a line from a different header; the chain view walks order → delivery → invoice → credit/return and purchase order → receipt → invoice → debit/return.
- [x] The outbox row and the domain change commit or roll back together.
- [x] The import engine validates whole files, supports dry run, commits atomically, is idempotent by checksum and audits every batch.
- [x] `202 + /api/v1/jobs/{id}` works for a sample long-running job.
- [x] DEC-02/03/04/26/27 are recorded once as decided; open gates remain listed.
- [x] Quality gates pass: `ruff check`, `ruff format --check`, `mypy app`, `pytest`, and the Alembic upgrade/downgrade/upgrade round trip from an empty database.
