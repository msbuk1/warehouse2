# Feature 17 — Sales Invoices, Receipts, Credit Notes and Returns

**Depends on:** 06A, 06C, 12, 16
**Goal:** Invoice dispatched sales orders, collect receipts, and handle credit notes and returns without posting COGS twice.

**Rules:** O2C-29…O2C-36, O2C-37; R2R-10…R2R-20, R2R-29…R2R-34 (AR side), R2R-49, R2R-51, R2R-53, R2R-54, R2R-82, R2R-83; X-27, X-28
**Gates:** none. DEC-14 (invoice per shipment, `quantity_invoiced` tracked) is recorded in ADR-0038, DEC-15 (operational close after shipped and invoiced) in ADR-0039, DEC-17 (credits on account until reconciled to an invoice) in ADR-0041, DEC-24 (per-line stocked/non-stocked return disposition) in ADR-0042, and DEC-28 (invoice date tax point) in ADR-0044.

## Requirements

- **Invoice source.** A sales invoice is created from a **dispatched** shipment. It cannot be created
  from an order that has not shipped (`20 Entered`, `30 Acknowledged` or `40 Allocated`). A closed
  order may receive a corrective invoice.
- **Non-stock exception.** A `SERVICE` or `CHARGE` line is invoiceable when the order is acknowledged
  or the service is completed, without a shipment. This is the recorded exception to R2R-10 from
  ADR-0010. Stock and non-stock lines may share one invoice.
- **Invoice content.** Lines copy shipped quantities (or completed service quantities), unit price,
  discount, VAT code and rate, and the currency snapshot from the sales order. The invoice
  references the shipment(s) that caused it. Line VAT default/direction follow R2R-85/R2R-87.
- **Charges.** The invoice copies the order and shipment charges from feature 06C. An `ORDER` charge is copied once, on the first invoice; a `SHIPMENT` charge is copied from the `ShipmentCharge` that recalculated it on the shipped quantity. Each charge carries its own VAT. Posting is **Dr Accounts Receivable (gross), Cr Charge Income (net), Cr VAT Output (VAT)**. A charge never moves stock and never posts COGS. The source charge link is stored per X-27.
- **No over-invoicing.** The sales-order line stores `quantity_invoiced`; total invoiced quantity
  cannot exceed shipped quantity, or the completed service quantity for non-stock lines. Partial
  shipments may be invoiced separately or cumulatively. Invoiced quantity is tracked in both sales
  and stock units (O2C-38).
- **Dates and AR cutoff.** A sales invoice, credit note and return store a document date (the tax point) and an accounting date; the two are the same for sales documents. The AR cutoff is the period end: a sales document whose accounting date falls in a prior period is rejected after month end. There is no late-AR posting and no backdating. Due date = document date + customer payment terms. Status is
  `ISSUED → PARTIALLY_PAID → PAID`, with `VOID` from `ISSUED` or `PARTIALLY_PAID`. Issuing is part
  of entry and issued invoices are frozen.
- **Posting.** Issuing posts **Dr Accounts Receivable (gross)**, **Cr Sales Revenue (net)** and
  **Cr VAT Output (VAT)**. The AR control account comes from the customer (group or company
  default), revenue resolves through feature 06A, and VAT accounts come from the VAT code. The
  invoice snapshots the control account it posted to.
- **COGS.** Invoicing never posts COGS again. COGS was recognised at shipment by feature 16.
- **Void.** Voiding an issued invoice creates a linked reversal journal and excludes the invoice
  from VAT and aging. The original document remains visible for audit.
- **Credit notes.** A sales credit note uses the same invoice aggregate with type `CREDIT_NOTE`,
  links to the original invoice, and supports full or partial quantities. On issue it posts
  **Dr Sales Revenue (net)**, **Dr VAT Output (VAT)** and **Cr Accounts Receivable (gross)**.
  It cannot exceed the original invoice's remaining creditable amount; cumulative credits are
  tracked.
- **Credit application.** A credit note reduces the original invoice balance first. Any excess
  becomes an unapplied customer credit and is not revenue until applied or written off. VAT impact
  falls in the credit-note issue period.
- **Write-offs.** An invoice, or its unpaid portion, is written off by a posted journal with a fixed
  two-line structure: **Dr Write-Off Expense (gross)** / **Cr Accounts Receivable (gross)**, with
  the AR control from the customer and the write-off account from the company-wide `WRITE_OFF` role
  in 06A. A `WriteOffAllocation` reconciles the journal to the invoice and reduces its open balance
  exactly as a payment allocation does. A reason is mandatory; the permission is
  `sales:invoice:writeoff`; there is no approval step. A full write-off sets the invoice to
  `WRITTEN_OFF`; a partial write-off keeps the derived status. The journal and allocation are
  immutable; reversing the journal removes the allocation and reopens the invoice. Write-offs are
  not cash and are reported separately. VAT bad-debt relief is out of scope and stays with the
  accountant.
- **Returns.** A sales return requires an RMA/return document linked to the original order or
  invoice, a reason code and a disposition: restock, quarantine or damage/scrap. Return receipt
  creates a Stock IN against the chosen location and lot; the financial side creates the credit
  note. Stock and credit are separate but linked; neither alone completes the return.
- **Restock valuation.** A restocked return increases Inventory at the original COGS/WAC.
  A non-restockable return writes the cost off to the appropriate expense with a reason code.
  A return of a lot or serial records the exact lot/serial; if the item is not traceable, the user
  chooses a reason code and the action is audited.
- **Receipts.** Customer receipts reuse the feature-12 `Payment` aggregate with type `RECEIPT`.
  One receipt may allocate to multiple invoices; allocations cannot exceed the receipt amount or
  the open invoice balance, unless the excess is explicitly an unapplied credit. A receipt posts
  **Dr Bank**, **Cr Accounts Receivable**; the bank account supplies the GL account. Receipts store
  the bank date and an accounting date. Cash has no day cutoff: it posts while the period is
  `OPEN`; after close the accounting date moves to the current period and the bank date is
  preserved. Receipts carry `payment_method_id` (R2R-84).
- **OPEN QUESTION — customer refunds.** Customer refund payments have no aggregate home today (12 is supplier-out, 17 is customer-in); `CustomerBankDetails` (feature 05 amendment) stays dormant until a refund command is designed. Recorded as an open question, not a silent assumption.
- **Invoice status derivation.** `PAID` when balance ≤ 0; `PARTIALLY_PAID` when paid > 0 and balance
  > 0. Reversing a receipt reopens the invoice.
- **Credit exposure port.** Implement `CreditExposurePort` for feature 15 using paid and unpaid
  invoice balances, unapplied credits and acknowledged order value not yet invoiced. There is one
  credit calculation, not one per caller.
- **Aging.** Aged receivables group by the snapshotted AR control account and exclude written-off
  balances.
- **UI:** invoice-from-shipment form, invoice view with posting journal, receipt entry and
  allocation, credit-note form, RMA with disposition, write-off action and listing, customer
  credit balance, AR aging.

## Technical Implementation Steps

1. Add models: `SalesInvoice` (type `INVOICE`/`CREDIT_NOTE`, customer, currency, dates, status,
   shipment links, original-invoice link, control-account snapshot, totals) and
   `SalesInvoiceLine` (sales-order line, shipment line, quantities, price, discount, VAT snapshot,
   revenue account). Add `SalesInvoiceCharge` with the source order or shipment charge. Extend the
   shared payment aggregate from feature 12 for `RECEIPT` if not already general. Add
   `SalesReturn`/RMA with reason, disposition, stock-document link and `SalesReturnLine` pointing
   at the original order/invoice/shipment line. Add `WriteOffAllocation` (journal, invoice, amount,
   reason code and text) with a check that the amount does not exceed the open balance and that a
   reason is present. There is no separate write-off document table.
2. Add one Alembic revision; keep it reversible. Add constraints for `quantity_invoiced ≤
   quantity_shipped` and credit notes not exceeding the remaining creditable amount.
3. Implement `SalesInvoiceService.issue()` as the only write path: validate dispatched quantity or
   completed service, resolve the accounting date through feature-06 `resolve_accounting_date("AR", document_date)` (which rejects a prior-period date after month end), copy snapshots and the
   open order/shipment charges with their source links, prevent over-invoice, resolve
   AR/revenue/VAT and charge income accounts through feature 06A, post the journal, update
   `quantity_invoiced`, and audit in one transaction. `void()` posts a linked reversal and excludes
   the document from reports.
4. Implement `CreditNoteService.issue()`: validate remaining creditable amount, post the credit
   journal, apply to the original invoice balance first, then create an unapplied customer credit.
5. Implement receipts by extending `PaymentService` from feature 12: accept `RECEIPT`, resolve the
   cash accounting date through `resolve_accounting_date("CASH", bank_date)`, allocate to invoices,
   derive invoice status, support reversal, and expose unapplied credits.
6. Implement returns: RMA validation, Stock IN through feature 07, valuation at original COGS/WAC
   or expense write-off, and a linked credit note. Restock and credit are separate commands that
   must both be recorded for the return to complete.
7. Implement `WriteOffService.post()` and `reverse()`: validate the open balance and the reason,
   resolve the AR control from the customer and the company-wide `WRITE_OFF` account through 06A,
   call the journal posting service with the fixed `Dr Write-Off Expense / Cr AR` lines, create the
   `WriteOffAllocation`, set `WRITTEN_OFF` on a full write-off and audit in one transaction.
   Reversal posts a linked reversal, removes the allocation and reopens the invoice.
8. Implement `CreditExposurePort` and wire feature 15's credit check to it. Remove any stub.
9. Add permission scopes such as `sales:invoice:view/issue/void/writeoff`, `sales:creditnote:issue`,
   `sales:return:view/process` and `finance:receipt:view/post/reverse`. Bank details remain masked.
10. Build the frontend screens on the transactional-document, entered-order and list patterns in
   `DESIGN.md`. Show the AR control account and posting journal on the invoice.
11. Add tests:
    - `test_O2C_29_invoice_requires_dispatched_quantity`
    - `test_O2C_29_quantity_invoiced_prevents_over_invoice`
    - `test_O2C_29_invoice_references_source_shipment`
    - `test_O2C_30_close_requires_fully_shipped_and_fully_invoiced`
    - `test_O2C_31_shipped_order_cannot_be_cancelled`
    - `test_O2C_33_return_requires_rma_reason_and_disposition`
    - `test_O2C_34_return_creates_stock_in_and_credit_note`
    - `test_O2C_35_credit_note_cannot_exceed_remaining_creditable`
    - `test_O2C_36_traceable_return_records_lot_or_serial`
    - `test_R2R_51_sales_invoice_after_month_end_is_rejected`
    - `test_R2R_51_sales_credit_note_after_month_end_is_rejected`
    - `test_R2R_53_receipt_posts_while_period_is_open`
    - `test_R2R_53_receipt_after_period_close_posts_in_current_period_and_keeps_bank_date`
    - `test_R2R_54_sales_invoice_document_and_accounting_dates_match`
    - `test_R2R_10_invoice_cannot_be_created_from_unshipped_order`
    - `test_R2R_10_non_stock_line_invoiceable_at_acknowledgment`
    - `test_R2R_11_invoice_copies_order_snapshots`
    - `test_R2R_12_due_date_uses_customer_payment_terms`
    - `test_R2R_13_invoice_status_is_derived_from_allocations`
    - `test_R2R_14_invoice_posting_debits_ar_and_credits_revenue_and_vat`
    - `test_O2C_37_sales_charge_posts_to_income_and_not_cogs`
    - `test_X_28_sales_invoice_copies_order_charge_once`
    - `test_X_28_sales_invoice_copies_shipment_charge`
    - `test_R2R_16_void_posts_reversal_and_excludes_from_vat_and_aging`
    - `test_R2R_17_credit_note_posting_reverses_revenue_vat_and_ar`
    - `test_R2R_18_credit_note_applies_to_invoice_then_customer_credit`
    - `test_R2R_19_credit_note_hits_vat_in_issue_period`
    - `test_R2R_20_return_requires_both_stock_and_credit`
    - `test_R2R_32_receipt_allocation_updates_invoice_status`
    - `test_R2R_33_receipt_reversal_reopens_invoice`
    - `test_R2R_34_unapplied_receipt_is_customer_credit`
    - `test_R2R_82_write_off_posts_journal_from_ar_to_company_account`
    - `test_R2R_82_write_off_requires_reason_and_permission`
    - `test_R2R_82_write_off_cannot_exceed_open_balance`
    - `test_R2R_82_write_off_reversal_unallocates_and_reopens`
    - `test_R2R_82_write_off_does_not_reclaim_vat`
    - `test_R2R_83_full_write_off_sets_written_off`
    - `test_R2R_83_partial_write_off_keeps_invoice_open`
    - `test_R2R_83_written_off_balance_leaves_aged_debt`
    - `test_R2R_49_restocked_return_uses_original_cogs_or_writes_off`
    - `test_GLD_05_ar_control_comes_from_customer_and_is_snapshotted`
    - `test_GLD_05_aging_groups_by_control_account`
    - `test_R2R_15_invoicing_does_not_post_cogs_again`
    - `test_X_27_credit_note_and_return_lines_reference_original_lines`
11. Add a browser check of invoice, receipt, credit-note, RMA and write-off screens.

## Acceptance Criteria

- [x] Stock invoices are created only from dispatched quantities; non-stock lines follow the
      documented exception.
- [x] Sales documents use the document date as the accounting date; a prior-period sales document is rejected after month end.
- [x] Receipts carry a bank date and an accounting date, post while the period is open, and keep the bank date after close.
- [x] `quantity_invoiced` prevents over-invoicing; invoice lines copy order snapshots.
- [x] Charges copy from the order or shipment with source links, post to charge income and VAT, and never post COGS.
- [x] Issuing posts Dr AR / Cr Revenue / Cr VAT with AR, revenue and VAT accounts resolved through
      06A; COGS is not posted again.
- [x] Invoice status is derived from receipt allocations; voiding posts a reversal and removes the
      document from VAT and aging.
- [x] Credit notes link the original, cannot exceed the creditable amount and apply to the balance
      before creating customer credit.
- [x] A write-off posts a journal from the AR control to the company write-off account and an
      allocation that reconciles it to the invoice, with a mandatory reason, a dedicated
      permission, no automatic VAT relief and a reversible journal.
- [x] Returns record RMA, reason and disposition, and pair the Stock IN with the credit note;
      restock uses original COGS/WAC or writes off with a reason.
- [x] Receipts reuse the shared payment aggregate, allocate across invoices and support reversal.
- [x] `CreditExposurePort` is the single credit calculation used by feature 15.
- [x] AR aging groups by the snapshotted control account.
- [x] A full write-off sets `WRITTEN_OFF`; a partial write-off keeps the invoice open; written-off
      balances leave aged debt and appear on the customer statement.
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration
      round trip.

## Implementation note (2026-12-17)

Oldest-first customer credit apply: `POST /api/v1/party-credits/{party_credit_id}/apply-oldest-first`
with `{"amount": ...}` applies held customer credit across the customer's open invoices
(`invoice_type = 'INVOICE'`, status `ISSUED`/`PARTIALLY_PAID`, live open balance > 0)
ordered by `document_date ASC, document_number ASC`. Each application calls
`PaymentService.apply_customer_credit` for `min(remaining request, invoice open balance)`
in one transaction, so per-invoice allocations, status derivation, audit and outbox stay
on the single write path. The amount is validated against the credit remaining; a request
above total open AR applies all open invoices and leaves the remainder as credit; no open
invoices, non-open credit and supplier credit reject 422. The response reports the credit
(OPEN / APPLIED per the fixed API contract, mapping the domain's EXHAUSTED fully-applied
status), requested/applied/remaining amounts and the applications in order. Tests:
`backend/app/tests/sales/test_customer_credit_oldest_first.py`. No migration; dev database
head stays `20261217_0047`.
