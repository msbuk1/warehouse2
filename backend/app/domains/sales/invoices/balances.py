"""Sales-invoice balance derivation: the one calculation (R2R-13/18/32/82).

An ``INVOICE``'s open balance is its gross total less every live
reduction: receipt allocations (shared payment aggregate, feature 12/17),
credit-note applications to it (R2R-18) and write-off allocations
(R2R-82/83). ``refresh_sales_invoice_status`` is the single writer of the
derived ``ISSUED``/``PARTIALLY_PAID``/``PAID``/``WRITTEN_OFF`` status;
``VOID`` and credit-note documents are never derived here (credit notes
carry no payable balance of their own — their effect lands on the
original invoice and on customer credit).

The payment service calls these helpers for the AR side exactly as it
derives purchase-invoice status itself for the AP side, so the two
derivations stay consistent by construction.
"""

from __future__ import annotations

import uuid
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.domains.finance.payments.models import PartyCredit, PaymentAllocation
from app.domains.platform.money import ZERO, round_line_money
from app.domains.sales.invoices.models import SalesInvoice, WriteOffAllocation


def payment_allocated_amount(session: Session, sales_invoice_id: uuid.UUID) -> Decimal:
    """Live receipt allocations against one sales invoice (both sources)."""
    total = session.execute(
        select(func.coalesce(func.sum(PaymentAllocation.amount), ZERO)).where(
            PaymentAllocation.sales_invoice_id == sales_invoice_id,
            PaymentAllocation.status == "ACTIVE",
        )
    ).scalar_one()
    return round_line_money(Decimal(str(total)))


def credit_applied_amount(session: Session, original_invoice_id: uuid.UUID) -> Decimal:
    """Live credit-note applications reducing this invoice (R2R-18)."""
    total = session.execute(
        select(func.coalesce(func.sum(SalesInvoice.applied_amount), ZERO)).where(
            SalesInvoice.original_invoice_id == original_invoice_id,
            SalesInvoice.invoice_type == "CREDIT_NOTE",
            SalesInvoice.status != "VOID",
        )
    ).scalar_one()
    return round_line_money(Decimal(str(total)))


def writeoff_amount(session: Session, sales_invoice_id: uuid.UUID) -> Decimal:
    """Live write-off allocations against one sales invoice (R2R-82)."""
    total = session.execute(
        select(func.coalesce(func.sum(WriteOffAllocation.amount), ZERO)).where(
            WriteOffAllocation.sales_invoice_id == sales_invoice_id,
            WriteOffAllocation.status == "ACTIVE",
        )
    ).scalar_one()
    return round_line_money(Decimal(str(total)))


def open_balance(session: Session, invoice: SalesInvoice) -> Decimal:
    """Gross less live allocations, credit applications and write-offs."""
    reductions = (
        payment_allocated_amount(session, invoice.id)
        + credit_applied_amount(session, invoice.id)
        + writeoff_amount(session, invoice.id)
    )
    return round_line_money(invoice.grand_total - reductions)


def released_base(session: Session, invoice: SalesInvoice) -> Decimal:
    """Booked base already released from this invoice (32C section 8).

    The base twin of :func:`paid_amount`: live allocation base, plus
    credit-note applied base, plus live write-off base. Slice 4's
    remainder rule (D-C3) subtracts this from the header twin so the last
    allocation that settles an invoice releases exactly the rest of the
    booked value, to the penny.
    """
    allocation_base = session.execute(
        select(func.coalesce(func.sum(PaymentAllocation.amount_base), ZERO)).where(
            PaymentAllocation.sales_invoice_id == invoice.id,
            PaymentAllocation.status == "ACTIVE",
        )
    ).scalar_one()
    credit_base = session.execute(
        select(func.coalesce(func.sum(SalesInvoice.applied_amount_base), ZERO)).where(
            SalesInvoice.original_invoice_id == invoice.id,
            SalesInvoice.invoice_type == "CREDIT_NOTE",
            SalesInvoice.status != "VOID",
        )
    ).scalar_one()
    writeoff_base = session.execute(
        select(func.coalesce(func.sum(WriteOffAllocation.amount_base), ZERO)).where(
            WriteOffAllocation.sales_invoice_id == invoice.id,
            WriteOffAllocation.status == "ACTIVE",
        )
    ).scalar_one()
    return round_line_money(
        Decimal(str(allocation_base)) + Decimal(str(credit_base)) + Decimal(str(writeoff_base))
    )


def paid_amount(session: Session, invoice: SalesInvoice) -> Decimal:
    """Total live reductions (receipts + credits applied + write-offs)."""
    return round_line_money(invoice.grand_total - open_balance(session, invoice))


def refresh_sales_invoice_status(session: Session, invoice: SalesInvoice, *, login: str) -> None:
    """Derive and store the invoice status from its live reductions.

    ``PAID`` when the balance is zero or less, ``PARTIALLY_PAID`` when some
    reduction is live and a balance remains, else back to ``ISSUED``.
    ``WRITTEN_OFF`` is terminal while the write-off is live (it is only
    reached when the balance is fully written off and unwinds on reversal
    through this same derivation). VOID invoices and credit notes are
    never touched.
    """
    if invoice.status == "VOID" or invoice.invoice_type != "INVOICE":
        return
    balance = open_balance(session, invoice)
    if balance <= 0:
        # WRITTEN_OFF is set by WriteOffService when a write-off covers
        # the whole then-open balance (R2R-83); the derivation keeps it
        # sticky while the write-off is live and the balance stays covered,
        # and falls back to PAID for balances cleared any other way.
        if invoice.status == "WRITTEN_OFF" and writeoff_amount(session, invoice.id) > 0:
            derived = "WRITTEN_OFF"
        else:
            derived = "PAID"
    elif paid_amount(session, invoice) > 0:
        derived = "PARTIALLY_PAID"
    else:
        derived = "ISSUED"
    if derived != invoice.status:
        invoice.status = derived
        invoice.version += 1
        invoice.updated_by = login
    session.flush()


def customer_unpaid_total(session: Session, customer_id: uuid.UUID) -> Decimal:
    """Open balances of a customer's live invoices (credit port side)."""
    invoices = list(
        session.execute(
            select(SalesInvoice).where(
                SalesInvoice.customer_id == customer_id,
                SalesInvoice.invoice_type == "INVOICE",
                SalesInvoice.status.in_(("ISSUED", "PARTIALLY_PAID")),
            )
        )
        .scalars()
        .all()
    )
    total = ZERO
    for invoice in invoices:
        balance = open_balance(session, invoice)
        if balance > 0:
            total += balance
    return round_line_money(total)


def customer_unapplied_credit_total(session: Session, customer_id: uuid.UUID) -> Decimal:
    """Unapplied customer credit held on account (DEC-17)."""
    total = session.execute(
        select(
            func.coalesce(func.sum(PartyCredit.amount - PartyCredit.applied_amount), ZERO)
        ).where(
            PartyCredit.customer_id == customer_id,
            PartyCredit.party_type == "CUSTOMER",
            PartyCredit.status == "OPEN",
        )
    ).scalar_one()
    return round_line_money(Decimal(str(total)))


def live_sales_allocation_exists(session: Session, sales_invoice_id: uuid.UUID) -> bool:
    """Whether any ACTIVE receipt allocation sits on a sales invoice."""
    return (
        session.execute(
            select(PaymentAllocation.id).where(
                PaymentAllocation.sales_invoice_id == sales_invoice_id,
                PaymentAllocation.status == "ACTIVE",
            )
        ).scalar_one_or_none()
        is not None
    )


__all__ = [
    "credit_applied_amount",
    "customer_unapplied_credit_total",
    "customer_unpaid_total",
    "live_sales_allocation_exists",
    "open_balance",
    "paid_amount",
    "payment_allocated_amount",
    "refresh_sales_invoice_status",
    "released_base",
    "writeoff_amount",
]
