"""Statement build maths: dated reconstruction for one customer (feature 25).

Pure read — no writes, no audit, no commit. The build reconstructs the
account chronologically from CURRENT document statuses (the convention the
whole subledger uses):

- ``INVOICE``: sales invoices (``invoice_type='INVOICE'``, status != VOID)
  at ``document_date``: ``+grand_total``.
- ``CREDIT_NOTE``: credit notes (status != VOID) at ``document_date``:
  ``-grand_total``.
- ``RECEIPT``: payments (``payment_type='RECEIPT'``, party CUSTOMER,
  status POSTED) at the bank ``document_date``: ``-amount`` (the cash
  amount; credit-sourced portions of a receipt draw on credit already
  counted at its origin, so they are not receipt lines).
- ``WRITE_OFF``: ACTIVE write-off allocations joined to their journal at
  the journal ``document_date``: ``-amount``, reference = journal number.

Because statuses are current, a receipt posted in period 1 and reversed in
period 2 disappears from BOTH periods' reconstructions (it never happened,
as far as the statement is concerned) — deterministic, and exactly what
makes the closing balance tie to the live subledger:

    closing (to=today, all documents <= today)
        == customer_unpaid_total - customer_unapplied_credit_total
        (balances.py)

Opening is the same four sums for dates before ``from_date``; closing is
opening plus the in-range lines, sorted by (date, type order, id) with a
running balance per line.

Ageing is as at ``to_date`` over INVOICE documents dated on/before it:
remaining = grand total less ACTIVE payment allocations whose EFFECTIVE
date is on/before ``to_date``, less credit-note ``applied_amount`` for
non-VOID credit notes dated on/before ``to_date`` against the invoice, less
ACTIVE write-offs whose journal date is on/before ``to_date``. Effective
date of an allocation: ``payment.document_date`` when the allocation
carries a payment; otherwise (stand-alone credit application) the credit's
origin date — the origin payment's document date via
``PartyCredit.source_payment_id``, or the credit note's document date via
``SalesInvoice.party_credit_id`` on the credit. Stand-alone applications
carry no application date of their own (``apply_customer_credit`` merges
repeat applications into one allocation row), so the origin date is the
only dated signal available; a merged allocation therefore counts in full
from its origin date. Buckets reuse ``reporting.aged.bucket_key``.

``credit_held_footer`` is ``ageing_total - closing`` when positive (the
unapplied credit held on account at ``to_date``), else zero; it is always
returned and the presentation layer decides whether to show it.
"""

from __future__ import annotations

import builtins
import uuid
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import NotFoundError, UnprocessableError
from app.domains.finance.ledger.models import JournalEntry
from app.domains.finance.payments.models import PartyCredit, Payment, PaymentAllocation
from app.domains.partners.models import Customer
from app.domains.platform.money import ZERO, round_line_money
from app.domains.reporting.aged import bucket_key
from app.domains.sales.invoices.models import SalesInvoice, WriteOffAllocation

# Deterministic within-day order: invoices, then credits, receipts, write-offs.
_TYPE_ORDER = {"INVOICE": 0, "CREDIT_NOTE": 1, "RECEIPT": 2, "WRITE_OFF": 3}

_BUCKET_KEYS = ("current", "days_1_30", "days_31_60", "days_61_90", "days_91_120", "over_120")


@dataclass(frozen=True)
class StatementLine:
    """One dated statement line with its running balance."""

    kind: str
    line_date: date
    reference: str
    due_date: date | None
    debit: Decimal
    credit: Decimal
    running_balance: Decimal
    source_id: uuid.UUID

    @property
    def type(self) -> str:
        """Line type alias (``INVOICE``/``CREDIT_NOTE``/``RECEIPT``/``WRITE_OFF``)."""
        return self.kind

    @property
    def date(self) -> date:
        """Line date alias."""
        return self.line_date

    @property
    def ref(self) -> str:
        """Reference alias."""
        return self.reference


@dataclass(frozen=True)
class AgeingSnapshot:
    """Ageing buckets as at the statement end date (feature 21 buckets)."""

    current: Decimal
    days_1_30: Decimal
    days_31_60: Decimal
    days_61_90: Decimal
    days_91_120: Decimal
    over_120: Decimal
    total: Decimal
    as_at: date

    def buckets_dict(self) -> dict[str, Decimal]:
        """Bucket amounts plus total, keyed as in ``reporting.aged``."""
        return {
            "current": self.current,
            "days_1_30": self.days_1_30,
            "days_31_60": self.days_31_60,
            "days_61_90": self.days_61_90,
            "days_91_120": self.days_91_120,
            "over_120": self.over_120,
            "total": self.total,
        }


@dataclass(frozen=True)
class StatementBuild:
    """Reconstructed statement for one customer and period (no persistence)."""

    customer_id: uuid.UUID
    period_from: date
    period_to: date
    opening_balance: Decimal
    closing_balance: Decimal
    lines: builtins.list[StatementLine]
    ageing: AgeingSnapshot
    credit_held_footer: Decimal


@dataclass(frozen=True)
class _RawLine:
    kind: str
    line_date: date
    reference: str
    due_date: date | None
    debit: Decimal
    credit: Decimal
    source_id: uuid.UUID


def _scalar_money(session: Session, stmt: Any) -> Decimal:
    total = session.execute(stmt).scalar_one()
    return round_line_money(Decimal(str(total)))


def _invoice_sum(
    session: Session,
    customer_id: uuid.UUID,
    invoice_type: str,
    *,
    before: date | None,
    from_date: date | None = None,
    to_date: date | None = None,
) -> Decimal:
    stmt = select(func.coalesce(func.sum(SalesInvoice.grand_total), ZERO)).where(
        SalesInvoice.customer_id == customer_id,
        SalesInvoice.invoice_type == invoice_type,
        SalesInvoice.status != "VOID",
    )
    if before is not None:
        stmt = stmt.where(SalesInvoice.document_date < before)
    if from_date is not None:
        stmt = stmt.where(SalesInvoice.document_date >= from_date)
    if to_date is not None:
        stmt = stmt.where(SalesInvoice.document_date <= to_date)
    return _scalar_money(session, stmt)


def _receipt_sum(
    session: Session,
    customer_id: uuid.UUID,
    *,
    before: date | None,
    from_date: date | None = None,
    to_date: date | None = None,
) -> Decimal:
    stmt = select(func.coalesce(func.sum(Payment.amount), ZERO)).where(
        Payment.payment_type == "RECEIPT",
        Payment.party_type == "CUSTOMER",
        Payment.customer_id == customer_id,
        Payment.status == "POSTED",
    )
    if before is not None:
        stmt = stmt.where(Payment.document_date < before)
    if from_date is not None:
        stmt = stmt.where(Payment.document_date >= from_date)
    if to_date is not None:
        stmt = stmt.where(Payment.document_date <= to_date)
    return _scalar_money(session, stmt)


def _writeoff_sum(
    session: Session,
    customer_id: uuid.UUID,
    *,
    before: date | None,
    from_date: date | None = None,
    to_date: date | None = None,
) -> Decimal:
    stmt = (
        select(func.coalesce(func.sum(WriteOffAllocation.amount), ZERO))
        .join(SalesInvoice, WriteOffAllocation.sales_invoice_id == SalesInvoice.id)
        .join(JournalEntry, WriteOffAllocation.journal_entry_id == JournalEntry.id)
        .where(
            SalesInvoice.customer_id == customer_id,
            WriteOffAllocation.status == "ACTIVE",
        )
    )
    if before is not None:
        stmt = stmt.where(JournalEntry.document_date < before)
    if from_date is not None:
        stmt = stmt.where(JournalEntry.document_date >= from_date)
    if to_date is not None:
        stmt = stmt.where(JournalEntry.document_date <= to_date)
    return _scalar_money(session, stmt)


def _opening_balance(session: Session, customer_id: uuid.UUID, from_date: date) -> Decimal:
    invoices = _invoice_sum(session, customer_id, "INVOICE", before=from_date)
    credits = _invoice_sum(session, customer_id, "CREDIT_NOTE", before=from_date)
    receipts = _receipt_sum(session, customer_id, before=from_date)
    writeoffs = _writeoff_sum(session, customer_id, before=from_date)
    return round_line_money(invoices - credits - receipts - writeoffs)


def _raw_lines(
    session: Session, customer_id: uuid.UUID, from_date: date, to_date: date
) -> builtins.list[_RawLine]:
    raw: builtins.list[_RawLine] = []
    invoices = (
        session.execute(
            select(SalesInvoice).where(
                SalesInvoice.customer_id == customer_id,
                SalesInvoice.invoice_type == "INVOICE",
                SalesInvoice.status != "VOID",
                SalesInvoice.document_date >= from_date,
                SalesInvoice.document_date <= to_date,
            )
        )
        .scalars()
        .all()
    )
    for invoice in invoices:
        raw.append(
            _RawLine(
                kind="INVOICE",
                line_date=invoice.document_date,
                reference=invoice.document_number,
                due_date=invoice.due_date,
                debit=round_line_money(invoice.grand_total),
                credit=ZERO,
                source_id=invoice.id,
            )
        )
    credit_notes = (
        session.execute(
            select(SalesInvoice).where(
                SalesInvoice.customer_id == customer_id,
                SalesInvoice.invoice_type == "CREDIT_NOTE",
                SalesInvoice.status != "VOID",
                SalesInvoice.document_date >= from_date,
                SalesInvoice.document_date <= to_date,
            )
        )
        .scalars()
        .all()
    )
    for note in credit_notes:
        raw.append(
            _RawLine(
                kind="CREDIT_NOTE",
                line_date=note.document_date,
                reference=note.document_number,
                due_date=note.due_date,
                debit=ZERO,
                credit=round_line_money(note.grand_total),
                source_id=note.id,
            )
        )
    receipts = (
        session.execute(
            select(Payment).where(
                Payment.payment_type == "RECEIPT",
                Payment.party_type == "CUSTOMER",
                Payment.customer_id == customer_id,
                Payment.status == "POSTED",
                Payment.document_date >= from_date,
                Payment.document_date <= to_date,
            )
        )
        .scalars()
        .all()
    )
    for receipt in receipts:
        raw.append(
            _RawLine(
                kind="RECEIPT",
                line_date=receipt.document_date,
                reference=receipt.document_number,
                due_date=None,
                debit=ZERO,
                credit=round_line_money(receipt.amount),
                source_id=receipt.id,
            )
        )
    writeoff_rows = session.execute(
        select(WriteOffAllocation, JournalEntry, SalesInvoice)
        .join(SalesInvoice, WriteOffAllocation.sales_invoice_id == SalesInvoice.id)
        .join(JournalEntry, WriteOffAllocation.journal_entry_id == JournalEntry.id)
        .where(
            SalesInvoice.customer_id == customer_id,
            WriteOffAllocation.status == "ACTIVE",
            JournalEntry.document_date >= from_date,
            JournalEntry.document_date <= to_date,
        )
    ).all()
    for allocation, journal, invoice in writeoff_rows:
        raw.append(
            _RawLine(
                kind="WRITE_OFF",
                line_date=journal.document_date,
                reference=journal.journal_number or invoice.document_number,
                due_date=None,
                debit=ZERO,
                credit=round_line_money(allocation.amount),
                source_id=allocation.id,
            )
        )
    raw.sort(key=lambda line: (line.line_date, _TYPE_ORDER[line.kind], str(line.source_id)))
    return raw


def _ageing(session: Session, customer_id: uuid.UUID, to_date: date) -> AgeingSnapshot:
    invoices = builtins.list(
        session.execute(
            select(SalesInvoice).where(
                SalesInvoice.customer_id == customer_id,
                SalesInvoice.invoice_type == "INVOICE",
                SalesInvoice.status != "VOID",
                SalesInvoice.document_date <= to_date,
            )
        )
        .scalars()
        .all()
    )
    buckets: dict[str, Decimal] = {key: ZERO for key in _BUCKET_KEYS}
    if not invoices:
        return AgeingSnapshot(
            current=ZERO,
            days_1_30=ZERO,
            days_31_60=ZERO,
            days_61_90=ZERO,
            days_91_120=ZERO,
            over_120=ZERO,
            total=ZERO,
            as_at=to_date,
        )
    invoice_ids = [invoice.id for invoice in invoices]

    allocations = builtins.list(
        session.execute(
            select(PaymentAllocation).where(
                PaymentAllocation.sales_invoice_id.in_(invoice_ids),
                PaymentAllocation.status == "ACTIVE",
            )
        )
        .scalars()
        .all()
    )
    credit_ids = {
        allocation.party_credit_id
        for allocation in allocations
        if allocation.party_credit_id is not None
    }
    credits: dict[uuid.UUID, PartyCredit] = {}
    if credit_ids:
        credits = {
            credit.id: credit
            for credit in session.execute(
                select(PartyCredit).where(PartyCredit.id.in_(sorted(credit_ids, key=str)))
            )
            .scalars()
            .all()
        }
    payment_ids = {
        allocation.payment_id for allocation in allocations if allocation.payment_id is not None
    } | {
        credit.source_payment_id
        for credit in credits.values()
        if credit.source_payment_id is not None
    }
    payments: dict[uuid.UUID, Payment] = {}
    if payment_ids:
        payments = {
            payment.id: payment
            for payment in session.execute(
                select(Payment).where(Payment.id.in_(sorted(payment_ids, key=str)))
            )
            .scalars()
            .all()
        }
    # Credit-note-sourced credits: the note carrying this party_credit_id.
    cn_by_credit: dict[uuid.UUID, SalesInvoice] = {}
    cn_credit_ids = [credit.id for credit in credits.values() if credit.source_payment_id is None]
    if cn_credit_ids:
        notes = builtins.list(
            session.execute(
                select(SalesInvoice).where(
                    SalesInvoice.party_credit_id.in_(sorted(cn_credit_ids, key=str))
                )
            )
            .scalars()
            .all()
        )
        notes.sort(key=lambda note: (note.status == "VOID", str(note.id)))
        for note in notes:
            if note.party_credit_id is not None:
                cn_by_credit.setdefault(note.party_credit_id, note)

    def effective_date(allocation: PaymentAllocation) -> date | None:
        if allocation.payment_id is not None:
            payment = payments.get(allocation.payment_id)
            return payment.document_date if payment is not None else None
        credit = (
            credits.get(allocation.party_credit_id)
            if allocation.party_credit_id is not None
            else None
        )
        if credit is None:  # pragma: no cover - DB source check guarantees a side
            return allocation.created_at.date()
        if credit.source_payment_id is not None:
            payment = payments.get(credit.source_payment_id)
            return payment.document_date if payment is not None else None
        note = cn_by_credit.get(credit.id)
        if note is not None:
            return note.document_date
        return allocation.created_at.date()  # pragma: no cover - origin always resolves

    allocated_by_invoice: dict[uuid.UUID, Decimal] = {}
    for allocation in allocations:
        if allocation.sales_invoice_id is None:  # pragma: no cover - filtered above
            continue
        effective = effective_date(allocation)
        if effective is not None and effective <= to_date:
            allocated_by_invoice[allocation.sales_invoice_id] = (
                allocated_by_invoice.get(allocation.sales_invoice_id, ZERO) + allocation.amount
            )

    applied_rows = session.execute(
        select(
            SalesInvoice.original_invoice_id,
            func.coalesce(func.sum(SalesInvoice.applied_amount), ZERO),
        )
        .where(
            SalesInvoice.customer_id == customer_id,
            SalesInvoice.invoice_type == "CREDIT_NOTE",
            SalesInvoice.status != "VOID",
            SalesInvoice.original_invoice_id.in_(invoice_ids),
            SalesInvoice.document_date <= to_date,
        )
        .group_by(SalesInvoice.original_invoice_id)
    ).all()
    applied_by_invoice: dict[uuid.UUID, Decimal] = {
        original_id: Decimal(str(amount))
        for original_id, amount in applied_rows
        if original_id is not None
    }

    writeoff_rows = session.execute(
        select(
            WriteOffAllocation.sales_invoice_id,
            func.coalesce(func.sum(WriteOffAllocation.amount), ZERO),
        )
        .join(JournalEntry, WriteOffAllocation.journal_entry_id == JournalEntry.id)
        .where(
            WriteOffAllocation.sales_invoice_id.in_(invoice_ids),
            WriteOffAllocation.status == "ACTIVE",
            JournalEntry.document_date <= to_date,
        )
        .group_by(WriteOffAllocation.sales_invoice_id)
    ).all()
    writeoff_by_invoice: dict[uuid.UUID, Decimal] = {
        invoice_id: Decimal(str(amount)) for invoice_id, amount in writeoff_rows
    }

    for invoice in invoices:
        remaining = (
            invoice.grand_total
            - allocated_by_invoice.get(invoice.id, ZERO)
            - applied_by_invoice.get(invoice.id, ZERO)
            - writeoff_by_invoice.get(invoice.id, ZERO)
        )
        remaining = round_line_money(remaining)
        if remaining > 0:
            buckets[bucket_key(invoice.due_date, to_date)] += remaining

    rounded = {key: round_line_money(value) for key, value in buckets.items()}
    return AgeingSnapshot(
        current=rounded["current"],
        days_1_30=rounded["days_1_30"],
        days_31_60=rounded["days_31_60"],
        days_61_90=rounded["days_61_90"],
        days_91_120=rounded["days_91_120"],
        over_120=rounded["over_120"],
        total=round_line_money(sum(rounded.values(), ZERO)),
        as_at=to_date,
    )


class StatementService:
    """Builds (never persists) one customer's statement for a period."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def build(self, customer_id: uuid.UUID, from_date: date, to_date: date) -> StatementBuild:
        """Reconstruct opening, lines, closing and ageing as at ``to_date``."""
        if from_date > to_date:
            raise UnprocessableError(
                "from_date must be on or before to_date.",
                details={"field": "from_date"},
            )
        if self._session.get(Customer, customer_id) is None:
            raise NotFoundError("Customer not found.")
        opening = _opening_balance(self._session, customer_id, from_date)
        lines: builtins.list[StatementLine] = []
        running = opening
        for raw in _raw_lines(self._session, customer_id, from_date, to_date):
            running = round_line_money(running + raw.debit - raw.credit)
            lines.append(
                StatementLine(
                    kind=raw.kind,
                    line_date=raw.line_date,
                    reference=raw.reference,
                    due_date=raw.due_date,
                    debit=raw.debit,
                    credit=raw.credit,
                    running_balance=running,
                    source_id=raw.source_id,
                )
            )
        closing = running
        ageing = _ageing(self._session, customer_id, to_date)
        footer_raw = round_line_money(ageing.total - closing)
        footer = footer_raw if footer_raw > 0 else round_line_money(ZERO)
        return StatementBuild(
            customer_id=customer_id,
            period_from=from_date,
            period_to=to_date,
            opening_balance=opening,
            closing_balance=closing,
            lines=lines,
            ageing=ageing,
            credit_held_footer=footer,
        )


def build(
    session: Session, customer_id: uuid.UUID, from_date: date, to_date: date
) -> StatementBuild:
    """Build one customer's statement (module-level form of the service)."""
    return StatementService(session).build(customer_id, from_date, to_date)


__all__ = [
    "AgeingSnapshot",
    "StatementBuild",
    "StatementLine",
    "StatementService",
    "build",
]
