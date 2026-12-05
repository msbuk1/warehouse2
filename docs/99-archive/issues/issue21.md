# Issue 21: Provider Tool Call Args Parsed on Partial JSON — Empty `{}` Silently Passed to Tools

**Severity:** 🟡 Moderate
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Provider

---

**STATUS: ✅ FIXED**

Changed `args = {}` fallback to `continue` in `app/chat/provider.py` line 169. Tool calls are now only emitted once `json.loads()` succeeds on the complete arguments string, preventing empty `{}` from being silently passed to tools.

---

## Description

`app/chat/provider.py` lines 144-159 accumulate tool call `arguments` across SSE chunks. As each chunk arrives, the code attempts `json.loads(accumulated['arguments'])`. If the JSON is incomplete (the argument string spans multiple chunks), `json.loads` raises `JSONDecodeError`, and the code falls back to `args = {}`.

The tool call is then emitted with **empty arguments** `{}`, and the engine calls `self._tools[tool_name](**{})`, which fails because required parameters (e.g., `product_id`, `quantity`) are missing.

## Impact

- Tool calls with large argument payloads (e.g., `create_draft_po` with notes) may silently receive empty args
- The LLM sees `{"error": "product_id is required..."}` and retries, wasting tokens and confusing the user
- Smaller tool calls (few args) are unaffected — this is intermittently triggered by argument size

## Recommended Fix

Don't emit the tool call until `json.loads` succeeds on the complete arguments string. Instead of falling back to `{}`, skip emission and continue accumulating:

```python
if accumulated['name'] and accumulated['arguments']:
    try:
        args = json.loads(accumulated['arguments'])
    except json.JSONDecodeError:
        continue  # Arguments not complete yet — wait for more chunks
    yield {
        'type': 'tool_call',
        'tool_call_id': accumulated['id'],
        'tool_name': accumulated['name'],
        'args': args,
    }
    tool_call_accum[idx] = {'id': '', 'name': '', 'arguments': ''}
```

This ensures tool calls are only emitted once the full arguments JSON is received and parsed.
