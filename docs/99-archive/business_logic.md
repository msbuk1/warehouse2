# Warehouse — Business Logic Document

**Last Updated:** 2026-05-31  
**Project:** `/home/matt/Documents/warehouse/`  
**Stack:** Flask + SQLAlchemy + PostgreSQL + AdminLTE 3

---

## 1. Overview

The warehouse system manages inventory across multiple warehouses and locations using a unified document model. Every stock movement — whether receiving goods (IN), shipping (OUT), transferring between locations (MOVE), or adjusting counts (ADJUST) — is represented as a document with a full lifecycle.

**Key Entities:**
- **WhsTransHead** — Single table for all 4 warehouse document types (discriminated by `doc_type`)
- **WhsTransLine** — Individual lines within a document (product, quantity, location, cost)
- **InventoryBalance** — Current on-hand and allocated quantities per product × location
- **StockLog** — Auditable trail of every stock movement
- **SalesOrder** — Separate lifecycle for customer orders
- **StockAllocation** — Reservation engine (FIFO-based)

---

## 2. Document Lifecycle

All warehouse documents share a three-state lifecycle:

```
                    ┌─────────────────────┐
                    │      DRAFT           │
                    │  (editable, no       │
                    │   inventory impact)  │
                    └──────┬──────────────┘
                           │ Post
                           ▼
                    ┌─────────────────────┐
                    │     POSTED           │
                    │  (inventory updated, │
                    │   read-only)         │
                    └──────┬──────────────┘
                           │ Cancel (reversal)
                           ▼
                    ┌─────────────────────┐
                    │    CANCELLED         │
                    │  (reversal logs      │
                    │   created)           │
                    └─────────────────────┘
```

### 2.1 States

| State | Description | Inventory Impact |
|---|---|---|
| **DRAFT** | Work-in-progress, fully editable. Lines can be added/removed. | None |
| **POSTED** | Committed — stock quantities are updated; document is read-only. | Applied |
| **CANCELLED** | End state. From DRAFT: soft discard (no inventory impact). From POSTED: manual reversal (creates inverse log entries). | Reversed via new logs |

### 2.2 Rules by Document Type

| Operation | IN | OUT | MOVE | ADJUST |
|---|---|---|---|---|
| **Create Draft** | POST `/api/stock/in` — assigns doc_number | Same pattern | Same pattern | Same pattern |
| **Update Draft** | PUT `/api/stock/in/<id>` — only if DRAFT | Same | Same | Same |
| **Delete Draft** | DELETE `/api/stock/in/<id>` — only if DRAFT | Same | Same | Same |
| **Post** | DRAFT→POSTED; creates + increments | DRAFT→POSTED; checks sellable stock, decrements | DRAFT→POSTED; checks sellable stock, decrements source, increments dest | DRAFT→POSTED; sets absolute qty, computes variance |
| **Cancel (DRAFT)** | Sets status=CANCELLED, no inventory change | Same | Same | Same |
| **Cancel (POSTED)** | Reverses all lines (negative log entries with "REVERSAL" prefix) | Same | Same | Same |

---

## 3. Stock Movement Logic

### 3.1 Stock IN (Receiving)

**Endpoint:** `POST /api/stock/in/{head_id}/post`

1. Validates `ProductWarehouse` config exists for each line's product + warehouse.
2. For each line:
   - Locates the stock location (auto-selects first location in the warehouse if none specified).
   - Calls `InventoryBalance.increment(product_id, location_id, quantity)`.
   - Creates a `StockLog` with `log_type='IN'`.
   - Calls `_auto_create_batch_from_in()` to create/update a `ProductBatch`.
3. Updates document status to `POSTED`.

**Key Rules:**
- Requires `product_id`, `quantity`, valid `warehouse_id` per line.
- Auto-defaults unit cost from `Product.moving_average_cost`.
- Auto-defaults location from `ProductWarehouse.default_location_id` (if configured).

### 3.2 Stock OUT (Shipping)

**Endpoint:** `POST /api/stock/out/{head_id}/post`

1. Validates: no `supplier_id` allowed; location must belong to specified warehouse.
2. For each line:
   - Calls `InventoryBalance.decrement(product_id, location_id, quantity)`.
     - Checks **sellable stock**: `available = quantity_on_hand - quantity_allocated`.
     - If balance row does not exist, creates one with `qty=0` first, then decrements (allows negative).
   - Creates `StockLog` with `log_type='OUT'`.
3. Updates document status to `POSTED`.

**Key Rules:**
- Only sellable stock (on-hand minus allocated) can be shipped.
- Balance rows are auto-created for new product/location combos (soft init to 0).

### 3.3 Stock MOVE (Transfer)

**Endpoint:** `POST /api/stock/move/{head_id}/post`

1. Validates source and destination locations are different.
2. For each line:
   - Decrements source location's `quantity_on_hand` (checks sellable availability).
   - Increments destination location's `quantity_on_hand`.
   - Creates **two** `StockLog` records: one for source (`-qty`), one for destination (`+qty`), both with `log_type='MOVE'`.
3. Updates document status to `POSTED`.

**Key Rules:**
- Source ≠ destination enforced.
- Both locations must belong to the same transfer document.

### 3.4 Stock ADJUST (Count)

**Endpoint:** `POST /api/stock/adjust/{head_id}/post`

1. For each line — **does not use `increment`/`decrement`. Instead:**
   - Reads current `quantity_on_hand` from `InventoryBalance`.
   - Sets `quantity_on_hand = new_qty` directly (absolute override).
   - If no balance row exists, creates one with the specified new quantity.
   - Computes `variance = new_qty - old_qty` for logging.
   - Creates `StockLog` with `log_type='ADJUST'` and variance as quantity.
2. Updates document status to `POSTED`.

**Key Rules:**
- Variances can be positive, negative, or zero.
- On-hand values are read from DB and displayed in the UI; user enters "Actual" values. Variance is computed live.
- Confirmation dialog warns: *"Stock quantities will be set to entered Actual values."*

---

## 4. Inventory Balance Management

**Model:** `InventoryBalance` — one row per product × location.

### Class Methods (atomic, use `SELECT ... FOR UPDATE`)

| Method | Behaviour |
|---|---|
| `increment(product_id, location_id, quantity)` | Adds to `quantity_on_hand`. Creates row if missing (unless `allow_missing=True`). |
| `decrement(product_id, location_id, quantity)` | Subtracts from `quantity_on_hand`. Raises `ValueError` if insufficient stock. `allow_negative=True` bypasses the check. `allow_missing=True` silently returns `None` if no row exists. |

### Availability Formula

```
available = quantity_on_hand - quantity_allocated
```

Used by **Stock OUT** and **Stock MOVE** posting logic to validate sufficient sellable stock.

---

## 5. Weighted Average Cost (WAC)

**Current status:** The `Product.moving_average_cost` field exists but is **not automatically recalculated** by any posting logic. It is a static field that must be maintained externally or manually.

- **Field:** `Product.moving_average_cost` — `Numeric(15, 4)`, default `0.0`.
- **Set on:** Product create/update via API.
- **Used in:** Reports calculate `valuation = qty_on_hand × moving_average_cost`.
- **Not updated by:** Stock IN posting (should recalculate WAC on receipt).
- **Recommendation:** WAC recalculation is an unimplemented feature. A background task or hook should update this field on every Stock IN posting using the formula: `new_wac = ((current_qty × current_wac) + (receipt_qty × receipt_cost)) / (current_qty + receipt_qty)`.

---

## 6. Allocation Logic

**Model:** `StockAllocation` — tracks reservations of stock against a product × location.

### Lifecycle States

| Status | Meaning |
|---|---|
| `ACTIVE` | Reserved — `balance.quantity_allocated` is incremented |
| `RELEASED` | Un-reserved — `allocated` is decremented |
| `FULFILLED` | Consumed — both `allocated` and `on_hand` are decremented |

### Key Methods

| Method | Behaviour |
|---|---|
| `allocate()` | Checks `available = on_hand - allocated`. Raises if insufficient. Increments `balance.quantity_allocated`. |
| `release()` | Decrements `balance.quantity_allocated`. Auto-sets status to `RELEASED` when fully consumed. |
| `fulfill()` | Decrements both `quantity_allocated` and `quantity_on_hand`. Auto-sets status to `FULFILLED`. |
| `find_active()` | Returns oldest `ACTIVE` allocations for a product/location (FIFO ordering). |

### Sales Order Integration

1. **Confirm** (DRAFT → CONFIRMED) — just updates status.
2. **Allocate** — Creates `StockAllocation` records for each line; sets `line.quantity_allocated`.
3. **Fulfill** — Calls `StockAllocation.fulfill()` on active allocations; updates `line.quantity_fulfilled`.
4. **Ship** — Copies `fulfilled → shipped`; sets status to `SHIPPED`.
5. **Close** — Sets status to `CLOSED`.

---

## 7. Sales Orders

**Model:** `SalesOrder` — separate from `WhsTransHead` due to different lifecycle.

| State | Description |
|---|---|
| `DRAFT` | Editable, not yet confirmed |
| `CONFIRMED` | Committed by customer, ready for allocation |
| `PARTIALLY_FULFILLED` | Some lines fulfilled |
| `SHIPPED` | All fulfilled lines shipped |
| `CLOSED` | Completed |
| `CANCELLED` | Terminated (from DRAFT or CONFIRMED only) |

**Key difference from warehouse docs:** Sales orders can be cancelled from CONFIRMED state (not only from POSTED). There is no reversal logic for sales orders.

---

## 8. RBAC & Permissions

### Architecture

```
User ──→ Role ──→ RolePermission ──→ Permission
```

- **5 tables:** `User`, `Role`, `Permission`, `RolePermission`
- Each user has exactly one `role_id`.
- Permissions are checked via `permission_required(slug)` decorator.

### Decorator: `@permission_required(slug)`

- Applied to all API endpoints (returns `403` JSON on failure).
- Applied to page routes (flashes error, redirects to dashboard on failure).

### Seed Roles

| Role | Permissions |
|---|---|
| **Admin** | All 44 permissions |
| **Viewer** | Only `:list` permissions (read-only) |

### Seed Permissions (44 total)

| Group | Slugs |
|---|---|
| `admin:*` | `users`, `roles`, `settings` |
| `products:*` | `list`, `create`, `edit`, `delete` |
| `categories:*` | `list`, `create`, `edit`, `delete` |
| `product_types:*` | `list`, `create`, `edit`, `delete` |
| `barcodes:*` | `list`, `create`, `delete` |
| `warehouses:*` | `list`, `create`, `edit`, `delete` |
| `locations:*` | `list`, `create`, `edit`, `delete` |
| `stock:*` | `in`, `out`, `move`, `adjust`, `count` |
| `customers:*` | `list`, `create`, `edit`, `delete` |
| `suppliers:*` | `list`, `create`, `edit`, `delete` |
| `sales:orders` | (manage sales orders) |
| `reports:*` | `stock-levels`, `transactions`, `valuation` |

New permissions are auto-granted to the Admin role via `seed_rbac()`.

---

## 9. Reporting & Analytics

### Item Price Analysis (`/api/reports/valuation`)

```sql
SELECT p.sku, p.name AS product_name, c.name AS category,
       pt.name AS product_type,
       COALESCE(SUM(ib.quantity_on_hand), 0) AS qty_on_hand,
       p.moving_average_cost, p.retail_price
FROM products p
JOIN categories c ON c.id = p.category_id
JOIN product_types pt ON pt.id = p.type_id
LEFT JOIN inventory_balances ib ON ib.product_id = p.id
LEFT JOIN stock_locations sl ON sl.id = ib.location_id
LEFT JOIN warehouses w ON w.id = sl.warehouse_id
WHERE p.is_active = True
GROUP BY p.id, p.sku, p.name, c.name, pt.name,
         p.stocking_uom, p.moving_average_cost, p.retail_price
```

**Python-side computations (per unit, not valuation):**
- `margin_per_unit = retail_price − moving_average_cost`
- `margin_pct = (margin_per_unit / moving_average_cost) × 100`

Includes **all active products** (LEFT JOIN), not just those with stock.

### Stock Levels (`/api/reports/stock-levels`)

- Aggregated by product × warehouse (summary) or product × warehouse × location (detailed).
- Shows: qty on hand, allocated, available (`on_hand − allocated`), average cost, valuation, retail price.
- Filterable by warehouse, category, search term.

### Transaction History (`/api/reports/transaction-history`)

- Flat array of `StockLog` entries with JOINed product name, user name, location names.
- Filterable by log type, date range, warehouse, search (sku, doc number, reference).

### Analytics Dashboard (`/analytics`)

| Endpoint | Purpose |
|---|---|
| `/api/analytics/summary` | KPI cards: product count, warehouse count, low stock, out of stock, stock value |
| `/api/analytics/low-stock` | Products below reorder level with shortage amount |
| `/api/analytics/monthly-trend` | IN/OUT quantities grouped by month |
| `/api/analytics/stock-by-category` | On-hand qty grouped by category (doughnut chart) |
| `/api/analytics/aging` | Batch aging: FRESH / WARNING / CRITICAL / EXPIRED |
| `/api/analytics/stock-by-warehouse` | Stock value by warehouse |

---

## 10. Idempotency

The `@idempotency_required` decorator is applied to POST/PUT/DELETE endpoints.

- Client sends `Idempotency-Key` header (UUID).
- Server stores `(key, user_id, method, path) → response`.
- On retry with same key: returns cached response.
- Race-safe via unique constraint on the key tuple.
- **Used by:** Stock IN and Stock OUT forms. *Not used by MOVE, ADJUST, or Sales Order forms.*

---

## 11. UI Form Behaviour

All 5 document forms (IN, OUT, MOVE, ADJUST, Sales Order) share a common pattern:

### Workflow
```
Page Load → Auto-defaults → Add/Clear Lines → Save Draft → Post
                                                              │
                                                         Load Draft
                                                              │
                                                        Reset Form
```

### Auto-Defaults on Page Load
- Date set to today.
- Doc number previewed via `/api/stock/<type>/next-number` or `/preview-number`.
- One initial row added (Qty=1, Cost=0.00).
- Header warehouse selection filters:
  - Line location dropdowns.
  - Product dropdowns (show only products with `ProductWarehouse` config).
- Product selection auto-sets:
  - Unit cost from `moving_average_cost`.
  - Default location from `ProductWarehouse.default_location_id`.

### Draft Save & Load
- POST creates new draft; PUT updates existing (tracked via `head_id`).
- "Load Draft" modal lists all drafts; selecting one fully restores the form.
- Post button enabled only after draft saved.

### Posting
- Posts through corresponding `/api/stock/<type>/{head_id}/post` endpoint.
- On success: form resets, head_id cleared.
- 409 conflicts (duplicate doc number) handled gracefully: UI updates with new number.

---

## 12. Known Issues & Observations

1. **WAC is not automatically calculated.** The `moving_average_cost` field is never updated by posting logic — it must be maintained externally. A Stock IN hook should implement WAC recalculation.
2. **No standalone `stock_logic.py`** — all stock movement logic lives inline in `routes.py`, hard to unit test or reuse.  
   *✅ Now resolved — `app/stock_processor.py` contains the `StockProcessor` class encapsulating all document logic.*
3. **Reversal is manual.** Cancelling a POSTED document creates new log entries with negative quantities. There is no automatic rollback or true reversal mechanism.
4. **Stock OUT can oversell.** For new product/location combos without a balance row, a zero-balance row is created first and then decremented, allowing the balance to go negative (soft fail).
5. **ProductBatch.warehouse_id** — the model references a `warehouse_id` column in the API but it may not be defined in the model's column list (potential missing migration).
6. **No concurrency locking on the document header** — only `InventoryBalance` uses `SELECT ... FOR UPDATE`. Two concurrent post attempts on the same draft could race.
