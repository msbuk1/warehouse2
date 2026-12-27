"""Worker delivery, retry, backoff, stale-lease and audit tests (design section 6).

The envelope is stubbed end to end: ``fake_transport`` replaces
``smtp.get_transport`` so no test opens a socket. Each test enqueues through
the HTTP queue API, drives the real worker via ``process_once``, then reads
the outbox row, the linked job and the audit trail back from the database.
"""

from __future__ import annotations

import smtplib
import ssl
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session, sessionmaker

from app import worker as worker_module
from app.domains.emailing import smtp
from app.domains.emailing.models import EmailOutbox
from app.domains.emailing.services import EMAIL_DISPATCH_JOB_TYPE
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.jobs import JobError, JobService
from app.domains.platform.models import AuditEvent, Job
from app.tests.emailing.conftest import (
    EMAIL_OUTBOX_URL,
    SENT_PASSWORD,
    STATEMENT_PDF_BYTES,
    FakeSmtpTransport,
    configure_email_settings,
    make_email_customer,
    make_statement,
    run_worker,
)
from app.tests.masterdata_helpers import idempotency_headers


def _outbox_row(session: Session, outbox_id: str) -> EmailOutbox:
    session.expire_all()
    row = session.get(EmailOutbox, uuid.UUID(outbox_id))
    assert row is not None
    return row


def _job_row(session: Session, job_id: str) -> Job:
    session.expire_all()
    job = session.get(Job, uuid.UUID(job_id))
    assert job is not None
    return job


def _make_due(session: Session, outbox_id: str) -> None:
    """Pull ``next_attempt_at`` into the past so the next tick sees the row due."""

    session.expire_all()
    row = session.get(EmailOutbox, uuid.UUID(outbox_id))
    assert row is not None
    row.next_attempt_at = datetime.now(UTC) - timedelta(seconds=1)
    session.commit()


def _enqueue_statement(
    admin_client: TestClient,
    session: Session,
    storage: AttachmentStorage,
    *,
    code: str = "CUS-WORKER",
) -> dict[str, Any]:
    customer = make_email_customer(
        admin_client,
        code=code,
        name="Worker Customer Ltd",
        email="billing@customer.example",
    )
    statement = make_statement(session, storage, customer_id=uuid.UUID(customer["id"]))
    session.commit()
    response = admin_client.post(
        EMAIL_OUTBOX_URL,
        json={"document_type": "STATEMENT", "document_id": str(statement.id)},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _exhaust_row(
    admin_client: TestClient,
    session: Session,
    storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
    *,
    code: str = "CUS-EXHAUST",
) -> dict[str, Any]:
    """Drive one queued row through five transient failures to FAILED."""

    configure_email_settings(session)
    session.commit()
    body = _enqueue_statement(admin_client, session, storage, code=code)
    for attempt in range(1, 6):
        fake_transport.send_errors.append(RuntimeError(f"permanent smtp failure {attempt}"))
        _make_due(session, body["id"])
        run_worker(app, platform_engine)
    row = _outbox_row(session, body["id"])
    assert row.status == "FAILED"
    assert row.attempts == 5
    return body


# ---------------------------------------------------------------------------
# Successful delivery
# ---------------------------------------------------------------------------


def test_worker_sends_queued_mail_and_marks_sent(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()
    body = _enqueue_statement(admin_client, emailing_session, attachment_storage)

    run_worker(app, platform_engine)

    assert len(fake_transport.send_calls) == 1
    sent = fake_transport.send_calls[0]
    message = sent.message
    assert str(message["To"]) == "billing@customer.example"
    assert str(message["From"]) == "Warehouse Two <billing@example.com>"
    assert str(message["Subject"]) == body["subject"]
    assert message.get_content_type() == "multipart/mixed"
    text_part = message.get_body(preferencelist=("plain",))
    assert text_part is not None
    assert text_part.get_content_type() == "text/plain"
    assert text_part.get_content().strip() == body["body"].strip()
    attachments = list(message.iter_attachments())
    assert len(attachments) == 1
    assert attachments[0].get_content_type() == "application/pdf"
    assert attachments[0].get_filename() == body["attachment_filename"]
    assert attachments[0].get_payload(decode=True) == STATEMENT_PDF_BYTES
    # The password is decrypted in memory for the connection only.
    assert sent.config.host == "smtp.example.com"
    assert sent.config.port == 587
    assert sent.config.tls_mode == "STARTTLS"
    assert sent.config.username == "mailer"
    assert sent.config.password == SENT_PASSWORD

    row = _outbox_row(emailing_session, body["id"])
    assert row.status == "SENT"
    assert row.sent_at is not None
    assert row.attempts == 0
    assert row.last_error is None
    assert row.updated_by == "system"

    job = _job_row(emailing_session, body["job_id"])
    assert job.job_type == EMAIL_DISPATCH_JOB_TYPE
    assert job.status == "SUCCEEDED"
    assert job.progress == 100
    assert job.finished_at is not None
    assert job.result is not None
    assert job.result["outbox_id"] == body["id"]
    assert job.result["to_address"] == "billing@customer.example"
    assert SENT_PASSWORD not in str(job.result)


# ---------------------------------------------------------------------------
# Transient failure, backoff and exhaustion
# ---------------------------------------------------------------------------


def test_worker_backoff_schedule_and_failure_after_five_attempts(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()
    body = _enqueue_statement(admin_client, emailing_session, attachment_storage)

    for attempt, delay in enumerate((30, 60, 120, 240), start=1):
        fake_transport.send_errors.append(RuntimeError(f"transient smtp failure {attempt}"))
        _make_due(emailing_session, body["id"])
        before = datetime.now(UTC)
        run_worker(app, platform_engine)

        row = _outbox_row(emailing_session, body["id"])
        assert row.status == "QUEUED"
        assert row.attempts == attempt
        assert row.last_error is not None
        assert row.last_error.startswith("RuntimeError: transient smtp failure")
        assert row.sent_at is None
        seconds = (row.next_attempt_at - before).total_seconds()
        assert delay <= seconds <= delay + 2, (attempt, seconds)
        job = _job_row(emailing_session, body["job_id"])
        assert job.status == "QUEUED"
        assert job.claim_token is None

    # The fifth failure exhausts the ladder.
    fake_transport.send_errors.append(RuntimeError("transient smtp failure 5"))
    _make_due(emailing_session, body["id"])
    run_worker(app, platform_engine)

    row = _outbox_row(emailing_session, body["id"])
    assert row.status == "FAILED"
    assert row.attempts == 5
    assert row.last_error is not None
    assert "transient smtp failure 5" in row.last_error
    assert row.sent_at is None
    job = _job_row(emailing_session, body["job_id"])
    assert job.status == "FAILED"
    assert job.error == row.last_error
    assert len(fake_transport.send_calls) == 5

    emailing_session.expire_all()
    audit = emailing_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "email.failed",
            AuditEvent.entity_id == body["id"],
        )
    ).scalar_one()
    assert audit.entity_type == "email_outbox"
    assert audit.after_values is not None
    assert audit.after_values["error"] == row.last_error
    assert audit.after_values["attempts"] == 5


def test_worker_skips_rows_before_next_attempt_at(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()
    body = _enqueue_statement(admin_client, emailing_session, attachment_storage)
    emailing_session.expire_all()
    row = emailing_session.get(EmailOutbox, uuid.UUID(body["id"]))
    assert row is not None
    row.next_attempt_at = datetime.now(UTC) + timedelta(hours=1)
    emailing_session.commit()

    run_worker(app, platform_engine)

    assert fake_transport.send_calls == []
    row = _outbox_row(emailing_session, body["id"])
    assert row.status == "QUEUED"
    assert row.attempts == 0
    assert row.last_error is None
    job = _job_row(emailing_session, body["job_id"])
    # Skipped without sending: the job goes back to the queue for when it is due.
    assert job.status == "QUEUED"
    assert job.claim_token is None


def test_worker_does_not_retry_before_the_backoff_expires(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()
    body = _enqueue_statement(admin_client, emailing_session, attachment_storage)
    fake_transport.send_errors.append(RuntimeError("temporary failure"))

    run_worker(app, platform_engine)
    first = _outbox_row(emailing_session, body["id"])
    assert first.attempts == 1
    first_next_attempt = first.next_attempt_at

    # An immediate second pass claims the requeued job, sees the row is not
    # due and must not send or bump ``attempts``.
    run_worker(app, platform_engine)

    second = _outbox_row(emailing_session, body["id"])
    assert second.attempts == 1
    assert second.next_attempt_at == first_next_attempt
    assert len(fake_transport.send_calls) == 1


def test_worker_recovers_after_stale_job_lease(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()
    body = _enqueue_statement(admin_client, emailing_session, attachment_storage)
    emailing_session.expire_all()
    job = emailing_session.get(Job, uuid.UUID(body["job_id"]))
    assert job is not None
    # Simulate a worker that claimed the job and crashed mid-flight.
    job.status = "RUNNING"
    job.progress = 5
    job.started_at = datetime.now(UTC) - timedelta(minutes=60)
    job.claim_token = uuid.uuid4()
    emailing_session.commit()

    run_worker(app, platform_engine)

    assert len(fake_transport.send_calls) == 1
    row = _outbox_row(emailing_session, body["id"])
    assert row.status == "SENT"
    recovered = _job_row(emailing_session, body["job_id"])
    assert recovered.status == "SUCCEEDED"
    assert recovered.result is not None
    assert recovered.result["outbox_id"] == body["id"]


# ---------------------------------------------------------------------------
# Missing or corrupt queue-time attachment
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("damage", ["missing", "corrupt"])
def test_worker_marks_missing_attachment_blob_failed_without_rerender(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
    damage: str,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()
    body = _enqueue_statement(admin_client, emailing_session, attachment_storage)
    blob_path = attachment_storage.path_for(body["attachment_sha256"])
    if damage == "missing":
        blob_path.unlink()
    else:
        blob_path.write_bytes(b"%PDF-1.4\n% corrupted attachment bytes\n%%EOF\n")

    run_worker(app, platform_engine)

    assert fake_transport.send_calls == []
    row = _outbox_row(emailing_session, body["id"])
    assert row.status == "FAILED"
    assert row.attempts == 1
    assert row.last_error == "attachment_missing"
    assert row.sent_at is None
    # The frozen sha is kept: the worker never re-renders.
    assert row.attachment_sha256 == body["attachment_sha256"]
    job = _job_row(emailing_session, body["job_id"])
    assert job.status == "FAILED"
    assert job.error == "attachment_missing"
    emailing_session.expire_all()
    audit = emailing_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "email.failed",
            AuditEvent.entity_id == body["id"],
        )
    ).scalar_one()
    assert audit.after_values is not None
    assert audit.after_values["error"] == "attachment_missing"


# ---------------------------------------------------------------------------
# Manual retry (amendment 2: attempts reset, job requeued, SENT refused)
# ---------------------------------------------------------------------------


def test_failed_row_can_be_retried(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    body = _exhaust_row(
        admin_client,
        emailing_session,
        attachment_storage,
        fake_transport,
        app,
        platform_engine,
        code="CUS-RETRY",
    )

    response = admin_client.post(
        f"{EMAIL_OUTBOX_URL}/{body['id']}/retry", headers=idempotency_headers()
    )

    assert response.status_code == 200, response.text
    retried = response.json()
    assert retried["status"] == "QUEUED"
    assert retried["attempts"] == 0
    assert retried["last_error"] is None
    assert retried["sent_at"] is None
    row = _outbox_row(emailing_session, body["id"])
    assert row.status == "QUEUED"
    job = _job_row(emailing_session, body["job_id"])
    assert job.status == "QUEUED"
    assert job.error is None
    assert job.claim_token is None

    emailing_session.expire_all()
    audit = emailing_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "email.retried",
            AuditEvent.entity_id == body["id"],
        )
    ).scalar_one()
    assert audit.actor == "admin"
    assert audit.entity_type == "email_outbox"
    assert audit.before_values is not None
    assert audit.before_values["status"] == "FAILED"
    assert audit.before_values["attempts"] == 5
    assert audit.after_values is not None
    assert audit.after_values["status"] == "QUEUED"
    assert audit.after_values["attempts"] == 0

    # The requeued job delivers on the next pass.
    fake_transport.send_calls.clear()
    run_worker(app, platform_engine)
    assert len(fake_transport.send_calls) == 1
    sent_row = _outbox_row(emailing_session, body["id"])
    assert sent_row.status == "SENT"
    assert sent_row.attempts == 0


def test_manual_retry_resets_attempt_count(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    body = _exhaust_row(
        admin_client,
        emailing_session,
        attachment_storage,
        fake_transport,
        app,
        platform_engine,
        code="CUS-RESET",
    )
    before = datetime.now(UTC)

    response = admin_client.post(
        f"{EMAIL_OUTBOX_URL}/{body['id']}/retry", headers=idempotency_headers()
    )

    assert response.status_code == 200, response.text
    row = _outbox_row(emailing_session, body["id"])
    assert row.attempts == 0
    assert row.status == "QUEUED"
    assert before - timedelta(seconds=2) <= row.next_attempt_at
    assert row.next_attempt_at <= datetime.now(UTC) + timedelta(seconds=2)

    # The fresh backoff ladder restarts at 30 seconds, not at the exhausted
    # 480-second step.
    fake_transport.send_calls.clear()
    fake_transport.send_errors.append(RuntimeError("first failure after manual retry"))
    run_worker(app, platform_engine)
    after_attempt = _outbox_row(emailing_session, body["id"])
    assert after_attempt.status == "QUEUED"
    assert after_attempt.attempts == 1
    seconds = (after_attempt.next_attempt_at - datetime.now(UTC)).total_seconds()
    assert 25 <= seconds <= 35, seconds


def test_manual_retry_refuses_sent_and_queued_rows(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()
    body = _enqueue_statement(
        admin_client, emailing_session, attachment_storage, code="CUS-NORETRY"
    )

    queued_retry = admin_client.post(
        f"{EMAIL_OUTBOX_URL}/{body['id']}/retry", headers=idempotency_headers()
    )
    assert queued_retry.status_code == 409, queued_retry.text
    assert queued_retry.json()["error"]["details"]["reason"] == "not_failed"

    run_worker(app, platform_engine)
    assert _outbox_row(emailing_session, body["id"]).status == "SENT"

    sent_retry = admin_client.post(
        f"{EMAIL_OUTBOX_URL}/{body['id']}/retry", headers=idempotency_headers()
    )
    assert sent_retry.status_code == 409, sent_retry.text
    assert sent_retry.json()["error"]["details"]["reason"] == "already_sent"

    missing_retry = admin_client.post(
        f"{EMAIL_OUTBOX_URL}/{uuid.uuid4()}/retry", headers=idempotency_headers()
    )
    assert missing_retry.status_code == 404


# ---------------------------------------------------------------------------
# Audit trail
# ---------------------------------------------------------------------------


def test_send_is_audited(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()
    body = _enqueue_statement(admin_client, emailing_session, attachment_storage)

    emailing_session.expire_all()
    queued = emailing_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "email.queued",
            AuditEvent.entity_id == body["id"],
        )
    ).scalar_one()
    assert queued.actor == "admin"
    assert queued.entity_type == "email_outbox"
    assert queued.after_values is not None
    assert queued.after_values["document_type"] == "STATEMENT"
    assert queued.after_values["document_id"] == body["document_id"]
    assert queued.after_values["to_address"] == "billing@customer.example"
    assert queued.after_values["template_code"] == "email.statement"
    assert queued.after_values["attachment_sha256"] == body["attachment_sha256"]

    run_worker(app, platform_engine)

    emailing_session.expire_all()
    sent = emailing_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "email.sent",
            AuditEvent.entity_id == body["id"],
        )
    ).scalar_one()
    assert sent.actor == "system"
    assert sent.entity_type == "email_outbox"
    assert sent.after_values is not None
    assert sent.after_values["document_type"] == "STATEMENT"
    assert sent.after_values["document_id"] == body["document_id"]
    assert sent.after_values["to_address"] == "billing@customer.example"
    assert sent.after_values["attachment_sha256"] == body["attachment_sha256"]
    assert sent.after_values["attempts"] == 0


def test_failed_send_is_audited(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    body = _exhaust_row(
        admin_client,
        emailing_session,
        attachment_storage,
        fake_transport,
        app,
        platform_engine,
        code="CUS-FAILAUDIT",
    )

    emailing_session.expire_all()
    failed = emailing_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "email.failed",
            AuditEvent.entity_id == body["id"],
        )
    ).scalar_one()
    assert failed.actor == "system"
    assert failed.entity_type == "email_outbox"
    assert failed.after_values is not None
    assert failed.after_values["attempts"] == 5
    assert "permanent smtp failure 5" in str(failed.after_values["error"])
    assert failed.after_values["to_address"] == "billing@customer.example"


# ---------------------------------------------------------------------------
# Drain cap, JobService.requeue and SMTP helpers
# ---------------------------------------------------------------------------


def test_worker_drains_up_to_twenty_due_rows_per_tick(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()
    # Flush any job rows left over from earlier tests before counting.
    run_worker(app, platform_engine)
    fake_transport.send_calls.clear()

    customer = make_email_customer(admin_client, code="CUS-DRAIN", name="Drain Customer Ltd")
    for index in range(21):
        statement = make_statement(
            emailing_session,
            attachment_storage,
            customer_id=uuid.UUID(customer["id"]),
            closing_balance=f"{index + 1}.00",
            version=index + 1,
        )
        emailing_session.commit()
        response = admin_client.post(
            EMAIL_OUTBOX_URL,
            json={"document_type": "STATEMENT", "document_id": str(statement.id)},
            headers=idempotency_headers(),
        )
        assert response.status_code == 201, response.text

    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)
    first = worker_module.process_once(
        session_factory=factory,
        publish=lambda _message: None,
        settings=app.state.settings,
    )
    assert first.jobs_processed == 20
    assert len(fake_transport.send_calls) == 20

    second = worker_module.process_once(
        session_factory=factory,
        publish=lambda _message: None,
        settings=app.state.settings,
    )
    assert second.jobs_processed == 1
    assert len(fake_transport.send_calls) == 21

    sent = admin_client.get(EMAIL_OUTBOX_URL, params={"status": "SENT", "page_size": 100})
    assert sent.json()["pagination"]["total"] == 21


def test_job_service_requeue_returns_running_and_failed_jobs_to_queued(
    emailing_session: Session,
) -> None:
    service = JobService(emailing_session)
    job = service.create(job_type="test.requeue", requested_by="tester")
    service.start(job)
    job.claim_token = uuid.uuid4()
    job.progress = 40
    emailing_session.flush()

    service.requeue(job)

    assert job.status == "QUEUED"
    assert job.progress == 0
    assert job.error is None
    assert job.result is None
    assert job.claim_token is None
    assert job.started_at is None
    assert job.finished_at is None

    # A queued job cannot be requeued again.
    with pytest.raises(JobError):
        service.requeue(job)

    service.fail(job, "exhausted")
    assert job.status == "FAILED"
    service.requeue(job)
    assert job.status == "QUEUED"
    assert job.error is None
    assert job.finished_at is None


def test_format_from_header_matches_the_design_shape() -> None:
    assert smtp.format_from_header("Warehouse Two", "billing@example.com") == (
        '"Warehouse Two" <billing@example.com>'
    )
    assert smtp.format_from_header("", "billing@example.com") == "billing@example.com"

    injected = smtp.format_from_header("Warehouse\r\nBcc: evil@example.com", "billing@example.com")
    assert "\r" not in injected
    assert "\n" not in injected
    assert injected.endswith("<billing@example.com>")


def test_bounded_smtp_error_uses_the_fixed_enum_only() -> None:
    assert set(smtp.TEST_CONNECTION_ERRORS) == {
        "connection_refused",
        "auth_failed",
        "timeout",
        "tls_failed",
        "not_configured",
    }
    assert smtp.bounded_smtp_error(smtp.SmtpNotConfiguredError("host missing")) == "not_configured"
    assert (
        smtp.bounded_smtp_error(smtplib.SMTPAuthenticationError(535, b"bad credentials"))
        == "auth_failed"
    )
    assert smtp.bounded_smtp_error(TimeoutError("slow")) == "timeout"
    assert smtp.bounded_smtp_error(ssl.SSLError("certificate")) == "tls_failed"
    assert smtp.bounded_smtp_error(smtplib.SMTPNotSupportedError("no starttls")) == "tls_failed"
    assert smtp.bounded_smtp_error(ConnectionRefusedError("refused")) == "connection_refused"
    assert smtp.bounded_smtp_error(smtplib.SMTPServerDisconnected("gone")) == "connection_refused"
    assert smtp.bounded_smtp_error(RuntimeError("anything else")) == "connection_refused"
