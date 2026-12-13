# ADR 0032: Lot Number Unique Per Product

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-05), P2I-27, P2I-28; `plans/warehouse2-erp-core/features/08 - lots serials and traceability.md`

## Context

DEC-05 (batch uniqueness per product vs per location) blocked feature 08. The legacy batch documents disagreed: one model made the lot unique per location, which duplicates the same physical lot as separate rows wherever it is stored and breaks traceability across locations.

## Decision

- **DEC-05 — a lot number is unique per product.** The lot master is keyed by `(product_id, lot_number)` (P2I-27). One lot is one record, with its expiry, supplier, received date and status held once.
- **A single lot can be split across multiple locations.** Quantities per location live on lot balances keyed by `(lot_id, location_id)` (P2I-28). Moving part of a lot between locations moves its balance; it never creates a second lot.

## Consequences

- The DEC-05 block is removed for features 08, 10 and 16: receipts create or reuse the one lot row for the product, and lot quantities are tracked per location on balances.
- Lot-to-location quantities must reconcile to the product/location inventory balance (P2I-34).
- DEC-06 (always decrement the inventory balance and the lot balance together) remains open and still gates feature 08.

## Alternatives considered

- **Lot unique per product + location** — rejected: the same physical lot split across locations, or moved between them, would become several lot records with separate identities, and forward/backward traceability (P2I-33) would fragment at every location change.
