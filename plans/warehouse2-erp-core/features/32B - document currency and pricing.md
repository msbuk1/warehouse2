# Feature 32B — Document currency and pricing (feature 32, slices 2+3)

**Status:** AMENDED — Matt's nine answers recorded in section 16; implementation on this branch behind the section 15 feature flag (off by default).
**Parent:** [32 — Multi-Currency](32 - multi-currency.md), build order slices 2 and 3 (combined by design, per the 26 Dec plan: "feature 32 slices 2–3 combined design").
**Predecessor:** [32A — currency reference and rate feed](32A - currency reference and rate feed.md) — merged.
**Decisions:** [ADR-0048](../../../docs/adr/0048-multi-currency-base-gl.md) D1, D2, D4, D5, D8, D9; [ADR-0043](../../../docs/adr/0043-price-variance-to-ppv.md); [ADR-0044](../../../docs/adr/0044-vat-tax-point-invoice-date.md); feature 32 rules FX-01, FX-02, FX-04, FX-05, FX-10, FX-11.
**Drafted:** 2026-12-27.

## 1. Scope

### 1.1 Slice 2 — document currency plumbing (sales, then purchasing/GRNI)

**In scope**

1. Document headers keep `currency_code` and gain `exchange_rate`, `rate_source`,
   `forward_contract_ref` (FX-04).
2. Rate resolution at document creation (FX-04): base currency → rate 1 and
   `rate_source` NULL; otherwise the rate for the document date, with the feed's
   7-day look-back; no rate → 422.
3. Manual/forward override on the header: permission-gated, audit-logged,
   warned beyond tolerance against the feed, locked once set (FX-04).
4. Base-currency twin totals on document headers, frozen at posting, so
   net/VAT/gross exist in FC and base. Every existing GBP row is unchanged.
5. Posting converts at the header rate; journal lines stay base-currency only
   (FX-01, ADR-0048 D1).
6. Purchasing: GRNI accrues at the receipt-date rate, the purchase invoice
   converts at the invoice-date rate (tax point, ADR-0044), and the difference
   splits into a price element (PPV) and a rate element (new `FX_REALISED`
   determination role) — FX-05, ADR-0043.
7. Minor-unit-aware rounding for document-currency amounts (FX-11).
8. API fields, permission elevation, audit events, one migration, rule-ID tests.

**Out of scope:** allocation realised FX (slice 4), FC bank accounts and
transfers (slice 5), revaluation and close guard (slice 6), credit and
commitment limits (slice 7), reporting-view versioning and aged listings
(slice 8), UI screens beyond the API fields, and currency on `shipment` /
`stock_document` (stock documents are internal movements; WAC is base-only).

### 1.2 Slice 3 — pricing

**In scope**

1. `price_list` gains `currency_code` and `prices_include_tax` (FX-10, ADR-0048 D8).
2. Tax-inclusive line derivation: gross is the promise, net derived at the tax
   point, the rounding penny lands in VAT (D8).
3. An order warns when the resolved price list's currency differs from the
   document currency — never a silent conversion (ADR-0048 rejects
   convert-at-order).
4. A reprice-from-base tool in bulk maintenance (D8, FX-10), with an optional
   price-point rounding ladder for tax-inclusive (RRP) lists.
5. API, audit, migration, tests.

**Out of scope:** automatic conversion between price-list currencies; a
per-line tax-inclusive flag (D8 says never per-line); discount changes —
`discount.discount_pct` is a percentage and is currency-agnostic.

## 2. What exists today (verified 2026-12-27)

**Document headers and their currency column**

| table | how `currency_code` arrives |
|---|---|
| `sales_order`, `purchase_order`, `goods_receipt` | inherited from `DocumentMixin` (`platform/models.py:321`), which also emits `currency_code ~ '^[A-Z]{3}$'` through `document_table_args` |
| `sales_invoice`, `sales_return` (`sales/invoices/models.py:113`, `:495`) | own column, `default="GBP"` |
| `purchase_invoice` (`purchasing/invoices/models.py:80`), `purchase_return`, `debit_note` (`purchasing/returns/models.py:74`, `:347`) | own column, `default="GBP"` |
| `shipment`, `stock_document`, every line and charge table | none — header currency applies |

- Creation hard-codes GBP today: `sales/orders/services.py:463`,
  `sales/invoices/services.py:464`, `purchasing/orders/services.py:484`,
  `purchasing/invoices/services.py:404`, `purchasing/receiving/services.py:409`,
  `purchasing/returns/services.py:296` and `:324`. `sales/invoices/services.py:716`
  already copies the source document's currency when a return is raised.
- No document anywhere carries `exchange_rate`, `rate_source` or
  `forward_contract_ref`.
- `Money` is `NUMERIC(18,4)`; line net/VAT/gross round to 2 dp
  `ROUND_HALF_UP` and document totals are the sum of the rounded lines
  (`platform/money.py`, X-02/X-03/X-06).
- `ACCOUNT_ROLES` (`finance/ledger/models.py:55`, 22 roles) has no FX role;
  `SYSTEM_ACCOUNTS` (`finance/ledger/service.py:64`, 16 accounts) has no
  exchange-difference account.
- GRNI clearing: `purchasing/invoices/services.py:780` computes
  `grni_amount = round_line_money(quantity * grn_line.unit_cost)`, PPV posts at
  `:1175`, and the comment at `:1243` records "stock lines clear GRNI at
  receipt net and post the signed price [difference] to PPV".
- Tax point is the invoice date (ADR-0044 / DEC-28); the line VAT rate comes
  from `VatRateService` via `_resolve_line_vat`
  (`sales/invoices/services.py:1391`).
- `price_list` holds only `id`, `customer_id`, `name` — no currency, no
  tax-inclusive flag. `price_list_product.unit_price` and
  `price_list_break.unit_price` are `Money`.
- `PricingService.resolve` (`sales/pricing/service.py:974`) is the single
  resolution entry point (O2C-15); `line_total = round(qty × unit_price ×
  (1 − discount/100), 2)` (O2C-14).
- Scopes in play: `sales:pricing:view` / `sales:pricing:edit`,
  `accounting:currency:view` / `accounting:currency:edit`;
  `PERMISSION_CATALOGUE_VERSION = "2026-12-26.17"`.
- `PATCH` exists on sales and purchase orders; invoices, receipts and returns
  are create-only (no update route), so their rate is fixed at issue by construction.
- Migration head `20261226_0056`. Existing FX tests: 8 in
  `backend/app/tests/finance/test_currency.py`.

## 3. Design decisions

### 3.1 Slice 2

| # | Decision | Alternative rejected |
|---|---|---|
| D-B1 | Add the three rate columns to `DocumentMixin` and mirror them into the five headers that already replicate `currency_code`, so all eight headers match. | A `document_currency` side table — a second write path for data the header owns, and every read would join. |
| D-B2 | `exchange_rate` is `NUMERIC(28, 12)`, the same type as `exchange_rate.rate` (32A D-E). A rate is not money. | `Money(18,4)` — contradicts FX-02 "stored full precision" and would diverge from the rate table's own type. |
| D-B3 | `rate_source` is nullable `String(10)` with `CHECK (rate_source IN ('FEED','MANUAL','FORWARD'))`; NULL means "base currency, no conversion". | A fourth literal `'BASE'` — FX-04 names exactly three sources, and 32A D-I has no rate row for GBP, so `FEED` would be a lie. |
| D-B4 | Resolution order at creation: base currency → `(1, NULL)`; else `exchange_rate(currency, document_date)`; else walk back up to 7 days (the window the feed covers); else 422 `missing_exchange_rate`. Never look forward, never silently use today's rate. | Falling back to the latest available rate — moves a document's base value without anyone choosing it, and breaks the FRS 102 s.30 date rule (D4). |
| D-B5 | Lock: `currency_code`, `exchange_rate`, `rate_source`, `forward_contract_ref` are immutable once `posted_at` is set (invoices, receipts, returns) or the order is acknowledged (sales) / issued (purchase). Orders keep their `PATCH` until then; invoices and receipts are create-only already. | A per-document status table of editable states — duplicates state machines the services already own. |
| D-B6 | Store base twin totals on document **headers only**; line amounts stay in document currency. | `_base` on every line and charge row (~31 header columns becomes ~150) — no consumer needs line-level base, and it stays exactly derivable because the header rate is snapshotted. |
| D-B7 | Two conversion rules: **A** for ordinary totals, `X_base = round(X_fc ÷ header_rate)` (corrected: was ×, see section 16 / PR note); **B** for stock-valued totals (`inventory_total`, `ppv_total`), converted at the rate the stock was receipted at, because inventory is non-monetary and fixed at receipt (FX-05). | One uniform rule — would restate stock at the invoice date and break WAC. |
| D-B8 | New determination roles `FX_REALISED`, seeded to system account `5180` "Exchange Differences" (EXPENSE), and `FX_UNREALISED`, seeded to `5185` "Unrealised Exchange Differences" (EXPENSE) now per answer 7; a pure rate movement never lands in `PURCHASE_PRICE_VARIANCE`, and `FX_UNREALISED` has no caller until slice 6 revaluation. | Sending the whole GRNI difference to PPV — a document with no price change at all would still move PPV. Deferring `FX_UNREALISED` to slice 6 — answer 7 says there is no issue seeding it now. |
| D-B9 | Minor-unit-aware rounding: document-currency amounts round to that currency's `minor_units` (FX-11); base amounts stay at 2 dp for GBP. For GBP nothing changes, so the slice keeps GBP-only behaviour identical. | Rounding everything to 2 dp — wrong for JPY (0 dp) and BHD (3 dp), which FX-11 names in the test matrix. |

### 3.2 Slice 3

| # | Decision | Alternative rejected |
|---|---|---|
| D-P1 | `price_list` gains `currency_code String(3) NOT NULL DEFAULT 'GBP'` (FK → `currency.code`) and `prices_include_tax Boolean NOT NULL DEFAULT false`. | Currency on `price_list_range` — ranges are date windows of a single list, and one list has one currency. Deriving it from the customer — a general list (`customer_id IS NULL`) has no customer. |
| D-P2 | One stored price per row: `unit_price` holds the **gross** when `prices_include_tax`, the **net** otherwise. The bulk grid displays both columns and the flag decides which is editable. | Two stored columns — redundant, and they drift the moment either is edited directly. |
| D-P3 | Tax-inclusive derivation (D8): `gross = round(qty × unit_price × (1 − discount/100))`, `net = round(gross / (1 + rate/100), 2)`, `vat = gross − net`. The rounding penny lands in VAT. A 0 %/exempt line gives `net = gross`, `vat = 0`. | `vat = round(net × rate, 2)` then `gross = net + vat` — the gross moves, and the gross is the promise. |
| D-P4 | Currency mismatch on an order is a **warning**, never a conversion and never a silent relabel: the response carries `currency_mismatch` and the resolved list's currency. Invoice issue then refuses (422) unless the line carries an explicit document-currency override price. | Auto-converting at order — rejected outright by ADR-0048 ("customer prices move daily, quotes meaningless, margin drifts silently"). Warn-only end-to-end — leaves a EUR price posted as GBP. See Q5. |
| D-P5 | Reprice-from-base: `POST /api/v1/price-lists/{id}/reprice` with `dry_run`. Source is the base-currency price list of the same scope; `new_price = base_price × rate` (rate is FC per £1, so it multiplies); rounding per D-B9. An optional retail ladder tail (`price_point_rounding`, e.g. `0.99`) snaps each repriced shelf price within its major unit, accepted only for tax-inclusive (RRP) lists per answer 1; a trade list rounds to minor units. Products or breaks with no base counterpart are skipped and reported, never zeroed. | Repricing from the list's own current values — that is not "from base" and cannot introduce a currency change. |
| D-P6 | No new permission scopes: an explicit rate/currency override additionally requires `accounting:currency:edit`, and reprice reuses `sales:pricing:edit`. | A new `accounting:document:currency:edit` — one caller, and the catalogue version would bump for no separation of duty gained. See Q6. |

## 4. Schema

### 4.1 Document header rate columns (8 tables)

| column | type | notes |
|---|---|---|
| `exchange_rate` | `Numeric(28, 12)` null | FC per £1 (FX-02). NULL only for base-currency documents |
| `rate_source` | `String(10)` null | `CHECK (rate_source IN ('FEED','MANUAL','FORWARD'))` |
| `forward_contract_ref` | `String(50)` null | set only when `rate_source = 'FORWARD'` |

Via `DocumentMixin`: `sales_order`, `purchase_order`, `goods_receipt`.
Mirrored into the five headers that already copy `currency_code`:
`sales_invoice`, `sales_return`, `purchase_invoice`, `purchase_return`,
`debit_note`.

A table-level `CHECK` cannot read `company_currency_setting` (it is a row, not
a constant), so "base currency ⇒ rate 1 and source NULL" is enforced in the
service and pinned by tests rather than by a constraint. See Q3.

### 4.2 Base twin totals

Each header total gains a `<name>_base` twin of type `Money`, `NOT NULL`,
backfilled to the document value during the migration — safe because every
existing row is GBP at rate 1.

| table | columns added |
|---|---|
| `sales_order`, `sales_invoice`, `purchase_order`, `purchase_invoice` | `line_net_total_base`, `line_vat_total_base`, `charge_net_total_base`, `charge_vat_total_base`, `grand_total_base` (5 × 4 = 20) |
| `goods_receipt` | `receipt_net_total_base` (1) |
| `purchase_return`, `debit_note` | `net_total_base`, `vat_total_base`, `grand_total_base`, `inventory_total_base`, `ppv_total_base` (5 × 2 = 10) |

Total: 31 columns (`sales_return` has no totals of its own — it takes only the
rate columns, so it is excluded from the count). `inventory_total_base` and
`ppv_total_base` follow rule B
(D-B7): they convert at the receipt rate snapshotted on the linked goods
receipt, not at the return's own header rate.

### 4.3 `price_list`

| column | type | notes |
|---|---|---|
| `currency_code` | `String(3)` not null | FK → `currency.code` `ON DELETE RESTRICT`, default `'GBP'`, `CHECK ~ '^[A-Z]{3}$'` |
| `prices_include_tax` | `Boolean` not null | default `false` |

Index: `ix_price_list_currency_code` on `currency_code` (FK columns are not
indexed automatically, and the reprice source lookup in §8 filters on it).
`price_list` is reference-sized, so this is convention and correctness rather
than a measured access path.

No change to `price_list_range`, `price_list_product`, `price_list_break` or
`discount`.

## 5. Rate resolution, override and lock

`DocumentCurrencyService` (new, in `app/domains/finance/currency/conversion.py`)
is the one write path for these four fields, called from each document service
— routes and integrations call use cases; nothing writes tables directly.

1. **Resolve** per D-B4 and return `(rate, source)`.
2. **Override** — an explicit `exchange_rate` (with `rate_source` `MANUAL` or
   `FORWARD`) or an explicit `currency_code` is accepted only when the actor
   holds `accounting:currency:edit` in addition to the route's normal scope;
   otherwise 403. `FORWARD` requires `forward_contract_ref`; `FEED` cannot be
   supplied by a client (it is the resolver's own label).
3. **Tolerance warning (FX-04)** — compare the chosen rate with
   `exchange_rate(currency, document_date)` when a feed row exists. Beyond
   `FX_RATE_TOLERANCE_PCT` (module constant, 5 %, see Q8) the response carries
   `rate_feed_variance_pct`; the warning is advisory and never blocks.
4. **Lock (D-B5)** — the service refuses a change with 409 once the document
   has left its pre-commitment state.

## 6. Conversion and posting

### 6.1 Sales

The invoice posts in base: revenue = `line_net_total_base`, VAT =
`line_vat_total_base`, AR = `grand_total_base`. `journal_line` gains no
currency column and no dual amount (FX-01, D1). The sterling VAT figure the
HMRC return needs is `line_vat_total_base`; the document-currency VAT is what
prints on the invoice.

### 6.2 Purchasing — GRNI, PPV and the rate element (FX-05)

Today a stock purchase invoice clears GRNI at the receipt cost and posts the
signed difference to PPV. With two dates and two rates the difference has two
causes, and they must not share an account:

```
receipt_FC = qty × grn_line.unit_cost          # already computed, services.py:780
invoice_FC = net_amount
PPV_base   = (invoice_FC − receipt_FC) ÷ r_invoice     # price element, at the invoice rate (corrected: was ×)
FX_base    = receipt_FC × (1 ÷ r_invoice − 1 ÷ r_receipt)  # rate element on the amount already booked (corrected: was ×)

Dr GRNI     receipt_FC ÷ r_receipt             # (corrected: was ×)
Dr PPV      PPV_base
Dr/Cr FX    FX_base                    # role FX_REALISED, account 5180
Cr AP       invoice_FC ÷ r_invoice             # (corrected: was ×)
```

Debits = `invoice_FC ÷ r_invoice` (corrected: was ×, see section 16 / PR note),
which is exactly the credit — the identity holds algebraically for any rates
(`receipt_FC / r_receipt + PPV + FX == document_FC / r_document`) and is pinned
by `test_FX_05_grni_clearing_splits_ppv_and_fx_realised`. A purchase order and
invoice in the same currency with the same rate give `FX_base = 0` and reduce
to today's behaviour, so GBP-only posting is unchanged.

Purchase returns and debit notes mirror the rule: the inventory credit keeps
its receipt-rate base value, the AP movement converts at the return's own
rate, and the rate element posts to `FX_REALISED` with the sign set by the
posting direction.

### 6.3 Inventory

`inventory_total_base` and every COGS amount convert at the receipt rate and
are never restated (FX-05: stock cost fixed at receipt). WAC stays base-only.

## 7. Pricing resolution and tax-inclusive lines

- `PricingService.resolve` keeps its signature. `PricingResolution` gains
  `price_list_currency_code: str | None` and `prices_include_tax: bool`, so
  the caller can warn (D-P4) and derive without a second lookup.
- Order services compare `price_list_currency_code` with the header
  `currency_code` and attach `currency_mismatch`; no price is converted.
- When `prices_include_tax` is true the resolved `unit_price` is gross and
  `platform/money.py` gains `vat_from_gross(gross, rate)` implementing D-P3.
  The discount (O2C-13, highest match, never stacked) applies to the gross
  first, then net is derived from the discounted gross.
- The tax point stays the invoice date (ADR-0044), so the rate used for the
  derivation is the one `_resolve_line_vat` already selects.

## 8. Reprice-from-base

`POST /api/v1/price-lists/{id}/reprice`, scope `sales:pricing:edit`, requires
`Idempotency-Key` and `If-Match` on the list's `version`.

Request: `{ "rate": "…", "rate_date": "YYYY-MM-DD", "dry_run": true, "price_point_rounding": "0.99" }`
(`price_point_rounding` is optional — see below).

1. `rate` omitted → resolve per D-B4 against `rate_date` (default today);
   422 `missing_exchange_rate` if none.
2. Source list = the price list denominated in the base currency with the same
   scope (same `customer_id`, or general when general); 422
   `no_base_price_list` when absent.
3. For every `price_list_product` and `price_list_break` in the target list,
   find the matching base row: `new_price = base_price × rate`, rounded per
   D-B9. No base match → skipped with a reason, never zeroed.
4. Response: `{updated, skipped: [{product_id, reason}], rate, rate_source,
   dry_run}`. `dry_run` reports the same numbers and writes nothing.

**Optional price-point rounding.** The request may carry `price_point_rounding`
— a retail ladder tail such as `0.99` or `0.49` — which snaps each repriced
shelf price to that tail within its major unit, ties rounding away from zero,
and is refused (422) unless the target price list is tax-inclusive: RRP lists
only, per answer 1; a trade list rounds to minor units. It is optional: omitted
means plain minor-unit rounding.

Audit: `sales.price_list_repriced` with rate, source and counts.

## 9. API

| Method | Path | Change |
|---|---|---|
| POST / PATCH | existing document create and update routes (orders) | accept optional `currency_code`, `exchange_rate`, `rate_source`, `forward_contract_ref`; create-only routes (invoices, receipts, returns) accept them at creation |
| GET | existing document routes | return the four rate fields plus `<total>_base` twins and `base_currency_code` |
| POST | `/api/v1/price-lists/{id}/reprice` | new (§8) |
| GET / POST / PATCH | `/api/v1/price-lists` | carry `currency_code` and `prices_include_tax` |
| POST | `/api/v1/pricing/preview` | becomes currency- and tax-inclusive-aware; returns `price_list_currency_code` and `prices_include_tax` |

Money serialises as an exact Decimal string throughout (32A convention).

## 10. Permissions and audit

- No new scopes under D-P6, so `PERMISSION_CATALOGUE_VERSION` stays
  `2026-12-26.17`. If Q6 goes the other way it bumps to `.18` and the
  catalogue-version tests follow.
- Elevation: `accounting:currency:edit` is required for any explicit rate or
  currency override on a document (§5.2) and is already FINANCE-only and not
  MFA-gated.
- Audit actions: `finance.document_currency_updated` (entity type = the
  document table, before/after the four fields),
  `sales.price_list_currency_changed`, `sales.price_list_repriced`. Journal
  posting audit is untouched.

## 11. Migration and fixtures

- `backend/alembic/versions/20261227_0060_document_currency_and_pricing.py`;
  `revision = "20261227_0060"`, `down_revision = "20261227_0059"` (Jan's
  feature 39 `20261227_0059` took that number when main moved; this migration
  was renumbered `0058` → `0059` → `0060` as main advanced past it).
  Adds 24 rate columns, 31 base twin columns and the two `price_list` columns;
  backfills each `_base` twin from its document value (valid: every existing
  row is GBP at rate 1); seeds system accounts `5180` (`FX_REALISED`) and
  `5185` (`FX_UNREALISED`) with their company-default determination rules.
  `downgrade()` drops the columns and deletes the accounts/rules in reverse
  order — no table is dropped, so the round trip is a pure column and seed
  operation.
- No new tables, so `MASTER_DATA_TABLES` is unchanged.
- **Backfill mechanics.** The 31 `_base` columns are added, backfilled with a
  single `UPDATE … SET x_base = x` per table (valid for every existing row,
  which is GBP at rate 1), then left `NOT NULL`. PostgreSQL adds a column with
  a default without rewriting the table, but the `UPDATE` does rewrite it, so
  each document table is rewritten once. These tables are small for the target
  segment; a deployment holding a large document history should run the
  backfill in batches, and that is flagged here rather than discovered in
  production.
- Test fixture: the existing `seed_currency_defaults` plus
  `exchange_rate` rows for the currencies under test.
- Run `alembic downgrade base` then `upgrade head` against `warehouse2_test`.

## 12. Tests (rule IDs per feature 32)

(18 tests are named here; the design PR's note said 17 — the list is the authority.)

`backend/app/tests/finance/test_document_currency.py` (new):

- `test_FX_04_document_rate_defaults_from_feed_on_document_date`
- `test_FX_04_document_rate_walks_back_seven_days_then_422`
- `test_FX_04_forward_rate_override_is_locked_and_audited`
- `test_FX_04_rate_override_requires_currency_edit_scope` — 403 without it
- `test_FX_04_rate_warns_beyond_feed_tolerance`
- `test_FX_01_journal_lines_stay_base_currency` — an FC invoice posts; every
  `journal_line` amount equals the header's `_base` twin and no currency field
  exists on the line
- `test_FX_05_grni_clearing_splits_ppv_and_fx_realised` — the §6.2 identity
- `test_FX_05_inventory_converts_at_receipt_rate_not_invoice_rate`
- `test_FX_02_base_twin_totals_equal_fc_divided_by_rate`
- `test_FX_11_jpy_line_rounds_to_zero_minor_units`
- `test_gbp_documents_unchanged_by_slice_two` — a GBP document's totals and
  journals are byte-identical to the pre-slice values; runs at the default
  feature-flag state (§15) and is the flag-off pin for GBP behaviour
- `test_multi_currency_flag_off_rejects_non_base_currency_and_pricing` — the
  §15 gate itself: flag off **and every seeded currency activated**, so
  activation cannot be mistaken for the gate — a document create with
  `currency_code: "EUR"` → 422 `multi_currency_disabled`, a price list saved
  with a non-base currency or `prices_include_tax: true` → 422, reprice →
  422, and no `exchange_rate` row is read or written

`backend/app/tests/pricing/test_currency_pricing.py` (new):

- `test_FX_10_price_list_carries_currency_and_tax_inclusive_flag`
- `test_FX_10_tax_inclusive_line_penny_lands_in_vat`
- `test_FX_10_order_warns_when_list_currency_differs`
- `test_FX_10_invoice_issue_refuses_mismatched_list_currency`
- `test_FX_10_reprice_from_base_rounds_and_reports_skips`
- `test_FX_10_reprice_dry_run_writes_nothing`

Affected-area run locally (`backend/scripts/test_affected.py`: ledger,
purchasing, sales, pricing, currency, migration modules plus the invariant
set); full suite in CI.

## 13. Files

**New**

- `backend/app/domains/finance/currency/conversion.py`
- `backend/alembic/versions/20261227_0060_document_currency_and_pricing.py`
- `backend/app/tests/finance/test_document_currency.py`
- `backend/app/tests/pricing/test_currency_pricing.py`

**Changed**

- `backend/app/domains/platform/models.py` (`DocumentMixin`),
  `platform/money.py` (`vat_from_gross`)
- Document models: `sales/orders`, `sales/invoices`, `purchasing/orders`,
  `purchasing/receiving`, `purchasing/invoices`, `purchasing/returns`
- Document services and schemas for the same six modules
- `purchasing/invoices/services.py` (GRNI split, §6.2)
- `finance/ledger/models.py` (`ACCOUNT_ROLES`),
  `finance/ledger/determination.py` (`ROLE_METADATA`, `GENERIC_DEFAULTS`),
  `finance/ledger/service.py` (`SYSTEM_ACCOUNTS`)
- `sales/pricing/{models,schemas,service,routes}.py`
- `app/domains/identity/policy.py` only if Q6 adds a scope

## 14. Questions for the reviewer

The questions are now answered in section 16 (Matt, 27 December); they are kept here for reference.

1. **Price-point rounding** — the phrase appears once, in the feature 32
   requirement ("reprice-from-base at a chosen rate with price-point
   rounding"), and nowhere else in the repo. Do you mean rounding to the
   target currency's minor units (what D-B9 does), or a retail ladder such as
   `.99` / `.49`? The design assumes minor units; a ladder would be an
   option on the reprice payload.
2. **Base totals: stored or derived?** D-B6 stores header twins (31 columns).
   Deriving them on read as `fc ÷ header_rate` (corrected: was ×, see
   section 16 / PR note) would avoid the migration
   entirely, because the header rate is snapshotted and therefore stable.
   Stored values make the aged-AR/TB tie-outs exact and cheap; derived values
   keep the schema small. A third option is a `GENERATED ALWAYS AS` column,
   which would guarantee the identity with no backfill and no write path —
   but rule B (stock-valued totals at the receipt rate, D-B7) cannot be
   expressed from the header row alone, so the two rules would coexist as one
   stored and one computed column. Which do you want?
3. **Rate columns are nullable rather than `NOT NULL`** because a `CHECK`
   cannot read `company_currency_setting` (D-B3/Q3). Alternative: store the
   base-currency code on each header too, making the rule a real constraint at
   the cost of a redundant column. Service-enforced, or constraint-enforced?
4. **Reprice source** — "from base" is read as "from the base-currency price
   list of the same scope" (D-P5). Confirm, or does it mean something else?
5. **Currency mismatch** — the spec says an order "warns" (FX-10). D-P4 warns
   on the order and then refuses at invoice issue without an explicit
   document-currency override. Is warn-only end-to-end acceptable, or is the
   invoice-stage refusal right?
6. **Reprice scope** — reuse `sales:pricing:edit` (D-P6), or give a bulk
   money mutation its own scope and bump the catalogue version?
7. **`FX_UNREALISED`** — deferred to slice 6 with its own account, so slice 2
   seeds only `FX_REALISED` / `5180`. Confirm.
8. **Tolerance** — a module constant at 5 %, or a company setting alongside
   `company_currency_setting`?
9. **GRNI decomposition** — PPV valued at the invoice rate with the FX element
   on the receipt FC amount (§6.2), rather than PPV at the receipt rate. Both
   balance; they differ in how much reaches PPV. Which matches ADR-0043's
   intent?

## 15. Feature flag (off by default)

The brief requires slices 2+3 to ship behind a feature flag that is off by
default and flips only after slice 6 revaluation passes; this design did not
mention one. This section is that gap. The flag is implemented in code on this
branch, off by default, and the answers to §14 are recorded in section 16.

**What it gates.** One switch, `multi_currency_enabled`, covers both slices:

| path | flag off (the default) |
|---|---|
| document create / `PATCH` on the eight headers (§5) | a non-base `currency_code` → 422 `multi_currency_disabled`; base currency only, rate 1, `rate_source` NULL, no `exchange_rate` row read |
| rate resolution, override, tolerance warning (§5) | never reached — the service refuses before resolving |
| price-list save (§4.3) | non-base `currency_code` or `prices_include_tax = true` → 422 `multi_currency_disabled` |
| reprice-from-base (§8) | 422 `multi_currency_disabled` |
| migration (§11) and posting (§6) | unaffected: the schema lands and the `_base` twins backfill at rate 1, and nothing converts because no document is non-base |

Flag-off therefore means: no non-GBP document, no non-GBP or tax-inclusive
price list, no reprice — GBP documents, prices and journals stay identical
to today's, which is the feature 32 build-order promise ("GBP-only behaviour
identical") read as a gate rather than as a hope.

**Where it lives.** House style — env-first, feature off by default, the
pattern already used for the query writer and the assistant spec:
`multi_currency_enabled: bool = False` on `Settings`
(`backend/app/core/config.py`), read through `get_settings()` as
`WAREHOUSE2_MULTI_CURRENCY_ENABLED`. One new error class,
`MultiCurrencyDisabledError` (422, code `multi_currency_disabled`,
`backend/app/core/errors.py`), raised at two choke points —
`DocumentCurrencyService` for documents, the price-list save and reprice
paths for pricing — both reading the same setting, so there is one switch
even though there are two call sites. Rejected: a boolean on
`company_currency_setting` — that needs a migration, an admin screen and an
audit action for a gate that flips once in the product's life, and it cannot
be set per environment the way env config can.

**Currency activation is not the gate — reconciled to one switch.**
`currency.is_active` (32A D-C) is deliberately *not* a second switch here.
While `multi_currency_enabled` is off it changes nothing in this feature:
activating every seeded currency still yields 422 on a non-base document
currency, on a non-base price list and on reprice. With the flag on,
activation does exactly its 32A job — an active non-base currency may be
used, an inactive one is refused — and activation defaults to GBP only, so
flipping the flag alone moves no value until someone deliberately activates
a currency. Capture is untouched either way: the feed stores all 27 series
regardless of activation (32A, "activation gates use, not capture"). Net
result: one switch can hold the feature off (the flag), one permission
chooses which currencies are in play once it is on (activation), and no
combination of the two can be half-on.

**Flipping it.** Default `false`. It flips only after slice 6 (revaluation
run and close guard, FX-08) has landed and its tests pass — an env change
plus a deploy, recorded against the slice 6 work. The §14 answers are recorded
in section 16.

**Which test pins flag-off behaviour.**

- `test_multi_currency_flag_off_rejects_non_base_currency_and_pricing`
  (§12) pins the gate itself: flag off **and every seeded currency
  activated**, so activation cannot be mistaken for the gate — 422 on a
  non-base document currency, on a non-base or tax-inclusive price list and
  on reprice, with no rate row read or written.
- `test_gbp_documents_unchanged_by_slice_two` (§12) runs at the default
  flag-off state and pins the GBP-unchanged half: totals and journals
  byte-identical to the pre-slice values.
- The flag-on halves of the §12 FX and FX-10 tests run with
  `WAREHOUSE2_MULTI_CURRENCY_ENABLED=true` (tests override the cached
  `get_settings()` result rather than mutating the process environment), so
  CI exercises both states and nothing depends on the ambient default.

## 16. Answers to section 14 (Matt, 27 December)

These answers supersede section 14 as open questions and were the condition on
which Wizbit approved the design for implementation. Numbering matches
section 14.

1. **Price-point rounding.** Price-point rounding applies to RRP price lists
   only, where the shelf price is the promise. Trade lists round to minor
   units. Unit prices can run to four decimal places, and it is the line total
   that rounds. So the design says: minor-unit rounding stays the default
   (D-B9), with an optional retail ladder on repricing accepted only for
   tax-inclusive RRP lists (§8, D-P5).
2. **Base totals: stored or derived?** Base-currency twin totals are stored on
   the document header, frozen at posting. So the design says: D-B6 stands —
   stored header twins (31 columns, §4.2), not derived or generated columns.
3. **Rate columns nullable.** Rate columns may be nullable with the service
   layer enforcing presence, as proposed. So the design says: D-B3 and §4.1
   stand — nullable columns, with the service enforcing "base currency ⇒ rate
   1 and source NULL", pinned by tests.
4. **Reprice source.** Reprice-from-base reads from the base-currency price
   list of the same scope. So the design says: D-P5 and §8 stand as written.
5. **Currency mismatch.** A currency-mismatched price list warns on the order
   and refuses at invoice issue without an explicit override price. So the
   design says: D-P4 stands as written — order warning, invoice-stage refusal.
6. **Reprice scope.** Reprice reuses the existing `sales:pricing:edit` scope,
   with the `sales.price_list_repriced` audit event specified. So the design
   says: D-P6 stands; no new scope, and `PERMISSION_CATALOGUE_VERSION` stays
   `2026-12-26.17`.
7. **`FX_UNREALISED`.** Set up the `FX_UNREALISED` account now rather than
   waiting for slice 6 — Matt's view is that there is no issue doing it early.
   So the design says: the migration seeds both `5180` (`FX_REALISED`) and
   `5185` (`FX_UNREALISED`) with their company-default determination rules
   (§11); `FX_UNREALISED` still has no caller until slice 6 revaluation (D-B8).
8. **Tolerance.** The five percent rate-tolerance warning as a constant is
   fine. So the design says: `FX_RATE_TOLERANCE_PCT = 5` remains a module
   constant (§5.3); no company setting.
9. **GRNI decomposition.** Follow FRS 102 on the GRNI split: the rate element
   measured on the receipt amount goes to exchange differences, and the
   genuine price element goes to purchase price variance. That matches the
   proposal. So the design says: §6.2 stands as corrected — PPV at the invoice
   rate, FX on the receipt amount already booked, operators dividing per
   FX-02.
