"""Fulfilment method settings API routes (feature 47 slice 1).

Every route declares ``sales:fulfilment-method:view`` (reads) or
``sales:fulfilment-method:edit`` (writes). Writes require an Idempotency-Key;
PATCH and deactivate honour If-Match when supplied. There is no way to clear a
method used by an order (FFM-13); deleting an in-use method is refused (FFM-10).
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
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
from app.domains.finance.ledger.service import FiscalCalendarService
from app.domains.sales.fulfilment_methods.schemas import (
    CompanyDefaultFulfilmentMethodUpdateRequest,
    FulfilmentMethodCreateRequest,
    FulfilmentMethodOut,
    FulfilmentMethodUpdateRequest,
)
from app.domains.sales.fulfilment_methods.service import UNSET, FulfilmentMethodService

router = APIRouter(prefix="/fulfilment-methods", tags=["sales"])

_VIEW = "sales:fulfilment-method:view"
_EDIT = "sales:fulfilment-method:edit"


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _require_if_match_when_present(request: Request, version: int) -> None:
    if request.headers.get("If-Match") is not None:
        require_if_match(request, version)


@router.get("", response_model=Page[FulfilmentMethodOut], summary="List fulfilment methods")
def list_fulfilment_methods(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[FulfilmentMethodOut]:
    methods, total = FulfilmentMethodService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([FulfilmentMethodOut.model_validate(method) for method in methods], paging, total)


@router.post(
    "", response_model=FulfilmentMethodOut, status_code=201, summary="Create a fulfilment method"
)
def create_fulfilment_method(
    payload: FulfilmentMethodCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> FulfilmentMethodOut:
    method = FulfilmentMethodService(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        allocation_mode=payload.allocation_mode,
        ship_complete=payload.ship_complete,
        non_stock_invoicing=payload.non_stock_invoicing,
        invoice_timing=payload.invoice_timing,
        despatch_method_id=payload.despatch_method_id,
        default_warehouse_id=payload.default_warehouse_id,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = FulfilmentMethodOut.model_validate(method)
    headers = etag_headers(method.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.get(
    "/company-default",
    response_model=FulfilmentMethodOut,
    summary="Get the company default fulfilment method",
)
def get_company_default_fulfilment_method(
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> FulfilmentMethodOut:
    method = FulfilmentMethodService(session).company_default()
    response.headers.update(etag_headers(method.version))
    return FulfilmentMethodOut.model_validate(method)


@router.patch(
    "/company-default",
    response_model=FulfilmentMethodOut,
    summary="Set the company default fulfilment method",
)
def update_company_default_fulfilment_method(
    payload: CompanyDefaultFulfilmentMethodUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> FulfilmentMethodOut:
    service = FulfilmentMethodService(session)
    method = service.require_assignable(payload.fulfilment_method_id)
    FiscalCalendarService(session).set_default_fulfilment_method(
        actor=actor.login,
        method_id=method.id,
        request_id=request_id(request),
    )
    result = FulfilmentMethodOut.model_validate(method)
    headers = etag_headers(method.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.get(
    "/{method_id}",
    response_model=FulfilmentMethodOut,
    summary="Get one fulfilment method",
    responses={404: {"description": "Fulfilment method not found."}},
)
def get_fulfilment_method(
    method_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> FulfilmentMethodOut:
    method = FulfilmentMethodService(session).get(method_id)
    response.headers.update(etag_headers(method.version))
    return FulfilmentMethodOut.model_validate(method)


@router.patch(
    "/{method_id}",
    response_model=FulfilmentMethodOut,
    summary="Update a fulfilment method",
    responses={404: {"description": "Fulfilment method not found."}},
)
def update_fulfilment_method(
    method_id: uuid.UUID,
    payload: FulfilmentMethodUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> FulfilmentMethodOut:
    service = FulfilmentMethodService(session)
    method = service.get(method_id)
    require_if_match(request, method.version)
    fields = payload.model_fields_set
    method = service.update(
        actor=actor.login,
        method_id=method_id,
        name=payload.name if "name" in fields else None,
        allocation_mode=payload.allocation_mode if "allocation_mode" in fields else None,
        ship_complete=payload.ship_complete if "ship_complete" in fields else None,
        non_stock_invoicing=(
            payload.non_stock_invoicing if "non_stock_invoicing" in fields else None
        ),
        invoice_timing=payload.invoice_timing if "invoice_timing" in fields else None,
        despatch_method_id=(
            payload.despatch_method_id if "despatch_method_id" in fields else UNSET
        ),
        default_warehouse_id=(
            payload.default_warehouse_id if "default_warehouse_id" in fields else UNSET
        ),
        is_active=payload.is_active if "is_active" in fields else None,
        request_id=request_id(request),
    )
    result = FulfilmentMethodOut.model_validate(method)
    headers = etag_headers(method.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.post(
    "/{method_id}/deactivate",
    response_model=FulfilmentMethodOut,
    summary="Deactivate a fulfilment method",
    responses={404: {"description": "Fulfilment method not found."}},
)
def deactivate_fulfilment_method(
    method_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> FulfilmentMethodOut:
    service = FulfilmentMethodService(session)
    method = service.get(method_id)
    _require_if_match_when_present(request, method.version)
    method = service.deactivate(
        actor=actor.login,
        method_id=method_id,
        request_id=request_id(request),
    )
    result = FulfilmentMethodOut.model_validate(method)
    headers = etag_headers(method.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.delete(
    "/{method_id}",
    status_code=204,
    summary="Delete an unused fulfilment method",
    responses={
        404: {"description": "Fulfilment method not found."},
        409: {"description": "Fulfilment method is in use."},
    },
)
def delete_fulfilment_method(
    method_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
) -> Response:
    service = FulfilmentMethodService(session)
    method = service.get(method_id)
    _require_if_match_when_present(request, method.version)
    service.delete(actor=actor.login, method_id=method_id, request_id=request_id(request))
    session.commit()
    return Response(status_code=204)
