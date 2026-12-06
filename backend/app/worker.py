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

import logging
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings, get_settings
from app.core.db import get_session_factory
from app.core.logging import configure_logging
from app.domains.platform.audit import AuditService
from app.domains.platform.imports.batch_service import ImportBatchService
from app.domains.platform.imports.definition import (
    DEFAULT_IMPORT_REGISTRY,
    ImportDefinitionRegistry,
)
from app.domains.platform.imports.errors import ImportValidationError
from app.domains.platform.jobs import JobService
from app.domains.platform.models import ImportBatch, Job, OutboxMessage
from app.domains.platform.outbox import OutboxDispatcher, OutboxService, Publisher

logger = logging.getLogger(__name__)

IMPORT_JOB_TYPE = "import.batch"


@dataclass(frozen=True)
class WorkerRun:
    """What one ``process_once`` pass did."""

    jobs_processed: int
    outbox_dispatched: int


def log_publisher(message: OutboxMessage) -> None:
    """Default publisher: record the event without an external integration."""

    logger.info(
        "outbox_published id=%s event_type=%s aggregate=%s/%s",
        message.id,
        message.event_type,
        message.aggregate_type,
        message.aggregate_id,
    )


def _claim_import_job(
    factory: sessionmaker[Session],
    *,
    lease_minutes: int,
) -> uuid.UUID | None:
    """Claim one queued or stale running import job and return its id.

    A job is committed as ``RUNNING`` before it is processed, so a process that
    dies mid-flight would otherwise leave it ``RUNNING`` forever. A running job
    older than the lease is reclaimed and its progress is reset.
    """

    now = datetime.now(UTC)
    stale_before = now - timedelta(minutes=lease_minutes)
    with factory() as session, session.begin():
        job = session.execute(
            select(Job)
            .where(
                Job.job_type == IMPORT_JOB_TYPE,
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
        job.status = "RUNNING"
        job.progress = 1
        job.started_at = now
        job.finished_at = None
        job.error = None
        job.result = None
        return job.id


def _job_result(batch: ImportBatch, outcome_errors: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "import_batch_id": str(batch.id),
        "success": batch.status in {"COMMITTED", "VALIDATED"},
        "row_count": batch.row_count,
        "error_count": batch.error_count,
        "errors": outcome_errors,
        "dry_run": batch.dry_run,
    }


def _process_import_job(
    factory: sessionmaker[Session],
    identifier: uuid.UUID,
    *,
    registry: ImportDefinitionRegistry,
) -> None:
    """Process one claimed import job in its own transaction."""

    with factory() as session:
        job = session.get(Job, identifier)
        if job is None:  # pragma: no cover - the job was deleted mid-flight
            return
        batch = session.execute(
            select(ImportBatch).where(ImportBatch.job_id == identifier)
        ).scalar_one_or_none()
        if batch is None:  # pragma: no cover - defensive
            JobService(session).fail(job, "The queued import batch is missing.")
            session.commit()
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
            if outcome.success:
                JobService(session).succeed(job, result=_job_result(batch, errors))
            else:
                JobService(session).fail(
                    job,
                    f"Import failed with {outcome.error_count} error(s).",
                    result=_job_result(batch, errors),
                )
            session.commit()
        except Exception as exc:
            session.rollback()
            logger.exception("import_job_failed id=%s", identifier)
            _record_job_failure(factory, identifier, exc)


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
    identifier: uuid.UUID,
    exc: Exception,
) -> None:
    """Record a crashed import job, its error report, audit and event."""

    errors = _job_failure_errors(exc)
    with factory() as failure_session, failure_session.begin():
        failed_job = failure_session.get(Job, identifier)
        if failed_job is None:  # pragma: no cover - the job was deleted mid-flight
            return
        if failed_job.status == "SUCCEEDED":
            return
        failed_batch = failure_session.execute(
            select(ImportBatch).where(ImportBatch.job_id == identifier)
        ).scalar_one_or_none()
        if failed_batch is None:  # pragma: no cover - defensive
            JobService(failure_session).fail(failed_job, str(exc))
            return
        if failed_batch.status in {"COMMITTED", "VALIDATED"}:
            # The domain transaction committed but the job update was lost;
            # never rewrite a completed import as failed.
            JobService(failure_session).succeed(
                failed_job,
                result=_job_result(failed_batch, []),
            )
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


def process_once(
    *,
    session_factory: sessionmaker[Session] | None = None,
    publish: Publisher | None = None,
    settings: Settings | None = None,
    registry: ImportDefinitionRegistry | None = None,
) -> WorkerRun:
    """Process one queued import job and dispatch one outbox batch."""

    resolved = settings or get_settings()
    factory = session_factory or get_session_factory(resolved)
    outbox_dispatched = OutboxDispatcher(
        factory,
        publish or log_publisher,
        batch_size=resolved.outbox_batch_size,
    ).dispatch_once()

    job_id = _claim_import_job(
        factory,
        lease_minutes=resolved.worker_lease_minutes,
    )
    if job_id is None:
        return WorkerRun(jobs_processed=0, outbox_dispatched=outbox_dispatched)

    _process_import_job(factory, job_id, registry=registry or DEFAULT_IMPORT_REGISTRY)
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
