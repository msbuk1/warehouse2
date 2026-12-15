"""Stock-count API routes (feature 20).

Routes translate HTTP into ``StockCountService`` calls only. Every session
and line payload goes through the single blind presenter below
(``_session_out`` / ``_line_out``): while the actor lacks
``inventory:count:approve`` and the session has not been submitted,
``snapshot_qty`` and every frozen variance figure are null, so counters
count blind. Approvers see the snapshot, and everyone sees it after
submission (``submitted_at`` set). All writes require an idempotency key;
session transitions (PATCH/start/submit/approve/reject/cancel/post)
require ``If-Match``.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import select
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
    require_reauthentication,
)
from app.core.config import Settings
from app.core.db import get_db
from app.domains.catalog.models import Product
from app.domains.identity.schemas import ApprovalOut
from app.domains.inventory.counts.models import StockCount, StockCountLine
from app.domains.inventory.counts.schemas import (
    StockCountCancelRequest,
    StockCountCreateRequest,
    StockCountDecisionRequest,
    StockCountLineAddRequest,
    StockCountLineOut,
    StockCountLinePutRequest,
    StockCountOut,
    StockCountPatchRequest,
    StockCountPostRequest,
    StockCountSubmitRequest,
)
from app.domains.inventory.counts.services import (
    APPROVE_PERMISSION,
    CANCEL_PERMISSION,
    CREATE_PERMISSION,
    EXECUTE_PERMISSION,
    UNSET,
    VIEW_PERMISSION,
    StockCountService,
)
from app.domains.inventory.lots.models import InventoryLot
from app.domains.warehouse.models import Location, Warehouse

router = APIRouter(prefix="/stock-counts", tags=["stock-counts"])

_EDIT = "inventory:count:edit"


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _service(session: Session, request: Request) -> StockCountService:
    return StockCountService(session, _settings(request))


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _show_snapshot(actor: ActorContext, row: StockCount) -> bool:
    """The one blind rule: approvers, or anyone once the session is submitted."""

    return actor.has_permission(APPROVE_PERMISSION) or row.submitted_at is not None


def _session_out(
    row: StockCount,
    actor: ActorContext,
    *,
    counted: int = 0,
    blank: int = 0,
    warehouse_code: str | None = None,
    skipped_blank_line_ids: list[uuid.UUID] | None = None,
) -> StockCountOut:
    """Single blind presenter for every stock-count session payload."""

    show = _show_snapshot(actor, row)
    return StockCountOut(
        id=row.id,
        document_number=row.document_number,
        warehouse_id=row.warehouse_id,
        warehouse_code=warehouse_code,
        status=row.status,
        scope_location_ids=[uuid.UUID(value) for value in row.scope_location_ids or []],
        scope_product_ids=(
            [uuid.UUID(value) for value in row.scope_product_ids]
            if row.scope_product_ids is not None
            else None
        ),
        snapshot_at=row.snapshot_at,
        submitted_at=row.submitted_at,
        approval_id=row.approval_id,
        stock_document_id=row.stock_document_id,
        variance_value_at_submit=row.variance_value_at_submit if show else None,
        counted_line_count=counted,
        blank_line_count=blank,
        skipped_blank_line_ids=skipped_blank_line_ids or [],
        cancelled_by=row.cancelled_by,
        cancelled_by_user_id=row.cancelled_by_user_id,
        cancelled_at=row.cancelled_at,
        cancellation_reason=row.cancellation_reason,
        version=row.version,
        created_by=row.created_by,
        created_by_user_id=row.created_by_user_id,
        updated_by=row.updated_by,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _line_out(
    line: StockCountLine,
    session_row: StockCount,
    actor: ActorContext,
    *,
    product_sku: str | None = None,
    product_description: str | None = None,
    location_code: str | None = None,
    lot_number: str | None = None,
    serial_number: str | None = None,
) -> StockCountLineOut:
    """Single blind presenter for every stock-count line payload."""

    show = _show_snapshot(actor, session_row)
    return StockCountLineOut(
        id=line.id,
        stock_count_id=line.stock_count_id,
        product_id=line.product_id,
        product_sku=product_sku,
        product_description=product_description,
        location_id=line.location_id,
        location_code=location_code,
        lot_id=line.lot_id,
        lot_number=lot_number,
        serial_number=serial_number,
        snapshot_qty=line.snapshot_qty if show else None,
        counted_quantity=line.counted_quantity,
        note=line.note,
        counted_by=line.counted_by,
        counted_by_user_id=line.counted_by_user_id,
        counted_at=line.counted_at,
        expected_at_submit=line.expected_at_submit if show else None,
        variance_at_submit=line.variance_at_submit if show else None,
        variance_value_at_submit=line.variance_value_at_submit if show else None,
        expected_at_posting=line.expected_at_posting if show else None,
        variance_at_posting=line.variance_at_posting if show else None,
        allocated_at_submit=line.allocated_at_submit,
        allocated_exceeds_counted=(
            line.allocated_at_submit is not None
            and line.counted_quantity is not None
            and line.allocated_at_submit > line.counted_quantity
        ),
        version=line.version,
        created_at=line.created_at,
        updated_at=line.updated_at,
    )


def _warehouse_codes(session: Session, rows: list[StockCount]) -> dict[uuid.UUID, str]:
    ids = {row.warehouse_id for row in rows}
    if not ids:
        return {}
    return {
        warehouse.id: warehouse.code
        for warehouse in session.execute(select(Warehouse).where(Warehouse.id.in_(list(ids))))
        .scalars()
        .all()
    }


def _line_labels(
    session: Session, lines: list[StockCountLine]
) -> dict[uuid.UUID, tuple[str | None, str | None, str | None, str | None, str | None]]:
    """Map line id -> (sku, description, location_code, lot_number, serial_number)."""

    product_ids = {line.product_id for line in lines}
    location_ids = {line.location_id for line in lines}
    lot_ids = {line.lot_id for line in lines if line.lot_id is not None}
    products: dict[uuid.UUID, Product] = {}
    if product_ids:
        products = {
            product.id: product
            for product in session.execute(select(Product).where(Product.id.in_(list(product_ids))))
            .scalars()
            .all()
        }
    locations: dict[uuid.UUID, Location] = {}
    if location_ids:
        locations = {
            location.id: location
            for location in session.execute(
                select(Location).where(Location.id.in_(list(location_ids)))
            )
            .scalars()
            .all()
        }
    lots: dict[uuid.UUID, InventoryLot] = {}
    if lot_ids:
        lots = {
            lot.id: lot
            for lot in session.execute(
                select(InventoryLot).where(InventoryLot.id.in_(list(lot_ids)))
            )
            .scalars()
            .all()
        }
    labels: dict[uuid.UUID, tuple[str | None, str | None, str | None, str | None, str | None]] = {}
    for line in lines:
        product = products.get(line.product_id)
        location = locations.get(line.location_id)
        lot = lots.get(line.lot_id) if line.lot_id is not None else None
        labels[line.id] = (
            product.sku if product is not None else None,
            product.description if product is not None else None,
            location.code if location is not None else None,
            lot.lot_number if lot is not None else None,
            lot.serial_number if lot is not None else None,
        )
    return labels


def _present_line(
    session: Session,
    line: StockCountLine,
    session_row: StockCount,
    actor: ActorContext,
) -> StockCountLineOut:
    labels = _line_labels(session, [line])[line.id]
    return _line_out(
        line,
        session_row,
        actor,
        product_sku=labels[0],
        product_description=labels[1],
        location_code=labels[2],
        lot_number=labels[3],
        serial_number=labels[4],
    )


def _present_session(
    session: Session,
    row: StockCount,
    actor: ActorContext,
    service: StockCountService,
    *,
    skipped_blank_line_ids: list[uuid.UUID] | None = None,
) -> StockCountOut:
    counts = service.line_counts([row.id]).get(row.id, (0, 0))
    codes = _warehouse_codes(session, [row])
    return _session_out(
        row,
        actor,
        counted=counts[0],
        blank=counts[1],
        warehouse_code=codes.get(row.warehouse_id),
        skipped_blank_line_ids=skipped_blank_line_ids,
    )


def _complete_session(
    response: Response,
    idempotency: IdempotencyContext,
    result: StockCountOut,
    *,
    status_code: int = 200,
) -> None:
    headers = etag_headers(result.version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    response.headers.update(headers)


# ---------------------------------------------------------------------------
# Sessions
# ---------------------------------------------------------------------------


@router.post(
    "",
    response_model=StockCountOut,
    status_code=201,
    summary="Create a stock count (DRAFT)",
)
def create_stock_count(
    payload: StockCountCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(CREATE_PERMISSION))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockCountOut:
    service = _service(session, request)
    row = service.create(
        actor,
        warehouse_id=payload.warehouse_id,
        scope_location_ids=payload.scope_location_ids,
        scope_product_ids=payload.scope_product_ids,
        request_id=request_id(request),
    )
    result = _present_session(session, row, actor, service)
    _complete_session(response, idempotency, result, status_code=201)
    session.commit()
    return result


@router.get("", response_model=Page[StockCountOut], summary="List stock counts")
def list_stock_counts(
    session: Annotated[Session, Depends(get_db)],
    request: Request,
    paging: Annotated[PaginationParams, Depends(pagination)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(VIEW_PERMISSION))],
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query(max_length=20)] = None,
) -> Page[StockCountOut]:
    service = _service(session, request)
    rows, total = service.list_sessions(
        actor=actor,
        offset=paging.offset,
        limit=paging.limit,
        warehouse_id=warehouse_id,
        status=status,
    )
    session.commit()
    counts = service.line_counts([row.id for row in rows])
    codes = _warehouse_codes(session, rows)
    return _page(
        [
            _session_out(
                row,
                actor,
                counted=counts.get(row.id, (0, 0))[0],
                blank=counts.get(row.id, (0, 0))[1],
                warehouse_code=codes.get(row.warehouse_id),
            )
            for row in rows
        ],
        paging,
        total,
    )


@router.get(
    "/{session_id}",
    response_model=StockCountOut,
    summary="Get one stock count (syncs any pending approval first)",
    responses={404: {"description": "Stock count not found."}},
)
def get_stock_count(
    session_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(VIEW_PERMISSION))],
) -> StockCountOut:
    service = _service(session, request)
    service.sync_approval_state(actor, session_id, request_id=request_id(request))
    session.commit()
    row = service.get(session_id)
    result = _present_session(session, row, actor, service)
    response.headers.update(etag_headers(row.version))
    return result


@router.patch(
    "/{session_id}",
    response_model=StockCountOut,
    summary="Update DRAFT scope",
    responses={404: {"description": "Stock count not found."}},
)
def patch_stock_count(
    session_id: uuid.UUID,
    payload: StockCountPatchRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockCountOut:
    service = _service(session, request)
    existing = service.get(session_id)
    require_if_match(request, existing.version)
    fields = payload.model_fields_set
    row = service.patch(
        actor,
        session_id,
        warehouse_id=payload.warehouse_id if "warehouse_id" in fields else UNSET,
        scope_location_ids=(
            payload.scope_location_ids if "scope_location_ids" in fields else UNSET
        ),
        scope_product_ids=(payload.scope_product_ids if "scope_product_ids" in fields else UNSET),
        request_id=request_id(request),
    )
    result = _present_session(session, row, actor, service)
    _complete_session(response, idempotency, result)
    session.commit()
    return result


@router.post(
    "/{session_id}/start",
    response_model=StockCountOut,
    summary="Start counting (takes the snapshot)",
    responses={404: {"description": "Stock count not found."}},
)
def start_stock_count(
    session_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(EXECUTE_PERMISSION))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockCountOut:
    service = _service(session, request)
    existing = service.get(session_id)
    require_if_match(request, existing.version)
    row = service.start(actor, session_id, request_id=request_id(request))
    result = _present_session(session, row, actor, service)
    _complete_session(response, idempotency, result)
    session.commit()
    return result


# ---------------------------------------------------------------------------
# Lines
# ---------------------------------------------------------------------------


@router.get(
    "/{session_id}/lines",
    response_model=Page[StockCountLineOut],
    summary="List count lines (blind while counting)",
    responses={404: {"description": "Stock count not found."}},
)
def list_stock_count_lines(
    session_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(VIEW_PERMISSION))],
    location_id: Annotated[uuid.UUID | None, Query()] = None,
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    lot_id: Annotated[uuid.UUID | None, Query()] = None,
    counted: Annotated[str | None, Query()] = None,
) -> Page[StockCountLineOut]:
    service = _service(session, request)
    session_row = service.sync_approval_state(actor, session_id, request_id=request_id(request))
    session.commit()
    rows, total = service.list_lines(
        session_id,
        offset=paging.offset,
        limit=paging.limit,
        location_id=location_id,
        product_id=product_id,
        lot_id=lot_id,
        counted=counted,
    )
    labels = _line_labels(session, rows)
    return _page(
        [
            _line_out(
                line,
                session_row,
                actor,
                product_sku=labels[line.id][0],
                product_description=labels[line.id][1],
                location_code=labels[line.id][2],
                lot_number=labels[line.id][3],
                serial_number=labels[line.id][4],
            )
            for line in rows
        ],
        paging,
        total,
    )


@router.put(
    "/{session_id}/lines/{line_id}",
    response_model=StockCountLineOut,
    summary="Enter a counted quantity",
    responses={404: {"description": "Stock count line not found."}},
)
def put_stock_count_line(
    session_id: uuid.UUID,
    line_id: uuid.UUID,
    payload: StockCountLinePutRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(EXECUTE_PERMISSION))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockCountLineOut:
    service = _service(session, request)
    line = service.save_line(
        actor,
        session_id,
        line_id,
        counted_quantity=payload.counted_quantity,
        note=payload.note if "note" in payload.model_fields_set else UNSET,
        request_id=request_id(request),
    )
    session_row = service.get(session_id)
    result = _present_line(session, line, session_row, actor)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.post(
    "/{session_id}/lines",
    response_model=StockCountLineOut,
    status_code=201,
    summary="Add a found-stock line (snapshot zero)",
    responses={404: {"description": "Stock count not found."}},
)
def add_stock_count_line(
    session_id: uuid.UUID,
    payload: StockCountLineAddRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(EXECUTE_PERMISSION))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockCountLineOut:
    service = _service(session, request)
    line = service.add_line(
        actor,
        session_id,
        product_id=payload.product_id,
        location_id=payload.location_id,
        lot_id=payload.lot_id,
        counted_quantity=payload.counted_quantity,
        note=payload.note,
        request_id=request_id(request),
    )
    session_row = service.get(session_id)
    result = _present_line(session, line, session_row, actor)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


# ---------------------------------------------------------------------------
# Submit / decide / cancel / post
# ---------------------------------------------------------------------------


@router.post(
    "/{session_id}/submit",
    response_model=StockCountOut,
    summary="Submit counted lines for approval",
    responses={404: {"description": "Stock count not found."}},
)
def submit_stock_count(
    session_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(EXECUTE_PERMISSION))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: StockCountSubmitRequest | None = None,
) -> StockCountOut:
    service = _service(session, request)
    existing = service.get(session_id)
    require_if_match(request, existing.version)
    row = service.submit(
        actor,
        session_id,
        reason=payload.reason if payload is not None else None,
        request_id=request_id(request),
    )
    result = _present_session(session, row, actor, service)
    _complete_session(response, idempotency, result)
    session.commit()
    return result


def _decide_stock_count(
    session_id: uuid.UUID,
    payload: StockCountDecisionRequest,
    decision: str,
    response: Response,
    request: Request,
    session: Session,
    actor: ActorContext,
    idempotency: IdempotencyContext,
) -> StockCountOut:
    service = _service(session, request)
    existing = service.get(session_id)
    require_if_match(request, existing.version)
    row = service.decide(
        actor,
        session_id,
        decision=decision,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = _present_session(session, row, actor, service)
    _complete_session(response, idempotency, result)
    session.commit()
    return result


@router.post(
    "/{session_id}/approve",
    response_model=StockCountOut,
    summary="Approve a submitted stock count (re-authenticated)",
    responses={404: {"description": "Stock count not found."}},
)
def approve_stock_count(
    session_id: uuid.UUID,
    payload: StockCountDecisionRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_reauthentication)],
    _permission: Annotated[PermissionScope, Depends(require_permission(APPROVE_PERMISSION))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockCountOut:
    return _decide_stock_count(
        session_id, payload, "APPROVED", response, request, session, actor, idempotency
    )


@router.post(
    "/{session_id}/reject",
    response_model=StockCountOut,
    summary="Reject a submitted stock count (re-authenticated)",
    responses={404: {"description": "Stock count not found."}},
)
def reject_stock_count(
    session_id: uuid.UUID,
    payload: StockCountDecisionRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_reauthentication)],
    _permission: Annotated[PermissionScope, Depends(require_permission(APPROVE_PERMISSION))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockCountOut:
    return _decide_stock_count(
        session_id, payload, "REJECTED", response, request, session, actor, idempotency
    )


@router.post(
    "/{session_id}/cancel",
    response_model=StockCountOut,
    summary="Cancel a stock count before posting",
    responses={404: {"description": "Stock count not found."}},
)
def cancel_stock_count(
    session_id: uuid.UUID,
    payload: StockCountCancelRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(CANCEL_PERMISSION))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> StockCountOut:
    service = _service(session, request)
    existing = service.get(session_id)
    require_if_match(request, existing.version)
    row = service.cancel(actor, session_id, reason=payload.reason, request_id=request_id(request))
    result = _present_session(session, row, actor, service)
    _complete_session(response, idempotency, result)
    session.commit()
    return result


@router.post(
    "/{session_id}/post",
    response_model=StockCountOut,
    summary="Post the approved variance through the stock engine",
    responses={404: {"description": "Stock count not found."}},
)
def post_stock_count(
    session_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(EXECUTE_PERMISSION))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: StockCountPostRequest | None = None,
) -> StockCountOut:
    service = _service(session, request)
    existing = service.get(session_id)
    require_if_match(request, existing.version)
    row = service.post(
        actor,
        session_id,
        reason=payload.reason if payload is not None else None,
        request_id=request_id(request),
    )
    skipped = service.blank_line_ids(session_id)
    result = _present_session(session, row, actor, service, skipped_blank_line_ids=skipped)
    _complete_session(response, idempotency, result)
    session.commit()
    return result


@router.get(
    "/{session_id}/approvals",
    response_model=Page[ApprovalOut],
    summary="Approval history for a stock count",
    responses={404: {"description": "Stock count not found."}},
)
def list_stock_count_approvals(
    session_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(VIEW_PERMISSION))],
) -> Page[ApprovalOut]:
    service = _service(session, request)
    service.sync_approval_state(actor, session_id, request_id=request_id(request))
    session.commit()
    rows, total = service.approvals_history(session_id, offset=paging.offset, limit=paging.limit)
    return _page([ApprovalOut.model_validate(row) for row in rows], paging, total)


__all__ = ["router"]
