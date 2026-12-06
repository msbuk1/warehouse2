"""Security hardening regression tests for authentication and MFA (X-16, X-17)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.errors import UnprocessableError
from app.core.field_crypto import FieldCipher
from app.core.security import (
    hash_password,
    password_hash_parameters,
    password_needs_rehash,
    totp_code,
)
from app.domains.identity.context import ActorContext
from app.domains.identity.models import (
    AppUser,
    Role,
    UserRole,
    UserSession,
)
from app.domains.identity.service import MfaService, RoleService, UserService
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_role,
    create_user,
    credential_for,
    mfa_code_for,
    reauthenticate,
    sign_in,
)

PASSWORD = "password-123456"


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


def _admin_actor() -> ActorContext:
    return ActorContext(
        user_id=uuid.uuid4(),
        login="test-admin",
        display_name="Test Admin",
        permissions=frozenset({"identity:users:manage", "identity:roles:manage"}),
    )


def _production_settings(**overrides: object) -> Settings:
    values: dict[str, object] = {
        "environment": "production",
        "database_url": "postgresql+psycopg://user:pass@localhost:5432/warehouse2",
        "secret_key": SecretStr("x" * 32),
        "field_encryption_key": SecretStr(Fernet.generate_key().decode()),
        "session_cookie_secure": True,
        "scrypt_n": 2**17,
    }
    values.update(overrides)
    return Settings.model_validate(values)


def test_X_17_active_session_requires_mfa_after_role_grant(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    user = create_user(
        identity_session,
        login="role-grant-user",
        password=PASSWORD,
        role_codes=["BASIC"],
    )
    sign_in(identity_client, platform_engine, "role-grant-user", PASSWORD)

    finance = identity_session.execute(select(Role).where(Role.code == "FINANCE")).scalar_one()
    identity_session.add(UserRole(user_id=user.id, role_id=finance.id, assigned_by="test-admin"))
    identity_session.commit()

    blocked = identity_client.get("/api/v1/admin/users")
    assert blocked.status_code == 403
    assert blocked.json()["error"]["code"] == "mfa_required"
    assert blocked.json()["error"]["details"]["challenge_id"]

    challenge = identity_client.get("/api/v1/auth/session").json()
    assert challenge["status"] == "mfa_required"
    assert challenge["enrollment_required"] is True
    code = mfa_code_for(platform_engine, "role-grant-user")
    assert code is not None
    verified = identity_client.post(
        "/api/v1/auth/mfa/verify",
        json={"challenge_id": challenge["challenge_id"], "code": code},
    )
    assert verified.status_code == 200, verified.text
    assert identity_client.get("/api/v1/auth/session").json()["status"] == "authenticated"


def test_X_17_mfa_reset_requires_reauthentication_and_current_totp(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    target = create_user(
        identity_session,
        login="finance-reset",
        password=PASSWORD,
        role_codes=["FINANCE"],
    )
    sign_in(identity_client, platform_engine, "finance-reset", PASSWORD)

    denied = identity_client.post("/api/v1/auth/mfa/enrol")
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "reauthentication_required"

    no_totp = identity_client.post("/api/v1/auth/reauthenticate", json={"password": PASSWORD})
    assert no_totp.status_code == 401

    row = _session_for(platform_engine, "finance-reset")
    credential = credential_for(platform_engine, "finance-reset")
    assert credential is not None
    assert credential.confirmed_at is not None
    with Session(platform_engine) as session:
        stored = session.get(UserSession, row.id)
        assert stored is not None
        stored.reauthenticated_at = credential.confirmed_at - timedelta(seconds=1)
        session.commit()
    stale = identity_client.post("/api/v1/auth/mfa/enrol")
    assert stale.status_code == 403
    assert stale.json()["error"]["code"] == "reauthentication_required"

    reauthenticate(identity_client, platform_engine, "finance-reset", PASSWORD)
    enrolled = identity_client.post("/api/v1/auth/mfa/enrol")
    assert enrolled.status_code == 200, enrolled.text
    assert enrolled.json()["secret"]

    assert identity_client.post("/api/v1/auth/sign-out").status_code == 204
    sign_in(identity_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    no_reauth = identity_client.post(
        f"/api/v1/admin/users/{target.id}/mfa/reset",
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert no_reauth.status_code == 403
    assert no_reauth.json()["error"]["code"] == "reauthentication_required"

    reauthenticate(identity_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    reset = identity_client.post(
        f"/api/v1/admin/users/{target.id}/mfa/reset",
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert reset.status_code == 204, reset.text

    audit = identity_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "identity.mfa_reset",
            AuditEvent.entity_id == str(target.id),
        )
    ).scalar_one()
    assert audit.actor == ADMIN_LOGIN
    assert audit.privileged is True

    sessions = identity_session.execute(
        select(UserSession).where(UserSession.user_id == target.id)
    ).scalars()
    assert all(row.revoked_at is not None for row in sessions)


def test_X_17_reauthentication_requires_totp_when_enrolled(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        identity_session,
        login="reauth-finance",
        password=PASSWORD,
        role_codes=["FINANCE"],
    )
    sign_in(identity_client, platform_engine, "reauth-finance", PASSWORD)

    denied = identity_client.post("/api/v1/auth/reauthenticate", json={"password": PASSWORD})
    assert denied.status_code == 401

    reauthenticate(identity_client, platform_engine, "reauth-finance", PASSWORD)


def test_X_17_password_change_revokes_sessions(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    create_user(
        identity_session,
        login="password-user",
        password=PASSWORD,
        role_codes=["BASIC"],
    )
    application = identity_client.app
    first = TestClient(application)
    second = TestClient(application)
    try:
        sign_in(first, platform_engine, "password-user", PASSWORD)
        sign_in(second, platform_engine, "password-user", PASSWORD)

        payload = {
            "current_password": PASSWORD,
            "new_password": "new-password-123456",
        }
        denied = second.post("/api/v1/auth/password", json=payload)
        assert denied.status_code == 403
        assert denied.json()["error"]["code"] == "reauthentication_required"

        reauthenticate(second, platform_engine, "password-user", PASSWORD)
        changed = second.post("/api/v1/auth/password", json=payload)
        assert changed.status_code == 204, changed.text

        assert first.get("/api/v1/auth/session").json()["status"] == "expired"
        assert second.get("/api/v1/auth/session").json()["status"] == "authenticated"
    finally:
        first.close()
        second.close()


def test_X_16_totp_secret_is_encrypted_at_rest(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        identity_session,
        login="encrypted-mfa",
        password=PASSWORD,
        role_codes=["FINANCE"],
    )
    response = identity_client.post(
        "/api/v1/auth/sign-in",
        json={"login": "encrypted-mfa", "password": PASSWORD},
    )
    body = response.json()
    assert body["status"] == "mfa_required"
    secret = parse_qs(urlparse(body["otpauth_uri"]).query)["secret"][0]

    stored = credential_for(platform_engine, "encrypted-mfa")
    assert stored is not None
    assert stored.secret != secret
    assert secret not in stored.secret
    cipher = FieldCipher.from_settings(get_settings())
    assert cipher.is_encrypted(stored.secret)
    assert cipher.decrypt(stored.secret) == secret

    verified = identity_client.post(
        "/api/v1/auth/mfa/verify",
        json={"challenge_id": body["challenge_id"], "code": totp_code(secret)},
    )
    assert verified.status_code == 200, verified.text
    after = credential_for(platform_engine, "encrypted-mfa")
    assert after is not None
    assert secret not in after.secret


def test_X_17_totp_code_cannot_be_replayed(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        identity_session,
        login="replay-service",
        password=PASSWORD,
        role_codes=["FINANCE"],
    )
    with Session(platform_engine) as session:
        user = session.execute(
            select(AppUser).where(AppUser.login == "replay-service")
        ).scalar_one()
        mfa = MfaService(session, get_settings())
        enrolment = mfa.start_enrolment(user)
        fixed = datetime(2020, 1, 1, 12, 0, 0, tzinfo=UTC)
        code = totp_code(enrolment.secret, at=fixed)
        assert mfa.verify(user, code, at=fixed) is True
        assert mfa.verify(user, code, at=fixed) is False
        session.commit()

    create_user(
        identity_session,
        login="replay-api",
        password=PASSWORD,
        role_codes=["FINANCE"],
    )
    sign_in(identity_client, platform_engine, "replay-api", PASSWORD)
    replayed = identity_client.post(
        "/api/v1/auth/reauthenticate",
        json={"password": PASSWORD, "code": mfa_code_for(platform_engine, "replay-api")},
    )
    assert replayed.status_code == 401


def test_X_17_login_is_throttled_and_locks(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    create_user(
        identity_session,
        login="lockout-user",
        password=PASSWORD,
        role_codes=["BASIC"],
    )
    settings = get_settings()
    for _ in range(settings.auth_max_attempts):
        response = identity_client.post(
            "/api/v1/auth/sign-in",
            json={"login": "lockout-user", "password": "wrong-password-123"},
        )
        assert response.status_code == 401

    locked = identity_client.post(
        "/api/v1/auth/sign-in",
        json={"login": "lockout-user", "password": PASSWORD},
    )
    assert locked.status_code == 401

    audit = identity_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "identity.account_locked",
            AuditEvent.actor == "lockout-user",
        )
    ).scalar_one()
    assert audit.privileged is True
    assert audit.after_values is not None
    assert audit.after_values["factor"] == "password"

    with Session(platform_engine) as session:
        user = session.execute(select(AppUser).where(AppUser.login == "lockout-user")).scalar_one()
        user.locked_until = datetime.now(UTC) - timedelta(seconds=1)
        session.commit()

    recovered = identity_client.post(
        "/api/v1/auth/sign-in",
        json={"login": "lockout-user", "password": PASSWORD},
    )
    assert recovered.status_code == 200
    assert recovered.json()["status"] == "authenticated"


def test_X_17_pending_mfa_session_expires(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        identity_session,
        login="pending-user",
        password=PASSWORD,
        role_codes=["FINANCE"],
    )
    response = identity_client.post(
        "/api/v1/auth/sign-in",
        json={"login": "pending-user", "password": PASSWORD},
    )
    body = response.json()
    assert body["status"] == "mfa_required"

    row = _session_for(platform_engine, "pending-user")
    window = row.idle_expires_at - row.created_at
    expected = timedelta(minutes=get_settings().mfa_challenge_minutes)
    assert expected - timedelta(seconds=2) <= window <= expected + timedelta(seconds=2)

    with Session(platform_engine) as session:
        stored = session.get(UserSession, row.id)
        assert stored is not None
        stored.created_at = datetime.now(UTC) - timedelta(hours=1)
        stored.idle_expires_at = datetime.now(UTC) - timedelta(seconds=1)
        session.commit()

    expired = identity_client.post(
        "/api/v1/auth/mfa/verify",
        json={"challenge_id": body["challenge_id"], "code": "123456"},
    )
    assert expired.status_code == 401
    assert expired.json()["error"]["code"] == "session_expired"


def test_X_17_scrypt_work_factor_meets_production_minimum() -> None:
    with pytest.raises(ValidationError):
        _production_settings(scrypt_n=2**15)
    settings = _production_settings(scrypt_n=2**17)
    assert settings.scrypt_n >= 2**17

    encoded = hash_password(PASSWORD)
    parameters = password_hash_parameters(encoded)
    assert parameters is not None
    assert parameters[0] == 2**15
    assert password_needs_rehash(hash_password(PASSWORD, n=2**14), n=2**15, r=8, p=1)


def test_X_17_weak_scrypt_hash_is_upgraded_on_sign_in(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    user = create_user(
        identity_session,
        login="rehash-user",
        password=PASSWORD,
        role_codes=["BASIC"],
    )
    user.password_hash = hash_password(PASSWORD, n=2**14)
    identity_session.commit()

    sign_in(identity_client, platform_engine, "rehash-user", PASSWORD)

    with Session(platform_engine) as session:
        refreshed = session.get(AppUser, user.id)
        assert refreshed is not None
        parameters = password_hash_parameters(refreshed.password_hash)
        assert parameters is not None
        assert parameters[0] == get_settings().scrypt_n


def test_X_17_insecure_cookie_is_rejected_in_production() -> None:
    with pytest.raises(ValidationError):
        _production_settings(session_cookie_secure=False)
    with pytest.raises(ValidationError):
        _production_settings(field_encryption_key=None)
    with pytest.raises(ValidationError):
        _production_settings(secret_key=SecretStr("local-development-session-key-change-me"))


def test_X_17_role_changes_revoke_sessions_and_system_mfa_is_immutable(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    user = create_user(
        identity_session,
        login="role-change-user",
        password=PASSWORD,
        role_codes=["BASIC"],
    )
    sign_in(identity_client, platform_engine, "role-change-user", PASSWORD)

    UserService(identity_session, get_settings()).set_roles(
        actor=_admin_actor(),
        user_id=user.id,
        role_codes=["FINANCE"],
    )
    assert _session_for(platform_engine, "role-change-user").revoked_at is not None

    custom = create_role(identity_session, code="CUSTOM", permission_codes=["dashboard:view"])
    other = create_user(
        identity_session,
        login="custom-role-user",
        password=PASSWORD,
        role_codes=["CUSTOM"],
    )
    sign_in(identity_client, platform_engine, "custom-role-user", PASSWORD)
    RoleService(identity_session, get_settings()).update_role(
        actor=_admin_actor(),
        role_id=custom.id,
        requires_mfa=True,
    )
    assert _session_for(platform_engine, other.login).revoked_at is not None

    administrator = identity_session.execute(
        select(Role).where(Role.code == "ADMINISTRATOR")
    ).scalar_one()
    with pytest.raises(UnprocessableError):
        RoleService(identity_session, get_settings()).update_role(
            actor=_admin_actor(),
            role_id=administrator.id,
            requires_mfa=False,
        )


def test_X_17_mfa_reset_requires_admin_scope(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(
        identity_session,
        code="HELPDESK",
        permission_codes=["identity:users:manage", "identity:users:view"],
    )
    create_user(
        identity_session,
        login="helpdesk",
        password=PASSWORD,
        role_codes=["HELPDESK"],
    )
    target = create_user(
        identity_session,
        login="helpdesk-target",
        password=PASSWORD,
        role_codes=["VIEWER"],
    )
    sign_in(identity_client, platform_engine, "helpdesk", PASSWORD)
    reauthenticate(identity_client, platform_engine, "helpdesk", PASSWORD)

    denied = identity_client.post(
        f"/api/v1/admin/users/{target.id}/mfa/reset",
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "forbidden"
    assert denied.json()["error"]["details"]["required_scope"] == "identity:mfa:reset"
