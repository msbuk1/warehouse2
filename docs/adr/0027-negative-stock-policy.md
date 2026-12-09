# ADR 0027: Negative Stock Policy

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` P2I-19, P2I-38 and §8 (DEC-22); `plans/warehouse2-erp-core/features/07 - stock engine.md`

## Context

DEC-22 (negative stock policy) blocked feature 07, together with DEC-29. The brief and the existing code disagreed on whether stock may go negative, and the stock engine cannot be built before somebody says what an OUT may do to a balance. P2I-38 already described the mechanism — `product_warehouse.allow_negative_stock`, default `false` — but the policy decision itself was still open in model §11.

## Decision

- **DEC-22 — negative stock is disallowed by default.** The default is `false`: a Stock OUT that would breach available stock at a location is rejected.

- **The override is per product/warehouse, on Stock OUT only.** `product_warehouse.allow_negative_stock` (P2I-38) permits a location balance to go negative — `on_hand − allocated` may fall below zero — on Stock OUT only, and only for that product/warehouse. The warehouse total must never go below zero; that floor is always enforced, with or without the flag. The check and the decrement run under a row lock in the one stock posting path.

- **MOVE is not covered by the override.** A MOVE may not dip into allocated stock regardless of the `allow_negative_stock` flag (feature 07 specification, as amended). Moving stock takes available stock at the source; it never creates a negative allocation position.

## Consequences

- With DEC-29 (ADR-0028), the DEC-22 block on feature 07 is removed: the OUT availability check, its row-lock behaviour and the warehouse-total floor are now buildable as specified, and negative quantities appear in valuation only where the flag permits them and are called out.
- Feature 07 tests named for the rules apply, for example the P2I-19 availability check and the feature 07 concurrency test for two OUTs against the same balance; an OUT breach of the warehouse total must be rejected even where the flag is set.
- A future decision to allow negative warehouse totals, or to extend the override to MOVE, would supersede this ADR; until then a posting path that lets either happen contradicts it.

## Alternatives considered

- **Never allow negative stock, no override** — rejected: the `product_warehouse.allow_negative_stock` flag already exists in the model (P2I-38), and some product/warehouses legitimately go negative at a location while the warehouse stays in credit. Disallow-by-default keeps the safe behaviour as the default.
- **Allow negative stock by default** — rejected: it would hide receipt and picking errors in the balance instead of rejecting the OUT.
- **Allow the warehouse total to go negative where the flag is set** — rejected: DEC-22 and P2I-19 both keep the warehouse total at zero or above; only the location balance may go negative.
- **Let MOVE dip into allocated stock when the flag is set** — rejected: MOVE is a transfer of available stock, not an issue; the feature 07 specification already amended this point, and allocated stock belongs to existing reservations.
