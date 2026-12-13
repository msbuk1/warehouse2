# ADR 0039: Operational Close After Shipped and Invoiced

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-15), O2C-06; ADR-0038; `plans/warehouse2-erp-core/features/17 - sales invoices receipts credit notes and returns.md`; `plans/warehouse2-erp-core/features/21 - reporting and dashboard.md`

## Context

DEC-15 gated features 17 and 21. The legacy code kept an order open until paid, so operational lists filled with orders whose warehouse work was long finished, and "closed" told you as much about the customer's payment habits as about fulfilment.

## Decision

- **DEC-15 — an order closes operationally when every line is shipped or service-completed and invoiced.** Payment status is a separate fact on the invoice/AR side; a closed order can still carry an outstanding balance, and an unpaid invoice never reopens its order.

## Consequences

- The DEC-15 block is removed for features 17 and 21 (DEC-24 and DEC-28 still gate 17; DEC-28 still gates 21).
- Order-ageing and fulfilment reports measure warehouse/commercial completion; debtor ageing measures cash. Neither contaminates the other.

## Alternatives considered

- **Close only after payment** — rejected: it welds the cash lifecycle to the fulfilment lifecycle, so slow payers make finished orders look unfinished in every operational view.
