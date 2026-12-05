# Issue 33: Conversation History Drops Tool Context — LLM Loses Prior Tool Calls and Results

**Severity:** 🔴 High
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Engine

---

**STATUS: ✅ FIXED**

Backend: `_build_messages()` now includes `tool`-role messages and preserves `tool_calls` metadata from history. `tool_call_id` added to all SSE events. Frontend: `_pendingToolCalls`/`_pendingToolResults` arrays track tool data during streaming. `finishStreaming()` stores assistant messages with `tool_calls` and tool results in `chatHistory`. History window increased to 30.

---

## Description

`app/chat/engine.py` `_build_messages()` (lines 84-92) filters history messages to only `user` and `assistant` roles. Tool-role messages (`role: 'tool'`) and assistant messages with `tool_calls` fields are stripped from the history sent to the LLM.

When the user asks a follow-up question (e.g. "What about the HDMI adapters?" after a product search), the LLM has no record of what tools were called or what results were returned in the previous turn. It must re-call the same tools to reconstruct context, wasting tokens and API calls.

This also affects the assistant's `tool_calls` field — without it, the LLM doesn't know it previously invoked tools and may try different (incorrect) approaches.

## Impact

- Follow-up questions require the LLM to re-call tools it already used
- Wastes LLM tokens and adds latency to multi-turn conversations
- The LLM may take different approaches each time, leading to inconsistent responses
- Tool call loop detection (`tool_call_history`) is per-request, so re-calling the same tool isn't caught

## Recommended Fix

Store a condensed version of tool interactions in history instead of dropping them entirely:

**Option A — Store tool summaries (recommended):**

When adding assistant+tool messages to history, compress tool results to summaries before storing in `chatHistory`:

```python
# In _build_messages, for history entries that had tool calls:
# Include the assistant's tool_calls and abbreviated tool results
for msg in history[-20:]:
    if msg.get('role') == 'assistant':
        messages.append({
            'role': 'assistant',
            'content': msg.get('content', ''),
            # Include tool_calls if present
            **({'tool_calls': msg['tool_calls']} if msg.get('tool_calls') else {}),
        })
    elif msg.get('role') == 'tool':
        # Include tool results but truncate to save context
        messages.append({
            'role': 'tool',
            'tool_call_id': msg['tool_call_id'],
            'content': msg.get('content', '')[:500],  # Truncate large results
        })
    elif msg.get('role') == 'user':
        messages.append({'role': 'user', 'content': msg['content']})
```

**Option B — Store tool summaries in the frontend:**

After a tool completes, store a compressed summary in `chatHistory` alongside the assistant message:

```javascript
// In handleEvent for tool_result:
chatHistory.push({
    role: 'tool',
    tool_call_id: event.tool_call_id,
    name: event.name,
    content: event.summary  // Already truncated to 200 chars
});
```

This requires the backend to pass `tool_call_id` in the `tool_result` SSE event.

## Verification

1. Ask "What products do we have?" → LLM calls search_products
2. Follow up with "Show me more details about the first one" → LLM should NOT re-call search_products
3. Check the SSE events — the second request should include tool context from the first
