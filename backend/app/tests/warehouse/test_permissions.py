"""Warehouse and location routes declare and enforce their permission scopes."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.domains.identity.seed import SeedResult
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers

PASSWORD = "password-123456"

SCOPED_ROUTES = (
    ("warehouse:warehouse:view", "get", "/api/v1/warehouses"),
    ("warehouse:warehouse:edit", "post", "/api/v1/warehouses"),
    ("warehouse:location:view", "get", "/api/v1/locations"),
    ("warehouse:location:edit", "post", "/api/v1/locations"),
)


def _payload(scope: str, suffix: str) -> dict[str, Any]:
    if scope == "warehouse:warehouse:edit":
        return {"code": f"W{suffix}", "name": "Scoped"}
    if scope == "warehouse:location:edit":
        return {"warehouse_id": str(uuid.uuid4()), "code": "A-01"}
    return {}


def _call(
    client: TestClient,
    method: str,
    path: str,
    payload: dict[str, Any],
) -> Any:
    if method == "get":
        return client.get(path)
    return client.post(path, json=payload, headers=idempotency_headers())


@pytest.mark.parametrize(
    ("scope", "method", "path"),
    SCOPED_ROUTES,
    ids=[scope for scope, _, _ in SCOPED_ROUTES],
)
def test_warehouse_scope_is_enforced(
    masterdata_client: TestClient,
    seeded_master_data: SeedResult,
    masterdata_session: Session,
    platform_engine: Engine,
    scope: str,
    method: str,
    path: str,
) -> None:
    suffix = uuid.uuid4().hex[:8]
    payload = _payload(scope, suffix)

    no_scope = create_user(
        masterdata_session,
        login=f"no-{suffix}",
        password=PASSWORD,
    )
    sign_in(masterdata_client, platform_engine, no_scope.login, PASSWORD)
    denied = _call(masterdata_client, method, path, payload)
    assert denied.status_code == 403, denied.text
    assert denied.json()["error"]["details"]["required_scope"] == scope
    assert masterdata_client.post("/api/v1/auth/sign-out").status_code == 204

    scoped = create_user(
        masterdata_session,
        login=f"yes-{suffix}",
        password=PASSWORD,
        permission_codes=[scope],
    )
    sign_in(masterdata_client, platform_engine, scoped.login, PASSWORD)
    allowed = _call(masterdata_client, method, path, payload)
    assert allowed.status_code != 403, allowed.text
