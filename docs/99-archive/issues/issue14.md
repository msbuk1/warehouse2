# Issue 14: No Location-to-Warehouse Validation in StockProcessor

**Severity:** 🟢 Low
**Reported:** 2026-06-15
**Component:** StockProcessor / Validation

---

**STATUS: ✅ FIXED**

## Description

The processor uses `line.source_location_id` and `line.dest_location_id` directly without verifying they belong to the document's warehouse. A line could reference a location from a different warehouse.

## Affected Code

```python
# post_in, post_out, post_move — none validate location belongs to warehouse
loc_id = line.source_location_id or self._default_location_id(head.warehouse_id)
```

## Impact

- A malicious or buggy client could send a location_id from a different warehouse
- Stock would be incremented/decremented at the wrong warehouse
- The UI filters locations by warehouse, but the API doesn't enforce this

## Recommended Fix

Add a validation helper:

```python
def _validate_location_warehouse(self, location_id, warehouse_id, label='location'):
    if not location_id:
        return
    loc = StockLocation.query.get(location_id)
    if not loc:
        raise ConfigError(f"{label} {location_id} not found")
    if loc.warehouse_id != warehouse_id:
        raise ConfigError(
            f"{label} {location_id} belongs to warehouse {loc.warehouse_id}, "
            f"expected {warehouse_id}"
        )
```

Call it in each post method before using the location.

## Verification

After fix:
1. Create a document for warehouse 1
2. Try to use a location from warehouse 2
3. Should raise ConfigError
