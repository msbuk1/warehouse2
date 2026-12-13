# Feature 10 — Goods Receipt and Receiving Discrepancies

**Depends on:** 06A, 06C, 07, 08, 09
**Goal:** Receive goods against confirmed purchase orders, post stock and GRNI in one transaction, capture lots and serials, and record over/under-receipt discrepancies without blocking the receipt.

**Rules:** P2P-09…P2P-16; X-27, X-28; R2R-25 (receipt side); P2I-17, P2I-19
**Gates:** none. DEC-09 (over-receipt posts; discrepancy outside a configurable tolerance) is recorded in ADR-0034.

## Requirements

- **Eligibility.** Receipt is allowed only for `30 Confirmed` or `40 Partially Received` POs, against a PO line, with a positive quantity and a valid location. The PO must be active and the line must still have an open quantity within tolerance.
- **Atomic posting.** Receipt creates a `GoodsReceipt`/GRN and a Stock IN document, then posts the stock through feature 07. Receipt is not complete until posting succeeds; the GRN, stock log, inventory balance, WAC, GRNI journal, audit and outbox commit together.
- **Over-receipt.** Use a configurable tolerance (percentage and/or absolute). Inside tolerance, receive normally. Outside tolerance, post the receipt **and** raise a `ReceivingDiscrepancy` for review; do not block, and do not require approval (ADR-0007). Unexpected items are recorded with a discrepancy.
- **Under-receipt.** Allowed; the PO line stays open. The PO becomes `50 Received` only when every line’s received quantity meets or exceeds the ordered quantity within tolerance.
- **Lots and serials.** Batch/lot and expiry/serial capture is mandatory for tracked products. The lot links to supplier, PO/GRN, receipt date and cost. Feature 08 owns the lot model; this feature calls it.
- **Location and barcode lookup.** The GRN location is prefilled from `product_warehouse.default_location_id` (P2I-39); product lookup by optional barcode scan is supported (P2I-37).
- **Discrepancy.** Record type (quantity, price, condition, wrong item), affected line, evidence/notes and user. Discrepancies are informational and do not block posting or invoicing.
- **Corrections.** A posted receipt cannot be deleted or edited. Corrections use a purchase return, reversal or stock adjustment with audit.
- **Receipt charges.** If the PO has a receipt-level charge, recalculate it on the received stock lines and store a `GoodsReceiptCharge` linked to the source PO charge. The charge is not posted at receipt and does not change WAC; the purchase invoice posts it to expense. Order-level PO charges are not recalculated here.
- **Cost and accounts.** Receipt cost comes from the PO line unless a discrepancy records a different cost; the recorded cost drives WAC and invoice matching. Receipt posts **Dr Inventory (receipt net)** and **Cr GRNI (receipt net)** at that cost, with both accounts resolved by feature 06A.
- **UI:** GRN entry from a PO (line picker, received quantity, location, lot/serial, cost, discrepancy), PO receiving progress, and a discrepancy list. Use the transactional-document pattern.

## Technical Implementation Steps

1. Create `backend/app/domains/purchasing/receiving/` with models, schemas, services and routes.
2. Add models: `GoodsReceipt`, `GoodsReceiptLine`, `GoodsReceiptCharge`, `ReceivingDiscrepancy`. Add checks for positive quantity, tolerance and status. Link to the PO line, stock document, lot and source charge.
3. Add one Alembic revision; keep it reversible.
4. Implement `GoodsReceiptService.post()` as the only write path. In one transaction: validate the PO/line, check tolerance, create the GRN and stock IN, call the stock engine (which updates WAC and lot balances), resolve Inventory and GRNI through feature 06A, post the GRNI journal via feature 06, update the PO received quantity/status, write audit and outbox. Raise a discrepancy outside tolerance.
5. Add endpoints: `POST /api/v1/goods-receipts`, `GET /api/v1/goods-receipts`, `GET /api/v1/goods-receipts/{id}`, `POST /api/v1/goods-receipts/{id}/reverse`, `GET /api/v1/receiving-discrepancies`.
6. Add permission scopes: `purchasing:receipt:view/create/reverse`.
7. Add tests: `test_P2P_09_receipt_requires_confirmed_or_partial_po`, `test_P2P_10_receipt_posts_stock_and_grn_together`, `test_P2P_11_over_receipt_posts_and_records_discrepancy`, `test_P2P_12_under_receipt_leaves_line_open`, `test_P2P_12_po_becomes_50_when_all_lines_received`, `test_P2P_13_tracked_receipt_requires_lot`, `test_P2P_14_discrepancy_is_informational`, `test_P2P_15_posted_receipt_cannot_be_deleted`, `test_P2P_16_receipt_cost_drives_wac_and_grni`, `test_X_27_receipt_line_references_po_line`, `test_X_28_goods_receipt_charge_recalculates_on_received_quantity`.
8. Add frontend screens and wire them to the generated client.

## Acceptance Criteria

- [ ] A receipt against a non-confirmed/non-partial PO is rejected.
- [ ] The GRN, stock IN, inventory balance, WAC update, GRNI journal, audit and outbox commit together or not at all.
- [ ] An over-receipt inside tolerance posts normally; outside tolerance posts and records a discrepancy without blocking.
- [ ] An under-receipt leaves the line open and the PO reaches `50 Received` only when all lines are complete within tolerance.
- [ ] A tracked product cannot be received without lot/expiry or serial data.
- [ ] A posted receipt cannot be deleted or edited; correction uses return/reversal/adjustment.
- [ ] Receipt cost drives WAC and the GRNI posting; the invoice does not re-blend WAC.
- [ ] Receipt-level charges recalculate on received stock lines, link to the source PO charge and do not change WAC.
- [ ] Inventory and GRNI accounts come from feature 06A, not from hard-coded codes.
- [ ] The receiving screens show open lines, tolerance and discrepancy state.
- [ ] Quality gates pass, including the migration round trip.
