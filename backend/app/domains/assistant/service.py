"""Assistant use cases: capabilities, provider settings and Test connection.

Slice-1 routes (feature 48) call these use cases and never touch tables
directly (one aggregate, one write path). Every method resolves the validated
configuration through ``Settings.assistant_config()`` FIRST, so a disabled or
invalid configuration raises the house ``AssistantConfigError`` — the 503
``NOT_CONFIGURED`` envelope — before any provider call or database write
(AST-01). Provider configuration stays environment-only and the key leaves
this module only as ``AssistantConfig.masked_api_key()`` (AST-02).

Test connection (``provider-setup.md`` "Check the setup") proves four checks:
reachability, authentication, tool calling and the forced-summary path. Every
outbound call goes through ``OpenAICompatibleClient.call`` with one
``TurnDeadline`` per call, so each attempt reserves rate and token capacity
before the request and reconciles afterwards (AST-11), with
``call_kind="test_connection"`` for the probe and ``call_kind="summary"`` for
the summary (client retries reserve as ``"retry"``).

Check outcome mapping and resolved ambiguities (the required distinction is
the four checks, not one code per micro-cause):

* Probe transport/status failures (``ProviderCallError``):
  ``PROVIDER_UNREACHABLE``/``TURN_TIMEOUT`` — reachability fails;
  authentication, tool calling and forced summary are ``skipped`` (shared
  fate). ``PROVIDER_AUTH`` — reachability passes, authentication fails, tool
  calling and forced summary are ``skipped``. Every other typed code
  (``PROVIDER_MODEL_NOT_FOUND``, ``PROVIDER_REQUEST``,
  ``PROVIDER_RATE_LIMITED``, ``MALFORMED_RESPONSE``,
  ``PROVIDER_STREAM_DROPPED``) — the request reached the endpoint and was not
  rejected for its key, so reachability and authentication pass, tool calling
  fails with that code, and the forced summary still runs.
* Probe content failures (``auto``/``unsupported`` tool calling):
  ``PROVIDER_REFUSED`` (refusal finish), ``PROVIDER_CONTENT_FILTER``,
  ``OUTPUT_TRUNCATED`` (length finish), ``BLANK_ANSWER`` (blank text and no
  calls), ``TOOL_CALL_MISSING`` (text answer but no probe call),
  ``INVALID_ARGUMENTS`` (probe call whose strict argument validation failed),
  ``UNKNOWN_TOOL`` (only other tool names were called). Success requires at
  least one probe call that validates strictly and dispatches ``executed``
  (a ``duplicate`` result is covered by its executed original).
* ``tool_choice: none`` semantics: the probe request carries ``tools`` plus
  ``tool_choice: "none"`` and a trivial question; success means non-blank
  text and zero tool calls. Unexpected tool calls fail with ``error_code=None``
  and an explanatory detail: no existing ``AssistantErrorCode`` names that
  outcome honestly and this package adds no codes.
* The forced-summary check is always ``RequestMode.PLAIN``: the provider
  client omits both ``tools`` and ``tool_choice`` and prepends the no-tools
  instruction — never ``tool_choice: none``. Success is non-blank text.
* Failed and skipped checks both appear in ``TestConnectionResult.failures``;
  skipped ones carry ``error_code=None`` and a "not checked because ..." detail.

Redaction (AST-02/AST-03/AST-08): every detail and metadata field is written
by us. API keys, provider bodies, raw headers, prompts and provider text never
enter the result, the structured log record or the audit event. The audit
metadata passes through ``redaction.allowlisted`` and additionally keeps only
the enumerated, structurally content-free fields (check booleans and
capability labels) that the shared log allowlist has no keys for.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

import httpx2
from pydantic import BaseModel
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.core.config import AssistantConfig, Settings
from app.domains.assistant.errors import (
    ERROR_MESSAGES,
    AssistantErrorCode,
    ProviderCallError,
)
from app.domains.assistant.provider import (
    AttemptResult,
    ChatRequestSpec,
    FinishKind,
    OpenAICompatibleClient,
    RequestMode,
    TurnDeadline,
    is_blank_answer,
)
from app.domains.assistant.redaction import allowlisted
from app.domains.assistant.tools import (
    PROBE_TOOL_NAME,
    ToolCallInput,
    ToolDispatcher,
    probe_tool_definition,
)
from app.domains.assistant.usage import AsyncUsageGate
from app.domains.identity.context import ActorContext
from app.domains.platform.audit import AuditService

logger = logging.getLogger(__name__)

__all__ = [
    "AssistantService",
    "Capabilities",
    "ProviderSettings",
    "TestConnectionFailure",
    "TestConnectionResult",
]

CheckName = Literal["reachability", "authentication", "tool_calling", "forced_summary"]
CheckStatus = Literal["ok", "failed", "skipped"]

_PROBE_CALL_INSTRUCTION = (
    "Confirm tool calling works by calling the "
    f"{PROBE_TOOL_NAME} tool exactly once. Do not reply in text."
)
_PROBE_PLAIN_QUESTION = "In one short sentence, confirm the service is working."
_SUMMARY_QUESTION = _PROBE_PLAIN_QUESTION

_SKIP_UNREACHABLE = "Not checked because the model service could not be reached."
_SKIP_AUTH = "Not checked because the model service rejected the API key."

# Structurally content-free audit fields the shared log allowlist has no keys
# for. Everything else must survive ``redaction.allowlisted`` to be recorded.
_AUDIT_CHECK_FIELDS: frozenset[str] = frozenset(
    {"reachable", "auth_ok", "tool_calling", "forced_summary", "cloud_model", "tool_choice"}
)


class Capabilities(BaseModel):
    """What the assistant offers right now (always configured here: a
    disabled or invalid setup answers ``NOT_CONFIGURED`` instead)."""

    configured: bool
    cloud_model: bool
    model: str
    tool_choice: str


class ProviderSettings(BaseModel):
    """The active environment provider settings with a masked key (AST-02).

    ``source`` is ``"env"`` in v1 (no database override), ``api_key_masked``
    is ``AssistantConfig.masked_api_key()`` and never the key, and
    ``endpoint_label`` is the ``provider-setup.md`` Settings wording.
    """

    source: Literal["env"]
    model: str
    base_url: str
    api_key_set: bool
    api_key_masked: str
    cloud_model: bool
    endpoint_label: Literal["Local/private endpoint", "Cloud endpoint"]
    tool_choice: str
    max_tool_iterations: int
    request_timeout_seconds: int
    rate_limit_per_minute: int
    daily_token_budget: int
    company_daily_token_budget: int
    conversation_retention_days: int


class TestConnectionFailure(BaseModel):
    """One check that did not pass (failed, or skipped with a reason)."""

    check: Literal["reachability", "authentication", "tool_calling", "forced_summary"]
    error_code: str | None
    detail: str


class TestConnectionResult(BaseModel):
    """The four Test connection checks, written entirely by us (AST-02/AST-03)."""

    reachable: bool
    auth_ok: bool
    tool_calling: bool
    forced_summary: bool
    tool_choice: str
    cloud_model: bool
    detail: str
    failures: list[TestConnectionFailure]


@dataclass(frozen=True)
class _Check:
    """Internal per-check outcome before it is serialised."""

    name: CheckName
    status: CheckStatus
    code: AssistantErrorCode | None
    detail: str


def _failed(name: CheckName, code: AssistantErrorCode) -> _Check:
    return _Check(name, "failed", code, ERROR_MESSAGES[code])


def _audit_metadata(fields: Mapping[str, object]) -> dict[str, object]:
    """Content-gate audit metadata: the allowlist plus enumerated safe fields.

    ``redaction.allowlisted`` drops every unlisted key — the enforcement that
    keeps prompts, provider text and keys out of the audit event. The check
    booleans and capability labels are re-added from the enumerated set above
    because they are structurally content-free and absent from the shared log
    allowlist, and the contract requires them in the metadata.
    """

    kept = allowlisted(fields)
    return {**kept, **{key: fields[key] for key in _AUDIT_CHECK_FIELDS if key in fields}}


class _ActorGate:
    """Per-request gate adapter that keeps user identifiers off the wire.

    ``AsyncUsageGate`` resolves the actor from the outbound payload, but the
    provider request must carry no user identifier (AST-02): this adapter
    hands the inner gate a COPY of the payload with ``actor_id`` added while
    the client sends the untouched payload. Structurally satisfies the
    ``ProviderCallGate`` protocol.
    """

    def __init__(self, inner: AsyncUsageGate, actor_id: uuid.UUID) -> None:
        self._inner = inner
        self._actor_id = actor_id

    async def before_attempt(self, *, call_kind: str, payload: Mapping[str, Any]) -> object:
        return await self._inner.before_attempt(
            call_kind=call_kind, payload={**payload, "actor_id": str(self._actor_id)}
        )

    async def after_attempt(
        self, token: object, *, usage: tuple[int, int] | None, received_output: str
    ) -> None:
        await self._inner.after_attempt(token, usage=usage, received_output=received_output)


class AssistantService:
    """Use cases behind the slice-1 assistant endpoints (AST-01/AST-02/AST-11).

    Built per request from application state, the request session and the
    acting user. ``RateLimitedError`` and ``BudgetExhaustedError`` from the
    usage gate propagate untouched as their 429 envelopes; a denied
    reservation makes no provider call and records no audit event.
    """

    def __init__(
        self,
        *,
        settings: Settings,
        http: httpx2.AsyncClient,
        gate: AsyncUsageGate,
        session: Session,
        actor: ActorContext,
        request_id: str | None = None,
    ) -> None:
        self._settings = settings
        self._http = http
        self._gate = gate
        self._session = session
        self._actor = actor
        self._request_id = request_id

    def capabilities(self) -> Capabilities:
        """Return the honest local/private vs cloud classification (AST-01)."""

        config = self._settings.assistant_config()
        return Capabilities(
            configured=True,
            cloud_model=not config.is_private_endpoint,
            model=config.model,
            tool_choice=config.tool_choice,
        )

    def provider_settings(self) -> ProviderSettings:
        """Return the active env configuration with the masked key (AST-02)."""

        config = self._settings.assistant_config()
        endpoint_label: Literal["Local/private endpoint", "Cloud endpoint"] = (
            "Local/private endpoint" if config.is_private_endpoint else "Cloud endpoint"
        )
        return ProviderSettings(
            source="env",
            model=config.model,
            base_url=config.base_url,
            api_key_set=config.api_key is not None,
            api_key_masked=config.masked_api_key(),
            cloud_model=not config.is_private_endpoint,
            endpoint_label=endpoint_label,
            tool_choice=config.tool_choice,
            max_tool_iterations=config.max_tool_iterations,
            request_timeout_seconds=config.request_timeout_seconds,
            rate_limit_per_minute=config.rate_limit_per_minute,
            daily_token_budget=config.daily_token_budget,
            company_daily_token_budget=config.company_daily_token_budget,
            conversation_retention_days=config.conversation_retention_days,
        )

    async def test_connection(self) -> TestConnectionResult:
        """Run the four checks and record one audit event and log record.

        Provider I/O happens on the event loop through the provider client;
        all database work (usage reservations through the gate, the audit
        write here) runs in the threadpool.
        """

        config = self._settings.assistant_config()
        client = OpenAICompatibleClient(
            self._http, config, _ActorGate(self._gate, self._actor.user_id)
        )
        probe_checks, summary_skip_reason = await self._probe_check(client, config)
        checks = list(probe_checks)
        if summary_skip_reason is None:
            checks.append(await self._summary_check(client, config))
        else:
            checks.append(_Check("forced_summary", "skipped", None, summary_skip_reason))
        result = self._assemble(config, checks)
        await run_in_threadpool(self._record_run, result, checks)
        return result

    # ------------------------------------------------------------------
    # Probe call (reachability + authentication + tool calling)
    # ------------------------------------------------------------------

    async def _probe_check(
        self, client: OpenAICompatibleClient, config: AssistantConfig
    ) -> tuple[list[_Check], str | None]:
        """Run the probe call and map its outcome to the first three checks.

        Returns the three checks plus the forced-summary skip reason (``None``
        means the summary check still runs).
        """

        if config.tool_choice == "none":
            messages: list[dict[str, Any]] = [{"role": "user", "content": _PROBE_PLAIN_QUESTION}]
        else:
            messages = [{"role": "user", "content": _PROBE_CALL_INSTRUCTION}]
        spec = ChatRequestSpec(
            messages=messages,
            tools=[probe_tool_definition().json_schema()],
            mode=RequestMode.TOOLS,
        )
        try:
            result = await client.call(
                spec,
                call_kind="test_connection",
                deadline=TurnDeadline(config.request_timeout_seconds),
            )
        except ProviderCallError as exc:
            return self._probe_failure_checks(exc)
        return (
            [
                _Check("reachability", "ok", None, ""),
                _Check("authentication", "ok", None, ""),
                await self._probe_tool_check(result, config),
            ],
            None,
        )

    @staticmethod
    def _probe_failure_checks(exc: ProviderCallError) -> tuple[list[_Check], str | None]:
        code = exc.error_code
        if code in (AssistantErrorCode.PROVIDER_UNREACHABLE, AssistantErrorCode.TURN_TIMEOUT):
            return (
                [
                    _failed("reachability", code),
                    _Check("authentication", "skipped", None, _SKIP_UNREACHABLE),
                    _Check("tool_calling", "skipped", None, _SKIP_UNREACHABLE),
                ],
                _SKIP_UNREACHABLE,
            )
        if code is AssistantErrorCode.PROVIDER_AUTH:
            return (
                [
                    _Check("reachability", "ok", None, ""),
                    _failed("authentication", code),
                    _Check("tool_calling", "skipped", None, _SKIP_AUTH),
                ],
                _SKIP_AUTH,
            )
        return (
            [
                _Check("reachability", "ok", None, ""),
                _Check("authentication", "ok", None, ""),
                _failed("tool_calling", code),
            ],
            None,
        )

    async def _probe_tool_check(self, result: AttemptResult, config: AssistantConfig) -> _Check:
        """Classify a finished probe attempt (decision 9 failure taxonomy)."""

        if result.finish is FinishKind.REFUSAL:
            return _failed("tool_calling", AssistantErrorCode.PROVIDER_REFUSED)
        if result.finish is FinishKind.CONTENT_FILTER:
            return _failed("tool_calling", AssistantErrorCode.PROVIDER_CONTENT_FILTER)
        if result.finish is FinishKind.LENGTH:
            return _failed("tool_calling", AssistantErrorCode.OUTPUT_TRUNCATED)
        if config.tool_choice == "none":
            return self._probe_plain_check(result)
        return await self._probe_dispatch_check(result)

    @staticmethod
    def _probe_plain_check(result: AttemptResult) -> _Check:
        """The ``tool_choice: none`` path: plain text, zero tool calls."""

        if result.tool_calls:
            return _Check(
                "tool_calling",
                "failed",
                None,
                "The model called tools even though the configuration disables "
                "tool_choice, so the configured plain-answer path was not proven.",
            )
        if not result.text.strip():
            return _failed("tool_calling", AssistantErrorCode.BLANK_ANSWER)
        return _Check("tool_calling", "ok", None, "")

    async def _probe_dispatch_check(self, result: AttemptResult) -> _Check:
        """The ``auto``/``unsupported`` path: a strictly valid probe call."""

        if not result.tool_calls and not result.text.strip():
            return _failed("tool_calling", AssistantErrorCode.BLANK_ANSWER)
        if not result.tool_calls:
            return _failed("tool_calling", AssistantErrorCode.TOOL_CALL_MISSING)
        calls = [
            ToolCallInput(index=call.index, id=call.id, name=call.name, arguments=call.arguments)
            for call in result.tool_calls
        ]
        dispatcher = ToolDispatcher({PROBE_TOOL_NAME: probe_tool_definition()})
        dispatched = await dispatcher.dispatch(calls)
        proven = any(
            row.outcome == "executed"
            and row.error_code is None
            and row.tool_name == PROBE_TOOL_NAME
            for row in dispatched
        )
        if proven:
            return _Check("tool_calling", "ok", None, "")
        for row in dispatched:
            if row.error_code is not None:
                return _failed("tool_calling", row.error_code)
        return _Check(
            "tool_calling",
            "failed",
            None,
            f"The model did not call the {PROBE_TOOL_NAME} tool as asked.",
        )

    # ------------------------------------------------------------------
    # Forced-summary call (the RequestMode.PLAIN path)
    # ------------------------------------------------------------------

    async def _summary_check(
        self, client: OpenAICompatibleClient, config: AssistantConfig
    ) -> _Check:
        spec = ChatRequestSpec(
            messages=[{"role": "user", "content": _SUMMARY_QUESTION}],
            mode=RequestMode.PLAIN,
        )
        try:
            result = await client.call(
                spec,
                call_kind="summary",
                deadline=TurnDeadline(config.request_timeout_seconds),
            )
        except ProviderCallError as exc:
            return _failed("forced_summary", exc.error_code)
        if is_blank_answer(result) or not result.text.strip():
            return _failed("forced_summary", AssistantErrorCode.BLANK_ANSWER)
        return _Check("forced_summary", "ok", None, "")

    # ------------------------------------------------------------------
    # Result assembly, audit and logging
    # ------------------------------------------------------------------

    @staticmethod
    def _assemble(config: AssistantConfig, checks: list[_Check]) -> TestConnectionResult:
        by_name = {check.name: check for check in checks}
        failures = [
            TestConnectionFailure(
                check=check.name,
                error_code=check.code.value if check.code is not None else None,
                detail=check.detail,
            )
            for check in checks
            if check.status != "ok"
        ]
        if not failures:
            detail = (
                "All checks passed: the service is reachable, the API key is accepted, "
                f"the tool_choice {config.tool_choice} path works and the no-tools "
                "answer path works."
            )
        else:
            detail = f"{len(failures)} of 4 checks did not pass. " + " ".join(
                failure.detail for failure in failures
            )
        return TestConnectionResult(
            reachable=by_name["reachability"].status == "ok",
            auth_ok=by_name["authentication"].status == "ok",
            tool_calling=by_name["tool_calling"].status == "ok",
            forced_summary=by_name["forced_summary"].status == "ok",
            tool_choice=config.tool_choice,
            cloud_model=not config.is_private_endpoint,
            detail=detail,
            failures=failures,
        )

    def _record_run(self, result: TestConnectionResult, checks: list[_Check]) -> None:
        """Write the one audit event and the one log record for the run.

        The audit row is flushed only: the route commits it together with the
        stored X-10 result in one transaction (house idempotency contract).
        """

        outcome = "success" if not result.failures else "failure"
        primary = next((check.code for check in checks if check.code is not None), None)
        metadata: dict[str, object] = {
            "event": "assistant.test_connection",
            "assistant.call_kind": "test_connection",
            "assistant.outcome": outcome,
            "error_code": primary.value if primary is not None else None,
            "reachable": result.reachable,
            "auth_ok": result.auth_ok,
            "tool_calling": result.tool_calling,
            "forced_summary": result.forced_summary,
            "cloud_model": result.cloud_model,
            "tool_choice": result.tool_choice,
        }
        logger.info("assistant.test_connection", extra=allowlisted(metadata))
        AuditService(self._session).record(
            actor=self._actor.login,
            action="assistant.test_connection",
            entity_type="assistant",
            entity_id="test-connection",
            after=_audit_metadata(metadata),
            request_id=self._request_id,
        )
