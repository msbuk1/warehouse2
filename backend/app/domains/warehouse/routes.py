"""Warehouse and location API routes."""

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
from app.domains.warehouse.models import Location, ProductWarehouse
from app.domains.warehouse.schemas import (
    LocationCreateRequest,
    LocationOut,
    LocationUpdateRequest,
    ProductWarehouseCreateRequest,
    ProductWarehouseOut,
    ProductWarehouseUpdateRequest,
    WarehouseCreateRequest,
    WarehouseOut,
    WarehouseUpdateRequest,
)
from app.domains.warehouse.service import (
    UNSET,
    LocationService,
    ProductWarehouseService,
    WarehouseService,
)

warehouses_router = APIRouter(prefix="/warehouses", tags=["warehouse"])
locations_router = APIRouter(prefix="/locations", tags=["warehouse"])
product_warehouses_router = APIRouter(prefix="/product-warehouses", tags=["warehouse"])


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


# --------------------------------------------------------------------------
# Warehouses
# --------------------------------------------------------------------------


@warehouses_router.get("", response_model=Page[WarehouseOut], summary="List warehouses")
def list_warehouses(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("warehouse:warehouse:view"))
    ],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[WarehouseOut]:
    warehouses, total = WarehouseService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page(
        [WarehouseOut.model_validate(warehouse) for warehouse in warehouses],
        paging,
        total,
    )


@warehouses_router.post(
    "", response_model=WarehouseOut, status_code=201, summary="Create a warehouse"
)
def create_warehouse(
    payload: WarehouseCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("warehouse:warehouse:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> WarehouseOut:
    warehouse = WarehouseService(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        address=payload.address,
        goods_in_instructions=payload.goods_in_instructions,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = WarehouseOut.model_validate(warehouse)
    headers = etag_headers(warehouse.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@warehouses_router.get(
    "/{warehouse_id}",
    response_model=WarehouseOut,
    summary="Get one warehouse",
    responses={404: {"description": "Warehouse not found."}},
)
def get_warehouse(
    warehouse_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("warehouse:warehouse:view"))
    ],
) -> WarehouseOut:
    warehouse = WarehouseService(session).get(warehouse_id)
    response.headers.update(etag_headers(warehouse.version))
    return WarehouseOut.model_validate(warehouse)


@warehouses_router.patch(
    "/{warehouse_id}",
    response_model=WarehouseOut,
    summary="Update a warehouse",
    responses={404: {"description": "Warehouse not found."}},
)
def update_warehouse(
    warehouse_id: uuid.UUID,
    payload: WarehouseUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("warehouse:warehouse:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> WarehouseOut:
    service = WarehouseService(session)
    warehouse = service.get(warehouse_id)
    require_if_match(request, warehouse.version)
    warehouse = service.update(
        actor=actor.login,
        warehouse_id=warehouse_id,
        code=payload.code,
        name=payload.name,
        address=payload.address,
        # Null clears it, and leaving it out keeps it.
        goods_in_instructions=(payload.goods_in_instructions or "")
        if "goods_in_instructions" in payload.model_fields_set
        else None,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = WarehouseOut.model_validate(warehouse)
    headers = etag_headers(warehouse.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Locations
# --------------------------------------------------------------------------


@locations_router.get("", response_model=Page[LocationOut], summary="List locations")
def list_locations(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("warehouse:location:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    is_active: Annotated[bool | None, Query()] = None,
    sellable_only: Annotated[bool, Query()] = False,
) -> Page[LocationOut]:
    locations, total = LocationService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        warehouse_id=warehouse_id,
        is_active=is_active,
        sellable_only=sellable_only,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page(
        [LocationOut.model_validate(location) for location in locations],
        paging,
        total,
    )


@locations_router.post("", response_model=LocationOut, status_code=201, summary="Create a location")
def create_location(
    payload: LocationCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("warehouse:location:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> LocationOut:
    location = LocationService(session).create(
        actor=actor.login,
        warehouse_id=payload.warehouse_id,
        code=payload.code,
        name=payload.name,
        zone=payload.zone,
        rack=payload.rack,
        shelf=payload.shelf,
        capacity_weight_kg=payload.capacity_weight_kg,
        capacity_volume_m3=payload.capacity_volume_m3,
        is_virtual=payload.is_virtual,
        location_type=payload.location_type,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = LocationOut.model_validate(location)
    headers = etag_headers(location.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@locations_router.get(
    "/{location_id}",
    response_model=LocationOut,
    summary="Get one location",
    responses={404: {"description": "Location not found."}},
)
def get_location(
    location_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("warehouse:location:view"))],
) -> LocationOut:
    location = LocationService(session).get(location_id)
    response.headers.update(etag_headers(location.version))
    return LocationOut.model_validate(location)


@locations_router.patch(
    "/{location_id}",
    response_model=LocationOut,
    summary="Update a location",
    responses={404: {"description": "Location not found."}},
)
def update_location(
    location_id: uuid.UUID,
    payload: LocationUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("warehouse:location:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> LocationOut:
    service = LocationService(session)
    location = service.get(location_id)
    require_if_match(request, location.version)
    location = service.update(
        actor=actor.login,
        location_id=location_id,
        code=payload.code,
        name=payload.name,
        zone=payload.zone,
        rack=payload.rack,
        shelf=payload.shelf,
        capacity_weight_kg=payload.capacity_weight_kg,
        capacity_volume_m3=payload.capacity_volume_m3,
        is_virtual=payload.is_virtual,
        location_type=payload.location_type,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = LocationOut.model_validate(location)
    headers = etag_headers(location.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Product/warehouse links
# --------------------------------------------------------------------------


def _product_warehouse_out(session: Session, link: ProductWarehouse) -> ProductWarehouseOut:
    """Product/warehouse view with the derived default location code/name."""

    location = (
        session.get(Location, link.default_location_id)
        if link.default_location_id is not None
        else None
    )
    return ProductWarehouseOut.model_validate(link).model_copy(
        update={
            "default_location_code": location.code if location is not None else None,
            "default_location_name": location.name if location is not None else None,
        }
    )


@product_warehouses_router.get(
    "",
    response_model=Page[ProductWarehouseOut],
    summary="List product/warehouse links",
)
def list_product_warehouses(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
) -> Page[ProductWarehouseOut]:
    links, total = ProductWarehouseService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        product_id=product_id,
        warehouse_id=warehouse_id,
    )
    return _page(
        [_product_warehouse_out(session, link) for link in links],
        paging,
        total,
    )


@product_warehouses_router.post(
    "",
    response_model=ProductWarehouseOut,
    status_code=201,
    summary="Link a product to a warehouse",
)
def create_product_warehouse(
    payload: ProductWarehouseCreateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductWarehouseOut:
    link = ProductWarehouseService(session).link(
        actor=actor.login,
        product_id=payload.product_id,
        warehouse_id=payload.warehouse_id,
        allow_negative_stock=payload.allow_negative_stock,
        default_location_id=payload.default_location_id,
        request_id=request_id(request),
    )
    result = _product_warehouse_out(session, link)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@product_warehouses_router.patch(
    "/{link_id}",
    response_model=ProductWarehouseOut,
    summary="Update a product/warehouse link",
    responses={404: {"description": "Product/warehouse link not found."}},
)
def update_product_warehouse(
    link_id: uuid.UUID,
    payload: ProductWarehouseUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductWarehouseOut:
    service = ProductWarehouseService(session)
    link = service.get(link_id)
    require_if_match(request, link.version)
    link = service.update(
        actor=actor.login,
        link_id=link_id,
        allow_negative_stock=payload.allow_negative_stock,
        default_location_id=(
            payload.default_location_id
            if "default_location_id" in payload.model_fields_set
            else UNSET
        ),
        request_id=request_id(request),
    )
    result = _product_warehouse_out(session, link)
    headers = etag_headers(link.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result
