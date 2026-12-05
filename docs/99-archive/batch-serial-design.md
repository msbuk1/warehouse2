# Batch / Serial Tracking — Design Document
> Task 11 | May 30, 2026

## Current State (What Already Exists)

Models/Schema:
- `ProductBatch` model defined in models.py with: batch_number, product_id, location_id, head_id (FK→WhsTransHead), line_id (FK→WhsTransLine), quantity_on_hand, unit_cost, received_date, expiry_date, status (ACTIVE/CONSUMED/EXPIRED), created_at
- `product_batches` table exists in DB
- `StockLog.batch_id` FK column exists (links stock movements to specific batches)
- `WhsTransLine.batch_number` column exists (VARCHAR snapshot)
- `Product.tracking_type` column exists: NONE / BATCH / SERIAL

UI:
- `batches.html` template fully built — DataTable grid, filters (type/status/batch#/expiry), CRUD modal, expiring-soon alert
- Sidebar link at `/batches` labeled "Batch / Serial"

## What's Missing (Implementation Plan)

### 1. API Routes (new blueprint: `batch_routes.py`)

```
GET    /api/batches              — list with filters (tracking_type, status, batch_number, expiry)
GET    /api/batches/<id>         — single batch detail
POST   /api/batches              — create batch (manual or via Stock IN)
PUT    /api/batches/<id>         — update batch
DELETE /api/batches/<id>         — delete batch (only if qty=0 or ACTIVE)
GET    /api/batches/expiring     — batches expiring within N days (?days=30)
GET    /api/batches/by-product/<product_id> — batches for a product (for Stock OUT selection)
```

### 2. Page Route

Add to `main.py`:
```
@bp.route('/batches')
@permission_required('stock:view_batches')  # or reuse existing
@login_required
def batches():
    return render_template('pages/batches.html')
```

### 3. Permission Slugs

Add to `seed_rbac()`:
- `batches:list` — View batch/serial list
- `batches:create` — Create batches
- `batches:edit` — Edit batch details
- `batches:delete` — Delete batches

Assign all to Admin role.

### 4. Stock IN Integration — Auto-Create Batches on Receipt

When posting a Stock IN document with batch-tracked products:
- WhsTransLine.batch_number is populated from user input or auto-generated
- On POST: create `ProductBatch` row per line where batch_number is set
  - quantity_on_hand = line quantity
  - unit_cost = line unit_cost
  - received_date = doc_date
  - status = ACTIVE
  - head_id + line_id set from the document
- StockLog entry gets batch_id populated

UI change needed: add "Batch #" input field to Stock IN lines grid (visible only for BATCH/SERIAL tracked products).

### 5. Stock OUT Integration — Batch Consumption (FEFO)

When posting a Stock OUT document for batch-tracked products:
- User selects which batch(es) to consume from (batch selection modal)
- Allocation follows FEFO (First Expired, First Out) by default
- On POST: decrement ProductBatch.quantity_on_hand
- If batch qty reaches 0 → status = CONSUMED
- StockLog entry gets batch_id populated
- If total requested qty > available across batches → error (insufficient batch stock)

### 6. Stock IN Template — Batch Number Column

Add to stock_in.html lines table:
- "Batch #" column (visible when product is BATCH/SERIAL tracked)
- Text input, placeholder: "Enter or scan"
- On Stock IN post, flow: Stock IN → create batch → link

### 7. Stock Batch Traceability Report

New page: `/reports/batch-traceability`
- Input: batch_number or product_id
- Shows full chain: IN → MOVEs → OUT for a batch
- Columns: Date, Doc#, Type, Qty In, Qty Out, Running Balance, Location

### 8. DB migrations

New migration needed for:
- Any missing columns (verify all model columns are in DB)
- Add unique constraint on product_batches if not present
- Add indexes on frequently queried columns (batch_number, product_id, expiry_date, status)

## Design Decisions

### Single Table for Batch + Serial
Use `product_batches` for both. Serial-tracked products always have quantity_on_hand 0 or 1, one row per serial number. For serial, batch_number IS the serial number.

### FEFO Default
Stock OUT consumes batches by earliest expiry first (FEFO). User can override to pick specific batch.

### Batch Number Uniqueness
Unique per product (uq_batch_number_product constraint exists). Format is free-text — user enters supplier lot number, internal code, or scans barcode.

### Auto-Generated Batch Numbers (Configurable)
SystemConfig key: `batch.auto_generate` (bool, default False)
SystemConfig key: `batch.auto_prefix` (string, default "BATCH")
Auto-format: `{PREFIX}-{YYYYMMDD}-{SEQ:04d}` (only when user leaves batch# blank on IN)

### Stock IN Batch Flow
1. User enters batch number on line (or auto-generated)
2. On post: ProductBatch row created, linked to document
3. InventoryBalance incremented (existing WAC logic unchanged)
4. StockLog entry gets batch_id

### Stock OUT Batch Flow
1. User adds product to OUT lines
2. System shows available batches (FEFO ordered) in batch picker modal
3. User selects batch + qty (can split across multiple batches per line)
4. On post: ProductBatch.quantity_on_hand decremented, StockLog gets batch_id
5. If batch qty → 0, status = CONSUMED

## Files to Create/Modify

Create:
- `app/batch_routes.py` — batch CRUD API blueprint
- `app/templates/pages/batch_traceability.html` — trace report page

Modify:
- `app/__init__.py` — register batch_routes blueprint
- `app/main.py` — add `/batches` page route
- `app/models.py` — add batch permissions to seed_rbac()
- `app/routes.py` — Stock IN POST to create batches, Stock OUT POST to consume batches
- `app/templates/pages/stock_in.html` — add batch# column to lines
- `app/templates/pages/stock_out.html` — add batch selection UI (or implement as part of Task 05)
- `app/templates/includes/sidebar.html` — add Batch Traceability report link

## Implementation Order

Phase A — Foundation (this task):
1. Create batch_routes.py with full CRUD API
2. Add /batches page route
3. Add permissions
4. Register blueprint
5. Verify/fix migration

Phase B — IN integration:
6. Stock IN lines: batch# column
7. Stock IN post: create ProductBatch rows
8. Stock IN post: populate StockLog.batch_id

Phase C — OUT integration (depends on Task 05):
9. Stock OUT batch picker modal
10. Stock OUT post: consume batches

Phase D — Traceability:
11. Batch traceability report page

## Acceptance Criteria

- [ ] GET /api/batches returns filtered list
- [ ] POST /api/batches creates batch, appears in grid
- [ ] PUT /api/batches/<id> updates batch
- [ ] DELETE /api/batches/<id> deletes batch (blocked if qty > 0)
- [ ] GET /api/batches/expiring?days=30 returns expiring batches
- [ ] /batches page loads with DataTable, filters work
- [ ] Stock IN post creates batches for batch-tracked products
- [ ] StockLog entries link to batch_id
- [ ] Expiring alert shows on batches page
- [ ] Permissions seeded and enforced
