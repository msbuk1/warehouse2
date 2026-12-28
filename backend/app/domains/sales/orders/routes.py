"""Sales order API routes (feature 15, O2C-01..06/16/17/24, X-28).

Routes only translate HTTP into ``SalesOrderService`` calls — the service is
the sole write path for orders (X-12). Every write requires an
Idempotency-Key; PATCH additionally requires If-Match against the loaded
version (409 when missing or stale, X-11). There is no DELETE route and no
approval check anywhere in this slice: acknowledgment records the actor,
applies the credit/hold gates in the service, and emits the confirmation
event. The customer hold/unhold routes live here under the ``/customers``
prefix (the endpoint belongs to the sales/credit flow, feature 15) and write
through the partners write path (``CustomerService.set_credit_hold``).
"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Annotated, Any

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
from app.domains.partners.models import CustomerDeliveryAddress, PaymentTerm
from app.domains.partners.schemas import CustomerOut
from app.domains.partners.service import CustomerService
from app.domains.platform.money import ZERO, line_vat, round_line_money
from app.domains.sales.orders.models import SalesOrder, SalesOrderCharge
from app.domains.sales.orders.schemas import (
    CustomerHoldRequest,
    SalesOrderAcknowledgeOut,
    SalesOrderAcknowledgeRequest,
    SalesOrderChargeOut,
    SalesOrderChargeRequest,
    SalesOrderCommandRequest,
    SalesOrderCreateRequest,
    SalesOrderLineOut,
    SalesOrderLineRequest,
    SalesOrderListOut,
    SalesOrderOut,
    SalesOrderPageOut,
    SalesOrderReasonRequest,
    SalesOrderSummaryOut,
    SalesOrderUpdateRequest,
    status_label,
)
from app.domains.sales.orders.services import (
    UNSET,
    ChargeInput,
    LineInput,
    SalesOrderService,
)
from app.domains.sales.pricing.service import effective_price_list

router = APIRouter(prefix="/sales-orders", tags=["sales"])
customers_router = APIRouter(prefix="/customers", tags=["sales"])

_VIEW = "sales:order:view"
_CREATE = "sales:order:create"
_EDIT = "sales:order:edit"
_ACKNOWLEDGE = "sales:order:acknowledge"
_CANCEL = "sales:order:cancel"
_CLOSE = "sales:order:close"
_HOLD = "partners:customer:hold"

_DELIVERY_FIELDS = (
    "delivery_address_line1",
    "delivery_address_line2",
    "delivery_city",
    "delivery_county",
    "delivery_postcode",
    "delivery_country_code",
)


# -- presenters -----------------------------------------------------------------


def _charge_out(row: SalesOrderCharge) -> SalesOrderChargeOut:
    vat_amount = (
        line_vat(row.effective_amount, row.vat_rate_pct) if row.vat_rate_pct is not None else ZERO
    )
    return SalesOrderChargeOut(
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


def _effective_price_list_currency(order: SalesOrder, session: Session) -> str | None:
    """Currency of the list the order actually prices from (32B section 7).

    Resolution order is customer structure, then header list (O2C-07), so
    the header list wins when there is one and the customer's list is the
    fallback. ``None`` means no list — retail price, no mismatch possible.
    """
    price_list = effective_price_list(
        session, price_list_id=order.price_list_id, customer_id=order.customer_id
    )
    return None if price_list is None else price_list.currency_code


def _detail_out(order: SalesOrder, session: Session) -> SalesOrderOut:
    term_code: str | None = None
    if order.payment_term_id is not None:
        term = session.get(PaymentTerm, order.payment_term_id)
        term_code = term.code if term is not None else None
    saved_address = (
        session.get(CustomerDeliveryAddress, order.delivery_address_id)
        if order.delivery_address_id is not None
        else None
    )
    return SalesOrderOut(
        id=order.id,
        document_type=order.document_type,
        document_number=order.document_number,
        status=order.status,
        status_label=status_label(order.status),
        version=order.version,
        currency_code=order.currency_code,
        customer_id=order.customer_id,
        customer_code=order.customer_code,
        customer_name=order.customer_name,
        customer_address_line1=order.customer_address_line1,
        customer_address_line2=order.customer_address_line2,
        customer_city=order.customer_city,
        customer_county=order.customer_county,
        customer_postcode=order.customer_postcode,
        customer_country_code=order.customer_country_code,
        delivery_address_id=order.delivery_address_id,
        delivery_address_name=saved_address.name if saved_address is not None else None,
        delivery_address_line1=order.delivery_address_line1,
        delivery_address_line2=order.delivery_address_line2,
        delivery_city=order.delivery_city,
        delivery_county=order.delivery_county,
        delivery_postcode=order.delivery_postcode,
        delivery_country_code=order.delivery_country_code,
        warehouse_id=order.warehouse_id,
        warehouse_code=order.warehouse_code,
        warehouse_name=order.warehouse_name,
        fulfilment_method_id=order.fulfilment_method_id,
        fulfilment_method_code=order.fulfilment_method_code,
        fulfilment_method_name=order.fulfilment_method_name,
        fulfilment_allocation_mode=order.fulfilment_allocation_mode,
        fulfilment_ship_complete=order.fulfilment_ship_complete,
        fulfilment_non_stock_invoicing=order.fulfilment_non_stock_invoicing,
        fulfilment_invoice_timing=order.fulfilment_invoice_timing,
        fulfilment_despatch_method_id=order.fulfilment_despatch_method_id,
        fulfilment_default_warehouse_id=order.fulfilment_default_warehouse_id,
        order_date=order.order_date,
        required_date=order.required_date,
        due_date=order.due_date,
        payment_term_id=order.payment_term_id,
        payment_term_code=term_code,
        price_list_id=order.price_list_id,
        reference=order.reference,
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
        price_list_currency_code=_effective_price_list_currency(order, session),
        currency_mismatch=(
            _effective_price_list_currency(order, session) is not None
            and _effective_price_list_currency(order, session) != order.currency_code
        ),
        acknowledged_by=order.acknowledged_by,
        acknowledged_at=order.acknowledged_at,
        credit_exposure_at_acknowledgement=order.credit_exposure_at_acknowledgement,
        credit_override_reason=order.credit_override_reason,
        credit_override_by=order.credit_override_by,
        credit_override_at=order.credit_override_at,
        approval_id=order.approval_id,
        cancelled_by=order.cancelled_by,
        cancelled_at=order.cancelled_at,
        cancel_reason=order.cancel_reason,
        closed_by=order.closed_by,
        closed_at=order.closed_at,
        created_by=order.created_by,
        created_at=order.created_at,
        updated_at=order.updated_at,
        lines=[SalesOrderLineOut.model_validate(line) for line in order.lines],
        charges=[_charge_out(charge) for charge in order.charges],
    )


def _list_out(order: SalesOrder) -> SalesOrderListOut:
    return SalesOrderListOut(
        id=order.id,
        document_number=order.document_number,
        status=order.status,
        status_label=status_label(order.status),
        version=order.version,
        customer_id=order.customer_id,
        customer_code=order.customer_code,
        customer_name=order.customer_name,
        warehouse_id=order.warehouse_id,
        warehouse_code=order.warehouse_code,
        warehouse_name=order.warehouse_name,
        order_date=order.order_date,
        required_date=order.required_date,
        due_date=order.due_date,
        payment_term_id=order.payment_term_id,
        price_list_id=order.price_list_id,
        reference=order.reference,
        line_net_total=order.line_net_total,
        line_vat_total=order.line_vat_total,
        charge_net_total=order.charge_net_total,
        charge_vat_total=order.charge_vat_total,
        grand_total=order.grand_total,
        created_at=order.created_at,
        updated_at=order.updated_at,
    )


def _line_inputs(lines: list[SalesOrderLineRequest]) -> list[LineInput]:
    return [
        LineInput(
            product_id=line.product_id,
            quantity=line.quantity,
            unit_price=line.unit_price,
            discount_percent=line.discount_percent,
            vat_code_id=line.vat_code_id,
            dimensions=line.dimensions,
            dimension_override_reason=line.dimension_override_reason,
            line_id=line.id,
        )
        for line in lines
    ]


def _charge_inputs(charges: list[SalesOrderChargeRequest]) -> list[ChargeInput]:
    return [
        ChargeInput(
            charge_definition_id=charge.charge_definition_id,
            override_amount=charge.override_amount,
            override_reason=charge.override_reason,
            is_overridden=charge.is_overridden,
        )
        for charge in charges
    ]


def _delivery_supplied(payload: Any, *, partial: bool) -> dict[str, Any] | Any:
    """Delivery overrides present on the payload (UNSET distinguishes omission)."""
    if partial:
        supplied = {
            name: getattr(payload, name)
            for name in _DELIVERY_FIELDS
            if name in payload.model_fields_set
        }
        return supplied if supplied else UNSET
    return {
        name: getattr(payload, name)
        for name in _DELIVERY_FIELDS
        if name in payload.model_fields_set
    }


def _complete(
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    result: SalesOrderOut,
    status_code: int,
) -> SalesOrderOut:
    headers = etag_headers(result.version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    response.headers.update(headers)
    return result


# -- list ----------------------------------------------------------------------


@router.get("", response_model=SalesOrderPageOut, summary="List sales orders")
def list_sales_orders(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    status: Annotated[int | None, Query()] = None,
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> SalesOrderPageOut:
    rows, total, summary = SalesOrderService(session).list_orders(
        offset=paging.offset,
        limit=paging.limit,
        status=status,
        customer_id=customer_id,
        warehouse_id=warehouse_id,
        search=search,
        date_from=date_from,
        date_to=date_to,
        sort=paging.sort,
        filter=paging.filter,
    )
    return SalesOrderPageOut(
        data=[_list_out(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
        summary=SalesOrderSummaryOut(
            open_so_count=summary.open_so_count,
            open_customer_count=summary.open_customer_count,
            value_on_order=summary.value_on_order,
            overdue_count=summary.overdue_count,
        ),
    )


# -- create / detail / patch ----------------------------------------------------------


@router.post(
    "",
    response_model=SalesOrderOut,
    status_code=201,
    summary="Create a sales order",
)
def create_sales_order(
    payload: SalesOrderCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SalesOrderOut:
    service = SalesOrderService(session)
    payment_term_id = (
        payload.payment_term_id if "payment_term_id" in payload.model_fields_set else UNSET
    )
    price_list_id = payload.price_list_id if "price_list_id" in payload.model_fields_set else UNSET
    order = service.create(
        actor,
        customer_id=payload.customer_id,
        warehouse_id=payload.warehouse_id,
        order_date=payload.order_date,
        required_date=payload.required_date,
        payment_term_id=payment_term_id,
        price_list_id=price_list_id,
        fulfilment_method_id=(
            payload.fulfilment_method_id
            if "fulfilment_method_id" in payload.model_fields_set
            else UNSET
        ),
        reference=payload.reference,
        delivery_address_id=(
            payload.delivery_address_id
            if "delivery_address_id" in payload.model_fields_set
            else UNSET
        ),
        delivery_address=_delivery_supplied(payload, partial=False),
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
    "/{sales_order_id}",
    response_model=SalesOrderOut,
    summary="Get one sales order",
    responses={404: {"description": "Sales order not found."}},
)
def get_sales_order(
    sales_order_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> SalesOrderOut:
    order = SalesOrderService(session).get(sales_order_id)
    result = _detail_out(order, session)
    response.headers.update(etag_headers(order.version))
    return result


@router.patch(
    "/{sales_order_id}",
    response_model=SalesOrderOut,
    summary="Update a sales order",
    responses={404: {"description": "Sales order not found."}},
)
def update_sales_order(
    sales_order_id: uuid.UUID,
    payload: SalesOrderUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SalesOrderOut:
    service = SalesOrderService(session)
    current = service.get(sales_order_id)
    require_if_match(request, current.version)
    fields = payload.model_fields_set
    order = service.update(
        actor,
        sales_order_id,
        expected_version=current.version,
        customer_id=payload.customer_id if "customer_id" in fields else UNSET,
        warehouse_id=payload.warehouse_id if "warehouse_id" in fields else UNSET,
        order_date=payload.order_date if "order_date" in fields else UNSET,
        required_date=payload.required_date if "required_date" in fields else UNSET,
        payment_term_id=payload.payment_term_id if "payment_term_id" in fields else UNSET,
        price_list_id=payload.price_list_id if "price_list_id" in fields else UNSET,
        fulfilment_method_id=(
            payload.fulfilment_method_id if "fulfilment_method_id" in fields else UNSET
        ),
        reference=payload.reference if "reference" in fields else UNSET,
        delivery_address_id=(
            payload.delivery_address_id if "delivery_address_id" in fields else UNSET
        ),
        delivery_address=_delivery_supplied(payload, partial=True),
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
    "/{sales_order_id}/copy",
    response_model=SalesOrderOut,
    status_code=201,
    summary="Copy a sales order into a new Planned order",
    responses={404: {"description": "Sales order not found."}},
)
def copy_sales_order(
    sales_order_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[SalesOrderCommandRequest | None, Body()] = None,
) -> SalesOrderOut:
    _ = payload
    order = SalesOrderService(session).copy(actor, sales_order_id, request_id=request_id(request))
    return _complete(idempotency, session, response, _detail_out(order, session), 201)


@router.post(
    "/{sales_order_id}/update-billing-address",
    response_model=SalesOrderOut,
    summary="Copy the customer's current billing address onto a sales order",
    responses={404: {"description": "Sales order not found."}},
)
def update_sales_order_billing_address(
    sales_order_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[SalesOrderCommandRequest | None, Body()] = None,
) -> SalesOrderOut:
    _ = payload
    order = SalesOrderService(session).update_billing_address(
        actor, sales_order_id, request_id=request_id(request)
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


@router.post(
    "/{sales_order_id}/enter",
    response_model=SalesOrderOut,
    summary="Enter a Planned sales order",
    responses={404: {"description": "Sales order not found."}},
)
def enter_sales_order(
    sales_order_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[SalesOrderCommandRequest | None, Body()] = None,
) -> SalesOrderOut:
    _ = payload
    order = SalesOrderService(session).enter(actor, sales_order_id, request_id=request_id(request))
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


@router.post(
    "/{sales_order_id}/plan",
    response_model=SalesOrderOut,
    summary="Return an Entered sales order to Planned",
    responses={404: {"description": "Sales order not found."}},
)
def plan_sales_order(
    sales_order_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[SalesOrderCommandRequest | None, Body()] = None,
) -> SalesOrderOut:
    _ = payload
    order = SalesOrderService(session).plan(actor, sales_order_id, request_id=request_id(request))
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


@router.post(
    "/{sales_order_id}/acknowledge",
    response_model=SalesOrderAcknowledgeOut,
    summary="Acknowledge a sales order",
    responses={404: {"description": "Sales order not found."}},
)
def acknowledge_sales_order(
    sales_order_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_ACKNOWLEDGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[SalesOrderAcknowledgeRequest | None, Body()] = None,
) -> SalesOrderAcknowledgeOut:
    result = SalesOrderService(session).acknowledge(
        actor,
        sales_order_id,
        credit_override_reason=(
            payload.credit_override_reason
            if payload is not None and "credit_override_reason" in payload.model_fields_set
            else None
        ),
        request_id=request_id(request),
    )
    base = _detail_out(result.order, session)
    out = SalesOrderAcknowledgeOut(
        **base.model_dump(),
        credit_exposure=result.credit_exposure,
        credit_limit=result.credit_limit,
        credit_warning=result.credit_warning,
        credit_override_used=result.credit_override_used,
        allocation_requested_lines=len(result.allocation.results),
        allocation_allocated_lines=result.allocation.allocated_line_count,
        allocation_shortfall_lines=result.allocation.shortfall_line_count,
    )
    return _complete(idempotency, session, response, out, 200)  # type: ignore[return-value]


@router.post(
    "/{sales_order_id}/cancel",
    response_model=SalesOrderOut,
    summary="Cancel a sales order",
    responses={404: {"description": "Sales order not found."}},
)
def cancel_sales_order(
    sales_order_id: uuid.UUID,
    payload: SalesOrderReasonRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CANCEL))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SalesOrderOut:
    order = SalesOrderService(session).cancel(
        actor, sales_order_id, reason=payload.reason, request_id=request_id(request)
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


@router.post(
    "/{sales_order_id}/close-short",
    response_model=SalesOrderOut,
    summary="Close a sales order short",
    responses={404: {"description": "Sales order not found."}},
)
def close_short_sales_order(
    sales_order_id: uuid.UUID,
    payload: SalesOrderReasonRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CLOSE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SalesOrderOut:
    order = SalesOrderService(session).close_short_order(
        actor, sales_order_id, reason=payload.reason, request_id=request_id(request)
    )
    return _complete(idempotency, session, response, _detail_out(order, session), 200)


# -- customer hold (O2C-24, via the partners write path) ----------------------------------


@customers_router.post(
    "/{customer_id}/hold",
    response_model=CustomerOut,
    summary="Place a customer on credit hold",
    responses={404: {"description": "Customer not found."}},
)
def hold_customer(
    customer_id: uuid.UUID,
    payload: CustomerHoldRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_HOLD))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerOut:
    customer = CustomerService(session).set_credit_hold(
        actor=actor.login,
        customer_id=customer_id,
        hold=True,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = CustomerOut.model_validate(customer)
    headers = etag_headers(customer.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@customers_router.post(
    "/{customer_id}/unhold",
    response_model=CustomerOut,
    summary="Release a customer credit hold",
    responses={404: {"description": "Customer not found."}},
)
def unhold_customer(
    customer_id: uuid.UUID,
    payload: CustomerHoldRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_HOLD))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerOut:
    customer = CustomerService(session).set_credit_hold(
        actor=actor.login,
        customer_id=customer_id,
        hold=False,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = CustomerOut.model_validate(customer)
    headers = etag_headers(customer.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


__all__ = ["customers_router", "router"]
