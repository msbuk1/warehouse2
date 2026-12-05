# Issue 11: _check_sellable allow_negative_stock Logic Is Inverted

**Severity:** 🟡 Medium
**Reported:** 2026-06-15
**Component:** StockProcessor / Stock Validation

---

**STATUS: ✅ FIXED**

## Description

When `allow_negative_stock` is True, `_check_sellable()` checks the warehouse total BEFORE the decrement. The check `wh_stock <= 0` only blocks when the warehouse is already at zero or below — it doesn't prevent the warehouse total from going negative.

## The Bug

| Scenario | Warehouse Stock | Request | Check | After Decrement | Correct? |
|----------|----------------|---------|-------|-----------------|----------|
| A | 5 | 10 | wh_stock=5 > 0 → PASS | **-5** | Should block |
| B | 0 | 1 | wh_stock=0 <= 0 → BLOCK | 0 | Correct |
| C | 10 | 5 | wh_stock=10 > 0 → PASS | 5 | Correct |

Scenario A is wrong — the warehouse total goes from 5 to -5.

## Recommended Fix

Check `wh_stock < requested` instead of `wh_stock <= 0`:

```python
if wh_stock < requested:  # Instead of: wh_stock <= 0
    raise InsufficientStockError(
        f"Cannot go negative at warehouse level for {product_name}: "
        f"warehouse on-hand={wh_stock}, requested={requested}"
    )
```

## Verification

After fix:
1. Set `allow_negative_stock=True` for a product
2. Warehouse has 5 units total
3. Try to OUT 10 units → should be BLOCKED
4. Try to OUT 3 units → should be ALLOWED
