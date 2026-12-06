"""X-13 and X-14 route and permission tests."""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from typing import Any

from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.core.errors import PermissionDeniedError
from app.domains.identity.context import ActorContext
from app.domains.identity.policy import DOCS_ROUTES, PUBLIC_ROUTES
from app.domains.identity.service import ensure_location_access
from app.tests.identity.conftest import create_role, create_user, sign_in


def _walk_routes(routes: Any) -> Iterator[Any]:
    for route in routes:
        if type(route).__name__ == "_IncludedRouter":
            yield from _walk_routes(route.original_router.routes)
        elif isinstance(route, APIRoute):
            yield route


def _has_scope(dependant: Any) -> bool:
    for dependency in dependant.dependencies:
        if getattr(dependency.call, "permission_scope", None):
            return True
        if _has_scope(dependency):
            return True
    return False


def test_X_13_unauthenticated_request_is_401(identity_client: TestClient) -> None:
    response = identity_client.get("/api/v1/admin/users")

    assert response.status_code == 401
    body = response.json()
    assert body["error"]["code"] == "authentication_required"


def test_X_13_every_route_declares_a_scope_or_is_public(
    identity_client: TestClient,
) -> None:
    application: FastAPI = identity_client.app  # type: ignore[assignment]
    checked = 0
    for route in _walk_routes(application.routes):
        path = route.path
        full_path = path if path.startswith("/api/") else f"/api/v1{path}"
        if path in DOCS_ROUTES:
            continue
        if path in PUBLIC_ROUTES or full_path in PUBLIC_ROUTES:
            continue
        checked += 1
        assert _has_scope(route.dependant), (
            f"{route.methods} {path} declares no permission scope and is not public"
        )
    assert checked > 0


def test_X_14_missing_permission_is_403(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="NO_ADMIN", permission_codes=["dashboard:view"])
    create_user(
        identity_session,
        login="no-admin",
        password="password-123456",
        role_codes=["NO_ADMIN"],
    )
    sign_in(identity_client, platform_engine, "no-admin", "password-123456")

    response = identity_client.get("/api/v1/admin/users")

    assert response.status_code == 403
    body = response.json()
    assert body["error"]["code"] == "forbidden"
    assert body["error"]["details"]["required_scope"] == "identity:users:view"


def test_X_14_effective_permissions_are_the_union_of_roles_and_grants(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(
        identity_session,
        code="INVENTORY_VIEWER",
        permission_codes=["inventory:view"],
    )
    create_user(
        identity_session,
        login="union-user",
        password="password-123456",
        role_codes=["INVENTORY_VIEWER"],
        permission_codes=["reports:view"],
    )
    sign_in(identity_client, platform_engine, "union-user", "password-123456")

    response = identity_client.get("/api/v1/auth/session")

    assert response.status_code == 200
    permissions = set(response.json()["user"]["permissions"])
    assert {"inventory:view", "reports:view", "identity:self"} <= permissions


def test_X_14_location_scope_is_enforced() -> None:
    scoped = ActorContext(
        user_id=uuid.uuid4(),
        login="scoped",
        display_name="Scoped",
        location_scope=frozenset({"WH1"}),
    )

    ensure_location_access(scoped, "WH1")
    try:
        ensure_location_access(scoped, "WH2")
    except PermissionDeniedError:
        pass
    else:  # pragma: no cover - the assertion is the test
        raise AssertionError("A location outside the scope must be denied.")

    unrestricted = ActorContext(
        user_id=uuid.uuid4(),
        login="unrestricted",
        display_name="Unrestricted",
        location_scope=None,
    )
    ensure_location_access(unrestricted, "WH2")
