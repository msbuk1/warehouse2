# Issue 32: Tool Errors Sent to LLM as Results but Not Surfaced to User

**Severity:** 🟢 Low
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Engine

---

**STATUS: ✅ FIXED**

Backend: tool exceptions now yield `tool_error` event type (was `tool_result`). Frontend: new `tool_error` case in event handler, new `updateToolStatusError()` function with red exclamation icon and error text.

---

## Description

`app/chat/engine.py` `_execute_tool_calls()` (lines 315-332) catches tool exceptions and sends the error as a JSON tool result to the LLM. The SSE event sent to the frontend is `tool_result` with a summary like `"Error: <message>"`. The frontend renders this as a green checkmark with "done" text (chat.js `updateToolStatus()`), which is misleading.

The LLM receives the error and may:
- Correctly tell the user about the error (good case)
- Hallucinate a response based on the error (bad case)
- Ignore the error and proceed as if the tool succeeded (worst case)

The user has no clear indication that a tool failed — the tool status shows "done" with a green check.

## Impact

- Tool failures are invisible or misleading in the UI
- The LLM's error handling is model-dependent — smaller models may not handle errors gracefully
- Users may think an operation succeeded when it actually failed

## Recommended Fix

Two changes:

**1. Engine: yield a distinct `tool_error` event type for tool failures:**

```python
except Exception as e:
    tool_result = json.dumps({'error': str(e)})
    yield json.dumps({
        'type': 'tool_error',       # ← new event type
        'name': tool_name,
        'error': str(e),
    })
```

**2. Frontend: handle `tool_error` with a red status indicator:**

```javascript
case 'tool_error':
    $typing.remove();
    appendToolStatus(event.name, 'Error: ' + event.error, true);
    break;
```

Add a third parameter to `appendToolStatus` for error state:

```javascript
function appendToolStatus(toolName, status, isError) {
    var iconClass = isError ? 'fa-exclamation-triangle text-danger' : 'fa-cog fa-spin text-warning';
    // ... render with red icon and error text
}
```

Keep sending the error as a tool result to the LLM so it can still explain the failure to the user in natural language.

## Verification

1. Temporarily break a tool function (e.g. raise an exception in `search_products`)
2. Send a message that triggers that tool
3. Should see a red error indicator for the tool, not a green checkmark
4. The LLM's response should acknowledge the error
