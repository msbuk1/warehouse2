# Issue 31: No Fetch Timeout on Frontend — UI Stuck Indefinitely on LLM Hang

**Severity:** 🟡 Moderate
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Frontend

---

**STATUS: ✅ FIXED**

Added `AbortController` with 90-second activity-based timeout to `fetch()` in `chat.js`. Timeout resets on each SSE chunk received. `AbortError` shows a specific timeout message. Timer cleared on completion and error.

---

## Description

`app/static/js/chat.js` line 122 calls `fetch('/api/chat', ...)` without an `AbortController` or timeout. If the LLM provider hangs mid-stream (network partition, provider outage, stalled SSE connection), the frontend stays in "streaming" state indefinitely — the spinner shows, the send button is disabled, and the user cannot interact.

The backend has a 60-second `httpx` timeout per request (provider.py line 101), but this only covers the initial HTTP connection. Once the SSE stream is established, data can trickle in slowly without triggering the timeout. A stalled stream where the connection is open but no data arrives will never time out on either side.

## Impact

- Chat UI becomes unusable until the user refreshes the page
- No feedback to the user about what went wrong
- Send button stays disabled — user cannot retry

## Recommended Fix

Add an `AbortController` with a 90-second timeout to the `fetch()` call:

```javascript
var controller = new AbortController();
var timeoutId = setTimeout(function() { controller.abort(); }, 90000);

fetch('/api/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  credentials: 'same-origin',
  signal: controller.signal,
  body: JSON.stringify(payload)
}).then(function(response) {
  clearTimeout(timeoutId);
  // ... existing SSE handling ...
}).catch(function(err) {
  clearTimeout(timeoutId);
  $typing.remove();
  if (err.name === 'AbortError') {
    appendMessage('error', 'Request timed out. The AI may be slow to respond — please try again.');
  } else {
    appendMessage('error', 'Connection error: ' + err.message);
  }
  finishStreaming(null);
});
```

Also reset the timeout on each chunk received (activity-based timeout) to avoid aborting a slow but active stream:

```javascript
// Inside the read() loop, after processing chunks:
clearTimeout(timeoutId);
timeoutId = setTimeout(function() { controller.abort(); }, 90000);
```

## Verification

1. Configure the chatbot to point at a non-existent LLM endpoint (e.g. `http://localhost:9999`)
2. Send a message — after 90 seconds, should see a timeout error message
3. The send button should re-enable automatically
4. Test with a valid endpoint — normal messages should not timeout
