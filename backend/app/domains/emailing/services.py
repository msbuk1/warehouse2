"""Emailing use cases: SMTP settings, queueing and manual retry.

One write path for the emailing domain: routes call these services and never
touch the tables. Settings are the singleton ``company_email_setting`` row
(created on demand like ``FiscalCalendarService.get_settings_row``); the
password is encrypted with ``FieldCipher`` on the way in and only ever
decrypted in memory when a connection is made. Queueing renders the PDF and
the template at **queue time** (amendment 1), stores the PDF content-addressed
and writes an ``email_outbox`` row plus the linked ``email.dispatch`` job —
the HTTP handler never opens a socket (section 4).
"""

from __future__ import annotations

import io
import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.core.field_crypto import FieldCipher
from app.domains.emailing import smtp
from app.domains.emailing.models import TLS_MODES, CompanyEmailSetting, EmailOutbox
from app.domains.emailing.providers import provider_for
from app.domains.emailing.schemas import EMAIL_ADDRESS_PATTERN
from app.domains.emailing.templates import TEMPLATE_CODES, render_template
from app.domains.finance.creditcontrol.models import MessageTemplate
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.audit import AuditService
from app.domains.platform.jobs import JobService
from app.domains.platform.models import Job

# The job type constant lives with the emailing domain, as
# STATEMENT_RUN_JOB_TYPE lives with creditcontrol.
EMAIL_DISPATCH_JOB_TYPE = "email.dispatch"

MAX_DELIVERY_ATTEMPTS = 5
BACKOFF_BASE_SECONDS = 30
BACKOFF_CAP_SECONDS = 600

EMAIL_SETTING_ENTITY = "email_setting"
EMAIL_OUTBOX_ENTITY = "email_outbox"

_EMAIL_RE = re.compile(EMAIL_ADDRESS_PATTERN)


class _Unset:
    """Marker for a PATCH field the caller did not send."""


UNSET = _Unset()


def backoff_seconds(attempts: int) -> int:
    """Delay after the ``attempts``-th failure: 30, 60, 120, 240, 480 (cap 600)."""

    delay = BACKOFF_BASE_SECONDS * (2 ** (attempts - 1))
    return int(min(BACKOFF_CAP_SECONDS, delay))


def _has_control_characters(value: str) -> bool:
    return any(ord(char) < 32 or ord(char) == 127 for char in value)


def _settings_snapshot(row: CompanyEmailSetting) -> dict[str, object]:
    """Audit snapshot of one settings row — never the password value."""

    return {
        "host": row.host,
        "port": row.port,
        "tls_mode": row.tls_mode,
        "username": row.username,
        "from_address": row.from_address,
        "from_name": row.from_name,
        "version": row.version,
    }


def _validate_port_tls_pairing(port: int, tls_mode: str) -> None:
    """Reject the two well-known SMTP ports paired with the wrong TLS mode."""

    if port == 465 and tls_mode != "TLS":
        raise UnprocessableError(
            "Port 465 is implicit TLS; tls_mode must be TLS.",
            details={"field": "tls_mode", "port": port, "tls_mode": tls_mode},
        )
    if port == 587 and tls_mode == "TLS":
        raise UnprocessableError(
            "Port 587 is the STARTTLS submission port; implicit TLS is typically port 465.",
            details={"field": "tls_mode", "port": port, "tls_mode": tls_mode},
        )


@dataclass(frozen=True)
class TestConnectionResult:
    """Outcome of one SMTP test-connection handshake (section 2)."""

    ok: bool
    tls_mode: str | None = None
    error: str | None = None


class EmailSettingsService:
    """Read, patch and test the singleton SMTP settings row."""

    def __init__(
        self,
        session: Session,
        *,
        cipher: FieldCipher | None = None,
        transport: smtp.SmtpTransport | None = None,
    ) -> None:
        self._session = session
        self._cipher = cipher or FieldCipher.from_settings(get_settings())
        self._transport = transport

    # -- reads ---------------------------------------------------------------

    def get_settings_row(self) -> CompanyEmailSetting:
        """The singleton row, created on demand exactly like the accounting settings."""

        row = self._session.get(CompanyEmailSetting, 1)
        if row is None:
            row = CompanyEmailSetting(
                id=1,
                host="",
                port=587,
                tls_mode="STARTTLS",
                from_address="",
                from_name="",
                version=1,
                created_by="system",
                updated_by="system",
            )
            self._session.add(row)
            self._session.flush()
        return row

    def get_settings(self) -> CompanyEmailSetting:
        return self.get_settings_row()

    # -- writes --------------------------------------------------------------

    def update_settings(
        self,
        *,
        actor: str,
        host: str | _Unset | None = UNSET,
        port: int | _Unset | None = UNSET,
        tls_mode: str | _Unset | None = UNSET,
        username: str | _Unset | None = UNSET,
        password: str | _Unset | None = UNSET,
        from_address: str | _Unset | None = UNSET,
        from_name: str | _Unset | None = UNSET,
        request_id: str | None = None,
    ) -> CompanyEmailSetting:
        """Partially update the singleton row and audit ``email.settings_changed``."""

        row = self.get_settings_row()
        before = {**_settings_snapshot(row), "password_changed": False}
        previous_password = row.password_encrypted

        if not isinstance(host, _Unset):
            if host is None or not host.strip():
                raise UnprocessableError("host is required.", details={"field": "host"})
            cleaned_host = host.strip()
            if _has_control_characters(cleaned_host):
                raise UnprocessableError(
                    "host must not contain control characters.", details={"field": "host"}
                )
            row.host = cleaned_host
        if not isinstance(port, _Unset):
            if port is None:
                raise UnprocessableError("port is required.", details={"field": "port"})
            if not 1 <= port <= 65535:
                raise UnprocessableError(
                    "port must be between 1 and 65535.", details={"field": "port"}
                )
            row.port = port
        if not isinstance(tls_mode, _Unset):
            if tls_mode is None:
                raise UnprocessableError("tls_mode is required.", details={"field": "tls_mode"})
            if tls_mode not in TLS_MODES:
                raise UnprocessableError(
                    "tls_mode must be one of NONE, STARTTLS or TLS.",
                    details={"field": "tls_mode"},
                )
            row.tls_mode = tls_mode
        _validate_port_tls_pairing(row.port, row.tls_mode)
        if not isinstance(username, _Unset):
            if username is None:
                row.username = None
            else:
                cleaned_username = username.strip()
                if _has_control_characters(cleaned_username):
                    raise UnprocessableError(
                        "username must not contain control characters.",
                        details={"field": "username"},
                    )
                row.username = cleaned_username or None
        if not isinstance(password, _Unset):
            if password is None:
                row.password_encrypted = None
            else:
                row.password_encrypted = self._cipher.encrypt(password)
        if not isinstance(from_address, _Unset):
            if from_address is None:
                raise UnprocessableError(
                    "from_address is required.", details={"field": "from_address"}
                )
            cleaned_address = from_address.strip()
            if _has_control_characters(cleaned_address) or not _EMAIL_RE.fullmatch(cleaned_address):
                raise UnprocessableError(
                    "from_address must be a valid email address.",
                    details={"field": "from_address"},
                )
            row.from_address = cleaned_address
        if not isinstance(from_name, _Unset):
            if from_name is None:
                raise UnprocessableError("from_name is required.", details={"field": "from_name"})
            if _has_control_characters(from_name):
                raise UnprocessableError(
                    "from_name must not contain control characters.",
                    details={"field": "from_name"},
                )
            row.from_name = from_name.strip()

        row.version += 1
        row.updated_by = actor
        self._session.flush()
        AuditService(self._session).record(
            actor=actor,
            action="email.settings_changed",
            entity_type=EMAIL_SETTING_ENTITY,
            entity_id=str(row.id),
            before=before,
            after={
                **_settings_snapshot(row),
                "password_changed": row.password_encrypted != previous_password,
            },
            request_id=request_id,
        )
        self._session.flush()
        return row

    # -- test connection -----------------------------------------------------

    def test_connection(self) -> TestConnectionResult:
        """Open one real handshake through the transport and bound any failure.

        The only SMTP use on a request path (section 2). The result carries a
        fixed error code, never the server's raw text.
        """

        row = self.get_settings_row()
        try:
            config = smtp.config_from_row(row, cipher=self._cipher)
        except smtp.SmtpNotConfiguredError:
            return TestConnectionResult(ok=False, error="not_configured")
        transport = self._transport or smtp.get_transport()
        try:
            transport.test_connection(config)
        except Exception as exc:
            return TestConnectionResult(ok=False, error=smtp.bounded_smtp_error(exc))
        return TestConnectionResult(ok=True, tls_mode=row.tls_mode)


class EmailOutboxService:
    """Queue, list, read and manually retry document emails."""

    def __init__(
        self,
        session: Session,
        *,
        settings: Settings | None = None,
        storage: AttachmentStorage | None = None,
    ) -> None:
        self._session = session
        self._settings = settings
        self._storage = storage

    # -- reads ---------------------------------------------------------------

    def get(self, outbox_id: uuid.UUID) -> EmailOutbox:
        row = self._session.get(EmailOutbox, outbox_id)
        if row is None:
            raise NotFoundError("Email outbox row not found.")
        return row

    def list(
        self,
        *,
        status: str | None = None,
        document_type: str | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> tuple[list[EmailOutbox], int]:
        """Outbox rows newest-first, filtered by status and document type."""

        filters: list[Any] = []
        if status is not None:
            filters.append(EmailOutbox.status == status)
        if document_type is not None:
            filters.append(EmailOutbox.document_type == document_type)
        total = self._session.execute(
            select(func.count()).select_from(EmailOutbox).where(*filters)
        ).scalar_one()
        rows = (
            self._session.execute(
                select(EmailOutbox)
                .where(*filters)
                .order_by(EmailOutbox.created_at.desc(), EmailOutbox.id.asc())
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    # -- writes --------------------------------------------------------------

    def enqueue(
        self,
        actor_login: str,
        *,
        document_type: str,
        document_id: uuid.UUID,
        to: str | None = None,
        request_id: str | None = None,
    ) -> tuple[EmailOutbox, Job]:
        """Render the PDF and template now and queue the send for the worker.

        Never opens a socket: the PDF is rendered and stored content-addressed
        at queue time (amendment 1) and the rendered subject/body/recipient
        are frozen on the row.
        """

        settings = self._settings
        if settings is None:  # pragma: no cover - the route always passes settings
            raise RuntimeError("Email queueing requires the application settings.")
        storage = self._storage or AttachmentStorage(settings.attachment_root)
        provider = provider_for(document_type, settings=settings)
        template_code = TEMPLATE_CODES.get(document_type)
        if provider is None or template_code is None:
            raise UnprocessableError(
                "This document type cannot be emailed.",
                details={"reason": "unsupported_document_type", "document_type": document_type},
            )

        payload = provider.load(self._session, document_id)

        recipient = self._resolve_recipient(payload.partner_id, payload.to_address, to)

        existing = self._session.execute(
            select(EmailOutbox).where(
                EmailOutbox.document_type == document_type,
                EmailOutbox.document_id == document_id,
                EmailOutbox.status == "QUEUED",
            )
        ).scalar_one_or_none()
        if existing is not None:
            raise ConflictError(
                "This document is already queued for email.",
                details={
                    "reason": "duplicate_queued_document",
                    "outbox_id": str(existing.id),
                    "document_type": document_type,
                    "document_id": str(document_id),
                },
            )

        template = self._session.execute(
            select(MessageTemplate).where(
                MessageTemplate.code == template_code,
                MessageTemplate.is_active.is_(True),
            )
        ).scalar_one_or_none()
        if template is None:
            raise UnprocessableError(
                "The email template is not configured.",
                details={"template_code": template_code},
            )
        subject = render_template(template.subject, payload.values)
        if len(subject) > 200:
            raise UnprocessableError(
                "The rendered subject is longer than 200 characters.",
                details={"field": "subject", "template_code": template_code},
            )
        body = render_template(template.body, payload.values)

        pdf_bytes, attachment_filename = provider.render_pdf(self._session, payload)
        stored = storage.store_stream(
            io.BytesIO(pdf_bytes), max_bytes=settings.attachment_max_bytes
        )

        job = JobService(self._session).create(
            job_type=EMAIL_DISPATCH_JOB_TYPE, requested_by=actor_login
        )
        outbox = EmailOutbox(
            document_type=document_type,
            document_id=document_id,
            partner_id=payload.partner_id,
            to_address=recipient,
            subject=subject,
            body=body,
            attachment_sha256=stored.sha256,
            attachment_filename=attachment_filename,
            attachment_byte_size=stored.byte_size,
            status="QUEUED",
            attempts=0,
            next_attempt_at=datetime.now(UTC),
            job_id=job.id,
            created_by=actor_login,
            updated_by=actor_login,
        )
        try:
            # The partial unique index is the race-safe duplicate guard; the
            # savepoint keeps the session usable when a concurrent enqueue wins.
            with self._session.begin_nested():
                self._session.add(outbox)
                self._session.flush()
        except IntegrityError as exc:
            raise ConflictError(
                "This document is already queued for email.",
                details={
                    "reason": "duplicate_queued_document",
                    "document_type": document_type,
                    "document_id": str(document_id),
                },
            ) from exc

        AuditService(self._session).record(
            actor=actor_login,
            action="email.queued",
            entity_type=EMAIL_OUTBOX_ENTITY,
            entity_id=str(outbox.id),
            after={
                "outbox_id": str(outbox.id),
                "document_type": document_type,
                "document_id": str(document_id),
                "partner_id": str(outbox.partner_id),
                "to_address": outbox.to_address,
                "template_code": template_code,
                "subject": outbox.subject,
                "attachment_sha256": outbox.attachment_sha256,
                "attachment_filename": outbox.attachment_filename,
                "attachment_byte_size": outbox.attachment_byte_size,
                "job_id": str(job.id),
            },
            request_id=request_id,
        )
        self._session.flush()
        return outbox, job

    def retry(
        self,
        actor_login: str,
        outbox_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> EmailOutbox:
        """Move a FAILED row back to QUEUED with a fresh backoff ladder.

        Amendment 2: ``attempts`` resets to 0 and ``next_attempt_at`` to now;
        the linked job is requeued the same way. A SENT row cannot be
        requeued — resending is a new enqueue.
        """

        outbox = self._session.execute(
            select(EmailOutbox)
            .where(EmailOutbox.id == outbox_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if outbox is None:
            raise NotFoundError("Email outbox row not found.")
        if outbox.status == "SENT":
            raise ConflictError(
                "A sent email cannot be retried; enqueue the document again instead.",
                details={"reason": "already_sent", "outbox_id": str(outbox.id)},
            )
        if outbox.status != "FAILED":
            raise ConflictError(
                "Only a failed email can be retried.",
                details={
                    "reason": "not_failed",
                    "outbox_id": str(outbox.id),
                    "status": outbox.status,
                },
            )
        job_service = JobService(self._session)
        job = job_service.get(outbox.job_id)
        if job is None:  # pragma: no cover - the FK keeps the job row
            raise NotFoundError("The email dispatch job is missing.")
        before = {
            "status": outbox.status,
            "attempts": outbox.attempts,
            "next_attempt_at": outbox.next_attempt_at.isoformat(),
            "job_id": str(job.id),
            "job_status": job.status,
        }
        outbox.status = "QUEUED"
        outbox.attempts = 0
        outbox.next_attempt_at = datetime.now(UTC)
        outbox.last_error = None
        outbox.sent_at = None
        outbox.updated_by = actor_login
        if job.status != "QUEUED":
            job_service.requeue(job)
        AuditService(self._session).record(
            actor=actor_login,
            action="email.retried",
            entity_type=EMAIL_OUTBOX_ENTITY,
            entity_id=str(outbox.id),
            before=before,
            after={
                "status": "QUEUED",
                "attempts": 0,
                "next_attempt_at": outbox.next_attempt_at.isoformat(),
                "job_id": str(job.id),
                "job_status": job.status,
            },
            request_id=request_id,
        )
        self._session.flush()
        return outbox

    # -- helpers -------------------------------------------------------------

    @staticmethod
    def _resolve_recipient(
        partner_id: uuid.UUID,
        customer_email: str | None,
        override: str | None,
    ) -> str:
        """``to`` when given, else the customer's email; 422 when both are blank."""

        if override is not None:
            recipient = override.strip()
            if recipient and not _EMAIL_RE.fullmatch(recipient):
                raise UnprocessableError(
                    "to must be a valid email address.", details={"field": "to"}
                )
        else:
            recipient = (customer_email or "").strip()
            if recipient and not _EMAIL_RE.fullmatch(recipient):
                raise UnprocessableError(
                    "The customer's stored email address is not valid.",
                    details={"reason": "invalid_recipient_email", "customer_id": str(partner_id)},
                )
        if not recipient:
            raise UnprocessableError(
                "The customer has no email address; set one or pass to.",
                details={"reason": "no_recipient_email", "customer_id": str(partner_id)},
            )
        return recipient


__all__ = [
    "BACKOFF_BASE_SECONDS",
    "BACKOFF_CAP_SECONDS",
    "EMAIL_DISPATCH_JOB_TYPE",
    "EMAIL_OUTBOX_ENTITY",
    "EMAIL_SETTING_ENTITY",
    "MAX_DELIVERY_ATTEMPTS",
    "UNSET",
    "EmailOutboxService",
    "EmailSettingsService",
    "TestConnectionResult",
    "backoff_seconds",
]
