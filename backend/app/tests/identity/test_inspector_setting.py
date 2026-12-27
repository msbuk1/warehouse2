"""The saved record inspector setting (feature 40; INS-01, INS-02)."""

from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, select
from sqlalchemy.orm import Session

from app.domains.identity.models import AppUser, UserRole
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_role,
    create_user,
    sign_in,
)

PASSWORD = "inspector-password-123"
PREFERENCES = "/api/v1/auth/preferences"


def _reporter(client: TestClient, session: Session, engine: Engine) -> AppUser:
    """Sign in a new user who holds the Reporting role."""

    user = create_user(session, login="reader", password=PASSWORD, role_codes=["REPORTING"])
    sign_in(client, engine, "reader", PASSWORD)
    return user


def _setting(client: TestClient) -> bool:
    """Return the setting from the session response."""

    enabled: bool = client.get("/api/v1/auth/session").json()["user"]["inspector_enabled"]
    return enabled


def test_INS_01_administrator_cannot_turn_the_inspector_on(
    identity_client: TestClient, identity_session: Session, platform_engine: Engine
) -> None:
    sign_in(identity_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)

    refused = identity_client.patch(PREFERENCES, json={"inspector_enabled": True})
    assert refused.status_code == 403


def test_INS_02_inspector_is_off_by_default(
    identity_client: TestClient, identity_session: Session, platform_engine: Engine
) -> None:
    _reporter(identity_client, identity_session, platform_engine)

    assert _setting(identity_client) is False


def test_INS_02_setting_affects_only_the_current_user(
    identity_client: TestClient, identity_session: Session, platform_engine: Engine
) -> None:
    other = create_user(
        identity_session, login="other", password=PASSWORD, role_codes=["REPORTING"]
    )
    user_id = _reporter(identity_client, identity_session, platform_engine).id

    updated = identity_client.patch(PREFERENCES, json={"inspector_enabled": True})
    assert updated.status_code == 200, updated.text
    assert updated.json()["user"]["inspector_enabled"] is True
    # Saving another preference leaves the setting alone.
    updated = identity_client.patch(PREFERENCES, json={"density": "compact"})
    assert updated.json()["user"]["inspector_enabled"] is True

    identity_session.expire_all()
    assert identity_session.get_one(AppUser, user_id).inspector_enabled is True
    assert identity_session.get_one(AppUser, other.id).inspector_enabled is False
    event = identity_session.scalars(
        select(AuditEvent)
        .where(AuditEvent.action == "identity.display_preferences_changed")
        .order_by(AuditEvent.id)
        .limit(1)
    ).one()
    assert (event.before_values or {})["inspector_enabled"] is False
    assert (event.after_values or {})["inspector_enabled"] is True


def test_INS_02_cannot_enable_without_reporting_permission(
    identity_client: TestClient, identity_session: Session, platform_engine: Engine
) -> None:
    create_role(identity_session, code="PLAIN", permission_codes=["dashboard:view"])
    user = create_user(identity_session, login="plain", password=PASSWORD, role_codes=["PLAIN"])
    sign_in(identity_client, platform_engine, "plain", PASSWORD)

    refused = identity_client.patch(
        PREFERENCES, json={"inspector_enabled": True, "density": "compact"}
    )
    assert refused.status_code == 403
    assert identity_client.patch(PREFERENCES, json={"inspector_enabled": False}).status_code == 200
    identity_session.expire_all()
    stored = identity_session.get_one(AppUser, user.id)
    assert (stored.inspector_enabled, stored.density) == (False, None)


def test_INS_02_setting_reads_as_off_after_the_role_is_removed(
    identity_client: TestClient, identity_session: Session, platform_engine: Engine
) -> None:
    user_id = _reporter(identity_client, identity_session, platform_engine).id
    identity_client.patch(PREFERENCES, json={"inspector_enabled": True})

    identity_session.execute(delete(UserRole).where(UserRole.user_id == user_id))
    identity_session.commit()

    assert _setting(identity_client) is False
