"""Payment API routes (feature 12, P2P-21/22, R2R-27..34/53).

Routes only translate HTTP into ``PaymentService`` calls — the service is
the sole write path. Every write requires an Idempotency-Key; there is no
DELETE or PATCH route, so a posted payment cannot be edited or deleted:
corrections go through ``POST /{id}/reverse``. The stand-alone credit
apply is ``POST /party-credits/{id}/apply`` (DEC-17). Detail reads return
an ETag header (X-11).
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
    require_authenticated,
    require_idempotency,
    require_permission,
)
from app.core.db import get_db
from app.domains.finance.payments.models import (
    STATUS_LABELS,
    PartyCredit,
    Payment,
)
from app.domains.finance.payments.schemas import (
    PartyCreditApplyOut,
    PartyCreditApplyRequest,
    PartyCreditOut,
    PartyCreditPageOut,
    PaymentAllocationOut,
    PaymentCreateRequest,
    PaymentListOut,
    PaymentOut,
    PaymentPageOut,
    PaymentReverseRequest,
)
from app.domains.finance.payments.services import AllocationInput, PaymentService

router = APIRouter(prefix="/payments", tags=["payments"])
party_credits_router = APIRouter(prefix="/party-credits", tags=["payments"])

_VIEW = "purchasing:payment:view"
_CREATE = "purchasing:payment:create"
_REVERSE = "purchasing:payment:reverse"


def _status_label(status: str) -> str:
    return STATUS_LABELS.get(status, str(status))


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
        payment_type=payment.payment_type,
        party_type=payment.party_type,
        source_type=payment.source_type,
        supplier_id=payment.supplier_id,
        customer_id=payment.customer_id,
        payment_method_id=payment.payment_method_id,
        ap_gl_account_id=payment.ap_gl_account_id,
        bank_gl_account_id=payment.bank_gl_account_id,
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
        payment_type=payment.payment_type,
        party_type=payment.party_type,
        source_type=payment.source_type,
        supplier_id=payment.supplier_id,
        payment_method_id=payment.payment_method_id,
        amount=payment.amount,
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


@router.post("", response_model=PaymentOut, status_code=201, summary="Post a supplier payment")
def create_payment(
    payload: PaymentCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentOut:
    payment = PaymentService(session).post(
        actor,
        supplier_id=payload.supplier_id,
        payment_method_id=payload.payment_method_id,
        amount=payload.amount,
        document_date=payload.document_date,
        reference=payload.reference,
        is_prepayment=payload.is_prepayment,
        allocations=[
            AllocationInput(
                purchase_invoice_id=line.purchase_invoice_id,
                amount=line.amount,
                party_credit_id=line.party_credit_id,
            )
            for line in payload.allocations
        ],
        request_id=request_id(request),
    )
    result = _detail_out(payment, session)
    return _complete(idempotency, session, response, result, 201)


@router.get("", response_model=PaymentPageOut, summary="List payments")
def list_payments(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    payment_type: Annotated[str | None, Query()] = None,
    party_type: Annotated[str | None, Query()] = None,
    is_prepayment: Annotated[bool | None, Query()] = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> PaymentPageOut:
    rows, total = PaymentService(session).list_payments(
        offset=paging.offset,
        limit=paging.limit,
        supplier_id=supplier_id,
        status=status,
        payment_type=payment_type,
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
    summary="Get one payment",
    responses={404: {"description": "Payment not found."}},
)
def get_payment(
    payment_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> PaymentOut:
    payment = PaymentService(session).get(payment_id)
    result = _detail_out(payment, session)
    response.headers.update(etag_headers(payment.version))
    return result


@router.post(
    "/{payment_id}/reverse",
    response_model=PaymentOut,
    summary="Reverse a posted payment",
    responses={404: {"description": "Payment not found."}},
)
def reverse_payment(
    payment_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_REVERSE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[PaymentReverseRequest | None, Body()] = None,
) -> PaymentOut:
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
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    party_type: Annotated[str | None, Query()] = None,
) -> PartyCreditPageOut:
    rows, total = PaymentService(session).list_party_credits(
        offset=paging.offset,
        limit=paging.limit,
        supplier_id=supplier_id,
        status=status,
        party_type=party_type,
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
    summary="Apply held supplier credit to an invoice",
    responses={404: {"description": "Party credit not found."}},
)
def apply_party_credit(
    party_credit_id: uuid.UUID,
    payload: PartyCreditApplyRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PartyCreditApplyOut:
    service = PaymentService(session)
    outcome = service.apply_credit(
        actor,
        party_credit_id,
        purchase_invoice_id=payload.purchase_invoice_id,
        amount=payload.amount,
        request_id=request_id(request),
    )
    credit = outcome.party_credit
    result = PartyCreditApplyOut(
        id=credit.id,
        status=credit.status,
        amount=credit.amount,
        applied_amount=credit.applied_amount,
        remaining_amount=credit.remaining_amount,
        allocation_id=outcome.allocation.id,
        purchase_invoice_id=outcome.purchase_invoice.id,
        invoice_status=outcome.purchase_invoice.status,
        invoice_open_balance=service.open_balance(outcome.purchase_invoice),
    )
    headers = etag_headers(credit.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


__all__ = ["party_credits_router", "router"]
