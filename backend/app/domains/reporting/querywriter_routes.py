"""Query report writer routes (feature 22, chunk 2; QRY-01...QRY-09).

Every endpoint declares its ``reports:query:*`` scope. Runs execute through
:class:`QueryWriterService`, which owns its commit (the run record and audit
row must persist on success, block, timeout and error alike). Saved-query
mutations are audited here in the route transaction. CSV export reuses the
feature-21 export job: this module creates the ``ReportExport`` +
job pair (202, idempotent); the worker re-runs the query through the
reporting role and fills the column snapshot (its columns are only known
once the query executes).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    PermissionScope,
    require_authenticated,
    require_idempotency,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import (
    NotFoundError,
    PermissionDeniedError,
    ServiceUnavailableError,
    UnprocessableError,
)
from app.domains.platform.audit import AuditService, json_safe
from app.domains.platform.jobs import JobService
from app.domains.reporting.exports import REPORT_EXPORT_JOB_TYPE
from app.domains.reporting.models import QueryRun, ReportExport, SavedQuery
from app.domains.reporting.querywriter import (
    CUSTOM_QUERY_REPORT_KEY,
    BuilderDefinition,
    QueryBlockedError,
    QueryExecutionError,
    QueryTimeoutError,
    QueryWriterService,
    compile_builder,
    introspect_views,
    validate_raw_sql,
    view_schema,
)

router = APIRouter(prefix="/reports/query", tags=["reports"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------


class QueryColumnOut(BaseModel):
    name: str
    category: str
    data_type: str
    is_key: bool = False


class QueryViewOut(BaseModel):
    name: str
    columns: list[QueryColumnOut]


class QueryLimitsOut(BaseModel):
    default_limit: int
    max_limit: int
    timeout_ms: int


class QuerySchemaOut(BaseModel):
    views: list[QueryViewOut]
    limits: QueryLimitsOut
    configured: bool


class QueryRunCreate(BaseModel):
    mode: Literal["BUILDER", "RAW"]
    sql: str | None = None
    params: dict[str, Any] = {}
    definition: dict[str, Any] | None = None
    saved_query_id: uuid.UUID | None = None
    limit: int | None = None


class QueryRunOut(BaseModel):
    run_id: uuid.UUID
    mode: str
    outcome: str
    columns: list[str]
    rows: list[dict[str, Any]]
    truncated: bool
    row_count: int
    duration_ms: int


class SavedQueryCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = None
    mode: Literal["BUILDER", "RAW"]
    definition: dict[str, Any] | None = None
    sql_text: str | None = None
    shared: bool = False


class SavedQueryUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    definition: dict[str, Any] | None = None
    sql_text: str | None = None
    shared: bool | None = None


class SavedQueryShare(BaseModel):
    shared: bool


class SavedQueryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    owner_user_id: uuid.UUID
    name: str
    description: str | None
    mode: str
    definition: dict[str, Any] | None
    sql_text: str | None
    shared: bool
    created_at: datetime
    updated_at: datetime


class QueryRunHistoryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    actor_user_id: uuid.UUID
    saved_query_id: uuid.UUID | None
    mode: str
    statement_text: str
    params: dict[str, Any]
    duration_ms: int
    row_count: int
    truncated: bool
    outcome: str
    error_code: str | None
    error_message: str | None
    created_at: datetime


class QueryExportCreate(BaseModel):
    mode: Literal["BUILDER", "RAW"]
    sql: str | None = None
    params: dict[str, Any] = {}
    definition: dict[str, Any] | None = None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _service(request: Request, session: Session) -> QueryWriterService:
    return QueryWriterService(session, request.app.state.settings)


def _blocked(exc: QueryBlockedError) -> Exception:
    if exc.code == "NOT_CONFIGURED":
        return ServiceUnavailableError(exc.message, details={"error_code": exc.code})
    return UnprocessableError(exc.message, details={"error_code": exc.code})


def _validate_payload(
    session: Session, mode: str, definition: dict[str, Any] | None, sql_text: str | None
) -> tuple[dict[str, Any] | None, str | None]:
    """Validate a save/export payload; return the normalised pair to store."""

    if mode == "RAW":
        if not sql_text:
            raise UnprocessableError("Raw queries need SQL text.")
        try:
            validation = validate_raw_sql(sql_text)
        except QueryBlockedError as exc:
            raise _blocked(exc) from exc
        return None, validation.statement
    if not definition:
        raise UnprocessableError("Builder queries need a definition.")
    parsed = BuilderDefinition.model_validate(definition)
    try:
        compile_builder(parsed, introspect_views(session), effective_limit=1)
    except QueryBlockedError as exc:
        raise _blocked(exc) from exc
    return parsed.model_dump(mode="json"), None


def _load_saved(session: Session, saved_id: uuid.UUID) -> SavedQuery:
    saved = session.get(SavedQuery, saved_id)
    if saved is None:
        raise NotFoundError("Saved query not found.")
    return saved


def _visible_saved(session: Session, actor: ActorContext, saved_id: uuid.UUID) -> SavedQuery:
    saved = _load_saved(session, saved_id)
    if saved.owner_user_id != actor.user_id and not (
        saved.shared or actor.has_permission("reports:query:manage")
    ):
        raise NotFoundError("Saved query not found.")
    return saved


def _audit_saved(
    session: Session,
    request: Request,
    actor: ActorContext,
    action: str,
    saved: SavedQuery,
    *,
    shared_before: bool | None = None,
) -> None:
    after: dict[str, Any] = {
        "name": saved.name,
        "mode": saved.mode,
        "shared": saved.shared,
        "owner_user_id": str(saved.owner_user_id),
    }
    if shared_before is not None:
        after["shared_before"] = shared_before
    AuditService(session).record(
        actor=actor.login,
        action=action,
        entity_type="saved_query",
        entity_id=str(saved.id),
        after=after,
        request_id=getattr(request.state, "request_id", None),
    )


# ---------------------------------------------------------------------------
# Schema, run, history
# ---------------------------------------------------------------------------


@router.get("/schema", response_model=QuerySchemaOut, summary="Approved view schema")
def get_query_schema(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:query:view"))],
) -> QuerySchemaOut:
    settings = request.app.state.settings
    raw = view_schema(introspect_views(session))
    return QuerySchemaOut(
        views=[
            QueryViewOut(name=name, columns=[QueryColumnOut(**c) for c in cols])
            for name, cols in raw.items()
        ],
        limits=QueryLimitsOut(
            default_limit=settings.query_default_limit,
            max_limit=settings.query_max_limit,
            timeout_ms=settings.query_timeout_ms,
        ),
        configured=_service(request, session).is_configured(),
    )


@router.post("/run", response_model=QueryRunOut, summary="Run a query")
def run_query(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:query:run"))],
    body: QueryRunCreate,
) -> QueryRunOut:
    service = _service(request, session)
    try:
        if body.mode == "RAW":
            if not body.sql:
                raise UnprocessableError("Raw queries need SQL text.")
            result = service.run_raw(
                actor_user_id=actor.user_id,
                actor_label=actor.login,
                sql=body.sql,
                params=body.params,
                saved_query_id=body.saved_query_id,
                limit=body.limit,
            )
        else:
            if not body.definition:
                raise UnprocessableError("Builder queries need a definition.")
            result = service.run_builder(
                actor_user_id=actor.user_id,
                actor_label=actor.login,
                definition=body.definition,
                saved_query_id=body.saved_query_id,
            )
    except QueryBlockedError as exc:
        raise _blocked(exc) from exc
    except QueryTimeoutError as exc:
        raise UnprocessableError(exc.message, details={"error_code": exc.code}) from exc
    except QueryExecutionError as exc:
        raise UnprocessableError(exc.message, details={"error_code": exc.code}) from exc
    return QueryRunOut(
        run_id=result.run.id,
        mode=result.run.mode,
        outcome=result.run.outcome,
        columns=result.columns,
        rows=[json_safe(row) for row in result.rows],
        truncated=result.truncated,
        row_count=result.run.row_count,
        duration_ms=result.run.duration_ms,
    )


@router.get("/runs", response_model=list[QueryRunHistoryOut], summary="Run history")
def list_query_runs(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:query:view"))],
    outcome: Annotated[str | None, Query()] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 50,
) -> list[QueryRun]:
    stmt = select(QueryRun)
    if not actor.has_permission("reports:query:manage"):
        stmt = stmt.where(QueryRun.actor_user_id == actor.user_id)
    if outcome:
        stmt = stmt.where(QueryRun.outcome == outcome)
    stmt = stmt.order_by(QueryRun.created_at.desc()).offset((page - 1) * page_size).limit(page_size)
    return list(session.execute(stmt).scalars().all())


@router.get("/runs/{run_id}", response_model=QueryRunHistoryOut, summary="Run detail")
def get_query_run(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:query:view"))],
    run_id: uuid.UUID,
) -> QueryRun:
    run = session.get(QueryRun, run_id)
    if run is None or (
        run.actor_user_id != actor.user_id and not actor.has_permission("reports:query:manage")
    ):
        raise NotFoundError("Query run not found.")
    return run


# ---------------------------------------------------------------------------
# Saved queries (QRY-06)
# ---------------------------------------------------------------------------


@router.get("/saved", response_model=list[SavedQueryOut], summary="List saved queries")
def list_saved_queries(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:query:view"))],
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 50,
) -> list[SavedQuery]:
    stmt = (
        select(SavedQuery)
        .where((SavedQuery.owner_user_id == actor.user_id) | SavedQuery.shared.is_(True))
        .order_by(SavedQuery.updated_at.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    return list(session.execute(stmt).scalars().unique().all())


@router.post("/saved", response_model=SavedQueryOut, status_code=201, summary="Save a query")
def create_saved_query(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:query:save"))],
    body: SavedQueryCreate,
) -> SavedQuery:
    if body.shared and not actor.has_permission("reports:query:manage"):
        raise PermissionDeniedError(
            "Sharing a saved query requires reports:query:manage.",
            details={"required_scope": "reports:query:manage"},
        )
    definition, sql_text = _validate_payload(session, body.mode, body.definition, body.sql_text)
    saved = SavedQuery(
        owner_user_id=actor.user_id,
        name=body.name,
        description=body.description,
        mode=body.mode,
        definition=definition,
        sql_text=sql_text,
        shared=body.shared,
    )
    session.add(saved)
    session.flush()
    _audit_saved(session, request, actor, "query.saved", saved)
    session.commit()
    session.refresh(saved)
    return saved


@router.get("/saved/{saved_id}", response_model=SavedQueryOut, summary="Saved query detail")
def get_saved_query(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:query:view"))],
    saved_id: uuid.UUID,
) -> SavedQuery:
    return _visible_saved(session, actor, saved_id)


@router.patch("/saved/{saved_id}", response_model=SavedQueryOut, summary="Update a saved query")
def update_saved_query(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:query:save"))],
    saved_id: uuid.UUID,
    body: SavedQueryUpdate,
) -> SavedQuery:
    saved = _load_saved(session, saved_id)
    if saved.owner_user_id != actor.user_id:
        raise NotFoundError("Saved query not found.")
    shared_before = saved.shared
    if (
        body.shared is True
        and not saved.shared
        and not actor.has_permission("reports:query:manage")
    ):
        raise PermissionDeniedError(
            "Sharing a saved query requires reports:query:manage.",
            details={"required_scope": "reports:query:manage"},
        )
    if saved.mode == "RAW" and body.sql_text is not None:
        _, saved.sql_text = _validate_payload(session, "RAW", None, body.sql_text)
    if saved.mode == "BUILDER" and body.definition is not None:
        saved.definition, _ = _validate_payload(session, "BUILDER", body.definition, None)
    if body.name is not None:
        saved.name = body.name
    if body.description is not None:
        saved.description = body.description
    if body.shared is not None:
        saved.shared = body.shared
    session.flush()
    _audit_saved(session, request, actor, "query.saved_updated", saved, shared_before=shared_before)
    session.commit()
    session.refresh(saved)
    return saved


@router.delete("/saved/{saved_id}", status_code=204, summary="Delete a saved query")
def delete_saved_query(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:query:save"))],
    saved_id: uuid.UUID,
) -> Response:
    saved = _load_saved(session, saved_id)
    if saved.owner_user_id != actor.user_id:
        raise NotFoundError("Saved query not found.")
    _audit_saved(session, request, actor, "query.saved_deleted", saved)
    session.delete(saved)
    session.commit()
    return Response(status_code=204)


@router.post("/saved/{saved_id}/share", response_model=SavedQueryOut, summary="Share a saved query")
def share_saved_query(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:query:manage"))],
    saved_id: uuid.UUID,
    body: SavedQueryShare,
) -> SavedQuery:
    saved = _load_saved(session, saved_id)
    shared_before = saved.shared
    saved.shared = body.shared
    session.flush()
    _audit_saved(
        session,
        request,
        actor,
        "query.shared" if body.shared else "query.unshared",
        saved,
        shared_before=shared_before,
    )
    session.commit()
    session.refresh(saved)
    return saved


# ---------------------------------------------------------------------------
# CSV export through the feature-21 job (QRY-07)
# ---------------------------------------------------------------------------


@router.post("/export", status_code=202, summary="Export a query result as CSV")
def create_query_export(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:query:run"))],
    body: QueryExportCreate,
) -> Response:
    """Queue a background export that re-runs the query at export time."""

    settings = request.app.state.settings
    service = _service(request, session)
    if not service.is_configured():
        raise ServiceUnavailableError(
            "The query writer is not configured.",
            details={"error_code": "NOT_CONFIGURED"},
        )
    definition, sql_text = _validate_payload(session, body.mode, body.definition, body.sql)
    export_params: dict[str, Any] = {"mode": body.mode}
    if body.mode == "RAW":
        export_params["sql"] = sql_text
        export_params["params"] = json_safe(body.params)
    else:
        export_params["definition"] = definition
    job = JobService(session).create(job_type=REPORT_EXPORT_JOB_TYPE, requested_by=actor.login)
    expires_at = datetime.now(UTC) + timedelta(days=settings.report_export_expiry_days)
    export = ReportExport(
        job_id=job.id,
        report_key=CUSTOM_QUERY_REPORT_KEY,
        params=export_params,
        columns=[],
        requested_by=actor.login,
        requested_by_user_id=actor.user_id,
        expires_at=expires_at,
    )
    session.add(export)
    session.flush()
    AuditService(session).record(
        actor=actor.login,
        action="report.export_created",
        entity_type="report_export",
        entity_id=str(export.id),
        after={
            "report_key": CUSTOM_QUERY_REPORT_KEY,
            "mode": body.mode,
            "job_id": str(job.id),
            "expires_at": expires_at,
        },
        request_id=getattr(request.state, "request_id", None),
    )
    payload = {
        "export_id": str(export.id),
        "job_id": str(job.id),
        "status": job.status,
        "report_key": CUSTOM_QUERY_REPORT_KEY,
        "expires_at": expires_at.isoformat(),
    }
    headers = {"Location": f"{settings.api_v1_prefix}/reports/exports/{export.id}"}
    idempotency.complete(status_code=202, body=payload, headers=headers)
    session.commit()
    return JSONResponse(status_code=202, content=payload, headers=headers)


__all__ = ["router"]
