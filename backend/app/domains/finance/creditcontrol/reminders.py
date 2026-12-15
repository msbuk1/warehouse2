"""Reminder policies, templates, suggestions and release (feature 25, chunk 4).

One write path: routes call ``ReminderService`` below, which flushes (never
commits — the route owns the transaction and the idempotency completion);
the worker's ``creditcontrol.suggest`` job calls ``suggest`` in its own
transaction. Nothing is ever sent by generation: it only creates SUGGESTED
reminders for review. Release revalidates every covered invoice live,
renders the letter PDF, stores it content-addressed directly on the
reminder (no attachment row, mirroring statement rendering) and marks the
reminder ISSUED — all in the route's single transaction.

Coverage semantics (R2R-73, and the chunk-1 partial unique index on
``(sales_invoice_id, step_id)`` where ACTIVE): an invoice never appears
twice at the SAME step. Concretely, at generation an invoice is COVERED
when an ACTIVE row exists on a SUGGESTED reminder (any step — a pending
review must not be duplicated), or on an ISSUED reminder at the firing
step whose interval has not yet elapsed, or on an ISSUED reminder at a
higher step. ACTIVE coverage on an ISSUED reminder at a lower step does
not block firing at the next step once the interval gate has passed; and
when the interval has elapsed at the same (final) step, the superseded
ISSUED row is FREED and a fresh ACTIVE row is created for the repeat
letter. This is the one deliberate reading of the "not ACTIVE-covered"
pin: a literal any-step block would make the configured interval/next-step
progression (and the per-step unique index) meaningless.

EXCLUDED-row recording rule (exact): EXCLUDED rows are recorded only on a
GENERATED reminder. For a customer who passed the hold, promise (after
evaluation), interval and same-day gates and has at least one eligible
invoice, every past-due candidate invoice (INVOICE, non-VOID,
``document_date <= today``, ``due_date < today``) gets a row on the new
reminder: ACTIVE when eligible, otherwise EXCLUDED with a reason code —
``PAID`` (live open balance <= 0), ``DISPUTED`` (ACTIVE dispute) or
``COVERED`` (blocked by ACTIVE coverage). Customers with no eligible
invoice generate no reminder and therefore no EXCLUDED rows (a
``ReminderInvoice`` row must hang off a reminder).
"""

from __future__ import annotations

import hashlib
import io
import re
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse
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
from app.domains.finance.creditcontrol.disputes import active_dispute_invoice_ids
from app.domains.finance.creditcontrol.models import (
    MessageTemplate,
    PromiseToPay,
    Reminder,
    ReminderInvoice,
    ReminderPolicy,
    ReminderPolicyStep,
)
from app.domains.finance.creditcontrol.promises import evaluate_promise
from app.domains.finance.creditcontrol.rendering import render_reminder_pdf
from app.domains.finance.creditcontrol.schemas import (
    MessageTemplateCreateRequest,
    MessageTemplateOut,
    MessageTemplatePatchRequest,
    ReminderCancelRequest,
    ReminderDetailOut,
    ReminderInvoiceOut,
    ReminderOut,
    ReminderPolicyCreateRequest,
    ReminderPolicyOut,
    ReminderPolicyPatchRequest,
    ReminderPolicyStepCreateRequest,
    ReminderPolicyStepOut,
    ReminderPolicyStepPatchRequest,
)
from app.domains.partners.models import Customer
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.audit import AuditService
from app.domains.platform.jobs import JobService
from app.domains.platform.models import Job
from app.domains.platform.money import ZERO, round_line_money
from app.domains.sales.invoices.balances import customer_unpaid_total, open_balance
from app.domains.sales.invoices.models import SalesInvoice

router = APIRouter(prefix="/creditcontrol", tags=["credit-control"])

_VIEW = "sales:creditcontrol:view"
_MANAGE = "sales:creditcontrol:manage"
_SUGGEST = "sales:reminder:suggest"
_RELEASE = "sales:reminder:release"

REMINDER_SUGGEST_JOB_TYPE = "creditcontrol.suggest"

ALLOWED_TEMPLATE_TOKENS = frozenset(
    {"customer_name", "closing_balance", "overdue_amount", "oldest_due_date", "statement_period"}
)

_TOKEN_RE = re.compile(r"\{\{(.*?)\}\}", re.DOTALL)


@dataclass(frozen=True)
class SuggestionResult:
    """Counts returned by one suggestion run (the worker job result)."""

    customers_considered: int
    reminders_created: int
    invoices_covered: int


def template_unknown_tokens(*texts: str) -> list[str]:
    """Sorted unique ``{{...}}`` tokens outside the allowed merge set."""
    unknown: set[str] = set()
    for text in texts:
        for match in _TOKEN_RE.finditer(text):
            token = match.group(1).strip()
            if token not in ALLOWED_TEMPLATE_TOKENS:
                unknown.add(token)
    return sorted(unknown)


def validate_template_tokens(*texts: str) -> None:
    """422 when any merge token is not in the allowed set (save-time pin)."""
    unknown = template_unknown_tokens(*texts)
    if unknown:
        raise UnprocessableError(
            "Unknown template field(s): " + ", ".join(unknown) + ".",
            details={"unknown_fields": unknown},
        )


def substitute_template(text: str, values: dict[str, str]) -> str:
    """Replace every allowed ``{{token}}`` with its plain-text value."""

    def _replace(match: re.Match[str]) -> str:
        return values.get(match.group(1).strip(), match.group(0))

    return _TOKEN_RE.sub(_replace, text)


def build_merge_values(
    session: Session,
    customer: Customer,
    covered: list[tuple[SalesInvoice, Decimal]],
    today: date,
) -> dict[str, str]:
    """The five merge values for a release (amounts formatted to 2dp)."""
    closing = customer_unpaid_total(session, customer.id)
    overdue = round_line_money(sum((live_open for _inv, live_open in covered), ZERO))
    oldest_due = min(invoice.due_date for invoice, _live_open in covered)
    return {
        "customer_name": customer.name,
        "closing_balance": f"{closing:.2f}",
        "overdue_amount": f"{overdue:.2f}",
        "oldest_due_date": oldest_due.isoformat(),
        "statement_period": f"as at {today.isoformat()}",
    }


def _policy_out(policy: ReminderPolicy) -> ReminderPolicyOut:
    return ReminderPolicyOut.model_validate(policy)


def _reminder_detail_out(session: Session, reminder: Reminder) -> ReminderDetailOut:
    summary = ReminderOut.model_validate(reminder)
    invoice_rows: list[ReminderInvoiceOut] = []
    overdue_total = ZERO
    oldest_due: date | None = None
    for row in reminder.invoices:
        invoice = session.get(SalesInvoice, row.sales_invoice_id)
        invoice_rows.append(
            ReminderInvoiceOut(
                id=row.id,
                reminder_id=row.reminder_id,
                sales_invoice_id=row.sales_invoice_id,
                step_id=row.step_id,
                coverage_status=row.coverage_status,
                exclusion_reason=row.exclusion_reason,
                open_amount_snapshot=row.open_amount_snapshot,
                sales_invoice_number=invoice.document_number if invoice is not None else None,
                due_date=invoice.due_date if invoice is not None else None,
            )
        )
        if row.coverage_status == "ACTIVE":
            overdue_total += row.open_amount_snapshot
            if invoice is not None and (oldest_due is None or invoice.due_date < oldest_due):
                oldest_due = invoice.due_date
    invoice_rows.sort(
        key=lambda item: (
            item.due_date is None,
            item.due_date or date.min,
            item.sales_invoice_number or "",
        )
    )
    step = session.get(ReminderPolicyStep, reminder.step_id)
    template = session.get(MessageTemplate, step.template_id) if step is not None else None
    return ReminderDetailOut(
        **summary.model_dump(),
        invoices=invoice_rows,
        template_code=template.code if template is not None else None,
        template_subject=template.subject if template is not None else None,
        template_body=template.body if template is not None else None,
        overdue_amount=round_line_money(overdue_total),
        oldest_due_date=oldest_due,
    )


class ReminderService:
    """Owns reminder policies/templates, generation, release and cancel."""

    def __init__(self, session: Session) -> None:
        self._session = session

    # -- generation ---------------------------------------------------------

    def suggest(self, today: date | None = None, *, actor: str = "system") -> SuggestionResult:
        """Create SUGGESTED reminders for past-due customers (R2R-72/73).

        No active policy (or no active steps) is a no-op with zero counts.
        ``customers_considered`` counts customers with at least one
        past-due candidate invoice. Flushes only; the caller commits.
        """
        resolved_today = today or date.today()
        session = self._session
        policy = session.execute(
            select(ReminderPolicy).where(ReminderPolicy.is_active.is_(True))
        ).scalar_one_or_none()
        if policy is None:
            return SuggestionResult(0, 0, 0)
        steps = list(
            session.execute(
                select(ReminderPolicyStep)
                .where(
                    ReminderPolicyStep.policy_id == policy.id,
                    ReminderPolicyStep.is_active.is_(True),
                )
                .order_by(ReminderPolicyStep.days_overdue.desc())
            )
            .scalars()
            .all()
        )
        if not steps:
            return SuggestionResult(0, 0, 0)

        candidates = list(
            session.execute(
                select(SalesInvoice)
                .where(
                    SalesInvoice.invoice_type == "INVOICE",
                    SalesInvoice.status != "VOID",
                    SalesInvoice.document_date <= resolved_today,
                    SalesInvoice.due_date < resolved_today,
                )
                .order_by(
                    SalesInvoice.customer_id,
                    SalesInvoice.due_date,
                    SalesInvoice.document_number,
                    SalesInvoice.id,
                )
            )
            .scalars()
            .all()
        )
        by_customer: dict[uuid.UUID, list[SalesInvoice]] = {}
        for invoice in candidates:
            by_customer.setdefault(invoice.customer_id, []).append(invoice)

        considered = 0
        created = 0
        covered_count = 0
        for customer_id, customer_invoices in by_customer.items():
            considered += 1
            customer = session.get(Customer, customer_id)
            if customer is None:  # pragma: no cover - FK guarantees existence
                continue
            # Promise evaluation FIRST: it may fulfil/break the promise;
            # suppression applies only while still ACTIVE afterwards.
            promise = session.execute(
                select(PromiseToPay).where(
                    PromiseToPay.customer_id == customer_id,
                    PromiseToPay.status == "ACTIVE",
                )
            ).scalar_one_or_none()
            if promise is not None:
                evaluate_promise(session, promise, actor=actor, today=resolved_today)
                if promise.status == "ACTIVE":
                    continue
            if customer.credit_hold:
                continue

            opens = {invoice.id: open_balance(session, invoice) for invoice in customer_invoices}
            disputed_ids = active_dispute_invoice_ids(
                session, [invoice.id for invoice in customer_invoices]
            )
            pre_eligible = [
                invoice
                for invoice in customer_invoices
                if opens[invoice.id] > 0 and invoice.id not in disputed_ids
            ]
            if not pre_eligible:
                continue
            oldest_due = min(invoice.due_date for invoice in pre_eligible)
            days_overdue = (resolved_today - oldest_due).days
            step = next((item for item in steps if item.days_overdue <= days_overdue), None)
            if step is None:
                continue

            # Same-day idempotency guard: a SUGGESTED reminder for this
            # customer at this step today means this run already fired.
            same_day = session.execute(
                select(Reminder.id).where(
                    Reminder.customer_id == customer_id,
                    Reminder.generation_date == resolved_today,
                    Reminder.status == "SUGGESTED",
                    Reminder.step_id == step.id,
                )
            ).first()
            if same_day is not None:
                continue

            # Interval gate from the last ISSUED reminder's snapshot (C-10).
            last_issued = session.execute(
                select(Reminder)
                .where(
                    Reminder.customer_id == customer_id,
                    Reminder.status == "ISSUED",
                    Reminder.issued_at.is_not(None),
                )
                .order_by(Reminder.issued_at.desc(), Reminder.id.desc())
                .limit(1)
            ).scalar_one_or_none()
            if (
                last_issued is not None
                and last_issued.issued_at is not None
                and (resolved_today - last_issued.issued_at.date()).days < last_issued.interval_days
            ):
                continue

            active_rows = list(
                session.execute(
                    select(ReminderInvoice, Reminder)
                    .join(Reminder, ReminderInvoice.reminder_id == Reminder.id)
                    .where(
                        ReminderInvoice.sales_invoice_id.in_(
                            [invoice.id for invoice in customer_invoices]
                        ),
                        ReminderInvoice.coverage_status == "ACTIVE",
                    )
                ).all()
            )
            coverage_by_invoice: dict[uuid.UUID, list[tuple[ReminderInvoice, Reminder]]] = {}
            for cov_row, cov_reminder in active_rows:
                coverage_by_invoice.setdefault(cov_row.sales_invoice_id, []).append(
                    (cov_row, cov_reminder)
                )

            # Classification per candidate invoice (see module docstring for
            # the coverage semantics and the EXCLUDED recording rule).
            classified: list[tuple[SalesInvoice, str, str | None, ReminderInvoice | None]] = []
            eligible: list[SalesInvoice] = []
            for invoice in customer_invoices:
                supersede: ReminderInvoice | None = None
                if opens[invoice.id] <= 0:
                    classified.append((invoice, "EXCLUDED", "PAID", None))
                    continue
                if invoice.id in disputed_ids:
                    classified.append((invoice, "EXCLUDED", "DISPUTED", None))
                    continue
                blocked = False
                for cov_row, cov_reminder in coverage_by_invoice.get(invoice.id, []):
                    if cov_reminder.status == "SUGGESTED":
                        blocked = True
                    elif cov_reminder.status == "ISSUED":
                        if cov_row.step_id == step.id:
                            if (
                                cov_reminder.issued_at is not None
                                and (resolved_today - cov_reminder.issued_at.date()).days
                                >= cov_reminder.interval_days
                            ):
                                supersede = cov_row
                            else:
                                blocked = True
                        elif cov_reminder.step_days_overdue > step.days_overdue:
                            blocked = True
                        # Lower-step ISSUED coverage: next-step progression.
                if blocked:
                    classified.append((invoice, "EXCLUDED", "COVERED", None))
                    continue
                classified.append((invoice, "ACTIVE", None, supersede))
                eligible.append(invoice)

            if not eligible:
                continue

            # Free superseded same-step ISSUED coverage (elapsed interval)
            # before inserting the fresh ACTIVE rows (per-step unique).
            for _invoice, status, _reason, supersede in classified:
                if status == "ACTIVE" and supersede is not None:
                    supersede.coverage_status = "FREED"
                    supersede.exclusion_reason = "SUPERSEDED"
            session.flush()

            reminder = Reminder(
                customer_id=customer_id,
                policy_id=policy.id,
                step_id=step.id,
                step_days_overdue=step.days_overdue,
                interval_days=step.interval_days,
                status="SUGGESTED",
                generation_date=resolved_today,
                created_by=actor,
                updated_by=actor,
            )
            session.add(reminder)
            session.flush()
            for invoice, status, reason, _supersede in classified:
                session.add(
                    ReminderInvoice(
                        reminder_id=reminder.id,
                        sales_invoice_id=invoice.id,
                        step_id=step.id,
                        coverage_status=status,
                        exclusion_reason=reason,
                        open_amount_snapshot=max(opens[invoice.id], ZERO),
                    )
                )
            session.flush()
            AuditService(session).record(
                actor=actor,
                action="creditcontrol.reminder_suggested",
                entity_type="reminder",
                entity_id=str(reminder.id),
                after={
                    "reminder_id": str(reminder.id),
                    "customer_id": str(customer_id),
                    "policy_id": str(policy.id),
                    "step_id": str(step.id),
                    "step_days_overdue": step.days_overdue,
                    "interval_days": step.interval_days,
                    "generation_date": resolved_today.isoformat(),
                    "invoices_covered": len(eligible),
                    "invoices_excluded": len(classified) - len(eligible),
                    "status": reminder.status,
                },
            )
            session.flush()
            created += 1
            covered_count += len(eligible)

        return SuggestionResult(
            customers_considered=considered,
            reminders_created=created,
            invoices_covered=covered_count,
        )

    def queue_suggest(self, actor: str, *, request_id_value: str | None = None) -> Job:
        """Queue one suggest job (409 while a suggest job is QUEUED/RUNNING)."""
        session = self._session
        existing = session.execute(
            select(Job)
            .where(
                Job.job_type == REMINDER_SUGGEST_JOB_TYPE,
                Job.status.in_(("QUEUED", "RUNNING")),
            )
            .order_by(Job.created_at, Job.id)
            .limit(1)
        ).scalar_one_or_none()
        if existing is not None:
            raise ConflictError(
                "A reminder suggestion job is already in progress.",
                details={"job_id": str(existing.id), "status": existing.status},
            )
        job = JobService(session).create(job_type=REMINDER_SUGGEST_JOB_TYPE, requested_by=actor)
        AuditService(session).record(
            actor=actor,
            action="creditcontrol.reminder_suggest_queued",
            entity_type="job",
            entity_id=str(job.id),
            after={"job_id": str(job.id), "job_type": job.job_type},
            request_id=request_id_value,
        )
        session.flush()
        return job

    # -- release / cancel ---------------------------------------------------

    def _lock_reminder(self, reminder_id: uuid.UUID) -> Reminder:
        reminder = self._session.execute(
            select(Reminder).where(Reminder.id == reminder_id).with_for_update()
        ).scalar_one_or_none()
        if reminder is None:
            raise NotFoundError("Reminder not found.")
        return reminder

    def release(
        self,
        reminder_id: uuid.UUID,
        *,
        actor: str,
        storage: AttachmentStorage,
        max_bytes: int,
        today: date | None = None,
        request_id_value: str | None = None,
    ) -> Reminder:
        """Release a SUGGESTED reminder: revalidate, render, mark ISSUED.

        Per covered invoice, revalidation drops (``DROPPED`` + code) rows
        that are no longer past due, disputed, unpaid-exhausted, or covered
        by a credit hold / still-active promise (evaluated first, in this
        transaction). When nothing remains the call raises 422 before any
        coverage row is mutated, so the suggestion stays SUGGESTED for the
        user to cancel (the route also rolls back on the error).
        """
        session = self._session
        resolved_today = today or date.today()
        reminder = self._lock_reminder(reminder_id)
        if reminder.status != "SUGGESTED":
            raise ConflictError(
                "Only a suggested reminder can be released.",
                details={"field": "status", "status": reminder.status},
            )
        customer = session.get(Customer, reminder.customer_id)
        if customer is None:  # pragma: no cover - FK guarantees existence
            raise NotFoundError("Customer not found.")

        promise = session.execute(
            select(PromiseToPay).where(
                PromiseToPay.customer_id == customer.id,
                PromiseToPay.status == "ACTIVE",
            )
        ).scalar_one_or_none()
        if promise is not None:
            evaluate_promise(session, promise, actor=actor, today=resolved_today)
        promise_active = promise is not None and promise.status == "ACTIVE"
        held = customer.credit_hold

        active_rows = [row for row in reminder.invoices if row.coverage_status == "ACTIVE"]
        disputed_ids = active_dispute_invoice_ids(
            session, [row.sales_invoice_id for row in active_rows]
        )
        remaining: list[tuple[ReminderInvoice, SalesInvoice, Decimal]] = []
        dropped: list[tuple[ReminderInvoice, str]] = []
        for row in active_rows:
            invoice = session.get(SalesInvoice, row.sales_invoice_id)
            reason: str | None = None
            live_open = ZERO
            if held:
                reason = "HELD"
            elif promise_active:
                reason = "PROMISE"
            elif invoice is None:  # pragma: no cover - FK guarantees existence
                reason = "NOT_PAST_DUE"
                invoice = None
            elif invoice.status == "VOID" or invoice.invoice_type != "INVOICE":
                reason = "VOID"
            elif invoice.document_date > resolved_today or invoice.due_date >= resolved_today:
                reason = "NOT_PAST_DUE"
            elif invoice.id in disputed_ids:
                reason = "DISPUTED"
            else:
                live_open = open_balance(session, invoice)
                if live_open <= 0:
                    reason = "PAID"
            if reason is not None:
                dropped.append((row, reason))
            elif invoice is not None:
                remaining.append((row, invoice, live_open))

        if not remaining:
            raise UnprocessableError(
                "No covered invoice remains eligible to release.",
                details={
                    "reminder_id": str(reminder.id),
                    "dropped": [
                        {"sales_invoice_id": str(row.sales_invoice_id), "reason": code}
                        for row, code in dropped
                    ],
                },
            )

        for row, code in dropped:
            row.coverage_status = "DROPPED"
            row.exclusion_reason = code
        for row, _invoice, live_open in remaining:
            row.open_amount_snapshot = live_open

        step = session.get(ReminderPolicyStep, reminder.step_id)
        template = session.get(MessageTemplate, step.template_id) if step is not None else None
        if template is None:  # pragma: no cover - FK guarantees existence
            raise ConflictError("The reminder template is missing.")

        covered_live: list[tuple[SalesInvoice, Decimal]] = [
            (invoice, live_open) for _row, invoice, live_open in remaining
        ]
        values = build_merge_values(session, customer, covered_live, resolved_today)
        pdf_bytes = render_reminder_pdf(
            session,
            storage,
            reminder=reminder,
            customer=customer,
            subject=substitute_template(template.subject, values),
            body=substitute_template(template.body, values),
            covered=covered_live,
            closing_balance=Decimal(values["closing_balance"]),
        )
        stored = storage.store_stream(io.BytesIO(pdf_bytes), max_bytes=max_bytes)
        reminder.sha256 = stored.sha256
        reminder.byte_size = stored.byte_size
        reminder.status = "ISSUED"
        reminder.issued_at = datetime.now(UTC)
        reminder.issued_by = actor
        reminder.updated_by = actor
        session.flush()
        AuditService(session).record(
            actor=actor,
            action="creditcontrol.reminder_released",
            entity_type="reminder",
            entity_id=str(reminder.id),
            after={
                "reminder_id": str(reminder.id),
                "customer_id": str(customer.id),
                "step_days_overdue": reminder.step_days_overdue,
                "status": reminder.status,
                "sha256": reminder.sha256,
                "byte_size": reminder.byte_size,
                "covered_invoice_ids": [str(_inv.id) for _inv, _live in covered_live],
                "dropped": [
                    {"sales_invoice_id": str(row.sales_invoice_id), "reason": code}
                    for row, code in dropped
                ],
                "overdue_amount": values["overdue_amount"],
                "closing_balance": values["closing_balance"],
            },
            request_id=request_id_value,
        )
        session.flush()
        return reminder

    def cancel(
        self,
        reminder_id: uuid.UUID,
        *,
        actor: str,
        reason: str,
        request_id_value: str | None = None,
    ) -> Reminder:
        """Cancel a SUGGESTED reminder with a reason; ACTIVE coverage FREED."""
        session = self._session
        cleaned_reason = reason.strip() if isinstance(reason, str) else ""
        if not cleaned_reason:
            raise UnprocessableError("A reason is required.", details={"field": "reason"})
        reminder = self._lock_reminder(reminder_id)
        if reminder.status != "SUGGESTED":
            raise ConflictError(
                "Only a suggested reminder can be cancelled.",
                details={"field": "status", "status": reminder.status},
            )
        reminder.status = "CANCELLED"
        reminder.cancel_reason = cleaned_reason
        reminder.updated_by = actor
        freed_ids: list[str] = []
        for row in reminder.invoices:
            if row.coverage_status == "ACTIVE":
                row.coverage_status = "FREED"
                freed_ids.append(str(row.sales_invoice_id))
        session.flush()
        AuditService(session).record(
            actor=actor,
            action="creditcontrol.reminder_cancelled",
            entity_type="reminder",
            entity_id=str(reminder.id),
            after={
                "reminder_id": str(reminder.id),
                "customer_id": str(reminder.customer_id),
                "status": reminder.status,
                "cancel_reason": cleaned_reason,
                "freed_invoice_ids": freed_ids,
            },
            reason=cleaned_reason,
            request_id=request_id_value,
        )
        session.flush()
        return reminder

    # -- reads --------------------------------------------------------------

    def get_reminder(self, reminder_id: uuid.UUID) -> Reminder:
        reminder = self._session.get(Reminder, reminder_id)
        if reminder is None:
            raise NotFoundError("Reminder not found.")
        return reminder

    def list_reminders(
        self,
        *,
        customer_id: uuid.UUID | None = None,
        status: str | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> tuple[list[Reminder], int]:
        session = self._session
        filters: list[Any] = []
        if customer_id is not None:
            filters.append(Reminder.customer_id == customer_id)
        if status is not None:
            filters.append(Reminder.status == status)
        total = session.execute(
            select(func.count()).select_from(Reminder).where(*filters)
        ).scalar_one()
        rows = (
            session.execute(
                select(Reminder)
                .where(*filters)
                .order_by(Reminder.created_at.desc(), Reminder.id.desc())
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    # -- policies -----------------------------------------------------------

    def list_policies(
        self, *, offset: int = 0, limit: int = 50
    ) -> tuple[list[ReminderPolicy], int]:
        session = self._session
        total = session.execute(select(func.count()).select_from(ReminderPolicy)).scalar_one()
        rows = (
            session.execute(
                select(ReminderPolicy)
                .order_by(ReminderPolicy.created_at, ReminderPolicy.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    def get_policy(self, policy_id: uuid.UUID) -> ReminderPolicy:
        policy = self._session.get(ReminderPolicy, policy_id)
        if policy is None:
            raise NotFoundError("Reminder policy not found.")
        return policy

    def create_policy(
        self, *, actor: str, name: str, request_id_value: str | None = None
    ) -> ReminderPolicy:
        """Create an INACTIVE policy (activation is a separate command)."""
        cleaned = name.strip() if isinstance(name, str) else ""
        if not cleaned:
            raise UnprocessableError("A name is required.", details={"field": "name"})
        policy = ReminderPolicy(
            name=cleaned,
            is_active=False,
            version=1,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(policy)
        self._session.flush()
        AuditService(self._session).record(
            actor=actor,
            action="creditcontrol.reminder_policy_created",
            entity_type="reminder_policy",
            entity_id=str(policy.id),
            after={"policy_id": str(policy.id), "name": cleaned, "is_active": False},
            request_id=request_id_value,
        )
        self._session.flush()
        return policy

    def patch_policy(
        self,
        policy_id: uuid.UUID,
        *,
        actor: str,
        name: str | None = None,
        request_id_value: str | None = None,
    ) -> ReminderPolicy:
        """Rename a policy; ``is_active`` changes only via ``activate``."""
        policy = self.get_policy(policy_id)
        if name is None:
            return policy
        cleaned = name.strip()
        if not cleaned:
            raise UnprocessableError("A name is required.", details={"field": "name"})
        policy.name = cleaned
        policy.version += 1
        policy.updated_by = actor
        self._session.flush()
        AuditService(self._session).record(
            actor=actor,
            action="creditcontrol.reminder_policy_updated",
            entity_type="reminder_policy",
            entity_id=str(policy.id),
            after={"policy_id": str(policy.id), "name": cleaned},
            request_id=request_id_value,
        )
        self._session.flush()
        return policy

    def activate_policy(
        self, policy_id: uuid.UUID, *, actor: str, request_id_value: str | None = None
    ) -> ReminderPolicy:
        """Activate one policy, deactivating any other in the same tx."""
        session = self._session
        policies = list(
            session.execute(select(ReminderPolicy).order_by(ReminderPolicy.id).with_for_update())
            .scalars()
            .all()
        )
        target = next((item for item in policies if item.id == policy_id), None)
        if target is None:
            raise NotFoundError("Reminder policy not found.")
        if target.is_active:
            return target
        deactivated: list[str] = []
        for other in policies:
            if other.id != policy_id and other.is_active:
                other.is_active = False
                other.version += 1
                other.updated_by = actor
                deactivated.append(str(other.id))
        # Deactivate (and flush) before activating so the partial unique
        # index never sees two active rows mid-transaction.
        session.flush()
        target.is_active = True
        target.version += 1
        target.updated_by = actor
        session.flush()
        AuditService(session).record(
            actor=actor,
            action="creditcontrol.reminder_policy_activated",
            entity_type="reminder_policy",
            entity_id=str(target.id),
            after={
                "policy_id": str(target.id),
                "name": target.name,
                "deactivated_policy_ids": deactivated,
            },
            request_id=request_id_value,
        )
        session.flush()
        return target

    def create_step(
        self,
        policy_id: uuid.UUID,
        *,
        actor: str,
        days_overdue: int,
        interval_days: int,
        template_id: uuid.UUID,
        is_active: bool = True,
        request_id_value: str | None = None,
    ) -> ReminderPolicyStep:
        """Add a step; duplicate ``days_overdue`` per policy is a 422."""
        session = self._session
        self.get_policy(policy_id)
        if session.get(MessageTemplate, template_id) is None:
            raise NotFoundError("Message template not found.")
        if days_overdue <= 0:
            raise UnprocessableError(
                "days_overdue must be greater than zero.", details={"field": "days_overdue"}
            )
        if interval_days < 1:
            raise UnprocessableError(
                "interval_days must be at least 1.", details={"field": "interval_days"}
            )
        duplicate = session.execute(
            select(ReminderPolicyStep.id).where(
                ReminderPolicyStep.policy_id == policy_id,
                ReminderPolicyStep.days_overdue == days_overdue,
            )
        ).first()
        if duplicate is not None:
            raise UnprocessableError(
                "This policy already has a step at that days_overdue.",
                details={"field": "days_overdue", "days_overdue": days_overdue},
            )
        step = ReminderPolicyStep(
            policy_id=policy_id,
            template_id=template_id,
            days_overdue=days_overdue,
            interval_days=interval_days,
            is_active=is_active,
        )
        session.add(step)
        try:
            session.flush()
        except IntegrityError as exc:
            session.rollback()
            raise UnprocessableError(
                "This policy already has a step at that days_overdue.",
                details={"field": "days_overdue", "days_overdue": days_overdue},
            ) from exc
        AuditService(session).record(
            actor=actor,
            action="creditcontrol.reminder_policy_step_created",
            entity_type="reminder_policy_step",
            entity_id=str(step.id),
            after={
                "step_id": str(step.id),
                "policy_id": str(policy_id),
                "template_id": str(template_id),
                "days_overdue": days_overdue,
                "interval_days": interval_days,
                "is_active": is_active,
            },
            request_id=request_id_value,
        )
        session.flush()
        return step

    def patch_step(
        self,
        step_id: uuid.UUID,
        *,
        actor: str,
        days_overdue: int | None = None,
        interval_days: int | None = None,
        template_id: uuid.UUID | None = None,
        is_active: bool | None = None,
        request_id_value: str | None = None,
    ) -> ReminderPolicyStep:
        """Patch a step; omitted fields stay unchanged."""
        session = self._session
        step = session.get(ReminderPolicyStep, step_id)
        if step is None:
            raise NotFoundError("Reminder policy step not found.")
        if template_id is not None and session.get(MessageTemplate, template_id) is None:
            raise NotFoundError("Message template not found.")
        if days_overdue is not None and days_overdue != step.days_overdue:
            duplicate = session.execute(
                select(ReminderPolicyStep.id).where(
                    ReminderPolicyStep.policy_id == step.policy_id,
                    ReminderPolicyStep.days_overdue == days_overdue,
                    ReminderPolicyStep.id != step.id,
                )
            ).first()
            if duplicate is not None:
                raise UnprocessableError(
                    "This policy already has a step at that days_overdue.",
                    details={"field": "days_overdue", "days_overdue": days_overdue},
                )
            step.days_overdue = days_overdue
        if interval_days is not None:
            step.interval_days = interval_days
        if template_id is not None:
            step.template_id = template_id
        if is_active is not None:
            step.is_active = is_active
        try:
            session.flush()
        except IntegrityError as exc:
            session.rollback()
            raise UnprocessableError(
                "This policy already has a step at that days_overdue.",
                details={"field": "days_overdue"},
            ) from exc
        AuditService(session).record(
            actor=actor,
            action="creditcontrol.reminder_policy_step_updated",
            entity_type="reminder_policy_step",
            entity_id=str(step.id),
            after={
                "step_id": str(step.id),
                "policy_id": str(step.policy_id),
                "days_overdue": step.days_overdue,
                "interval_days": step.interval_days,
                "template_id": str(step.template_id),
                "is_active": step.is_active,
            },
            request_id=request_id_value,
        )
        session.flush()
        return step

    def delete_step(
        self, step_id: uuid.UUID, *, actor: str, request_id_value: str | None = None
    ) -> ReminderPolicyStep | None:
        """Delete an unreferenced step; referenced steps are deactivated.

        Returns ``None`` when the row was deleted, else the deactivated step.
        """
        session = self._session
        step = session.get(ReminderPolicyStep, step_id)
        if step is None:
            raise NotFoundError("Reminder policy step not found.")
        referenced = session.execute(
            select(Reminder.id).where(Reminder.step_id == step_id).limit(1)
        ).first()
        if referenced is not None:
            step.is_active = False
            session.flush()
            AuditService(session).record(
                actor=actor,
                action="creditcontrol.reminder_policy_step_deactivated",
                entity_type="reminder_policy_step",
                entity_id=str(step.id),
                after={"step_id": str(step.id), "policy_id": str(step.policy_id)},
                request_id=request_id_value,
            )
            session.flush()
            return step
        step_id_value = step.id
        policy_id_value = step.policy_id
        AuditService(session).record(
            actor=actor,
            action="creditcontrol.reminder_policy_step_deleted",
            entity_type="reminder_policy_step",
            entity_id=str(step_id_value),
            after={"step_id": str(step_id_value), "policy_id": str(policy_id_value)},
            request_id=request_id_value,
        )
        session.delete(step)
        session.flush()
        return None

    # -- templates ----------------------------------------------------------

    def list_templates(
        self, *, offset: int = 0, limit: int = 50
    ) -> tuple[list[MessageTemplate], int]:
        session = self._session
        total = session.execute(select(func.count()).select_from(MessageTemplate)).scalar_one()
        rows = (
            session.execute(
                select(MessageTemplate)
                .order_by(MessageTemplate.created_at, MessageTemplate.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    def get_template(self, template_id: uuid.UUID) -> MessageTemplate:
        template = self._session.get(MessageTemplate, template_id)
        if template is None:
            raise NotFoundError("Message template not found.")
        return template

    def create_template(
        self,
        *,
        actor: str,
        code: str,
        subject: str,
        body: str,
        is_active: bool = True,
        request_id_value: str | None = None,
    ) -> MessageTemplate:
        """Create a template; unknown merge tokens are a 422."""
        session = self._session
        cleaned_code = code.strip() if isinstance(code, str) else ""
        cleaned_subject = subject.strip() if isinstance(subject, str) else ""
        if not cleaned_code:
            raise UnprocessableError("A code is required.", details={"field": "code"})
        if not cleaned_subject:
            raise UnprocessableError("A subject is required.", details={"field": "subject"})
        if not isinstance(body, str) or not body.strip():
            raise UnprocessableError("A body is required.", details={"field": "body"})
        validate_template_tokens(cleaned_subject, body)
        duplicate = session.execute(
            select(MessageTemplate.id).where(MessageTemplate.code == cleaned_code)
        ).first()
        if duplicate is not None:
            raise ConflictError(
                "A message template with this code already exists.",
                details={"field": "code", "code": cleaned_code},
            )
        template = MessageTemplate(
            code=cleaned_code,
            subject=cleaned_subject,
            body=body,
            is_active=is_active,
            version=1,
            created_by=actor,
            updated_by=actor,
        )
        session.add(template)
        try:
            session.flush()
        except IntegrityError as exc:
            session.rollback()
            raise ConflictError(
                "A message template with this code already exists.",
                details={"field": "code", "code": cleaned_code},
            ) from exc
        AuditService(session).record(
            actor=actor,
            action="creditcontrol.message_template_created",
            entity_type="message_template",
            entity_id=str(template.id),
            after={"template_id": str(template.id), "code": cleaned_code},
            request_id=request_id_value,
        )
        session.flush()
        return template

    def patch_template(
        self,
        template_id: uuid.UUID,
        *,
        actor: str,
        code: str | None = None,
        subject: str | None = None,
        body: str | None = None,
        is_active: bool | None = None,
        request_id_value: str | None = None,
    ) -> MessageTemplate:
        """Patch a template; ``code`` is immutable (422 on change attempt)."""
        session = self._session
        template = self.get_template(template_id)
        if code is not None and code.strip() != template.code:
            raise UnprocessableError(
                "Template code is immutable.",
                details={"field": "code", "code": template.code},
            )
        new_subject = template.subject
        new_body = template.body
        if subject is not None:
            new_subject = subject.strip()
            if not new_subject:
                raise UnprocessableError("A subject is required.", details={"field": "subject"})
        if body is not None:
            if not body.strip():
                raise UnprocessableError("A body is required.", details={"field": "body"})
            new_body = body
        if subject is not None or body is not None:
            validate_template_tokens(new_subject, new_body)
        if subject is None and body is None and is_active is None:
            return template
        template.subject = new_subject
        template.body = new_body
        if is_active is not None:
            template.is_active = is_active
        template.version += 1
        template.updated_by = actor
        session.flush()
        AuditService(session).record(
            actor=actor,
            action="creditcontrol.message_template_updated",
            entity_type="message_template",
            entity_id=str(template.id),
            after={"template_id": str(template.id), "code": template.code},
            request_id=request_id_value,
        )
        session.flush()
        return template


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@router.post(
    "/reminders/run-now",
    status_code=202,
    summary="Queue a reminder suggestion run",
    responses={
        202: {"description": "Suggestion job queued."},
        409: {"description": "A suggestion job is already in progress."},
    },
)
def run_reminders_now(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_SUGGEST))],
) -> Response:
    """Queue the suggest job (202 ``{job_id}``); 409 when one is queued."""
    job = ReminderService(session).queue_suggest(actor.login, request_id_value=request_id(request))
    payload: dict[str, Any] = {"job_id": str(job.id)}
    idempotency.complete(status_code=202, body=payload)
    session.commit()
    return JSONResponse(status_code=202, content=payload)


@router.get("/reminders", response_model=Page[ReminderOut], summary="List reminders")
def list_reminders_route(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    paging: Annotated[PaginationParams, Depends(pagination)],
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
) -> Page[ReminderOut]:
    """Reminders filtered by customer/status, newest first, paginated."""
    rows, total = ReminderService(session).list_reminders(
        customer_id=customer_id, status=status, offset=paging.offset, limit=paging.limit
    )
    return Page[ReminderOut](
        data=[ReminderOut.model_validate(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.get("/reminders/{reminder_id}", response_model=ReminderDetailOut, summary="Reminder detail")
def get_reminder_route(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    reminder_id: uuid.UUID,
) -> ReminderDetailOut:
    """Reminder plus invoice coverage rows and template fields."""
    reminder = ReminderService(session).get_reminder(reminder_id)
    return _reminder_detail_out(session, reminder)


@router.post(
    "/reminders/{reminder_id}/release",
    response_model=ReminderDetailOut,
    summary="Release a suggested reminder",
    responses={
        404: {"description": "Reminder not found."},
        409: {"description": "Reminder is not in SUGGESTED state."},
        422: {"description": "No covered invoice remains eligible."},
    },
)
def release_reminder_route(
    reminder_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RELEASE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ReminderDetailOut:
    """Revalidate, render and issue the reminder (release scope, one tx)."""
    settings = request.app.state.settings
    reminder = ReminderService(session).release(
        reminder_id,
        actor=actor.login,
        storage=AttachmentStorage(settings.attachment_root),
        max_bytes=settings.attachment_max_bytes,
        request_id_value=request_id(request),
    )
    result = _reminder_detail_out(session, reminder)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.post(
    "/reminders/{reminder_id}/cancel",
    response_model=ReminderDetailOut,
    summary="Cancel a suggested reminder",
    responses={
        404: {"description": "Reminder not found."},
        409: {"description": "Reminder is not in SUGGESTED state."},
    },
)
def cancel_reminder_route(
    reminder_id: uuid.UUID,
    payload: ReminderCancelRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_SUGGEST))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ReminderDetailOut:
    """Cancel a suggestion with a reason; ACTIVE coverage is FREED."""
    reminder = ReminderService(session).cancel(
        reminder_id,
        actor=actor.login,
        reason=payload.reason,
        request_id_value=request_id(request),
    )
    result = _reminder_detail_out(session, reminder)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get(
    "/reminders/{reminder_id}/pdf",
    summary="Download a released reminder PDF",
    responses={
        404: {"description": "Reminder not found or its file is missing from storage."},
        409: {"description": "Reminder has not been released yet."},
    },
)
def download_reminder_pdf(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    reminder_id: uuid.UUID,
) -> Response:
    """Stream the released PDF; audited and committed before the response."""
    reminder = ReminderService(session).get_reminder(reminder_id)
    if reminder.status != "ISSUED":
        raise ConflictError(
            "The reminder has not been released yet.",
            details={"reminder_id": str(reminder.id), "status": reminder.status},
        )
    if not reminder.sha256 or reminder.byte_size is None:
        raise NotFoundError("Reminder file is missing from storage.")
    settings = request.app.state.settings
    storage = AttachmentStorage(settings.attachment_root)
    try:
        data = storage.read(reminder.sha256)
    except FileNotFoundError:
        raise NotFoundError("Reminder file is missing from storage.") from None
    if len(data) != reminder.byte_size or hashlib.sha256(data).hexdigest() != reminder.sha256:
        raise ConflictError(
            "Reminder content failed integrity verification.",
            details={"reminder_id": str(reminder.id)},
        )
    AuditService(session).record(
        actor=actor.login,
        action="creditcontrol.reminder_downloaded",
        entity_type="reminder",
        entity_id=str(reminder.id),
        after={
            "reminder_id": str(reminder.id),
            "customer_id": str(reminder.customer_id),
            "step_days_overdue": reminder.step_days_overdue,
            "sha256": reminder.sha256,
            "byte_size": reminder.byte_size,
        },
        request_id=request_id(request),
    )
    session.commit()
    filename = f"reminder-{reminder.id}.pdf"
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get(
    "/reminder-policies",
    response_model=Page[ReminderPolicyOut],
    summary="List reminder policies",
)
def list_policies_route(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    paging: Annotated[PaginationParams, Depends(pagination)],
) -> Page[ReminderPolicyOut]:
    """All reminder policies with their ordered steps."""
    rows, total = ReminderService(session).list_policies(offset=paging.offset, limit=paging.limit)
    return Page[ReminderPolicyOut](
        data=[_policy_out(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.post(
    "/reminder-policies",
    response_model=ReminderPolicyOut,
    status_code=201,
    summary="Create a reminder policy",
)
def create_policy_route(
    payload: ReminderPolicyCreateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ReminderPolicyOut:
    """Create an inactive policy (manage scope)."""
    policy = ReminderService(session).create_policy(
        actor=actor.login, name=payload.name, request_id_value=request_id(request)
    )
    result = _policy_out(policy)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get(
    "/reminder-policies/{policy_id}",
    response_model=ReminderPolicyOut,
    summary="Reminder policy detail",
)
def get_policy_route(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    policy_id: uuid.UUID,
) -> ReminderPolicyOut:
    """One policy with its steps in days-overdue order."""
    return _policy_out(ReminderService(session).get_policy(policy_id))


@router.patch(
    "/reminder-policies/{policy_id}",
    response_model=ReminderPolicyOut,
    summary="Rename a reminder policy",
)
def patch_policy_route(
    policy_id: uuid.UUID,
    payload: ReminderPolicyPatchRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ReminderPolicyOut:
    """Rename a policy (manage scope); activation is a separate command."""
    policy = ReminderService(session).patch_policy(
        policy_id,
        actor=actor.login,
        name=payload.name,
        request_id_value=request_id(request),
    )
    result = _policy_out(policy)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.post(
    "/reminder-policies/{policy_id}/activate",
    response_model=ReminderPolicyOut,
    summary="Activate a reminder policy",
)
def activate_policy_route(
    policy_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ReminderPolicyOut:
    """Activate this policy, deactivating any other active one (same tx)."""
    policy = ReminderService(session).activate_policy(
        policy_id, actor=actor.login, request_id_value=request_id(request)
    )
    result = _policy_out(policy)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.post(
    "/reminder-policies/{policy_id}/steps",
    response_model=ReminderPolicyStepOut,
    status_code=201,
    summary="Add a step to a reminder policy",
)
def create_step_route(
    policy_id: uuid.UUID,
    payload: ReminderPolicyStepCreateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ReminderPolicyStepOut:
    """Add an ordered step (manage scope); duplicate days are a 422."""
    step = ReminderService(session).create_step(
        policy_id,
        actor=actor.login,
        days_overdue=payload.days_overdue,
        interval_days=payload.interval_days,
        template_id=payload.template_id,
        is_active=payload.is_active,
        request_id_value=request_id(request),
    )
    result = ReminderPolicyStepOut.model_validate(step)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.patch(
    "/reminder-policies/steps/{step_id}",
    response_model=ReminderPolicyStepOut,
    summary="Patch a reminder policy step",
)
def patch_step_route(
    step_id: uuid.UUID,
    payload: ReminderPolicyStepPatchRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ReminderPolicyStepOut:
    """Patch one step (manage scope)."""
    step = ReminderService(session).patch_step(
        step_id,
        actor=actor.login,
        days_overdue=payload.days_overdue,
        interval_days=payload.interval_days,
        template_id=payload.template_id,
        is_active=payload.is_active,
        request_id_value=request_id(request),
    )
    result = ReminderPolicyStepOut.model_validate(step)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.delete(
    "/reminder-policies/steps/{step_id}",
    summary="Delete or deactivate a reminder policy step",
    responses={
        200: {"description": "Step was referenced by a reminder and deactivated."},
        204: {"description": "Unreferenced step deleted."},
    },
)
def delete_step_route(
    step_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    """Delete an unreferenced step (204); referenced steps deactivate (200)."""
    step = ReminderService(session).delete_step(
        step_id, actor=actor.login, request_id_value=request_id(request)
    )
    if step is None:
        idempotency.complete(status_code=204, body={})
        session.commit()
        return Response(status_code=204)
    result = ReminderPolicyStepOut.model_validate(step)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return JSONResponse(status_code=200, content=result.model_dump(mode="json"))


@router.get(
    "/message-templates",
    response_model=Page[MessageTemplateOut],
    summary="List message templates",
)
def list_templates_route(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    paging: Annotated[PaginationParams, Depends(pagination)],
) -> Page[MessageTemplateOut]:
    """All message templates."""
    rows, total = ReminderService(session).list_templates(offset=paging.offset, limit=paging.limit)
    return Page[MessageTemplateOut](
        data=[MessageTemplateOut.model_validate(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.post(
    "/message-templates",
    response_model=MessageTemplateOut,
    status_code=201,
    summary="Create a message template",
)
def create_template_route(
    payload: MessageTemplateCreateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> MessageTemplateOut:
    """Create a template (manage scope); unknown merge tokens are a 422."""
    template = ReminderService(session).create_template(
        actor=actor.login,
        code=payload.code,
        subject=payload.subject,
        body=payload.body,
        is_active=payload.is_active,
        request_id_value=request_id(request),
    )
    result = MessageTemplateOut.model_validate(template)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get(
    "/message-templates/{template_id}",
    response_model=MessageTemplateOut,
    summary="Message template detail",
)
def get_template_route(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    template_id: uuid.UUID,
) -> MessageTemplateOut:
    """One message template."""
    return MessageTemplateOut.model_validate(ReminderService(session).get_template(template_id))


@router.patch(
    "/message-templates/{template_id}",
    response_model=MessageTemplateOut,
    summary="Patch a message template",
)
def patch_template_route(
    template_id: uuid.UUID,
    payload: MessageTemplatePatchRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> MessageTemplateOut:
    """Patch a template (manage scope); code is immutable (422 on change)."""
    template = ReminderService(session).patch_template(
        template_id,
        actor=actor.login,
        code=payload.code,
        subject=payload.subject,
        body=payload.body,
        is_active=payload.is_active,
        request_id_value=request_id(request),
    )
    result = MessageTemplateOut.model_validate(template)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


__all__ = [
    "ALLOWED_TEMPLATE_TOKENS",
    "REMINDER_SUGGEST_JOB_TYPE",
    "ReminderService",
    "SuggestionResult",
    "build_merge_values",
    "router",
    "substitute_template",
    "template_unknown_tokens",
    "validate_template_tokens",
]
