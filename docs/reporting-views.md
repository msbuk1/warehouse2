# Reporting Views

Published by feature 21 (migration `20261215_0042_reporting_views_and_snapshots`)
as the approved read-model surface for the feature 22 query report writer
(ADR-0009: dedicated reporting role, read-only database role, row caps,
statement timeout, audit). Migration
`20261217_0046_reporting_views_business_columns` enriched all seven views
with business-readable columns (QRY-09) using `CREATE OR REPLACE VIEW`, so
existing column order and view grants are preserved. Migration
`20261229_0076_low_stock_reporting_view` rewrites `reporting_stock_balances`
with `CREATE OR REPLACE` (so column order and reporting-role grants survive) to
add `available` and `reorder_point`; its downgrade drops and recreates the view,
so rerun [`reporting-role.sql`](reporting-role.sql) after downgrading.
Migration
`20261217_0047_reporting_document_cubes` adds four document process cubes —
`reporting_sales_order_lines`, `reporting_purchase_order_lines`,
`reporting_goods_receipt_lines` and `reporting_shipment_lines` — as new views
at line/charge grain with the same business-readable conventions. Every view
also carries a `COMMENT ON VIEW` in the database with the same semantics
stated here.

## Conventions (apply to every view)

- **Business-readable columns and keys (QRY-09).** Every referenced party,
  product, account, warehouse/location, VAT code, lot and document is
  exposed by its business code and/or name alongside its UUID key, so
  business users can filter and display readable values without decoding
  GUIDs. UUID `*_id` columns and id-map columns (`dimension_value_ids`,
  `debit_note_ids`) remain for joins and dimension grouping; the
  query-writer schema marks them `is_key` and the visual builder hides them
  by default.

- **Grain level only.** No derived balances: open-balance logic lives once in
  application services (`sales/invoices/balances.py`, payments) and is
  deliberately not duplicated as a SQL open-balance view.
- **Posted records only.** Journal views include `POSTED` and `REVERSED`
  entries with a `status` column (reversal pairs net to zero; filter
  `is_closing` per report rules — trial balance/P&L exclude closing entries
  by default, R2R-41/R2R-59). Invoice document views exclude `VOID` outright.
  The 0047 document cubes (orders, receipts, shipments) keep every lifecycle
  status visible — including Planned, Cancelled, Reversed and Packed — with
  `status`/`status_label` so consumers decide what to filter.
- **`is_opening` marks cutover items** (feature 00 sets the flags): the VAT
  return excludes them (R2R-62), aged AR/AP includes them (aged like any
  item), sales/purchase analysis excludes them (they never hit
  revenue/expense).
- **Dimensions:** on journal lines `dimensions` is a JSONB object
  `{dimension_code: value_code}`, `dimension_value_ids` is
  `{dimension_code: value_id::text}` and `dimension_value_names` is
  `{dimension_code: dimension_value.name}`; all `{}` when the line carries
  no dimensions. Group by value **ID**, never by code (codes can be renamed).
  Sales-order and purchase-order LINE rows also expose their raw `dimensions`
  JSONB line snapshot (NULL on charge rows).
- Amounts are `NUMERIC(18,4)`; consumers round money per line to 2dp
  (R2R-40) and never recompute VAT from rates where a stored amount exists.

## Views

| View | Grain | Contents |
|---|---|---|
| `reporting_journal_lines` | One row per journal line | Entry (number, accounting/document dates, status, `is_closing`, source type/id, description, reversal entry numbers `reverses_journal_number`/`reversed_by_journal_number`) + line (account, debit, credit) + account snapshot (code, name, type, header/control flags) + dimension maps (`dimensions`, `dimension_value_ids`, `dimension_value_names`). |
| `reporting_account_daily_balances` | Account × accounting date | `total_debit`, `total_credit`, `line_count` and `account_name` over POSTED/REVERSED entries (closing entries included on their date — filter via `reporting_journal_lines.is_closing` when a closing-free series is required). |
| `reporting_sales_invoice_lines` | Invoice line ∪ charge row (`row_kind` LINE/CHARGE) | Header snapshot (dates, due date, status, invoice type, customer, AR control snapshot, `is_opening`, original invoice for credit notes) + line amounts/VAT snapshot; charge rows carry effective amount as `net_amount`, VAT recomputed at the snapshotted rate, charge description, and `posting_account_id` (revenue account on lines, resolved charge account on charges). Business columns (0046): `customer_code`/`customer_name`, `original_document_number`, `product_code`/`product_name` (NULL on charges), `vat_code`/`vat_code_name`, `posting_account_code`/`posting_account_name`, `ar_control_account_code`/`ar_control_account_name`. Link columns (0069): `sales_order_id`/`sales_order_number` from the invoice, and `shipment_id`/`shipment_number` for the shipment that the line or charge was invoiced from. They are NULL when there is none. |
| `reporting_purchase_invoice_lines` | Invoice line ∪ charge row (`row_kind`) | As sales, mirrored: supplier reference, AP control snapshot + due date (stamped at recording, backfilled by 0042; control is NULL when the journal credited several/no control accounts), `debit_note_ids` (JSONB array of debit notes raised against the invoice) and `debit_note_numbers` (ordered document numbers, 0046), `posting_account_id` (purchase-expense account on non-stock lines, NULL on stock lines which clear GRNI, resolved account on charges). Business columns (0046): `supplier_code`/`supplier_name`, `purchase_order_number`, `warehouse_code`/`warehouse_name`, `product_code`/`product_name` (NULL on charges), `vat_code`/`vat_code_name`, `posting_account_code`/`posting_account_name`, `ap_control_account_code`/`ap_control_account_name`. |
| `reporting_allocations` | One row per settlement event | Three-way union by `kind`: `PAYMENT_ALLOCATION` (shared payment aggregate, CASH or PARTY_CREDIT sourced), `CREDIT_NOTE_APPLICATION` (applied portion of non-VOID credit notes), `WRITE_OFF`. Reversed allocations keep `status = REVERSED` (open-balance consumers filter `ACTIVE`). `control_account_id` derives from the invoice snapshot, falling back to the payment snapshot (credit-note rows use the credit note's own AR snapshot). Business columns (0046): `party_code`/`party_name` (customer or supplier via `party_type`/`party_id`), `control_account_code`/`control_account_name`, `credit_note_number` (credit-note rows only). |
| `reporting_stock_balances` | Product × location (current) | `on_hand` and `allocated` stored separately + product SKU/description/WAC/category and location code/warehouse/type/`is_virtual`. `available` is `on_hand - allocated` and `reorder_point` is the nullable product × warehouse planning value, left joined by product and warehouse (feature 48, decision 21; migration 0076) — low-stock filters exclude NULL reorder points and compare `available` with `reorder_point`. Business columns (0046): `category_code`/`category_name`, `warehouse_code`/`warehouse_name`, `location_name`. Valuation is `on_hand × wac` (R2R-43). |
| `reporting_stock_movements` | One row per stock-log entry | Movement (type, signed delta, unit cost, lot) joined to its stock document header (number, type, status, lineage `source_type`/`source_id`, warehouse). Business columns (0046): `product_code`/`product_name`, `location_code`/`location_name`, `warehouse_code`/`warehouse_name`, `lot_number`, `serial_number`, `lot_expiry_date` (NULL when no lot). Reversed documents stay visible beside their POSTED reversal document. |
| `reporting_sales_order_lines` | Sales order line ∪ header charge (`row_kind` LINE/CHARGE, 0047) | Header repeated per row (document number, integer status + `status_label`, dates, reference, customer/warehouse codes and names, currency, header totals, `acknowledged_at`). LINE rows carry frozen product snapshot, UoM, price/discount/source, VAT snapshot, amounts, fulfilment status/counters and `dimensions`; CHARGE rows carry definition code/name, basis/applies_per/rate/basis_quantity, effective net/VAT/gross (VAT recomputed at snapshot rate), `account_role` and `posting_account_id/code/name` (NULL on LINE). All statuses incl. 10 Planned and 99 Cancelled stay visible (`status_label`); cancel/filter by status in consumers. |
| `reporting_purchase_order_lines` | Purchase order line ∪ header charge (`row_kind`, 0047) | Mirrors sales orders: purchase order header (document number, integer status + `status_label`, order date, reference, supplier/warehouse codes and names, `planned_po_id`/`planned_po_number`, currency, header totals) repeated per row. LINE rows carry frozen product snapshot, UoM, quantity/unit cost/discount, expected date, VAT snapshot, amounts, received/invoiced/closed counters and `dimensions`; CHARGE rows carry definition, basis/applies_per/rate/basis_quantity, effective net/VAT/gross, `account_role` and `posting_account_id/code/name`. All statuses incl. 10 Planned and 99 Cancelled stay visible. |
| `reporting_goods_receipt_lines` | Goods receipt line ∪ receipt charge (`row_kind`, 0047) | Header repeated per row (document number, status 30 Posted / 99 Reversed + `status_label`, receipt date, reference, purchase order number, supplier/warehouse codes and names, stock document number, totals, `is_reversed`/`reversed_at`). LINE rows carry PO-line link, frozen product snapshot, UoM, quantity/unit cost/`line_net_amount` (also `net_amount`; no VAT snapshot on receipt lines so VAT/gross NULL), ordered/before/after quantities, `is_stock_line`, location code/name, lot/serial/expiry snapshots and stock document line; CHARGE rows carry definition, basis/applies_per/rate/basis_quantity, effective net/VAT/gross, `account_role` and resolved posting account. Reversed receipts stay visible. |
| `reporting_shipment_lines` | Shipment line ∪ shipment charge (`row_kind`, 0047) | Header repeated per row (document number, PACKED/DISPATCHED status + `status_label`, dispatch date/at, carrier, tracking, sales order number, customer/warehouse codes and names, stock document number, COGS journal number). LINE rows carry SO line/allocation links, product code snapshot + master product name, product type, allocated/picked/shipped quantities, short-pick reason, scanned barcode, COGS unit cost and stock document line (no monetary snapshot, so net/VAT/gross NULL); CHARGE rows carry definition, basis/applies_per/rate/basis_quantity, effective net/VAT/gross, `account_role` and resolved posting account. Packed and dispatched shipments stay visible. |
| `reporting_customers` | One row per customer (generated) | Every Open field: `customer_id`/`customer_code`/`customer_name`, customer group, payment terms, credit limit and hold, currency, VAT and tax details, town, county, postcode and country, `is_active` and dates. |
| `reporting_suppliers` | One row per supplier (generated) | Every Open field: `supplier_id`/`supplier_code`/`supplier_name`, payment terms, lead time, delivery terms, currency, VAT and tax details, town, county, postcode and country, `is_active` and dates. |
| `reporting_products` | One row per product (generated) | Every Open field: `product_id`/`product_code`/`product_name`, `category_code`/`category_name` and `type_code`/`type_name` (ADR-0056: the raw `category_id`/`type_id` UUID columns are gone since migration 0081), units of measure, retail price and WAC, VAT code, lead time, weights and volume, tracking settings, `is_active` and dates. |

## Generated views (feature 40, INS-07)

The last three views, for customers, suppliers and products, are built from the
field catalogue (ADR-0051), not written by hand. Inactive records stay visible with `is_active`. Contact details, street
address lines, login names and the default company bank account are Restricted,
so they are never in these views.

After adding an Open field to a customer, supplier or product, with the database at the
current head, run this from `backend/`:

```
python -m app.domains.reporting.view_builder customer --revision <new> --down-revision <head>
```

It writes a migration for review. Existing columns keep their order and new ones
go last. Renaming or removing a column needs a migration written by hand. The
tests fail when a view and its declaration differ.

Sales orders, purchase orders and sales invoices declare their fields for the
record inspector only, and the command refuses them (ADR-0052). Their line views
are written by hand and hold part of the document's header. An Open field that
the line view leaves out, such as `payment_term_id`, `price_list_id` or
`exchange_rate`, shows in the inspector but cannot be queried or exported. To add
one, write a migration that puts the column at the end of the line view.

## Read-only reporting role (feature 22)

User SQL never runs as the application role. The dedicated
`warehouse2_reporting` login (`default_transaction_read_only = on`, 30s
`statement_timeout`, `SELECT` on the fourteen views above and nothing else) is
created by [`reporting-role.sql`](reporting-role.sql), run once per database
as `postgres` after migrations; grants must be re-applied after any migration
that creates or drops views. Migration 0047 creates the four new document
cubes, so the database upgrade alone does not grant them to the existing
role — rerun the GRANT block (or `reporting-role.sql`) after deploying 0047.
Migration 0046 upgraded with `CREATE OR REPLACE VIEW` (preserving grants),
but its downgrade, 0047's, 0069's and 0070's drop views — rerun the script after a
downgrade too. Its DSN lives in `WAREHOUSE2_REPORTING_DATABASE_URL`; when
unset the query writer is disabled gracefully (QRY-04).

## Out of scope for the views

- No open-balance, aged-bucket, or position derivations (application services
  own them; see Conventions).
- No party bank details, user/master-data internals, or audit data.
- Views expose posted, non-sensitive data only, per feature 21 spec.
