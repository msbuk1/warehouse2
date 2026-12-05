# Issue 15: _create_stock_log product_id Fallback Is Fragile

**Severity:** 🟢 Low
**Reported:** 2026-06-15
**Component:** StockProcessor / StockLog

---

**STATUS: ✅ FIXED**

## Description

`_create_stock_log()` has a fragile fallback for the `product_id` parameter:

```python
product_id=(
    line.product_id if hasattr(line, 'product_id') else line
),
```

The `else` branch would set `product_id` to the `line` object itself if it doesn't have a `product_id` attribute. All current callers pass `WhsTransLine` objects, so this never triggers, but the fallback is dangerous.

## Impact

- If a future caller passes something other than a WhsTransLine, the fallback would cause an FK violation
- The `hasattr` check is unnecessary

## Recommended Fix

Remove the fallback — use `line.product_id` directly:

```python
product_id=line.product_id,  # Direct, no fallback
```

If `line` doesn't have `product_id`, it's a programming error that should fail loudly.

## Verification

After fix:
1. Post any stock document
2. Verify stock log is created with correct product_id
