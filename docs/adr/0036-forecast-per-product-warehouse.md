# ADR 0036: Forecast Unique Per Product, Warehouse and Period

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-12), P2I-01; ADR-0035; `plans/warehouse2-erp-core/features/18 - forecasting and reorder suggestions.md`

## Context

DEC-12 gated feature 18. The legacy planning plan made a forecast unique per product + period, which cannot represent two warehouses with different demand for the same product — multi-warehouse reality the model already assumes everywhere else (reorder policy is per product + warehouse, P2I-03).

## Decision

- **DEC-12 — a forecast is unique per product + warehouse + period** (P2I-01). The period is monthly by default, weekly optional. Each warehouse holds its own forecast quantity for a product-period; there is no shared company-wide forecast row.

## Consequences

- The DEC-12 block is removed for feature 18; with DEC-08 recorded (ADR-0035), feature 18 has no remaining decision gates.
- Company-wide demand is a roll-up of warehouse forecasts, never a separately maintained figure that could disagree with the parts.

## Alternatives considered

- **Forecast per product + period only** — rejected: one number cannot plan replenishment at two sites with different demand, lead times and safety stock.
