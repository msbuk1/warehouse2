"""Credit-control routes (feature 25, chunks 1-2).

Preview (chunk 1) keeps its existing URL
``/api/v1/creditcontrol/statements/preview`` and writes nothing. Chunk 2
adds statement runs (create/retry/detail), the stored-statement list and
detail reads, and the audited PDF download. The router prefix is
``/creditcontrol`` with full paths below. Scopes: preview/reads/download
``sales:statements:view``; run creation and retry
``sales:statements:run``. Services never commit; these handlers commit
(including the download audit BEFORE the response is returned).
"""

from __future__ import annotations

import hashlib
import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request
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
    require_idempotency,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import ConflictError, NotFoundError
from app.domains.finance.creditcontrol.models import Statement
from app.domains.finance.creditcontrol.runs import StatementRunService
from app.domains.finance.creditcontrol.schemas import (
    StatementAgeingOut,
    StatementCountsOut,
    StatementDetailOut,
    StatementLineOut,
    StatementOut,
    StatementPreviewOut,
    StatementRunCreate,
    StatementRunOut,
)
from app.domains.finance.creditcontrol.statements import build
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.audit import AuditService
from app.domains.platform.jobs import JobService

router = APIRouter(prefix="/creditcontrol", tags=["credit-control"])

_VIEW = "sales:statements:view"
_RUN = "sales:statements:run"


def _ageing_out(statement: Statement) -> StatementAgeingOut:
    """Parse the stored ageing snapshot (string amounts plus ``as_at``)."""
    snapshot: dict[str, Any] = statement.ageing_snapshot or {}

    def _amount(key: str) -> Decimal:
        return Decimal(str(snapshot.get(key, "0")))

    raw_as_at = snapshot.get("as_at")
    as_at = (
        date.fromisoformat(str(raw_as_at))
        if isinstance(raw_as_at, str) and raw_as_at
        else statement.period_to
    )
    return StatementAgeingOut(
        current=_amount("current"),
        days_1_30=_amount("days_1_30"),
        days_31_60=_amount("days_31_60"),
        days_61_90=_amount("days_61_90"),
        days_91_120=_amount("days_91_120"),
        over_120=_amount("over_120"),
        total=_amount("total"),
        as_at=as_at,
    )


def _statement_out(statement: Statement) -> StatementOut:
    return StatementOut(
        id=statement.id,
        statement_run_id=statement.statement_run_id,
        customer_id=statement.customer_id,
        version=statement.version,
        period_from=statement.period_from,
        period_to=statement.period_to,
        opening_balance=statement.opening_balance,
        closing_balance=statement.closing_balance,
        ageing=_ageing_out(statement),
        customer_name=statement.customer_name,
        customer_address_line1=statement.customer_address_line1,
        customer_address_line2=statement.customer_address_line2,
        customer_city=statement.customer_city,
        customer_county=statement.customer_county,
        customer_postcode=statement.customer_postcode,
        customer_country_code=statement.customer_country_code,
        sha256=statement.sha256,
        byte_size=statement.byte_size,
        status=statement.status,
        error_text=statement.error_text,
    )


def _load_statement(session: Session, statement_id: uuid.UUID) -> Statement:
    statement = session.get(Statement, statement_id)
    if statement is None:
        raise NotFoundError("Statement not found.")
    return statement


@router.get(
    "/statements/preview",
    response_model=StatementPreviewOut,
    summary="Preview a customer statement",
)
def preview_statement(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    customer_id: Annotated[uuid.UUID, Query()],
    from_date: Annotated[date, Query(alias="from")],
    to_date: Annotated[date, Query(alias="to")],
) -> StatementPreviewOut:
    """Build (but do not persist or audit) one customer's statement."""
    result = build(session, customer_id, from_date, to_date)
    return StatementPreviewOut.model_validate(result)


@router.post(
    "/statement-runs",
    status_code=202,
    summary="Create a statement run",
    responses={202: {"description": "Statement run job queued."}},
)
def create_statement_run(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    body: StatementRunCreate,
) -> Response:
    """Queue a run: provisional PENDING statements plus the render job (202)."""
    run, job, count = StatementRunService(session).create_run(
        actor.login,
        period_from=body.period_from,
        period_to=body.period_to,
        selection_kind=body.selection.kind,
        customer_group_id=body.selection.customer_group_id,
        customer_ids=list(body.selection.customer_ids),
        request_id=getattr(request.state, "request_id", None),
    )
    payload: dict[str, Any] = {
        "run_id": str(run.id),
        "job_id": str(job.id),
        "statement_count": count,
        "period_from": run.period_from.isoformat(),
        "period_to": run.period_to.isoformat(),
    }
    settings = request.app.state.settings
    headers = {"Location": f"{settings.api_v1_prefix}/creditcontrol/statement-runs/{run.id}"}
    idempotency.complete(status_code=202, body=payload, headers=headers)
    session.commit()
    return JSONResponse(status_code=202, content=payload, headers=headers)


@router.post(
    "/statement-runs/{run_id}/retry-failed",
    status_code=202,
    summary="Retry failed statements in a run",
    responses={
        202: {"description": "Retry job queued."},
        404: {"description": "Statement run not found."},
        409: {"description": "A job for this run is already in progress."},
    },
)
def retry_failed_statements(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    run_id: uuid.UUID,
) -> Response:
    """Reset FAILED statements to PENDING under a fresh job (202)."""
    run, job, reset_count = StatementRunService(session).retry_failed(
        actor.login,
        run_id,
        request_id=getattr(request.state, "request_id", None),
    )
    payload: dict[str, Any] = {
        "run_id": str(run.id),
        "job_id": str(job.id),
        "reset_count": reset_count,
    }
    settings = request.app.state.settings
    headers = {"Location": f"{settings.api_v1_prefix}/creditcontrol/statement-runs/{run.id}"}
    idempotency.complete(status_code=202, body=payload, headers=headers)
    session.commit()
    return JSONResponse(status_code=202, content=payload, headers=headers)


@router.get(
    "/statement-runs/{run_id}", response_model=StatementRunOut, summary="Statement run detail"
)
def get_statement_run(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    run_id: uuid.UUID,
) -> StatementRunOut:
    """Run fields plus job state, statement summaries and status counts."""
    service = StatementRunService(session)
    run = service.get_run(run_id)
    job = JobService(session).get(run.job_id) if run.job_id is not None else None
    statements = service.statements_for_run(run.id)
    counts = StatementCountsOut(
        total=len(statements),
        rendered=sum(1 for item in statements if item.status == "RENDERED"),
        failed=sum(1 for item in statements if item.status == "FAILED"),
        pending=sum(1 for item in statements if item.status == "PENDING"),
    )
    customer_ids: list[uuid.UUID] | None = None
    if isinstance(run.customer_ids, list) and run.customer_ids:
        customer_ids = [uuid.UUID(str(value)) for value in run.customer_ids]
    return StatementRunOut(
        id=run.id,
        run_id=run.id,
        job_id=run.job_id,
        period_from=run.period_from,
        period_to=run.period_to,
        selection_kind=run.selection_kind,
        customer_group_id=run.customer_group_id,
        customer_ids=customer_ids,
        job_status=job.status if job is not None else None,
        job_progress=job.progress if job is not None else None,
        job_error=job.error if job is not None else None,
        statements=[_statement_out(item) for item in statements],
        counts=counts,
    )


@router.get("/statements", response_model=Page[StatementOut], summary="List statements")
def list_statements(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    paging: Annotated[PaginationParams, Depends(pagination)],
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
    run_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    period_from: Annotated[date | None, Query()] = None,
    period_to: Annotated[date | None, Query()] = None,
) -> Page[StatementOut]:
    """Stored statements filtered by customer/run/status/period, paginated."""
    rows, total = StatementRunService(session).list_statements(
        customer_id=customer_id,
        run_id=run_id,
        status=status,
        period_from=period_from,
        period_to=period_to,
        offset=paging.offset,
        limit=paging.limit,
    )
    return Page[StatementOut](
        data=[_statement_out(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.get(
    "/statements/{statement_id}", response_model=StatementDetailOut, summary="Statement detail"
)
def get_statement(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    statement_id: uuid.UUID,
) -> StatementDetailOut:
    """Stored snapshot fields plus rebuilt lines and credit-held footer."""
    statement = _load_statement(session, statement_id)
    built = build(session, statement.customer_id, statement.period_from, statement.period_to)
    summary = _statement_out(statement)
    return StatementDetailOut(
        **summary.model_dump(),
        lines=[StatementLineOut.model_validate(line) for line in built.lines],
        credit_held_footer=built.credit_held_footer,
    )


@router.get(
    "/statements/{statement_id}/pdf",
    summary="Download a rendered statement PDF",
    responses={
        404: {"description": "Statement not found or its file is missing from storage."},
        409: {"description": "Statement has not been rendered yet."},
    },
)
def download_statement_pdf(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    statement_id: uuid.UUID,
) -> Response:
    """Stream the rendered PDF; audited and committed before the response.

    Statements never expire, so there is no 410 path. ``Statement`` has no
    document-number column, so the download is named by statement id:
    ``statement-{id}.pdf``.
    """
    statement = _load_statement(session, statement_id)
    if statement.status != "RENDERED":
        raise ConflictError(
            "The statement has not been rendered yet.",
            details={"statement_id": str(statement.id), "status": statement.status},
        )
    if not statement.sha256 or statement.byte_size is None:
        raise NotFoundError("Statement file is missing from storage.")
    settings = request.app.state.settings
    storage = AttachmentStorage(settings.attachment_root)
    try:
        data = storage.read(statement.sha256)
    except FileNotFoundError:
        raise NotFoundError("Statement file is missing from storage.") from None
    if len(data) != statement.byte_size or hashlib.sha256(data).hexdigest() != statement.sha256:
        raise ConflictError(
            "Statement content failed integrity verification.",
            details={"statement_id": str(statement.id)},
        )
    AuditService(session).record(
        actor=actor.login,
        action="creditcontrol.statement_downloaded",
        entity_type="statement",
        entity_id=str(statement.id),
        after={
            "statement_id": str(statement.id),
            "statement_run_id": str(statement.statement_run_id),
            "customer_id": str(statement.customer_id),
            "version": statement.version,
            "sha256": statement.sha256,
            "byte_size": statement.byte_size,
        },
        request_id=getattr(request.state, "request_id", None),
    )
    session.commit()
    filename = f"statement-{statement.id}.pdf"
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
