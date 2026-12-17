"""Bulk sales-chain action routes (feature 30, X-36, X-07, X-12).

Every selected document is processed through its owning named command in its
own savepoint: validation, audit and failure isolation are per document, one
failure never blocks or rolls back another, and results preserve input order.
The bulk endpoints live on their own routers included before the sales order
and shipment routers so ``/bulk/...`` paths can never be shadowed by
``/{id}/...`` routes.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    PermissionScope,
    request_id,
    require_authenticated,
    require_idempotency,
    require_permission,
)
from app.core.db import get_db
from app.domains.sales.bulk import (
    BulkActionResponse,
    BulkRowOutcome,
    SalesOrderBulkRequest,
    ShipmentBulkDispatchRequest,
    ShipmentBulkInvoiceRequest,
    run_bulk_action,
)
from app.domains.sales.fulfilment.routes import (
    _ALLOCATE,
    _CREATE_SHIPMENT,
    _DISPATCH,
)
from app.domains.sales.fulfilment.services import AllocationService, ShipmentService
from app.domains.sales.invoices.routes import _ISSUE
from app.domains.sales.invoices.services import SalesInvoiceService
from app.domains.sales.orders.routes import _ACKNOWLEDGE
from app.domains.sales.orders.services import SalesOrderService

orders_bulk_router = APIRouter(prefix="/sales-orders", tags=["sales"])
shipments_bulk_router = APIRouter(prefix="/shipments", tags=["sales-fulfilment"])


def _complete_bulk(
    idempotency: IdempotencyContext,
    session: Session,
    result: BulkActionResponse,
) -> BulkActionResponse:
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@orders_bulk_router.post(
    "/bulk/acknowledge",
    response_model=BulkActionResponse,
    summary="Bulk acknowledge sales orders",
)
def bulk_acknowledge_sales_orders(
    payload: SalesOrderBulkRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_ACKNOWLEDGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BulkActionResponse:
    service = SalesOrderService(session)
    req_id = request_id(request)

    def action(order_id: uuid.UUID) -> BulkRowOutcome:
        outcome = service.acknowledge(actor, order_id, request_id=req_id)
        return BulkRowOutcome(outcome="SUCCEEDED", message=outcome.credit_warning)

    result = run_bulk_action(
        session,
        payload.sales_order_ids,
        lookup_document_number=lambda order_id: service.get(order_id).document_number,
        action=action,
    )
    return _complete_bulk(idempotency, session, result)


@orders_bulk_router.post(
    "/bulk/allocate",
    response_model=BulkActionResponse,
    summary="Bulk allocate sales orders",
)
def bulk_allocate_sales_orders(
    payload: SalesOrderBulkRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_ALLOCATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BulkActionResponse:
    orders = SalesOrderService(session)
    allocations = AllocationService(session)
    req_id = request_id(request)

    def action(order_id: uuid.UUID) -> BulkRowOutcome:
        outcome = allocations.allocate_for_order(actor, order_id, request_id=req_id)
        line_count = len(outcome.results)
        shortfall_count = outcome.shortfall_line_count
        message: str | None = None
        if shortfall_count:
            message = (
                f"{line_count} line(s) processed; {shortfall_count} with an allocation shortfall."
            )
        return BulkRowOutcome(outcome="SUCCEEDED", message=message)

    result = run_bulk_action(
        session,
        payload.sales_order_ids,
        lookup_document_number=lambda order_id: orders.get(order_id).document_number,
        action=action,
    )
    return _complete_bulk(idempotency, session, result)


@orders_bulk_router.post(
    "/bulk/create-shipments",
    response_model=BulkActionResponse,
    summary="Bulk create shipments for sales orders",
)
def bulk_create_shipments_for_sales_orders(
    payload: SalesOrderBulkRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE_SHIPMENT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BulkActionResponse:
    orders = SalesOrderService(session)
    shipments = ShipmentService(session)
    req_id = request_id(request)

    def action(order_id: uuid.UUID) -> BulkRowOutcome:
        created = shipments.create_shipments_for_order(actor, order_id, request_id=req_id)
        return BulkRowOutcome(
            outcome="SUCCEEDED",
            created_document_numbers=tuple(row.document_number for row in created),
        )

    result = run_bulk_action(
        session,
        payload.sales_order_ids,
        lookup_document_number=lambda order_id: orders.get(order_id).document_number,
        action=action,
    )
    return _complete_bulk(idempotency, session, result)


@shipments_bulk_router.post(
    "/bulk/dispatch",
    response_model=BulkActionResponse,
    summary="Bulk dispatch shipments",
)
def bulk_dispatch_shipments(
    payload: ShipmentBulkDispatchRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DISPATCH))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BulkActionResponse:
    service = ShipmentService(session)
    req_id = request_id(request)

    def action(shipment_id: uuid.UUID) -> BulkRowOutcome:
        service.dispatch(
            actor,
            shipment_id,
            carrier=payload.carrier,
            tracking_number=payload.tracking_number,
            dispatch_date=payload.dispatch_date,
            request_id=req_id,
        )
        return BulkRowOutcome(outcome="SUCCEEDED")

    result = run_bulk_action(
        session,
        payload.shipment_ids,
        lookup_document_number=lambda shipment_id: service.get(shipment_id).document_number,
        action=action,
    )
    return _complete_bulk(idempotency, session, result)


@shipments_bulk_router.post(
    "/bulk/create-invoices",
    response_model=BulkActionResponse,
    summary="Bulk create invoices from dispatched shipments",
)
def bulk_create_invoices_from_shipments(
    payload: ShipmentBulkInvoiceRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_ISSUE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BulkActionResponse:
    shipment_service = ShipmentService(session)
    invoice_service = SalesInvoiceService(session)
    req_id = request_id(request)

    def action(shipment_id: uuid.UUID) -> BulkRowOutcome:
        shipment = shipment_service.get(shipment_id)
        lines = invoice_service.remaining_invoiceable_lines_for_shipment(shipment)
        if not lines:
            return BulkRowOutcome(outcome="SKIPPED", message="Nothing left to invoice.")
        invoice = invoice_service.issue(
            actor,
            sales_order_id=shipment.sales_order_id,
            document_date=payload.document_date,
            lines=lines,
            request_id=req_id,
        )
        return BulkRowOutcome(
            outcome="SUCCEEDED",
            created_document_numbers=(invoice.document_number,),
        )

    result = run_bulk_action(
        session,
        payload.shipment_ids,
        lookup_document_number=lambda shipment_id: (
            shipment_service.get(shipment_id).document_number
        ),
        action=action,
    )
    return _complete_bulk(idempotency, session, result)


__all__ = ["orders_bulk_router", "shipments_bulk_router"]
