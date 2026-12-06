"""CSV import batch endpoints (X-29, X-30)."""

from __future__ import annotations

import csv
import io
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import (
    IdempotencyContext,
    Page,
    PageMeta,
    PaginationParams,
    PermissionScope,
    current_actor,
    pagination,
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
    UnprocessableError,
)
from app.domains.platform.imports.batch_service import (
    ImportBatchInProgress,
    ImportBatchService,
    ImportOutcome,
    get_import_registry,
)
from app.domains.platform.imports.definition import (
    ImportDefinitionError,
    ImportDefinitionRegistry,
    ImportMode,
)
from app.domains.platform.imports.errors import ImportRowError
from app.domains.platform.jobs import JobService
from app.domains.platform.models import ImportBatch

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
    mode: Literal["CREATE", "UPDATE"]
    file_name: str
    checksum: str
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


def _batch_response(batch: ImportBatch) -> ImportBatchResponse:
    return ImportBatchResponse.model_validate(batch)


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


@router.get(
    "/imports/definitions",
    response_model=list[ImportDefinitionResponse],
    summary="List registered import definitions",
)
def list_import_definitions(
    registry: Annotated[ImportDefinitionRegistry, Depends(get_import_registry)],
    _actor: Annotated[str, Depends(current_actor)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:view"))],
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
        )
        for definition in registry.order()
    ]


@router.get(
    "/imports",
    response_model=Page[ImportBatchResponse],
    summary="List import batches",
)
def list_import_batches(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _actor: Annotated[str, Depends(current_actor)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:view"))],
    status: Annotated[ImportBatchStatus | None, Query()] = None,
    job_id: Annotated[uuid.UUID | None, Query()] = None,
) -> Page[ImportBatchResponse]:
    """List import batches newest first with pagination metadata."""

    filters = _parse_filters(paging.filter)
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
        data=[_batch_response(batch) for batch in batches],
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
    actor: Annotated[str, Depends(current_actor)],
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
    _actor: Annotated[str, Depends(current_actor)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:view"))],
) -> ImportBatch:
    batch = session.get(ImportBatch, import_id)
    if batch is None:
        raise NotFoundError("Import batch not found.")
    return batch


@router.get(
    "/imports/{import_id}/errors.csv",
    summary="Download import errors as CSV",
    response_class=Response,
    responses={404: {"model": ErrorResponse, "description": "Batch not found."}},
)
def get_import_errors_csv(
    import_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[str, Depends(current_actor)],
    _permission: Annotated[PermissionScope, Depends(require_permission("imports:view"))],
) -> Response:
    """Return row/field errors exactly as stored in the batch."""

    batch = session.get(ImportBatch, import_id)
    if batch is None:
        raise NotFoundError("Import batch not found.")

    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    writer.writerow(["row", "column", "message", "value"])
    for error in batch.errors:
        writer.writerow(
            [
                error.get("row", ""),
                error.get("column", ""),
                error.get("message", ""),
                error.get("value", ""),
            ]
        )
    return Response(
        content=buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="import-{batch.id}-errors.csv"'},
    )
