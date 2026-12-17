"""Theme preference tests (feature 03, MERIDIAN-only theme)."""

from __future__ import annotations

from typing import cast

import pytest
from fastapi import FastAPI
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
REMOVED_THEMES = ("as400", "classic", "nord", "gruvbox", "solarized")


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

    mode_only = identity_client.patch(
        "/api/v1/auth/preferences",
        json={"theme_mode": "light"},
    )
    assert mode_only.status_code == 200, mode_only.text
    assert mode_only.json()["user"]["theme"] == "meridian"
    assert mode_only.json()["user"]["theme_mode"] == "light"

    for rejected in (*REMOVED_THEMES, "not-a-theme"):
        invalid = identity_client.patch(
            "/api/v1/auth/preferences",
            json={"theme": rejected},
        )
        assert invalid.status_code == 422, rejected
        identity_session.expire_all()
        unchanged = identity_session.get(AppUser, user_id)
        assert unchanged is not None
        assert unchanged.theme == "meridian"
        assert unchanged.theme_mode == "light"


def test_set_theme_accepts_meridian_and_rejects_unknown(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    assert THEMES == ("meridian",)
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

    service.set_theme(actor=actor, user=user, theme=None, theme_mode="dark")
    assert user.theme == "meridian"
    assert user.theme_mode == "dark"

    for rejected in (*REMOVED_THEMES, "unknown"):
        with pytest.raises(UnprocessableError, match=r"Unknown theme\."):
            service.set_theme(actor=actor, user=user, theme=rejected, theme_mode=None)
        assert user.theme == "meridian"

    with pytest.raises(UnprocessableError):
        service.set_theme(actor=actor, user=user, theme=None, theme_mode="sepia")
    assert user.theme_mode == "dark"


def test_openapi_theme_enum_is_meridian_only(client: TestClient) -> None:
    application = cast(FastAPI, client.app)
    schemas = application.openapi()["components"]["schemas"]
    for name in ("AuthUserOut", "UserOut", "ThemePreferenceRequest"):
        theme_schema = schemas[name]["properties"]["theme"]
        branches = theme_schema["anyOf"]
        assert {"type": "null"} in branches, name
        non_null = [branch for branch in branches if branch.get("type") != "null"]
        assert len(non_null) == 1, name
        branch = non_null[0]
        assert branch.get("const") == "meridian" or branch.get("enum") == ["meridian"], name
