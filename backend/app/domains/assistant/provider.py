"""OpenAI-compatible Chat Completions provider client (feature 48, AST-02, AST-03).

One streaming adapter over one injected, application-lifespan ``httpx2``
client. The request URL comes only from ``AssistantConfig.provider_url`` —
never from a request, message or tool argument (maintainer decision 6) —
redirects are disabled and response and frame sizes are bounded.

Each attempt gets clean assembly state and its own gate reservation:
``ProviderCallGate.before_attempt`` runs before every outbound request and
``after_attempt`` reconciles exactly once per attempt from a ``finally``
block, on success, failure and cancellation alike (decision 11). Retries
cover only transient failures before any text or tool-call delta arrived
(decision 10), honour ``Retry-After`` as a minimum wait and never cross the
monotonic turn deadline.

Failures carry only normalised metadata: API keys, provider bodies, raw
headers and exception text never enter ``ProviderCallError`` or any log
(AST-02/AST-03). ``AttemptResult.received_output`` holds partial output
solely for conservative usage estimation and must never be logged.

The optional ``on_text_delta`` callback is the streaming seam for the
assistant engine (slice 2b3b): it is invoked synchronously once per
non-empty ``delta.content`` string, before the fragment is appended to the
attempt state. It never fires for refusal fields, reasoning deltas,
tool-call fragments or usage-only chunks, and retries cannot duplicate a
delta because any text fragment marks output as started.
"""

from __future__ import annotations

import asyncio
import email.utils
import json
import math
import random
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any, Protocol

import httpx2

from app.core.config import AssistantConfig
from app.domains.assistant.errors import AssistantErrorCode, ProviderCallError
from app.domains.assistant.sse import SSEDecoder, SSEError, SSEFrame

__all__ = [
    "DEFAULT_MAX_FRAME_BYTES",
    "DEFAULT_MAX_RESPONSE_BYTES",
    "MAX_ATTEMPTS",
    "NO_TOOLS_INSTRUCTION",
    "AssembledToolCall",
    "AttemptResult",
    "ChatRequestSpec",
    "Clocks",
    "FinishKind",
    "OpenAICompatibleClient",
    "ProviderCallGate",
    "RequestMode",
    "TurnDeadline",
    "default_clocks",
    "is_blank_answer",
]

NO_TOOLS_INSTRUCTION = "Answer the user directly in plain language without using any tools."
MAX_ATTEMPTS = 3
BACKOFF_BASE_SECONDS = 1.0
BACKOFF_CAP_SECONDS = 10.0
DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024
DEFAULT_MAX_FRAME_BYTES = 1024 * 1024


class RequestMode(StrEnum):
    """How a request is assembled for the provider."""

    TOOLS = "tools"
    PLAIN = "plain"


class FinishKind(StrEnum):
    """How a finished attempt is classified before any tool executes."""

    COMPLETE = "complete"
    TOOL_CALLS = "tool_calls"
    LENGTH = "length"
    REFUSAL = "refusal"
    CONTENT_FILTER = "content_filter"


@dataclass(frozen=True)
class Clocks:
    """Injected time, randomness and sleeping (decision 10).

    Tests replace these with fakes; production uses :func:`default_clocks`.
    """

    monotonic: Callable[[], float]
    wall: Callable[[], datetime]
    random: Callable[[], float]
    sleep: Callable[[float], Awaitable[None]]


def default_clocks() -> Clocks:
    """Real clocks: ``time.monotonic``, UTC wall clock, ``random``, ``asyncio.sleep``."""

    return Clocks(
        monotonic=time.monotonic,
        wall=lambda: datetime.now(UTC),
        random=random.random,
        sleep=asyncio.sleep,
    )


class TurnDeadline:
    """Monotonic deadline for one whole turn.

    Created once per ``call``: a per-attempt timeout or retry never restarts
    it (decision 10).
    """

    def __init__(self, timeout_seconds: float, *, clocks: Clocks | None = None) -> None:
        self._clocks = clocks if clocks is not None else default_clocks()
        self._expires_at = self._clocks.monotonic() + timeout_seconds

    def remaining(self) -> float:
        """Seconds left before the deadline (never negative)."""

        return max(0.0, self._expires_at - self._clocks.monotonic())

    def expired(self) -> bool:
        """Whether the deadline has already passed."""

        return self._clocks.monotonic() >= self._expires_at


class ProviderCallGate(Protocol):
    """Reservation seam for rate and token accounting (decision 11).

    ``before_attempt`` reserves capacity before every outbound request,
    including retries, and returns an opaque token. ``after_attempt``
    reconciles that reservation exactly once with provider usage — or
    ``None`` so the gate can apply its conservative estimation path over
    ``received_output``.
    """

    async def before_attempt(self, *, call_kind: str, payload: Mapping[str, Any]) -> object: ...

    async def after_attempt(
        self, token: object, *, usage: tuple[int, int] | None, received_output: str
    ) -> None: ...


@dataclass(frozen=True)
class AssembledToolCall:
    """One tool call assembled from streamed fragments."""

    index: int
    id: str | None
    name: str | None
    arguments: str  # concatenated argument fragments, arrival order


@dataclass(frozen=True)
class AttemptResult:
    """Normalised outcome of one finished provider attempt."""

    text: str
    tool_calls: tuple[AssembledToolCall, ...]
    finish: FinishKind
    usage: tuple[int, int] | None  # provider (input, output) tokens; None when absent
    provider_status: str  # metrics vocabulary: ok/refusal/content_filter
    output_started: bool  # any text or tool-call delta arrived
    received_output: str  # text + tool-argument fragments (usage estimation only; never log)


@dataclass(frozen=True)
class ChatRequestSpec:
    """What to send to the provider for one attempt sequence."""

    messages: list[dict[str, Any]]
    tools: list[dict[str, Any]] | None = None
    mode: RequestMode = RequestMode.TOOLS


def is_blank_answer(result: AttemptResult) -> bool:
    """Whether the attempt produced no tool calls and no visible text."""

    return not result.tool_calls and not result.text.strip()


class _ToolCallFragments:
    """Mutable accumulator for one streamed tool call (keyed by index)."""

    def __init__(self, index: int) -> None:
        self.index = index
        self.id: str | None = None
        self.name: str | None = None
        self.argument_parts: list[str] = []


class _AttemptState:
    """Clean per-attempt assembly state (never shared between attempts)."""

    def __init__(self) -> None:
        self.text_parts: list[str] = []
        self.received_parts: list[str] = []
        self.tool_calls: dict[int, _ToolCallFragments] = {}
        self.finish_reason: str | None = None
        self.refusal_seen = False
        self.usage: tuple[int, int] | None = None
        self.output_started = False


def _parse_retry_after(value: str | None, wall: Callable[[], datetime]) -> float | None:
    """Parse ``Retry-After`` as positive seconds or an HTTP date.

    HTTP dates compare against the (timezone-aware) wall clock. Naive,
    malformed or past values return ``None`` so the caller falls back to the
    jittered backoff.
    """

    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    try:
        seconds = float(text)
    except ValueError:
        seconds = -1.0
    if seconds > 0:
        return seconds if math.isfinite(seconds) else None
    try:
        when = email.utils.parsedate_to_datetime(text)
    except (TypeError, ValueError):
        return None
    if when.tzinfo is None:
        return None
    delta = (when - wall()).total_seconds()
    return delta if delta > 0 else None


def _assemble(state: _AttemptState) -> AttemptResult:
    """Classify and freeze one finished attempt (decision 9)."""

    tool_calls = tuple(
        AssembledToolCall(
            index=fragments.index,
            id=fragments.id,
            name=fragments.name,
            arguments="".join(fragments.argument_parts),
        )
        for fragments in sorted(state.tool_calls.values(), key=lambda call: call.index)
    )
    if state.refusal_seen:
        finish = FinishKind.REFUSAL
    elif state.finish_reason == "content_filter":
        finish = FinishKind.CONTENT_FILTER
    elif state.finish_reason == "length":
        finish = FinishKind.LENGTH
    elif tool_calls:
        finish = FinishKind.TOOL_CALLS
    else:
        finish = FinishKind.COMPLETE
    if finish is FinishKind.REFUSAL:
        provider_status = "refusal"
    elif finish is FinishKind.CONTENT_FILTER:
        provider_status = "content_filter"
    else:
        provider_status = "ok"
    return AttemptResult(
        text="".join(state.text_parts),
        tool_calls=tool_calls,
        finish=finish,
        usage=state.usage,
        provider_status=provider_status,
        output_started=state.output_started,
        received_output="".join(state.received_parts),
    )


class OpenAICompatibleClient:
    """One OpenAI-compatible streaming client with tool calling (AST-02/AST-03).

    The ``httpx2.AsyncClient`` is injected and application-lifespan: this
    class never creates or closes it. Every request goes to
    ``config.provider_url()`` with redirects disabled.
    """

    def __init__(
        self,
        http: httpx2.AsyncClient,
        config: AssistantConfig,
        gate: ProviderCallGate,
        *,
        clocks: Clocks | None = None,
        max_response_bytes: int = DEFAULT_MAX_RESPONSE_BYTES,
        max_frame_bytes: int = DEFAULT_MAX_FRAME_BYTES,
        on_text_delta: Callable[[str], None] | None = None,
    ) -> None:
        self._http = http
        self._config = config
        self._gate = gate
        self._clocks = clocks if clocks is not None else default_clocks()
        self._max_response_bytes = max_response_bytes
        self._max_frame_bytes = max_frame_bytes
        self._on_text_delta = on_text_delta

    def build_payload(self, spec: ChatRequestSpec) -> dict[str, Any]:
        """Build the streaming request body from server configuration only.

        ``RequestMode.TOOLS`` sends ``tools`` plus ``tool_choice`` per the
        configured capability (``auto``/``none``/``unsupported`` omits the
        key). ``RequestMode.PLAIN`` — every forced-summary and Test
        connection summary call — sends neither ``tools`` nor
        ``tool_choice`` (never ``tool_choice: none``) and prepends the
        no-tools system instruction so no caller can forget it (decision 7).
        """

        if spec.mode == RequestMode.PLAIN:
            return {
                "model": self._config.model,
                "messages": [
                    {"role": "system", "content": NO_TOOLS_INSTRUCTION},
                    *spec.messages,
                ],
                "stream": True,
                "stream_options": {"include_usage": True},
            }
        tools = spec.tools
        if not tools:
            raise ValueError("RequestMode.TOOLS requires a non-empty tools list.")
        payload: dict[str, Any] = {
            "model": self._config.model,
            "messages": spec.messages,
            "stream": True,
            "stream_options": {"include_usage": True},
            "tools": tools,
        }
        if self._config.tool_choice == "auto":
            payload["tool_choice"] = "auto"
        elif self._config.tool_choice == "none":
            payload["tool_choice"] = "none"
        return payload

    async def call(
        self,
        spec: ChatRequestSpec,
        *,
        call_kind: str = "initial",
        deadline: TurnDeadline | None = None,
    ) -> AttemptResult:
        """Run one provider attempt sequence and return the finished attempt.

        Retries only transient failures before any output (decision 10),
        at most ``MAX_ATTEMPTS`` attempts, never crossing the turn deadline.
        Attempt 1 uses ``call_kind``; later attempts use ``"retry"``.
        Cancellation propagates after reconciliation and is never retried.
        """

        payload = self.build_payload(spec)
        turn = (
            deadline
            if deadline is not None
            else TurnDeadline(self._config.request_timeout_seconds, clocks=self._clocks)
        )
        attempt_number = 0
        while True:
            attempt_number += 1
            token = await self._gate.before_attempt(
                call_kind=call_kind if attempt_number == 1 else "retry",
                payload=payload,
            )
            state = _AttemptState()
            retry_wait = -1.0
            try:
                return await self._attempt(payload, state)
            except ProviderCallError as exc:
                if not exc.retryable or state.output_started:
                    raise
                if attempt_number >= MAX_ATTEMPTS:
                    raise self._exhausted(exc) from None
                retry_wait = self._wait_seconds(exc, attempt_number)
                if turn.expired() or retry_wait > turn.remaining():
                    raise ProviderCallError(
                        AssistantErrorCode.TURN_TIMEOUT, provider_status="timeout"
                    ) from None
            finally:
                await self._gate.after_attempt(
                    token, usage=state.usage, received_output="".join(state.received_parts)
                )
            await self._clocks.sleep(retry_wait)

    async def _attempt(self, payload: Mapping[str, Any], state: _AttemptState) -> AttemptResult:
        headers: dict[str, str] = {}
        api_key = self._config.api_key
        if api_key is not None:
            headers["Authorization"] = f"Bearer {api_key.get_secret_value()}"
        try:
            async with self._http.stream(
                "POST",
                self._config.provider_url(),
                json=payload,
                headers=headers,
                follow_redirects=False,
            ) as response:
                if response.status_code != 200:
                    raise self._status_error(response)
                await self._read_stream(response, state)
        except httpx2.TimeoutException:
            raise self._stream_failure(state, "timeout") from None
        except (httpx2.TransportError, httpx2.StreamError):
            raise self._stream_failure(state, "connection_error") from None
        return _assemble(state)

    async def _read_stream(self, response: httpx2.Response, state: _AttemptState) -> None:
        """Normalise the recorded stream until ``[DONE]`` or clean EOF."""

        decoder = SSEDecoder(max_frame_bytes=self._max_frame_bytes)
        total_bytes = 0
        finished = False
        try:
            async for chunk in response.aiter_bytes():
                total_bytes += len(chunk)
                if total_bytes > self._max_response_bytes:
                    raise ProviderCallError(
                        AssistantErrorCode.MALFORMED_RESPONSE,
                        provider_status="malformed_response",
                        usage=state.usage,
                        received_output="".join(state.received_parts),
                    )
                for frame in decoder.feed(chunk):
                    if self._handle_frame(frame, state):
                        finished = True
                        break
                if finished:
                    break
            if not finished:
                for frame in decoder.flush():
                    if self._handle_frame(frame, state):
                        break
        except SSEError:
            raise ProviderCallError(
                AssistantErrorCode.MALFORMED_RESPONSE,
                provider_status="malformed_response",
                usage=state.usage,
                received_output="".join(state.received_parts),
            ) from None

    def _handle_frame(self, frame: SSEFrame, state: _AttemptState) -> bool:
        """Consume one frame; return True when ``[DONE]`` finalises the attempt.

        Empty-data frames are tolerated keepalives. ``[DONE]`` or clean EOF
        finalise identically; unparseable JSON is a typed malformed response
        and never echoes the body. Valid JSON without recognised fields is
        ignored.
        """

        data = frame.data
        if not data:
            return False
        if data.strip() == "[DONE]":
            return True
        try:
            chunk = json.loads(data)
        except json.JSONDecodeError:
            raise ProviderCallError(
                AssistantErrorCode.MALFORMED_RESPONSE,
                provider_status="malformed_response",
                usage=state.usage,
                received_output="".join(state.received_parts),
            ) from None
        if isinstance(chunk, dict):
            self._apply_chunk(chunk, state)
        return False

    def _apply_chunk(self, chunk: dict[str, Any], state: _AttemptState) -> None:
        usage = chunk.get("usage")
        if isinstance(usage, dict):
            prompt = usage.get("prompt_tokens")
            completion = usage.get("completion_tokens")
            if isinstance(prompt, int) and isinstance(completion, int):
                state.usage = (prompt, completion)
        choices = chunk.get("choices")
        if not isinstance(choices, list):
            return
        for choice in choices:
            if not isinstance(choice, dict):
                continue
            self._apply_delta(choice.get("delta"), state)
            finish_reason = choice.get("finish_reason")
            if isinstance(finish_reason, str):
                state.finish_reason = finish_reason

    def _apply_delta(self, delta: Any, state: _AttemptState) -> None:
        """Accumulate one delta; reasoning fields are discarded entirely."""

        if not isinstance(delta, dict):
            return
        content = delta.get("content")
        if isinstance(content, str) and content:
            if self._on_text_delta is not None:
                self._on_text_delta(content)
            state.text_parts.append(content)
            state.received_parts.append(content)
            state.output_started = True
        refusal = delta.get("refusal")
        if isinstance(refusal, str) and refusal:
            state.refusal_seen = True
        fragments = delta.get("tool_calls")
        if not isinstance(fragments, list):
            return
        for item in fragments:
            if not isinstance(item, dict):
                continue
            index = item.get("index")
            if not isinstance(index, int):
                continue
            call = state.tool_calls.get(index)
            if call is None:
                call = _ToolCallFragments(index)
                state.tool_calls[index] = call
            call_id = item.get("id")
            if isinstance(call_id, str) and call.id is None:
                call.id = call_id
            function = item.get("function")
            if isinstance(function, dict):
                name = function.get("name")
                if isinstance(name, str) and call.name is None:
                    call.name = name
                arguments = function.get("arguments")
                if isinstance(arguments, str) and arguments:
                    call.argument_parts.append(arguments)
                    state.received_parts.append(arguments)
            state.output_started = True

    def _status_error(self, response: httpx2.Response) -> ProviderCallError:
        """Map a non-200 status without ever reading the response body."""

        code = response.status_code
        provider_status = f"http_{code}"
        if code in (401, 403):
            return ProviderCallError(
                AssistantErrorCode.PROVIDER_AUTH, provider_status=provider_status
            )
        if code == 404:
            return ProviderCallError(
                AssistantErrorCode.PROVIDER_MODEL_NOT_FOUND, provider_status=provider_status
            )
        if code == 429:
            return ProviderCallError(
                AssistantErrorCode.PROVIDER_RATE_LIMITED,
                provider_status=provider_status,
                retryable=True,
                retry_after_seconds=_parse_retry_after(
                    response.headers.get("Retry-After"), self._clocks.wall
                ),
            )
        if code in (500, 502, 503):
            return ProviderCallError(
                AssistantErrorCode.PROVIDER_UNREACHABLE,
                provider_status=provider_status,
                retryable=True,
            )
        return ProviderCallError(
            AssistantErrorCode.PROVIDER_REQUEST, provider_status=provider_status
        )

    def _stream_failure(self, state: _AttemptState, provider_status: str) -> ProviderCallError:
        """Map a transport failure by the pre-output retry window.

        After output started the failure is terminal ``PROVIDER_STREAM_DROPPED``
        and is never replayed; the partial text stays exactly once in
        ``received_output``. Before output it is a transient failure.
        """

        received_output = "".join(state.received_parts)
        if state.output_started:
            return ProviderCallError(
                AssistantErrorCode.PROVIDER_STREAM_DROPPED,
                provider_status=provider_status,
                usage=state.usage,
                received_output=received_output,
            )
        return ProviderCallError(
            AssistantErrorCode.PROVIDER_UNREACHABLE,
            provider_status=provider_status,
            retryable=True,
            usage=state.usage,
            received_output=received_output,
        )

    def _exhausted(self, exc: ProviderCallError) -> ProviderCallError:
        """Map retry exhaustion to the terminal taxonomy code (decision 10)."""

        code = (
            AssistantErrorCode.PROVIDER_RATE_LIMITED
            if exc.error_code is AssistantErrorCode.PROVIDER_RATE_LIMITED
            else AssistantErrorCode.PROVIDER_UNREACHABLE
        )
        return ProviderCallError(
            code,
            provider_status=exc.provider_status,
            usage=exc.usage,
            received_output=exc.received_output,
        )

    def _wait_seconds(self, exc: ProviderCallError, retry_number: int) -> float:
        """``max(jittered, retry_after)``: the header is a minimum wait."""

        jittered = self._jittered_backoff(retry_number)
        retry_after = exc.retry_after_seconds
        if retry_after is not None and retry_after > jittered:
            return retry_after
        return jittered

    def _jittered_backoff(self, retry_number: int) -> float:
        growth: float = 2 ** (retry_number - 1)
        base = min(BACKOFF_CAP_SECONDS, BACKOFF_BASE_SECONDS * growth)
        return base * (0.5 + 0.5 * self._clocks.random())
