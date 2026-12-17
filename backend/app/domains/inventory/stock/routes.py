"""Stock engine API routes (feature 07).

Routes only translate HTTP into ``StockPostingService`` calls; the service
is the sole write path for balances and the stock log (X-12). There is no
endpoint that edits a balance, a posted document or a log row directly —
corrections post a reversal (P2I-18).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    Page,
    PageMeta,
    PaginationParams,
    PermissionScope,
    pagination,
    request_id,
    require_any_permission,
    require_authenticated,
    require_idempotency,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import PermissionDeniedError
from app.domains.finance.dimensions.models import (
    Dimension,
    DimensionValue,
    read_dimension_map,
)
from app.domains.inventory.stock.models import StockDocument
from app.domains.inventory.stock.schemas import (
    BalanceOut,
    StockAdjustmentRequest,
    StockDimensionOut,
    StockDocumentLineOut,
    StockDocumentOut,
    StockLogOut,
    StockMovementRequest,
    StockTransferRequest,
    ValuationOut,
    ValuationRowOut,
)
from app.domains.inventory.stock.services import (
    CAPACITY_OVERRIDE_PERMISSION,
    LOT_OVERRIDE_PERMISSION,
    AdjustmentLine,
    MovementLine,
    StockPostingService,
)

router = APIRouter(prefix="/stock", tags=["inventory"])

_VIEW = "inventory:stock:view"
_POST = "inventory:stock:post"
_ADJUST = "inventory:stock:adjust"


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _require_capacity_override(actor: ActorContext, requested: bool) -> None:
    """A capacity override needs the explicit permission scope (P2I-25)."""

    if requested and not actor.has_permission(CAPACITY_OVERRIDE_PERMISSION):
        raise PermissionDeniedError(
            "You do not have permission to override location capacity.",
            details={"required_scope": CAPACITY_OVERRIDE_PERMISSION},
        )


def _require_lot_override(actor: ActorContext, requested: bool) -> None:
    """Issuing a blocked lot needs the supervisor override scope (P2I-32)."""

    if requested and not actor.has_permission(LOT_OVERRIDE_PERMISSION):
        raise PermissionDeniedError(
            "You do not have permission to issue expired or blocked lots.",
            details={"required_scope": LOT_OVERRIDE_PERMISSION},
        )


def _movement_lines(payload: StockMovementRequest | StockTransferRequest) -> list[MovementLine]:
    return [
        MovementLine(
            product_id=line.product_id,
            quantity=line.quantity,
            location_id=line.location_id,
            source_location_id=line.source_location_id,
            destination_location_id=line.destination_location_id,
            unit_cost=line.unit_cost,
            lot_id=line.lot_id,
            lot_number=line.lot_number,
            expiry_date=line.expiry_date,
            serial_number=line.serial_number,
            supplier_id=line.supplier_id,
            received_date=line.received_date,
            dimensions=line.dimensions,
        )
        for line in payload.lines
    ]


def _resolved_line_dimensions(
    document: StockDocument, session: Session
) -> list[list[StockDimensionOut]]:
    """Resolve every line's stored dimension map in bulk, ordered by codes."""

    parsed_maps: list[dict[uuid.UUID, uuid.UUID]] = []
    value_ids: set[uuid.UUID] = set()
    for line in document.lines:
        parsed: dict[uuid.UUID, uuid.UUID] = {}
        for raw_dimension_id, raw_value_id in read_dimension_map(line).items():
            try:
                dimension_id = uuid.UUID(raw_dimension_id)
                value_id = uuid.UUID(raw_value_id)
            except (TypeError, ValueError):
                continue
            parsed[dimension_id] = value_id
            value_ids.add(value_id)
        parsed_maps.append(parsed)
    if not value_ids:
        return [[] for _ in document.lines]
    rows = session.execute(
        select(DimensionValue, Dimension)
        .join(Dimension, Dimension.id == DimensionValue.dimension_id)
        .where(DimensionValue.id.in_(value_ids))
    ).all()
    resolved_by_value = {value.id: (value, dimension) for value, dimension in rows}
    resolved_lines: list[list[StockDimensionOut]] = []
    for parsed in parsed_maps:
        entries: list[StockDimensionOut] = []
        for dimension_id, value_id in parsed.items():
            pair = resolved_by_value.get(value_id)
            if pair is None:
                continue
            value, dimension = pair
            if dimension.id != dimension_id:
                continue
            entries.append(
                StockDimensionOut(
                    dimension_id=dimension.id,
                    dimension_code=dimension.code,
                    dimension_name=dimension.name,
                    value_id=value.id,
                    value_code=value.code,
                    value_name=value.name,
                )
            )
        entries.sort(key=lambda entry: (entry.dimension_code, entry.value_code))
        resolved_lines.append(entries)
    return resolved_lines


def _source_document_number(document: StockDocument, session: Session) -> str | None:
    """Resolve the originating business document number for a lineage pair."""

    if not document.source_type or not document.source_id:
        return None
    try:
        source_id = uuid.UUID(document.source_id)
    except (TypeError, ValueError):
        return None
    if document.source_type == "GOODS_RECEIPT":
        from app.domains.purchasing.receiving.models import GoodsReceipt

        return session.execute(
            select(GoodsReceipt.document_number).where(GoodsReceipt.id == source_id)
        ).scalar_one_or_none()
    if document.source_type == "SHIPMENT":
        from app.domains.sales.fulfilment.models import Shipment

        return session.execute(
            select(Shipment.document_number).where(Shipment.id == source_id)
        ).scalar_one_or_none()
    if document.source_type == "STOCK_COUNT":
        from app.domains.inventory.counts.models import StockCount

        return session.execute(
            select(StockCount.document_number).where(StockCount.id == source_id)
        ).scalar_one_or_none()
    return None


def _stock_document_out(document: StockDocument, session: Session) -> StockDocumentOut:
    resolved_dimensions = _resolved_line_dimensions(document, session)
    lines = [
        StockDocumentLineOut(
            id=line.id,
            line_number=line.line_number,
            product_id=line.product_id,
            source_location_id=line.source_location_id,
            destination_location_id=line.destination_location_id,
            quantity=line.quantity,
            counted_quantity=line.counted_quantity,
            unit_cost=line.unit_cost,
            lot_id=line.lot_id,
            dimensions=resolved_dimensions[index],
        )
        for index, line in enumerate(document.lines)
    ]
    return StockDocumentOut(
        id=document.id,
        document_number=document.document_number,
        document_type=document.document_type,
        status=document.status,
        warehouse_id=document.warehouse_id,
        source_type=document.source_type,
        source_id=document.source_id,
        source_document_number=_source_document_number(document, session),
        reason=document.reason,
        reverses_id=document.reverses_id,
        reversed_by_id=document.reversed_by_id,
        journal_entry_id=document.journal_entry_id,
        version=document.version,
        created_by=document.created_by,
        created_at=document.created_at,
        updated_at=document.updated_at,
        lines=lines,
    )


@router.get("/balances", response_model=Page[BalanceOut], summary="List stock balances")
def list_balances(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    location_id: Annotated[uuid.UUID | None, Query()] = None,
    negative_only: Annotated[bool, Query()] = False,
) -> Page[BalanceOut]:
    rows, total = StockPostingService(session).list_balances(
        product_id=product_id,
        warehouse_id=warehouse_id,
        location_id=location_id,
        negative_only=negative_only,
        offset=paging.offset,
        limit=paging.limit,
    )
    return _page(
        [
            BalanceOut(
                product_id=row.product_id,
                sku=row.sku,
                product_name=row.product_name,
                warehouse_id=row.warehouse_id,
                warehouse_code=row.warehouse_code,
                location_id=row.location_id,
                location_code=row.location_code,
                location_type=row.location_type,
                on_hand=row.on_hand,
                allocated=row.allocated,
                available=row.available,
            )
            for row in rows
        ],
        paging,
        total,
    )


@router.post(
    "/movements",
    response_model=StockDocumentOut,
    status_code=201,
    summary="Post a stock movement",
)
def post_movement(
    payload: StockMovementRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_POST))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockDocumentOut:
    _require_capacity_override(actor, payload.capacity_override)
    _require_lot_override(actor, payload.lot_override)
    service = StockPostingService(session)
    lines = _movement_lines(payload)
    if payload.movement_type == "IN":
        document = service.post_in(
            actor,
            warehouse_id=payload.warehouse_id,
            lines=lines,
            source_type=payload.source_type,
            source_id=payload.source_id,
            capacity_override=payload.capacity_override,
            request_id=request_id(request),
        )
    elif payload.movement_type == "OUT":
        document = service.post_out(
            actor,
            warehouse_id=payload.warehouse_id,
            lines=lines,
            source_type=payload.source_type,
            source_id=payload.source_id,
            lot_override=payload.lot_override,
            lot_override_reason=payload.lot_override_reason,
            request_id=request_id(request),
        )
    else:
        document = service.post_move(
            actor,
            warehouse_id=payload.warehouse_id,
            lines=lines,
            source_type=payload.source_type,
            source_id=payload.source_id,
            capacity_override=payload.capacity_override,
            request_id=request_id(request),
        )
    result = _stock_document_out(document, session)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.post(
    "/transfers",
    response_model=StockDocumentOut,
    status_code=201,
    summary="Post an inter-warehouse transfer",
)
def post_transfer(
    payload: StockTransferRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_POST))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockDocumentOut:
    _require_capacity_override(actor, payload.capacity_override)
    document = StockPostingService(session).post_move(
        actor,
        warehouse_id=payload.warehouse_id,
        lines=_movement_lines(payload),
        interwarehouse=True,
        source_type=payload.source_type,
        source_id=payload.source_id,
        capacity_override=payload.capacity_override,
        request_id=request_id(request),
    )
    result = _stock_document_out(document, session)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.post(
    "/adjustments",
    response_model=StockDocumentOut,
    status_code=201,
    summary="Post a stock adjustment",
)
def post_adjustment(
    payload: StockAdjustmentRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_ADJUST))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockDocumentOut:
    document = StockPostingService(session).post_adjust(
        actor,
        warehouse_id=payload.warehouse_id,
        lines=[
            AdjustmentLine(
                product_id=line.product_id,
                location_id=line.location_id,
                counted_quantity=line.counted_quantity,
                lot_id=line.lot_id,
                dimensions=line.dimensions,
            )
            for line in payload.lines
        ],
        reason=payload.reason,
        source_type=payload.source_type,
        source_id=payload.source_id,
        request_id=request_id(request),
    )
    result = _stock_document_out(document, session)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get(
    "/documents/{document_id}",
    response_model=StockDocumentOut,
    summary="Get one stock document",
    responses={404: {"description": "Stock document not found."}},
)
def get_document(
    document_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> StockDocumentOut:
    document = StockPostingService(session).get_document(document_id)
    return _stock_document_out(document, session)


@router.post(
    "/documents/{document_id}/reverse",
    response_model=StockDocumentOut,
    status_code=201,
    summary="Reverse a posted stock document",
    responses={404: {"description": "Stock document not found."}},
)
def reverse_document(
    document_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_any_permission(_POST, _ADJUST))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockDocumentOut:
    document = StockPostingService(session).reverse(
        actor,
        document_id,
        request_id=request_id(request),
    )
    result = _stock_document_out(document, session)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get("/log", response_model=Page[StockLogOut], summary="List the stock log")
def list_log(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    location_id: Annotated[uuid.UUID | None, Query()] = None,
    movement_type: Annotated[str | None, Query()] = None,
    date_from: Annotated[datetime | None, Query(alias="from")] = None,
    date_to: Annotated[datetime | None, Query(alias="to")] = None,
) -> Page[StockLogOut]:
    logs, total = StockPostingService(session).list_log(
        product_id=product_id,
        location_id=location_id,
        movement_type=movement_type,
        date_from=date_from,
        date_to=date_to,
        offset=paging.offset,
        limit=paging.limit,
    )
    return _page([StockLogOut.model_validate(log) for log in logs], paging, total)


@router.get("/valuation", response_model=ValuationOut, summary="Value stock at WAC")
def get_valuation(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    as_of: Annotated[date | None, Query()] = None,
) -> ValuationOut:
    report = StockPostingService(session).valuation(warehouse_id=warehouse_id, as_of=as_of)
    return ValuationOut(
        rows=[
            ValuationRowOut(
                product_id=row.product_id,
                sku=row.sku,
                warehouse_id=row.warehouse_id,
                warehouse_code=row.warehouse_code,
                location_id=row.location_id,
                location_code=row.location_code,
                location_type=row.location_type,
                on_hand=row.on_hand,
                allocated=row.allocated,
                wac=row.wac,
                value=row.value,
                negative_quantity=row.negative_quantity,
            )
            for row in report.rows
        ],
        total=report.total,
    )


__all__ = ["router"]
