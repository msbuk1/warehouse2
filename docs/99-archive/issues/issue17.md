# Issue 17: StockLog Doesn't Store warehouse_id — Denormalization Gap

**Severity:** 🟢 Low
**Reported:** 2026-06-15
**Component:** Models / StockLog

---

**STATUS: ✅ FIXED**

## Description

`StockLog` has `location_id` but not `warehouse_id`. To find the warehouse for a stock log entry, you must join through `StockLocation`. This makes reporting queries slower and more complex.

## Current Query Pattern

```sql
SELECT sl.*, sloc.warehouse_id
FROM stock_logs sl
JOIN stock_locations sloc ON sloc.id = sl.location_id
```

## Impact

- Every reporting query that needs warehouse info requires a JOIN
- Performance degrades as stock_logs grow
- Makes ad-hoc queries more complex

## Recommended Fix

Add `warehouse_id` column to StockLog and populate it in `_create_stock_log()`:

```python
class StockLog(db.Model):
    warehouse_id = Column(Integer, ForeignKey('warehouses.id'), nullable=True)
```

Update `_create_stock_log()` to accept and store warehouse_id. Update all callers to pass `warehouse_id=head.warehouse_id`.

## Migration

```sql
ALTER TABLE stock_logs ADD COLUMN warehouse_id INTEGER REFERENCES warehouses(id);

UPDATE stock_logs sl
SET warehouse_id = sloc.warehouse_id
FROM stock_locations sloc
WHERE sl.location_id = sloc.id AND sl.warehouse_id IS NULL;
```

## Verification

After fix:
```sql
SELECT warehouse_id, SUM(quantity) FROM stock_logs GROUP BY warehouse_id;
-- Should work without JOIN
```
