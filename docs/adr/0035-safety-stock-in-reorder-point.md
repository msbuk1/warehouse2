# ADR 0035: Safety Stock Included in the Reorder Point

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-08), P2I-03, P2I-04, P2I-05, P2I-09; `plans/warehouse2-erp-core/features/18 - forecasting and reorder suggestions.md`

## Context

DEC-08 gated feature 18. The legacy planning formula computed a reorder point that already included safety stock, then added safety stock again when suggesting an order quantity — double-counting the buffer and overstating every suggestion.

## Decision

- **DEC-08 — the reorder point includes safety stock; it is never added again.** A suggestion triggers when inventory position falls below the reorder point, and the recommended quantity is the gap to the reorder point (subject to MOQ and order multiple, P2I-09). In calculated mode the reorder point is `safety_stock + average_daily_demand × lead_time_days` (P2I-04); in manual mode safety stock may not exceed the configured reorder point (P2I-05).

## Consequences

- The DEC-08 block is removed for feature 18 (DEC-12 still gates it).
- Suggestions are smaller and honest: the buffer is held once, inside the reorder point, rather than twice.

## Alternatives considered

- **Add safety stock on top of the reorder point when suggesting** — rejected: that is exactly the legacy double-count; it inflates order quantities and working capital without any policy decision to hold a double buffer.
