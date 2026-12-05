# Inventory Planning — Revised Plan (Batch Control Deferred)

> Generated: June 2026
> Updated: June 2026 — Sprint 1 complete, added Sprint 2.5 (Purchase Orders)
> Scope: All planning features except batch consumption on Stock OUT

---

## Overview

Batch control (FEFO, batch picker, batch consumption on OUT) is deferred.
Everything else proceeds. The reorder engine and planning dashboard are the
highest-value items and are fully independent of batch workflows.

---

## What's Deferred

| Item | Reason |
|------|--------|
| FEFO logic on Stock OUT | Requires batch consumption workflow |
| Batch picker modal on stock_out.html | Depends on FEFO |
| Batch consumption (post_out touching ProductBatch) | Core batch control |
| Batch permissions in seed_rbac | No batch UI to protect |
| /batches page route | Template exists but dormant |

---

## Sprint 1 — Reorder Suggestion Engine ✅ COMPLETE

### Delivered

| Item | Status |
|------|--------|
| PlannedPurchaseOrder model (with supplier_id, required_by) | ✅ |
| PlannedPurchaseOrderLine model (with cascade delete) | ✅ |
| Alembic migrations (4 total) | ✅ |
| Planning permissions (view, create, approve) | ✅ |
| Blueprint scaffold (planning_routes.py) | ✅ |
| Reorder suggestions API (+ supplier info, active PO filter) | ✅ |
| Planned PO CRUD API (with lines) | ✅ |
| Approve endpoint (+ refreshes suggestions) | ✅ |
| Bulk propose endpoint (groups by supplier) | ✅ |
| Dashboard summary endpoint | ✅ |
| Page route (/planning) | ✅ |
| Template with DataTables | ✅ |
| Sidebar link (between Operations and Sales Orders) | ✅ |
| Supplier column + filter | ✅ |
| Multi-select + "Propose for Supplier" | ✅ |
| JS helpers (toggleSuggestAll, updateSuggestActions, bulk propose) | ✅ |
| Hard delete (not cancel) for DRAFT/APPROVED | ✅ |
| Lead time → required_by date | ✅ |
| Multi-product POs (one PO per supplier, multiple lines) | ✅ |
| Suggestions hide products with active POs | ✅ |

### Model: PlannedPurchaseOrder

```python
class PlannedPurchaseOrder(db.Model):
    __tablename__ = 'planned_purchase_orders'

    id = Column(Integer, primary_key=True)
    product_id = Column(Integer, ForeignKey('products.id'), nullable=True)  # null for multi-product
    warehouse_id = Column(Integer, ForeignKey('warehouses.id'), nullable=False)
    supplier_id = Column(Integer, ForeignKey('suppliers.id'), nullable=True)

    quantity_recommended = Column(Integer)  # head-level summary
    quantity_approved = Column(Integer)
    unit_cost = Column(Numeric(12, 4))
    estimated_total = Column(Numeric(12, 4))

    required_by = Column(Date)  # today + max(lead_time_days)

    status = Column(String(20), default='DRAFT')
    # DRAFT → APPROVED → ORDERED → RECEIVED → CANCELLED

    created_by = Column(Integer, ForeignKey('users.id'))
    approved_by = Column(Integer, ForeignKey('users.id'))
    created_at = Column(DateTime, default=datetime.utcnow)
    approved_at = Column(DateTime)

    notes = Column(String(500))
```

### Endpoints

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/planning/reorder-suggestions` | GET | Products below ROP with recommended qty + supplier info |
| `/api/planning/planned-pos` | GET | List planned POs (filter by status) |
| `/api/planning/planned-pos` | POST | Create draft planned PO |
| `/api/planning/planned-pos/:id` | GET | Get single planned PO |
| `/api/planning/planned-pos/:id` | PUT | Update planned PO |
| `/api/planning/planned-pos/:id/approve` | POST | Approve → APPROVED |
| `/api/planning/planned-pos/:id/cancel` | POST | Cancel → CANCELLED |
| `/api/planning/planned-pos/bulk-propose` | POST | Create multiple planned POs from selected suggestions |

### New Permissions

```
planning:view      — View planning data
planning:create    — Create planned POs
planning:approve   — Approve planned POs
```

---

## Sprint 2 — Planning Dashboard Widgets (2–3 days)

Enhance the existing dashboard with planning-specific cards.
No new page needed — add widgets to dashboard.html.

### New Endpoint

```
GET /api/planning/dashboard-summary
```

Returns:

```json
{
  "products_below_rop": 5,
  "pending_pos": 3,
  "overdue_pos": 1,
  "expiring_soon": 7,
  "stock_value_at_risk": 12450.00
}
```

### Dashboard Additions

| Widget | Data Source | Action |
|--------|------------|--------|
| KPI: Products Below ROP | /api/planning/dashboard-summary | Links to /planning |
| KPI: Pending POs | /api/planning/dashboard-summary | Links to planned PO list |
| Top 5 ROP Breaches | /api/planning/reorder-suggestions | Gap size, product, qty needed |
| Expiring Batches | /api/batches/expiring | Batch, product, days left |
| Low Stock Table | Existing /api/analytics/low-stock | Add "Propose Order" button column |

---

## Sprint 2.5 — Purchase Order Module (4–5 days)

Build a standalone PO module that mirrors the Sales Order layout.
This enables the workflow: Planned PO (APPROVED) → Release → Purchase Order.

### Design Decisions

- **PO layout mirrors Sales Order** — same grid structure, same pattern
- **No locations** — POs are supplier-facing, not warehouse-location based
- **Unit price defaults from Product.moving_average_cost** — can be overridden
- **Supplier item table deferred** — product-level default_supplier is sufficient for now
- **Release action** — transitions Planned PO from APPROVED to ORDERED, creates PO

### New Model: PurchaseOrder

```python
class PurchaseOrder(db.Model):
    __tablename__ = 'purchase_orders'

    id = Column(Integer, primary_key=True)
    po_number = Column(String(50), unique=True, nullable=False)
    supplier_id = Column(Integer, ForeignKey('suppliers.id'), nullable=False)
    warehouse_id = Column(Integer, ForeignKey('warehouses.id'), nullable=False)

    status = Column(String(20), default='DRAFT')
    # DRAFT → CONFIRMED → RECEIVED → CANCELLED

    order_date = Column(Date, nullable=False)
    expected_date = Column(Date)
    reference = Column(String(100))

    total_amount = Column(Numeric(12, 4), default=0)
    notes = Column(Text)

    created_by = Column(Integer, ForeignKey('users.id'))
    confirmed_by = Column(Integer, ForeignKey('users.id'))
    created_at = Column(DateTime, default=datetime.utcnow)
    confirmed_at = Column(DateTime)
    received_at = Column(DateTime)

    # Relationships
    supplier = relationship('Supplier', backref='purchase_orders')
    warehouse = relationship('Warehouse', backref='purchase_orders')
    creator = relationship('User', foreign_keys=[created_by], backref='created_pos')
    confirmer = relationship('User', foreign_keys=[confirmed_by], backref='confirmed_pos')


class PurchaseOrderLine(db.Model):
    __tablename__ = 'purchase_order_lines'

    id = Column(Integer, primary_key=True)
    head_id = Column(Integer, ForeignKey('purchase_orders.id'), nullable=False)
    line_number = Column(Integer, nullable=False)
    product_id = Column(Integer, ForeignKey('products.id'), nullable=False)

    quantity = Column(Integer, nullable=False)
    unit_cost = Column(Numeric(12, 4), nullable=False)
    total_cost = Column(Numeric(12, 4))

    stock_uom = Column(String(20), default='EA')

    # Relationships
    head = relationship('PurchaseOrder', backref='lines')
    product = relationship('Product')
```

### New Blueprint: purchase_routes.py

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/purchase-orders` | GET | List POs (filter by status, supplier) |
| `/api/purchase-orders` | POST | Create PO from planned POs or manually |
| `/api/purchase-orders/:id` | GET | Get single PO with lines |
| `/api/panning-orders/:id` | PUT | Update PO (DRAFT only) |
| `/api/purchase-orders/:id/confirm` | POST | Confirm PO (DRAFT → CONFIRMED) |
| `/api/purchase-orders/:id/receive` | POST | Receive goods (CONFIRMED → RECEIVED, triggers Stock IN) |
| `/api/purchase-orders/:id/cancel` | POST | Cancel PO |
| `/api/purchase-orders/:id/lines` | POST | Add line to PO |
| `/api/purchase-orders/:id/lines/:line_id` | PUT | Update line |
| `/api/purchase-orders/:id/lines/:line_id` | DELETE | Remove line |

### Release Workflow (Planned PO → PO)

When a Planned PO is APPROVED, a "Release" button appears:

1. User clicks "Release" on APPROVED Planned PO(s)
2. System groups by supplier → creates one PO per supplier
3. Each PO gets lines from the Planned POs for that supplier
4. Planned PO status changes to ORDERED
5. PO is created in DRAFT status with all lines populated
6. User reviews, adjusts quantities/costs if needed, then CONFIRMs

### New Page: /purchase/orders

- DataTable of POs with status filter (Draft, Confirmed, Received)
- PO form (mirrors Sales Order layout):
  - Header: Supplier, Warehouse, Order Date, Expected Date, Reference
  - Line grid: SKU, Product, Qty, Unit Cost, Total
  - Actions: Add Line, Confirm, Receive, Cancel
- "Receive" triggers StockProcessor.post_in() to create Stock IN

### New Permissions

```
purchase:orders    — View/create/edit purchase orders
purchase:receive   — Receive goods against PO
```

### Sidebar Update

Add to existing Purchase Orders section (currently placeholder):
- `/purchase/orders` → PO listing page
- `/purchase/orders/new` → PO creation form (redirect to edit mode)
- `/purchase/orders/:id` → PO edit/view form

---

## Sprint 3 — Forecast Data Model (3–4 days)

Independent of batch control. Gives the planning engine demand data.

### New Models

```python
class SalesForecast(db.Model):
    __tablename__ = 'sales_forecasts'

    id = Column(Integer, primary_key=True)
    product_id = Column(Integer, ForeignKey('products.id'), nullable=False)
    warehouse_id = Column(Integer, ForeignKey('warehouses.id'))
    forecast_period = Column(Date, nullable=False)
    period_type = Column(String(10), default='MONTHLY')
    forecast_qty = Column(Integer, default=0)
    source = Column(String(50))
    confidence = Column(Integer)
    created_by = Column(Integer, ForeignKey('users.id'))
    created_at = Column(DateTime, default=datetime.utcnow)

    __table_args__ = (
        UniqueConstraint('product_id', 'forecast_period',
                         name='uq_product_period'),
    )


class ForecastConsumption(db.Model):
    __tablename__ = 'forecast_consumption'

    id = Column(Integer, primary_key=True)
    forecast_id = Column(Integer, ForeignKey('sales_forecasts.id'))
    whs_trans_line_id = Column(Integer, ForeignKey('whs_trans_line.id'))
    actual_qty = Column(Integer)
    created_at = Column(DateTime, default=datetime.utcnow)
```

### New Blueprint: forecast_routes.py

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/forecasts` | GET | List by product/period |
| `/api/forecasts` | POST | Create/update forecast |
| `/api/forecasts/:id` | PUT | Update forecast |
| `/api/forecasts/:id` | DELETE | Delete forecast |
| `/api/forecasts/bulk` | POST | CSV import |
| `/api/forecasts/accuracy` | GET | Actual vs forecast comparison |

### New Page: /forecast-entry

- DataTable: Product | Jan | Feb | Mar | ... | Dec
- Inline editable forecast_qty cells
- Color coding: red if forecast < ROP, yellow if approaching
- Search by product name/SKU
- Bulk import button (CSV upload)

### New Permissions

```
forecasts:view    — View forecast data
forecasts:create  — Create forecasts
forecasts:edit    — Edit forecasts
```

---

## Sprint 4 — Stock Count Page (1–2 days)

Currently a placeholder "Coming Soon" page. Quick win.

### New Endpoints

```
GET  /api/stock-count/products
     Returns products for a warehouse with current on_hand qty.

POST /api/stock-count/submit
     Accepts counted quantities.
     Creates StockAdjust transactions for variances.
     Uses existing StockProcessor.post_adjust().
```

### New Page: /stock/count

- Warehouse selector at top
- DataTable: SKU | Product | Location | System Qty | Count Qty | Variance
- "Submit Count" button → posts adjustments
- Count history table (past counts with date, user, variance summary)

---

## Sprint 5 — Dashboard Polish (1–2 days)

Improve the existing dashboard without new features.

### Changes

| Change | Detail |
|--------|--------|
| Quick Actions card | Links to Stock IN, Stock OUT, Stock Count, Planning |
| Recent Transactions | Mini-table: last 10 from StockLog |
| Draft Documents card | List of DRAFT WhsTransHead with edit links |
| Low Stock Table | Add "Propose Order" action button column |
| Monthly Chart | Overlay stock value trend line |

---

## Timeline

| Sprint | Scope | Days | Status |
|--------|-------|------|--------|
| Sprint 1 | Reorder Suggestion Engine | 3–4 | ✅ Complete |
| Sprint 2 | Planning Dashboard Widgets | 2–3 | ✅ Complete |
| Sprint 2.5 | Purchase Order Module | 4–5 | 🔲 Planned |
| Sprint 3 | Forecast Data Model | 3–4 | 🔲 Planned |
| Sprint 4 | Stock Count Page | 1–2 | 🔲 Planned |
| Sprint 5 | Dashboard Polish | 1–2 | 🔲 Planned |
| **Total** | | **14–19** | |

---

## What We're NOT Doing

| Item | Status |
|------|--------|
| Batch consumption on Stock OUT (FEFO) | Deferred |
| Batch picker modal | Deferred |
| Batch permissions | Deferred |
| /batches page route | Deferred |
| Time fence visualization | Out of scope (requires snapshot infrastructure) |
| Supplier-specific pricing tables | Deferred to Sprint 2.5+ if needed |
| Separate supplier_product_moq table | Not needed (ProductWarehouse has moq/order_multiple) |

---

## Technical Notes

### Patterns to Follow

- **API routes:** flat paths like `/api/planning/reorder-suggestions`
- **Blueprints:** one per domain in `app/routes/`, registered in `app/__init__.py`
- **Templates:** AdminLTE cards + DataTables + Select2 + Toastr
- **Permissions:** add to seed_rbac() default_perms + reconciliation block
- **Stock operations:** go through StockProcessor, never directly modify InventoryBalance
- **Transactions:** always atomic (db.session.flush + commit, IntegrityError handling)

### Existing Endpoints to Reuse

| Endpoint | Reuse In |
|----------|----------|
| `/api/analytics/low-stock` | Sprint 1 (reorder suggestions base data) |
| `/api/analytics/summary` | Sprint 2 (planning dashboard KPIs) |
| `/api/batches/expiring` | Sprint 2 (expiry warnings widget) |
| `/api/warehouse-stock` | Sprint 1 (on-hand/allocated/free per product × warehouse) |
| `/api/products` | Sprint 1, 2.5, 3 (product list with warehouse_ids for filtering) |
| `StockProcessor.post_in()` | Sprint 2.5 (PO receive triggers Stock IN) |

### Migration Considerations

- PlannedPurchaseOrder: new table + supplier_id column (done)
- PurchaseOrder + PurchaseOrderLine: new tables, new Alembic migration
- SalesForecast + ForecastConsumption: new tables, new Alembic migration
- Permissions: add to seed_rbac() default_perms + reconciliation for Admin role
- No changes to existing models (ProductWarehouse, InventoryBalance, StockProcessor)

---

## Quick Wins Along the Way

These happen naturally within the sprints:

| Item | Sprint | Effort |
|------|--------|--------|
| Wire /api/batches/expiring to dashboard | Sprint 2 | ½ day |
| Add "Propose Order" button to low-stock table | Sprint 2 | ½ day |
| Reorder suggestions reuse /api/analytics/low-stock data | Sprint 1 | built-in |
| Forecast accuracy endpoint reuses StockLog data | Sprint 3 | built-in |
| /batches page route (dormant, no rush) | Any | 5 min |
| Supplier item table (if needed) | Sprint 2.5+ | 1 day |
