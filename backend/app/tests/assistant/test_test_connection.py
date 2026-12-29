"""Test connection checks (feature 48, CAP-03) and call-site accounting.

Every provider attempt shown here reserves and reconciles real
``assistant_usage_counter`` rows (AST-11); the streams are recorded SSE bytes
replayed through the scripted transport — no live model. Failures carry typed
``AssistantErrorCode`` values and details written by us; raw provider bodies
never appear in the result. Test connection is an X-10 write: every POST
carries an actor-scoped ``Idempotency-Key``, and the idempotency tests prove a
replay returns the recorded result without repeating provider work.
"""

from __future__ import annotations

import json
import threading
import uuid
from collections.abc import Sequence
from typing import Any

import httpx2
import pytest
from pydantic import BaseModel, SecretStr
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.domains.assistant.provider import NO_TOOLS_INSTRUCTION
from app.domains.assistant.tools import PROBE_TOOL_NAME
from app.domains.platform.idempotency import (
    IdempotencyReplay,
    IdempotencyService,
    fingerprint_request,
)
from app.domains.platform.models import IdempotencyKey
from app.tests.assistant.conftest import (
    AssistantWorld,
    WorldFactory,
    assistant_settings,
    request_json,
    sse_response,
    text_frames,
    tool_call_frames,
    usage_frames,
    usage_rows,
    user_id_for,
)
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, sign_in
from app.tests.masterdata_helpers import idempotency_headers

TEST_CONNECTION_PATH = "/api/v1/assistant/admin/test-connection"
_CANARY_KEY = "sk-canary-8f3a2b1c4d5e-XYZW"
_MUST_NOT_RUN_NOTE = "must-not-run-note-5c1e7a"
_CANARY_BODY = "canary-provider-body-4b2f91"
_CANARY_HEADER = "canary-provider-header-8d3c22"
_CANARY_STREAM = "canary-stream-text-6a9e15"
_CANARY_TOOL_ARG = "canary-tool-argument-3f7b04"


def _probe_stream() -> httpx2.Response:
    return sse_response(*tool_call_frames(note="checking"), *usage_frames())


def _summary_stream() -> httpx2.Response:
    return sse_response(*text_frames("All good."), *usage_frames(8, 3))


def _refusal_stream_with_probe_call() -> httpx2.Response:
    """A refusal finish that nevertheless assembles a probe tool call."""

    delta = {
        "choices": [
            {
                "delta": {
                    "refusal": "I cannot help with that.",
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "call-9",
                            "type": "function",
                            "function": {
                                "name": PROBE_TOOL_NAME,
                                "arguments": json.dumps({"note": _MUST_NOT_RUN_NOTE}),
                            },
                        }
                    ],
                }
            }
        ]
    }
    return sse_response(
        "data: " + json.dumps(delta),
        "data: " + json.dumps({"choices": [{"delta": {}, "finish_reason": "stop"}]}),
        *usage_frames(),
    )


def _signed_in_world(
    make_world: WorldFactory,
    platform_engine: Engine,
    *,
    outcomes: Sequence[Any] = (),
    **settings: Any,
) -> AssistantWorld:
    world = make_world(settings=assistant_settings(**settings), outcomes=outcomes)
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    return world


def _audit_count(factory: sessionmaker[Session]) -> int:
    """Count the test-connection audit events written so far."""

    with factory() as session:
        count: int = session.execute(
            text("SELECT count(*) FROM audit_event WHERE action = 'assistant.test_connection'")
        ).scalar_one()
    return count


def test_CAP_03_reachability_and_auth_failures_are_distinguished(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    unreachable = _signed_in_world(
        make_world,
        platform_engine,
        outcomes=[httpx2.ConnectError("connection refused")] * 3,
        assistant_api_key=SecretStr(_CANARY_KEY),
    )

    response = unreachable.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())

    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    assert body["reachable"] is False
    assert body["auth_ok"] is False
    assert body["tool_calling"] is False
    assert body["forced_summary"] is False
    failures = {item["check"]: item for item in body["failures"]}
    assert failures["reachability"]["error_code"] == "PROVIDER_UNREACHABLE"
    assert failures["authentication"]["error_code"] is None
    assert "not checked" in failures["authentication"]["detail"].lower()
    assert failures["tool_calling"]["error_code"] is None
    assert failures["forced_summary"]["error_code"] is None
    assert _CANARY_KEY not in response.text
    assert len(unreachable.handler.requests) == 3

    rejected = _signed_in_world(
        make_world,
        platform_engine,
        outcomes=[httpx2.Response(401, content=b'{"error": "decoy provider body"}')],
    )

    response = rejected.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["reachable"] is True
    assert body["auth_ok"] is False
    assert body["tool_calling"] is False
    assert body["forced_summary"] is False
    failures = {item["check"]: item for item in body["failures"]}
    assert "reachability" not in failures
    assert failures["authentication"]["error_code"] == "PROVIDER_AUTH"
    assert failures["tool_calling"]["error_code"] is None
    assert failures["forced_summary"]["error_code"] is None
    assert _CANARY_KEY not in response.text


@pytest.mark.parametrize("tool_choice", ["auto", "unsupported", "none"])
def test_CAP_03_successful_tool_calling_and_forced_summary(
    make_world: WorldFactory,
    platform_engine: Engine,
    tool_choice: str,
) -> None:
    if tool_choice == "none":
        outcomes: list[Any] = [
            sse_response(*text_frames("All good."), *usage_frames()),
            _summary_stream(),
        ]
    else:
        outcomes = [_probe_stream(), _summary_stream()]
    world = _signed_in_world(
        make_world,
        platform_engine,
        outcomes=outcomes,
        assistant_tool_choice=tool_choice,
    )

    response = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())

    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    assert body["reachable"] is True
    assert body["auth_ok"] is True
    assert body["tool_calling"] is True
    assert body["forced_summary"] is True
    assert body["tool_choice"] == tool_choice
    assert body["failures"] == []
    assert len(world.handler.requests) == 2

    probe_request = request_json(world.handler.requests[0])
    assert "tools" in probe_request
    probe_tools = {tool["function"]["name"] for tool in probe_request["tools"]}
    assert probe_tools == {PROBE_TOOL_NAME}
    if tool_choice == "auto":
        assert probe_request["tool_choice"] == "auto"
    elif tool_choice == "unsupported":
        assert "tool_choice" not in probe_request
    else:
        assert probe_request["tool_choice"] == "none"

    summary_request = request_json(world.handler.requests[1])
    assert "tools" not in summary_request
    assert "tool_choice" not in summary_request
    assert summary_request["messages"][0] == {
        "role": "system",
        "content": NO_TOOLS_INSTRUCTION,
    }


def test_CAP_03_every_attempt_reserves_and_reconciles(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    # One transient 500 before the probe succeeds: every attempt — including
    # the client's internal retry — must reserve before and reconcile after.
    world = _signed_in_world(
        make_world,
        platform_engine,
        outcomes=[
            httpx2.Response(500, content=b"transient provider failure"),
            _probe_stream(),
            _summary_stream(),
        ],
    )

    response = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())

    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    assert body["failures"] == []

    actor_id = user_id_for(world.factory, ADMIN_LOGIN)
    rows = usage_rows(world.factory)
    assert rows
    assert all(row.reconciled_at is not None for row in rows)
    minute_rows = [row for row in rows if row.window_kind == "minute"]
    actor_day_rows = [row for row in rows if row.window_kind == "day" and row.scope_id == actor_id]
    company_day_rows = [row for row in rows if row.window_kind == "day" and row.scope_id is None]
    # Three provider attempts: the 500 probe, the successful probe, the summary.
    assert len(minute_rows) == 3
    assert all(row.used_tokens == 1 for row in minute_rows)
    assert len(actor_day_rows) == 3
    assert len(company_day_rows) == 3
    assert all(row.used_tokens is not None and row.used_tokens > 0 for row in actor_day_rows)
    assert all(row.used_tokens is not None and row.used_tokens > 0 for row in company_day_rows)


def test_CAP_03_blank_summary_fails_with_blank_answer(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = _signed_in_world(
        make_world,
        platform_engine,
        outcomes=[_probe_stream(), sse_response(*text_frames("   "), *usage_frames())],
    )

    response = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())

    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    assert body["forced_summary"] is False
    failures = [item for item in body["failures"] if item["check"] == "forced_summary"]
    assert len(failures) == 1
    assert failures[0]["error_code"] == "BLANK_ANSWER"
    assert failures[0]["detail"]
    assert body["tool_calling"] is True


def test_CAP_03_tool_call_missing_is_typed(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = _signed_in_world(
        make_world,
        platform_engine,
        outcomes=[
            sse_response(*text_frames("Everything is fine."), *usage_frames()),
            _summary_stream(),
        ],
    )

    response = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())

    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    assert body["reachable"] is True
    assert body["auth_ok"] is True
    assert body["tool_calling"] is False
    assert body["forced_summary"] is True
    failures = {item["check"]: item for item in body["failures"]}
    assert failures["tool_calling"]["error_code"] == "TOOL_CALL_MISSING"


def test_AST_03_refusal_with_tool_call_executes_no_tool(
    make_world: WorldFactory,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A refusal carrying a tool call short-circuits before dispatch (AST-03).

    The finish classification alone is proven at stream level in
    test_provider_stream.py. This proves the service-level guarantee behind
    "no tool from a refused or discarded turn executes": the typed refusal
    outcome, ZERO probe handler executions and no tool evidence in the result.
    """

    executions: list[BaseModel] = []

    async def counting_handler(arguments: BaseModel) -> dict[str, bool]:
        executions.append(arguments)
        return {"ok": True}

    # The probe definition resolves its handler at call time, so this spy
    # counts every real dispatch attempt through the service's tool path.
    monkeypatch.setattr("app.domains.assistant.tools._probe_handler", counting_handler)

    world = _signed_in_world(
        make_world,
        platform_engine,
        outcomes=[_refusal_stream_with_probe_call(), _summary_stream()],
    )

    response = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())

    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    assert body["reachable"] is True
    assert body["auth_ok"] is True
    assert body["tool_calling"] is False
    assert body["forced_summary"] is True
    failures = {item["check"]: item for item in body["failures"]}
    assert failures["tool_calling"]["error_code"] == "PROVIDER_REFUSED"
    assert executions == []
    # No tool evidence in the result: neither the tool name nor the model's
    # note from the discarded call may appear in the response.
    assert PROBE_TOOL_NAME not in response.text
    assert _MUST_NOT_RUN_NOTE not in response.text
    assert len(world.handler.requests) == 2


def test_AST_11_test_connection_denial_returns_budget_errors(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    budget = _signed_in_world(make_world, platform_engine, assistant_daily_token_budget=1)

    response = budget.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())

    assert response.status_code == 429
    body: dict[str, Any] = response.json()
    assert body["error"]["code"] == "budget_exhausted"
    assert body["error"]["details"]["error_code"] == "BUDGET_EXHAUSTED"
    assert budget.handler.requests == []

    rate = _signed_in_world(make_world, platform_engine, assistant_rate_limit_per_minute=1)
    rate.coordinator.reserve(
        actor_id=user_id_for(rate.factory, ADMIN_LOGIN),
        estimated_tokens=10,
        call_kind="initial",
    )

    response = rate.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())

    assert response.status_code == 429
    body = response.json()
    assert body["error"]["code"] == "rate_limited"
    assert body["error"]["details"]["error_code"] == "RATE_LIMITED"
    assert rate.handler.requests == []


# ---------------------------------------------------------------------------
# Idempotency (X-10): the house mechanism, reused unchanged.
# ---------------------------------------------------------------------------


def test_X_10_test_connection_requires_an_idempotency_key(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    """Test connection is an X-10 write and refuses to run keyless."""

    world = _signed_in_world(
        make_world, platform_engine, outcomes=[_probe_stream(), _summary_stream()]
    )

    response = world.client.post(TEST_CONNECTION_PATH)

    assert response.status_code == 422
    body: dict[str, Any] = response.json()
    assert body["error"]["code"] == "unprocessable"
    assert "Idempotency-Key" in body["error"]["message"]
    assert world.handler.requests == []


def test_X_10_completed_replay_returns_the_original_result_without_new_work(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    """Same actor, key and fingerprint replay the stored result (X-10).

    The replay must bring ZERO second provider calls, ZERO new reservations
    and ZERO duplicate audit events.
    """

    world = _signed_in_world(
        make_world, platform_engine, outcomes=[_probe_stream(), _summary_stream()]
    )
    key = str(uuid.uuid4())

    first = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers(key))

    assert first.status_code == 200, first.text
    assert first.json()["failures"] == []
    calls_after_first = len(world.handler.requests)
    audit_after_first = _audit_count(world.factory)
    usage_after_first = len(usage_rows(world.factory))

    replay = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers(key))

    assert replay.status_code == 200
    assert replay.json() == first.json()
    assert calls_after_first == 2
    assert len(world.handler.requests) == calls_after_first
    assert len(usage_rows(world.factory)) == usage_after_first
    assert audit_after_first == 1
    assert _audit_count(world.factory) == audit_after_first


def test_X_10_changed_fingerprint_conflicts_before_any_work(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    """The same key with a different request fingerprint is a conflict (X-10).

    The query string is part of the house fingerprint, so a drifted URL is
    rejected before any provider work happens.
    """

    world = _signed_in_world(
        make_world, platform_engine, outcomes=[_probe_stream(), _summary_stream()]
    )
    key = str(uuid.uuid4())

    first = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers(key))
    assert first.status_code == 200, first.text

    drifted = world.client.post(f"{TEST_CONNECTION_PATH}?drift=1", headers=idempotency_headers(key))

    assert drifted.status_code == 409
    body: dict[str, Any] = drifted.json()
    assert body["error"]["code"] == "conflict"
    assert "different payload" in body["error"]["message"]
    assert len(world.handler.requests) == 2
    assert _audit_count(world.factory) == 1


def test_X_10_in_progress_duplicate_conflicts_without_new_work(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    """A committed-but-uncompleted reservation conflicts as 409 (X-10).

    That is the house mechanism's in-progress story: ``IdempotencyInProgress``
    becomes the house ``409 conflict`` envelope — no TURN_IN_PROGRESS variant
    is needed here because X-10 already defines the behaviour. The visible
    in-progress state is what a crash between reserve and complete leaves
    behind; a duplicate arriving while the original transaction is still open
    instead waits on the unique key and replays (see the concurrency test).
    """

    world = _signed_in_world(
        make_world, platform_engine, outcomes=[_probe_stream(), _summary_stream()]
    )
    key = str(uuid.uuid4())
    with world.factory() as session, session.begin():
        session.add(
            IdempotencyKey(
                key=key,
                actor_id=user_id_for(world.factory, ADMIN_LOGIN),
                request_fingerprint=fingerprint_request("POST", TEST_CONNECTION_PATH, b""),
                method="POST",
                path=TEST_CONNECTION_PATH,
                status_code=None,
                response_body=None,
            )
        )

    response = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers(key))

    assert response.status_code == 409
    body: dict[str, Any] = response.json()
    assert body["error"]["code"] == "conflict"
    assert "still being processed" in body["error"]["message"]
    assert world.handler.requests == []


def test_X_10_concurrent_identical_submissions_execute_once(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    """One reservation wins the unique key; the loser replays it (X-10).

    What the house mechanism actually guarantees under concurrency: the
    globally unique key lets only one transaction reserve — the loser's
    insert waits on the winner's and converts to a replay of the stored
    result, never a second reservation. Real PostgreSQL sessions and
    barrier-started threads, the usage suite's concurrency pattern.
    """

    world = _signed_in_world(make_world, platform_engine)
    actor_id = user_id_for(world.factory, ADMIN_LOGIN)
    key = str(uuid.uuid4())
    barrier = threading.Barrier(2)
    wins: list[uuid.UUID] = []
    replays: list[IdempotencyReplay] = []
    errors: list[Exception] = []
    outcome_lock = threading.Lock()

    def worker() -> None:
        barrier.wait()
        try:
            with world.factory() as session:
                service = IdempotencyService(session)
                try:
                    reservation = service.reserve(
                        key=key,
                        method="POST",
                        path=TEST_CONNECTION_PATH,
                        body=b"",
                        actor_id=actor_id,
                    )
                except IdempotencyReplay as exc:
                    with outcome_lock:
                        replays.append(exc)
                    return
                service.complete(reservation.record, status_code=200, body={"marker": "winner"})
                session.commit()
                with outcome_lock:
                    wins.append(reservation.record.id)
        except Exception as exc:
            with outcome_lock:
                errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    assert len(wins) == 1
    assert len(replays) == 1
    assert replays[0].status_code == 200
    assert replays[0].body == {"marker": "winner"}
    with world.factory() as session:
        records = session.execute(select(IdempotencyKey)).scalars().all()
    assert len(records) == 1
    assert records[0].status_code == 200


def test_X_10_stored_idempotency_record_is_content_free(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    """The stored X-10 record holds check metadata only.

    No API key, no provider body and no raw provider response text may reach
    ``idempotency_key``; the stored body is exactly the content-free result
    the run returned. Canary scan, the redaction suite's pattern.
    """

    world = make_world(
        settings=assistant_settings(assistant_api_key=SecretStr(_CANARY_KEY)),
        outcomes=[
            # A transient 500 whose body and headers carry decoy secrets.
            httpx2.Response(
                500,
                content=f'{{"error": "{_CANARY_BODY}"}}'.encode(),
                headers={"X-Provider-Debug": _CANARY_HEADER},
            ),
            sse_response(*tool_call_frames(note=_CANARY_TOOL_ARG), *usage_frames()),
            sse_response(*text_frames(_CANARY_STREAM), *usage_frames(8, 3)),
        ],
    )
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    key = str(uuid.uuid4())

    run = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers(key))

    assert run.status_code == 200, run.text
    with world.factory() as session:
        record: IdempotencyKey | None = session.execute(
            select(IdempotencyKey).where(IdempotencyKey.key == key)
        ).scalar_one_or_none()
    assert record is not None
    assert record.actor_id == user_id_for(world.factory, ADMIN_LOGIN)
    assert record.status_code == 200
    assert record.response_body == run.json()

    prompt_texts = [
        message["content"]
        for request in world.handler.requests
        for message in request_json(request)["messages"]
        if isinstance(message.get("content"), str) and message["content"]
    ]
    assert prompt_texts  # the scan below is not vacuous
    canaries = [
        _CANARY_KEY,
        _CANARY_KEY[:-4],
        _CANARY_BODY,
        _CANARY_HEADER,
        _CANARY_STREAM,
        _CANARY_TOOL_ARG,
        *prompt_texts,
    ]
    stored = str(
        {column.name: getattr(record, column.name) for column in IdempotencyKey.__table__.columns}
    )
    for canary in canaries:
        assert canary not in stored
