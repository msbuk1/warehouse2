"""VAT return service (feature 21, R2R-39/40/62/81).

UK boxes from stored document amounts only (line VAT is rounded per
line at entry, R2R-40; nothing is recomputed from percentages here):

- Population by ``document_date`` in [from, to], ``is_opening = false``
  (opening VAT was declared before cutover, R2R-62), VOID excluded.
- Sales invoices (``INVOICE``): Box 1 += stored line VAT plus the stored
  header ``charge_vat_total``. Credit notes (``CREDIT_NOTE``) subtract the
  same measures in their issue period.
- Box 6/7 nets: line nets gated to VatCode categories standard/reduced/
  zero (a null ``vat_code_id`` counts as included; exempt/outside-scope
  are excluded). Charge nets are included only when the charge's
  ``vat_rate_pct IS NOT NULL`` (a stored 0 qualifies; null excludes) —
  this pin is applied uniformly to sales, credit-note and purchase
  charges.
- Purchase invoices: Box 4 += stored line VAT + header charge VAT;
  Box 7 as Box 6 mirrored.
- Debit notes are the SINGLE source for purchase-return VAT relief:
  POSTED ``DebitNote`` rows only (``vat_total`` stored; line nets
  category-gated). Purchase returns themselves are never summed, so a
  return and its debit note are counted exactly once.
- Box 2/3/5/8/9: Box2=0, Box3=Box1, Box5=Box3-Box4 (signed; negative is
  a repayment), Box8=0, Box9=0. Boxes 6/7 are whole pounds: the raw net
  truncated toward zero.

Filing due date: ``to_date`` + 1 calendar month (clamped to month end)
+ 7 days.

``compute_vat_return`` is a pure read (never commits); chunk 4's export
reuses the same result. Routes audit + commit (chunk-1 pattern).
"""

from __future__ import annotations

import calendar
import uuid
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import UnprocessableError
from app.domains.finance.ledger.models import VatCode
from app.domains.platform.money import ZERO, round_line_money
from app.domains.purchasing.invoices.models import PurchaseInvoice
from app.domains.purchasing.returns.models import DebitNote
from app.domains.sales.invoices.models import SalesInvoice

_INCLUDED_CATEGORIES = frozenset({"standard", "reduced", "zero"})


def filing_due_date(to_date: date) -> date:
    """One calendar month after ``to_date`` (clamped), plus 7 days."""
    month = to_date.month + 1
    year = to_date.year
    if month > 12:
        month = 1
        year += 1
    last_day = calendar.monthrange(year, month)[1]
    return date(year, month, min(to_date.day, last_day)) + timedelta(days=7)


@dataclass(frozen=True)
class VatReturnResult:
    """UK VAT return boxes plus the breakdown figures behind them."""

    from_date: date
    to_date: date
    due_date: date
    box1: Decimal
    box2: Decimal
    box3: Decimal
    box4: Decimal
    box5: Decimal
    box6: Decimal
    box7: Decimal
    box8: Decimal
    box9: Decimal
    is_repayment: bool
    box5_label: str
    sales_output_vat: Decimal
    credit_note_output_vat: Decimal
    purchase_input_vat: Decimal
    debit_note_input_vat: Decimal
    box6_net_raw: Decimal
    box7_net_raw: Decimal


def _category_map(session: Session) -> dict[uuid.UUID, str]:
    rows = session.execute(select(VatCode.id, VatCode.category)).all()
    return {row_id: category for row_id, category in rows}


def _net_included(vat_code_id: uuid.UUID | None, categories: dict[uuid.UUID, str]) -> bool:
    if vat_code_id is None:
        return True
    return categories.get(vat_code_id) in _INCLUDED_CATEGORIES


def _document_measures(
    *,
    lines: list[Any],
    charges: list[Any],
    charge_vat_total: Decimal,
    categories: dict[uuid.UUID, str],
) -> tuple[Decimal, Decimal]:
    """(stored VAT measure, gated net measure) for one invoice document."""
    vat_measure = charge_vat_total
    net_measure = ZERO
    for line in lines:
        vat_measure += line.vat_amount
        if _net_included(line.vat_code_id, categories):
            net_measure += line.net_amount
    for charge in charges:
        # Pin: charge nets count only when a VAT rate was stored (0 counts).
        if charge.vat_rate_pct is not None:
            net_measure += charge.effective_amount
    return round_line_money(vat_measure), round_line_money(net_measure)


def compute_vat_return(session: Session, from_date: date, to_date: date) -> VatReturnResult:
    """Compute the VAT return for [from_date, to_date] from stored amounts."""
    if from_date > to_date:
        raise UnprocessableError(
            "from_date must be on or before to_date.", details={"field": "from_date"}
        )
    categories = _category_map(session)

    sales_invoices = list(
        session.execute(
            select(SalesInvoice)
            .where(
                SalesInvoice.document_date.between(from_date, to_date),
                SalesInvoice.is_opening.is_(False),
                SalesInvoice.status != "VOID",
                SalesInvoice.invoice_type == "INVOICE",
            )
            .options(selectinload(SalesInvoice.lines), selectinload(SalesInvoice.charges))
        )
        .scalars()
        .all()
    )
    credit_notes = list(
        session.execute(
            select(SalesInvoice)
            .where(
                SalesInvoice.document_date.between(from_date, to_date),
                SalesInvoice.is_opening.is_(False),
                SalesInvoice.status != "VOID",
                SalesInvoice.invoice_type == "CREDIT_NOTE",
            )
            .options(selectinload(SalesInvoice.lines), selectinload(SalesInvoice.charges))
        )
        .scalars()
        .all()
    )
    purchase_invoices = list(
        session.execute(
            select(PurchaseInvoice)
            .where(
                PurchaseInvoice.document_date.between(from_date, to_date),
                PurchaseInvoice.is_opening.is_(False),
                PurchaseInvoice.status != "VOID",
            )
            .options(selectinload(PurchaseInvoice.lines), selectinload(PurchaseInvoice.charges))
        )
        .scalars()
        .all()
    )
    debit_notes = list(
        session.execute(
            select(DebitNote)
            .where(
                DebitNote.document_date.between(from_date, to_date),
                DebitNote.status == "POSTED",
            )
            .options(selectinload(DebitNote.lines))
        )
        .scalars()
        .all()
    )

    sales_output_vat = ZERO
    box6_sales = ZERO
    for sales_invoice in sales_invoices:
        vat_measure, net_measure = _document_measures(
            lines=list(sales_invoice.lines),
            charges=list(sales_invoice.charges),
            charge_vat_total=sales_invoice.charge_vat_total,
            categories=categories,
        )
        sales_output_vat += vat_measure
        box6_sales += net_measure

    credit_note_output_vat = ZERO
    box6_credit_notes = ZERO
    for credit_note in credit_notes:
        vat_measure, net_measure = _document_measures(
            lines=list(credit_note.lines),
            charges=list(credit_note.charges),
            charge_vat_total=credit_note.charge_vat_total,
            categories=categories,
        )
        credit_note_output_vat += vat_measure
        box6_credit_notes += net_measure

    purchase_input_vat = ZERO
    box7_purchases = ZERO
    for purchase_invoice in purchase_invoices:
        vat_measure, net_measure = _document_measures(
            lines=list(purchase_invoice.lines),
            charges=list(purchase_invoice.charges),
            charge_vat_total=purchase_invoice.charge_vat_total,
            categories=categories,
        )
        purchase_input_vat += vat_measure
        box7_purchases += net_measure

    # Single source for return relief: POSTED debit notes only.
    debit_note_input_vat = ZERO
    box7_debit_notes = ZERO
    for debit_note in debit_notes:
        debit_note_input_vat += debit_note.vat_total
        for line in debit_note.lines:
            if _net_included(line.vat_code_id, categories):
                box7_debit_notes += line.net_amount

    box1 = round_line_money(sales_output_vat - credit_note_output_vat)
    box4 = round_line_money(purchase_input_vat - debit_note_input_vat)
    box5 = round_line_money(box1 - box4)
    box6_net_raw = round_line_money(box6_sales - box6_credit_notes)
    box7_net_raw = round_line_money(box7_purchases - box7_debit_notes)
    return VatReturnResult(
        from_date=from_date,
        to_date=to_date,
        due_date=filing_due_date(to_date),
        box1=box1,
        box2=ZERO,
        box3=box1,
        box4=box4,
        box5=box5,
        box6=Decimal(int(box6_net_raw)),
        box7=Decimal(int(box7_net_raw)),
        box8=ZERO,
        box9=ZERO,
        is_repayment=box5 < 0,
        box5_label="REPAYMENT" if box5 < 0 else "PAYABLE",
        sales_output_vat=round_line_money(sales_output_vat),
        credit_note_output_vat=round_line_money(credit_note_output_vat),
        purchase_input_vat=round_line_money(purchase_input_vat),
        debit_note_input_vat=round_line_money(debit_note_input_vat),
        box6_net_raw=box6_net_raw,
        box7_net_raw=box7_net_raw,
    )


__all__ = ["VatReturnResult", "compute_vat_return", "filing_due_date"]
