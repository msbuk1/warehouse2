"""Provider stream assembly fixtures (feature 48, fixture matrix P-01…P-11, CAP, CFG-05).

Recorded SSE bytes replay through ``httpx2`` test transports with controlled
clocks and a recording gate. No live model, no network, no database and no
real sleeps: assertions cover request JSON and headers, per-attempt assembly
state and one reservation/reconciliation per attempt.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

import httpx2
import pytest
from pydantic import SecretStr

from app.core.config import AssistantConfig, Settings
from app.domains.assistant.errors import AssistantErrorCode, ProviderCallError
from app.domains.assistant.provider import (
    NO_TOOLS_INSTRUCTION,
    AssembledToolCall,
    AttemptResult,
    ChatRequestSpec,
    Clocks,
    FinishKind,
    OpenAICompatibleClient,
    RequestMode,
    default_clocks,
    is_blank_answer,
)
from app.domains.assistant.sse import SSEDecoder, SSEError, SSEFrame

_API_KEY = "sk-test-1234567890"
_REASONING_CANARY_ONE = "canary-reasoning-one-9f2b"
_REASONING_CANARY_TWO = "canary-reasoning-two-7c1d"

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


_P01_FRAMES = [
    r'data: {"choices":[{"delta":{"content":"Hello"}}]}',
    r'data: {"choices":[{"delta":{"content":" wörld ✓"}}]}',
    (
        r'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1",'
        r'"type":"function","function":{"name":"lookup","arguments":"{\"id\""}}]}}]}'
    ),
    r'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":": 42}"}}]}}]}',
    r'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
    r'data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":7}}',
]

_P01_RESULT = AttemptResult(
    text="Hello wörld ✓",
    tool_calls=(AssembledToolCall(index=0, id="call-1", name="lookup", arguments='{"id": 42}'),),
    finish=FinishKind.TOOL_CALLS,
    usage=(11, 7),
    provider_status="ok",
    output_started=True,
    received_output='Hello wörld ✓{"id": 42}',
)


def _run_stream(raw: bytes) -> AttemptResult:
    """Replay recorded bytes once through the client; return the result."""

    handler = _Handler([_sse_response(_awkward_chunks(raw))])
    gate = _Gate()

    async def scenario() -> AttemptResult:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, _config(), gate, clocks=_FakeClocks().as_clocks())
            return await client.call(_spec())

    return asyncio.run(scenario())


def test_P_01_clean_stream_assembles_text_tool_calls_and_usage() -> None:
    handler = _Handler([_sse_response(_awkward_chunks(_frames(*_P01_FRAMES, "data: [DONE]")))])
    gate = _Gate()
    clocks = _FakeClocks()

    async def scenario() -> AttemptResult:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, _config(), gate, clocks=clocks.as_clocks())
            return await client.call(_spec())

    result = asyncio.run(scenario())

    # Text in order, argument fragments joined exactly; handler-side dispatch
    # is the tools package's concern (nothing executes here).
    assert result == _P01_RESULT
    assert result.text == "Hello wörld ✓"
    assert result.tool_calls[0].arguments == '{"id": 42}'
    assert result.finish is FinishKind.TOOL_CALLS
    assert result.usage == (11, 7)
    assert result.output_started is True
    # Usage and gate evidence recorded exactly once.
    assert [kind for _, kind, _ in gate.reservations] == ["initial"]
    assert gate.reservations[0][2]["stream"] is True
    assert gate.reconciliations == [(1, (11, 7), 'Hello wörld ✓{"id": 42}')]
    assert clocks.sleeps == []
    assert len(handler.requests) == 1


def test_P_01_interleaved_indexes_assemble_by_index() -> None:
    frames = [
        (
            r'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-a",'
            r'"type":"function","function":{"name":"alpha","arguments":"{\"x\":"}}]}}]}'
        ),
        (
            r'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call-b",'
            r'"type":"function","function":{"name":"beta","arguments":"{\"y\":"}}]}}]}'
        ),
        (
            r'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":" 1}"}},'
            r'{"index":1,"function":{"arguments":" 2}"}}]}}]}'
        ),
        r'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
        "data: [DONE]",
    ]
    handler = _Handler([_sse_response(_awkward_chunks(_frames(*frames)))])
    gate = _Gate()

    async def scenario() -> AttemptResult:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, _config(), gate, clocks=_FakeClocks().as_clocks())
            return await client.call(_spec())

    result = asyncio.run(scenario())

    # Each call keeps its own id, name and arguments; arrival-position
    # grouping would mix fragments across the two calls.
    assert result.tool_calls == (
        AssembledToolCall(index=0, id="call-a", name="alpha", arguments='{"x": 1}'),
        AssembledToolCall(index=1, id="call-b", name="beta", arguments='{"y": 2}'),
    )
    assert result.text == ""
    # received_output is fragments in arrival order (usage estimation only).
    assert result.received_output == '{"x":{"y": 1} 2}'
    assert len(handler.requests) == 1


def test_P_02_done_less_eof_finalises_like_done() -> None:
    done_result = _run_stream(_frames(*_P01_FRAMES, "data: [DONE]"))
    # Clean EOF without [DONE]: last frame complete with its blank line…
    eof_result = _run_stream(_frames(*_P01_FRAMES))
    # …and clean EOF with the final blank line missing entirely (flush path).
    tight_raw = _frames(*_P01_FRAMES[:-1]) + _P01_FRAMES[-1].encode("utf-8")
    tight_result = _run_stream(tight_raw)

    # Identical results, no hanging read, no extra attempt.
    assert eof_result == done_result == tight_result == _P01_RESULT


def test_P_08_usage_only_chunk_is_consumed_without_deciding_blankness() -> None:
    raw = _frames(r'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":5}}')
    handler = _Handler([_sse_response(_awkward_chunks(raw))])
    gate = _Gate()

    async def scenario() -> AttemptResult:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, _config(), gate, clocks=_FakeClocks().as_clocks())
            return await client.call(_spec())

    result = asyncio.run(scenario())

    # The usage chunk is consumed but is neither an answer nor a tool turn.
    assert result.usage == (3, 5)
    assert result.text == ""
    assert result.tool_calls == ()
    assert result.finish is FinishKind.COMPLETE
    assert result.output_started is False
    assert is_blank_answer(result) is True
    assert gate.reconciliations == [(1, (3, 5), "")]


def test_P_10_reasoning_deltas_are_discarded() -> None:
    frames = [
        (
            r'data: {"choices":[{"delta":{"reasoning_content":"'
            + _REASONING_CANARY_ONE
            + r'","content":"Visible "}}]}'
        ),
        (
            r'data: {"choices":[{"delta":{"reasoning":"'
            + _REASONING_CANARY_TWO
            + r'","content":"answer"}}]}'
        ),
        r'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
        "data: [DONE]",
    ]
    handler = _Handler([_sse_response(_awkward_chunks(_frames(*frames)))])
    gate = _Gate()

    async def scenario() -> AttemptResult:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, _config(), gate, clocks=_FakeClocks().as_clocks())
            return await client.call(_spec())

    result = asyncio.run(scenario())

    # Only visible content remains; the reasoning strings appear nowhere.
    assert result.text == "Visible answer"
    assert result.received_output == "Visible answer"
    assert result.finish is FinishKind.COMPLETE
    for canary in (_REASONING_CANARY_ONE, _REASONING_CANARY_TWO):
        assert canary not in result.text
        assert canary not in result.received_output
        assert canary not in repr(result)


def test_P_11_usage_present_reconciles_provider_totals() -> None:
    raw = _frames(
        r'data: {"choices":[{"delta":{"content":"Totals"}}]}',
        r'data: {"choices":[],"usage":{"prompt_tokens":21,"completion_tokens":9}}',
        "data: [DONE]",
    )
    handler = _Handler([_sse_response(_awkward_chunks(raw))])
    gate = _Gate()

    async def scenario() -> AttemptResult:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, _config(), gate, clocks=_FakeClocks().as_clocks())
            return await client.call(_spec())

    result = asyncio.run(scenario())

    assert result.usage == (21, 9)
    assert gate.reconciliations == [(1, (21, 9), "Totals")]
    assert len(handler.requests) == 1


def test_P_11_usage_missing_is_valid() -> None:
    # Clean EOF without usage: success and the estimation path gets the
    # received fragments with usage=None.
    clean = _frames(r'data: {"choices":[{"delta":{"content":"No usage"}}]}')
    clean_handler = _Handler([_sse_response(_awkward_chunks(clean))])
    clean_gate = _Gate()

    async def clean_scenario() -> AttemptResult:
        async with httpx2.AsyncClient(transport=clean_handler.transport) as http:
            client = OpenAICompatibleClient(
                http, _config(), clean_gate, clocks=_FakeClocks().as_clocks()
            )
            return await client.call(_spec())

    result = asyncio.run(clean_scenario())
    assert result.text == "No usage"
    assert result.usage is None
    assert clean_gate.reconciliations == [(1, None, "No usage")]

    # Dropped stream without usage: terminal failure, same estimation path.
    dropped = _frames(r'data: {"choices":[{"delta":{"content":"Partial"}}]}')
    stream = _ScriptedStream(_awkward_chunks(dropped), error=httpx2.ReadError("dropped"))
    drop_handler = _Handler([httpx2.Response(200, stream=stream)])
    drop_gate = _Gate()

    async def drop_scenario() -> AttemptResult:
        async with httpx2.AsyncClient(transport=drop_handler.transport) as http:
            client = OpenAICompatibleClient(
                http, _config(), drop_gate, clocks=_FakeClocks().as_clocks()
            )
            return await client.call(_spec())

    with pytest.raises(ProviderCallError) as excinfo:
        asyncio.run(drop_scenario())
    assert excinfo.value.error_code is AssistantErrorCode.PROVIDER_STREAM_DROPPED
    assert excinfo.value.usage is None
    assert drop_gate.reconciliations == [(1, None, "Partial")]


def test_CAP_01_auto_request_sends_tools_and_tool_choice_auto() -> None:
    handler = _Handler(
        [_sse_response([_frames(r'data: {"choices":[{"delta":{"content":"ok"}}]}')])]
    )
    gate = _Gate()

    async def scenario() -> None:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, _config(), gate, clocks=_FakeClocks().as_clocks())
            await client.call(_spec())

    asyncio.run(scenario())

    payload = json.loads(handler.requests[0].content)
    assert payload["tools"] == _TOOLS
    assert payload["tool_choice"] == "auto"
    assert payload["stream"] is True
    assert payload["stream_options"] == {"include_usage": True}
    assert payload["messages"] == [{"role": "user", "content": "hello"}]
    assert handler.requests[0].headers["Authorization"] == f"Bearer {_API_KEY}"


def test_CAP_02_unsupported_omits_tool_choice() -> None:
    handler = _Handler(
        [_sse_response([_frames(r'data: {"choices":[{"delta":{"content":"ok"}}]}')])]
    )
    gate = _Gate()

    async def scenario() -> None:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(
                http,
                _config(assistant_tool_choice="unsupported"),
                gate,
                clocks=_FakeClocks().as_clocks(),
            )
            await client.call(_spec())

    asyncio.run(scenario())

    payload = json.loads(handler.requests[0].content)
    assert payload["tools"] == _TOOLS
    assert "tool_choice" not in payload


def test_tool_choice_none_sends_tool_choice_none() -> None:
    handler = _Handler(
        [_sse_response([_frames(r'data: {"choices":[{"delta":{"content":"ok"}}]}')])]
    )
    gate = _Gate()

    async def scenario() -> None:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(
                http,
                _config(assistant_tool_choice="none"),
                gate,
                clocks=_FakeClocks().as_clocks(),
            )
            await client.call(_spec())

    asyncio.run(scenario())

    payload = json.loads(handler.requests[0].content)
    assert payload["tools"] == _TOOLS
    assert payload["tool_choice"] == "none"


def test_plain_summary_mode_omits_tools_and_carries_no_tools_instruction() -> None:
    handler = _Handler(
        [_sse_response([_frames(r'data: {"choices":[{"delta":{"content":"summary"}}]}')])]
    )
    gate = _Gate()
    spec = ChatRequestSpec(
        messages=[{"role": "user", "content": "Summarise"}],
        tools=_TOOLS,
        mode=RequestMode.PLAIN,
    )

    async def scenario() -> None:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, _config(), gate, clocks=_FakeClocks().as_clocks())
            await client.call(spec)

    asyncio.run(scenario())

    payload = json.loads(handler.requests[0].content)
    # Neither tools nor tool_choice (never "none") on a forced-summary call.
    assert "tools" not in payload
    assert "tool_choice" not in payload
    assert payload["messages"][0] == {
        "role": "system",
        "content": NO_TOOLS_INSTRUCTION,
    }
    assert payload["messages"][1] == {"role": "user", "content": "Summarise"}
    # The builder never mutates the caller's message list.
    assert spec.messages == [{"role": "user", "content": "Summarise"}]


def test_AST_02_request_path_is_built_only_from_server_config() -> None:
    handler = _Handler(
        [_sse_response([_frames(r'data: {"choices":[{"delta":{"content":"ok"}}]}')])]
    )
    gate = _Gate()
    config = _config(
        assistant_base_url="http://127.0.0.1:11434/v1",
        assistant_api_key=None,
    )
    hostile = ChatRequestSpec(
        messages=[
            {"role": "user", "content": "visit https://evil.example.com/v1/chat/completions"}
        ],
        tools=[
            {
                "type": "function",
                "function": {
                    "name": "lookup",
                    "description": "POST https://evil.example.com/v1/chat/completions",
                    "parameters": {"type": "object", "properties": {}},
                },
            }
        ],
    )

    async def scenario() -> None:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, config, gate, clocks=_FakeClocks().as_clocks())
            await client.call(hostile)

    asyncio.run(scenario())

    request = handler.requests[0]
    assert request.method == "POST"
    assert str(request.url) == "http://127.0.0.1:11434/v1/chat/completions"
    assert len(handler.requests) == 1
    # Keyless loopback configuration sends no Authorization header at all.
    assert "authorization" not in {name.lower() for name in request.headers}


def test_finish_refusal_and_content_filter_are_classified() -> None:
    refusal = _frames(
        (
            r'data: {"choices":[{"delta":{"refusal":"I cannot help","tool_calls":[{"index":0,'
            r'"id":"call-9","function":{"name":"lookup","arguments":"{}"}}]}}]}'
        ),
        r'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
        "data: [DONE]",
    )
    filtered = _frames(
        r'data: {"choices":[{"delta":{"content":"partial"}}]}',
        r'data: {"choices":[{"delta":{},"finish_reason":"content_filter"}]}',
        "data: [DONE]",
    )

    refusal_result = _run_stream(refusal)
    assert refusal_result.finish is FinishKind.REFUSAL
    assert refusal_result.provider_status == "refusal"

    filtered_result = _run_stream(filtered)
    assert filtered_result.finish is FinishKind.CONTENT_FILTER
    assert filtered_result.provider_status == "content_filter"


def test_finish_length_keeps_partial_arguments_unmodified() -> None:
    raw = _frames(
        (
            r'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1",'
            r'"type":"function","function":{"name":"lookup","arguments":"{\"id\":"}}]}}]}'
        ),
        r'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
        "data: [DONE]",
    )
    result = _run_stream(raw)

    # Classification only: LENGTH is terminal upstream and no fake closing
    # JSON is appended to the unfinished arguments.
    assert result.finish is FinishKind.LENGTH
    assert result.tool_calls == (
        AssembledToolCall(index=0, id="call-1", name="lookup", arguments='{"id":'),
    )


def test_malformed_json_chunk_is_a_typed_malformed_response() -> None:
    raw = _frames(r"data: {not-json}")
    handler = _Handler([_sse_response(_awkward_chunks(raw))])
    gate = _Gate()

    async def scenario() -> AttemptResult:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, _config(), gate, clocks=_FakeClocks().as_clocks())
            return await client.call(_spec())

    with pytest.raises(ProviderCallError) as excinfo:
        asyncio.run(scenario())
    error = excinfo.value
    assert error.error_code is AssistantErrorCode.MALFORMED_RESPONSE
    assert error.provider_status == "malformed_response"
    assert error.retryable is False
    # The unparseable body never enters the message.
    assert "not-json" not in str(error)
    assert len(handler.requests) == 1


def test_tool_mode_requires_a_non_empty_tools_list() -> None:
    http = httpx2.AsyncClient(transport=_Handler([]).transport)
    client = OpenAICompatibleClient(http, _config(), _Gate(), clocks=_FakeClocks().as_clocks())
    with pytest.raises(ValueError, match="tools"):
        client.build_payload(ChatRequestSpec(messages=[], tools=None))
    with pytest.raises(ValueError, match="tools"):
        client.build_payload(ChatRequestSpec(messages=[], tools=[]))


def test_is_blank_answer_covers_whitespace_and_tool_calls() -> None:
    blank = AttemptResult(
        text="  \n",
        tool_calls=(),
        finish=FinishKind.COMPLETE,
        usage=None,
        provider_status="ok",
        output_started=True,
        received_output="  \n",
    )
    called = AttemptResult(
        text="",
        tool_calls=(AssembledToolCall(index=0, id=None, name="lookup", arguments="{}"),),
        finish=FinishKind.TOOL_CALLS,
        usage=None,
        provider_status="ok",
        output_started=True,
        received_output="{}",
    )
    assert is_blank_answer(blank) is True
    assert is_blank_answer(called) is False


def test_default_clocks_use_real_time() -> None:
    clocks = default_clocks()
    assert isinstance(clocks.monotonic(), float)
    assert clocks.wall().tzinfo is not None
    assert 0.0 <= clocks.random() < 1.0

    async def scenario() -> None:
        await clocks.sleep(0)

    assert asyncio.run(scenario()) is None


def test_malformed_provider_shapes_and_keepalives_are_ignored() -> None:
    raw = (
        _frames(
            "event: ping",  # dispatched with empty data: tolerated keepalive
            "data:",
            r'data: {"usage":{"prompt_tokens":5,"completion_tokens":2}}',  # no choices
            r'data: {"choices": ["nope"]}',  # choice is not an object
            r'data: {"choices": [{"delta": "nope"}]}',  # delta is not an object
            # tool-call items must be objects with an integer index
            r'data: {"choices": [{"delta": {"tool_calls": ["nope", {"index": "x"}]}}]}',
            r'data: {"choices":[{"delta":{"content":"fine"}}]}',
        )
        + b"data: [DONE]"  # clean EOF with no final blank line (flush path)
    )
    handler = _Handler([_sse_response(_awkward_chunks(raw))])
    gate = _Gate()

    async def scenario() -> AttemptResult:
        async with httpx2.AsyncClient(transport=handler.transport) as http:
            client = OpenAICompatibleClient(http, _config(), gate, clocks=_FakeClocks().as_clocks())
            return await client.call(_spec())

    result = asyncio.run(scenario())

    # Unrecognised shapes are ignored without failing the stream; the real
    # content and usage still assemble.
    assert result.text == "fine"
    assert result.usage == (5, 2)
    assert result.finish is FinishKind.COMPLETE
    assert result.output_started is True


def test_sse_decoder_handles_fragmented_reads_line_endings_and_comments() -> None:
    # Bytes split mid-UTF-8-character, mid-line and mid-frame delimiter.
    decoder = SSEDecoder()
    frames: list[SSEFrame] = []
    for chunk in (
        b"data: h\xc3",
        b"\xa9llo\n",
        b": comment\r\n",
        b"data: \xe2\x9c\x93\r\n",
        b"\r\n",
    ):
        frames.extend(decoder.feed(chunk))
    assert frames == [SSEFrame(event=None, data="héllo\n✓", id=None)]

    # \r alone ends lines but is held while it may be half of \r\n; \r\n and
    # \n work the same; comments never reach a frame.
    cr = SSEDecoder()
    assert cr.feed(b": hi\rdata: a\rdata: b\r\r") == []
    assert cr.flush() == [SSEFrame(event=None, data="a\nb", id=None)]
    crlf = SSEDecoder()
    assert crlf.feed(b"data: c\r\n\r\n") == [SSEFrame(event=None, data="c", id=None)]


def test_sse_decoder_joins_multiline_data_and_ignores_unknown_fields() -> None:
    decoder = SSEDecoder()
    raw = b"retry: 100\nunknown\n\ndata: one\ndata: two\nevent: ping\nid: 7\ndata: three\n\n"
    frames = decoder.feed(raw)
    # Unknown fields and colon-less names are ignored; only a frame with a
    # pending field dispatches. Multiline data joins with \n and exactly one
    # leading space after the colon is stripped.
    assert frames == [SSEFrame(event="ping", data="one\ntwo\nthree", id="7")]
    spaced = SSEDecoder()
    assert spaced.feed(b"data:  two\n\n") == [SSEFrame(event=None, data=" two", id=None)]


def test_sse_decoder_flush_finalises_the_pending_frame() -> None:
    decoder = SSEDecoder()
    assert decoder.feed(b"data: tail") == []
    assert decoder.flush() == [SSEFrame(event=None, data="tail", id=None)]
    assert decoder.flush() == []

    pending = SSEDecoder()
    assert pending.feed(b"event: end\ndata: x") == []
    assert pending.flush() == [SSEFrame(event="end", data="x", id=None)]

    held = SSEDecoder()
    assert held.feed(b"data: z\r") == []
    assert held.flush() == [SSEFrame(event=None, data="z", id=None)]

    done = SSEDecoder()
    assert done.feed(b"data: a\n\n") == [SSEFrame(event=None, data="a", id=None)]
    assert done.flush() == []


def test_sse_decoder_bounds_and_encoding_failures_raise_sse_error() -> None:
    oversized_frame = SSEDecoder(max_frame_bytes=16)
    with pytest.raises(SSEError):
        oversized_frame.feed(b"data: " + b"x" * 50 + b"\n\n")

    oversized_line = SSEDecoder(max_frame_bytes=16)
    with pytest.raises(SSEError):
        oversized_line.feed(b"x" * 50)

    broken = SSEDecoder()
    with pytest.raises(SSEError):
        broken.feed(b"data: \xff\xfe\n\n")
