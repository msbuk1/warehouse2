# Issue 29: Tool Call Fragments Can Be Emitted Prematurely Mid-Stream

**Severity:** 🔴 High
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Provider

---

**STATUS: ✅ FIXED**

Removed mid-stream tool call yield/reset in `provider.py`. Tool calls now fully accumulated across chunks and emitted only at `[DONE]` or end of stream. Also added fallback emission for streams that end without `[DONE]`.

---

## Description

`app/chat/provider.py` `stream_chat()` yields tool calls as soon as `json.loads(accumulated['arguments'])` succeeds on an intermediate chunk (lines 165-181). The SSE stream sends tool call arguments across multiple chunks. When the JSON parse first succeeds — even if more arguments are still incoming — the tool call is yielded and the accumulator is reset.

The reset (`tool_call_accum[idx] = {'id': '', 'name': '', 'arguments': ''}`) on line 179 means any subsequent chunks for that tool call index are appended to an empty string, effectively discarding them.

In practice, this is most dangerous when the LLM returns **multiple tool calls in a single turn** (e.g. `search_products` + `get_stock_levels`). The first tool call may be emitted before the second one's `function.name` has even arrived, causing the engine to execute an incomplete batch.

## Impact

- When the LLM returns multiple tool calls in one turn, later tool calls may be partially constructed or lost entirely
- The engine's `_execute_tool_calls` runs whatever was yielded, which may be a subset of what the LLM intended
- Silent data loss — no error is raised, just missing tool calls

## Recommended Fix

Buffer all tool call fragments and emit them only when the stream is complete (after `[DONE]`):

```python
# At the end of the stream, after [DONE] or stream exhaustion:
for idx in sorted(tool_call_accum.keys()):
    accumulated = tool_call_accum[idx]
    if accumulated['name'] and accumulated['arguments']:
        try:
            args = json.loads(accumulated['arguments'])
            yield {
                'type': 'tool_call',
                'tool_call_id': accumulated['id'],
                'tool_name': accumulated['name'],
                'args': args,
            }
        except json.JSONDecodeError:
            # Malformed arguments — skip this tool call
            continue
```

Remove the mid-stream yield and reset logic (lines 165-181). This ensures all fragments are fully accumulated before any tool calls are emitted.

## Verification

1. Send a message that triggers multiple tool calls (e.g. "What's the stock level for USB cables and show me recent transactions for them")
2. Check the browser Network tab → SSE events should show all `tool_start` events arriving together, not one at a time
3. Check server logs (`[ENGINE] Calling ...`) — all expected tools should be called in the batch
