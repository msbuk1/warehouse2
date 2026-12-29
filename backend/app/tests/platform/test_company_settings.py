"""Company settings: the help address (UI-08)."""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_role,
    create_user,
    sign_in,
)
from app.tests.identity.conftest import identity_client as identity_client
from app.tests.identity.conftest import identity_session as identity_session
from app.tests.identity.conftest import seeded_identity as seeded_identity

URL = "/api/v1/company-settings"
PASSWORD = "password-123456"
HELP = "https://help.example.com/manual/"


@pytest.fixture(autouse=True)
def clean_settings(platform_engine: Engine) -> Iterator[None]:
    def clean() -> None:
        with platform_engine.begin() as connection:
            connection.execute(text("UPDATE company_setting SET help_url = NULL, version = 1"))

    clean()
    yield
    clean()


def save(client: TestClient, value: str | None, version: int = 1) -> Any:
    return client.patch(
        URL,
        json={"help_url": value},
        headers={"If-Match": f'"{version}"', "Idempotency-Key": str(uuid.uuid4())},
    )


@pytest.fixture()
def admin(identity_client: TestClient, platform_engine: Engine) -> TestClient:
    sign_in(identity_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    return identity_client


def test_UI_08_help_address_starts_blank_and_can_be_set_and_cleared(
    admin: TestClient, identity_session: Session
) -> None:
    first = admin.get(URL)
    assert first.json() == {"help_url": None, "version": 1}
    assert first.headers["ETag"] == '"1"'

    saved = save(admin, f"  {HELP}  ")
    assert saved.status_code == 200, saved.text
    assert saved.json() == {"help_url": HELP, "version": 2}
    assert admin.get(URL).json()["help_url"] == HELP

    assert save(admin, "https://other.example.com", version=1).status_code == 409
    assert save(admin, " ", version=2).json() == {"help_url": None, "version": 3}

    events = identity_session.scalars(
        select(AuditEvent)
        .where(AuditEvent.action == "company.settings_changed")
        .order_by(AuditEvent.occurred_at)
    ).all()
    assert [event.after_values for event in events] == [{"help_url": HELP}, {"help_url": None}]


@pytest.mark.parametrize(
    "value",
    [
        "http://help.example.com",
        "help.example.com",
        "https://",
        "https:help.example.com",
        "javascript:alert(1)",
        "https://user:secret@help.example.com",
        "https://help.example.com/a page",
        "https://help.example.com:port/",
        "https://help.example.com\\@other.example.com",
    ],
)
def test_UI_08_only_a_full_https_address_is_accepted(admin: TestClient, value: str) -> None:
    refused = save(admin, value)
    assert refused.status_code == 422, refused.text
    assert refused.json()["error"]["details"] == {"field": "help_url"}
    assert admin.get(URL).json()["help_url"] is None


def test_UI_08_address_scheme_may_be_typed_in_capitals(admin: TestClient) -> None:
    assert save(admin, "HTTPS://help.example.com").json()["help_url"] == "https://help.example.com"


def test_UI_08_every_user_can_read_but_only_settings_editors_can_change(
    identity_client: TestClient, identity_session: Session, platform_engine: Engine
) -> None:
    assert identity_client.get(URL).status_code == 401
    create_role(identity_session, code="BASIC", permission_codes=["identity:self"])
    create_user(identity_session, login="basic", password=PASSWORD, role_codes=["BASIC"])
    sign_in(identity_client, platform_engine, "basic", PASSWORD)
    assert identity_client.get(URL).status_code == 200
    assert save(identity_client, HELP).status_code == 403

    # A role whose own bundle has no identity:self still reads it.
    create_user(identity_session, login="reporter", password=PASSWORD, role_codes=["REPORTING"])
    sign_in(identity_client, platform_engine, "reporter", PASSWORD)
    assert identity_client.get(URL).status_code == 200
