# Feature 00 — Opening Balances and Go-Live Cutover

**Depends on:** 03, 04, 05, 06, 06A, 07, 11, 17, 21
**Goal:** Load a reconciled opening position — trial balance, open AR/AP items and stock — once, prove it against the control accounts, and lock it at go-live.

**Rules:** R2R-60…R2R-64; R2R-65 (shared with 06)
**Gates:** none. ADR-0015 records the policy.

> Numbered 00 because it gates go-live, not because it is built first. It is implemented after the slices it writes through.

## Requirements

- **One cutover path.** Opening balances use a privileged, audited path separate from normal postings. It is open until cutover sign-off and locked afterwards. Reopening needs `cutover:reopen`, a reason and audit. The path is never available to ordinary finance roles.
- **Opening state.** A company-level cutover record holds the cutover accounting date (first day of the first live period), the status (`OPEN` or `SIGNED_OFF`), and the sign-off actor, timestamp and note. The first live period cannot close while cutover is `OPEN`.
- **Batches.** Each import is a batch: type (`TRIAL_BALANCE`, `AR`, `AP`, `STOCK`), file name, checksum, row count, status (`UPLOADED`, `VALIDATED`, `POSTED`, `DISCARDED`), uploader and timestamp. Posting is idempotent per batch; re-posting the same checksum returns the original result. A batch can be discarded before sign-off; discarding reverses what it posted.
- **CSV contract.** UTF-8 CSV with a header row; amounts as decimal strings with no currency symbols; dates as `YYYY-MM-DD`. Every row is validated and errors are returned with row number and field, so the file can be fixed and re-uploaded. Nothing posts until the whole batch validates. Excel files are accepted by save-as CSV; no native XLSX parsing.
- **Master-data mapping.** Legacy `tax_exempt=true` maps to partner default VAT code EXEMPT (R2R-85); opening masters arrive via feature 23, not new cutover batch types.
- **Opening trial balance.** Imports as one balanced journal with an `OPENING` flag and the cutover accounting date. Columns: account code, debit, credit, description. It must exclude the AR control, AP control and inventory control accounts; a file containing one is rejected with a message naming the account. Debits must equal credits or the file is rejected.
- **Opening AR items.** Columns: customer code, old invoice/reference, document date, due date, net, VAT, gross. Gross must equal net plus VAT. The gross outstanding posts `Dr AR / Cr Opening Balance`; no VAT is posted. A credit is a negative item. A part-paid item is loaded at its outstanding gross against its original due date. Duplicate customer + reference is rejected unless the earlier batch was discarded.
- **Opening AP items.** The same columns and rules for suppliers; the gross outstanding posts `Dr Opening Balance / Cr AP`. Purchase debit notes load as negative items.
- **No double VAT.** Opening items carry `is_opening` and the batch link, are excluded from every VAT return and from the AR/AP cutoffs, and their document date is used only for ageing and statements. Once live they can be allocated, paid, aged and chased like any other item.
- **Opening stock.** Columns: product SKU, warehouse code, location code, lot/serial where the product is tracked, quantity, unit cost. It posts an `IN` movement sourced from the opening batch through the stock engine, never by editing balances, and establishes the product's opening WAC. It does not run the receipt workflow and creates no GRNI.
- **Reconciliation gate.** Sign-off is blocked unless: the trial balance balanced; the AR detail equals the AR control line removed from it; the AP detail equals the AP control line removed from it; the stock detail value equals the inventory control line removed from it; and the Opening Balance account ends at zero. Differences are shown per account with the offending rows. The VAT cross-check (opening VAT against the VAT control balance) is reported but does not block.
- **Opening Balance account.** A company-level system account resolved through 06A. It is not selectable on ordinary journals and must be zero after cutover.
- **Journal CSV import.** General capability owned by 06 and reused here: account, debit, credit, description, optional dimension. The file must balance and validate against the chart and an open period; a successful import creates one posted journal, never a draft; errors are per row and nothing posts.
- **Permissions.** `cutover:view`, `cutover:import`, `cutover:signoff`, `cutover:reopen`. Sign-off and reopen require re-authentication and are audited.
- **UI:** a cutover workspace showing the checklist (trial balance, AR, AP, stock, reconciliations, sign-off), upload and validation panels, per-row errors, the reconciliation summary and the opening balance summary. Use the master-data and transactional-document patterns in `DESIGN.md`.
- **Out of scope:** native XLSX parsing, scheduled imports, importing history that is not an open balance, and migrating documents that are already settled.

## Technical Implementation Steps

1. Create `backend/app/domains/cutover/` with models, schemas, services and routes. Use the shared CSV reader and import-batch primitives from feature 01; do not add a second parser.
2. Add models: `CutoverState` (singleton per company; date, status, sign-off fields), `OpeningBatch` (type, file name, checksum, row count, status, uploader, timestamps, error JSON), and `OpeningBatchRow` only if row-level audit is needed; otherwise store errors as JSON on the batch. Add `is_opening` and `opening_batch_id` to sales and purchase invoices, with indexes that keep VAT and cutoff queries fast.
3. Add one Alembic revision; keep it reversible. Seed the Opening Balance system account through 06A rather than hard-coding a code.
4. Implement the use cases: `UploadOpeningBatch`, `ValidateOpeningBatch`, `PostOpeningBatch`, `DiscardOpeningBatch`, `GetCutoverReconciliation`, `SignOffCutover`, `ReopenCutover`. Each batch type has one validator and one posting service; no route writes tables.
5. Trial balance posting calls the feature 06 journal service with the `OPENING` flag and the cutover date. AR and AP posting call the invoice aggregates through a dedicated `record_opening_item` command that writes the invoice, its summary line, the gross control entry and no VAT line. Stock posting calls the feature 07 stock engine with an `IN` movement, the opening batch as source, and the unit cost as receipt cost.
6. Enforce the guards: reject control accounts in the trial balance, reject unbalanced files, reject a second post of the same batch, reject closing the first live period while cutover is `OPEN`, and block sign-off on any reconciliation difference.
7. Add endpoints under `/api/v1/cutover`: `GET /state`, `POST /batches`, `GET /batches`, `GET /batches/{id}`, `POST /batches/{id}/validate`, `POST /batches/{id}/post`, `DELETE /batches/{id}`, `GET /reconciliation`, `POST /signoff`, `POST /reopen`. Add `POST /api/v1/journals/import` to feature 06. Use `Idempotency-Key` on every write.
8. Add the cutover workspace and batch detail screens, plus the opening balance summary and reconciliation report. Show row errors against the uploaded file; never silently drop a row.
9. Add tests:
   - `test_R2R_60_opening_import_locked_after_signoff`
   - `test_R2R_60_cutover_reopen_requires_permission_and_reason`
   - `test_R2R_60_first_live_period_cannot_close_before_signoff`
   - `test_R2R_61_opening_trial_balance_must_balance`
   - `test_R2R_61_opening_trial_balance_rejects_control_accounts`
   - `test_R2R_61_opening_trial_balance_posts_one_journal`
   - `test_R2R_62_opening_ar_posts_gross_without_vat`
   - `test_R2R_62_opening_ap_posts_gross_without_vat`
   - `test_R2R_62_opening_item_excluded_from_vat_return`
   - `test_R2R_62_opening_item_aged_from_original_due_date`
   - `test_R2R_62_part_paid_opening_item_loads_outstanding_amount`
   - `test_R2R_62_opening_item_can_be_allocated_after_go_live`
   - `test_R2R_63_ar_detail_must_equal_control`
   - `test_R2R_63_ap_detail_must_equal_control`
   - `test_R2R_63_stock_value_must_equal_inventory_control`
   - `test_R2R_63_opening_balance_account_must_be_zero`
   - `test_R2R_64_opening_stock_posts_in_movement_and_sets_wac`
   - `test_R2R_64_opening_stock_is_not_a_receipt`
   - `test_R2R_65_journal_import_must_balance`
   - `test_R2R_65_journal_import_returns_row_errors`
   - `test_R2R_65_journal_import_posts_no_drafts`
10. Add property tests for gross = net + VAT and for reconciliation totals, plus a browser check of the cutover workspace and the error report.

## Acceptance Criteria

- [ ] Opening imports are available only through the cutover path, are audited, and are locked after sign-off.
- [ ] The trial balance posts as one balanced journal and rejects control accounts.
- [ ] AR and AP items post their gross outstanding with no VAT posting and are excluded from VAT returns and cutoffs.
- [ ] Opening items age from their original due dates and can be paid and allocated normally after go-live.
- [ ] Opening stock posts through the stock engine as an `IN` movement and sets the opening WAC.
- [ ] Sign-off is blocked until AR, AP and stock detail agree with the control accounts and the Opening Balance account is zero.
- [ ] The first live period cannot close before cutover sign-off.
- [ ] Every import reports errors by row and posts nothing until the batch is valid.
- [ ] Journal CSV import creates posted journals and never drafts.
- [ ] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration round trip.
