# Issue 22: `get_config()` Returns `None` — Causes `TypeError` in Provider for `max_tokens` and `temperature`

**Severity:** 🟡 Moderate
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Configuration

---

**STATUS: ✅ FIXED**

Replaced `or` fallbacks with explicit `int()`/`float()` casts using `is not None` checks in `app/chat/provider.py` lines 39-48. Config values from DB (which are strings) are now properly cast, and falsy-zero values like `temperature: 0.0` are preserved instead of being replaced by the default.

---

## Description

`app/chat/provider.py` lines 36-41 read config values and apply `or` fallbacks:

```python
max_tokens = get_config('chatbot.max_tokens') or 2000
temperature = get_config('chatbot.temperature') or 0.1
```

`app/models.py:get_config()` returns `None` when a key is missing. `None or 2000` works fine — the fallback kicks in. **However**, the results are passed to `LLMProvider.__init__` which stores them as-is. If `max_tokens` is `None` from the `or` chain (it won't be, but the constructor has no validation), `body['max_tokens']` sends `null` to the API.

The real issue: if a user explicitly sets `chatbot.temperature` to `0.0` in the database, `get_config()` returns `'0.0'` (a string from SystemConfig). `float('0.0') or 0.1` → `0.0 or 0.1` → `0.1` because `0.0` is falsy. **A user-configured temperature of 0.0 (a valid and common setting for deterministic output) gets replaced with the default 0.1.**

Similarly, `get_config('chatbot.max_tokens')` returns a string `'2000'` from DB, but the code passes it directly to `LLMProvider` then to `body['max_tokens']` — some LLM APIs reject string values for integer fields.

## Impact

- Users cannot set temperature to 0.0 (deterministic responses)
- Config values from DB are strings but not cast to `int`/`float` before use with `or` fallbacks
- Could cause API errors from providers that strictly type-check `max_tokens`

## Recommended Fix

Cast values explicitly in `from_config()`:

```python
max_tokens = get_config('chatbot.max_tokens')
try:
    max_tokens = int(max_tokens) if max_tokens is not None else 2000
except (ValueError, TypeError):
    max_tokens = 2000

temperature = get_config('chatbot.temperature')
try:
    temperature = float(temperature) if temperature is not None else 0.1
except (ValueError, TypeError):
    temperature = 0.1
```

The key distinction: use `is not None` check instead of `or` for numeric values where `0` / `0.0` are valid inputs.
