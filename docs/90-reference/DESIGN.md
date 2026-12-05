# Design Decisions

## UI Patterns

### Master Data Grids (Products, Categories, Product Types, Barcodes)

**Pattern**: Select-then-act toolbar
- Each row has a checkbox for selection
- Select-all checkbox in header
- Action bar above the table with Add, Edit, Copy, Delete, Print buttons
- Clicking a row toggles its checkbox
- Edit/Copy enabled only when exactly 1 row selected
- Delete enabled when 1+ rows selected
- All buttons are icon-only with `title` attribute for hover tooltip
- Button background: `#007bff` (Bootstrap primary blue), disabled state uses browser default opacity
- Add is the first button in the toolbar

**DataTables**:
- All grids use DataTables with `ajax` data source (not manual row building)
- Default page length: 50
- Row heights tightened via CSS padding
- Responsive enabled

**Notifications**: Toastr for success/error messages

**Delete confirmation**: Native `confirm()` dialog before any delete action

### Sidebar

**Treeview persistence**: `menu-open` + `active` classes applied via `request.path` checks in template
- Each parent treeview checks if current path matches a child route
- Prevents sidebar collapsing when navigating between pages

**Scroll prevention**: All treeview parent links use `javascript:void(0)` instead of `href="#"`
- Prevents page scroll-to-top when expanding/collapsing menus

**User panel**: Links to profile page instead of `#`

### Navigation

- Search form removed from navbar (prevents AdminLTE SidebarSearch JS error)

### Print

- Uses `window.print()` for browser-native print of the current page

## Route Architecture

- `routes.py` (blueprint: `routes`): JSON API endpoints (`/api/products`, `/categories`, etc.)
- `main.py` (blueprint: `main`): HTML page rendering (`/products`, `/barcodes`, etc.)
- `auth.py` (blueprint: `auth`): Authentication routes
- Conflicting routes between blueprints resolved by removing from `routes.py` and keeping in `main.py`
- Old placeholder routes (`/products/list`, `/products/categories`, `/products/types`, `/products/barcodes`) redirect to real pages

## Data Integrity

### Referential Integrity on Delete

All delete endpoints check for dependent records before allowing deletion:
- **Category**: blocked if any products reference it
- **Product Type**: blocked if any products reference it  
- **Product**: blocked if it has barcodes, warehouse configs, inventory balances, or stock logs
- **Barcode**: safe to delete (no dependents)

Returns HTTP 409 with message like "Cannot delete: 20 product(s) use this category"

### Uniqueness Validation

- SKU must be unique across all products
- Barcode must be unique across all product barcodes
- Category prefix must be unique
- Category name must be unique
- Product Type name must be unique

## Models

### Product
- Versioning via `parent_product_id` self-referential FK
- SKU generated as `[Category Prefix]-[Sequential #]-[Version]` (auto-generation not yet implemented)
- Version policies: HARD_CUTOVER, SOFT_MIGRATE
- `auto_inactive` flag: auto-disable at zero balance

### Category
- Has `prefix` field used in SKU generation
- Prefix is unique and immutable after use

### Warehouse / StockLocation
- Zones, racks, shelves for physical coordinates
- Mixed bins allowed
- Virtual locations for Damaged, In-Transit, QC Hold states
- Warehouse code (optional, e.g. A10, B10) for quick identification

### InventoryBalance
- Per product + location granularity
- `quantity_allocated` field exists for future stock allocation (Task 14)

### StockLog
- Immutable audit trail for all stock movements
- log_type: IN, OUT, MOVE, ADJUST
- `doc_number` links log entries to their document (e.g. GRN-20260528-001)
- `reference` for external refs (PO number, delivery note)
- `purchase_price` and `resulting_avg_cost` for WAC tracking

### DocumentSequence
- Atomic daily counter per document type for auto-generating document numbers
- Format: `{PREFIX}-{YYYYMMDD}-{SEQ:03d}` (e.g. GRN-20260528-001)
- Prefix set via SystemConfig: `doc.in.prefix` = GRN, `doc.out.prefix` = GON, etc.
- Counter resets daily per type
- **Preview endpoint** (`/api/stock/{TYPE}/preview-number`): reads counter+1 WITHOUT incrementing — used for optimistic display on form load
- **Counter increments on draft save** via `generate_doc_number_wrapper()` — each draft consumes a unique number
- **Draft creation**: always generates a fresh number (ignores preview number from frontend). Flushes head before creating lines to avoid null FK.
- **Post**: keeps existing doc_number. On IntegrityError (conflict), reassigns new number, sets status back to DRAFT, and raises `DocNumberConflictError` with `new_doc_number` for frontend retry.
- **Concurrency**: `generate_doc_number()` uses `SELECT ... FOR UPDATE` to prevent duplicate numbers. Draft creation route catches `IntegrityError` and returns 409 with new number for retry.

## Transaction Engine

### Stock IN (Task 04 — ✅ Complete)
**Document template layout** (reusable for OUT/MOVE/ADJUST):
- **Header:** 3x col-md-4 — Supplier + Warehouse (left) | Empty (middle) | Type, Doc#, Date, Ref (right)
- **Lines:** DataTable grid with Product (Select2), Qty, UoM (auto), Unit Cost (defaults from product moving_average_cost), Location (filtered by warehouse, defaults from ProductWarehouse), Line Total
- **SKU/Name selects are filtered by warehouse** — only products with a `ProductWarehouse` config for the selected warehouse appear in the dropdown. Header warehouse propagates to line warehouses.
- **Footer:** 3x col-md-4 — Notes (left) | Empty (middle) | Totals + Submit buttons (right)
- Default grid page size from `doc.grid_size` config (default 10)

**Processing:**
1. Generate and consume doc number via `generate_doc_number_wrapper()` (atomic upsert with FOR UPDATE) — number is reserved at draft save time
2. Flush head to generate PK before creating lines (avoids null FK on lines)
3. For each line: lock InventoryBalance row, calculate new WAC, increment qty, update Product.moving_average_cost
4. Create StockLog entry with purchase_price and resulting_avg_cost
5. All in a single atomic transaction with rollback on failure
6. On IntegrityError: rollback, generate new doc number, return 409 with `new_doc_number` for frontend retry

**WAC Formula:**
`New WAC = ((Current Global Qty × Current WAC) + (Incoming Qty × Unit Cost)) / (Current Global Qty + Incoming Qty)`

### Stock OUT (Task 05 — ✅ Rebuilt)
- Template rebuilt from Stock IN pattern (jQuery/DataTables/Select2 — not the original class-based async approach)
- All features match Stock IN: SKU/Name warehouse filtering, unit cost & location defaults, optimistic doc numbers
- Customer-based (not supplier)
- Preview endpoint: `/api/stock/OUT/preview-number`
- Status: draft/post/cancel lifecycle working

### Stock MOVE / ADJUST
- Template same layout as Stock IN
- Engine needs type-specific wiring (availability checks, source/dest locations)

### Sales Orders (Task — ✅ Complete)

**Status workflow**: DRAFT → CONFIRMED → PARTIALLY_FULFILLED → SHIPPED → CLOSED
                                              ↓
                                          CANCELLED

**Edit rules**:
- DRAFT and CONFIRMED are editable (header + lines)
- PARTIALLY_FULFILLED, SHIPPED, CLOSED are frozen
- DRAFT orders do NOT reserve stock (excluded from allocation calculations)
- CONFIRMED+ orders allocate stock on confirmation

**List page** (`/sales/orders`):
- Action bar: New, Edit (DRAFT/CONFIRMED), View (any), Copy (any), Delete (DRAFT), Cancel (PARTIALLY_FULFILLED)
- Row-click selection with `createdRow` for reliable ID/status storage
- Detail modal shows order lines + status-specific action buttons

**Form page** (`/sales/orders/new`):
- Save button: creates new or updates existing (preserves order number)
- Save & Return: saves then redirects to list
- Confirm button: disabled for CONFIRMED orders
- `?draft=<id>` parameter loads existing order for editing
- Load Draft modal removed — direct navigation from list instead

**API Endpoints**:
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/sales/orders` | List all orders |
| GET | `/api/sales/orders/<id>` | Get order detail |
| POST | `/api/sales/orders` | Create new or update existing (send `head_id` to update) |
| DELETE | `/api/sales/orders/<id>` | Delete (DRAFT only) |
| POST | `/api/sales/orders/<id>/copy` | Copy any order to new DRAFT |
| POST | `/api/sales/orders/<id>/confirm` | Confirm (DRAFT only) |
| POST | `/api/sales/orders/<id>/cancel` | Cancel (not SHIPPED/CLOSED) |
| POST | `/api/sales/orders/<id>/fulfill` | Fulfill (CONFIRMED/PARTIALLY_FULFILLED) |
| POST | `/api/sales/orders/<id>/ship` | Ship (PARTIALLY_FULFILLED) |
| POST | `/api/sales/orders/<id>/close` | Close (SHIPPED) |
| POST | `/api/sales/orders/<id>/allocate` | Allocate stock (CONFIRMED only) |

**Jinja2 rendering note**: Modal HTML must be inside `{% block content %}` — content after `{% endblock %}` is discarded by Jinja2 template inheritance.

## ProductWarehouse Settings
- Per-product warehouse configuration (reorder level, MOQ, order multiple, planning method, safety stock, default location, allow negative)
- **Duplicate prevention**: client-side + server-side validation prevents adding the same warehouse twice for a product
- **Product filtering**: document forms filter SKU/Name dropdowns to only show products configured for the selected warehouse
- **Defaults**: selecting a product auto-fills unit cost (from `moving_average_cost`) and location (from `default_location_id`)
- API returns full objects via `product_warehouses` array with resolved `warehouse_name` and `default_location_code`

## Config Defaults (SystemConfig)
| Key | Default | Description |
|-----|---------|-------------|
| `doc.in.prefix` | GRN | Document prefix for Stock IN |
| `doc.out.prefix` | GON | Document prefix for Stock OUT |
| `doc.move.prefix` | TF | Document prefix for Stock MOVE |
| `doc.adjust.prefix` | ADJ | Document prefix for Stock ADJUST |
| `doc.grid_size` | 10 | Lines per page in document grids |

## Database

- PostgreSQL with scram-sha-256 auth
- Tables created via Flask-Migrate/Alembic (migrations run)
- Test user: admin@warehouse.com (password redacted)

---

## Proposed: Ad-Hoc Query Generator (Phase 1)

**Status**: ✅ Complete — implemented May 28-29, 2026

### Overview
A visual query builder that lets permissioned users construct SELECT queries against any table/entity in the system, preview results, export to CSV, and save queries for reuse. Phase 2 will allow saved queries to feed dashboard dashlets.

### Access Control
- Gated by `query:run` permission slug
- SELECT-only — no INSERT/UPDATE/DELETE
- Binary: users with the permission have access to all tables

### Query Building
- Visual field picker: select entity → select fields → add filters → preview
- SQL toggle: switch between visual builder and raw SQL editor for power users
- Schema-aware: understands FK relationships between entities for JOINs
- All existing models are queryable (Products, Categories, ProductTypes, Barcodes, Warehouses, Locations, InventoryBalances, StockLog, Users, Roles, etc.)

### Parameters / Variables
- Named placeholders in saved queries: `{{warehouse_id}}`, `{{date_from}}`, etc.
- When a saved query with placeholders is run, a modal prompts for input values
- Static queries (no placeholders) run immediately

### Output
- DataTable grid preview in-page
- Print via `window.print()`
- CSV export

### Saved Queries (`SavedQuery` model)
- User-private: only the creator can see/edit/run/delete
- Stores: query definition (fields, filters, joins, or raw SQL), parameter definitions, created_by, created_at, updated_at
- Name + optional description for identification

### Phase 2: Dashboard Dashlets
- Saved queries become data sources for dashboard widgets (bar/line/pie charts, KPI tiles, summary tables)
- Dashlets auto-refresh on a configurable interval

---

## Inventory Analytics (Task 08)

### Status: Implemented (May 30, 2026)

### Overview
Analytics dashboard at `/analytics` with KPI summary, charts, and detail tables for inventory health monitoring.

### Permission
All analytics endpoints gated by `reports:stock-levels`.

### API Endpoints
| Endpoint | Purpose |
|---|---|
| `GET /api/analytics/summary` | Dashboard KPIs: product/warehouse counts, stock value, low-stock, out-of-stock, txns this month, draft count |
| `GET /api/analytics/low-stock` | Products at/below reorder level per warehouse, with status (out/critical/low) and % of reorder |
| `GET /api/analytics/turnover?days=N` | Per-product turnover rate: OUT_qty / avg_stock, annualized, days-of-stock remaining. Period: 30-365 days |
| `GET /api/analytics/aging` | Per-product aging based on latest IN log. Buckets: 0-30, 31-60, 61-90, 91-180, 180+ days |
| `GET /api/analytics/stock-by-category` | Stock value + qty breakdown per category (doughnut chart) |
| `GET /api/analytics/stock-by-warehouse` | Stock value + qty breakdown per warehouse (bar + line combo chart) |
| `GET /api/analytics/monthly-trend` | Last 12 months IN/OUT volume grouped by month |

### Dashboard Widgets
- **KPI Row 1**: Active Products, Warehouses, Low Stock Items, Out of Stock (info-boxes)
- **KPI Row 2**: Stock Value, Qty on Hand, Txns This Month, Draft Docs
- **Charts Row 1** (col-8 + col-4): Monthly IN/OUT Trend (bar) + Stock by Category (doughnut)
- **Charts Row 2** (col-6 + col-6): Inventory Aging Buckets (bar) + Stock Value by Warehouse (bar+line)
- **Low Stock Alerts**: DataTable with SKU, Product, Warehouse, On Hand, Reorder Lvl, Safety Stock, % of Reorder, Status
- **Turnover Rates**: DataTable with selectable period (30/90/180/365 days)
- **Aging Detail**: DataTable with SKU, Product, Unit Cost, Qty, Value, Latest Receipt, Age, Bucket

### Metric Definitions
- **Low Stock**: `InventoryBalance.quantity_on_hand <= ProductWarehouse.reorder_level`
- **Out of Stock**: `quantity_on_hand <= 0`
- **Turnover Rate**: `total_OUT_in_period / max(current_stock, 1)`
- **Annualized Turnover**: `turnover_rate * (365 / period_days)`
- **Days of Stock**: `current_stock / (total_OUT / period_days)` — null if no OUT movement
- **Stock Aging**: Age =today() - max(StockLog.timestamp) where log_type='IN'. Buckets: 0-30,31-60,61-90,91-180,180+
- **Stock Value per Product**: `SUM(quantity_on_hand * moving_average_cost)`

### Age Calculation Limitation
Aging uses the latest IN log per product (not per-batch). For FIFO/LIFO aging or batch-level aging, use the Batch/Serial tracking module (Task 11).

## Current Build Status

See `docs/todo.md` for full task tracking.
