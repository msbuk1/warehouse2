"""Payment service: the only write path for payments and party credit.

One write path per aggregate (X-12): routes call ``PaymentService`` and
nothing else writes ``payment*``/``party_credit`` rows. ``post`` is one
transaction: lock the allocated invoice rows, validate the bounds
(allocations never exceed the payment amount nor the open invoice balance,
R2R-31; the payment never exceeds open AP plus existing credit unless
explicitly flagged as a prepayment, P2P-22), resolve the accounting date
through feature 06's ``resolve_accounting_date("CASH", ...)`` (R2R-53 —
cash has no day cutoff, and a bank date in a CLOSED period posts in the
current open period with the bank date preserved), resolve the AP and
bank accounts through feature 06A (R2R-30; the BANK role carries the
company-default bank GL account until feature 13 lands bank accounts),
post the journal Dr AP / Cr Bank for the full cash amount, write the
allocations, hold any unallocated remainder as ``PartyCredit`` (R2R-27),
derive the touched invoice statuses from allocations (R2R-32), and write
audit + outbox.

Allocation sourcing (DEC-17, ADR-0041): an allocation is ``CASH`` (bounded
by this payment's amount), ``PARTY_CREDIT`` (bounded by the held credit
it draws on, named per allocation line) or ``DEBIT_NOTE`` (bounded by the
posted debit note's remaining total, named per allocation line; feature
24). Credit already posted Dr AP at its origin payment, so credit- and
debit-note-sourced allocations post no journal — they settle the invoice
only now, when reconciled to it (a debit note already posted Dr AP at the
purchase return). The stand-alone ``apply_credit``/``apply_debit_note``
paths write allocations with no payment row. ``post`` stamps run-created
payments additively (``source_type``/``source_document_*`` keyword
arguments defaulting to the manual-entry stamps; ADR-0017 addendum).

``reverse`` posts the linked reversal journal, marks allocations REVERSED
(rows stay visible), restores credit consumed by this payment's
credit-sourced allocations, reverses the credit this payment created
along with every live allocation drawn on it, reopens the invoices and
writes audit + outbox (R2R-33). Invoice status is written only here (and
by feature 11's void, which refuses invoices with live allocations).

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
from app.domains.finance.dimensions.models import common_dimension_map, dimension_map_key
from app.domains.finance.dimensions.services import DimensionValidationService
from app.domains.finance.ledger.determination import (
    AccountDeterminationService,
    ResolutionContext,
)
from app.domains.finance.ledger.models import Account, JournalEntry
from app.domains.finance.ledger.service import (
    FiscalCalendarService,
    JournalPostingService,
    ResolvedAccountingDate,
)
from app.domains.finance.payments.models import (
    PARTY_TYPES,
    PAYMENT_SOURCE_TYPES,
    PAYMENT_STATUSES,
    PAYMENT_TYPES,
    PartyCredit,
    Payment,
    PaymentAllocation,
)
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.partners.models import Customer, PaymentMethod, Supplier
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import ZERO, MoneyError, round_line_money
from app.domains.platform.outbox import OutboxService
from app.domains.purchasing.invoices.models import PurchaseInvoice
from app.domains.purchasing.orders.models import PurchaseOrderLine
from app.domains.purchasing.returns.models import DebitNote
from app.domains.sales.invoices.balances import (
    open_balance as sales_open_balance,
)
from app.domains.sales.invoices.balances import (
    refresh_sales_invoice_status,
)
from app.domains.sales.invoices.models import SalesInvoice
from app.domains.sales.orders.models import SalesOrderLine

register_document_prefix("PAYMENT", "PAY")
register_document_prefix("RECEIPT", "RCT")

_TRANSACTION_TYPE = "PAYMENT"

# Bank-account resolution sources recorded in the posting audit (R2R-30).
BANK_SOURCE_EXPLICIT = "EXPLICIT"
BANK_SOURCE_PARTY_DEFAULT = "PARTY_DEFAULT"
BANK_SOURCE_DETERMINATION = "DETERMINATION"

_PAYMENT_SORT_COLUMNS: dict[str, Any] = {
    "document_number": Payment.document_number,
    "document_date": Payment.document_date,
    "accounting_date": Payment.accounting_date,
    "amount": Payment.amount,
    "created_at": Payment.created_at,
}
_PAYMENT_FILTER_FIELDS = frozenset(
    {"status", "payment_type", "party_type", "supplier_id", "customer_id", "is_prepayment"}
)
_CREDIT_SORT_COLUMNS: dict[str, Any] = {
    "created_at": PartyCredit.created_at,
    "amount": PartyCredit.amount,
}
_CREDIT_FILTER_FIELDS = frozenset({"status", "party_type", "supplier_id", "customer_id"})


def _actor_parts(session: Session, actor: str | ActorContext) -> tuple[str, uuid.UUID | None]:
    if isinstance(actor, ActorContext):
        return actor.login, actor.user_id
    login = actor.strip()
    user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
    user_id: uuid.UUID | None = user.id if user is not None else None
    return login, user_id


def _resolve_bank_gl_account(
    session: Session,
    determination: AccountDeterminationService,
    *,
    explicit_bank_account_id: uuid.UUID | None,
    party_default_bank_account_id: uuid.UUID | None,
    on_date: date,
) -> tuple[Account, uuid.UUID | None, str]:
    """Resolve the cash-at-bank GL account for a posting (R2R-30, feature 13).

    Order: explicit ``bank_account_id`` -> the party's default company
    bank account (``supplier``/``customer.default_bank_account_id``,
    server-side) -> the generic ``BANK`` determination fallback. Once a
    bank account is chosen (explicitly or by party default) it and its
    GL are re-validated — bank account active, GL active/non-header/
    ASSET/non-control via the determination wrapper — and any failure
    blocks loudly with ``UnprocessableError``: there is deliberately no
    silent determination fallback for a chosen bank account.
    """

    chosen_id = (
        explicit_bank_account_id
        if explicit_bank_account_id is not None
        else party_default_bank_account_id
    )
    if chosen_id is not None:
        source = (
            BANK_SOURCE_EXPLICIT
            if explicit_bank_account_id is not None
            else BANK_SOURCE_PARTY_DEFAULT
        )
        bank_account = session.get(BankAccount, chosen_id)
        if bank_account is None:
            raise UnprocessableError(
                "bank_account_id does not reference an existing company bank account.",
                details={
                    "field": "bank_account_id",
                    "reason": "bank_account_not_found",
                    "bank_account_id": str(chosen_id),
                },
            )
        if not bank_account.is_active:
            raise UnprocessableError(
                f"Bank account {bank_account.name!r} is inactive and cannot settle this posting.",
                details={
                    "field": "bank_account_id",
                    "reason": "inactive_bank_account",
                    "bank_account_id": str(bank_account.id),
                },
            )
        try:
            gl_account = determination.validate_account_for_role(
                bank_account.gl_account_id, role="BANK"
            )
        except UnprocessableError as exc:
            raise UnprocessableError(
                exc.message,
                details={
                    **(exc.details or {}),
                    "field": "bank_account_id",
                    "reason": "bank_gl_account_unusable",
                    "bank_account_id": str(bank_account.id),
                },
            ) from exc
        return gl_account, bank_account.id, source
    resolved = determination.resolve(
        ResolutionContext(
            transaction_type=_TRANSACTION_TYPE,
            role="BANK",
            on_date=on_date,
        )
    )
    assert resolved.account is not None
    return resolved.account, None, BANK_SOURCE_DETERMINATION


def _clean_ref(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


def _money(value: Decimal, *, field: str) -> Decimal:
    # Payment money is document money at line precision (2 dp), like the
    # invoice totals it allocates against; journal lines cap there too.
    try:
        return round_line_money(value)
    except MoneyError as exc:
        raise UnprocessableError(f"{field}: {exc}", details={"field": field}) from exc


def _dimension_weighted_shares(
    amount: Decimal,
    weights: Sequence[tuple[dict[str, str], Decimal]],
) -> builtins.list[tuple[dict[str, str], Decimal]]:
    """Split ``amount`` across dimension maps pro-rata to ``weights`` (DIM-05).

    An invoice allocation settles the whole invoice, whose lines may carry
    different dimension maps; the settled amount follows each map's share
    of the invoice gross. Rounding residue lands on the last group so the
    shares always sum exactly to ``amount``. With no usable weights the
    full amount carries no map (the posting then relies on the dimension
    default fill; a still-missing applicable dimension is not captured).
    """

    usable = [(dimensions, weight) for dimensions, weight in weights if weight > 0]
    total_weight = sum((weight for _dimensions, weight in usable), ZERO)
    if not usable or total_weight <= 0:
        return [({}, amount)]
    shares: builtins.list[tuple[dict[str, str], Decimal]] = []
    allocated = ZERO
    for index, (dimensions, weight) in enumerate(usable):
        if index == len(usable) - 1:
            share = round_line_money(amount - allocated)
        else:
            share = round_line_money(amount * weight / total_weight)
            allocated = allocated + share
        if share != 0:
            shares.append((dict(dimensions), share))
    return shares


def _merge_dimension_weight(
    weights: builtins.list[tuple[dict[str, str], Decimal]],
    dimensions: dict[str, str],
    amount: Decimal,
) -> None:
    key = dimension_map_key(dimensions)
    for index, (existing, weight) in enumerate(weights):
        if dimension_map_key(existing) == key:
            weights[index] = (existing, weight + amount)
            return
    weights.append((dict(dimensions), amount))


def purchase_invoice_dimension_shares(
    session: Session, invoice: PurchaseInvoice, amount: Decimal
) -> builtins.list[tuple[dict[str, str], Decimal]]:
    """One allocation's shares by PO-line dimension map (DIM-05).

    Invoice lines have no map column of their own: each line's map comes
    from its purchase-order line, weighted by line gross. The charge gross
    rides on the common line map when every line shares one.
    """

    weights: builtins.list[tuple[dict[str, str], Decimal]] = []
    po_cache: dict[uuid.UUID, dict[str, str]] = {}
    for line in invoice.lines:
        if line.purchase_order_line_id not in po_cache:
            po_line = session.get(PurchaseOrderLine, line.purchase_order_line_id)
            po_cache[line.purchase_order_line_id] = (
                po_line.dimension_map() if po_line is not None else {}
            )
        _merge_dimension_weight(weights, po_cache[line.purchase_order_line_id], line.gross_amount)
    charge_gross = invoice.charge_net_total + invoice.charge_vat_total
    if charge_gross > 0:
        _merge_dimension_weight(
            weights,
            common_dimension_map([dimensions for dimensions, _weight in weights]),
            charge_gross,
        )
    return _dimension_weighted_shares(amount, weights)


def sales_invoice_dimension_shares(
    session: Session, invoice: SalesInvoice, amount: Decimal
) -> builtins.list[tuple[dict[str, str], Decimal]]:
    """One allocation's shares by SO-line dimension map (DIM-05).

    Mirrors :func:`purchase_invoice_dimension_shares` through the sales
    invoice lines' sales-order lines.
    """

    weights: builtins.list[tuple[dict[str, str], Decimal]] = []
    so_cache: dict[uuid.UUID, dict[str, str]] = {}
    for line in invoice.lines:
        if line.sales_order_line_id not in so_cache:
            so_line = session.get(SalesOrderLine, line.sales_order_line_id)
            so_cache[line.sales_order_line_id] = (
                so_line.dimension_map() if so_line is not None else {}
            )
        _merge_dimension_weight(weights, so_cache[line.sales_order_line_id], line.gross_amount)
    charge_gross = invoice.charge_net_total + invoice.charge_vat_total
    if charge_gross > 0:
        _merge_dimension_weight(
            weights,
            common_dimension_map([dimensions for dimensions, _weight in weights]),
            charge_gross,
        )
    return _dimension_weighted_shares(amount, weights)


@dataclass(frozen=True)
class AllocationInput:
    """One requested allocation of a payment to a purchase invoice (X-27).

    ``party_credit_id`` sources this portion from held supplier credit
    instead of this payment's cash (DEC-17); ``debit_note_id`` sources it
    from a posted debit note against its linked invoice instead (feature
    24). The two sources are mutually exclusive; without either, the
    portion is cash from the payment amount.
    """

    purchase_invoice_id: uuid.UUID
    amount: Decimal
    party_credit_id: uuid.UUID | None = None
    debit_note_id: uuid.UUID | None = None


@dataclass(frozen=True)
class CreditApplicationResult:
    """Outcome of applying held credit to one invoice."""

    party_credit: PartyCredit
    allocation: PaymentAllocation
    purchase_invoice: PurchaseInvoice


@dataclass(frozen=True)
class DebitNoteApplicationResult:
    """Outcome of applying a debit note to its linked invoice (feature 24)."""

    debit_note: DebitNote
    allocation: PaymentAllocation
    purchase_invoice: PurchaseInvoice


@dataclass
class _PreparedAllocation:
    purchase_invoice: PurchaseInvoice
    party_credit: PartyCredit | None
    amount: Decimal
    debit_note: DebitNote | None = None


@dataclass(frozen=True)
class ReceiptAllocationInput:
    """One requested allocation of a receipt to a sales invoice (X-27)."""

    sales_invoice_id: uuid.UUID
    amount: Decimal
    party_credit_id: uuid.UUID | None = None


@dataclass(frozen=True)
class SalesCreditApplicationResult:
    """Outcome of applying held customer credit to one sales invoice."""

    party_credit: PartyCredit
    allocation: PaymentAllocation
    sales_invoice: SalesInvoice


@dataclass(frozen=True)
class SalesCreditOldestFirstApplication:
    """One invoice settled by an oldest-first customer credit apply."""

    allocation: PaymentAllocation
    sales_invoice: SalesInvoice
    amount: Decimal
    invoice_open_balance: Decimal


@dataclass(frozen=True)
class SalesCreditOldestFirstResult:
    """Outcome of applying held customer credit oldest-first across invoices."""

    party_credit: PartyCredit
    amount_requested: Decimal
    amount_applied: Decimal
    applications: tuple[SalesCreditOldestFirstApplication, ...]


@dataclass
class _PreparedSalesAllocation:
    sales_invoice: SalesInvoice
    party_credit: PartyCredit | None
    amount: Decimal


class PaymentService:
    """Posts/reverses payments, applies party credit; owns invoice status."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- reads ----------------------------------------------------------------

    def get(self, payment_id: uuid.UUID) -> Payment:
        """Load one payment with allocations, or 404."""
        payment = self._session.execute(
            select(Payment)
            .where(Payment.id == payment_id)
            .options(selectinload(Payment.allocations))
        ).scalar_one_or_none()
        if payment is None:
            raise NotFoundError("Payment not found.")
        return payment

    def get_party_credit(self, party_credit_id: uuid.UUID) -> PartyCredit:
        """Load one party-credit row, or 404."""
        credit = self._session.get(PartyCredit, party_credit_id)
        if credit is None:
            raise NotFoundError("Party credit not found.")
        return credit

    def list_payments(
        self,
        *,
        offset: int,
        limit: int,
        supplier_id: uuid.UUID | None = None,
        customer_id: uuid.UUID | None = None,
        status: str | None = None,
        payment_type: str | None = None,
        party_type: str | None = None,
        is_prepayment: bool | None = None,
        search: str | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[builtins.list[Payment], int]:
        """Page of payments (header only; detail loads allocations)."""

        filters: builtins.list[Any] = []
        if supplier_id is not None:
            filters.append(Payment.supplier_id == supplier_id)
        if customer_id is not None:
            filters.append(Payment.customer_id == customer_id)
        if status is not None:
            filters.append(Payment.status == self._validate_status(status))
        if payment_type is not None:
            filters.append(Payment.payment_type == self._validate_payment_type(payment_type))
        if party_type is not None:
            filters.append(Payment.party_type == self._validate_party_type(party_type))
        if is_prepayment is not None:
            filters.append(Payment.is_prepayment.is_(is_prepayment))
        if search and search.strip():
            filters.append(Payment.document_number.ilike(f"%{search.strip()}%"))
        if date_from is not None:
            filters.append(Payment.document_date >= date_from)
        if date_to is not None:
            filters.append(Payment.document_date <= date_to)
        for field_name, value in parse_filter_terms(filter, _PAYMENT_FILTER_FIELDS):
            if field_name == "status":
                filters.append(Payment.status == self._validate_status(value))
            elif field_name == "payment_type":
                filters.append(Payment.payment_type == self._validate_payment_type(value))
            elif field_name == "party_type":
                filters.append(Payment.party_type == self._validate_party_type(value))
            elif field_name == "supplier_id":
                filters.append(Payment.supplier_id == parse_uuid(value, field="supplier_id"))
            elif field_name == "customer_id":
                filters.append(Payment.customer_id == parse_uuid(value, field="customer_id"))
            elif field_name == "is_prepayment":
                filters.append(Payment.is_prepayment.is_(parse_bool(value, field="is_prepayment")))
        total = self._session.execute(
            select(func.count()).select_from(Payment).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _PAYMENT_SORT_COLUMNS,
            default=[Payment.document_date.desc(), Payment.id],
        )
        rows = (
            self._session.execute(
                select(Payment)
                .where(*filters)
                .order_by(*ordering, Payment.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return builtins.list(rows), int(total)

    def list_party_credits(
        self,
        *,
        offset: int,
        limit: int,
        supplier_id: uuid.UUID | None = None,
        customer_id: uuid.UUID | None = None,
        status: str | None = None,
        party_type: str | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[builtins.list[PartyCredit], int]:
        """Page of party-credit rows held on account."""

        filters: builtins.list[Any] = []
        if supplier_id is not None:
            filters.append(PartyCredit.supplier_id == supplier_id)
        if customer_id is not None:
            filters.append(PartyCredit.customer_id == customer_id)
        if status is not None:
            filters.append(PartyCredit.status == self._validate_credit_status(status))
        if party_type is not None:
            filters.append(PartyCredit.party_type == self._validate_party_type(party_type))
        for field_name, value in parse_filter_terms(filter, _CREDIT_FILTER_FIELDS):
            if field_name == "status":
                filters.append(PartyCredit.status == self._validate_credit_status(value))
            elif field_name == "party_type":
                filters.append(PartyCredit.party_type == self._validate_party_type(value))
            elif field_name == "supplier_id":
                filters.append(PartyCredit.supplier_id == parse_uuid(value, field="supplier_id"))
            elif field_name == "customer_id":
                filters.append(PartyCredit.customer_id == parse_uuid(value, field="customer_id"))
        total = self._session.execute(
            select(func.count()).select_from(PartyCredit).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _CREDIT_SORT_COLUMNS,
            default=[PartyCredit.created_at.desc(), PartyCredit.id],
        )
        rows = (
            self._session.execute(
                select(PartyCredit)
                .where(*filters)
                .order_by(*ordering, PartyCredit.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return builtins.list(rows), int(total)

    # -- derived invoice balance/status (R2R-32) -------------------------------

    def active_allocated_amount(self, purchase_invoice_id: uuid.UUID) -> Decimal:
        """Live allocated total against one invoice (both sources)."""
        total = self._session.execute(
            select(func.coalesce(func.sum(PaymentAllocation.amount), ZERO)).where(
                PaymentAllocation.purchase_invoice_id == purchase_invoice_id,
                PaymentAllocation.status == "ACTIVE",
            )
        ).scalar_one()
        return round_line_money(Decimal(str(total)))

    def open_balance(self, invoice: PurchaseInvoice) -> Decimal:
        """Grand total less live allocations (assumes the row is loaded)."""
        return round_line_money(invoice.grand_total - self.active_allocated_amount(invoice.id))

    def active_debit_note_amount(self, debit_note_id: uuid.UUID) -> Decimal:
        """Live DEBIT_NOTE-sourced allocations against one debit note."""
        total = self._session.execute(
            select(func.coalesce(func.sum(PaymentAllocation.amount), ZERO)).where(
                PaymentAllocation.debit_note_id == debit_note_id,
                PaymentAllocation.source_type == "DEBIT_NOTE",
                PaymentAllocation.status == "ACTIVE",
            )
        ).scalar_one()
        return round_line_money(Decimal(str(total)))

    def debit_note_remaining(self, note: DebitNote) -> Decimal:
        """Debit-note total less live DEBIT_NOTE allocations (feature 24)."""
        return round_line_money(note.grand_total - self.active_debit_note_amount(note.id))

    def refresh_invoice_status(self, invoice: PurchaseInvoice, *, login: str) -> None:
        """Derive and store the invoice payment status from allocations.

        PAID when the balance is zero or less, PARTIALLY_PAID when some
        allocation is live and a balance remains, else back to RECORDED.
        VOID invoices are never touched (feature 11 owns that state).
        """
        if invoice.status == "VOID":
            return
        allocated = self.active_allocated_amount(invoice.id)
        balance = round_line_money(invoice.grand_total - allocated)
        if balance <= 0:
            derived = "PAID"
        elif allocated > 0:
            derived = "PARTIALLY_PAID"
        else:
            derived = "RECORDED"
        if derived != invoice.status:
            invoice.status = derived
            invoice.version += 1
            invoice.updated_by = login
        self._session.flush()

    # -- post (P2P-21/22, R2R-27/30/31/53) ---------------------------------------

    def post(
        self,
        actor: str | ActorContext,
        *,
        supplier_id: uuid.UUID,
        bank_account_id: uuid.UUID | None = None,
        payment_method_id: uuid.UUID,
        amount: Decimal,
        allocations: builtins.list[AllocationInput] | None = None,
        document_date: date | None = None,
        reference: str | None = None,
        is_prepayment: bool = False,
        request_id: str | None = None,
        today: date | None = None,
        source_type: str = "MANUAL_ENTRY",
        source_document_type: str = "SUPPLIER",
        source_document_id: str | uuid.UUID | None = None,
    ) -> Payment:
        """Post one supplier payment atomically (Dr AP / Cr Bank).

        ``source_type``/``source_document_type``/``source_document_id`` are
        additive stamps (feature 24, ADR-0017 addendum): they default to
        the manual-entry lineage (``MANUAL_ENTRY``/``SUPPLIER``/<supplier
        id>) so existing callers are unchanged, while a payment run stamps
        ``PAYMENT_RUN`` with the run as its source document.
        """

        login, _user_id = _actor_parts(self._session, actor)
        clean_source_type = source_type.strip().upper()
        if clean_source_type not in PAYMENT_SOURCE_TYPES:
            raise UnprocessableError(
                f"source_type must be one of {', '.join(PAYMENT_SOURCE_TYPES)}.",
                details={"field": "source_type"},
            )
        clean_source_document_type = source_document_type.strip().upper()
        if not clean_source_document_type:
            raise UnprocessableError(
                "source_document_type must not be blank.",
                details={"field": "source_document_type"},
            )
        clean_source_document_id = (
            str(supplier_id) if source_document_id is None else str(source_document_id).strip()
        )
        if not clean_source_document_id:
            raise UnprocessableError(
                "source_document_id must not be blank.",
                details={"field": "source_document_id"},
            )
        resolved_today = today or date.today()
        effective_document_date = document_date or resolved_today
        clean_reference = _clean_ref(reference)
        if clean_reference is not None and len(clean_reference) > 100:
            raise UnprocessableError(
                "reference must be at most 100 characters.", details={"field": "reference"}
            )
        cash_amount = _money(amount, field="amount")
        if cash_amount <= 0:
            raise UnprocessableError(
                "amount must be greater than zero.", details={"field": "amount"}
            )
        supplier = self._session.get(Supplier, supplier_id)
        if supplier is None:
            raise UnprocessableError(
                "supplier_id does not reference an existing supplier.",
                details={"field": "supplier_id"},
            )
        method = self._session.get(PaymentMethod, payment_method_id)
        if method is None:
            raise UnprocessableError(
                "payment_method_id does not reference an existing payment method.",
                details={"field": "payment_method_id"},
            )
        if not method.is_active:
            raise UnprocessableError(
                f"Payment method {method.code!r} is inactive.",
                details={"field": "payment_method_id", "reason": "inactive_payment_method"},
            )

        prepared = self._prepare_allocations(
            allocations or [], supplier_id=supplier_id, login=login
        )
        cash_allocated = sum(
            (
                item.amount
                for item in prepared
                if item.party_credit is None and item.debit_note is None
            ),
            ZERO,
        )
        if cash_allocated > cash_amount:
            raise UnprocessableError(
                f"Allocations from this payment ({cash_allocated}) exceed the payment "
                f"amount ({cash_amount}).",
                details={
                    "field": "allocations",
                    "reason": "allocations_exceed_payment_amount",
                    "allocated_amount": str(cash_allocated),
                    "amount": str(cash_amount),
                },
            )
        self._require_within_open_ap(
            supplier_id=supplier_id, amount=cash_amount, is_prepayment=is_prepayment
        )
        resolved_date = self._resolve_cash_date(effective_document_date, resolved_today)

        determination = AccountDeterminationService(self._session)
        ap = determination.resolve(
            ResolutionContext(
                transaction_type=_TRANSACTION_TYPE,
                role="AP_CONTROL",
                supplier_id=supplier_id,
                on_date=effective_document_date,
            )
        )
        bank_gl, resolved_bank_account_id, bank_source = _resolve_bank_gl_account(
            self._session,
            determination,
            explicit_bank_account_id=bank_account_id,
            party_default_bank_account_id=supplier.default_bank_account_id,
            on_date=effective_document_date,
        )
        assert ap.account is not None

        number = DocumentNumberService(self._session).next_number(
            "PAYMENT", effective_document_date
        )
        unallocated = round_line_money(cash_amount - cash_allocated)
        payment = Payment(
            document_type="PAYMENT",
            document_number=number,
            status="POSTED",
            version=1,
            currency_code="GBP",
            payment_type="PAYMENT",
            party_type="SUPPLIER",
            source_type=clean_source_type,
            supplier_id=supplier_id,
            payment_method_id=payment_method_id,
            ap_gl_account_id=ap.account.id,
            bank_gl_account_id=bank_gl.id,
            bank_account_id=resolved_bank_account_id,
            amount=cash_amount,
            allocated_amount=cash_allocated,
            unallocated_amount=unallocated,
            is_prepayment=is_prepayment,
            reference=clean_reference,
            document_date=effective_document_date,
            accounting_date=resolved_date.accounting_date,
            is_late=resolved_date.is_late,
            source_document_type=clean_source_document_type,
            source_document_id=clean_source_document_id,
            created_by=login,
            updated_by=login,
            posted_at=datetime.now(UTC),
        )
        self._session.add(payment)
        self._session.flush()

        touched: dict[uuid.UUID, PurchaseInvoice] = {}
        for item in prepared:
            self._session.add(
                PaymentAllocation(
                    payment_id=payment.id,
                    party_credit_id=item.party_credit.id if item.party_credit else None,
                    debit_note_id=item.debit_note.id if item.debit_note else None,
                    purchase_invoice_id=item.purchase_invoice.id,
                    source_type=(
                        "DEBIT_NOTE"
                        if item.debit_note
                        else ("PARTY_CREDIT" if item.party_credit else "CASH")
                    ),
                    amount=item.amount,
                    status="ACTIVE",
                    created_by=login,
                    updated_by=login,
                )
            )
            touched[item.purchase_invoice.id] = item.purchase_invoice
            if item.party_credit is not None:
                self._draw_credit(item.party_credit, item.amount, login=login)
        self._session.flush()

        description = f"Supplier payment {number}"
        # DIM-05: AP debits carry each allocation's invoice-line dimension
        # shares (PARTY_CREDIT-sourced portions post no journal, as before);
        # the unallocated remainder carries no map. Bank credits mirror the
        # AP debits amount-for-amount; each side keeps only dimensions
        # applicable to its account type (DIM-03).
        dimension_validation = DimensionValidationService(self._session)
        ap_account_type = ap.account.account_type
        bank_account_type = bank_gl.account_type
        ap_by_key: dict[tuple[tuple[str, str], ...], Decimal] = {}
        bank_by_key: dict[tuple[tuple[str, str], ...], Decimal] = {}
        ap_dimensions_by_key: dict[tuple[tuple[str, str], ...], dict[str, str]] = {}
        bank_dimensions_by_key: dict[tuple[tuple[str, str], ...], dict[str, str]] = {}

        def add_cash(dimensions: dict[str, str], amount: Decimal) -> None:
            if amount == 0:
                return
            ap_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=ap_account_type
            )
            bank_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=bank_account_type
            )
            ap_key = dimension_map_key(ap_dimensions)
            ap_dimensions_by_key.setdefault(ap_key, ap_dimensions)
            ap_by_key[ap_key] = ap_by_key.get(ap_key, ZERO) + amount
            bank_key = dimension_map_key(bank_dimensions)
            bank_dimensions_by_key.setdefault(bank_key, bank_dimensions)
            bank_by_key[bank_key] = bank_by_key.get(bank_key, ZERO) + amount

        for item in prepared:
            if item.party_credit is None and item.debit_note is None:
                for share_dimensions, share_amount in purchase_invoice_dimension_shares(
                    self._session, item.purchase_invoice, item.amount
                ):
                    add_cash(share_dimensions, share_amount)
        if unallocated > 0:
            add_cash({}, unallocated)
        payment_journal_lines: builtins.list[dict[str, Any]] = []
        for key in sorted(ap_by_key):
            line_dimensions = ap_dimensions_by_key[key]
            payment_journal_lines.append(
                {
                    "account_id": ap.account.id,
                    "debit": ap_by_key[key],
                    "credit": ZERO,
                    "description": description,
                    "dimensions": dict(line_dimensions) if line_dimensions else None,
                }
            )
        for key in sorted(bank_by_key):
            line_dimensions = bank_dimensions_by_key[key]
            payment_journal_lines.append(
                {
                    "account_id": bank_gl.id,
                    "debit": ZERO,
                    "credit": bank_by_key[key],
                    "description": description,
                    "dimensions": dict(line_dimensions) if line_dimensions else None,
                }
            )
        journal = JournalPostingService(self._session).post(
            actor,
            payment_journal_lines,
            effective_document_date,
            description,
            accounting_date=resolved_date.accounting_date,
            source={"source_type": "PAYMENT", "source_id": str(payment.id)},
            today=resolved_date.accounting_date,
            request_id=request_id,
            allow_control=True,
            allow_system=True,
        )
        payment.journal_entry_id = journal.id

        credit: PartyCredit | None = None
        if unallocated > 0:
            credit = PartyCredit(
                party_type="SUPPLIER",
                supplier_id=supplier_id,
                status="OPEN",
                version=1,
                amount=unallocated,
                applied_amount=ZERO,
                source_payment_id=payment.id,
                reference=clean_reference,
                created_by=login,
                updated_by=login,
            )
            self._session.add(credit)
            self._session.flush()

        for invoice in touched.values():
            self.refresh_invoice_status(invoice, login=login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="payment.posted",
            entity_type="payment",
            entity_id=str(payment.id),
            after={
                "document_number": number,
                "supplier_id": str(supplier_id),
                "payment_method_id": str(payment_method_id),
                "amount": str(cash_amount),
                "allocated_amount": str(cash_allocated),
                "unallocated_amount": str(unallocated),
                "is_prepayment": is_prepayment,
                "document_date": effective_document_date.isoformat(),
                "accounting_date": resolved_date.accounting_date.isoformat(),
                "is_late": resolved_date.is_late,
                "ap_gl_account_id": str(ap.account.id),
                "bank_gl_account_id": str(bank_gl.id),
                "bank_account_id": (
                    str(resolved_bank_account_id) if resolved_bank_account_id is not None else None
                ),
                "bank_account_source": bank_source,
                "journal_entry_id": str(journal.id),
                "party_credit_id": str(credit.id) if credit is not None else None,
                "allocations": len(prepared),
                "source_type": clean_source_type,
                "source_document_type": clean_source_document_type,
                "source_document_id": clean_source_document_id,
            },
            source_document_type=clean_source_document_type,
            source_document_id=clean_source_document_id,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SupplierPaymentPosted",
            aggregate_type="payment",
            aggregate_id=str(payment.id),
            payload={
                "document_number": number,
                "supplier_id": str(supplier_id),
                "amount": str(cash_amount),
                "allocated_amount": str(cash_allocated),
                "unallocated_amount": str(unallocated),
                "party_credit_id": str(credit.id) if credit is not None else None,
                "is_late": resolved_date.is_late,
            },
            deduplication_key=f"payment:{payment.id}",
        )
        self._session.flush()
        return self.get(payment.id)

    # -- post receipt (feature 17, R2R-27/30/31/32/53) ---------------------------

    def post_receipt(
        self,
        actor: str | ActorContext,
        *,
        customer_id: uuid.UUID,
        bank_account_id: uuid.UUID | None = None,
        payment_method_id: uuid.UUID,
        amount: Decimal,
        allocations: builtins.list[ReceiptAllocationInput] | None = None,
        document_date: date | None = None,
        reference: str | None = None,
        is_prepayment: bool = False,
        request_id: str | None = None,
        today: date | None = None,
    ) -> Payment:
        """Post one customer receipt atomically (Dr Bank / Cr AR).

        The AR side of the shared aggregate (feature 12 design): cash
        allocations credit each invoice's snapshotted AR control account
        (journal lines group per control account, so a receipt spanning
        invoices on different controls still balances per account); the
        unallocated remainder credits the customer's resolved control and
        is held as ``PartyCredit`` (explicit prepayment semantics mirrored
        from the AP side). Credit-sourced portions post no journal — the
        credit already credited AR at its origin.
        """

        login, _user_id = _actor_parts(self._session, actor)
        resolved_today = today or date.today()
        effective_document_date = document_date or resolved_today
        clean_reference = _clean_ref(reference)
        if clean_reference is not None and len(clean_reference) > 100:
            raise UnprocessableError(
                "reference must be at most 100 characters.", details={"field": "reference"}
            )
        cash_amount = _money(amount, field="amount")
        if cash_amount <= 0:
            raise UnprocessableError(
                "amount must be greater than zero.", details={"field": "amount"}
            )
        customer = self._session.get(Customer, customer_id)
        if customer is None:
            raise UnprocessableError(
                "customer_id does not reference an existing customer.",
                details={"field": "customer_id"},
            )
        method = self._session.get(PaymentMethod, payment_method_id)
        if method is None:
            raise UnprocessableError(
                "payment_method_id does not reference an existing payment method.",
                details={"field": "payment_method_id"},
            )
        if not method.is_active:
            raise UnprocessableError(
                f"Payment method {method.code!r} is inactive.",
                details={"field": "payment_method_id", "reason": "inactive_payment_method"},
            )

        prepared = self._prepare_sales_allocations(allocations or [], customer_id=customer_id)
        cash_allocated = sum((item.amount for item in prepared if item.party_credit is None), ZERO)
        if cash_allocated > cash_amount:
            raise UnprocessableError(
                f"Allocations from this receipt ({cash_allocated}) exceed the receipt "
                f"amount ({cash_amount}).",
                details={
                    "field": "allocations",
                    "reason": "allocations_exceed_payment_amount",
                    "allocated_amount": str(cash_allocated),
                    "amount": str(cash_amount),
                },
            )
        self._require_within_open_ar(
            customer_id=customer_id, amount=cash_amount, is_prepayment=is_prepayment
        )
        resolved_date = self._resolve_cash_date(effective_document_date, resolved_today)

        determination = AccountDeterminationService(self._session)
        ar = determination.resolve(
            ResolutionContext(
                transaction_type=_TRANSACTION_TYPE,
                role="AR_CONTROL",
                customer_id=customer_id,
                customer_group_id=customer.customer_group_id,
                country=customer.country_code,
                on_date=effective_document_date,
            )
        )
        bank_gl, resolved_bank_account_id, bank_source = _resolve_bank_gl_account(
            self._session,
            determination,
            explicit_bank_account_id=bank_account_id,
            party_default_bank_account_id=customer.default_bank_account_id,
            on_date=effective_document_date,
        )
        assert ar.account is not None

        number = DocumentNumberService(self._session).next_number(
            "RECEIPT", effective_document_date
        )
        unallocated = round_line_money(cash_amount - cash_allocated)
        payment = Payment(
            document_type="RECEIPT",
            document_number=number,
            status="POSTED",
            version=1,
            currency_code="GBP",
            payment_type="RECEIPT",
            party_type="CUSTOMER",
            source_type="MANUAL_ENTRY",
            customer_id=customer_id,
            payment_method_id=payment_method_id,
            ar_gl_account_id=ar.account.id,
            bank_gl_account_id=bank_gl.id,
            bank_account_id=resolved_bank_account_id,
            amount=cash_amount,
            allocated_amount=cash_allocated,
            unallocated_amount=unallocated,
            is_prepayment=is_prepayment,
            reference=clean_reference,
            document_date=effective_document_date,
            accounting_date=resolved_date.accounting_date,
            is_late=resolved_date.is_late,
            source_document_type="CUSTOMER",
            source_document_id=str(customer_id),
            created_by=login,
            updated_by=login,
            posted_at=datetime.now(UTC),
        )
        self._session.add(payment)
        self._session.flush()

        touched: dict[uuid.UUID, SalesInvoice] = {}
        for item in prepared:
            self._session.add(
                PaymentAllocation(
                    payment_id=payment.id,
                    party_credit_id=item.party_credit.id if item.party_credit else None,
                    purchase_invoice_id=None,
                    sales_invoice_id=item.sales_invoice.id,
                    source_type="PARTY_CREDIT" if item.party_credit else "CASH",
                    amount=item.amount,
                    status="ACTIVE",
                    created_by=login,
                    updated_by=login,
                )
            )
            touched[item.sales_invoice.id] = item.sales_invoice
            if item.party_credit is not None:
                self._draw_credit(item.party_credit, item.amount, login=login)
        self._session.flush()

        description = f"Customer receipt {number}"
        # Cr AR grouped per snapshotted control account AND dimension map
        # (DIM-05: each allocation carries its invoice lines' SO-line map
        # shares); the unallocated remainder credits the customer's resolved
        # control with no map. Bank debits mirror the credits map-for-map.
        credits_by_key: dict[tuple[uuid.UUID, tuple[tuple[str, str], ...]], Decimal] = {}
        bank_by_key: dict[tuple[tuple[str, str], ...], Decimal] = {}
        credit_dimensions_by_key: dict[tuple[tuple[str, str], ...], dict[str, str]] = {}
        bank_dimensions_by_key: dict[tuple[tuple[str, str], ...], dict[str, str]] = {}
        dimension_validation = DimensionValidationService(self._session)
        bank_account_type = bank_gl.account_type
        ar_account_type_cache: dict[uuid.UUID, str] = {}

        def add_receipt_cash(
            account_id: uuid.UUID, dimensions: dict[str, str], amount: Decimal
        ) -> None:
            if amount == 0:
                return
            # DIM-03: each side keeps only dimensions applicable to its
            # account type (AR control and Bank here are balance sheet).
            if account_id not in ar_account_type_cache:
                ar_account_row = self._session.get(Account, account_id)
                ar_account_type_cache[account_id] = (
                    ar_account_row.account_type if ar_account_row is not None else ""
                )
            credit_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=ar_account_type_cache[account_id]
            )
            credit_key = dimension_map_key(credit_dimensions)
            credit_dimensions_by_key.setdefault(credit_key, credit_dimensions)
            credits_by_key[(account_id, credit_key)] = (
                credits_by_key.get((account_id, credit_key), ZERO) + amount
            )
            bank_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=bank_account_type
            )
            bank_key = dimension_map_key(bank_dimensions)
            bank_dimensions_by_key.setdefault(bank_key, bank_dimensions)
            bank_by_key[bank_key] = bank_by_key.get(bank_key, ZERO) + amount

        for item in prepared:
            if item.party_credit is None:
                for share_dimensions, share_amount in sales_invoice_dimension_shares(
                    self._session, item.sales_invoice, item.amount
                ):
                    add_receipt_cash(
                        item.sales_invoice.ar_control_account_id,
                        share_dimensions,
                        share_amount,
                    )
        if unallocated > 0:
            add_receipt_cash(ar.account.id, {}, unallocated)
        journal_lines: builtins.list[dict[str, Any]] = []
        for key in sorted(bank_by_key):
            line_dimensions = bank_dimensions_by_key[key]
            journal_lines.append(
                {
                    "account_id": bank_gl.id,
                    "debit": bank_by_key[key],
                    "credit": ZERO,
                    "description": description,
                    "dimensions": dict(line_dimensions) if line_dimensions else None,
                }
            )
        for account_id, key in sorted(credits_by_key, key=lambda pair: (str(pair[0]), pair[1])):
            line_dimensions = credit_dimensions_by_key[key]
            journal_lines.append(
                {
                    "account_id": account_id,
                    "debit": ZERO,
                    "credit": credits_by_key[(account_id, key)],
                    "description": description,
                    "dimensions": dict(line_dimensions) if line_dimensions else None,
                }
            )
        journal = JournalPostingService(self._session).post(
            actor,
            journal_lines,
            effective_document_date,
            description,
            accounting_date=resolved_date.accounting_date,
            source={"source_type": "RECEIPT", "source_id": str(payment.id)},
            today=resolved_date.accounting_date,
            request_id=request_id,
            allow_control=True,
            allow_system=True,
        )
        payment.journal_entry_id = journal.id

        credit: PartyCredit | None = None
        if unallocated > 0:
            credit = PartyCredit(
                party_type="CUSTOMER",
                customer_id=customer_id,
                status="OPEN",
                version=1,
                amount=unallocated,
                applied_amount=ZERO,
                source_payment_id=payment.id,
                reference=clean_reference,
                created_by=login,
                updated_by=login,
            )
            self._session.add(credit)
            self._session.flush()

        for invoice in touched.values():
            refresh_sales_invoice_status(self._session, invoice, login=login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="payment.receipt_posted",
            entity_type="payment",
            entity_id=str(payment.id),
            after={
                "document_number": number,
                "customer_id": str(customer_id),
                "payment_method_id": str(payment_method_id),
                "amount": str(cash_amount),
                "allocated_amount": str(cash_allocated),
                "unallocated_amount": str(unallocated),
                "is_prepayment": is_prepayment,
                "document_date": effective_document_date.isoformat(),
                "accounting_date": resolved_date.accounting_date.isoformat(),
                "is_late": resolved_date.is_late,
                "ar_gl_account_id": str(ar.account.id),
                "bank_gl_account_id": str(bank_gl.id),
                "bank_account_id": (
                    str(resolved_bank_account_id) if resolved_bank_account_id is not None else None
                ),
                "bank_account_source": bank_source,
                "journal_entry_id": str(journal.id),
                "party_credit_id": str(credit.id) if credit is not None else None,
                "allocations": len(prepared),
            },
            source_document_type="CUSTOMER",
            source_document_id=str(customer_id),
            request_id=request_id,
        )
        self._outbox.add(
            event_type="CustomerReceiptPosted",
            aggregate_type="payment",
            aggregate_id=str(payment.id),
            payload={
                "document_number": number,
                "customer_id": str(customer_id),
                "amount": str(cash_amount),
                "allocated_amount": str(cash_allocated),
                "unallocated_amount": str(unallocated),
                "party_credit_id": str(credit.id) if credit is not None else None,
                "is_late": resolved_date.is_late,
            },
            deduplication_key=f"receipt:{payment.id}",
        )
        self._session.flush()
        return self.get(payment.id)

    # -- reverse (R2R-33) ---------------------------------------------------------

    def reverse(
        self,
        actor: str | ActorContext,
        payment_id: uuid.UUID,
        *,
        reason: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> Payment:
        """Reverse a posted payment: journal, allocations, credit, invoices."""

        login, _user_id = _actor_parts(self._session, actor)
        reversal_date = today or date.today()
        clean_reason = _clean_ref(reason)
        if clean_reason is not None and len(clean_reason) > 500:
            raise UnprocessableError(
                "reason must be at most 500 characters.", details={"field": "reason"}
            )
        payment = self._session.execute(
            select(Payment).where(Payment.id == payment_id).with_for_update()
        ).scalar_one_or_none()
        if payment is None:
            raise NotFoundError("Payment not found.")
        if payment.status != "POSTED":
            raise ConflictError(
                "Only a posted payment can be reversed.",
                details={"field": "status", "reason": "not_posted"},
            )
        created_credit = self._session.execute(
            select(PartyCredit).where(PartyCredit.source_payment_id == payment.id)
        ).scalar_one_or_none()

        own_allocations = builtins.list(
            self._session.execute(
                select(PaymentAllocation)
                .where(
                    PaymentAllocation.payment_id == payment.id,
                    PaymentAllocation.status == "ACTIVE",
                )
                .order_by(PaymentAllocation.created_at, PaymentAllocation.id)
                .with_for_update()
            )
            .scalars()
            .all()
        )
        drawn_allocations: builtins.list[PaymentAllocation] = []
        if created_credit is not None:
            drawn_allocations = builtins.list(
                self._session.execute(
                    select(PaymentAllocation)
                    .where(
                        PaymentAllocation.party_credit_id == created_credit.id,
                        PaymentAllocation.status == "ACTIVE",
                        PaymentAllocation.payment_id.is_distinct_from(payment.id),
                    )
                    .order_by(PaymentAllocation.created_at, PaymentAllocation.id)
                    .with_for_update()
                )
                .scalars()
                .all()
            )
        all_allocations = [*own_allocations, *drawn_allocations]
        touched_ids = {
            row.purchase_invoice_id for row in all_allocations if row.purchase_invoice_id
        }
        sales_touched_ids = {
            row.sales_invoice_id for row in all_allocations if row.sales_invoice_id
        }
        invoices = self._lock_invoices(touched_ids, supplier_id=payment.supplier_id)
        sales_invoices = self._lock_sales_invoices(
            sales_touched_ids, customer_id=payment.customer_id
        )

        now = datetime.now(UTC)
        for row in own_allocations:
            row.status = "REVERSED"
            row.reversed_by = login
            row.reversed_at = now
            row.updated_by = login
            if row.source_type == "PARTY_CREDIT" and row.party_credit_id is not None:
                credit = self._session.execute(
                    select(PartyCredit)
                    .where(PartyCredit.id == row.party_credit_id)
                    .with_for_update()
                ).scalar_one_or_none()
                if credit is not None and (
                    created_credit is None or credit.id != created_credit.id
                ):
                    self._restore_credit(credit, row.amount, login=login)
        for row in drawn_allocations:
            row.status = "REVERSED"
            row.reversed_by = login
            row.reversed_at = now
            row.updated_by = login
        if created_credit is not None:
            created_credit.status = "REVERSED"
            created_credit.applied_amount = ZERO
            created_credit.reversed_by = login
            created_credit.reversed_at = now
            created_credit.version += 1
            created_credit.updated_by = login
        self._session.flush()

        reversal_journal: JournalEntry | None = None
        if payment.journal_entry_id is not None:
            reversal_journal = JournalPostingService(self._session).reverse(
                actor,
                payment.journal_entry_id,
                description=(
                    f"Reversal of customer receipt {payment.document_number}"
                    if payment.payment_type == "RECEIPT"
                    else f"Reversal of supplier payment {payment.document_number}"
                ),
                today=reversal_date,
                request_id=request_id,
            )
            payment.reversal_journal_entry_id = reversal_journal.id

        for invoice in invoices.values():
            self.refresh_invoice_status(invoice, login=login)
        for sales_invoice in sales_invoices.values():
            refresh_sales_invoice_status(self._session, sales_invoice, login=login)
        payment.status = "REVERSED"
        payment.reversed_by = login
        payment.reversed_at = now
        payment.reversal_reason = clean_reason
        payment.version += 1
        payment.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="payment.reversed",
            entity_type="payment",
            entity_id=str(payment.id),
            before={"status": "POSTED"},
            after={
                "document_number": payment.document_number,
                "status": "REVERSED",
                "reversal_reason": clean_reason,
                "reversal_journal_entry_id": (
                    str(reversal_journal.id) if reversal_journal is not None else None
                ),
                "allocations_reversed": len(own_allocations) + len(drawn_allocations),
                "party_credit_reversed": (
                    str(created_credit.id) if created_credit is not None else None
                ),
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type=(
                "CustomerReceiptReversed"
                if payment.payment_type == "RECEIPT"
                else "SupplierPaymentReversed"
            ),
            aggregate_type="payment",
            aggregate_id=str(payment.id),
            payload={
                "document_number": payment.document_number,
                "payment_type": payment.payment_type,
                "supplier_id": str(payment.supplier_id) if payment.supplier_id else None,
                "customer_id": str(payment.customer_id) if payment.customer_id else None,
            },
            deduplication_key=f"payment-reversal:{payment.id}",
        )
        self._session.flush()
        return self.get(payment.id)

    # -- apply held credit (DEC-17) ------------------------------------------------

    def apply_credit(
        self,
        actor: str | ActorContext,
        party_credit_id: uuid.UUID,
        *,
        purchase_invoice_id: uuid.UUID,
        amount: Decimal,
        request_id: str | None = None,
        today: date | None = None,
    ) -> CreditApplicationResult:
        """Reconcile held supplier credit to one invoice (no journal).

        The credit already posted Dr AP at its origin payment, so applying
        it only now settles the invoice (DEC-17): the invoice status is
        derived from the new live allocation and no cash moves.
        """

        _ = today
        login, _user_id = _actor_parts(self._session, actor)
        credit = self._session.execute(
            select(PartyCredit).where(PartyCredit.id == party_credit_id).with_for_update()
        ).scalar_one_or_none()
        if credit is None:
            raise NotFoundError("Party credit not found.")
        if credit.status == "REVERSED":
            raise ConflictError(
                "A reversed party credit cannot be applied.",
                details={"field": "status", "reason": "credit_reversed"},
            )
        if credit.party_type != "SUPPLIER" or credit.supplier_id is None:
            raise UnprocessableError(
                "Only supplier credit can be applied through this path.",
                details={"field": "party_type", "reason": "unsupported_party_type"},
            )
        apply_amount = _money(amount, field="amount")
        if apply_amount <= 0:
            raise UnprocessableError(
                "amount must be greater than zero.", details={"field": "amount"}
            )
        invoices = self._lock_invoices({purchase_invoice_id}, supplier_id=credit.supplier_id)
        invoice = invoices[purchase_invoice_id]
        if apply_amount > credit.remaining_amount:
            raise UnprocessableError(
                f"Amount {apply_amount} exceeds the credit remaining ({credit.remaining_amount}).",
                details={
                    "field": "amount",
                    "reason": "amount_exceeds_credit",
                    "remaining_amount": str(credit.remaining_amount),
                },
            )
        open_balance = self.open_balance(invoice)
        if apply_amount > open_balance:
            raise UnprocessableError(
                f"Amount {apply_amount} exceeds the open balance ({open_balance}) of this invoice.",
                details={
                    "field": "amount",
                    "reason": "allocation_exceeds_open_balance",
                    "open_balance": str(open_balance),
                },
            )
        existing = self._session.execute(
            select(PaymentAllocation)
            .where(
                PaymentAllocation.party_credit_id == credit.id,
                PaymentAllocation.purchase_invoice_id == invoice.id,
                PaymentAllocation.source_type == "PARTY_CREDIT",
                PaymentAllocation.payment_id.is_(None),
                PaymentAllocation.status == "ACTIVE",
            )
            .with_for_update()
        ).scalar_one_or_none()
        if existing is not None:
            existing.amount = round_line_money(existing.amount + apply_amount)
            existing.updated_by = login
            allocation = existing
        else:
            allocation = PaymentAllocation(
                payment_id=None,
                party_credit_id=credit.id,
                purchase_invoice_id=invoice.id,
                source_type="PARTY_CREDIT",
                amount=apply_amount,
                status="ACTIVE",
                created_by=login,
                updated_by=login,
            )
            self._session.add(allocation)
        self._session.flush()
        self._draw_credit(credit, apply_amount, login=login)
        self.refresh_invoice_status(invoice, login=login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="party_credit.applied",
            entity_type="party_credit",
            entity_id=str(credit.id),
            after={
                "purchase_invoice_id": str(invoice.id),
                "allocation_id": str(allocation.id),
                "amount": str(apply_amount),
                "applied_amount": str(credit.applied_amount),
                "remaining_amount": str(credit.remaining_amount),
                "status": credit.status,
                "invoice_status": invoice.status,
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PartyCreditApplied",
            aggregate_type="party_credit",
            aggregate_id=str(credit.id),
            payload={
                "purchase_invoice_id": str(invoice.id),
                "amount": str(apply_amount),
                "invoice_status": invoice.status,
            },
            deduplication_key=f"party-credit-apply:{allocation.id}:{credit.applied_amount}",
        )
        self._session.flush()
        return CreditApplicationResult(
            party_credit=credit, allocation=allocation, purchase_invoice=invoice
        )

    def apply_debit_note(
        self,
        actor: str | ActorContext,
        *,
        debit_note_id: uuid.UUID,
        amount: Decimal,
        reason: str | None = None,
        request_id: str | None = None,
    ) -> DebitNoteApplicationResult:
        """Settle a posted debit note against its linked invoice (feature 24).

        The purchase-return journal already posted Dr AP when the note was
        issued, so applying the note posts no new journal — it settles the
        linked invoice only now, reconciled to it (the mirror of
        ``apply_credit``). This is the stand-alone path a payment run uses
        for a zero-net supplier, where no cash payment is posted. Lock
        order mirrors ``_prepare_allocations``: the invoice row locks
        before the debit-note row.
        """

        login, _user_id = _actor_parts(self._session, actor)
        clean_reason = _clean_ref(reason)
        if clean_reason is not None and len(clean_reason) > 500:
            raise UnprocessableError(
                "reason must be at most 500 characters.", details={"field": "reason"}
            )
        peek = self._session.get(DebitNote, debit_note_id)
        if peek is None:
            raise NotFoundError("Debit note not found.")
        apply_amount = _money(amount, field="amount")
        if apply_amount <= 0:
            raise UnprocessableError(
                "amount must be greater than zero.", details={"field": "amount"}
            )
        invoices = self._lock_invoices({peek.purchase_invoice_id}, supplier_id=peek.supplier_id)
        invoice = invoices[peek.purchase_invoice_id]
        note = self._session.execute(
            select(DebitNote).where(DebitNote.id == debit_note_id).with_for_update()
        ).scalar_one_or_none()
        assert note is not None  # the peek above proved the row exists
        if note.status != "POSTED":
            raise ConflictError(
                "Only a posted debit note can be applied.",
                details={"field": "debit_note_id", "reason": "debit_note_not_posted"},
            )
        if note.supplier_id != invoice.supplier_id:
            raise UnprocessableError(
                "The debit note does not belong to the invoice supplier.",
                details={"field": "debit_note_id", "reason": "debit_note_supplier_mismatch"},
            )
        if note.purchase_invoice_id != invoice.id:
            raise UnprocessableError(
                "The debit note is linked to a different purchase invoice.",
                details={"field": "debit_note_id", "reason": "debit_note_invoice_mismatch"},
            )
        remaining = self.debit_note_remaining(note)
        if apply_amount > remaining:
            raise UnprocessableError(
                f"Amount {apply_amount} exceeds the debit note remaining ({remaining}).",
                details={
                    "field": "amount",
                    "reason": "amount_exceeds_debit_note",
                    "debit_note_id": str(note.id),
                    "remaining_amount": str(remaining),
                },
            )
        open_balance = self.open_balance(invoice)
        if apply_amount > open_balance:
            raise UnprocessableError(
                f"Amount {apply_amount} exceeds the open balance ({open_balance}) of this invoice.",
                details={
                    "field": "amount",
                    "reason": "allocation_exceeds_open_balance",
                    "open_balance": str(open_balance),
                },
            )
        existing = self._session.execute(
            select(PaymentAllocation)
            .where(
                PaymentAllocation.debit_note_id == note.id,
                PaymentAllocation.purchase_invoice_id == invoice.id,
                PaymentAllocation.source_type == "DEBIT_NOTE",
                PaymentAllocation.payment_id.is_(None),
                PaymentAllocation.status == "ACTIVE",
            )
            .with_for_update()
        ).scalar_one_or_none()
        if existing is not None:
            existing.amount = round_line_money(existing.amount + apply_amount)
            existing.updated_by = login
            allocation = existing
        else:
            allocation = PaymentAllocation(
                payment_id=None,
                party_credit_id=None,
                debit_note_id=note.id,
                purchase_invoice_id=invoice.id,
                source_type="DEBIT_NOTE",
                amount=apply_amount,
                status="ACTIVE",
                created_by=login,
                updated_by=login,
            )
            self._session.add(allocation)
        self._session.flush()
        self.refresh_invoice_status(invoice, login=login)
        self._session.flush()
        applied_total = self.active_debit_note_amount(note.id)
        self._audit.record(
            actor=login,
            action="debit_note.applied",
            entity_type="debit_note",
            entity_id=str(note.id),
            after={
                "purchase_invoice_id": str(invoice.id),
                "allocation_id": str(allocation.id),
                "amount": str(apply_amount),
                "applied_amount": str(applied_total),
                "remaining_amount": str(round_line_money(note.grand_total - applied_total)),
                "invoice_status": invoice.status,
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="DebitNoteApplied",
            aggregate_type="debit_note",
            aggregate_id=str(note.id),
            payload={
                "purchase_invoice_id": str(invoice.id),
                "amount": str(apply_amount),
                "invoice_status": invoice.status,
            },
            deduplication_key=f"debit-note-apply:{allocation.id}:{allocation.amount}",
        )
        self._session.flush()
        return DebitNoteApplicationResult(
            debit_note=note, allocation=allocation, purchase_invoice=invoice
        )

    def reverse_standalone_allocation(
        self,
        actor: str | ActorContext,
        allocation_id: uuid.UUID,
        *,
        reason: str | None = None,
        request_id: str | None = None,
    ) -> PaymentAllocation:
        """Reverse one stand-alone (payment-less) allocation: credit or DN.

        Only allocations written by ``apply_credit``/``apply_debit_note``
        (``payment_id`` NULL) can be reversed here; payment-attached
        allocations reverse with their payment. Reversing restores any
        held credit the allocation consumed and re-derives the invoice
        status (feature 24, used by the chunk-2 zero-net endpoint).
        """

        login, _user_id = _actor_parts(self._session, actor)
        clean_reason = _clean_ref(reason)
        if clean_reason is not None and len(clean_reason) > 500:
            raise UnprocessableError(
                "reason must be at most 500 characters.", details={"field": "reason"}
            )
        allocation = self._session.execute(
            select(PaymentAllocation).where(PaymentAllocation.id == allocation_id).with_for_update()
        ).scalar_one_or_none()
        if allocation is None:
            raise NotFoundError("Payment allocation not found.")
        if allocation.payment_id is not None:
            raise ConflictError(
                "Only a stand-alone allocation can be reversed here; "
                "reverse the payment it belongs to instead.",
                details={"field": "status", "reason": "allocation_not_standalone"},
            )
        if allocation.status != "ACTIVE":
            raise ConflictError(
                "Only an active allocation can be reversed.",
                details={"field": "status", "reason": "allocation_not_active"},
            )
        invoice: PurchaseInvoice | None = None
        sales_invoice: SalesInvoice | None = None
        if allocation.purchase_invoice_id is not None:
            invoices = self._lock_invoices({allocation.purchase_invoice_id}, supplier_id=None)
            invoice = invoices[allocation.purchase_invoice_id]
        elif allocation.sales_invoice_id is not None:
            sales_invoices = self._lock_sales_invoices(
                {allocation.sales_invoice_id}, customer_id=None
            )
            sales_invoice = sales_invoices[allocation.sales_invoice_id]
        now = datetime.now(UTC)
        allocation.status = "REVERSED"
        allocation.reversed_by = login
        allocation.reversed_at = now
        allocation.updated_by = login
        if allocation.source_type == "PARTY_CREDIT" and allocation.party_credit_id is not None:
            credit = self._session.execute(
                select(PartyCredit)
                .where(PartyCredit.id == allocation.party_credit_id)
                .with_for_update()
            ).scalar_one_or_none()
            if credit is not None:
                self._restore_credit(credit, allocation.amount, login=login)
        self._session.flush()
        if invoice is not None:
            self.refresh_invoice_status(invoice, login=login)
        if sales_invoice is not None:
            refresh_sales_invoice_status(self._session, sales_invoice, login=login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="payment_allocation.standalone_reversed",
            entity_type="payment_allocation",
            entity_id=str(allocation.id),
            before={"status": "ACTIVE"},
            after={
                "status": "REVERSED",
                "source_type": allocation.source_type,
                "amount": str(allocation.amount),
                "debit_note_id": (
                    str(allocation.debit_note_id) if allocation.debit_note_id else None
                ),
                "party_credit_id": (
                    str(allocation.party_credit_id) if allocation.party_credit_id else None
                ),
                "purchase_invoice_id": (
                    str(allocation.purchase_invoice_id) if allocation.purchase_invoice_id else None
                ),
                "sales_invoice_id": (
                    str(allocation.sales_invoice_id) if allocation.sales_invoice_id else None
                ),
                "invoice_status": (
                    invoice.status
                    if invoice is not None
                    else (sales_invoice.status if sales_invoice is not None else None)
                ),
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="StandaloneAllocationReversed",
            aggregate_type="payment_allocation",
            aggregate_id=str(allocation.id),
            payload={
                "source_type": allocation.source_type,
                "amount": str(allocation.amount),
            },
            deduplication_key=f"standalone-allocation-reversal:{allocation.id}",
        )
        self._session.flush()
        return allocation

    def apply_customer_credit(
        self,
        actor: str | ActorContext,
        party_credit_id: uuid.UUID,
        *,
        sales_invoice_id: uuid.UUID,
        amount: Decimal,
        request_id: str | None = None,
        today: date | None = None,
    ) -> SalesCreditApplicationResult:
        """Reconcile held customer credit to one sales invoice (DEC-17).

        The AR mirror of ``apply_credit``: the credit already credited AR
        at its origin (receipt or credit note), so applying it settles the
        invoice through the sales derivation with no new journal.
        """

        _ = today
        login, _user_id = _actor_parts(self._session, actor)
        credit = self._session.execute(
            select(PartyCredit).where(PartyCredit.id == party_credit_id).with_for_update()
        ).scalar_one_or_none()
        if credit is None:
            raise NotFoundError("Party credit not found.")
        if credit.status == "REVERSED":
            raise ConflictError(
                "A reversed party credit cannot be applied.",
                details={"field": "status", "reason": "credit_reversed"},
            )
        if credit.party_type != "CUSTOMER" or credit.customer_id is None:
            raise UnprocessableError(
                "Only customer credit can be applied through this path.",
                details={"field": "party_type", "reason": "unsupported_party_type"},
            )
        apply_amount = _money(amount, field="amount")
        if apply_amount <= 0:
            raise UnprocessableError(
                "amount must be greater than zero.", details={"field": "amount"}
            )
        invoices = self._lock_sales_invoices({sales_invoice_id}, customer_id=credit.customer_id)
        invoice = invoices[sales_invoice_id]
        if apply_amount > credit.remaining_amount:
            raise UnprocessableError(
                f"Amount {apply_amount} exceeds the credit remaining ({credit.remaining_amount}).",
                details={
                    "field": "amount",
                    "reason": "amount_exceeds_credit",
                    "remaining_amount": str(credit.remaining_amount),
                },
            )
        balance = sales_open_balance(self._session, invoice)
        if apply_amount > balance:
            raise UnprocessableError(
                f"Amount {apply_amount} exceeds the open balance ({balance}) of this invoice.",
                details={
                    "field": "amount",
                    "reason": "allocation_exceeds_open_balance",
                    "open_balance": str(balance),
                },
            )
        existing = self._session.execute(
            select(PaymentAllocation)
            .where(
                PaymentAllocation.party_credit_id == credit.id,
                PaymentAllocation.sales_invoice_id == invoice.id,
                PaymentAllocation.source_type == "PARTY_CREDIT",
                PaymentAllocation.payment_id.is_(None),
                PaymentAllocation.status == "ACTIVE",
            )
            .with_for_update()
        ).scalar_one_or_none()
        if existing is not None:
            existing.amount = round_line_money(existing.amount + apply_amount)
            existing.updated_by = login
            allocation = existing
        else:
            allocation = PaymentAllocation(
                payment_id=None,
                party_credit_id=credit.id,
                purchase_invoice_id=None,
                sales_invoice_id=invoice.id,
                source_type="PARTY_CREDIT",
                amount=apply_amount,
                status="ACTIVE",
                created_by=login,
                updated_by=login,
            )
            self._session.add(allocation)
        self._session.flush()
        self._draw_credit(credit, apply_amount, login=login)
        refresh_sales_invoice_status(self._session, invoice, login=login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="party_credit.applied",
            entity_type="party_credit",
            entity_id=str(credit.id),
            after={
                "sales_invoice_id": str(invoice.id),
                "allocation_id": str(allocation.id),
                "amount": str(apply_amount),
                "applied_amount": str(credit.applied_amount),
                "remaining_amount": str(credit.remaining_amount),
                "status": credit.status,
                "invoice_status": invoice.status,
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PartyCreditApplied",
            aggregate_type="party_credit",
            aggregate_id=str(credit.id),
            payload={
                "sales_invoice_id": str(invoice.id),
                "amount": str(apply_amount),
                "invoice_status": invoice.status,
            },
            deduplication_key=f"party-credit-apply:{allocation.id}:{credit.applied_amount}",
        )
        self._session.flush()
        return SalesCreditApplicationResult(
            party_credit=credit, allocation=allocation, sales_invoice=invoice
        )

    def apply_customer_credit_oldest_first(
        self,
        actor: str | ActorContext,
        party_credit_id: uuid.UUID,
        *,
        amount: Decimal,
        request_id: str | None = None,
        today: date | None = None,
    ) -> SalesCreditOldestFirstResult:
        """Apply held customer credit across open invoices oldest-first (DEC-17).

        Locks the credit row, then the customer's open invoices in id order
        (to match the single-invoice lock order) and processes them by
        ``document_date ASC, document_number ASC``. Each application goes
        through ``apply_customer_credit`` so allocation bounds, invoice status
        derivation, audit and outbox stay on the one write path. The request
        is atomic; any failure rolls back the whole transaction.
        """

        _login, _user_id = _actor_parts(self._session, actor)
        credit = self._session.execute(
            select(PartyCredit).where(PartyCredit.id == party_credit_id).with_for_update()
        ).scalar_one_or_none()
        if credit is None:
            raise NotFoundError("Party credit not found.")
        if credit.party_type != "CUSTOMER" or credit.customer_id is None:
            raise UnprocessableError(
                "Only customer credit can be applied through this endpoint.",
                details={"field": "party_type", "reason": "unsupported_party_type"},
            )
        if credit.status == "REVERSED":
            raise ConflictError(
                "A reversed party credit cannot be applied.",
                details={"field": "status", "reason": "credit_reversed"},
            )
        if credit.status != "OPEN" or credit.remaining_amount <= ZERO:
            raise UnprocessableError(
                "This party credit has no remaining balance to apply.",
                details={
                    "field": "party_credit_id",
                    "reason": "credit_not_open",
                    "status": credit.status,
                    "remaining_amount": str(credit.remaining_amount),
                },
            )
        requested = _money(amount, field="amount")
        if requested <= ZERO:
            raise UnprocessableError(
                "amount must be greater than zero.", details={"field": "amount"}
            )
        if requested > credit.remaining_amount:
            raise UnprocessableError(
                f"Amount {requested} exceeds the credit remaining ({credit.remaining_amount}).",
                details={
                    "field": "amount",
                    "reason": "amount_exceeds_credit",
                    "remaining_amount": str(credit.remaining_amount),
                },
            )

        candidates = builtins.list(
            self._session.execute(
                select(SalesInvoice)
                .where(
                    SalesInvoice.customer_id == credit.customer_id,
                    SalesInvoice.invoice_type == "INVOICE",
                    SalesInvoice.status.in_(("ISSUED", "PARTIALLY_PAID")),
                )
                .order_by(SalesInvoice.id)
                .with_for_update()
            )
            .scalars()
            .all()
        )
        invoices = sorted(
            (
                invoice
                for invoice in candidates
                if sales_open_balance(self._session, invoice) > ZERO
            ),
            key=lambda invoice: (
                invoice.document_date,
                invoice.document_number,
                str(invoice.id),
            ),
        )
        if not invoices:
            raise UnprocessableError(
                "No open invoices to apply credit to.",
                details={"field": "sales_invoice_id", "reason": "no_open_invoices"},
            )

        remaining_to_apply = requested
        applications: builtins.list[SalesCreditOldestFirstApplication] = []
        for invoice in invoices:
            if remaining_to_apply <= ZERO:
                break
            open_balance = sales_open_balance(self._session, invoice)
            if open_balance <= ZERO:
                continue
            apply_amount = round_line_money(min(remaining_to_apply, open_balance))
            if apply_amount <= ZERO:
                continue
            outcome = self.apply_customer_credit(
                actor,
                party_credit_id,
                sales_invoice_id=invoice.id,
                amount=apply_amount,
                request_id=request_id,
                today=today,
            )
            remaining_to_apply = round_line_money(remaining_to_apply - apply_amount)
            applications.append(
                SalesCreditOldestFirstApplication(
                    allocation=outcome.allocation,
                    sales_invoice=outcome.sales_invoice,
                    amount=apply_amount,
                    invoice_open_balance=sales_open_balance(self._session, outcome.sales_invoice),
                )
            )
            credit = outcome.party_credit
        amount_applied = round_line_money(requested - remaining_to_apply)
        return SalesCreditOldestFirstResult(
            party_credit=credit,
            amount_requested=requested,
            amount_applied=amount_applied,
            applications=tuple(applications),
        )

    # -- preparation ---------------------------------------------------------------

    def _prepare_allocations(
        self,
        allocations: builtins.list[AllocationInput],
        *,
        supplier_id: uuid.UUID,
        login: str,
    ) -> builtins.list[_PreparedAllocation]:
        if not allocations:
            return []
        invoice_ids = {item.purchase_invoice_id for item in allocations}
        invoices = self._lock_invoices(invoice_ids, supplier_id=supplier_id)
        credit_ids = {
            item.party_credit_id for item in allocations if item.party_credit_id is not None
        }
        credits: dict[uuid.UUID, PartyCredit] = {}
        if credit_ids:
            rows = builtins.list(
                self._session.execute(
                    select(PartyCredit)
                    .where(PartyCredit.id.in_(sorted(credit_ids, key=str)))
                    .order_by(PartyCredit.id)
                    .with_for_update()
                )
                .scalars()
                .all()
            )
            credits = {row.id: row for row in rows}
            for credit_id in credit_ids:
                credit = credits.get(credit_id)
                if credit is None:
                    raise UnprocessableError(
                        "party_credit_id does not reference an existing party credit.",
                        details={"field": "party_credit_id"},
                    )
                if credit.party_type != "SUPPLIER" or credit.supplier_id != supplier_id:
                    raise UnprocessableError(
                        "The party credit does not belong to this supplier.",
                        details={"field": "party_credit_id", "reason": "credit_supplier_mismatch"},
                    )
                if credit.status == "REVERSED":
                    raise ConflictError(
                        "A reversed party credit cannot be applied.",
                        details={"field": "party_credit_id", "reason": "credit_reversed"},
                    )
        # Lock order is invoices -> credits -> debit notes (id-sorted within
        # each family) so concurrent postings cannot deadlock across families.
        dn_ids = {item.debit_note_id for item in allocations if item.debit_note_id is not None}
        debit_notes: dict[uuid.UUID, DebitNote] = {}
        if dn_ids:
            note_rows = builtins.list(
                self._session.execute(
                    select(DebitNote)
                    .where(DebitNote.id.in_(sorted(dn_ids, key=str)))
                    .order_by(DebitNote.id)
                    .with_for_update()
                )
                .scalars()
                .all()
            )
            debit_notes = {row.id: row for row in note_rows}
            for debit_note_id in dn_ids:
                note = debit_notes.get(debit_note_id)
                if note is None:
                    raise UnprocessableError(
                        "debit_note_id does not reference an existing debit note.",
                        details={"field": "debit_note_id"},
                    )
                if note.supplier_id != supplier_id:
                    raise UnprocessableError(
                        "The debit note does not belong to this supplier.",
                        details={
                            "field": "debit_note_id",
                            "reason": "debit_note_supplier_mismatch",
                        },
                    )
                if note.status != "POSTED":
                    raise ConflictError(
                        "Only a posted debit note can be allocated.",
                        details={
                            "field": "debit_note_id",
                            "reason": "debit_note_not_posted",
                            "debit_note_id": str(note.id),
                        },
                    )
        # Merge duplicate lines per (invoice, credit, debit note) before bounds.
        merged: dict[tuple[uuid.UUID, uuid.UUID | None, uuid.UUID | None], Decimal] = {}
        order: builtins.list[tuple[uuid.UUID, uuid.UUID | None, uuid.UUID | None]] = []
        for index, raw in enumerate(allocations, start=1):
            if raw.party_credit_id is not None and raw.debit_note_id is not None:
                raise UnprocessableError(
                    f"Allocation {index}: party_credit_id and debit_note_id are mutually "
                    "exclusive sources.",
                    details={"field": "allocations", "line": index},
                )
            amount = _money(raw.amount, field="amount")
            if amount <= 0:
                raise UnprocessableError(
                    f"Allocation {index}: amount must be greater than zero.",
                    details={"field": "amount", "line": index},
                )
            key = (raw.purchase_invoice_id, raw.party_credit_id, raw.debit_note_id)
            if key not in merged:
                order.append(key)
            merged[key] = round_line_money(merged.get(key, ZERO) + amount)
        prepared: builtins.list[_PreparedAllocation] = []
        per_invoice: dict[uuid.UUID, Decimal] = {}
        per_credit: dict[uuid.UUID, Decimal] = {}
        per_debit_note: dict[uuid.UUID, Decimal] = {}
        for invoice_id, source_credit_id, source_debit_note_id in order:
            amount = merged[(invoice_id, source_credit_id, source_debit_note_id)]
            invoice = invoices[invoice_id]
            credit = credits.get(source_credit_id) if source_credit_id is not None else None
            note = debit_notes.get(source_debit_note_id) if source_debit_note_id else None
            if note is not None and note.purchase_invoice_id != invoice_id:
                raise UnprocessableError(
                    "The debit note is linked to a different purchase invoice.",
                    details={
                        "field": "debit_note_id",
                        "reason": "debit_note_invoice_mismatch",
                        "debit_note_id": str(note.id),
                        "purchase_invoice_id": str(invoice_id),
                    },
                )
            per_invoice[invoice_id] = per_invoice.get(invoice_id, ZERO) + amount
            if credit is not None:
                per_credit[credit.id] = per_credit.get(credit.id, ZERO) + amount
            if note is not None:
                per_debit_note[note.id] = per_debit_note.get(note.id, ZERO) + amount
            prepared.append(
                _PreparedAllocation(
                    purchase_invoice=invoice, party_credit=credit, amount=amount, debit_note=note
                )
            )
        for invoice_id, total in per_invoice.items():
            open_balance = self.open_balance(invoices[invoice_id])
            if total > open_balance:
                raise UnprocessableError(
                    f"Allocations of {total} exceed the open balance "
                    f"({open_balance}) of invoice "
                    f"{invoices[invoice_id].document_number}.",
                    details={
                        "field": "allocations",
                        "reason": "allocation_exceeds_open_balance",
                        "purchase_invoice_id": str(invoice_id),
                        "open_balance": str(open_balance),
                    },
                )
        for credit_id, total in per_credit.items():
            remaining = credits[credit_id].remaining_amount
            if total > remaining:
                raise UnprocessableError(
                    f"Allocations of {total} exceed the credit remaining ({remaining}).",
                    details={
                        "field": "allocations",
                        "reason": "amount_exceeds_credit",
                        "party_credit_id": str(credit_id),
                        "remaining_amount": str(remaining),
                    },
                )
        for debit_note_id, total in per_debit_note.items():
            remaining = self.debit_note_remaining(debit_notes[debit_note_id])
            if total > remaining:
                raise UnprocessableError(
                    f"Allocations of {total} exceed the debit note remaining ({remaining}).",
                    details={
                        "field": "allocations",
                        "reason": "amount_exceeds_debit_note",
                        "debit_note_id": str(debit_note_id),
                        "remaining_amount": str(remaining),
                    },
                )
        _ = login
        return prepared

    def _lock_invoices(
        self, invoice_ids: set[uuid.UUID], *, supplier_id: uuid.UUID | None
    ) -> dict[uuid.UUID, PurchaseInvoice]:
        """Lock invoice rows (id order) and check supplier/state eligibility."""
        if not invoice_ids:
            return {}
        rows = builtins.list(
            self._session.execute(
                select(PurchaseInvoice)
                .where(PurchaseInvoice.id.in_(sorted(invoice_ids, key=str)))
                .order_by(PurchaseInvoice.id)
                .with_for_update()
            )
            .scalars()
            .all()
        )
        found = {row.id: row for row in rows}
        for invoice_id in sorted(invoice_ids, key=str):
            invoice = found.get(invoice_id)
            if invoice is None:
                raise UnprocessableError(
                    "purchase_invoice_id does not reference an existing purchase invoice.",
                    details={"field": "purchase_invoice_id"},
                )
            if supplier_id is not None and invoice.supplier_id != supplier_id:
                raise UnprocessableError(
                    "The purchase invoice does not belong to this supplier.",
                    details={
                        "field": "purchase_invoice_id",
                        "reason": "invoice_supplier_mismatch",
                    },
                )
            if invoice.status == "VOID":
                raise ConflictError(
                    f"Invoice {invoice.document_number} is void and cannot be allocated against.",
                    details={
                        "field": "purchase_invoice_id",
                        "reason": "invoice_void",
                        "purchase_invoice_id": str(invoice.id),
                    },
                )
        return found

    def _prepare_sales_allocations(
        self,
        allocations: builtins.list[ReceiptAllocationInput],
        *,
        customer_id: uuid.UUID,
    ) -> builtins.list[_PreparedSalesAllocation]:
        """Merge and bound receipt allocations against open AR (R2R-31)."""
        if not allocations:
            return []
        invoice_ids = {item.sales_invoice_id for item in allocations}
        invoices = self._lock_sales_invoices(invoice_ids, customer_id=customer_id)
        credit_ids = {
            item.party_credit_id for item in allocations if item.party_credit_id is not None
        }
        credits: dict[uuid.UUID, PartyCredit] = {}
        if credit_ids:
            rows = builtins.list(
                self._session.execute(
                    select(PartyCredit)
                    .where(PartyCredit.id.in_(sorted(credit_ids, key=str)))
                    .order_by(PartyCredit.id)
                    .with_for_update()
                )
                .scalars()
                .all()
            )
            credits = {row.id: row for row in rows}
            for credit_id in credit_ids:
                credit = credits.get(credit_id)
                if credit is None:
                    raise UnprocessableError(
                        "party_credit_id does not reference an existing party credit.",
                        details={"field": "party_credit_id"},
                    )
                if credit.party_type != "CUSTOMER" or credit.customer_id != customer_id:
                    raise UnprocessableError(
                        "The party credit does not belong to this customer.",
                        details={"field": "party_credit_id", "reason": "credit_customer_mismatch"},
                    )
                if credit.status == "REVERSED":
                    raise ConflictError(
                        "A reversed party credit cannot be applied.",
                        details={"field": "party_credit_id", "reason": "credit_reversed"},
                    )
        merged: dict[tuple[uuid.UUID, uuid.UUID | None], Decimal] = {}
        order: builtins.list[tuple[uuid.UUID, uuid.UUID | None]] = []
        for index, raw in enumerate(allocations, start=1):
            amount = _money(raw.amount, field="amount")
            if amount <= 0:
                raise UnprocessableError(
                    f"Allocation {index}: amount must be greater than zero.",
                    details={"field": "amount", "line": index},
                )
            key = (raw.sales_invoice_id, raw.party_credit_id)
            if key not in merged:
                order.append(key)
            merged[key] = round_line_money(merged.get(key, ZERO) + amount)
        prepared: builtins.list[_PreparedSalesAllocation] = []
        per_invoice: dict[uuid.UUID, Decimal] = {}
        per_credit: dict[uuid.UUID, Decimal] = {}
        for invoice_id, source_credit_id in order:
            amount = merged[(invoice_id, source_credit_id)]
            credit = credits.get(source_credit_id) if source_credit_id is not None else None
            per_invoice[invoice_id] = per_invoice.get(invoice_id, ZERO) + amount
            if credit is not None:
                per_credit[credit.id] = per_credit.get(credit.id, ZERO) + amount
            prepared.append(
                _PreparedSalesAllocation(
                    sales_invoice=invoices[invoice_id], party_credit=credit, amount=amount
                )
            )
        for invoice_id, total in per_invoice.items():
            balance = sales_open_balance(self._session, invoices[invoice_id])
            if total > balance:
                raise UnprocessableError(
                    f"Allocations of {total} exceed the open balance ({balance}) of "
                    f"invoice {invoices[invoice_id].document_number}.",
                    details={
                        "field": "allocations",
                        "reason": "allocation_exceeds_open_balance",
                        "sales_invoice_id": str(invoice_id),
                        "open_balance": str(balance),
                    },
                )
        for credit_id, total in per_credit.items():
            remaining = credits[credit_id].remaining_amount
            if total > remaining:
                raise UnprocessableError(
                    f"Allocations of {total} exceed the credit remaining ({remaining}).",
                    details={
                        "field": "allocations",
                        "reason": "amount_exceeds_credit",
                        "party_credit_id": str(credit_id),
                        "remaining_amount": str(remaining),
                    },
                )
        return prepared

    def _lock_sales_invoices(
        self, invoice_ids: set[uuid.UUID], *, customer_id: uuid.UUID | None
    ) -> dict[uuid.UUID, SalesInvoice]:
        """Lock sales invoice rows (id order) and check customer/state."""
        if not invoice_ids:
            return {}
        rows = builtins.list(
            self._session.execute(
                select(SalesInvoice)
                .where(SalesInvoice.id.in_(sorted(invoice_ids, key=str)))
                .order_by(SalesInvoice.id)
                .with_for_update()
            )
            .scalars()
            .all()
        )
        found = {row.id: row for row in rows}
        for invoice_id in sorted(invoice_ids, key=str):
            invoice = found.get(invoice_id)
            if invoice is None:
                raise UnprocessableError(
                    "sales_invoice_id does not reference an existing sales invoice.",
                    details={"field": "sales_invoice_id"},
                )
            if invoice.invoice_type != "INVOICE":
                raise UnprocessableError(
                    "Allocations settle sales invoices, not credit notes.",
                    details={
                        "field": "sales_invoice_id",
                        "reason": "invoice_is_credit_note",
                    },
                )
            if customer_id is not None and invoice.customer_id != customer_id:
                raise UnprocessableError(
                    "The sales invoice does not belong to this customer.",
                    details={
                        "field": "sales_invoice_id",
                        "reason": "invoice_customer_mismatch",
                    },
                )
            if invoice.status == "VOID":
                raise ConflictError(
                    f"Invoice {invoice.document_number} is void and cannot be allocated against.",
                    details={
                        "field": "sales_invoice_id",
                        "reason": "invoice_void",
                        "sales_invoice_id": str(invoice.id),
                    },
                )
        return found

    def _require_within_open_ar(
        self, *, customer_id: uuid.UUID, amount: Decimal, is_prepayment: bool
    ) -> None:
        """Receipt mirror of P2P-22: cash beyond open AR + held credit needs the flag."""
        if is_prepayment:
            return
        invoices = builtins.list(
            self._session.execute(
                select(SalesInvoice).where(
                    SalesInvoice.customer_id == customer_id,
                    SalesInvoice.invoice_type == "INVOICE",
                    SalesInvoice.status.in_(("ISSUED", "PARTIALLY_PAID")),
                )
            )
            .scalars()
            .all()
        )
        open_ar = ZERO
        for invoice in invoices:
            open_ar += max(sales_open_balance(self._session, invoice), ZERO)
        credit_total = self._session.execute(
            select(
                func.coalesce(func.sum(PartyCredit.amount - PartyCredit.applied_amount), ZERO)
            ).where(
                PartyCredit.customer_id == customer_id,
                PartyCredit.party_type == "CUSTOMER",
                PartyCredit.status == "OPEN",
            )
        ).scalar_one()
        bound = round_line_money(open_ar + Decimal(str(credit_total)))
        if amount > bound:
            raise UnprocessableError(
                f"Receipt amount {amount} exceeds the open AR balance plus held "
                f"customer credit ({bound}); record it explicitly as a "
                "prepayment/credit to post it.",
                details={
                    "field": "amount",
                    "reason": "receipt_exceeds_open_ar_without_credit",
                    "open_ar_amount": str(round_line_money(open_ar)),
                    "existing_credit_amount": str(round_line_money(Decimal(str(credit_total)))),
                    "bound_amount": str(bound),
                },
            )

    def _require_within_open_ap(
        self, *, supplier_id: uuid.UUID, amount: Decimal, is_prepayment: bool
    ) -> None:
        """P2P-22: cash beyond open AP + held credit needs the explicit flag."""
        if is_prepayment:
            return
        invoices = builtins.list(
            self._session.execute(
                select(PurchaseInvoice).where(
                    PurchaseInvoice.supplier_id == supplier_id,
                    PurchaseInvoice.status != "VOID",
                )
            )
            .scalars()
            .all()
        )
        open_ap = ZERO
        for invoice in invoices:
            open_ap += max(self.open_balance(invoice), ZERO)
        credit_total = self._session.execute(
            select(
                func.coalesce(func.sum(PartyCredit.amount - PartyCredit.applied_amount), ZERO)
            ).where(
                PartyCredit.supplier_id == supplier_id,
                PartyCredit.party_type == "SUPPLIER",
                PartyCredit.status == "OPEN",
            )
        ).scalar_one()
        bound = round_line_money(open_ap + Decimal(str(credit_total)))
        if amount > bound:
            raise UnprocessableError(
                f"Payment amount {amount} exceeds the open AP balance plus held "
                f"supplier credit ({bound}); record it explicitly as a "
                "prepayment/credit to post it (P2P-22).",
                details={
                    "field": "amount",
                    "reason": "payment_exceeds_open_ap_without_credit",
                    "open_ap_amount": str(round_line_money(open_ap)),
                    "existing_credit_amount": str(round_line_money(Decimal(str(credit_total)))),
                    "bound_amount": str(bound),
                },
            )

    @staticmethod
    def _draw_credit(credit: PartyCredit, amount: Decimal, *, login: str) -> None:
        credit.applied_amount = round_line_money(credit.applied_amount + amount)
        credit.status = "OPEN" if credit.applied_amount < credit.amount else "EXHAUSTED"
        credit.version += 1
        credit.updated_by = login

    @staticmethod
    def _restore_credit(credit: PartyCredit, amount: Decimal, *, login: str) -> None:
        credit.applied_amount = round_line_money(credit.applied_amount - amount)
        if credit.status == "EXHAUSTED" and credit.applied_amount < credit.amount:
            credit.status = "OPEN"
        credit.version += 1
        credit.updated_by = login

    def _resolve_cash_date(self, document_date: date, today: date) -> ResolvedAccountingDate:
        """R2R-53: CASH family, with closed-period bank dates moving forward.

        Cash postings have no day cutoff and are accepted while the period
        is OPEN. When the bank date falls in a CLOSED period the resolver's
        CASH_GL family would reject it, so the posting moves to the current
        open period (today) with the bank date preserved and flagged late.
        """
        calendar = FiscalCalendarService(self._session)
        period = calendar.period_containing(document_date)
        if period is not None and period.status == "CLOSED":
            resolved = calendar.resolve_accounting_date("CASH", today, today=today)
            return ResolvedAccountingDate(
                accounting_date=today, period=resolved.period, is_late=True
            )
        return calendar.resolve_accounting_date("CASH", document_date, today=today)

    # -- validators ----------------------------------------------------------------

    @staticmethod
    def _validate_status(status: str) -> str:
        normalised = status.strip().upper()
        if normalised not in PAYMENT_STATUSES:
            raise UnprocessableError(
                f"status must be one of {', '.join(PAYMENT_STATUSES)}.",
                details={"field": "status"},
            )
        return normalised

    @staticmethod
    def _validate_payment_type(payment_type: str) -> str:
        normalised = payment_type.strip().upper()
        if normalised not in PAYMENT_TYPES:
            raise UnprocessableError(
                f"payment_type must be one of {', '.join(PAYMENT_TYPES)}.",
                details={"field": "payment_type"},
            )
        return normalised

    @staticmethod
    def _validate_party_type(party_type: str) -> str:
        normalised = party_type.strip().upper()
        if normalised not in PARTY_TYPES:
            raise UnprocessableError(
                f"party_type must be one of {', '.join(PARTY_TYPES)}.",
                details={"field": "party_type"},
            )
        return normalised

    @staticmethod
    def _validate_credit_status(status: str) -> str:
        normalised = status.strip().upper()
        if normalised not in ("OPEN", "EXHAUSTED", "REVERSED"):
            raise UnprocessableError(
                "status must be one of OPEN, EXHAUSTED, REVERSED.",
                details={"field": "status"},
            )
        return normalised


def live_allocation_exists(session: Session, purchase_invoice_id: uuid.UUID) -> bool:
    """Whether any ACTIVE allocation sits on an invoice (feature 11 void guard)."""
    return (
        session.execute(
            select(PaymentAllocation.id).where(
                PaymentAllocation.purchase_invoice_id == purchase_invoice_id,
                PaymentAllocation.status == "ACTIVE",
            )
        ).scalar_one_or_none()
        is not None
    )


__all__ = [
    "AllocationInput",
    "CreditApplicationResult",
    "DebitNoteApplicationResult",
    "PaymentService",
    "ReceiptAllocationInput",
    "SalesCreditApplicationResult",
    "live_allocation_exists",
]
