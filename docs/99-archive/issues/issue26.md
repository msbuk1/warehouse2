# Issue 26: Schema Summary Documents `stock_logs` Table Twice — Wastes Context Tokens

**Severity:** 🟢 Low
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Schema

---

**STATUS: ✅ FIXED**

Removed the duplicate `## stock_logs` block (lines 180-181) from `app/chat/schema.py`. The full definition at lines 70-78 is authoritative.

---

## Description

`app/chat/schema.py` documents the `stock_logs` table in two places:

- **Lines 70-78**: Full definition with all columns (doc_number, line_number, product_id, location_id, quantity, log_type, purchase_price, timestamp, etc.)
- **Lines 180-181**: Duplicate entry — `## stock_logs` with "See above (transaction audit trail)"

The schema summary is injected into the system prompt as context for the LLM. Every token in the system prompt reduces the available context window for conversation history and tool results. The `stock_logs` section is ~15 lines, so the duplicate wastes ~15 lines of context.

More importantly, the duplicate header `## stock_logs` appearing twice could confuse the LLM about which columns the table actually has — it might use the first definition or the second (which has no columns listed), leading to incorrect reasoning about the table structure.

## Impact

- Wastes ~15 lines of context tokens (minor cost)
- Potential confusion for the LLM when reasoning about StockLog queries

## Recommended Fix

Remove lines 180-181 (the `## stock_logs\n- See above...` block). The full definition at lines 70-78 is authoritative.
