# Feature 08 — Lots, Serials and Traceability

**Depends on:** 07
**Goal:** Add the lot master, per-location lot balances, serial tracking, FEFO/FIFO consumption and forward/backward traceability on top of the stock engine.

**Rules:** P2I-27…P2I-34
**Gates:** none. DEC-05 (lot number unique per product; one lot can split across locations) is recorded in ADR-0032, DEC-06 (always decrement balance and lot balance together) in ADR-0033, and DEC-04 (FEFO/FIFO) is recorded in `CONTEXT.md`.

## Requirements

- **Lot master.** `InventoryLot(product, lot_number, expiry, supplier, received_date, status)` with unique `(product_id, lot_number)`. Status covers sellable, QC hold, expired and blocked. Expiry is optional for non-expiry lots.
- **Expiry on receipt.** Receipt requires an expiry date if and only if `product.expiry_tracked` is true (P2I-29).
- **Lot balances.** `InventoryLotBalance(lot_id, location_id, qty)` with unique `(lot_id, location_id)`. The same lot may exist in several locations without duplicating the lot master. Lot stock must reconcile to `InventoryBalance` for the product/location; a periodic reconciliation job reports mismatches.
- **Serials.** Serial-tracked products have one lot/serial row per unit with quantity 0 or 1 and a unique serial number per product (or globally if the policy requires it). Serial numbers cannot be reused.
- **Receipt, issue, move, adjust.** Receipt of a tracked product requires lot/expiry or serial data. Issue consumes specific lots/serials; move transfers lot balances; adjust preserves lot identity or requires a reason and disposition. Every movement updates the generic balance and the lot balance together (DEC-06).
- **Consumption policy.** Expiry-tracked lots issue FEFO (earliest expiry first, null expiry last, then received date). Non-expiry lots use FIFO. The policy is per product, not per transaction. Expired or QC-held lots are not sellable; allocation/issue blocks them unless a supervisor override with a reason is recorded.
- **Traceability.** Lot/serial → receipt document → movements → shipment/customer. Recall reports can trace forward and backward.
- **UI:** lot list and lot detail with balances by location; serial lookup; traceability view; expiry warning panel. Use the data-table pattern.

## Technical Implementation Steps

1. Extend `backend/app/domains/inventory/` with a `lots/` module containing models, services, schemas and routes.
2. Add models: `InventoryLot`, `InventoryLotBalance`, and the serial fields. Add unique constraints, quantity checks and status checks. Link stock log lines to `lot_id`.
3. Add one Alembic revision; keep it reversible.
4. Extend `StockPostingService` to require and consume lot/serial data for tracked products, update lot balances in the same transaction, and enforce FEFO/FIFO at issue. Do not add a second stock write path.
5. Add endpoints: `GET/POST /api/v1/lots`, `GET /api/v1/lots/{id}`, `GET /api/v1/lots/{id}/trace`, `GET /api/v1/serials/{serial}`. Add a reconciliation job endpoint or scheduled job for lot-vs-balance mismatches.
6. Add tests: `test_P2I_27_lot_number_is_unique_per_product`, `test_P2I_28_same_lot_can_exist_in_two_locations`, `test_P2I_29_fefo_consumes_earliest_expiry`, `test_P2I_29_fifo_consumes_earliest_receipt`, `test_P2I_30_serial_cannot_be_reused`, `test_P2I_31_tracked_receipt_requires_lot`, `test_P2I_32_expired_lot_is_not_sellable`, `test_P2I_33_recall_traces_forward_and_back`, `test_P2I_34_lot_balance_reconciles_to_inventory_balance`.
7. Add property tests for FEFO/FIFO ordering and a reconciliation test with deliberate mismatches.

## Acceptance Criteria

- [x] A lot is unique per product; the same lot has multiple location balances.
- [x] A tracked receipt without lot/expiry or serial data is rejected.
- [x] FEFO and FIFO consume the correct lots and update the generic balance and lot balance together.
- [x] Expired and QC-held lots are excluded from sellable stock and blocked from issue without an audited override.
- [x] A serial number cannot be reused.
- [x] Traceability returns the receipt, movements and shipment/customer for a lot or serial.
- [x] The reconciliation job reports lot-vs-balance mismatches.
- [x] UI shows lot balances by location and the traceability view.
- [x] Quality gates pass, including the migration round trip.
