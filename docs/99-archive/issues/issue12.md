# Issue 12: quantity_allocated Never Decremented on Stock OUT

**Severity:** 🟡 Medium
**Reported:** 2026-06-15
**Component:** StockProcessor / Allocations

---

**STATUS: ✅ FIXED**

## Description

When stock is OUT'd, `quantity_on_hand` is decremented but `quantity_allocated` is never touched. If stock was allocated (reserved for a sales order), the OUT should also decrement the allocation.

## Example

| Step | on_hand | allocated | sellable | Notes |
|------|---------|-----------|----------|-------|
| Initial | 100 | 20 | 80 | 20 reserved for order |
| OUT 15 | 85 | 20 | 65 | allocated not touched |
| Should be | 85 | 5 | 80 | 15 of the 20 allocated was shipped |

## Impact

- `sellable` understates available stock after OUT
- Subsequent OUTs may fail with InsufficientStockError
- Allocations accumulate as phantom reservations

## Recommended Fix

When posting OUT, decrement `quantity_allocated` for the amount shipped:

```python
# After decrementing quantity_on_hand:
if bal.quantity_allocated > 0:
    release_qty = min(line.quantity, bal.quantity_allocated)
    bal.quantity_allocated -= release_qty
```

**Alternative:** If allocations are managed separately, document that allocation release must happen before or as part of OUT posting.

## Verification

After fix:
1. Allocate 20 units for a sales order
2. Post an OUT of 15 units
3. Verify: on_hand decreased by 15, allocated decreased by 15
