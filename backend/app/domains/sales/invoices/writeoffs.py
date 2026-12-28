"""Write-off service: the only write path for sales-invoice write-offs.

R2R-82/83 (ADR-0022): a fixed two-line journal Dr Write-Off Expense
(company-wide ``WRITE_OFF`` role through 06A) / Cr AR control (the
invoice's snapshotted account, GLD-05), reconciled to the invoice by a
``WriteOffAllocation`` that reduces its open balance exactly like a
payment allocation. Reason code and text are mandatory (service and
database checks); the permission is ``sales:invoice:writeoff`` (enforced
at the route). There is no approval step and no VAT relief. A full
write-off sets ``WRITTEN_OFF``; a partial keeps the derived status.
Reversal posts the linked reversal journal and marks the allocation
REVERSED (rows stay visible, mirroring payment allocations), reopening
the invoice through the one derivation in ``balances``.
"""

from __future__ import annotations

import builtins
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.finance.currency.conversion import DocumentCurrencyService
from app.domains.finance.dimensions.services import DimensionValidationService
from app.domains.finance.ledger.determination import (
    AccountDeterminationService,
    ResolutionContext,
)
from app.domains.finance.ledger.models import Account
from app.domains.finance.ledger.service import (
    FiscalCalendarService,
    JournalPostingService,
)
from app.domains.finance.payments.services import sales_invoice_dimension_shares
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.platform.audit import AuditService
from app.domains.platform.money import ZERO, MoneyError, round_line_money
from app.domains.platform.outbox import OutboxService
from app.domains.sales.invoices.balances import (
    open_balance,
    refresh_sales_invoice_status,
)
from app.domains.sales.invoices.models import SalesInvoice, WriteOffAllocation

_TRANSACTION_TYPE = "SALES_INVOICE"


def _actor_parts(session: Session, actor: str | ActorContext) -> tuple[str, uuid.UUID | None]:
    if isinstance(actor, ActorContext):
        return actor.login, actor.user_id
    login = actor.strip()
    user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
    user_id: uuid.UUID | None = user.id if user is not None else None
    return login, user_id


def _clean_reason(value: str | None, *, field: str, max_length: int) -> str:
    cleaned = value.strip() if isinstance(value, str) else ""
    if not cleaned:
        raise UnprocessableError(
            f"{field} is required for a write-off (R2R-82).",
            details={"field": field, "reason": "reason_required"},
        )
    if len(cleaned) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.",
            details={"field": field},
        )
    return cleaned


class WriteOffService:
    """Posts and reverses invoice write-offs; owns ``write_off_allocation``."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    def get(self, allocation_id: uuid.UUID) -> WriteOffAllocation:
        """Load one write-off allocation, or 404."""
        allocation = self._session.get(WriteOffAllocation, allocation_id)
        if allocation is None:
            raise NotFoundError("Write-off allocation not found.")
        return allocation

    def list_for_invoice(self, sales_invoice_id: uuid.UUID) -> builtins.list[WriteOffAllocation]:
        """Every write-off allocation (live and reversed) for one invoice."""
        return builtins.list(
            self._session.execute(
                select(WriteOffAllocation)
                .where(WriteOffAllocation.sales_invoice_id == sales_invoice_id)
                .order_by(WriteOffAllocation.created_at, WriteOffAllocation.id)
            )
            .scalars()
            .all()
        )

    def post(
        self,
        actor: str | ActorContext,
        *,
        sales_invoice_id: uuid.UUID,
        amount: Decimal,
        reason_code: str,
        reason_text: str,
        document_date: date | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> WriteOffAllocation:
        """Write off part or all of an invoice's open balance (R2R-82)."""

        login, _user_id = _actor_parts(self._session, actor)
        resolved_today = today or date.today()
        effective_date = document_date or resolved_today
        clean_code = _clean_reason(reason_code, field="reason_code", max_length=50)
        clean_text = _clean_reason(reason_text, field="reason_text", max_length=500)
        try:
            writeoff_amount = round_line_money(amount)
        except MoneyError as exc:
            raise UnprocessableError(f"amount: {exc}", details={"field": "amount"}) from exc
        if writeoff_amount <= 0:
            raise UnprocessableError(
                "amount must be greater than zero.", details={"field": "amount"}
            )
        invoice = self._session.execute(
            select(SalesInvoice).where(SalesInvoice.id == sales_invoice_id).with_for_update()
        ).scalar_one_or_none()
        if invoice is None:
            raise NotFoundError("Sales invoice not found.")
        if invoice.invoice_type != "INVOICE":
            raise ConflictError(
                "Only a sales invoice can be written off.",
                details={"field": "sales_invoice_id", "reason": "not_an_invoice"},
            )
        if invoice.status not in ("ISSUED", "PARTIALLY_PAID"):
            raise ConflictError(
                f"A {invoice.status_label.lower()} sales invoice cannot be written off.",
                details={"field": "status", "reason": "invoice_not_writeable"},
            )
        # 32C section 11 choke point two: a non-base invoice cannot be
        # written off while the flag is off.
        currency_service = DocumentCurrencyService(self._session)
        currency_service.require_documents_base(invoice)
        # 32C D-C10: the base released by this write-off (slice 4c posts
        # the journal in base too; slice 4a keeps ADR-0022's two lines).
        amount_base = currency_service.base_amount(writeoff_amount, invoice.exchange_rate)
        balance = open_balance(self._session, invoice)
        if writeoff_amount > balance:
            raise UnprocessableError(
                f"Write-off amount {writeoff_amount} exceeds the open balance "
                f"({balance}) of invoice {invoice.document_number} (R2R-82).",
                details={
                    "field": "amount",
                    "reason": "writeoff_exceeds_open_balance",
                    "open_balance": str(balance),
                },
            )
        resolved_date = FiscalCalendarService(self._session).resolve_accounting_date(
            "AR", effective_date, today=resolved_today
        )
        is_full = writeoff_amount == balance

        determination = AccountDeterminationService(self._session)
        writeoff_account = determination.resolve(
            ResolutionContext(
                transaction_type=_TRANSACTION_TYPE,
                role="WRITE_OFF",
                on_date=effective_date,
            )
        )
        assert writeoff_account.account is not None
        ar_account = self._session.get(Account, invoice.ar_control_account_id)
        assert ar_account is not None

        allocation_id = uuid.uuid4()
        description = f"Write-off {invoice.document_number}"
        # DIM-05: the write-off splits across the invoice's SO-line dimension
        # maps (pro-rata to line gross, like a receipt allocation); both
        # journal sides mirror the same map shares, each filtered to the
        # dimensions applicable to its account type (DIM-03).
        dimension_validation = DimensionValidationService(self._session)
        writeoff_lines: builtins.list[dict[str, object]] = []
        for share_dimensions, share_amount in sales_invoice_dimension_shares(
            self._session, invoice, writeoff_amount
        ):
            debit_dimensions = dimension_validation.filter_applicable_map(
                share_dimensions, account_type=writeoff_account.account.account_type
            )
            credit_dimensions = dimension_validation.filter_applicable_map(
                share_dimensions, account_type=ar_account.account_type
            )
            writeoff_lines.append(
                {
                    "account_id": writeoff_account.account.id,
                    "debit": share_amount,
                    "credit": ZERO,
                    "description": description,
                    "dimensions": debit_dimensions or None,
                }
            )
            writeoff_lines.append(
                {
                    "account_id": ar_account.id,
                    "debit": ZERO,
                    "credit": share_amount,
                    "description": description,
                    "dimensions": credit_dimensions or None,
                }
            )
        journal = JournalPostingService(self._session).post(
            actor,
            writeoff_lines,
            effective_date,
            description,
            accounting_date=resolved_date.accounting_date,
            source={"source_type": "WRITE_OFF", "source_id": str(allocation_id)},
            today=resolved_date.accounting_date,
            request_id=request_id,
            allow_control=True,
            allow_system=True,
        )
        allocation = WriteOffAllocation(
            id=allocation_id,
            journal_entry_id=journal.id,
            reversal_journal_entry_id=None,
            sales_invoice_id=invoice.id,
            amount=writeoff_amount,
            amount_base=amount_base,
            reason_code=clean_code,
            reason_text=clean_text,
            status="ACTIVE",
            write_off_account_id=writeoff_account.account.id,
            ar_control_account_id=invoice.ar_control_account_id,
            created_by=login,
            updated_by=login,
        )
        self._session.add(allocation)
        self._session.flush()
        if is_full:
            # R2R-83: a full write-off is terminal until reversed; the
            # derivation keeps the state sticky while the allocation lives.
            invoice.status = "WRITTEN_OFF"
            invoice.version += 1
            invoice.updated_by = login
            self._session.flush()
        else:
            refresh_sales_invoice_status(self._session, invoice, login=login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_invoice.written_off",
            entity_type="write_off_allocation",
            entity_id=str(allocation.id),
            after={
                "sales_invoice_id": str(invoice.id),
                "sales_invoice_number": invoice.document_number,
                "amount": str(writeoff_amount),
                "reason_code": clean_code,
                "reason_text": clean_text,
                "journal_entry_id": str(journal.id),
                "invoice_status": invoice.status,
                "is_full": is_full,
            },
            source_document_type="SALES_INVOICE",
            source_document_id=str(invoice.id),
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SalesInvoiceWrittenOff",
            aggregate_type="write_off_allocation",
            aggregate_id=str(allocation.id),
            payload={
                "sales_invoice_id": str(invoice.id),
                "amount": str(writeoff_amount),
                "is_full": is_full,
                "invoice_status": invoice.status,
            },
            deduplication_key=f"sales-invoice-writeoff:{allocation.id}",
        )
        self._session.flush()
        return self.get(allocation.id)

    def reverse(
        self,
        actor: str | ActorContext,
        allocation_id: uuid.UUID,
        *,
        reason: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> WriteOffAllocation:
        """Reverse a write-off: reversal journal, allocation off, reopen."""

        login, _user_id = _actor_parts(self._session, actor)
        reversal_date = today or date.today()
        clean_reason = reason.strip() if reason else None
        if clean_reason is not None and len(clean_reason) > 500:
            raise UnprocessableError(
                "reason must be at most 500 characters.", details={"field": "reason"}
            )
        allocation = self._session.execute(
            select(WriteOffAllocation)
            .where(WriteOffAllocation.id == allocation_id)
            .with_for_update()
        ).scalar_one_or_none()
        if allocation is None:
            raise NotFoundError("Write-off allocation not found.")
        if allocation.status != "ACTIVE":
            raise ConflictError(
                "Only an active write-off can be reversed.",
                details={"field": "status", "reason": "writeoff_not_active"},
            )
        invoice = self._session.execute(
            select(SalesInvoice)
            .where(SalesInvoice.id == allocation.sales_invoice_id)
            .with_for_update()
        ).scalar_one_or_none()
        assert invoice is not None  # FK guarantees existence

        reversal_journal = JournalPostingService(self._session).reverse(
            actor,
            allocation.journal_entry_id,
            description=f"Reversal of write-off {invoice.document_number}",
            today=reversal_date,
            request_id=request_id,
        )
        now = datetime.now(UTC)
        allocation.status = "REVERSED"
        allocation.reversal_journal_entry_id = reversal_journal.id
        allocation.reversed_by = login
        allocation.reversed_at = now
        allocation.reversal_reason = clean_reason
        allocation.updated_by = login
        self._session.flush()
        refresh_sales_invoice_status(self._session, invoice, login=login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_invoice.writeoff_reversed",
            entity_type="write_off_allocation",
            entity_id=str(allocation.id),
            before={"status": "ACTIVE"},
            after={
                "status": "REVERSED",
                "sales_invoice_id": str(invoice.id),
                "reversal_journal_entry_id": str(reversal_journal.id),
                "invoice_status": invoice.status,
                "reversal_reason": clean_reason,
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SalesInvoiceWriteoffReversed",
            aggregate_type="write_off_allocation",
            aggregate_id=str(allocation.id),
            payload={
                "sales_invoice_id": str(invoice.id),
                "invoice_status": invoice.status,
            },
            deduplication_key=f"sales-invoice-writeoff-reversal:{allocation.id}",
        )
        self._session.flush()
        return self.get(allocation.id)

    def live_total_for_invoice(self, sales_invoice_id: uuid.UUID) -> Decimal:
        """Live written-off total against one invoice."""
        total = self._session.execute(
            select(func.coalesce(func.sum(WriteOffAllocation.amount), ZERO)).where(
                WriteOffAllocation.sales_invoice_id == sales_invoice_id,
                WriteOffAllocation.status == "ACTIVE",
            )
        ).scalar_one()
        return round_line_money(Decimal(str(total)))


__all__ = ["WriteOffService"]
