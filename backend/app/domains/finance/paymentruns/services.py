"""Payment run service: propose, adjust, cancel and confirm (feature 24).

One write path per aggregate (X-12): routes call ``PaymentRunService`` and
nothing else writes ``payment_run*`` rows. A run is a reviewed proposal —
``propose`` snapshots the due invoices, their DN/credit/cash split plan and
every exception; ``adjust_line``/``adjust_supplier`` re-plan one supplier
against *current* debit-note/credit remainders (earlier lines in proposal
order keep priority); ``cancel`` closes a still-proposed run.

``confirm`` (chunk 2) is the only place a run touches money, and it does so
exclusively through the feature-12 payment aggregate (``PaymentService``):
it locks the run and then the source rows (invoices -> credits -> debit
notes), re-plans every supplier against live remainders and aborts with 422
on any drift from the stored proposal, pre-checks the SUN, the originating
bank account and every payee's bank details (decrypting server-side; each
use is privileged-audited with masked values), posts one stamped payment
per net-positive supplier (or stand-alone DN/credit allocations for a
zero-net supplier), links the resulting allocations to the run lines, then
generates the BACS file and remittance PDFs into the content-addressed
store before marking the run CONFIRMED — all in the caller's transaction.
Any failure after a blob is stored rolls back and deletes the new blobs
only while nothing else references them (the report-export precedent).

Split planning lives in :func:`plan_supplier_lines`: given each line's
target amount plus the supplier's debit-note pools (per linked invoice,
oldest first) and party-credit pool (oldest first), it returns the
DN -> credit -> cash split per line (with the exact note/credit ids
confirmation allocates) and whatever note/credit balance remains unapplied.
The proposal persists only the per-line totals; confirmation re-runs the
same planner against live remainders.

Services flush without committing so routes complete the idempotency
record in the same transaction (X-10); any failure rolls back everything.
"""

from __future__ import annotations

import builtins
import io
import logging
import re
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.core.field_crypto import FieldCipher
from app.domains.documents.models import CompanyDocumentProfile
from app.domains.finance.banking.models import BankAccount
from app.domains.finance.banking.services import BankAccountService
from app.domains.finance.ledger.models import CompanyAccountingSetting
from app.domains.finance.paymentruns.bacs import (
    MAX_BACS_PENCE,
    BacsPayee,
    BacsStandard18Writer,
    amount_to_pence,
    normalise_account_number,
    normalise_sort_code,
    sanitise_bacs_text,
)
from app.domains.finance.paymentruns.models import (
    PAYMENT_RUN_STATUSES,
    PaymentRun,
    PaymentRunException,
    PaymentRunLine,
    PaymentRunLineAllocation,
    PaymentRunSupplier,
)
from app.domains.finance.paymentruns.remittance import (
    RemittanceLine,
    _address_lines,
    render_remittance_pdf,
)
from app.domains.finance.payments.models import PartyCredit, Payment, PaymentAllocation
from app.domains.finance.payments.services import AllocationInput, PaymentService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.partners.models import PaymentMethod, Supplier, SupplierBankDetails
from app.domains.partners.service import SupplierBankDetailsService, mask_account_number
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.listing import parse_sort
from app.domains.platform.money import ZERO, MoneyError, round_line_money
from app.domains.platform.outbox import OutboxService
from app.domains.purchasing.invoices.models import PurchaseInvoice
from app.domains.purchasing.returns.models import DebitNote

logger = logging.getLogger(__name__)

register_document_prefix("PAYMENT_RUN", "PRUN")

_RUN_SORT_COLUMNS: dict[str, Any] = {
    "document_number": PaymentRun.document_number,
    "run_date": PaymentRun.run_date,
    "total_cash_amount": PaymentRun.total_cash_amount,
    "created_at": PaymentRun.created_at,
}


def _actor_parts(session: Session, actor: str | ActorContext) -> tuple[str, uuid.UUID | None]:
    if isinstance(actor, ActorContext):
        return actor.login, actor.user_id
    login = actor.strip()
    user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
    user_id: uuid.UUID | None = user.id if user is not None else None
    return login, user_id


def _money(value: Decimal, *, field: str) -> Decimal:
    try:
        return round_line_money(value)
    except MoneyError as exc:
        raise UnprocessableError(f"{field}: {exc}", details={"field": field}) from exc


def _require_reason(reason: str | None, *, field: str = "reason") -> str:
    """Feature-24 adjustment rule: every change carries a short reason."""
    cleaned = (reason or "").strip()
    if not cleaned:
        raise UnprocessableError(
            "A reason is required for this change.",
            details={"field": field, "reason": "reason_required"},
        )
    if len(cleaned) > 500:
        raise UnprocessableError("reason must be at most 500 characters.", details={"field": field})
    return cleaned


def line_order_key(
    due_date: date | None, document_date: date, purchase_invoice_id: uuid.UUID
) -> Any:
    """Proposal order: oldest due first, then document date, then invoice id."""
    return (due_date or date.max, document_date, purchase_invoice_id)


# -- split planning (shared with chunk-2 confirmation) -------------------------


@dataclass(frozen=True)
class DebitNotePool:
    """One posted debit note's remaining balance available to plan against."""

    debit_note_id: uuid.UUID
    purchase_invoice_id: uuid.UUID
    remaining: Decimal


@dataclass(frozen=True)
class CreditPool:
    """One open party credit's remaining balance available to plan against."""

    party_credit_id: uuid.UUID
    remaining: Decimal


@dataclass(frozen=True)
class LinePlanInput:
    """One line's planning target, in proposal order."""

    purchase_invoice_id: uuid.UUID
    adjusted_amount: Decimal
    included: bool = True


@dataclass(frozen=True)
class LinePlan:
    """One line's planned DN -> credit -> cash split, with exact source ids."""

    purchase_invoice_id: uuid.UUID
    adjusted_amount: Decimal
    included: bool
    dn_amount: Decimal
    credit_amount: Decimal
    cash_amount: Decimal
    debit_note_parts: tuple[tuple[uuid.UUID, Decimal], ...] = ()
    credit_parts: tuple[tuple[uuid.UUID, Decimal], ...] = ()


@dataclass(frozen=True)
class SupplierPlan:
    """A supplier's full split plan plus the balances it could not consume."""

    lines: tuple[LinePlan, ...]
    leftover_debit_notes: tuple[tuple[uuid.UUID, Decimal], ...]
    leftover_credits: tuple[tuple[uuid.UUID, Decimal], ...]
    total_invoice_amount: Decimal
    total_debit_note_amount: Decimal
    total_credit_amount: Decimal
    total_cash_amount: Decimal


def plan_supplier_lines(
    lines: Sequence[LinePlanInput],
    debit_notes: Sequence[DebitNotePool],
    credits: Sequence[CreditPool],
) -> SupplierPlan:
    """Plan DN -> credit -> cash splits line by line, in the given order.

    Each included line first consumes the remaining balances of debit notes
    linked to *its* invoice (pool order), then the supplier's oldest party
    credits, then cash for whatever target remains. Excluded lines plan
    nothing. Leftovers are the pool balances no included line consumed.
    """

    dn_remaining: list[Decimal] = [pool.remaining for pool in debit_notes]
    dn_by_invoice: dict[uuid.UUID, list[int]] = {}
    for index, pool in enumerate(debit_notes):
        dn_by_invoice.setdefault(pool.purchase_invoice_id, []).append(index)
    credit_remaining: list[Decimal] = [pool.remaining for pool in credits]

    planned: list[LinePlan] = []
    total_invoice = ZERO
    total_dn = ZERO
    total_credit = ZERO
    total_cash = ZERO
    for line in lines:
        if not line.included or line.adjusted_amount <= 0:
            planned.append(
                LinePlan(
                    purchase_invoice_id=line.purchase_invoice_id,
                    adjusted_amount=line.adjusted_amount,
                    included=line.included,
                    dn_amount=ZERO,
                    credit_amount=ZERO,
                    cash_amount=ZERO,
                )
            )
            continue
        target = line.adjusted_amount
        dn_parts: list[tuple[uuid.UUID, Decimal]] = []
        for index in dn_by_invoice.get(line.purchase_invoice_id, []):
            if target <= 0:
                break
            available = dn_remaining[index]
            if available <= 0:
                continue
            take = min(available, target)
            dn_remaining[index] = round_line_money(available - take)
            target = round_line_money(target - take)
            dn_parts.append((debit_notes[index].debit_note_id, take))
        credit_parts: list[tuple[uuid.UUID, Decimal]] = []
        for index, credit_pool in enumerate(credits):
            if target <= 0:
                break
            available = credit_remaining[index]
            if available <= 0:
                continue
            take = min(available, target)
            credit_remaining[index] = round_line_money(available - take)
            target = round_line_money(target - take)
            credit_parts.append((credit_pool.party_credit_id, take))
        dn_total = sum((amount for _note_id, amount in dn_parts), ZERO)
        credit_total = sum((amount for _credit_id, amount in credit_parts), ZERO)
        planned.append(
            LinePlan(
                purchase_invoice_id=line.purchase_invoice_id,
                adjusted_amount=line.adjusted_amount,
                included=True,
                dn_amount=dn_total,
                credit_amount=credit_total,
                cash_amount=target,
                debit_note_parts=tuple(dn_parts),
                credit_parts=tuple(credit_parts),
            )
        )
        total_invoice = round_line_money(total_invoice + line.adjusted_amount)
        total_dn = round_line_money(total_dn + dn_total)
        total_credit = round_line_money(total_credit + credit_total)
        total_cash = round_line_money(total_cash + target)
    return SupplierPlan(
        lines=tuple(planned),
        leftover_debit_notes=tuple(
            (pool.debit_note_id, remaining)
            for pool, remaining in zip(debit_notes, dn_remaining, strict=True)
            if remaining > 0
        ),
        leftover_credits=tuple(
            (pool.party_credit_id, remaining)
            for pool, remaining in zip(credits, credit_remaining, strict=True)
            if remaining > 0
        ),
        total_invoice_amount=total_invoice,
        total_debit_note_amount=total_dn,
        total_credit_amount=total_credit,
        total_cash_amount=total_cash,
    )


@dataclass
class _ExceptionDraft:
    exception_type: str
    supplier_id: uuid.UUID | None
    purchase_invoice_id: uuid.UUID | None
    debit_note_id: uuid.UUID | None
    party_credit_id: uuid.UUID | None
    amount: Decimal | None
    message: str


@dataclass(frozen=True)
class _PayeeDetails:
    """One payee supplier's decrypted, normalised destination account."""

    account_name: str
    sort_code: str
    account_number: str


class PaymentRunService:
    """Proposes, adjusts, cancels and confirms payment runs; owns the snapshot.

    ``cipher``/``storage`` are needed only by ``confirm`` and the downloads
    (server-side decryption of bank details and content-addressed output
    files); chunk-1 routes construct the service without them.
    """

    def __init__(
        self,
        session: Session,
        cipher: FieldCipher | None = None,
        storage: AttachmentStorage | None = None,
    ) -> None:
        self._session = session
        self._cipher = cipher
        self._storage = storage
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- reads ----------------------------------------------------------------

    def get(self, run_id: uuid.UUID) -> PaymentRun:
        """Load one run with supplier rows, lines and exceptions, or 404."""
        run = self._session.execute(
            select(PaymentRun)
            .where(PaymentRun.id == run_id)
            .options(
                selectinload(PaymentRun.suppliers).selectinload(PaymentRunSupplier.lines),
                selectinload(PaymentRun.exceptions),
            )
        ).scalar_one_or_none()
        if run is None:
            raise NotFoundError("Payment run not found.")
        return run

    def list_runs(
        self,
        *,
        offset: int,
        limit: int,
        status: str | None = None,
        bank_account_id: uuid.UUID | None = None,
        supplier_id: uuid.UUID | None = None,
        sort: str | None = None,
    ) -> tuple[builtins.list[PaymentRun], int]:
        """Page of runs, optionally filtered by status, bank or supplier."""
        filters: builtins.list[Any] = []
        if status is not None:
            filters.append(PaymentRun.status == self._validate_status(status))
        if bank_account_id is not None:
            filters.append(PaymentRun.bank_account_id == bank_account_id)
        statement = select(PaymentRun).where(*filters)
        if supplier_id is not None:
            # One supplier row per run+supplier, so the join cannot fan out.
            statement = statement.join(
                PaymentRunSupplier, PaymentRunSupplier.run_id == PaymentRun.id
            ).where(PaymentRunSupplier.supplier_id == supplier_id)
            total = self._session.execute(
                select(func.count())
                .select_from(PaymentRunSupplier)
                .where(
                    PaymentRunSupplier.supplier_id == supplier_id,
                    PaymentRunSupplier.run_id.in_(select(PaymentRun.id).where(*filters)),
                )
            ).scalar_one()
        else:
            total = self._session.execute(
                select(func.count()).select_from(PaymentRun).where(*filters)
            ).scalar_one()
        ordering = parse_sort(
            sort,
            _RUN_SORT_COLUMNS,
            default=[PaymentRun.run_date.desc(), PaymentRun.created_at.desc()],
        )
        rows = (
            self._session.execute(
                statement.order_by(*ordering, PaymentRun.id).offset(offset).limit(limit)
            )
            .scalars()
            .unique()
            .all()
        )
        return builtins.list(rows), int(total)

    # -- propose (R2R-66/67) -----------------------------------------------------

    def propose(
        self,
        actor: str | ActorContext,
        *,
        bank_account_id: uuid.UUID,
        run_date: date,
        supplier_id: uuid.UUID | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> PaymentRun:
        """Snapshot a proposed run: selected invoices, splits and exceptions."""

        login, _user_id = _actor_parts(self._session, actor)
        resolved_today = today or date.today()
        if run_date > resolved_today:
            raise UnprocessableError(
                "run_date must not be in the future.",
                details={"field": "run_date", "reason": "future_run_date"},
            )
        bank_account = self._session.get(BankAccount, bank_account_id)
        if bank_account is None:
            raise UnprocessableError(
                "bank_account_id does not reference an existing company bank account.",
                details={"field": "bank_account_id"},
            )
        if not bank_account.is_active:
            raise UnprocessableError(
                f"Bank account {bank_account.name!r} is inactive and cannot run payments.",
                details={
                    "field": "bank_account_id",
                    "reason": "inactive_bank_account",
                    "bank_account_id": str(bank_account.id),
                },
            )
        if supplier_id is not None and self._session.get(Supplier, supplier_id) is None:
            raise UnprocessableError(
                "supplier_id does not reference an existing supplier.",
                details={"field": "supplier_id"},
            )

        candidate_filters: builtins.list[Any] = [
            PurchaseInvoice.status != "VOID",
            PurchaseInvoice.document_date <= run_date,
        ]
        if supplier_id is not None:
            candidate_filters.append(PurchaseInvoice.supplier_id == supplier_id)
        candidates = builtins.list(
            self._session.execute(
                select(PurchaseInvoice)
                .where(*candidate_filters)
                .order_by(PurchaseInvoice.supplier_id, PurchaseInvoice.id)
            )
            .scalars()
            .all()
        )
        open_by_invoice = self._open_balances(candidates)
        supplier_ids = {invoice.supplier_id for invoice in candidates}
        suppliers = self._suppliers_by_id(supplier_ids)
        bank_details = self._bank_details_by_supplier(supplier_ids)

        drafts: builtins.list[_ExceptionDraft] = []
        selected: dict[uuid.UUID, builtins.list[tuple[PurchaseInvoice, Decimal]]] = {}
        for invoice in candidates:
            open_balance = open_by_invoice[invoice.id]
            if open_balance <= 0:
                continue  # fully settled invoices are simply not proposed
            if invoice.currency_code != "GBP":
                drafts.append(
                    _ExceptionDraft(
                        exception_type="UNSUPPORTED_CURRENCY",
                        supplier_id=invoice.supplier_id,
                        purchase_invoice_id=invoice.id,
                        debit_note_id=None,
                        party_credit_id=None,
                        amount=open_balance,
                        message=(
                            f"Invoice {invoice.document_number} is in "
                            f"{invoice.currency_code}; payment runs pay GBP invoices only."
                        ),
                    )
                )
                continue
            if invoice.due_date is None:
                drafts.append(
                    _ExceptionDraft(
                        exception_type="MISSING_DUE_DATE",
                        supplier_id=invoice.supplier_id,
                        purchase_invoice_id=invoice.id,
                        debit_note_id=None,
                        party_credit_id=None,
                        amount=open_balance,
                        message=f"Invoice {invoice.document_number} has no due date.",
                    )
                )
                continue
            if invoice.due_date > run_date:
                continue  # not yet due: excluded silently, by design
            supplier = suppliers.get(invoice.supplier_id)
            if supplier is None or not supplier.is_active:
                drafts.append(
                    _ExceptionDraft(
                        exception_type="INACTIVE_SUPPLIER",
                        supplier_id=invoice.supplier_id,
                        purchase_invoice_id=invoice.id,
                        debit_note_id=None,
                        party_credit_id=None,
                        amount=open_balance,
                        message=f"Supplier of invoice {invoice.document_number} is inactive.",
                    )
                )
                continue
            details = bank_details.get(invoice.supplier_id)
            if (
                details is None
                or not details.account_name
                or not details.account_number
                or not details.sort_code
            ):
                drafts.append(
                    _ExceptionDraft(
                        exception_type="MISSING_BANK_DETAILS",
                        supplier_id=invoice.supplier_id,
                        purchase_invoice_id=invoice.id,
                        debit_note_id=None,
                        party_credit_id=None,
                        amount=open_balance,
                        message=(
                            f"Supplier of invoice {invoice.document_number} is missing "
                            "complete bank details (account name, number and sort code)."
                        ),
                    )
                )
                continue
            selected.setdefault(invoice.supplier_id, []).append((invoice, open_balance))

        number = DocumentNumberService(self._session).next_number("PAYMENT_RUN", run_date)
        if len(number) > 18:
            raise UnprocessableError(
                f"Payment run number {number!r} exceeds 18 characters.",
                details={"field": "document_number", "reason": "run_number_too_long"},
            )
        run = PaymentRun(
            document_type="PAYMENT_RUN",
            document_number=number,
            status="PROPOSED",
            version=1,
            currency_code="GBP",
            bank_account_id=bank_account_id,
            supplier_filter_id=supplier_id,
            run_date=run_date,
            created_by=login,
            updated_by=login,
        )
        self._session.add(run)
        self._session.flush()

        supplier_count = 0
        line_count = 0
        for supplier_key in sorted(selected, key=str):
            pairs = sorted(
                selected[supplier_key],
                key=lambda pair: line_order_key(
                    pair[0].due_date, pair[0].document_date, pair[0].id
                ),
            )
            dn_pools = self._debit_note_pools(supplier_key)
            credit_pools = self._credit_pools(supplier_key)
            plan = plan_supplier_lines(
                [
                    LinePlanInput(
                        purchase_invoice_id=invoice.id,
                        adjusted_amount=open_balance,
                        included=True,
                    )
                    for invoice, open_balance in pairs
                ],
                dn_pools,
                credit_pools,
            )
            supplier_row = PaymentRunSupplier(
                run_id=run.id,
                supplier_id=supplier_key,
                total_invoice_amount=plan.total_invoice_amount,
                total_debit_note_amount=plan.total_debit_note_amount,
                total_credit_amount=plan.total_credit_amount,
                total_cash_amount=plan.total_cash_amount,
                created_by=login,
                updated_by=login,
            )
            self._session.add(supplier_row)
            self._session.flush()
            supplier_count += 1
            plan_by_invoice = {item.purchase_invoice_id: item for item in plan.lines}
            for invoice, open_balance in pairs:
                item = plan_by_invoice[invoice.id]
                self._session.add(
                    PaymentRunLine(
                        supplier_row_id=supplier_row.id,
                        purchase_invoice_id=invoice.id,
                        invoice_number=invoice.document_number,
                        due_date=invoice.due_date,
                        document_date=invoice.document_date,
                        open_balance_at_proposal=open_balance,
                        adjusted_amount=open_balance,
                        included=True,
                        dn_amount=item.dn_amount,
                        credit_amount=item.credit_amount,
                        cash_amount=item.cash_amount,
                        created_by=login,
                        updated_by=login,
                    )
                )
                line_count += 1
            self._session.flush()
            drafts.extend(self._unapplied_drafts(supplier_id=supplier_key, plan=plan))
            if plan.total_cash_amount == 0 and pairs:
                drafts.append(
                    _ExceptionDraft(
                        exception_type="ZERO_NET_SUPPLIER",
                        supplier_id=supplier_key,
                        purchase_invoice_id=None,
                        debit_note_id=None,
                        party_credit_id=None,
                        amount=plan.total_invoice_amount,
                        message=(
                            "Debit notes and credit fully offset this supplier's "
                            "selected invoices; no payment is proposed."
                        ),
                    )
                )

        for draft in drafts:
            self._session.add(
                PaymentRunException(
                    run_id=run.id,
                    exception_type=draft.exception_type,
                    supplier_id=draft.supplier_id,
                    purchase_invoice_id=draft.purchase_invoice_id,
                    debit_note_id=draft.debit_note_id,
                    party_credit_id=draft.party_credit_id,
                    amount=draft.amount,
                    message=draft.message,
                    created_by=login,
                    updated_by=login,
                )
            )
        self._session.flush()
        self._recompute_run_totals(run, login=login, bump=False)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="payment_run.proposed",
            entity_type="payment_run",
            entity_id=str(run.id),
            after={
                "document_number": number,
                "bank_account_id": str(bank_account_id),
                "supplier_filter_id": str(supplier_id) if supplier_id else None,
                "run_date": run_date.isoformat(),
                "status": run.status,
                "total_invoice_amount": str(run.total_invoice_amount),
                "total_debit_note_amount": str(run.total_debit_note_amount),
                "total_credit_amount": str(run.total_credit_amount),
                "total_cash_amount": str(run.total_cash_amount),
                "payment_count": run.payment_count,
                "suppliers": supplier_count,
                "lines": line_count,
                "exceptions": len(drafts),
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PaymentRunProposed",
            aggregate_type="payment_run",
            aggregate_id=str(run.id),
            payload={
                "document_number": number,
                "run_date": run_date.isoformat(),
                "total_cash_amount": str(run.total_cash_amount),
                "payment_count": run.payment_count,
            },
            deduplication_key=f"payment-run:{run.id}",
        )
        self._session.flush()
        return self.get(run.id)

    # -- adjust (R2R-67) ----------------------------------------------------------

    def adjust_line(
        self,
        actor: str | ActorContext,
        line_id: uuid.UUID,
        *,
        included: bool | None = None,
        adjusted_amount: Decimal | None = None,
        reason: str,
        request_id: str | None = None,
    ) -> PaymentRun:
        """Exclude/include or reduce one proposed line, with a reason."""

        login, _user_id = _actor_parts(self._session, actor)
        clean_reason = _require_reason(reason)
        line = self._session.get(PaymentRunLine, line_id)
        if line is None:
            raise NotFoundError("Payment run line not found.")
        supplier_row_peek = self._session.get(PaymentRunSupplier, line.supplier_row_id)
        assert supplier_row_peek is not None
        run = self._lock_run(supplier_row_peek.run_id, login=login)
        self._require_proposed(run)
        # Re-read the line under the run lock's protection (same session row).
        new_adjusted = line.adjusted_amount
        if adjusted_amount is not None:
            new_adjusted = _money(adjusted_amount, field="adjusted_amount")
            if new_adjusted <= 0 or new_adjusted > line.open_balance_at_proposal:
                raise UnprocessableError(
                    f"adjusted_amount must be above zero and at most the open balance "
                    f"at proposal ({line.open_balance_at_proposal}).",
                    details={
                        "field": "adjusted_amount",
                        "reason": "adjusted_amount_out_of_bounds",
                        "open_balance_at_proposal": str(line.open_balance_at_proposal),
                    },
                )
        elif new_adjusted <= 0:
            new_adjusted = line.open_balance_at_proposal
        before = {
            "included": line.included,
            "adjusted_amount": str(line.adjusted_amount),
            "dn_amount": str(line.dn_amount),
            "credit_amount": str(line.credit_amount),
            "cash_amount": str(line.cash_amount),
        }
        desired_included = line.included if included is None else included
        supplier_row = self._supplier_row_for_line(line)
        lines = self._supplier_lines(supplier_row.id)
        # Park the line flush-safe (excluded, splits zeroed) until the
        # replan rewrites every split; see _replan_supplier.
        line.included = False
        line.dn_amount = ZERO
        line.credit_amount = ZERO
        line.cash_amount = ZERO
        line.adjusted_amount = new_adjusted
        line.exclusion_reason = None if desired_included else clean_reason
        line.updated_by = login
        self._replan_supplier(
            run,
            supplier_row,
            login=login,
            lines=lines,
            included_overrides={line.id: desired_included},
        )
        self._session.flush()
        run.version += 1
        run.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="payment_run.line_adjusted",
            entity_type="payment_run_line",
            entity_id=str(line.id),
            before=before,
            after={
                "included": line.included,
                "adjusted_amount": str(line.adjusted_amount),
                "dn_amount": str(line.dn_amount),
                "credit_amount": str(line.credit_amount),
                "cash_amount": str(line.cash_amount),
                "exclusion_reason": line.exclusion_reason,
                "purchase_invoice_id": str(line.purchase_invoice_id),
                "run_id": str(run.id),
                "total_cash_amount": str(run.total_cash_amount),
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._session.flush()
        return self.get(run.id)

    def adjust_supplier(
        self,
        actor: str | ActorContext,
        run_id: uuid.UUID,
        supplier_id: uuid.UUID,
        *,
        included: bool,
        reason: str,
        request_id: str | None = None,
    ) -> PaymentRun:
        """Include or exclude every line of one supplier in a run, with a reason."""

        login, _user_id = _actor_parts(self._session, actor)
        clean_reason = _require_reason(reason)
        run = self._lock_run(run_id, login=login)
        self._require_proposed(run)
        supplier_row = self._session.execute(
            select(PaymentRunSupplier).where(
                PaymentRunSupplier.run_id == run.id,
                PaymentRunSupplier.supplier_id == supplier_id,
            )
        ).scalar_one_or_none()
        if supplier_row is None:
            raise NotFoundError("Payment run supplier not found.")
        lines = self._supplier_lines(supplier_row.id)
        before = {
            "included_lines": sum(1 for line in lines if line.included),
            "lines": len(lines),
        }
        for line in lines:
            # Park every line flush-safe until the replan rewrites splits.
            line.included = False
            line.dn_amount = ZERO
            line.credit_amount = ZERO
            line.cash_amount = ZERO
            line.exclusion_reason = None if included else clean_reason
            line.updated_by = login
        self._replan_supplier(
            run,
            supplier_row,
            login=login,
            lines=lines,
            included_overrides={line.id: included for line in lines},
        )
        self._session.flush()
        run.version += 1
        run.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="payment_run.supplier_adjusted",
            entity_type="payment_run_supplier",
            entity_id=str(supplier_row.id),
            before=before,
            after={
                "included": included,
                "included_lines": sum(1 for line in lines if line.included),
                "supplier_id": str(supplier_id),
                "run_id": str(run.id),
                "total_cash_amount": str(run.total_cash_amount),
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._session.flush()
        return self.get(run.id)

    # -- cancel -------------------------------------------------------------------

    def cancel(
        self,
        actor: str | ActorContext,
        run_id: uuid.UUID,
        *,
        reason: str,
        request_id: str | None = None,
    ) -> PaymentRun:
        """Cancel a still-proposed run (R2R-66); confirmed runs never cancel."""

        login, _user_id = _actor_parts(self._session, actor)
        clean_reason = _require_reason(reason)
        run = self._lock_run(run_id, login=login)
        self._require_proposed(run)
        run.status = "CANCELLED"
        run.cancelled_by = login
        run.cancelled_at = datetime.now(UTC)
        run.cancelled_reason = clean_reason
        run.version += 1
        run.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="payment_run.cancelled",
            entity_type="payment_run",
            entity_id=str(run.id),
            before={"status": "PROPOSED"},
            after={
                "document_number": run.document_number,
                "status": "CANCELLED",
                "cancelled_reason": clean_reason,
                "total_cash_amount": str(run.total_cash_amount),
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PaymentRunCancelled",
            aggregate_type="payment_run",
            aggregate_id=str(run.id),
            payload={"document_number": run.document_number},
            deduplication_key=f"payment-run-cancellation:{run.id}",
        )
        self._session.flush()
        return self.get(run.id)

    # -- confirm (R2R-68/69/70) -----------------------------------------------------

    def confirm(
        self,
        actor: str | ActorContext,
        run_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> PaymentRun:
        """Post the run's payments, BACS file and remittances atomically.

        Lock order: the run row first (serialising concurrent confirms),
        then purchase invoices, party credits and debit notes, each in id
        order — the same order ``PaymentService.post`` takes internally, so
        its re-locks are harmless. A CONFIRMED run returns its existing
        detail unchanged (idempotent under any key); a CANCELLED run is a
        409. Any drift between the stored proposal and a re-plan against
        live remainders aborts with 422 before anything is posted.
        """

        login, _user_id = _actor_parts(self._session, actor)
        run = self._lock_run(run_id, login=login)
        if run.status == "CONFIRMED":
            return self.get(run.id)
        if run.status == "CANCELLED":
            raise ConflictError(
                "A cancelled payment run cannot be confirmed.",
                details={"field": "status", "reason": "run_cancelled"},
            )

        supplier_rows = builtins.list(
            self._session.execute(
                select(PaymentRunSupplier)
                .where(PaymentRunSupplier.run_id == run.id)
                .order_by(PaymentRunSupplier.supplier_id)
            )
            .scalars()
            .all()
        )
        lines_by_row: dict[uuid.UUID, builtins.list[PaymentRunLine]] = {
            row.id: self._supplier_lines(row.id) for row in supplier_rows
        }
        all_lines = [line for row in supplier_rows for line in lines_by_row[row.id]]
        included_supplier_ids = {
            row.supplier_id
            for row in supplier_rows
            if any(line.included for line in lines_by_row[row.id])
        }
        suppliers = self._suppliers_by_id({row.supplier_id for row in supplier_rows})

        # Lock source rows in payments order: invoices -> credits -> DNs.
        invoice_ids = sorted({line.purchase_invoice_id for line in all_lines}, key=str)
        invoices: dict[uuid.UUID, PurchaseInvoice] = {}
        if invoice_ids:
            invoice_rows = builtins.list(
                self._session.execute(
                    select(PurchaseInvoice)
                    .where(PurchaseInvoice.id.in_(invoice_ids))
                    .order_by(PurchaseInvoice.id)
                    .with_for_update()
                )
                .scalars()
                .all()
            )
            invoices = {row.id: row for row in invoice_rows}
        if included_supplier_ids:
            ordered_suppliers = sorted(included_supplier_ids, key=str)
            self._session.execute(
                select(PartyCredit)
                .where(
                    PartyCredit.supplier_id.in_(ordered_suppliers),
                    PartyCredit.party_type == "SUPPLIER",
                    PartyCredit.status == "OPEN",
                )
                .order_by(PartyCredit.id)
                .with_for_update()
            ).scalars().all()
            self._session.execute(
                select(DebitNote)
                .where(
                    DebitNote.supplier_id.in_(ordered_suppliers),
                    DebitNote.status == "POSTED",
                )
                .order_by(DebitNote.id)
                .with_for_update()
            ).scalars().all()

        # Live open balances under the locks, for the stale comparison.
        live_open: dict[uuid.UUID, Decimal] = {}
        if invoice_ids:
            allocated_rows = self._session.execute(
                select(
                    PaymentAllocation.purchase_invoice_id,
                    func.coalesce(func.sum(PaymentAllocation.amount), ZERO),
                )
                .where(
                    PaymentAllocation.purchase_invoice_id.in_(invoice_ids),
                    PaymentAllocation.status == "ACTIVE",
                )
                .group_by(PaymentAllocation.purchase_invoice_id)
            ).all()
            allocated = {
                invoice_id: Decimal(str(amount))
                for invoice_id, amount in allocated_rows
                if invoice_id is not None
            }
            live_open = {
                invoice_id: round_line_money(
                    invoices[invoice_id].grand_total - allocated.get(invoice_id, ZERO)
                )
                for invoice_id in invoice_ids
                if invoice_id in invoices
            }

        # Re-plan every supplier against live remainders and compare.
        plans: dict[uuid.UUID, SupplierPlan] = {}
        changed: builtins.list[dict[str, Any]] = []
        for row in supplier_rows:
            lines = lines_by_row[row.id]
            plan = plan_supplier_lines(
                [
                    LinePlanInput(
                        purchase_invoice_id=line.purchase_invoice_id,
                        adjusted_amount=line.adjusted_amount,
                        included=line.included,
                    )
                    for line in lines
                ],
                self._debit_note_pools(row.supplier_id),
                self._credit_pools(row.supplier_id),
            )
            plans[row.id] = plan
            supplier = suppliers.get(row.supplier_id)
            supplier_inactive = supplier is None or not supplier.is_active
            supplier_changed = False
            for line, planned in zip(lines, plan.lines, strict=True):
                if not line.included:
                    continue
                invoice = invoices.get(line.purchase_invoice_id)
                reason: str | None = None
                if invoice is None:
                    reason = "invoice_missing"
                elif invoice.status == "VOID":
                    reason = "invoice_void"
                elif supplier_inactive:
                    reason = "supplier_inactive"
                elif live_open.get(line.purchase_invoice_id) != line.open_balance_at_proposal:
                    reason = "open_balance_changed"
                elif (
                    planned.dn_amount != line.dn_amount
                    or planned.credit_amount != line.credit_amount
                    or planned.cash_amount != line.cash_amount
                ):
                    reason = "plan_split_changed"
                if reason is not None:
                    supplier_changed = True
                    changed.append(
                        {
                            "line_id": str(line.id),
                            "purchase_invoice_id": str(line.purchase_invoice_id),
                            "invoice_number": line.invoice_number,
                            "supplier_id": str(row.supplier_id),
                            "reason": reason,
                        }
                    )
            if (
                any(line.included for line in lines)
                and not supplier_changed
                and (
                    plan.total_invoice_amount != row.total_invoice_amount
                    or plan.total_debit_note_amount != row.total_debit_note_amount
                    or plan.total_credit_amount != row.total_credit_amount
                    or plan.total_cash_amount != row.total_cash_amount
                )
            ):
                changed.append(
                    {
                        "line_id": None,
                        "purchase_invoice_id": None,
                        "invoice_number": None,
                        "supplier_id": str(row.supplier_id),
                        "reason": "supplier_totals_changed",
                    }
                )
        if changed:
            raise UnprocessableError(
                "The payment run proposal has changed since it was proposed; "
                "review the changed lines before confirming.",
                details={
                    "field": "lines",
                    "reason": "run_stale",
                    "changed_lines": changed,
                },
            )

        payee_rows = [row for row in supplier_rows if plans[row.id].total_cash_amount > 0]
        if not payee_rows:
            raise UnprocessableError(
                "This payment run has no payments to make.",
                details={"field": "status", "reason": "no_payments"},
            )

        # -- pre-checks (nothing posted yet) ------------------------------------
        settings_row = self._session.get(CompanyAccountingSetting, 1)
        sun = (settings_row.payment_run_sun or "").strip() if settings_row else ""
        if re.fullmatch(r"\d{6}", sun) is None:
            raise UnprocessableError(
                "A valid six-digit Service User Number (SUN) must be set in "
                "company accounting settings before a run can be confirmed.",
                details={
                    "field": "payment_run_sun",
                    "reason": "invalid_sun",
                    "payment_run_sun": sun or None,
                },
            )
        if self._storage is None:
            raise UnprocessableError(
                "File storage is unavailable for this request.",
                details={"field": "file_storage", "reason": "storage_unavailable"},
            )
        bank_account = self._session.get(BankAccount, run.bank_account_id)
        assert bank_account is not None  # FK from propose
        if not bank_account.is_active:
            raise UnprocessableError(
                f"Bank account {bank_account.name!r} is inactive and cannot run payments.",
                details={
                    "field": "bank_account_id",
                    "reason": "inactive_bank_account",
                    "bank_account_id": str(bank_account.id),
                },
            )
        plain = BankAccountService(self._session, self._cipher).plain_numbers(bank_account)
        orig_sort = normalise_sort_code(plain["sort_code"])
        if orig_sort is None:
            raise UnprocessableError(
                "The run bank account is missing a usable sort code.",
                details={
                    "field": "bank_account_id",
                    "reason": "invalid_originating_sort_code",
                    "bank_account_id": str(bank_account.id),
                },
            )
        orig_account = normalise_account_number(plain["account_number"])
        if orig_account is None:
            raise UnprocessableError(
                "The run bank account is missing a usable account number.",
                details={
                    "field": "bank_account_id",
                    "reason": "invalid_originating_account_number",
                    "bank_account_id": str(bank_account.id),
                },
            )
        method = self._session.execute(
            select(PaymentMethod).where(PaymentMethod.code == "BACS")
        ).scalar_one_or_none()
        if method is None or not method.is_active:
            raise UnprocessableError(
                "The BACS payment method is unavailable; run payments cannot be posted.",
                details={"field": "payment_method_id", "reason": "bacs_method_unavailable"},
            )

        def _supplier_sort_key(row: PaymentRunSupplier) -> tuple[str, str]:
            supplier = suppliers.get(row.supplier_id)
            return (supplier.code if supplier is not None else "", str(row.supplier_id))

        payee_rows_sorted = sorted(payee_rows, key=_supplier_sort_key)
        bank_rows = self._bank_details_by_supplier({row.supplier_id for row in payee_rows})
        payee_details: dict[uuid.UUID, _PayeeDetails] = {}
        problems: builtins.list[dict[str, Any]] = []
        total_pence = 0
        for row in payee_rows_sorted:
            supplier = suppliers.get(row.supplier_id)
            supplier_problems: builtins.list[str] = []
            decrypted: dict[str, str | None] = {
                "account_name": None,
                "account_number": None,
                "sort_code": None,
            }
            if self._cipher is None:
                if bank_rows.get(row.supplier_id) is not None:
                    supplier_problems.append("field_encryption_unavailable")
            else:
                decrypted = SupplierBankDetailsService(self._session, self._cipher).decrypt_row(
                    bank_rows.get(row.supplier_id)
                )
            account_name = (decrypted["account_name"] or "").strip()
            if not account_name:
                supplier_problems.append("missing_account_name")
            elif not sanitise_bacs_text(account_name):
                supplier_problems.append("account_name_not_ascii")
            if not (decrypted["account_number"] or "").strip():
                supplier_problems.append("missing_account_number")
            if not (decrypted["sort_code"] or "").strip():
                supplier_problems.append("missing_sort_code")
            dest_sort = normalise_sort_code(decrypted["sort_code"])
            if (decrypted["sort_code"] or "").strip() and dest_sort is None:
                supplier_problems.append("invalid_sort_code")
            dest_account = normalise_account_number(decrypted["account_number"])
            if (decrypted["account_number"] or "").strip() and dest_account is None:
                supplier_problems.append("invalid_account_number")
            try:
                total_pence += amount_to_pence(plans[row.id].total_cash_amount)
            except ValueError:
                supplier_problems.append("amount_exceeds_bacs_limit")
            if supplier_problems:
                problems.append(
                    {
                        "supplier_id": str(row.supplier_id),
                        "supplier_code": supplier.code if supplier is not None else None,
                        "problems": supplier_problems,
                    }
                )
            elif dest_sort is not None and dest_account is not None:
                payee_details[row.supplier_id] = _PayeeDetails(
                    account_name=account_name,
                    sort_code=dest_sort,
                    account_number=dest_account,
                )
        if total_pence > MAX_BACS_PENCE and all(
            "amount_exceeds_bacs_limit" not in item["problems"] for item in problems
        ):
            problems.append(
                {
                    "supplier_id": None,
                    "supplier_code": None,
                    "problems": ["total_exceeds_bacs_limit"],
                }
            )
        if problems:
            raise UnprocessableError(
                "One or more payees cannot be paid by BACS; fix their bank "
                "details or the amounts and confirm again.",
                details={
                    "field": "suppliers",
                    "reason": "invalid_bank_details",
                    "suppliers": problems,
                },
            )

        for row in payee_rows_sorted:
            details = payee_details[row.supplier_id]
            self._audit.record(
                actor=login,
                action="payment_run.bank_details_used",
                entity_type="supplier",
                entity_id=str(row.supplier_id),
                after={
                    "run_id": str(run.id),
                    "account_name": details.account_name,
                    "sort_code": mask_account_number(details.sort_code),
                    "account_number": mask_account_number(details.account_number),
                },
                privileged=True,
                request_id=request_id,
            )

        profile = self._session.get(CompanyDocumentProfile, 1)
        originator_name = (
            sanitise_bacs_text(profile.company_name if profile is not None else "")
            or sanitise_bacs_text(bank_account.name)
            or "ORIGINATOR"
        )
        confirmed_today = int(
            self._session.execute(
                select(func.count())
                .select_from(PaymentRun)
                .where(PaymentRun.run_date == run.run_date, PaymentRun.status == "CONFIRMED")
            ).scalar_one()
        )
        serial = f"{run.run_date.timetuple().tm_yday:03d}{(confirmed_today + 1) % 1000:03d}"

        # -- posting through the feature-12 write path ---------------------------
        payment_service = PaymentService(self._session)
        payments: dict[uuid.UUID, Payment] = {}
        stored_shas: builtins.list[str] = []
        try:
            for row in sorted(supplier_rows, key=_supplier_sort_key):
                plan = plans[row.id]
                lines = lines_by_row[row.id]
                if plan.total_cash_amount > 0:
                    inputs: builtins.list[AllocationInput] = []
                    for line, planned in zip(lines, plan.lines, strict=True):
                        if not line.included:
                            continue
                        for note_id, part_amount in planned.debit_note_parts:
                            inputs.append(
                                AllocationInput(
                                    purchase_invoice_id=line.purchase_invoice_id,
                                    amount=part_amount,
                                    debit_note_id=note_id,
                                )
                            )
                        for credit_id, part_amount in planned.credit_parts:
                            inputs.append(
                                AllocationInput(
                                    purchase_invoice_id=line.purchase_invoice_id,
                                    amount=part_amount,
                                    party_credit_id=credit_id,
                                )
                            )
                        if planned.cash_amount > 0:
                            inputs.append(
                                AllocationInput(
                                    purchase_invoice_id=line.purchase_invoice_id,
                                    amount=planned.cash_amount,
                                )
                            )
                    payment = payment_service.post(
                        actor,
                        supplier_id=row.supplier_id,
                        bank_account_id=run.bank_account_id,
                        payment_method_id=method.id,
                        amount=plan.total_cash_amount,
                        allocations=inputs,
                        document_date=run.run_date,
                        reference=run.document_number,
                        source_type="PAYMENT_RUN",
                        source_document_type="PAYMENT_RUN",
                        source_document_id=str(run.id),
                        request_id=request_id,
                    )
                    payments[row.id] = payment
                    row.resulting_payment_id = payment.id
                    self._link_payment_allocations(login, lines, plan, payment)
                elif any(line.included for line in lines):
                    for line, planned in zip(lines, plan.lines, strict=True):
                        if not line.included:
                            continue
                        for note_id, part_amount in planned.debit_note_parts:
                            result = payment_service.apply_debit_note(
                                actor,
                                debit_note_id=note_id,
                                amount=part_amount,
                                reason=f"Payment run {run.document_number}",
                                request_id=request_id,
                            )
                            self._session.add(
                                PaymentRunLineAllocation(
                                    run_line_id=line.id,
                                    allocation_id=result.allocation.id,
                                    source_type="DEBIT_NOTE",
                                    created_by=login,
                                    updated_by=login,
                                )
                            )
                        for credit_id, part_amount in planned.credit_parts:
                            credit_result = payment_service.apply_credit(
                                actor,
                                credit_id,
                                purchase_invoice_id=line.purchase_invoice_id,
                                amount=part_amount,
                                request_id=request_id,
                            )
                            self._session.add(
                                PaymentRunLineAllocation(
                                    run_line_id=line.id,
                                    allocation_id=credit_result.allocation.id,
                                    source_type="PARTY_CREDIT",
                                    created_by=login,
                                    updated_by=login,
                                )
                            )
                    self._session.flush()

            # -- BACS file from the posted payment rows --------------------------
            writer = BacsStandard18Writer()
            payees: builtins.list[BacsPayee] = []
            for row in payee_rows_sorted:
                details = payee_details[row.supplier_id]
                payees.append(
                    BacsPayee(
                        supplier_id=str(row.supplier_id),
                        sort_code=details.sort_code,
                        account_number=details.account_number,
                        account_name=details.account_name,
                        amount=payments[row.id].amount,
                    )
                )
            file_bytes = writer.build(
                sun=sun,
                originating_sort_code=orig_sort,
                originating_account_number=orig_account,
                originator_name=originator_name,
                processing_date=run.run_date,
                reference=run.document_number,
                payees=payees,
                serial=serial,
            )
            posted_total_pence = sum(
                amount_to_pence(payments[row.id].amount) for row in payee_rows_sorted
            )
            writer.verify(
                file_bytes,
                expected_total_pence=posted_total_pence,
                expected_payment_count=len(payments),
            )
            assert self._storage is not None
            stored = self._storage.store_stream(
                io.BytesIO(file_bytes), max_bytes=max(1, len(file_bytes))
            )
            stored_shas.append(stored.sha256)
            run.file_name = f"{run.document_number}.txt"
            run.file_sha256 = stored.sha256
            run.file_byte_size = stored.byte_size

            # -- remittance advice per supplier with included lines --------------
            for row in sorted(supplier_rows, key=_supplier_sort_key):
                lines = lines_by_row[row.id]
                included_lines = [line for line in lines if line.included]
                if not included_lines:
                    continue
                plan = plans[row.id]
                supplier = suppliers.get(row.supplier_id)
                plan_by_invoice = {item.purchase_invoice_id: item for item in plan.lines}
                remittance_lines = [
                    RemittanceLine(
                        invoice_number=line.invoice_number,
                        document_date=line.document_date,
                        due_date=line.due_date,
                        adjusted_amount=line.adjusted_amount,
                        dn_amount=plan_by_invoice[line.purchase_invoice_id].dn_amount,
                        credit_amount=plan_by_invoice[line.purchase_invoice_id].credit_amount,
                        cash_amount=plan_by_invoice[line.purchase_invoice_id].cash_amount,
                    )
                    for line in included_lines
                ]
                posted_payment = payments.get(row.id)
                pdf_bytes = render_remittance_pdf(
                    company_name=profile.company_name if profile is not None else "",
                    company_address=_address_lines(
                        profile.address_line1 if profile is not None else None,
                        profile.address_line2 if profile is not None else None,
                        profile.city if profile is not None else None,
                        profile.county if profile is not None else None,
                        profile.postcode if profile is not None else None,
                        profile.country_code if profile is not None else None,
                    ),
                    run_number=run.document_number,
                    run_date=run.run_date,
                    supplier_name=supplier.name if supplier is not None else "",
                    supplier_address=_address_lines(
                        supplier.address_line1 if supplier is not None else None,
                        supplier.address_line2 if supplier is not None else None,
                        supplier.city if supplier is not None else None,
                        supplier.county if supplier is not None else None,
                        supplier.postcode if supplier is not None else None,
                        supplier.country_code if supplier is not None else None,
                    ),
                    lines=remittance_lines,
                    cash_total=plan.total_cash_amount,
                    payment_number=posted_payment.document_number
                    if posted_payment is not None
                    else None,
                )
                stored_pdf = self._storage.store_stream(
                    io.BytesIO(pdf_bytes), max_bytes=max(1, len(pdf_bytes))
                )
                stored_shas.append(stored_pdf.sha256)
                code = supplier.code if supplier is not None else "supplier"
                row.remittance_sha256 = stored_pdf.sha256
                row.remittance_byte_size = stored_pdf.byte_size
                row.remittance_file_name = f"{run.document_number}-{code}-remittance.pdf"
                row.updated_by = login

            # -- finalise the run --------------------------------------------------
            run.status = "CONFIRMED"
            run.confirmed_at = datetime.now(UTC)
            run.confirmed_by = login
            run.total_invoice_amount = round_line_money(
                sum((plans[row.id].total_invoice_amount for row in supplier_rows), ZERO)
            )
            run.total_debit_note_amount = round_line_money(
                sum((plans[row.id].total_debit_note_amount for row in supplier_rows), ZERO)
            )
            run.total_credit_amount = round_line_money(
                sum((plans[row.id].total_credit_amount for row in supplier_rows), ZERO)
            )
            run.total_cash_amount = round_line_money(
                sum((posted.amount for posted in payments.values()), ZERO)
            )
            run.payment_count = len(payments)
            run.version += 1
            run.updated_by = login
            self._session.flush()
            self._audit.record(
                actor=login,
                action="payment_run.confirmed",
                entity_type="payment_run",
                entity_id=str(run.id),
                after={
                    "document_number": run.document_number,
                    "status": "CONFIRMED",
                    "total_cash_amount": str(run.total_cash_amount),
                    "payment_count": run.payment_count,
                    "file_name": run.file_name,
                    "file_sha256": run.file_sha256,
                },
                request_id=request_id,
            )
            self._outbox.add(
                event_type="PaymentRunConfirmed",
                aggregate_type="payment_run",
                aggregate_id=str(run.id),
                payload={
                    "document_number": run.document_number,
                    "run_date": run.run_date.isoformat(),
                    "total_cash_amount": str(run.total_cash_amount),
                    "payment_count": run.payment_count,
                },
                deduplication_key=f"payment-run:{run.id}:confirmed",
            )
            self._session.flush()
        except Exception:
            self._session.rollback()
            self._delete_blobs_if_unreferenced(stored_shas)
            raise
        return self.get(run.id)

    def _link_payment_allocations(
        self,
        login: str,
        lines: builtins.list[PaymentRunLine],
        plan: SupplierPlan,
        payment: Payment,
    ) -> None:
        """Link each planned DN/credit/cash part to its posted allocation."""

        by_key: dict[tuple[Any, ...], builtins.list[PaymentAllocation]] = {}
        for allocation in payment.allocations:
            key = (
                allocation.purchase_invoice_id,
                allocation.source_type,
                allocation.debit_note_id,
                allocation.party_credit_id,
                allocation.amount,
            )
            by_key.setdefault(key, []).append(allocation)
        for line, planned in zip(lines, plan.lines, strict=True):
            if not line.included:
                continue
            expected: builtins.list[tuple[Any, ...]] = []
            for note_id, part_amount in planned.debit_note_parts:
                expected.append(
                    (line.purchase_invoice_id, "DEBIT_NOTE", note_id, None, part_amount)
                )
            for credit_id, part_amount in planned.credit_parts:
                expected.append(
                    (line.purchase_invoice_id, "PARTY_CREDIT", None, credit_id, part_amount)
                )
            if planned.cash_amount > 0:
                expected.append((line.purchase_invoice_id, "CASH", None, None, planned.cash_amount))
            for key in expected:
                matches = by_key.get(key)
                if not matches:  # pragma: no cover - post() bounds guarantee a match
                    raise RuntimeError("Posted payment allocation missing for a planned part.")
                allocation = matches.pop(0)
                self._session.add(
                    PaymentRunLineAllocation(
                        run_line_id=line.id,
                        allocation_id=allocation.id,
                        source_type=allocation.source_type,
                        created_by=login,
                        updated_by=login,
                    )
                )
        self._session.flush()

    def _delete_blobs_if_unreferenced(self, shas: Sequence[str]) -> None:
        """Delete freshly stored blobs nothing live references (post-rollback).

        Mirrors the worker's report-export cleanup: a fresh session checks
        the run tables, report exports, attachments and document logos, and
        only an unreferenced blob is removed. Best-effort — the original
        exception matters more than a leftover orphan.
        """

        if not shas or self._storage is None:
            return
        try:
            from app.domains.documents.models import DocumentLogo
            from app.domains.platform.attachments.models import Attachment
            from app.domains.reporting.models import ReportExport

            with Session(bind=self._session.get_bind()) as fresh:
                for sha in dict.fromkeys(shas):
                    references = int(
                        fresh.execute(
                            select(func.count())
                            .select_from(PaymentRun)
                            .where(PaymentRun.file_sha256 == sha)
                        ).scalar_one()
                    )
                    references += int(
                        fresh.execute(
                            select(func.count())
                            .select_from(PaymentRunSupplier)
                            .where(PaymentRunSupplier.remittance_sha256 == sha)
                        ).scalar_one()
                    )
                    references += int(
                        fresh.execute(
                            select(func.count())
                            .select_from(Attachment)
                            .where(Attachment.sha256 == sha)
                        ).scalar_one()
                    )
                    references += int(
                        fresh.execute(
                            select(func.count())
                            .select_from(ReportExport)
                            .where(ReportExport.sha256 == sha)
                        ).scalar_one()
                    )
                    references += int(
                        fresh.execute(
                            select(func.count())
                            .select_from(DocumentLogo)
                            .where(DocumentLogo.sha256 == sha)
                        ).scalar_one()
                    )
                    if references == 0:
                        self._storage.delete_orphan(sha)
        except Exception:
            logger.exception("payment_run_blob_cleanup_failed shas=%s", list(shas))

    # -- downloads (R2R-69) ---------------------------------------------------------

    def _require_storage(self) -> AttachmentStorage:
        if self._storage is None:
            raise UnprocessableError(
                "File storage is unavailable for this request.",
                details={"field": "file_storage", "reason": "storage_unavailable"},
            )
        return self._storage

    def download_file(
        self,
        actor: str | ActorContext,
        run_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> tuple[bytes, str]:
        """Verified BACS bytes for a confirmed run; audits the download."""

        login, _user_id = _actor_parts(self._session, actor)
        run = self.get(run_id)
        if run.status != "CONFIRMED":
            raise ConflictError(
                "Only a confirmed payment run has a BACS file.",
                details={"field": "status", "reason": "run_not_confirmed"},
            )
        if not run.file_sha256 or run.file_byte_size is None or not run.file_name:
            raise ConflictError(
                "The confirmed run has no stored BACS file.",
                details={"field": "file_sha256", "reason": "file_missing"},
            )
        storage = self._require_storage()
        if not storage.verify(run.file_sha256, run.file_byte_size):
            raise ConflictError(
                "The stored BACS file is missing or corrupt.",
                details={"field": "file_sha256", "reason": "file_corrupt_or_missing"},
            )
        data = storage.read(run.file_sha256)
        try:
            BacsStandard18Writer().verify(
                data,
                expected_total_pence=amount_to_pence(run.total_cash_amount),
                expected_payment_count=run.payment_count,
            )
        except ValueError as exc:
            raise ConflictError(
                "The stored BACS file is missing or corrupt.",
                details={"field": "file_sha256", "reason": "file_corrupt_or_missing"},
            ) from exc
        self._audit.record(
            actor=login,
            action="payment_run.file_downloaded",
            entity_type="payment_run",
            entity_id=str(run.id),
            after={
                "file_name": run.file_name,
                "file_sha256": run.file_sha256,
                "file_byte_size": run.file_byte_size,
            },
            request_id=request_id,
        )
        return data, run.file_name

    def download_remittance(
        self,
        actor: str | ActorContext,
        run_id: uuid.UUID,
        supplier_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> tuple[bytes, str]:
        """Verified remittance PDF for one supplier row; audits the download."""

        login, _user_id = _actor_parts(self._session, actor)
        run = self.get(run_id)
        row = self._session.execute(
            select(PaymentRunSupplier).where(
                PaymentRunSupplier.run_id == run.id,
                PaymentRunSupplier.supplier_id == supplier_id,
            )
        ).scalar_one_or_none()
        if row is None:
            raise NotFoundError("Payment run supplier not found.")
        if (
            not row.remittance_sha256
            or row.remittance_byte_size is None
            or not row.remittance_file_name
        ):
            raise ConflictError(
                "This supplier has no remittance advice for the run.",
                details={"field": "remittance_sha256", "reason": "remittance_not_available"},
            )
        storage = self._require_storage()
        if not storage.verify(row.remittance_sha256, row.remittance_byte_size):
            raise ConflictError(
                "The stored remittance advice is missing or corrupt.",
                details={"field": "remittance_sha256", "reason": "file_corrupt_or_missing"},
            )
        data = storage.read(row.remittance_sha256)
        self._audit.record(
            actor=login,
            action="payment_run.remittance_downloaded",
            entity_type="payment_run_supplier",
            entity_id=str(row.id),
            after={
                "run_id": str(run.id),
                "supplier_id": str(supplier_id),
                "remittance_file_name": row.remittance_file_name,
                "remittance_sha256": row.remittance_sha256,
            },
            request_id=request_id,
        )
        return data, row.remittance_file_name

    # -- stand-alone reversal (zero-net allocations) --------------------------------

    def reverse_standalone(
        self,
        actor: str | ActorContext,
        run_id: uuid.UUID,
        line_id: uuid.UUID,
        allocation_id: uuid.UUID,
        *,
        reason: str,
        request_id: str | None = None,
    ) -> PaymentRun:
        """Reverse one stand-alone allocation a confirmation created (R2R-68).

        Only confirmed runs carry allocations; the allocation must be
        linked to the named line and be payment-less (zero-net suppliers).
        The reversal itself is the feature-12 write path.
        """

        login, _user_id = _actor_parts(self._session, actor)
        clean_reason = _require_reason(reason)
        run = self._lock_run(run_id, login=login)
        if run.status != "CONFIRMED":
            raise ConflictError(
                "Stand-alone allocations can only be reversed on a confirmed payment run.",
                details={"field": "status", "reason": "run_not_confirmed"},
            )
        line = self._session.get(PaymentRunLine, line_id)
        if line is None:
            raise NotFoundError("Payment run line not found.")
        supplier_row = self._session.get(PaymentRunSupplier, line.supplier_row_id)
        if supplier_row is None or supplier_row.run_id != run.id:
            raise NotFoundError("Payment run line not found.")
        link = self._session.execute(
            select(PaymentRunLineAllocation).where(
                PaymentRunLineAllocation.run_line_id == line.id,
                PaymentRunLineAllocation.allocation_id == allocation_id,
            )
        ).scalar_one_or_none()
        if link is None:
            raise NotFoundError("Payment run line allocation not found.")
        allocation = self._session.get(PaymentAllocation, allocation_id)
        if allocation is None:
            raise NotFoundError("Payment allocation not found.")
        if allocation.payment_id is not None:
            raise ConflictError(
                "Only a stand-alone allocation can be reversed here; "
                "reverse the payment it belongs to instead.",
                details={"field": "status", "reason": "allocation_not_standalone"},
            )
        PaymentService(self._session).reverse_standalone_allocation(
            actor, allocation_id, reason=clean_reason, request_id=request_id
        )
        self._audit.record(
            actor=login,
            action="payment_run.standalone_reversed",
            entity_type="payment_run_line",
            entity_id=str(line.id),
            after={
                "run_id": str(run.id),
                "allocation_id": str(allocation_id),
                "source_type": allocation.source_type,
                "purchase_invoice_id": str(line.purchase_invoice_id),
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._session.flush()
        return self.get(run.id)

    # -- internals ------------------------------------------------------------------

    def _lock_run(self, run_id: uuid.UUID, *, login: str) -> PaymentRun:
        _ = login
        run = self._session.execute(
            select(PaymentRun).where(PaymentRun.id == run_id).with_for_update()
        ).scalar_one_or_none()
        if run is None:
            raise NotFoundError("Payment run not found.")
        return run

    @staticmethod
    def _require_proposed(run: PaymentRun) -> None:
        if run.status != "PROPOSED":
            raise ConflictError(
                "Only a proposed payment run can be changed.",
                details={"field": "status", "reason": "run_not_proposed"},
            )

    def _open_balances(
        self, candidates: builtins.list[PurchaseInvoice]
    ) -> dict[uuid.UUID, Decimal]:
        """Open balance per candidate from one grouped allocation query."""
        if not candidates:
            return {}
        rows = self._session.execute(
            select(
                PaymentAllocation.purchase_invoice_id,
                func.coalesce(func.sum(PaymentAllocation.amount), ZERO),
            )
            .where(
                PaymentAllocation.purchase_invoice_id.in_([c.id for c in candidates]),
                PaymentAllocation.status == "ACTIVE",
            )
            .group_by(PaymentAllocation.purchase_invoice_id)
        ).all()
        allocated = {invoice_id: Decimal(str(amount)) for invoice_id, amount in rows if invoice_id}
        return {
            invoice.id: round_line_money(invoice.grand_total - allocated.get(invoice.id, ZERO))
            for invoice in candidates
        }

    def _suppliers_by_id(self, supplier_ids: set[uuid.UUID]) -> dict[uuid.UUID, Supplier]:
        if not supplier_ids:
            return {}
        rows = builtins.list(
            self._session.execute(
                select(Supplier).where(Supplier.id.in_(sorted(supplier_ids, key=str)))
            )
            .scalars()
            .all()
        )
        return {row.id: row for row in rows}

    def _bank_details_by_supplier(
        self, supplier_ids: set[uuid.UUID]
    ) -> dict[uuid.UUID, SupplierBankDetails]:
        if not supplier_ids:
            return {}
        rows = builtins.list(
            self._session.execute(
                select(SupplierBankDetails).where(
                    SupplierBankDetails.supplier_id.in_(sorted(supplier_ids, key=str))
                )
            )
            .scalars()
            .all()
        )
        return {row.supplier_id: row for row in rows}

    def _debit_note_pools(self, supplier_id: uuid.UUID) -> builtins.list[DebitNotePool]:
        """Posted notes for the supplier, oldest first, net of live allocations."""
        notes = builtins.list(
            self._session.execute(
                select(DebitNote)
                .where(DebitNote.supplier_id == supplier_id, DebitNote.status == "POSTED")
                .order_by(DebitNote.document_date, DebitNote.created_at, DebitNote.id)
            )
            .scalars()
            .all()
        )
        if not notes:
            return []
        rows = self._session.execute(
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
        allocated = {note_id: Decimal(str(amount)) for note_id, amount in rows if note_id}
        pools: builtins.list[DebitNotePool] = []
        for note in notes:
            remaining = round_line_money(note.grand_total - allocated.get(note.id, ZERO))
            if remaining > 0:
                pools.append(
                    DebitNotePool(
                        debit_note_id=note.id,
                        purchase_invoice_id=note.purchase_invoice_id,
                        remaining=remaining,
                    )
                )
        return pools

    def _credit_pools(self, supplier_id: uuid.UUID) -> builtins.list[CreditPool]:
        """Open supplier credits, oldest first (created_at, id)."""
        rows = builtins.list(
            self._session.execute(
                select(PartyCredit)
                .where(
                    PartyCredit.supplier_id == supplier_id,
                    PartyCredit.party_type == "SUPPLIER",
                    PartyCredit.status == "OPEN",
                )
                .order_by(PartyCredit.created_at, PartyCredit.id)
            )
            .scalars()
            .all()
        )
        return [
            CreditPool(party_credit_id=row.id, remaining=row.remaining_amount)
            for row in rows
            if row.remaining_amount > 0
        ]

    @staticmethod
    def _unapplied_drafts(
        *, supplier_id: uuid.UUID, plan: SupplierPlan
    ) -> builtins.list[_ExceptionDraft]:
        drafts: builtins.list[_ExceptionDraft] = []
        for debit_note_id, remaining in plan.leftover_debit_notes:
            drafts.append(
                _ExceptionDraft(
                    exception_type="UNAPPLIED_DEBIT_NOTE",
                    supplier_id=supplier_id,
                    purchase_invoice_id=None,
                    debit_note_id=debit_note_id,
                    party_credit_id=None,
                    amount=remaining,
                    message="Debit note balance remains unapplied after this proposal.",
                )
            )
        for party_credit_id, remaining in plan.leftover_credits:
            drafts.append(
                _ExceptionDraft(
                    exception_type="UNAPPLIED_CREDIT",
                    supplier_id=supplier_id,
                    purchase_invoice_id=None,
                    debit_note_id=None,
                    party_credit_id=party_credit_id,
                    amount=remaining,
                    message="Supplier credit remains unapplied after this proposal.",
                )
            )
        return drafts

    def _supplier_row_for_line(self, line: PaymentRunLine) -> PaymentRunSupplier:
        row = self._session.get(PaymentRunSupplier, line.supplier_row_id)
        assert row is not None
        return row

    def _supplier_lines(self, supplier_row_id: uuid.UUID) -> builtins.list[PaymentRunLine]:
        """The supplier's lines in proposal order (snapshot due/document/id)."""
        rows = builtins.list(
            self._session.execute(
                select(PaymentRunLine).where(PaymentRunLine.supplier_row_id == supplier_row_id)
            )
            .scalars()
            .all()
        )
        return sorted(
            rows,
            key=lambda line: line_order_key(
                line.due_date, line.document_date, line.purchase_invoice_id
            ),
        )

    def _replan_supplier(
        self,
        run: PaymentRun,
        supplier_row: PaymentRunSupplier,
        *,
        login: str,
        lines: builtins.list[PaymentRunLine],
        included_overrides: dict[uuid.UUID, bool] | None = None,
    ) -> None:
        """Re-plan one supplier's splits and sync its proposal exceptions.

        Callers park changed lines at ``included=False`` with zeroed splits
        (the only flush-safe interim state under ``splits_consistent``),
        pass their intended flags as ``included_overrides`` and the
        already-loaded line objects: the pools are read first (flushing
        only the parked state), the intended flags are then applied in
        memory, and every split is rewritten before the next flush.
        """
        dn_pools = self._debit_note_pools(supplier_row.supplier_id)
        credit_pools = self._credit_pools(supplier_row.supplier_id)
        if included_overrides:
            for line in lines:
                if line.id in included_overrides:
                    line.included = included_overrides[line.id]
        plan = plan_supplier_lines(
            [
                LinePlanInput(
                    purchase_invoice_id=line.purchase_invoice_id,
                    adjusted_amount=line.adjusted_amount,
                    included=line.included,
                )
                for line in lines
            ],
            dn_pools,
            credit_pools,
        )
        plan_by_invoice = {item.purchase_invoice_id: item for item in plan.lines}
        for line in lines:
            item = plan_by_invoice[line.purchase_invoice_id]
            if (
                line.dn_amount != item.dn_amount
                or line.credit_amount != item.credit_amount
                or line.cash_amount != item.cash_amount
            ):
                line.dn_amount = item.dn_amount
                line.credit_amount = item.credit_amount
                line.cash_amount = item.cash_amount
                line.version += 1
                line.updated_by = login
        # Sync this supplier's mutable exceptions: user exclusions and the
        # unapplied/zero-net outcomes of the new plan. Selection-time
        # exceptions (inactive supplier, bank details, ...) never belong to
        # a supplier with lines, so they are untouched.
        stale = builtins.list(
            self._session.execute(
                select(PaymentRunException).where(
                    PaymentRunException.run_id == run.id,
                    PaymentRunException.supplier_id == supplier_row.supplier_id,
                    PaymentRunException.exception_type.in_(
                        (
                            "USER_EXCLUDED",
                            "UNAPPLIED_DEBIT_NOTE",
                            "UNAPPLIED_CREDIT",
                            "ZERO_NET_SUPPLIER",
                        )
                    ),
                )
            )
            .scalars()
            .all()
        )
        for row in stale:
            self._session.delete(row)
        self._session.flush()
        for line in lines:
            if not line.included:
                self._session.add(
                    PaymentRunException(
                        run_id=run.id,
                        exception_type="USER_EXCLUDED",
                        supplier_id=supplier_row.supplier_id,
                        purchase_invoice_id=line.purchase_invoice_id,
                        amount=line.adjusted_amount,
                        message=line.exclusion_reason or "Excluded by the user.",
                        created_by=login,
                        updated_by=login,
                    )
                )
        for draft in self._unapplied_drafts(supplier_id=supplier_row.supplier_id, plan=plan):
            self._session.add(
                PaymentRunException(
                    run_id=run.id,
                    exception_type=draft.exception_type,
                    supplier_id=draft.supplier_id,
                    debit_note_id=draft.debit_note_id,
                    party_credit_id=draft.party_credit_id,
                    amount=draft.amount,
                    message=draft.message,
                    created_by=login,
                    updated_by=login,
                )
            )
        if plan.total_cash_amount == 0 and any(line.included for line in lines):
            self._session.add(
                PaymentRunException(
                    run_id=run.id,
                    exception_type="ZERO_NET_SUPPLIER",
                    supplier_id=supplier_row.supplier_id,
                    amount=plan.total_invoice_amount,
                    message=(
                        "Debit notes and credit fully offset this supplier's "
                        "included invoices; no payment is proposed."
                    ),
                    created_by=login,
                    updated_by=login,
                )
            )
        supplier_row.version += 1
        supplier_row.updated_by = login
        self._session.flush()
        self._recompute_run_totals(run, login=login, bump=False)

    def _recompute_run_totals(self, run: PaymentRun, *, login: str, bump: bool) -> None:
        """Derive supplier and run totals from the lines (included only).

        ``payment_count`` is the planned number of cash payments: supplier
        rows whose cash total is positive (a zero-net supplier plans none).
        """
        rows = builtins.list(
            self._session.execute(
                select(PaymentRunSupplier).where(PaymentRunSupplier.run_id == run.id)
            )
            .scalars()
            .all()
        )
        total_invoice = ZERO
        total_dn = ZERO
        total_credit = ZERO
        total_cash = ZERO
        payment_count = 0
        for row in rows:
            lines = self._supplier_lines(row.id)
            included = [line for line in lines if line.included]
            row.total_invoice_amount = round_line_money(
                sum((line.adjusted_amount for line in included), ZERO)
            )
            row.total_debit_note_amount = round_line_money(
                sum((line.dn_amount for line in included), ZERO)
            )
            row.total_credit_amount = round_line_money(
                sum((line.credit_amount for line in included), ZERO)
            )
            row.total_cash_amount = round_line_money(
                sum((line.cash_amount for line in included), ZERO)
            )
            total_invoice = round_line_money(total_invoice + row.total_invoice_amount)
            total_dn = round_line_money(total_dn + row.total_debit_note_amount)
            total_credit = round_line_money(total_credit + row.total_credit_amount)
            total_cash = round_line_money(total_cash + row.total_cash_amount)
            if row.total_cash_amount > 0:
                payment_count += 1
        run.total_invoice_amount = total_invoice
        run.total_debit_note_amount = total_dn
        run.total_credit_amount = total_credit
        run.total_cash_amount = total_cash
        run.payment_count = payment_count
        if bump:
            run.version += 1
            run.updated_by = login

    @staticmethod
    def _validate_status(status: str) -> str:
        normalised = status.strip().upper()
        if normalised not in PAYMENT_RUN_STATUSES:
            raise UnprocessableError(
                f"status must be one of {', '.join(PAYMENT_RUN_STATUSES)}.",
                details={"field": "status"},
            )
        return normalised


__all__ = [
    "CreditPool",
    "DebitNotePool",
    "LinePlan",
    "LinePlanInput",
    "PaymentRunService",
    "SupplierPlan",
    "line_order_key",
    "plan_supplier_lines",
]
