# Issue 24: `_execute_pending_writes` Doesn't Reset Loop Detection State — False Positives After Write Confirmation

**Severity:** 🟢 Low
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Engine

---

**STATUS: ✅ FIXED**

Reset `tool_call_history` and `loop_detected` at the start of the continuation loop in `_execute_pending_writes()` (`app/chat/engine.py` line 345). Also added loop detection inside the continuation loop itself to prevent loops in post-confirmation responses.

---

## Description

`app/chat/engine.py` `_execute_pending_writes()` (lines 305-413) continues the LLM loop after a user confirms a write tool. It resets `tool_iterations = 0` for the continuation loop, but does **not** reset `tool_call_history`. 

The `tool_call_history` variable is from the parent `stream_response()` scope and still contains entries from the initial tool-calling phase. In Python, `tool_call_history` is a local variable in `stream_response()`, but `_execute_pending_writes()` is a generator defined as a nested function — so it **closes over** `tool_call_history`. When the continuation loop appends new tool calls to the same list, the loop detection logic sees the stale entries and may falsely trigger.

In practice, `_execute_pending_writes()` has its own local `tool_iterations` but does not have its own `tool_call_history` — it inherits from the parent scope. The continuation loop also lacks explicit loop detection (no `tool_call_history.append()` or `recent` check), so this is currently a latent issue rather than an active bug. But if loop detection is added to the continuation loop (as it should be), the stale state will cause false positives.

## Impact

- Currently the continuation loop has **no loop detection** — so the stale history doesn't cause immediate problems
- If loop detection is added to the continuation loop, it will trigger false positives after the first write confirmation
- Low severity because the continuation loop typically runs 1-2 iterations (just enough for the LLM to summarize the write result)

## Recommended Fix

Reset loop state when entering `_execute_pending_writes()`:

```python
# Reset loop detection state for the continuation loop
tool_iterations = 0
tool_call_history = []  # ← reset here
loop_detected = False
```

This ensures the continuation loop starts with a clean slate, same as the main loop expects.
