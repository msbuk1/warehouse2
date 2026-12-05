# Sales Order Outbound Workflow

> Updated: June 2026

---

## Status Lifecycle

```
DRAFT → CONFIRMED → PARTIALLY_FULFILLED → SHIPPED → CLOSED
         ↓
       CANCELLED (from DRAFT or CONFIRMED)
```

| Status | Meaning | Stock Impact |
|--------|---------|--------------|
| DRAFT | Order created, not confirmed | None |
| CONFIRMED | Order confirmed, stock ALLOCATED (reserved) | `quantity_allocated` incremented |
| PARTIALLY_FULFILLED | Some lines fulfilled (OUT documents created) | `quantity_on_hand` decremented |
| SHIPPED | All fulfilled, goods left warehouse | None (just status) |
| CLOSED | Order complete | None |
| CANCELLED | Order cancelled | Allocations released |

---

## Allocation (Reserving Stock)

**When:** On confirm, or manually via Allocate button

**What happens:**
1. Queries all `InventoryBalance` rows for the product in the warehouse
2. Finds first location with sufficient `quantity_on_hand - quantity_allocated`
3. If no single location has enough, splits across multiple locations
4. Creates `StockAllocation` record with `sales_order_line_id` FK
5. Increments `InventoryBalance.quantity_allocated`

**Endpoint:** `POST /api/sales/orders/<id>/allocate` (or auto on confirm)

**Key:** Allocation does NOT change status — stays at CONFIRMED

---

## Fulfillment (Shipping Stock)

**When:** Click Fulfill button

**What happens:**
1. Finds all ACTIVE allocations for the order
2. Creates a DRAFT OUT document (`WhsTransHead`) with lines from allocations
3. Calls `StockProcessor.post_out()` — this:
   - Decrements `InventoryBalance.quantity_on_hand`
   - Decrements `InventoryBalance.quantity_allocated`
   - Creates `StockLog` entries (audit trail)
4. Marks allocations as FULFILLED (does NOT decrement balance again)
5. Sets status to PARTIALLY_FULFILLED

**Endpoint:** `POST /api/sales/orders/<id>/fulfill`

**Key:** Stock is decremented ONCE by `StockProcessor.post_out()`. Allocations are just marked as consumed.

---

## Releasing Allocations

**When:** Click Release button (if order has allocations but no fulfillments)

**What happens:**
1. Calls `StockAllocation.release()` for each ACTIVE allocation
2. Decrements `InventoryBalance.quantity_allocated`
3. Sets `line.quantity_allocated = 0`
4. Status stays at CONFIRMED

**Endpoint:** `POST /api/sales/orders/<id>/release`

---

## Editing Orders

**Allowed statuses for editing:** DRAFT, CONFIRMED, PARTIALLY_FULFILLED

**Restrictions:**
- PARTIALLY_FULFILLED orders with fulfilled lines cannot be edited (must release first)
- Line deletion nullifies `stock_allocations.sales_order_line_id` FK first
- Allocation data (`quantity_allocated`, `quantity_fulfilled`) is preserved across saves

---

## Data Flow

```
SalesOrder
  └── SalesOrderLine
        ├── quantity_ordered
        ├── quantity_allocated  ← set by allocation
        ├── quantity_fulfilled  ← set by fulfill
        └── quantity_shipped    ← set by ship
              │
              └── StockAllocation (via sales_order_line_id FK)
                    ├── product_id, location_id
                    ├── quantity_allocated
                    ├── quantity_fulfilled
                    ├── status: ACTIVE → FULFILLED / RELEASED
                    │
                    └── consumed during Fulfill
                          │
                          └── WhsTransHead (OUT) (via sales_order_id FK)
                                └── StockProcessor.post_out()
                                      ├── StockLog entries (audit trail)
                                      └── InventoryBalance decremented
```

---

## Key Endpoints

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/sales/orders` | POST | Create/update order |
| `/api/sales/orders/<id>/confirm` | POST | Confirm + auto-allocate |
| `/api/sales/orders/<id>/allocate` | POST | Allocate stock (re-allocate after release) |
| `/api/sales/orders/<id>/release` | POST | Release allocations |
| `/api/sales/orders/<id>/fulfill` | POST | Fulfill (create OUT via StockProcessor) |
| `/api/sales/orders/<id>/ship` | POST | Mark as shipped |
| `/api/sales/orders/<id>/close` | POST | Close order |
| `/api/sales/orders/<id>/cancel` | POST | Cancel + release allocations |

---

## Schema Changes (June 2026)

| Table | Column | Purpose |
|-------|--------|---------|
| `stock_allocations` | `sales_order_line_id` | FK to sales_order_lines |
| `whs_trans_head` | `sales_order_id` | FK to sales_orders |
| `whs_trans_line` | `variance` | Stores adjust variance for reversal |
| `inventory_balances` | unique constraint | Prevents duplicate balances per product × location |
| `stock_logs` | `warehouse_id` | Denormalized for faster reporting |
