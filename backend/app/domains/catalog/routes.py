"""Catalog API routes for units of measure and products."""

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
from app.domains.catalog.schemas import (
    ProductCreateRequest,
    ProductOut,
    ProductUpdateRequest,
    QuantityValidationOut,
    QuantityValidationRequest,
    UomCreateRequest,
    UomOut,
    UomUpdateRequest,
)
from app.domains.catalog.service import ProductService, UomService

uoms_router = APIRouter(prefix="/uoms", tags=["catalog"])
products_router = APIRouter(prefix="/products", tags=["catalog"])


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


# --------------------------------------------------------------------------
# Units of measure
# --------------------------------------------------------------------------


@uoms_router.get("", response_model=Page[UomOut], summary="List units of measure")
def list_uoms(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:uom:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[UomOut]:
    uoms, total = UomService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([UomOut.model_validate(uom) for uom in uoms], paging, total)


@uoms_router.post("", response_model=UomOut, status_code=201, summary="Create a unit of measure")
def create_uom(
    payload: UomCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:uom:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> UomOut:
    uom = UomService(session).create(
        actor=actor.login,
        code=payload.code,
        description=payload.description,
        precision=payload.precision,
        base_uom_id=payload.base_uom_id,
        conversion_factor=payload.conversion_factor,
        request_id=request_id(request),
    )
    result = UomOut.model_validate(uom)
    headers = etag_headers(uom.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@uoms_router.get(
    "/{uom_id}",
    response_model=UomOut,
    summary="Get one unit of measure",
    responses={404: {"description": "Unit of measure not found."}},
)
def get_uom(
    uom_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:uom:view"))],
) -> UomOut:
    uom = UomService(session).get(uom_id)
    response.headers.update(etag_headers(uom.version))
    return UomOut.model_validate(uom)


@uoms_router.patch(
    "/{uom_id}",
    response_model=UomOut,
    summary="Update a unit of measure",
    responses={404: {"description": "Unit of measure not found."}},
)
def update_uom(
    uom_id: uuid.UUID,
    payload: UomUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:uom:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> UomOut:
    service = UomService(session)
    uom = service.get(uom_id)
    require_if_match(request, uom.version)
    uom = service.update(
        actor=actor.login,
        uom_id=uom_id,
        description=payload.description,
        precision=payload.precision,
        base_uom_id=payload.base_uom_id,
        conversion_factor=payload.conversion_factor,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = UomOut.model_validate(uom)
    headers = etag_headers(uom.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@uoms_router.post(
    "/{uom_id}/validate-quantity",
    response_model=QuantityValidationOut,
    summary="Validate a quantity against the UoM precision",
)
def validate_uom_quantity(
    uom_id: uuid.UUID,
    payload: QuantityValidationRequest,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:uom:view"))],
) -> QuantityValidationOut:
    service = UomService(session)
    quantity = service.validate_quantity(uom_id=uom_id, value=payload.value)
    uom = service.get(uom_id)
    return QuantityValidationOut(value=quantity, precision=uom.precision, uom=uom.code)


# --------------------------------------------------------------------------
# Products
# --------------------------------------------------------------------------


@products_router.get("", response_model=Page[ProductOut], summary="List products")
def list_products(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
    category: Annotated[str | None, Query(max_length=50)] = None,
    uom_id: Annotated[uuid.UUID | None, Query()] = None,
) -> Page[ProductOut]:
    products, total = ProductService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        category=category,
        uom_id=uom_id,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([ProductOut.model_validate(product) for product in products], paging, total)


@products_router.post("", response_model=ProductOut, status_code=201, summary="Create a product")
def create_product(
    payload: ProductCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductOut:
    product = ProductService(session).create(
        actor=actor.login,
        sku=payload.sku,
        description=payload.description,
        category=payload.category,
        uom_id=payload.uom_id,
        retail_price=payload.retail_price,
        lead_time_days=payload.lead_time_days,
        unit_weight_kg=payload.unit_weight_kg,
        unit_volume_m3=payload.unit_volume_m3,
        lot_tracked=payload.lot_tracked,
        lot_policy=payload.lot_policy,
        serial_tracked=payload.serial_tracked,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = ProductOut.model_validate(product)
    headers = etag_headers(product.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@products_router.get(
    "/{product_id}",
    response_model=ProductOut,
    summary="Get one product",
    responses={404: {"description": "Product not found."}},
)
def get_product(
    product_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
) -> ProductOut:
    product = ProductService(session).get(product_id)
    response.headers.update(etag_headers(product.version))
    return ProductOut.model_validate(product)


@products_router.patch(
    "/{product_id}",
    response_model=ProductOut,
    summary="Update a product",
    responses={404: {"description": "Product not found."}},
)
def update_product(
    product_id: uuid.UUID,
    payload: ProductUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductOut:
    service = ProductService(session)
    product = service.get(product_id)
    require_if_match(request, product.version)
    product = service.update(
        actor=actor.login,
        product_id=product_id,
        sku=payload.sku,
        description=payload.description,
        category=payload.category,
        uom_id=payload.uom_id,
        retail_price=payload.retail_price,
        lead_time_days=payload.lead_time_days,
        unit_weight_kg=payload.unit_weight_kg,
        unit_volume_m3=payload.unit_volume_m3,
        lot_tracked=payload.lot_tracked,
        lot_policy=payload.lot_policy,
        serial_tracked=payload.serial_tracked,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = ProductOut.model_validate(product)
    headers = etag_headers(product.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result
