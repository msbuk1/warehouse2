# Feature 11 — Purchase Invoices and Three-Way Match

**Depends on:** 06A, 06C, 09, 10
**Goal:** Record supplier invoices against received purchase orders, run the three-way match, clear GRNI and post AP, VAT and purchase price variance.

**Rules:** P2P-17…P2P-20, P2P-25; R2R-21…R2R-25, R2R-52, R2R-54; X-27, X-28
**Gates:** none. DEC-25 (price variance to PPV; capitalisation only by policy) is recorded in ADR-0043.

## Requirements

- **Eligibility.** A purchase invoice can be recorded only for a PO in `40 Partially Received` or `50 Received`. Invoicing before receipt has started is rejected. Non-stock purchase lines are the exception: they can be invoiced from `30 Confirmed` because there is no GRN (feature 06A / ADR-0010).
- **Reference.** The supplier’s invoice reference is stored per supplier and must be unique for that supplier. Duplicate references are rejected unless the earlier invoice was voided/reissued.
- **Lines and match.** Invoice lines reference PO lines and received quantities. Invoiced quantity cannot exceed received quantity for stock lines. Invoiced unit cost is compared with the PO/receipt cost within a configured tolerance. The match result is `MATCHED`, `PRICE_VARIANCE`, `QUANTITY_VARIANCE` or `UNMATCHED`; every invoice stores its result. Variances are flagged, not blocked; quantity above received is rejected.
- **Status.** `RECORDED → PARTIALLY_PAID → PAID`, plus `VOID`. Recording is part of entry and freezes the invoice. There is no draft or approval state. Corrections use debit note or void with a reversal journal.
- **Posting.** Stock lines record **Dr GRNI (receipt net)**, **Dr VAT Input (VAT)**, **Dr/Cr PPV**, **Cr Accounts Payable (invoice gross)**. Non-stock lines record **Dr Purchase Expense**, **Dr VAT Input**, **Cr Accounts Payable**. Inventory is not debited again; WAC is not re-blended. If policy capitalises the variance, adjust Inventory instead of PPV (DEC-25). All accounts are resolved by feature 06A.
- **Dates and AP cutoff.** The invoice stores the supplier’s **document date** (the tax point) and an **accounting date** that determines the posting period. The accounting date defaults to the document date. If the document date falls in a period whose AP cutoff has passed, the accounting date moves to the current open period, the document date is preserved and the invoice is flagged **late**. The cutoff is resolved by the feature-06 `FiscalCalendarService`; this feature does not implement its own check.
- **Charges.** The invoice copies the open PO charges and records the source. An order-level charge is copied once, on the first invoice; a receipt-level charge is copied from the `GoodsReceiptCharge` that recalculated it. The user may override the amount with a reason; the supplier’s actual charge wins. Posting is **Dr Charge Expense, Dr VAT Input, Cr Accounts Payable**. The charge never debits Inventory, changes WAC or enters valuation. Charge accounts resolve through feature 06A using the charge definition.
- **Totals and tax.** Line net/VAT/gross are rounded per line; invoice totals are the sum of rounded lines plus charges and their VAT. The tax rate and currency are snapshotted. The document date is the tax point in v1 (DEC-28, feature 17 owns the shared invoice rule). Effective-dated reference data uses the document date; the journal posts in the accounting period. Line VAT defaults via R2R-85 resolution and direction is checked via R2R-87.
- **UI:** purchase-invoice entry from a received PO, match-result panel, variance review, duplicate-reference error, invoice list and detail, document and accounting dates with the late flag. Non-stock lines show the resolved purchase expense account. Use transactional-document and data-table patterns.

## Technical Implementation Steps

1. Create `backend/app/domains/purchasing/invoices/` with models, schemas, services and routes.
2. Add models: `PurchaseInvoice`, `PurchaseInvoiceLine`, `PurchaseInvoiceCharge`, and the match-result fields. Add `document_date`, `accounting_date` and `is_late`; add unique `(supplier_id, invoice_reference)`, quantity/cost checks and the source-PO/receipt links. Each line stores its source PO line and GRN line; each charge stores its source PO charge or receipt charge. Add the product type/non-stock flag to the line snapshot.
3. Add one Alembic revision; keep it reversible.
4. Implement `PurchaseInvoiceService.record()` as the only write path. In one transaction: validate the PO/receipt, check duplicate reference, run the match, call feature-06 `resolve_accounting_date("AP", document_date)` to get the accounting date and late flag, create the invoice, lines and charges, copy the open PO charges with their source links, resolve GRNI/VAT/PPV/AP, Purchase Expense and charge accounts through feature 06A, post the journal in the accounting period through feature 06, update the PO progress read model, write audit and outbox. Do not call the stock engine and do not debit Inventory for charges.
5. Add endpoints: `POST /api/v1/purchase-invoices`, `GET /api/v1/purchase-invoices`, `GET /api/v1/purchase-invoices/{id}`, `POST /api/v1/purchase-invoices/{id}/void`, `GET /api/v1/purchase-invoices/{id}/match`.
6. Add permission scopes: `purchasing:invoice:view/create/void`.
7. Add tests: `test_P2P_17_invoice_before_receipt_is_rejected`, `test_P2P_17_invoiced_quantity_cannot_exceed_received`, `test_P2P_18_duplicate_supplier_reference_is_rejected`, `test_P2P_19_match_result_is_recorded`, `test_P2P_19_price_variance_is_flagged_not_blocked`, `test_P2P_20_invoice_posts_grni_vat_ppv_ap`, `test_P2P_20_invoice_does_not_debit_inventory_again`, `test_P2P_25_purchase_charge_posts_to_expense_not_inventory`, `test_X_28_purchase_invoice_copies_po_charge`, `test_X_28_purchase_charge_override_requires_reason`, `test_R2R_21_invoice_requires_received_po`, `test_R2R_22_supplier_reference_unique`, `test_R2R_24_quantity_above_received_rejected`, `test_R2R_25_ppv_posting`, `test_R2R_52_purchase_invoice_within_ap_window_posts_in_document_period`, `test_R2R_54_late_purchase_invoice_posts_in_current_period_and_keeps_document_date`, `test_R2R_54_late_purchase_invoice_is_flagged`, `test_X_27_invoice_line_references_receipt_line`, plus a non-stock invoice test.
8. Add the frontend screens and wire the generated client.

## Acceptance Criteria

- [x] A stock invoice cannot be recorded before receipt has started; non-stock lines have an explicit exception.
- [x] Invoiced quantity cannot exceed received quantity for stock lines.
- [x] A duplicate supplier invoice reference is rejected per supplier.
- [x] The three-way match result is stored and visible; price variance is flagged, not blocked.
- [x] Stock lines post GRNI, VAT Input, PPV and AP; non-stock lines post Purchase Expense, VAT and AP; Inventory is not debited again and WAC is unchanged.
- [x] Voiding creates a linked reversal and keeps the original visible.
- [x] Charges copy from the PO or receipt with source links, post to expense and VAT, and never debit Inventory or change WAC.
- [x] Invoice totals are the sum of rounded line totals plus charges; tax and currency are snapshotted.
- [x] The invoice stores a document date and an accounting date; a late invoice keeps its document date, posts in the current period and is flagged.
- [x] All accounts come from feature 06A.
- [x] The invoice screen shows the match result, variance and non-stock expense account.
- [x] Quality gates pass, including the migration round trip.
