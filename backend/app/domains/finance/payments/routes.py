"""Payment API routes (feature 12 AP; feature 17 AR receipts).

Routes only translate HTTP into ``PaymentService`` calls — the service is
the sole write path. Every write requires an Idempotency-Key; there is no
DELETE or PATCH route, so a posted payment cannot be edited or deleted:
corrections go through ``POST /{id}/reverse``. The stand-alone credit
apply is ``POST /party-credits/{id}/apply`` (DEC-17). Detail reads return
an ETag header (X-11).

Permission split by direction (feature 17): PAYMENTs keep the
``purchasing:payment:*`` scopes; RECEIPTs use ``finance:receipt:*``.
Reads accept either view scope but only ever return the side(s) the
caller may see (a purchasing-only caller keeps seeing exactly the
feature-12 PAYMENT set).
"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Body, Depends, Query, Request, Response
from sqlalchemy import select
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
    require_any_permission,
    require_authenticated,
    require_idempotency,
)
from app.core.db import get_db
from app.core.errors import PermissionDeniedError, UnprocessableError
from app.domains.finance.currency.conversion import DocumentCurrencyService
from app.domains.finance.payments.models import (
    STATUS_LABELS,
    PartyCredit,
    Payment,
)
from app.domains.finance.payments.schemas import (
    PartyCreditApplyOldestFirstOut,
    PartyCreditApplyOldestFirstRequest,
    PartyCreditApplyOut,
    PartyCreditApplyRequest,
    PartyCreditOldestFirstApplicationOut,
    PartyCreditOut,
    PartyCreditPageOut,
    PaymentAllocationOut,
    PaymentCreateRequest,
    PaymentListOut,
    PaymentOut,
    PaymentPageOut,
    PaymentReverseRequest,
)
from app.domains.finance.payments.services import (
    AllocationInput,
    PaymentService,
    ReceiptAllocationInput,
)
from app.domains.sales.invoices.balances import open_balance as sales_open_balance

router = APIRouter(prefix="/payments", tags=["payments"])
party_credits_router = APIRouter(prefix="/party-credits", tags=["payments"])

_VIEW = "purchasing:payment:view"
_CREATE = "purchasing:payment:create"
_REVERSE = "purchasing:payment:reverse"
_RECEIPT_VIEW = "finance:receipt:view"
_RECEIPT_POST = "finance:receipt:post"
_RECEIPT_REVERSE = "finance:receipt:reverse"


def _require_scope(actor: ActorContext, scope: str) -> None:
    if scope not in actor.permissions:
        raise PermissionDeniedError(
            "You do not have permission to perform this action.",
            details={"required_scope": scope},
        )


def _status_label(status: str) -> str:
    return STATUS_LABELS.get(status, str(status))


def _oldest_first_credit_status(status: str) -> str:
    # Fixed feature contract exposes OPEN | APPLIED for the oldest-first apply;
    # the domain/table status for a fully applied credit remains EXHAUSTED.
    return "APPLIED" if status == "EXHAUSTED" else status


def _credit_id_for(session: Session, payment: Payment) -> uuid.UUID | None:
    credit_id = session.execute(
        select(PartyCredit.id).where(PartyCredit.source_payment_id == payment.id)
    ).scalar_one_or_none()
    return credit_id


def _credit_out(credit: PartyCredit) -> PartyCreditOut:
    return PartyCreditOut(
        id=credit.id,
        party_type=credit.party_type,
        supplier_id=credit.supplier_id,
        customer_id=credit.customer_id,
        status=credit.status,
        version=credit.version,
        amount=credit.amount,
        applied_amount=credit.applied_amount,
        remaining_amount=credit.remaining_amount,
        source_payment_id=credit.source_payment_id,
        reference=credit.reference,
        created_by=credit.created_by,
        created_at=credit.created_at,
        updated_at=credit.updated_at,
    )


def _detail_out(payment: Payment, session: Session) -> PaymentOut:
    return PaymentOut(
        id=payment.id,
        document_type=payment.document_type,
        document_number=payment.document_number,
        status=payment.status,
        status_label=_status_label(payment.status),
        version=payment.version,
        currency_code=payment.currency_code,
        exchange_rate=payment.exchange_rate,
        rate_source=payment.rate_source,
        forward_contract_ref=payment.forward_contract_ref,
        amount_base=payment.amount_base,
        rate_feed_variance_pct=DocumentCurrencyService(session).tolerance_variance_pct(
            currency_code=payment.currency_code,
            document_date=payment.accounting_date,
            rate=payment.exchange_rate,
        ),
        payment_type=payment.payment_type,
        party_type=payment.party_type,
        source_type=payment.source_type,
        source_document_type=payment.source_document_type,
        source_document_id=payment.source_document_id,
        supplier_id=payment.supplier_id,
        customer_id=payment.customer_id,
        payment_method_id=payment.payment_method_id,
        ap_gl_account_id=payment.ap_gl_account_id,
        ar_gl_account_id=payment.ar_gl_account_id,
        bank_gl_account_id=payment.bank_gl_account_id,
        bank_account_id=payment.bank_account_id,
        amount=payment.amount,
        allocated_amount=payment.allocated_amount,
        unallocated_amount=payment.unallocated_amount,
        is_prepayment=payment.is_prepayment,
        reference=payment.reference,
        document_date=payment.document_date,
        accounting_date=payment.accounting_date,
        is_late=payment.is_late,
        journal_entry_id=payment.journal_entry_id,
        reversal_journal_entry_id=payment.reversal_journal_entry_id,
        party_credit_id=_credit_id_for(session, payment),
        reversed_by=payment.reversed_by,
        reversed_at=payment.reversed_at,
        reversal_reason=payment.reversal_reason,
        created_by=payment.created_by,
        created_at=payment.created_at,
        updated_at=payment.updated_at,
        allocations=[PaymentAllocationOut.model_validate(row) for row in payment.allocations],
    )


def _list_out(payment: Payment) -> PaymentListOut:
    return PaymentListOut(
        id=payment.id,
        document_number=payment.document_number,
        status=payment.status,
        status_label=_status_label(payment.status),
        version=payment.version,
        currency_code=payment.currency_code,
        exchange_rate=payment.exchange_rate,
        rate_source=payment.rate_source,
        forward_contract_ref=payment.forward_contract_ref,
        payment_type=payment.payment_type,
        party_type=payment.party_type,
        source_type=payment.source_type,
        supplier_id=payment.supplier_id,
        customer_id=payment.customer_id,
        payment_method_id=payment.payment_method_id,
        amount=payment.amount,
        amount_base=payment.amount_base,
        allocated_amount=payment.allocated_amount,
        unallocated_amount=payment.unallocated_amount,
        is_prepayment=payment.is_prepayment,
        document_date=payment.document_date,
        accounting_date=payment.accounting_date,
        is_late=payment.is_late,
        journal_entry_id=payment.journal_entry_id,
        created_at=payment.created_at,
        updated_at=payment.updated_at,
    )


def _complete(
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    result: PaymentOut,
    status_code: int,
) -> PaymentOut:
    headers = etag_headers(result.version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    response.headers.update(headers)
    return result


# -- payments ---------------------------------------------------------------------


@router.post("", response_model=PaymentOut, status_code=201, summary="Post a payment or receipt")
def create_payment(
    payload: PaymentCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_any_permission(_CREATE, _RECEIPT_POST))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentOut:
    payment_type = payload.payment_type.strip().upper()
    service = PaymentService(session)
    if payment_type == "RECEIPT":
        _require_scope(actor, _RECEIPT_POST)
        if payload.customer_id is None:
            raise UnprocessableError(
                "customer_id is required for a receipt.", details={"field": "customer_id"}
            )
        for index, line in enumerate(payload.allocations, start=1):
            if line.sales_invoice_id is None or line.purchase_invoice_id is not None:
                raise UnprocessableError(
                    f"Allocation {index}: a receipt allocation names exactly one sales invoice.",
                    details={"field": "sales_invoice_id", "line": index},
                )
        payment = service.post_receipt(
            actor,
            customer_id=payload.customer_id,
            bank_account_id=payload.bank_account_id,
            payment_method_id=payload.payment_method_id,
            amount=payload.amount,
            document_date=payload.document_date,
            reference=payload.reference,
            is_prepayment=payload.is_prepayment,
            allocations=[
                ReceiptAllocationInput(
                    sales_invoice_id=line.sales_invoice_id,  # type: ignore[arg-type]
                    amount=line.amount,
                    party_credit_id=line.party_credit_id,
                )
                for line in payload.allocations
            ],
            currency_code=payload.currency_code or "GBP",
            exchange_rate=payload.exchange_rate,
            rate_source=payload.rate_source,
            forward_contract_ref=payload.forward_contract_ref,
            request_id=request_id(request),
        )
    elif payment_type == "PAYMENT":
        _require_scope(actor, _CREATE)
        if payload.supplier_id is None:
            raise UnprocessableError(
                "supplier_id is required for a payment.", details={"field": "supplier_id"}
            )
        for index, line in enumerate(payload.allocations, start=1):
            if line.purchase_invoice_id is None:
                raise UnprocessableError(
                    f"Allocation {index}: a payment allocation names a purchase invoice.",
                    details={"field": "purchase_invoice_id", "line": index},
                )
        payment = service.post(
            actor,
            supplier_id=payload.supplier_id,
            bank_account_id=payload.bank_account_id,
            payment_method_id=payload.payment_method_id,
            amount=payload.amount,
            document_date=payload.document_date,
            reference=payload.reference,
            is_prepayment=payload.is_prepayment,
            allocations=[
                AllocationInput(
                    purchase_invoice_id=line.purchase_invoice_id,  # type: ignore[arg-type]
                    amount=line.amount,
                    party_credit_id=line.party_credit_id,
                )
                for line in payload.allocations
            ],
            currency_code=payload.currency_code or "GBP",
            exchange_rate=payload.exchange_rate,
            rate_source=payload.rate_source,
            forward_contract_ref=payload.forward_contract_ref,
            request_id=request_id(request),
        )
    else:
        raise UnprocessableError(
            "payment_type must be PAYMENT or RECEIPT.", details={"field": "payment_type"}
        )
    result = _detail_out(payment, session)
    return _complete(idempotency, session, response, result, 201)


@router.get("", response_model=PaymentPageOut, summary="List payments and receipts")
def list_payments(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_any_permission(_VIEW, _RECEIPT_VIEW))],
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    payment_type: Annotated[str | None, Query()] = None,
    party_type: Annotated[str | None, Query()] = None,
    is_prepayment: Annotated[bool | None, Query()] = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> PaymentPageOut:
    has_ap = _VIEW in actor.permissions
    has_ar = _RECEIPT_VIEW in actor.permissions
    if not has_ap and not has_ar:
        raise PermissionDeniedError(
            "You do not have permission to perform this action.",
            details={"required_scope": _VIEW},
        )
    effective_type = payment_type.strip().upper() if payment_type else None
    if effective_type == "RECEIPT" and not has_ar:
        _require_scope(actor, _RECEIPT_VIEW)
    if effective_type == "PAYMENT" and not has_ap:
        _require_scope(actor, _VIEW)
    if effective_type is None:
        if has_ap and not has_ar:
            effective_type = "PAYMENT"
        elif has_ar and not has_ap:
            effective_type = "RECEIPT"
    rows, total = PaymentService(session).list_payments(
        offset=paging.offset,
        limit=paging.limit,
        supplier_id=supplier_id,
        customer_id=customer_id,
        status=status,
        payment_type=effective_type,
        party_type=party_type,
        is_prepayment=is_prepayment,
        search=search,
        date_from=date_from,
        date_to=date_to,
        sort=paging.sort,
        filter=paging.filter,
    )
    return PaymentPageOut(
        data=[_list_out(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.get(
    "/{payment_id}",
    response_model=PaymentOut,
    summary="Get one payment or receipt",
    responses={404: {"description": "Payment not found."}},
)
def get_payment(
    payment_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_any_permission(_VIEW, _RECEIPT_VIEW))],
) -> PaymentOut:
    payment = PaymentService(session).get(payment_id)
    _require_scope(actor, _RECEIPT_VIEW if payment.payment_type == "RECEIPT" else _VIEW)
    result = _detail_out(payment, session)
    response.headers.update(etag_headers(payment.version))
    return result


@router.post(
    "/{payment_id}/reverse",
    response_model=PaymentOut,
    summary="Reverse a posted payment or receipt",
    responses={404: {"description": "Payment not found."}},
)
def reverse_payment(
    payment_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_any_permission(_REVERSE, _RECEIPT_REVERSE))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[PaymentReverseRequest | None, Body()] = None,
) -> PaymentOut:
    peek = session.get(Payment, payment_id)
    _require_scope(
        actor,
        _RECEIPT_REVERSE if peek is not None and peek.payment_type == "RECEIPT" else _REVERSE,
    )
    payment = PaymentService(session).reverse(
        actor,
        payment_id,
        reason=payload.reason if payload is not None else None,
        request_id=request_id(request),
    )
    result = _detail_out(payment, session)
    return _complete(idempotency, session, response, result, 200)


# -- party credits ------------------------------------------------------------------


@party_credits_router.get(
    "", response_model=PartyCreditPageOut, summary="List party credits on account"
)
def list_party_credits(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_any_permission(_VIEW, _RECEIPT_VIEW))],
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    party_type: Annotated[str | None, Query()] = None,
) -> PartyCreditPageOut:
    has_ap = _VIEW in actor.permissions
    has_ar = _RECEIPT_VIEW in actor.permissions
    if not has_ap and not has_ar:
        raise PermissionDeniedError(
            "You do not have permission to perform this action.",
            details={"required_scope": _VIEW},
        )
    effective_party = party_type.strip().upper() if party_type else None
    if effective_party == "CUSTOMER" and not has_ar:
        _require_scope(actor, _RECEIPT_VIEW)
    if effective_party == "SUPPLIER" and not has_ap:
        _require_scope(actor, _VIEW)
    if effective_party is None:
        if has_ap and not has_ar:
            effective_party = "SUPPLIER"
        elif has_ar and not has_ap:
            effective_party = "CUSTOMER"
    rows, total = PaymentService(session).list_party_credits(
        offset=paging.offset,
        limit=paging.limit,
        supplier_id=supplier_id,
        customer_id=customer_id,
        status=status,
        party_type=effective_party,
        sort=paging.sort,
        filter=paging.filter,
    )
    return PartyCreditPageOut(
        data=[_credit_out(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@party_credits_router.post(
    "/{party_credit_id}/apply",
    response_model=PartyCreditApplyOut,
    summary="Apply held party credit to an invoice",
    responses={404: {"description": "Party credit not found."}},
)
def apply_party_credit(
    party_credit_id: uuid.UUID,
    payload: PartyCreditApplyRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_any_permission(_CREATE, _RECEIPT_POST))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PartyCreditApplyOut:
    service = PaymentService(session)
    credit = service.get_party_credit(party_credit_id)
    if credit.party_type == "CUSTOMER":
        _require_scope(actor, _RECEIPT_POST)
        if payload.sales_invoice_id is None:
            raise UnprocessableError(
                "sales_invoice_id is required to apply customer credit.",
                details={"field": "sales_invoice_id"},
            )
        outcome = service.apply_customer_credit(
            actor,
            party_credit_id,
            sales_invoice_id=payload.sales_invoice_id,
            amount=payload.amount,
            request_id=request_id(request),
        )
        applied_credit = outcome.party_credit
        result = PartyCreditApplyOut(
            id=applied_credit.id,
            status=applied_credit.status,
            amount=applied_credit.amount,
            applied_amount=applied_credit.applied_amount,
            remaining_amount=applied_credit.remaining_amount,
            allocation_id=outcome.allocation.id,
            purchase_invoice_id=None,
            sales_invoice_id=outcome.sales_invoice.id,
            invoice_status=outcome.sales_invoice.status,
            invoice_open_balance=sales_open_balance(session, outcome.sales_invoice),
        )
    else:
        _require_scope(actor, _CREATE)
        if payload.purchase_invoice_id is None:
            raise UnprocessableError(
                "purchase_invoice_id is required to apply supplier credit.",
                details={"field": "purchase_invoice_id"},
            )
        ap_outcome = service.apply_credit(
            actor,
            party_credit_id,
            purchase_invoice_id=payload.purchase_invoice_id,
            amount=payload.amount,
            request_id=request_id(request),
        )
        applied_credit = ap_outcome.party_credit
        result = PartyCreditApplyOut(
            id=applied_credit.id,
            status=applied_credit.status,
            amount=applied_credit.amount,
            applied_amount=applied_credit.applied_amount,
            remaining_amount=applied_credit.remaining_amount,
            allocation_id=ap_outcome.allocation.id,
            purchase_invoice_id=ap_outcome.purchase_invoice.id,
            sales_invoice_id=None,
            invoice_status=ap_outcome.purchase_invoice.status,
            invoice_open_balance=service.open_balance(ap_outcome.purchase_invoice),
        )
    headers = etag_headers(applied_credit.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@party_credits_router.post(
    "/{party_credit_id}/apply-oldest-first",
    response_model=PartyCreditApplyOldestFirstOut,
    summary="Apply held customer credit to open invoices oldest-first",
    responses={404: {"description": "Party credit not found."}},
)
def apply_party_credit_oldest_first(
    party_credit_id: uuid.UUID,
    payload: PartyCreditApplyOldestFirstRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_any_permission(_CREATE, _RECEIPT_POST))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PartyCreditApplyOldestFirstOut:
    service = PaymentService(session)
    credit = service.get_party_credit(party_credit_id)
    if credit.party_type == "CUSTOMER":
        _require_scope(actor, _RECEIPT_POST)
    outcome = service.apply_customer_credit_oldest_first(
        actor,
        party_credit_id,
        amount=payload.amount,
        request_id=request_id(request),
    )
    applied_credit = outcome.party_credit
    result = PartyCreditApplyOldestFirstOut(
        id=applied_credit.id,
        status=_oldest_first_credit_status(applied_credit.status),
        amount=applied_credit.amount,
        applied_amount=applied_credit.applied_amount,
        remaining_amount=applied_credit.remaining_amount,
        amount_requested=outcome.amount_requested,
        amount_applied=outcome.amount_applied,
        applications=[
            PartyCreditOldestFirstApplicationOut(
                allocation_id=item.allocation.id,
                sales_invoice_id=item.sales_invoice.id,
                document_number=item.sales_invoice.document_number,
                invoice_status=item.sales_invoice.status,
                invoice_open_balance=item.invoice_open_balance,
                amount=item.amount,
            )
            for item in outcome.applications
        ],
    )
    headers = etag_headers(applied_credit.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


__all__ = ["party_credits_router", "router"]
