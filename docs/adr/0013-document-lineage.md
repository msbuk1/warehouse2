# ADR 0013: Document Lineage and Line-Level References

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` X-27; `plans/warehouse2-erp-core/features/01 - domain foundation and api conventions.md`; features 10, 11, 12, 16, 17 and 19

## Context

Documents spawn other documents: a sales order becomes one or more deliveries, which become invoices, credit notes and returns. A purchase order becomes goods receipts, purchase invoices, debit notes and payments. A planned PO becomes a purchase order.

A header-level link is not enough. One order line can be split across several deliveries; one delivery line can be billed by one or more invoices; a return must point at the exact line it reverses. Quantity control, partial fulfilment, traceability and the related-documents rail all need the source line, not just the source header.

## Decision

- Every generated document line stores a **typed foreign key to the source document line** it fulfils, bills or corrects, plus a foreign key to the source header for navigation.
- The child line must belong to the source header. Enforce this with a composite foreign key or an equivalent database/service check.
- Links are written once, when the child document posts. Posted links are immutable. Reversals, credit notes and returns link to the document they correct; nothing is deleted.
- Parent quantity counters such as `quantity_delivered` and `quantity_invoiced` are cached rollups of the child lines. The child lines are the source of truth, and a reconciliation test proves the counters match.
- Do not use a generic polymorphic `DocumentLink` table as the source of truth. It cannot enforce referential integrity and creates a second write path.
- A read-only `document_chain` view or projection exposes upstream and downstream links for the related-documents rail and traceability. It is derived from the typed links, never written directly.
- Payments link to invoices through `PaymentAllocation`; payments have no line quantities.
- One invoice line references one shipment line. If several deliveries are ever consolidated onto one invoice line, add an explicit many-to-many link table rather than dropping the line reference.
- Lot and serial links ride on the same chain, so a recall can walk from a lot to the receipt, supplier, delivery, invoice and customer.

## Consequences

- Feature 01 defines the shared lineage contract and the `document_chain` read-model interface. Each document slice adds its branch to the view in its own migration; feature 01 owns the shape, naming and tests.
- Features 10, 11, 12, 16, 17 and 19 add the typed line links and the chain branches.
- The related-documents rail reads the chain view; it does not query each document table itself.
- Over-delivery, over-invoice and duplicate child lines become database and service-level guards, not report checks.
- The ledger and stock log keep their existing source-document links; the chain makes them navigable across domains.

## Alternatives considered

- **Header-to-header links only** — rejected: partial deliveries, partial invoices and line-level returns cannot be traced or controlled.
- **One generic polymorphic link table** — rejected as the source of truth: no foreign-key integrity, ambiguous quantities and a second write path.
- **Denormalised JSON chain on each document** — rejected: hard to constrain, query or keep consistent.
- **One invoice line per order line** — rejected: it hides which delivery was billed and breaks partial-shipment invoicing.
