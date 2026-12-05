# Issue 25: Provider Has No Retry Logic for Transient LLM API Failures (429/503)

**Severity:** 🟢 Low
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Provider

---

**STATUS: ✅ FIXED**

Added retry logic with exponential backoff in `app/chat/provider.py` `stream_chat()`. Retries up to 3 times for transient status codes (429, 500, 502, 503) and network errors (timeout, connect failure). Respects `Retry-After` header when present. Does not retry `LLMProviderError` (our own errors).

---

## Description

`app/chat/provider.py` `stream_chat()` makes a single HTTP request to the LLM API. If the API returns a 429 (rate limited) or 503 (temporarily unavailable), the code reads the error body and raises `LLMProviderError`, killing the entire stream. No retry with backoff is attempted.

Users see "LLM API error 429: ..." and must manually retry their message.

## Impact

- Temporary API blips (common with cloud LLM providers) surface as fatal errors to the user
- No resilience to rate limiting — a burst of chat requests can cause cascading failures
- User experience: chat appears broken until they manually retry

## Recommended Fix

Add simple retry with exponential backoff for transient status codes (429, 500, 502, 503):

```python
RETRYABLE_STATUS_CODES = {429, 500, 502, 503}
max_retries = 3

for attempt in range(max_retries):
    try:
        with httpx.stream('POST', self.api_url, ...) as response:
            if response.status_code in RETRYABLE_STATUS_CODES and attempt < max_retries - 1:
                retry_after = 2 ** attempt
                try:
                    retry_after = float(response.headers.get('Retry-After', retry_after))
                except (ValueError, TypeError):
                    pass
                time.sleep(min(retry_after, 10))
                continue
            ...
            yield {'type': 'done'}
            return  # Success — exit retry loop
    except httpx.TimeoutException as e:
        last_error = e
        if attempt < max_retries - 1:
            time.sleep(2 ** attempt)
            continue
        raise LLMProviderError('LLM API request timed out')
    except httpx.ConnectError as e:
        ...
    except LLMProviderError:
        raise  # Don't retry our own errors
```
