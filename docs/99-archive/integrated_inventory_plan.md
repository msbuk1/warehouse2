# Integrated Inventory Planning Plan
> Revised for existing warehouse structure

## Executive Summary

This plan integrates the three generic planning concepts with the actual warehouse codebase:
- **Existing capabilities** already cover most foundations (ProductBatch, tracking_type, StockProcessor)
- **Priority 1**: Complete batch/serial integration with StockProcessor (FEFO consumption, batch selection)
- **Priority 2**: Forecast data model and entry UI (product × period)
- **Priority 3**: Planning dashboard leveraging existing analytics endpoints

---

## Current State Assessment

### What Already Exists ✅

| Component | Status | Location |
|-----------|--------|----------|
| `ProductBatch` model | ✅ Defined | `models.py:863-896` |
| `StockLog.batch_id` FK | ✅ Defined | `models.py:688` |
| `WhsTransLine.batch_number` | ✅ Defined | `models.py:852` |
| `Product.tracking_type` (NONE/BATCH/SERIAL) | ✅ Defined | `models.py:364` |
| `ProductWarehouse.reorder_level` | ✅ Defined | `models.py:382` |
| `ProductWarehouse.moq` | ✅ Defined | `models.py:383` |
| `ProductWarehouse.order_multiple` | ✅ Defined | `models.py:384` |
| `ProductWarehouse.safety_stock_qty` | ✅ Defined | `models.py:386` |
| `StockProcessor` class | ✅ Exists | `stock_processor.py` |
| `InventoryBalance` atomic ops | ✅ Exists | `models.py:405-491` |
| Analytics endpoints | ✅ Exists | Business logic doc: line 302-311 |

### What's Partial/Incomplete ⚠️

| Component | Gap |
|-----------|-----|
| Batch routes (API) | Blueprint not created |
| `/batches` page route | Not registered |
| Batch permissions | Not seeded |
| Stock OUT batch consumption | No FEFO logic in post_out() |
| Forecast data model | No tables exist |
| Planning dashboard | No UI exists |

---

## Phase 1: Complete Batch/Serial Integration (Priority 1)

### 1.1 Create Batch Routes Blueprint

**File**: `app/routes/batch_routes.py` (follow naming convention: 8 existing blueprints)

```python
# Endpoints to implement
GET    /api/batches                 # List with filters
GET    /api/batches/<id>            # Single batch detail
POST   /api/batches                 # Create batch (manual)
PUT    /api/batches/<id>            # Update batch
DELETE /api/batches/<id>            # Delete (blocked if qty>0)
GET    /api/batches/expiring        # Expiring soon
GET    /api/products/<id>/batches   # For OUT batch picker
```

### 1.2 Integrate Batch Selection into Stock OUT

**File**: `app/routes/stock_routes.py` (existing)

Modify `post_out` logic in `stock_processor.py`:

```python
# When posting stock OUT for batch-tracked products:
# 1. Check if product.tracking_type in (BATCH, SERIAL)
# 2. If batches consumed not specified, use FEFO (earliest expiry first)
# 3. Decrement ProductBatch.quantity_on_hand
# 4. Set StockLog.batch_id for each line
# 5. If batch qty reaches 0 → status = CONSUMED
```

### 1.3 UI Changes

| File | Change |
|------|--------|
| `templates/pages/stock_out.html` | Add batch picker modal per line |
| `templates/pages/stock_in.html` | Make batch_number column conditional on product.tracking_type |
| `templates/pages/batches.html` | Verify existing template links to correct API |

### 1.4 Permissions

Add to `seed_rbac()` in `models.py`:
```python
('batches:list', 'View batch/serial list'),
('batches:create', 'Create batches'),
('batches:edit', 'Edit batch details'),
('batches:delete', 'Delete batches'),
```

---

## Phase 2: Forecast Data Model (Priority 2)

### 2.1 New Tables

```sql
-- app/models.py additions

class SalesForecast(db.Model):
    __tablename__ = 'sales_forecasts'
    id = Column(Integer, primary_key=True)
    product_id = Column(Integer, ForeignKey('products.id'), nullable=False)
    forecast_period = Column(Date, nullable=False)  # First day of month
    period_type = Column(String(10), default='MONTHLY')  # MONTHLY, WEEKLY
    forecast_qty = Column(Integer, default=0)
    source = Column(String(50))  # MANUAL, EXTRAPOLATED, PROMOTIONAL
    confidence = Column(Integer)  # 0-100%
    created_by = Column(Integer, ForeignKey('users.id'))
    created_at = Column(DateTime, default=datetime.utcnow)
    
    __table_args__ = (
        db.UniqueConstraint('product_id', 'forecast_period', 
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

### 2.2 Forecast Entry Endpoints

```python
# app/routes/forecast_routes.py
GET    /api/forecasts              # List by product/period
GET    /api/forecasts/<id>         # Single forecast
POST   /api/forecasts              # Create/update forecast
PUT    /api/forecasts/<id>         # Update forecast
DELETE /api/forecasts/<id>         # Delete

# Bulk import endpoint
POST   /api/forecasts/bulk         # Upload CSV: product_id, period, qty
```

### 2.3 Forecast Entry UI

**Page**: `/forecast-entry`
- DataTable: Product | Month | Forecast Qty | Actual (last month)
- Search by product name/SKU
- Inline edit on forecast_qty
- Color coding: Red = below ROP, Yellow = approaching ROP

---

## Phase 3: Planning Dashboard (Priority 3)

### 3.1 Leverage Existing Analytics

Existing endpoints that can be extended:
- `/api/analytics/low-stock` — products below reorder level
- `/api/analytics/summary` — warehouse KPIs

New endpoints needed:
```python
# /api/planning/dashboard
# Returns:
# - Products below ROP (with gap)
# - Pending purchase orders
# - Expected arrivals (next 7 days)
# - Forecast alerts (upcoming shortages)
# - Batch expirations (next 30 days)

# /api/planning/reorder-suggestions
# Returns recommended orders based on:
# - Current stock vs reorder_level
# - MOQ + order_multiple
# - Forecast demand
# - Safety stock
```

### 3.2 Dashboard Components

**Page**: `/planning` or integrate into `/dashboard`

Widgets needed:
1. **ROP Breach Alerts** — Products where `available < reorder_level`
2. **Pending POs** — Draft/Firm purchase orders awaiting action
3. **Expected Arrivals** — Calendar view of incoming stock
4. **Forecast Risk** — Upcoming months where stock insufficient
5. **Batch Expiry** — Batches expiring soon (FEFO warnings)

---

## Implementation Roadmap

### Sprint 1 (2-3 days)
- [ ] Create `batch_routes.py` blueprint
- [ ] Register in `app/__init__.py` 
- [ ] Add `/batches` page route to `main.py`
- [ ] Seed batch permissions

### Sprint 2 (2-3 days)
- [ ] Complete Stock OUT batch consumption in `stock_processor.py`
- [ ] Add batch picker modal to `stock_out.html`
- [ ] Verify `_auto_create_batch_from_in` handles location_id

### Sprint 3 (3-4 days)
- [ ] Create `sales_forecasts` tables
- [ ] Create `forecast_routes.py` blueprint
- [ ] Build `/forecast-entry` page
- [ ] Connect to sidebar

### Sprint 4 (2-3 days)
- [ ] Add planning endpoints to existing analytics routes
- [ ] Build `/planning` dashboard page
- [ ] Integrate with existing sidebar

---

## Integration Points with StockProcessor

### InventoryBalance Changes
No changes needed — ProductBatch quantity_on_hand is tracked separately. The existing `InventoryBalance.quantity_on_hand` remains the total across all batches.

### StockLog Enhancement
StockLog already has `batch_id` FK. No schema changes needed.

### Transaction Flow

| Operation | Current | With Batches |
|-----------|---------|--------------|
| Stock IN | Increments balance | Increments balance + creates/updates ProductBatch |
| Stock OUT | Decrements balance | Decrements balance + decrements specific batches (FEFO) |
| Stock MOVE | Transfer | Transfer + move batches between locations |
| Stock ADJUST | Sets absolute qty | Set balance + adjust batch quantities |

---

## Questions / Decisions Needed

1. **Batch selection UI**: Should Stock OUT lines allow splitting across multiple batches?
2. **Forecast granularity**: MONTHLY or both MONTHLY + WEEKLY?
3. **Auto-approval**: Should certain forecast breaches auto-create draft POs?
4. **Integration point**: Do you want this in the existing sidebar under "Operations" or a new "Planning" section?

---

## Next Immediate Step

Start with Sprint 1: The batch routes blueprint is the foundation. Shall I proceed with creating `app/routes/batch_routes.py`?