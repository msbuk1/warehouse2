# StockProcessor Review — `app/stock_processor.py`

Date: 2026-05-31
Reviewer: Stefan

---

## Overall

Solid extraction of business logic from routes. Clean class structure with good
separation of concerns. Mostly well-written but has several issues worth
addressing before wiring to routes.

---

## HIGH SEVERITY

### 1. MOVE and ADJUST — `doc_number` never assigned

`post_in` and `post_out` both call `self._assign_doc_number()` before posting,
but `post_move` and `post_adjust` do not. This means:

- Stock logs for MOVE and ADJUST documents get `None` as `doc_number`
- `reverse()` calls on these documents also produce logs with `None`

**Fix:** Add `head.doc_number = self._assign_doc_number('MOVE')` / `('ADJUST')`
in both methods, plus the appropriate prefix key in SystemConfig.

### 2. Session inconsistency — breaks testability

Half the code uses `self.db` (the injected session), half uses bare `db.session`:

| Uses `self.db` | Uses `db.session` (global) |
|---|---|
| `post_in`, `post_out`, `post_move`, `post_adjust` | `_create_stock_log` |
| `cancel_draft`, `reverse()` | `_auto_create_batch_from_in` |
| `_load_draft`, `_get_head`, `_get_product` | `_generate_doc_number` |
| `_ensure_balance`, `_require_balance` | `_preview_doc_number` |

This means you **cannot** unit test `StockProcessor` with a mocked/transactional
session — stock logs, batches, and doc numbers all bypass it and hit the real DB.

**Fix:** Either:
- (a) Make all internal helpers accept/use `self.db` — pass `session` as param
- (b) Drop `self.db` entirely and always use `db.session` (simpler, but still
      couples tests to the global DB)

Option (a) is preferred for testability.

---

## MEDIUM SEVERITY

### 3. `_default_location_id` — silent stock disappearance

```python
def _default_location_id(self, warehouse_id: int) -> Optional[int]:
    loc = StockLocation.query.filter_by(warehouse_id=warehouse_id).first()
    return loc.id if loc else None
```

If a warehouse has no locations, this returns `None`. In `post_in` the
`if loc_id:` check skips balance creation and stock logging entirely — the
stock literally vanishes without error.

**Fix:** Raise `StockProcessorError` when no default location exists, or auto-
create a default "General" location on first use.

### 4. `_load_draft` allows re-posting CANCELLED docs

```python
def _load_draft(self, head_id: int, doc_type: str = None) -> WhsTransHead:
    head = self._get_head(head_id)
    if doc_type and head.doc_type != doc_type:
        raise InvalidStateError(f"Not a {doc_type} document")
    if head.status == 'POSTED':
        raise InvalidStateError("Cannot post an already POSTED document")
    return head
```

Only checks for `'POSTED'` — `cancel_draft` sets status to `'CANCELLED'`, so a
cancelled document could be re-posted.

**Fix:** Add `head.status in ('POSTED', 'CANCELLED')` check.

### 5. `_auto_create_batch_from_in` — bare `except Exception: pass`

Swallows *every* error silently — DB failures, integrity errors, attribute
errors, everything. This makes batch-related bugs invisible and very hard to
debug.

**Fix:** At minimum log the error. If non-critical is the intent, at least
`logger.warning(...)`.

### 6. `post_move` — no doc_type filter

```python
head = self._load_draft(head_id)  # no doc_type filter
```

Any draft document (IN, OUT, ADJUST, MOVE) can be posted as a MOVE. If MOVE
documents have their own `doc_type`, this should filter by `doc_type='MOVE'`.

---

## LOW SEVERITY

### 7. Dead `isinstance` check in `_assign_doc_number`

```python
def _assign_doc_number(self, doc_type: str) -> str:
    result = _generate_doc_number(doc_type)
    return result[0] if isinstance(result, tuple) else result
```

`_generate_doc_number` always returns `(str, int)` — the `isinstance` branch is
dead. If it ever changes, this silently returns the counter integer instead of
the formatted string.

**Fix:** Just `return _generate_doc_number(doc_type)[0]`.

### 8. `posted_at` only set on `post_out`

Every `post_*` method should set `head.posted_at = datetime.utcnow()`.

### 9. `reference` parameter in `_create_stock_log`

Parameter exists (`reference: Optional[str] = None`) but is never passed by any
caller. Dead parameter.

### 10. Doc number helpers are module-level, not methods

`_generate_doc_number` and `_preview_doc_number` are free-standing functions
using `db.session` directly. They should be instance methods (using `self.db`)
or accept a session parameter — ties back to issue #2.

---

## Summary

| Severity | Count | Key issues |
|----------|-------|------------|
| HIGH     | 2     | MOVE/ADJUST no doc_number; session inconsistency |
| MEDIUM   | 4     | Silent stock disappearance; re-post CANCELLED; bare except; no move type filter |
| LOW      | 4     | Dead `isinstance`; missing `posted_at`; dead param; module-level helpers |
