"""Budget API routes (feature 26, R2R-76..78).

Writes require an ``Idempotency-Key``; every change to an existing draft also
requires ``If-Match``. There is no DELETE route: budgets are archived.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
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
    require_if_match,
    require_permission,
)
from app.core.db import get_db
from app.domains.finance.budgets.importing import MAX_LISTED_ERRORS, BudgetImportService
from app.domains.finance.budgets.models import Budget
from app.domains.finance.budgets.schemas import (
    BudgetCopyRequest,
    BudgetCreateRequest,
    BudgetDetailOut,
    BudgetDimensionInput,
    BudgetImportCheckOut,
    BudgetImportErrorOut,
    BudgetOut,
    BudgetPeriodOut,
    BudgetRowOut,
    BudgetSpreadRequest,
    BudgetStatus,
    BudgetUpdateRequest,
)
from app.domains.finance.budgets.services import (
    BudgetRow,
    BudgetService,
    DimensionKey,
    dimension_key,
)
from app.domains.finance.ledger.service import UNSET

budgets_router = APIRouter(prefix="/budgets", tags=["finance"])

_NOT_FOUND: dict[int | str, dict[str, object]] = {404: {"description": "Budget not found."}}


_CSV_BODY = {
    "requestBody": {
        "required": True,
        "description": "A UTF-8 CSV file: account_code, period, amount and optional dimension.",
        "content": {"text/csv": {"schema": {"type": "string", "format": "binary"}}},
    }
}


def _header(budget: Budget) -> dict[str, object]:
    columns = {name: getattr(budget, name, None) for name in BudgetOut.model_fields}
    return {**columns, "fiscal_year_name": budget.fiscal_year.name}


def _detail(service: BudgetService, budget: Budget) -> BudgetDetailOut:
    view = service.view(budget)
    return BudgetDetailOut.model_validate(
        {
            **_header(budget),
            "periods": [BudgetPeriodOut.model_validate(period) for period in view.periods],
            "rows": [BudgetRowOut.model_validate(row) for row in view.rows],
        }
    )


def _finish(
    session: Session,
    service: BudgetService,
    budget: Budget,
    idempotency: IdempotencyContext,
    response: Response,
    *,
    status_code: int = 200,
) -> BudgetDetailOut:
    result = _detail(service, budget)
    headers = etag_headers(budget.version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    response.headers.update(headers)
    return result


def _version_check(request: Request) -> Callable[[int], None]:
    """Compare ``If-Match`` once the service holds the budget row lock."""

    return lambda current: require_if_match(request, current)


def _key(dimensions: list[BudgetDimensionInput]) -> DimensionKey:
    return dimension_key((entry.dimension_id, entry.value_id) for entry in dimensions)


@budgets_router.get("", response_model=Page[BudgetOut], summary="List budgets")
def list_budgets(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:budget:view"))],
    fiscal_year_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[BudgetStatus | None, Query()] = None,
) -> Page[BudgetOut]:
    budgets, total = BudgetService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        fiscal_year_id=fiscal_year_id,
        status=status,
        sort=paging.sort,
    )
    return Page[BudgetOut](
        data=[BudgetOut.model_validate(_header(budget)) for budget in budgets],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@budgets_router.post(
    "", response_model=BudgetDetailOut, status_code=201, summary="Create a draft budget"
)
def create_budget(
    payload: BudgetCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:budget:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BudgetDetailOut:
    service = BudgetService(session)
    budget = service.create(
        actor=actor.login,
        fiscal_year_id=payload.fiscal_year_id,
        name=payload.name,
        notes=payload.notes,
        request_id=request_id(request),
    )
    return _finish(session, service, budget, idempotency, response, status_code=201)


@budgets_router.get(
    "/{budget_id}",
    response_model=BudgetDetailOut,
    summary="Get one budget with its rows",
    responses=_NOT_FOUND,
)
def get_budget(
    budget_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:budget:view"))],
) -> BudgetDetailOut:
    service = BudgetService(session)
    budget = service.get(budget_id)
    response.headers.update(etag_headers(budget.version))
    return _detail(service, budget)


@budgets_router.patch(
    "/{budget_id}",
    response_model=BudgetDetailOut,
    summary="Update a draft budget",
    responses=_NOT_FOUND,
)
def update_budget(
    budget_id: uuid.UUID,
    payload: BudgetUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:budget:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BudgetDetailOut:
    service = BudgetService(session)
    budget = service.update(
        actor=actor.login,
        budget_id=budget_id,
        check_version=_version_check(request),
        name=payload.name,
        notes=payload.notes if "notes" in payload.model_fields_set else UNSET,
        rows=[BudgetRow(row.account_id, _key(row.dimensions), row.amounts) for row in payload.rows],
        request_id=request_id(request),
    )
    return _finish(session, service, budget, idempotency, response)


@budgets_router.post(
    "/{budget_id}/spread",
    response_model=BudgetDetailOut,
    summary="Spread or repeat an amount across a budget row",
    responses=_NOT_FOUND,
)
def spread_budget_row(
    budget_id: uuid.UUID,
    payload: BudgetSpreadRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:budget:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BudgetDetailOut:
    service = BudgetService(session)
    budget = service.spread(
        actor=actor.login,
        budget_id=budget_id,
        check_version=_version_check(request),
        account_id=payload.account_id,
        dimensions=_key(payload.dimensions),
        method=payload.method,
        amount=payload.amount,
        percentages=payload.percentages,
        period_numbers=payload.period_numbers,
        request_id=request_id(request),
    )
    return _finish(session, service, budget, idempotency, response)


@budgets_router.post(
    "/{budget_id}/copy",
    response_model=BudgetDetailOut,
    status_code=201,
    summary="Copy a budget to a new draft version",
    responses=_NOT_FOUND,
)
def copy_budget(
    budget_id: uuid.UUID,
    payload: BudgetCopyRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:budget:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BudgetDetailOut:
    service = BudgetService(session)
    budget = service.copy(
        actor=actor.login,
        budget_id=budget_id,
        fiscal_year_id=payload.fiscal_year_id,
        name=payload.name,
        notes=payload.notes,
        uplift_percentage=payload.uplift_percentage,
        request_id=request_id(request),
    )
    return _finish(session, service, budget, idempotency, response, status_code=201)


@budgets_router.post(
    "/{budget_id}/activate",
    response_model=BudgetDetailOut,
    summary="Activate a draft budget",
    responses=_NOT_FOUND,
)
def activate_budget(
    budget_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:budget:activate"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BudgetDetailOut:
    service = BudgetService(session)
    budget = service.activate(
        actor=actor.login,
        budget_id=budget_id,
        check_version=_version_check(request),
        request_id=request_id(request),
    )
    return _finish(session, service, budget, idempotency, response)


@budgets_router.post(
    "/{budget_id}/archive",
    response_model=BudgetDetailOut,
    summary="Archive a draft budget",
    responses=_NOT_FOUND,
)
def archive_budget(
    budget_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:budget:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BudgetDetailOut:
    service = BudgetService(session)
    budget = service.archive(
        actor=actor.login,
        budget_id=budget_id,
        check_version=_version_check(request),
        request_id=request_id(request),
    )
    return _finish(session, service, budget, idempotency, response)


@budgets_router.get(
    "/{budget_id}/amounts.csv",
    summary="Download a budget as a CSV file that can be imported",
    response_class=Response,
    responses={200: {"content": {"text/csv": {}}}, **_NOT_FOUND},
)
def export_budget(
    budget_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:budget:view"))],
) -> Response:
    """An empty budget gives a blank line for every period of every usable account."""

    service = BudgetImportService(session)
    budget = service.get(budget_id)
    return Response(
        content=service.export_csv(budget),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="budget-v{budget.version_number}.csv"'
        },
    )


@budgets_router.post(
    "/{budget_id}/import/check",
    response_model=BudgetImportCheckOut,
    summary="Check a budget CSV file without saving it",
    openapi_extra=_CSV_BODY,
    responses=_NOT_FOUND,
)
async def check_budget_import(
    budget_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:budget:edit"))],
) -> BudgetImportCheckOut:
    content = await request.body()
    plan = await run_in_threadpool(
        BudgetImportService(session).check, budget_id=budget_id, content=content
    )
    return BudgetImportCheckOut(
        line_count=plan.line_count,
        added=plan.added,
        changed=plan.changed,
        cleared=plan.cleared,
        unchanged=plan.unchanged,
        error_count=len(plan.errors),
        errors=[
            BudgetImportErrorOut.model_validate(error) for error in plan.errors[:MAX_LISTED_ERRORS]
        ],
    )


@budgets_router.post(
    "/{budget_id}/import",
    response_model=BudgetDetailOut,
    summary="Import a CSV file into a draft budget",
    openapi_extra=_CSV_BODY,
    responses={**_NOT_FOUND, 422: {"description": "The file has errors; nothing was saved."}},
)
async def import_budget(
    budget_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:budget:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BudgetDetailOut:
    """Every line is saved, or none."""

    content = await request.body()

    def save() -> BudgetDetailOut:
        service = BudgetImportService(session)
        budget = service.import_csv(
            actor=actor.login,
            budget_id=budget_id,
            check_version=_version_check(request),
            content=content,
            request_id=request_id(request),
        )
        return _finish(session, service, budget, idempotency, response)

    return await run_in_threadpool(save)
