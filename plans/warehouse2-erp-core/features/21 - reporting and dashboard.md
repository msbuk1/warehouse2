# Feature 21 — Reporting and Dashboard

**Depends on:** 06, 06A, 07, 11, 12, 13, 17, 18, 19, 20
**Goal:** Provide read-only financial and operational reports, a KPI dashboard and asynchronous exports from posted records only.

**Rules:** R2R-38…R2R-44, R2R-59, R2R-62, R2R-81, DIM-07; X-23; P2P-24; P2I-15; X-19
**Gates:** none. DEC-15 (operational close after shipped and invoiced) is recorded in ADR-0039 and DEC-28 (invoice date tax point) in ADR-0044.

## Requirements

- **Read-only and posted only.** Every report reads from posted journals and posted subledger
  documents. Voided, cancelled and reversed source records are excluded; posted reversal entries are
  included. Reports never write business tables.
- **Filters.** Financial reports support an as-of date and a posted-journal-only filter, and are
  paginated. Long exports run as asynchronous jobs.
- **Dimensions.** Every financial report filters and groups by any accounting dimension from feature
  06D. Unassigned lines form their own bucket, and the dimensioned totals must reconcile to the
  undimensioned report (DIM-07).
- **Trial balance and P&L.** Both derive from posted journals. The trial balance must balance and
  show debit/credit totals per account. The P&L groups by account type and supports the period and
  as-of date. The P&L and the standard trial balance exclude closing entries by default. A separate
  post-closing trial balance includes them, and the report UI exposes the include/exclude choice
  explicitly. Closing entries carry a `CLOSING` marker in the journal and report lists.
- **Aged AR and AP.** Buckets are based on due date versus as-of date: Current, 1–30, 31–60, 61–90,
  91–120, 120+. Aged receivables and payables group by the snapshotted control account from
  feature 06A; totals reconcile to the control accounts in the trial balance.
- **Inventory valuation.** `SUM(quantity_on_hand × product WAC)` across locations at the report
  date. Negative quantities are included only when negative stock is permitted, and the negative
  valuation is called out separately.
- **VAT return.** UK boxes: Box 1 output VAT on sales, Box 4 input VAT on purchases, Box 5 net
  payable, Box 6 net sales and Box 7 net purchases. Credit notes reduce the relevant boxes in their
  issue period, not the original invoice period. Voided invoices are excluded. Opening-balance items
  are excluded: their VAT was declared before cutover (R2R-62). Line VAT is rounded
  per line to 2 decimals; invoice totals are the sum of line VAT. The return exports as a CSV with
  the period, filing due date, boxes 1–9 and the figures behind them, for the accountant or bridging
  software. The system does not submit to HMRC in v1 and stores no HMRC credentials (R2R-81).
- **Operational reports.** Stock on hand, allocated, available, on order and projected shown
  separately (P2I-15). Purchase-order status and open quantities. Sales-order fulfilment and
  backorders. Supplier performance derived from posted receipts, invoices and returns: on-time
  delivery, fill rate, price variance, rejection/return rate; read-only (P2P-24). The stock
  report includes derived `committed` among its quantities (P2I-15); optionally, a dormant/
  no-movement stock report gives read-only visibility and never auto-deactivates anything.
- **Dashboard.** A KPI strip and charts built from the same read models as the reports. The Classic
  theme uses distinct hues for KPIs and the AS/400 theme uses ink levels, per `DESIGN.md`.
- **Exports.** CSV exports are asynchronous `202` jobs with a status endpoint and a download link.
  Export files contain only the columns the user is permitted to see.
- **Audit.** Report runs that expose financial data and every export job are audited with actor,
  parameters and timestamp. Reports themselves remain read-only.
- **Reporting views.** Publish an explicit list of approved reporting views that feature 22 uses.
  Views expose posted, non-sensitive data only.
- **UI:** report launcher, parameter forms, results grid with totals, chart panels, export status,
  and a dashboard with the KPI strip. Use the table, density and print rules in `DESIGN.md`.

## Technical Implementation Steps

1. Add the reporting read models and SQL views over posted journals, invoices, payments, stock
   balances and movements, purchase orders and supplier performance. Name and document every view;
   this list is the input to feature 22. Do not query operational tables directly from report code.
2. Add one Alembic revision for any materialised helper views or indexes; keep it reversible.
3. Implement the report services: trial balance, P&L, aged AR, aged AP, inventory valuation, VAT
   return, stock position, PO status, SO fulfilment and supplier performance. Each takes an as-of
   date and optional filters and returns paginated rows plus totals. The trial balance and P&L
   filter `is_closing = false` by default; the post-closing trial balance includes closing entries.
4. Implement the dashboard endpoints from the same services; no duplicate calculations. Apply the
   Classic KPI hues and AS/400 ink levels from `DESIGN.md`.
5. Implement the VAT return export: one CSV per period with the period, filing due date, boxes 1–9
   and the underlying figures, generated from the same calculation service as the screen and audited.
5. Implement the export job: `202 Accepted`, job row, background worker, status endpoint and
   permission-filtered columns. Audit every job. Enforce a row and time limit.
6. Implement permissions such as `reports:financial:view`, `reports:operational:view`,
   `reports:export` and `reports:audit:view`. Sensitive columns are omitted or masked.
7. Build the frontend report launcher, parameter forms, grids and dashboard. Follow the print rules
   in `DESIGN.md`; no right-click or overflow menus in v1.
8. Add tests:
   - `test_R2R_38_vat_rates_are_effective_dated_and_snapshotted`
   - `test_R2R_39_vat_return_boxes_are_correct`
   - `test_R2R_39_credit_note_reduces_vat_in_issue_period`
   - `test_R2R_62_vat_return_excludes_opening_items`
   - `test_R2R_81_vat_return_export_matches_boxes`
   - `test_DIM_07_pnl_groups_by_dimension`
   - `test_R2R_40_vat_is_rounded_per_line`
   - `test_R2R_41_reports_use_posted_records_only`
   - `test_R2R_41_reversed_source_is_excluded_and_reversal_is_included`
   - `test_R2R_41_closing_entries_excluded_from_profit_and_loss`
   - `test_R2R_41_closing_entries_excluded_from_standard_trial_balance`
   - `test_R2R_59_post_closing_trial_balance_includes_closing_entries`
   - `test_R2R_42_aging_buckets_use_due_date`
   - `test_R2R_43_inventory_valuation_uses_on_hand_times_wac`
   - `test_R2R_43_negative_valuation_is_called_out`
   - `test_R2R_44_financial_reports_support_as_of_date`
   - `test_R2R_44_exports_are_asynchronous_jobs`
   - `test_X_23_reports_are_paginated_and_read_only`
   - `test_P2P_24_supplier_performance_is_derived_and_read_only`
   - `test_P2I_15_stock_report_shows_all_quantities_separately`
   - `test_X_19_report_exports_are_audited`
9. Add a reconciliation test proving aged AR/AP totals equal the control-account balances and the
   trial balance balances. Add a browser check of the dashboard and a report with export.

## Acceptance Criteria

- [ ] All reports read posted records only and support an as-of date where financial.
- [ ] Trial balance balances; P&L groups by account type; both exclude closing entries by default.
- [ ] A post-closing trial balance includes closing entries and is visibly distinct.
- [ ] Aged AR/AP use the defined buckets and group by control account, reconciling to the ledger.
- [ ] Inventory valuation is on-hand × WAC with negative quantities called out.
- [ ] VAT boxes 1/4/5/6/7 are correct, with credit notes in their issue period, voids and opening items excluded.
- [ ] The VAT return exports with the period, due date and boxes 1–9 from the same calculation as the screen; no HMRC submission or credentials exist in v1.
- [ ] Financial reports filter and group by dimension; dimensioned totals reconcile to the undimensioned report.
- [ ] Operational reports show on-hand, allocated, available, on-order and projected separately.
- [ ] Supplier performance is derived and read-only.
- [ ] The dashboard uses the Classic KPI hues and AS/400 ink levels from `DESIGN.md`.
- [ ] Exports are asynchronous `202` jobs, permission-filtered and audited.
- [ ] An approved reporting-view list exists for feature 22.
- [ ] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration
      round trip.
