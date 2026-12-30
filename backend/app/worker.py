"""Background worker for queued imports and the transactional outbox.

Run it alongside the API::

    python -m app.worker

``process_once`` handles at most one queued import job and one outbox batch so
tests can drive the worker deterministically. A queued import is a
:class:`~app.domains.platform.models.ImportBatch` with status ``QUEUED`` linked
to a queued :class:`~app.domains.platform.models.Job`; the worker validates and
commits it through the same import engine the synchronous path uses.
"""

from __future__ import annotations

import csv
import hashlib
import io
import logging
import os
import tempfile
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings, get_settings
from app.core.db import get_session_factory
from app.core.field_crypto import FieldCipher
from app.core.logging import configure_logging
from app.domains.assistant.conversations import purge_for_retention
from app.domains.emailing import smtp as emailing_smtp
from app.domains.emailing.models import CompanyEmailSetting, EmailOutbox
from app.domains.emailing.services import (
    EMAIL_DISPATCH_JOB_TYPE,
    EMAIL_OUTBOX_ENTITY,
    MAX_DELIVERY_ATTEMPTS,
    backoff_seconds,
)
from app.domains.finance.creditcontrol.models import Reminder, Statement, StatementRun
from app.domains.finance.creditcontrol.reminders import (
    REMINDER_SUGGEST_JOB_TYPE,
    ReminderService,
)
from app.domains.finance.creditcontrol.rendering import render_statement_pdf
from app.domains.finance.creditcontrol.runs import (
    STATEMENT_RUN_JOB_TYPE,
    apply_build_snapshot,
)
from app.domains.finance.creditcontrol.statements import build as build_statement
from app.domains.finance.currency.feed import (
    EXCHANGE_RATES_FETCH_JOB_TYPE,
    ExchangeRateFeedService,
)
from app.domains.finance.ledger.recurring import (
    RECURRING_JOURNALS_JOB_TYPE,
    RecurringJournalService,
)
from app.domains.partners.models import Customer
from app.domains.platform.attachments.models import Attachment
from app.domains.platform.attachments.service import (
    ATTACHMENT_CLEANUP_JOB_TYPE,
    AttachmentService,
)
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.audit import AuditService
from app.domains.platform.imports.batch_service import (
    ImportBatchInProgress,
    ImportBatchService,
    ensure_import_definitions_registered,
)
from app.domains.platform.imports.definition import (
    DEFAULT_IMPORT_REGISTRY,
    ImportDefinitionRegistry,
)
from app.domains.platform.imports.errors import ImportValidationError
from app.domains.platform.imports.loads.session_service import (
    process_import_validate_job,
    purge_expired_load_sessions,
)
from app.domains.platform.jobs import JobService
from app.domains.platform.models import ImportBatch, Job, OutboxMessage
from app.domains.platform.outbox import OutboxDispatcher, OutboxService, Publisher
from app.domains.reporting.exports import REPORT_EXPORT_JOB_TYPE, REPORT_REGISTRY, format_cell
from app.domains.reporting.models import ReportExport
from app.domains.reporting.querywriter import (
    CUSTOM_QUERY_REPORT_KEY,
    BuilderDefinition,
    QueryWriterService,
    compile_builder,
    introspect_views,
    translate_placeholders,
    validate_raw_sql,
)

logger = logging.getLogger(__name__)

IMPORT_JOB_TYPE = "import.batch"
IMPORT_VALIDATE_JOB_TYPE = "import.validate"
IMPORT_EXPIRE_JOB_TYPE = "import.expire_sessions"


@dataclass(frozen=True)
class WorkerRun:
    """What one ``process_once`` pass did."""

    jobs_processed: int
    outbox_dispatched: int


@dataclass(frozen=True)
class JobClaim:
    """A claimed job and the token that must still match at finalization."""

    job_id: uuid.UUID
    token: uuid.UUID


_TERMINAL_BATCH_STATUSES = frozenset({"COMMITTED", "VALIDATED", "FAILED"})


def log_publisher(message: OutboxMessage) -> None:
    """Default publisher: record the event without an external integration."""

    logger.info(
        "outbox_published id=%s event_type=%s aggregate=%s/%s",
        message.id,
        message.event_type,
        message.aggregate_type,
        message.aggregate_id,
    )


def _claim_job(
    factory: sessionmaker[Session],
    *,
    job_type: str,
    lease_minutes: int,
) -> JobClaim | None:
    """Claim one queued or stale running job of ``job_type``.

    A job is committed as ``RUNNING`` with a fresh ``claim_token`` before it is
    processed, so a process that dies mid-flight would otherwise leave it
    ``RUNNING`` forever. A running job older than the lease, as measured by the
    database clock, is reclaimed with a rotated token; a worker still holding
    the old token cannot finalize its work.
    """

    stale_before = func.now() - timedelta(minutes=lease_minutes)
    with factory() as session, session.begin():
        job = session.execute(
            select(Job)
            .where(
                Job.job_type == job_type,
                or_(
                    Job.status == "QUEUED",
                    and_(
                        Job.status == "RUNNING",
                        or_(
                            Job.started_at.is_(None),
                            Job.started_at < stale_before,
                        ),
                    ),
                ),
            )
            .order_by(Job.created_at, Job.id)
            .with_for_update(skip_locked=True)
            .limit(1)
        ).scalar_one_or_none()
        if job is None:
            return None
        token = uuid.uuid4()
        # Take the lease start from the database clock too, so a skewed worker
        # clock cannot shorten or extend the lease it is about to hold.
        lease_started_at = session.execute(select(func.now())).scalar_one()
        job.status = "RUNNING"
        job.progress = 1
        job.started_at = lease_started_at
        job.finished_at = None
        job.error = None
        job.result = None
        job.claim_token = token
        return JobClaim(job_id=job.id, token=token)


def _claim_import_job(
    factory: sessionmaker[Session],
    *,
    lease_minutes: int,
) -> JobClaim | None:
    """Claim one queued or stale running import job."""

    return _claim_job(factory, job_type=IMPORT_JOB_TYPE, lease_minutes=lease_minutes)


def _job_result(batch: ImportBatch, outcome_errors: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "import_batch_id": str(batch.id),
        "success": batch.status in {"COMMITTED", "VALIDATED"},
        "row_count": batch.row_count,
        "error_count": batch.error_count,
        "errors": outcome_errors,
        "dry_run": batch.dry_run,
    }


def _lock_claimed_job(session: Session, claim: JobClaim) -> Job | None:
    """Lock the job and return it only while this claim is still current."""

    job = session.execute(
        select(Job)
        .where(Job.id == claim.job_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if job is None or job.status != "RUNNING" or job.claim_token != claim.token:
        return None
    return job


def _finish_job_from_batch(session: Session, job: Job, batch: ImportBatch) -> None:
    """Set a job result from an already terminal batch without rewriting it."""

    errors = list(batch.errors)
    if batch.status == "FAILED":
        JobService(session).fail(
            job,
            f"Import failed with {batch.error_count} error(s).",
            result=_job_result(batch, errors),
        )
    else:
        JobService(session).succeed(job, result=_job_result(batch, errors))


def _complete_from_terminal_batch(
    factory: sessionmaker[Session],
    claim: JobClaim,
) -> None:
    """Finalize a claimed job from a batch another worker already completed."""

    with factory() as session, session.begin():
        job = _lock_claimed_job(session, claim)
        if job is None:
            return
        batch = session.execute(
            select(ImportBatch).where(ImportBatch.job_id == claim.job_id)
        ).scalar_one_or_none()
        if batch is None or batch.status not in _TERMINAL_BATCH_STATUSES:
            # Another worker is still validating; let this claim's lease expire.
            return
        _finish_job_from_batch(session, job, batch)


def _process_import_job(
    factory: sessionmaker[Session],
    claim: JobClaim,
    *,
    registry: ImportDefinitionRegistry,
) -> None:
    """Process one claimed import job in its own transaction.

    The job row is locked and its claim token re-checked in the same transaction
    that commits the batch and domain rows. A worker that lost its lease rolls
    back instead of committing a second copy.
    """

    with factory() as session:
        batch = session.execute(
            select(ImportBatch).where(ImportBatch.job_id == claim.job_id)
        ).scalar_one_or_none()
        if batch is None:  # pragma: no cover - defensive
            _record_job_failure(
                factory,
                claim,
                RuntimeError("The queued import batch is missing."),
            )
            return

        service = ImportBatchService(
            session,
            registry=registry,
            actor=batch.actor,
            max_rows=None,
        )
        try:
            outcome = service.process_queued(batch)
            errors = [error.as_dict() for error in outcome.errors]
            job = _lock_claimed_job(session, claim)
            if job is None:
                session.rollback()
                logger.info("import_job_claim_lost id=%s", claim.job_id)
                return
            if outcome.success:
                JobService(session).succeed(job, result=_job_result(batch, errors))
            else:
                JobService(session).fail(
                    job,
                    f"Import failed with {outcome.error_count} error(s).",
                    result=_job_result(batch, errors),
                )
            session.commit()
        except ImportBatchInProgress:
            # Another worker already finished (or still holds) the batch. A
            # terminal batch is a replay; only real crashes are failures.
            session.rollback()
            _complete_from_terminal_batch(factory, claim)
        except Exception as exc:
            session.rollback()
            logger.exception("import_job_failed id=%s", claim.job_id)
            _record_job_failure(factory, claim, exc)


def _record_load_job_failure(
    factory: sessionmaker[Session],
    claim: JobClaim,
    exc: Exception,
) -> None:
    """Record a crashed load-session job while this claim is still current."""

    with factory() as session, session.begin():
        job = _lock_claimed_job(session, claim)
        if job is None:
            return
        JobService(session).fail(job, str(exc))


def _process_import_validate_job(
    factory: sessionmaker[Session],
    claim: JobClaim,
    *,
    registry: ImportDefinitionRegistry,
    settings: Settings,
) -> None:
    """Run one claimed async load validation (DL-01).

    A dry run writes only job and session workflow state: validation never
    creates an ImportBatch, business audit, outbox event or domain row. A
    stale revision discards the result (rolled back here) and the job still
    succeeds with a discarded result.
    """

    try:
        with factory() as session:
            job = _lock_claimed_job(session, claim)
            if job is None:
                session.rollback()
                logger.info("import_validate_claim_lost id=%s", claim.job_id)
                return
            result = process_import_validate_job(session, job, registry=registry, settings=settings)
            if result.get("discarded"):
                session.rollback()
                with factory() as discard_session, discard_session.begin():
                    discarded_job = _lock_claimed_job(discard_session, claim)
                    if discarded_job is not None:
                        JobService(discard_session).succeed(discarded_job, result=result)
                return
            claimed_job = _lock_claimed_job(session, claim)
            if claimed_job is None:
                session.rollback()
                logger.info("import_validate_claim_lost id=%s", claim.job_id)
                return
            JobService(session).succeed(claimed_job, result=result)
            session.commit()
    except Exception as exc:
        logger.exception("import_validate_job_failed id=%s", claim.job_id)
        _record_load_job_failure(factory, claim, exc)


def _process_import_expire_job(
    factory: sessionmaker[Session],
    claim: JobClaim,
    *,
    registry: ImportDefinitionRegistry,
) -> None:
    """Purge expired uncommitted load files for one claimed job (DL-01)."""

    try:
        with factory() as session:
            job = _lock_claimed_job(session, claim)
            if job is None:
                session.rollback()
                logger.info("import_expire_claim_lost id=%s", claim.job_id)
                return
            purged = purge_expired_load_sessions(session, registry=registry)
            claimed_job = _lock_claimed_job(session, claim)
            if claimed_job is None:
                session.rollback()
                logger.info("import_expire_claim_lost id=%s", claim.job_id)
                return
            JobService(session).succeed(claimed_job, result={"purged_files": purged})
            session.commit()
    except Exception as exc:
        logger.exception("import_expire_job_failed id=%s", claim.job_id)
        _record_load_job_failure(factory, claim, exc)


def _job_failure_errors(exc: Exception) -> list[dict[str, Any]]:
    """Turn an unexpected worker failure into reportable row-style errors."""

    if isinstance(exc, ImportValidationError):
        return [error.as_dict() for error in exc.errors]
    return [
        {
            "row": 0,
            "column": "",
            "message": f"{type(exc).__name__}: {exc}",
            "value": None,
        }
    ]


def _record_job_failure(
    factory: sessionmaker[Session],
    claim: JobClaim,
    exc: Exception,
) -> None:
    """Record a crashed import job, its error report, audit and event.

    A terminal job is returned immediately. If the batch is already terminal,
    the job result is rebuilt from the stored batch as a replay; its errors,
    audit trail and outbox event are never rewritten.
    """

    errors = _job_failure_errors(exc)
    with factory() as failure_session, failure_session.begin():
        failed_job = _lock_claimed_job(failure_session, claim)
        if failed_job is None:
            return
        failed_batch = failure_session.execute(
            select(ImportBatch).where(ImportBatch.job_id == claim.job_id)
        ).scalar_one_or_none()
        if failed_batch is None:  # pragma: no cover - defensive
            JobService(failure_session).fail(failed_job, str(exc))
            return
        if failed_batch.status in _TERMINAL_BATCH_STATUSES:
            _finish_job_from_batch(failure_session, failed_job, failed_batch)
            return

        before_status = failed_batch.status
        failed_batch.status = "FAILED"
        failed_batch.finished_at = datetime.now(UTC)
        failed_batch.content = None
        failed_batch.error_count = len(errors)
        failed_batch.errors = errors
        failed_batch.summary = {"failed": True}
        AuditService(failure_session).record(
            actor=failed_batch.actor,
            action="import.batch.failed",
            entity_type="IMPORT_BATCH",
            entity_id=str(failed_batch.id),
            source_document_type="IMPORT_BATCH",
            source_document_id=str(failed_batch.id),
            before={"status": before_status},
            after={"status": "FAILED", "error_count": len(errors)},
            reason=str(exc),
        )
        if not failed_batch.dry_run:
            # A dry run changes no domain rows, so it must not emit an event
            # that downstream integrations could mistake for a real failure.
            OutboxService(failure_session).add(
                event_type="import.batch.failed",
                aggregate_type="IMPORT_BATCH",
                aggregate_id=str(failed_batch.id),
                payload={
                    "batch_id": str(failed_batch.id),
                    "definition_key": failed_batch.definition_key,
                    "checksum": failed_batch.checksum,
                    "error_count": len(errors),
                    "error": str(exc),
                },
            )
        JobService(failure_session).fail(
            failed_job,
            str(exc),
            result=_job_result(failed_batch, errors),
        )


def _record_tick_failure(
    factory: sessionmaker[Session],
    claim: JobClaim,
    exc: Exception,
) -> None:
    """Record a crashed recurring-journals tick while this claim is current."""

    with factory() as session, session.begin():
        job = _lock_claimed_job(session, claim)
        if job is None:
            return
        JobService(session).fail(job, str(exc))


def _record_exchange_rate_fetch_failure(
    factory: sessionmaker[Session],
    claim: JobClaim,
    exc: Exception,
) -> None:
    """Record a crashed rate-fetch job while this claim is current."""

    with factory() as session, session.begin():
        job = _lock_claimed_job(session, claim)
        if job is None:
            return
        JobService(session).fail(job, str(exc))


def _process_exchange_rate_fetch_job(
    factory: sessionmaker[Session],
    claim: JobClaim,
) -> None:
    """Run one claimed Bank of England rate fetch in its own transaction."""

    try:
        with factory() as session:
            job = _lock_claimed_job(session, claim)
            if job is None:
                session.rollback()
                logger.info("exchange_rates_fetch_claim_lost id=%s", claim.job_id)
                return
            result = ExchangeRateFeedService(session).fetch_daily()
            JobService(session).succeed(job, result=result.as_dict())
            session.commit()
    except Exception as exc:
        logger.exception("exchange_rates_fetch_job_failed id=%s", claim.job_id)
        _record_exchange_rate_fetch_failure(factory, claim, exc)


def _process_recurring_journals_job(
    factory: sessionmaker[Session],
    claim: JobClaim,
) -> None:
    """Run one claimed recurring-journals tick in its own transaction.

    The tick generates due suggestions and posts due scheduled reversals
    (or records exceptions) as of today; the result counts are committed
    with the job row, mirroring the attachment cleanup job.
    """

    try:
        with factory() as session:
            job = _lock_claimed_job(session, claim)
            if job is None:
                session.rollback()
                logger.info("recurring_journals_claim_lost id=%s", claim.job_id)
                return
            result = RecurringJournalService(session).run_tick(date.today(), actor="system")
            JobService(session).succeed(
                job,
                result={
                    "suggestions_created": result.suggestions_created,
                    "schedules_advanced": result.schedules_advanced,
                    "reversals_posted": result.reversals_posted,
                    "reversal_exceptions": result.reversal_exceptions,
                    "last_run_at": datetime.now(UTC).isoformat(),
                },
            )
            session.commit()
    except Exception as exc:
        logger.exception("recurring_journals_job_failed id=%s", claim.job_id)
        _record_tick_failure(factory, claim, exc)


def _record_cleanup_failure(
    factory: sessionmaker[Session],
    claim: JobClaim,
    exc: Exception,
) -> None:
    """Record a crashed cleanup job while this claim is still current."""

    with factory() as session, session.begin():
        job = _lock_claimed_job(session, claim)
        if job is None:
            return
        JobService(session).fail(job, str(exc))


def _process_cleanup_job(
    factory: sessionmaker[Session],
    claim: JobClaim,
    *,
    settings: Settings,
) -> None:
    """Run one claimed attachment cleanup in its own transaction.

    Deleting orphan files is the filesystem side effect; the job result
    (orphans removed, missing files) is committed with the job row so the
    cleanup status endpoint can report the most recent completed run.
    """

    try:
        with factory() as session:
            job = _lock_claimed_job(session, claim)
            if job is None:
                session.rollback()
                logger.info("attachment_cleanup_claim_lost id=%s", claim.job_id)
                return
            result = AttachmentService(
                session,
                AttachmentStorage(settings.attachment_root),
                max_bytes=settings.attachment_max_bytes,
                max_per_record=settings.attachment_max_per_record,
            ).cleanup()
            JobService(session).succeed(
                job,
                result={
                    "orphans_removed": result.orphans_removed,
                    "missing_files": result.missing_files,
                    "last_run_at": datetime.now(UTC).isoformat(),
                },
            )
            session.commit()
    except Exception as exc:
        logger.exception("attachment_cleanup_job_failed id=%s", claim.job_id)
        _record_cleanup_failure(factory, claim, exc)


def _record_report_export_failure(
    factory: sessionmaker[Session],
    claim: JobClaim,
    exc: Exception,
) -> None:
    """Record a crashed report-export job while this claim is still current."""

    with factory() as session, session.begin():
        job = _lock_claimed_job(session, claim)
        if job is None:
            return
        JobService(session).fail(job, str(exc))


def _delete_export_blob_if_unreferenced(
    factory: sessionmaker[Session],
    storage: AttachmentStorage,
    sha256: str,
) -> None:
    """Delete a stored export blob only when nothing live references it."""

    now = datetime.now(UTC)
    with factory() as session:
        live_exports = session.execute(
            select(func.count())
            .select_from(ReportExport)
            .where(
                ReportExport.sha256 == sha256,
                or_(ReportExport.expires_at.is_(None), ReportExport.expires_at > now),
            )
        ).scalar_one()
        if live_exports:
            return
        attachments = session.execute(
            select(func.count()).select_from(Attachment).where(Attachment.sha256 == sha256)
        ).scalar_one()
        if attachments:
            return
    storage.delete_orphan(sha256)


def _process_custom_query_export(
    factory: sessionmaker[Session],
    claim: JobClaim,
    *,
    settings: Settings,
) -> None:
    """Re-run one custom query (feature 22, QRY-07) into a CSV export.

    Mirrors the registry path's temp-file → content-addressed blob →
    claim-locked succeed flow, except the columns snapshot is filled from
    the executed cursor (unknown at creation) and rows stream from the
    reporting role. Failures propagate to the caller's failure recorder.
    """

    storage = AttachmentStorage(settings.attachment_root)
    temp_path: Path | None = None
    stored_sha256: str | None = None
    try:
        with factory() as session:
            export = session.execute(
                select(ReportExport).where(ReportExport.job_id == claim.job_id)
            ).scalar_one()
            params = dict(export.params or {})
            service = QueryWriterService(session, settings)
            mode = params.get("mode")
            if mode == "RAW":
                validation = validate_raw_sql(str(params.get("sql") or ""))
                sql = translate_placeholders(validation.statement)
                bound: dict[str, Any] = dict(params.get("params") or {})
            elif mode == "BUILDER":
                parsed = BuilderDefinition.model_validate(params.get("definition") or {})
                compiled = compile_builder(
                    parsed,
                    introspect_views(session),
                    effective_limit=settings.report_export_max_rows,
                )
                sql = compiled.sql
                bound = dict(compiled.params)
            else:
                raise RuntimeError(f"Unknown custom query mode {mode!r}.")
            started = time.monotonic()
            fd, temp_name = tempfile.mkstemp(prefix="query-export-", suffix=".csv")
            temp_path = Path(temp_name)
            rows_written = 0
            columns: list[str] = []
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
                writer = csv.writer(handle, lineterminator="\n")
                header_written = False
                batches = service.stream_result_batches(
                    sql,
                    bound,
                    max_rows=settings.report_export_max_rows,
                    timeout_ms=settings.report_export_deadline_seconds * 1000,
                )
                for batch_columns, batch_rows in batches:
                    if not header_written:
                        columns = batch_columns
                        writer.writerow(columns)
                        header_written = True
                    if time.monotonic() - started > settings.report_export_deadline_seconds:
                        raise RuntimeError("deadline exceeded")
                    for row in batch_rows:
                        writer.writerow([format_cell(row.get(key)) for key in columns])
                        rows_written += 1
                if time.monotonic() - started > settings.report_export_deadline_seconds:
                    raise RuntimeError("deadline exceeded")
            size = temp_path.stat().st_size
            with temp_path.open("rb") as stream:
                stored = storage.store_stream(stream, max_bytes=max(1, size))
            stored_sha256 = stored.sha256
            temp_path.unlink(missing_ok=True)
            temp_path = None
            job = _lock_claimed_job(session, claim)
            if job is None:
                session.rollback()
                logger.info("query_export_claim_lost id=%s", claim.job_id)
                _delete_export_blob_if_unreferenced(factory, storage, stored_sha256)
                return
            export.columns = [{"key": key, "label": key} for key in columns]
            export.sha256 = stored.sha256
            export.byte_size = stored.byte_size
            JobService(session).succeed(
                job,
                result={
                    "report_export_id": str(export.id),
                    "rows": rows_written,
                    "sha256": stored.sha256,
                },
            )
            session.commit()
    except Exception:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
        if stored_sha256 is not None:
            _delete_export_blob_if_unreferenced(factory, storage, stored_sha256)
        raise


def _process_report_export_job(
    factory: sessionmaker[Session],
    claim: JobClaim,
    *,
    settings: Settings,
) -> None:
    """Generate one claimed report export CSV and store it content-addressed.

    Rows stream from the registry generator into a temp CSV file first, so a
    row-limit or deadline abort (or any generator failure) leaves no blob in
    storage. Only a finished file goes through ``store_stream`` — directly,
    with no attachment row — and its sha/size land on the ``ReportExport``
    row in the same commit that succeeds the job (claim-token pattern from
    the cleanup job). The header follows the columns snapshot frozen at
    creation; cell kinds come from the registry definition.
    """

    storage = AttachmentStorage(settings.attachment_root)
    temp_path: Path | None = None
    stored_sha256: str | None = None
    try:
        with factory() as session:
            export = session.execute(
                select(ReportExport).where(ReportExport.job_id == claim.job_id)
            ).scalar_one_or_none()
            if export is None:  # pragma: no cover - defensive
                raise RuntimeError("The queued report export is missing.")
            if export.report_key == CUSTOM_QUERY_REPORT_KEY:
                _process_custom_query_export(factory, claim, settings=settings)
                return
            definition = REPORT_REGISTRY.get(export.report_key)
            if definition is None:  # pragma: no cover - registry narrowed
                raise RuntimeError(f"Unknown report_key {export.report_key!r}.")
            params = dict(export.params or {})
            if definition.key == "dormant_stock" and params.get("days") is None:
                params["days"] = settings.dormant_default_days
            snapshot = export.columns if isinstance(export.columns, list) else []
            if snapshot:
                keys = [
                    str(column.get("key", "")) if isinstance(column, dict) else ""
                    for column in snapshot
                ]
                labels = [
                    str(column.get("label", column.get("key", "")))
                    if isinstance(column, dict)
                    else str(column)
                    for column in snapshot
                ]
            else:  # pragma: no cover - snapshot is written at creation
                keys = [column.key for column in definition.columns]
                labels = [column.label for column in definition.columns]
            kinds = definition.column_kinds()
            started = time.monotonic()
            fd, temp_name = tempfile.mkstemp(prefix="report-export-", suffix=".csv")
            temp_path = Path(temp_name)
            rows_written = 0
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
                writer = csv.writer(handle, lineterminator="\n")
                writer.writerow(labels)
                for row in definition.generate(session, params):
                    if rows_written >= settings.report_export_max_rows:
                        raise RuntimeError("row limit exceeded")
                    if rows_written % 100 == 0 and (
                        time.monotonic() - started > settings.report_export_deadline_seconds
                    ):
                        raise RuntimeError("deadline exceeded")
                    writer.writerow(
                        [format_cell(row.get(key), kinds.get(key, "text")) for key in keys]
                    )
                    rows_written += 1
                if time.monotonic() - started > settings.report_export_deadline_seconds:
                    raise RuntimeError("deadline exceeded")
            size = temp_path.stat().st_size
            with temp_path.open("rb") as stream:
                stored = storage.store_stream(stream, max_bytes=max(1, size))
            stored_sha256 = stored.sha256
            temp_path.unlink(missing_ok=True)
            temp_path = None
            job = _lock_claimed_job(session, claim)
            if job is None:
                session.rollback()
                logger.info("report_export_claim_lost id=%s", claim.job_id)
                _delete_export_blob_if_unreferenced(factory, storage, stored_sha256)
                return
            export.sha256 = stored.sha256
            export.byte_size = stored.byte_size
            JobService(session).succeed(
                job,
                result={
                    "report_export_id": str(export.id),
                    "rows": rows_written,
                    "sha256": stored.sha256,
                },
            )
            session.commit()
    except Exception as exc:
        logger.exception("report_export_job_failed id=%s", claim.job_id)
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
        if stored_sha256 is not None:
            _delete_export_blob_if_unreferenced(factory, storage, stored_sha256)
        _record_report_export_failure(factory, claim, exc)


def _record_statement_run_failure(
    factory: sessionmaker[Session],
    claim: JobClaim,
    exc: Exception,
) -> None:
    """Record a crashed statement-run job while this claim is still current."""

    with factory() as session, session.begin():
        job = _lock_claimed_job(session, claim)
        if job is None:
            return
        JobService(session).fail(job, str(exc))


def _delete_statement_blob_if_unreferenced(
    factory: sessionmaker[Session],
    storage: AttachmentStorage,
    sha256: str,
) -> None:
    """Delete a stored statement blob only when nothing references it.

    Mirrors the report-export helper, extended with the never-expiring
    statement/reminder references (feature 25).
    """

    now = datetime.now(UTC)
    with factory() as session:
        statements = session.execute(
            select(func.count()).select_from(Statement).where(Statement.sha256 == sha256)
        ).scalar_one()
        if statements:
            return
        reminders = session.execute(
            select(func.count()).select_from(Reminder).where(Reminder.sha256 == sha256)
        ).scalar_one()
        if reminders:
            return
        live_exports = session.execute(
            select(func.count())
            .select_from(ReportExport)
            .where(
                ReportExport.sha256 == sha256,
                or_(ReportExport.expires_at.is_(None), ReportExport.expires_at > now),
            )
        ).scalar_one()
        if live_exports:
            return
        attachments = session.execute(
            select(func.count()).select_from(Attachment).where(Attachment.sha256 == sha256)
        ).scalar_one()
        if attachments:
            return
    storage.delete_orphan(sha256)


def _bounded_error_text(exc: Exception) -> str:
    text = f"{type(exc).__name__}: {exc}".strip()
    if not text:
        text = type(exc).__name__
    return text[:500]


def _process_statement_run_job(
    factory: sessionmaker[Session],
    claim: JobClaim,
    *,
    settings: Settings,
) -> None:
    """Render every PENDING statement of one claimed statement run.

    Recompute-at-render pin: each customer's statement is rebuilt from the
    live documents, rendered, and stored content-addressed DIRECTLY (no
    attachment row — mirroring report exports); the fresh opening/closing/
    ageing/address snapshot and the blob sha/size land on the statement in
    the SAME per-customer transaction that marks it RENDERED, replacing the
    provisional snapshot stored at run creation. The job row is locked and
    its claim token re-checked at the start of each per-customer
    transaction (the lock is held until that transaction commits, so a
    stale claim cannot rotate mid-render). A per-customer failure marks
    only that statement FAILED ``+ error_text`` (bounded) and the run
    continues; the job SUCCEEDS with rendered/failed counts unless the
    failure is systemic (run/job missing), which fails the job.
    """

    storage = AttachmentStorage(settings.attachment_root)
    try:
        with factory() as session:
            run = session.execute(
                select(StatementRun).where(StatementRun.job_id == claim.job_id)
            ).scalar_one_or_none()
            if run is None:  # pragma: no cover - defensive/systemic
                raise RuntimeError("The queued statement run is missing.")
            run_id = run.id
            run_actor = run.created_by
            statement_ids = list(
                session.execute(
                    select(Statement.id)
                    .where(
                        Statement.statement_run_id == run.id,
                        Statement.status == "PENDING",
                    )
                    .order_by(Statement.created_at, Statement.id)
                )
                .scalars()
                .all()
            )
    except Exception as exc:
        logger.exception("statement_run_job_failed id=%s", claim.job_id)
        _record_statement_run_failure(factory, claim, exc)
        return

    for statement_id in statement_ids:
        stored_sha256: str | None = None
        try:
            with factory() as session:
                job = _lock_claimed_job(session, claim)
                if job is None:
                    session.rollback()
                    logger.info("statement_run_claim_lost id=%s", claim.job_id)
                    return
                statement = session.execute(
                    select(Statement)
                    .where(Statement.id == statement_id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                ).scalar_one_or_none()
                if statement is None or statement.status != "PENDING":
                    session.rollback()
                    continue
                customer = session.get(Customer, statement.customer_id)
                if customer is None:
                    raise RuntimeError("The statement customer is missing.")
                built = build_statement(
                    session, statement.customer_id, statement.period_from, statement.period_to
                )
                pdf_bytes = render_statement_pdf(session, storage, statement, built)
                stored = storage.store_stream(
                    io.BytesIO(pdf_bytes), max_bytes=settings.attachment_max_bytes
                )
                stored_sha256 = stored.sha256
                apply_build_snapshot(statement, built, customer)
                statement.sha256 = stored.sha256
                statement.byte_size = stored.byte_size
                statement.status = "RENDERED"
                statement.rendered_at = datetime.now(UTC)
                statement.error_text = None
                statement.updated_by = run_actor
                session.commit()
        except Exception as exc:
            logger.exception(
                "statement_render_failed statement_id=%s job_id=%s",
                statement_id,
                claim.job_id,
            )
            if stored_sha256 is not None:
                _delete_statement_blob_if_unreferenced(factory, storage, stored_sha256)
            # Mark only this statement FAILED, and only under our claim.
            claim_lost = False
            with factory() as session:
                job = _lock_claimed_job(session, claim)
                if job is None:
                    session.rollback()
                    claim_lost = True
                else:
                    failed_statement = session.get(Statement, statement_id)
                    if failed_statement is not None and failed_statement.status == "PENDING":
                        failed_statement.status = "FAILED"
                        failed_statement.error_text = _bounded_error_text(exc)
                        failed_statement.updated_by = run_actor
                        session.commit()
                    else:
                        session.rollback()
            if claim_lost:
                logger.info("statement_run_claim_lost id=%s", claim.job_id)
                return
            continue

    try:
        with factory() as session, session.begin():
            job = _lock_claimed_job(session, claim)
            if job is None:
                logger.info("statement_run_claim_lost id=%s", claim.job_id)
                return
            rendered = session.execute(
                select(func.count())
                .select_from(Statement)
                .where(
                    Statement.statement_run_id == run_id,
                    Statement.status == "RENDERED",
                )
            ).scalar_one()
            failed = session.execute(
                select(func.count())
                .select_from(Statement)
                .where(
                    Statement.statement_run_id == run_id,
                    Statement.status == "FAILED",
                )
            ).scalar_one()
            JobService(session).succeed(
                job,
                result={
                    "statement_run_id": str(run_id),
                    "rendered": int(rendered),
                    "failed": int(failed),
                },
            )
    except Exception as exc:
        logger.exception("statement_run_job_failed id=%s", claim.job_id)
        _record_statement_run_failure(factory, claim, exc)


def _record_reminder_suggest_failure(
    factory: sessionmaker[Session],
    claim: JobClaim,
    exc: Exception,
) -> None:
    """Record a crashed reminder-suggest job while this claim is current."""

    with factory() as session, session.begin():
        job = _lock_claimed_job(session, claim)
        if job is None:
            return
        JobService(session).fail(job, str(exc))


def _process_reminder_suggest_job(
    factory: sessionmaker[Session],
    claim: JobClaim,
) -> None:
    """Run one claimed reminder suggestion generation in its own transaction.

    Mirrors the recurring-journals tick: claim the job, generate suggestions
    as of today (SUGGESTED only — release is a separate reviewed step), and
    succeed with the counts committed on the job row.
    """

    try:
        with factory() as session:
            job = _lock_claimed_job(session, claim)
            if job is None:
                session.rollback()
                logger.info("reminder_suggest_claim_lost id=%s", claim.job_id)
                return
            result = ReminderService(session).suggest(date.today(), actor="system")
            JobService(session).succeed(
                job,
                result={
                    "customers_considered": result.customers_considered,
                    "reminders_created": result.reminders_created,
                    "invoices_covered": result.invoices_covered,
                    "last_run_at": datetime.now(UTC).isoformat(),
                },
            )
            session.commit()
    except Exception as exc:
        logger.exception("reminder_suggest_job_failed id=%s", claim.job_id)
        _record_reminder_suggest_failure(factory, claim, exc)


_EMAIL_ATTACHMENT_MISSING = "attachment_missing"
EMAIL_DISPATCH_DRAIN_LIMIT = 20


def _record_email_dispatch_failure(
    factory: sessionmaker[Session],
    claim: JobClaim,
    exc: Exception,
) -> None:
    """Record a crashed email-dispatch job while this claim is current."""

    with factory() as session, session.begin():
        job = _lock_claimed_job(session, claim)
        if job is None:
            return
        JobService(session).fail(job, _bounded_error_text(exc))


def _email_attachment_bytes(storage: AttachmentStorage, outbox: EmailOutbox) -> bytes | None:
    """Read the frozen queue-time blob; ``None`` when missing or corrupt."""

    try:
        data = storage.read(outbox.attachment_sha256)
    except FileNotFoundError:
        return None
    if len(data) != outbox.attachment_byte_size:
        return None
    if hashlib.sha256(data).hexdigest() != outbox.attachment_sha256:
        return None
    return data


def _email_outbox_audit(outbox: EmailOutbox, *, error: str | None = None) -> dict[str, Any]:
    """Audit snapshot for one outbox row (recipient, document, sha, attempts)."""

    payload: dict[str, Any] = {
        "outbox_id": str(outbox.id),
        "document_type": outbox.document_type,
        "document_id": str(outbox.document_id),
        "partner_id": str(outbox.partner_id),
        "to_address": outbox.to_address,
        "attachment_sha256": outbox.attachment_sha256,
        "attachment_filename": outbox.attachment_filename,
        "attempts": outbox.attempts,
    }
    if error is not None:
        payload["error"] = error
    return payload


def _process_email_dispatch_job(
    factory: sessionmaker[Session],
    claim: JobClaim,
    *,
    settings: Settings,
) -> bool:
    """Deliver one claimed email-outbox row; ``False`` when it was not due.

    Mirrors ``_process_statement_run_job``: the job row is locked and its
    claim token re-checked in the same transaction that commits the outbox
    change. The outbox row is locked ``FOR UPDATE`` and skipped unless it is
    QUEUED and ``next_attempt_at <= now`` (a stale-lease reclaim therefore
    never sends early). The attachment is the blob frozen at queue time:
    missing or corrupt bytes are a terminal ``attachment_missing`` row
    failure and never a re-render. Success marks SENT and succeeds the job;
    a transient failure bumps ``attempts``, stores the bounded error and
    reschedules with backoff, requeueing the job; the fifth failure marks
    FAILED and fails the job.
    """

    try:
        with factory() as session:
            job = _lock_claimed_job(session, claim)
            if job is None:
                session.rollback()
                logger.info("email_dispatch_claim_lost id=%s", claim.job_id)
                return False
            outbox = session.execute(
                select(EmailOutbox)
                .where(EmailOutbox.job_id == claim.job_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            ).scalar_one_or_none()
            if outbox is None:
                session.rollback()
                raise RuntimeError("The queued email outbox row is missing.")

            if outbox.status == "SENT":
                JobService(session).succeed(
                    job, result={"outbox_id": str(outbox.id), "status": outbox.status}
                )
                session.commit()
                return False
            if outbox.status == "FAILED":
                JobService(session).fail(job, outbox.last_error or "Email delivery failed.")
                session.commit()
                return False
            if outbox.next_attempt_at > datetime.now(UTC):
                # Not due yet: put the job back in the queue and stop this tick
                # so the row is claimed again only once the backoff expires.
                JobService(session).requeue(job)
                session.commit()
                return False

            storage = AttachmentStorage(settings.attachment_root)
            pdf_bytes = _email_attachment_bytes(storage, outbox)
            if pdf_bytes is None:
                outbox.attempts += 1
                outbox.status = "FAILED"
                outbox.last_error = _EMAIL_ATTACHMENT_MISSING
                outbox.updated_by = "system"
                JobService(session).fail(job, _EMAIL_ATTACHMENT_MISSING)
                AuditService(session).record(
                    actor="system",
                    action="email.failed",
                    entity_type=EMAIL_OUTBOX_ENTITY,
                    entity_id=str(outbox.id),
                    after=_email_outbox_audit(outbox, error=_EMAIL_ATTACHMENT_MISSING),
                )
                session.commit()
                return True

            try:
                cipher = FieldCipher.from_settings(settings)
                config = emailing_smtp.config_from_row(
                    session.get(CompanyEmailSetting, 1), cipher=cipher
                )
                message = emailing_smtp.build_message(
                    config=config,
                    to_address=outbox.to_address,
                    subject=outbox.subject,
                    body=outbox.body,
                    attachment=pdf_bytes,
                    attachment_filename=outbox.attachment_filename,
                )
                emailing_smtp.get_transport().send(config, message)
            except Exception as exc:
                outbox.attempts += 1
                outbox.last_error = _bounded_error_text(exc)
                outbox.updated_by = "system"
                if outbox.attempts >= MAX_DELIVERY_ATTEMPTS:
                    outbox.status = "FAILED"
                    JobService(session).fail(job, outbox.last_error or "Email delivery failed.")
                    AuditService(session).record(
                        actor="system",
                        action="email.failed",
                        entity_type=EMAIL_OUTBOX_ENTITY,
                        entity_id=str(outbox.id),
                        after=_email_outbox_audit(outbox, error=outbox.last_error),
                    )
                else:
                    outbox.next_attempt_at = datetime.now(UTC) + timedelta(
                        seconds=backoff_seconds(outbox.attempts)
                    )
                    JobService(session).requeue(job)
                session.commit()
                return True

            outbox.status = "SENT"
            outbox.sent_at = datetime.now(UTC)
            outbox.last_error = None
            outbox.updated_by = "system"
            JobService(session).succeed(
                job,
                result={
                    "outbox_id": str(outbox.id),
                    "document_type": outbox.document_type,
                    "document_id": str(outbox.document_id),
                    "to_address": outbox.to_address,
                    "attachment_sha256": outbox.attachment_sha256,
                    "attempts": outbox.attempts,
                },
            )
            AuditService(session).record(
                actor="system",
                action="email.sent",
                entity_type=EMAIL_OUTBOX_ENTITY,
                entity_id=str(outbox.id),
                after=_email_outbox_audit(outbox),
            )
            session.commit()
            return True
    except Exception as exc:
        logger.exception("email_dispatch_job_failed id=%s", claim.job_id)
        _record_email_dispatch_failure(factory, claim, exc)
        return True


def _process_due_email_dispatch_jobs(
    factory: sessionmaker[Session],
    settings: Settings,
) -> int:
    """Drain up to 20 due email-dispatch rows in one worker tick."""

    processed = 0
    for _ in range(EMAIL_DISPATCH_DRAIN_LIMIT):
        claim = _claim_job(
            factory,
            job_type=EMAIL_DISPATCH_JOB_TYPE,
            lease_minutes=settings.worker_lease_minutes,
        )
        if claim is None:
            break
        handled = _process_email_dispatch_job(factory, claim, settings=settings)
        if not handled:
            break
        processed += 1
    return processed


def _sweep_expired_report_exports(
    factory: sessionmaker[Session],
    *,
    settings: Settings,
) -> int:
    """Delete blobs of expired exports nothing live still references.

    Bounded to 100 expired rows per pass. The export row itself is retained
    (410 semantics rely on ``expires_at``); its sha is cleared once the blob
    is gone so later passes do not re-sweep it, and each swept export is
    audited as ``report.export_expired`` by ``system``.
    """

    storage = AttachmentStorage(settings.attachment_root)
    now = datetime.now(UTC)
    with factory() as session:
        expired = list(
            session.execute(
                select(ReportExport)
                .where(
                    ReportExport.expires_at.is_not(None),
                    ReportExport.expires_at <= now,
                    ReportExport.sha256.is_not(None),
                )
                .order_by(ReportExport.expires_at, ReportExport.id)
                .limit(100)
            )
            .scalars()
            .all()
        )
        if not expired:
            return 0
        handled: set[str] = set()
        swept = 0
        for export in expired:
            sha256 = export.sha256
            if sha256 is None or sha256 in handled:
                continue
            handled.add(sha256)
            live_other = session.execute(
                select(func.count())
                .select_from(ReportExport)
                .where(
                    ReportExport.sha256 == sha256,
                    ReportExport.id != export.id,
                    or_(
                        ReportExport.expires_at.is_(None),
                        ReportExport.expires_at > now,
                    ),
                )
            ).scalar_one()
            if live_other:
                continue
            attachments = session.execute(
                select(func.count()).select_from(Attachment).where(Attachment.sha256 == sha256)
            ).scalar_one()
            if attachments:
                continue
            storage.delete_orphan(sha256)
            siblings = list(
                session.execute(
                    select(ReportExport).where(
                        ReportExport.sha256 == sha256,
                        ReportExport.expires_at.is_not(None),
                        ReportExport.expires_at <= now,
                    )
                )
                .scalars()
                .all()
            )
            for sibling in siblings:
                AuditService(session).record(
                    actor="system",
                    action="report.export_expired",
                    entity_type="report_export",
                    entity_id=str(sibling.id),
                    after={
                        "report_key": sibling.report_key,
                        "sha256": sha256,
                        "expires_at": sibling.expires_at,
                    },
                )
                sibling.sha256 = None
                sibling.byte_size = None
                swept += 1
        session.commit()
        return swept


def _sweep_assistant_conversations(
    factory: sessionmaker[Session],
    *,
    settings: Settings,
) -> int:
    """Purge conversations past retention (AST-08), bounded per pass.

    Runs on the idle pass next to the expired-export sweep: retention keeps
    the last 50 conversations per user and applies the configured age limit
    (``0`` disables it), and both limits are enforced together by
    :func:`~app.domains.assistant.conversations.purge_for_retention`. Each
    purge hard-deletes transcript rows and leaves a metadata-only audit row.
    """
    with factory() as session:
        purged = purge_for_retention(
            session,
            retention_days=settings.assistant_conversation_retention_days,
            now=datetime.now(UTC),
        )
        session.commit()
        return purged


def process_once(
    *,
    session_factory: sessionmaker[Session] | None = None,
    publish: Publisher | None = None,
    settings: Settings | None = None,
    registry: ImportDefinitionRegistry | None = None,
) -> WorkerRun:
    """Process one queued import job and dispatch one outbox batch."""

    resolved = settings or get_settings()
    ensure_import_definitions_registered()
    factory = session_factory or get_session_factory(resolved)
    outbox_dispatched = OutboxDispatcher(
        factory,
        publish or log_publisher,
        batch_size=resolved.outbox_batch_size,
    ).dispatch_once()

    claim = _claim_import_job(
        factory,
        lease_minutes=resolved.worker_lease_minutes,
    )
    if claim is None:
        # Async load validation runs after legacy imports, before exports.
        validate_claim = _claim_job(
            factory,
            job_type=IMPORT_VALIDATE_JOB_TYPE,
            lease_minutes=resolved.worker_lease_minutes,
        )
        if validate_claim is not None:
            _process_import_validate_job(
                factory,
                validate_claim,
                registry=registry or DEFAULT_IMPORT_REGISTRY,
                settings=resolved,
            )
            return WorkerRun(jobs_processed=1, outbox_dispatched=outbox_dispatched)
        # Load-session expiry purges run next, before report exports.
        expire_claim = _claim_job(
            factory,
            job_type=IMPORT_EXPIRE_JOB_TYPE,
            lease_minutes=resolved.worker_lease_minutes,
        )
        if expire_claim is not None:
            _process_import_expire_job(
                factory,
                expire_claim,
                registry=registry or DEFAULT_IMPORT_REGISTRY,
            )
            return WorkerRun(jobs_processed=1, outbox_dispatched=outbox_dispatched)
        # Report exports run after imports and before attachment cleanup.
        export_claim = _claim_job(
            factory,
            job_type=REPORT_EXPORT_JOB_TYPE,
            lease_minutes=resolved.worker_lease_minutes,
        )
        if export_claim is not None:
            _process_report_export_job(factory, export_claim, settings=resolved)
            return WorkerRun(jobs_processed=1, outbox_dispatched=outbox_dispatched)
        # Statement runs run after report exports and before attachment cleanup.
        statement_claim = _claim_job(
            factory,
            job_type=STATEMENT_RUN_JOB_TYPE,
            lease_minutes=resolved.worker_lease_minutes,
        )
        if statement_claim is not None:
            _process_statement_run_job(factory, statement_claim, settings=resolved)
            return WorkerRun(jobs_processed=1, outbox_dispatched=outbox_dispatched)
        # Reminder suggestions run after statement runs, before cleanup.
        suggest_claim = _claim_job(
            factory,
            job_type=REMINDER_SUGGEST_JOB_TYPE,
            lease_minutes=resolved.worker_lease_minutes,
        )
        if suggest_claim is not None:
            _process_reminder_suggest_job(factory, suggest_claim)
            return WorkerRun(jobs_processed=1, outbox_dispatched=outbox_dispatched)
        # Email dispatch drains due outbox rows, then cleanup runs.
        email_processed = _process_due_email_dispatch_jobs(factory, resolved)
        if email_processed:
            return WorkerRun(jobs_processed=email_processed, outbox_dispatched=outbox_dispatched)
        cleanup_claim = _claim_job(
            factory,
            job_type=ATTACHMENT_CLEANUP_JOB_TYPE,
            lease_minutes=resolved.worker_lease_minutes,
        )
        if cleanup_claim is None:
            tick_claim = _claim_job(
                factory,
                job_type=RECURRING_JOURNALS_JOB_TYPE,
                lease_minutes=resolved.worker_lease_minutes,
            )
            if tick_claim is None:
                rate_claim = _claim_job(
                    factory,
                    job_type=EXCHANGE_RATES_FETCH_JOB_TYPE,
                    lease_minutes=resolved.worker_lease_minutes,
                )
                if rate_claim is None:
                    # Idle pass: sweep expired export blobs (bounded batch)
                    # and conversations past assistant retention (AST-08).
                    _sweep_expired_report_exports(factory, settings=resolved)
                    _sweep_assistant_conversations(factory, settings=resolved)
                    return WorkerRun(jobs_processed=0, outbox_dispatched=outbox_dispatched)
                _process_exchange_rate_fetch_job(factory, rate_claim)
                return WorkerRun(jobs_processed=1, outbox_dispatched=outbox_dispatched)
            _process_recurring_journals_job(factory, tick_claim)
            return WorkerRun(jobs_processed=1, outbox_dispatched=outbox_dispatched)
        _process_cleanup_job(factory, cleanup_claim, settings=resolved)
        return WorkerRun(jobs_processed=1, outbox_dispatched=outbox_dispatched)

    _process_import_job(factory, claim, registry=registry or DEFAULT_IMPORT_REGISTRY)
    return WorkerRun(jobs_processed=1, outbox_dispatched=outbox_dispatched)


def run_forever(settings: Settings | None = None, *, poll_seconds: float = 1.0) -> None:
    """Poll for queued work until interrupted."""

    resolved = settings or get_settings()
    configure_logging(resolved.log_level)
    logger.info("worker_starting environment=%s", resolved.environment)
    try:
        while True:
            try:
                result = process_once(settings=resolved)
            except Exception:
                logger.exception("worker_pass_failed")
                time.sleep(poll_seconds)
                continue
            if result.jobs_processed == 0 and result.outbox_dispatched == 0:
                time.sleep(poll_seconds)
    except KeyboardInterrupt:  # pragma: no cover - interactive stop
        logger.info("worker_stopping")


def main() -> None:
    """Entry point for ``python -m app.worker``."""

    run_forever()


if __name__ == "__main__":
    main()
