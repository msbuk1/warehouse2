"""Purchase order API routes (feature 09, P2P-02..08, X-28, P2I-14).

Routes only translate HTTP into ``PurchaseOrderService`` calls — the service
is the sole write path for orders and on-order quantities (X-12). Every
write requires an Idempotency-Key; PATCH additionally requires If-Match
against the loaded version (409 when missing or stale, X-11). There is no
DELETE route and no approval check anywhere in this slice: confirm records
the actor only. The export route is declared before ``/{purchase_order_id}``
so ``/export`` is never parsed as an id.
"""

from __future__ import annotations

import csv
import io
import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Body, Depends, Query, Request, Response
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
    require_if_match,
    require_permission,
)
from app.core.db import get_db
from app.domains.finance.currency.conversion import DocumentCurrencyService
from app.domains.partners.incoterms import INCOTERM_FIELDS, IncotermChoice
from app.domains.partners.models import PaymentTerm
from app.domains.platform.money import ZERO, line_vat, round_line_money
from app.domains.purchasing.orders.models import PurchaseOrder, PurchaseOrderCharge
from app.domains.purchasing.orders.schemas import (
    PurchaseOrderChargeOut,
    PurchaseOrderChargeRequest,
    PurchaseOrderCommandRequest,
    PurchaseOrderCopyRequest,
    PurchaseOrderCreateRequest,
    PurchaseOrderExportRequest,
    PurchaseOrderLineOut,
    PurchaseOrderLineRequest,
    PurchaseOrderListOut,
    PurchaseOrderOut,
    PurchaseOrderPageOut,
    PurchaseOrderReasonRequest,
    PurchaseOrderSummaryOut,
    PurchaseOrderUpdateRequest,
    PurchasePricePreviewOut,
    PurchasePricePreviewRequest,
    status_label,
)
from app.domains.purchasing.orders.services import (
    UNSET,
    ChargeInput,
    LineInput,
    PurchaseOrderService,
    _Unset,
    earliest_expected_date,
    received_pct,
)
from app.domains.purchasing.pricing import PurchasePricingService
from app.domains.purchasing.supplier_lines import SupplierLineService

router = APIRouter(prefix="/purchase-orders", tags=["purchasing"])
pricing_router = APIRouter(prefix="/purchase-pricing", tags=["purchasing"])

_VIEW = "purchasing:order:view"
_CREATE = "purchasing:order:create"
_EDIT = "purchasing:order:edit"
_CONFIRM = "purchasing:order:confirm"
_CANCEL = "purchasing:order:cancel"
_CLOSE = "purchasing:order:close"


# -- presenters -----------------------------------------------------------------


def _charge_out(row: PurchaseOrderCharge) -> PurchaseOrderChargeOut:
    vat_amount = (
        line_vat(row.effective_amount, row.vat_rate_pct) if row.vat_rate_pct is not None else ZERO
    )
    return PurchaseOrderChargeOut(
        id=row.id,
        line_number=row.line_number,
        charge_definition_id=row.charge_definition_id,
        definition_code=row.definition_code,
        definition_name=row.definition_name,
        side=row.side,
        basis=row.basis,
        applies_per=row.applies_per,
        rate=row.rate,
        basis_quantity=row.basis_quantity,
        amount=row.amount,
        vat_code_id=row.vat_code_id,
        vat_rate_pct=row.vat_rate_pct,
        account_role=row.account_role,
        resolved_account_id=row.resolved_account_id,
        determination_rule_id=row.determination_rule_id,
        override_amount=row.override_amount,
        override_reason=row.override_reason,
        override_by=row.override_by,
        override_at=row.override_at,
        is_overridden=row.is_overridden,
        effective_amount=row.effective_amount,
        vat_amount=vat_amount,
        gross_amount=round_line_money(row.effective_amount + vat_amount),
    )


def _detail_out(order: PurchaseOrder, session: Session) -> PurchaseOrderOut:
    lines = list(order.lines)
    term_code: str | None = None
    if order.payment_term_id is not None:
        term = session.get(PaymentTerm, order.payment_term_id)
        term_code = term.code if term is not None else None
    return PurchaseOrderOut(
        id=order.id,
        document_type=order.document_type,
        document_number=order.document_number,
        status=order.status,
        status_label=status_label(order.status),
        version=order.version,
        currency_code=order.currency_code,
        supplier_id=order.supplier_id,
        supplier_code=order.supplier_code,
        supplier_name=order.supplier_name,
        supplier_address_line1=order.supplier_address_line1,
        supplier_address_line2=order.supplier_address_line2,
        supplier_city=order.supplier_city,
        supplier_county=order.supplier_county,
        supplier_postcode=order.supplier_postcode,
        supplier_country_code=order.supplier_country_code,
        warehouse_id=order.warehouse_id,
        warehouse_code=order.warehouse_code,
        warehouse_name=order.warehouse_name,
        order_date=order.order_date,
        payment_term_id=order.payment_term_id,
        payment_term_code=term_code,
        reference=order.reference,
        incoterm_code=order.incoterm_code,
        incoterm_version=order.incoterm_version,
        incoterm_location=order.incoterm_location,
        goods_in_instructions=order.goods_in_instructions,
        line_net_total=order.line_net_total,
        line_vat_total=order.line_vat_total,
        charge_net_total=order.charge_net_total,
        charge_vat_total=order.charge_vat_total,
        grand_total=order.grand_total,
        exchange_rate=order.exchange_rate,
        rate_source=order.rate_source,
        forward_contract_ref=order.forward_contract_ref,
        rate_feed_variance_pct=DocumentCurrencyService(session).tolerance_variance_pct(
            currency_code=order.currency_code,
            document_date=order.order_date,
            rate=order.exchange_rate,
        ),
        line_net_total_base=order.line_net_total_base,
        line_vat_total_base=order.line_vat_total_base,
        charge_net_total_base=order.charge_net_total_base,
        charge_vat_total_base=order.charge_vat_total_base,
        grand_total_base=order.grand_total_base,
        base_currency_code=DocumentCurrencyService(session).base_currency_code(),
        received_pct=received_pct(lines),
        earliest_expected_date=earliest_expected_date(lines),
        confirmed_by=order.confirmed_by,
        confirmed_at=order.confirmed_at,
        cancelled_by=order.cancelled_by,
        cancelled_at=order.cancelled_at,
        cancel_reason=order.cancel_reason,
        closed_by=order.closed_by,
        closed_at=order.closed_at,
        created_by=order.created_by,
        created_at=order.created_at,
        updated_at=order.updated_at,
        lines=[PurchaseOrderLineOut.model_validate(line) for line in lines],
        charges=[_charge_out(charge) for charge in order.charges],
    )


def _list_out(order: PurchaseOrder, session: Session) -> PurchaseOrderListOut:
    lines = list(order.lines)
    return PurchaseOrderListOut(
        id=order.id,
        document_number=order.document_number,
        status=order.status,
        status_label=status_label(order.status),
        version=order.version,
        supplier_id=order.supplier_id,
        supplier_code=order.supplier_code,
        supplier_name=order.supplier_name,
        warehouse_id=order.warehouse_id,
        warehouse_code=order.warehouse_code,
        warehouse_name=order.warehouse_name,
        order_date=order.order_date,
        payment_term_id=order.payment_term_id,
        reference=order.reference,
        currency_code=order.currency_code,
        line_net_total=order.line_net_total,
        line_vat_total=order.line_vat_total,
        charge_net_total=order.charge_net_total,
        charge_vat_total=order.charge_vat_total,
        grand_total=order.grand_total,
        exchange_rate=order.exchange_rate,
        rate_source=order.rate_source,
        forward_contract_ref=order.forward_contract_ref,
        line_net_total_base=order.line_net_total_base,
        line_vat_total_base=order.line_vat_total_base,
        charge_net_total_base=order.charge_net_total_base,
        charge_vat_total_base=order.charge_vat_total_base,
        grand_total_base=order.grand_total_base,
        base_currency_code=DocumentCurrencyService(session).base_currency_code(),
        received_pct=received_pct(lines),
        earliest_expected_date=earliest_expected_date(lines),
        created_at=order.created_at,
        updated_at=order.updated_at,
    )


def _incoterm(
    payload: PurchaseOrderCreateRequest | PurchaseOrderUpdateRequest,
) -> IncotermChoice | _Unset:
    """The three term fields are one choice; leaving them all out keeps or finds them."""

    if payload.model_fields_set.isdisjoint(INCOTERM_FIELDS):
        return UNSET
    return IncotermChoice.from_fields(payload.model_dump())


def _line_inputs(lines: list[PurchaseOrderLineRequest]) -> list[LineInput]:
    return [
        LineInput(
            product_id=line.product_id,
            quantity=line.quantity,
            unit_cost=line.unit_cost,
            find_price="unit_cost" in line.model_fields_set and line.unit_cost is None,
            discount_percent=line.discount_percent,
            expected_date=line.expected_date,
            vat_code_id=line.vat_code_id,
            dimensions=line.dimensions,
            line_id=line.id,
            source_document_type=line.source_document_type,
            source_document_id=line.source_document_id,
            source_line_id=line.source_line_id,
        )
        for line in lines
    ]


def _charge_inputs(charges: list[PurchaseOrderChargeRequest]) -> list[ChargeInput]:
    return [
        ChargeInput(
            charge_definition_id=charge.charge_definition_id,
            override_amount=charge.override_amount,
            override_reason=charge.override_reason,
            is_overridden=charge.is_overridden,
        )
        for charge in charges
    ]


def _complete(
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    result: PurchaseOrderOut,
    status_code: int,
) -> PurchaseOrderOut:
    headers = etag_headers(result.version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    response.headers.update(headers)
    return result


# -- list / export ----------------------------------------------------------------


@router.get("", response_model=PurchaseOrderPageOut, summary="List purchase orders")
def list_purchase_orders(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    status: Annotated[int | None, Query()] = None,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> PurchaseOrderPageOut:
    rows, total, summary = PurchaseOrderService(session).list_orders(
        offset=paging.offset,
        limit=paging.limit,
        status=status,
        supplier_id=supplier_id,
        warehouse_id=warehouse_id,
        search=search,
        date_from=date_from,
        date_to=date_to,
        sort=paging.sort,
        filter=paging.filter,
    )
    return PurchaseOrderPageOut(
        data=[_list_out(row, session) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
        summary=PurchaseOrderSummaryOut(
            open_po_count=summary.open_po_count,
            open_warehouse_count=summary.open_warehouse_count,
            value_on_order=summary.value_on_order,
            late_count=summary.late_count,
            received_this_month_total=summary.received_this_month_total,
            received_this_month_count=summary.received_this_month_count,
        ),
    )


@router.post("/export", summary="Export purchase orders as CSV")
def export_purchase_orders(
    payload: PurchaseOrderExportRequest,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> Response:
    """CSV of the explicit ids, or of the filtered set when no ids are given.

    Read-only, so no Idempotency-Key: replaying the same request always
    produces the same file for the same data.
    """

    rows = PurchaseOrderService(session).export_orders(
        ids=payload.ids,
        status=payload.status,
        supplier_id=payload.supplier_id,
        warehouse_id=payload.warehouse_id,
        search=payload.search,
        date_from=payload.date_from,
        date_to=payload.date_to,
    )
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(
        [
            "PO number",
            "Supplier code",
            "Supplier name",
            "Warehouse code",
            "Warehouse name",
            "Order date",
            "Earliest expected",
            "Status code",
            "Status",
            "Payment term",
            "Line net",
            "Line VAT",
            "Charges net",
            "Charges VAT",
            "Grand total",
            "Received %",
        ]
    )
    term_cache: dict[uuid.UUID, str] = {}
    for order in rows:
        lines = list(order.lines)
        term_label = ""
        if order.payment_term_id is not None:
            if order.payment_term_id not in term_cache:
                term = session.get(PaymentTerm, order.payment_term_id)
                term_cache[order.payment_term_id] = term.code if term is not None else ""
            term_label = term_cache[order.payment_term_id]
        expected = earliest_expected_date(lines)
        writer.writerow(
            [
                order.document_number,
                order.supplier_code or "",
                order.supplier_name or "",
                order.warehouse_code or "",
                order.warehouse_name or "",
                order.order_date.isoformat(),
                expected.isoformat() if expected is not None else "",
                order.status,
                status_label(order.status),
                term_label,
                format(order.line_net_total, "f"),
                format(order.line_vat_total, "f"),
                format(order.charge_net_total, "f"),
                format(order.charge_vat_total, "f"),
                format(order.grand_total, "f"),
                format(received_pct(lines), "f"),
            ]
        )
    return Response(
        content=buffer.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="purchase-orders.csv"'},
    )


# -- create / detail / patch ----------------------------------------------------------


@router.post(
    "",
    response_model=PurchaseOrderOut,
    status_code=201,
    summary="Create a purchase order",
)
def create_purchase_order(
    payload: PurchaseOrderCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PurchaseOrderOut:
    service = PurchaseOrderService(session)
    payment_term_id = (
        payload.payment_term_id if "payment_term_id" in payload.model_fields_set else UNSET
    )
    order = service.create(
        actor,
        supplier_id=payload.supplier_id,
        warehouse_id=payload.warehouse_id,
        order_date=payload.order_date,
        payment_term_id=payment_term_id,
        incoterm=_incoterm(payload),
        reference=payload.reference,
        initial_status=payload.initial_status,
        lines=_line_inputs(payload.lines),
        charges=_charge_inputs(payload.charges),
        currency_code=payload.currency_code,
        exchange_rate=payload.exchange_rate,
        rate_source=payload.rate_source,
        forward_contract_ref=payload.forward_contract_ref,
        request_id=request_id(request),
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 201)


@router.get(
    "/{purchase_order_id}",
    response_model=PurchaseOrderOut,
    summary="Get one purchase order",
    responses={404: {"description": "Purchase order not found."}},
)
def get_purchase_order(
    purchase_order_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> PurchaseOrderOut:
    order = PurchaseOrderService(session).get(purchase_order_id)
    result = _detail_out(order, session)
    response.headers.update(etag_headers(order.version))
    return result


@router.patch(
    "/{purchase_order_id}",
    response_model=PurchaseOrderOut,
    summary="Update a purchase order",
    responses={404: {"description": "Purchase order not found."}},
)
def update_purchase_order(
    purchase_order_id: uuid.UUID,
    payload: PurchaseOrderUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PurchaseOrderOut:
    service = PurchaseOrderService(session)
    current = service.get(purchase_order_id)
    require_if_match(request, current.version)
    fields = payload.model_fields_set
    order = service.update(
        actor,
        purchase_order_id,
        expected_version=current.version,
        supplier_id=payload.supplier_id if "supplier_id" in fields else UNSET,
        warehouse_id=payload.warehouse_id if "warehouse_id" in fields else UNSET,
        order_date=payload.order_date if "order_date" in fields else UNSET,
        payment_term_id=payload.payment_term_id if "payment_term_id" in fields else UNSET,
        incoterm=_incoterm(payload),
        reference=payload.reference if "reference" in fields else UNSET,
        lines=_line_inputs(payload.lines or []) if "lines" in fields else UNSET,
        charges=_charge_inputs(payload.charges or []) if "charges" in fields else UNSET,
        currency_code=payload.currency_code if "currency_code" in fields else UNSET,
        exchange_rate=payload.exchange_rate if "exchange_rate" in fields else UNSET,
        rate_source=payload.rate_source if "rate_source" in fields else UNSET,
        forward_contract_ref=(
            payload.forward_contract_ref if "forward_contract_ref" in fields else UNSET
        ),
        request_id=request_id(request),
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


# -- commands ---------------------------------------------------------------------------


@router.post(
    "/{purchase_order_id}/copy",
    response_model=PurchaseOrderOut,
    status_code=201,
    summary="Copy a purchase order into a new Planned order",
    responses={404: {"description": "Purchase order not found."}},
)
def copy_purchase_order(
    purchase_order_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[PurchaseOrderCopyRequest | None, Body()] = None,
) -> PurchaseOrderOut:
    order = PurchaseOrderService(session).copy(
        actor,
        purchase_order_id,
        currency_code=payload.currency_code if payload is not None else None,
        exchange_rate=payload.exchange_rate if payload is not None else None,
        rate_source=payload.rate_source if payload is not None else None,
        forward_contract_ref=payload.forward_contract_ref if payload is not None else None,
        request_id=request_id(request),
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 201)


@router.post(
    "/{purchase_order_id}/enter",
    response_model=PurchaseOrderOut,
    summary="Enter a Planned purchase order",
    responses={404: {"description": "Purchase order not found."}},
)
def enter_purchase_order(
    purchase_order_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[PurchaseOrderCommandRequest | None, Body()] = None,
) -> PurchaseOrderOut:
    _ = payload
    order = PurchaseOrderService(session).enter(
        actor, purchase_order_id, request_id=request_id(request)
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


@router.post(
    "/{purchase_order_id}/plan",
    response_model=PurchaseOrderOut,
    summary="Return an Entered purchase order to Planned",
    responses={404: {"description": "Purchase order not found."}},
)
def plan_purchase_order(
    purchase_order_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[PurchaseOrderCommandRequest | None, Body()] = None,
) -> PurchaseOrderOut:
    _ = payload
    order = PurchaseOrderService(session).plan(
        actor, purchase_order_id, request_id=request_id(request)
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


@router.post(
    "/{purchase_order_id}/confirm",
    response_model=PurchaseOrderOut,
    summary="Confirm a purchase order",
    responses={404: {"description": "Purchase order not found."}},
)
def confirm_purchase_order(
    purchase_order_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CONFIRM))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[PurchaseOrderCommandRequest | None, Body()] = None,
) -> PurchaseOrderOut:
    _ = payload
    order = PurchaseOrderService(session).confirm(
        actor, purchase_order_id, request_id=request_id(request)
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


@router.post(
    "/{purchase_order_id}/cancel",
    response_model=PurchaseOrderOut,
    summary="Cancel a purchase order",
    responses={404: {"description": "Purchase order not found."}},
)
def cancel_purchase_order(
    purchase_order_id: uuid.UUID,
    payload: PurchaseOrderReasonRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CANCEL))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PurchaseOrderOut:
    order = PurchaseOrderService(session).cancel(
        actor, purchase_order_id, reason=payload.reason, request_id=request_id(request)
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


@router.post(
    "/{purchase_order_id}/close-short",
    response_model=PurchaseOrderOut,
    summary="Close a purchase order short",
    responses={404: {"description": "Purchase order not found."}},
)
def close_short_purchase_order(
    purchase_order_id: uuid.UUID,
    payload: PurchaseOrderReasonRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CLOSE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PurchaseOrderOut:
    order = PurchaseOrderService(session).close_short_order(
        actor, purchase_order_id, reason=payload.reason, request_id=request_id(request)
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


@router.post(
    "/{purchase_order_id}/lines/{line_id}/close-short",
    response_model=PurchaseOrderOut,
    summary="Close one purchase order line short",
    responses={404: {"description": "Purchase order or line not found."}},
)
def close_short_purchase_order_line(
    purchase_order_id: uuid.UUID,
    line_id: uuid.UUID,
    payload: PurchaseOrderReasonRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CLOSE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PurchaseOrderOut:
    order = PurchaseOrderService(session).close_short_line(
        actor,
        purchase_order_id,
        line_id,
        reason=payload.reason,
        request_id=request_id(request),
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


__all__ = ["router"]


@pricing_router.post(
    "/preview",
    response_model=list[PurchasePricePreviewOut],
    summary="Preview what purchase order lines would take from the supplier",
)
def preview_purchase_prices(
    payload: PurchasePricePreviewRequest,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> list[PurchasePricePreviewOut]:
    """Return one row per product, in the order asked for. Read-only."""

    prices = PurchasePricingService(session).resolve(
        supplier_id=payload.supplier_id,
        product_ids=payload.product_ids,
        currency_code=payload.currency_code,
        exclude_order_id=payload.purchase_order_id,
    )
    supplier_lines = SupplierLineService(session).find(
        supplier_id=payload.supplier_id,
        warehouse_id=payload.warehouse_id,
        product_ids=payload.product_ids,
    )
    rows = []
    for product_id in payload.product_ids:
        price = prices.get(product_id)
        line = supplier_lines[product_id]
        rows.append(
            PurchasePricePreviewOut.model_validate(
                {
                    "product_id": product_id,
                    "unit_cost": price.unit_cost if price else None,
                    "price_source": price.source if price else None,
                    "source_order_number": price.order_number if price else None,
                    "source_order_date": price.order_date if price else None,
                    "supplier_part_number": line.part_number,
                    "incoterm_code": line.incoterm.code,
                    "incoterm_version": line.incoterm.version,
                    "incoterm_location": line.incoterm.location,
                    "moq": line.moq,
                    "order_multiple": line.order_multiple,
                    "expected_date": line.expected_date(payload.order_date or date.today()),
                }
            )
        )
    return rows
