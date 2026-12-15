"""Planning policy API routes (feature 18 chunk 1)."""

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
from app.domains.planning.schemas import (
    ProductWarehousePolicyOut,
    ProductWarehousePolicyUpdateRequest,
)
from app.domains.planning.service import ProductWarehousePolicyService
from app.domains.warehouse.models import ProductWarehouse

router = APIRouter(prefix="/planning/policies", tags=["planning"])


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _policy_out(link: ProductWarehouse) -> ProductWarehousePolicyOut:
    """Policy view with the derived incomplete flag (manual without ROP)."""
    return ProductWarehousePolicyOut.model_validate(link).model_copy(
        update={
            "is_incomplete": link.planning_method == "MANUAL" and link.reorder_point is None,
        }
    )


@router.get("", response_model=Page[ProductWarehousePolicyOut], summary="List planning policies")
def list_policies(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("planning:policy:view"))],
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
) -> Page[ProductWarehousePolicyOut]:
    links, total = ProductWarehousePolicyService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        product_id=product_id,
        warehouse_id=warehouse_id,
    )
    return _page([_policy_out(link) for link in links], paging, total)


@router.get(
    "/{link_id}",
    response_model=ProductWarehousePolicyOut,
    summary="Get one planning policy",
    responses={404: {"description": "Planning policy not found."}},
)
def get_policy(
    link_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("planning:policy:view"))],
) -> ProductWarehousePolicyOut:
    link = ProductWarehousePolicyService(session).get(link_id)
    response.headers.update(etag_headers(link.version))
    return _policy_out(link)


@router.patch(
    "/{link_id}",
    response_model=ProductWarehousePolicyOut,
    summary="Update planning values",
    responses={404: {"description": "Planning policy not found."}},
)
def update_policy(
    link_id: uuid.UUID,
    payload: ProductWarehousePolicyUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("planning:policy:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductWarehousePolicyOut:
    service = ProductWarehousePolicyService(session)
    link = service.get(link_id)
    require_if_match(request, link.version)
    # Only fields the caller actually sent are applied; explicit nulls are
    # preserved so the service can clear (or reject) them per field.
    values = {field: getattr(payload, field) for field in payload.model_fields_set}
    link = service.update(
        actor=actor.login,
        link_id=link_id,
        values=values,
        request_id=request_id(request),
    )
    result = _policy_out(link)
    headers = etag_headers(link.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result
