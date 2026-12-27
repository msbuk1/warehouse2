"""SMTP transport seam and the real ``smtplib`` implementation.

The settings service and the worker depend only on the :class:`SmtpTransport`
protocol; :class:`SmtpLibTransport` is the one place a socket is opened.
Tests replace :func:`get_transport` with a fake that records attempts, so no
test opens a connection. The password is decrypted in memory into
:class:`SmtpConfig` and is never logged or persisted by this module; the
test-connection endpoint maps transport failures to the fixed error enum so
no server banner or credential can leak into a response or a log line.
"""

from __future__ import annotations

import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from typing import Protocol

from app.core.field_crypto import FieldCipher
from app.domains.emailing.models import CompanyEmailSetting

SMTP_TIMEOUT_SECONDS = 10

# Fixed bounded error codes for the test-connection endpoint (design section 2).
TEST_CONNECTION_ERRORS: tuple[str, ...] = (
    "connection_refused",
    "auth_failed",
    "timeout",
    "tls_failed",
    "not_configured",
)


class SmtpNotConfiguredError(RuntimeError):
    """The settings row has no usable SMTP host or from address."""


@dataclass(frozen=True)
class SmtpConfig:
    """One resolved connection configuration with the decrypted password."""

    host: str
    port: int
    tls_mode: str
    username: str | None
    password: str | None
    from_address: str
    from_name: str


class SmtpTransport(Protocol):
    """The seam between the emailing code and an SMTP server."""

    def test_connection(self, config: SmtpConfig) -> None: ...

    def send(self, config: SmtpConfig, message: EmailMessage) -> None: ...


def is_configured(row: CompanyEmailSetting | None) -> bool:
    """True when the row names a host and a from address."""

    return row is not None and bool(row.host.strip()) and bool(row.from_address.strip())


def config_from_row(row: CompanyEmailSetting | None, *, cipher: FieldCipher) -> SmtpConfig:
    """Resolve one settings row, decrypting the password in memory only.

    Raises :class:`SmtpNotConfiguredError` when the host or from address is
    blank; the caller maps that to the bounded ``not_configured`` code.
    """

    if row is None or not is_configured(row):
        raise SmtpNotConfiguredError("The SMTP settings are not configured.")
    password = cipher.decrypt(row.password_encrypted) if row.password_encrypted else None
    return SmtpConfig(
        host=row.host.strip(),
        port=row.port,
        tls_mode=row.tls_mode,
        username=row.username.strip() if row.username and row.username.strip() else None,
        password=password,
        from_address=row.from_address.strip(),
        from_name=(row.from_name or "").strip(),
    )


def format_from_header(from_name: str, from_address: str) -> str:
    """``"Name" <address>`` when a from name is set, else the bare address.

    Whitespace (including CR/LF, collapsed rather than rejected here) is
    normalised so a stored name can never inject a header line.
    """

    name = " ".join((from_name or "").split()).replace('"', "")
    if not name:
        return from_address
    return f'"{name}" <{from_address}>'


def build_message(
    *,
    config: SmtpConfig,
    to_address: str,
    subject: str,
    body: str,
    attachment: bytes,
    attachment_filename: str,
) -> EmailMessage:
    """Build the text/plain message with exactly one PDF attachment."""

    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = format_from_header(config.from_name, config.from_address)
    message["To"] = to_address
    message.set_content(body)
    message.add_attachment(
        attachment,
        maintype="application",
        subtype="pdf",
        filename=attachment_filename,
    )
    return message


def bounded_smtp_error(exc: Exception) -> str:
    """Map an SMTP transport failure to the fixed test-connection enum.

    Never returns or carries the exception's text: a server banner or an
    authentication reply must not reach the response or the log.
    """

    if isinstance(exc, SmtpNotConfiguredError):
        return "not_configured"
    if isinstance(exc, smtplib.SMTPAuthenticationError):
        return "auth_failed"
    if isinstance(exc, TimeoutError):
        return "timeout"
    if isinstance(exc, (ssl.SSLError, smtplib.SMTPNotSupportedError)):
        return "tls_failed"
    return "connection_refused"


class SmtpLibTransport:
    """The real ``smtplib`` transport: the only code path that opens a socket."""

    def __init__(self, *, timeout: float = SMTP_TIMEOUT_SECONDS) -> None:
        self._timeout = timeout

    def _connect(self, config: SmtpConfig) -> smtplib.SMTP:
        if config.tls_mode == "TLS":
            return smtplib.SMTP_SSL(
                config.host,
                config.port,
                timeout=self._timeout,
                context=ssl.create_default_context(),
            )
        return smtplib.SMTP(config.host, config.port, timeout=self._timeout)

    def _open(self, config: SmtpConfig) -> smtplib.SMTP:
        """Connect, EHLO, upgrade to TLS when configured and log in."""

        client = self._connect(config)
        try:
            client.ehlo()
            if config.tls_mode == "STARTTLS":
                client.starttls(context=ssl.create_default_context())
                client.ehlo()
            if config.username:
                client.login(config.username, config.password or "")
        except Exception:
            client.close()
            raise
        return client

    @staticmethod
    def _quit(client: smtplib.SMTP) -> None:
        """Close the session; a failed quit never turns a completed send into a failure."""

        try:
            client.quit()
        except (smtplib.SMTPException, OSError):
            client.close()

    def test_connection(self, config: SmtpConfig) -> None:
        """Open, EHLO, TLS, optional login and quit: the test-connection handshake."""

        client = self._open(config)
        self._quit(client)

    def send(self, config: SmtpConfig, message: EmailMessage) -> None:
        """Send one message; the connection is closed even when sending fails."""

        client = self._open(config)
        try:
            client.send_message(message)
        except Exception:
            client.close()
            raise
        self._quit(client)


def get_transport() -> SmtpTransport:
    """Return the transport the service and worker use (tests replace this)."""

    return SmtpLibTransport()


__all__ = [
    "SMTP_TIMEOUT_SECONDS",
    "TEST_CONNECTION_ERRORS",
    "SmtpConfig",
    "SmtpLibTransport",
    "SmtpNotConfiguredError",
    "SmtpTransport",
    "bounded_smtp_error",
    "build_message",
    "config_from_row",
    "format_from_header",
    "get_transport",
    "is_configured",
]
