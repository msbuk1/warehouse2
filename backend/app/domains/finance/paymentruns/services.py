"""Payment run service: propose, adjust and cancel (feature 24, chunk 1).

One write path per aggregate (X-12): routes call ``PaymentRunService`` and
nothing else writes ``payment_run*`` rows. A run is a reviewed proposal —
``propose`` snapshots the due invoices, their DN/credit/cash split plan and
every exception; ``adjust_line``/``adjust_supplier`` re-plan one supplier
against *current* debit-note/credit remainders (earlier lines in proposal
order keep priority); ``cancel`` closes a still-proposed run. Confirmation
(chunk 2) posts through the feature-12 payment aggregate and is deliberately
absent here: a run never writes a payment, an allocation or an invoice
status itself.

Split planning lives in :func:`plan_supplier_lines`, shared with chunk 2:
given each line's target amount plus the supplier's debit-note pools (per
linked invoice, oldest first) and party-credit pool (oldest first), it
returns the DN -> credit -> cash split per line (with the exact note/credit
ids chunk 2 will allocate) and whatever note/credit balance remains
unapplied. The proposal persists only the per-line totals; chunk 2 re-runs
the same planner at confirm time against live remainders.

Services flush without committing so routes complete the idempotency
record in the same transaction (X-10); any failure rolls back everything.
"""

from __future__ import annotations

import builtins
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.finance.banking.models import BankAccount
from app.domains.finance.paymentruns.models import (
    PAYMENT_RUN_STATUSES,
    PaymentRun,
    PaymentRunException,
    PaymentRunLine,
    PaymentRunSupplier,
)
from app.domains.finance.payments.models import PartyCredit, PaymentAllocation
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.partners.models import Supplier, SupplierBankDetails
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.listing import parse_sort
from app.domains.platform.money import ZERO, MoneyError, round_line_money
from app.domains.platform.outbox import OutboxService
from app.domains.purchasing.invoices.models import PurchaseInvoice
from app.domains.purchasing.returns.models import DebitNote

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


class PaymentRunService:
    """Proposes, adjusts and cancels payment runs; owns the run snapshot."""

    def __init__(self, session: Session) -> None:
        self._session = session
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
