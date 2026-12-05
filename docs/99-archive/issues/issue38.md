# Issue 38: History Duplication on Assistant Streaming — Double-Counted Content in chatHistory

**Severity:** 🟢 Low
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Frontend

---

**STATUS: ✅ FIXED**

Reset `$lastAssistant`, `_streamBuffer`, `_streamTarget`, `_pendingToolCalls`, `_pendingToolResults` at the start of `sendMessage()`. Prevents assistant content from being appended to the wrong `chatHistory` entry.

---

## Description

`app/static/js/chat.js` `finishStreaming()` (lines 282-306) manages `chatHistory` updates after an assistant response completes. There's an edge case where assistant content can be double-counted in the history sent to the backend.

The flow:
1. `appendMessage('assistant', summary)` is called from `handleConfirmation()` (line 214) — this pushes `{role: 'assistant', content: summary}` to `chatHistory`
2. If the user confirms and a new stream starts, `appendOrExtendAssistant()` accumulates text in `_streamBuffer`
3. `finishStreaming()` checks if the last `chatHistory` entry is `assistant` (line 291) — it is (from step 1)
4. It appends `_streamBuffer` to that entry: `chatHistory[last].content += _streamBuffer` (line 292)
5. The confirmation summary now has the new response appended to it

This is intentional for multi-part responses (text → tool → more text), but when a `confirmation_required` event is followed by a new user-confirmed stream, the confirmation message and the post-confirmation response get merged into one `chatHistory` entry.

## Impact

- Minor context pollution — the LLM sees a single long assistant message instead of two distinct ones
- Can cause the context window to use more tokens than necessary
- Low severity because the merged content is still semantically correct

## Recommended Fix

Reset `$lastAssistant` at the start of each new user-initiated stream, so `finishStreaming` creates a new `chatHistory` entry instead of appending to the previous one:

```javascript
function sendMessage() {
    // ... existing validation ...
    
    // Reset streaming state for new message
    $lastAssistant = null;
    _streamBuffer = '';
    _streamTarget = null;
    
    // ... rest of sendMessage ...
}
```

This ensures each user-initiated message gets its own `chatHistory` entry for the assistant response, while still allowing the engine to append text across tool calls within the same turn.

## Verification

1. Trigger a write tool confirmation (e.g. "Create a PO for 50 USB cables")
2. Confirm with "yes"
3. Check `sessionStorage.chatHistory` in browser DevTools
4. The confirmation summary and post-confirmation response should be separate entries
