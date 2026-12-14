# Feature 12 — Supplier Payments, Purchase Returns and Supplier Performance

**Depends on:** 06A, 11
**Goal:** Pay supplier invoices with allocations and credits, handle purchase returns and debit notes, and report supplier performance from posted records.

**Rules:** P2P-21…P2P-24; R2R-26…R2R-34 (AP side), R2R-48, R2R-52…R2R-54; X-27
**Gates:** none. DEC-16 (overpayments held as unapplied party credit) is recorded in ADR-0040 and DEC-17 (credits on account until reconciled to an invoice) in ADR-0041.

## Requirements

- **Payment aggregate.** Build the shared `Payment` and `PaymentAllocation` aggregate used by AP now and by AR receipts in feature 17. Payment type is `PAYMENT` for supplier money out (the AR side later adds `RECEIPT`). Status `POSTED → REVERSED`; corrections are reversals, not edits. The payment’s GL account comes from the selected bank account. Feature 24's payment runs call this service once per supplier; they never add a second payment path. `Payment.payment_method_id` is a FK to the payment method (R2R-84).
- **Posting.** A supplier payment posts **Dr Accounts Payable**, **Cr Bank**, with both accounts resolved by feature 06A (the bank account supplies the bank GL account). One payment can be allocated to multiple invoices; one invoice can receive multiple payments. `PaymentAllocation` rows must not exceed the payment amount or the open invoice balance, unless the excess is explicitly held as supplier credit.
- **Invoice status.** Derived from allocations: `PAID` when balance ≤ 0; `PARTIALLY_PAID` when paid > 0 and balance > 0. Reversing a payment reopens the invoice and reverses its allocations and journal.
- **Credits.** Unapplied payments are held as supplier credits and can be applied later. Credits are not expense or income until applied or written off. A payment cannot exceed the open AP balance plus existing credit unless explicitly recorded as a prepayment/credit.
- **Dates and cutoffs.** Payments store the bank/document date and an accounting date. The accounting date defaults to the document date and determines the period. Cash postings have no day cutoff; they are accepted while the period is `OPEN`. If the document date falls in a `CLOSED` period, the accounting date moves to the current open period and the bank date is preserved. Purchase returns and debit notes follow the AP cutoff: a return dated in the prior period is accepted until the AP cutoff, then posted in the current period with its document date preserved and a late flag.
- **Purchase returns.** Use a `PurchaseReturn` and a debit note. Issue stock through the stock engine, resolve Inventory/AP/VAT/PPV through feature 06A, reduce AP and VAT Input, and link each return and debit-note line to the original receipt/invoice line. Post any difference from the original invoice to PPV (R2R-48). Corrections follow the same reversal rules.
- **Supplier performance.** Derive on-time delivery, fill rate, price variance and rejection/return rate from posted receipts, invoices and returns. Read-only; no manual editing.
- **UI:** payment entry and allocation workbench, supplier credit balance, purchase return and debit note screens, supplier performance panel. Use the data-table and transactional-document patterns.

## Technical Implementation Steps

1. Create `backend/app/domains/finance/payments/` for the shared `Payment` aggregate and `backend/app/domains/purchasing/returns/` for purchase returns.
2. Add models: `Payment`, `PaymentAllocation`, `PartyCredit`, `PurchaseReturn`, `PurchaseReturnLine`, `DebitNote`, `DebitNoteLine`. Add `document_date`, `accounting_date` and `is_late` where applicable. Add checks for allocation sums, positive amounts and unique links. Each return and debit-note line stores its source receipt/invoice line and header. Add the shared payment source-type field so feature 17 can reuse the aggregate.
3. Add one Alembic revision; keep it reversible.
4. Implement `PaymentService.post()` and `reverse()` as the only write path: resolve the accounting date through feature-06 `resolve_accounting_date("CASH", document_date)`, lock the invoice balances, validate allocations, resolve the AP and bank accounts through feature 06A, post the journal, update invoice status, create/apply credit, write audit and outbox. Implement `PurchaseReturnService` to resolve its AP accounting date, post stock OUT and the debit note in one transaction with 06A account resolution.
5. Add endpoints: `POST /api/v1/payments`, `GET /api/v1/payments`, `POST /api/v1/payments/{id}/reverse`, `GET /api/v1/party-credits`, `POST /api/v1/purchase-returns`, `GET /api/v1/purchase-returns`, `GET /api/v1/suppliers/{id}/performance`.
6. Add permission scopes: `purchasing:payment:view/create/reverse`, `purchasing:return:view/create`, `purchasing:performance:view`.
7. Add tests: `test_P2P_21_payment_allocates_to_multiple_invoices`, `test_P2P_21_partial_payment_sets_partially_paid`, `test_P2P_22_payment_cannot_exceed_open_ap_without_credit`, `test_P2P_23_purchase_return_reduces_stock_and_ap`, `test_P2P_24_supplier_performance_is_derived`, `test_R2R_27_unallocated_payment_becomes_supplier_credit`, `test_R2R_31_allocation_sums_are_bounded`, `test_R2R_32_invoice_status_is_derived_from_allocations`, `test_R2R_33_payment_reversal_reopens_invoice`, `test_R2R_34_credit_is_not_expense_until_applied`, `test_R2R_48_purchase_return_difference_posts_to_ppv`, `test_R2R_53_payment_posts_while_period_is_open`, `test_R2R_53_payment_after_period_close_posts_in_current_period_and_keeps_bank_date`, `test_R2R_52_purchase_return_uses_ap_cutoff`, `test_R2R_54_debit_note_keeps_document_date`, `test_X_27_return_line_references_original_line`.
8. Add the frontend screens and wire the generated client.

## Acceptance Criteria

- [x] A payment can be allocated across several invoices; partial payment sets `PARTIALLY_PAID` and full payment sets `PAID`.
- [x] Allocations never exceed the payment or the open invoice balance; excess is held as supplier credit.
- [x] A payment reversal creates a linked reversal journal, removes allocations and reopens the invoice.
- [x] A purchase return issues stock through the stock engine and reduces AP/VAT; any difference from the invoice posts to PPV.
- [x] Payments carry a bank date and an accounting date; they post while the period is open, and after close they post in the current period with the bank date preserved.
- [x] Purchase returns follow the AP cutoff and keep their document date when posted late.
- [x] Supplier performance is derived from posted records and is read-only.
- [x] The payment aggregate is the single write path for both AP and the later AR receipts.
- [x] All accounts come from feature 06A.
- [x] UI shows allocation, credit balance and performance clearly.
- [x] Every endpoint declares a permission scope; writes are idempotent and audited.
- [x] Quality gates pass, including the migration round trip.
