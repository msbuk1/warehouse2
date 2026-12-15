"""Promises to pay (feature 25, chunk 3; R2R-74).

One write path: routes call the module functions below, which flush
(never commit — the route owns the transaction and the idempotency
completion). At most one ACTIVE promise may exist per customer (409
precheck, backed by the partial unique index).

Fulfilment measure: ACTIVE CASH payment allocations joined to POSTED
customer receipts dated on/after the promised date, plus the
unallocated amount of those same receipts. PARTY_CREDIT-sourced
allocations never count (their cash was counted at the origin
receipt). ``evaluate_promise`` writes and audits only on transition;
``promise_is_overdue`` is compute-only.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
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
    require_authenticated,
    require_idempotency,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.finance.creditcontrol.models import PromiseToPay
from app.domains.finance.creditcontrol.schemas import (
    PromiseBreakRequest,
    PromiseCancelRequest,
    PromiseCreateRequest,
    PromiseOut,
)
from app.domains.finance.payments.models import Payment, PaymentAllocation
from app.domains.partners.models import Customer
from app.domains.platform.audit import AuditService
from app.domains.platform.money import ZERO, round_line_money

router = APIRouter(prefix="/creditcontrol", tags=["credit-control"])

_VIEW = "sales:creditcontrol:view"
_MANAGE = "sales:creditcontrol:manage"


def _receipt_filters(customer_id: uuid.UUID, promised_date: date) -> list[Any]:
    return [
        Payment.payment_type == "RECEIPT",
        Payment.party_type == "CUSTOMER",
        Payment.customer_id == customer_id,
        Payment.status == "POSTED",
        Payment.document_date >= promised_date,
    ]


def fulfilment_measure(session: Session, promise: PromiseToPay) -> Decimal:
    """Cash received from this customer on/after the promised date.

    Sums ACTIVE CASH allocations on eligible POSTED receipts plus the
    unallocated remainder of those same receipts. PARTY_CREDIT-sourced
    allocations are excluded.
    """
    filters = _receipt_filters(promise.customer_id, promise.promised_date)
    allocated_raw = session.execute(
        select(func.coalesce(func.sum(PaymentAllocation.amount), ZERO))
        .join(Payment, PaymentAllocation.payment_id == Payment.id)
        .where(
            PaymentAllocation.source_type == "CASH",
            PaymentAllocation.status == "ACTIVE",
            *filters,
        )
    ).scalar_one()
    unallocated_raw = session.execute(
        select(func.coalesce(func.sum(Payment.unallocated_amount), ZERO)).where(*filters)
    ).scalar_one()
    return round_line_money(Decimal(str(allocated_raw)) + Decimal(str(unallocated_raw)))


def promise_is_overdue(session: Session, promise: PromiseToPay, today: date | None = None) -> bool:
    """Compute-only overdue check: ACTIVE, past date, measure below amount.

    Never writes; non-ACTIVE promises are not overdue (and the measure is
    not queried for them).
    """
    if promise.status != "ACTIVE":
        return False
    resolved_today = today or date.today()
    if promise.promised_date >= resolved_today:
        return False
    return fulfilment_measure(session, promise) < promise.amount


def evaluate_promise(
    session: Session,
    promise: PromiseToPay,
    actor: str = "system",
    today: date | None = None,
) -> str:
    """Transition an ACTIVE promise to FULFILLED or BROKEN when due.

    FULFILLED when the fulfilment measure reaches the promised amount;
    otherwise BROKEN once ``today`` is past the promised date. Writes and
    audits only on transition and flushes without committing (the caller
    owns the transaction). Returns the resulting status.
    """
    if promise.status != "ACTIVE":
        return promise.status
    measure = fulfilment_measure(session, promise)
    resolved_today = today or date.today()
    now = datetime.now(UTC)
    if measure >= promise.amount:
        promise.status = "FULFILLED"
        promise.fulfilled_at = now
        promise.fulfilled_by = actor
        promise.updated_by = actor
        session.flush()
        AuditService(session).record(
            actor=actor,
            action="creditcontrol.promise_fulfilled",
            entity_type="promise_to_pay",
            entity_id=str(promise.id),
            after={
                "promise_id": str(promise.id),
                "customer_id": str(promise.customer_id),
                "promised_date": promise.promised_date.isoformat(),
                "amount": str(promise.amount),
                "measure": str(measure),
                "status": promise.status,
            },
        )
        session.flush()
        return promise.status
    if resolved_today > promise.promised_date:
        promise.status = "BROKEN"
        promise.broken_at = now
        promise.broken_by = actor
        promise.updated_by = actor
        session.flush()
        AuditService(session).record(
            actor=actor,
            action="creditcontrol.promise_broken",
            entity_type="promise_to_pay",
            entity_id=str(promise.id),
            after={
                "promise_id": str(promise.id),
                "customer_id": str(promise.customer_id),
                "promised_date": promise.promised_date.isoformat(),
                "amount": str(promise.amount),
                "measure": str(measure),
                "status": promise.status,
            },
        )
        session.flush()
        return promise.status
    return promise.status


def promise_out(session: Session, promise: PromiseToPay) -> PromiseOut:
    """API view of a promise with its computed ``is_overdue`` flag."""
    result = PromiseOut.model_validate(promise)
    return result.model_copy(update={"is_overdue": promise_is_overdue(session, promise)})


def get_promise(session: Session, promise_id: uuid.UUID) -> PromiseToPay:
    promise = session.get(PromiseToPay, promise_id)
    if promise is None:
        raise NotFoundError("Promise to pay not found.")
    return promise


def _get_customer(session: Session, customer_id: uuid.UUID) -> Customer:
    customer = session.get(Customer, customer_id)
    if customer is None:
        raise NotFoundError("Customer not found.")
    return customer


def _flush_or_conflict(session: Session, message: str) -> None:
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise ConflictError(message, details={"field": "customer_id"}) from exc


def create_promise(
    session: Session,
    *,
    actor: str,
    customer_id: uuid.UUID,
    promised_date: date,
    amount: Decimal,
    note: str | None = None,
    request_id_value: str | None = None,
) -> PromiseToPay:
    """Record an ACTIVE promise (409 when the customer already has one)."""
    if amount <= 0:
        raise UnprocessableError("amount must be greater than zero.", details={"field": "amount"})
    _get_customer(session, customer_id)
    cleaned_note = note.strip() if isinstance(note, str) else None
    if cleaned_note == "":
        cleaned_note = None
    existing = session.execute(
        select(PromiseToPay.id).where(
            PromiseToPay.customer_id == customer_id,
            PromiseToPay.status == "ACTIVE",
        )
    ).first()
    if existing is not None:
        raise ConflictError(
            "This customer already has an active promise to pay.",
            details={"field": "customer_id", "customer_id": str(customer_id)},
        )
    promise = PromiseToPay(
        customer_id=customer_id,
        promised_date=promised_date,
        amount=amount,
        note=cleaned_note,
        status="ACTIVE",
        created_by=actor,
        updated_by=actor,
    )
    session.add(promise)
    _flush_or_conflict(session, "This customer already has an active promise to pay.")
    AuditService(session).record(
        actor=actor,
        action="creditcontrol.promise_created",
        entity_type="promise_to_pay",
        entity_id=str(promise.id),
        after={
            "promise_id": str(promise.id),
            "customer_id": str(customer_id),
            "promised_date": promised_date.isoformat(),
            "amount": str(amount),
            "note": cleaned_note,
            "status": promise.status,
        },
        request_id=request_id_value,
    )
    session.flush()
    return promise


def cancel_promise(
    session: Session,
    *,
    actor: str,
    promise_id: uuid.UUID,
    reason: str,
    request_id_value: str | None = None,
) -> PromiseToPay:
    """Cancel an ACTIVE promise; a reason is required (409 otherwise)."""
    cleaned_reason = reason.strip() if isinstance(reason, str) else ""
    if not cleaned_reason:
        raise UnprocessableError("A reason is required.", details={"field": "reason"})
    promise = get_promise(session, promise_id)
    if promise.status != "ACTIVE":
        raise ConflictError(
            "Only an active promise can be cancelled.",
            details={"field": "status", "status": promise.status},
        )
    promise.status = "CANCELLED"
    promise.cancelled_at = datetime.now(UTC)
    promise.cancelled_by = actor
    promise.cancel_reason = cleaned_reason
    promise.updated_by = actor
    session.flush()
    AuditService(session).record(
        actor=actor,
        action="creditcontrol.promise_cancelled",
        entity_type="promise_to_pay",
        entity_id=str(promise.id),
        after={
            "promise_id": str(promise.id),
            "customer_id": str(promise.customer_id),
            "status": promise.status,
            "cancel_reason": cleaned_reason,
        },
        reason=cleaned_reason,
        request_id=request_id_value,
    )
    session.flush()
    return promise


def break_promise(
    session: Session,
    *,
    actor: str,
    promise_id: uuid.UUID,
    reason: str | None = None,
    request_id_value: str | None = None,
) -> PromiseToPay:
    """Manually break an ACTIVE promise (409 when not ACTIVE)."""
    promise = get_promise(session, promise_id)
    if promise.status != "ACTIVE":
        raise ConflictError(
            "Only an active promise can be broken.",
            details={"field": "status", "status": promise.status},
        )
    cleaned_reason = reason.strip() if isinstance(reason, str) and reason.strip() else None
    promise.status = "BROKEN"
    promise.broken_at = datetime.now(UTC)
    promise.broken_by = actor
    promise.broken_reason = cleaned_reason
    promise.updated_by = actor
    session.flush()
    AuditService(session).record(
        actor=actor,
        action="creditcontrol.promise_broken",
        entity_type="promise_to_pay",
        entity_id=str(promise.id),
        after={
            "promise_id": str(promise.id),
            "customer_id": str(promise.customer_id),
            "status": promise.status,
            "broken_reason": cleaned_reason,
        },
        reason=cleaned_reason,
        request_id=request_id_value,
    )
    session.flush()
    return promise


def list_promises_for_customer(
    session: Session, customer_id: uuid.UUID, *, offset: int = 0, limit: int = 50
) -> tuple[list[PromiseToPay], int]:
    """Promises for one customer, newest first (404 for unknown customer)."""
    _get_customer(session, customer_id)
    total = session.execute(
        select(func.count())
        .select_from(PromiseToPay)
        .where(PromiseToPay.customer_id == customer_id)
    ).scalar_one()
    rows = (
        session.execute(
            select(PromiseToPay)
            .where(PromiseToPay.customer_id == customer_id)
            .order_by(PromiseToPay.created_at.desc(), PromiseToPay.id.desc())
            .offset(offset)
            .limit(limit)
        )
        .scalars()
        .all()
    )
    return list(rows), int(total)


@router.post(
    "/customers/{customer_id}/promises",
    response_model=PromiseOut,
    status_code=201,
    summary="Record a promise to pay",
    responses={404: {"description": "Customer not found."}},
)
def create_promise_route(
    customer_id: uuid.UUID,
    payload: PromiseCreateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PromiseOut:
    """Record a promise (manage scope); 409 when one is already active."""
    promise = create_promise(
        session,
        actor=actor.login,
        customer_id=customer_id,
        promised_date=payload.promised_date,
        amount=payload.amount,
        note=payload.note,
        request_id_value=request_id(request),
    )
    result = promise_out(session, promise)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.post(
    "/promises/{promise_id}/cancel",
    response_model=PromiseOut,
    summary="Cancel a promise to pay",
    responses={404: {"description": "Promise to pay not found."}},
)
def cancel_promise_route(
    promise_id: uuid.UUID,
    payload: PromiseCancelRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PromiseOut:
    """Cancel an active promise with a reason (manage scope)."""
    promise = cancel_promise(
        session,
        actor=actor.login,
        promise_id=promise_id,
        reason=payload.reason,
        request_id_value=request_id(request),
    )
    result = promise_out(session, promise)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.post(
    "/promises/{promise_id}/break",
    response_model=PromiseOut,
    summary="Break a promise to pay",
    responses={404: {"description": "Promise to pay not found."}},
)
def break_promise_route(
    promise_id: uuid.UUID,
    payload: PromiseBreakRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PromiseOut:
    """Manually break an active promise (manage scope)."""
    promise = break_promise(
        session,
        actor=actor.login,
        promise_id=promise_id,
        reason=payload.reason,
        request_id_value=request_id(request),
    )
    result = promise_out(session, promise)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get(
    "/customers/{customer_id}/promises",
    response_model=Page[PromiseOut],
    summary="List promises to pay for a customer",
    responses={404: {"description": "Customer not found."}},
)
def list_promises(
    customer_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    paging: Annotated[PaginationParams, Depends(pagination)],
) -> Page[PromiseOut]:
    """Promises for one customer, newest first (view scope)."""
    rows, total = list_promises_for_customer(
        session, customer_id, offset=paging.offset, limit=paging.limit
    )
    return Page[PromiseOut](
        data=[promise_out(session, row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


__all__ = [
    "break_promise",
    "cancel_promise",
    "create_promise",
    "evaluate_promise",
    "fulfilment_measure",
    "get_promise",
    "list_promises_for_customer",
    "promise_is_overdue",
    "promise_out",
    "router",
]
