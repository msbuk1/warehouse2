# Issue 08: _reverse_adjust Uses Wrong Quantity — Data Corruption on Reversal

**Severity:** 🔴 High
**Reported:** 2026-06-15
**Component:** StockProcessor / Reversals

---

**STATUS: ✅ FIXED**

## Description

`_reverse_adjust()` decrements the inventory balance by `line.quantity` (the NEW absolute qty), but it should decrement by the VARIANCE (the difference between old and new qty). This causes incorrect stock balances when an adjustment is reversed.

## The Bug

`post_adjust()` sets the balance to an absolute value and logs the variance:

```python
new_qty = line.quantity          # e.g., 25
old_qty = bal.quantity_on_hand   # e.g., 10
variance = new_qty - old_qty    # e.g., 15

bal.quantity_on_hand = new_qty   # Set to 25
# Stock log records: quantity = variance = +15
```

But `_reverse_adjust()` decrements by `line.quantity` (25), not the variance (15):

```python
InventoryBalance.decrement(
    product_id=line.product_id, location_id=loc_id,
    quantity=line.quantity,  # BUG: uses 25, should use 15
    allow_missing=True,
)
# Stock log records: quantity = -line.quantity = -25
```

## Example

| Step | Balance | Stock Log Qty | Notes |
|------|---------|---------------|-------|
| Initial state | 10 | — | Starting stock |
| Adjust to 25 | 25 | +15 | Variance logged correctly |
| Reverse adjust | **0** | -25 | **WRONG: should be 10, log should be -15** |

After reversal, 15 units have vanished from the system.

## Recommended Fix

**Option A (preferred):** Store variance on WhsTransLine:

```python
# Add to WhsTransLine model:
variance = Column(Integer, nullable=True)

# In post_adjust, save the variance:
line.variance = variance

# In _reverse_adjust, use the variance:
variance = line.variance if line.variance is not None else line.quantity
InventoryBalance.decrement(
    product_id=line.product_id, location_id=loc_id,
    quantity=abs(variance), allow_missing=True,
)
```

**Option B:** Look up the original stock log to get the variance.

## Migration

```sql
ALTER TABLE whs_trans_line ADD COLUMN variance INTEGER;
```

## Verification

After fix:
1. Create a stock IN of 10 units
2. Adjust to 25 units (variance = +15)
3. Reverse the adjustment
4. Balance should return to 10, not 0
