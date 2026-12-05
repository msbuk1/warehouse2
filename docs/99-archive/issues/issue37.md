# Issue 37: Pending Write Store Is In-Memory — Breaks With Multiple Workers

**Severity:** 🟢 Low
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Pending Writes

---

**STATUS: ✅ FIXED**

Added docstring note about single-process limitation and migration path to DB/Redis for multi-worker setups.

---

## Description

`app/chat/pending.py` stores pending write tool calls in a module-level dict (`_pending`) protected by a `threading.Lock`. This works for a single-process deployment (which is the current setup with `python server.py`), but breaks silently if the server is ever run with multiple workers (e.g. `gunicorn -w 4`).

When worker 1 stores a pending write for user X, and the confirmation request from user X lands on worker 2, `get_pending_writes()` returns `None` because each worker has its own `_pending` dict. The user gets "No pending write operations to confirm."

## Impact

- Currently not a problem (single-process deployment)
- Will break silently if the server is scaled to multiple workers
- No error message pointing to the root cause — just "No pending operations"
- Write tool confirmations will fail intermittently under multi-worker setups

## Recommended Fix

**Short-term (current):** Document the single-worker requirement. Add a comment in `pending.py`:

```python
# NOTE: This in-memory store only works with a single server process.
# If running with multiple workers (gunicorn -w N), migrate to a
# database table or Redis-backed store.
```

**Long-term (if multi-worker is needed):** Create a `chat_pending_writes` database table:

```python
class ChatPendingWrite(db.Model):
    __tablename__ = 'chat_pending_writes'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    messages = db.Column(db.JSON, nullable=False)
    pending_tool_calls = db.Column(db.JSON, nullable=False)
    full_text = db.Column(db.Text)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    expires_at = db.Column(db.DateTime)
```

This is cross-process safe and also survives server restarts (pending writes persist across deploys). Add a cleanup job to delete expired entries.

## Verification

1. Confirm current deployment is single-process (`python server.py`, not gunicorn with `-w N`)
2. If multi-worker is needed in the future: test by running `gunicorn -w 2` and confirming a write tool confirmation still works
