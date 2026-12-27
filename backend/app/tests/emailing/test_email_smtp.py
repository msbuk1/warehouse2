"""Unit tests for the real ``smtplib`` transport and message composition.

The ``smtplib.SMTP`` / ``smtplib.SMTP_SSL`` classes are replaced with a
recording fake, so these tests prove the real transport's call sequence
(connect, EHLO, STARTTLS upgrade, optional login, send, quit) and the
``timeout=10`` bound without ever opening a socket.
"""

from __future__ import annotations

import smtplib
from email.message import EmailMessage
from typing import Any

import pytest

from app.domains.emailing import smtp

PASSWORD = "smtp-secret-password"


class _RecordingSmtp:
    """Stand-in for ``smtplib.SMTP`` / ``SMTP_SSL`` that records every call."""

    def __init__(
        self,
        host: str,
        port: int,
        *,
        timeout: float | None = None,
        context: Any = None,
    ) -> None:
        self.host = host
        self.port = port
        self.timeout = timeout
        self.context = context
        self.calls: list[str] = []
        self.closed = False
        self.fail_on_send: Exception | None = None
        self.fail_on_login: Exception | None = None

    def ehlo(self) -> None:
        self.calls.append("ehlo")

    def starttls(self, *, context: Any = None) -> None:
        assert context is not None
        self.calls.append("starttls")

    def login(self, username: str, password: str) -> None:
        if self.fail_on_login is not None:
            raise self.fail_on_login
        self.calls.append(f"login:{username}:{password}")

    def send_message(self, message: EmailMessage) -> None:
        if self.fail_on_send is not None:
            raise self.fail_on_send
        self.calls.append(f"send_message:{message['Subject']!s}")

    def quit(self) -> None:
        self.calls.append("quit")

    def close(self) -> None:
        self.closed = True


def _install_fake(monkeypatch: pytest.MonkeyPatch, name: str) -> list[_RecordingSmtp]:
    created: list[_RecordingSmtp] = []

    def factory(host: str, port: int, **kwargs: Any) -> _RecordingSmtp:
        client = _RecordingSmtp(host, port, **kwargs)
        created.append(client)
        return client

    monkeypatch.setattr(smtplib, name, factory)
    return created


def _config(**overrides: Any) -> smtp.SmtpConfig:
    fields: dict[str, Any] = {
        "host": "smtp.example.com",
        "port": 587,
        "tls_mode": "STARTTLS",
        "username": "mailer",
        "password": PASSWORD,
        "from_address": "billing@example.com",
        "from_name": "Warehouse Two",
    }
    fields.update(overrides)
    return smtp.SmtpConfig(**fields)


def _message() -> EmailMessage:
    return smtp.build_message(
        config=_config(),
        to_address="billing@customer.example",
        subject="Statement of account statement-1",
        body="Dear Customer,\n\nBody text.\n\nKind regards",
        attachment=b"%PDF-1.4\n",
        attachment_filename="statement-1.pdf",
    )


def test_smtp_lib_transport_test_connection_starttls_login_sequence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created = _install_fake(monkeypatch, "SMTP")

    smtp.SmtpLibTransport().test_connection(_config())

    assert len(created) == 1
    client = created[0]
    assert (client.host, client.port) == ("smtp.example.com", 587)
    assert client.timeout == 10
    assert client.calls == ["ehlo", "starttls", "ehlo", f"login:mailer:{PASSWORD}", "quit"]


def test_smtp_lib_transport_send_uses_ssl_for_implicit_tls_without_login(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created = _install_fake(monkeypatch, "SMTP_SSL")

    smtp.SmtpLibTransport().send(
        _config(port=465, tls_mode="TLS", username=None, password=None), _message()
    )

    assert len(created) == 1
    client = created[0]
    assert (client.host, client.port) == ("smtp.example.com", 465)
    assert client.timeout == 10
    assert client.context is not None
    assert client.calls == ["ehlo", "send_message:Statement of account statement-1", "quit"]


def test_smtp_lib_transport_send_plain_none_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    created = _install_fake(monkeypatch, "SMTP")

    smtp.SmtpLibTransport().send(_config(tls_mode="NONE", username=None, password=None), _message())

    assert len(created) == 1
    client = created[0]
    assert client.calls == ["ehlo", "send_message:Statement of account statement-1", "quit"]


def test_smtp_lib_transport_closes_without_quit_when_sending_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created = _install_fake(monkeypatch, "SMTP")
    failure = RuntimeError("server went away")

    def factory(host: str, port: int, **kwargs: Any) -> _RecordingSmtp:
        client = _RecordingSmtp(host, port, **kwargs)
        client.fail_on_send = failure
        created.append(client)
        return client

    monkeypatch.setattr(smtplib, "SMTP", factory)

    with pytest.raises(RuntimeError, match="server went away"):
        smtp.SmtpLibTransport().send(_config(), _message())

    client = created[0]
    assert client.closed is True
    assert "quit" not in client.calls


def test_smtp_lib_transport_closes_when_login_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    created = _install_fake(monkeypatch, "SMTP")
    failure = smtplib.SMTPAuthenticationError(535, b"bad credentials")

    def factory(host: str, port: int, **kwargs: Any) -> _RecordingSmtp:
        client = _RecordingSmtp(host, port, **kwargs)
        client.fail_on_login = failure
        created.append(client)
        return client

    monkeypatch.setattr(smtplib, "SMTP", factory)

    with pytest.raises(smtplib.SMTPAuthenticationError):
        smtp.SmtpLibTransport().test_connection(_config())

    assert created[0].closed is True
    assert "quit" not in created[0].calls


def test_build_message_has_text_body_one_pdf_attachment_and_quoted_from() -> None:
    message = _message()

    assert str(message["From"]) == "Warehouse Two <billing@example.com>"
    assert str(message["To"]) == "billing@customer.example"
    assert message.get_content_type() == "multipart/mixed"
    body = message.get_body(preferencelist=("plain",))
    assert body is not None
    assert body.get_content_type() == "text/plain"
    assert body.get_content().strip() == "Dear Customer,\n\nBody text.\n\nKind regards"
    attachments = list(message.iter_attachments())
    assert len(attachments) == 1
    assert attachments[0].get_content_type() == "application/pdf"
    assert attachments[0].get_filename() == "statement-1.pdf"
    assert attachments[0].get_payload(decode=True) == b"%PDF-1.4\n"
