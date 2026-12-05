# Inventory Planning — Codebase Status Summary

> Generated: June 2026
> Purpose: Map existing capabilities vs gaps across all planning documents

---

## Executive Summary

The warehouse app has strong foundations for inventory planning:
- **ProductWarehouse** model already holds reorder_level, MOQ, order_multiple, safety_stock, on_order_qty, committed_qty
- **ProductBatch** model exists with full tracking fields, and auto-creation on Stock IN works
- **StockProcessor** handles all transaction types (IN/OUT/MOVE/ADJUST) with atomic balance operations
- **Analytics endpoints** provide low-stock detection, aging, turnover, and KPI summaries
- **Batch API** has full CRUD plus expiry warnings

The main gaps are: batch consumption on Stock OUT (FEFO), a reorder/proposal engine, forecast data, and a dedicated planning dashboard.

---

## Part 1: What Exists

### 1.1 Data Model — ProductWarehouse

| Field                  | Type    | Default       | Purpose                                    |
|------------------------|---------|---------------|--------------------------------------------|
| `reorder_level`        | Integer | 0             | ROP threshold for this product × warehouse |
| `moq`                  | Integer | 0             | Minimum order quantity from supplier       |
| `order_multiple`       | Integer | 1             | Packaging / order multiple                 |
| `planning_method`      | String  | REORDER_POINT | REORDER_POINT or SAFETY_STOCK              |
| `safety_stock_qty`     | Integer | 0             | Buffer stock above ROP                     |
| `on_order_qty`         | Integer | 0             | Quantity currently on order                |
| `committed_qty`        | Integer | 0             | Quantity committed to sales orders         |
| `allow_negative_stock` | Boolean | False         | Allow stock to go below zero               |
| `default_location_id`  | FK      | None          | Default bin location for this product      |

**Note:** The ROP Batch Sizing doc proposes a separate `supplier_product_moq` table — this is unnecessary. `ProductWarehouse` already has `moq` and `order_multiple`. Only supplier-specific pricing tables would be new.

### 1.2 Batch / Serial Tracking

| Component                        | Status | Location                              |
|----------------------------------|--------|---------------------------------------|
| `ProductBatch` model             | ✅     | models.py:863–896                     |
| `StockLog.batch_id` FK           | ✅     | models.py:687                         |
| `WhsTransLine.batch_number`      | ✅     | models.py:852                         |
| `Product.tracking_type`          | ✅     | models.py:364 (NONE/BATCH/SERIAL)     |
| Auto-create batch on Stock IN    | ✅     | stock_processor.py:510–534             |
| Batch API — GET /api/batches     | ✅     | inventory_routes.py:16                 |
| Batch API — GET /expiring        | ✅     | inventory_routes.py:30                 |
| Batch API — POST / PUT / DELETE  | ✅     | inventory_routes.py:44–105             |
| Stock Allocations API            | ✅     | inventory_routes.py:112–173            |
| batches.html template            | ✅     | templates/pages/batches.html           |
| Sidebar link to /batches         | ✅     | includes/sidebar.html:222              |
| `/batches` page route            | ❌     | Missing from main.py                   |
| Batch permissions in seed_rbac   | ❌     | Not seeded                             |

### 1.3 StockProcessor (Transaction Engine)

| Method            | Status | Notes                                          |
|-------------------|--------|------------------------------------------------|
| `post_in()`       | ✅     | Increments balance, creates stock log, auto-creates batch |
| `post_out()`      | ✅     | Decrements balance, creates stock log          |
| `post_move()`     | ✅     | Transfer between locations                     |
| `post_adjust()`   | ✅     | Sets absolute quantity                         |
| `_reverse_in()`   | ✅     | Reversal helper                                |
| `_reverse_out()`  | ✅     | Reversal helper                                |
| `_reverse_move()` | ✅     | Reversal helper                                |
| FEFO on OUT       | ❌     | post_out() does NOT touch ProductBatch         |
| Batch picker UI   | ❌     | No batch selection modal on stock_out.html     |

### 1.4 Analytics Endpoints (report_routes.py)

| Endpoint                          | Status | Purpose                                         |
|-----------------------------------|--------|-------------------------------------------------|
| `/api/analytics/low-stock`        | ✅     | Products below reorder_level or negative stock  |
| `/api/analytics/aging`            | ✅     | Stock value by age bucket (0–30, 31–60, etc.)   |
| `/api/analytics/summary`          | ✅     | KPIs: low stock count, out of stock, stock value|
| `/api/analytics/monthly-trend`    | ✅     | 12-month IN/OUT quantity trend                  |
| `/api/analytics/stock-by-category`| ✅     | Stock value grouped by category                 |
| `/api/analytics/turnover`         | ✅     | Stock turnover metrics                          |
| `/api/analytics/stock-by-warehouse`| ✅    | Stock levels per warehouse                      |
| `/api/analytics/valuation`        | ✅     | Full stock valuation report                     |

### 1.5 Dashboard & UI

| Component                  | Status | Notes                                        |
|----------------------------|--------|----------------------------------------------|
| dashboard.html             | ✅     | KPI info boxes (products, warehouses, low stock) |
| Analytics page             | ✅     | KPIs + charts (monthly trend, stock by category, turnover) |
| Auto-refresh controls      | ✅     | 30s / 1m / 5m intervals                      |
| Stock transactions page    | ✅     | Full listing with filters                    |
| Query builder              | ✅     | Wizard + Pro mode                            |
| Reports: stock levels      | ✅     | Full DataTable report                        |
| Reports: transaction history| ✅    | Filterable transaction log                   |
| Reports: valuation         | ✅     | Stock valuation by category                  |

---

## Part 2: What Needs to Be Built

### Priority 1 — Batch Consumption on Stock OUT

**Gap:** `post_out()` decrements `InventoryBalance` but does NOT touch `ProductBatch`. No FEFO (First Expiry First Out) logic exists. `StockLog.batch_id` is never set on OUT transactions.

**What's needed:**
- FEFO batch selection logic in `post_out()` — when product.tracking_type is BATCH, find the batch with earliest expiry that has sufficient qty
- `ProductBatch.quantity_on_hand` decrement on each OUT line
- Batch status change to CONSUMED when qty reaches 0
- `StockLog.batch_id` assignment for traceability
- Batch picker modal on `stock_out.html` — allow operator to override FEFO and pick specific batch(es)
- `/batches` page route in `main.py` (template exists, no route)
- Batch permissions in `seed_rbac()` + reconciliation for Admin role

**Effort:** 2–3 days

### Priority 2 — Reorder / Proposal Engine

**Gap:** No automatic detection of ROP breaches, no reorder suggestions, no planned purchase orders.

**What's needed:**
- New endpoint: `/api/planning/reorder-suggestions` — queries ProductWarehouse where available stock < reorder_level, calculates recommended qty using MOQ + order_multiple + safety_stock
- New model: `PlannedPurchaseOrder` — stores draft POs with product, warehouse, quantity, status, estimated cost
- Endpoints: POST/PUT/DELETE planned POs, approve workflow
- UI: Planning page with ROP breach alerts table + "Propose Order" button
- Dashboard widget: "X products need ordering today"

**Note:** Do NOT create a separate `supplier_product_moq` table. ProductWarehouse already has moq/order_multiple. Only add supplier-specific pricing if needed.

**Effort:** 3–4 days

### Priority 3 — Forecast Data Model

**Gap:** No forecast tables, no entry UI.

**What's needed:**
- New model: `SalesForecast` — product_id, forecast_period (monthly), forecast_qty, source (MANUAL/EXTRAPOLATED), confidence
- New model: `ForecastConsumption` — links forecast to actual sales (whs_trans_line_id)
- Forecast entry page: DataTable with inline edit (product × month grid)
- Bulk import endpoint: CSV upload
- Connect to planning engine: compare forecast vs actual to flag anomalies

**Effort:** 3–4 days

### Priority 4 — Planning Dashboard

**Gap:** No dedicated planning view. Analytics page exists but has no planning-specific widgets.

**What's needed:**
- New page: `/planning` (or extend `/dashboard`)
- Widgets:
  1. ROP Breach Alerts — products where available < reorder_level (extend existing /api/analytics/low-stock)
  2. Pending POs — draft planned purchase orders awaiting approval
  3. Expected Arrivals — calendar view of incoming stock (uses on_order_qty from ProductWarehouse)
  4. Batch Expiry Warnings — batches expiring soon (data from /api/batches/expiring)
  5. Stockout Risk Score — probability of stockout in next X days (requires forecast data)
- New endpoint: `/api/planning/dashboard` — aggregates all widget data

**Effort:** 2–3 days (without forecasting; 4–5 with)

### Priority 5 — Time Fence Visualization

**Gap:** No stock snapshots, no historical time-series data, no charting library integration.

**What's needed:**
- New model: `StockSnapshot` — daily snapshot of on_hand, allocated, ROP metrics per product × warehouse
- Backfill script: replay StockLog to generate historical snapshots
- Daily cron job (Hermes cron, NOT Celery/APScheduler) to generate new snapshots
- Chart.js or similar for line chart with ROP threshold + time fence marker
- Time fence slider (adjustable planning horizon)
- Planned PO arrivals overlay on chart

**Note:** This is the heaviest lift. The backfill logic is non-trivial — must replay transactions in chronological order to reconstruct historical balances.

**Effort:** 4–5 days

---

## Part 3: Quick Wins

These are items that are nearly complete and just need minor wiring:

| Item | What's Missing | Effort |
|------|---------------|--------|
| `/batches` page route | Add route to main.py (template exists) | 5 min |
| Batch permissions | Add slugs to seed_rbac + reconciliation | 15 min |
| Batch consumption on OUT | Add FEFO logic to post_out() | 1–2 days |
| ROP reorder suggestions | Wrap existing /api/analytics/low-stock with MOQ math | 1 day |
| Dashboard planning widget | Add "products below ROP" count + link | ½ day |
| Batch expiry widget | Wire /api/batches/expiring to dashboard | ½ day |

---

## Part 4: What NOT to Build

Based on the existing codebase, these items from the planning docs are unnecessary:

| Doc Proposal | Why It's Unnecessary |
|-------------|---------------------|
| `supplier_product_moq` table | ProductWarehouse already has moq + order_multiple |
| Separate `StockTransaction` model | StockLog + InventoryBalance handle all movements |
| Celery / APScheduler | Use Hermes cron for scheduled tasks |
| React/JSX frontend | App uses Jinja2 + jQuery + AdminLTE + DataTables |
| `planned_orders` table (Time Fence doc) | PlannedPurchaseOrder from Priority 2 covers this |
| `stock_snapshots` with VARCHAR warehouse_id | Warehouse IDs are integer FKs, not strings |

---

## Part 5: Implementation Roadmap

### Sprint 1 — Batch Foundations (2–3 days)
- [ ] Add `/batches` route to main.py
- [ ] Add batch permissions to seed_rbac + Admin reconciliation
- [ ] Add FEFO logic to StockProcessor.post_out()
- [ ] Add batch picker modal to stock_out.html
- [ ] Test: create batch via IN, consume via OUT, verify qty + status

### Sprint 2 — Reorder Engine (3–4 days)
- [ ] Create PlannedPurchaseOrder model
- [ ] Create planning_routes.py blueprint
- [ ] Build `/api/planning/reorder-suggestions` endpoint
- [ ] Build planned PO CRUD endpoints
- [ ] Create planning.html page with ROP breach table + propose button
- [ ] Add planning link to sidebar

### Sprint 3 — Forecast Model (3–4 days)
- [ ] Create SalesForecast + ForecastConsumption models
- [ ] Create forecast_routes.py blueprint
- [ ] Build forecast entry page (product × month grid)
- [ ] Add bulk import endpoint
- [ ] Add forecast link to sidebar

### Sprint 4 — Planning Dashboard (2–3 days)
- [ ] Build /planning page (or extend dashboard)
- [ ] Add ROP breach alerts widget
- [ ] Add pending POs widget
- [ ] Add expected arrivals widget
- [ ] Add batch expiry warnings widget

### Sprint 5 — Time Fence (4–5 days) [Optional/Future]
- [ ] Create StockSnapshot model
- [ ] Build backfill script
- [ ] Set up daily snapshot cron job
- [ ] Integrate Chart.js for stock level visualization
- [ ] Add time fence slider + ROP threshold line

---

## Part 6: Technical Notes

### Stack (Do Not Use)
- ❌ Celery — use Hermes cron for scheduled tasks
- ❌ APScheduler — use Hermes cron
- ❌ React/JSX — use Jinja2 + jQuery + AdminLTE + DataTables
- ❌ VARCHAR warehouse_id — warehouse IDs are integer FKs
- ❌ Standalone StockTransaction model — use StockLog + InventoryBalance

### Key Patterns to Follow
- **API routes:** flat paths like `/api/stock/out`, `/api/planning/suggestions`
- **Blueprints:** one per domain in `app/routes/`, registered in `app/__init__.py`
- **Templates:** AdminLTE cards + DataTables + Select2 + Toastr
- **Permissions:** add to seed_rbac() default_perms + reconciliation block
- **Stock operations:** go through StockProcessor, never directly modify InventoryBalance
- **Transactions:** always atomic (db.session.flush + commit, IntegrityError handling)

### Existing Endpoints to Reuse
- `/api/analytics/low-stock` — extend for planning dashboard
- `/api/analytics/summary` — KPI data for planning widgets
- `/api/batches/expiring` — batch expiry warnings
- `/api/warehouse-stock` — on-hand/allocated/free per product × warehouse
- `/api/products` — product list with warehouse_ids for filtering
