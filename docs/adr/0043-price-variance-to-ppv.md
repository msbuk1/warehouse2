# ADR 0043: Price Variance Posts to PPV, Not Stock

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-25), R2R-24, R2R-25; ADR-0001, DEC-02; `plans/warehouse2-erp-core/features/11 - purchase invoices and three-way match.md`

## Context

DEC-25 gated feature 11. When a supplier invoice's price differs from the PO/receipt cost, the difference must land somewhere. Capitalising it into stock would rewrite WAC after goods may already have been sold, and contradicts DEC-02 (WAC is set at receipt and never re-blended by the invoice).

## Decision

- **DEC-25 — the difference posts to Purchase Price Variance (PPV) in the P&L.** Recording a matched purchase invoice clears GRNI at receipt value, posts VAT, posts the invoice-vs-receipt difference to PPV, and credits AP at gross (R2R-25). Inventory is not debited again at invoice.
- **Variance is flagged, not blocking.** The three-way match compares invoiced cost with the PO within a configured tolerance; a variance is recorded and flagged for review, while quantity above received is still rejected (R2R-24).
- **Capitalisation stays policy-gated.** Adjusting Inventory instead of PPV happens only if an approved capitalisation policy is configured (R2R-25); no such policy exists in v1.

## Consequences

- The DEC-25 block is removed for feature 11, which then has no remaining decision gates.
- WAC stays stable after receipt; buying performance is visible in PPV rather than smeared through stock values and COGS.

## Alternatives considered

- **Always capitalise the variance into inventory/WAC** — rejected: it restates the cost of stock already sold, breaks the receipt-WAC rule (DEC-02), and hides purchasing performance inside COGS.
