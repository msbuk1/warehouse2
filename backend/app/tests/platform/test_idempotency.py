"""Idempotent writes: replay returns the stored result, different payload conflicts."""

from __future__ import annotations

import uuid

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.domains.identity.context import ActorContext
from app.domains.identity.dependencies import require_authenticated
from app.domains.identity.policy import PERMISSION_CATALOGUE
from app.domains.platform.idempotency import (
    canonical_query_string,
    fingerprint_request,
)
from app.domains.platform.imports.definition import (
    ImportColumn,
    ImportContext,
    ImportDefinition,
    ImportDefinitionRegistry,
    ImportRow,
)
from app.domains.platform.models import IdempotencyKey, Job
from app.tests.platform.conftest import PLATFORM_ACTOR


def _register_definition(registry: ImportDefinitionRegistry, calls: list[str]) -> ImportDefinition:
    def handler(row: ImportRow, context: ImportContext) -> None:
        code = row.values["code"]
        calls.append(code)
        context.session.add(Job(job_type=f"import:{code}"))

    definition = ImportDefinition(
        key="test_entity",
        label="Test entity",
        columns=(ImportColumn("code"),),
        handler=handler,
    )
    registry.register(definition)
    return definition


def test_X_10_fingerprint_includes_canonical_query() -> None:
    canonical = canonical_query_string("definition=a&dry_run=true")
    assert canonical == canonical_query_string("dry_run=true&definition=a")

    base = fingerprint_request("POST", "/api/v1/imports", b"code\nA\n")
    with_query = fingerprint_request(
        "POST",
        "/api/v1/imports",
        b"code\nA\n",
        "definition=a&dry_run=true",
    )
    reordered = fingerprint_request(
        "POST",
        "/api/v1/imports",
        b"code\nA\n",
        "dry_run=true&definition=a",
    )
    different = fingerprint_request(
        "POST",
        "/api/v1/imports",
        b"code\nA\n",
        "definition=a&dry_run=false",
    )

    assert with_query == reordered
    assert with_query != different
    assert with_query != base


def test_X_10_repeated_parameter_order_is_preserved() -> None:
    first = canonical_query_string("x=1&x=2")
    second = canonical_query_string("x=2&x=1")

    assert first == "x=1&x=2"
    assert second == "x=2&x=1"
    assert first != second
    assert fingerprint_request("GET", "/api/v1/items", b"", "x=1&x=2") != fingerprint_request(
        "GET", "/api/v1/items", b"", "x=2&x=1"
    )
    assert canonical_query_string("a=1&b=2") == canonical_query_string("b=2&a=1")


def test_X_10_same_key_different_query_conflicts(
    db_client: TestClient,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    url = "/api/v1/imports?definition=test_entity&file_name=query.csv"
    headers = {"Idempotency-Key": "query-key"}

    first = db_client.post(url, content=b"code\nA\n", headers=headers)
    assert first.status_code == 201

    conflict = db_client.post(url + "&dry_run=true", content=b"code\nA\n", headers=headers)
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "conflict"
    assert calls == ["A"]


def test_X_10_reordered_query_replays_the_stored_result(
    db_client: TestClient,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    headers = {"Idempotency-Key": "order-key"}

    first = db_client.post(
        "/api/v1/imports?definition=test_entity&file_name=query.csv",
        content=b"code\nA\n",
        headers=headers,
    )
    replay = db_client.post(
        "/api/v1/imports?file_name=query.csv&definition=test_entity",
        content=b"code\nA\n",
        headers=headers,
    )

    assert first.status_code == 201
    assert replay.status_code == 201
    assert replay.json()["batch"]["id"] == first.json()["batch"]["id"]
    assert calls == ["A"]


def test_X_10_idempotent_retry_returns_original_result(
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    url = "/api/v1/imports?definition=test_entity&file_name=test.csv"
    headers = {"Idempotency-Key": "idem-key-1"}
    content = b"code\nA\nB\n"

    first = db_client.post(url, content=content, headers=headers)
    assert first.status_code == 201
    first_body = first.json()
    assert first_body["success"] is True
    assert calls == ["A", "B"]

    second = db_client.post(url, content=content, headers=headers)
    assert second.status_code == 201
    assert second.json()["batch"]["id"] == first_body["batch"]["id"]
    assert calls == ["A", "B"]

    conflict = db_client.post(url, content=b"code\nC\n", headers=headers)
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "conflict"

    with Session(platform_engine) as session:
        job_count = session.execute(select(func.count()).select_from(Job)).scalar_one()
    assert job_count == 2


def test_X_10_replay_requires_authentication(
    app: FastAPI,
    db_client: TestClient,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    url = "/api/v1/imports?definition=test_entity&file_name=auth.csv"
    headers = {"Idempotency-Key": "auth-replay-key"}

    first = db_client.post(url, content=b"code\nA\n", headers=headers)
    assert first.status_code == 201

    override = app.dependency_overrides.pop(require_authenticated)
    try:
        replay = db_client.post(url, content=b"code\nA\n", headers=headers)
    finally:
        app.dependency_overrides[require_authenticated] = override

    assert replay.status_code == 401
    assert replay.json()["error"]["code"] == "authentication_required"
    assert calls == ["A"]


def test_X_10_key_is_scoped_to_the_authenticated_actor(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    url = "/api/v1/imports?definition=test_entity&file_name=actor.csv"
    headers = {"Idempotency-Key": "actor-scoped-key"}
    content = b"code\nA\n"

    first = db_client.post(url, content=content, headers=headers)
    assert first.status_code == 201

    other_actor = ActorContext(
        user_id=uuid.uuid4(),
        login="other-actor",
        display_name="Other actor",
        permissions=frozenset(item.code for item in PERMISSION_CATALOGUE),
    )
    app.dependency_overrides[require_authenticated] = lambda: other_actor
    conflict = db_client.post(url, content=content, headers=headers)
    assert conflict.status_code == 409
    assert "different actor" in conflict.json()["error"]["message"]
    assert calls == ["A"]

    # The original owner can still replay the stored result.
    app.dependency_overrides[require_authenticated] = lambda: PLATFORM_ACTOR
    replay = db_client.post(url, content=content, headers=headers)
    assert replay.status_code == 201
    assert replay.json()["batch"]["id"] == first.json()["batch"]["id"]
    assert calls == ["A"]

    with Session(platform_engine) as session:
        record = session.execute(select(IdempotencyKey)).scalar_one()
        assert record.actor_id == PLATFORM_ACTOR.user_id
