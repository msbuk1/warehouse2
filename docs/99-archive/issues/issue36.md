# Issue 36: Mixed Read+Write Tool Batch Silently Discards Read Tools

**Severity:** 🟡 Moderate
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Engine

---

**STATUS: ✅ FIXED**

Split tool batches: read tools execute immediately, only write tools deferred to confirmation. Applied to both `stream_response()` and `_execute_pending_writes()`. Confirmation messages now include read tool results for context.

---

## Description

`app/chat/engine.py` `stream_response()` (lines 201-233) checks if a batch of pending tool calls contains any write tools. If it does, the **entire batch** is stored for confirmation via `store_pending_writes()`. Read tools in the same batch are not executed — they're deferred along with the writes.

When the user confirms, `_execute_pending_writes()` executes all stored tool calls (both reads and writes). This means read tools are unnecessarily delayed — the user must confirm before seeing results from read-only queries that happened to be in the same batch as a write.

More critically, the read tool results are not available to the LLM when it's building the confirmation summary. If the LLM called `search_products` (read) and `create_draft_po` (write) in the same turn, the PO confirmation message cannot reference the product details from the search because the search hasn't executed yet.

## Impact

- Read tools are delayed until user confirmation, even though they're safe to execute immediately
- The LLM's confirmation summary cannot include data from read tools in the same batch
- User sees "I need your confirmation" without the supporting context the LLM intended to show

## Recommended Fix

Split the batch: execute read tools immediately, defer only write tools:

```python
# Separate read and write tool calls
read_calls = [tc for tc in pending_tool_calls if tc['tool_name'] not in self._write_tools]
write_calls = [tc for tc in pending_tool_calls if tc['tool_name'] in self._write_tools]

# Execute read tools immediately
if read_calls:
    yield from self._execute_tool_calls(messages, read_calls, full_text)

# Store write tools for confirmation
if write_calls:
    from app.chat.pending import store_pending_writes
    store_pending_writes(
        user_id=self.user.id,
        messages=messages,      # Now includes read tool results
        pending_tool_calls=write_calls,
        full_text=full_text,
    )
    # Build confirmation summary with read results available
    summaries = [
        {'tool_name': tc['tool_name'], 'args': tc['args']}
        for tc in write_calls
    ]
    yield json.dumps({
        'type': 'confirmation_required',
        'pending_writes': summaries,
    })
    yield json.dumps({'type': 'done'})
    return
```

## Verification

1. Ask "Find USB cables and create a PO for 50 of them"
2. The LLM should call `search_products` (read) and `create_draft_po` (write) in the same turn
3. The search results should appear immediately (tool_result event)
4. The confirmation message should reference the product found by the search
5. Only the PO creation should require confirmation
