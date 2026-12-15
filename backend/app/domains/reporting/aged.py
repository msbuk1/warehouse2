"""Aged receivables/payables report service (feature 21, R2R-42/62).

Buckets are due-date based: ``days_overdue = (as_of - due_date).days``;
a null due date or ``days_overdue <= 0`` counts as CURRENT (null-due items
are counted in ``meta.null_due_count``). Balance populations reuse the
subledger derivations exactly:

- AR: ``balances.open_balance`` (gross less ACTIVE receipt allocations,
  live credit-note applications and ACTIVE write-offs) over ``INVOICE``
  documents in ISSUED/PARTIALLY_PAID with ``document_date <= as_of``.
- AP: ``PaymentService.open_balance`` (grand total less ACTIVE payment
  allocations) over non-VOID purchase invoices with
  ``document_date <= as_of``.

Opening-balance items (R2R-62) are INCLUDED and aged like any other item.
Rows group by (snapshotted control account, party); a null control groups
under a NO CONTROL ACCOUNT label with null control fields.

Reconciliation to the trial balance is claimed ONLY when ``as_of`` is
today (live balances are a run-time derivation, so a past as-of cannot
tie). Per control account: ``difference = tb_balance - aged_total`` on
the normal side (AR debit-positive, AP credit-positive via
``AccountService.get_balance``). Signed components (they must sum with
the residual to the difference):

- ``unapplied_credit`` (negative): remaining ``PartyCredit``
  (amount - applied, status not REVERSED) attributed per control.
  AR payment-sourced credits attribute via their origin
  ``Payment.ar_gl_account_id`` snapshot; AR credit-note-sourced credits
  (``source_payment_id`` null, created by ``issue_credit_note`` with
  ``reference`` = credit-note number) attribute via the linked
  credit-note ``SalesInvoice.ar_control_account_id`` reached through
  ``SalesInvoice.party_credit_id`` (the credit note's snapshot is copied
  from the original invoice). AP supplier credits are payment-sourced
  only, via ``Payment.ap_gl_account_id``.
- ``debit_notes`` (AP only, negative): the *unapplied remainder* of each
  POSTED debit note (``grand_total`` less live ``DEBIT_NOTE`` allocations
  against it; feature 24), grouped by the AP account actually journalled —
  the debit lines on control accounts of the debit note's journal
  (``DebitNote.journal_entry_id``), with the remainder attributed pro-rata
  across those lines (residue to the largest share). A fully consumed note
  contributes zero: its allocation already reduced the aged open balance.
  Fallback when no journal/control debit line resolves: the original
  purchase invoice's ``ap_control_account_id`` snapshot at the remainder.
- ``residual_other``: ``difference`` less the signed components; absorbs
  cross-control applied credit and any unattributed remainder.

Services never commit (routes audit + commit, chunk-1 pattern).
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

from app.domains.finance.ledger.models import Account, JournalLine
from app.domains.finance.ledger.service import AccountService
from app.domains.finance.payments.models import PartyCredit, Payment, PaymentAllocation
from app.domains.finance.payments.services import PaymentService
from app.domains.partners.models import Supplier
from app.domains.platform.money import ZERO, round_line_money
from app.domains.purchasing.invoices.models import PurchaseInvoice
from app.domains.purchasing.returns.models import DebitNote
from app.domains.sales.invoices.balances import open_balance
from app.domains.sales.invoices.models import SalesInvoice

SEMANTICS_NOTE = (
    "Buckets by due date versus as-of date (null due dates count as Current). "
    "Opening-balance items are included and aged like any other item. "
    "Open balances are the live subledger balances at run time, restricted to "
    "documents dated on or before the as-of date. Reconciliation to the trial "
    "balance is claimed only when the as-of date is today."
)

NO_CONTROL_LABEL = "NO CONTROL ACCOUNT"
_BUCKET_KEYS = ("current", "days_1_30", "days_31_60", "days_61_90", "days_91_120", "over_120")


def bucket_key(due_date: date | None, as_of: date) -> str:
    """Age bucket for one due date (null or not yet due is CURRENT)."""
    if due_date is None:
        return "current"
    days = (as_of - due_date).days
    if days <= 0:
        return "current"
    if days <= 30:
        return "days_1_30"
    if days <= 60:
        return "days_31_60"
    if days <= 90:
        return "days_61_90"
    if days <= 120:
        return "days_91_120"
    return "over_120"


@dataclass(frozen=True)
class BucketTotals:
    """Bucket sums plus the row total."""

    current: Decimal = ZERO
    days_1_30: Decimal = ZERO
    days_31_60: Decimal = ZERO
    days_61_90: Decimal = ZERO
    days_91_120: Decimal = ZERO
    over_120: Decimal = ZERO
    total: Decimal = ZERO

    def buckets_dict(self) -> dict[str, Decimal]:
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
class AgedRow:
    """One (control account, party) aged row."""

    control_account_id: uuid.UUID | None
    control_account_code: str | None
    control_account_name: str | None
    party_id: uuid.UUID
    party_code: str | None
    party_name: str | None
    current: Decimal
    days_1_30: Decimal
    days_31_60: Decimal
    days_61_90: Decimal
    days_91_120: Decimal
    over_120: Decimal
    total: Decimal
    nearest_due_date: date | None
    invoice_count: int

    def buckets_dict(self) -> dict[str, Decimal]:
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
class AgedControlTotal:
    """Bucket sums for one control account (full set, unpaginated)."""

    control_account_id: uuid.UUID | None
    control_account_code: str | None
    control_account_name: str | None
    current: Decimal
    days_1_30: Decimal
    days_31_60: Decimal
    days_61_90: Decimal
    days_91_120: Decimal
    over_120: Decimal
    total: Decimal
    invoice_count: int


@dataclass(frozen=True)
class ReconciliationControl:
    """One control account tied (or not) to the trial balance."""

    control_account_id: uuid.UUID
    control_account_code: str | None
    control_account_name: str | None
    aged_total: Decimal
    tb_balance: Decimal
    difference: Decimal
    unapplied_credit: Decimal  # signed component (<= 0)
    debit_notes: Decimal  # signed component (<= 0; AP only, else 0)
    residual_other: Decimal


@dataclass(frozen=True)
class Reconciliation:
    as_of: date
    tie_claimed: bool
    per_control: builtins.list[ReconciliationControl]
    grand_aged_total: Decimal
    grand_tb_balance: Decimal
    grand_difference: Decimal
    grand_unapplied_credit: Decimal
    grand_debit_notes: Decimal
    grand_residual_other: Decimal


@dataclass(frozen=True)
class AgedResult:
    rows: builtins.list[AgedRow]
    control_totals: builtins.list[AgedControlTotal]
    grand_total_buckets: BucketTotals
    reconciliation: Reconciliation
    meta: dict[str, Any]


class _Accumulator:
    def __init__(self) -> None:
        self.buckets = {key: ZERO for key in _BUCKET_KEYS}
        self.nearest_due_date: date | None = None
        self.invoice_count = 0

    def add(self, key: str, amount: Decimal, due_date: date | None) -> None:
        self.buckets[key] += amount
        self.invoice_count += 1
        if due_date is not None and (
            self.nearest_due_date is None or due_date < self.nearest_due_date
        ):
            self.nearest_due_date = due_date

    def totals(self) -> BucketTotals:
        return BucketTotals(
            current=self.buckets["current"],
            days_1_30=self.buckets["days_1_30"],
            days_31_60=self.buckets["days_31_60"],
            days_61_90=self.buckets["days_61_90"],
            days_91_120=self.buckets["days_91_120"],
            over_120=self.buckets["over_120"],
            total=sum(self.buckets.values(), ZERO),
        )


class AgedReportService:
    """Aged AR/AP with a today-only trial-balance reconciliation claim."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._account_cache: dict[uuid.UUID | None, tuple[str | None, str | None]] = {}

    # -- account / party labels --------------------------------------------

    def _control_label(self, control_id: uuid.UUID | None) -> tuple[str | None, str | None]:
        if control_id is None:
            return None, NO_CONTROL_LABEL
        if control_id not in self._account_cache:
            account = self._session.get(Account, control_id)
            self._account_cache[control_id] = (
                (account.code, account.name) if account is not None else (None, None)
            )
        return self._account_cache[control_id]

    # -- population ----------------------------------------------------------

    def aged_receivables(self, *, as_of: date) -> AgedResult:
        """AR buckets over live ISSUED/PARTIALLY_PAID invoice balances."""
        invoices = list(
            self._session.execute(
                select(SalesInvoice)
                .where(
                    SalesInvoice.invoice_type == "INVOICE",
                    SalesInvoice.status.in_(("ISSUED", "PARTIALLY_PAID")),
                    SalesInvoice.document_date <= as_of,
                )
                .order_by(SalesInvoice.ar_control_account_id, SalesInvoice.customer_id)
            )
            .scalars()
            .all()
        )
        groups: dict[tuple[uuid.UUID | None, uuid.UUID], _Accumulator] = {}
        null_due_count = 0
        no_control_count = 0
        party_labels: dict[uuid.UUID, tuple[str | None, str | None]] = {}
        for invoice in invoices:
            balance = open_balance(self._session, invoice)
            if balance <= 0:
                continue
            control_id = invoice.ar_control_account_id
            if control_id is None:  # pragma: no cover - column is NOT NULL today
                no_control_count += 1
            if invoice.due_date is None:  # pragma: no cover - column is NOT NULL today
                null_due_count += 1
            key = (control_id, invoice.customer_id)
            acc = groups.setdefault(key, _Accumulator())
            acc.add(bucket_key(invoice.due_date, as_of), balance, invoice.due_date)
            party_labels[invoice.customer_id] = (invoice.customer_code, invoice.customer_name)
        rows: builtins.list[AgedRow] = []
        for (group_control_id, party_id), acc in groups.items():
            code, name = self._control_label(group_control_id)
            party_code, party_name = party_labels[party_id]
            totals = acc.totals()
            rows.append(
                AgedRow(
                    control_account_id=group_control_id,
                    control_account_code=code,
                    control_account_name=name,
                    party_id=party_id,
                    party_code=party_code,
                    party_name=party_name,
                    current=totals.current,
                    days_1_30=totals.days_1_30,
                    days_31_60=totals.days_31_60,
                    days_61_90=totals.days_61_90,
                    days_91_120=totals.days_91_120,
                    over_120=totals.over_120,
                    total=totals.total,
                    nearest_due_date=acc.nearest_due_date,
                    invoice_count=acc.invoice_count,
                )
            )
        return self._finish(
            rows=rows,
            as_of=as_of,
            report_key="aged_receivables",
            null_due_count=null_due_count,
            no_control_count=no_control_count,
            unapplied=self._ar_unapplied_by_control(),
            debit_notes={},
        )

    def aged_payables(self, *, as_of: date) -> AgedResult:
        """AP buckets over live non-VOID purchase-invoice balances."""
        payments = PaymentService(self._session)
        invoices = list(
            self._session.execute(
                select(PurchaseInvoice)
                .where(
                    PurchaseInvoice.status != "VOID",
                    PurchaseInvoice.document_date <= as_of,
                )
                .order_by(PurchaseInvoice.ap_control_account_id, PurchaseInvoice.supplier_id)
            )
            .scalars()
            .all()
        )
        groups: dict[tuple[uuid.UUID | None, uuid.UUID], _Accumulator] = {}
        null_due_count = 0
        no_control_count = 0
        supplier_cache: dict[uuid.UUID, tuple[str | None, str | None]] = {}
        for invoice in invoices:
            balance = payments.open_balance(invoice)
            if balance <= 0:
                continue
            control_id = invoice.ap_control_account_id
            if control_id is None:
                no_control_count += 1
            if invoice.due_date is None:
                null_due_count += 1
            key = (control_id, invoice.supplier_id)
            acc = groups.setdefault(key, _Accumulator())
            acc.add(bucket_key(invoice.due_date, as_of), balance, invoice.due_date)
            if invoice.supplier_id not in supplier_cache:
                supplier = self._session.get(Supplier, invoice.supplier_id)
                supplier_cache[invoice.supplier_id] = (
                    (supplier.code, supplier.name) if supplier is not None else (None, None)
                )
        rows: builtins.list[AgedRow] = []
        for (control_id, party_id), acc in groups.items():
            code, name = self._control_label(control_id)
            party_code, party_name = supplier_cache[party_id]
            totals = acc.totals()
            rows.append(
                AgedRow(
                    control_account_id=control_id,
                    control_account_code=code,
                    control_account_name=name,
                    party_id=party_id,
                    party_code=party_code,
                    party_name=party_name,
                    current=totals.current,
                    days_1_30=totals.days_1_30,
                    days_31_60=totals.days_31_60,
                    days_61_90=totals.days_61_90,
                    days_91_120=totals.days_91_120,
                    over_120=totals.over_120,
                    total=totals.total,
                    nearest_due_date=acc.nearest_due_date,
                    invoice_count=acc.invoice_count,
                )
            )
        return self._finish(
            rows=rows,
            as_of=as_of,
            report_key="aged_payables",
            null_due_count=null_due_count,
            no_control_count=no_control_count,
            unapplied=self._ap_unapplied_by_control(),
            debit_notes=self._debit_notes_by_control(),
        )

    # -- assembly --------------------------------------------------------------

    def _finish(
        self,
        *,
        rows: builtins.list[AgedRow],
        as_of: date,
        report_key: str,
        null_due_count: int,
        no_control_count: int,
        unapplied: dict[uuid.UUID, Decimal],
        debit_notes: dict[uuid.UUID, Decimal],
    ) -> AgedResult:
        rows.sort(
            key=lambda r: (
                r.control_account_id is None,
                r.control_account_code or "",
                r.party_code or "",
                str(r.party_id),
            )
        )
        control_accs: dict[uuid.UUID | None, _Accumulator] = {}
        grand = _Accumulator()
        for row in rows:
            acc = control_accs.setdefault(row.control_account_id, _Accumulator())
            for key in _BUCKET_KEYS:
                amount = row.buckets_dict()[key]
                acc.buckets[key] += amount
                grand.buckets[key] += amount
            acc.invoice_count += row.invoice_count
            grand.invoice_count += row.invoice_count
        control_totals: builtins.list[AgedControlTotal] = []
        for control_id, acc in control_accs.items():
            code, name = self._control_label(control_id)
            totals = acc.totals()
            control_totals.append(
                AgedControlTotal(
                    control_account_id=control_id,
                    control_account_code=code,
                    control_account_name=name,
                    current=totals.current,
                    days_1_30=totals.days_1_30,
                    days_31_60=totals.days_31_60,
                    days_61_90=totals.days_61_90,
                    days_91_120=totals.days_91_120,
                    over_120=totals.over_120,
                    total=totals.total,
                    invoice_count=acc.invoice_count,
                )
            )
        control_totals.sort(
            key=lambda c: (c.control_account_id is None, c.control_account_code or "")
        )
        reconciliation = self._reconcile(
            as_of=as_of,
            control_totals=control_totals,
            unapplied=unapplied,
            debit_notes=debit_notes,
        )
        meta: dict[str, Any] = {
            "report_key": report_key,
            "as_of": as_of,
            "null_due_count": null_due_count,
            "no_control_count": no_control_count,
            "semantics_note": SEMANTICS_NOTE,
            "tie_claimed": reconciliation.tie_claimed,
        }
        return AgedResult(
            rows=rows,
            control_totals=control_totals,
            grand_total_buckets=grand.totals(),
            reconciliation=reconciliation,
            meta=meta,
        )

    # -- reconciliation components --------------------------------------------

    def _remaining(self) -> Any:
        return PartyCredit.amount - PartyCredit.applied_amount

    def _ar_unapplied_by_control(self) -> dict[uuid.UUID, Decimal]:
        """Remaining customer credit per AR control (signed later)."""
        totals: dict[uuid.UUID, Decimal] = {}
        # Payment-sourced: origin payment's AR snapshot.
        payment_rows = self._session.execute(
            select(Payment.ar_gl_account_id, func.coalesce(func.sum(self._remaining()), ZERO))
            .join(PartyCredit, PartyCredit.source_payment_id == Payment.id)
            .where(
                PartyCredit.party_type == "CUSTOMER",
                PartyCredit.status != "REVERSED",
                Payment.ar_gl_account_id.is_not(None),
            )
            .group_by(Payment.ar_gl_account_id)
        ).all()
        for control_id, amount in payment_rows:
            if control_id is not None:
                totals[control_id] = totals.get(control_id, ZERO) + Decimal(str(amount))
        # Credit-note-sourced: linked credit note's AR snapshot via
        # SalesInvoice.party_credit_id (source_payment_id is null).
        cn_rows = self._session.execute(
            select(
                SalesInvoice.ar_control_account_id,
                func.coalesce(func.sum(self._remaining()), ZERO),
            )
            .join(SalesInvoice, SalesInvoice.party_credit_id == PartyCredit.id)
            .where(
                PartyCredit.party_type == "CUSTOMER",
                PartyCredit.status != "REVERSED",
                PartyCredit.source_payment_id.is_(None),
            )
            .group_by(SalesInvoice.ar_control_account_id)
        ).all()
        for control_id, amount in cn_rows:
            totals[control_id] = totals.get(control_id, ZERO) + Decimal(str(amount))
        return {key: round_line_money(value) for key, value in totals.items() if value != 0}

    def _ap_unapplied_by_control(self) -> dict[uuid.UUID, Decimal]:
        """Remaining supplier credit per AP control (payment-sourced)."""
        rows = self._session.execute(
            select(Payment.ap_gl_account_id, func.coalesce(func.sum(self._remaining()), ZERO))
            .join(PartyCredit, PartyCredit.source_payment_id == Payment.id)
            .where(
                PartyCredit.party_type == "SUPPLIER",
                PartyCredit.status != "REVERSED",
                Payment.ap_gl_account_id.is_not(None),
            )
            .group_by(Payment.ap_gl_account_id)
        ).all()
        totals: dict[uuid.UUID, Decimal] = {}
        for control_id, amount in rows:
            if control_id is not None and Decimal(str(amount)) != 0:
                totals[control_id] = round_line_money(Decimal(str(amount)))
        return totals

    def _debit_notes_by_control(self) -> dict[uuid.UUID, Decimal]:
        """Unapplied POSTED debit-note remainders per AP account journalled.

        Feature 24: live ``DEBIT_NOTE`` allocations settle the linked
        invoice, so the aged open balance already reflects the consumed
        portion — only each note's remainder (``grand_total`` less live
        ``DEBIT_NOTE`` allocations) explains a TB difference now. With no
        allocations the remainder is the stored total, exactly as before.
        """
        today = date.today()
        notes = list(
            self._session.execute(
                select(DebitNote).where(
                    DebitNote.status == "POSTED",
                    DebitNote.accounting_date <= today,
                )
            )
            .scalars()
            .all()
        )
        if not notes:
            return {}
        allocated_rows = self._session.execute(
            select(
                PaymentAllocation.debit_note_id,
                func.coalesce(func.sum(PaymentAllocation.amount), ZERO),
            )
            .where(
                PaymentAllocation.debit_note_id.in_([note.id for note in notes]),
                PaymentAllocation.source_type == "DEBIT_NOTE",
                PaymentAllocation.status == "ACTIVE",
            )
            .group_by(PaymentAllocation.debit_note_id)
        ).all()
        allocated_by_note: dict[uuid.UUID, Decimal] = {
            note_id: Decimal(str(amount)) for note_id, amount in allocated_rows if note_id
        }
        totals: dict[uuid.UUID, Decimal] = {}
        for note in notes:
            remaining = round_line_money(note.grand_total - allocated_by_note.get(note.id, ZERO))
            if remaining <= 0:
                continue
            attributed: dict[uuid.UUID, Decimal] = {}
            if note.journal_entry_id is not None:
                journal_rows = list(
                    self._session.execute(
                        select(JournalLine.account_id, JournalLine.debit)
                        .join(Account, JournalLine.account_id == Account.id)
                        .where(
                            JournalLine.journal_entry_id == note.journal_entry_id,
                            JournalLine.debit > 0,
                            Account.is_control.is_(True),
                        )
                        .order_by(JournalLine.debit.desc(), JournalLine.id)
                    ).all()
                )
                control_debits = [
                    (control_id, Decimal(str(amount)))
                    for control_id, amount in journal_rows
                    if control_id is not None and Decimal(str(amount)) > 0
                ]
                total_control_debit = sum((amount for _cid, amount in control_debits), ZERO)
                if control_debits and total_control_debit > 0:
                    # Pro-rata the remainder across the control-debit lines;
                    # rounding residue lands on the largest share (first row
                    # under the debit-descending order).
                    shares: list[Decimal] = []
                    running = ZERO
                    for index, (_control_id, amount) in enumerate(control_debits):
                        if index == 0:
                            share = ZERO  # filled from the residue below
                        else:
                            share = round_line_money(remaining * amount / total_control_debit)
                            running = running + share
                        shares.append(share)
                    shares[0] = round_line_money(remaining - running)
                    for (control_id, _amount), share in zip(control_debits, shares, strict=True):
                        if share != 0:
                            attributed[control_id] = attributed.get(control_id, ZERO) + share
            if not attributed:
                # Fallback (stated choice): original invoice's AP snapshot
                # at the debit note's unapplied remainder.
                invoice = self._session.get(PurchaseInvoice, note.purchase_invoice_id)
                if invoice is not None and invoice.ap_control_account_id is not None:
                    attributed[invoice.ap_control_account_id] = remaining
            for control_id, amount in attributed.items():
                totals[control_id] = totals.get(control_id, ZERO) + amount
        return {key: round_line_money(value) for key, value in totals.items() if value != 0}

    def _reconcile(
        self,
        *,
        as_of: date,
        control_totals: builtins.list[AgedControlTotal],
        unapplied: dict[uuid.UUID, Decimal],
        debit_notes: dict[uuid.UUID, Decimal],
    ) -> Reconciliation:
        tie_claimed = as_of == date.today()
        if not tie_claimed:
            return Reconciliation(
                as_of=as_of,
                tie_claimed=False,
                per_control=[],
                grand_aged_total=ZERO,
                grand_tb_balance=ZERO,
                grand_difference=ZERO,
                grand_unapplied_credit=ZERO,
                grand_debit_notes=ZERO,
                grand_residual_other=ZERO,
            )
        aged_by_control = {
            c.control_account_id: c.total for c in control_totals if c.control_account_id
        }
        control_ids = set(aged_by_control) | set(unapplied) | set(debit_notes)
        accounts = AccountService(self._session)
        per_control: builtins.list[ReconciliationControl] = []
        for control_id in sorted(control_ids, key=lambda cid: str(cid)):
            aged_total = aged_by_control.get(control_id, ZERO)
            tb_balance = accounts.get_balance(control_id, as_at=as_of).balance
            difference = round_line_money(tb_balance - aged_total)
            unapplied_signed = -unapplied.get(control_id, ZERO)
            debit_signed = -debit_notes.get(control_id, ZERO)
            residual = round_line_money(difference - unapplied_signed - debit_signed)
            code, name = self._control_label(control_id)
            per_control.append(
                ReconciliationControl(
                    control_account_id=control_id,
                    control_account_code=code,
                    control_account_name=name,
                    aged_total=aged_total,
                    tb_balance=tb_balance,
                    difference=difference,
                    unapplied_credit=round_line_money(unapplied_signed),
                    debit_notes=round_line_money(debit_signed),
                    residual_other=residual,
                )
            )
        per_control.sort(key=lambda c: (c.control_account_code or "", str(c.control_account_id)))
        return Reconciliation(
            as_of=as_of,
            tie_claimed=True,
            per_control=per_control,
            grand_aged_total=sum((c.aged_total for c in per_control), ZERO),
            grand_tb_balance=sum((c.tb_balance for c in per_control), ZERO),
            grand_difference=sum((c.difference for c in per_control), ZERO),
            grand_unapplied_credit=sum((c.unapplied_credit for c in per_control), ZERO),
            grand_debit_notes=sum((c.debit_notes for c in per_control), ZERO),
            grand_residual_other=sum((c.residual_other for c in per_control), ZERO),
        )


__all__ = [
    "NO_CONTROL_LABEL",
    "SEMANTICS_NOTE",
    "AgedControlTotal",
    "AgedReportService",
    "AgedResult",
    "AgedRow",
    "BucketTotals",
    "Reconciliation",
    "ReconciliationControl",
    "bucket_key",
]
