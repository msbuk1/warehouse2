# Feature 32 — Multi-Currency (Base-Currency GL)

**Status:** PROPOSED. Drafted 2026-12-25 from decisions D1–D9 agreed with
the product owner. Supersedes the GBP-only scope of ADR-0045 via ADR-0048.
Not part of v1; build as the first V2 finance slice.

**Depends on:** 05 (partners), 06/06A (ledger, determination), 11/12 (AP),
13 (banking/reconciliation), 14/31 (pricing), 15/17 (AR), 21 (reporting),
24 (payment runs), 25 (statements/credit control). All built.

**Goal:** Trade, bank and report in foreign currencies on sterling books:
FC price lists, orders, invoices and bank accounts; realised FX on
payment/conversion; monthly revaluation of monetary items with
auto-reversal; credit + commitment limits in base currency.

**Candidate rules (provisional IDs — confirm against the canonical model
before building):**
- **FX-01:** The GL is base-currency only. Journal lines carry no
  currency; every posting converts at the applicable rate (ADR-0048 D1).
- **FX-02:** Rates are units of FC per £1, stored full precision;
  conversion divides. Entry shows the implied inverse.
- **FX-03:** Daily BoE spot-rate feed (cron or first-login trigger,
  idempotent); manual entry wins; source recorded per rate.
- **FX-04:** Document header carries currency_code, exchange_rate,
  rate_source (feed/manual/forward) and optional forward-contract
  reference. A manual/forward rate is locked, permission-gated,
  audit-logged, and warns beyond tolerance vs feed.
- **FX-05:** Invoice rate = invoice date (tax point). GRNI at receipt
  date; difference to PPV/FX. Stock cost fixed at receipt.
- **FX-06:** Payment allocation at payment-date rate; difference vs
  booked value posts to realised FX. Bank conversion at dealt rate.
- **FX-07:** Realised and unrealised FX are separate determination roles.
- **FX-08:** Monthly revaluation run over all monetary items (AR, AP,
  credit notes, unapplied credit, FC bank) at closing rates; journal
  auto-reverses first day of next period. Runs supersede, never edit.
- **FX-09:** Credit limit (unpaid + shipped-not-invoiced, hard block) and
  commitment limit (+ open orders, warn/block configurable), base
  currency, FC at header rate. Temporary limit with expiry.
- **FX-10:** Price lists denominated per currency; tax-inclusive flag
  per list (gross is the promise, penny in VAT); reprice-from-base tool.
- **FX-11:** Any ISO 4217 currency; minor-unit-aware rounding
  (EUR 2dp, JPY 0dp, BHD 3dp in the test matrix).

## Requirements

- **Reference data.** Currency table seeded from ISO 4217 (code, name,
  symbol, minor units), activated per company. The ISO code is the
  primary key (CHAR(3)) — no UUID/surrogate for reference data with a
  standard natural key. Exchange-rate table keyed (currency_code,
  date) with rate, source, entered_by. Company base currency setting,
  default GBP, immutable once transactions exist.
- **Rate feed.** Scheduled job + first-login-of-day background trigger,
  idempotent per (currency, date); BoE spot rates; failure degrades to
  manual with a visible staleness indicator. Manual rates override feed
  for that date; documents already posted keep their snapshotted rate.
- **Documents.** Sales/purchase orders, invoices, credit notes carry
  header currency + rate + source. Lines price in document currency;
  net/VAT/gross in FC and base. Sterling VAT amount on FC sales invoices
  (HMRC). Orders indicative rate only, refreshed for margin display.
- **Pricing.** Feature 31 lists gain currency_code and
  prices_include_tax. Resolution returns net/gross/VAT split either way.
  Order warns if list currency ≠ document currency. Bulk maintenance:
  reprice-from-base at a chosen rate with price-point rounding; net and
  gross columns, flag drives which is editable.
- **Purchasing/GRNI.** PO in supplier currency; GRN accrual at receipt
  rate; purchase invoice at invoice rate; delta to PPV/FX determination
  role. WAC capitalised in base at receipt, never restated.
- **AR/AP open items.** Balances in FC and base. Allocation (payment,
  credit note, write-off, unapplied credit per ADR-0040/0022) measures
  realised FX against booked base value. Part-payments supported.
- **Banking.** Remove GBP-only constraint. FC accounts: FC + base
  balances, statement import/reconciliation in account currency,
  transfers at dealt rate with realised FX. Payment runs: BACS GBP only;
  FC runs separate (SEPA pain.001 via payment-format templates).
  UNSUPPORTED_CURRENCY exception retained for run/currency mismatch.
- **Revaluation.** Run entity: period, closing rates snapshot, items,
  journal, reversal journal. Position as at period end (items paid since
  still included). Part-paid items revalue open remainder. Missing rate
  blocks with exception list. Re-run supersedes. Close guard (ADR-0011):
  warn/block when FC monetary items exist without a covering run.
  Reversal must not land in a closed period/year.
- **Credit control.** Exposure service: invoiced + shipped-not-invoiced
  + open orders − unallocated cash, itemised on customer record.
  Credit check at delivery and direct invoice; commitment check at order
  confirm. Temporary limit (amount + expiry) overrides base limit while
  active; all limit changes audit-logged.
- **Reporting.** Aged AR/AP in FC + base with revalued-base column at
  period-end dates (agrees to TB). TB/P&L/BS unchanged (base).
  Revaluation report ties item deltas to journal. Reporting views gain
  currency_code, exchange_rate, base amounts — versioned.
- **Money rounding.** Minor-unit-aware line rounding replaces fixed 2dp
  quantum; 4dp storage retained. Floats still rejected everywhere.

## Out of scope

- Dual-amount journal lines / FC trial balance (ADR-0048 D1).
- Derivative/hedge accounting for forward contracts (pragmatic booking
  at forward rate only).
- Multi-company, consolidation, parallel reporting currency.
- Triangulation via a third currency; all rates vs base.

## Build order (hand-out-able slices)

1. Reference data + rate table + feed + manual entry UI — design:
   [32A — currency reference and rate feed](32A - currency reference and rate feed.md).
2. Document currency plumbing (sales, then purchasing/GRNI) — design:
   [32B — document currency and pricing](32B - document currency and pricing.md).
3. Pricing list currency + tax-inclusive flag + reprice tool — design:
   [32B — document currency and pricing](32B - document currency and pricing.md)
   (combined with slice 2 in one design).
4. AR/AP allocation realised FX — design:
   [32C — allocation realised fx](32C - allocation realised fx.md).
5. FC bank accounts + transfers + reconciliation currency.
6. Revaluation run + close guard + reports.
7. Credit/commitment limits + exposure breakdown.
8. Reporting views version bump + aged listings.

Each slice keeps GBP-only behaviour identical; feature-flag the whole
slice until revaluation lands.
