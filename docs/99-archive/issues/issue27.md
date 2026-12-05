# Issue 27: Pending Writes Have No TTL — Stale Confirmations Can Execute Hours Later

**Severity:** 🟡 Moderate
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Pending Writes

---

**STATUS: ✅ FIXED**

Added 30-minute TTL to `app/chat/pending.py`. Each pending write entry now stores a `created_at` timestamp. On retrieval, entries older than 30 minutes are automatically expired and deleted. Users must re-request the operation after expiry.

---

## Description

`app/chat/pending.py` stores pending write tool calls in a thread-safe dict keyed by `user_id`. There is no timestamp or TTL on stored entries. If a user triggers a write tool (e.g., "create a PO for 100 USB cables"), the engine stores the pending writes and waits for confirmation. If the user navigates away, closes the browser, and returns hours later, clicking "yes" will still execute the stale pending write.

## Impact

- A user could accidentally create duplicate POs days after the original request
- Session context (warehouse state, product availability) may have changed between request and confirmation
- No defense against accidental confirmation of stale operations

## Recommended Fix

Add a timestamp to the pending writes storage and check it on retrieval:

```python
import time

_TTL_SECONDS = 1800  # 30 minutes

def store_pending_writes(user_id, messages, pending_tool_calls, full_text):
    with _lock:
        _pending[user_id] = {
            'messages': messages,
            'pending_tool_calls': pending_tool_calls,
            'full_text': full_text,
            'created_at': time.time(),
        }

def get_pending_writes(user_id):
    with _lock:
        entry = _pending.get(user_id)
        if entry is None:
            return None
        if time.time() - entry['created_at'] > _TTL_SECONDS:
            del _pending[user_id]
            return None
        return entry
```
