# Issue 13: _auto_create_batch_from_in Swallows All Exceptions Silently

**Severity:** 🟢 Low
**Reported:** 2026-06-15
**Component:** StockProcessor / Batches

---

**STATUS: ✅ FIXED**

## Description

`_auto_create_batch_from_in()` wraps its entire body in `except Exception: pass`, silently ignoring ALL errors including programming errors and database constraint violations.

## Affected Code

```python
except Exception:
    pass  # Silently ignores everything
```

## Impact

- Batch creation failures are invisible
- Programming errors are silently swallowed
- Makes debugging batch-related issues very difficult

## Recommended Fix

Log the exception at WARNING level:

```python
except Exception as e:
    from flask import current_app
    current_app.logger.warning(
        f'Batch creation failed for product {line.product_id}, '
        f'doc {head.doc_number}: {e}'
    )
```

## Verification

After fix:
1. Post a Stock IN document
2. Check Flask logs for batch creation messages
