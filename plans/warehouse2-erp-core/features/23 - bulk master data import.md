# Feature 23 — Data Load Tool

**Depends on:** 01, 04, 05, 06C, 14; transactional loaders depend on
their owning features (00, 06, 07, 09, 15, 20, 36).
**Goal:** One validated, audited data-load engine for initial load,
mass master-data change and transactional load, so migration and bulk
maintenance never need hand-typing or direct table writes.

Rewritten 2026-12-25 (product owner direction): feature 23 was
master-data import only; it is now the general data-load tool.
Existing engine requirements (feature 01 CSV reader, ImportBatch,
dry run, checksum idempotency) are retained and extended. Cleansing
patterns adopted from msbuk1/M3DataCleanser (Issue model, src_row,
recipes, code aliases, cross-file checks, cleanliness score).

**Rules:** X-29, X-30; X-20, X-21. New candidate rules DL-01..DL-06
(provisional IDs — confirm against canonical model).
**Gates:** none. ADR-0016 records the policy; amend ADR-0016 to cover
transactional scope.

## Three modes, one engine

- **Initial load.** Create-only master data plus opening balances via
  feature 00. Cutover tie-outs (TB, stock value, aged balances,
  fixed-asset register per feature 36) must agree before commit.
- **Mass change.** Update existing master data by immutable code:
  price lists, reorder points, credit/commitment limits, product
  attributes, partner terms. Field-level before/after diff preview;
  only changed rows written; audit per field with batch ID; batch
  reversible by replaying before-values.
- **Transactional load.** Opening journals, journal import (payroll
  boundary), stock adjustments/counts, sales/purchase order import
  (ecommerce/EDI files), fixed-asset register. Posts through the same
  services as the UI; idempotency key per row; reversal by
  compensating postings, never deletion.

## Requirements

- **One engine, shared.** CSV reader, `ImportBatch` model, validation
  contract, dry run, atomic commit (master) / per-row commit with
  partial-failure report (transactional), checksum idempotency from
  feature 01. No second parser. Features 00 and 06 consume the same
  engine.
- **Importable entities.** Master: units of measure; product
  categories; products; `product_barcodes`; warehouses and locations;
  payment terms; `payment_methods`; customer groups; suppliers;
  `item_supplier`; customers; price lists and price lines; customer
  prices; charge definitions; fixed assets (36); currencies and
  exchange rates (32, ISO code natural key). Transactional: opening
  balances (00), journals (06), stock adjustments and counts (07/20),
  sales orders (15), purchase orders (09).
- **Templates.** One downloadable template per entity, generated from
  the same definition that validates it, sample row, allowed values.
  Column-mapping profiles saved per source system (Sage/Xero/B1
  exports differ) and reusable across loads.
- **Dependency order.** Master imports apply in listed order; unknown
  reference fails validation naming code and column; batches cannot
  commit out of order.
- **Create, update, upsert.** Create fails existing immutable code.
  Update matches on immutable code, changes only fields the entity's
  update command allows, reports before/after per change. Upsert
  selectable per load. Import never deletes; `active` deactivates.
  Posted documents are immutable: mass change touches master data and
  drafts only.
- **Whole-file validation.** Every row validated before writing.
  Master batches: one invalid row blocks the batch. Transactional:
  valid rows commit, invalid rows reported (configurable all-or-
  nothing).
- **One Issue model.** Every finding from every stage is one record:
  kind, severity, stage, source row, field, before, after, message,
  target entity. Severity assigned per kind in one place, never
  inferred by consumers; tests assert on kind, not prose. Changes
  (recipe edits, mass-change diffs) are issues too, severity note.
  Issues download as CSV.
- **Source row identity.** `src_row` assigned at file load, survives
  dedupe/transforms/mapping, never exported; every issue points at
  the row in the file the user has.
- **Recipes (cleansing transforms).** Trim, case, find/replace,
  number normalisation (European decimals, bracket negatives,
  currency symbols), date normalisation, dedupe, code-alias
  translation. Each op returns data + issues, one `changed` note per
  cell with before/after. Recipes saved in the mapping profile, so a
  migration is repeatable.
- **Code aliases.** Canonical value → known spellings per domain
  (country, currency, UoM, payment terms): USA→US, NET 60→NET60.
  Validation messages name the meaning ("FRANCE means FR; FR not in
  code table"). Placeholder vocabulary (N/A, -, TBD) treated as
  missing.
- **Cross-file checks.** Load definitions declare
  {parent, parent_keys, child_keys}; a migration set (multiple files
  loaded together) runs orphan checks file-against-file before commit;
  missing parent is a `skipped` warning, never silence.
- **Profiling and cleanliness score.** Pre-mapping column profile
  (missing %, uniques, whitespace issues, samples) and 0–100 score
  with breakdown (missing/placeholder, inconsistent spellings grouped
  by meaning, invalid cells); change notes never lower the score.
- **Session discipline.** Any change to data, recipe or mapping
  invalidates the dry run; commit requires a currently validated
  batch. No stale-validated commits.
- **Dry run.** Validate without writing; same result as commit.
- **Commit through commands.** Domain rules, audit and permissions
  apply identically to UI entry. The loader never writes tables
  directly. Approval gate for transactional loads above a configured
  value threshold.
- **Idempotency.** Batch identified by entity, mode, file checksum;
  replay returns original batch. Transactional rows carry per-row
  idempotency keys.
- **Size.** Up to 20,000 rows synchronous; larger return `202` + job.
  Files streamed.
- **Exclusions.** Bank details (fraud surface; permissioned screen
  only), chart of accounts, VAT codes/rates. Opening balances and
  documents load only through their transactional definitions above.
- **Permissions.** `imports:run`, `imports:view`, plus entity
  create/edit or posting permission.
- **Assistant tie-in.** Plugin host may invoke the loader to produce a
  validated mass-change draft (e.g. supplier price file) through the
  pending-action gate. AI mapping/recipe suggestions send headers and
  truncated samples only, never full files, via the BYO provider.
- **UI:** load centre — entities by mode, template download, mapping
  profile, upload, dry run, diff/error preview, commit, batch
  history with reversal where supported.

## Out of scope

Native XLSX parsing, scheduled imports, deleting records, matching
updates on anything other than the immutable code, direct table
writes under any mode.

## Acceptance Criteria

- [ ] Every loadable entity has a template generated from its
      validator; mapping profiles reusable.
- [ ] Master: single invalid row blocks batch, nothing written.
- [ ] Mass change previews field-level diffs; batch reversible.
- [ ] Transactional load posts through services, per-row idempotent,
      partial failure reported, reversal by compensation.
- [ ] Replay of same file returns original batch, imports nothing twice.
- [ ] Dependency order enforced; unknown reference fails validation.
- [ ] Bank details, CoA, VAT setup not loadable through this path.
- [ ] Issues use the one record model; src_row stable through
      recipes/dedupe; recipe changes audited per cell.
- [ ] Cross-file orphan checks run across a migration set; missing
      parent warns as skipped.
- [ ] Profile and cleanliness score shown before mapping; editing
      data/recipe/mapping invalidates validation.
- [ ] UI matches `DESIGN.md`; quality gates pass incl. migration
      round trip.
