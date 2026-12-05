# Issue 10: post_out Bypasses Atomic InventoryBalance.decrement()

**Severity:** 🟡 Medium
**Reported:** 2026-06-15
**Component:** StockProcessor / Stock OUT

---

**STATUS: ✅ FIXED**

## Description

`post_out()` calls `_ensure_balance()` (which uses `SELECT FOR UPDATE`) then directly mutates `bal.quantity_on_hand -= line.quantity`. This bypasses the atomic `InventoryBalance.decrement()` class method which validates quantity > 0 and checks for balance existence.

## Affected Code

```python
# stock_processor.py:174-178
bal = self._ensure_balance(line.product_id, loc_id)
self._check_sellable(bal, line.quantity, product.name, allow_neg, head.warehouse_id)
bal.quantity_on_hand -= line.quantity  # Direct mutation, bypasses atomic method
```

## Impact

- Inconsistent with `post_in()` which uses `InventoryBalance.increment()` correctly
- The `quantity <= 0` validation in `decrement()` is bypassed
- Makes the code harder to reason about

## Recommended Fix

Use `InventoryBalance.decrement()` in `post_out()`. Since `_ensure_balance()` already creates the row if needed, replace the direct mutation with the atomic method:

```python
if loc_id:
    line.source_location_id = loc_id
    bal = InventoryBalance.decrement(
        product_id=line.product_id,
        location_id=loc_id,
        quantity=line.quantity,
        allow_negative=allow_neg,
    )
```

Note: `_check_sellable` currently handles both location-level and warehouse-level checks. After this fix, the location-level check is handled by `decrement()`, and only the warehouse-level check needs `_check_sellable`.

## Verification

After fix:
1. Post an OUT document
2. Verify balance is decremented correctly
3. Verify stock log is created
