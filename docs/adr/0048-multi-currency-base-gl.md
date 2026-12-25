# ADR 0048: Multi-Currency on a Base-Currency General Ledger

- **Status:** Proposed (drafted 2026-12-25, decisions D1–D9 agreed with
  product owner; supersedes ADR-0045 on acceptance)
- **Date:** 2026-12-25
- **Deciders:** Product owner
- **Related:** ADR-0045 (GBP-only v1, superseded by this ADR),
  ADR-0011 (fiscal calendar/period cutoffs), ADR-0030 (credit limits),
  ADR-0043 (price variance to PPV), ADR-0044 (VAT tax point),
  feature 32 (multi-currency)

## Context

ADR-0045 made v1 GBP-only with currency fields reserved, so that
multi-currency could arrive later as its own designed slice without
restructuring stored money. The target segment (small UK distributors)
trades in EUR/USD, holds foreign-currency bank accounts and buys forward
cover, but does not run a foreign-currency trial balance. The design
question is where foreign currency lives: in the journal, or in the
subledgers around a base-currency journal.

## Decision

- **D1 — Base-currency GL.** Journal lines remain base-currency only
  (Xero/Sage model). Foreign currency lives on documents, open items and
  bank accounts; every posting converts at the applicable rate. Exchange
  differences post as ordinary base-currency journals. Dual-amount
  journal lines (B1 system-currency style) are rejected: they touch the
  posting service, reversals, closing and every report for a capability
  the segment does not use.
- **D2 — Rate convention** is units of foreign currency per £1 (HMRC/Xero
  style), stored at full precision; conversion divides. Entry screens
  show the implied inverse to guard inverse-rate errors.
- **D3 — Daily rate feed** from Bank of England spot rates, fetched by
  cron or kicked off in the background on first login of the day,
  idempotent per date/currency. Manual entry always available and wins
  over feed; source recorded per rate row. Degrades to manual offline.
- **D4 — Transaction-date rates** (FRS 102 s.30): sales/purchase
  invoices at invoice date (= VAT tax point, ADR-0044); GRNI at receipt
  date, difference to PPV/FX (ADR-0043), stock cost fixed at receipt
  (inventory is non-monetary); payment allocation at payment date
  (realised FX); bank conversion at dealt rate; orders indicative only.
  **Manual fixed-rate override on the document header** for forward
  contracts: exchange_rate + rate_source (feed/manual/forward) +
  optional contract reference; locked once set, permission-gated,
  audit-logged, tolerance warning vs feed. Pragmatic booking at the
  forward rate; no derivative/hedge accounting.
- **D5 — Separate realised and unrealised FX accounts** via two
  determination roles; gains/losses net within each.
- **D6 — Monthly revaluation auto-reverses.** One run revalues all
  monetary items (debtors, creditors, credit notes, unapplied credit,
  FC bank balances) at closing rates; the journal reverses on the first
  day of the next period via the existing reversal machinery, so
  realised FX on later payment measures against original booked value.
- **D7 — Credit limit plus commitment limit**, both base currency.
  Credit = unpaid invoices + shipped-not-invoiced (hard block, ADR-0030);
  commitment = credit exposure + open order book (warn/block
  configurable). FC converted at document header rate. Itemised exposure
  on the customer record; temporary limit increase with expiry.
- **D8 — Price lists denominated per currency** (feature 31 hierarchy),
  with a reprice-from-base tool in bulk maintenance. **Tax-inclusive
  flag per list** for RRP pricing: gross is the promise, net derived at
  tax point, rounding penny lands in VAT; never per-line.
- **D9 — Any ISO 4217 currency**, table seeded complete with minor
  units, activated per company; minor-unit-aware rounding from day one.

## Consequences

- No journal migration and no restatement of existing data; GBP-only
  users see no change. The slice is additive.
- The GBP-only check constraint on bank accounts is removed; FC bank
  accounts carry FC and base balances, reconciling in account currency.
- Period cutoff (ADR-0011) gains a guard: FC monetary items with no
  covering revaluation run warn/block at close.
- Reporting views gain currency/rate/base columns (versioned contract);
  TB/P&L/BS remain base-currency and unchanged in structure.
- VAT boxes remain sterling; FC invoices show the GBP VAT amount as
  HMRC requires.
- Multi-company/consolidation, if ever required, layers on later; this
  ADR does not preclude parallel currency then.

## Alternatives considered

- **Dual-amount journal lines** — rejected (see D1).
- **Convert-at-order pricing from a single GBP list** — rejected:
  customer prices move daily, quotes meaningless, margin drifts silently.
- **No-reversal revaluation (Xero style)** — rejected: muddies realised
  FX and lets item base balances drift from their documents.
- **Curated GBP/EUR/USD scope** — rejected: minor-unit rounding must be
  built once, correctly, for all currencies.
