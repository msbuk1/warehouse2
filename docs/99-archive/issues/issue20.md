# Issue 20: Chatbot Missing `credentials: 'same-origin'` in fetch() — Silent Auth Failure

**Severity:** 🔴 Critical
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Frontend

---

**STATUS: ✅ FIXED**

Added `credentials: 'same-origin'` to the `fetch()` call in `app/static/js/chat.js` line 125. Without this, the browser does not send session cookies, causing Flask-Login to return a 302 redirect to `/login` instead of SSE events.

---

## Description

`app/static/js/chat.js` line 122 calls `fetch('/api/chat', ...)` without setting `credentials: 'same-origin'`. Without this option, the browser does **not** send session cookies with the request. Flask-Login sees an unauthenticated request and returns a 302 redirect to `/login` instead of SSE events.

The chat appears to do nothing — the user sends a message, the typing indicator appears, but the stream ends immediately with a connection error (or silently, depending on browser behavior).

## Root Cause

Per the MDN spec, `fetch()` defaults to `credentials: 'same-origin'` only for same-origin requests — but this is browser-dependent and not reliable. The pattern doc (`warehouse-flask-development/references/chatbot-integration-pattern.md`) explicitly flags this as a critical requirement.

## Recommended Fix

Add `credentials: 'same-origin'` to the fetch options in `chat.js`:

```javascript
fetch('/api/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  credentials: 'same-origin',   // ← send session cookies
  body: JSON.stringify(payload)
})
```

## Verification

1. Open the chat panel (click the robot icon in the navbar)
2. Send a message
3. If working: you'll see tool status indicators and a streaming response
4. If broken: browser Network tab shows `/api/chat` returning 302 → `/login` instead of 200 with `text/event-stream`
