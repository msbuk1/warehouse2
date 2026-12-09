# ADR 0028: Global Product WAC

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-02, DEC-29); `plans/warehouse2-erp-core/features/07 - stock engine.md`; ADR-0001, ADR-0027

## Context

DEC-29 (inventory valuation scope: global product WAC vs per-warehouse WAC) blocked feature 07, together with DEC-22 (ADR-0027). The accounting plan described one global WAC per product, while multi-warehouse operations suggested a WAC per warehouse. Feature 07 cannot store a cost on the product, blend it at receipt, or value stock until one scope is chosen. DEC-02 already settled when WAC moves — at goods receipt, at PO cost, with the purchase invoice clearing GRNI and posting price variance rather than re-blending WAC — but not where the blended value lives.

## Decision

- **DEC-29 — one global product WAC in v1.** There is a single `Product.wac` for the product, shared across every warehouse and location. Inventory valuation is `SUM(quantity_on_hand × product WAC)`; transfers between locations or warehouses therefore do not change total value.

- **Blending follows DEC-02.** The global WAC is blended only at goods receipt, at PO cost: `new_wac = ((qty_on_hand × wac) + (received_qty × receipt_cost)) / (qty_on_hand + received_qty)` to 4 dp, zero when the denominator is ≤ 0. The purchase invoice clears GRNI and posts price variance (PPV); it never re-blends WAC. Receipt-driven WAC and invoice-driven WAC must never both run (ADR-0001, DEC-02).

- **Per-warehouse WAC is not v1.** A per-warehouse WAC is a future policy toggle if multi-warehouse valuation is ever required. It is not modelled, stored or selectable in v1.

## Consequences

- With DEC-22 (ADR-0027), the block on feature 07 is removed: feature 07 stores and blends the one global `Product.wac`, and valuation, adjustment and COGS postings all read that single value.
- The cost of a future per-warehouse toggle is real and is accepted knowingly: adopting it would supersede this ADR and need per-warehouse WAC storage, a migration of the blended value, and a rule for receipts and transfers between warehouses whose WACs differ.
- Tests named for the rules apply in feature 07, for example the WAC property test and `test_R2R_43_valuation_uses_wac`; a purchase invoice changing WAC, or a transfer changing total value, fails them.

## Alternatives considered

- **Per-warehouse WAC in v1** — rejected for v1: it is the accounting-plan alternative DEC-29 posed against the global account, but it multiplies blending, transfer and valuation rules across every warehouse before any requirement proves the extra scope. Recorded as a future policy toggle instead.
- **WAC blended at purchase invoice** — rejected: DEC-02 and ADR-0001 already settled receipt-driven WAC at PO cost, with the invoice clearing GRNI and posting PPV. Doing both would double-count the variance.
- **No WAC; value at latest purchase cost** — rejected: receipts, issues and adjustments need the one stable blended cost the model already specifies (DEC-02), and feature 07's valuation and adjustment postings are written against it.
