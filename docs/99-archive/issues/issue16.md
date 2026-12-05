# Issue 16: _reverse_move and _reverse_out Use allow_missing=True Silently

**Severity:** 🟢 Low
**Reported:** 2026-06-15
**Component:** StockProcessor / Reversals

---

**STATUS: ✅ FIXED**

## Description

`_reverse_move()` and `_reverse_out()` use `allow_missing=True` when calling `InventoryBalance.increment()` / `InventoryBalance.decrement()`. If the balance row doesn't exist during reversal, it silently skips that side.

## Impact

- If the balance row was deleted, the reversal silently skips that side
- For a MOVE reversal: source might be reversed but destination not, or vice versa
- No log entry or warning is generated

## Recommended Fix

Use `allow_missing=False` and let the error propagate, or log a warning:

```python
bal = InventoryBalance.increment(
    product_id=line.product_id, location_id=loc_id,
    quantity=line.quantity, allow_missing=True,
)
if bal is None:
    from flask import current_app
    current_app.logger.warning(
        f'Reversal: no balance for product {line.product_id} at location {loc_id}'
    )
```

## Verification

After fix:
1. Post an OUT document
2. Reverse the OUT
3. Verify balance is restored correctly
