"""Fixtures for identity, permission, session and approval tests."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.core.db import get_db
from app.core.field_crypto import FieldCipher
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
    """Reset identity and shared platform rows for a test.

    ``audit_event`` rejects ``TRUNCATE`` at the database boundary, so the reset
    disables the statement trigger for its own transaction and enables it again.
    """

    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE audit_event DISABLE TRIGGER audit_event_no_truncate"))
        connection.execute(
            text(
                f"TRUNCATE TABLE {', '.join(IDENTITY_TABLES)}, audit_event, "
                "idempotency_key RESTART IDENTITY CASCADE"
            )
        )
        connection.execute(text("ALTER TABLE audit_event ENABLE TRIGGER audit_event_no_truncate"))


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


def mfa_secret_for(engine: Engine, login: str) -> str | None:
    credential = credential_for(engine, login)
    if credential is None:
        return None
    return FieldCipher.from_settings(get_settings()).decrypt(credential.secret)


def mfa_code_for(
    engine: Engine,
    login: str,
    *,
    at: datetime | None = None,
) -> str | None:
    secret = mfa_secret_for(engine, login)
    return totp_code(secret, at=at) if secret is not None else None


def _mfa_codes(engine: Engine, login: str) -> Iterator[str]:
    """Yield current and next-step codes; a replay rejects the earlier one."""

    for step in range(0, 2):
        code = mfa_code_for(
            engine,
            login,
            at=datetime.now(UTC) + timedelta(seconds=30 * step),
        )
        if code is not None:
            yield code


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
        challenge_id = body["challenge_id"]
        last_response = None
        for code in _mfa_codes(engine, login):
            verified = client.post(
                "/api/v1/auth/mfa/verify",
                json={"challenge_id": challenge_id, "code": code},
            )
            if verified.status_code == 200:
                verified_body: dict[str, object] = verified.json()
                return verified_body
            last_response = verified
        assert last_response is not None
        raise AssertionError(last_response.text)
    return body


def reauthenticate(
    client: TestClient,
    engine: Engine,
    login: str,
    password: str,
) -> None:
    credential = credential_for(engine, login)
    if credential is None or credential.confirmed_at is None:
        response = client.post("/api/v1/auth/reauthenticate", json={"password": password})
        assert response.status_code == 200, response.text
        return
    last_response = None
    for code in _mfa_codes(engine, login):
        response = client.post(
            "/api/v1/auth/reauthenticate",
            json={"password": password, "code": code},
        )
        if response.status_code == 200:
            return
        last_response = response
    assert last_response is not None
    raise AssertionError(last_response.text)
