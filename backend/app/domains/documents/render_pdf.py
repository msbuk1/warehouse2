"""ReportLab PDF renderer for resolved document structures (DOC-01, DOC-06).

Consumes exactly the dict ``DocumentDesignService.resolve`` produces — the
same structure the browser designer renders — so preview and print agree.
Header/footer blocks repeat on every page (drawn from the page callback);
``page_number`` field blocks in header/footer are excluded from the frame
flowables and stamped by the NumberedCanvas pass (the browser side composes
"Page — of —" from the marker value instead — documented asymmetry).
Built-in Helvetica/Times/Courier faces only.
"""

from __future__ import annotations

import contextlib
import io
import itertools
from decimal import Decimal
from typing import Any
from xml.sax.saxutils import escape

from reportlab.graphics.barcode.code128 import Code128
from reportlab.lib.colors import HexColor
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas as pdf_canvas
from reportlab.platypus import (
    BaseDocTemplate,
    Frame,
    Image,
    KeepTogether,
    PageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)
from reportlab.platypus.flowables import Flowable

_MM = 72.0 / 25.4
_COUNTER = itertools.count()

_FONT_FACES: dict[tuple[str, bool, bool], str] = {
    ("sans", False, False): "Helvetica",
    ("sans", True, False): "Helvetica-Bold",
    ("sans", False, True): "Helvetica-Oblique",
    ("sans", True, True): "Helvetica-BoldOblique",
    ("serif", False, False): "Times-Roman",
    ("serif", True, False): "Times-Bold",
    ("serif", False, True): "Times-Italic",
    ("serif", True, True): "Times-BoldItalic",
    ("mono", False, False): "Courier",
    ("mono", True, False): "Courier-Bold",
    ("mono", False, True): "Courier-Oblique",
    ("mono", True, True): "Courier-BoldOblique",
}
_ALIGNS = {"left": TA_LEFT, "center": TA_CENTER, "right": TA_RIGHT}


def _font_name(block: dict[str, Any], *, bold: bool | None = None) -> str:
    family = str(block.get("font_family", "sans"))
    is_bold = bool(block.get("bold", False)) if bold is None else bold
    return _FONT_FACES[(family, is_bold, bool(block.get("italic", False)))]


def _style(
    block: dict[str, Any], name_suffix: str = "", *, bold: bool | None = None
) -> ParagraphStyle:
    size = float(block.get("size_pt", 10))
    return ParagraphStyle(
        name=f"doc{next(_COUNTER)}{name_suffix}",
        fontName=_font_name(block, bold=bold),
        fontSize=size,
        leading=size * 1.25,
        alignment=_ALIGNS.get(str(block.get("align", "left")), TA_LEFT),
        textColor=HexColor(str(block.get("colour", "#000000"))),
        spaceBefore=0,
        spaceAfter=0,
    )


def _paragraph(text: str, block: dict[str, Any], name_suffix: str = "") -> Paragraph:
    safe = escape(text).replace("\n", "<br/>")
    if not safe.strip():
        safe = "&nbsp;"
    return Paragraph(safe, _style(block, name_suffix))


def _field_text(block: dict[str, Any]) -> str:
    label = block.get("label")
    value = str(block.get("value", ""))
    if label:
        return f"{label}: {value}".rstrip()
    return value


def _logo_flowable(block: dict[str, Any], width: float, logo_bytes: bytes | None) -> Flowable:
    if not logo_bytes:
        return Spacer(1, 1)
    try:
        reader = ImageReader(io.BytesIO(logo_bytes))
        img_w, img_h = reader.getSize()
    except Exception:  # corrupt logo bytes: render nothing rather than fail the print
        return Spacer(1, 1)
    if img_w <= 0 or img_h <= 0:
        return Spacer(1, 1)
    target_w = max(1.0, width)
    return Image(io.BytesIO(logo_bytes), width=target_w, height=target_w * img_h / img_w)


def _barcode_flowable(block: dict[str, Any], width: float) -> Flowable:
    value = str(block.get("value", ""))
    parts: list[Flowable] = []
    if value:
        probe = Code128(value, barHeight=28, barWidth=1.4)
        # width/height are set by __init__; barcode widgets are flowables.
        natural_w = float(probe.width) if probe.width else float(len(value) * 12)
        bar_width = 1.4
        if natural_w > width and natural_w > 0:
            bar_width = max(0.3, 1.4 * width / natural_w)
        parts.append(Code128(value, barHeight=28, barWidth=bar_width))
    if block.get("human_readable", True):
        parts.append(_paragraph(value, block, "barcode"))
    if not parts:
        return Spacer(1, 1)
    if len(parts) == 1:
        return parts[0]
    return KeepTogether(parts)


class _QrFlowable(Flowable):  # type: ignore[misc]
    """Draws the resolved QR module matrix (slice 4).

    The matrix comes from ``resolve()`` — the same rows the browser renders —
    with a 4-module quiet zone, black modules, square to the block width.
    """

    def __init__(self, matrix: list[str], width: float) -> None:
        super().__init__()
        self.matrix = matrix
        self.width = width
        self.height = width

    def wrap(self, aW: float, aH: float) -> tuple[float, float]:
        _ = aW, aH
        return self.width, self.height

    def draw(self) -> None:
        count = len(self.matrix)
        if count == 0:
            return
        border = 4
        unit = self.width / (count + border * 2)
        self.canv.setFillColor(HexColor("#000000"))
        for row_index, row in enumerate(self.matrix):
            col = 0
            while col < count:
                if row[col] != "1":
                    col += 1
                    continue
                run = 1
                while col + run < count and row[col + run] == "1":
                    run += 1
                x = (col + border) * unit
                y = self.height - (row_index + border + 1) * unit
                self.canv.rect(x, y, run * unit, unit, stroke=0, fill=1)
                col += run


class _RuleFlowable(Flowable):  # type: ignore[misc]
    """A 0.5 mm divider line in the block's colour (slice 4)."""

    def __init__(self, width: float, colour: str) -> None:
        super().__init__()
        self.width = width
        self.height = 0.5 * _MM
        self.colour = colour

    def wrap(self, aW: float, aH: float) -> tuple[float, float]:
        _ = aW, aH
        return self.width, self.height

    def draw(self) -> None:
        self.canv.setStrokeColor(HexColor(self.colour))
        self.canv.setLineWidth(self.height)
        y = self.height / 2
        self.canv.line(0, y, self.width, y)


def _qr_flowable(block: dict[str, Any], width: float) -> Flowable:
    matrix = [row for row in block.get("matrix", []) if isinstance(row, str)]
    if not matrix:
        return Spacer(1, 1)
    return _QrFlowable(matrix, width)


def _rule_flowable(block: dict[str, Any], width: float) -> Flowable:
    return _RuleFlowable(width, str(block.get("colour", "#000000")))


def _table_flowable(block: dict[str, Any], width: float) -> Flowable:
    columns: list[dict[str, Any]] = block.get("columns", [])
    rows: list[list[Any]] = block.get("rows", [])
    total_share = sum(float(col.get("width_pct", 10)) for col in columns) or 1.0
    col_widths = [width * float(col.get("width_pct", 10)) / total_share for col in columns]
    header = [
        Paragraph(
            escape(str(col.get("label") or col.get("field", ""))),
            _style(col, "colhead", bold=True),
        )
        for col in columns
    ]
    data: list[list[Any]] = [header]
    for row in rows:
        data.append(
            [
                Paragraph(escape(str(value)) or "&nbsp;", _style(col, "colcell"))
                for col, value in zip(columns, row, strict=False)
            ]
        )
    table = Table(data, colWidths=col_widths, repeatRows=1)
    table.setStyle(
        TableStyle(
            [
                ("BOX", (0, 0), (-1, -1), 0.5, (0, 0, 0)),
                ("INNERGRID", (0, 0), (-1, -1), 0.5, (0, 0, 0)),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 3),
                ("RIGHTPADDING", (0, 0), (-1, -1), 3),
                ("TOPPADDING", (0, 0), (-1, -1), 2),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
            ]
        )
    )
    return table


def _totals_flowable(block: dict[str, Any], width: float) -> Flowable:
    rows: list[dict[str, Any]] = block.get("rows", [])
    data = [
        [
            Paragraph(escape(str(row.get("label", ""))), _style(block, "totlabel")),
            Paragraph(
                escape(str(row.get("value", ""))),
                _style(block, "totvalue"),
            ),
        ]
        for row in rows
    ]
    table = Table(data, colWidths=[width * 0.65, width * 0.35])
    align_map = {"left": "LEFT", "center": "CENTER", "right": "RIGHT"}
    table.hAlign = align_map.get(str(block.get("align", "right")), "RIGHT")
    table.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 3),
                ("RIGHTPADDING", (0, 0), (-1, -1), 3),
                ("TOPPADDING", (0, 0), (-1, -1), 1),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 1),
                ("LINEBELOW", (0, -1), (-1, -1), 0.5, (0, 0, 0)),
                ("ALIGN", (1, 0), (1, -1), "RIGHT"),
            ]
        )
    )
    return table


def _column_flowable(block: dict[str, Any], width: float, logo_bytes: bytes | None) -> Flowable:
    """Single-column table stacking a column's inner row flowables.

    Inner blocks are built at the column width (``width`` is already the
    column's share of the frame), and inner row grouping/solo offsets recurse
    via :func:`_row_flowables` with the column width as the frame width, so an
    inner center/right block offsets within the column.
    """
    inner_blocks: list[dict[str, Any]] = [
        b for b in block.get("blocks", []) if b.get("kind") != "page_break"
    ]
    if not inner_blocks:
        return Spacer(1, 1)
    inner_flowables = _row_flowables(inner_blocks, width, logo_bytes)
    if not inner_flowables:
        return Spacer(1, 1)
    table = Table([[flowable] for flowable in inner_flowables], colWidths=[width])
    table.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
            ]
        )
    )
    return table


def _block_flowable(block: dict[str, Any], width: float, logo_bytes: bytes | None) -> Flowable:
    kind = block.get("kind")
    if kind == "column":
        return _column_flowable(block, width, logo_bytes)
    if kind == "logo":
        return _logo_flowable(block, width, logo_bytes)
    if kind == "text":
        return _paragraph(str(block.get("text", "")), block)
    if kind == "field":
        return _paragraph(_field_text(block), block)
    if kind == "table":
        return _table_flowable(block, width)
    if kind == "totals":
        return _totals_flowable(block, width)
    if kind == "barcode":
        return _barcode_flowable(block, width)
    if kind == "qr":
        return _qr_flowable(block, width)
    if kind == "rule":
        return _rule_flowable(block, width)
    if kind == "spacer":
        return Spacer(width, float(block.get("height_mm", 0)) * _MM)
    if kind == "page_break":
        return PageBreak()
    return Spacer(1, 1)


def _is_page_number_field(block: dict[str, Any]) -> bool:
    return block.get("kind") == "field" and block.get("field") == "page_number"


def _block_position(block: dict[str, Any]) -> str:
    """Row position of a resolved block (``left`` when absent/legacy)."""
    return str(block.get("position") or "left")


def _is_isolated_position(block: dict[str, Any]) -> bool:
    """True when a block must sit alone in its row because of its position.

    Row semantics (identical in the browser renderer): blocks group by
    cumulative ``width_pct`` <= 100, except a block with position
    ``center``/``right`` is isolated in its own row (break before and after).
    ``position`` places the block in its row; the separate ``align`` aligns
    content inside the block and is unaffected here.
    """
    return _block_position(block) in ("center", "right")


def _solo_offset_pct(block: dict[str, Any]) -> float:
    """Left offset, as a percentage of the frame width, for a solo-row block.

    ``left`` -> 0, ``center`` -> (100 - width_pct) / 2, ``right`` ->
    100 - width_pct. Only meaningful for a block alone in its row; blocks
    sharing a multi-block row are ``left`` by the grouping rule above.
    """
    width = int(block.get("width_pct", 100))
    position = _block_position(block)
    if position == "center":
        return (100 - width) / 2
    if position == "right":
        return float(100 - width)
    return 0.0


def _group_rows(blocks: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Group consecutive blocks whose width_pct sums to at most 100.

    A block with a non-left ``position`` is isolated in its own row (see
    :func:`_is_isolated_position`); ``page_break`` blocks are always alone.
    """
    rows: list[list[dict[str, Any]]] = []
    current: list[dict[str, Any]] = []
    running = 0
    # DOC-25: a block whose rule failed is omitted from the flow entirely
    # (browser print does the same), so visible layout reflows identically.
    for block in (b for b in blocks if b.get("visible", True) is not False):
        if block.get("kind") == "page_break":
            if current:
                rows.append(current)
                current = []
                running = 0
            rows.append([block])
            continue
        if _is_isolated_position(block):
            if current:
                rows.append(current)
                current = []
                running = 0
            rows.append([block])
            continue
        width = int(block.get("width_pct", 100))
        if current and running + width > 100:
            rows.append(current)
            current = []
            running = 0
        current.append(block)
        running += width
    if current:
        rows.append(current)
    return rows


def _row_flowables(
    blocks: list[dict[str, Any]], frame_width: float, logo_bytes: bytes | None
) -> list[Flowable]:
    flowables: list[Flowable] = []
    for row in _group_rows(blocks):
        if len(row) == 1 and row[0].get("kind") == "page_break":
            flowables.append(PageBreak())
            continue
        if len(row) == 1:
            block = row[0]
            width = frame_width * int(block.get("width_pct", 100)) / 100.0
            inner = _block_flowable(block, width, logo_bytes)
            offset_pct = _solo_offset_pct(block)
            if offset_pct <= 0:
                flowables.append(inner)
                continue
            # Positioned solo row: place the inner block (already sized to
            # width_pct) in the middle column of a full-width wrapper table,
            # so the offset column implements center/right placement while
            # the inner flowable still wraps at its own width. ``align``
            # (content inside the block) is untouched by this placement.
            offset = frame_width * offset_pct / 100.0
            remainder = max(0.0, frame_width - offset - width)
            with contextlib.suppress(Exception):  # pragma: no cover - exotic flowables
                inner.hAlign = "LEFT"
            wrapper = Table([[None, inner, None]], colWidths=[offset, width, remainder])
            wrapper.setStyle(
                TableStyle(
                    [
                        ("VALIGN", (0, 0), (-1, -1), "TOP"),
                        ("LEFTPADDING", (0, 0), (-1, -1), 0),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                        ("TOPPADDING", (0, 0), (-1, -1), 0),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                    ]
                )
            )
            flowables.append(wrapper)
            continue
        col_widths = [frame_width * int(b.get("width_pct", 100)) / 100.0 for b in row]
        cells: list[Any] = [
            _block_flowable(block, width, logo_bytes)
            for block, width in zip(row, col_widths, strict=True)
        ]
        table = Table([cells], colWidths=col_widths)
        table.setStyle(
            TableStyle(
                [
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                    ("TOPPADDING", (0, 0), (-1, -1), 0),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                ]
            )
        )
        flowables.append(table)
    return flowables


def _measure(flowables: list[Flowable], width: float) -> float:
    total = 0.0
    for flowable in flowables:
        wrapped_w, wrapped_h = flowable.wrap(width, 100000)
        total += wrapped_h
        _ = wrapped_w
    return total


class _NumberedCanvas(pdf_canvas.Canvas):  # type: ignore[misc]
    """NumberedCanvas: stamps page_number header/footer blocks on save()."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.page_number_specs: list[dict[str, Any]] = []
        self.page_width: float = 0.0
        self.page_height: float = 0.0
        self.margin: float = 0.0
        self._saved_states: list[dict[str, Any]] = []

    def showPage(self) -> None:
        self._saved_states.append(dict(self.__dict__))
        self._startPage()

    def _draw_page_numbers(self, page: int, total: int) -> None:
        text = f"Page {page} of {total}"
        header_specs = [s for s in self.page_number_specs if s.get("position") == "header"]
        footer_specs = [s for s in self.page_number_specs if s.get("position") == "footer"]
        cursor = self.page_height - self.margin
        for spec in header_specs:
            size = float(spec.get("size_pt", 10))
            cursor -= size * 1.25
            self._draw_at(spec, text, cursor)
        cursor = self.margin
        for spec in footer_specs:
            size = float(spec.get("size_pt", 10))
            self._draw_at(spec, text, cursor)
            cursor += size * 1.25

    def _draw_at(self, spec: dict[str, Any], text: str, y: float) -> None:
        size = float(spec.get("size_pt", 10))
        self.saveState()
        self.setFont(_font_name(spec), size)
        x_left = self.margin
        x_right = self.page_width - self.margin
        align = str(spec.get("align", "left"))
        if align == "center":
            self.drawCentredString((x_left + x_right) / 2, y, text)
        elif align == "right":
            self.drawRightString(x_right, y, text)
        else:
            self.drawString(x_left, y, text)
        self.restoreState()

    def save(self) -> None:
        total = len(self._saved_states)
        for index, state in enumerate(self._saved_states, start=1):
            self.__dict__.update(state)
            self._draw_page_numbers(index, total)
            super().showPage()
        super().save()


def render_pdf(resolved: dict[str, Any], logo_bytes: bytes | None) -> bytes:
    """Render one resolved document structure to PDF bytes."""
    page = resolved.get("page", {})
    page_w = float(Decimal(str(page.get("width_mm", "210")))) * _MM
    page_h = float(Decimal(str(page.get("height_mm", "297")))) * _MM
    margin = float(Decimal(str(page.get("margin_mm", "10")))) * _MM
    frame_w = max(10.0, page_w - 2 * margin)
    sections: dict[str, list[dict[str, Any]]] = resolved.get("sections", {})

    header_blocks = [b for b in sections.get("page_header", [])]
    footer_blocks = [b for b in sections.get("page_footer", [])]
    page_number_specs: list[dict[str, Any]] = []
    for block in header_blocks:
        if _is_page_number_field(block) and block.get("visible", True) is not False:
            page_number_specs.append({**block, "position": "header"})
    for block in footer_blocks:
        if _is_page_number_field(block) and block.get("visible", True) is not False:
            page_number_specs.append({**block, "position": "footer"})
    header_flowables = _row_flowables(
        [b for b in header_blocks if not _is_page_number_field(b)], frame_w, logo_bytes
    )
    footer_flowables = _row_flowables(
        [b for b in footer_blocks if not _is_page_number_field(b)], frame_w, logo_bytes
    )
    header_h = _measure(header_flowables, frame_w) if header_flowables else 0.0
    footer_h = _measure(footer_flowables, frame_w) if footer_flowables else 0.0
    # Small allowance so stamped page numbers never collide with the body.
    if any(s.get("position") == "header" for s in page_number_specs):
        header_h += max(float(s.get("size_pt", 10)) * 1.25 for s in page_number_specs)
    if any(s.get("position") == "footer" for s in page_number_specs):
        footer_h += max(float(s.get("size_pt", 10)) * 1.25 for s in page_number_specs)

    body_h = page_h - 2 * margin - header_h - footer_h
    if body_h < 36:
        body_h = 36.0

    def _on_page(canv: pdf_canvas.Canvas, doc: Any) -> None:
        _ = doc
        cursor = page_h - margin
        for flowable in header_flowables:
            _, wrapped_h = flowable.wrap(frame_w, 100000)
            cursor -= wrapped_h
            flowable.drawOn(canv, margin, cursor)
        cursor = margin + footer_h
        for flowable in footer_flowables:
            _, wrapped_h = flowable.wrap(frame_w, 100000)
            cursor -= wrapped_h
            flowable.drawOn(canv, margin, cursor)

    buffer = io.BytesIO()
    doc = BaseDocTemplate(
        buffer,
        pagesize=(page_w, page_h),
        leftMargin=margin,
        rightMargin=margin,
        topMargin=margin,
        bottomMargin=margin,
        showBoundary=0,
        title=str(resolved.get("template_name", "Document")),
    )
    frame = Frame(
        margin,
        margin + footer_h,
        frame_w,
        body_h,
        leftPadding=0,
        rightPadding=0,
        topPadding=0,
        bottomPadding=0,
        showBoundary=0,
    )
    doc.addPageTemplates([PageTemplate(id="all", frames=[frame], onPage=_on_page)])

    story: list[Flowable] = []
    for section_name in ("document_header", "pre_grid", "grid", "post_grid", "document_footer"):
        story.extend(_row_flowables(sections.get(section_name, []), frame_w, logo_bytes))
    if not story:
        story.append(Spacer(1, 1))

    def _canvas_maker(*args: Any, **kwargs: Any) -> _NumberedCanvas:
        canv = _NumberedCanvas(*args, **kwargs)
        canv.page_number_specs = page_number_specs
        canv.page_width = page_w
        canv.page_height = page_h
        canv.margin = margin
        return canv

    doc.build(story, canvasmaker=_canvas_maker)
    return buffer.getvalue()


__all__ = ["render_pdf"]
