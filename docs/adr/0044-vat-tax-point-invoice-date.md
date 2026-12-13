# ADR 0044: VAT Tax Point Is the Invoice Date in V1

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-28), R2R-12, R2R-54; `plans/warehouse2-erp-core/features/17 - sales invoices receipts credit notes and returns.md`; `plans/warehouse2-erp-core/features/21 - reporting and dashboard.md`

## Context

DEC-28 gated features 17 and 21. Dispatch-date VAT (the UK "tax point" is normally the earlier of invoice/supply events under VAT law) would put VAT in a period before the invoice that evidences it exists; invoice-date VAT keeps the tax point on the document that carries the VAT.

## Decision

- **DEC-28 — the document (invoice) date is the VAT tax point in v1** (R2R-12, R2R-54). It drives the VAT period and effective-dated reference data; the separate accounting date still determines posting period and cutoffs, and a late purchase invoice keeps its document date (flagged late) rather than moving its tax point.
- **Revisit only on requirement.** If dispatch-date VAT is ever needed, it arrives as a policy change superseding this ADR — not as a silent per-document choice.

## Consequences

- The DEC-28 block is removed for features 17 and 21; feature 17 then has no remaining decision gates.
- VAT returns reconcile straightforwardly to issued invoices: one document, one tax point, one period.

## Alternatives considered

- **Dispatch date as tax point** — rejected for v1: VAT would land in periods before invoicing, complicating returns built from issued documents, for a precision the business has not asked for.
