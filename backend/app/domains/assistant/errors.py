"""Typed assistant outcome codes and provider failures (feature 48).

The codes follow the failure taxonomy in ``assistant-redesign-spec.md``
section 9.3 verbatim. Seven sibling codes cover outcomes the feature-48
maintainer decisions make explicit but the taxonomy table predates:

- ``PROVIDER_REQUEST``: the provider rejected our request (source design
  section 4.2 ``ProviderRequestError``: 400/422 and other non-retryable
  request statuses).
- ``PROVIDER_REFUSED`` / ``PROVIDER_CONTENT_FILTER``: decision 9 refusal
  and content-filter finishes.
- ``SCHEMA_DISCARDED``: decision 9's explicit schema-discard outcome.
- ``MALFORMED_RESPONSE``: the stream could not be parsed at all.
- ``TOOL_CALL_MISSING``: Test connection's probe tool was not called.

Failures carry only normalised metadata (error code and the metrics
vocabulary provider status). Raw provider bodies, headers and exception
text never enter these objects (AST-03); ``received_output`` is partial
answer content kept solely for usage estimation and must never be logged.
"""

from __future__ import annotations

from enum import StrEnum


class AssistantErrorCode(StrEnum):
    """Normalised assistant outcome codes (section 9.3 plus siblings)."""

    NOT_CONFIGURED = "NOT_CONFIGURED"
    PROVIDER_UNREACHABLE = "PROVIDER_UNREACHABLE"
    PROVIDER_AUTH = "PROVIDER_AUTH"
    PROVIDER_MODEL_NOT_FOUND = "PROVIDER_MODEL_NOT_FOUND"
    PROVIDER_REQUEST = "PROVIDER_REQUEST"
    PROVIDER_RATE_LIMITED = "PROVIDER_RATE_LIMITED"
    PROVIDER_STREAM_DROPPED = "PROVIDER_STREAM_DROPPED"
    PROVIDER_REFUSED = "PROVIDER_REFUSED"
    PROVIDER_CONTENT_FILTER = "PROVIDER_CONTENT_FILTER"
    MALFORMED_RESPONSE = "MALFORMED_RESPONSE"
    SCHEMA_DISCARDED = "SCHEMA_DISCARDED"
    TOOL_CALL_MISSING = "TOOL_CALL_MISSING"
    OUTPUT_TRUNCATED = "OUTPUT_TRUNCATED"
    BLANK_ANSWER = "BLANK_ANSWER"
    INVALID_ARGUMENTS = "INVALID_ARGUMENTS"
    UNKNOWN_TOOL = "UNKNOWN_TOOL"
    TOOL_ERROR = "TOOL_ERROR"
    TURN_TIMEOUT = "TURN_TIMEOUT"
    RATE_LIMITED = "RATE_LIMITED"
    BUDGET_EXHAUSTED = "BUDGET_EXHAUSTED"


# Plain-language user-facing messages (section 9.3 wording where given).
# Every message is written by us; none embeds provider text.
ERROR_MESSAGES: dict[AssistantErrorCode, str] = {
    AssistantErrorCode.NOT_CONFIGURED: (
        "The assistant isn't set up yet. An admin can configure it in Settings."
    ),
    AssistantErrorCode.PROVIDER_UNREACHABLE: (
        "Can't reach the model service. Check it's running and that the "
        "connection details are right."
    ),
    AssistantErrorCode.PROVIDER_AUTH: "The model service rejected the API key.",
    AssistantErrorCode.PROVIDER_MODEL_NOT_FOUND: (
        "That model isn't available on the configured service."
    ),
    AssistantErrorCode.PROVIDER_REQUEST: "The model service rejected the request.",
    AssistantErrorCode.PROVIDER_RATE_LIMITED: "The model service is busy; try again in a moment.",
    AssistantErrorCode.PROVIDER_STREAM_DROPPED: (
        "The reply was cut off. What arrived is shown above."
    ),
    AssistantErrorCode.PROVIDER_REFUSED: "The model declined to answer that.",
    AssistantErrorCode.PROVIDER_CONTENT_FILTER: "The model service filtered that response.",
    AssistantErrorCode.MALFORMED_RESPONSE: (
        "The model service returned a response that could not be read."
    ),
    AssistantErrorCode.SCHEMA_DISCARDED: "The model returned tool calls that could not be used.",
    AssistantErrorCode.TOOL_CALL_MISSING: "The model did not use the tool as asked.",
    AssistantErrorCode.OUTPUT_TRUNCATED: (
        "The reply hit the length limit mid-answer; ask for a smaller answer."
    ),
    AssistantErrorCode.BLANK_ANSWER: "The model returned an empty reply.",
    AssistantErrorCode.INVALID_ARGUMENTS: "The tool arguments could not be read.",
    AssistantErrorCode.UNKNOWN_TOOL: "The model asked for a tool that does not exist.",
    AssistantErrorCode.TOOL_ERROR: "That lookup failed; I can try another way.",
    AssistantErrorCode.TURN_TIMEOUT: "That took too long and was stopped.",
    AssistantErrorCode.RATE_LIMITED: "Too many requests just now.",
    AssistantErrorCode.BUDGET_EXHAUSTED: "Daily AI budget reached.",
}


class ProviderCallError(Exception):
    """A typed provider failure carrying only normalised metadata.

    ``provider_status`` uses the ``assistant.provider.status`` metrics
    vocabulary (``ok``, ``http_<status>``, ``timeout``, ``connection_error``,
    ``refusal``, ``content_filter``, ``malformed_response``, ``cancelled``).
    ``retryable`` marks transient failures eligible for the pre-output retry
    policy (decision 10); it does not mean the caller must retry.
    """

    error_code: AssistantErrorCode
    provider_status: str
    retryable: bool
    retry_after_seconds: float | None
    usage: tuple[int, int] | None
    received_output: str

    def __init__(
        self,
        error_code: AssistantErrorCode,
        *,
        provider_status: str,
        message: str | None = None,
        retryable: bool = False,
        retry_after_seconds: float | None = None,
        usage: tuple[int, int] | None = None,
        received_output: str = "",
    ) -> None:
        self.error_code = error_code
        self.provider_status = provider_status
        self.message = message if message is not None else ERROR_MESSAGES[error_code]
        self.retryable = retryable
        self.retry_after_seconds = retry_after_seconds
        self.usage = usage
        self.received_output = received_output
        super().__init__(self.message)


__all__ = [
    "ERROR_MESSAGES",
    "AssistantErrorCode",
    "ProviderCallError",
]
