"""SMTP settings API, encryption, audit, test-connection and permission tests.

Covers design section 2 and the section 8 settings tests: the password is
encrypted at rest with ``FieldCipher`` and never returned or audited, the
PATCH is partial with write-only password semantics, every change audits
``email.settings_changed``, test-connection goes through the
``SmtpTransport`` seam and bounds any failure to the fixed error enum, and
the three ``documents:emailing:*`` scopes are granted exactly as section 7
tables them.
"""

from __future__ import annotations

import smtplib
import ssl
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.field_crypto import FieldCipher
from app.domains.emailing.models import CompanyEmailSetting
from app.domains.identity.policy import (
    ADMINISTRATOR_CODE,
    BREAK_GLASS_CODE,
    BREAK_GLASS_WITHHELD_PERMISSIONS,
    FINANCE_CODE,
    OPERATIONS_CODE,
    PERMISSION_CATALOGUE,
    PERMISSION_CATALOGUE_VERSION,
    ROLE_PERMISSION_BUNDLES,
    SUPERVISOR_CODE,
    VIEWER_CODE,
    is_sensitive_permission,
)
from app.domains.platform.models import AuditEvent
from app.tests.emailing.conftest import (
    EMAIL_SETTINGS_URL,
    SENT_PASSWORD,
    FakeSmtpTransport,
    configure_email_settings,
)
from app.tests.identity.conftest import create_role, create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers

EMAILING_SCOPES = {
    "documents:emailing:view",
    "documents:emailing:manage",
    "documents:emailing:send",
}

SETTINGS_PAYLOAD: dict[str, Any] = {
    "host": "smtp.example.com",
    "port": 587,
    "tls_mode": "STARTTLS",
    "username": "mailer",
    "password": SENT_PASSWORD,
    "from_address": "billing@example.com",
    "from_name": "Warehouse Two",
}


# ---------------------------------------------------------------------------
# Catalogue and bundle grants (design section 7)
# ---------------------------------------------------------------------------


def test_emailing_permission_catalogue_grants_and_sensitive_manage() -> None:
    assert PERMISSION_CATALOGUE_VERSION == "2026-12-28.20"
    codes = {item.code for item in PERMISSION_CATALOGUE}
    assert codes >= EMAILING_SCOPES

    finance = ROLE_PERMISSION_BUNDLES[FINANCE_CODE]
    assert finance >= EMAILING_SCOPES

    operations = ROLE_PERMISSION_BUNDLES[OPERATIONS_CODE]
    assert {"documents:emailing:view", "documents:emailing:send"} <= operations
    assert "documents:emailing:manage" not in operations

    supervisor = ROLE_PERMISSION_BUNDLES[SUPERVISOR_CODE]
    assert "documents:emailing:view" in supervisor
    assert "documents:emailing:manage" not in supervisor
    assert "documents:emailing:send" not in supervisor

    viewer = ROLE_PERMISSION_BUNDLES[VIEWER_CODE]
    assert "documents:emailing:view" in viewer
    assert "documents:emailing:manage" not in viewer
    assert "documents:emailing:send" not in viewer

    # ADMINISTRATOR and BREAK_GLASS pick the scopes up from the whole
    # catalogue; manage is not withheld from break-glass.
    assert ROLE_PERMISSION_BUNDLES[ADMINISTRATOR_CODE] >= EMAILING_SCOPES
    assert ROLE_PERMISSION_BUNDLES[BREAK_GLASS_CODE] >= EMAILING_SCOPES
    assert "documents:emailing:manage" not in BREAK_GLASS_WITHHELD_PERMISSIONS

    assert is_sensitive_permission("documents:emailing:manage")
    assert not is_sensitive_permission("documents:emailing:view")
    assert not is_sensitive_permission("documents:emailing:send")


# ---------------------------------------------------------------------------
# Encryption at rest and the write-only password
# ---------------------------------------------------------------------------


def test_email_settings_password_is_encrypted_at_rest_and_never_returned(
    admin_client: TestClient,
    emailing_session: Session,
    platform_engine: Engine,
    app: FastAPI,
) -> None:
    secret = "sup3r-secret-smtp-pass"
    response = admin_client.patch(
        EMAIL_SETTINGS_URL,
        json={**SETTINGS_PAYLOAD, "password": secret},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["password_set"] is True
    assert "password" not in body
    assert "password_encrypted" not in body
    assert secret not in response.text
    assert response.headers["ETag"] == f'"{body["version"]}"'

    emailing_session.expire_all()
    row = emailing_session.get(CompanyEmailSetting, 1)
    assert row is not None
    assert row.password_encrypted is not None
    assert row.password_encrypted.startswith("enc:v1:")
    assert secret not in row.password_encrypted
    cipher = FieldCipher.from_settings(app.state.settings)
    assert cipher.decrypt(row.password_encrypted) == secret

    fetched = admin_client.get(EMAIL_SETTINGS_URL)
    assert fetched.status_code == 200, fetched.text
    fetched_body = fetched.json()
    assert fetched_body["password_set"] is True
    assert fetched_body["host"] == "smtp.example.com"
    assert "password" not in fetched_body
    assert secret not in fetched.text
    assert "enc:v1:" not in fetched.text

    emailing_session.expire_all()
    event = emailing_session.execute(
        select(AuditEvent).where(AuditEvent.action == "email.settings_changed")
    ).scalar_one()
    assert event.entity_type == "email_setting"
    assert event.entity_id == "1"
    assert event.after_values is not None
    assert event.after_values["password_changed"] is True
    assert "password" not in event.after_values
    assert "password_encrypted" not in event.after_values
    assert secret not in str(event.after_values)
    assert event.before_values is not None
    assert secret not in str(event.before_values)

    # A plaintext value cannot be written to the column at all.
    with pytest.raises(IntegrityError), platform_engine.begin() as connection:
        connection.execute(
            text("UPDATE company_email_setting SET password_encrypted = 'plain-text' WHERE id = 1")
        )


# ---------------------------------------------------------------------------
# Audit and partial-update semantics
# ---------------------------------------------------------------------------


def test_settings_change_is_audited(admin_client: TestClient, emailing_session: Session) -> None:
    first = admin_client.patch(
        EMAIL_SETTINGS_URL,
        json={"host": "smtp.example.com", "from_address": "billing@example.com"},
        headers=idempotency_headers(),
    )
    assert first.status_code == 200, first.text
    first_version = first.json()["version"]
    assert first.json()["tls_mode"] == "STARTTLS"
    assert first.json()["port"] == 587

    second = admin_client.patch(
        EMAIL_SETTINGS_URL,
        json={"port": 465, "tls_mode": "TLS", "from_name": "Warehouse Two"},
        headers=idempotency_headers(),
    )
    assert second.status_code == 200, second.text
    assert second.json()["port"] == 465
    assert second.json()["tls_mode"] == "TLS"
    assert second.json()["version"] == first_version + 1
    assert second.headers["ETag"] == f'"{first_version + 1}"'

    emailing_session.expire_all()
    events = list(
        emailing_session.execute(
            select(AuditEvent)
            .where(AuditEvent.action == "email.settings_changed")
            .order_by(AuditEvent.id)
        )
        .scalars()
        .all()
    )
    assert len(events) == 2
    assert events[0].actor == "admin"
    assert events[0].entity_type == "email_setting"
    assert events[0].before_values is not None
    assert events[0].after_values is not None
    assert events[0].before_values["host"] == ""
    assert events[0].after_values["host"] == "smtp.example.com"
    assert events[0].after_values["password_changed"] is False
    assert events[1].before_values is not None
    assert events[1].after_values is not None
    assert events[1].before_values["version"] == first_version
    assert events[1].before_values["tls_mode"] == "STARTTLS"
    assert events[1].before_values["port"] == 587
    assert events[1].after_values["version"] == first_version + 1
    assert events[1].after_values["port"] == 465
    assert events[1].after_values["tls_mode"] == "TLS"
    assert events[1].after_values["from_name"] == "Warehouse Two"
    assert events[1].after_values["password_changed"] is False


def test_settings_patch_is_partial_and_password_can_be_cleared(
    admin_client: TestClient, emailing_session: Session
) -> None:
    initial = admin_client.patch(
        EMAIL_SETTINGS_URL, json=SETTINGS_PAYLOAD, headers=idempotency_headers()
    )
    assert initial.status_code == 200, initial.text
    assert initial.json()["password_set"] is True

    cleared_username = admin_client.patch(
        EMAIL_SETTINGS_URL, json={"username": None}, headers=idempotency_headers()
    )
    assert cleared_username.status_code == 200, cleared_username.text
    username_body = cleared_username.json()
    assert username_body["username"] is None
    assert username_body["host"] == "smtp.example.com"
    assert username_body["password_set"] is True

    cleared_password = admin_client.patch(
        EMAIL_SETTINGS_URL, json={"password": None}, headers=idempotency_headers()
    )
    assert cleared_password.status_code == 200, cleared_password.text
    password_body = cleared_password.json()
    assert password_body["password_set"] is False
    assert password_body["host"] == "smtp.example.com"
    assert password_body["username"] is None

    emailing_session.expire_all()
    row = emailing_session.get(CompanyEmailSetting, 1)
    assert row is not None
    assert row.password_encrypted is None
    assert row.username is None
    assert row.host == "smtp.example.com"

    events = list(
        emailing_session.execute(
            select(AuditEvent)
            .where(AuditEvent.action == "email.settings_changed")
            .order_by(AuditEvent.id)
        )
        .scalars()
        .all()
    )
    assert len(events) == 3
    assert events[1].before_values is not None
    assert events[1].after_values is not None
    assert events[1].before_values["username"] == "mailer"
    assert events[1].after_values["username"] is None
    assert events[1].after_values["password_changed"] is False
    assert events[2].before_values is not None
    assert events[2].after_values is not None
    assert events[2].before_values["username"] is None
    assert events[2].after_values["password_changed"] is True


@pytest.mark.parametrize(
    "payload",
    [
        {"host": "   "},
        {"host": None},
        {"port": 70000},
        {"port": 0},
        {"port": 465, "tls_mode": "STARTTLS"},
        {"port": 465, "tls_mode": "NONE"},
        {"port": 587, "tls_mode": "TLS"},
        {"tls_mode": "SSL"},
        {"from_address": "not-an-address"},
        {"from_address": None},
        {"password": ""},
    ],
)
def test_settings_patch_validates_fields_and_tls_port_pairing(
    admin_client: TestClient, payload: dict[str, Any]
) -> None:
    response = admin_client.patch(EMAIL_SETTINGS_URL, json=payload, headers=idempotency_headers())
    assert response.status_code == 422, (payload, response.text)


def test_settings_patch_accepts_implicit_tls_on_port_465(admin_client: TestClient) -> None:
    response = admin_client.patch(
        EMAIL_SETTINGS_URL,
        json={
            "host": "smtp.example.com",
            "port": 465,
            "tls_mode": "TLS",
            "from_address": "billing@example.com",
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    assert response.json()["port"] == 465
    assert response.json()["tls_mode"] == "TLS"


# ---------------------------------------------------------------------------
# Test connection (bounded error enum, transport seam)
# ---------------------------------------------------------------------------


def test_test_connection_succeeds_through_the_transport(
    admin_client: TestClient,
    emailing_session: Session,
    fake_transport: FakeSmtpTransport,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()

    response = admin_client.post(f"{EMAIL_SETTINGS_URL}/test-connection")

    assert response.status_code == 200, response.text
    assert response.json() == {"ok": True, "tls_mode": "STARTTLS"}
    assert len(fake_transport.test_calls) == 1
    config = fake_transport.test_calls[0]
    assert config.host == "smtp.example.com"
    assert config.port == 587
    assert config.tls_mode == "STARTTLS"
    assert config.username == "mailer"
    # Decrypted in memory for the handshake only.
    assert config.password == SENT_PASSWORD
    assert config.from_address == "billing@example.com"
    assert config.from_name == "Warehouse Two"


def test_test_connection_reports_not_configured(
    admin_client: TestClient, fake_transport: FakeSmtpTransport
) -> None:
    response = admin_client.post(f"{EMAIL_SETTINGS_URL}/test-connection")

    assert response.status_code == 422
    assert response.json() == {"ok": False, "error": "not_configured"}
    assert fake_transport.test_calls == []


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (
            ConnectionRefusedError("connection refused by mail.internal.example"),
            "connection_refused",
        ),
        (
            smtplib.SMTPAuthenticationError(535, b"5.7.8 rejected credentials for mailer"),
            "auth_failed",
        ),
        (TimeoutError("timed out talking to mail.internal.example"), "timeout"),
        (ssl.SSLError("certificate verify failed for mail.internal.example"), "tls_failed"),
    ],
)
def test_test_connection_returns_bounded_error_codes(
    admin_client: TestClient,
    emailing_session: Session,
    fake_transport: FakeSmtpTransport,
    error: Exception,
    expected: str,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()
    fake_transport.test_errors.append(error)

    response = admin_client.post(f"{EMAIL_SETTINGS_URL}/test-connection")

    assert response.status_code == 422
    assert response.json() == {"ok": False, "error": expected}
    # Never the server's raw text.
    assert "mail.internal.example" not in response.text
    assert "rejected credentials" not in response.text
    assert "certificate" not in response.text
    assert "timed out" not in response.text


# ---------------------------------------------------------------------------
# Permission denials
# ---------------------------------------------------------------------------


def test_email_settings_view_denied_without_scope(
    emailing_client: TestClient,
    emailing_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(emailing_session, code="NO_EMAIL", permission_codes=["dashboard:view"])
    create_user(
        emailing_session,
        login="no-email",
        password="no-email-password-123",
        role_codes=["NO_EMAIL"],
    )
    sign_in(emailing_client, platform_engine, "no-email", "no-email-password-123")

    response = emailing_client.get(EMAIL_SETTINGS_URL)

    assert response.status_code == 403
    body = response.json()
    assert body["error"]["code"] == "forbidden"
    assert body["error"]["details"]["required_scope"] == "documents:emailing:view"


def test_email_settings_patch_denied_without_scope(
    emailing_client: TestClient,
    emailing_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(
        emailing_session,
        code="EMAIL_VIEWER",
        permission_codes=["dashboard:view", "documents:emailing:view"],
    )
    create_user(
        emailing_session,
        login="email-viewer",
        password="email-viewer-password-123",
        role_codes=["EMAIL_VIEWER"],
    )
    sign_in(emailing_client, platform_engine, "email-viewer", "email-viewer-password-123")

    response = emailing_client.patch(
        EMAIL_SETTINGS_URL,
        json={"host": "smtp.example.com"},
        headers=idempotency_headers(),
    )

    assert response.status_code == 403
    body = response.json()
    assert body["error"]["code"] == "forbidden"
    assert body["error"]["details"]["required_scope"] == "documents:emailing:manage"


def test_email_settings_test_connection_denied_without_scope(
    emailing_client: TestClient,
    emailing_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(
        emailing_session,
        code="EMAIL_VIEWER",
        permission_codes=["dashboard:view", "documents:emailing:view"],
    )
    create_user(
        emailing_session,
        login="email-viewer",
        password="email-viewer-password-123",
        role_codes=["EMAIL_VIEWER"],
    )
    sign_in(emailing_client, platform_engine, "email-viewer", "email-viewer-password-123")

    response = emailing_client.post(f"{EMAIL_SETTINGS_URL}/test-connection")

    assert response.status_code == 403
    assert response.json()["error"]["details"]["required_scope"] == "documents:emailing:manage"
