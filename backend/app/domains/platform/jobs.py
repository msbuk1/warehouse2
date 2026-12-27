"""Long-running job records (202 + /api/v1/jobs/{id})."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.platform.audit import json_safe
from app.domains.platform.models import Job


class JobError(RuntimeError):
    """A job cannot move to the requested state."""


class JobService:
    """Create and update job progress in the caller's transaction."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def create(self, *, job_type: str, requested_by: str | None = None) -> Job:
        if not job_type.strip():
            raise JobError("job_type is required.")
        job = Job(job_type=job_type.strip(), requested_by=requested_by)
        self._session.add(job)
        self._session.flush()
        return job

    def get(self, job_id: uuid.UUID) -> Job | None:
        return self._session.execute(select(Job).where(Job.id == job_id)).scalar_one_or_none()

    def start(self, job: Job) -> None:
        if job.status != "QUEUED":
            raise JobError("Only a queued job can start.")
        job.status = "RUNNING"
        job.started_at = datetime.now(UTC)
        self._session.flush()

    def update_progress(self, job: Job, progress: int) -> None:
        if progress < 0 or progress > 100:
            raise JobError("progress must be between 0 and 100.")
        if job.status not in {"QUEUED", "RUNNING"}:
            raise JobError("Only a queued or running job has progress.")
        job.progress = progress
        self._session.flush()

    def succeed(self, job: Job, result: dict[str, Any] | None = None) -> None:
        job.status = "SUCCEEDED"
        job.progress = 100
        job.result = json_safe(result) if result is not None else None
        job.finished_at = datetime.now(UTC)
        self._session.flush()

    def requeue(self, job: Job) -> None:
        """Return a running or failed job to ``QUEUED`` for another attempt.

        The one backward transition: the worker uses it after a transient
        delivery failure (the row waits for its backoff before the job is
        claimed again) and a manual retry uses it on an exhausted job. The
        claim token is cleared so a stale worker holding the old token can no
        longer finalise the job.
        """

        if job.status not in {"RUNNING", "FAILED"}:
            raise JobError("Only a running or failed job can be requeued.")
        job.status = "QUEUED"
        job.progress = 0
        job.error = None
        job.result = None
        job.claim_token = None
        job.started_at = None
        job.finished_at = None
        self._session.flush()

    def fail(
        self,
        job: Job,
        error: str,
        *,
        result: dict[str, Any] | None = None,
    ) -> None:
        job.status = "FAILED"
        job.error = error
        job.result = json_safe(result) if result is not None else None
        job.finished_at = datetime.now(UTC)
        self._session.flush()
