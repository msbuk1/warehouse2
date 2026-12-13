# ADR 0033: Paired Inventory and Lot Balance Decrement

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-06), P2I-27, P2I-28, P2I-34; ADR-0032; `plans/warehouse2-erp-core/features/08 - lots serials and traceability.md`

## Context

DEC-06 blocked feature 08. One legacy batch model decremented the main inventory balance only when a lot's quantity reached zero, leaving the product/location balance and the lot balances describing different stock in between.

## Decision

- **DEC-06 — always decrement both balances together.** Every stock issue, move, adjustment or receipt of a lot-tracked product updates `InventoryBalance` and `InventoryLotBalance` in the same transaction, through the one stock write path. There is no state where one has moved and the other has not.

## Consequences

- The DEC-06 block is removed for feature 08: with DEC-05 also recorded (ADR-0032), feature 08 has no remaining decision gates.
- Lot balances must reconcile to `InventoryBalance` per product/location (P2I-34); the periodic reconciliation job reports mismatches caused by faults, not by design.
- Reversing this later would reintroduce two-balance drift and is not recommended.

## Alternatives considered

- **Decrement the main balance only when the lot reaches zero** — rejected: between receipts the two balances disagree, sellable-stock figures lie, and the eventual catch-up decrement looks like unexplained shrinkage.
