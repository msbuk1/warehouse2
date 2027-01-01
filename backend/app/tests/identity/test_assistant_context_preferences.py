"""Assistant preference tests (feature 48, AST-09).

The preference is saved through the same self-service write path as the
theme, language and inspector preferences: ``PATCH /api/v1/auth/preferences``
acting only on the signed-in user's own record. It is blank by default,
capped at 1,000 characters, stripped of surrounding whitespace, and never
names another user.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import UnprocessableError
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.identity.service import UserService
from app.tests.identity.conftest import create_role, create_user, sign_in

PASSWORD = "password-123456"
PREFERENCES_PATH = "/api/v1/auth/preferences"
SESSION_PATH = "/api/v1/auth/session"


def _signed_in_user(
    client: TestClient,
    session: Session,
    engine: Engine,
    login: str,
) -> AppUser:
    create_role(session, code="BASIC", permission_codes=["dashboard:view"])
    user = create_user(session, login=login, password=PASSWORD, role_codes=["BASIC"])
    sign_in(client, engine, login, PASSWORD)
    return user


def test_AST_09_assistant_context_defaults_blank_and_saves_to_own_account(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    user = _signed_in_user(identity_client, identity_session, platform_engine, "ast09-owner")
    user_id = user.id

    session_body = identity_client.get(SESSION_PATH)
    assert session_body.status_code == 200, session_body.text
    assert session_body.json()["user"]["assistant_context"] == ""

    updated = identity_client.patch(
        PREFERENCES_PATH,
        json={"assistant_context": "  Prefer short answers.  "},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["user"]["assistant_context"] == "Prefer short answers."

    identity_session.expire_all()
    stored = identity_session.get(AppUser, user_id)
    assert stored is not None
    assert stored.assistant_context == "Prefer short answers."

    refreshed = identity_client.get(SESSION_PATH)
    assert refreshed.json()["user"]["assistant_context"] == "Prefer short answers."


def test_AST_09_assistant_context_over_limit_is_rejected_and_unchanged(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    user = _signed_in_user(identity_client, identity_session, platform_engine, "ast09-limit")
    user_id = user.id
    saved = identity_client.patch(PREFERENCES_PATH, json={"assistant_context": "Keep me."})
    assert saved.status_code == 200, saved.text

    rejected = identity_client.patch(PREFERENCES_PATH, json={"assistant_context": "x" * 1001})
    assert rejected.status_code == 422, rejected.text

    identity_session.expire_all()
    stored = identity_session.get(AppUser, user_id)
    assert stored is not None
    assert stored.assistant_context == "Keep me."


def test_AST_09_assistant_context_service_strips_and_rejects_over_limit(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    user = create_user(
        identity_session, login="ast09-service", password=PASSWORD, role_codes=["BASIC"]
    )
    actor = ActorContext(
        user_id=user.id,
        login=user.login,
        display_name=user.display_name,
        permissions=frozenset({"identity:self"}),
    )
    service = UserService(identity_session, get_settings())

    service.set_display_preferences(
        actor=actor,
        user=user,
        theme=None,
        theme_mode=None,
        assistant_context="  Focus on stock.  ",
    )
    assert user.assistant_context == "Focus on stock."

    with pytest.raises(UnprocessableError, match=r"1,000 characters"):
        service.set_display_preferences(
            actor=actor,
            user=user,
            theme=None,
            theme_mode=None,
            assistant_context="y" * 1001,
        )
    assert user.assistant_context == "Focus on stock."


def test_AST_09_assistant_context_blank_clears_and_omitted_field_leaves_value(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    user = _signed_in_user(identity_client, identity_session, platform_engine, "ast09-clear")
    user_id = user.id
    saved = identity_client.patch(
        PREFERENCES_PATH, json={"assistant_context": "Temporary preference."}
    )
    assert saved.status_code == 200, saved.text

    # Omitting the field leaves the saved value alone, like its siblings.
    theme_only = identity_client.patch(PREFERENCES_PATH, json={"theme": "standard"})
    assert theme_only.status_code == 200, theme_only.text
    assert theme_only.json()["user"]["assistant_context"] == "Temporary preference."

    cleared = identity_client.patch(PREFERENCES_PATH, json={"assistant_context": ""})
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["user"]["assistant_context"] == ""

    identity_session.expire_all()
    stored = identity_session.get(AppUser, user_id)
    assert stored is not None
    assert stored.assistant_context == ""


def test_AST_09_assistant_context_cannot_read_or_set_another_users(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(identity_session, code="BASIC", permission_codes=["dashboard:view"])
    owner = create_user(
        identity_session, login="ast09-owner-a", password=PASSWORD, role_codes=["BASIC"]
    )
    other = create_user(
        identity_session, login="ast09-owner-b", password=PASSWORD, role_codes=["BASIC"]
    )
    sign_in(identity_client, platform_engine, "ast09-owner-a", PASSWORD)

    # The write path names no target user: a stray user_id is ignored and the
    # value still lands only on the signed-in user's own account.
    updated = identity_client.patch(
        PREFERENCES_PATH,
        json={"assistant_context": "Only mine.", "user_id": str(other.id)},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["user"]["id"] == str(owner.id)
    assert updated.json()["user"]["assistant_context"] == "Only mine."

    identity_session.expire_all()
    stored_other = identity_session.get(AppUser, other.id)
    assert stored_other is not None
    assert stored_other.assistant_context == ""

    # The other user reads only their own (blank) preference.
    sign_in(identity_client, platform_engine, "ast09-owner-b", PASSWORD)
    session_body = identity_client.get(SESSION_PATH)
    assert session_body.json()["user"]["id"] == str(other.id)
    assert session_body.json()["user"]["assistant_context"] == ""


def test_AST_09_assistant_context_requires_sign_in(identity_client: TestClient) -> None:
    response = identity_client.patch(PREFERENCES_PATH, json={"assistant_context": "No session."})
    assert response.status_code == 401
