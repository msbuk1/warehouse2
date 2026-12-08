# Feature 09 — Purchase Orders

**Depends on:** 03, 04, 05, 06C, 06D
**Goal:** Let buyers create, edit and confirm purchase orders with snapshotted lines, a shared status code, a separate approval record and an outbound confirmation action.

**Rules:** P2P-02…P2P-08, X-25, X-26, X-28
**Gates:** DEC-30 (approval thresholds for order confirmation)

## Requirements

- **Create.** A purchase order requires an active supplier, a warehouse, at least one line, positive quantity, a unit cost, and a valid UoM and VAT code. The number is generated at creation and never reused. `20 Entered` is editable; after `30 Confirmed`, changes require a revision or cancellation/reissue.
- **Dimensions.** Each line carries the accounting-dimension map from feature 06D, defaulted from the product and warehouse and overridable with a reason. Receipts and invoices copy the map.
- **Line VAT.** Line VAT is resolved via R2R-85 and checked for direction via R2R-87.
- **Status.** `10 Planned → 20 Entered → 30 Confirmed → 40 Partially Received → 50 Received → 90 Closed`; `99 Cancelled` from 10/20/30 when there are no receipts. Invoice matching and payment are not PO statuses.
- **Confirmation.** `20 → 30` is the confirm command. It validates the supplier, lines and any approval requirement, records actor/time, sends or prints the confirmation to the supplier and sets `30 Confirmed`. Approval is a separate record (feature 03); it does not change the status by itself.
- **Planned POs are separate.** A purchase order in `10 Planned` is an order created before entry, not a P2I planned PO. It cannot be released; feature 19 owns release. There is no `25 Released`.
- **On-order projection.** The `on_order_qty` column lives on `product_warehouse` and is maintained transactionally by confirm/receive/cancel/close per P2I-14 (legacy consumed it but never maintained it). It is read-only outside this path and is never manually editable; corrections require an audited adjustment.
- **Editing rules.** A `30 Confirmed` order is read-only except for controlled revision or cancellation/reissue. Cancelling requires no receipts. Close-short (`40 → 90`) belongs to the receiving slice and requires a reason.
- **Charges.** The PO header supports flat, weight and volume charges from feature 06C. A charge is calculated from the stock lines for the ordered quantity, carries its own VAT and rolls into the PO total. It is a commitment and is expensed when the purchase invoice is recorded; it never changes inventory or WAC. Charges can be overridden with a reason and audit.
- **UI:** purchase-order list (reuse `prototype/purchase-orders.html`), entered PO form (reuse `prototype/purchase-order-edit.html`) and confirmed PO view (reuse `prototype/purchase-order.html`). Use the workflow strip and rail from `DESIGN.md`. The supplier is chosen with the record picker, never typed. The shared charges panel sits on the entered and confirmed views.
- **Print/email.** The confirm action exposes a print view and an email/export action. The print layout follows the `DESIGN.md` print rules. The supplier postal address (X-33) is available for the confirmation print.

## Technical Implementation Steps

1. Create `backend/app/domains/purchasing/orders/` with models, schemas, services and routes.
2. Add models: `PurchaseOrder`, `PurchaseOrderLine`, `PurchaseOrderCharge`. Add status/quantity/cost checks, unique number and the approval link. Use the shared document base from feature 01 and the document-charge mixin from feature 06C.
3. Add one Alembic revision; keep it reversible.
4. Implement `PurchaseOrderService` as the only write path: create, update in `20`, confirm, cancel, close short. Charge changes call `ChargeCalculationService`; totals include charges and their VAT. Confirm checks the approval record and writes audit/outbox in the same transaction. Send/print is an adapter, not a second state change.
5. Add endpoints: `GET/POST /api/v1/purchase-orders`, `GET/PATCH /api/v1/purchase-orders/{id}`, `POST /api/v1/purchase-orders/{id}/confirm`, `POST /api/v1/purchase-orders/{id}/cancel`, `POST /api/v1/purchase-orders/{id}/close-short`.
6. Add permission scopes: `purchasing:order:view/create/edit/confirm/cancel`.
7. Add tests: `test_P2P_02_po_requires_active_supplier_and_lines`, `test_P2P_03_po_number_is_not_reused`, `test_P2P_04_po_status_sequence`, `test_P2P_04_confirmation_sends_and_sets_30`, `test_P2P_05_invoice_before_receipt_is_rejected` (interface test), `test_P2P_06_po_in_10_planned_cannot_be_released`, `test_P2P_07_line_snapshots_survive_product_edit`, `test_P2P_08_totals_are_recomputed_from_lines`, `test_X_28_purchase_order_flat_charge`, `test_X_28_purchase_order_weight_charge`, `test_X_28_purchase_order_charge_override_requires_reason`, plus approval-threshold and cancel guard tests.
8. Add the frontend routes and screens; wire the generated client and the record picker.

## Acceptance Criteria

- [ ] A PO cannot be created without an active supplier, a warehouse, at least one line, a positive quantity, a unit cost and a valid UoM/VAT code.
- [ ] The PO number is generated once and never reused.
- [ ] Only `20 Entered` is editable; `30 Confirmed` requires revision or cancel/reissue.
- [ ] Confirm checks the approval record, sends the confirmation and sets `30 Confirmed`.
- [ ] A PO in `10 Planned` cannot be released; there is no `25 Released`.
- [ ] Line snapshots do not change when the product master changes.
- [ ] Charges calculate from stock lines, carry VAT and roll into the PO total; overrides require a reason.
- [ ] Totals are recomputed from line totals; the client cannot override them.
- [ ] The PO screens match the prototype and `DESIGN.md`, including the workflow strip and print view.
- [ ] Every endpoint declares a permission scope; writes are idempotent, ETagged and audited.
- [ ] Quality gates pass for backend and frontend, including the migration round trip.
