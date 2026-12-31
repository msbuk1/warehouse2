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
at line/charge grain with the same business-readable conventions. Migration
`20261231_0082_reporting_views_natural_keys` (issue 198) then removed every
UUID column from all fourteen views and appended the rate, base-total and
document fields listed per view below; because columns were removed, every
view is dropped and recreated in both directions and the reporting-role
grants are reapplied by the migration. Migration
`20261231_0083_reporting_budget_supplier_price_views` (issue 199) adds
three more hand-written views on the same natural-key terms —
`reporting_budgets`, `reporting_supplier_items` and
`reporting_price_lists` — and grants them to the reporting role itself
when the role exists. Every view also carries a `COMMENT ON VIEW` in the
database with the same semantics stated here.

## Conventions (apply to every view)

- **Natural keys only (QRY-09, issue 198).** No view exposes a UUID column
  or an `*_ids` id-map. Every referenced party, product, account,
  warehouse/location, VAT code, lot and document is identified by its
  business code and/or name, and document rows are joined by
  `document_number` plus `line_number` (line links that used to be UUIDs
  carry a `*_line_number` companion, such as `purchase_order_line_number` or
  `stock_document_line_number`). `debit_note_numbers` stays as the ordered
  document numbers of the debit notes on a purchase invoice; the matching
  `debit_note_ids` map is gone. With no opaque keys left, the query-writer
  schema marks no column `is_key` and the visual builder hides nothing by
  default.
- **Grain level only.** No derived balances: open-balance logic lives once in
  application services (`sales/invoices/balances.py`, payments) and is
  deliberately not duplicated as a SQL open-balance view.
- **Posted records only.** Journal views include `POSTED` and `REVERSED`
  entries with a `status` column (reversal pairs net to zero; filter
  `is_closing` per report rules — trial balance/P&L exclude closing entries
  by default, R2R-41/R2R-59). Invoice document views exclude `VOID` outright.
  The 0047 document cubes (orders, receipts, shipments) keep every lifecycle
  status visible — including Planned, Cancelled, Reversed and Packed — with
  `status`/`status_label` so consumers decide what to filter. The three
  issue-199 views do the same: budgets keep DRAFT, ACTIVE and ARCHIVED
  versions under `budget_status`, supplier items and price lists keep
  deactivated rows under `is_active`/`price_list_is_active`.
- **`is_opening` marks cutover items** (feature 00 sets the flags): the VAT
  return excludes them (R2R-62), aged AR/AP includes them (aged like any
  item), sales/purchase analysis excludes them (they never hit
  revenue/expense).
- **Dimensions:** on journal lines `dimensions` is a JSONB object
  `{dimension_code: value_code}` and `dimension_value_names` is
  `{dimension_code: dimension_value.name}`; both are `{}` when the line
  carries no dimensions. Group by value **code** (codes can be renamed, so
  treat the name as a label). Sales-order and purchase-order LINE rows also
  expose their raw `dimensions` JSONB line snapshot (NULL on charge rows).
- Amounts are `NUMERIC(18,4)`; consumers round money per line to 2dp
  (R2R-40) and never recompute VAT from rates where a stored amount exists.
- **Rates and base totals:** the two order cubes and both invoice views
  repeat the header `exchange_rate` and `rate_source` and the five `*_base`
  totals (`line_net_total_base`, `line_vat_total_base`,
  `charge_net_total_base`, `charge_vat_total_base`, `grand_total_base`) on
  every row. They are the source tables' stored GBP twins — never sum them
  across the rows of one document.

## Views

| View | Grain | Contents |
|---|---|---|
| `reporting_journal_lines` | One row per journal line | Entry (journal number, accounting/document dates, status, `is_closing`, source type, description, reversal entry numbers `reverses_journal_number`/`reversed_by_journal_number`) + line (line number, debit, credit) + account snapshot (code, name, type, header/control flags) + dimension maps (`dimensions`, `dimension_value_names`). |
| `reporting_account_daily_balances` | Account × accounting date | `total_debit`, `total_credit`, `line_count`, `account_code` and `account_name` over POSTED/REVERSED entries (closing entries included on their date — filter via `reporting_journal_lines.is_closing` when a closing-free series is required). |
| `reporting_sales_invoice_lines` | Invoice line ∪ charge row (`row_kind` LINE/CHARGE) | Header snapshot (document number, dates, due date, status, invoice type, customer code/name, AR control code/name, `is_opening`, original document number for credit notes, `exchange_rate`, `rate_source`, `*_base` totals) + line amounts/VAT snapshot (product code/name NULL on charges, VAT code/name, posting account code/name); `sales_order_number` and `shipment_number` link each row to its order and shipment (NULL when there is none). |
| `reporting_purchase_invoice_lines` | Invoice line ∪ charge row (`row_kind`) | As sales, mirrored and identified by document number + line number: supplier reference, supplier/warehouse codes and names, AP control code/name + due date (stamped at recording, backfilled by 0042; control is NULL when the journal credited several/no control accounts), `purchase_order_number`, `debit_note_numbers` (ordered document numbers), `exchange_rate`, `rate_source`, `*_base` totals, product/VAT/posting-account codes and names. |
| `reporting_allocations` | One row per settlement event | Three-way union by `kind`: `PAYMENT_ALLOCATION` (shared payment aggregate, CASH or PARTY_CREDIT sourced), `CREDIT_NOTE_APPLICATION` (applied portion of non-VOID credit notes), `WRITE_OFF`. Reversed allocations keep `status = REVERSED` (open-balance consumers filter `ACTIVE`). Rows are identified by `invoice_document_number`, `payment_document_number` and `credit_note_number`, with `party_code`/`party_name` (customer or supplier via `party_type`) and `control_account_code`/`control_account_name`. |
| `reporting_stock_balances` | Product × location (current) | Identified by `product_code` + `location_code`: `on_hand` and `allocated` stored separately + product SKU/description/WAC/category code and name and location code/warehouse code and name/type/`is_virtual`. `available` is `on_hand - allocated` and `reorder_point` is the nullable product × warehouse planning value, left joined by product and warehouse (feature 48, decision 21; migration 0076) — low-stock filters exclude NULL reorder points and compare `available` with `reorder_point`. Valuation is `on_hand × wac` (R2R-43). |
| `reporting_stock_movements` | One row per stock-log entry | Movement (type, signed delta, unit cost) joined to its stock document header (number, type, status, source type, warehouse code/name), identified by document number + `stock_document_line_number` with product code/name, location code/name and lot/serial/expiry snapshots. Reversed documents stay visible beside their POSTED reversal document. |
| `reporting_sales_order_lines` | Sales order line ∪ header charge (`row_kind` LINE/CHARGE, 0047) | Header repeated per row (document number, integer status + `status_label`, dates, reference, customer/warehouse codes and names, currency, header totals, `exchange_rate`, `rate_source`, `*_base` totals, `fulfilment_method_code`/`fulfilment_method_name`, `acknowledged_at`). LINE rows carry frozen product snapshot, UoM, price/discount/source, VAT snapshot, amounts, fulfilment status/counters and `dimensions`; CHARGE rows carry definition code/name, basis/applies_per/rate/basis_quantity, effective net/VAT/gross (VAT recomputed at snapshot rate), `account_role` and `posting_account_code`/`posting_account_name` (NULL on LINE). All statuses incl. 10 Planned and 99 Cancelled stay visible (`status_label`); cancel/filter by status in consumers. |
| `reporting_purchase_order_lines` | Purchase order line ∪ header charge (`row_kind`, 0047) | Mirrors sales orders: purchase order header (document number, integer status + `status_label`, order date, reference, supplier/warehouse codes and names, `planned_po_number`, currency, header totals, `exchange_rate`, `rate_source`, `*_base` totals, `header_incoterm_code`/`header_incoterm_version`/`header_incoterm_location`, `goods_in_instructions`) repeated per row. LINE rows carry frozen product snapshot, UoM, quantity/unit cost/discount, `price_source`, `supplier_part_number`, line `incoterm_code`/`incoterm_version`/`incoterm_location`, expected date, VAT snapshot, amounts, received/invoiced/closed counters and `dimensions`; CHARGE rows carry definition, basis/applies_per/rate/basis_quantity, effective net/VAT/gross, `account_role` and `posting_account_code`/`posting_account_name`. All statuses incl. 10 Planned and 99 Cancelled stay visible. |
| `reporting_goods_receipt_lines` | Goods receipt line ∪ receipt charge (`row_kind`, 0047) | Header repeated per row (document number, status 30 Posted / 99 Reversed + `status_label`, receipt date, reference, purchase order number, supplier/warehouse codes and names, stock document number, totals, `is_reversed`/`reversed_at`). LINE rows carry `purchase_order_line_number`, frozen product snapshot, UoM, quantity/unit cost/`line_net_amount` (also `net_amount`; no VAT snapshot on receipt lines so VAT/gross NULL), ordered/before/after quantities, `is_stock_line`, location code/name, lot/serial/expiry snapshots and `stock_document_line_number`; CHARGE rows carry definition, basis/applies_per/rate/basis_quantity, effective net/VAT/gross, `account_role` and resolved posting account code/name. Reversed receipts stay visible. |
| `reporting_shipment_lines` | Shipment line ∪ shipment charge (`row_kind`, 0047) | Header repeated per row (document number, PACKED/DISPATCHED status + `status_label`, dispatch date/at, carrier, tracking, sales order number, customer/warehouse codes and names, stock document number, COGS journal number). LINE rows carry `sales_order_line_number`, product code snapshot + master product name, product type, allocated/picked/shipped quantities, short-pick reason, scanned barcode, COGS unit cost and `stock_document_line_number` (no monetary snapshot, so net/VAT/gross NULL); CHARGE rows carry definition, basis/applies_per/rate/basis_quantity, effective net/VAT/gross, `account_role` and resolved posting account code/name. Packed and dispatched shipments stay visible. |
| `reporting_customers` | One row per customer (generated) | Every Open field except the ID fields kept out of the view (issue 198): `customer_code`/`customer_name`, customer group code/name, payment term code/name, credit limit and hold, currency, VAT and tax details, town, county, postcode and country, `is_active` and dates. The record inspector still reads the customer's own fields, IDs included (INS-01..07). |
| `reporting_suppliers` | One row per supplier (generated) | Every Open field except the ID fields kept out of the view (issue 198): `supplier_code`/`supplier_name`, payment term code/name, lead time, delivery terms (`incoterm_code`/`incoterm_version`/`incoterm_location`), currency, VAT and tax details, town, county, postcode and country, `is_active` and dates. |
| `reporting_products` | One row per product (generated) | Every Open field except the ID fields kept out of the view (issue 198): `product_code`/`product_name`, `category_code`/`category_name` and `type_code`/`type_name` (the raw `category_id`/`type_id` UUID columns are gone since migration 0081), unit-of-measure codes/names, retail price and WAC, VAT code, lead time, weights and volume, tracking settings, `is_active` and dates. |
| `reporting_budgets` | Budget line (budget × account × period × dimensions, 0083) | Fiscal year by `fiscal_year_name` and its start/end dates and `fiscal_year_status` (the source table has no code), `version_number`, `budget_name` and `budget_status` (DRAFT/ACTIVE/ARCHIVED all visible — filter for the active plan), `account_code`/`account_name`/`account_type`, period by `period_number` and its start/end dates and `period_status` (periods carry no name or label), and `amount` in the stored debit-positive sign (R2R-77: budgeted income on a REVENUE account is negative). `dimensions` is `{dimension_code: value_code}`, `dimension_value_names` is `{dimension_code: dimension_value.name}` and `dimension_names` is `{dimension_code: dimension.name}` — all `{}` when the line carries no dimensions. Budgets with no lines have no rows. |
| `reporting_supplier_items` | One row per (supplier, product) pair (0083) | `supplier_code`/`supplier_name` and `product_code`/`product_name`, then `supplier_part_number`, the agreed price `unit_cost` in `currency_code` (GBP today; NULL when none was recorded), `lead_time_days`, `moq`, `order_multiple` (blank means use the general value, SIT-02), `is_default`, the row's own delivery-terms override (`incoterm_code`/`incoterm_version`/`incoterm_location`, NULL when it has none) and `is_active`. |
| `reporting_price_lists` | One row per price point (`row_kind` BASE/BREAK, 0083) | `price_list_name`, `customer_code`/`customer_name` (NULL on a general list; a set pair names the one customer-specific structure), `valid_from`/`valid_to` from the effective range (NULL is unbounded), `product_code`/`product_name`, and the price point itself: BASE rows carry `minimum_quantity` 1 with the base `unit_price` for quantity 1, BREAK rows carry the break `minimum_quantity` and its `unit_price`. Prices are in the list `currency_code`; `prices_include_tax` says whether they are gross or net. Deactivated lists stay visible under `price_list_is_active`. |

## Generated views (feature 40, INS-07)

The last three views, for customers, suppliers and products, are built from the
field catalogue (ADR-0051), not written by hand. Inactive records stay visible with `is_active`. Contact details, street
address lines, login names and the default company bank account are Restricted,
so they are never in these views.

An Open field whose own column is a UUID is kept out of the generated view by
marking its field declaration `in_view=False` in the field catalogue: the
linked record's code and name still appear, the field still shows in the
record inspector, and only the raw UUID column is missing from the view
(issue 198). ID fields are marked this way for customers, suppliers and
products, so the generated views carry no UUID columns at all.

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
the line view leaves out, such as `payment_term_id` or `price_list_id`, shows
in the inspector but cannot be queried or exported. (The rate and base-total
header fields, and the purchase-order and sales-order fields listed above,
were added by migration `20261231_0082`.) To add one, write a migration that
puts the column at the end of the line view.

## Read-only reporting role (feature 22)

User SQL never runs as the application role. The dedicated
`warehouse2_reporting` login (`default_transaction_read_only = on`, 30s
`statement_timeout`, `SELECT` on the seventeen views above and nothing else) is
created by [`reporting-role.sql`](reporting-role.sql), run once per database
as `postgres` after migrations; grants must be re-applied after any migration
that creates or drops views. Migration 0047 creates the four new document
cubes, so the database upgrade alone does not grant them to the existing
role — rerun the GRANT block (or `reporting-role.sql`) after deploying 0047.
Migration 0046 upgraded with `CREATE OR REPLACE VIEW` (preserving grants),
but its downgrade, 0047's, 0069's, 0070's and 0082's drop views — rerun the script after a
downgrade too (0082 reapplies the grants itself in both directions when the
role exists; 0083 grants its three new views the same way). Its DSN lives in `WAREHOUSE2_REPORTING_DATABASE_URL`; when
unset the query writer is disabled gracefully (QRY-04).

## Out of scope for the views

- No open-balance, aged-bucket, or position derivations (application services
  own them; see Conventions).
- No party bank details, user/master-data internals, or audit data.
- Views expose posted, non-sensitive data only, per feature 21 spec.
