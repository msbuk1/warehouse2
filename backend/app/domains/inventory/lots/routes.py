"""Lot, serial and traceability API routes (feature 08).

Routes only translate HTTP into ``LotService`` calls for the lot master and
into ``StockPostingService`` (via the stock routes) for quantities; this
module never writes balances. Every route declares its ``inventory:lot:*``
scope (deny by default, X-13/X-14).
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
from app.domains.inventory.lots.schemas import (
    LotBalanceOut,
    LotCreateRequest,
    LotDetailOut,
    LotOut,
    LotStatusUpdateRequest,
    LotTraceOut,
    ReconciliationOut,
    ReconciliationRowOut,
    TraceDocumentOut,
    TraceMovementOut,
)
from app.domains.inventory.lots.services import LotBalanceRow, LotDetail, LotService

router = APIRouter(prefix="/lots", tags=["inventory"])
serials_router = APIRouter(prefix="/serials", tags=["inventory"])

_VIEW = "inventory:lot:view"
_CREATE = "inventory:lot:create"
_EDIT = "inventory:lot:edit"


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _require_if_match_when_present(request: Request, version: int) -> None:
    if request.headers.get("If-Match") is not None:
        require_if_match(request, version)


def _balance_out(row: LotBalanceRow) -> LotBalanceOut:
    return LotBalanceOut(
        id=row.balance_id,
        lot_id=row.lot_id,
        location_id=row.location_id,
        location_code=row.location_code,
        warehouse_id=row.warehouse_id,
        warehouse_code=row.warehouse_code,
        qty=row.qty,
    )


def _detail_out(detail: LotDetail) -> LotDetailOut:
    return LotDetailOut(
        **LotOut.model_validate(detail.lot).model_dump(),
        balances=[_balance_out(row) for row in detail.balances],
    )


@router.get("", response_model=Page[LotOut], summary="List lots and serials")
def list_lots(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
) -> Page[LotOut]:
    lots, total = LotService(session).list_lots(
        product_id=product_id, status=status, offset=paging.offset, limit=paging.limit
    )
    return _page([LotOut.model_validate(lot) for lot in lots], paging, total)


@router.post("", response_model=LotOut, status_code=201, summary="Create a lot or serial")
def create_lot(
    payload: LotCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> LotOut:
    lot = LotService(session).create_lot(
        actor.login,
        product_id=payload.product_id,
        lot_number=payload.lot_number,
        serial_number=payload.serial_number,
        expiry_date=payload.expiry_date,
        supplier_id=payload.supplier_id,
        received_date=payload.received_date,
        status=payload.status,
        request_id=request_id(request),
    )
    result = LotOut.model_validate(lot)
    headers = etag_headers(lot.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.get(
    "/reconciliation",
    response_model=ReconciliationOut,
    summary="Reconcile lot balances to inventory balances",
)
def reconcile_lots(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
) -> ReconciliationOut:
    report = LotService(session).reconcile(product_id=product_id, warehouse_id=warehouse_id)
    return ReconciliationOut(
        rows=[
            ReconciliationRowOut(
                product_id=row.product_id,
                sku=row.sku,
                location_id=row.location_id,
                location_code=row.location_code,
                inventory_on_hand=row.inventory_on_hand,
                lot_on_hand=row.lot_on_hand,
                difference=row.difference,
            )
            for row in report.rows
        ],
        checked=report.checked,
        mismatches=report.mismatches,
    )


@router.get(
    "/{lot_id}",
    response_model=LotDetailOut,
    summary="Get one lot or serial with balances",
    responses={404: {"description": "Lot not found."}},
)
def get_lot(
    lot_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> LotDetailOut:
    detail = LotService(session).get_lot_detail(lot_id)
    result = _detail_out(detail)
    response.headers.update(etag_headers(detail.lot.version))
    return result


@router.patch(
    "/{lot_id}",
    response_model=LotOut,
    summary="Change a lot status",
    responses={404: {"description": "Lot not found."}},
)
def update_lot_status(
    lot_id: uuid.UUID,
    payload: LotStatusUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> LotOut:
    service = LotService(session)
    lot = service.get_lot(lot_id)
    _require_if_match_when_present(request, lot.version)
    updated = service.update_status(
        actor.login, lot_id, status=payload.status, request_id=request_id(request)
    )
    result = LotOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.get(
    "/{lot_id}/trace",
    response_model=LotTraceOut,
    summary="Trace one lot or serial forward and backward",
    responses={404: {"description": "Lot not found."}},
)
def trace_lot(
    lot_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> LotTraceOut:
    trace = LotService(session).trace_lot(lot_id)
    return LotTraceOut(
        lot=LotOut.model_validate(trace.lot),
        balances=[_balance_out(row) for row in trace.balances],
        documents=[TraceDocumentOut.model_validate(document) for document in trace.documents],
        movements=[
            TraceMovementOut(
                id=row.log.id,
                movement_type=row.log.movement_type,
                quantity_delta=row.log.quantity_delta,
                location_id=row.log.location_id,
                location_code=row.location_code,
                lot_id=row.log.lot_id,
                stock_document_id=row.log.stock_document_id,
                document_number=row.document_number,
                source_type=row.log.source_type,
                source_id=row.log.source_id,
                unit_cost=row.log.unit_cost,
                created_by=row.log.created_by,
                created_at=row.log.created_at,
            )
            for row in trace.movements
        ],
    )


@serials_router.get(
    "/{serial}",
    response_model=LotDetailOut,
    summary="Look up one serialised unit by serial number",
    responses={
        404: {"description": "Serial number not found."},
        409: {"description": "Serial number exists for more than one product."},
    },
)
def get_serial(
    serial: str,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    product_id: Annotated[uuid.UUID | None, Query()] = None,
) -> LotDetailOut:
    detail = LotService(session).get_by_serial(serial, product_id=product_id)
    return _detail_out(detail)


__all__ = ["router", "serials_router"]
