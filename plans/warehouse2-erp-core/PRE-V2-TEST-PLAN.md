# Warehouse² Pre-V2 Test Plan

Written 2026-12-25. Sequence agreed: feature 32 multi-currency first,
then this programme against the currency-aware core, Tier A adoption
items in parallel, features 33/34/35 after.

## Principles

- Invariants over scenarios for finance: generate random document
  sequences, assert the books always agree.
- Every defect found becomes a regression test before the fix merges.
- CI must be green and fast enough to mean something; a red suite
  trains everyone to ignore it.
- Test the migration weekend, not just the software.

## 1. Financial integrity invariants

- Trial balance balances after any document sequence, any date.
- TB control accounts = aged AR, aged AP, stock valuation, GRNI,
  bank, at period end and mid-period.
- Posted journals immutable; reversal chains net to zero; no orphan
  determination traces.
- Period close/reopen, AP/AR cutoffs, year-end roll with open items.
- VAT boxes 1–9 vs hand-worked quarter: standard, zero, exempt,
  credit notes, bad-debt write-off, FC invoice sterling VAT.
- Multi-currency: invoice → part-pay → revalue → pay balance;
  forward-rate override; FC bank conversion at dealt rate; revaluation
  reversal lands next period; aged listing revalued-base = TB.

## 2. Stock engine

- WAC across receipts, returns, counts, disassembly, negative-stock
  policy edges; valuation report = GL stock account.
- Reservation races: concurrent allocation of last unit fails cleanly
  for the loser; no negative available without policy.
- Lot/serial traceability forward (component → finished unit) and back
  (recall: lot → customers shipped).

## 3. Document chains end-to-end

- Sales: order → allocate → pick → ship → invoice → receipt →
  allocate; partial at every step; credit hold mid-chain.
- Purchasing: PO → GRN partial/discrepant → invoice 3-way match/PPV →
  payment run → bank reconciliation.
- Returns: RMA → quarantine (feature 34) → credit note →
  restock/scrap.
- Contra set-off (29) and budgets (26) when built: same chain style.

## 4. Suite health

- Backend pytest ~19 min vs 20-min CI timeout: split/parallelise
  (pytest-xdist), mark slow tests, target < 8 min wall clock.
  Design, evidence and slice plan: `plans/warehouse2-erp-core/TEST-SUITE-SPEED-DESIGN.md`.
- Frontend e2e flake hunt: load-sensitive timeouts quarantined with
  issues, not retries-forever.
- Coverage floor on finance domains; no floor elsewhere (vanity).

## 5. Migration rehearsal

- Feature 00 opening balances + feature 23 import against a realistic
  Sage 50 / Xero export; timed cutover runbook.
- Parallel month-end: same transactions in Warehouse² and source
  system; TB, aged listings, VAT compared line by line.

## 6. UX benchmark

- B1 v10 protocol (2026-12-23): eight tasks, seconds/keystrokes/
  clicks; targets order entry and GRN within 20% of B1, enquiry and
  bank rec faster.

## Ownership

- Maintainer: invariants, finance chains, migration rehearsal.
- Contributors: suite parallelisation, e2e flake fixes, chain tests
  from this plan, benchmark data generation.
- Agents: invariant test generation, fixture data, flake reproduction.

## Exit criteria for V2 build start

- Invariants green in CI on every merge; backend suite < 8 min.
- Migration rehearsal completed once end-to-end with timings.
- No known TB/aged/stock disagreement defects open.
