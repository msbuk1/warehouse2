"""Statement run use cases (feature 25, chunk 2).

One write path for runs: routes call this service, nothing else writes
``statement_run``/``statement`` rows. Run creation is one transaction —
selection is computed synchronously with bulk grouped passes over the four
statement source types (never a per-customer unpaid loop), each selected
customer row is locked ``FOR UPDATE`` so the next version number allocation
is race-free, a provisional ``StatementService.build`` snapshot plus the
customer address snapshot land on PENDING statement rows, and the linked
job is queued via ``JobService``. The worker later REBUILDS each statement
(recompute-at-render pin) and overwrites the snapshot in the same
per-customer transaction that stores the PDF blob.

Selection semantics (ALL/GROUP): a customer is included when their closing
balance at ``period_to`` is non-zero OR they had any movement inside the
period. LIST forces exactly the given customers with no activity test.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.finance.creditcontrol.models import Statement, StatementRun
from app.domains.finance.creditcontrol.statements import AgeingSnapshot, StatementBuild, build
from app.domains.finance.ledger.models import JournalEntry
from app.domains.finance.payments.models import Payment
from app.domains.partners.models import Customer, CustomerGroup
from app.domains.platform.audit import AuditService
from app.domains.platform.jobs import JobService
from app.domains.platform.money import ZERO, round_line_money
from app.domains.sales.invoices.models import SalesInvoice, WriteOffAllocation

STATEMENT_RUN_JOB_TYPE = "creditcontrol.statement_run"


def ageing_snapshot(ageing: AgeingSnapshot) -> dict[str, Any]:
    """JSONB-safe ageing snapshot: bucket amounts as strings plus ``as_at``."""
    snapshot: dict[str, Any] = {key: str(value) for key, value in ageing.buckets_dict().items()}
    snapshot["as_at"] = ageing.as_at.isoformat()
    return snapshot


def customer_snapshot_fields(customer: Customer) -> dict[str, Any]:
    """Frozen customer address fields, named as on ``Statement``."""
    return {
        "customer_name": customer.name,
        "customer_address_line1": customer.address_line1,
        "customer_address_line2": customer.address_line2,
        "customer_city": customer.city,
        "customer_county": customer.county,
        "customer_postcode": customer.postcode,
        "customer_country_code": customer.country_code,
    }


def apply_build_snapshot(statement: Statement, built: StatementBuild, customer: Customer) -> None:
    """Overwrite a statement's provisional/final snapshot from a fresh build."""
    statement.opening_balance = built.opening_balance
    statement.closing_balance = built.closing_balance
    statement.ageing_snapshot = ageing_snapshot(built.ageing)
    for field, value in customer_snapshot_fields(customer).items():
        setattr(statement, field, value)


def _invoice_totals_by_customer(
    session: Session, *, invoice_type: str, to_date: date, from_date: date | None = None
) -> dict[uuid.UUID, Decimal]:
    stmt = (
        select(SalesInvoice.customer_id, func.coalesce(func.sum(SalesInvoice.grand_total), ZERO))
        .where(
            SalesInvoice.invoice_type == invoice_type,
            SalesInvoice.status != "VOID",
            SalesInvoice.document_date <= to_date,
        )
        .group_by(SalesInvoice.customer_id)
    )
    if from_date is not None:
        stmt = stmt.where(SalesInvoice.document_date >= from_date)
    return {
        customer_id: Decimal(str(total))
        for customer_id, total in session.execute(stmt).all()
        if customer_id is not None
    }


def _receipt_totals_by_customer(
    session: Session, *, to_date: date, from_date: date | None = None
) -> dict[uuid.UUID, Decimal]:
    stmt = (
        select(Payment.customer_id, func.coalesce(func.sum(Payment.amount), ZERO))
        .where(
            Payment.payment_type == "RECEIPT",
            Payment.party_type == "CUSTOMER",
            Payment.status == "POSTED",
            Payment.document_date <= to_date,
            Payment.customer_id.is_not(None),
        )
        .group_by(Payment.customer_id)
    )
    if from_date is not None:
        stmt = stmt.where(Payment.document_date >= from_date)
    return {
        customer_id: Decimal(str(total))
        for customer_id, total in session.execute(stmt).all()
        if customer_id is not None
    }


def _writeoff_totals_by_customer(
    session: Session, *, to_date: date, from_date: date | None = None
) -> dict[uuid.UUID, Decimal]:
    stmt = (
        select(
            SalesInvoice.customer_id,
            func.coalesce(func.sum(WriteOffAllocation.amount), ZERO),
        )
        .join(SalesInvoice, WriteOffAllocation.sales_invoice_id == SalesInvoice.id)
        .join(JournalEntry, WriteOffAllocation.journal_entry_id == JournalEntry.id)
        .where(
            WriteOffAllocation.status == "ACTIVE",
            JournalEntry.document_date <= to_date,
        )
        .group_by(SalesInvoice.customer_id)
    )
    if from_date is not None:
        stmt = stmt.where(JournalEntry.document_date >= from_date)
    return {
        customer_id: Decimal(str(total))
        for customer_id, total in session.execute(stmt).all()
        if customer_id is not None
    }


def _closing_at_by_customer(session: Session, to_date: date) -> dict[uuid.UUID, Decimal]:
    """Closing balance at ``to_date`` per customer (all documents ≤ that date)."""
    invoices = _invoice_totals_by_customer(session, invoice_type="INVOICE", to_date=to_date)
    credits = _invoice_totals_by_customer(session, invoice_type="CREDIT_NOTE", to_date=to_date)
    receipts = _receipt_totals_by_customer(session, to_date=to_date)
    writeoffs = _writeoff_totals_by_customer(session, to_date=to_date)
    closing: dict[uuid.UUID, Decimal] = {}
    customer_ids = set(invoices) | set(credits) | set(receipts) | set(writeoffs)
    for customer_id in customer_ids:
        closing[customer_id] = round_line_money(
            invoices.get(customer_id, ZERO)
            - credits.get(customer_id, ZERO)
            - receipts.get(customer_id, ZERO)
            - writeoffs.get(customer_id, ZERO)
        )
    return closing


def _movement_customer_ids(session: Session, from_date: date, to_date: date) -> set[uuid.UUID]:
    """Customers with any in-period movement (grouped existence per source)."""
    ids: set[uuid.UUID] = set()
    ids.update(
        _invoice_totals_by_customer(
            session, invoice_type="INVOICE", to_date=to_date, from_date=from_date
        )
    )
    ids.update(
        _invoice_totals_by_customer(
            session, invoice_type="CREDIT_NOTE", to_date=to_date, from_date=from_date
        )
    )
    ids.update(_receipt_totals_by_customer(session, to_date=to_date, from_date=from_date))
    ids.update(_writeoff_totals_by_customer(session, to_date=to_date, from_date=from_date))
    return ids


class StatementRunService:
    """Owns statement-run creation and retry (one tx per route call)."""

    def __init__(self, session: Session) -> None:
        self._session = session

    # -- reads ------------------------------------------------------------

    def get_run(self, run_id: uuid.UUID) -> StatementRun:
        run = self._session.get(StatementRun, run_id)
        if run is None:
            raise NotFoundError("Statement run not found.")
        return run

    def statements_for_run(self, run_id: uuid.UUID) -> list[Statement]:
        rows = (
            self._session.execute(
                select(Statement)
                .where(Statement.statement_run_id == run_id)
                .order_by(Statement.created_at, Statement.id)
            )
            .scalars()
            .all()
        )
        return list(rows)

    def list_statements(
        self,
        *,
        customer_id: uuid.UUID | None = None,
        run_id: uuid.UUID | None = None,
        status: str | None = None,
        period_from: date | None = None,
        period_to: date | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> tuple[list[Statement], int]:
        filters: list[Any] = []
        if customer_id is not None:
            filters.append(Statement.customer_id == customer_id)
        if run_id is not None:
            filters.append(Statement.statement_run_id == run_id)
        if status is not None:
            filters.append(Statement.status == status)
        if period_from is not None:
            filters.append(Statement.period_from >= period_from)
        if period_to is not None:
            filters.append(Statement.period_to <= period_to)
        total = self._session.execute(
            select(func.count()).select_from(Statement).where(*filters)
        ).scalar_one()
        rows = (
            self._session.execute(
                select(Statement)
                .where(*filters)
                .order_by(Statement.created_at.desc(), Statement.id.asc())
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    # -- selection ----------------------------------------------------------

    def _select_customers(
        self,
        *,
        kind: str,
        period_from: date,
        period_to: date,
        customer_group_id: uuid.UUID | None,
        customer_ids: list[uuid.UUID] | None,
    ) -> list[uuid.UUID]:
        if kind == "LIST":
            wanted = list(customer_ids or [])
            if not wanted:
                raise UnprocessableError(
                    "LIST selection requires at least one customer_id.",
                    details={"field": "selection.customer_ids"},
                )
            # Dedupe preserving caller order; unknown ids are a 422.
            deduped = list(dict.fromkeys(wanted))
            found = set(
                self._session.execute(select(Customer.id).where(Customer.id.in_(deduped)))
                .scalars()
                .all()
            )
            unknown = [cid for cid in deduped if cid not in found]
            if unknown:
                raise UnprocessableError(
                    "Unknown customer_id in LIST selection.",
                    details={"customer_ids": [str(cid) for cid in unknown]},
                )
            return deduped

        group_customer_ids: set[uuid.UUID] | None = None
        if kind == "GROUP":
            if customer_group_id is None:
                raise UnprocessableError(
                    "GROUP selection requires customer_group_id.",
                    details={"field": "selection.customer_group_id"},
                )
            if self._session.get(CustomerGroup, customer_group_id) is None:
                raise UnprocessableError(
                    "Unknown customer_group_id.",
                    details={"customer_group_id": str(customer_group_id)},
                )
            group_customer_ids = set(
                self._session.execute(
                    select(Customer.id).where(Customer.customer_group_id == customer_group_id)
                )
                .scalars()
                .all()
            )

        closing = _closing_at_by_customer(self._session, period_to)
        selected = {cid for cid, amount in closing.items() if amount != 0}
        selected.update(_movement_customer_ids(self._session, period_from, period_to))
        if group_customer_ids is not None:
            selected &= group_customer_ids
        if not selected:
            return []
        # Deterministic order: customer code, then id.
        ordered = (
            self._session.execute(
                select(Customer.id)
                .where(Customer.id.in_(selected))
                .order_by(Customer.code, Customer.id)
            )
            .scalars()
            .all()
        )
        return list(ordered)

    # -- writes -------------------------------------------------------------

    def create_run(
        self,
        actor_login: str,
        *,
        period_from: date,
        period_to: date,
        selection_kind: str,
        customer_group_id: uuid.UUID | None = None,
        customer_ids: list[uuid.UUID] | None = None,
        request_id: str | None = None,
    ) -> tuple[StatementRun, Any, int]:
        """Create run + job + PENDING statements in the caller's transaction."""
        if period_from > period_to:
            raise UnprocessableError(
                "period_from must be on or before period_to.",
                details={"field": "period_from"},
            )
        if selection_kind not in ("ALL", "GROUP", "LIST"):
            raise UnprocessableError(
                "Unknown selection kind.",
                details={"field": "selection.kind"},
            )
        customer_id_list = self._select_customers(
            kind=selection_kind,
            period_from=period_from,
            period_to=period_to,
            customer_group_id=customer_group_id,
            customer_ids=customer_ids,
        )

        job = JobService(self._session).create(
            job_type=STATEMENT_RUN_JOB_TYPE, requested_by=actor_login
        )
        stored_group_id = customer_group_id if selection_kind == "GROUP" else None
        # JSONB NULL binds as JSON null under psycopg and would violate the
        # customer_ids_array check; non-LIST runs store the empty array.
        stored_customer_ids: list[str] = (
            [str(cid) for cid in customer_id_list] if selection_kind == "LIST" else []
        )
        run = StatementRun(
            job_id=job.id,
            period_from=period_from,
            period_to=period_to,
            selection_kind=selection_kind,
            customer_group_id=stored_group_id,
            customer_ids=stored_customer_ids,
            created_by=actor_login,
            updated_by=actor_login,
        )
        self._session.add(run)
        self._session.flush()

        count = 0
        for customer_id in customer_id_list:
            locked_customer = self._session.execute(
                select(Customer).where(Customer.id == customer_id).with_for_update()
            ).scalar_one_or_none()
            if locked_customer is None:  # selection existence-checked above
                raise NotFoundError("Customer not found.")
            max_version = self._session.execute(
                select(func.max(Statement.version)).where(
                    Statement.customer_id == customer_id,
                    Statement.period_from == period_from,
                    Statement.period_to == period_to,
                )
            ).scalar_one()
            next_version = int(max_version or 0) + 1
            built = build(self._session, customer_id, period_from, period_to)
            statement = Statement(
                statement_run_id=run.id,
                customer_id=customer_id,
                version=next_version,
                period_from=period_from,
                period_to=period_to,
                opening_balance=built.opening_balance,
                closing_balance=built.closing_balance,
                ageing_snapshot=ageing_snapshot(built.ageing),
                status="PENDING",
                created_by=actor_login,
                updated_by=actor_login,
            )
            for field, value in customer_snapshot_fields(locked_customer).items():
                setattr(statement, field, value)
            self._session.add(statement)
            self._session.flush()
            count += 1

        AuditService(self._session).record(
            actor=actor_login,
            action="creditcontrol.statement_run_created",
            entity_type="statement_run",
            entity_id=str(run.id),
            after={
                "run_id": str(run.id),
                "job_id": str(job.id),
                "statement_count": count,
                "period_from": period_from.isoformat(),
                "period_to": period_to.isoformat(),
                "selection_kind": selection_kind,
                "customer_group_id": str(stored_group_id) if stored_group_id else None,
                "customer_ids": stored_customer_ids,
            },
            request_id=request_id,
        )
        return run, job, count

    def retry_failed(
        self,
        actor_login: str,
        run_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> tuple[StatementRun, Any, int]:
        """Reset FAILED statements to PENDING under a fresh job (409 if active)."""
        run = self.get_run(run_id)
        if run.job_id is not None:
            current_job = JobService(self._session).get(run.job_id)
            if current_job is not None and current_job.status in ("QUEUED", "RUNNING"):
                raise ConflictError(
                    "A job for this statement run is already in progress.",
                    details={"job_id": str(current_job.id), "status": current_job.status},
                )
        job = JobService(self._session).create(
            job_type=STATEMENT_RUN_JOB_TYPE, requested_by=actor_login
        )
        run.job_id = job.id
        run.updated_by = actor_login
        self._session.flush()

        failed_statements = list(
            self._session.execute(
                select(Statement).where(
                    Statement.statement_run_id == run.id,
                    Statement.status == "FAILED",
                )
            )
            .scalars()
            .all()
        )
        for statement in failed_statements:
            statement.status = "PENDING"
            statement.error_text = None
            statement.sha256 = None
            statement.byte_size = None
            statement.rendered_at = None
            statement.updated_by = actor_login
        if failed_statements:
            self._session.flush()

        AuditService(self._session).record(
            actor=actor_login,
            action="creditcontrol.statement_run_retried",
            entity_type="statement_run",
            entity_id=str(run.id),
            after={
                "run_id": str(run.id),
                "job_id": str(job.id),
                "reset_count": len(failed_statements),
            },
            request_id=request_id,
        )
        return run, job, len(failed_statements)


__all__ = [
    "STATEMENT_RUN_JOB_TYPE",
    "StatementRunService",
    "ageing_snapshot",
    "apply_build_snapshot",
    "customer_snapshot_fields",
]
