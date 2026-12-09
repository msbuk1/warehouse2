"""Journal template and recurring journal API routes (feature 06B).

Every route declares its ``accounting:template:*`` or
``accounting:recurring:*`` scope. Writes require an Idempotency-Key and
complete the stored response in the same transaction. There is deliberately
no DELETE route for templates or schedules (R2R-55): they are deactivated.
Posting a run returns the created journal (201), or the existing journal
with 200 when the run was already posted (R2R-57).
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel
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
    require_any_permission,
    require_authenticated,
    require_idempotency,
    require_permission,
)
from app.core.db import get_db
from app.domains.finance.ledger.recurring import (
    JournalTemplateService,
    RecurringJournalService,
)
from app.domains.finance.ledger.schemas import (
    JournalLineRequest,
    JournalOut,
    JournalTemplateCreateRequest,
    JournalTemplateOut,
    JournalTemplateUpdateRequest,
    RecurringJournalCreateRequest,
    RecurringJournalOut,
    RecurringJournalRunOut,
    RecurringJournalRunPostRequest,
    RecurringJournalRunSkipRequest,
    RecurringJournalRunUpdateRequest,
    RecurringJournalUpdateRequest,
    ScheduledReversalCancelRequest,
    ScheduledReversalOut,
)
from app.domains.finance.ledger.service import UNSET

templates_router = APIRouter(prefix="/journal-templates", tags=["finance"])
recurring_router = APIRouter(prefix="/recurring-journals", tags=["finance"])
runs_router = APIRouter(prefix="/recurring-journal-runs", tags=["finance"])
reversals_router = APIRouter(prefix="/scheduled-reversals", tags=["finance"])
journal_reversal_router = APIRouter(prefix="/journals", tags=["finance"])


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


class _DeactivateBody(BaseModel):
    """Body accepted for symmetry; deactivation needs no payload."""


class _PostBody(BaseModel):
    """Empty body marker for the run-post endpoint."""


def _line_dicts(lines: list[JournalLineRequest] | None) -> list[dict[str, object]] | None:
    if lines is None:
        return None
    return [line.model_dump() for line in lines]


# ---------------------------------------------------------------------------
# Journal templates (R2R-55)
# ---------------------------------------------------------------------------


@templates_router.get("", response_model=Page[JournalTemplateOut], summary="List journal templates")
def list_journal_templates(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:template:view"))
    ],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[JournalTemplateOut]:
    templates, total = JournalTemplateService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
    )
    return _page(
        [JournalTemplateOut.model_validate(template) for template in templates], paging, total
    )


@templates_router.post(
    "", response_model=JournalTemplateOut, status_code=201, summary="Create a journal template"
)
def create_journal_template(
    payload: JournalTemplateCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:template:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> JournalTemplateOut:
    template = JournalTemplateService(session).create(
        actor=actor.login,
        name=payload.name,
        lines=[line.model_dump() for line in payload.lines],
        description=payload.description,
        request_id=request_id(request),
    )
    result = JournalTemplateOut.model_validate(template)
    headers = etag_headers(template.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@templates_router.get(
    "/{template_id}",
    response_model=JournalTemplateOut,
    summary="Get one journal template",
    responses={404: {"description": "Journal template not found."}},
)
def get_journal_template(
    template_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:template:view"))
    ],
) -> JournalTemplateOut:
    template = JournalTemplateService(session).get(template_id)
    response.headers.update(etag_headers(template.version))
    return JournalTemplateOut.model_validate(template)


@templates_router.patch(
    "/{template_id}",
    response_model=JournalTemplateOut,
    summary="Update a journal template",
    responses={404: {"description": "Journal template not found."}},
)
def update_journal_template(
    template_id: uuid.UUID,
    payload: JournalTemplateUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:template:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> JournalTemplateOut:
    updated = JournalTemplateService(session).update(
        actor=actor.login,
        template_id=template_id,
        name=payload.name,
        description=(payload.description if "description" in payload.model_fields_set else UNSET),
        is_active=payload.is_active,
        lines=_line_dicts(payload.lines),
        request_id=request_id(request),
    )
    result = JournalTemplateOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@templates_router.post(
    "/{template_id}/deactivate",
    response_model=JournalTemplateOut,
    summary="Deactivate a journal template",
    responses={404: {"description": "Journal template not found."}},
)
def deactivate_journal_template(
    template_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:template:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: _DeactivateBody | None = None,
) -> JournalTemplateOut:
    updated = JournalTemplateService(session).deactivate(
        actor=actor.login,
        template_id=template_id,
        request_id=request_id(request),
    )
    result = JournalTemplateOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# ---------------------------------------------------------------------------
# Recurring schedules (R2R-56)
# ---------------------------------------------------------------------------


@recurring_router.get(
    "", response_model=Page[RecurringJournalOut], summary="List recurring journals"
)
def list_recurring_journals(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:recurring:view"))
    ],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[RecurringJournalOut]:
    schedules, total = RecurringJournalService(session).list_schedules(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
    )
    return _page(
        [RecurringJournalOut.model_validate(schedule) for schedule in schedules], paging, total
    )


@recurring_router.post(
    "", response_model=RecurringJournalOut, status_code=201, summary="Create a recurring journal"
)
def create_recurring_journal(
    payload: RecurringJournalCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:recurring:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> RecurringJournalOut:
    schedule = RecurringJournalService(session).create_schedule(
        actor=actor.login,
        name=payload.name,
        template_id=payload.template_id,
        frequency=payload.frequency,
        posting_day=payload.posting_day,
        start_date=payload.start_date,
        end_date=payload.end_date,
        reversal_day=payload.reversal_day,
        lines=_line_dicts(payload.lines),
        request_id=request_id(request),
    )
    result = RecurringJournalOut.model_validate(schedule)
    headers = etag_headers(schedule.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@recurring_router.get(
    "/{recurring_id}",
    response_model=RecurringJournalOut,
    summary="Get one recurring journal",
    responses={404: {"description": "Recurring journal not found."}},
)
def get_recurring_journal(
    recurring_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:recurring:view"))
    ],
) -> RecurringJournalOut:
    schedule = RecurringJournalService(session).get_schedule(recurring_id)
    response.headers.update(etag_headers(schedule.version))
    return RecurringJournalOut.model_validate(schedule)


@recurring_router.patch(
    "/{recurring_id}",
    response_model=RecurringJournalOut,
    summary="Update a recurring journal",
    responses={404: {"description": "Recurring journal not found."}},
)
def update_recurring_journal(
    recurring_id: uuid.UUID,
    payload: RecurringJournalUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:recurring:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> RecurringJournalOut:
    updated = RecurringJournalService(session).update_schedule(
        actor=actor.login,
        schedule_id=recurring_id,
        name=payload.name,
        template_id=(payload.template_id if "template_id" in payload.model_fields_set else UNSET),
        frequency=payload.frequency,
        posting_day=payload.posting_day,
        start_date=payload.start_date,
        end_date=(payload.end_date if "end_date" in payload.model_fields_set else UNSET),
        reversal_day=payload.reversal_day,
        is_active=payload.is_active,
        lines=_line_dicts(payload.lines),
        request_id=request_id(request),
    )
    result = RecurringJournalOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@recurring_router.post(
    "/{recurring_id}/deactivate",
    response_model=RecurringJournalOut,
    summary="Deactivate a recurring journal",
    responses={404: {"description": "Recurring journal not found."}},
)
def deactivate_recurring_journal(
    recurring_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:recurring:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: _DeactivateBody | None = None,
) -> RecurringJournalOut:
    updated = RecurringJournalService(session).deactivate_schedule(
        actor=actor.login,
        schedule_id=recurring_id,
        request_id=request_id(request),
    )
    result = RecurringJournalOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# ---------------------------------------------------------------------------
# Runs (R2R-56, R2R-57)
# ---------------------------------------------------------------------------


@runs_router.get(
    "", response_model=Page[RecurringJournalRunOut], summary="List recurring journal runs"
)
def list_recurring_journal_runs(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:recurring:view"))
    ],
    status: Annotated[str | None, Query(max_length=20)] = None,
) -> Page[RecurringJournalRunOut]:
    runs, total = RecurringJournalService(session).list_runs(
        offset=paging.offset,
        limit=paging.limit,
        status=status,
        sort=paging.sort,
    )
    return _page([RecurringJournalRunOut.model_validate(run) for run in runs], paging, total)


@runs_router.patch(
    "/{run_id}",
    response_model=RecurringJournalRunOut,
    summary="Edit a suggested run's lines",
    responses={404: {"description": "Recurring journal run not found."}},
)
def update_recurring_journal_run(
    run_id: uuid.UUID,
    payload: RecurringJournalRunUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:recurring:post"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> RecurringJournalRunOut:
    updated = RecurringJournalService(session).edit_run_lines(
        actor=actor.login,
        run_id=run_id,
        lines=[line.model_dump() for line in payload.lines],
        request_id=request_id(request),
    )
    result = RecurringJournalRunOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@runs_router.post(
    "/{run_id}/post",
    summary="Post a suggested recurring journal run",
    responses={404: {"description": "Recurring journal run not found."}},
)
def post_recurring_journal_run(
    run_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:recurring:post"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: RecurringJournalRunPostRequest | None = None,
) -> Response:
    service = RecurringJournalService(session)
    already_posted = service.get_run(run_id).status == "POSTED"
    entry = service.post_run(
        actor=actor.login,
        run_id=run_id,
        request_id=request_id(request),
    )
    status_code = 200 if already_posted else 201
    body = JournalOut.model_validate(entry).model_dump(mode="json")
    headers = etag_headers(entry.version)
    idempotency.complete(status_code=status_code, body=body, headers=headers)
    session.commit()
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@runs_router.post(
    "/{run_id}/skip",
    response_model=RecurringJournalRunOut,
    summary="Skip a suggested recurring journal run",
    responses={404: {"description": "Recurring journal run not found."}},
)
def skip_recurring_journal_run(
    run_id: uuid.UUID,
    payload: RecurringJournalRunSkipRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:recurring:skip"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> RecurringJournalRunOut:
    updated = RecurringJournalService(session).skip_run(
        actor=actor.login,
        run_id=run_id,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = RecurringJournalRunOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# ---------------------------------------------------------------------------
# Scheduled reversals (R2R-58)
# ---------------------------------------------------------------------------


@reversals_router.get(
    "", response_model=Page[ScheduledReversalOut], summary="List scheduled reversals"
)
def list_scheduled_reversals(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:recurring:view"))
    ],
    status: Annotated[str | None, Query(max_length=20)] = None,
) -> Page[ScheduledReversalOut]:
    reversals, total = RecurringJournalService(session).list_scheduled_reversals(
        offset=paging.offset,
        limit=paging.limit,
        status=status,
        sort=paging.sort,
    )
    return _page(
        [ScheduledReversalOut.model_validate(reversal) for reversal in reversals],
        paging,
        total,
    )


@reversals_router.post(
    "/{reversal_id}/cancel",
    response_model=ScheduledReversalOut,
    summary="Cancel a scheduled reversal with a reason",
    responses={404: {"description": "Scheduled reversal not found."}},
)
def cancel_scheduled_reversal(
    reversal_id: uuid.UUID,
    payload: ScheduledReversalCancelRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope,
        Depends(require_any_permission("accounting:recurring:post", "accounting:period:reopen")),
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ScheduledReversalOut:
    updated = RecurringJournalService(session).cancel_scheduled_reversal(
        actor=actor.login,
        reversal_id=reversal_id,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = ScheduledReversalOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@journal_reversal_router.get(
    "/{journal_id}/scheduled-reversal",
    response_model=ScheduledReversalOut,
    summary="Get the scheduled reversal for one journal",
    responses={404: {"description": "No scheduled reversal for this journal."}},
)
def get_journal_scheduled_reversal(
    journal_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:recurring:view"))
    ],
) -> ScheduledReversalOut:
    reversal = RecurringJournalService(session).get_scheduled_reversal_for_journal(journal_id)
    return ScheduledReversalOut.model_validate(reversal)
