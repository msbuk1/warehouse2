"""X-17 session timeout, MFA and re-authentication tests."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.identity.models import AppUser, UserSession
from app.tests.identity.conftest import (
    create_role,
    create_user,
    mfa_code_for,
    reauthenticate,
    sign_in,
)


def _session_for(engine: Engine, login: str) -> UserSession:
    with Session(engine) as session:
        user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one()
        row = (
            session.execute(
                select(UserSession)
                .where(UserSession.user_id == user.id)
                .order_by(UserSession.created_at.desc())
            )
            .scalars()
            .first()
        )
        assert row is not None
        return row


def test_X_17_session_idle_timeout_expires(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    create_user(
        identity_session,
        login="idle-user",
        password="password-123456",
        role_codes=["BASIC"],
    )
    sign_in(identity_client, platform_engine, "idle-user", "password-123456")

    row = _session_for(platform_engine, "idle-user")
    with Session(platform_engine) as session:
        stored = session.get(UserSession, row.id)
        assert stored is not None
        stored.created_at = datetime.now(UTC) - timedelta(hours=3)
        stored.last_seen_at = datetime.now(UTC) - timedelta(hours=2)
        stored.idle_expires_at = datetime.now(UTC) - timedelta(minutes=1)
        session.commit()

    state = identity_client.get("/api/v1/admin/users")
    assert state.status_code == 401
    assert state.json()["error"]["code"] == "session_expired"

    expired = identity_client.get("/api/v1/auth/session")
    assert expired.status_code == 200
    assert expired.json()["status"] == "expired"


def test_X_17_session_absolute_timeout_expires(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    create_user(
        identity_session,
        login="absolute-user",
        password="password-123456",
        role_codes=["BASIC"],
    )
    sign_in(identity_client, platform_engine, "absolute-user", "password-123456")

    row = _session_for(platform_engine, "absolute-user")
    with Session(platform_engine) as session:
        stored = session.get(UserSession, row.id)
        assert stored is not None
        stored.created_at = datetime.now(UTC) - timedelta(hours=3)
        stored.absolute_expires_at = datetime.now(UTC) - timedelta(minutes=1)
        stored.idle_expires_at = datetime.now(UTC) + timedelta(hours=1)
        session.commit()

    response = identity_client.get("/api/v1/admin/users")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "session_expired"


def test_X_17_privileged_action_requires_reauthentication(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(
        identity_session,
        code="USER_ADMIN",
        permission_codes=["identity:users:manage", "identity:users:view"],
    )
    create_user(
        identity_session,
        login="user-admin",
        password="password-123456",
        role_codes=["USER_ADMIN"],
    )
    target = create_user(
        identity_session,
        login="target-user",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    sign_in(identity_client, platform_engine, "user-admin", "password-123456")

    headers = {"Idempotency-Key": str(uuid.uuid4())}
    path = f"/api/v1/admin/users/{target.id}/roles"
    denied = identity_client.put(path, json={"role_codes": ["VIEWER"]}, headers=headers)
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "reauthentication_required"

    reauthenticate(identity_client, platform_engine, "user-admin", "password-123456")

    allowed = identity_client.put(
        f"/api/v1/admin/users/{target.id}/roles",
        json={"role_codes": ["VIEWER"]},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert allowed.status_code == 200, allowed.text
    assert allowed.json()["login"] == "target-user"


def test_X_17_role_save_does_not_require_reauthentication(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(
        identity_session,
        code="ROLE_ADMIN",
        permission_codes=["identity:roles:manage", "identity:roles:view"],
    )
    create_role(identity_session, code="NO_ROLE_ADMIN", permission_codes=["dashboard:view"])
    create_user(
        identity_session,
        login="role-admin",
        password="password-123456",
        role_codes=["ROLE_ADMIN"],
    )
    create_user(
        identity_session,
        login="no-role-admin",
        password="password-123456",
        role_codes=["NO_ROLE_ADMIN"],
    )

    unauthenticated = identity_client.post(
        "/api/v1/admin/roles",
        json={
            "code": "ANON_ROLE",
            "name": "Anonymous Role",
            "permission_codes": ["dashboard:view"],
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert unauthenticated.status_code == 401

    sign_in(identity_client, platform_engine, "role-admin", "password-123456")
    session = identity_client.get("/api/v1/auth/session").json()
    assert session["status"] == "authenticated"
    assert session["user"]["reauthenticated_until"] is None

    created = identity_client.post(
        "/api/v1/admin/roles",
        json={
            "code": "NO_REAUTH_ROLE",
            "name": "No Reauth Role",
            "description": "Created without a fresh reauthentication challenge.",
            "requires_mfa": False,
            "permission_codes": ["dashboard:view"],
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert created.status_code == 201, created.text
    role_id = created.json()["id"]

    updated = identity_client.patch(
        f"/api/v1/admin/roles/{role_id}",
        json={
            "name": "Updated No Reauth Role",
            "description": "Updated without a fresh reauthentication challenge.",
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["name"] == "Updated No Reauth Role"

    permissions = identity_client.put(
        f"/api/v1/admin/roles/{role_id}/permissions",
        json={"permission_codes": ["dashboard:view", "reports:view"]},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert permissions.status_code == 200, permissions.text
    assert set(permissions.json()["permissions"]) == {"dashboard:view", "reports:view"}

    assert identity_client.post("/api/v1/auth/sign-out").status_code == 204
    sign_in(identity_client, platform_engine, "no-role-admin", "password-123456")
    denied_create = identity_client.post(
        "/api/v1/admin/roles",
        json={
            "code": "DENIED_ROLE",
            "name": "Denied Role",
            "permission_codes": ["dashboard:view"],
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert denied_create.status_code == 403
    assert denied_create.json()["error"]["details"]["required_scope"] == "identity:roles:manage"

    denied_update = identity_client.patch(
        f"/api/v1/admin/roles/{role_id}",
        json={"name": "Denied Update"},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert denied_update.status_code == 403
    assert denied_update.json()["error"]["details"]["required_scope"] == "identity:roles:manage"

    denied_permissions = identity_client.put(
        f"/api/v1/admin/roles/{role_id}/permissions",
        json={"permission_codes": ["dashboard:view"]},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert denied_permissions.status_code == 403
    assert (
        denied_permissions.json()["error"]["details"]["required_scope"] == "identity:roles:manage"
    )


@pytest.mark.parametrize("role_code", ["ADMINISTRATOR", "FINANCE"])
def test_X_17_mfa_required_for_admin_and_finance(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
    role_code: str,
) -> None:
    login = f"mfa-{role_code.lower()}"
    create_user(
        identity_session,
        login=login,
        password="password-123456",
        role_codes=[role_code],
    )

    response = identity_client.post(
        "/api/v1/auth/sign-in",
        json={"login": login, "password": "password-123456"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "mfa_required"
    assert body["enrollment_required"] is True
    assert body["otpauth_uri"].startswith("otpauth://totp/")

    pending = identity_client.get("/api/v1/auth/session")
    assert pending.json()["status"] == "mfa_required"

    blocked = identity_client.get("/api/v1/admin/users")
    assert blocked.status_code == 401
    assert blocked.json()["error"]["code"] == "authentication_required"

    code = mfa_code_for(platform_engine, login)
    assert code is not None
    verified = identity_client.post(
        "/api/v1/auth/mfa/verify",
        json={"challenge_id": body["challenge_id"], "code": code},
    )
    assert verified.status_code == 200, verified.text
    assert verified.json()["status"] == "authenticated"

    session = identity_client.get("/api/v1/auth/session")
    assert session.json()["status"] == "authenticated"
