"""Accounting dimension API routes (feature 06D, DIM-01..08).

Every route declares its ``accounting:dimension*`` scope. Writes require an
Idempotency-Key; entity PATCHes honour If-Match when the client sends one.
Dimensions and values deactivate — there is intentionally no DELETE route
(DIM-01). ``POST /dimensions/resolve`` is registered before the
``/{dimension_id}`` routes so the literal segment is never captured as an
id, and it is a read-only preview (no idempotency record, like the
determination simulation).
"""

from __future__ import annotations

import uuid
from typing import Annotated, cast

from fastapi import APIRouter, Depends, Query, Request, Response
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
    require_authenticated,
    require_idempotency,
    require_if_match,
    require_permission,
)
from app.core.db import get_db
from app.domains.finance.dimensions.models import DimensionDefault
from app.domains.finance.dimensions.schemas import (
    DimensionCreateRequest,
    DimensionDefaultEntry,
    DimensionDefaultsOut,
    DimensionDefaultsPutRequest,
    DimensionOut,
    DimensionOwnerType,
    DimensionResolutionSource,
    DimensionResolveOut,
    DimensionResolveRequest,
    DimensionUpdateRequest,
    DimensionValueCreateRequest,
    DimensionValueOut,
    DimensionValueUpdateRequest,
)
from app.domains.finance.dimensions.services import (
    UNSET,
    DimensionRegistry,
    DimensionResolutionService,
)

dimensions_router = APIRouter(prefix="/dimensions", tags=["finance"])
dimension_defaults_router = APIRouter(prefix="/dimension-defaults", tags=["finance"])


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _require_if_match_when_present(request: Request, version: int) -> None:
    if request.headers.get("If-Match") is not None:
        require_if_match(request, version)


class _DeactivateBody(BaseModel):
    """Body accepted for symmetry; deactivation needs no payload."""


def _defaults_out(
    owner_type: str, owner_id: str, rows: list[DimensionDefault]
) -> DimensionDefaultsOut:
    return DimensionDefaultsOut(
        owner_type=owner_type,
        owner_id=owner_id,
        defaults=[
            DimensionDefaultEntry(dimension_id=row.dimension_id, value_id=row.value_id)
            for row in rows
        ],
    )


# ---------------------------------------------------------------------------
# Resolution preview — registered BEFORE /{dimension_id} so "resolve" is
# never parsed as a dimension id (DIM-04).
# ---------------------------------------------------------------------------


@dimensions_router.post(
    "/resolve",
    response_model=DimensionResolveOut,
    summary="Resolve a dimension value (preview)",
)
def resolve_dimension(
    payload: DimensionResolveRequest,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:view"))
    ],
) -> DimensionResolveOut:
    resolved = DimensionResolutionService(session).resolve(
        {
            "dimension_id": payload.dimension_id,
            "explicit_value_id": payload.explicit_value_id,
            "source_line_value_id": payload.source_line_value_id,
            "source_header_value_id": payload.source_header_value_id,
            "master_value_id": payload.master_value_id,
            "product_id": payload.product_id,
            "customer_id": payload.customer_id,
            "supplier_id": payload.supplier_id,
            "warehouse_id": payload.warehouse_id,
        }
    )
    return DimensionResolveOut(
        value_id=resolved.value_id,
        value_code=resolved.value_code,
        source=cast(DimensionResolutionSource, resolved.source),
        master_owner_type=cast(DimensionOwnerType | None, resolved.master_owner_type),
    )


# ---------------------------------------------------------------------------
# Dimensions
# ---------------------------------------------------------------------------


@dimensions_router.get("", response_model=Page[DimensionOut], summary="List dimensions")
def list_dimensions(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:view"))
    ],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[DimensionOut]:
    dimensions, total = DimensionRegistry(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
    )
    return _page([DimensionOut.model_validate(d) for d in dimensions], paging, total)


@dimensions_router.post(
    "", response_model=DimensionOut, status_code=201, summary="Create a dimension"
)
def create_dimension(
    payload: DimensionCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> DimensionOut:
    dimension = DimensionRegistry(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        required_for=payload.required_for,
        default_value_id=payload.default_value_id,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = DimensionOut.model_validate(dimension)
    headers = etag_headers(dimension.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@dimensions_router.get(
    "/{dimension_id}",
    response_model=DimensionOut,
    summary="Get one dimension",
    responses={404: {"description": "Dimension not found."}},
)
def get_dimension(
    dimension_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:view"))
    ],
) -> DimensionOut:
    dimension = DimensionRegistry(session).get(dimension_id)
    response.headers.update(etag_headers(dimension.version))
    return DimensionOut.model_validate(dimension)


@dimensions_router.patch(
    "/{dimension_id}",
    response_model=DimensionOut,
    summary="Update a dimension",
    responses={404: {"description": "Dimension not found."}},
)
def update_dimension(
    dimension_id: uuid.UUID,
    payload: DimensionUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> DimensionOut:
    service = DimensionRegistry(session)
    dimension = service.get(dimension_id)
    _require_if_match_when_present(request, dimension.version)
    updated = service.update(
        actor=actor.login,
        dimension_id=dimension_id,
        code=payload.code,
        name=payload.name,
        required_for=payload.required_for,
        default_value_id=(
            payload.default_value_id if "default_value_id" in payload.model_fields_set else UNSET
        ),
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = DimensionOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@dimensions_router.post(
    "/{dimension_id}/deactivate",
    response_model=DimensionOut,
    summary="Deactivate a dimension",
    responses={404: {"description": "Dimension not found."}},
)
def deactivate_dimension(
    dimension_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: _DeactivateBody | None = None,
) -> DimensionOut:
    service = DimensionRegistry(session)
    dimension = service.get(dimension_id)
    _require_if_match_when_present(request, dimension.version)
    updated = service.deactivate(
        actor=actor.login, dimension_id=dimension_id, request_id=request_id(request)
    )
    result = DimensionOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# ---------------------------------------------------------------------------
# Dimension values
# ---------------------------------------------------------------------------


@dimensions_router.get(
    "/{dimension_id}/values",
    response_model=Page[DimensionValueOut],
    summary="List dimension values",
    responses={404: {"description": "Dimension not found."}},
)
def list_dimension_values(
    dimension_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:value:view"))
    ],
) -> Page[DimensionValueOut]:
    values, total = DimensionRegistry(session).list_values(
        dimension_id, offset=paging.offset, limit=paging.limit
    )
    return _page([DimensionValueOut.model_validate(v) for v in values], paging, total)


@dimensions_router.post(
    "/{dimension_id}/values",
    response_model=DimensionValueOut,
    status_code=201,
    summary="Create a dimension value",
    responses={404: {"description": "Dimension not found."}},
)
def create_dimension_value(
    dimension_id: uuid.UUID,
    payload: DimensionValueCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:value:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> DimensionValueOut:
    value = DimensionRegistry(session).create_value(
        actor=actor.login,
        dimension_id=dimension_id,
        code=payload.code,
        name=payload.name,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = DimensionValueOut.model_validate(value)
    headers = etag_headers(value.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@dimensions_router.patch(
    "/{dimension_id}/values/{value_id}",
    response_model=DimensionValueOut,
    summary="Update a dimension value",
    responses={404: {"description": "Dimension or value not found."}},
)
def update_dimension_value(
    dimension_id: uuid.UUID,
    value_id: uuid.UUID,
    payload: DimensionValueUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:value:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> DimensionValueOut:
    service = DimensionRegistry(session)
    value = service.get_value(dimension_id, value_id)
    _require_if_match_when_present(request, value.version)
    updated = service.update_value(
        actor=actor.login,
        dimension_id=dimension_id,
        value_id=value_id,
        code=payload.code,
        name=payload.name,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = DimensionValueOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@dimensions_router.post(
    "/{dimension_id}/values/{value_id}/deactivate",
    response_model=DimensionValueOut,
    summary="Deactivate a dimension value",
    responses={404: {"description": "Dimension or value not found."}},
)
def deactivate_dimension_value(
    dimension_id: uuid.UUID,
    value_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:value:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: _DeactivateBody | None = None,
) -> DimensionValueOut:
    service = DimensionRegistry(session)
    value = service.get_value(dimension_id, value_id)
    _require_if_match_when_present(request, value.version)
    updated = service.deactivate_value(
        actor=actor.login,
        dimension_id=dimension_id,
        value_id=value_id,
        request_id=request_id(request),
    )
    result = DimensionValueOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# ---------------------------------------------------------------------------
# Master-record defaults
# ---------------------------------------------------------------------------


@dimension_defaults_router.get(
    "",
    response_model=DimensionDefaultsOut,
    summary="Get a master record's dimension defaults",
    responses={404: {"description": "Master record not found."}},
)
def get_dimension_defaults(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:view"))
    ],
    owner_type: Annotated[str, Query(min_length=1, max_length=20)],
    owner_id: Annotated[str, Query(min_length=1, max_length=36)],
) -> DimensionDefaultsOut:
    rows = DimensionRegistry(session).get_defaults(owner_type, owner_id)
    return _defaults_out(owner_type.strip(), owner_id, rows)


@dimension_defaults_router.put(
    "",
    response_model=DimensionDefaultsOut,
    summary="Set a master record's dimension defaults",
    responses={404: {"description": "Master record not found."}},
)
def put_dimension_defaults(
    payload: DimensionDefaultsPutRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:dimension:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> DimensionDefaultsOut:
    rows = DimensionRegistry(session).put_defaults(
        actor=actor.login,
        owner_type=payload.owner_type,
        owner_id=payload.owner_id,
        defaults=[(entry.dimension_id, entry.value_id) for entry in payload.defaults],
        request_id=request_id(request),
    )
    result = _defaults_out(payload.owner_type, payload.owner_id, rows)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result
