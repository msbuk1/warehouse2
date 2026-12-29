"""Allowlist serializer for assistant operational records (feature 48).

Every structured log record, audit payload and stats snapshot built by the
assistant domain passes through :func:`allowlisted`, which drops every key
that is not explicitly permitted. Prompts, answers, assistant context,
tool arguments and results, SQL and parameters, provider request or
response bodies, raw headers, API keys, endpoint URLs and raw exception
text are excluded by construction: they are simply not on the list.
"""

from __future__ import annotations

from collections.abc import Mapping

# The structured-log allowlist from the metrics-and-accounting contract.
# One event uses only the fields relevant to it; unknown keys are dropped.
ALLOWED_LOG_FIELDS: frozenset[str] = frozenset(
    {
        # Common metadata
        "event",
        "timestamp",
        "request_id",
        "actor_id",
        "turn_id",
        "conversation_id",
        "message_id",
        # Provider and call attributes
        "gen_ai.operation.name",
        "gen_ai.provider.name",
        "gen_ai.request.model",
        "gen_ai.response.model",
        "assistant.call_kind",
        "assistant.outcome",
        "assistant.provider.status",
        # Bounded metadata
        "attempt",
        "error_code",
        "retryable",
        # Numeric measurements
        "duration_ms",
        "ttft_ms",
        "tokens_per_sec",
        "llm_calls",
        "tool_duration_ms",
        # Usage
        "gen_ai.usage.input_tokens",
        "gen_ai.usage.output_tokens",
        "prompt_tokens",
        "completion_tokens",
        "usage_estimated",
        "assistant.usage.source",
        # Tools and recovery
        "assistant.tool.name",
        "assistant.recovery.kind",
    }
)


def allowlisted(fields: Mapping[str, object]) -> dict[str, object]:
    """Return only the permitted keys of ``fields``.

    Unknown keys are dropped silently rather than logged: an allowlist
    serializer must never pass an unlisted field through.
    """

    return {key: value for key, value in fields.items() if key in ALLOWED_LOG_FIELDS}


__all__ = ["ALLOWED_LOG_FIELDS", "allowlisted"]
