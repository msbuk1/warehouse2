"""SSE chat-turn endpoint tests (feature 48 slice 2b3b; AST-01/08/10/11/12).

Every case names its governing rule. The provider is never live: recorded SSE
bytes replay through the existing ``ScriptedHandler``/``httpx2.MockTransport``
(and, for mid-turn cancellation/heartbeat/concurrency cases, an async mock
transport handler that blocks on an ``asyncio.Event`` so the stream stays
open while a second request runs). The database is the real dedicated
PostgreSQL test database through ``make_world``.

Concurrency technique: ``with TestClient(app) as client:`` keeps the app's
event loop on the TestClient portal thread, so ``client.stream("POST", ...)``
in the main thread reads SSE frames incrementally while a
``threading.Thread`` issues the cancel / duplicate request against the same
app. No real provider or long sleep is involved.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import threading
import time
import uuid
from collections.abc import Callable, Iterable, Iterator, Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
import pytest
from anyio.from_thread import BlockingPortal
from pydantic import BaseModel, ConfigDict
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import RateLimitedError
from app.domains.assistant import chat_routes
from app.domains.assistant import engine as assistant_engine
from app.domains.assistant.chat_turns import HISTORY_TURN_WINDOW, history_for
from app.domains.assistant.errors import ERROR_MESSAGES, AssistantErrorCode
from app.domains.assistant.models import (
    AssistantConversation,
    AssistantMessage,
    AssistantUsageCounter,
)
from app.domains.assistant.tools import ToolDefinition
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.platform.models import AuditEvent, IdempotencyKey
from app.tests.assistant.conftest import (
    AssistantWorld,
    WorldFactory,
    request_json,
    sse_response,
    text_frames,
    usage_frames,
    usage_rows,
)
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_user,
    sign_in,
)
from app.tests.masterdata_helpers import idempotency_headers

CHAT_PATH = "/api/v1/assistant/chat"
_TERMINAL_EVENTS = {"message_complete", "error", "cancelled"}


# ---------------------------------------------------------------------------
# SSE, provider and thread helpers
# ---------------------------------------------------------------------------


def _next_frame(lines: Iterator[str]) -> tuple[str, dict[str, Any]] | None:
    """Read one SSE frame from an incrementally consumed line iterator."""

    event: str | None = None
    data_lines: list[str] = []
    for line in lines:
        if line == "":
            if event is not None:
                return event, json.loads("\n".join(data_lines))
            continue
        if line.startswith("event:"):
            event = line[len("event:") :].strip()
        elif line.startswith("data:"):
            data_lines.append(line[len("data:") :].lstrip(" "))
    if event is not None:
        return event, json.loads("\n".join(data_lines))
    return None


def _remaining_frames(lines: Iterator[str]) -> list[tuple[str, dict[str, Any]]]:
    frames: list[tuple[str, dict[str, Any]]] = []
    while True:
        frame = _next_frame(lines)
        if frame is None:
            return frames
        frames.append(frame)


def _parse_lines(lines: Iterable[str]) -> list[tuple[str, dict[str, Any]]]:
    frames: list[tuple[str, dict[str, Any]]] = []
    iterator = iter(lines)
    frames.extend(_remaining_frames(iterator))
    return frames


def _response_frames(response: Any) -> list[tuple[str, dict[str, Any]]]:
    return _parse_lines(response.text.splitlines())


def _text_reply(text_value: str, *, prompt: int = 11, completion: int = 7) -> httpx2.Response:
    return sse_response(*text_frames(text_value), *usage_frames(prompt, completion))


def _tool_call_frames(
    tool_name: str,
    arguments: dict[str, Any],
    call_id: str = "call-1",
    *,
    index: int = 0,
) -> list[str]:
    delta = {
        "choices": [
            {
                "delta": {
                    "tool_calls": [
                        {
                            "index": index,
                            "id": call_id,
                            "type": "function",
                            "function": {
                                "name": tool_name,
                                "arguments": json.dumps(arguments),
                            },
                        }
                    ]
                }
            }
        ]
    }
    return [
        "data: " + json.dumps(delta),
        "data: " + json.dumps({"choices": [{"delta": {}, "finish_reason": "tool_calls"}]}),
    ]


def _tool_reply(
    calls: list[tuple[int, str, str, dict[str, Any]]],
    *,
    prompt: int = 11,
    completion: int = 7,
) -> httpx2.Response:
    frames: list[str] = []
    for index, call_id, tool_name, arguments in calls:
        frames.extend(_tool_call_frames(tool_name, arguments, call_id, index=index)[:-1])
    frames.append(
        "data: " + json.dumps({"choices": [{"delta": {}, "finish_reason": "tool_calls"}]})
    )
    frames.extend(usage_frames(prompt, completion))
    return sse_response(*frames)


class _BlockingProvider:
    """Async mock transport that blocks until its release event or cancellation."""

    def __init__(
        self,
        release: asyncio.Event,
        response_factory: Callable[[], httpx2.Response],
    ) -> None:
        self.release = release
        self._response_factory = response_factory
        self.requests: list[httpx2.Request] = []
        self.started = threading.Event()
        self.cancelled = False

    async def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        self.started.set()
        try:
            await self.release.wait()
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        return self._response_factory()


def _portal(world: AssistantWorld) -> BlockingPortal:
    portal = world.client.portal
    assert portal is not None
    return portal


def _install_blocking_provider(
    world: AssistantWorld,
    response_factory: Callable[[], httpx2.Response],
) -> tuple[_BlockingProvider, asyncio.Event]:
    release = _portal(world).call(asyncio.Event)
    handler = _BlockingProvider(release, response_factory)
    _portal(world).call(world.mock_http.aclose)
    client = httpx2.AsyncClient(transport=httpx2.MockTransport(handler))
    world.app.state.assistant_http = client
    world.mock_http = client
    return handler, release


def _release(world: AssistantWorld, release: asyncio.Event) -> None:
    _portal(world).call(release.set)


def _in_thread(action: Callable[[], Any]) -> Any:
    result: dict[str, Any] = {}

    def run() -> None:
        try:
            result["value"] = action()
        except BaseException as exc:  # pragma: no cover - surfaced below
            result["error"] = exc

    thread = threading.Thread(target=run)
    thread.start()
    thread.join(timeout=10)
    assert not thread.is_alive(), "second request did not finish in time"
    if "error" in result:
        raise result["error"]
    return result.get("value")


def _admin_id(factory: Any) -> uuid.UUID:
    with factory() as session:
        identifier: uuid.UUID = session.execute(
            select(AppUser.id).where(AppUser.login == ADMIN_LOGIN)
        ).scalar_one()
        return identifier


def _messages_for_turn(world: AssistantWorld, turn_id: str) -> list[AssistantMessage]:
    parsed = uuid.UUID(turn_id)
    with world.factory() as session:
        rows = session.execute(
            select(AssistantMessage).where(AssistantMessage.turn_id == parsed)
        ).scalars()
        return list(rows)


def _audit_rows(world: AssistantWorld, action: str) -> list[AuditEvent]:
    with world.factory() as session:
        rows = session.execute(select(AuditEvent).where(AuditEvent.action == action)).scalars()
        return list(rows)


def _audit_json(row: AuditEvent) -> str:
    return json.dumps(
        {column.name: getattr(row, column.name) for column in AuditEvent.__table__.columns},
        default=str,
    )


def _usage_json(row: AssistantUsageCounter) -> str:
    return json.dumps(
        {
            column.name: getattr(row, column.name)
            for column in AssistantUsageCounter.__table__.columns
        },
        default=str,
    )


def _idempotency_json(row: IdempotencyKey) -> str:
    return json.dumps(
        {column.name: getattr(row, column.name) for column in IdempotencyKey.__table__.columns},
        default=str,
    )


class _SearchArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str


class _ReportQueryArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    view: str


class _GetRecordArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    record_type: str
    id: str


def _fake_tool_builder(
    name: str,
    model: type[BaseModel],
    payload: Any,
    calls: list[BaseModel],
) -> Callable[..., ToolDefinition]:
    def build(
        *,
        actor: ActorContext,
        session: Session,
        settings: Settings,
        request_id: str | None = None,
    ) -> ToolDefinition:
        del actor, session, settings, request_id

        async def handler(arguments: BaseModel) -> Any:
            calls.append(arguments)
            return payload

        return ToolDefinition(
            name=name,
            description=f"test-only {name}",
            arguments_model=model,
            handler=handler,
        )

    return build


# ---------------------------------------------------------------------------
# Happy path, gates and persistence
# ---------------------------------------------------------------------------


def test_AST_10_sse_streaming_happy_path_emits_turn_started_tokens_and_message_complete(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    answer = "Hello from the warehouse assistant."
    world = make_world(outcomes=[_text_reply(answer, prompt=11, completion=7)])
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)

    response = world.client.post(
        CHAT_PATH,
        json={"message": "What is in stock?"},
        headers=idempotency_headers("happy-key"),
    )

    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-cache"
    assert response.headers["x-accel-buffering"] == "no"
    frames = _response_frames(response)
    events = [name for name, _ in frames]
    assert events[0] == "turn_started"
    assert events[-1] == "message_complete"
    assert "token" in events
    assert events.index("token") < events.index("message_complete")
    assert not any(name in {"error", "cancelled"} for name in events)
    assert sum(1 for name in events if name in _TERMINAL_EVENTS) == 1

    started = frames[0][1]
    assert started["model"] == "qwen3.5-9b"
    assert started["cloud"] is True
    turn_id = str(started["turn_id"])
    conversation_id = str(started["conversation_id"])
    assert str(uuid.UUID(turn_id)) == turn_id
    assert str(uuid.UUID(conversation_id)) == conversation_id

    tokens = "".join(data["text"] for name, data in frames if name == "token")
    assert tokens == answer
    complete = frames[-1][1]
    assert set(complete["stats"]) == {
        "ttft_ms",
        "tokens_per_sec",
        "llm_calls",
        "prompt_tokens",
        "completion_tokens",
    }
    assert complete["stats"]["llm_calls"] == 1
    assert complete["stats"]["prompt_tokens"] == 11
    assert complete["stats"]["completion_tokens"] == 7

    messages = _messages_for_turn(world, turn_id)
    assert len(messages) == 2
    user_rows = [row for row in messages if row.role == "user"]
    assistant_rows = [row for row in messages if row.role == "assistant"]
    assert len(user_rows) == 1 and user_rows[0].content == "What is in stock?"
    assert len(assistant_rows) == 1
    final_row = assistant_rows[0]
    assert final_row.content == answer
    assert final_row.model == "qwen3.5-9b"
    assert final_row.stats is not None
    assert final_row.stats["llm_calls"] == 1
    assert str(final_row.id) == complete["message_id"]
    assert len(world.handler.requests) == 1

    with world.factory() as session:
        conversation = session.get(AssistantConversation, uuid.UUID(conversation_id))
        assert conversation is not None
        assert str(conversation.owner_user_id) == str(_admin_id(world.factory))
        audits = list(
            session.execute(
                select(AuditEvent).where(AuditEvent.action == "assistant.turn")
            ).scalars()
        )
        assert len(audits) == 1
        audit = audits[0]
        assert audit.actor == ADMIN_LOGIN
        assert audit.entity_type == "assistant_conversation"
        assert audit.entity_id == conversation_id
        after = audit.after_values
        assert after is not None
        assert set(after) == {
            "turn_id",
            "outcome",
            "model",
            "duration_ms",
            "llm_calls",
            "tool_iterations",
            "tool_calls",
            "prompt_tokens",
            "completion_tokens",
            "usage_estimated",
            "provider_status",
            "error_code",
            "message_row_count",
        }
        assert after["turn_id"] == turn_id
        assert after["outcome"] == "completed"
        assert after["model"] == "qwen3.5-9b"
        assert after["llm_calls"] == 1
        assert after["message_row_count"] == 1
        assert answer not in _audit_json(audit)
        assert "What is in stock?" not in _audit_json(audit)

        stored = session.execute(
            select(IdempotencyKey).where(IdempotencyKey.key == "happy-key")
        ).scalar_one()
        assert stored.status_code == 200
        assert stored.response_body is not None
        assert set(stored.response_body) == {
            "turn_id",
            "conversation_id",
            "outcome",
            "message_id",
            "stats",
            "error_code",
        }
        assert stored.response_body["turn_id"] == turn_id
        assert stored.response_body["conversation_id"] == conversation_id
        assert stored.response_body["outcome"] == "completed"
        assert stored.response_body["message_id"] == complete["message_id"]
        assert stored.response_body["error_code"] is None
        assert answer not in _idempotency_json(stored)
        assert "What is in stock?" not in _idempotency_json(stored)


def test_AST_01_chat_without_assistant_use_is_refused_before_any_provider_call(
    make_world: WorldFactory,
    assistant_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        assistant_session,
        login="ast-chat-no-use",
        password="password-123456",
        permission_codes=["dashboard:view"],
    )
    world = make_world()
    sign_in(world.client, platform_engine, "ast-chat-no-use", "password-123456")

    response = world.client.post(
        CHAT_PATH,
        json={"message": "hello"},
        headers=idempotency_headers("no-use-key"),
    )

    assert response.status_code == 403
    body: dict[str, Any] = response.json()
    assert body["error"]["code"] == "forbidden"
    assert body["error"]["details"]["required_scope"] == "assistant:use"
    assert world.handler.requests == []
    with world.factory() as session:
        assert session.execute(select(IdempotencyKey)).scalars().all() == []
        assert session.execute(select(AssistantMessage)).scalars().all() == []


def test_AST_01_disabled_assistant_chat_answers_NOT_CONFIGURED_before_any_provider_call(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world(settings=Settings())
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)

    response = world.client.post(
        CHAT_PATH,
        json={"message": "hello"},
        headers=idempotency_headers("disabled-key"),
    )

    assert response.status_code == 503
    body: dict[str, Any] = response.json()
    assert body["error"]["code"] == "service_unavailable"
    assert body["error"]["details"]["error_code"] == "NOT_CONFIGURED"
    assert world.handler.requests == []
    with world.factory() as session:
        assert session.execute(select(IdempotencyKey)).scalars().all() == []
        assert session.execute(select(AssistantConversation)).scalars().all() == []
        assert session.execute(select(AssistantMessage)).scalars().all() == []


def test_chat_validates_message_and_idempotency_key_before_provider_work(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)

    blank = world.client.post(
        CHAT_PATH,
        json={"message": "   "},
        headers=idempotency_headers("blank-message-key"),
    )
    assert blank.status_code == 422
    missing_key = world.client.post(CHAT_PATH, json={"message": "hello"})
    assert missing_key.status_code == 422
    assert missing_key.json()["error"]["code"] == "unprocessable"
    assert world.handler.requests == []


# ---------------------------------------------------------------------------
# Idempotency: replay, in-progress 409, different payload
# ---------------------------------------------------------------------------


def test_AST_12_idempotent_replay_returns_original_turn_without_provider_call(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    answer = "Replayed answer."
    world = make_world(outcomes=[_text_reply(answer)])
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    headers = idempotency_headers("replay-key")
    payload = {"message": "What is in stock?"}

    first = world.client.post(CHAT_PATH, json=payload, headers=headers)
    assert first.status_code == 200, first.text
    first_frames = _response_frames(first)
    started = first_frames[0][1]
    complete = first_frames[-1][1]
    assert first_frames[-1][0] == "message_complete"
    assert len(world.handler.requests) == 1

    before_usage = usage_rows(world.factory)
    before_usage_ids = {row.id for row in before_usage}
    assert len(before_usage) == 3

    second = world.client.post(CHAT_PATH, json=payload, headers=headers)

    assert second.status_code == 200, second.text
    assert second.headers["content-type"].startswith("text/event-stream")
    replay_frames = _response_frames(second)
    assert [name for name, _ in replay_frames] == ["replay", "message_complete"]
    replay = replay_frames[0][1]
    assert replay["turn_id"] == started["turn_id"]
    assert replay["conversation_id"] == started["conversation_id"]
    assert replay["answer"] == answer
    assert replay["outcome"] == "completed"
    assert replay["stats"]["llm_calls"] == 1
    assert replay["stats"]["prompt_tokens"] == complete["stats"]["prompt_tokens"]
    assert replay_frames[1][1] == complete

    assert len(world.handler.requests) == 1
    after_usage = usage_rows(world.factory)
    assert {row.id for row in after_usage} == before_usage_ids
    assert [
        (row.id, row.reserved_tokens, row.used_tokens, row.reconciled_at) for row in after_usage
    ] == [(row.id, row.reserved_tokens, row.used_tokens, row.reconciled_at) for row in before_usage]
    assert len(_messages_for_turn(world, started["turn_id"])) == 2
    assert len(_audit_rows(world, "assistant.turn")) == 1
    with world.factory() as session:
        stored = session.execute(
            select(IdempotencyKey).where(IdempotencyKey.key == "replay-key")
        ).scalar_one()
        assert stored.status_code == 200
        assert stored.response_body is not None
        assert stored.response_body["outcome"] == "completed"
        assert answer not in _idempotency_json(stored)


def test_AST_12_replay_while_original_running_returns_409_TURN_IN_PROGRESS_with_turn_id(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    handler, release = _install_blocking_provider(world, lambda: _text_reply("Finished."))
    headers = idempotency_headers("in-progress-key")
    payload = {"message": "slow question"}

    with world.client.stream("POST", CHAT_PATH, json=payload, headers=headers) as response:
        assert response.status_code == 200
        lines = response.iter_lines()
        first = _next_frame(lines)
        assert first is not None and first[0] == "turn_started"
        turn_id = first[1]["turn_id"]
        assert handler.started.wait(timeout=3)

        retry = _in_thread(lambda: world.client.post(CHAT_PATH, json=payload, headers=headers))
        assert retry.status_code == 409
        assert retry.headers["content-type"].startswith("application/json")
        body: dict[str, Any] = retry.json()
        assert body["error"]["code"] == "conflict"
        assert body["error"]["details"]["error_code"] == "TURN_IN_PROGRESS"
        assert body["error"]["details"]["turn_id"] == turn_id

        _release(world, release)
        rest = _remaining_frames(lines)

    frames = [first, *rest]
    assert frames[-1][0] == "message_complete"
    assert [name for name, _ in frames].count("message_complete") == 1
    assert len(handler.requests) == 1


def test_AST_12_same_key_different_request_is_rejected(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world(outcomes=[_text_reply("First answer.")])
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    headers = idempotency_headers("same-key")

    first = world.client.post(CHAT_PATH, json={"message": "first"}, headers=headers)
    assert first.status_code == 200, first.text
    assert _response_frames(first)[-1][0] == "message_complete"

    different = world.client.post(
        CHAT_PATH,
        json={"message": "different"},
        headers=headers,
    )
    assert different.status_code == 409
    assert different.headers["content-type"].startswith("application/json")
    body: dict[str, Any] = different.json()
    assert body["error"]["code"] == "conflict"
    assert len(world.handler.requests) == 1
    assert len(_audit_rows(world, "assistant.turn")) == 1
    with world.factory() as session:
        stored = session.execute(
            select(IdempotencyKey).where(IdempotencyKey.key == "same-key")
        ).scalar_one()
        assert stored.response_body is not None
        assert stored.response_body["outcome"] == "completed"
        conversations = session.execute(select(AssistantConversation)).scalars().all()
        assert len(conversations) == 1
        messages = session.execute(select(AssistantMessage)).scalars().all()
        assert len(messages) == 2


# ---------------------------------------------------------------------------
# Cancellation and heartbeat
# ---------------------------------------------------------------------------


def test_AST_10_cancel_mid_turn_stops_server_generation(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    handler, _release_unused = _install_blocking_provider(world, lambda: _text_reply("never"))
    headers = idempotency_headers("cancel-key")

    with world.client.stream(
        "POST", CHAT_PATH, json={"message": "stop me"}, headers=headers
    ) as response:
        assert response.status_code == 200
        lines = response.iter_lines()
        first = _next_frame(lines)
        assert first is not None and first[0] == "turn_started"
        turn_id = first[1]["turn_id"]
        conversation_id = first[1]["conversation_id"]
        assert handler.started.wait(timeout=3)

        cancel = _in_thread(
            lambda: world.client.post(
                f"{CHAT_PATH}/{turn_id}/cancel",
                headers=idempotency_headers("cancel-command-key"),
            )
        )
        assert cancel.status_code == 200, cancel.text
        assert cancel.json() == {"cancelled": True}
        rest = _remaining_frames(lines)

    frames = [first, *rest]
    assert frames[-1] == ("cancelled", {})
    assert any(name == "cancelled" for name, _ in frames)
    assert not any(name in {"message_complete", "error"} for name, _ in frames)
    assert handler.cancelled is True
    assert len(handler.requests) == 1
    registry = world.app.state.assistant_turn_registry
    assert registry.get(uuid.UUID(turn_id)) is None

    rows = _messages_for_turn(world, turn_id)
    assert [row.role for row in rows] == ["user"]
    assert all(row.stats is None for row in rows)
    audits = _audit_rows(world, "assistant.turn")
    assert len(audits) == 1
    assert audits[0].after_values is not None
    assert audits[0].after_values["outcome"] == "cancelled"
    assert audits[0].after_values["error_code"] is None
    assert audits[0].after_values["message_row_count"] == 0
    with world.factory() as session:
        stored = session.execute(
            select(IdempotencyKey).where(IdempotencyKey.key == "cancel-key")
        ).scalar_one()
        assert stored.status_code == 200
        assert stored.response_body is not None
        assert stored.response_body["outcome"] == "cancelled"
        assert stored.response_body["conversation_id"] == conversation_id
        assert stored.response_body["message_id"] is None
        assert stored.response_body["error_code"] is None


def test_AST_10_client_disconnect_finalises_cancelled_turn(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    handler, _release_unused = _install_blocking_provider(world, lambda: _text_reply("never"))
    headers = idempotency_headers("disconnect-key")

    with world.client.stream(
        "POST", CHAT_PATH, json={"message": "I am leaving"}, headers=headers
    ) as response:
        lines = response.iter_lines()
        first = _next_frame(lines)
        assert first is not None and first[0] == "turn_started"
        assert handler.started.wait(timeout=3)

    stored: IdempotencyKey | None = None
    for _ in range(100):
        with world.factory() as session:
            row = session.execute(
                select(IdempotencyKey).where(IdempotencyKey.key == "disconnect-key")
            ).scalar_one()
            session.refresh(row)
            stored = row
            if row.status_code == 200:
                break
        time.sleep(0.02)
    assert stored is not None
    assert stored.status_code == 200
    assert stored.response_body is not None
    assert stored.response_body["outcome"] == "cancelled"
    audits = _audit_rows(world, "assistant.turn")
    assert len(audits) == 1
    assert audits[0].after_values is not None
    assert audits[0].after_values["outcome"] == "cancelled"
    assert handler.cancelled is True


def test_AST_10_cancel_of_unknown_or_finished_turn_id_answers_404(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world(outcomes=[_text_reply("Done.")])
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)

    missing_key = world.client.post(f"{CHAT_PATH}/{uuid.uuid4()}/cancel")
    assert missing_key.status_code == 422

    unknown = world.client.post(
        f"{CHAT_PATH}/{uuid.uuid4()}/cancel", headers=idempotency_headers("unknown-turn-key")
    )
    assert unknown.status_code == 404
    assert unknown.json()["error"]["code"] == "not_found"

    completed = world.client.post(
        CHAT_PATH,
        json={"message": "hello"},
        headers=idempotency_headers("finished-chat-key"),
    )
    frames = _response_frames(completed)
    assert frames[-1][0] == "message_complete"
    turn_id = frames[0][1]["turn_id"]

    finished = world.client.post(
        f"{CHAT_PATH}/{turn_id}/cancel", headers=idempotency_headers("finished-cancel-key")
    )
    assert finished.status_code == 404
    assert finished.json()["error"]["code"] == "not_found"
    assert len(world.handler.requests) == 1


def test_AST_10_heartbeat_event_emitted_while_provider_is_slow(
    make_world: WorldFactory,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(chat_routes, "HEARTBEAT_SECONDS", 0.05)
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    handler, release = _install_blocking_provider(world, lambda: _text_reply("Slow answer."))

    frames: list[tuple[str, dict[str, Any]]] = []
    with world.client.stream(
        "POST",
        CHAT_PATH,
        json={"message": "slow please"},
        headers=idempotency_headers("heartbeat-key"),
    ) as response:
        assert response.status_code == 200
        lines = response.iter_lines()
        first = _next_frame(lines)
        assert first is not None
        frames.append(first)
        assert handler.started.wait(timeout=3)
        while True:
            frame = _next_frame(lines)
            assert frame is not None
            frames.append(frame)
            if frame[0] == "heartbeat":
                break
            assert len(frames) < 30
        assert frames[-1] == ("heartbeat", {})
        _release(world, release)
        frames.extend(_remaining_frames(lines))

    events = [name for name, _ in frames]
    assert events[0] == "turn_started"
    assert events[-1] == "message_complete"
    assert events.count("heartbeat") >= 1
    assert events.index("heartbeat") < events.index("message_complete")
    assert len(handler.requests) == 1


# ---------------------------------------------------------------------------
# Ownership isolation and history selection
# ---------------------------------------------------------------------------


def test_AST_08_conversation_isolation_between_actors(
    make_world: WorldFactory,
    assistant_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        assistant_session,
        login="ast-chat-other",
        password="password-123456",
        permission_codes=["assistant:use"],
    )
    owner_world = make_world(outcomes=[_text_reply("Owner answer.")])
    sign_in(owner_world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    first = owner_world.client.post(
        CHAT_PATH,
        json={"message": "owner question"},
        headers=idempotency_headers("owner-chat-key"),
    )
    first_frames = _response_frames(first)
    assert first_frames[-1][0] == "message_complete"
    conversation_id = first_frames[0][1]["conversation_id"]
    turn_id = first_frames[0][1]["turn_id"]
    assert len(owner_world.handler.requests) == 1

    other_world = make_world()
    sign_in(other_world.client, platform_engine, "ast-chat-other", "password-123456")
    foreign_chat = other_world.client.post(
        CHAT_PATH,
        json={"conversation_id": conversation_id, "message": "peek"},
        headers=idempotency_headers("foreign-chat-key"),
    )
    assert foreign_chat.status_code == 404
    assert foreign_chat.json()["error"]["code"] == "not_found"
    assert other_world.handler.requests == []

    async def _make_dummy() -> asyncio.Task[None]:
        return asyncio.create_task(asyncio.sleep(30))

    async def _stop_task(task: asyncio.Task[None]) -> None:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task

    dummy_task = _portal(owner_world).call(_make_dummy)
    registry = owner_world.app.state.assistant_turn_registry
    registry.register(uuid.UUID(turn_id), dummy_task)
    sign_in(owner_world.client, platform_engine, "ast-chat-other", "password-123456")
    foreign_cancel = owner_world.client.post(
        f"{CHAT_PATH}/{turn_id}/cancel",
        headers=idempotency_headers("foreign-cancel-key"),
    )
    assert foreign_cancel.status_code == 404
    assert foreign_cancel.json()["error"]["code"] == "not_found"
    assert registry.get(uuid.UUID(turn_id)) is dummy_task
    assert not dummy_task.done()
    assert not dummy_task.cancelling()
    _portal(owner_world).call(_stop_task, dummy_task)
    registry.discard(uuid.UUID(turn_id))

    with owner_world.factory() as session:
        count = session.execute(
            select(func.count())
            .select_from(AssistantMessage)
            .where(AssistantMessage.conversation_id == uuid.UUID(conversation_id))
        ).scalar_one()
        assert count == 2


def test_AST_08_later_prompts_send_only_user_messages_and_final_answers(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world(outcomes=[_text_reply("Current answer.")])
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    owner = _admin_id(world.factory)
    seeded_at = datetime(2026, 1, 1, tzinfo=UTC)
    with world.factory() as session:
        conversation = AssistantConversation(owner_user_id=owner)
        session.add(conversation)
        session.flush()
        prior_turn = uuid.uuid4()
        session.add_all(
            [
                AssistantMessage(
                    conversation_id=conversation.id,
                    turn_id=prior_turn,
                    role="user",
                    content="prior user question",
                    created_at=seeded_at,
                ),
                AssistantMessage(
                    conversation_id=conversation.id,
                    turn_id=prior_turn,
                    role="assistant",
                    content="calling tool",
                    tool_calls=[
                        {
                            "id": "old-call-1",
                            "type": "function",
                            "function": {
                                "name": "search_all",
                                "arguments": json.dumps({"query": "OLD-TOOL-ARG-CANARY"}),
                            },
                        }
                    ],
                    created_at=seeded_at + timedelta(milliseconds=10),
                ),
                AssistantMessage(
                    conversation_id=conversation.id,
                    turn_id=prior_turn,
                    role="tool",
                    content="OLD-TOOL-RESULT-CANARY",
                    tool_call_id="old-call-1",
                    created_at=seeded_at + timedelta(milliseconds=20),
                ),
                AssistantMessage(
                    conversation_id=conversation.id,
                    turn_id=prior_turn,
                    role="assistant",
                    content="prior final answer",
                    model="qwen3.5-9b",
                    stats={"llm_calls": 1},
                    created_at=seeded_at + timedelta(milliseconds=30),
                ),
            ]
        )
        session.commit()
        conversation_id = str(conversation.id)

    response = world.client.post(
        CHAT_PATH,
        json={"conversation_id": conversation_id, "message": "current question"},
        headers=idempotency_headers("history-key"),
    )
    assert response.status_code == 200, response.text
    frames = _response_frames(response)
    assert frames[0][1]["conversation_id"] == conversation_id
    assert frames[-1][0] == "message_complete"

    assert len(world.handler.requests) == 1
    payload = request_json(world.handler.requests[0])
    messages = payload["messages"]
    assert [message["role"] for message in messages] == [
        "system",
        "user",
        "assistant",
        "user",
    ]
    assert messages[1] == {"role": "user", "content": "prior user question"}
    assert messages[2] == {"role": "assistant", "content": "prior final answer"}
    assert messages[3] == {"role": "user", "content": "current question"}
    serialised = json.dumps(payload, default=str)
    for forbidden in (
        "OLD-TOOL-ARG-CANARY",
        "OLD-TOOL-RESULT-CANARY",
        "old-call-1",
        "calling tool",
    ):
        assert forbidden not in serialised


def test_AST_08_history_window_uses_only_the_newest_20_complete_turns(
    assistant_session: Session,
) -> None:
    owner = assistant_session.execute(
        select(AppUser.id).where(AppUser.login == ADMIN_LOGIN)
    ).scalar_one()
    base = datetime(2026, 1, 1, tzinfo=UTC)
    conversation = AssistantConversation(owner_user_id=owner)
    assistant_session.add(conversation)
    assistant_session.flush()
    for index in range(HISTORY_TURN_WINDOW + 1):
        stamp = base + timedelta(seconds=index)
        turn_id = uuid.uuid4()
        assistant_session.add_all(
            [
                AssistantMessage(
                    conversation_id=conversation.id,
                    turn_id=turn_id,
                    role="user",
                    content=f"question-{index}",
                    created_at=stamp,
                ),
                AssistantMessage(
                    conversation_id=conversation.id,
                    turn_id=turn_id,
                    role="assistant",
                    content="calling tool",
                    tool_calls=[
                        {
                            "id": f"call-{index}",
                            "type": "function",
                            "function": {"name": "search_all", "arguments": "{}"},
                        }
                    ],
                    created_at=stamp + timedelta(milliseconds=100),
                ),
                AssistantMessage(
                    conversation_id=conversation.id,
                    turn_id=turn_id,
                    role="tool",
                    content=f"tool-result-{index}",
                    tool_call_id=f"call-{index}",
                    created_at=stamp + timedelta(milliseconds=200),
                ),
                AssistantMessage(
                    conversation_id=conversation.id,
                    turn_id=turn_id,
                    role="assistant",
                    content=f"answer-{index}",
                    created_at=stamp + timedelta(milliseconds=300),
                ),
            ]
        )
    assistant_session.commit()
    conversation_id = conversation.id

    history = history_for(assistant_session, conversation_id)

    assert len(history) == HISTORY_TURN_WINDOW * 2
    assert [message.role for message in history[:2]] == ["user", "assistant"]
    contents = [message.content for message in history]
    assert "question-0" not in contents
    assert "answer-0" not in contents
    assert "question-1" in contents
    assert f"answer-{HISTORY_TURN_WINDOW}" in contents
    assert not any("tool-result" in content or content == "calling tool" for content in contents)


# ---------------------------------------------------------------------------
# Metadata-only records (AST-08) and rate-limit denial (AST-11)
# ---------------------------------------------------------------------------


def test_AST_08_metadata_only_turn_audit_usage_and_idempotency(
    make_world: WorldFactory,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    prompt_canary = "CANARY-USER-PROMPT-4b1e7a"
    query_canary = "CANARY-TOOL-ARG-9d2c83"
    result_canary = "CANARY-TOOL-RESULT-77ee"
    answer_canary = "CANARY-FINAL-ANSWER-5a10"
    calls: list[BaseModel] = []
    unused_calls: list[BaseModel] = []
    monkeypatch.setattr(
        assistant_engine,
        "search_all_tool",
        _fake_tool_builder(
            "search_all",
            _SearchArguments,
            {"results": [{"record_type": "product", "name": result_canary}], "count": 1},
            calls,
        ),
    )
    monkeypatch.setattr(
        assistant_engine,
        "run_report_query_tool",
        _fake_tool_builder(
            "run_report_query",
            _ReportQueryArguments,
            {"views": [], "truncated": False},
            unused_calls,
        ),
    )
    monkeypatch.setattr(
        assistant_engine,
        "get_record_tool",
        _fake_tool_builder(
            "get_record",
            _GetRecordArguments,
            {"fields": {}},
            unused_calls,
        ),
    )
    world = make_world(
        outcomes=[
            _tool_reply([(0, "call-1", "search_all", {"query": query_canary})]),
            _text_reply(answer_canary),
        ]
    )
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)

    response = world.client.post(
        CHAT_PATH,
        json={"message": f"Please search for {prompt_canary}"},
        headers=idempotency_headers("metadata-key"),
    )
    assert response.status_code == 200, response.text
    frames = _response_frames(response)
    assert frames[-1][0] == "message_complete"
    turn_id = frames[0][1]["turn_id"]
    assert len(calls) == 1
    assert calls[0].model_dump() == {"query": query_canary}

    with world.factory() as session:
        rows = list(
            session.execute(
                select(AssistantMessage).where(AssistantMessage.turn_id == uuid.UUID(turn_id))
            ).scalars()
        )
        user_rows = [row for row in rows if row.role == "user"]
        assistant_rows = [row for row in rows if row.role == "assistant"]
        tool_rows = [row for row in rows if row.role == "tool"]
        assert len(user_rows) == 1
        assert prompt_canary in user_rows[0].content
        final_rows = [row for row in assistant_rows if row.stats is not None]
        assert len(final_rows) == 1
        assert final_rows[0].content == answer_canary
        tool_call_rows = [row for row in assistant_rows if row.tool_calls is not None]
        assert len(tool_call_rows) == 1
        assert query_canary in json.dumps(tool_call_rows[0].tool_calls)
        assert len(tool_rows) == 1
        assert result_canary in tool_rows[0].content

        audits = list(session.execute(select(AuditEvent)).scalars())
        assert any(row.action == "assistant.turn" for row in audits)
        for audit_row in audits:
            serialised = _audit_json(audit_row)
            for canary in (prompt_canary, query_canary, result_canary, answer_canary):
                assert canary not in serialised

        usage = list(session.execute(select(AssistantUsageCounter)).scalars())
        assert usage
        for usage_row in usage:
            serialised = _usage_json(usage_row)
            for canary in (prompt_canary, query_canary, result_canary, answer_canary):
                assert canary not in serialised

        stored = session.execute(
            select(IdempotencyKey).where(IdempotencyKey.key == "metadata-key")
        ).scalar_one()
        assert stored.status_code == 200
        assert stored.response_body is not None
        assert stored.response_body["outcome"] == "completed"
        serialised_stored = _idempotency_json(stored)
        for canary in (prompt_canary, query_canary, result_canary, answer_canary):
            assert canary not in serialised_stored


class _RateLimitedGate:
    """Usage-gate stand-in whose first reservation is denied (AST-11)."""

    def __init__(self) -> None:
        self.before_calls = 0
        self.after_calls: list[object] = []

    async def before_attempt(self, *, call_kind: str, payload: Mapping[str, Any]) -> object:
        del call_kind, payload
        self.before_calls += 1
        raise RateLimitedError()

    async def after_attempt(
        self, token: object, *, usage: tuple[int, int] | None, received_output: str
    ) -> None:
        del usage, received_output
        self.after_calls.append(token)


def test_AST_11_rate_limit_denial_reaches_the_stream_as_error_event(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    gate = _RateLimitedGate()
    world.app.state.assistant_usage_gate = gate

    response = world.client.post(
        CHAT_PATH,
        json={"message": "rate limited please"},
        headers=idempotency_headers("rate-limit-key"),
    )

    assert response.status_code == 200, response.text
    frames = _response_frames(response)
    assert frames[0][0] == "turn_started"
    assert frames[-1][0] == "error"
    error = frames[-1][1]
    assert error["code"] == "RATE_LIMITED"
    assert error["message"] == ERROR_MESSAGES[AssistantErrorCode.RATE_LIMITED]
    assert error["retryable"] is True
    assert not any(name == "message_complete" for name, _ in frames)
    assert gate.before_calls == 1
    assert gate.after_calls == []
    assert world.handler.requests == []
    assert usage_rows(world.factory) == []
    assert len(_audit_rows(world, "assistant.turn")) == 1
    assert _audit_rows(world, "assistant.turn")[0].after_values is not None
    after = _audit_rows(world, "assistant.turn")[0].after_values
    assert after is not None
    assert after["outcome"] == "failed"
    assert after["error_code"] == "RATE_LIMITED"
    with world.factory() as session:
        stored = session.execute(
            select(IdempotencyKey).where(IdempotencyKey.key == "rate-limit-key")
        ).scalar_one()
        assert stored.status_code == 200
        assert stored.response_body is not None
        assert stored.response_body["outcome"] == "failed"
        assert stored.response_body["error_code"] == "RATE_LIMITED"
        assert stored.response_body["message_id"] is None


def test_AST_12_replay_after_cancel_emits_replay_then_cancelled(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    handler, _release_unused = _install_blocking_provider(world, lambda: _text_reply("never"))
    headers = idempotency_headers("replay-cancel-key")

    with world.client.stream(
        "POST", CHAT_PATH, json={"message": "cancel then replay"}, headers=headers
    ) as response:
        lines = response.iter_lines()
        first = _next_frame(lines)
        assert first is not None and first[0] == "turn_started"
        turn_id = first[1]["turn_id"]
        conversation_id = first[1]["conversation_id"]
        assert handler.started.wait(timeout=3)
        cancel = _in_thread(
            lambda: world.client.post(
                f"{CHAT_PATH}/{turn_id}/cancel",
                headers=idempotency_headers("replay-cancel-command-key"),
            )
        )
        assert cancel.status_code == 200
        rest = _remaining_frames(lines)
    assert rest[-1] == ("cancelled", {})

    usage_before = usage_rows(world.factory)
    usage_before_state = [
        (row.id, row.reserved_tokens, row.used_tokens, row.reconciled_at) for row in usage_before
    ]
    audit_before = _audit_rows(world, "assistant.turn")
    assert len(audit_before) == 1
    messages_before = _messages_for_turn(world, turn_id)

    replay = world.client.post(CHAT_PATH, json={"message": "cancel then replay"}, headers=headers)
    assert replay.status_code == 200, replay.text
    assert replay.headers["content-type"].startswith("text/event-stream")
    replay_frames = _response_frames(replay)
    assert [name for name, _ in replay_frames] == ["replay", "cancelled"]
    replay_data = replay_frames[0][1]
    assert replay_data["turn_id"] == turn_id
    assert replay_data["conversation_id"] == conversation_id
    assert replay_data["outcome"] == "cancelled"
    assert replay_data["answer"] is None
    assert replay_data["stats"] == {}
    assert replay_frames[1] == ("cancelled", {})

    assert len(handler.requests) == 1
    usage_after = usage_rows(world.factory)
    assert [
        (row.id, row.reserved_tokens, row.used_tokens, row.reconciled_at) for row in usage_after
    ] == usage_before_state
    assert len(_audit_rows(world, "assistant.turn")) == 1
    assert len(_messages_for_turn(world, turn_id)) == len(messages_before)
