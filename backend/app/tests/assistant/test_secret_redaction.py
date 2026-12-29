"""Secret and content redaction for Test connection (feature 48, AST-03).

Canary strings sit in the API key, in provider response bodies and headers
(decoy secrets), in stream chunk text and in model-supplied tool arguments.
After a successful and a failing test-connection run, no canary — and none of
the server's own prompt text — may appear in any HTTP response body, log
record, ``audit_event`` row, ``assistant_usage_counter`` row or dumped
response-model value. The API key may travel only in the ``Authorization``
header, and the masked view keeps only its documented tail.
A second test proves the recorded provider requests carry no user identifiers:
the actor boundary is server-side and never rides the wire (AST-06).
"""

from __future__ import annotations

import logging
from collections.abc import Iterator, Sequence
from typing import Any

import httpx2
import pytest
from pydantic import SecretStr
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from app.domains.assistant.service import (
    Capabilities,
    ProviderSettings,
)
from app.domains.assistant.service import (
    TestConnectionResult as ConnectionResultModel,
)
from app.domains.identity.models import AppUser
from app.tests.assistant.conftest import (
    WorldFactory,
    assistant_settings,
    request_json,
    sse_response,
    text_frames,
    tool_call_frames,
    usage_frames,
)
from app.tests.assistant.test_test_connection import TEST_CONNECTION_PATH
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, sign_in
from app.tests.masterdata_helpers import idempotency_headers

PROVIDER_PATH = "/api/v1/assistant/admin/provider"
CAPABILITIES_PATH = "/api/v1/assistant/capabilities"

_CANARY_KEY = "sk-canary-1d4f9c2b7a6e-KEYW"
_CANARY_BODY = "canary-provider-body-9f3e2a"
_CANARY_HEADER = "canary-provider-header-7c5b1d"
_CANARY_STREAM = "canary-stream-text-4e8a6f"
_CANARY_TOOL_ARG = "canary-tool-argument-2b9d7c"

_SERVICE_LOGGER = "app.domains.assistant.service"
_USAGE_LOGGER = "app.domains.assistant.usage"


def _enable_assistant_logging() -> None:
    """Re-enable the assistant loggers after Alembic's ``fileConfig`` run.

    ``backend/alembic/env.py`` calls ``logging.config.fileConfig``; its
    ``disable_existing_loggers`` default switches off loggers that already
    existed — including the assistant modules' (the workaround used in
    test_usage_accounting.py).
    """

    logging.getLogger(_SERVICE_LOGGER).disabled = False
    logging.getLogger(_USAGE_LOGGER).disabled = False


def _scan(haystack: str, canaries: Sequence[str], label: str) -> None:
    for canary in canaries:
        assert canary not in haystack, f"{canary!r} leaked into {label}"


def _rows_text(session: Session, query: str) -> str:
    rows = session.execute(text(query)).all()
    return "\n".join(str(tuple(row)) for row in rows)


def test_AST_03_provider_secrets_never_reach_responses_logs_audit_or_counters(
    make_world: WorldFactory,
    platform_engine: Engine,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _enable_assistant_logging()
    caplog.set_level(logging.INFO)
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

    provider = world.client.get(PROVIDER_PATH)
    capabilities = world.client.get(CAPABILITIES_PATH)
    succeeded = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())
    assert succeeded.status_code == 200, succeeded.text
    assert succeeded.json()["failures"] == []

    # A failing run: a 401 whose body and headers also carry decoy secrets.
    world.handler.script(
        httpx2.Response(
            401,
            content=f'{{"error": "{_CANARY_BODY}"}}'.encode(),
            headers={"X-Provider-Debug": _CANARY_HEADER},
        )
    )
    failed = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())
    assert failed.status_code == 200, failed.text
    assert failed.json()["auth_ok"] is False

    responses = {
        "provider settings response": provider.text,
        "capabilities response": capabilities.text,
        "successful test-connection response": succeeded.text,
        "failing test-connection response": failed.text,
    }
    # The server's own prompt text is content too: it must never reach an
    # operational sink either (AST-08).
    prompt_texts = [
        message["content"]
        for request in world.handler.requests
        for message in request_json(request)["messages"]
        if isinstance(message.get("content"), str) and message["content"]
    ]
    assert prompt_texts
    canaries = [
        _CANARY_KEY,
        _CANARY_KEY[:-4],
        _CANARY_BODY,
        _CANARY_HEADER,
        _CANARY_STREAM,
        _CANARY_TOOL_ARG,
        *prompt_texts,
    ]

    # 1. HTTP response bodies, directly and through the OpenAPI response models.
    for label, body_text in responses.items():
        _scan(body_text, canaries, label)
    dumped = {
        "ProviderSettings model": str(
            ProviderSettings.model_validate(provider.json()).model_dump()
        ),
        "Capabilities model": str(Capabilities.model_validate(capabilities.json()).model_dump()),
        "TestConnectionResult model": str(
            ConnectionResultModel.model_validate(succeeded.json()).model_dump()
        ),
    }
    for label, model_text in dumped.items():
        _scan(model_text, canaries, label)

    # 2. Structured log records (assertions prove the scan is not vacuous).
    assert any(
        getattr(record, "event", None) == "assistant.test_connection" for record in caplog.records
    )
    assert any(
        getattr(record, "event", None) == "assistant.usage.reserved" for record in caplog.records
    )
    for record in caplog.records:
        record_text = f"{record.getMessage()} {sorted(record.__dict__.items())}"
        _scan(record_text, canaries, "log records")

    # 3. Audit and usage-counter rows, every column.
    with world.factory() as session:
        audit_text = _rows_text(session, "SELECT * FROM audit_event")
        usage_text = _rows_text(session, "SELECT * FROM assistant_usage_counter")
        test_connection_events: int = session.execute(
            text("SELECT count(*) FROM audit_event WHERE action = 'assistant.test_connection'")
        ).scalar_one()
    _scan(audit_text, canaries, "audit_event rows")
    _scan(usage_text, canaries, "assistant_usage_counter rows")
    # Exactly one audit event per test-connection run.
    assert test_connection_events == 2

    # 4. The key travels only as the Authorization bearer; the masked view
    #    keeps only its documented four-character tail.
    provider_body: dict[str, Any] = provider.json()
    assert provider_body["api_key_masked"] == f"{'*' * 8}{_CANARY_KEY[-4:]}"
    for request in world.handler.requests:
        for name, value in request.headers.items():
            if name.lower() == "authorization":
                assert value == f"Bearer {_CANARY_KEY}"
            else:
                assert _CANARY_KEY not in value


def _keys_of(node: object) -> Iterator[str]:
    """Yield every mapping key name in one parsed request body."""

    if isinstance(node, dict):
        for key, value in node.items():
            yield str(key)
            yield from _keys_of(value)
    elif isinstance(node, list):
        for item in node:
            yield from _keys_of(item)


def test_AST_06_user_identifiers_never_ride_provider_requests(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    """Actor identity stays server-side and off the provider wire (AST-06).

    AST-06 makes the actor a server-side authorisation and audit concept —
    tools run "for the authenticated actor" and every attempt is audited
    "including actor" — so the actor's identity must never cross onto the
    provider request. ``_ActorGate`` adds ``actor_id`` only to the copy of the
    payload the usage gate sees; these assertions pin that boundary against
    the recorded requests: no ``actor_id`` or ``user`` identifier key in any
    request body, and no actor id, login, email or display name anywhere in a
    body or a header. ``{"role": "user"}`` messages are protocol, not
    identifiers, so the key scan checks key names rather than raw text.
    """

    world = make_world(
        outcomes=[
            sse_response(*tool_call_frames(), *usage_frames()),
            sse_response(*text_frames("All good."), *usage_frames(8, 3)),
        ]
    )
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    run = world.client.post(TEST_CONNECTION_PATH, headers=idempotency_headers())
    assert run.status_code == 200, run.text
    assert world.handler.requests

    with world.factory() as session:
        actor: AppUser = session.execute(
            select(AppUser).where(AppUser.login == ADMIN_LOGIN)
        ).scalar_one()
    identifiers = [
        value
        for value in (str(actor.id), actor.login, actor.display_name, actor.email or "")
        if value
    ]
    assert identifiers

    for request in world.handler.requests:
        body_text = request.content.decode("utf-8")
        payload = request_json(request)
        assert "messages" in payload  # proves the scans below are not vacuous
        request_keys = set(_keys_of(payload))
        assert "actor_id" not in request_keys
        assert "user" not in request_keys
        assert "actor_id" not in body_text
        for identifier in identifiers:
            assert identifier not in body_text, f"{identifier!r} leaked into the request body"
            for name, value in request.headers.items():
                assert identifier not in value, f"{identifier!r} leaked into header {name!r}"
