"""AppUser email amendments (X-34, feature 03 post-build).

Email is optional, unique case-insensitively and format-validated; it is for
alerts/notifications only — login remains the sign-in identifier.
"""

from __future__ import annotations

import uuid

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_user,
    reauthenticate,
    sign_in,
)

PASSWORD = "password-123456"


def _admin_sign_in(client: TestClient, engine: Engine) -> None:
    sign_in(client, engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    reauthenticate(client, engine, ADMIN_LOGIN, ADMIN_PASSWORD)


def _create_user(client: TestClient, login: str, email: str | None) -> dict[str, object]:
    payload: dict[str, object] = {
        "login": login,
        "display_name": login.upper(),
        "password": PASSWORD,
    }
    if email is not None:
        payload["email"] = email
    response = client.post(
        "/api/v1/admin/users",
        json=payload,
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert response.status_code == 201, response.text
    body: dict[str, object] = response.json()
    return body


def test_X_34_user_email_is_optional_and_returned(
    identity_client: TestClient, platform_engine: Engine
) -> None:
    _admin_sign_in(identity_client, platform_engine)

    without = _create_user(identity_client, "no-email-user", None)
    assert without["email"] is None

    with_email = _create_user(identity_client, "email-user", "Alerts.User@Example.com")
    assert with_email["email"] == "Alerts.User@Example.com"

    detail = identity_client.get(f"/api/v1/admin/users/{with_email['id']}")
    assert detail.status_code == 200
    assert detail.json()["email"] == "Alerts.User@Example.com"
    # Login remains the identifier; email is never a credential.
    assert detail.json()["login"] == "email-user"


def test_X_34_user_email_is_unique_case_insensitively(
    identity_client: TestClient, platform_engine: Engine
) -> None:
    _admin_sign_in(identity_client, platform_engine)
    _create_user(identity_client, "email-first", "shared.alerts@example.com")

    duplicate = identity_client.post(
        "/api/v1/admin/users",
        json={
            "login": "email-second",
            "display_name": "Second",
            "password": PASSWORD,
            "email": "SHARED.ALERTS@EXAMPLE.COM",
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["details"]["field"] == "email"

    # The same rule applies on update.
    other = _create_user(identity_client, "email-other", "other@example.com")
    refused = identity_client.patch(
        f"/api/v1/admin/users/{other['id']}",
        json={"email": "Shared.Alerts@Example.com"},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert refused.status_code == 409


def test_X_34_user_email_format_is_validated(
    identity_client: TestClient, platform_engine: Engine
) -> None:
    _admin_sign_in(identity_client, platform_engine)

    for index, bad in enumerate(("not-an-email", "missing-dot@example", "two@@example.com")):
        response = identity_client.post(
            "/api/v1/admin/users",
            json={
                "login": f"bad-email-{index}",
                "display_name": "Bad",
                "password": PASSWORD,
                "email": bad,
            },
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        assert response.status_code == 422, (bad, response.text)


def test_X_34_user_email_update_and_clear_are_audited(
    identity_client: TestClient, identity_session: Session, platform_engine: Engine
) -> None:
    _admin_sign_in(identity_client, platform_engine)
    created = _create_user(identity_client, "email-update-user", "before@example.com")

    updated = identity_client.patch(
        f"/api/v1/admin/users/{created['id']}",
        json={"email": "after@example.com"},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["email"] == "after@example.com"

    cleared = identity_client.patch(
        f"/api/v1/admin/users/{created['id']}",
        json={"clear_email": True},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["email"] is None

    events = (
        identity_session.execute(
            select(AuditEvent).where(AuditEvent.action == "identity.user_updated")
        )
        .scalars()
        .all()
    )
    assert events
    assert any((event.after_values or {}).get("email") == "after@example.com" for event in events)


def test_X_34_multiple_users_may_have_no_email(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    _admin_sign_in(identity_client, platform_engine)
    create_user(identity_session, login="db-no-email-1", password=PASSWORD)
    create_user(identity_session, login="db-no-email-2", password=PASSWORD)
    _create_user(identity_client, "api-no-email-1", None)
    _create_user(identity_client, "api-no-email-2", None)
    # Reaching this point without a 409 proves NULLs do not collide.
