# Issue 30: Cross-Iteration Tool Loop Not Detected — Only Current Batch Is Checked

**Severity:** 🟡 Moderate
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Engine

---

**STATUS: ✅ FIXED**

Added cross-iteration loop detection in `stream_response()`. After the batch-level check, `tool_call_history` is now inspected for 3-same-name and A-B-A-B patterns across iterations.

---

## Description

`app/chat/engine.py` `stream_response()` tracks tool call names across iterations in `tool_call_history` (line 132, 198-199), but the loop detection logic (lines 168-195) only inspects `current_batch_names` — the tool calls from the current LLM iteration.

If the LLM calls `search_products` in iteration 1, gets results, then calls `search_products` again in iteration 2, and again in iteration 3, the cross-iteration pattern (3 identical calls) is never detected. Each iteration's batch has only 1 tool call, so the batch-level check (`len(current_batch_names) >= 3`) never triggers.

The `tool_call_history` list accumulates correctly but is never consulted for loop patterns.

## Impact

- The LLM can loop across iterations by calling the same tool repeatedly with slightly different args
- Each iteration burns an LLM API call + tool execution time
- Eventually hits `max_tool_iterations` (5) and returns a generic error
- Wastes tokens and delays the user's response

## Recommended Fix

After the batch-level loop check, add a cross-iteration check on `tool_call_history`:

```python
# Cross-iteration loop detection
if not loop_in_batch and len(tool_call_history) >= 3:
    last3 = tool_call_history[-3:]
    if len(set(last3)) == 1:
        loop_in_batch = True
    # A-B-A-B pattern
    if not loop_in_batch and len(tool_call_history) >= 4:
        last4 = tool_call_history[-4:]
        if last4[0] == last4[2] and last4[1] == last4[3]:
            loop_in_batch = True
```

When a cross-iteration loop is detected, skip the duplicate tool calls and force the LLM to summarize with the data it already has (yield an error event with a message like "I've already searched for this — let me summarize what I found").

## Verification

1. Test with a prompt that might cause repeated searches (e.g. ambiguous product name that keeps returning no results)
2. Check server logs — should see at most 2-3 calls to the same tool before the loop is broken
3. The user should get a "I seem to be stuck" message, not a "Maximum tool iterations" error
