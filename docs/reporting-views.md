# Reporting Views

Published by feature 21 (migration `20261215_0042_reporting_views_and_snapshots`)
as the approved read-model surface for the feature 22 query report writer
(ADR-0009: dedicated reporting role, read-only database role, row caps,
statement timeout, audit). Every view also carries a `COMMENT ON VIEW` in
the database with the same semantics stated here.

## Conventions (apply to every view)

- **Grain level only.** No derived balances: open-balance logic lives once in
  application services (`sales/invoices/balances.py`, payments) and is
  deliberately not duplicated as a SQL open-balance view.
- **Posted records only.** Journal views include `POSTED` and `REVERSED`
  entries with a `status` column (reversal pairs net to zero; filter
  `is_closing` per report rules — trial balance/P&L exclude closing entries
  by default, R2R-41/R2R-59). Document views exclude `VOID` outright.
- **`is_opening` marks cutover items** (feature 00 sets the flags): the VAT
  return excludes them (R2R-62), aged AR/AP includes them (aged like any
  item), sales/purchase analysis excludes them (they never hit
  revenue/expense).
- **Dimensions** (journal lines only): `dimensions` is a JSONB object
  `{dimension_code: value_code}` and `dimension_value_ids` is
  `{dimension_code: value_id::text}`; both `{}` when the line carries no
  dimensions. Group by value **ID**, never by code (codes can be renamed).
- Amounts are `NUMERIC(18,4)`; consumers round money per line to 2dp
  (R2R-40) and never recompute VAT from rates where a stored amount exists.

## Views

| View | Grain | Contents |
|---|---|---|
| `reporting_journal_lines` | One row per journal line | Entry (number, accounting/document dates, status, `is_closing`, source type/id, description) + line (account, debit, credit) + account snapshot (code, name, type, header/control flags) + dimension maps. |
| `reporting_account_daily_balances` | Account × accounting date | `total_debit`, `total_credit`, `line_count` over POSTED/REVERSED entries (closing entries included on their date — filter via `reporting_journal_lines.is_closing` when a closing-free series is required). |
| `reporting_sales_invoice_lines` | Invoice line ∪ charge row (`row_kind` LINE/CHARGE) | Header snapshot (dates, due date, status, invoice type, customer, AR control snapshot, `is_opening`, original invoice for credit notes) + line amounts/VAT snapshot; charge rows carry effective amount as `net_amount`, VAT recomputed at the snapshotted rate, charge description, and `posting_account_id` (revenue account on lines, resolved charge account on charges). |
| `reporting_purchase_invoice_lines` | Invoice line ∪ charge row (`row_kind`) | As sales, mirrored: supplier reference, AP control snapshot + due date (stamped at recording, backfilled by 0042; control is NULL when the journal credited several/no control accounts), `debit_note_ids` (JSONB array of debit notes raised against the invoice), `posting_account_id` (purchase-expense account on non-stock lines, NULL on stock lines which clear GRNI, resolved account on charges). |
| `reporting_allocations` | One row per settlement event | Three-way union by `kind`: `PAYMENT_ALLOCATION` (shared payment aggregate, CASH or PARTY_CREDIT sourced), `CREDIT_NOTE_APPLICATION` (applied portion of non-VOID credit notes), `WRITE_OFF`. Reversed allocations keep `status = REVERSED` (open-balance consumers filter `ACTIVE`). `control_account_id` derives from the invoice snapshot, falling back to the payment snapshot (credit-note rows use the credit note's own AR snapshot). |
| `reporting_stock_balances` | Product × location (current) | `on_hand` and `allocated` stored separately (available derived by consumers) + product SKU/description/WAC/category and location code/warehouse/type/`is_virtual`. Valuation is `on_hand × wac` (R2R-43). |
| `reporting_stock_movements` | One row per stock-log entry | Movement (type, signed delta, unit cost, lot) joined to its stock document header (number, type, status, lineage `source_type`/`source_id`, warehouse). Reversed documents stay visible beside their POSTED reversal document. |

## Read-only reporting role (feature 22)

User SQL never runs as the application role. The dedicated
`warehouse2_reporting` login (`default_transaction_read_only = on`, 30s
`statement_timeout`, `SELECT` on the seven views above and nothing else) is
created by [`reporting-role.sql`](reporting-role.sql), run once per database
as `postgres` after migrations; grants must be re-applied after any migration
that recreates the views. Its DSN lives in `WAREHOUSE2_REPORTING_DATABASE_URL`;
when unset the query writer is disabled gracefully (QRY-04).

## Out of scope for the views

- No open-balance, aged-bucket, or position derivations (application services
  own them; see Conventions).
- No party bank details, user/master-data internals, or audit data.
- Views expose posted, non-sensitive data only, per feature 21 spec.
