"""Planning API routes: policies, forecasts, accuracy and suggestions."""

from __future__ import annotations

import hashlib
import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, File, Query, Request, Response, UploadFile
from fastapi.responses import JSONResponse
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
from app.core.db import get_db
from app.core.errors import ConflictError, UnprocessableError
from app.domains.planning.models import DemandForecast, PlannedPurchaseOrder, ReorderSuggestion
from app.domains.planning.planned_pos import (
    UNSET,
    DbPlannedPoSuppressor,
    PlannedPoLineInput,
    PlannedPoService,
)
from app.domains.planning.schemas import (
    ForecastAccuracyOut,
    ForecastImportOut,
    ForecastImportRejectedOut,
    ForecastOut,
    ForecastRangeOut,
    ForecastRangeRequest,
    ForecastUpdateRequest,
    ForecastUpsertRequest,
    PlannedPoCancelRequest,
    PlannedPoDecideRequest,
    PlannedPoSubmitRequest,
    PlannedPurchaseOrderCreateRequest,
    PlannedPurchaseOrderLineRequest,
    PlannedPurchaseOrderOut,
    PlannedPurchaseOrderUpdateRequest,
    ProductWarehousePolicyOut,
    ProductWarehousePolicyUpdateRequest,
    ReorderSuggestionOut,
    SuggestionConvertedPlannedPoOut,
    SuggestionConvertOut,
    SuggestionConvertRequest,
    SuggestionGenerateOut,
    SuggestionGenerateRequest,
)
from app.domains.planning.service import (
    ForecastService,
    PolicyDerivation,
    ProductWarehousePolicyService,
    SuggestionService,
)
from app.domains.platform.idempotency import (
    IdempotencyConflict,
    IdempotencyInProgress,
    IdempotencyReplay,
    IdempotencyService,
)
from app.domains.purchasing.orders.routes import _detail_out as _po_detail_out
from app.domains.purchasing.orders.schemas import PurchaseOrderOut
from app.domains.warehouse.models import ProductWarehouse

router = APIRouter(prefix="/planning/policies", tags=["planning"])
forecasts_router = APIRouter(prefix="/planning/forecasts", tags=["planning"])
suggestions_router = APIRouter(prefix="/planning/suggestions", tags=["planning"])
accuracy_router = APIRouter(prefix="/planning/accuracy", tags=["planning"])
planned_pos_router = APIRouter(prefix="/planning/planned-pos", tags=["planning"])


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _policy_out(
    link: ProductWarehouse, derivation: PolicyDerivation | None = None
) -> ProductWarehousePolicyOut:
    """Policy view with derived incomplete flag, effective ROP and actual lead time."""
    updates: dict[str, object] = {
        "is_incomplete": link.planning_method == "MANUAL" and link.reorder_point is None,
    }
    if derivation is not None:
        updates["effective_reorder_point"] = derivation.effective_reorder_point
        updates["rop_flags"] = list(derivation.rop_flags)
        updates["actual_lead_time_days"] = derivation.actual_lead_time_days
    return ProductWarehousePolicyOut.model_validate(link).model_copy(update=updates)


def _derivations(
    session: Session, links: list[ProductWarehouse]
) -> dict[uuid.UUID, PolicyDerivation]:
    return ProductWarehousePolicyService(session).derive_for_links(links)


def _forecast_out(row: DemandForecast) -> ForecastOut:
    return ForecastOut.model_validate(row)


def _suggestion_out(row: ReorderSuggestion) -> ReorderSuggestionOut:
    return ReorderSuggestionOut.model_validate(row).model_copy(
        update={
            "available": row.sellable_on_hand - row.allocated,
            "no_supplier": row.supplier_id is None,
        }
    )


def _planned_service(session: Session, request: Request) -> PlannedPoService:
    return PlannedPoService(session, request.app.state.settings)


def _planned_out(row: PlannedPurchaseOrder) -> PlannedPurchaseOrderOut:
    return PlannedPurchaseOrderOut.model_validate(row)


def _line_inputs(
    lines: list[PlannedPurchaseOrderLineRequest],
) -> list[PlannedPoLineInput]:
    return [
        PlannedPoLineInput(
            product_id=line.product_id,
            quantity=line.quantity,
            required_date=line.required_date,
            estimated_unit_cost=line.estimated_unit_cost,
            find_price="estimated_unit_cost" in line.model_fields_set
            and line.estimated_unit_cost is None,
            notes=line.notes,
            source_suggestion_id=line.source_suggestion_id,
            line_id=line.id,
        )
        for line in lines
    ]


def _reserve_multipart_idempotency(
    request: Request, session: Session, actor: ActorContext, fingerprint_material: bytes
) -> IdempotencyContext:
    """Reserve an idempotency key for a multipart import (ledger pattern).

    FastAPI parses the multipart form before dependencies run, so the raw
    body is gone; the file hash is the equivalent fingerprint material.
    """

    key = request.headers.get("Idempotency-Key")
    if key is None or not key.strip():
        raise UnprocessableError("The Idempotency-Key header is required for this write.")
    service = IdempotencyService(session)
    try:
        reservation = service.reserve(
            key=key,
            method=request.method,
            path=request.url.path,
            query=request.url.query,
            body=fingerprint_material,
            actor_id=actor.user_id,
        )
    except IdempotencyReplay:
        raise
    except IdempotencyConflict as exc:
        raise ConflictError(str(exc)) from exc
    except IdempotencyInProgress as exc:
        raise ConflictError(str(exc)) from exc
    return IdempotencyContext(service=service, record=reservation.record)


# ---------------------------------------------------------------------------
# Policies
# ---------------------------------------------------------------------------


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
    derivations = _derivations(session, list(links))
    return _page([_policy_out(link, derivations.get(link.id)) for link in links], paging, total)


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
    service = ProductWarehousePolicyService(session)
    link = service.get(link_id)
    response.headers.update(etag_headers(link.version))
    return _policy_out(link, _derivations(session, [link]).get(link.id))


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
    values = {field: getattr(payload, field) for field in payload.model_fields_set}
    link = service.update(
        actor=actor.login,
        link_id=link_id,
        values=values,
        request_id=request_id(request),
    )
    result = _policy_out(link, _derivations(session, [link]).get(link.id))
    headers = etag_headers(link.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# ---------------------------------------------------------------------------
# Forecasts
# ---------------------------------------------------------------------------


@forecasts_router.get("", response_model=Page[ForecastOut], summary="List demand forecasts")
def list_forecasts(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("planning:forecast:view"))],
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    period_type: Annotated[str | None, Query(max_length=10)] = None,
    period_start_from: Annotated[date | None, Query()] = None,
    period_start_to: Annotated[date | None, Query()] = None,
) -> Page[ForecastOut]:
    rows, total = ForecastService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        product_id=product_id,
        warehouse_id=warehouse_id,
        period_type=period_type,
        period_start_from=period_start_from,
        period_start_to=period_start_to,
    )
    return _page([_forecast_out(row) for row in rows], paging, total)


@forecasts_router.post(
    "/import",
    response_model=ForecastImportOut,
    status_code=200,
    summary="Import demand forecasts from CSV (partial success)",
)
async def import_forecasts(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("planning:forecast:import"))
    ],
    file: Annotated[UploadFile, File()],
) -> Response:
    content = await file.read()
    fingerprint = b"\x00".join(
        [
            b"forecasts.import",
            (file.filename or "").encode("utf-8"),
            (file.content_type or "").encode("utf-8"),
            hashlib.sha256(content).digest(),
        ]
    )
    idempotency = _reserve_multipart_idempotency(request, session, actor, fingerprint)
    outcome = ForecastService(session).import_csv(
        actor=actor.login, content=content, request_id=request_id(request)
    )
    payload = ForecastImportOut(
        created=outcome.created,
        updated=outcome.updated,
        unchanged=outcome.unchanged,
        rejected=[
            ForecastImportRejectedOut(row=item.row, message=item.message)
            for item in outcome.rejected
        ],
    ).model_dump(mode="json")
    idempotency.complete(status_code=200, body=payload)
    session.commit()
    return JSONResponse(status_code=200, content=payload)


@forecasts_router.post(
    "",
    summary="Create or update a demand forecast",
    responses={404: {"description": "Forecast not found."}},
)
def upsert_forecast(
    payload: ForecastUpsertRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("planning:forecast:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    row, outcome = ForecastService(session).upsert(
        actor=actor.login,
        product_id=payload.product_id,
        warehouse_id=payload.warehouse_id,
        period_type=payload.period_type,
        period_start=payload.period_start,
        quantity=payload.quantity,
        confidence=payload.confidence,
        source=payload.source,
        request_id=request_id(request),
    )
    status_code = 201 if outcome == "created" else 200
    result = _forecast_out(row)
    headers = etag_headers(row.version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    return JSONResponse(
        status_code=status_code, content=result.model_dump(mode="json"), headers=headers
    )


@forecasts_router.post(
    "/range",
    response_model=ForecastRangeOut,
    status_code=200,
    summary="Create or update one demand forecast per period across a range",
)
def upsert_forecast_range(
    payload: ForecastRangeRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("planning:forecast:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    rows, created, updated, unchanged = ForecastService(session).upsert_range(
        actor=actor.login,
        product_id=payload.product_id,
        warehouse_id=payload.warehouse_id,
        period_type=payload.period_type,
        period_start=payload.period_start,
        period_stop=payload.period_stop,
        quantity=payload.quantity,
        confidence=payload.confidence,
        source=payload.source,
        request_id=request_id(request),
    )
    result = ForecastRangeOut(
        periods=len(rows),
        created=created,
        updated=updated,
        unchanged=unchanged,
        forecasts=[_forecast_out(row) for row in rows],
    )
    body = result.model_dump(mode="json")
    idempotency.complete(status_code=200, body=body)
    session.commit()
    return JSONResponse(status_code=200, content=body)


@forecasts_router.get(
    "/{forecast_id}",
    response_model=ForecastOut,
    summary="Get one demand forecast",
    responses={404: {"description": "Demand forecast not found."}},
)
def get_forecast(
    forecast_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("planning:forecast:view"))],
) -> ForecastOut:
    row = ForecastService(session).get(forecast_id)
    response.headers.update(etag_headers(row.version))
    return _forecast_out(row)


@forecasts_router.patch(
    "/{forecast_id}",
    response_model=ForecastOut,
    summary="Update a demand forecast",
    responses={404: {"description": "Demand forecast not found."}},
)
def update_forecast(
    forecast_id: uuid.UUID,
    payload: ForecastUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("planning:forecast:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ForecastOut:
    service = ForecastService(session)
    row = service.get(forecast_id)
    require_if_match(request, row.version)
    values = {field: getattr(payload, field) for field in payload.model_fields_set}
    row, _outcome = service.update(
        actor=actor.login,
        forecast_id=forecast_id,
        values=values,
        request_id=request_id(request),
    )
    result = _forecast_out(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# ---------------------------------------------------------------------------
# Accuracy
# ---------------------------------------------------------------------------


@accuracy_router.get(
    "", response_model=list[ForecastAccuracyOut], summary="Forecast accuracy vs shipments"
)
def forecast_accuracy(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("planning:forecast:view"))],
    period_type: Annotated[str, Query()] = "MONTH",
    period_from: Annotated[date | None, Query()] = None,
    period_to: Annotated[date | None, Query()] = None,
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
) -> list[ForecastAccuracyOut]:
    rows = ForecastService(session).accuracy(
        period_type=period_type,
        period_from=period_from,
        period_to=period_to,
        product_id=product_id,
        warehouse_id=warehouse_id,
    )
    return [
        ForecastAccuracyOut(
            product_id=row.product_id,
            product_code=row.product_code,
            warehouse_id=row.warehouse_id,
            warehouse_code=row.warehouse_code,
            period_type=row.period_type,
            period_start=row.period_start,
            forecast_quantity=row.forecast_quantity,
            actual_quantity=row.actual_quantity,
            accuracy=row.accuracy,
        )
        for row in rows
    ]


# ---------------------------------------------------------------------------
# Suggestions
# ---------------------------------------------------------------------------


@suggestions_router.get(
    "", response_model=Page[ReorderSuggestionOut], summary="List reorder suggestions"
)
def list_suggestions(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("planning:suggestion:view"))
    ],
    status: Annotated[str | None, Query(max_length=20)] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    no_supplier: Annotated[bool | None, Query()] = None,
) -> Page[ReorderSuggestionOut]:
    rows, total = SuggestionService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        status=status,
        warehouse_id=warehouse_id,
        supplier_id=supplier_id,
        no_supplier=no_supplier,
    )
    return _page([_suggestion_out(row) for row in rows], paging, total)


@suggestions_router.post(
    "/generate",
    response_model=SuggestionGenerateOut,
    status_code=200,
    summary="Generate reorder suggestions",
)
def generate_suggestions(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("planning:suggestion:review"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: SuggestionGenerateRequest | None = None,
) -> SuggestionGenerateOut:
    body = payload or SuggestionGenerateRequest()
    summary = SuggestionService(
        session, planned_po_suppressor=DbPlannedPoSuppressor(session)
    ).generate(
        actor=actor.login,
        warehouse_id=body.warehouse_id,
        supplier_id=body.supplier_id,
        request_id=request_id(request),
    )
    result = SuggestionGenerateOut(
        horizon_as_at=summary.horizon_as_at,
        open=summary.open_count,
        suppressed=summary.suppressed_count,
        deleted_stale=summary.deleted_stale,
        skipped_no_rop=summary.skipped_no_rop,
    )
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@suggestions_router.post(
    "/{suggestion_id}/review",
    response_model=ReorderSuggestionOut,
    summary="Review a reorder suggestion",
    responses={404: {"description": "Reorder suggestion not found."}},
)
def review_suggestion(
    suggestion_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("planning:suggestion:review"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: dict[str, object] | None = None,
) -> ReorderSuggestionOut:
    service = SuggestionService(session)
    row = service.get(suggestion_id)
    require_if_match(request, row.version)
    row = service.review(
        actor=actor.login, suggestion_id=suggestion_id, request_id=request_id(request)
    )
    result = _suggestion_out(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@suggestions_router.post(
    "/convert",
    response_model=SuggestionConvertOut,
    status_code=201,
    summary="Convert reorder suggestions into draft planned purchase orders",
)
def convert_suggestions(
    payload: SuggestionConvertRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("purchasing:planned_po:create"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SuggestionConvertOut:
    converted = _planned_service(session, request).convert_suggestions(
        actor,
        payload.suggestion_ids,
        request_id=request_id(request),
    )
    result = SuggestionConvertOut(
        planned_purchase_orders=[
            SuggestionConvertedPlannedPoOut(
                id=item.id,
                document_number=item.document_number,
                supplier_id=item.supplier_id,
                warehouse_id=item.warehouse_id,
                line_count=item.line_count,
                suggestion_ids=item.suggestion_ids,
            )
            for item in converted
        ]
    )
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


# ---------------------------------------------------------------------------
# Planned purchase orders (feature 19, chunk A)
# ---------------------------------------------------------------------------


@planned_pos_router.get(
    "",
    response_model=Page[PlannedPurchaseOrderOut],
    summary="List planned purchase orders",
)
def list_planned_pos(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("purchasing:planned_po:view"))
    ],
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query(max_length=20)] = None,
) -> Page[PlannedPurchaseOrderOut]:
    rows, total, changed = _planned_service(session, request).list_and_sync(
        offset=paging.offset,
        limit=paging.limit,
        supplier_id=supplier_id,
        warehouse_id=warehouse_id,
        status=status,
    )
    if changed:
        session.commit()
    return _page([_planned_out(row) for row in rows], paging, total)


@planned_pos_router.post(
    "",
    summary="Create a draft planned purchase order",
)
def create_planned_po(
    payload: PlannedPurchaseOrderCreateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("purchasing:planned_po:create"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    row = _planned_service(session, request).create(
        actor,
        supplier_id=payload.supplier_id,
        warehouse_id=payload.warehouse_id,
        lines=_line_inputs(payload.lines),
        notes=payload.notes,
        requested_date=payload.requested_date,
        request_id=request_id(request),
    )
    result = _planned_out(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    return JSONResponse(status_code=201, content=result.model_dump(mode="json"), headers=headers)


@planned_pos_router.get(
    "/{planned_po_id}",
    response_model=PlannedPurchaseOrderOut,
    summary="Get one planned purchase order",
    responses={404: {"description": "Planned purchase order not found."}},
)
def get_planned_po(
    planned_po_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("purchasing:planned_po:view"))
    ],
) -> PlannedPurchaseOrderOut:
    row, changed = _planned_service(session, request).get_and_sync(planned_po_id)
    if changed:
        session.commit()
    response.headers.update(etag_headers(row.version))
    return _planned_out(row)


@planned_pos_router.patch(
    "/{planned_po_id}",
    response_model=PlannedPurchaseOrderOut,
    summary="Update a draft planned purchase order",
    responses={404: {"description": "Planned purchase order not found."}},
)
def update_planned_po(
    planned_po_id: uuid.UUID,
    payload: PlannedPurchaseOrderUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("purchasing:planned_po:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PlannedPurchaseOrderOut:
    service = _planned_service(session, request)
    row = service.get(planned_po_id)
    require_if_match(request, row.version)
    fields = payload.model_fields_set
    row = service.update(
        actor,
        planned_po_id,
        supplier_id=payload.supplier_id if "supplier_id" in fields else UNSET,
        warehouse_id=payload.warehouse_id if "warehouse_id" in fields else UNSET,
        notes=payload.notes if "notes" in fields else UNSET,
        requested_date=payload.requested_date if "requested_date" in fields else UNSET,
        lines=_line_inputs(payload.lines) if payload.lines is not None else UNSET,
        request_id=request_id(request),
    )
    result = _planned_out(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@planned_pos_router.post(
    "/{planned_po_id}/submit",
    response_model=PlannedPurchaseOrderOut,
    summary="Submit a planned purchase order for approval",
    responses={404: {"description": "Planned purchase order not found."}},
)
def submit_planned_po(
    planned_po_id: uuid.UUID,
    payload: PlannedPoSubmitRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("purchasing:planned_po:create"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PlannedPurchaseOrderOut:
    # ApprovalService.request commits internally; complete + commit below
    # persists the linking transaction (admin decide route precedent).
    row = _planned_service(session, request).submit(
        actor,
        planned_po_id,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = _planned_out(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@planned_pos_router.post(
    "/{planned_po_id}/decide",
    response_model=PlannedPurchaseOrderOut,
    summary="Approve or reject a planned purchase order",
    responses={404: {"description": "Planned purchase order not found."}},
)
def decide_planned_po(
    planned_po_id: uuid.UUID,
    payload: PlannedPoDecideRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_reauthentication)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("purchasing:planned_po:release"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PlannedPurchaseOrderOut:
    # ApprovalService.decide commits internally; complete + commit below
    # persists the sync transaction (admin decide route precedent).
    row = _planned_service(session, request).decide(
        actor,
        planned_po_id,
        decision=payload.decision,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = _planned_out(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@planned_pos_router.post(
    "/{planned_po_id}/cancel",
    response_model=PlannedPurchaseOrderOut,
    summary="Cancel a planned purchase order",
    responses={404: {"description": "Planned purchase order not found."}},
)
def cancel_planned_po(
    planned_po_id: uuid.UUID,
    payload: PlannedPoCancelRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("purchasing:planned_po:cancel"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PlannedPurchaseOrderOut:
    row = _planned_service(session, request).cancel(
        actor,
        planned_po_id,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = _planned_out(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@planned_pos_router.post(
    "/{planned_po_id}/release",
    response_model=PurchaseOrderOut,
    summary="Release an approved planned purchase order onto a purchase order",
    responses={404: {"description": "Planned purchase order not found."}},
)
def release_planned_po(
    planned_po_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("purchasing:planned_po:release"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PurchaseOrderOut:
    # Reuse the purchasing detail presenter (no import cycle: purchasing
    # routes never import planning) so release returns the PO shape.
    po = _planned_service(session, request).release(
        actor,
        planned_po_id,
        request_id=request_id(request),
    )
    result = _po_detail_out(po, session)
    headers = etag_headers(result.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result
