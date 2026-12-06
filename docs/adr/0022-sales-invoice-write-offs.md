# ADR 0022: Sales Invoice Write-Offs

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` R2R-13, R2R-82, R2R-83; `plans/warehouse2-erp-core/features/17 - sales invoices receipts credit notes and returns.md`, `25 - customer statements and credit control.md`

## Context

The chart of accounts already carries a `WRITE_OFF` role, but nothing creates the entry. When an invoice will not be paid — insolvency, a small disputed balance, a customer who has disappeared — the choices today are to leave it in aged debt forever or pretend it was paid. The first overstates receivables; the second corrupts cash and bank reconciliation.

A write-off is not a sale being undone and not cash arriving. It is the AR control being cleared to a cost account, with the customer and invoice reconciled so the debt stops being chased and the ledger still explains itself.

## Decision

- **A write-off is a journal.** It has a fixed two-line structure: `Dr Write-Off Expense (gross)` / `Cr Accounts Receivable (gross)`, with the AR control taken from the customer and the write-off account resolved company-wide through feature 06A's `WRITE_OFF` role.
- **Reconciled to the invoice.** A `WriteOffAllocation` links the posted journal to one customer invoice and records the amount and reason. The allocation reduces the invoice's open balance exactly as a payment allocation does; it does not create a second financial document.
- **Full and partial.** A full write-off sets the invoice to `WRITTEN_OFF`. A partial write-off reduces the open balance and leaves the derived status (`ISSUED` or `PARTIALLY_PAID`). Further write-offs are allowed until the balance reaches zero.
- **Not cash.** Receipt and cash reporting counts only cash allocations. Write-offs carry their own source type and are reported separately.
- **No VAT relief in v1.** The output VAT was declared when the invoice was issued and remains in the VAT control. Bad-debt relief is an accountant's journal; the system does not reclaim VAT automatically.
- **Controls.** A reason is mandatory. The permission is `sales:invoice:writeoff`; there is no approval step, consistent with event documents in ADR-0007. The journal and allocation are immutable after posting. Reversing the journal removes the allocation and reopens the invoice.
- **Reporting.** Written-off balances leave aged debt. The customer statement shows the invoice and a write-off line so the closing balance is explained. A write-off listing is available by customer, period and reason.
- **Scope:** sales invoices only. Supplier balance write-offs and VAT bad-debt relief are out of scope for v1.

## Consequences

- New rules R2R-82 and R2R-83 are added to the canonical model.
- Feature 17 gains the `WriteOffAllocation` model, a `WriteOffService` that calls the journal posting service with the fixed lines, the permission, the endpoints, the invoice action and the write-off listing. No new slice and no separate write-off document.
- The sales invoice state machine gains `WRITTEN_OFF` and the write-off transition.
- Feature 25 includes write-offs in the statement transaction list.
- Feature 21's aged receivables excludes written-off balances because the open balance is zero; no special filter is needed beyond the existing balance rule.
- Tests are named for the rules, for example `test_R2R_82_write_off_posts_journal_from_ar_to_company_account` and `test_R2R_83_partial_write_off_keeps_invoice_open`.

## Alternatives considered

- **Treat a write-off as a receipt or payment** — rejected: no cash moves, and it would corrupt bank reconciliation and cash reporting.
- **Void the invoice** — rejected: voiding reverses revenue and VAT as if the sale never happened, which is wrong when the sale was real and only collection failed.
- **Edit the invoice balance** — rejected: posted invoices are immutable.
- **A separate write-off document aggregate** — rejected: it duplicates the journal, adds a second posting path and stores the same amounts twice.
- **Free-form manual journal tagged to an invoice** — rejected: it would bypass the fixed lines, the balance check and the allocation.
- **Reclaim VAT automatically** — deferred: bad-debt relief depends on HMRC conditions and timing; the accountant journals it.
- **Per-customer write-off accounts** — rejected: the role is company-wide by design and adds no reporting value.
