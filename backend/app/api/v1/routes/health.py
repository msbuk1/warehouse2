"""Health and readiness endpoints."""

from __future__ import annotations

import logging
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.db import check_database, get_db
from app.core.errors import ErrorResponse, ServiceUnavailableError

logger = logging.getLogger(__name__)

router = APIRouter(tags=["system"])


class HealthResponse(BaseModel):
    """Liveness payload."""

    status: Literal["ok"] = "ok"
    service: str
    version: str
    environment: str


class ReadyResponse(BaseModel):
    """Readiness payload."""

    status: Literal["ok"] = "ok"
    database: Literal["ok"] = "ok"


@router.get("/health", response_model=HealthResponse, summary="Liveness probe")
def health(request: Request) -> HealthResponse:
    """Report that the process is running without touching the database."""

    settings: Settings = request.app.state.settings
    return HealthResponse(
        service=settings.app_name,
        version=settings.app_version,
        environment=settings.environment,
    )


@router.get(
    "/ready",
    response_model=ReadyResponse,
    summary="Readiness probe",
    responses={503: {"model": ErrorResponse, "description": "Database is unavailable."}},
)
def ready(session: Annotated[Session, Depends(get_db)]) -> ReadyResponse:
    """Report readiness, including a database round trip."""

    try:
        check_database(session)
    except SQLAlchemyError as exc:
        logger.warning("database_readiness_check_failed", exc_info=True)
        raise ServiceUnavailableError("Database is unavailable.") from exc
    return ReadyResponse()
