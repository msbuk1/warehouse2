"""Fixtures for identity, permission, session and approval tests."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.db import get_db
from app.core.security import hash_password, totp_code
from app.domains.identity.models import (
    AppUser,
    MfaCredential,
    Permission,
    Role,
    RolePermission,
    UserPermission,
    UserRole,
)
from app.domains.identity.seed import SeedResult, seed_identity

ADMIN_LOGIN = "admin"
ADMIN_PASSWORD = "admin-password-123"

IDENTITY_TABLES = (
    "approval",
    "approval_threshold",
    "mfa_credential",
    "user_session",
    "user_permission",
    "user_role",
    "role_permission",
    "permission",
    "role",
    "app_user",
)


def truncate_identity_tables(engine: Engine) -> None:
    with engine.begin() as connection:
        connection.execute(
            text(
                f"TRUNCATE TABLE {', '.join(IDENTITY_TABLES)}, audit_event, "
                "idempotency_key RESTART IDENTITY CASCADE"
            )
        )


@pytest.fixture()
def identity_session(platform_engine: Engine) -> Iterator[Session]:
    truncate_identity_tables(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        yield session
        session.rollback()
    truncate_identity_tables(platform_engine)


@pytest.fixture()
def seeded_identity(identity_session: Session) -> SeedResult:
    return seed_identity(
        identity_session,
        admin_login=ADMIN_LOGIN,
        admin_password=ADMIN_PASSWORD,
    )


@pytest.fixture()
def identity_client(
    app: FastAPI,
    seeded_identity: SeedResult,
    platform_engine: Engine,
) -> Iterator[TestClient]:
    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)

    def override_get_db() -> Iterator[Session]:
        with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()


def create_role(
    session: Session,
    *,
    code: str,
    permission_codes: list[str],
    requires_mfa: bool = False,
    is_break_glass: bool = False,
) -> Role:
    role = Role(
        code=code,
        name=code.title(),
        description=f"Test role {code}.",
        requires_mfa=requires_mfa,
        is_break_glass=is_break_glass,
    )
    session.add(role)
    session.flush()
    for permission_code in permission_codes:
        assert session.get(Permission, permission_code) is not None, permission_code
        session.add(RolePermission(role_id=role.id, permission_code=permission_code))
    session.commit()
    return role


def create_user(
    session: Session,
    *,
    login: str,
    password: str,
    role_codes: list[str] | None = None,
    permission_codes: list[str] | None = None,
    location_scope: list[str] | None = None,
    mfa_required: bool = False,
) -> AppUser:
    user = AppUser(
        login=login,
        display_name=login.upper(),
        password_hash=hash_password(password),
        is_active=True,
        mfa_required=mfa_required,
        location_scope=location_scope,
    )
    session.add(user)
    session.flush()
    for code in role_codes or []:
        role = session.execute(select(Role).where(Role.code == code)).scalar_one()
        session.add(UserRole(user_id=user.id, role_id=role.id, assigned_by="test"))
    for code in permission_codes or []:
        assert session.get(Permission, code) is not None, code
        session.add(
            UserPermission(
                user_id=user.id,
                permission_code=code,
                granted_by="test",
                reason="Test grant.",
            )
        )
    session.commit()
    return user


def credential_for(engine: Engine, login: str) -> MfaCredential | None:
    with Session(engine) as session:
        user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
        if user is None:
            return None
        return session.execute(
            select(MfaCredential).where(MfaCredential.user_id == user.id)
        ).scalar_one_or_none()


def mfa_code_for(engine: Engine, login: str) -> str | None:
    credential = credential_for(engine, login)
    return totp_code(credential.secret) if credential is not None else None


def sign_in(
    client: TestClient,
    engine: Engine,
    login: str,
    password: str,
) -> dict[str, object]:
    response = client.post(
        "/api/v1/auth/sign-in",
        json={"login": login, "password": password},
    )
    assert response.status_code == 200, response.text
    body: dict[str, object] = response.json()
    if body.get("status") == "mfa_required":
        code = mfa_code_for(engine, login)
        assert code is not None
        verified = client.post(
            "/api/v1/auth/mfa/verify",
            json={"challenge_id": body["challenge_id"], "code": code},
        )
        assert verified.status_code == 200, verified.text
        verified_body: dict[str, object] = verified.json()
        return verified_body
    return body


def reauthenticate(
    client: TestClient,
    engine: Engine,
    login: str,
    password: str,
) -> None:
    payload: dict[str, object] = {"password": password}
    code = mfa_code_for(engine, login)
    if code is not None:
        payload["code"] = code
    response = client.post("/api/v1/auth/reauthenticate", json=payload)
    assert response.status_code == 200, response.text
