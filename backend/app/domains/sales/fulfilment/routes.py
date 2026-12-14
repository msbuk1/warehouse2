"""Allocation and shipment API routes (feature 16, O2C-18..28).

Routes only translate HTTP into ``AllocationService`` / ``ShipmentService``
calls (X-12). Every write requires an Idempotency-Key; detail reads carry an
ETag from the shipment/order version (X-11). Permissions:
``sales:allocation:view/allocate/release`` for allocations,
``sales:shipment:create/view`` (pre-existing catalogue scopes) plus
``warehouse:pick:execute`` for pick/pack and ``warehouse:ship:dispatch`` for
dispatch.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Body, Depends, Query, Request, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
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
from app.domains.sales.fulfilment.models import (
    SalesOrderAllocation,
    Shipment,
)
from app.domains.sales.fulfilment.schemas import (
    AllocationLineResultOut,
    AllocationOut,
    AllocationPageOut,
    AllocationReleaseRequest,
    AllocationRunOut,
    DispatchRequest,
    PackagesRequest,
    PickRequest,
    ShipmentCreateOut,
    ShipmentCreateRequest,
    ShipmentListOut,
    ShipmentOut,
    ShipmentPageOut,
)
from app.domains.sales.fulfilment.services import (
    AllocationService,
    PackageInput,
    PickInput,
    ShipmentService,
    derived_allocation_state,
)
from app.domains.sales.orders.models import SalesOrder, SalesOrderLine
from app.domains.sales.orders.services import SalesOrderService
from app.domains.warehouse.models import Location

allocations_router = APIRouter(prefix="/sales-orders", tags=["sales-fulfilment"])
router = APIRouter(prefix="/shipments", tags=["sales-fulfilment"])
allocation_actions_router = APIRouter(prefix="/allocations", tags=["sales-fulfilment"])

_VIEW_ALLOC = "sales:allocation:view"
_ALLOCATE = "sales:allocation:allocate"
_RELEASE = "sales:allocation:release"
_CREATE_SHIPMENT = "sales:shipment:create"
_VIEW_SHIPMENT = "sales:shipment:view"
_PICK = "warehouse:pick:execute"
_DISPATCH = "warehouse:ship:dispatch"


# -- presenters ---------------------------------------------------------------------


def _allocation_out(row: SalesOrderAllocation, session: Session) -> AllocationOut:
    line = session.get(SalesOrderLine, row.sales_order_line_id)
    location = session.get(Location, row.location_id)
    return AllocationOut(
        id=row.id,
        sales_order_id=row.sales_order_id,
        sales_order_line_id=row.sales_order_line_id,
        line_number=line.line_number if line is not None else None,
        product_id=row.product_id,
        warehouse_id=row.warehouse_id,
        location_id=row.location_id,
        location_code=location.code if location is not None else None,
        lot_id=row.lot_id,
        lot_number=row.lot_number,
        serial_number=row.serial_number,
        quantity=row.quantity,
        state=row.state,
        line_allocation_state=derived_allocation_state(line) if line is not None else None,
        created_by=row.created_by,
        created_at=row.created_at,
        released_at=row.released_at,
        released_by=row.released_by,
        fulfilled_at=row.fulfilled_at,
        fulfilled_by=row.fulfilled_by,
    )


def _shipment_out(shipment: Shipment) -> ShipmentOut:
    return ShipmentOut.model_validate(shipment)


def _complete[ResultT: BaseModel](
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    result: ResultT,
    status_code: int,
    *,
    version: int | None = None,
) -> ResultT:
    headers = etag_headers(version) if version is not None else {}
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    response.headers.update(headers)
    return result


# -- allocation worklist / commands ---------------------------------------------------


@allocations_router.get(
    "/{sales_order_id}/allocations",
    response_model=AllocationPageOut,
    summary="List a sales order's allocations (worklist)",
    responses={404: {"description": "Sales order not found."}},
)
def list_allocations(
    sales_order_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW_ALLOC))],
) -> AllocationPageOut:
    # 404 when the order does not exist (the worklist is order-scoped).
    SalesOrderService(session).get(sales_order_id)
    rows = AllocationService(session).list_for_order(sales_order_id)
    total = len(rows)
    page = rows[paging.offset : paging.offset + paging.limit]
    return AllocationPageOut(
        data=[_allocation_out(row, session) for row in page],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@allocations_router.post(
    "/{sales_order_id}/allocate",
    response_model=AllocationRunOut,
    summary="Allocate a sales order's outstanding stock lines",
    responses={404: {"description": "Sales order not found."}},
)
def allocate_sales_order(
    sales_order_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_ALLOCATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[AllocationReleaseRequest | None, Body()] = None,
) -> AllocationRunOut:
    _ = payload
    outcome = AllocationService(session).allocate_for_order(
        actor, sales_order_id, request_id=request_id(request)
    )
    order = SalesOrderService(session).get(sales_order_id)
    result = AllocationRunOut(
        sales_order_id=sales_order_id,
        version=order.version,
        results=[
            AllocationLineResultOut(
                line_id=res.line_id,
                line_number=res.line_number,
                requested_quantity=res.requested_quantity,
                allocated_quantity=res.allocated_quantity,
                shortfall_quantity=res.shortfall_quantity,
            )
            for res in outcome.results
        ],
    )
    return _complete(idempotency, session, response, result, 200, version=order.version)


@allocation_actions_router.post(
    "/{allocation_id}/release",
    response_model=AllocationOut,
    summary="Release one allocation back to available stock",
    responses={404: {"description": "Allocation not found."}},
)
def release_allocation(
    allocation_id: uuid.UUID,
    payload: AllocationReleaseRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RELEASE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> AllocationOut:
    _ = payload
    allocation = AllocationService(session).release(
        actor, allocation_id, request_id=request_id(request)
    )
    order = session.get(SalesOrder, allocation.sales_order_id)
    version = order.version if order is not None else None
    result = _allocation_out(allocation, session)
    return _complete(idempotency, session, response, result, 200, version=version)


# -- shipments ------------------------------------------------------------------------


@router.post(
    "",
    response_model=ShipmentCreateOut,
    status_code=201,
    summary="Create shipment(s) from a sales order's active allocations",
)
def create_shipment(
    payload: ShipmentCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE_SHIPMENT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ShipmentCreateOut:
    shipments = ShipmentService(session).create_shipments_for_order(
        actor,
        payload.sales_order_id,
        warehouse_id=payload.warehouse_id,
        request_id=request_id(request),
    )
    result = ShipmentCreateOut(data=[_shipment_out(row) for row in shipments])
    return _complete(
        idempotency,
        session,
        response,
        result,
        201,
        version=shipments[0].version if shipments else None,
    )


@router.get("", response_model=ShipmentPageOut, summary="List shipments")
def list_shipments(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW_SHIPMENT))],
    sales_order_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
) -> ShipmentPageOut:
    rows, total = ShipmentService(session).list_shipments(
        offset=paging.offset,
        limit=paging.limit,
        sales_order_id=sales_order_id,
        warehouse_id=warehouse_id,
        status=status,
        search=search,
        sort=paging.sort,
    )
    return ShipmentPageOut(
        data=[ShipmentListOut.model_validate(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.get(
    "/{shipment_id}",
    response_model=ShipmentOut,
    summary="Get one shipment",
    responses={404: {"description": "Shipment not found."}},
)
def get_shipment(
    shipment_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW_SHIPMENT))],
) -> ShipmentOut:
    shipment = ShipmentService(session).get(shipment_id)
    response.headers.update(etag_headers(shipment.version))
    return _shipment_out(shipment)


@router.post(
    "/{shipment_id}/pick",
    response_model=ShipmentOut,
    summary="Record picked quantities (short-picks release the remainder)",
    responses={404: {"description": "Shipment not found."}},
)
def record_pick(
    shipment_id: uuid.UUID,
    payload: PickRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_PICK))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ShipmentOut:
    shipment = ShipmentService(session).record_pick(
        actor,
        shipment_id,
        [
            PickInput(
                shipment_line_id=line.shipment_line_id,
                quantity_picked=line.quantity_picked,
                short_pick_reason=line.short_pick_reason,
                barcode=line.barcode,
            )
            for line in payload.lines
        ],
        request_id=request_id(request),
    )
    return _complete(
        idempotency, session, response, _shipment_out(shipment), 200, version=shipment.version
    )


@router.post(
    "/{shipment_id}/packages",
    response_model=ShipmentOut,
    summary="Register packages on a shipment",
    responses={404: {"description": "Shipment not found."}},
)
def register_packages(
    shipment_id: uuid.UUID,
    payload: PackagesRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_PICK))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ShipmentOut:
    shipment = ShipmentService(session).register_packages(
        actor,
        shipment_id,
        [
            PackageInput(
                weight_kg=package.weight_kg,
                length_m=package.length_m,
                width_m=package.width_m,
                height_m=package.height_m,
                dimensions_text=package.dimensions_text,
            )
            for package in payload.packages
        ],
        request_id=request_id(request),
    )
    return _complete(
        idempotency, session, response, _shipment_out(shipment), 200, version=shipment.version
    )


@router.post(
    "/{shipment_id}/dispatch",
    response_model=ShipmentOut,
    summary="Dispatch a shipment (Stock OUT + COGS journal)",
    responses={404: {"description": "Shipment not found."}},
)
def dispatch_shipment(
    shipment_id: uuid.UUID,
    payload: DispatchRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DISPATCH))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ShipmentOut:
    shipment = ShipmentService(session).dispatch(
        actor,
        shipment_id,
        carrier=payload.carrier,
        tracking_number=payload.tracking_number,
        dispatch_date=payload.dispatch_date,
        request_id=request_id(request),
    )
    return _complete(
        idempotency, session, response, _shipment_out(shipment), 200, version=shipment.version
    )


__all__ = ["allocation_actions_router", "allocations_router", "router"]
