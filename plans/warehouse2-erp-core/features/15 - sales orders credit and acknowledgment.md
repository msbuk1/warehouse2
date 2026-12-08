# Feature 15 — Sales Orders, Credit, Acknowledgment and Non-Stock Lines

**Depends on:** 03, 05, 06C, 06D, 14
**Goal:** Capture customer orders with resolved pricing, check credit exposure, record approval where required, acknowledge the order, and support non-stock lines on the same order as stock lines.

**Rules:** O2C-01…O2C-06, O2C-16, O2C-17, O2C-24; X-25, X-26, X-28; GLD-08
**Gates:** DEC-30 (approval thresholds for order acknowledgment), DEC-31 (credit limit blocks by default; permissioned override with reason)

## Requirements

- **Create.** A sales order requires an active customer, a warehouse, at least one line, positive quantities, a resolved price and a valid VAT code. Inactive or blocked customers cannot receive new orders. Number generated at creation; never reused.
- **Line types.** Each line references a product whose type is `STOCK`, `SERVICE` or `CHARGE`. Stock lines follow allocation, shipment and COGS. Non-stock lines skip those steps and are invoiceable when the order is acknowledged or the service is completed. A mixed order is allowed.
- **Dimensions.** Each line carries the accounting-dimension map from feature 06D, defaulted from the customer, product and warehouse and overridable with a reason. Shipments and invoices copy the map.
- **Terms and dates.** Customer payment terms set the due date. Required date is explicit or defaults to today + the configured sales lead time. An acknowledged order must have a required date. `sales_leadtime_days` is a company setting on the singleton settings record served by the settings service (06A home, X-35), consumed here for the O2C-04 default.
- **Delivery address and line VAT.** The delivery address defaults from the customer postal address (X-33); line VAT is resolved via R2R-85 and checked for direction via R2R-87.
- **Lines.** Each line snapshots product SKU, description, UoM, unit price, discount, VAT rate, warehouse and warehouse code at entry, plus sales UoM and its snapshotted conversion (O2C-38, extending O2C-05). Snapshot values are not changed by master-data edits. Header totals are derived from stored line totals; the client never supplies authoritative totals. Each line carries its own fulfilment state (`unfulfilled`, `allocated`, `shipped`, `service-completed`, `invoiced`).
- **Status.** `10 Planned → 20 Entered → 30 Acknowledged → 40 Allocated → 60 Shipped → 70 Invoiced → 90 Closed`; `99 Cancelled` from 10/20/30 before shipment. `50` is reserved for packing. For a mixed order, the header status follows the stock fulfilment; non-stock lines are tracked at line level. The order can close when every line is shipped or service-completed and invoiced.
- **Acknowledgment.** Requires `20 Entered`, at least one line and a required date. It sets `30 Acknowledged`, records actor/time, sends the confirmation to the customer, records the approval where required and triggers allocation for stock lines through the feature-16 port. Allocation shortfalls never block acknowledgment. Non-stock lines are not allocated.
- **Credit exposure.** `unpaid invoice balances + acknowledged/partially fulfilled order value not yet invoiced − unapplied customer credit`. If exposure would exceed the credit limit, acknowledgment is blocked by default. A user with `sales:credit:override` may approve with a reason; the override is audited. A customer may be configured warn-only. Implement the invoice/credit side behind a `CreditExposurePort`; feature 17 supplies the real adapter. There must be one credit calculation, not one per caller.
- **Customer hold.** A hold blocks new acknowledgments and optionally shipments; it does not change historical documents.
- **Editing and cancellation.** An acknowledged or allocated order preserves fulfilled quantities and never reduces a line below fulfilled/allocated-in-use. Cancelling in 10/20/30 releases active allocations. Shipped, invoiced, closed and cancelled orders are not editable; after shipment use a return and credit note.
- **Header charges.** The SO header supports flat, weight and volume charges from feature 06C. A charge is calculated from the stock lines for the ordered quantity, carries its own VAT and rolls into the order total. Header charges are separate from `CHARGE` product lines: they do not allocate, ship or post COGS. An order-level charge is billed once; a shipment-level charge is recalculated on the shipped quantity by feature 16. Overrides require a reason and audit.
- **UI:** sales-order list, entered SO form, acknowledged SO view, credit-check panel with exposure/limit/override, customer-hold indicator, line-level fulfilment state and the shared header charges panel. Use the transactional-document and entered-order patterns from `DESIGN.md`.

## Technical Implementation Steps

1. Create `backend/app/domains/sales/orders/` with models, schemas, services and routes.
2. Add models: `SalesOrder`, `SalesOrderLine` with `product_type` snapshot and line fulfilment fields, and `SalesOrderCharge`. Add status/quantity/price checks, unique number and approval links. Use the shared document base from feature 01 and the document-charge mixin from feature 06C.
3. Add one Alembic revision; keep it reversible.
4. Implement `SalesOrderService` as the only write path: create, update in `20`, acknowledge, cancel, close short. Charge changes call `ChargeCalculationService`; totals include charges and their VAT. Acknowledge checks approval and credit, emits the acknowledged event, calls the allocation port for stock lines only and writes audit/outbox in one transaction.
5. Implement `CreditService.exposure()` and `check()` with the `CreditExposurePort`. Add a stub adapter for tests and a no-op until feature 17 supplies invoice/credit data.
6. Add endpoints: `GET/POST /api/v1/sales-orders`, `GET/PATCH /api/v1/sales-orders/{id}`, `POST /api/v1/sales-orders/{id}/acknowledge`, `POST /api/v1/sales-orders/{id}/cancel`, `POST /api/v1/sales-orders/{id}/close-short`, `POST /api/v1/customers/{id}/hold`.
7. Add permission scopes: `sales:order:view/create/edit/acknowledge/cancel`, `sales:credit:override`.
8. Add tests: `test_O2C_01_order_requires_active_customer_and_lines`, `test_O2C_03_order_number_is_not_reused`, `test_O2C_04_required_date_defaults_and_is_required_to_acknowledge`, `test_O2C_05_line_snapshots_survive_master_data_edit`, `test_O2C_06_totals_are_derived_from_lines`, `test_O2C_16_acknowledgment_sends_confirmation_and_triggers_allocation`, `test_O2C_16_shortfall_does_not_block_acknowledgment`, `test_O2C_17_credit_limit_blocks_confirmation`, `test_O2C_17_override_requires_permission_and_reason`, `test_O2C_24_customer_hold_blocks_acknowledgment`, `test_GLD_08_non_stock_line_is_not_allocated`, `test_X_28_sales_order_flat_charge`, `test_X_28_sales_order_weight_charge`, `test_X_28_sales_order_charge_override_requires_reason`.
9. Add the frontend screens and wire the generated client.

## Acceptance Criteria

- [ ] An order cannot be created without an active customer, a warehouse, at least one line, a resolved price and a valid VAT code.
- [ ] Required date defaults correctly and is mandatory before acknowledgment.
- [ ] Line snapshots do not change when master data changes; totals are server-derived.
- [ ] Acknowledgment records actor/time, sends the confirmation, sets `30` and triggers allocation for stock lines only; a shortfall does not block it.
- [ ] Non-stock lines are allowed on the same order as stock lines and are not allocated or shipped.
- [ ] Header charges calculate from stock lines, carry VAT and roll into the order total; they are not stock lines.
- [ ] Credit exposure uses the single formula and port; exceeding the limit blocks by default.
- [ ] Override requires `sales:credit:override`, a reason and an audit record; warn-only customers behave as configured.
- [ ] Cancel is limited to 10/20/30 and releases allocations; shipped orders use returns.
- [ ] Line-level fulfilment lets a mixed order close without a stock shipment for non-stock lines.
- [ ] The sales-order screens match `DESIGN.md` and show the credit panel and line types.
- [ ] Quality gates pass for backend and frontend, including the migration round trip.
