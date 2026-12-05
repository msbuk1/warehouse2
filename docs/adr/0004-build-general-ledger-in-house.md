# ADR 0004: Build the General Ledger In-House

- **Status:** Accepted
- **Date:** 2026-12-05
- **Deciders:** Product owner
- **Related:** `CONTEXT.md`, `docs/01-requirements/README.md`, `docs/00-domain/ERP_DOMAIN_MODEL.md` §3, `docs/02-reviews/2026-12-05-whole-system-review.md`, `docs/02-reviews/2026-12-05-technology-decision.md`

## Context

The v1 scope includes Record to Report (R2R): chart of accounts, journals, VAT, AR/AP, payments, bank reconciliation, periods, trial balance, P&L and aged reports, and inventory valuation. The whole-system review recommended integrating an established ledger (Xero, QuickBooks or Sage), or adopting an ERP finance module, instead of building finance from scratch. The build-vs-integrate choice was left open in `CONTEXT.md` and the v1 requirements.

Warehouse 2's differentiator is the integration of stock, purchasing, sales and their financial consequences. A ledger integration would still require Warehouse 2 to own operational AR/AP documents, invoice and credit state, and posting events, while the external ledger owns the GL, VAT return and statutory reports. That split adds reconciliation, sync and vendor-dependency work, and it limits control over posting rules and reporting.

## Decision

Build the general ledger in-house as part of the R2R domain. Warehouse 2 is the system of record for the GL in v1; there is no external ledger integration.

The build follows the R2R rules, state machines, calculations and posting guardrails in the canonical model. Journal posting is append-only and reversible; corrections are linked reversals. The chart of accounts, accounting periods, VAT, AR/AP, payments, bank reconciliation, trial balance, P&L and aged reports are in scope for v1. Currency is GBP only; no FX.

## Consequences

- The team owns the accounting engine, VAT logic, period close and financial reporting, including their tests and controls.
- The R2R domain must be built before the first financial slice; it is no longer a thin integration layer.
- Posting rules remain under direct control and can be tied to stock and order events without external mapping.
- The business accepts the compliance and maintenance burden of an in-house ledger.
- If an external ledger is added later, it must integrate through the API/outbox, never the database (X-22). The in-house GL remains the operational source of truth.
- The open R2R policy decisions (for example DEC-02, DEC-03 and DEC-28) still need sign-off before their affected slices.

## Alternatives considered

- **Integrate Xero, QuickBooks or Sage** — rejected: adds a second system of record, sync/reconciliation work and vendor dependency; the recommendation assumed finance was not the product, but v1 scope includes complete R2R.
- **Adopt an ERP finance module** — rejected: no compatible module in the chosen stack; adopting one would replace the architecture.
- **Defer R2R** — rejected: R2R is in v1 scope and blocks the financial consequences of stock, purchasing and sales.
