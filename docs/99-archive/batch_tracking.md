# Batch/Serial Tracking — Design Document

## Task 11: Track individual batches or serial numbers through the supply chain.

## Problem
Current system tracks stock at product+location level only. No way to:
- Identify which batch a unit came from
- Track expiry dates per batch
- Consume stock FIFO by batch
- Track individual serial numbers
- Provide full traceability (batch → receipt doc → issue doc → customer)

## Design

### 1. New Model: `ProductBatch`

Represents a specific batch/lot of a product received at a location.

```python
class ProductBatch(db.Model):
    __tablename__ = 'product_batches'

    id              PK
    batch_number    String — user-supplied or auto-generated (e.g. B-20260604-001)
    product_id      FK → products.id
    location_id     FK → stock_locations.id
    head_id         FK → whs_trans_head.id — the IN document that received this batch
    line_id         FK → whs_trans_line.id — specific line within that document
    quantity_on_hand Integer — remaining qty in this batch (1 for serial-tracked)
    unit_cost       Numeric(15,4) — WAC for this specific batch
    received_date   Date — when received
    expiry_date     Date nullable — for perishables
    status          Enum(ACTIVE, CONSUMED, EXPIRED)

    # Unique constraint: batch_number + product_id
```

**Serial numbers**: For serial-tracked products, `quantity_on_hand` is always 0 or 1, and `batch_number` IS the serial number. One `ProductBatch` row per serial.

### 2. Schema Changes to Existing Models

#### `StockLog`
Add: `batch_id FK → product_batches.id nullable` — links every stock movement to its batch.

#### `WhsTransLine`
Add: `batch_number String nullable` — user-supplied on IN, populated on OUT when consuming.

### 3. Workflow

#### Stock IN (Receiving) — Modified
1. User enters batch number (or auto-generated) per line on the IN document
2. On post: for each line, create a `ProductBatch` row with qty, cost, received_date
3. Link StockLog entry to the new batch
4. InventoryBalance incremented (unchanged)

#### Stock OUT (Issuing) — Modified
1. User specifies product + qty + source location (unchanged)
2. On post: consume from batches FIFO (oldest received_date first)
3. For each batch consumed: create StockLog with `batch_id`, decrement batch qty
4. If a batch is fully consumed → status = CONSUMED
5. If qty_on_hand reaches 0 across all batches → InventoryBalance decremented

#### Stock MOVE — Modified
Same as OUT then IN: decrement from source batch, create new batch at destination.

### 4. FIFO Consumption Algorithm (Stock OUT post)

```
remaining = line.quantity
for batch in ProductBatch.query.filter_by(
    product_id=product_id, location_id=location_id, status='ACTIVE'
).order_by(ProductBatch.received_date, ProductBatch.id):
    if remaining <= 0: break
    consume = min(remaining, batch.quantity_on_hand)
    batch.quantity_on_hand -= consume
    if batch.quantity_on_hand == 0: batch.status = 'CONSUMED'
    StockLog(batch_id=batch.id, quantity=-consume, log_type='OUT')
    remaining -= consume
if remaining > 0 and not allow_negative_stock: raise error
```

### 5. API Additions

- `GET /api/batches` — list active batches (filter by product/location)
- `GET /api/stock/out/batches?product_id=X&location_id=Y` — available batches for picking (FIFO-ordered)
- `POST /api/stock/in` — now accepts `batch_number` per line
- `POST /api/stock/out/<id>/post` — consumes batches FIFO, returns which batches were consumed

### 6. Migration Strategy

- Add new tables/columns via Alembic migration
- Backfill: existing StockLog entries get `batch_id=NULL` (pre-batch era)
- Existing InventoryBalance rows remain valid (denormalized total)

## Future Enhancements (out of scope)
- Expiry-based alerts (Task 11+)
- Batch recall (find all docs containing a batch)
- Serial-specific workflows (warranty tracking)
- FEFO (First Expired First Out) variant of FIFO
