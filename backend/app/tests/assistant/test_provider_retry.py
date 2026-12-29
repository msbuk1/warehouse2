"""Provider retry, deadline and cancellation fixtures (feature 48, P-05…P-12, CFG-06).

Recorded outcomes replay through ``httpx2`` test transports with controlled
clocks and a recording gate. No live model, no network, no database and no
real sleeps: assertions cover exact provider call counts, jittered waits,
``Retry-After`` handling, deadline cut-off, typed failures and secret hygiene.
"""

from __future__ import annotations

import asyncio
import email.utils
import json
import logging
from collections.abc import AsyncIterator, Mapping, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
import pytest
from pydantic import SecretStr

from app.core.config import AssistantConfig, Settings
from app.domains.assistant.errors import AssistantErrorCode, ProviderCallError
from app.domains.assistant.provider import (
    AttemptResult,
    ChatRequestSpec,
    Clocks,
    OpenAICompatibleClient,
    TurnDeadline,
)

_API_KEY = "sk-test-1234567890"
_BODY_CANARY = "decoy-canary-body-a1b2"
_KEY_CANARY = "sk-canary-AST03-9876543210"

_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "lookup",
            "description": "test-only tool",
            "parameters": {"type": "object", "properties": {}},
        },
    }
]


def _config(**overrides: Any) -> AssistantConfig:
    values: dict[str, Any] = {
        "assistant_enabled": True,
        "assistant_base_url": "https://api.example.com/v1",
        "assistant_api_key": SecretStr(_API_KEY),
        "assistant_model": "qwen3.5-9b",
    }
    values.update(overrides)
    return Settings(**values).assistant_config()


class _ScriptedStream(httpx2.AsyncByteStream):
    """Close-tracking byte stream double for drops, holds and cancellation."""

    def __init__(
        self,
        chunks: Sequence[bytes],
        *,
        error: BaseException | None = None,
        hold_at: int | None = None,
    ) -> None:
        self._chunks = list(chunks)
        self._error = error
        self._hold_at = hold_at
        self.closed = False
        self.yielded = 0
        self.hold_reached = asyncio.Event()

    def __aiter__(self) -> AsyncIterator[bytes]:
        return self._iterate()

    async def _iterate(self) -> AsyncIterator[bytes]:
        for position, chunk in enumerate(self._chunks):
            if self._hold_at is not None and position == self._hold_at:
                self.hold_reached.set()
                await asyncio.Event().wait()
            self.yielded += 1
            yield chunk
        if self._hold_at == len(self._chunks):
            self.hold_reached.set()
            await asyncio.Event().wait()
        if self._error is not None:
            raise self._error

    async def aclose(self) -> None:
        self.closed = True


class _Handler:
    """Scripted transport handler: records requests, replays scripted outcomes."""

    def __init__(self, outcomes: Sequence[Any]) -> None:
        self.requests: list[httpx2.Request] = []
        self._outcomes = list(outcomes)
        self.transport = httpx2.MockTransport(self)

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        outcome = self._outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        assert isinstance(outcome, httpx2.Response)
        return outcome


class _Gate:
    """Recording provider gate: one reservation and one reconciliation."""

    def __init__(self) -> None:
        self.reservations: list[tuple[int, str, Mapping[str, Any]]] = []
        self.reconciliations: list[tuple[object, tuple[int, int] | None, str]] = []
        self._next_token = 0

    async def before_attempt(self, *, call_kind: str, payload: Mapping[str, Any]) -> object:
        self._next_token += 1
        self.reservations.append((self._next_token, call_kind, payload))
        return self._next_token

    async def after_attempt(
        self, token: object, *, usage: tuple[int, int] | None, received_output: str
    ) -> None:
        self.reconciliations.append((token, usage, received_output))


class _FakeClocks:
    """Controlled monotonic/wall clock, injected randomness and a recording sleeper."""

    def __init__(
        self,
        *,
        monotonic: float = 100.0,
        wall: datetime = datetime(2026, 3, 1, 12, 0, tzinfo=UTC),
        randoms: Sequence[float] = (),
    ) -> None:
        self.monotonic_value = monotonic
        self.wall_value = wall
        self.sleeps: list[float] = []
        self._randoms = list(randoms)

    def monotonic(self) -> float:
        return self.monotonic_value

    def wall(self) -> datetime:
        return self.wall_value

    def random(self) -> float:
        return self._randoms.pop(0) if self._randoms else 0.5

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.monotonic_value += seconds

    def as_clocks(self) -> Clocks:
        return Clocks(
            monotonic=self.monotonic,
            wall=self.wall,
            random=self.random,
            sleep=self.sleep,
        )


class _Harness:
    """One scripted provider run over the real client with fake clocks."""

    def __init__(
        self,
        outcomes: Sequence[Any],
        *,
        config: AssistantConfig | None = None,
        clocks: _FakeClocks | None = None,
    ) -> None:
        self.handler = _Handler(outcomes)
        self.gate = _Gate()
        self.clock = clocks if clocks is not None else _FakeClocks()
        self.config = config if config is not None else _config()

    def run(self, *, deadline: TurnDeadline | None = None) -> AttemptResult:
        async def scenario() -> AttemptResult:
            async with httpx2.AsyncClient(transport=self.handler.transport) as http:
                client = OpenAICompatibleClient(
                    http, self.config, self.gate, clocks=self.clock.as_clocks()
                )
                return await client.call(_spec(), deadline=deadline)

        return asyncio.run(scenario())


def _frames(*frames: str) -> bytes:
    """Raw recorded SSE bytes: one argument per frame, blank line terminated."""

    return "".join(f"{frame}\n\n" for frame in frames).encode("utf-8")


def _awkward_chunks(raw: bytes) -> list[bytes]:
    """Split recorded bytes at awkward offsets (mid-character and mid-line)."""

    sizes = (1, 3, 2, 5, 7)
    chunks: list[bytes] = []
    position = 0
    index = 0
    while position < len(raw):
        size = sizes[index % len(sizes)]
        chunks.append(raw[position : position + size])
        position += size
        index += 1
    return chunks


def _sse_response(chunks: Sequence[bytes]) -> httpx2.Response:
    return httpx2.Response(200, stream=_ScriptedStream(chunks))


def _spec() -> ChatRequestSpec:
    return ChatRequestSpec(messages=[{"role": "user", "content": "hello"}], tools=_TOOLS)


def _success_frames() -> bytes:
    return _frames(
        r'data: {"choices":[{"delta":{"content":"after"}}]}',
        r'data: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":2}}',
        "data: [DONE]",
    )


def _success_response() -> httpx2.Response:
    return _sse_response(_awkward_chunks(_success_frames()))


def test_P_05_retry_after_seconds_is_a_minimum_wait() -> None:
    # Header above the jittered backoff raises the floor; below it the
    # jittered backoff stands. The exact wait is max(jittered, header).
    for header, expected in (("5", 5.0), ("0.25", 0.75)):
        clock = _FakeClocks(randoms=[0.5])
        harness = _Harness(
            [
                httpx2.Response(
                    429, headers={"Retry-After": header}, content=_BODY_CANARY.encode()
                ),
                _success_response(),
            ],
            clocks=clock,
        )

        result = harness.run()

        assert result.text == "after"
        assert clock.sleeps == [expected]
        assert len(harness.handler.requests) == 2
        # A fresh attempt re-sends the same payload with its own reservation.
        first = json.loads(harness.handler.requests[0].content)
        second = json.loads(harness.handler.requests[1].content)
        assert first == second
        assert [kind for _, kind, _ in harness.gate.reservations] == ["initial", "retry"]
        assert [token for token, _, _ in harness.gate.reconciliations] == [1, 2]
        assert harness.gate.reconciliations[0][1] is None
        assert harness.gate.reconciliations[1][1] == (1, 2)
        assert harness.gate.reconciliations[1][2] == "after"


def test_P_05_retry_after_http_date_uses_the_wall_clock() -> None:
    wall = datetime(2026, 3, 1, 12, 0, tzinfo=UTC)
    future = email.utils.format_datetime(wall + timedelta(seconds=30), usegmt=True)
    past = email.utils.format_datetime(wall - timedelta(seconds=60), usegmt=True)
    variants = [
        (future, [30.0]),
        (past, [0.75]),
        ("soon", [0.75]),
        ("Sunday, 01-Mar-26 12:00:30", [0.75]),
        ("01 Mar 2026 12:00:30", [0.75]),
        ("", [0.75]),
    ]
    for header, expected in variants:
        clock = _FakeClocks(wall=wall, randoms=[0.5])
        harness = _Harness(
            [
                httpx2.Response(
                    429, headers={"Retry-After": header}, content=_BODY_CANARY.encode()
                ),
                _success_response(),
            ],
            clocks=clock,
        )

        result = harness.run()

        # The future date computes the exact delay against the fake wall
        # clock; past, malformed and naive values fall back to the jittered
        # backoff. No naive datetime arithmetic occurs.
        assert result.text == "after", header
        assert clock.sleeps == expected, header
        assert len(harness.handler.requests) == 2


def test_P_05_deadline_cuts_off_sleep_and_retry() -> None:
    clock = _FakeClocks()
    harness = _Harness(
        [httpx2.Response(429, headers={"Retry-After": "3600"}, content=_BODY_CANARY.encode())],
        clocks=clock,
    )
    deadline = TurnDeadline(10.0, clocks=clock.as_clocks())

    with pytest.raises(ProviderCallError) as excinfo:
        harness.run(deadline=deadline)

    # The required wait crosses the turn deadline: no sleep, no second
    # request, typed timeout, and the one attempt reconciles exactly once.
    assert excinfo.value.error_code is AssistantErrorCode.TURN_TIMEOUT
    assert excinfo.value.provider_status == "timeout"
    assert clock.sleeps == []
    assert len(harness.handler.requests) == 1
    assert len(harness.gate.reservations) == 1
    assert len(harness.gate.reconciliations) == 1


def test_P_05_backoff_never_exceeds_the_cap_and_attempts_are_bounded() -> None:
    for random_value in (0.0, 0.999):
        clock = _FakeClocks(randoms=[random_value, random_value])
        harness = _Harness(
            [httpx2.Response(429, content=_BODY_CANARY.encode()) for _ in range(3)],
            clocks=clock,
        )

        with pytest.raises(ProviderCallError) as excinfo:
            harness.run()

        error = excinfo.value
        assert error.error_code is AssistantErrorCode.PROVIDER_RATE_LIMITED
        assert error.provider_status == "http_429"
        assert error.retryable is False
        # Three provider calls total, then the terminal rate-limit outcome.
        assert len(harness.handler.requests) == 3
        assert [kind for _, kind, _ in harness.gate.reservations] == [
            "initial",
            "retry",
            "retry",
        ]
        assert len(harness.gate.reconciliations) == 3
        jittered = [
            1.0 * (0.5 + 0.5 * random_value),
            2.0 * (0.5 + 0.5 * random_value),
        ]
        assert clock.sleeps == pytest.approx(jittered)
        assert all(wait <= 10.0 for wait in clock.sleeps)


@pytest.mark.parametrize(
    "failure",
    [
        httpx2.Response(500, content=_BODY_CANARY.encode()),
        httpx2.Response(502, content=_BODY_CANARY.encode()),
        httpx2.Response(503, content=_BODY_CANARY.encode()),
        httpx2.ConnectError("refused"),
        httpx2.ReadTimeout("slow"),
    ],
    ids=["http_500", "http_502", "http_503", "connect_error", "read_timeout"],
)
def test_P_06_transient_failures_retry_then_succeed(failure: Any) -> None:
    clock = _FakeClocks(randoms=[0.5])
    harness = _Harness([failure, _success_response()], clocks=clock)

    result = harness.run()

    assert result.text == "after"
    assert result.usage == (1, 2)
    assert clock.sleeps == [0.75]
    assert len(harness.handler.requests) == 2
    assert [kind for _, kind, _ in harness.gate.reservations] == ["initial", "retry"]
    # Every attempt has its own reservation/reconciliation evidence.
    assert [token for token, _, _ in harness.gate.reconciliations] == [1, 2]
    assert harness.gate.reconciliations[0][1] is None
    assert harness.gate.reconciliations[1][1] == (1, 2)


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (400, AssistantErrorCode.PROVIDER_REQUEST),
        (401, AssistantErrorCode.PROVIDER_AUTH),
        (403, AssistantErrorCode.PROVIDER_AUTH),
        (404, AssistantErrorCode.PROVIDER_MODEL_NOT_FOUND),
        (422, AssistantErrorCode.PROVIDER_REQUEST),
    ],
)
def test_P_06_non_transient_statuses_fail_typed_without_retry(
    status: int, expected: AssistantErrorCode, caplog: pytest.LogCaptureFixture
) -> None:
    clock = _FakeClocks()
    harness = _Harness(
        [httpx2.Response(status, content=f"secret {_BODY_CANARY}".encode())],
        clocks=clock,
    )
    caplog.set_level(logging.DEBUG)

    with pytest.raises(ProviderCallError) as excinfo:
        harness.run()

    error = excinfo.value
    assert error.error_code is expected
    assert error.provider_status == f"http_{status}"
    assert error.retryable is False
    # Exactly one provider call; the body never reaches messages or logs.
    assert len(harness.handler.requests) == 1
    assert clock.sleeps == []
    assert len(harness.gate.reservations) == 1
    assert len(harness.gate.reconciliations) == 1
    assert _BODY_CANARY not in str(error)
    assert _BODY_CANARY not in error.received_output
    assert _BODY_CANARY not in caplog.text


def test_P_07_drop_after_text_is_terminal() -> None:
    partial = r'data: {"choices":[{"delta":{"content":"Partial ans"}}]}'
    stream = _ScriptedStream(_awkward_chunks(_frames(partial)), error=httpx2.ReadError("dropped"))
    clock = _FakeClocks()
    harness = _Harness([httpx2.Response(200, stream=stream)], clocks=clock)

    with pytest.raises(ProviderCallError) as excinfo:
        harness.run()

    error = excinfo.value
    assert error.error_code is AssistantErrorCode.PROVIDER_STREAM_DROPPED
    assert error.provider_status == "connection_error"
    assert error.retryable is False
    # The partial text stays exactly once and is never replayed.
    assert error.received_output == "Partial ans"
    assert error.received_output.count("Partial ans") == 1
    assert len(harness.handler.requests) == 1
    assert clock.sleeps == []
    assert harness.gate.reconciliations == [(1, None, "Partial ans")]
    assert stream.closed is True


def test_P_07_drop_before_output_retries_safely() -> None:
    empty_drop = _ScriptedStream([], error=httpx2.ReadError("dropped early"))
    clock = _FakeClocks(randoms=[0.5])
    harness = _Harness([httpx2.Response(200, stream=empty_drop), _success_response()], clocks=clock)

    result = harness.run()

    assert result.text == "after"
    assert len(harness.handler.requests) == 2
    assert clock.sleeps == [0.75]
    assert [token for token, _, _ in harness.gate.reconciliations] == [1, 2]
    assert empty_drop.closed is True


def test_P_07_drop_after_tool_event_never_retries() -> None:
    tool_frame = (
        r'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1",'
        r'"type":"function","function":{"name":"lookup","arguments":"{\"a\":"}}]}}]}'
    )
    stream = _ScriptedStream(
        _awkward_chunks(_frames(tool_frame)), error=httpx2.ReadError("dropped")
    )
    clock = _FakeClocks()
    harness = _Harness([httpx2.Response(200, stream=stream)], clocks=clock)

    with pytest.raises(ProviderCallError) as excinfo:
        harness.run()

    error = excinfo.value
    # A tool-call delta closed the retry window: terminal, one call only.
    assert error.error_code is AssistantErrorCode.PROVIDER_STREAM_DROPPED
    assert error.retryable is False
    assert error.received_output == '{"a":'
    assert len(harness.handler.requests) == 1
    assert clock.sleeps == []
    assert len(harness.gate.reconciliations) == 1


def test_P_12_cancel_mid_stream_closes_the_response_without_retry() -> None:
    first = _frames(r'data: {"choices":[{"delta":{"content":"Hello"}}]}')
    second = _frames(r'data: {"choices":[{"delta":{"content":" late"}}]}')
    first_chunks = _awkward_chunks(first)
    stream = _ScriptedStream(
        [*first_chunks, *_awkward_chunks(second)],
        hold_at=len(first_chunks),
    )
    handler = _Handler([httpx2.Response(200, stream=stream)])
    gate = _Gate()
    clock = _FakeClocks()

    async def scenario() -> None:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, _config(), gate, clocks=clock.as_clocks())
            task = asyncio.create_task(client.call(_spec()))
            await stream.hold_reached.wait()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

    asyncio.run(scenario())

    # The response closes, no later chunk is processed, no retry request is
    # made and reconciliation runs exactly once (usage None -> estimation).
    assert stream.closed is True
    assert stream.yielded == len(first_chunks)  # the late frame never ran
    assert clock.sleeps == []
    assert len(handler.requests) == 1
    assert [kind for _, kind, _ in gate.reservations] == ["initial"]
    assert gate.reconciliations == [(1, None, "Hello")]


def test_CFG_06_redirects_are_never_followed() -> None:
    harness = _Harness(
        [
            httpx2.Response(
                302,
                headers={"Location": "http://127.0.0.1:11434/elsewhere"},
                content=_BODY_CANARY.encode(),
            )
        ],
    )

    with pytest.raises(ProviderCallError) as excinfo:
        harness.run()

    assert excinfo.value.error_code is AssistantErrorCode.PROVIDER_REQUEST
    assert excinfo.value.provider_status == "http_302"
    assert len(harness.handler.requests) == 1


def test_CFG_06_response_and_frame_sizes_are_bounded() -> None:
    # An oversized stream trips the whole-response byte bound.
    filler = b": keepalive\n\n" * 10
    drop_stream = _ScriptedStream([filler, filler, filler])
    handler = _Handler([httpx2.Response(200, stream=drop_stream)])
    gate = _Gate()
    clock = _FakeClocks()

    async def response_scenario() -> None:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(
                http, _config(), gate, clocks=clock.as_clocks(), max_response_bytes=64
            )
            await client.call(_spec())

    with pytest.raises(ProviderCallError) as excinfo:
        asyncio.run(response_scenario())
    assert excinfo.value.error_code is AssistantErrorCode.MALFORMED_RESPONSE
    assert excinfo.value.provider_status == "malformed_response"
    assert len(handler.requests) == 1

    # A single oversized frame trips the frame bound (SSEError -> typed).
    big_frame = _frames("data: " + "x" * 200)
    frame_handler = _Handler([_sse_response([big_frame])])
    frame_gate = _Gate()

    async def frame_scenario() -> None:
        async with httpx2.AsyncClient(transport=frame_handler.transport) as http:
            client = OpenAICompatibleClient(
                http, _config(), frame_gate, clocks=clock.as_clocks(), max_frame_bytes=64
            )
            await client.call(_spec())

    with pytest.raises(ProviderCallError) as excinfo:
        asyncio.run(frame_scenario())
    assert excinfo.value.error_code is AssistantErrorCode.MALFORMED_RESPONSE
    assert excinfo.value.provider_status == "malformed_response"
    assert len(frame_handler.requests) == 1


def test_AST_03_api_key_never_reaches_logs_or_errors(caplog: pytest.LogCaptureFixture) -> None:
    config = _config(assistant_api_key=SecretStr(_KEY_CANARY))
    caplog.set_level(logging.DEBUG)

    # Success path.
    ok_harness = _Harness([_success_response()], config=config)
    result = ok_harness.run()
    assert result.text == "after"
    # The key is sent to the provider and nowhere else.
    assert ok_harness.handler.requests[0].headers["Authorization"] == f"Bearer {_KEY_CANARY}"

    # Failure path.
    bad_harness = _Harness([httpx2.Response(401, content=b"canary body")], config=config)
    with pytest.raises(ProviderCallError) as excinfo:
        bad_harness.run()
    error = excinfo.value

    assert _KEY_CANARY not in caplog.text
    assert _KEY_CANARY not in repr(result)
    assert _KEY_CANARY not in str(error)
    assert _KEY_CANARY not in error.received_output
