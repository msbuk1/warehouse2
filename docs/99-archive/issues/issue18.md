# Issue 18: post_adjust Doesn't Validate Location Belongs to Warehouse

**Severity:** 🟢 Low
**Reported:** 2026-06-15
**Component:** StockProcessor / Stock ADJUST

---

**STATUS: ✅ FIXED**

## Description

`post_adjust()` uses `line.source_location_id` directly without checking it belongs to the document's warehouse. Same issue as Issue 14 but specific to adjustments.

## Affected Code

```python
for line in head.lines:
    loc_id = line.source_location_id
    if not loc_id:
        raise StockProcessorError("location_id required for each line")
    # No validation that loc_id belongs to head.warehouse_id
```

## Impact

- Same as Issue 14 — stock could be adjusted at the wrong warehouse
- Adjustments are especially sensitive because they set absolute quantities
- A wrong-location adjustment could zero out stock at an unintended warehouse

## Recommended Fix

Same as Issue 14 — use the `_validate_location_warehouse()` helper:

```python
self._validate_location_warehouse(loc_id, head.warehouse_id, 'Source location')
```

## Verification

After fix:
1. Create an ADJUST document for warehouse 1
2. Try to use a location from warehouse 2
3. Should raise ConfigError
