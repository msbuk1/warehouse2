"""Job status endpoints for ``202 + Location: /api/v1/jobs/{id}``."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from app.api.deps import PermissionScope, current_actor, request_id, require_permission
from app.core.db import get_db
from app.core.errors import ErrorResponse, NotFoundError
from app.domains.platform.jobs import JobService
from app.domains.platform.models import Job

router = APIRouter(tags=["jobs"])

JobStatus = Literal["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"]


class JobResponse(BaseModel):
    """Public job record."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    job_type: str
    status: JobStatus
    progress: int
    result: dict[str, Any] | None = None
    error: str | None = None
    requested_by: str | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


@router.get(
    "/jobs/{job_id}",
    response_model=JobResponse,
    summary="Get a long-running job",
    responses={404: {"model": ErrorResponse, "description": "Job not found."}},
)
def get_job(
    job_id: Annotated[uuid.UUID, Path()],
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[str, Depends(current_actor)],
    _request_id: Annotated[str | None, Depends(request_id)],
    _permission: Annotated[PermissionScope, Depends(require_permission("jobs:view"))],
) -> Job:
    """Return progress and the result of an asynchronous job."""

    job = JobService(session).get(job_id)
    if job is None:
        raise NotFoundError("Job not found.")
    return job
