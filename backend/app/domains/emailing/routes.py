"""Emailing API routes: SMTP settings and the document email outbox.

``email_settings_router`` (``/email-settings``) is the settings surface of
design section 2; ``email_outbox_router`` (``/email-outbox``) is the queue
surface of section 4. Every route declares its ``documents:emailing:*`` scope.
The queue and retry handlers never open a socket: queueing renders the PDF
and template, records the outbox row and creates the ``email.dispatch`` job;
the worker does the sending. ``POST /email-settings/test-connection`` is the
one SMTP use on a request path and returns a fixed error enum on failure.
"""

from __future__ import annotations

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    Page,
    PageMeta,
    PaginationParams,
    PermissionScope,
    etag_headers,
    pagination,
    request_id,
    require_authenticated,
    require_idempotency,
    require_permission,
)
from app.core.db import get_db
from app.core.field_crypto import FieldCipher
from app.domains.emailing.models import CompanyEmailSetting
from app.domains.emailing.schemas import (
    EmailOutboxCreateRequest,
    EmailOutboxOut,
    EmailSettingsOut,
    EmailSettingsUpdateRequest,
    EmailTestConnectionOut,
)
from app.domains.emailing.services import UNSET, EmailOutboxService, EmailSettingsService

email_settings_router = APIRouter(prefix="/email-settings", tags=["emailing"])
email_outbox_router = APIRouter(prefix="/email-outbox", tags=["emailing"])

_VIEW = "documents:emailing:view"
_MANAGE = "documents:emailing:manage"
_SEND = "documents:emailing:send"


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _settings_out(row: CompanyEmailSetting) -> EmailSettingsOut:
    """Response shape with ``password_set`` and never any password material."""

    return EmailSettingsOut(
        host=row.host,
        port=row.port,
        tls_mode=row.tls_mode,
        username=row.username,
        from_address=row.from_address,
        from_name=row.from_name,
        password_set=bool(row.password_encrypted),
        version=row.version,
    )


# ---------------------------------------------------------------------------
# SMTP settings (design section 2)
# ---------------------------------------------------------------------------


@email_settings_router.get("", response_model=EmailSettingsOut, summary="Get SMTP email settings")
def get_email_settings(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> EmailSettingsOut:
    """The singleton settings row; never returns the stored password."""

    row = EmailSettingsService(session).get_settings()
    return _settings_out(row)


@email_settings_router.patch(
    "",
    response_model=EmailSettingsOut,
    summary="Update SMTP email settings",
    responses={
        409: {"description": "The Idempotency-Key was reused with a different request."},
        422: {"description": "Invalid settings value or TLS-mode/port pairing."},
    },
)
def update_email_settings(
    payload: EmailSettingsUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
) -> EmailSettingsOut:
    """Partial update: absent leaves a field, explicit null clears a nullable one."""

    settings = request.app.state.settings
    service = EmailSettingsService(session, cipher=FieldCipher.from_settings(settings))
    row = service.update_settings(
        actor=actor.login,
        host=payload.host if "host" in payload.model_fields_set else UNSET,
        port=payload.port if "port" in payload.model_fields_set else UNSET,
        tls_mode=payload.tls_mode if "tls_mode" in payload.model_fields_set else UNSET,
        username=payload.username if "username" in payload.model_fields_set else UNSET,
        password=payload.password if "password" in payload.model_fields_set else UNSET,
        from_address=(
            payload.from_address if "from_address" in payload.model_fields_set else UNSET
        ),
        from_name=payload.from_name if "from_name" in payload.model_fields_set else UNSET,
        request_id=request_id(request),
    )
    result = _settings_out(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@email_settings_router.post(
    "/test-connection",
    response_model=EmailTestConnectionOut,
    summary="Test the SMTP connection",
    responses={
        422: {"description": "The connection failed; error is a fixed code, never server text."}
    },
)
def test_email_connection(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
) -> Response:
    """Perform one bounded SMTP handshake through the transport seam."""

    settings = request.app.state.settings
    result = EmailSettingsService(
        session, cipher=FieldCipher.from_settings(settings)
    ).test_connection()
    if result.ok:
        return JSONResponse(
            status_code=200,
            content={"ok": True, "tls_mode": result.tls_mode},
        )
    return JSONResponse(status_code=422, content={"ok": False, "error": result.error})


# ---------------------------------------------------------------------------
# Email outbox (design section 4)
# ---------------------------------------------------------------------------


@email_outbox_router.post(
    "",
    response_model=EmailOutboxOut,
    status_code=201,
    summary="Queue a document email",
    responses={
        404: {"description": "Document not found."},
        409: {"description": "The document is already queued for email."},
        422: {"description": "Unsupported document type or no recipient email."},
    },
)
def enqueue_email(
    payload: EmailOutboxCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_SEND))],
) -> EmailOutboxOut:
    """Render the PDF now, snapshot the message and queue the send (never inline)."""

    settings = request.app.state.settings
    outbox, _job = EmailOutboxService(session, settings=settings).enqueue(
        actor.login,
        document_type=payload.document_type,
        document_id=payload.document_id,
        to=payload.to,
        request_id=request_id(request),
    )
    result = EmailOutboxOut.model_validate(outbox)
    headers = {"Location": f"{settings.api_v1_prefix}/email-outbox/{outbox.id}"}
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@email_outbox_router.get("", response_model=Page[EmailOutboxOut], summary="List email outbox")
def list_email_outbox(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    paging: Annotated[PaginationParams, Depends(pagination)],
    status: Annotated[Literal["QUEUED", "SENT", "FAILED"] | None, Query()] = None,
    document_type: Annotated[str | None, Query(max_length=30)] = None,
) -> Page[EmailOutboxOut]:
    """Outbox rows newest-first, filtered by status and document type."""

    rows, total = EmailOutboxService(session).list(
        status=status,
        document_type=document_type,
        offset=paging.offset,
        limit=paging.limit,
    )
    return _page([EmailOutboxOut.model_validate(row) for row in rows], paging, total)


@email_outbox_router.get(
    "/{outbox_id}",
    response_model=EmailOutboxOut,
    summary="Email outbox row detail",
    responses={404: {"description": "Email outbox row not found."}},
)
def get_email_outbox_row(
    outbox_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> EmailOutboxOut:
    """One outbox row; the attachment bytes are never returned."""

    row = EmailOutboxService(session).get(outbox_id)
    return EmailOutboxOut.model_validate(row)


@email_outbox_router.post(
    "/{outbox_id}/retry",
    response_model=EmailOutboxOut,
    summary="Retry a failed document email",
    responses={
        404: {"description": "Email outbox row not found."},
        409: {"description": "The email was sent or is already queued."},
    },
)
def retry_email(
    outbox_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_SEND))],
) -> EmailOutboxOut:
    """Move FAILED to QUEUED, reset attempts to 0 and requeue the linked job."""

    settings = request.app.state.settings
    row = EmailOutboxService(session, settings=settings).retry(
        actor.login,
        outbox_id,
        request_id=request_id(request),
    )
    result = EmailOutboxOut.model_validate(row)
    headers = {"Location": f"{settings.api_v1_prefix}/email-outbox/{row.id}"}
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result
