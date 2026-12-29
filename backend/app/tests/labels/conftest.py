"""Fixtures for the label tests."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from app.tests.identity.conftest import create_role, create_user, sign_in
from app.tests.identity.conftest import identity_client as identity_client
from app.tests.identity.conftest import identity_session as identity_session
from app.tests.identity.conftest import seeded_identity as seeded_identity

PASSWORD = "password-123456"


@pytest.fixture(autouse=True)
def clean_labels(platform_engine: Engine) -> Iterator[None]:
    def clean() -> None:
        with platform_engine.begin() as connection:
            connection.execute(text("UPDATE app_user SET language = NULL"))
            connection.execute(text("DELETE FROM label_text"))
            connection.execute(text("DELETE FROM label_language WHERE code <> 'en'"))

    clean()
    yield
    clean()


@pytest.fixture()
def manager(
    identity_client: TestClient, identity_session: Session, platform_engine: Engine
) -> TestClient:
    create_role(
        identity_session,
        code="LABELS",
        permission_codes=["dashboard:view", "identity:self", "labels:manage"],
    )
    create_user(identity_session, login="labeller", password=PASSWORD, role_codes=["LABELS"])
    sign_in(identity_client, platform_engine, "labeller", PASSWORD)
    return identity_client
