"""Attachment API routes (X-31, X-32, feature 27).

Uploads and supersedes are multipart and idempotent. Every route requires
the ``documents:attachment:*`` scope through ``require_permission`` and the
owning record type's view/edit scope inside the service. Files are served
only through the authenticated content endpoint; no URL or storage path is
ever returned.
"""

from __future__ import annotations

import hashlib
import uuid
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    Query,
    Request,
    UploadFile,
)
from fastapi.responses import JSONResponse, Response
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    Page,
    PageMeta,
    PaginationParams,
    PermissionScope,
    pagination,
    require_authenticated,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import ConflictError, ErrorResponse, UnprocessableError
from app.domains.platform.attachments.schemas import (
    AttachmentOut,
    AttachmentStatus,
    CleanupStatusOut,
)
from app.domains.platform.attachments.service import AttachmentService
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.idempotency import (
    IdempotencyConflict,
    IdempotencyInProgress,
    IdempotencyReplay,
    IdempotencyService,
)

router = APIRouter(tags=["attachments"])


def _service(request: Request, session: Session) -> AttachmentService:
    settings = request.app.state.settings
    return AttachmentService(
        session,
        AttachmentStorage(settings.attachment_root),
        max_bytes=settings.attachment_max_bytes,
        max_per_record=settings.attachment_max_per_record,
    )


def _hash_upload(file: UploadFile) -> tuple[str, int]:
    """Hash the spooled upload without loading it into memory."""

    stream = file.file
    stream.seek(0)
    digest = hashlib.sha256()
    total = 0
    while True:
        chunk = stream.read(64 * 1024)
        if not chunk:
            break
        total += len(chunk)
        digest.update(chunk)
    stream.seek(0)
    return digest.hexdigest(), total


def _reserve_idempotency(
    request: Request,
    session: Session,
    actor: ActorContext,
    fingerprint_material: bytes,
) -> IdempotencyContext:
    """Reserve an idempotency key for a multipart write.

    ``require_idempotency`` fingerprints the raw request body, but FastAPI
    parses the multipart form (consuming the stream) before dependencies
    run, so the raw body no longer exists. The parsed fields plus a hash of
    the uploaded file are the equivalent fingerprint material; the service
    semantics (reserve, replay, conflict) are unchanged.
    """

    key = request.headers.get("Idempotency-Key")
    if key is None or not key.strip():
        raise UnprocessableError("The Idempotency-Key header is required for this write.")
    service = IdempotencyService(session)
    try:
        reservation = service.reserve(
            key=key,
            method=request.method,
            path=request.url.path,
            query=request.url.query,
            body=fingerprint_material,
            actor_id=actor.user_id,
        )
    except IdempotencyReplay:
        raise
    except IdempotencyConflict as exc:
        raise ConflictError(str(exc)) from exc
    except IdempotencyInProgress as exc:
        raise ConflictError(str(exc)) from exc
    return IdempotencyContext(service=service, record=reservation.record)


def _page(rows: list[AttachmentOut], paging: PaginationParams, total: int) -> Page[AttachmentOut]:
    return Page[AttachmentOut](
        data=rows,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _parse_bound(value: str | None, *, field: str) -> tuple[datetime | None, bool]:
    """Parse an ISO date or datetime bound; a bare date is midnight UTC."""

    if value is None or not value.strip():
        return None, False
    text = value.strip()
    try:
        if len(text) == 10:
            parsed_date = date.fromisoformat(text)
            return datetime.combine(parsed_date, time.min, tzinfo=UTC), True
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise UnprocessableError(f"{field} must be an ISO date or datetime.") from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed, False


def _parse_range(
    from_raw: str | None, to_raw: str | None
) -> tuple[datetime | None, datetime | None, bool]:
    start, _ = _parse_bound(from_raw, field="from")
    end, date_only = _parse_bound(to_raw, field="to")
    exclusive = False
    if end is not None and date_only:
        # A bare ``to`` date covers the whole day.
        end = end + timedelta(days=1)
        exclusive = True
    if start is not None and end is not None and start > end:
        raise UnprocessableError("from must not be after to.")
    return start, end, exclusive


@router.post(
    "/attachments",
    response_model=AttachmentOut,
    status_code=201,
    summary="Upload an attachment",
    responses={
        200: {"model": AttachmentOut, "description": "Same file already linked to this record."},
        403: {"model": ErrorResponse, "description": "Missing attachment or record permission."},
        422: {"model": ErrorResponse, "description": "Unknown record type or file rejected."},
    },
)
def upload_attachment(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("documents:attachment:upload"))
    ],
    file: Annotated[UploadFile, File()],
    record_type: Annotated[str, Form()],
    record_id: Annotated[uuid.UUID, Form()],
) -> Response:
    """Store a file content-addressed and link it to the record."""

    content_sha256, content_size = _hash_upload(file)
    idempotency = _reserve_idempotency(
        request,
        session,
        actor,
        b"\x00".join(
            [
                b"attachments.upload",
                record_type.encode("utf-8"),
                str(record_id).encode("utf-8"),
                (file.filename or "").encode("utf-8"),
                (file.content_type or "").encode("utf-8"),
                content_sha256.encode("ascii"),
                str(content_size).encode("ascii"),
            ]
        ),
    )
    stream = file.file
    stream.seek(0)
    result = _service(request, session).upload(
        actor=actor,
        record_type=record_type,
        record_id=record_id,
        filename=file.filename,
        content_type=file.content_type,
        stream=stream,
        request_id=getattr(request.state, "request_id", None),
    )
    payload = AttachmentOut.model_validate(result.attachment).model_dump(mode="json")
    status_code = 201 if result.created else 200
    idempotency.complete(status_code=status_code, body=payload)
    session.commit()
    return JSONResponse(status_code=status_code, content=payload)


@router.get(
    "/attachments/cleanup/status",
    response_model=CleanupStatusOut,
    summary="Get attachment cleanup status",
)
def get_cleanup_status(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("documents:attachment:view"))
    ],
) -> CleanupStatusOut:
    """Report the most recent completed cleanup job, if any has run."""

    last_run_at, orphans_removed, missing_files = _service(request, session).cleanup_status()
    return CleanupStatusOut(
        last_run_at=last_run_at,
        orphans_removed=orphans_removed,
        missing_files=missing_files,
    )


@router.get(
    "/attachments",
    response_model=Page[AttachmentOut],
    summary="Search attachments",
)
def search_attachments(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("documents:attachment:view"))
    ],
    paging: Annotated[PaginationParams, Depends(pagination)],
    filename: Annotated[str | None, Query(max_length=255)] = None,
    record_type: Annotated[str | None, Query(max_length=40)] = None,
    uploader: Annotated[str | None, Query(max_length=100)] = None,
    from_raw: Annotated[str | None, Query(alias="from", max_length=64)] = None,
    to_raw: Annotated[str | None, Query(alias="to", max_length=64)] = None,
    status: Annotated[AttachmentStatus | None, Query()] = None,
) -> Page[AttachmentOut]:
    """Search metadata, filtered to record types the actor may view."""

    created_from, created_to, to_exclusive = _parse_range(from_raw, to_raw)
    rows, total = _service(request, session).search(
        actor,
        filename=filename,
        record_type=record_type,
        uploader=uploader,
        created_from=created_from,
        created_to=created_to,
        created_to_exclusive=to_exclusive,
        status=status,
        offset=paging.offset,
        limit=paging.limit,
        sort=paging.sort,
    )
    return _page([AttachmentOut.model_validate(row) for row in rows], paging, total)


@router.get(
    "/attachments/{attachment_id}",
    response_model=AttachmentOut,
    summary="Get one attachment",
    responses={404: {"model": ErrorResponse, "description": "Attachment not found."}},
)
def get_attachment(
    attachment_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("documents:attachment:view"))
    ],
) -> AttachmentOut:
    attachment = _service(request, session).get_for_view(actor, attachment_id)
    return AttachmentOut.model_validate(attachment)


@router.get(
    "/attachments/{attachment_id}/content",
    summary="Download attachment content",
    responses={
        404: {"model": ErrorResponse, "description": "Attachment or its content not found."},
        409: {"model": ErrorResponse, "description": "Stored content failed integrity checks."},
    },
)
def get_attachment_content(
    attachment_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("documents:attachment:view"))
    ],
) -> Response:
    """Stream verified bytes (size and SHA-256 checked before serving)."""

    attachment, data = _service(request, session).content(actor, attachment_id)
    safe_name = (
        attachment.original_filename.replace("\\", "_")
        .replace('"', "_")
        .replace("\r", "_")
        .replace("\n", "_")
    )
    return Response(
        content=data,
        media_type=attachment.mime_type,
        headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
    )


@router.post(
    "/attachments/{attachment_id}/supersede",
    response_model=AttachmentOut,
    status_code=201,
    summary="Supersede an attachment",
    responses={
        403: {"model": ErrorResponse, "description": "Missing attachment or record permission."},
        404: {"model": ErrorResponse, "description": "Attachment not found."},
        409: {"model": ErrorResponse, "description": "Attachment is not ACTIVE."},
        422: {"model": ErrorResponse, "description": "Reason or new file rejected."},
    },
)
def supersede_attachment(
    attachment_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("documents:attachment:upload"))
    ],
    file: Annotated[UploadFile, File()],
    reason: Annotated[str, Form(min_length=1)],
) -> Response:
    """Replace an attachment; the old row and file remain retrievable."""

    content_sha256, content_size = _hash_upload(file)
    idempotency = _reserve_idempotency(
        request,
        session,
        actor,
        b"\x00".join(
            [
                b"attachments.supersede",
                str(attachment_id).encode("utf-8"),
                reason.encode("utf-8"),
                (file.filename or "").encode("utf-8"),
                (file.content_type or "").encode("utf-8"),
                content_sha256.encode("ascii"),
                str(content_size).encode("ascii"),
            ]
        ),
    )
    stream = file.file
    stream.seek(0)
    result = _service(request, session).supersede(
        actor=actor,
        attachment_id=attachment_id,
        filename=file.filename,
        content_type=file.content_type,
        stream=stream,
        reason=reason,
        request_id=getattr(request.state, "request_id", None),
    )
    payload = AttachmentOut.model_validate(result.attachment).model_dump(mode="json")
    idempotency.complete(status_code=201, body=payload)
    session.commit()
    return JSONResponse(status_code=201, content=payload)


@router.get(
    "/records/{record_type}/{record_id}/attachments",
    response_model=Page[AttachmentOut],
    summary="List attachments for one record",
    responses={
        403: {"model": ErrorResponse, "description": "Missing record view permission."},
        422: {"model": ErrorResponse, "description": "Unknown record type."},
    },
)
def list_record_attachments(
    record_type: str,
    record_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("documents:attachment:view"))
    ],
    paging: Annotated[PaginationParams, Depends(pagination)],
) -> Page[AttachmentOut]:
    """Every attachment on the record, all statuses, paginated."""

    rows, total = _service(request, session).list_for_record(
        actor,
        record_type=record_type,
        record_id=record_id,
        offset=paging.offset,
        limit=paging.limit,
        sort=paging.sort,
    )
    return _page([AttachmentOut.model_validate(row) for row in rows], paging, total)
