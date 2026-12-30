"""Shared fixtures for the assistant endpoint tests (feature 48, slice 1).

Identity is seeded per test like the reporting suite. Provider traffic is a
scripted ``httpx2.MockTransport`` that records requests and replays recorded
SSE bytes — no live model and no real network. The usage gate installed on
``app.state`` is the REAL :class:`UsageCoordinator` bound to the dedicated
test database, so Test connection reservations are proven against real
PostgreSQL rows (AST-11). Teardown removes the usage-counter and audit rows
these tests create.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import uuid
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Any, Protocol

import httpx2
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings
from app.core.db import get_db
from app.domains.assistant.models import AssistantUsageCounter
from app.domains.assistant.tools import PROBE_TOOL_NAME
from app.domains.assistant.usage import AsyncUsageGate, UsageCoordinator
from app.domains.identity.models import AppUser
from app.domains.identity.seed import seed_identity
from app.main import create_app
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, sign_in
from app.tests.masterdata_helpers import truncate_master_data

API_KEY = "sk-test-1234567890"


def assistant_settings(**overrides: Any) -> Settings:
    """A configured assistant (cloud endpoint, keyed) with test overrides."""

    values: dict[str, Any] = {
        "assistant_enabled": True,
        "assistant_base_url": "https://api.example.com/v1",
        "assistant_api_key": SecretStr(API_KEY),
        "assistant_model": "qwen3.5-9b",
    }
    values.update(overrides)
    return Settings(**values)


class ScriptedHandler:
    """Records provider requests and replays scripted outcomes in order.

    An outcome is either an ``httpx2.Response`` to return or an exception to
    raise (for connection failures). An unexpected extra request fails the
    test loudly instead of leaking to a real endpoint.
    """

    def __init__(self, outcomes: Sequence[Any]) -> None:
        self.requests: list[httpx2.Request] = []
        self._outcomes = list(outcomes)
        self.transport = httpx2.MockTransport(self)

    def script(self, *outcomes: Any) -> None:
        """Queue further outcomes (e.g. for a second test-connection run)."""

        self._outcomes.extend(outcomes)

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        if not self._outcomes:
            raise AssertionError("unexpected extra provider request")
        outcome = self._outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        assert isinstance(outcome, httpx2.Response)
        return outcome


@dataclass
class AssistantWorld:
    """One app under test with its scripted provider and real usage gate."""

    app: FastAPI
    client: TestClient
    handler: ScriptedHandler
    coordinator: UsageCoordinator
    factory: sessionmaker[Session]
    mock_http: httpx2.AsyncClient
    stack: contextlib.ExitStack


class WorldFactory(Protocol):
    def __call__(
        self, *, settings: Settings | None = None, outcomes: Sequence[Any] = ()
    ) -> AssistantWorld: ...


@pytest.fixture()
def assistant_session(platform_engine: Engine) -> Iterator[Session]:
    """Seeded identity session; teardown removes every row these tests made."""

    truncate_master_data(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        seed_identity(session, admin_login=ADMIN_LOGIN, admin_password=ADMIN_PASSWORD)
        session.commit()
        yield session
        session.rollback()
    with platform_engine.begin() as connection:
        connection.execute(text("DELETE FROM assistant_usage_counter"))
        # Conversation and message rows are not master data, so this fixture
        # clears them itself (feature 48 slice 2b3); the cascade removes the
        # messages.
        connection.execute(text("DELETE FROM assistant_conversation"))
    truncate_master_data(platform_engine)


@pytest.fixture()
def make_world(
    assistant_session: Session,
    platform_engine: Engine,
) -> Iterator[WorldFactory]:
    """Factory for apps with a configured assistant and a scripted provider.

    ``assistant_session`` (and through it ``platform_engine``) is requested so
    identity is seeded before any world is built. Every world swaps the
    lifespan HTTP client for the scripted transport and the lifespan usage
    gate for the real test-database coordinator.
    """

    worlds: list[AssistantWorld] = []

    def _make(*, settings: Settings | None = None, outcomes: Sequence[Any] = ()) -> AssistantWorld:
        resolved = settings if settings is not None else assistant_settings()
        application = create_app(resolved)
        handler = ScriptedHandler(outcomes)
        factory = sessionmaker(bind=platform_engine, expire_on_commit=False)

        def override_get_db() -> Iterator[Session]:
            with factory() as session:
                yield session

        application.dependency_overrides[get_db] = override_get_db
        stack = contextlib.ExitStack()
        client = stack.enter_context(TestClient(application))
        # The lifespan owns one real provider client and closes it at
        # shutdown; tests point the state at the scripted client instead.
        application.state.assistant_http = httpx2.AsyncClient(transport=handler.transport)
        coordinator = UsageCoordinator(
            factory,
            rate_limit_per_minute=resolved.assistant_rate_limit_per_minute,
            actor_daily_token_budget=resolved.assistant_daily_token_budget,
            company_daily_token_budget=resolved.assistant_company_daily_token_budget,
        )
        application.state.assistant_usage_coordinator = coordinator
        application.state.assistant_usage_gate = AsyncUsageGate(coordinator)
        world = AssistantWorld(
            app=application,
            client=client,
            handler=handler,
            coordinator=coordinator,
            factory=factory,
            mock_http=application.state.assistant_http,
            stack=stack,
        )
        worlds.append(world)
        return world

    yield _make

    for world in reversed(worlds):
        world.stack.close()
        world.app.dependency_overrides.clear()
        asyncio.run(world.mock_http.aclose())


# ---------------------------------------------------------------------------
# Recorded SSE byte fixtures (style of test_provider_stream.py; no live model)
# ---------------------------------------------------------------------------


def sse_bytes(*frames: str) -> bytes:
    """Raw recorded SSE bytes: one argument per frame, blank-line terminated."""

    return "".join(f"{frame}\n\n" for frame in frames).encode("utf-8")


def sse_response(*frames: str) -> httpx2.Response:
    return httpx2.Response(200, content=sse_bytes(*frames))


def text_frames(text_value: str, *, finish: str = "stop") -> list[str]:
    return [
        "data: " + json.dumps({"choices": [{"delta": {"content": text_value}}]}),
        "data: " + json.dumps({"choices": [{"delta": {}, "finish_reason": finish}]}),
    ]


def tool_call_frames(*, note: str = "checking", tool_name: str = PROBE_TOOL_NAME) -> list[str]:
    arguments = json.dumps({"note": note})
    return [
        "data: "
        + json.dumps(
            {
                "choices": [
                    {
                        "delta": {
                            "tool_calls": [
                                {
                                    "index": 0,
                                    "id": "call-1",
                                    "type": "function",
                                    "function": {"name": tool_name, "arguments": arguments},
                                }
                            ]
                        }
                    }
                ]
            }
        ),
        "data: " + json.dumps({"choices": [{"delta": {}, "finish_reason": "tool_calls"}]}),
    ]


def usage_frames(prompt: int = 11, completion: int = 7) -> list[str]:
    return [
        "data: "
        + json.dumps(
            {
                "choices": [],
                "usage": {"prompt_tokens": prompt, "completion_tokens": completion},
            }
        ),
        "data: [DONE]",
    ]


def request_json(request: httpx2.Request) -> dict[str, Any]:
    """Parse one recorded provider request body."""

    payload: dict[str, Any] = json.loads(request.content)
    return payload


def user_id_for(factory: sessionmaker[Session], login: str) -> uuid.UUID:
    with factory() as session:
        user_id: uuid.UUID = session.execute(
            select(AppUser.id).where(AppUser.login == login)
        ).scalar_one()
        return user_id


def usage_rows(factory: sessionmaker[Session]) -> list[AssistantUsageCounter]:
    with factory() as session:
        stmt = select(AssistantUsageCounter).order_by(
            AssistantUsageCounter.window_kind, AssistantUsageCounter.created_at
        )
        return list(session.execute(stmt).scalars().all())


# ---------------------------------------------------------------------------
# Query-path fixtures (feature 48, slice 2: registry, executor, low stock)
# ---------------------------------------------------------------------------


@pytest.fixture()
def query_session(platform_engine: Engine) -> Iterator[Session]:
    """Seeded identity session for the assistant query-path tests.

    The same shape as the reporting suite's session fixture: reset master
    data, seed the administrator, hand out one application session, reset
    again on teardown so audit rows these tests write do not leak.
    """

    truncate_master_data(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        seed_identity(session, admin_login=ADMIN_LOGIN, admin_password=ADMIN_PASSWORD)
        session.commit()
        yield session
        session.rollback()
    truncate_master_data(platform_engine)


@pytest.fixture()
def query_client(query_session: Session, platform_engine: Engine) -> Iterator[TestClient]:
    """A signed-in administrator client bound to the dedicated test database.

    ``query_session`` is requested first so identity is seeded before the
    sign-in; the client and the query-path session then share one database
    through separate sessions, exactly like ``reporting_client``.
    """

    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)

    def override_get_db() -> Iterator[Session]:
        with factory() as session:
            yield session

    application = create_app(assistant_settings())
    application.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(application) as client:
            sign_in(client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
            yield client
    finally:
        application.dependency_overrides.clear()
