# Feature 06D — Accounting Dimensions

**Depends on:** 04, 05, 06, 06A
**Goal:** Provide a generic accounting-dimension registry, default resolution and journal-line capture so every posting can be analysed by department, cost centre or project without a schema change.

**Rules:** DIM-01…DIM-08; X-06, X-20, X-21
**Gates:** none. ADR-0019 records the policy.

## Requirements

- **Registry.** A dimension has a unique code and name. A value has a unique code within its dimension, a name and an active flag. Values are flat in v1. A value used by a posted journal cannot be deleted or have its code changed; deactivate it. New values start with no history.
- **Journal capture.** Each posted journal line stores at most one value per dimension in `JournalLineDimension`: journal line, dimension, value, dimension code, value code, and the resolution source (`LINE`, `SOURCE_LINE`, `SOURCE_HEADER`, `MASTER`, `DEFAULT`). Unique per journal line and dimension. Immutable after posting; corrections reverse.
- **Required dimensions.** A dimension declares `required_for`: `NONE`, `PL_ONLY` or `ALL`. Posting rejects a line missing a required dimension and names the dimension and the line. Control and balance-sheet accounts are not forced by default.
- **Resolution order.** Explicit line value, source document line, source document header, master-record default, dimension default. First match wins. The resolved value and its source are stored on the journal line. A default never overwrites an explicit value.
- **Master defaults.** Customers and suppliers carry default dimension values for AR/AP lines; products and warehouses carry defaults for stock lines. They are visible on the master record, like the effective account, and edited in the same permissioned form.
- **Amendment (DIM-04 inheritance).** `product_category` and `customer_group` are also dimension-default owners: when a product or customer has no default of its own, resolution inherits its category/group default via `DimensionResolutionService.master_default_value_id` (precedence product, product_category, customer, customer_group, supplier, warehouse; suppliers and warehouses are own-only). End-to-end inheritance proof waits until a true posting document exists: when sales/purchase invoice posting lands (features 17/11), add an integration test proving per-line resolution — revenue/inventory lines inherit product->category defaults and AR/AP control lines inherit customer->group / supplier defaults on the posted journal's `JournalLineDimension` rows (source `MASTER`); the service-level tests are the unit proof until then and no fake document aggregate is invented earlier.
- **Document map.** Sales order, purchase order, receipt, shipment, invoice, credit note and stock adjustment lines carry a dimension map validated against the active registry. Downstream documents copy the map; the journal snapshots it into `JournalLineDimension`. Manual journals capture dimensions directly. The map is stored as a typed JSON snapshot; posted journals use the relational table.
- **Overrides.** Changing a resolved value on a document line requires `accounting:dimension:override`, a reason and audit. The override is sticky and is not replaced by a later default.
- **Validation.** Unknown dimension or value, an inactive value, a value from another dimension and more than one value per dimension are rejected with the line and field.
- **Reporting.** Trial balance, P&L and account analysis filter and group by any dimension. Unassigned lines appear as a separate bucket, and the dimensioned totals reconcile to the undimensioned report.
- **Permissions.** `accounting:dimension:view/edit`, `accounting:dimension:value:view/edit`, `accounting:dimension:override`.
- **UI:** dimension list and value maintenance; default-dimension panels on customer, supplier, product and warehouse forms; a dimension panel on journal entry and document lines showing the resolved value and source, with an override action. Use the master-data and journal-entry patterns in `DESIGN.md`.
- **Out of scope:** dimension hierarchies and roll-ups, dimension-level budgets, per-dimension security.

## Technical Implementation Steps

1. Create `backend/app/domains/finance/dimensions/` with models, schemas, services and routes.
2. Add models: `Dimension` (unique code, name, `required_for`, default value, active), `DimensionValue` (dimension, unique code, name, active) and `JournalLineDimension` (journal line, dimension, value, dimension and value codes, source). Add a unique key on `(journal_line_id, dimension_id)` and checks for the `required_for` enum.
3. Add a `DimensionDefaultsMixin` for customer, supplier, product and warehouse: a nullable relation to the default value per dimension. Add the columns to those tables in 06D's migration; the owning features keep their write paths and expose the fields on their forms. Keep the migration reversible.
4. Implement `DimensionRegistry` and `DimensionResolutionService.resolve(context)` where the context carries the explicit map, source line and header maps, the master record and the dimension default. Return the value and source per dimension; never let a caller re-implement the order.
5. Implement `DimensionValidationService` for the required-dimension check and for validating a document map. Call it from the journal posting service in feature 06 and from the document commands in 09, 10, 11, 15, 16, 17 and 20.
6. Implement `DimensionedLineMixin` with a typed JSONB `dimensions` column and helpers to read, validate and copy the map. Document line tables mount the mixin; do not create a polymorphic dimension table.
7. Add endpoints: `GET/POST/PATCH /api/v1/dimensions`, `GET/POST/PATCH /api/v1/dimensions/{id}/values`, `GET /api/v1/dimensions/effective` (resolution preview for a document line). Extend journal and document payloads with the dimension map. Use `ETag` and `Idempotency-Key`.
8. Add the dimension screens, the master default panels and the shared dimension panel. Show the resolved source; make an override require a reason.
9. Add tests:
   - `test_DIM_01_dimension_and_value_codes_are_unique`
   - `test_DIM_01_used_value_is_deactivated_not_deleted`
   - `test_DIM_02_journal_line_has_at_most_one_value_per_dimension`
   - `test_DIM_02_posted_dimension_is_immutable`
   - `test_DIM_03_required_dimension_blocks_posting`
   - `test_DIM_03_balance_sheet_account_is_not_forced`
   - `test_DIM_04_resolution_order_first_match_wins`
   - `test_DIM_04_default_never_overwrites_explicit_value`
   - `test_DIM_05_document_map_copies_to_downstream_documents`
   - `test_DIM_05_journal_snapshots_the_map_with_source`
   - `test_DIM_06_override_requires_permission_and_reason`
   - `test_DIM_07_dimensioned_totals_reconcile`
   - `test_DIM_07_unassigned_lines_appear_as_a_bucket`
   - `test_DIM_08_used_value_cannot_change_code`
10. Add property tests for resolution and reconciliation, a concurrency test for posting with required dimensions, and a browser check of the dimension panel and journal entry.

## Acceptance Criteria

- [x] Dimensions and values are unique, deactivatable and never deleted once used.
- [x] A journal line carries at most one value per dimension and the rows are immutable after posting.
- [x] A required dimension blocks posting and names the missing dimension and line.
- [x] Resolution follows the fixed order and stores the source; defaults never overwrite explicit values.
- [x] Document lines carry a validated map, downstream documents copy it and journals snapshot it. (Mixin + copy helpers shipped; document line tables land in features 09–20.)
- [x] Overrides require permission, a reason and audit.
- [x] Reports filter and group by dimension, and dimensioned totals reconcile to the undimensioned report. (Totals service proven; report screens land in feature 21.)
- [x] UI shows the resolved value and source on journal and document lines; master forms show defaults.
- [x] Quality gates pass, including the migration round trip.
