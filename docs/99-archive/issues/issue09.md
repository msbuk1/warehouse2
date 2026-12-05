# Issue 09: No Unique Constraint on inventory_balances — Duplicate Balances Possible

**Severity:** 🔴 High
**Reported:** 2026-06-15
**Component:** Models / Database Schema

---

**STATUS: ✅ FIXED**

## Description

The `inventory_balances` table has no `UNIQUE` constraint on `(product_id, location_id)`. Multiple balance rows can exist for the same product at the same location. The `increment()` and `decrement()` methods use `.first()` which only touches the first row — duplicates silently diverge.

## Current Schema

Only the primary key index exists. No constraint prevents duplicate rows for the same product/location.

## Impact

- Race conditions could create duplicate rows
- `increment()`/`decrement()` only update the first row, leaving orphaned duplicates
- Reporting queries that SUM quantity_on_hand would double-count

## Current State

No duplicates exist currently, but the schema doesn't prevent them.

## Recommended Fix

**Step 1:** Add unique constraint to the model:

```python
class InventoryBalance(db.Model):
    __table_args__ = (
        UniqueConstraint('product_id', 'location_id',
                         name='uq_inventory_balance_product_location'),
    )
```

**Step 2:** Generate and apply Alembic migration:

```bash
flask db migrate -m "add unique constraint to inventory_balances"
flask db upgrade
```

## Verification

After fix, inserting duplicate (product_id, location_id) should raise a constraint violation error.
