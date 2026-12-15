"""Invoice disputes (feature 25, chunk 3; R2R-74).

One write path: routes call the module functions below, which flush (never
commit — the route owns the transaction and the idempotency completion).
A dispute is opened against a sales ``INVOICE`` document only; at most one
ACTIVE dispute may exist per invoice (409 precheck, backed by the partial
unique index). Disputes suppress invoice from reminders (chunk 4) but
never from statements: statement builds ignore disputes entirely.

Handlers commit after completing the idempotency record, like the
statement-run routes.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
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
from app.domains.finance.creditcontrol.models import InvoiceDispute
from app.domains.finance.creditcontrol.schemas import (
    DisputeCloseRequest,
    DisputeCreateRequest,
    DisputeOut,
)
from app.domains.platform.audit import AuditService
from app.domains.sales.invoices.models import SalesInvoice

router = APIRouter(prefix="/creditcontrol", tags=["credit-control"])

_VIEW = "sales:creditcontrol:view"
_MANAGE = "sales:creditcontrol:manage"


def active_dispute_invoice_ids(
    session: Session, invoice_ids: Iterable[uuid.UUID]
) -> set[uuid.UUID]:
    """Invoice ids (from the input) that currently have an ACTIVE dispute.

    Consumed by reminder generation (chunk 4) to suppress disputed
    invoices. An empty input short-circuits to an empty set.
    """
    ids = list(invoice_ids)
    if not ids:
        return set()
    rows = (
        session.execute(
            select(InvoiceDispute.sales_invoice_id).where(
                InvoiceDispute.sales_invoice_id.in_(ids),
                InvoiceDispute.status == "ACTIVE",
            )
        )
        .scalars()
        .all()
    )
    return set(rows)


def get_dispute(session: Session, dispute_id: uuid.UUID) -> InvoiceDispute:
    dispute = session.get(InvoiceDispute, dispute_id)
    if dispute is None:
        raise NotFoundError("Invoice dispute not found.")
    return dispute


def _get_sales_invoice(session: Session, invoice_id: uuid.UUID) -> SalesInvoice:
    invoice = session.get(SalesInvoice, invoice_id)
    if invoice is None:
        raise NotFoundError("Sales invoice not found.")
    return invoice


def _flush_or_conflict(session: Session, message: str) -> None:
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise ConflictError(message, details={"field": "sales_invoice_id"}) from exc


def open_dispute(
    session: Session,
    *,
    actor: str,
    invoice_id: uuid.UUID,
    reason: str,
    request_id_value: str | None = None,
) -> InvoiceDispute:
    """Open an ACTIVE dispute on one invoice (409 if one is already active)."""
    cleaned_reason = reason.strip() if isinstance(reason, str) else ""
    if not cleaned_reason:
        raise UnprocessableError("A reason is required.", details={"field": "reason"})
    invoice = _get_sales_invoice(session, invoice_id)
    if invoice.invoice_type != "INVOICE":
        raise UnprocessableError(
            "Disputes can only be opened against an invoice, not a credit note.",
            details={"field": "invoice_id", "invoice_type": invoice.invoice_type},
        )
    existing = session.execute(
        select(InvoiceDispute.id).where(
            InvoiceDispute.sales_invoice_id == invoice_id,
            InvoiceDispute.status == "ACTIVE",
        )
    ).first()
    if existing is not None:
        raise ConflictError(
            "This invoice already has an active dispute.",
            details={"field": "sales_invoice_id", "sales_invoice_id": str(invoice_id)},
        )
    dispute = InvoiceDispute(
        sales_invoice_id=invoice_id,
        status="ACTIVE",
        reason=cleaned_reason,
        opened_by=actor,
        opened_at=datetime.now(UTC),
    )
    session.add(dispute)
    _flush_or_conflict(session, "This invoice already has an active dispute.")
    AuditService(session).record(
        actor=actor,
        action="creditcontrol.dispute_opened",
        entity_type="invoice_dispute",
        entity_id=str(dispute.id),
        after={
            "dispute_id": str(dispute.id),
            "sales_invoice_id": str(invoice_id),
            "reason": cleaned_reason,
            "status": dispute.status,
        },
        request_id=request_id_value,
    )
    session.flush()
    return dispute


def close_dispute(
    session: Session,
    *,
    actor: str,
    dispute_id: uuid.UUID,
    outcome: str,
    request_id_value: str | None = None,
) -> InvoiceDispute:
    """Close an ACTIVE dispute with an outcome (trimmed, at least 3 chars)."""
    cleaned_outcome = outcome.strip() if isinstance(outcome, str) else ""
    if len(cleaned_outcome) < 3:
        raise UnprocessableError(
            "An outcome of at least 3 characters is required.",
            details={"field": "outcome"},
        )
    dispute = get_dispute(session, dispute_id)
    if dispute.status != "ACTIVE":
        raise ConflictError(
            "This dispute is already closed.",
            details={"field": "status", "status": dispute.status},
        )
    dispute.status = "CLOSED"
    dispute.outcome = cleaned_outcome
    dispute.closed_by = actor
    dispute.closed_at = datetime.now(UTC)
    session.flush()
    AuditService(session).record(
        actor=actor,
        action="creditcontrol.dispute_closed",
        entity_type="invoice_dispute",
        entity_id=str(dispute.id),
        after={
            "dispute_id": str(dispute.id),
            "sales_invoice_id": str(dispute.sales_invoice_id),
            "outcome": cleaned_outcome,
            "status": dispute.status,
        },
        request_id=request_id_value,
    )
    session.flush()
    return dispute


def list_disputes_for_invoice(
    session: Session, invoice_id: uuid.UUID, *, offset: int = 0, limit: int = 50
) -> tuple[list[InvoiceDispute], int]:
    """All disputes for one invoice, newest first (404 for unknown invoice)."""
    _get_sales_invoice(session, invoice_id)
    total = session.execute(
        select(func.count())
        .select_from(InvoiceDispute)
        .where(InvoiceDispute.sales_invoice_id == invoice_id)
    ).scalar_one()
    rows = (
        session.execute(
            select(InvoiceDispute)
            .where(InvoiceDispute.sales_invoice_id == invoice_id)
            .order_by(InvoiceDispute.opened_at.desc(), InvoiceDispute.id.desc())
            .offset(offset)
            .limit(limit)
        )
        .scalars()
        .all()
    )
    return list(rows), int(total)


@router.post(
    "/sales-invoices/{invoice_id}/disputes",
    response_model=DisputeOut,
    status_code=201,
    summary="Open a dispute on a sales invoice",
    responses={404: {"description": "Sales invoice not found."}},
)
def create_dispute(
    invoice_id: uuid.UUID,
    payload: DisputeCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> DisputeOut:
    """Open a dispute (manage scope); 409 when one is already active."""
    dispute = open_dispute(
        session,
        actor=actor.login,
        invoice_id=invoice_id,
        reason=payload.reason,
        request_id_value=request_id(request),
    )
    result = DisputeOut.model_validate(dispute)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.post(
    "/disputes/{dispute_id}/close",
    response_model=DisputeOut,
    summary="Close an invoice dispute",
    responses={404: {"description": "Invoice dispute not found."}},
)
def close_dispute_route(
    dispute_id: uuid.UUID,
    payload: DisputeCloseRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> DisputeOut:
    """Close a dispute with its outcome (manage scope)."""
    dispute = close_dispute(
        session,
        actor=actor.login,
        dispute_id=dispute_id,
        outcome=payload.outcome,
        request_id_value=request_id(request),
    )
    result = DisputeOut.model_validate(dispute)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get(
    "/sales-invoices/{invoice_id}/disputes",
    response_model=Page[DisputeOut],
    summary="List disputes for a sales invoice",
    responses={404: {"description": "Sales invoice not found."}},
)
def list_disputes(
    invoice_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    paging: Annotated[PaginationParams, Depends(pagination)],
) -> Page[DisputeOut]:
    """Disputes on one invoice, newest first (view scope)."""
    rows, total = list_disputes_for_invoice(
        session, invoice_id, offset=paging.offset, limit=paging.limit
    )
    return Page[DisputeOut](
        data=[DisputeOut.model_validate(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


__all__ = [
    "active_dispute_invoice_ids",
    "close_dispute",
    "get_dispute",
    "list_disputes_for_invoice",
    "open_dispute",
    "router",
]
