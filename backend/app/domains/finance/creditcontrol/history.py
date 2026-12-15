"""Per-customer account history (feature 25, chunk 3).

Merges five streams into one newest-first timeline: statements,
reminders, invoice disputes, promises to pay, and credit-hold changes
(from the partners audit stream). Fetching is bounded: each included
stream contributes at most ``page * page_size + page_size`` rows (the
requested page plus one buffer page), ordered newest first in SQL;
the merged slice is then sorted in Python by ``(occurred_at,
kind:id)`` descending for a deterministic tiebreak. Pagination totals
are exact per-stream COUNTs summed after the ``types`` filter.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    Page,
    PageMeta,
    PaginationParams,
    PermissionScope,
    pagination,
    require_authenticated,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import NotFoundError, UnprocessableError
from app.domains.finance.creditcontrol.models import (
    InvoiceDispute,
    PromiseToPay,
    Reminder,
    Statement,
)
from app.domains.finance.creditcontrol.schemas import AccountHistoryEntryOut
from app.domains.partners.models import Customer
from app.domains.platform.models import AuditEvent
from app.domains.sales.invoices.models import SalesInvoice

router = APIRouter(prefix="/creditcontrol", tags=["credit-control"])

_VIEW = "sales:creditcontrol:view"

HISTORY_KINDS = ("statement", "reminder", "dispute", "promise", "hold")

_HOLD_ACTIONS = (
    "partners.customer_credit_hold_set",
    "partners.customer_credit_hold_cleared",
)


def parse_history_types(raw: str | None) -> tuple[str, ...]:
    """Parse the comma-separated ``types`` filter (unknown values are 422)."""
    if raw is None or not raw.strip():
        return HISTORY_KINDS
    tokens = [token.strip().lower() for token in raw.split(",") if token.strip()]
    unknown = [token for token in tokens if token not in HISTORY_KINDS]
    if unknown:
        raise UnprocessableError(
            "Unknown account history type(s): " + ", ".join(unknown) + ".",
            details={"field": "types", "types": unknown},
        )
    # Dedupe while preserving caller order.
    return tuple(dict.fromkeys(tokens))


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def _statement_entry(statement: Statement) -> AccountHistoryEntryOut:
    occurred = statement.rendered_at or statement.created_at
    return AccountHistoryEntryOut(
        kind="statement",
        occurred_at=_aware(occurred),
        id=str(statement.id),
        title="Statement",
        status=statement.status,
        period_from=statement.period_from,
        period_to=statement.period_to,
        version=statement.version,
        closing_balance=statement.closing_balance,
    )


def _reminder_entry(reminder: Reminder) -> AccountHistoryEntryOut:
    occurred = reminder.issued_at or reminder.created_at
    return AccountHistoryEntryOut(
        kind="reminder",
        occurred_at=_aware(occurred),
        id=str(reminder.id),
        title="Reminder",
        status=reminder.status,
        step_days_overdue=reminder.step_days_overdue,
        interval_days=reminder.interval_days,
    )


def _dispute_entry(dispute: InvoiceDispute) -> AccountHistoryEntryOut:
    return AccountHistoryEntryOut(
        kind="dispute",
        occurred_at=_aware(dispute.opened_at),
        id=str(dispute.id),
        title="Invoice dispute",
        status=dispute.status,
        sales_invoice_id=dispute.sales_invoice_id,
        reason=dispute.reason,
        outcome=dispute.outcome,
        opened_at=_aware(dispute.opened_at),
        closed_at=_aware(dispute.closed_at) if dispute.closed_at is not None else None,
    )


def _promise_entry(promise: PromiseToPay) -> AccountHistoryEntryOut:
    return AccountHistoryEntryOut(
        kind="promise",
        occurred_at=_aware(promise.created_at),
        id=str(promise.id),
        title="Promise to pay",
        status=promise.status,
        promised_date=promise.promised_date,
        amount=promise.amount,
        note=promise.note,
    )


def _hold_entry(event: AuditEvent) -> AccountHistoryEntryOut:
    placed = event.action == "partners.customer_credit_hold_set"
    return AccountHistoryEntryOut(
        kind="hold",
        occurred_at=_aware(event.occurred_at),
        id=str(event.id),
        title="Credit hold placed" if placed else "Credit hold lifted",
        status="ON_HOLD" if placed else "CLEARED",
        reason=event.reason,
        action=event.action,
        actor=event.actor,
    )


def list_account_history(
    session: Session,
    customer_id: uuid.UUID,
    *,
    kinds: tuple[str, ...] = HISTORY_KINDS,
    page: int = 1,
    page_size: int = 50,
) -> tuple[list[AccountHistoryEntryOut], int]:
    """Merged newest-first history slice plus the exact filtered total.

    Per included stream at most ``page * page_size + page_size`` rows are
    fetched (bounded), then merge-sorted by ``(occurred_at, kind:id)``
    descending and sliced to the requested page.
    """
    if session.get(Customer, customer_id) is None:
        raise NotFoundError("Customer not found.")
    unknown = [kind for kind in kinds if kind not in HISTORY_KINDS]
    if unknown:
        raise UnprocessableError(
            "Unknown account history type(s): " + ", ".join(unknown) + ".",
            details={"field": "types", "types": unknown},
        )
    fetch_limit = page * page_size + page_size
    offset = (page - 1) * page_size
    entries: list[AccountHistoryEntryOut] = []
    total = 0

    if "statement" in kinds:
        filters: list[Any] = [Statement.customer_id == customer_id]
        total += int(
            session.execute(
                select(func.count()).select_from(Statement).where(*filters)
            ).scalar_one()
        )
        occurred_expr = func.coalesce(Statement.rendered_at, Statement.created_at)
        rows = (
            session.execute(
                select(Statement)
                .where(*filters)
                .order_by(occurred_expr.desc(), Statement.id.desc())
                .limit(fetch_limit)
            )
            .scalars()
            .all()
        )
        entries.extend(_statement_entry(row) for row in rows)

    if "reminder" in kinds:
        filters = [Reminder.customer_id == customer_id]
        total += int(
            session.execute(select(func.count()).select_from(Reminder).where(*filters)).scalar_one()
        )
        occurred_expr = func.coalesce(Reminder.issued_at, Reminder.created_at)
        reminder_rows = (
            session.execute(
                select(Reminder)
                .where(*filters)
                .order_by(occurred_expr.desc(), Reminder.id.desc())
                .limit(fetch_limit)
            )
            .scalars()
            .all()
        )
        entries.extend(_reminder_entry(row) for row in reminder_rows)

    if "dispute" in kinds:
        dispute_filters: list[Any] = [SalesInvoice.customer_id == customer_id]
        total += int(
            session.execute(
                select(func.count())
                .select_from(InvoiceDispute)
                .join(SalesInvoice, InvoiceDispute.sales_invoice_id == SalesInvoice.id)
                .where(*dispute_filters)
            ).scalar_one()
        )
        dispute_rows = (
            session.execute(
                select(InvoiceDispute)
                .join(SalesInvoice, InvoiceDispute.sales_invoice_id == SalesInvoice.id)
                .where(*dispute_filters)
                .order_by(InvoiceDispute.opened_at.desc(), InvoiceDispute.id.desc())
                .limit(fetch_limit)
            )
            .scalars()
            .all()
        )
        entries.extend(_dispute_entry(row) for row in dispute_rows)

    if "promise" in kinds:
        filters = [PromiseToPay.customer_id == customer_id]
        total += int(
            session.execute(
                select(func.count()).select_from(PromiseToPay).where(*filters)
            ).scalar_one()
        )
        promise_rows = (
            session.execute(
                select(PromiseToPay)
                .where(*filters)
                .order_by(PromiseToPay.created_at.desc(), PromiseToPay.id.desc())
                .limit(fetch_limit)
            )
            .scalars()
            .all()
        )
        entries.extend(_promise_entry(row) for row in promise_rows)

    if "hold" in kinds:
        filters = [
            AuditEvent.entity_type == "customer",
            AuditEvent.entity_id == str(customer_id),
            AuditEvent.action.in_(_HOLD_ACTIONS),
        ]
        total += int(
            session.execute(
                select(func.count()).select_from(AuditEvent).where(*filters)
            ).scalar_one()
        )
        hold_rows = (
            session.execute(
                select(AuditEvent)
                .where(*filters)
                .order_by(AuditEvent.occurred_at.desc(), AuditEvent.id.desc())
                .limit(fetch_limit)
            )
            .scalars()
            .all()
        )
        entries.extend(_hold_entry(row) for row in hold_rows)

    entries.sort(
        key=lambda entry: (entry.occurred_at, f"{entry.kind}:{entry.id}"),
        reverse=True,
    )
    return entries[offset : offset + page_size], total


@router.get(
    "/customers/{customer_id}/account-history",
    response_model=Page[AccountHistoryEntryOut],
    summary="Merged account history for a customer",
    responses={404: {"description": "Customer not found."}},
)
def get_account_history(
    customer_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    paging: Annotated[PaginationParams, Depends(pagination)],
    types: Annotated[str | None, Query()] = None,
) -> Page[AccountHistoryEntryOut]:
    """Statements, reminders, disputes, promises and holds merged (view)."""
    kinds = parse_history_types(types)
    entries, total = list_account_history(
        session,
        customer_id,
        kinds=kinds,
        page=paging.page,
        page_size=paging.page_size,
    )
    return Page[AccountHistoryEntryOut](
        data=entries,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


__all__ = [
    "HISTORY_KINDS",
    "list_account_history",
    "parse_history_types",
    "router",
]
