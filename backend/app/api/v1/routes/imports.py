"""CSV import batch and data-load session endpoints (X-29, X-30, DL-01..DL-06)."""

from __future__ import annotations

import csv
import io
import uuid
from collections.abc import AsyncIterator
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Path, Query, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func, inspect, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import (
    IdempotencyContext,
    Page,
    PageMeta,
    PaginationParams,
    PermissionScope,
    pagination,
    require_authenticated,
    require_idempotency,
    require_permission,
)
from app.api.v1.routes.jobs import JobResponse
from app.core.db import get_db
from app.core.errors import (
    ConflictError,
    ErrorBody,
    ErrorResponse,
    NotFoundError,
    PermissionDeniedError,
    UnprocessableError,
)
from app.domains.identity.context import ActorContext
from app.domains.platform.imports.batch_service import (
    ImportBatchInProgress,
    ImportBatchService,
    ImportOutcome,
    get_import_registry,
)
from app.domains.platform.imports.definition import (
    ImportDefinition,
    ImportDefinitionError,
    ImportDefinitionRegistry,
    ImportMode,
)
from app.domains.platform.imports.errors import ImportRowError
from app.domains.platform.imports.load_models import ImportDocumentResult, ImportRowResult
from app.domains.platform.imports.loads.issues import iter_issue_csv, spreadsheet_safe
from app.domains.platform.imports.loads.reversal import (
    BatchNotReversibleError,
    reverse_batch,
)
from app.domains.platform.imports.loads.session_service import (
    LoadLimitExceeded,
    LoadSessionNotFound,
    LoadSessionService,
)
from app.domains.platform.jobs import JobService
from app.domains.platform.models import ImportBatch, Job

router = APIRouter(tags=["imports"])

ImportBatchStatus = Literal["QUEUED", "VALIDATING", "VALIDATED", "COMMITTED", "FAILED"]
_IMPORT_STATUSES = frozenset({"QUEUED", "VALIDATING", "VALIDATED", "COMMITTED", "FAILED"})

_IMPORT_SORT_COLUMNS = {
    "created_at": ImportBatch.created_at,
    "status": ImportBatch.status,
    "definition": ImportBatch.definition_key,
    "file_name": ImportBatch.file_name,
    "row_count": ImportBatch.row_count,
}
_IMPORT_FILTER_FIELDS = frozenset({"definition", "status"})


class ImportBatchResponse(BaseModel):
    """A stored import batch."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    definition_key: str
    mode: Literal["CREATE", "UPDATE", "UPSERT"]
    file_name: str
    checksum: str
    load_spec_checksum: str | None = None
    definition_version: str | None = None
    load_spec: dict[str, Any] | None = None
    approved_plan: dict[str, Any] | None = None
    approved_plan_checksum: str | None = None
    status: ImportBatchStatus
    dry_run: bool
    row_count: int
    valid_row_count: int
    error_count: int
    errors: list[dict[str, Any]]
    summary: dict[str, Any]
    actor: str
    started_at: datetime
    finished_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class ImportRowErrorResponse(BaseModel):
    """One row/field error in a batch report."""

    row: int
    column: str
    message: str
    value: str | None = None


class ImportOutcomeResponse(BaseModel):
    """Dry-run or validation outcome with no stored batch for a dry run."""

    batch: ImportBatchResponse | None = None
    success: bool
    row_count: int
    error_count: int
    errors: list[ImportRowErrorResponse]
    dry_run: bool = False
    replay: bool = False


class ImportColumnResponse(BaseModel):
    name: str
    required: bool
    description: str


class ImportDefinitionResponse(BaseModel):
    key: str
    label: str
    columns: list[ImportColumnResponse]
    dependencies: list[str]
    version: str = "1"
    natural_key_columns: list[str] = []
    kind: str = "MASTER"
    document_group_column: str | None = None


class ImportRowResultResponse(BaseModel):
    """One persisted per-row outcome of a transactional batch (DL-07)."""

    id: uuid.UUID
    batch_id: uuid.UUID
    document_result_id: uuid.UUID | None = None
    document_group_key: str | None = None
    source_row: int
    outcome: str
    issues: list[dict[str, Any]] = []


class ImportDocumentResultResponse(BaseModel):
    """One persisted per-document outcome with its row results (DL-07)."""

    id: uuid.UUID
    batch_id: uuid.UUID
    definition_key: str
    document_group_key: str
    document_type: str | None = None
    document_id: uuid.UUID | None = None
    document_number: str | None = None
    outcome: str
    issues: list[dict[str, Any]] = []
    reversal_outcome: dict[str, Any] | None = None
    rows: list[ImportRowResultResponse] = []


class LoadSessionFileResponse(BaseModel):
    """One file child of a load session, including its job progress."""

    id: uuid.UUID
    session_id: uuid.UUID
    definition_key: str
    mode: str
    position: int
    file_name: str
    source_checksum: str
    load_spec_checksum: str | None = None
    load_spec: dict[str, Any] | None = None
    mapping_profile_id: uuid.UUID | None = None
    mapping: dict[str, Any] = {}
    recipes: list[Any] = []
    resolved_aliases: dict[str, Any] = {}
    column_profile: dict[str, Any] = {}
    cleanliness: dict[str, Any] = {}
    issues: list[dict[str, Any]] = []
    execution_plan: dict[str, Any] | None = None
    plan_checksum: str | None = None
    revision: int = 1
    status: str
    import_batch_id: uuid.UUID | None = None
    job_id: uuid.UUID | None = None
    job_status: str | None = None
    job_progress: int | None = None
    valid_row_count: int = 0
    error_count: int = 0
    warning_count: int = 0
    skip_count: int = 0
    last_touched_at: datetime | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class LoadSessionResponse(BaseModel):
    """An owner-scoped load session with its files."""

    id: uuid.UUID
    owner: str
    status: str
    created_at: datetime | None = None
    updated_at: datetime | None = None
    files: list[LoadSessionFileResponse] = []


class MappingRequest(BaseModel):
    """Pin mapping/recipes/options/aliases on a session file."""

    mapping: dict[str, Any] | None = None
    recipes: list[Any] | None = None
    options: dict[str, Any] | None = None
    resolved_aliases: dict[str, Any] | None = None
    profile_id: uuid.UUID | None = None


class ProfileResponse(BaseModel):
    """Pre-mapping column profile for one file (no cleanliness score)."""

    file_id: uuid.UUID
    column_profile: dict[str, Any]


class MappingProfileRequest(BaseModel):
    definition_key: str
    source_system: str
    name: str
    mapping: dict[str, Any] = {}
    recipes: list[Any] = []


class MappingProfileUpdateRequest(BaseModel):
    source_system: str | None = None
    name: str | None = None
    mapping: dict[str, Any] | None = None
    recipes: list[Any] | None = None


class MappingProfileResponse(BaseModel):
    id: uuid.UUID
    definition_key: str
    source_system: str
    name: str
    mapping: dict[str, Any] = {}
    recipes: list[Any] = []
    created_by: str | None = None
    updated_by: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class AliasRequest(BaseModel):
    domain: str
    alias: str
    canonical: str


class AliasResponse(BaseModel):
    id: uuid.UUID | None = None
    domain: str
    alias: str
    canonical: str
    source: str = "company"


class CommitResponse(BaseModel):
    """Per-file commit outcomes for a load session."""

    session: LoadSessionResponse | None = None
    batches: list[ImportBatchResponse] = []
    failed_file_id: uuid.UUID | None = None
    blocked_file_ids: list[uuid.UUID] = []
    issues: list[dict[str, Any]] = []


class ReversalResponse(BaseModel):
    """Outcome of a requested batch reversal.

    Master reversals report ``reversed_rows``; transactional reversals
    (DL-07) additionally report per-document ``documents`` entries
    (``group_key``, ``outcome``, document identity and reversal detail)
    plus ``reversed_documents`` / ``refused_documents`` counts.
    """

    reversed: bool
    reason: str | None = None
    batch_id: uuid.UUID
    reversed_rows: int = 0
    reversed_at: str | None = None
    documents: list[dict[str, Any]] = []
    reversed_documents: int = 0
    refused_documents: int = 0


def _definition_visible(definition: ImportDefinition, actor_ctx: ActorContext) -> bool:
    """Whether the actor may see this definition's batches (DL-01).

    Definitions that declare no view permission are legacy journal/cutover
    style definitions: ``imports:run`` alone is sufficient for them.
    """

    return definition.view_permission is None or actor_ctx.has_permission(
        definition.view_permission
    )


def _batch_visible(
    batch: ImportBatch, registry: ImportDefinitionRegistry, actor_ctx: ActorContext
) -> bool:
    definition = registry.get(batch.definition_key)
    if definition is None:
        return True
    return _definition_visible(definition, actor_ctx)


def _visible_batch_conditions(
    registry: ImportDefinitionRegistry, actor_ctx: ActorContext
) -> list[Any]:
    registered = {d.key: d for d in registry.all()}
    allowed = sorted(k for k, d in registered.items() if _definition_visible(d, actor_ctx))
    if len(allowed) == len(registered):
        return []
    conditions: list[Any] = []
    if allowed:
        conditions.append(
            or_(
                ImportBatch.definition_key.in_(allowed),
                ImportBatch.definition_key.notin_(sorted(registered)),
            )
        )
    else:
        conditions.append(ImportBatch.definition_key.notin_(sorted(registered)))
    return conditions


def _require_batch_view(
    batch: ImportBatch, registry: ImportDefinitionRegistry, actor_ctx: ActorContext
) -> ImportDefinition | None:
    definition = registry.get(batch.definition_key)
    if definition is not None and not _definition_visible(definition, actor_ctx):
        raise PermissionDeniedError(
            "You do not have permission to view this import batch.",
            details={"required_scope": definition.view_permission},
        )
    return definition


def _redact_summary_before_values(
    summary: dict[str, Any], definition: ImportDefinition | None, actor_ctx: ActorContext
) -> dict[str, Any]:
    """Hide before-values without the entity action permission (DL-01)."""

    if definition is None or definition.edit_permission is None:
        return summary
    if actor_ctx.has_permission(definition.edit_permission):
        return summary
    redacted = dict(summary)
    for key in ("change_notes", "issues"):
        entries = redacted.get(key)
        if isinstance(entries, list):
            cleaned: list[Any] = []
            for entry in entries:
                if isinstance(entry, dict):
                    cleaned.append({k: v for k, v in entry.items() if k != "before"})
                else:
                    cleaned.append(entry)
            redacted[key] = cleaned
    return redacted


def _batch_response(
    batch: ImportBatch,
    registry: ImportDefinitionRegistry | None = None,
    actor_ctx: ActorContext | None = None,
) -> ImportBatchResponse:
    response = ImportBatchResponse.model_validate(batch)
    if registry is not None and actor_ctx is not None:
        definition = registry.get(batch.definition_key)
        summary = _redact_summary_before_values(dict(response.summary or {}), definition, actor_ctx)
        if summary != response.summary:
            data = response.model_dump()
            data["summary"] = summary
            response = ImportBatchResponse.model_validate(data)
    return response


def _row_errors(errors: list[ImportRowError]) -> list[ImportRowErrorResponse]:
    return [ImportRowErrorResponse(**error.as_dict()) for error in errors]


def _outcome_response(outcome: ImportOutcome) -> ImportOutcomeResponse:
    return ImportOutcomeResponse(
        batch=_batch_response(outcome.batch) if outcome.batch is not None else None,
        success=outcome.success,
        row_count=outcome.row_count,
        error_count=outcome.error_count,
        errors=_row_errors(outcome.errors),
        dry_run=outcome.dry_run,
        replay=outcome.replay,
    )


def _parse_sort(value: str | None) -> list[Any]:
    """Turn an allowlisted ``sort`` value into ORDER BY expressions."""

    if value is None or not value.strip():
        return [ImportBatch.created_at.desc(), ImportBatch.id]
    ordering: list[Any] = []
    for raw in value.split(","):
        token = raw.strip()
        if not token:
            raise UnprocessableError("sort contains an empty field.")
        descending = token.startswith("-")
        name = token[1:] if descending else token
        column = _IMPORT_SORT_COLUMNS.get(name)
        if column is None:
            allowed = ", ".join(sorted(_IMPORT_SORT_COLUMNS))
            raise UnprocessableError(f"sort must use one of: {allowed}.")
        ordering.append(column.desc() if descending else column.asc())
    ordering.append(ImportBatch.id)
    return ordering


def _parse_filters(value: str | None) -> list[Any]:
    """Parse ``field:value`` pairs from the allowlisted ``filter`` parameter."""

    if value is None or not value.strip():
        return []
    filters: list[Any] = []
    for raw in value.split(","):
        token = raw.strip()
        if not token:
            raise UnprocessableError("filter contains an empty term.")
        separator = ":" if ":" in token else "="
        if separator not in token:
            raise UnprocessableError("filter terms must use field:value.")
        field, raw_value = (part.strip() for part in token.split(separator, 1))
        if field not in _IMPORT_FILTER_FIELDS:
            allowed = ", ".join(sorted(_IMPORT_FILTER_FIELDS))
            raise UnprocessableError(f"filter fields must be one of: {allowed}.")
        if not raw_value:
            raise UnprocessableError(f"filter {field!r} needs a value.")
        if field == "status":
            if raw_value not in _IMPORT_STATUSES:
                raise UnprocessableError(f"Unknown import batch status {raw_value!r}.")
            filters.append(ImportBatch.status == raw_value)
        else:
            filters.append(ImportBatch.definition_key == raw_value)
    return filters


def _load_service(
    session: Session,
    request: Request,
    registry: ImportDefinitionRegistry,
    actor_ctx: ActorContext,
) -> LoadSessionService:
    return LoadSessionService(
        session,
        registry=registry,
        actor=actor_ctx.login,
        actor_context=actor_ctx,
        request_id=getattr(request.state, "request_id", None),
        settings=request.app.state.settings,
    )


def _finish_json(
    idempotency: IdempotencyContext,
    session: Session,
    *,
    status_code: int,
    payload: dict[str, Any],
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    idempotency.complete(status_code=status_code, body=payload, headers=headers)
    session.commit()
    return JSONResponse(status_code=status_code, content=payload, headers=headers)


def _file_response(load_file: Any, jobs: dict[uuid.UUID, Job]) -> LoadSessionFileResponse:
    job = jobs.get(load_file.job_id) if load_file.job_id is not None else None
    return LoadSessionFileResponse(
        id=load_file.id,
        session_id=load_file.session_id,
        definition_key=load_file.definition_key,
        mode=load_file.mode,
        position=load_file.position,
        file_name=load_file.file_name,
        source_checksum=load_file.source_checksum,
        load_spec_checksum=load_file.load_spec_checksum,
        load_spec=load_file.load_spec,
        mapping_profile_id=getattr(load_file, "mapping_profile_id", None),
        mapping=dict(load_file.mapping or {}),
        recipes=list(load_file.recipes or []),
        resolved_aliases=dict(load_file.resolved_aliases or {}),
        column_profile=dict(load_file.column_profile or {}),
        cleanliness=dict(load_file.cleanliness or {}),
        issues=list(load_file.issues or []),
        execution_plan=load_file.execution_plan,
        plan_checksum=load_file.plan_checksum,
        revision=load_file.revision,
        status=load_file.status,
        import_batch_id=load_file.import_batch_id,
        job_id=load_file.job_id,
        job_status=job.status if job is not None else None,
        job_progress=job.progress if job is not None else None,
        valid_row_count=load_file.valid_row_count or 0,
        error_count=load_file.error_count or 0,
        warning_count=load_file.warning_count or 0,
        skip_count=load_file.skip_count or 0,
        last_touched_at=getattr(load_file, "last_touched_at", None),
        created_at=getattr(load_file, "created_at", None),
        updated_at=getattr(load_file, "updated_at", None),
    )


def _session_response(
    session_db: Session, load_session: Any, files: list[Any]
) -> LoadSessionResponse:
    job_ids = [f.job_id for f in files if f.job_id is not None]
    jobs: dict[uuid.UUID, Job] = {}
    if job_ids:
        jobs = {
            job.id: job
            for job in session_db.execute(select(Job).where(Job.id.in_(job_ids))).scalars().all()
        }
    return LoadSessionResponse(
        id=load_session.id,
        owner=str(load_session.owner),
        status=load_session.status,
        created_at=getattr(load_session, "created_at", None),
        updated_at=getattr(load_session, "updated_at", None),
        files=[_file_response(load_file, jobs) for load_file in files],
    )


def _require_session_file_view(
    files: list[Any], registry: ImportDefinitionRegistry, actor_ctx: ActorContext
) -> None:
    for load_file in files:
        definition = registry.get(str(load_file.definition_key))
        if definition is not None and not _definition_visible(definition, actor_ctx):
            raise PermissionDeniedError(
                "You do not have permission to perform this action.",
                details={"required_scope": definition.view_permission},
            )


def _guard_load_errors(exc: Exception) -> Exception:
    if isinstance(exc, LoadSessionNotFound):
        return NotFoundError(str(exc))
    if isinstance(exc, LoadLimitExceeded):
        return UnprocessableError(str(exc))
    if isinstance(exc, ImportDefinitionError):
        return UnprocessableError(str(exc))
    return exc


async def _body_chunks(request: Request) -> AsyncIterator[bytes]:
    """Yield request-body chunks for streamed upload accounting.

    ``require_idempotency`` already buffered the body for its fingerprint
    and stored it on ``request.state.idempotency_body``; replay that cache
    when present, otherwise stream the live body.
    """

    cached = getattr(request.state, "idempotency_body", None)
    if cached:
        yield bytes(cached)
        return
    async for chunk in request.stream():
        yield chunk


@router.get(
    "/imports/definitions",
    response_model=list[ImportDefinitionResponse],
    summary="List registered import definitions",
)
def list_import_definitions(
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> list[ImportDefinitionResponse]:
    """Return the definitions later features register with the shared engine."""

    return [
        ImportDefinitionResponse(
            key=definition.key,
            label=definition.label,
            columns=[
                ImportColumnResponse(
                    name=column.name,
                    required=column.required,
                    description=column.description,
                )
                for column in definition.columns
            ],
            dependencies=list(definition.dependencies),
            version=definition.version,
            natural_key_columns=list(definition.effective_key_columns),
            kind=definition.kind,
            document_group_column=definition.document_group_column,
        )
        for definition in registry.order()
        if _definition_visible(definition, actor_ctx)
    ]


@router.get(
    "/imports/definitions/{key}/template.csv",
    summary="Download an import definition template CSV",
    responses={404: {"model": ErrorResponse, "description": "Definition not found."}},
)
def get_import_template(
    key: Annotated[str, Path(min_length=1, max_length=100)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    """Template generated from the definition: header plus its sample row."""

    definition = registry.get(key)
    if definition is None:
        raise NotFoundError("Import definition not found.")
    if not _definition_visible(definition, actor_ctx):
        raise PermissionDeniedError(
            "You do not have permission to perform this action.",
            details={"required_scope": definition.view_permission},
        )
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(list(definition.column_names))
    if definition.sample_row:
        writer.writerow(
            [
                spreadsheet_safe(str(definition.sample_row.get(name, "")))
                for name in definition.column_names
            ]
        )
    safe_key = "".join(ch for ch in definition.key if ch.isalnum() or ch in "_-")
    return Response(
        content=buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="import-template-{safe_key}.csv"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get(
    "/imports",
    response_model=Page[ImportBatchResponse],
    summary="List import batches",
)
def list_import_batches(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
    status: Annotated[ImportBatchStatus | None, Query()] = None,
    job_id: Annotated[uuid.UUID | None, Query()] = None,
) -> Page[ImportBatchResponse]:
    """List import batches newest first, filtered by entity view (DL-01)."""

    filters = _parse_filters(paging.filter)
    filters.extend(_visible_batch_conditions(registry, actor_ctx))
    if status is not None:
        filters.append(ImportBatch.status == status)
    if job_id is not None:
        filters.append(ImportBatch.job_id == job_id)
    total = session.execute(
        select(func.count()).select_from(ImportBatch).where(*filters)
    ).scalar_one()
    batches = (
        session.execute(
            select(ImportBatch)
            .where(*filters)
            .order_by(*_parse_sort(paging.sort))
            .offset(paging.offset)
            .limit(paging.limit)
        )
        .scalars()
        .all()
    )
    return Page[ImportBatchResponse](
        data=[_batch_response(batch, registry, actor_ctx) for batch in batches],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.post(
    "/imports",
    response_model=ImportOutcomeResponse,
    status_code=201,
    summary="Validate and import a CSV file",
    responses={
        200: {
            "model": ImportOutcomeResponse,
            "description": "Dry-run outcome; no batch or domain rows are stored.",
        },
        201: {
            "model": ImportOutcomeResponse,
            "description": "Batch committed, or replayed by checksum.",
        },
        202: {
            "model": JobResponse,
            "description": "File is over the synchronous row limit and was queued as a job.",
            "headers": {
                "Location": {
                    "description": "The job resource to poll.",
                    "schema": {"type": "string"},
                }
            },
        },
        409: {"model": ErrorResponse, "description": "Key or checksum conflict."},
        422: {
            "model": ErrorResponse,
            "description": "Whole-file or request validation failed.",
        },
    },
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"text/csv": {"schema": {"type": "string", "format": "binary"}}},
        }
    },
)
async def create_import_batch(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
    definition: Annotated[str, Query(min_length=1, max_length=100)],
    mode: Annotated[ImportMode, Query()] = ImportMode.CREATE,
    file_name: Annotated[str, Query(min_length=1, max_length=255)] = "upload.csv",
    dry_run: Annotated[bool, Query()] = False,
) -> Response:
    """Validate the whole file and commit a valid batch atomically.

    The raw request body is the CSV file (``Content-Type: text/csv``). A dry
    run reports the same validation outcome and executes entity commands in a
    savepoint, but commits no domain rows. A file over the synchronous row
    limit is stored as a queued batch and processed by the worker; the response
    is ``202`` with a ``Location`` header pointing at its job.
    """

    actor = actor_ctx.login
    resolved_definition = registry.get(definition)
    if resolved_definition is not None:
        if not _definition_visible(resolved_definition, actor_ctx):
            raise PermissionDeniedError(
                "You do not have permission to perform this action.",
                details={"required_scope": resolved_definition.view_permission},
            )
        action_permission = (
            resolved_definition.create_permission
            if mode is ImportMode.CREATE
            else resolved_definition.edit_permission
        )
        if action_permission and not actor_ctx.has_permission(action_permission):
            raise PermissionDeniedError(
                "You do not have permission to perform this action.",
                details={"required_scope": action_permission},
            )

    settings = request.app.state.settings
    content = await request.body()
    service = ImportBatchService(
        session,
        registry=registry,
        actor=actor,
        request_id=getattr(request.state, "request_id", None),
        max_rows=settings.import_sync_row_limit,
    )
    try:
        replay = service.find_replay(
            definition_key=definition,
            mode=mode,
            content=content,
            dry_run=dry_run,
        )
        if replay is not None:
            return _finish_outcome(
                replay,
                idempotency=idempotency,
                session=session,
                location_prefix=settings.api_v1_prefix,
                request_id=getattr(request.state, "request_id", None),
            )

        if service.is_over_sync_limit(content):
            job = JobService(session).create(
                job_type="import.batch",
                requested_by=actor,
            )
            service.enqueue(
                definition_key=definition,
                mode=mode,
                file_name=file_name,
                content=content,
                job_id=job.id,
                dry_run=dry_run,
            )
            payload = JobResponse.model_validate(job).model_dump(mode="json")
            headers = {"Location": f"{settings.api_v1_prefix}/jobs/{job.id}"}
            idempotency.complete(status_code=202, body=payload, headers=headers)
            session.commit()
            return JSONResponse(
                status_code=202,
                content=payload,
                headers=headers,
            )

        outcome = service.execute(
            definition_key=definition,
            mode=mode,
            file_name=file_name,
            content=content,
            dry_run=dry_run,
        )
    except ImportDefinitionError as exc:
        raise UnprocessableError(str(exc)) from exc
    except ImportBatchInProgress as exc:
        raise ConflictError(str(exc)) from exc

    return _finish_outcome(
        outcome,
        idempotency=idempotency,
        session=session,
        location_prefix=settings.api_v1_prefix,
        request_id=getattr(request.state, "request_id", None),
    )


def _finish_outcome(
    outcome: ImportOutcome,
    *,
    idempotency: IdempotencyContext,
    session: Session,
    location_prefix: str = "/api/v1",
    request_id: str | None = None,
) -> Response:
    """Store the idempotent result and build the synchronous response."""

    payload = _outcome_response(outcome).model_dump(mode="json")
    if outcome.dry_run:
        idempotency.complete(status_code=200, body=payload)
        session.commit()
        return JSONResponse(status_code=200, content=payload)

    if outcome.batch is None:  # pragma: no cover - defensive
        raise UnprocessableError("The import produced no batch.")
    if outcome.success:
        headers = {"Location": f"{location_prefix}/imports/{outcome.batch.id}"}
        idempotency.complete(status_code=201, body=payload, headers=headers)
        session.commit()
        return JSONResponse(
            status_code=201,
            content=payload,
            headers=headers,
        )

    error_payload = ErrorResponse(
        error=ErrorBody(
            code="import_validation_failed",
            message="The import file failed whole-file validation.",
            details={
                "import_batch_id": str(outcome.batch.id),
                **payload,
            },
            request_id=request_id,
        )
    ).model_dump(mode="json")
    idempotency.complete(status_code=422, body=error_payload)
    session.commit()
    return JSONResponse(status_code=422, content=error_payload)


@router.get(
    "/imports/{import_id}",
    response_model=ImportBatchResponse,
    summary="Get an import batch",
    responses={404: {"model": ErrorResponse, "description": "Batch not found."}},
)
def get_import_batch(
    import_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> ImportBatchResponse:
    batch = session.get(ImportBatch, import_id)
    if batch is None:
        raise NotFoundError("Import batch not found.")
    _require_batch_view(batch, registry, actor_ctx)
    return _batch_response(batch, registry, actor_ctx)


@router.get(
    "/imports/{import_id}/documents",
    response_model=list[ImportDocumentResultResponse],
    summary="Get persisted per-document results of a transactional batch",
    responses={404: {"model": ErrorResponse, "description": "Batch not found."}},
)
def get_import_documents(
    import_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> list[ImportDocumentResultResponse]:
    """Return document results with their row results (DL-07).

    Full list (no pagination): document counts per batch are load-sized,
    and the load centre renders them in one per-document table.
    """

    batch = session.get(ImportBatch, import_id)
    if batch is None:
        raise NotFoundError("Import batch not found.")
    _require_batch_view(batch, registry, actor_ctx)
    bind = session.get_bind()
    if bind is None or not inspect(bind).has_table("import_document_result"):
        return []
    doc_results = list(
        session.execute(
            select(ImportDocumentResult)
            .where(ImportDocumentResult.batch_id == batch.id)
            .order_by(ImportDocumentResult.document_group_key, ImportDocumentResult.id)
        )
        .scalars()
        .all()
    )
    row_results = list(
        session.execute(
            select(ImportRowResult)
            .where(ImportRowResult.batch_id == batch.id)
            .order_by(ImportRowResult.source_row)
        )
        .scalars()
        .all()
    )
    rows_by_document: dict[Any, list[ImportRowResultResponse]] = {}
    for row_result in row_results:
        rows_by_document.setdefault(row_result.document_result_id, []).append(
            ImportRowResultResponse(
                id=row_result.id,
                batch_id=row_result.batch_id,
                document_result_id=row_result.document_result_id,
                document_group_key=row_result.document_group_key,
                source_row=row_result.source_row,
                outcome=row_result.outcome,
                issues=list(row_result.issues or []),
            )
        )
    documents: list[ImportDocumentResultResponse] = []
    for doc_result in doc_results:
        documents.append(
            ImportDocumentResultResponse(
                id=doc_result.id,
                batch_id=doc_result.batch_id,
                definition_key=doc_result.definition_key,
                document_group_key=doc_result.document_group_key,
                document_type=doc_result.document_type,
                document_id=doc_result.document_id,
                document_number=doc_result.document_number,
                outcome=doc_result.outcome,
                issues=list(doc_result.issues or []),
                reversal_outcome=doc_result.reversal_outcome,
                rows=rows_by_document.get(doc_result.id, []),
            )
        )
    documents.sort(key=lambda doc: min((row.source_row for row in doc.rows), default=0))
    return documents


@router.get(
    "/imports/{import_id}/errors.csv",
    summary="Download import errors as CSV",
    response_class=Response,
    responses={404: {"model": ErrorResponse, "description": "Batch not found."}},
)
def get_import_errors_csv(
    import_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    """Return row/field errors exactly as stored in the batch."""

    batch = session.get(ImportBatch, import_id)
    if batch is None:
        raise NotFoundError("Import batch not found.")
    _require_batch_view(batch, registry, actor_ctx)

    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(["row", "column", "message", "value"])
    for error in batch.errors:
        writer.writerow(
            [
                error.get("row", ""),
                spreadsheet_safe(str(error.get("column", ""))),
                spreadsheet_safe(str(error.get("message", ""))),
                spreadsheet_safe(str(error.get("value", ""))),
            ]
        )
    return Response(
        content=buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="import-{batch.id}-errors.csv"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get(
    "/imports/{import_id}/issues.csv",
    summary="Download committed import issues as CSV",
    responses={404: {"model": ErrorResponse, "description": "Batch not found."}},
)
def get_import_issues_csv(
    import_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    """Stream committed issues spreadsheet-safely from batch evidence (DL-02)."""

    batch = session.get(ImportBatch, import_id)
    if batch is None:
        raise NotFoundError("Import batch not found.")
    _require_batch_view(batch, registry, actor_ctx)

    committed_issues = (batch.summary or {}).get("issues")
    if isinstance(committed_issues, list) and committed_issues:
        issues: list[dict[str, Any]] = [
            dict(entry) if isinstance(entry, dict) else {"message": str(entry)}
            for entry in committed_issues
        ]
    else:
        issues = [
            {
                "kind": "INVALID_VALUE",
                "severity": "error",
                "stage": "validation",
                "source_row": error.get("row"),
                "field": error.get("column", ""),
                "before": error.get("value"),
                "after": None,
                "message": error.get("message", ""),
                "target_entity": batch.definition_key,
            }
            for error in batch.errors
        ]
    definition = registry.get(batch.definition_key)
    if (
        definition is not None
        and definition.edit_permission
        and not actor_ctx.has_permission(definition.edit_permission)
    ):
        issues = [{k: v for k, v in issue.items() if k != "before"} for issue in issues]
    return StreamingResponse(
        iter_issue_csv(issues),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="import-{batch.id}-issues.csv"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post(
    "/imports/{import_id}/reverse",
    response_model=ReversalResponse,
    summary="Reverse an eligible update-only import batch",
    responses={
        404: {"model": ErrorResponse, "description": "Batch not found."},
        409: {
            "model": ErrorResponse,
            "description": "Batch is not reversible, or records changed since the load.",
        },
    },
)
def reverse_import_batch(
    import_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    batch = session.get(ImportBatch, import_id)
    if batch is None:
        raise NotFoundError("Import batch not found.")
    _require_batch_view(batch, registry, actor_ctx)
    try:
        result = reverse_batch(
            session,
            batch,
            registry=registry,
            actor=actor_ctx.login,
            actor_context=actor_ctx,
            request_id=getattr(request.state, "request_id", None),
        )
    except BatchNotReversibleError:
        raise
    except ImportDefinitionError as exc:
        raise UnprocessableError(str(exc)) from exc
    payload = ReversalResponse(
        reversed=bool(result.get("reversed")),
        reason=result.get("reason"),
        batch_id=batch.id,
        reversed_rows=int(result.get("reversed_rows") or 0),
        reversed_at=result.get("reversed_at"),
        documents=list(result.get("documents") or []),
        reversed_documents=int(result.get("reversed_documents") or 0),
        refused_documents=int(result.get("refused_documents") or 0),
    ).model_dump(mode="json")
    return _finish_json(idempotency, session, status_code=200, payload=payload)


@router.post(
    "/imports/sessions",
    response_model=LoadSessionResponse,
    status_code=201,
    summary="Create an owner-scoped load session",
)
def create_load_session(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    service = _load_service(session, request, registry, actor_ctx)
    try:
        load_session = service.create_session()
    except Exception as exc:
        mapped = _guard_load_errors(exc)
        if mapped is not exc:
            raise mapped from exc
        raise
    payload = _session_response(session, load_session, []).model_dump(mode="json")
    return _finish_json(idempotency, session, status_code=201, payload=payload)


@router.get(
    "/imports/sessions",
    response_model=list[LoadSessionResponse],
    summary="List my load sessions",
)
def list_load_sessions(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> list[LoadSessionResponse]:
    service = _load_service(session, request, registry, actor_ctx)
    sessions = service.list_sessions()
    return [
        _session_response(session, load_session, service.list_files(load_session.id))
        for load_session in sessions
    ]


@router.get(
    "/imports/sessions/{session_id}",
    response_model=LoadSessionResponse,
    summary="Get a load session with file and job status",
    responses={404: {"model": ErrorResponse, "description": "Load session not found."}},
)
def get_load_session(
    session_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> LoadSessionResponse:
    service = _load_service(session, request, registry, actor_ctx)
    try:
        load_session = service.get_session(session_id)
        files = service.list_files(session_id)
    except LoadSessionNotFound as exc:
        raise NotFoundError(str(exc)) from exc
    _require_session_file_view(files, registry, actor_ctx)
    return _session_response(session, load_session, files)


@router.post(
    "/imports/sessions/{session_id}/files",
    response_model=LoadSessionFileResponse,
    status_code=201,
    summary="Add a streamed CSV file to a load session",
    responses={404: {"model": ErrorResponse, "description": "Load session not found."}},
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"text/csv": {"schema": {"type": "string", "format": "binary"}}},
        }
    },
)
async def add_load_session_file(
    session_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
    definition: Annotated[str, Query(min_length=1, max_length=100)],
    mode: Annotated[ImportMode, Query()] = ImportMode.CREATE,
    file_name: Annotated[str, Query(min_length=1, max_length=255)] = "upload.csv",
    all_or_nothing: Annotated[bool, Query()] = False,
) -> Response:
    service = _load_service(session, request, registry, actor_ctx)
    chunks = [chunk async for chunk in _body_chunks(request)]
    try:
        load_file = service.add_file(
            session_id,
            definition_key=definition,
            mode=mode,
            file_name=file_name,
            chunks=chunks,
            all_or_nothing=all_or_nothing,
        )
    except Exception as exc:
        mapped = _guard_load_errors(exc)
        if mapped is not exc:
            raise mapped from exc
        raise
    payload = _file_response(load_file, {}).model_dump(mode="json")
    return _finish_json(idempotency, session, status_code=201, payload=payload)


@router.delete(
    "/imports/sessions/{session_id}/files/{file_id}",
    response_model=LoadSessionFileResponse,
    summary="Discard one uncommitted load session file",
    responses={404: {"model": ErrorResponse, "description": "Load session file not found."}},
)
def discard_load_session_file(
    session_id: uuid.UUID,
    file_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    service = _load_service(session, request, registry, actor_ctx)
    try:
        load_file = service.discard_file(session_id, file_id)
    except LoadSessionNotFound as exc:
        raise NotFoundError(str(exc)) from exc
    payload = _file_response(load_file, {}).model_dump(mode="json")
    return _finish_json(idempotency, session, status_code=200, payload=payload)


@router.post(
    "/imports/sessions/{session_id}/files/{file_id}/profile",
    response_model=ProfileResponse,
    summary="Profile a load session file before mapping",
    responses={404: {"model": ErrorResponse, "description": "Load session file not found."}},
)
def profile_load_session_file(
    session_id: uuid.UUID,
    file_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    service = _load_service(session, request, registry, actor_ctx)
    try:
        profile = service.profile_file(session_id, file_id)
    except Exception as exc:
        mapped = _guard_load_errors(exc)
        if mapped is not exc:
            raise mapped from exc
        raise
    payload = ProfileResponse(file_id=file_id, column_profile=profile).model_dump(mode="json")
    return _finish_json(idempotency, session, status_code=200, payload=payload)


@router.put(
    "/imports/sessions/{session_id}/files/{file_id}/mapping",
    response_model=LoadSessionFileResponse,
    summary="Pin mapping, recipes and aliases on a load session file",
    responses={404: {"model": ErrorResponse, "description": "Load session file not found."}},
)
def pin_load_session_mapping(
    session_id: uuid.UUID,
    file_id: uuid.UUID,
    payload: MappingRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    service = _load_service(session, request, registry, actor_ctx)
    try:
        load_file = service.set_mapping(
            session_id,
            file_id,
            mapping=payload.mapping,
            recipes=payload.recipes,
            options=payload.options,
            resolved_aliases=payload.resolved_aliases,
            profile_id=payload.profile_id,
        )
    except Exception as exc:
        mapped = _guard_load_errors(exc)
        if mapped is not exc:
            raise mapped from exc
        raise
    response_payload = _file_response(load_file, {}).model_dump(mode="json")
    return _finish_json(idempotency, session, status_code=200, payload=response_payload)


@router.post(
    "/imports/sessions/{session_id}/files/{file_id}/validate",
    summary="Validate a load session file",
    responses={
        200: {"model": LoadSessionFileResponse, "description": "Synchronous validation result."},
        202: {"model": JobResponse, "description": "Large file queued for async validation."},
        404: {"model": ErrorResponse, "description": "Load session file not found."},
    },
)
def validate_load_session_file(
    session_id: uuid.UUID,
    file_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    service = _load_service(session, request, registry, actor_ctx)
    settings = request.app.state.settings
    try:
        load_file = service.get_file(session_id, file_id)
        definition = registry.require(load_file.definition_key)
        if definition.view_permission and not actor_ctx.has_permission(definition.view_permission):
            raise PermissionDeniedError(
                "You do not have permission to perform this action.",
                details={"required_scope": definition.view_permission},
            )
        if service.needs_async_validation(load_file):
            job = JobService(session).create(
                job_type="import.validate",
                requested_by=actor_ctx.login,
            )
            load_file.job_id = job.id
            load_file.status = "VALIDATING"
            session.flush()
            job_payload = JobResponse.model_validate(job).model_dump(mode="json")
            headers = {"Location": f"{settings.api_v1_prefix}/jobs/{job.id}"}
            return _finish_json(
                idempotency,
                session,
                status_code=202,
                payload=job_payload,
                headers=headers,
            )
        validated = service.validate_file(session_id, file_id)
    except Exception as exc:
        mapped = _guard_load_errors(exc)
        if mapped is not exc:
            raise mapped from exc
        raise
    payload = _file_response(validated, {}).model_dump(mode="json")
    return _finish_json(idempotency, session, status_code=200, payload=payload)


@router.post(
    "/imports/sessions/{session_id}/commit",
    response_model=CommitResponse,
    summary="Commit a load session in dependency order",
    responses={
        404: {"model": ErrorResponse, "description": "Load session not found."},
        422: {"model": ErrorResponse, "description": "A file failed; later files are blocked."},
    },
)
def commit_load_session(
    session_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    service = _load_service(session, request, registry, actor_ctx)
    try:
        result = service.commit_session(session_id)
        files = service.list_files(session_id)
    except Exception as exc:
        mapped = _guard_load_errors(exc)
        if mapped is not exc:
            raise mapped from exc
        raise
    payload = CommitResponse(
        session=_session_response(session, result.session, files),
        batches=[_batch_response(batch, registry, actor_ctx) for batch in result.batches],
        failed_file_id=result.failed_file_id,
        blocked_file_ids=result.blocked_file_ids,
        issues=result.issues,
    ).model_dump(mode="json")
    if result.failed_file_id is not None and not result.batches:
        error_payload = ErrorResponse(
            error=ErrorBody(
                code="import_commit_failed",
                message="The load session commit failed.",
                details={
                    "failed_file_id": str(result.failed_file_id),
                    "blocked_file_ids": [str(i) for i in result.blocked_file_ids],
                    "issues": result.issues,
                },
                request_id=getattr(request.state, "request_id", None),
            )
        ).model_dump(mode="json")
        return _finish_json(idempotency, session, status_code=422, payload=error_payload)
    return _finish_json(idempotency, session, status_code=200, payload=payload)


@router.post(
    "/imports/sessions/{session_id}/discard",
    response_model=LoadSessionResponse,
    summary="Discard uncommitted files of a load session",
    responses={404: {"model": ErrorResponse, "description": "Load session not found."}},
)
def discard_load_session(
    session_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    service = _load_service(session, request, registry, actor_ctx)
    try:
        load_session = service.discard_session(session_id)
        files = service.list_files(session_id)
    except LoadSessionNotFound as exc:
        raise NotFoundError(str(exc)) from exc
    payload = _session_response(session, load_session, files).model_dump(mode="json")
    return _finish_json(idempotency, session, status_code=200, payload=payload)


def _profile_response(profile: Any) -> MappingProfileResponse:
    return MappingProfileResponse(
        id=profile.id,
        definition_key=profile.definition_key,
        source_system=profile.source_system,
        name=profile.name,
        mapping=dict(profile.mapping or {}),
        recipes=list(profile.recipes or []),
        created_by=getattr(profile, "created_by", None),
        updated_by=getattr(profile, "updated_by", None),
        created_at=getattr(profile, "created_at", None),
        updated_at=getattr(profile, "updated_at", None),
    )


@router.get(
    "/imports/mapping-profiles",
    response_model=list[MappingProfileResponse],
    summary="List shared mapping profiles",
)
def list_mapping_profiles(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
    definition_key: Annotated[str | None, Query()] = None,
) -> list[MappingProfileResponse]:
    service = _load_service(session, request, registry, actor_ctx)
    return [_profile_response(p) for p in service.list_mapping_profiles(definition_key)]


@router.post(
    "/imports/mapping-profiles",
    response_model=MappingProfileResponse,
    status_code=201,
    summary="Create a shared mapping profile",
)
def create_mapping_profile(
    payload: MappingProfileRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    if registry.get(payload.definition_key) is None:
        raise UnprocessableError(f"Unknown import definition {payload.definition_key!r}.")
    service = _load_service(session, request, registry, actor_ctx)
    try:
        profile = service.create_mapping_profile(
            definition_key=payload.definition_key,
            source_system=payload.source_system,
            name=payload.name,
            mapping=payload.mapping,
            recipes=payload.recipes,
        )
    except IntegrityError as exc:  # pragma: no cover - unique violation guard
        raise ConflictError("A mapping profile with this name already exists.") from exc
    response_payload = _profile_response(profile).model_dump(mode="json")
    return _finish_json(idempotency, session, status_code=201, payload=response_payload)


@router.put(
    "/imports/mapping-profiles/{profile_id}",
    response_model=MappingProfileResponse,
    summary="Edit a shared mapping profile",
    responses={404: {"model": ErrorResponse, "description": "Mapping profile not found."}},
)
def update_mapping_profile(
    profile_id: uuid.UUID,
    payload: MappingProfileUpdateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    service = _load_service(session, request, registry, actor_ctx)
    try:
        profile = service.update_mapping_profile(
            profile_id,
            mapping=payload.mapping,
            recipes=payload.recipes,
            name=payload.name,
            source_system=payload.source_system,
        )
    except LoadSessionNotFound as exc:
        raise NotFoundError(str(exc)) from exc
    response_payload = _profile_response(profile).model_dump(mode="json")
    return _finish_json(idempotency, session, status_code=200, payload=response_payload)


@router.get(
    "/imports/aliases",
    response_model=list[AliasResponse],
    summary="List code aliases (built-in starter set plus company rows)",
)
def list_aliases(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
    domain: Annotated[str | None, Query()] = None,
) -> list[AliasResponse]:
    service = _load_service(session, request, registry, actor_ctx)
    return [AliasResponse(**entry) for entry in service.list_aliases(domain)]


@router.post(
    "/imports/aliases",
    response_model=AliasResponse,
    status_code=201,
    summary="Create or update a company code alias",
)
def upsert_alias(
    payload: AliasRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    actor_ctx: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:run"))],
) -> Response:
    service = _load_service(session, request, registry, actor_ctx)
    row = service.upsert_alias(
        domain=payload.domain,
        alias=payload.alias,
        canonical=payload.canonical,
    )
    response_payload = AliasResponse(
        id=row.id,
        domain=row.domain,
        alias=row.alias,
        canonical=row.canonical,
        source="company",
    ).model_dump(mode="json")
    return _finish_json(idempotency, session, status_code=201, payload=response_payload)
