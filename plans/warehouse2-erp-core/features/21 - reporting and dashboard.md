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
- **Dashboard.** A KPI strip and charts built from the same read models as the reports. The active
  COBALT or PETROL theme uses its distinct measured KPI accents (`primary-text`, `info`, `warning`,
  `success`) and chart ramp per `DESIGN.md`.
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
   active COBALT or PETROL KPI accents and chart ramp from `DESIGN.md`.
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

- [x] All reports read posted records only and support an as-of date where financial.
- [x] Trial balance balances; P&L groups by account type; both exclude closing entries by default.
- [x] A post-closing trial balance includes closing entries and is visibly distinct.
- [x] Aged AR/AP use the defined buckets and group by control account, reconciling to the ledger.
- [x] Inventory valuation is on-hand × WAC with negative quantities called out.
- [x] VAT boxes 1/4/5/6/7 are correct, with credit notes in their issue period, voids and opening items excluded.
- [x] The VAT return exports with the period, due date and boxes 1–9 from the same calculation as the screen; no HMRC submission or credentials exist in v1.
- [x] Financial reports filter and group by dimension; dimensioned totals reconcile to the undimensioned report.
- [x] Operational reports show on-hand, allocated, available, on-order and projected separately.
- [x] Supplier performance is derived and read-only.
- [x] The dashboard uses the COBALT and PETROL KPI accents and chart ramps from `DESIGN.md`.
- [x] Exports are asynchronous `202` jobs, permission-filtered and audited.
- [x] An approved reporting-view list exists for feature 22.
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration
      round trip.

## Implementation note (2026-12-15)

Built in six chunks (schema → GL reports → aged + VAT → operational +
dashboard → exports/worker → frontend), informed by competitor research in
`docs/02-reviews/2026-12-15-reporting-competitor-research.md`. Catalogue
deltas agreed with the product owner beyond the original spec: balance sheet
with a computed current-year-earnings equity line, prior-year comparatives on
P&L/BS, drill-through to existing screens, sales/purchase revenue analysis
(margin deferred), dormant stock, and a fixed real-data dashboard (cash-flow
statement deferred). Semantics are recorded honestly: GL reports are true
as-at; aged reports bucket current balances by due date against the chosen
date (reconciliation to the trial balance is claimed only at today);
valuation is current-dated and labelled (R2R-43 clarified in the model —
historical WAC is not stored). Dimensions follow DIM-07 (trial balance, P&L,
balance sheet and account analysis), narrowing this spec's "every financial
report" wording. `is_opening` flags and AP due-date/control snapshots were
added in migration `20261215_0042` (opening items: excluded from VAT and
analysis, included in aged). The seven `reporting_*` views are published in
`docs/reporting-views.md` for feature 22. Permission catalogue
`2026-12-13.12`.

## Implementation note addendum (2026-12-17)

All seven `reporting_*` views gained business-readable columns (codes, names,
document numbers, lot/serial details, dimension value names, debit-note
numbers) in migration `20261217_0046_reporting_views_business_columns`
(QRY-09), applied with `CREATE OR REPLACE VIEW` so existing column order and
reporting-role grants are preserved. `docs/reporting-views.md` documents the
added columns.

## Implementation note addendum 2 (2026-12-17)

Migration `20261217_0047_reporting_document_cubes` adds four new approved
line/charge-grain document cubes: `reporting_sales_order_lines`,
`reporting_purchase_order_lines`, `reporting_goods_receipt_lines` and
`reporting_shipment_lines` (QRY-09 business columns + UUID keys; all document
statuses including cancelled/reversed/packed stay visible). Existing
`warehouse2_reporting` grants do not cover new views until
`docs/reporting-role.sql` is re-run; `docs/reporting-views.md` documents the
cubes.

## Implementation note addendum 3 (2026-12-20)

COBALT and PETROL each support light and dark modes, with COBALT as the default
theme and dark as the default mode. The dashboard KPI accents (`primary-text`,
`info`, `warning`, `success`) and five-hue chart ramps follow the active
theme's tokens in `DESIGN.md`. Backend theme preferences accept only NULL,
`cobalt` or `petrol`. Migration `20261220_0051` maps existing non-null
preferences to `cobalt` and applies the constraint.

## Implementation note addendum 4 (2026-12-27)

Feature 38 (ADR-0050) replaces COBALT and PETROL. Key figures are now plain cards,
and every theme uses the measured COBALT chart sets, as `DESIGN.md` describes.
