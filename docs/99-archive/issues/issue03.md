# Issue 03: Dashboard Template Has Unused Variable References

**Severity:** 🟡 Moderate
**Reported:** 2026-05-29
**Resolved:** 2026-05-29
**Component:** UI / Dashboard

---

**STATUS: ✅ FIXED**

- Added `product_count`, `warehouse_count`, `txn_count` and `low_stock_count` to `main.dashboard()` route
- Redirected `/` → `main.dashboard()` so index also passes context
- Low stock query uses `InventoryBalance.quantity_on_hand` via join from `ProductWarehouse`

---

## Description

`app/templates/pages/dashboard.html` uses four context variables that are **never passed** by any route that renders it:

| Variable | Used at line | Default fallback |
|---|---|---|
| `product_count` | 35 | `default(0)` |
| `warehouse_count` | 46 | `default(0)` |
| `txn_count` | 57 | `default(0)` |
| `low_stock_count` | 68 | `default(0)` |

## Routes Affected

- `app/main.py` line 10 — `dashboard()` renders template with no context
- `app/__init__.py` line 41 — `index()` renders template with no context

## Impact

- Info boxes on the dashboard always show **0** for all four metrics, regardless of actual data.
- Misleading for users — makes the system look empty.
- The `default(0)` filter in Jinja masks the error silently (no crash, no log).

## Recommended Fix

Update `main.dashboard()` to pass real counts:

```python
@bp.route('/dashboard')
@login_required
def dashboard():
    from app.models import Product, Warehouse, StockLog, ProductWarehouse
    product_count = Product.query.count()
    warehouse_count = Warehouse.query.count()
    txn_count = StockLog.query.filter(
        StockLog.created_at >= func.current_date()
    ).count()
    low_stock_count = ProductWarehouse.query.filter(
        ProductWarehouse.quantity_on_hand <= ProductWarehouse.reorder_level
    ).count()
    return render_template('pages/dashboard.html', 
        product_count=product_count,
        warehouse_count=warehouse_count,
        txn_count=txn_count,
        low_stock_count=low_stock_count)
```

Also fix the `index()` route in `__init__.py` (line 34–41) similarly, or have it redirect to `main.dashboard()`.