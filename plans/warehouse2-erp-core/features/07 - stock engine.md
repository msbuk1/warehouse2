# Feature 07 — Stock Engine: Balances, Movements, WAC and Valuation

**Depends on:** 04, 06, 06A
**Goal:** Provide the single transactional stock engine that owns on-hand, allocated and lot-aware balances, writes every quantity change to an append-only log, and values receipts at WAC.

**Rules:** P2I-17…P2I-21, P2I-25; R2R-43, R2R-46, R2R-47; X-02…X-04
**Gates:** none (DEC-19 recorded in ADR-0025; DEC-22/DEC-29 recorded in ADR-0027/0028). DEC-02 and DEC-21 are recorded in `CONTEXT.md`.

## Requirements

- **Balances.** `InventoryBalance` is unique per `(product, location)` and stores `on_hand` and `allocated` as decimals. `StockLog` is append-only and records product, location, lot (nullable until feature 08), quantity delta, movement type (`IN`, `OUT`, `MOVE`, `ADJUST`), source document, cost and timestamp.
- **Posting rule.** Every quantity change creates a `StockLog` entry and updates `InventoryBalance` in the same transaction. There is no direct balance edit. Stock documents are posted on entry and immutable; corrections use reversal. Status is `POSTED → REVERSED`.
- **OUT.** Checks `on_hand − allocated` at the location. Negative stock is allowed only when `product_warehouse.allow_negative_stock` permits it (P2I-38) and never below zero at the warehouse total; that floor is always enforced. The check and the decrement run under a row lock.
- **MOVE.** Decrements the source and increments the destination atomically with two log entries. Source and destination must differ and belong to the document’s warehouse or an approved inter-warehouse transfer. Transfers do not create a GL entry. MOVE may not dip into allocated stock regardless of the flag (legacy behaviour was inconsistent here; this is the new system's rule).
- **ADJUST.** Sets the absolute physical quantity, computes the variance, requires a reason code and posts on entry. It posts the variance at WAC to Inventory and Stock Adjustment Expense (R2R-46). There is no approval gate; corrections use reversal.
- **WAC.** At goods receipt: `new_wac = ((qty_on_hand × wac) + (received_qty × receipt_cost)) / (qty_on_hand + received_qty)`, 4 dp, zero when the denominator is ≤ 0. The purchase invoice never re-blends WAC (DEC-02). Global product WAC in v1 (DEC-29).
- **Valuation.** Inventory valuation is `SUM(quantity_on_hand × product WAC)` across locations at the report date. Negative quantities are included only if negative stock is permitted and are called out. Transfers do not change total value.
- **Allocation primitive.** Expose `reserve`/`release` methods that change `allocated` only; allocation is a reservation, never a stock movement. Feature 16 consumes these methods.
- **Account resolution.** Any ledger posting from the stock engine uses the feature 06A account-determination service. No nominal code is hard-coded in the stock module.
- **Capacity.** If location capacity is configured, validate weight/volume on receipt/putaway; an override requires permission and audit.
- **UI:** stock-on-hand list with on-hand/allocated/available columns; stock movement, adjustment and transfer screens built on the transactional-document pattern.

## Technical Implementation Steps

1. Create `backend/app/domains/inventory/stock/` with models, schemas, services and routes.
2. Add models: `InventoryBalance`, `StockLog`, `StockDocument`, `StockDocumentLine`. Add the unique balance key, checks for non-negative allocated and quantity precision, and the append-only log.
3. Add one Alembic revision; keep it reversible.
4. Implement `StockPostingService` as the only write path for `IN`, `OUT`, `MOVE` and `ADJUST`: lock the balance rows, validate availability, write logs and balances, update WAC on `IN`, and write audit and outbox. Return the valuation/posting data to the owning use case; the receipt, shipment or adjustment use case posts the ledger entry exactly once using feature 06A account resolution. Do not post the same journal in both the stock engine and the caller.
5. Add endpoints: `GET /api/v1/stock/balances`, `POST /api/v1/stock/movements`, `/stock/adjustments`, `/stock/transfers`, `GET /api/v1/stock/log`. Use `Idempotency-Key` on every write.
6. Add tests: `test_P2I_17_balance_and_log_update_together`, `test_P2I_18_posted_stock_document_is_immutable`, `test_P2I_19_out_checks_sellable_availability`, `test_P2I_20_move_writes_two_logs_and_no_gl`, `test_P2I_21_adjust_posts_variance_with_reason`, `test_R2R_43_valuation_uses_wac`, `test_R2R_46_adjustment_posts_to_expense`, plus a concurrency test for two OUTs against the same balance and a property test for WAC.
7. Add the frontend screens using the data-table and transactional-document patterns.

## Acceptance Criteria

- [x] Every quantity change writes one `StockLog` row and updates the balance in one transaction; no endpoint edits a balance directly.
- [x] An OUT that would breach available stock is rejected unless the policy allows negative stock; the warehouse total never goes negative.
- [x] Two concurrent OUTs against the same balance serialize and one fails or retries.
- [x] A MOVE writes two logs, changes total value by zero and creates no journal.
- [x] An ADJUST requires a reason and posts the variance to Stock Adjustment Expense at WAC using account determination.
- [x] WAC is calculated at receipt to 4 dp and is not changed by a purchase invoice. (Invoice-side proof lands with feature 11; engine-side blend/no-reblend proven here.)
- [x] Inventory valuation uses on-hand × WAC and calls out negative quantities.
- [x] The allocation reserve/release primitive changes `allocated` only.
- [x] UI matches `DESIGN.md` and shows on-hand, allocated and available separately.
- [x] Quality gates pass, including the migration round trip.

## Implementation note (2026-12-17)

Stock document responses (`GET /api/v1/stock/documents/{id}` and the movement,
transfer, adjustment and reverse responses) resolve each line's stored
dimension map against the dimension registry into `StockDimensionOut` entries
(`dimension_id`/`value_id` plus codes and names, sorted by dimension then value
code; empty list when unset), and resolve `source_type`/`source_id` for goods
receipts, shipments and stock counts into `source_document_number` while
keeping the raw lineage columns. No migration is needed.
