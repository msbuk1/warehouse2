# ADR 0040: Overpayments Held as Unapplied Party Credit

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-16), R2R-18, R2R-27, R2R-31; `plans/warehouse2-erp-core/features/12 - supplier payments returns and performance.md`; `plans/warehouse2-erp-core/features/17 - sales invoices receipts credit notes and returns.md`

## Context

DEC-16 gated features 12 and 17. The accounting plan talked about overpayments but no model held them: a payment larger than the invoices it settled had nowhere legal to go inside the allocations, which must sum to no more than the payment and no more than each open balance (R2R-31).

## Decision

- **DEC-16 — a payment may be partially unallocated; the remainder is held as party credit.** The payment posts in full; allocations settle invoices up to their open balances, and any excess sits as an unapplied credit on that customer or supplier, to be applied to future invoices later (R2R-27, R2R-31).
- **Credit is visible wherever money is decided.** Unapplied customer credit reduces credit exposure (O2C-17); unapplied supplier credit nets off in payment runs (R2R-67) and is never paid out as a negative payment.

## Consequences

- The DEC-16 block is removed for features 12 and 17 (DEC-17 still gates both).
- Money already received never has to be refused or parked outside the ledger; its unallocated part is explicit, attributable and auditable.

## Alternatives considered

- **Reject overpayments at posting** — rejected: the money is often already in the bank (transfer, cheque, card); refusing to post it creates a bank-to-ledger difference with no home.
