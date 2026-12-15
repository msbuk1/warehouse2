"""Fixed-layout customer statement PDF renderer (feature 25, chunk 2).

This is the statement's own ReportLab Platypus layout — deliberately NOT the
framework document designer (no template blocks, no remittance slip). The
company header comes from the singleton ``CompanyDocumentProfile`` (seeded
on first use, mirroring ``DocumentDesignService.get_profile``) plus its logo
bytes from shared attachment storage when present. The customer block comes
from the statement's frozen address snapshot columns, so a re-render never
shows the customer's later address. Long statements paginate naturally
(the lines table repeats its header row). All text is XML-escaped before
it reaches a ``Paragraph``.
"""

from __future__ import annotations

import io
import itertools
from decimal import Decimal
from xml.sax.saxutils import escape

from reportlab.lib.enums import TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.platypus import (
    Image,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)
from sqlalchemy.orm import Session

from app.domains.documents.models import CompanyDocumentProfile, DocumentLogo
from app.domains.finance.creditcontrol.models import Reminder, Statement
from app.domains.finance.creditcontrol.statements import StatementBuild
from app.domains.partners.models import Customer
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.sales.invoices.models import SalesInvoice

_COUNTER = itertools.count()

_AGEING_LABELS = (
    ("current", "Current"),
    ("days_1_30", "1-30"),
    ("days_31_60", "31-60"),
    ("days_61_90", "61-90"),
    ("days_91_120", "91-120"),
    ("over_120", "120+"),
)


def _money(value: Decimal) -> str:
    """Two-decimal amount; a negative opening/closing stays plainly signed."""
    return f"{value:.2f}"


def _style(name: str, *, size: float, bold: bool = False, align: int = TA_LEFT) -> ParagraphStyle:
    return ParagraphStyle(
        name=f"statement{next(_COUNTER)}-{name}",
        fontName="Helvetica-Bold" if bold else "Helvetica",
        fontSize=size,
        leading=size * 1.3,
        alignment=align,
        spaceBefore=0,
        spaceAfter=0,
    )


def _paragraph(text: str, style: ParagraphStyle) -> Paragraph:
    safe = escape(text).replace("\n", "<br/>")
    if not safe.strip():
        safe = "&nbsp;"
    return Paragraph(safe, style)


def _logo_bytes(
    session: Session, storage: AttachmentStorage, profile: CompanyDocumentProfile
) -> bytes | None:
    if profile.logo_id is None:
        return None
    logo = session.get(DocumentLogo, profile.logo_id)
    if logo is None:
        return None
    try:
        return storage.read(logo.sha256)
    except FileNotFoundError:
        return None


def _logo_flowable(logo_bytes: bytes | None) -> Image | Spacer:
    if not logo_bytes:
        return Spacer(1, 1)
    try:
        reader = ImageReader(io.BytesIO(logo_bytes))
        img_w, img_h = reader.getSize()
    except Exception:  # corrupt logo bytes: render nothing rather than fail
        return Spacer(1, 1)
    if img_w <= 0 or img_h <= 0:
        return Spacer(1, 1)
    target_w = min(float(img_w), 140.0)
    return Image(io.BytesIO(logo_bytes), width=target_w, height=target_w * img_h / img_w)


def _profile(session: Session) -> CompanyDocumentProfile:
    """Singleton profile, creating the empty seed row if absent (get_profile mirror)."""
    profile = session.get(CompanyDocumentProfile, 1)
    if profile is None:
        profile = CompanyDocumentProfile(id=1)
        session.add(profile)
        session.flush()
    return profile


def render_statement_pdf(
    session: Session,
    storage: AttachmentStorage,
    statement: Statement,
    built: StatementBuild,
) -> bytes:
    """Render one stored statement (with its freshly rebuilt maths) to PDF bytes."""
    profile = _profile(session)
    logo = _logo_flowable(_logo_bytes(session, storage, profile))

    company_style = _style("company", size=14, bold=True)
    normal = _style("normal", size=10)
    small = _style("small", size=9)
    title_style = _style("title", size=20, bold=True)
    heading_style = _style("heading", size=11, bold=True)
    bold = _style("bold", size=10, bold=True)
    right = _style("right", size=9, align=TA_RIGHT)
    right_bold = _style("rightbold", size=9, bold=True, align=TA_RIGHT)

    story: list[object] = []
    story.append(logo)
    if profile.company_name.strip():
        story.append(_paragraph(profile.company_name, company_style))
    for line in (
        profile.address_line1,
        profile.address_line2,
        profile.city,
        profile.county,
        profile.postcode,
        profile.country_code,
    ):
        if line.strip():
            story.append(_paragraph(line, normal))
    if profile.email.strip():
        story.append(_paragraph(profile.email, small))
    if profile.phone.strip():
        story.append(_paragraph(profile.phone, small))
    story.append(Spacer(1, 14))

    story.append(_paragraph("STATEMENT", title_style))
    story.append(Spacer(1, 8))
    customer_lines = [
        value
        for value in (
            statement.customer_name,
            statement.customer_address_line1,
            statement.customer_address_line2,
            statement.customer_city,
            statement.customer_county,
            statement.customer_postcode,
            statement.customer_country_code,
        )
        if value and value.strip()
    ]
    for line in customer_lines:
        story.append(_paragraph(line, normal))
    story.append(Spacer(1, 8))
    story.append(
        _paragraph(
            f"Period: {statement.period_from.isoformat()} to {statement.period_to.isoformat()}",
            normal,
        )
    )
    story.append(_paragraph(f"Version: {statement.version}", normal))
    story.append(Spacer(1, 8))
    story.append(_paragraph(f"Opening balance: £{_money(built.opening_balance)}", normal))
    story.append(Spacer(1, 6))

    header = [
        _paragraph(label, right_bold if index >= 4 else heading_style)
        for index, label in enumerate(
            ("DATE", "TYPE", "REFERENCE", "DUE", "DEBIT", "CREDIT", "RUNNING BALANCE")
        )
    ]
    data: list[list[object]] = [header]
    for stmt_line in built.lines:
        data.append(
            [
                _paragraph(stmt_line.line_date.isoformat(), small),
                _paragraph(stmt_line.kind, small),
                _paragraph(stmt_line.reference, small),
                _paragraph(
                    stmt_line.due_date.isoformat() if stmt_line.due_date is not None else "",
                    small,
                ),
                _paragraph(_money(stmt_line.debit) if stmt_line.debit else "", right),
                _paragraph(_money(stmt_line.credit) if stmt_line.credit else "", right),
                _paragraph(_money(stmt_line.running_balance), right),
            ]
        )
    lines_table = Table(
        data,
        colWidths=[62, 78, 150, 62, 62, 62, 83],
        repeatRows=1,
    )
    lines_table.setStyle(
        TableStyle(
            [
                ("BOX", (0, 0), (-1, -1), 0.5, (0, 0, 0)),
                ("INNERGRID", (0, 0), (-1, -1), 0.25, (0, 0, 0)),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 3),
                ("RIGHTPADDING", (0, 0), (-1, -1), 3),
                ("TOPPADDING", (0, 0), (-1, -1), 2),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
                ("BACKGROUND", (0, 0), (-1, 0), (0.9, 0.9, 0.9)),
            ]
        )
    )
    story.append(lines_table)
    story.append(Spacer(1, 6))
    story.append(_paragraph(f"Closing balance: £{_money(built.closing_balance)}", bold))
    story.append(Spacer(1, 12))

    story.append(_paragraph(f"Ageing as at {statement.period_to.isoformat()}", heading_style))
    story.append(Spacer(1, 4))
    buckets = built.ageing.buckets_dict()
    ageing_data: list[list[object]] = [
        [_paragraph("Bucket", heading_style), _paragraph("Amount", right_bold)]
    ]
    for key, label in _AGEING_LABELS:
        ageing_data.append([_paragraph(label, normal), _paragraph(_money(buckets[key]), right)])
    ageing_data.append(
        [_paragraph("Total", bold), _paragraph(_money(built.ageing.total), right_bold)]
    )
    ageing_table = Table(ageing_data, colWidths=[180, 120])
    ageing_table.setStyle(
        TableStyle(
            [
                ("BOX", (0, 0), (-1, -1), 0.5, (0, 0, 0)),
                ("INNERGRID", (0, 0), (-1, -1), 0.25, (0, 0, 0)),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 3),
                ("RIGHTPADDING", (0, 0), (-1, -1), 3),
                ("TOPPADDING", (0, 0), (-1, -1), 2),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
                ("BACKGROUND", (0, 0), (-1, 0), (0.9, 0.9, 0.9)),
                ("LINEABOVE", (0, -1), (-1, -1), 0.5, (0, 0, 0)),
            ]
        )
    )
    story.append(ageing_table)

    if built.credit_held_footer > 0:
        story.append(Spacer(1, 12))
        story.append(_paragraph(f"CREDIT HELD £{_money(built.credit_held_footer)}", bold))

    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=36,
        rightMargin=36,
        topMargin=36,
        bottomMargin=36,
        title="STATEMENT",
    )
    doc.build(story)
    return buffer.getvalue()


def render_reminder_pdf(
    session: Session,
    storage: AttachmentStorage,
    *,
    reminder: Reminder,
    customer: Customer,
    subject: str,
    body: str,
    covered: list[tuple[SalesInvoice, Decimal]],
    closing_balance: Decimal,
) -> bytes:
    """Render one released reminder letter to PDF bytes (fixed layout).

    ``subject``/``body`` are the already merge-substituted template texts;
    every value is XML-escaped by ``_paragraph`` here (body newlines become
    ``<br/>``). The customer block comes from the live customer record at
    release, and the covered table shows the live open amount per invoice.
    """
    profile = _profile(session)
    logo = _logo_flowable(_logo_bytes(session, storage, profile))

    company_style = _style("company", size=14, bold=True)
    normal = _style("normal", size=10)
    small = _style("small", size=9)
    title_style = _style("title", size=20, bold=True)
    heading_style = _style("heading", size=11, bold=True)
    bold = _style("bold", size=10, bold=True)
    right = _style("right", size=9, align=TA_RIGHT)
    right_bold = _style("rightbold", size=9, bold=True, align=TA_RIGHT)

    story: list[object] = []
    story.append(logo)
    if profile.company_name.strip():
        story.append(_paragraph(profile.company_name, company_style))
    for line in (
        profile.address_line1,
        profile.address_line2,
        profile.city,
        profile.county,
        profile.postcode,
        profile.country_code,
    ):
        if line.strip():
            story.append(_paragraph(line, normal))
    if profile.email.strip():
        story.append(_paragraph(profile.email, small))
    if profile.phone.strip():
        story.append(_paragraph(profile.phone, small))
    story.append(Spacer(1, 14))

    story.append(
        _paragraph(f"REMINDER \u2014 {reminder.step_days_overdue} DAYS OVERDUE", title_style)
    )
    story.append(Spacer(1, 8))
    if subject.strip():
        story.append(_paragraph(subject, bold))
        story.append(Spacer(1, 8))
    customer_lines = [
        value
        for value in (
            customer.name,
            customer.address_line1,
            customer.address_line2,
            customer.city,
            customer.county,
            customer.postcode,
            customer.country_code,
        )
        if value and value.strip()
    ]
    for line in customer_lines:
        story.append(_paragraph(line, normal))
    story.append(Spacer(1, 12))
    story.append(_paragraph(body, normal))
    story.append(Spacer(1, 12))

    header = [
        _paragraph("INVOICE", heading_style),
        _paragraph("DUE", heading_style),
        _paragraph("OPEN AMOUNT", right_bold),
    ]
    data: list[list[object]] = [header]
    for invoice, live_open in sorted(
        covered, key=lambda item: (item[0].due_date, item[0].document_number)
    ):
        data.append(
            [
                _paragraph(invoice.document_number, small),
                _paragraph(invoice.due_date.isoformat(), small),
                _paragraph(_money(live_open), right),
            ]
        )
    covered_table = Table(data, colWidths=[220, 120, 140], repeatRows=1)
    covered_table.setStyle(
        TableStyle(
            [
                ("BOX", (0, 0), (-1, -1), 0.5, (0, 0, 0)),
                ("INNERGRID", (0, 0), (-1, -1), 0.25, (0, 0, 0)),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 3),
                ("RIGHTPADDING", (0, 0), (-1, -1), 3),
                ("TOPPADDING", (0, 0), (-1, -1), 2),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
                ("BACKGROUND", (0, 0), (-1, 0), (0.9, 0.9, 0.9)),
            ]
        )
    )
    story.append(covered_table)
    story.append(Spacer(1, 8))
    story.append(_paragraph(f"Closing balance: £{_money(closing_balance)}", bold))

    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=36,
        rightMargin=36,
        topMargin=36,
        bottomMargin=36,
        title="REMINDER",
    )
    doc.build(story)
    return buffer.getvalue()


__all__ = ["render_reminder_pdf", "render_statement_pdf"]
