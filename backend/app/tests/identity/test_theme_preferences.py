"""Theme preference tests (feature 03, MERIDIAN theme key)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import UnprocessableError
from app.domains.identity.context import ActorContext
from app.domains.identity.models import THEMES, AppUser
from app.domains.identity.service import UserService
from app.tests.identity.conftest import create_role, create_user, sign_in

PASSWORD = "password-123456"


def test_theme_preferences_accept_meridian_and_persist(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    user = create_user(
        identity_session,
        login="theme-meridian",
        password=PASSWORD,
        role_codes=["BASIC"],
    )
    user_id = user.id
    sign_in(identity_client, platform_engine, "theme-meridian", PASSWORD)

    updated = identity_client.patch(
        "/api/v1/auth/preferences",
        json={"theme": "meridian", "theme_mode": "dark"},
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["status"] == "authenticated"
    assert body["user"]["theme"] == "meridian"
    assert body["user"]["theme_mode"] == "dark"

    identity_session.expire_all()
    stored = identity_session.get(AppUser, user_id)
    assert stored is not None
    assert stored.theme == "meridian"
    assert stored.theme_mode == "dark"

    session = identity_client.get("/api/v1/auth/session")
    assert session.status_code == 200, session.text
    assert session.json()["user"]["theme"] == "meridian"

    invalid = identity_client.patch(
        "/api/v1/auth/preferences",
        json={"theme": "not-a-theme"},
    )
    assert invalid.status_code == 422
    identity_session.expire_all()
    unchanged = identity_session.get(AppUser, user_id)
    assert unchanged is not None
    assert unchanged.theme == "meridian"


def test_set_theme_accepts_meridian_and_rejects_unknown(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    assert "meridian" in THEMES
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    user = create_user(
        identity_session,
        login="theme-service",
        password=PASSWORD,
        role_codes=["BASIC"],
    )
    actor = ActorContext(
        user_id=user.id,
        login=user.login,
        display_name=user.display_name,
        permissions=frozenset({"identity:self"}),
    )
    service = UserService(identity_session, get_settings())

    service.set_theme(actor=actor, user=user, theme="meridian", theme_mode="light")
    assert user.theme == "meridian"
    assert user.theme_mode == "light"

    with pytest.raises(UnprocessableError):
        service.set_theme(actor=actor, user=user, theme="unknown", theme_mode=None)
    assert user.theme == "meridian"
