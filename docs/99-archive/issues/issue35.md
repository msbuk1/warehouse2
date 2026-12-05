# Issue 35: No Rate Limiting on Chat Endpoint — LLM API Credit Burn Risk

**Severity:** 🟢 Low
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Routes

---

**STATUS: ✅ FIXED**

Added in-memory per-user rate limiter in `chat_routes.py`. 15 requests per 60-second window. Returns HTTP 429 with message on limit exceeded.

---

## Description

`app/routes/chat_routes.py` `/api/chat` endpoint has no per-user rate limiting. Each request triggers an LLM API call with streaming, consuming tokens from the configured provider (OpenRouter, etc.). A misconfigured frontend, a loop in client-side JavaScript, or a user sending rapid-fire messages could burn through API credits without bound.

The retry logic in `provider.py` (3 retries with backoff) makes this worse — a single user message that triggers retries multiplies the token cost.

## Impact

- Unbounded API credit consumption
- No defense against accidental or intentional abuse
- A single user can monopolize the LLM provider's rate limit, affecting all users

## Recommended Fix

Add a simple in-memory rate limiter at the route level. No external dependencies needed:

```python
import time
from collections import defaultdict
from functools import wraps

_chat_rate_limit = defaultdict(list)  # {user_id: [timestamps]}
_MAX_REQUESTS = 15     # max requests per window
_WINDOW_SECONDS = 60   # window duration

def chat_rate_limit(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        now = time.time()
        user_id = current_user.id
        # Clean old entries
        _chat_rate_limit[user_id] = [
            t for t in _chat_rate_limit[user_id] if now - t < _WINDOW_SECONDS
        ]
        if len(_chat_rate_limit[user_id]) >= _MAX_REQUESTS:
            return jsonify({'error': 'Too many requests. Please wait a moment.'}), 429
        _chat_rate_limit[user_id].append(now)
        return f(*args, **kwargs)
    return decorated

@bp.route('', methods=['POST'])
@login_required
@permission_required('chatbot:use')
@chat_rate_limit
def chat():
    ...
```

For production with multiple workers, use Redis-backed rate limiting (Flask-Limiter) or move the counter to the database.

## Verification

1. Send 15 messages rapidly (within 60 seconds)
2. The 16th message should return HTTP 429 with "Too many requests"
3. After 60 seconds, messages should work again
