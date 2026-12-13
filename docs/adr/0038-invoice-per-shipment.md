# ADR 0038: Invoicing Per Shipment, Tracked Per Line

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-14), O2C-29, R2R-11; `plans/warehouse2-erp-core/features/17 - sales invoices receipts credit notes and returns.md`

## Context

DEC-14 gated feature 17. The accounting plan invoiced only after the whole order shipped; on part-shipped orders that holds revenue and customer billing hostage to the slowest line, and invites staff to invoice ahead of dispatch to unblock cash.

## Decision

- **DEC-14 — invoicing is per shipment, with `quantity_invoiced` tracked per sales-order line** (O2C-29, R2R-11). A sales invoice is created from a dispatched shipment and references the shipment(s) that caused it; partial shipments are invoiced separately as they occur.
- **Never over-invoice.** Total invoiced quantity on a line cannot exceed its shipped quantity; the counter is enforced by the system, not by reviewer vigilance.

## Consequences

- The DEC-14 block is removed for feature 17 (DEC-15, DEC-24 and DEC-28 still gate it).
- Revenue follows dispatch shipment by shipment, matching COGS at shipment (DEC-03).

## Alternatives considered

- **Invoice only once fully shipped** — rejected: delays billing on part-shipped orders and pressures staff to invoice unshipped goods, which overstates revenue and AR.
