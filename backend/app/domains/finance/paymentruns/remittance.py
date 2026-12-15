"""Remittance advice PDF for one supplier of a confirmed run (R2R-69).

A fixed Platypus layout (company header, run reference, invoice table with
the DN/credit/cash split columns and totals) — deliberately *not* a
document-designer template: remittances are a fixed system output of
confirmation, generated from the run snapshot in the same transaction.
Built-in Helvetica faces only (the ``documents`` renderer precedent).
"""

from __future__ import annotations

import io
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.domains.platform.money import ZERO


@dataclass(frozen=True)
class RemittanceLine:
    """One invoice line of a remittance, with its planned split."""

    invoice_number: str
    document_date: date
    due_date: date | None
    adjusted_amount: Decimal
    dn_amount: Decimal
    credit_amount: Decimal
    cash_amount: Decimal


def _money(amount: Decimal) -> str:
    return f"{amount:,.2f}"


def _address_lines(
    line1: str | None,
    line2: str | None,
    city: str | None,
    county: str | None,
    postcode: str | None,
    country_code: str | None,
) -> list[str]:
    raw_parts = (line1, line2, city, county, postcode, country_code)
    return [part.strip() for part in raw_parts if part and part.strip()]


def render_remittance_pdf(
    *,
    company_name: str,
    company_address: Sequence[str],
    run_number: str,
    run_date: date,
    supplier_name: str,
    supplier_address: Sequence[str],
    lines: Sequence[RemittanceLine],
    cash_total: Decimal,
    payment_number: str | None,
) -> bytes:
    """Render one supplier's remittance advice to PDF bytes."""

    buffer = io.BytesIO()
    document = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=36,
        rightMargin=36,
        topMargin=36,
        bottomMargin=36,
        title=f"Remittance advice {run_number}",
        author=company_name or "Warehouse 2",
    )
    title_style = ParagraphStyle(
        "remittance-title", fontName="Helvetica-Bold", fontSize=16, leading=20
    )
    heading_style = ParagraphStyle(
        "remittance-heading", fontName="Helvetica-Bold", fontSize=11, leading=14
    )
    body_style = ParagraphStyle("remittance-body", fontName="Helvetica", fontSize=10, leading=13)
    small_style = ParagraphStyle("remittance-small", fontName="Helvetica", fontSize=9, leading=12)
    cell_style = ParagraphStyle("remittance-cell", fontName="Helvetica", fontSize=9, leading=11)
    header_cell_style = ParagraphStyle(
        "remittance-header-cell", fontName="Helvetica-Bold", fontSize=9, leading=11
    )
    total_style = ParagraphStyle(
        "remittance-total", fontName="Helvetica-Bold", fontSize=10, leading=13
    )

    story: list[Paragraph | Spacer | Table] = []
    if company_name.strip():
        story.append(Paragraph(escape(company_name.strip()), title_style))
    for line in company_address:
        story.append(Paragraph(escape(line), body_style))
    story.append(Spacer(1, 12))
    story.append(Paragraph("REMITTANCE ADVICE", heading_style))
    story.append(Spacer(1, 6))
    story.append(Paragraph(f"Payment run: {escape(run_number)}", body_style))
    story.append(Paragraph(f"Run date: {run_date.isoformat()}", body_style))
    if payment_number:
        story.append(Paragraph(f"Payment: {escape(payment_number)}", body_style))
    story.append(Spacer(1, 10))
    story.append(Paragraph(escape(supplier_name), heading_style))
    for line in supplier_address:
        story.append(Paragraph(escape(line), body_style))
    story.append(Spacer(1, 12))

    header = [
        Paragraph("Invoice", header_cell_style),
        Paragraph("Date", header_cell_style),
        Paragraph("Due", header_cell_style),
        Paragraph("Amount", header_cell_style),
        Paragraph("Debit note", header_cell_style),
        Paragraph("Credit", header_cell_style),
        Paragraph("Paid by BACS", header_cell_style),
    ]
    rows: list[list[Paragraph]] = [header]
    total_invoice = ZERO
    total_dn = ZERO
    total_credit = ZERO
    total_cash = ZERO
    for remittance_line in lines:
        rows.append(
            [
                Paragraph(escape(remittance_line.invoice_number), cell_style),
                Paragraph(remittance_line.document_date.isoformat(), cell_style),
                Paragraph(
                    remittance_line.due_date.isoformat() if remittance_line.due_date else "—",
                    cell_style,
                ),
                Paragraph(_money(remittance_line.adjusted_amount), cell_style),
                Paragraph(_money(remittance_line.dn_amount), cell_style),
                Paragraph(_money(remittance_line.credit_amount), cell_style),
                Paragraph(_money(remittance_line.cash_amount), cell_style),
            ]
        )
        total_invoice += remittance_line.adjusted_amount
        total_dn += remittance_line.dn_amount
        total_credit += remittance_line.credit_amount
        total_cash += remittance_line.cash_amount
    rows.append(
        [
            Paragraph("Totals", header_cell_style),
            Paragraph("", header_cell_style),
            Paragraph("", header_cell_style),
            Paragraph(_money(total_invoice), header_cell_style),
            Paragraph(_money(total_dn), header_cell_style),
            Paragraph(_money(total_credit), header_cell_style),
            Paragraph(_money(total_cash), header_cell_style),
        ]
    )

    table = Table(
        rows,
        colWidths=[95, 65, 65, 70, 70, 70, 75],
        hAlign="LEFT",
        repeatRows=1,
    )
    table.setStyle(
        TableStyle(
            [
                ("GRID", (0, 0), (-1, -1), 0.5, colors.grey),
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E8E8E8")),
                ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#E8E8E8")),
                ("ALIGN", (3, 0), (-1, -1), "RIGHT"),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 3),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ]
        )
    )
    story.append(table)
    story.append(Spacer(1, 12))
    if cash_total > 0:
        story.append(Paragraph(f"Total payable by BACS: £{_money(cash_total)}", total_style))
    else:
        story.append(
            Paragraph(
                "No payment is due: the invoices above are settled in full by "
                "debit notes and credit on account.",
                total_style,
            )
        )
    story.append(Spacer(1, 8))
    story.append(
        Paragraph(
            f"Reference: {escape(run_number)}. Please quote it on any enquiry.",
            small_style,
        )
    )
    document.build(story)
    return buffer.getvalue()


__all__ = ["RemittanceLine", "_address_lines", "render_remittance_pdf"]
