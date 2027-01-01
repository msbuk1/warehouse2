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

from app.core.errors import (
    AllocationCurrencyMismatchError,
    ConflictError,
    NotFoundError,
    UnprocessableError,
)
from app.domains.finance.banking.models import BankAccount
from app.domains.finance.currency.conversion import DocumentCurrencyService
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
    released_base,
)
from app.domains.sales.invoices.models import SalesInvoice
from app.domains.sales.orders.models import SalesOrderLine

register_document_prefix("PAYMENT", "PAY")
register_document_prefix("RECEIPT", "RCT")

_TRANSACTION_TYPE = "PAYMENT"

# Journal lineage for the FX-only entries posted by no-cash allocations.
# The source id carries the allocation id plus a per-event suffix because a
# stand-alone allocation row merges repeated applications on the same
# invoice (32C D-C6/D-C11).
ALLOCATION_FX_SOURCE_TYPE = "PAYMENT_ALLOCATION"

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


def _requested_payment_currency(
    currency_service: DocumentCurrencyService,
    currency_code: str | None,
    *,
    explicit_rate: bool,
) -> str:
    """Normalise the requested payment currency and gate it (32C section 11).

    Choke point one for ``post``/``post_receipt``: the flag is read before
    any rate row is, so a flag-off request for a non-base payment — or for
    any explicit rate — is a 422 ``multi_currency_disabled`` and nothing
    else in the method runs.
    """
    code = (currency_code or "GBP").strip().upper()
    if len(code) != 3 or not code.isalpha():
        raise UnprocessableError(
            "currency_code must be a three-letter ISO 4217 code.",
            details={"field": "currency_code"},
        )
    currency_service.require_enabled(currency_code=code, explicit_rate=explicit_rate)
    return code


def _allocation_invoice(item: Any) -> Any:
    """The invoice one prepared allocation settles, purchase or sales side."""
    invoice = getattr(item, "purchase_invoice", None)
    return invoice if invoice is not None else item.sales_invoice


def _is_cash_allocation(item: Any) -> bool:
    """Funded by this payment's cash, not by held credit or a debit note."""
    return item.party_credit is None and getattr(item, "debit_note", None) is None


def _require_allocation_currency(*, source_currency: str, invoice: Any) -> None:
    """Refuse an allocation that would settle an invoice in another currency.

    32C D-C9: every rate is units of FC per GBP (ADR-0048), so paying an
    invoice in a different currency would need the triangulation feature
    32 rules out. Raised at the allocation-preparation choke point, before
    any base is computed.
    """
    if source_currency == invoice.currency_code:
        return
    raise AllocationCurrencyMismatchError(
        details={
            "field": "currency_code",
            "currency_code": source_currency,
            "invoice_currency_code": invoice.currency_code,
            "invoice_id": str(getattr(invoice, "id", "")),
        }
    )


def _fx_realised_line(
    determination: AccountDeterminationService,
    *,
    on_date: date,
    description: str,
    fx: Decimal,
    debit_positive: bool = False,
) -> dict[str, Any]:
    """The ``FX_REALISED`` (5730) line for a non-zero realised difference.

    ``fx`` is the control side's base minus the bank side's base: positive
    means the control released more base than the cash was worth. A
    supplier payment credits that difference (a gain) and a customer
    receipt debits it (a loss), so ``debit_positive`` marks the AR mirror.
    The line carries no dimensions — FX_REALISED accepts none — and is
    only ever built when the difference is non-zero (32C D-C5/D-C6).
    """
    resolved = determination.resolve(
        ResolutionContext(
            transaction_type=_TRANSACTION_TYPE,
            role="FX_REALISED",
            on_date=on_date,
        )
    )
    account = resolved.account
    assert account is not None
    amount = abs(fx)
    is_debit = (fx > ZERO) if debit_positive else (fx < ZERO)
    return {
        "account_id": account.id,
        "debit": amount if is_debit else ZERO,
        "credit": ZERO if is_debit else amount,
        "description": description,
        "dimensions": None,
    }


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


@dataclass
class _SourceFundingState:
    """Mutable per-source state while a payment batch consumes it (D-C4)."""

    remaining_fc: Decimal
    source_base: Decimal
    prior_funding: Decimal
    rate: Decimal | None
    batch_funding: Decimal = ZERO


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

    def active_allocated_base(self, purchase_invoice_id: uuid.UUID) -> Decimal:
        """Booked base already released from one purchase invoice (32C D-C3).

        The base twin of :meth:`active_allocated_amount`: purchase invoices
        have no credit-note or write-off reductions, so live allocation
        base is the whole of what has been released.
        """
        total = self._session.execute(
            select(func.coalesce(func.sum(PaymentAllocation.amount_base), ZERO)).where(
                PaymentAllocation.purchase_invoice_id == purchase_invoice_id,
                PaymentAllocation.status == "ACTIVE",
            )
        ).scalar_one()
        return round_line_money(Decimal(str(total)))

    def _released_bases(
        self,
        prepared: Sequence[Any],
        *,
        sales: bool,
    ) -> builtins.list[Decimal]:
        """Booked base each prepared allocation releases from its invoice.

        Every row converts at the invoice's own header rate (rule A,
        FX-02) except the one that settles the invoice: that row takes the
        exact remainder, ``grand_total_base`` less everything already
        released, so a fully settled invoice's rows sum to its header
        twin to the penny and no base leaks into the control account (32C
        D-C3, section 8 invariant 1). Computed before any row of the batch
        is written, so the queries see pre-batch state.
        """
        if not prepared:
            return []
        currency_service = DocumentCurrencyService(self._session)
        remaining: dict[uuid.UUID, Decimal] = {}
        prior_base: dict[uuid.UUID, Decimal] = {}
        header_base: dict[uuid.UUID, Decimal | None] = {}
        batch_base: dict[uuid.UUID, Decimal] = {}
        for item in prepared:
            invoice = _allocation_invoice(item)
            if invoice.id in remaining:
                continue
            remaining[invoice.id] = (
                sales_open_balance(self._session, invoice) if sales else self.open_balance(invoice)
            )
            prior_base[invoice.id] = (
                released_base(self._session, invoice)
                if sales
                else self.active_allocated_base(invoice.id)
            )
            header_base[invoice.id] = invoice.grand_total_base
            batch_base[invoice.id] = ZERO
        released: builtins.list[Decimal] = []
        for item in prepared:
            invoice = _allocation_invoice(item)
            remaining[invoice.id] = round_line_money(remaining[invoice.id] - item.amount)
            header = header_base[invoice.id]
            if remaining[invoice.id] <= ZERO and header is not None:
                value = round_line_money(header - prior_base[invoice.id] - batch_base[invoice.id])
            else:
                value = currency_service.base_amount(item.amount, invoice.exchange_rate)
            batch_base[invoice.id] += value
            released.append(value)
        return released

    def _cash_funding_bases(
        self,
        prepared: Sequence[Any],
        currency_service: DocumentCurrencyService,
        *,
        payment_rate: Decimal | None,
        payment_amount_base: Decimal,
        unallocated: Decimal,
    ) -> tuple[dict[int, Decimal], Decimal]:
        """Base the payment's cash funds, plus the credit's own base (D-C4).

        Each cash row converts at the payment's rate; the residual of the
        source lands on its last row — the party credit when something is
        unallocated, otherwise the final allocation — so
        ``Σ funding_base + credit base == payment.amount_base`` exactly
        for any rate (32C D-C4).
        """
        credit_base = (
            currency_service.base_amount(unallocated, payment_rate) if unallocated > ZERO else ZERO
        )
        cash_indexes = [index for index, item in enumerate(prepared) if _is_cash_allocation(item)]
        bases: dict[int, Decimal] = {}
        running = ZERO
        for position, index in enumerate(cash_indexes):
            if position == len(cash_indexes) - 1:
                value = round_line_money(payment_amount_base - credit_base - running)
            else:
                value = currency_service.base_amount(prepared[index].amount, payment_rate)
            running += value
            bases[index] = value
        return bases, credit_base

    def _active_credit_funding_base(self, party_credit_id: uuid.UUID) -> Decimal:
        """Funding base already consumed from one party credit (32C D-C4)."""
        total = self._session.execute(
            select(func.coalesce(func.sum(PaymentAllocation.funding_base), ZERO)).where(
                PaymentAllocation.party_credit_id == party_credit_id,
                PaymentAllocation.status == "ACTIVE",
            )
        ).scalar_one()
        return round_line_money(Decimal(str(total)))

    def _active_debit_note_funding_base(self, debit_note_id: uuid.UUID) -> Decimal:
        """Funding base already consumed from one debit note (32C D-C4)."""
        total = self._session.execute(
            select(func.coalesce(func.sum(PaymentAllocation.funding_base), ZERO)).where(
                PaymentAllocation.debit_note_id == debit_note_id,
                PaymentAllocation.source_type == "DEBIT_NOTE",
                PaymentAllocation.status == "ACTIVE",
            )
        ).scalar_one()
        return round_line_money(Decimal(str(total)))

    def _standalone_allocation_bases(
        self,
        amount: Decimal,
        invoice: Any,
        *,
        source: PartyCredit | DebitNote,
        sales: bool,
    ) -> tuple[Decimal, Decimal]:
        """Both base sides of one no-cash allocation (32C D-C2/D-C3/D-C4).

        The released side converts at the invoice's own header rate and,
        when this allocation settles the invoice, takes the exact remaining
        booked base so the invoice's live rows sum to ``grand_total_base``.
        The funding side converts at the source's frozen origin rate and,
        when this allocation exhausts the source, takes its residual base so
        the source's consumed base sums to its ``amount_base`` /
        ``grand_total_base`` exactly. At rate 1 both are the document amount.
        """
        currency_service = DocumentCurrencyService(self._session)
        if sales:
            open_balance = sales_open_balance(self._session, invoice)
            prior_released = released_base(self._session, invoice)
        else:
            open_balance = self.open_balance(invoice)
            prior_released = self.active_allocated_base(invoice.id)
        header_base = invoice.grand_total_base
        if round_line_money(open_balance - amount) <= ZERO and header_base is not None:
            released = round_line_money(header_base - prior_released)
        else:
            released = currency_service.base_amount(amount, invoice.exchange_rate)
        if isinstance(source, PartyCredit):
            remaining_fc = round_line_money(source.amount - source.applied_amount)
            source_base = source.amount_base
            prior_funding = self._active_credit_funding_base(source.id)
        else:
            remaining_fc = self.debit_note_remaining(source)
            source_base = source.grand_total_base
            prior_funding = self._active_debit_note_funding_base(source.id)
        if round_line_money(remaining_fc - amount) <= ZERO:
            funding = round_line_money(source_base - prior_funding)
        else:
            funding = currency_service.base_amount(amount, source.exchange_rate)
        return released, funding

    def _source_funding_bases(
        self,
        prepared: Sequence[Any],
        currency_service: DocumentCurrencyService,
    ) -> dict[int, Decimal]:
        """Funding base for each no-cash row in a payment batch (D-C4/D-C7).

        Each row converts at its source's frozen rate; the residual base of
        a credit or debit note lands on the last row that consumes it, so
        ``Σ funding_base`` equals the source's ``amount_base`` /
        ``grand_total_base`` exactly. Computed before any row of the batch is
        written, so the queries see pre-batch state.
        """
        bases: dict[int, Decimal] = {}
        credit_states: dict[uuid.UUID, _SourceFundingState] = {}
        note_states: dict[uuid.UUID, _SourceFundingState] = {}
        for index, item in enumerate(prepared):
            if _is_cash_allocation(item):
                continue
            credit = item.party_credit
            note = getattr(item, "debit_note", None)
            if credit is not None:
                state = credit_states.get(credit.id)
                if state is None:
                    state = _SourceFundingState(
                        remaining_fc=round_line_money(credit.amount - credit.applied_amount),
                        source_base=credit.amount_base,
                        prior_funding=self._active_credit_funding_base(credit.id),
                        rate=credit.exchange_rate,
                    )
                    credit_states[credit.id] = state
            else:
                assert note is not None
                state = note_states.get(note.id)
                if state is None:
                    state = _SourceFundingState(
                        remaining_fc=self.debit_note_remaining(note),
                        source_base=note.grand_total_base,
                        prior_funding=self._active_debit_note_funding_base(note.id),
                        rate=note.exchange_rate,
                    )
                    note_states[note.id] = state
            remaining_after = round_line_money(state.remaining_fc - item.amount)
            if remaining_after <= ZERO:
                value = round_line_money(
                    state.source_base - state.prior_funding - state.batch_funding
                )
            else:
                value = currency_service.base_amount(item.amount, state.rate)
            state.remaining_fc = remaining_after
            state.batch_funding = round_line_money(state.batch_funding + value)
            bases[index] = value
        return bases

    def _post_standalone_allocation_fx(
        self,
        actor: str | ActorContext,
        *,
        allocation_id: uuid.UUID,
        invoice: Any,
        sales: bool,
        released_base: Decimal,
        funding_base: Decimal,
        description: str,
        on_date: date,
        request_id: str | None = None,
    ) -> JournalEntry | None:
        """Post the FX-only journal for one no-cash allocation (32C D-C6).

        The control side moves by the difference between the source's frozen
        base and the booked base released, aggregated per (account,
        dimensions), with ``FX_REALISED`` as the contra. Nothing posts when
        the difference is zero, so sterling behaviour stays unchanged.
        """
        difference = round_line_money(released_base - funding_base)
        if difference == ZERO:
            return None
        determination = AccountDeterminationService(self._session)
        dimension_validation = DimensionValidationService(self._session)
        if sales:
            control_account = self._session.get(Account, invoice.ar_control_account_id)
            assert control_account is not None
        else:
            control_account = None
            if invoice.ap_control_account_id is not None:
                control_account = self._session.get(Account, invoice.ap_control_account_id)
            if control_account is None:
                resolved = determination.resolve(
                    ResolutionContext(
                        transaction_type=_TRANSACTION_TYPE,
                        role="AP_CONTROL",
                        supplier_id=invoice.supplier_id,
                        on_date=on_date,
                    )
                )
                assert resolved.account is not None
                control_account = resolved.account
        account_type = control_account.account_type
        amounts: dict[tuple[tuple[str, str], ...], Decimal] = {}
        dimensions_by_key: dict[tuple[tuple[str, str], ...], dict[str, str]] = {}

        def add_signed(dimensions: dict[str, str], amount: Decimal) -> None:
            if amount == ZERO:
                return
            filtered = dimension_validation.filter_applicable_map(
                dimensions, account_type=account_type
            )
            key = dimension_map_key(filtered)
            dimensions_by_key.setdefault(key, filtered)
            amounts[key] = round_line_money(amounts.get(key, ZERO) + amount)

        share_fn = sales_invoice_dimension_shares if sales else purchase_invoice_dimension_shares
        if sales:
            for dimensions, share in share_fn(self._session, invoice, released_base):
                add_signed(dimensions, -share)
            for dimensions, share in share_fn(self._session, invoice, funding_base):
                add_signed(dimensions, share)
        else:
            for dimensions, share in share_fn(self._session, invoice, released_base):
                add_signed(dimensions, share)
            for dimensions, share in share_fn(self._session, invoice, funding_base):
                add_signed(dimensions, -share)
        journal_lines: builtins.list[dict[str, Any]] = []
        for key in sorted(amounts):
            amount = amounts[key]
            if amount == ZERO:
                continue
            line_dimensions = dimensions_by_key[key]
            journal_lines.append(
                {
                    "account_id": control_account.id,
                    "debit": amount if amount > ZERO else ZERO,
                    "credit": -amount if amount < ZERO else ZERO,
                    "description": description,
                    "dimensions": dict(line_dimensions) if line_dimensions else None,
                }
            )
        journal_lines.append(
            _fx_realised_line(
                determination,
                on_date=on_date,
                description=description,
                fx=difference,
                debit_positive=sales,
            )
        )
        return JournalPostingService(self._session).post(
            actor,
            journal_lines,
            on_date,
            description,
            accounting_date=on_date,
            source={
                "source_type": ALLOCATION_FX_SOURCE_TYPE,
                "source_id": f"{allocation_id}:{uuid.uuid4()}",
            },
            today=on_date,
            request_id=request_id,
            allow_control=True,
            allow_system=True,
        )

    def _reverse_allocation_fx_journals(
        self,
        actor: str | ActorContext,
        allocation_id: uuid.UUID,
        *,
        description: str,
        request_id: str | None = None,
        today: date | None = None,
    ) -> builtins.list[JournalEntry]:
        """Reverse every posted FX journal belonging to one allocation row.

        D-C11: the reversal is the mirror image of the original entry and is
        never re-measured at the reversal date. An allocation row that merged
        several applications may own several FX journals; each is reversed.
        """
        journals = builtins.list(
            self._session.execute(
                select(JournalEntry)
                .where(
                    JournalEntry.source_type == ALLOCATION_FX_SOURCE_TYPE,
                    JournalEntry.source_id.like(f"{allocation_id}:%"),
                    JournalEntry.status == "POSTED",
                )
                .order_by(JournalEntry.created_at, JournalEntry.id)
            )
            .scalars()
            .all()
        )
        posting = JournalPostingService(self._session)
        return [
            posting.reverse(
                actor,
                journal.id,
                description=description,
                today=today,
                request_id=request_id,
            )
            for journal in journals
        ]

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
        currency_code: str = "GBP",
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
    ) -> Payment:
        """Post one supplier payment atomically (Dr AP / Cr Bank).

        ``source_type``/``source_document_type``/``source_document_id`` are
        additive stamps (feature 24, ADR-0017 addendum): they default to
        the manual-entry lineage (``MANUAL_ENTRY``/``SUPPLIER``/<supplier
        id>) so existing callers are unchanged, while a payment run stamps
        ``PAYMENT_RUN`` with the run as its source document.

        Slice 4 (32C D-C1): the payment carries a currency whose rate is
        resolved at the date ``_resolve_cash_date`` posts to, and the
        journal is built from the base twins — identical to today's entry
        while every rate is 1.
        """

        login, _user_id = _actor_parts(self._session, actor)
        currency_service = DocumentCurrencyService(self._session)
        requested_currency = _requested_payment_currency(
            currency_service,
            currency_code,
            explicit_rate=exchange_rate is not None or rate_source is not None,
        )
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
            allocations or [],
            supplier_id=supplier_id,
            login=login,
            currency_code=requested_currency,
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
            currency_code=requested_currency,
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
        # 32C section 5: the one write path for the four currency fields —
        # the rate resolves at the date _resolve_cash_date posts to (D-C1),
        # never at today and never at the document date when the close
        # moved the posting. No separate audit action: payment.posted
        # carries the rate fields (section 10), so audit stays None.
        currency_service.apply(
            actor=actor,
            document=payment,
            currency_code=requested_currency,
            document_date=resolved_date.accounting_date,
            exchange_rate=exchange_rate,
            rate_source=rate_source,
            forward_contract_ref=forward_contract_ref,
            request_id=request_id,
            audit=None,
        )
        # D-C1: the base twin of the cash amount, frozen at posting.
        payment.amount_base = currency_service.base_amount(cash_amount, payment.exchange_rate)
        # The row joins the session only once its rate and base twin are
        # set: any query inside resolution would autoflush a partial row.
        self._session.add(payment)
        self._session.flush()

        # D-C3/D-C4: both base sides of every allocation, computed before
        # any row is written so the state the queries see is pre-batch.
        released_bases = self._released_bases(prepared, sales=False)
        cash_funding_bases, credit_base = self._cash_funding_bases(
            prepared,
            currency_service,
            payment_rate=payment.exchange_rate,
            payment_amount_base=payment.amount_base,
            unallocated=unallocated,
        )
        funding_bases = {
            **cash_funding_bases,
            **self._source_funding_bases(prepared, currency_service),
        }

        touched: dict[uuid.UUID, PurchaseInvoice] = {}
        for index, item in enumerate(prepared):
            funding = funding_bases.get(index, released_bases[index])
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
                    # 32C D-C2: cash rows carry the payment's own funding
                    # base; credit- and debit-note rows carry the source's
                    # frozen base (D-C7) under the same remainder rule.
                    amount_base=released_bases[index],
                    funding_base=funding,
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
        # DIM-05: AP debits carry each cash allocation's invoice-line
        # dimension shares (PARTY_CREDIT-sourced portions post no journal,
        # as before); the unallocated remainder carries no map. Bank credits
        # mirror those shares amount-for-amount while every rate is 1, and
        # carry the payment's own base instead once rates differ (32C D-C5);
        # each side keeps only dimensions applicable to its account type
        # (DIM-03).
        dimension_validation = DimensionValidationService(self._session)
        ap_account_type = ap.account.account_type
        bank_account_type = bank_gl.account_type
        ap_by_key: dict[tuple[tuple[str, str], ...], Decimal] = {}
        bank_by_key: dict[tuple[tuple[str, str], ...], Decimal] = {}
        ap_dimensions_by_key: dict[tuple[tuple[str, str], ...], dict[str, str]] = {}
        bank_dimensions_by_key: dict[tuple[tuple[str, str], ...], dict[str, str]] = {}

        def add_control(dimensions: dict[str, str], amount: Decimal) -> None:
            if amount == 0:
                return
            ap_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=ap_account_type
            )
            ap_key = dimension_map_key(ap_dimensions)
            ap_dimensions_by_key.setdefault(ap_key, ap_dimensions)
            ap_by_key[ap_key] = ap_by_key.get(ap_key, ZERO) + amount

        def add_bank(dimensions: dict[str, str], amount: Decimal) -> None:
            if amount == 0:
                return
            bank_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=bank_account_type
            )
            bank_key = dimension_map_key(bank_dimensions)
            bank_dimensions_by_key.setdefault(bank_key, bank_dimensions)
            bank_by_key[bank_key] = bank_by_key.get(bank_key, ZERO) + amount

        # 32C D-C5/D-C6: the control side releases booked base, cash spends
        # the payment's own base and no-cash rows consume their source's
        # frozen base; every difference is the realised exchange difference
        # on 5730. At rate 1 every side is the document amount and no FX
        # line exists.
        for index, item in enumerate(prepared):
            released = released_bases[index]
            funding = funding_bases.get(index, released_bases[index])
            if not _is_cash_allocation(item):
                # D-C6 AP mirror: credit moves by released, the source's
                # credit balance leaves by its frozen funding base.
                for share_dimensions, share_amount in purchase_invoice_dimension_shares(
                    self._session, item.purchase_invoice, released
                ):
                    add_control(share_dimensions, share_amount)
                for share_dimensions, share_amount in purchase_invoice_dimension_shares(
                    self._session, item.purchase_invoice, funding
                ):
                    add_control(share_dimensions, -share_amount)
                continue
            if funding == released:
                for share_dimensions, share_amount in purchase_invoice_dimension_shares(
                    self._session, item.purchase_invoice, released
                ):
                    add_control(share_dimensions, share_amount)
                    add_bank(share_dimensions, share_amount)
            else:
                for share_dimensions, share_amount in purchase_invoice_dimension_shares(
                    self._session, item.purchase_invoice, released
                ):
                    add_control(share_dimensions, share_amount)
                for share_dimensions, share_amount in purchase_invoice_dimension_shares(
                    self._session, item.purchase_invoice, funding
                ):
                    add_bank(share_dimensions, share_amount)
        if unallocated > 0:
            add_control({}, credit_base)
            add_bank({}, credit_base)
        payment_journal_lines: builtins.list[dict[str, Any]] = []
        for key in sorted(ap_by_key):
            amount = ap_by_key[key]
            if amount == ZERO:
                continue
            line_dimensions = ap_dimensions_by_key[key]
            payment_journal_lines.append(
                {
                    "account_id": ap.account.id,
                    "debit": amount if amount > ZERO else ZERO,
                    "credit": -amount if amount < ZERO else ZERO,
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
        # 32C D-C5 supplier mirror: control debits exceed the bank's base
        # spend when the booked payable cost less sterling to settle — a
        # gain credited to FX_REALISED (and a debit when it cost more).
        fx = round_line_money(sum(ap_by_key.values(), ZERO) - sum(bank_by_key.values(), ZERO))
        if fx != ZERO:
            payment_journal_lines.append(
                _fx_realised_line(
                    determination,
                    on_date=effective_document_date,
                    description=description,
                    fx=fx,
                )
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
                # 32C D-C7: the credit is born base-valued at the origin
                # payment's frozen rate; the residual base of the cash
                # lands here (D-C4).
                currency_code=payment.currency_code,
                exchange_rate=payment.exchange_rate,
                amount_base=credit_base,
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
                "amount_base": str(payment.amount_base),
                "currency_code": payment.currency_code,
                "exchange_rate": (
                    str(payment.exchange_rate) if payment.exchange_rate is not None else None
                ),
                "rate_source": payment.rate_source,
                "forward_contract_ref": payment.forward_contract_ref,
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
        currency_code: str = "GBP",
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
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

        Slice 4 (32C D-C5): the bank spends the receipt's own base, the
        control releases booked base, and the difference posts to
        ``FX_REALISED`` — a no-op while every rate is 1.
        """
        login, _user_id = _actor_parts(self._session, actor)
        currency_service = DocumentCurrencyService(self._session)
        requested_currency = _requested_payment_currency(
            currency_service,
            currency_code,
            explicit_rate=exchange_rate is not None or rate_source is not None,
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

        prepared = self._prepare_sales_allocations(
            allocations or [], customer_id=customer_id, currency_code=requested_currency
        )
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
            currency_code=requested_currency,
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
        # 32C section 5: the one write path for the four currency fields,
        # resolved at the date the receipt posts to (D-C1); the
        # payment.receipt_posted payload carries the rate fields, so audit
        # stays None here.
        currency_service.apply(
            actor=actor,
            document=payment,
            currency_code=requested_currency,
            document_date=resolved_date.accounting_date,
            exchange_rate=exchange_rate,
            rate_source=rate_source,
            forward_contract_ref=forward_contract_ref,
            request_id=request_id,
            audit=None,
        )
        # D-C1: the base twin of the cash amount, frozen at posting.
        payment.amount_base = currency_service.base_amount(cash_amount, payment.exchange_rate)
        # The row joins the session only once its rate and base twin are
        # set: any query inside resolution would autoflush a partial row.
        self._session.add(payment)
        self._session.flush()

        # D-C3/D-C4: both base sides of every allocation, computed before
        # any row is written so the state the queries see is pre-batch.
        released_bases = self._released_bases(prepared, sales=True)
        cash_funding_bases, credit_base = self._cash_funding_bases(
            prepared,
            currency_service,
            payment_rate=payment.exchange_rate,
            payment_amount_base=payment.amount_base,
            unallocated=unallocated,
        )
        funding_bases = {
            **cash_funding_bases,
            **self._source_funding_bases(prepared, currency_service),
        }

        touched: dict[uuid.UUID, SalesInvoice] = {}
        for index, item in enumerate(prepared):
            self._session.add(
                PaymentAllocation(
                    payment_id=payment.id,
                    party_credit_id=item.party_credit.id if item.party_credit else None,
                    purchase_invoice_id=None,
                    sales_invoice_id=item.sales_invoice.id,
                    source_type="PARTY_CREDIT" if item.party_credit else "CASH",
                    amount=item.amount,
                    # 32C D-C2: cash rows carry the receipt's own funding
                    # base; credit-sourced rows carry the credit's frozen
                    # base (D-C7) under the same remainder rule.
                    amount_base=released_bases[index],
                    funding_base=funding_bases.get(index, released_bases[index]),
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
        # control with no map. Bank debits mirror those shares map-for-map
        # while every rate is 1, and carry the receipt's own base once the
        # rates differ (32C D-C5).
        credits_by_key: dict[tuple[uuid.UUID, tuple[tuple[str, str], ...]], Decimal] = {}
        bank_by_key: dict[tuple[tuple[str, str], ...], Decimal] = {}
        credit_dimensions_by_key: dict[tuple[tuple[str, str], ...], dict[str, str]] = {}
        bank_dimensions_by_key: dict[tuple[tuple[str, str], ...], dict[str, str]] = {}
        dimension_validation = DimensionValidationService(self._session)
        bank_account_type = bank_gl.account_type
        ar_account_type_cache: dict[uuid.UUID, str] = {}

        def add_control(account_id: uuid.UUID, dimensions: dict[str, str], amount: Decimal) -> None:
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

        def add_bank(dimensions: dict[str, str], amount: Decimal) -> None:
            if amount == 0:
                return
            bank_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=bank_account_type
            )
            bank_key = dimension_map_key(bank_dimensions)
            bank_dimensions_by_key.setdefault(bank_key, bank_dimensions)
            bank_by_key[bank_key] = bank_by_key.get(bank_key, ZERO) + amount

        # 32C D-C5/D-C6: the control side releases booked base, cash receives
        # the receipt's own base and credit-sourced rows consume the credit's
        # frozen base; every difference is the realised exchange difference
        # on 5730.
        for index, item in enumerate(prepared):
            released = released_bases[index]
            funding = funding_bases.get(index, released_bases[index])
            if item.party_credit is not None:
                # D-C6 AR mirror: credit releases AR by the booked base and
                # consumes the credit's frozen base; only the difference posts.
                for share_dimensions, share_amount in sales_invoice_dimension_shares(
                    self._session, item.sales_invoice, released
                ):
                    add_control(
                        item.sales_invoice.ar_control_account_id, share_dimensions, share_amount
                    )
                for share_dimensions, share_amount in sales_invoice_dimension_shares(
                    self._session, item.sales_invoice, funding
                ):
                    add_control(
                        item.sales_invoice.ar_control_account_id, share_dimensions, -share_amount
                    )
                continue
            if funding == released:
                for share_dimensions, share_amount in sales_invoice_dimension_shares(
                    self._session, item.sales_invoice, released
                ):
                    add_control(
                        item.sales_invoice.ar_control_account_id, share_dimensions, share_amount
                    )
                    add_bank(share_dimensions, share_amount)
            else:
                for share_dimensions, share_amount in sales_invoice_dimension_shares(
                    self._session, item.sales_invoice, released
                ):
                    add_control(
                        item.sales_invoice.ar_control_account_id, share_dimensions, share_amount
                    )
                for share_dimensions, share_amount in sales_invoice_dimension_shares(
                    self._session, item.sales_invoice, funding
                ):
                    add_bank(share_dimensions, share_amount)
        if unallocated > 0:
            add_control(ar.account.id, {}, credit_base)
            add_bank({}, credit_base)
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
            amount = credits_by_key[(account_id, key)]
            if amount == ZERO:
                continue
            line_dimensions = credit_dimensions_by_key[key]
            journal_lines.append(
                {
                    "account_id": account_id,
                    "debit": -amount if amount < ZERO else ZERO,
                    "credit": amount if amount > ZERO else ZERO,
                    "description": description,
                    "dimensions": dict(line_dimensions) if line_dimensions else None,
                }
            )
        # 32C D-C5: the control's booked base exceeds the cash received in
        # base when the euro fell between invoice and receipt — a loss
        # debited to FX_REALISED (and a credit when it rose).
        fx = round_line_money(sum(credits_by_key.values(), ZERO) - sum(bank_by_key.values(), ZERO))
        if fx != ZERO:
            journal_lines.append(
                _fx_realised_line(
                    determination,
                    on_date=effective_document_date,
                    description=description,
                    fx=fx,
                    debit_positive=True,
                )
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
                # 32C D-C7: born base-valued at the receipt's frozen rate.
                currency_code=payment.currency_code,
                exchange_rate=payment.exchange_rate,
                amount_base=credit_base,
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
                "amount_base": str(payment.amount_base),
                "currency_code": payment.currency_code,
                "exchange_rate": (
                    str(payment.exchange_rate) if payment.exchange_rate is not None else None
                ),
                "rate_source": payment.rate_source,
                "forward_contract_ref": payment.forward_contract_ref,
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
        allocation_fx_reversals: builtins.list[JournalEntry] = []
        for row in drawn_allocations:
            if row.payment_id is None:
                allocation_fx_reversals.extend(
                    self._reverse_allocation_fx_journals(
                        actor,
                        row.id,
                        description=(
                            f"Reversal of allocation FX for payment {payment.document_number}"
                        ),
                        request_id=request_id,
                        today=reversal_date,
                    )
                )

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
                "allocation_fx_reversal_journal_ids": [
                    str(journal.id) for journal in allocation_fx_reversals
                ],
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
        """Reconcile held supplier credit to one invoice (DEC-17, 32C D-C6).

        The credit already posted Dr AP at its origin payment, so applying
        it only now settles the invoice (DEC-17): the invoice status is
        derived from the new live allocation and no cash moves. When the
        credit's frozen base differs from the booked base released, the
        difference posts a two-line FX journal (D-C6-quiet at rate 1).
        """

        application_date = today or date.today()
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
        # 32C section 11 choke point two, and D-C9: a credit only settles
        # an invoice denominated in its own currency.
        currency_service = DocumentCurrencyService(self._session)
        currency_service.require_documents_base(invoice, credit)
        _require_allocation_currency(source_currency=credit.currency_code, invoice=invoice)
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
        amount_base, funding_base = self._standalone_allocation_bases(
            apply_amount, invoice, source=credit, sales=False
        )
        if existing is not None:
            existing.amount = round_line_money(existing.amount + apply_amount)
            existing.amount_base = round_line_money(existing.amount_base + amount_base)
            existing.funding_base = round_line_money(existing.funding_base + funding_base)
            existing.updated_by = login
            allocation = existing
        else:
            allocation = PaymentAllocation(
                payment_id=None,
                party_credit_id=credit.id,
                purchase_invoice_id=invoice.id,
                source_type="PARTY_CREDIT",
                amount=apply_amount,
                amount_base=amount_base,
                funding_base=funding_base,
                status="ACTIVE",
                created_by=login,
                updated_by=login,
            )
            self._session.add(allocation)
        self._session.flush()
        self._draw_credit(credit, apply_amount, login=login)
        self.refresh_invoice_status(invoice, login=login)
        self._session.flush()
        journal = self._post_standalone_allocation_fx(
            actor,
            allocation_id=allocation.id,
            invoice=invoice,
            sales=False,
            released_base=amount_base,
            funding_base=funding_base,
            description=f"Supplier credit applied to invoice {invoice.document_number}",
            on_date=application_date,
            request_id=request_id,
        )
        self._audit.record(
            actor=login,
            action="party_credit.applied",
            entity_type="party_credit",
            entity_id=str(credit.id),
            after={
                "purchase_invoice_id": str(invoice.id),
                "allocation_id": str(allocation.id),
                "amount": str(apply_amount),
                "amount_base": str(amount_base),
                "funding_base": str(funding_base),
                "applied_amount": str(credit.applied_amount),
                "remaining_amount": str(credit.remaining_amount),
                "status": credit.status,
                "invoice_status": invoice.status,
                "journal_entry_id": str(journal.id) if journal is not None else None,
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
        issued, so applying the note posts no new journal at rate 1 — it
        settles the linked invoice only now, reconciled to it (the mirror of
        ``apply_credit``). When the note's frozen base differs from the
        booked base released, the difference posts a two-line FX journal
        (32C D-C6). This is the stand-alone path a payment run uses for a
        zero-net supplier, where no cash payment is posted. Lock order
        mirrors ``_prepare_allocations``: the invoice row locks before the
        debit-note row.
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
        # 32C section 11 choke point two, and D-C9.
        currency_service = DocumentCurrencyService(self._session)
        currency_service.require_documents_base(invoice, note)
        _require_allocation_currency(source_currency=note.currency_code, invoice=invoice)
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
        amount_base, funding_base = self._standalone_allocation_bases(
            apply_amount, invoice, source=note, sales=False
        )
        if existing is not None:
            existing.amount = round_line_money(existing.amount + apply_amount)
            existing.amount_base = round_line_money(existing.amount_base + amount_base)
            existing.funding_base = round_line_money(existing.funding_base + funding_base)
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
                amount_base=amount_base,
                funding_base=funding_base,
                status="ACTIVE",
                created_by=login,
                updated_by=login,
            )
            self._session.add(allocation)
        self._session.flush()
        self.refresh_invoice_status(invoice, login=login)
        self._session.flush()
        journal = self._post_standalone_allocation_fx(
            actor,
            allocation_id=allocation.id,
            invoice=invoice,
            sales=False,
            released_base=amount_base,
            funding_base=funding_base,
            description=f"Debit note applied to invoice {invoice.document_number}",
            on_date=date.today(),
            request_id=request_id,
        )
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
                "amount_base": str(amount_base),
                "funding_base": str(funding_base),
                "applied_amount": str(applied_total),
                "remaining_amount": str(round_line_money(note.grand_total - applied_total)),
                "invoice_status": invoice.status,
                "journal_entry_id": str(journal.id) if journal is not None else None,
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
        reversal_journals = self._reverse_allocation_fx_journals(
            actor,
            allocation.id,
            description=f"Reversal of allocation FX for {allocation.source_type} allocation",
            request_id=request_id,
        )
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
                "amount_base": str(allocation.amount_base),
                "funding_base": str(allocation.funding_base),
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
                "reversal_journal_entry_ids": [str(journal.id) for journal in reversal_journals],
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
        invoice through the sales derivation. When the credit's frozen base
        differs from the booked base released, the difference posts a
        two-line FX journal (32C D-C6).
        """

        application_date = today or date.today()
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
        # 32C section 11 choke point two, and D-C9 (AR mirror).
        currency_service = DocumentCurrencyService(self._session)
        currency_service.require_documents_base(invoice, credit)
        _require_allocation_currency(source_currency=credit.currency_code, invoice=invoice)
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
        amount_base, funding_base = self._standalone_allocation_bases(
            apply_amount, invoice, source=credit, sales=True
        )
        if existing is not None:
            existing.amount = round_line_money(existing.amount + apply_amount)
            existing.amount_base = round_line_money(existing.amount_base + amount_base)
            existing.funding_base = round_line_money(existing.funding_base + funding_base)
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
                amount_base=amount_base,
                funding_base=funding_base,
                status="ACTIVE",
                created_by=login,
                updated_by=login,
            )
            self._session.add(allocation)
        self._session.flush()
        self._draw_credit(credit, apply_amount, login=login)
        refresh_sales_invoice_status(self._session, invoice, login=login)
        self._session.flush()
        journal = self._post_standalone_allocation_fx(
            actor,
            allocation_id=allocation.id,
            invoice=invoice,
            sales=True,
            released_base=amount_base,
            funding_base=funding_base,
            description=f"Customer credit applied to invoice {invoice.document_number}",
            on_date=application_date,
            request_id=request_id,
        )
        self._audit.record(
            actor=login,
            action="party_credit.applied",
            entity_type="party_credit",
            entity_id=str(credit.id),
            after={
                "sales_invoice_id": str(invoice.id),
                "allocation_id": str(allocation.id),
                "amount": str(apply_amount),
                "amount_base": str(amount_base),
                "funding_base": str(funding_base),
                "applied_amount": str(credit.applied_amount),
                "remaining_amount": str(credit.remaining_amount),
                "status": credit.status,
                "invoice_status": invoice.status,
                "journal_entry_id": str(journal.id) if journal is not None else None,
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
        currency_code: str,
    ) -> builtins.list[_PreparedAllocation]:
        if not allocations:
            return []
        currency_service = DocumentCurrencyService(self._session)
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
            # 32C section 11 choke point two (flag off: no non-base document
            # in an allocation input) and D-C9 (flag on: no allocation may
            # cross currencies).
            currency_service.require_documents_base(invoice, credit, note)
            if credit is not None:
                source_currency = credit.currency_code
            elif note is not None:
                source_currency = note.currency_code
            else:
                source_currency = currency_code
            _require_allocation_currency(source_currency=source_currency, invoice=invoice)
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
        currency_code: str,
    ) -> builtins.list[_PreparedSalesAllocation]:
        """Merge and bound receipt allocations against open AR (R2R-31)."""
        if not allocations:
            return []
        currency_service = DocumentCurrencyService(self._session)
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
            invoice = invoices[invoice_id]
            # 32C section 11 choke point two and D-C9, AR side.
            currency_service.require_documents_base(invoice, credit)
            _require_allocation_currency(
                source_currency=credit.currency_code if credit is not None else currency_code,
                invoice=invoice,
            )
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
