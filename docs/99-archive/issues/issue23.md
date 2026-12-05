# Issue 23: Loop Detection After `break` Discards All Pending Tool Calls — Including Valid Ones

**Severity:** 🟡 Moderate
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Engine

---

**STATUS: ✅ FIXED**

Rewrote loop detection in `app/chat/engine.py` to check only the current batch of tool calls (not cumulative history). When a loop is detected, the code now deduplicates — keeping only the first occurrence of each tool — instead of breaking and discarding all pending calls. Valid multi-tool calls are preserved.

---

## Description

`app/chat/engine.py` lines 166-186 check for tool call loops after the LLM returns a batch of tool calls. The `tool_call_history` list accumulates tool names across iterations. When a loop is detected, the code `break`s out of the while loop entirely.

**Problem:** The `break` exits the tool execution loop but `pending_tool_calls` may contain BOTH looped calls (e.g., 3x `search_products`) AND legitimate calls. With a single-tool response (common), there's no issue. But with multi-tool responses (e.g., `search_products` + `get_stock_levels` + `search_products`), detecting the loop at position 3 causes ALL pending tool calls to be dropped — including the valid `get_stock_levels` call.

This means the LLM sees no tool results for the valid calls and must retry or hallucinate the data.

Additionally, the loop detection has a subtle bug: `tool_call_history` is accumulated across ALL iterations of the outer while loop, but the check `if len(tool_call_history) >= 3` runs after adding the CURRENT batch. So on the first iteration with 3+ tool calls (e.g., LLM calls `search_products` 3 times in one response), it falsely detects a loop even though the LLM intentionally requested 3 different searches.

## Impact

- Valid multi-tool calls are silently dropped when a coincidental repeat exists
- False positive loop detection when LLM legitimately calls the same tool 3+ times
- User receives incomplete or missing information

## Recommended Fix

a) Only detect loops in the **current batch** of tool calls (not across iterations):

```python
current_batch_names = [tc['tool_name'] for tc in pending_tool_calls]
if len(current_batch_names) >= 3:
    last3 = current_batch_names[-3:]
    if len(set(last3)) == 1:
        loop_in_batch = True
```

b) When loop detected, deduplicate instead of breaking:

```python
if loop_in_batch:
    seen = set()
    deduped = []
    for tc in pending_tool_calls:
        if tc['tool_name'] not in seen:
            seen.add(tc['tool_name'])
            deduped.append(tc)
    pending_tool_calls = deduped
```
