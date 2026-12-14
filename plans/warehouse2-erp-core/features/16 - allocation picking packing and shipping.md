# Feature 16 — Allocation, Picking, Packing and Shipping

**Depends on:** 06A, 06C, 07, 08, 15
**Goal:** Reserve stock against acknowledged sales orders, pick, pack and dispatch it, and post COGS at shipment.

**Rules:** O2C-18…O2C-23, O2C-25…O2C-28, O2C-32; P2I-19, P2I-20; R2R-15; X-27, X-28
**Gates:** none.

## Requirements

- **Allocation is a reservation.** Allocation calls the feature-07 `reserve`/`release` primitive and
  changes `allocated` only. It never writes a `StockLog` entry and never moves stock.
- **Location selection.** Allocation reserves `available = sellable on-hand − allocated` at specific
  locations (and lots or serials where tracked). It attempts one location for the full outstanding
  quantity first, then splits across locations in zone/rack/shelf order; allocation tries
  `default_location_id` before that zone/rack/shelf order (P2I-39, O2C-19).
- **Lot and serial policy.** Lot-tracked products follow the product's policy (FEFO or FIFO).
  Serial-tracked products reserve specific serials. Non-traceable products reserve quantity only.
- **No oversell.** Allocation never exceeds available stock at a location. Reservation and balance
  update run under a row lock; concurrent losers retry or report a shortfall. Shortfalls never
  block acknowledgment.
- **Sales-to-stock conversion.** Allocation and fulfilment convert the sales-UoM quantity to stock quantity via the snapshotted conversion (O2C-38).
- **Line state.** A line is unallocated, partially allocated or fully allocated, derived from
  `quantity_allocated` against `quantity_ordered − quantity_fulfilled − quantity_cancelled`.
  The state is not stored independently.
- **Release.** Releasing an allocation returns quantity to available stock. Cancelling an order in
  `10 Planned`, `20 Entered` or `30 Acknowledged` releases all active allocations. Releasing a
  fulfilled allocation is rejected.
- **Editing.** Editing a `30 Acknowledged` or `40 Allocated` order preserves fulfilled quantities,
  never reduces a line below fulfilled or allocated-in-use, and re-runs allocation for any increase.
  `60 Shipped`, `70 Invoiced`, `90 Closed` and `99 Cancelled` orders are not editable.
- **Fulfilment.** Fulfilment starts from active allocations and creates a Stock OUT document per
  warehouse shipment. The OUT posting decrements both allocated and on-hand through the stock
  engine. Any internal MOVE (for example to a packing location) uses the atomic stock-engine MOVE.
- **Picking.** Picking can be partial and can short-pick. A short-pick records the actual quantity,
  releases the unfulfilled allocation and leaves the line open or backordered. It never creates a
  negative stock movement without an audit record. Pick confirmation may optionally use barcode scan (P2I-37).
- **Shipment charges.** If the SO has a shipment-level charge, recalculate it on the shipped stock lines using the actual packed weight or volume where captured, and store a `ShipmentCharge` linked to the source SO charge. Order-level charges are not recalculated here. The invoice copies the shipment charge; no GL is posted at shipment for the charge.
- **Packing and dispatch.** Packing records packages, quantities and weights. A shipment records
  carrier, tracking number, dispatch date and delivery address (defaulted from the customer
  postal address, X-33). A shipment is invoiceable only when
  dispatched; a packed but undispatched shipment is not.
- **Order status.** Partial shipments stay at `40 Allocated`. The order reaches `60 Shipped` only when
  every stock line is dispatched. `50` is reserved for packing. Delivery or POD is a separate date,
  not a status. Shipped orders cannot be reopened; use a return and credit note.
- **Backorders.** Backordered lines stay open until fulfilled, cancelled with customer consent or
  closed by policy. Replenishment receipts can auto-allocate to backorders by required date, then
  order date.
- **Non-stock lines.** `SERVICE` and `CHARGE` lines are never allocated, picked or shipped. They are
  fulfilled by service completion. A mixed order follows the stock fulfilment for its header status
  and tracks non-stock lines at line level.
- **COGS at shipment.** Dispatching posts **Dr COGS (shipped qty × WAC at shipment)** and
  **Cr Inventory**, one journal per shipment, lines grouped by product/cost. Both accounts resolve
  through feature 06A; no nominal code is hard-coded. Invoicing never posts COGS again.
- **UI:** allocation worklist with shortfall reasons, pick list by location and lot, pack station
  with packages and weights, dispatch form with carrier/tracking, shipment view showing the COGS
  journal and the invoiceable state.

## Technical Implementation Steps

1. Add models: `SalesOrderAllocation` (sales-order line, product, warehouse, location, lot/serial
   nullable, quantity, state `ACTIVE`/`RELEASED`/`FULFILLED`, created/released timestamps, actor);
   `Shipment` (number, warehouse, carrier, tracking, dispatch date, delivery address, status
   `PACKED`/`DISPATCHED`); `ShipmentLine` (sales-order line, allocation, quantity picked, quantity
   shipped, short-pick reason); `ShipmentCharge` (source SO charge, basis quantity, amount, VAT
   snapshot); `Package` (shipment, weight, dimensions). Add checks for positive quantities and
   unique shipment numbers. Use the shared document base from feature 01 and the document-charge
   mixin from feature 06C.
2. Add one Alembic revision; keep it reversible. No new `StockLog` movement types: allocation writes
   no log row.
3. Implement `AllocationService`: select locations in zone/rack/shelf order, choose lots by FEFO/FIFO
   or serials, lock balances, call `reserve`, write allocation rows and audit in one transaction.
   Retry on lock conflict and surface a shortfall result. `release()` returns quantity through the
   stock engine and marks rows `RELEASED`.
4. Implement `ShipmentService`: create a shipment from active allocations, record pick quantities,
   release short-picked allocations, register packages and dispatch details. Dispatch writes the
   Stock OUT through the stock engine, updates line fulfilment, derives the allocation state and
   calls the ledger to post the COGS journal via feature 06A in the same transaction.
5. Derive order status from line fulfilment: all stock lines dispatched → `60`, otherwise stay at
   `40`. Block edits above `40`. Implement auto-allocation on receipt for backorders by required
   date, then order date.
6. Add permission scopes such as `sales:allocation:view/allocate/release` and
   `warehouse:pick:view/execute`, `warehouse:ship:dispatch`. All state changes are audited.
7. Build the frontend screens on the transactional-document and list patterns in `DESIGN.md`.
   Show on-hand, allocated and available separately; never show an allocation as a movement.
8. Add tests:
   - `test_O2C_18_allocation_is_reservation_not_movement`
   - `test_O2C_19_single_location_first_then_zone_rack_shelf_split`
   - `test_O2C_19_lot_tracked_uses_fefo_or_fifo`
   - `test_O2C_19_serial_tracked_reserves_specific_serials`
   - `test_O2C_20_allocation_never_exceeds_location_available`
   - `test_O2C_20_concurrent_allocation_does_not_oversell`
   - `test_O2C_21_line_allocation_state_is_derived`
   - `test_O2C_22_release_returns_quantity_to_available`
   - `test_O2C_22_cancel_in_acknowledged_releases_all_allocations`
   - `test_O2C_23_edit_preserves_fulfilled_and_reallocates_increase`
   - `test_O2C_23_shipped_order_is_not_editable`
   - `test_O2C_25_dispatch_posts_stock_out_per_warehouse`
   - `test_O2C_26_short_pick_releases_unfulfilled_and_leaves_backorder`
   - `test_O2C_27_shipment_records_carrier_tracking_and_dispatch_date`
   - `test_O2C_27_shipment_is_invoiceable_only_when_dispatched`
   - `test_O2C_28_partial_shipment_stays_40_and_all_dispatched_reaches_60`
   - `test_O2C_32_backorder_auto_allocates_on_receipt_by_required_date`
   - `test_P2I_19_out_respects_sellable_availability`
   - `test_P2I_20_internal_move_is_atomic`
   - `test_R2R_15_cogs_posts_at_shipment_at_wac`
   - `test_R2R_15_one_journal_per_shipment`
   - `test_X_27_shipment_line_references_sales_order_line`
   - `test_X_28_shipment_charge_recalculates_on_shipped_quantity`
   - `test_GLD_08_non_stock_line_is_never_allocated_or_shipped`
9. Add a concurrency test that runs two allocations against the same balance, and a browser check
   of allocation, pick, pack and dispatch screens.

## Acceptance Criteria

- [x] Allocation changes `allocated` only and writes no stock movement.
- [x] Location, lot and serial selection follows O2C-19; available stock is never exceeded.
- [x] Line allocation state is derived; release and cancellation return quantity to available.
- [x] Editing preserves fulfilled quantities and re-allocates increases; shipped orders are locked.
- [x] Dispatch posts the Stock OUT and one COGS journal per shipment at WAC through feature 06A; COGS excludes header charges.
- [x] Shipment-level charges recalculate on the shipped stock lines, link to the source SO charge and post no GL at shipment.
- [x] Short-picks release the unfulfilled allocation and leave the line backordered.
- [x] Partial shipments stay at `40`; all lines dispatched reaches `60`; invoiceable only when
      dispatched.
- [x] Backorders reopen and auto-allocate on receipt by required date then order date.
- [x] Non-stock lines are never allocated, picked or shipped.
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration
      round trip.
