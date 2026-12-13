# ADR 0041: Credits Sit On Account Until Reconciled to an Invoice

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-17), R2R-18, R2R-27, R2R-31, R2R-34; ADR-0040; `plans/warehouse2-erp-core/features/12 - supplier payments returns and performance.md`; `plans/warehouse2-erp-core/features/17 - sales invoices receipts credit notes and returns.md`

## Context

DEC-17 gated features 12 and 17. The model proposed that a credit note auto-apply to its original invoice (R2R-18 as first drafted). The product owner's ruling is different and applies to payments too: money and credit reconcile to individual invoices, and only that reconciliation settles an invoice.

## Decision

- **DEC-17 — credit notes create credit on the customer's account; they do not directly reduce any invoice balance.** Whether a credit is raised independently or directly from an invoice, it first increases the credit held on the account, reducing the outstanding balance owed across the account — not the balance of any single invoice.
- **An invoice's outstanding amount falls only when payment or credit is reconciled (allocated) to that invoice,** in full or in part. Only when reconciliations cover an invoice in full is it marked paid/closed.
- The same rule governs payments (R2R-27/R2R-31 already require allocation) and supplier-side credits/debit notes, symmetrically.

## Consequences

- The DEC-17 block is removed for features 12 and 17; feature 12 then has no remaining decision gates.
- R2R-18 is amended to this wording; unreconciled credit remains party credit per ADR-0040/R2R-34 until allocated or written off.
- Aged receivables show invoice balances gross of unallocated credit; the account statement shows the net position. Both views are needed and neither substitutes for the other.

## Alternatives considered

- **Auto-apply a credit note to its original invoice up to balance** (the model's earlier proposal) — rejected by the product owner: it hides the allocation step, so an invoice can look settled by a credit nobody chose to apply to it.
- **Auto-apply only when the credit was raised from that invoice** — rejected for the same reason; origin does not change the rule.
