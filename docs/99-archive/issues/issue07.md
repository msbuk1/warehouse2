# Issue 07: StockLog.line_id Is Always NULL — Broken Audit Trail

**Severity:** 🟡 Medium
**Reported:** 2026-06-15
**Component:** StockProcessor / StockLog

---

**STATUS: ✅ FIXED**

## Description

`StockLog.line_id` is a foreign key to `WhsTransLine.id` that should link each stock log entry to its originating document line. However, `_create_stock_log()` accepts `line_id` as a parameter but **no caller ever passes it**. Every stock log in the database has `line_id = NULL`.

This breaks the `trans_line` relationship on StockLog — you can never trace a stock log back to its originating document line.

## Evidence

```sql
SELECT COUNT(*) FROM stock_logs WHERE line_id IS NULL;
-- Returns: 8 (all stock logs)
```

## Affected Code

`stock_processor.py:474-507` — `_create_stock_log()` accepts `line_id=None` but no caller passes it.

All callers (post_in, post_out, post_move, post_adjust, reversals) call it without `line_id`.

## Impact

- Cannot trace a stock log entry back to its document line
- Reporting queries that need to join StockLog to WhsTransLine fail
- Audit trail is incomplete

## Recommended Fix

Add `line_id=line.id` to every `_create_stock_log()` call in these 8 locations:
- `post_in()` — line ~125
- `post_out()` — line ~180
- `post_move()` — lines ~238, ~249
- `post_adjust()` — line ~309
- `_reverse_in()` — line ~546
- `_reverse_out()` — line ~559
- `_reverse_move()` — lines ~574, ~584
- `_reverse_adjust()` — line ~597

## Verification

After fix:
```sql
SELECT COUNT(*) FROM stock_logs WHERE line_id IS NULL;
-- Should return: 0
```
