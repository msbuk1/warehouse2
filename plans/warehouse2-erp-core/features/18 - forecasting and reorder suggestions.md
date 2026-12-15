# Feature 18 — Forecasting and Reorder Suggestions

**Depends on:** 04, 07, 09
**Goal:** Forecast demand and generate reorder suggestions from inventory position, lead time and policy.

**Rules:** P2I-01…P2I-11, P2I-16
**Gates:** none. DEC-08 (reorder point includes safety stock) is recorded in ADR-0035 and DEC-12 (forecast per product + warehouse + period) in ADR-0036.

## Requirements

- **Forecast.** A forecast is unique per product + warehouse + period. The period is monthly by
  default, with weekly optional. Quantity ≥ 0; confidence 0–100; source is `MANUAL`, `STATISTICAL`
  or `PROMOTIONAL`. Forecast history is retained.
- **Accuracy.** Forecast accuracy is measured against actual **shipments** in the period, not orders,
  and is reported per product/warehouse/period.
- **Policy.** Reorder policy is per product + warehouse: reorder point, safety stock, MOQ, order
  multiple, lead time days and planning method (`MANUAL` or `CALCULATED`).
- **Manual mode.** `reorder_point` is configured directly. **Calculated mode:**
  `reorder_point = safety_stock + average_daily_demand × lead_time_days`, where average daily
  demand comes from the selected forecast horizon. The two modes do not mix silently: switching
  modes requires an explicit choice and is audited.
- **Safety stock.** In manual mode safety stock may not exceed the reorder point; if it does, the
  configuration is rejected.
- **Lead time.** Lead time is per product/supplier. Actual lead time is derived from posted receipts
  and feeds supplier performance and safety-stock review. Supplier grouping and lead times read
  `item_supplier` (P2I-36).
- **Inventory position.** `inventory_position = sellable_on_hand − allocated + on_order`. `on_order`
  is the sum of open PO quantities not yet received and is read-only here; feature 09 maintains it.
  `allocated` is active sales-order reservations. `sellable_on_hand` excludes virtual locations
  (damaged, QC hold, in-transit) and includes only physical, sellable locations.
  `InventoryPositionService` also outputs derived `committed` (allocated + open backordered,
  P2I-15 as amended) alongside the position inputs.
- **Suggestion.** A suggestion is generated when `inventory_position < reorder_point`. The gap is
  `reorder_point − inventory_position`; the recommended quantity is `max(gap, MOQ)` rounded up to
  the order multiple. Safety stock is already in the reorder point and is not added again.
- **Suppression.** Products with an active planned PO, or an open PO that covers the gap, are
  suppressed unless the planner explicitly requests a review.
- **Grouping.** Suggestions group by supplier and warehouse for bulk planned POs. Each proposal
  records its inputs: on hand, allocated, on order, reorder point, safety stock, MOQ, multiple,
  lead time and the forecast used.
- **Horizon.** The planning horizon is explicit: past actuals are immutable; the present is a
  snapshot; near-future firm plans are approved POs and orders; far-future is forecast or tentative.
  Every view shows which horizon it uses.
- **UI:** forecast entry and import, accuracy view, policy editor, suggestion worklist with inputs
  and suppression reasons, and a "create planned PO" action that hands the selected suggestions to
  feature 19.

## Technical Implementation Steps

1. Add models: `DemandForecast` (product, warehouse, period start, period type, quantity,
   confidence, source, version, audit) with a unique key per product/warehouse/period/source
   version; planning values (reorder point, safety stock, MOQ, order multiple, planning method —
   P2I-03) as columns on the existing `product_warehouse` row created in feature 04, not a separate
   `ReorderPolicy` table duplicating the product/warehouse key; `ReorderSuggestion` (policy
   snapshot, suggestion date,
   inventory-position inputs, recommended quantity, supplier, suppression state and reason, status
   `OPEN`/`SUPPRESSED`/`REVIEWED`/`CONVERTED`).
2. Add one Alembic revision; keep it reversible. Add checks for non-negative quantities and the
   safety ≤ reorder-point rule in manual mode.
3. Implement `ForecastService` for manual entry, import, versioning and accuracy against posted
   shipments. Past actuals are immutable.
4. Implement `InventoryPositionService` as a single calculation used by suggestions and reports:
   sellable on-hand (excluding virtual locations) − allocated + on order. Reuse feature 07
   balances and feature 09 open-PO totals; do not duplicate either calculation.
5. Implement `ProductWarehousePolicyService` (planning values live on the `product_warehouse`
   row per step 1) with manual and calculated modes, the formula above, validation
   and audited mode changes.
6. Implement `SuggestionService`: evaluate policies, compute position and gap, apply MOQ/multiple,
   suppress covered products, group by supplier and warehouse, record all inputs and expose a
   review/convert command used by feature 19.
7. Add permission scopes such as `planning:forecast:view/edit/import`,
   `planning:policy:view/edit` and `planning:suggestion:view/review/convert`.
8. Build the frontend screens on the list and form patterns in `DESIGN.md`. Show on-hand,
   allocated, available, on-order and projected separately.
9. Add tests:
   - `test_P2I_01_forecast_unique_per_product_warehouse_period`
   - `test_P2I_01_forecast_quantity_and_confidence_are_validated`
   - `test_P2I_02_forecast_accuracy_uses_shipments_not_orders`
   - `test_P2I_03_reorder_policy_is_per_product_and_warehouse`
   - `test_P2I_04_manual_mode_uses_configured_reorder_point`
   - `test_P2I_04_calculated_mode_uses_safety_plus_lead_time_demand`
   - `test_P2I_04_modes_do_not_mix_silently`
   - `test_P2I_05_safety_stock_above_manual_reorder_point_is_rejected`
   - `test_P2I_06_actual_lead_time_is_derived_from_receipts`
   - `test_P2I_07_inventory_position_formula`
   - `test_P2I_07_inventory_position_includes_on_order`
   - `test_P2I_07_allocated_reduces_position`
   - `test_P2I_08_sellable_on_hand_excludes_virtual_locations`
   - `test_P2I_09_suggestion_uses_max_gap_moq_rounded_to_multiple`
   - `test_P2I_09_safety_stock_is_not_added_twice`
   - `test_P2I_10_suggestion_suppressed_by_active_planned_po`
   - `test_P2I_10_suggestion_suppressed_by_covering_open_po`
   - `test_P2I_10_suppressed_product_can_be_reviewed_explicitly`
   - `test_P2I_11_suggestions_group_by_supplier_and_warehouse`
   - `test_P2I_11_suggestion_records_all_inputs`
   - `test_P2I_16_planning_horizon_is_explicit`
10. Add a property test for the suggestion calculation and a browser check of forecast, policy and
    suggestion screens.

## Acceptance Criteria

- [x] Forecasts are unique per product/warehouse/period and accuracy uses shipments.
- [x] Policy supports manual and calculated reorder points without silent mixing; safety stock
      cannot exceed a manual reorder point.
- [x] Inventory position is calculated once and equals sellable on-hand − allocated + on order.
- [x] Suggestions appear only below the reorder point and use `max(gap, MOQ)` rounded to the
      multiple; safety stock is not double-counted.
- [x] Covered products are suppressed unless explicitly reviewed.
- [x] Suggestions group by supplier and warehouse and record every input for audit.
- [x] The planning horizon is explicit and past actuals are immutable.
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration
      round trip.

## Implementation note (2026-12-15)

Built in three chunks (policy foundation → planning core → frontend) with the
product owner's decisions: manual + import forecasts (source is a label; no
statistical engine in v1), calendar periods, one live forecast row with
audited edits, policy columns on `product_warehouse` written through
`/planning/policies`, forecast-based calculated reorder point (unavailable →
flagged, never substituted), inventory position summing ACTIVE allocation
rows, and on-demand persistent suggestions. Two points defer to feature 19 by
design: planned-PO suppression ships behind a `PlannedPoSuppressor` port
(stub returns false; the `PLANNED_PO_ACTIVE` reason is already in the enum),
and there is no convert / "create planned PO" action in 18 — the `CONVERTED`
status literal is reserved for the 19 handoff. Migration renumbered at merge
to `20261215_0039`; permission catalogue `2026-12-13.9`.
