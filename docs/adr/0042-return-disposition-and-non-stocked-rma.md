# ADR 0042: Per-Line Return Disposition, Including Non-Stocked RMAs

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-24), O2C-31, O2C-33, R2R-20, R2R-26; ADR-0041; `plans/warehouse2-erp-core/features/17 - sales invoices receipts credit notes and returns.md`

## Context

DEC-24 gated feature 17. The model required every sales return to be a stock receipt with a disposition (O2C-33, R2R-20). In practice, a customer with a faulty item often sends evidence (for example a photo) and nobody benefits from shipping a known-faulty item back: the business waives the physical return and simply credits the customer.

## Decision

- **DEC-24 — every return line is flagged stocked or non-stocked.**
  - **Stocked return:** the goods physically come back. The line carries a disposition — restock to sellable stock, quarantine, or damage/scrap — and the stock receipt and credit note remain separate documents (R2R-20). The return requires an RMA linked to the original order/invoice and a reason code (O2C-33).
  - **Non-stocked RMA:** the customer shows evidence of the fault and the physical shipment back is foregone. No stock is received and no stock document is created; the line goes to a credit note only. The evidence can be held as an attachment (feature 27) on the return.
- **Purchase returns** stay as modelled: a stocked purchase return sends goods back to the supplier as a stock OUT paired with a debit note (R2R-26). This decision's non-stocked route is the sales-side ruling above.

## Consequences

- The DEC-24 block is removed for feature 17 (DEC-28 still gates it).
- A credit note no longer implies stock came back: stocked lines and non-stocked lines are distinguishable line by line, so stock and receivables records each tell the truth.
- Credits from non-stocked RMAs sit on the customer's account until reconciled to an invoice, per ADR-0041.

## Alternatives considered

- **Every return physically received into stock** — rejected: forces pointless reverse shipping of faulty goods and pollutes stock with items nobody wants counted.
- **Always restock returned goods** — rejected: damaged or suspect items would re-enter sellable stock unchecked.
