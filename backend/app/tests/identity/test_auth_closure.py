"""Regression tests closing the remaining authentication bypasses (X-17, X-18)."""

from __future__ import annotations

import contextlib
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import AuthenticationRequiredError
from app.core.security import totp_code
from app.domains.identity.models import AppUser, MfaCredential, Role, UserPermission
from app.domains.identity.service import MfaService, UserService
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_role,
    create_user,
    credential_for,
    mfa_code_for,
    mfa_secret_for,
    reauthenticate,
    sign_in,
)

PASSWORD = "password-123456"
_WITHHELD_FROM_BREAK_GLASS = {
    "identity:users:manage",
    "identity:roles:manage",
    "identity:grants:manage",
    "identity:mfa:reset",
    "identity:sessions:manage",
    "identity:break_glass:request",
    "system:admin",
}


def _raw_sign_in(client: TestClient, login: str, password: str) -> dict[str, Any]:
    response = client.post(
        "/api/v1/auth/sign-in",
        json={"login": login, "password": password},
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _sign_in_admin(client: TestClient, engine: Engine) -> None:
    sign_in(client, engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    reauthenticate(client, engine, ADMIN_LOGIN, ADMIN_PASSWORD)


def test_X_17_direct_grant_of_a_sensitive_scope_forces_mfa(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    user = create_user(
        identity_session,
        login="sensitive-grant",
        password=PASSWORD,
        role_codes=["BASIC"],
    )
    sign_in(identity_client, platform_engine, user.login, PASSWORD)

    # A grant that predates the session must still force a factor.
    identity_session.add(
        UserPermission(
            user_id=user.id,
            permission_code="identity:users:manage",
            granted_by="test",
            reason="Direct grant.",
        )
    )
    identity_session.commit()

    blocked = identity_client.get("/api/v1/admin/users")
    assert blocked.status_code == 403
    error = blocked.json()["error"]
    assert error["code"] == "mfa_required"
    assert error["details"]["challenge_id"]

    challenge = identity_client.get("/api/v1/auth/session").json()
    assert challenge["status"] == "mfa_required"
    assert challenge["enrollment_required"] is True
    code = mfa_code_for(platform_engine, user.login)
    assert code is not None
    verified = identity_client.post(
        "/api/v1/auth/mfa/verify",
        json={"challenge_id": challenge["challenge_id"], "code": code},
    )
    assert verified.status_code == 200, verified.text
    assert identity_client.get("/api/v1/auth/session").json()["status"] == "authenticated"


def test_X_17_grant_change_revokes_sessions_and_forces_mfa_on_sign_in(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    target = create_user(
        identity_session,
        login="grant-revoked",
        password=PASSWORD,
        role_codes=["BASIC"],
    )
    application = identity_client.app
    user_client = TestClient(application)
    admin_client = TestClient(application)
    try:
        sign_in(user_client, platform_engine, target.login, PASSWORD)
        _sign_in_admin(admin_client, platform_engine)

        granted = admin_client.put(
            f"/api/v1/admin/users/{target.id}/permissions",
            json={
                "permission_codes": ["identity:users:manage"],
                "reason": "Temporary user administration cover.",
            },
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        assert granted.status_code == 200, granted.text

        revoked = user_client.get("/api/v1/auth/session").json()
        assert revoked["status"] == "expired"

        challenge = _raw_sign_in(user_client, target.login, PASSWORD)
        assert challenge["status"] == "mfa_required"
        assert challenge["enrollment_required"] is True
    finally:
        user_client.close()
        admin_client.close()


def test_X_17_role_permission_edit_revokes_holders_and_forces_mfa(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    custom = create_role(identity_session, code="CUSTOM", permission_codes=["dashboard:view"])
    target = create_user(
        identity_session,
        login="role-edit-holder",
        password=PASSWORD,
        role_codes=["CUSTOM"],
    )
    application = identity_client.app
    user_client = TestClient(application)
    admin_client = TestClient(application)
    try:
        sign_in(user_client, platform_engine, target.login, PASSWORD)
        _sign_in_admin(admin_client, platform_engine)

        updated = admin_client.put(
            f"/api/v1/admin/roles/{custom.id}/permissions",
            json={"permission_codes": ["dashboard:view", "identity:users:manage"]},
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        assert updated.status_code == 200, updated.text

        revoked = user_client.get("/api/v1/auth/session").json()
        assert revoked["status"] == "expired"

        challenge = _raw_sign_in(user_client, target.login, PASSWORD)
        assert challenge["status"] == "mfa_required"
        assert challenge["enrollment_required"] is True
    finally:
        user_client.close()
        admin_client.close()


def test_X_18_break_glass_cannot_change_users_roles_or_grants(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    target = create_user(
        identity_session,
        login="break-glass-admin-attempt",
        password=PASSWORD,
        role_codes=["VIEWER"],
    )
    viewer_role = identity_session.execute(select(Role).where(Role.code == "VIEWER")).scalar_one()
    application = identity_client.app
    admin_client = TestClient(application)
    try:
        _sign_in_admin(admin_client, platform_engine)
        granted = admin_client.post(
            "/api/v1/admin/break-glass",
            json={
                "user_id": str(target.id),
                "reason": "Emergency year-end stock count while the controller is away.",
                "duration_minutes": 10,
            },
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        assert granted.status_code == 201, granted.text

        sign_in(identity_client, platform_engine, target.login, PASSWORD)
        reauthenticate(identity_client, platform_engine, target.login, PASSWORD)
        session = identity_client.get("/api/v1/auth/session").json()
        assert session["user"]["break_glass"]
        permissions = set(session["user"]["permissions"])
        assert "accounting:period:close" in permissions
        assert not permissions & _WITHHELD_FROM_BREAK_GLASS

        headers = {"Idempotency-Key": str(uuid.uuid4())}
        denied_user = identity_client.post(
            "/api/v1/admin/users",
            json={
                "login": "break-glass-created",
                "display_name": "Break Glass Created",
                "password": PASSWORD,
                "permission_codes": ["system:admin"],
                "grant_reason": "Permanent access from a temporary grant.",
            },
            headers=headers,
        )
        assert denied_user.status_code == 403
        assert (
            denied_user.json()["error"]["details"]["policy"] == "no_break_glass_identity_mutation"
        )

        denied_roles = identity_client.put(
            f"/api/v1/admin/roles/{viewer_role.id}/permissions",
            json={"permission_codes": ["dashboard:view", "system:admin"]},
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        assert denied_roles.status_code == 403
        assert (
            denied_roles.json()["error"]["details"]["policy"] == "no_break_glass_identity_mutation"
        )

        denied_role_create = identity_client.post(
            "/api/v1/admin/roles",
            json={
                "code": "BREAK_GLASS_CREATED",
                "name": "Break Glass Created",
                "permission_codes": ["dashboard:view"],
            },
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        assert denied_role_create.status_code == 403
        assert (
            denied_role_create.json()["error"]["details"]["policy"]
            == "no_break_glass_identity_mutation"
        )

        denied_role_update = identity_client.patch(
            f"/api/v1/admin/roles/{viewer_role.id}",
            json={"name": "Break Glass Renamed"},
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        assert denied_role_update.status_code == 403
        assert (
            denied_role_update.json()["error"]["details"]["policy"]
            == "no_break_glass_identity_mutation"
        )

        denied_grants = identity_client.put(
            f"/api/v1/admin/users/{target.id}/permissions",
            json={
                "permission_codes": ["system:admin"],
                "reason": "Make the emergency grant permanent.",
            },
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        assert denied_grants.status_code == 403
        assert (
            denied_grants.json()["error"]["details"]["policy"] == "no_break_glass_identity_mutation"
        )

        # Ordinary operational reads still work under break-glass.
        assert identity_client.get("/api/v1/admin/users").status_code == 200
        assert identity_client.get("/api/v1/audit").status_code == 200
        assert identity_client.get("/api/v1/imports/definitions").status_code == 200
    finally:
        admin_client.close()


def test_X_17_totp_replay_is_atomic_under_concurrency(
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(identity_session, login="concurrent-totp", password=PASSWORD)
    with Session(platform_engine) as session:
        stored = session.execute(
            select(AppUser).where(AppUser.login == "concurrent-totp")
        ).scalar_one()
        enrolment = MfaService(session, get_settings()).start_enrolment(stored)
        session.commit()
    fixed = datetime(2020, 1, 1, 12, 0, 0, tzinfo=UTC)
    code = totp_code(enrolment.secret, at=fixed)
    barrier = threading.Barrier(2)

    def attempt(_: int) -> bool:
        with Session(platform_engine) as session:
            user = session.execute(
                select(AppUser).where(AppUser.login == "concurrent-totp")
            ).scalar_one()
            service = MfaService(session, get_settings())
            barrier.wait()
            result = service.verify(user, code, at=fixed)
            session.commit()
            return result

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(attempt, range(2)))

    assert sorted(results) == [False, True]


def test_X_17_failed_attempts_are_counted_atomically(
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(identity_session, login="concurrent-lockout", password=PASSWORD)
    max_attempts = get_settings().auth_max_attempts
    barrier = threading.Barrier(max_attempts)

    def attempt(_: int) -> None:
        with Session(platform_engine) as session:
            user = session.execute(
                select(AppUser).where(AppUser.login == "concurrent-lockout")
            ).scalar_one()
            users = UserService(session, get_settings())
            barrier.wait()
            with contextlib.suppress(AuthenticationRequiredError):
                users.check_password(user, "wrong-password-000")
            session.commit()

    with ThreadPoolExecutor(max_workers=max_attempts) as pool:
        list(pool.map(attempt, range(max_attempts)))

    with Session(platform_engine) as session:
        refreshed = session.execute(
            select(AppUser).where(AppUser.login == "concurrent-lockout")
        ).scalar_one()
        assert refreshed.failed_password_attempts == max_attempts
        assert refreshed.locked_until is not None
        assert refreshed.locked_until > datetime.now(UTC)


def test_X_17_mfa_rotation_stages_the_new_factor_until_verified(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    user = create_user(
        identity_session,
        login="rotation-staged",
        password=PASSWORD,
        role_codes=["FINANCE"],
    )
    sign_in(identity_client, platform_engine, user.login, PASSWORD)
    old_secret = mfa_secret_for(platform_engine, user.login)
    assert old_secret is not None

    reauthenticate(identity_client, platform_engine, user.login, PASSWORD)
    enrolled = identity_client.post("/api/v1/auth/mfa/enrol")
    assert enrolled.status_code == 200, enrolled.text
    new_secret = enrolled.json()["secret"]
    assert new_secret != old_secret

    staged = credential_for(platform_engine, user.login)
    assert staged is not None
    assert staged.pending_secret is not None
    assert staged.confirmed_at is not None
    assert mfa_secret_for(platform_engine, user.login) == old_secret

    verified = identity_client.post(
        "/api/v1/auth/mfa/enrol/verify",
        json={"code": totp_code(new_secret)},
    )
    assert verified.status_code == 200, verified.text
    swapped = credential_for(platform_engine, user.login)
    assert swapped is not None
    assert swapped.pending_secret is None
    assert mfa_secret_for(platform_engine, user.login) == new_secret


def test_X_17_abandoned_mfa_rotation_keeps_the_old_factor(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    user = create_user(
        identity_session,
        login="rotation-abandoned",
        password=PASSWORD,
        role_codes=["FINANCE"],
    )
    sign_in(identity_client, platform_engine, user.login, PASSWORD)
    old_secret = mfa_secret_for(platform_engine, user.login)
    assert old_secret is not None

    reauthenticate(identity_client, platform_engine, user.login, PASSWORD)
    enrolled = identity_client.post("/api/v1/auth/mfa/enrol")
    assert enrolled.status_code == 200, enrolled.text
    assert enrolled.json()["secret"] != old_secret
    assert identity_client.post("/api/v1/auth/sign-out").status_code == 204

    # Simulate the clock advancing past the last consumed step.
    with Session(platform_engine) as session:
        stored_user = session.execute(
            select(AppUser).where(AppUser.login == user.login)
        ).scalar_one()
        credential = session.execute(
            select(MfaCredential).where(MfaCredential.user_id == stored_user.id)
        ).scalar_one()
        credential.last_used_counter = None
        session.commit()

    challenge = _raw_sign_in(identity_client, user.login, PASSWORD)
    assert challenge["status"] == "mfa_required"
    assert challenge["enrollment_required"] is False
    verified = identity_client.post(
        "/api/v1/auth/mfa/verify",
        json={
            "challenge_id": challenge["challenge_id"],
            "code": totp_code(old_secret),
        },
    )
    assert verified.status_code == 200, verified.text

    still_staged = credential_for(platform_engine, user.login)
    assert still_staged is not None
    assert still_staged.pending_secret is not None
    assert mfa_secret_for(platform_engine, user.login) == old_secret
