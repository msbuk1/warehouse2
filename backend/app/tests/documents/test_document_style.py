"""The shared look of printed documents (feature 28).

How the PDF renderer places and styles blocks, whichever template they are in.
"""

from __future__ import annotations

import re
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.domains.documents.render_pdf import _row_flowables, render_pdf
from app.tests.documents.test_documents import (
    _pdf_content_stream,
    default_template,
    find_blocks,
)
from app.tests.documents.test_sales_acknowledgement import (
    DOCUMENT_TYPE,
    acknowledged_so,
    preview,
)
from app.tests.sales.test_sales_orders import make_charge_definition, world


def rendered_blocks(resolved: dict[str, Any], section: str) -> int:
    return len(_row_flowables(resolved["sections"][section], 500.0, None))


def test_DOC_31_a_document_without_charges_prints_no_charges_table(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    definition = make_charge_definition(admin_client, code="ACK-DEL", vat_code_id=w["vat"]["id"])
    template = default_template(admin_client, DOCUMENT_TYPE)
    plain = acknowledged_so(admin_client, w)
    charged = acknowledged_so(admin_client, w, charges=[{"charge_definition_id": definition["id"]}])

    without = preview(admin_client, template["id"], plain["id"]).json()
    with_charge = preview(admin_client, template["id"], charged["id"]).json()
    assert rendered_blocks(with_charge, "post_grid") == rendered_blocks(without, "post_grid") + 1

    # The rule is about the table, so purchase orders follow it; a lines table stays.
    empty_table = {**find_blocks(with_charge, "post_grid", "table")[0], "rows": []}
    assert _row_flowables([empty_table], 500.0, None) == []
    assert len(_row_flowables([{**empty_table, "source": "lines"}], 500.0, None)) == 1


def _text_heights(pdf: bytes) -> list[tuple[str, float]]:
    """Each printed text with the height of its baseline above the page's foot."""
    found: list[tuple[str, float]] = []
    height, saved = 0.0, []
    pattern = (
        rb"(?m)^(?:(q)|(Q)|1 0 0 1 \S+ (\S+) cm|"
        rb"BT 1 0 0 1 \S+ (\S+) Tm.*?\((.*?)\) Tj.*)$"
    )
    for save, restore, move, line, words in re.findall(pattern, _pdf_content_stream(pdf)):
        if save:
            saved.append(height)
        elif restore:
            height = saved.pop()
        elif move:
            height += float(move)
        else:
            found.append((words.decode(), height + float(line)))
    return found


def test_DOC_45_page_number_is_level_with_the_document_number() -> None:
    def block(field: str, value: str, align: str) -> dict[str, Any]:
        shown = {"kind": "field", "field": field, "value": value, "align": align}
        return shown | {"width_pct": 50, "size_pt": 8}

    footer = [block("document_number", "SI-1", "left"), block("page_number", "", "right")]
    body = [
        block("reference", "A", "left"),
        {"kind": "page_break"},
        block("reference", "B", "left"),
    ]
    printed = _text_heights(render_pdf({"sections": {"grid": body, "page_footer": footer}}, None))
    numbers = [height for words, height in printed if words == "SI-1"]
    pages = [height for words, height in printed if words in ("Page 1 of 2", "Page 2 of 2")]
    assert len(numbers) == 2
    assert pages == pytest.approx(numbers, abs=0.01)


def test_DOC_46_a_table_cell_can_print_on_two_lines() -> None:
    column = {"field": "a", "width_pct": 100}
    table = {"kind": "table", "source": "lines", "columns": [column]}

    def height(cell: str) -> float:
        value: float = _row_flowables([table | {"rows": [[cell]]}], 300, None)[0].wrap(300, 800)[1]
        return value

    assert height("One\nTwo") > height("One Two")


def test_DOC_49_columns_narrower_than_the_page_start_at_the_left() -> None:
    block = {"kind": "text", "text": "Supplier", "width_pct": 100}
    column = {"kind": "column", "width_pct": 32, "blocks": [block]}
    for row in ([column], [column, column]):
        assert _row_flowables(row, 300, None)[0].hAlign == "LEFT"


def test_DOC_38_tables_and_the_grand_total_print_on_light_shading() -> None:
    table = {
        "kind": "table",
        "source": "lines",
        "columns": [{"field": "a", "label": "SKU", "width_pct": 100}],
        "rows": [["ONE"]],
    }
    totals = {
        "kind": "totals",
        "rows": [
            {"key": "net_total", "label": "Net total", "value": "1.00"},
            {"key": "grand_total", "label": "Grand total", "value": "1.20"},
        ],
    }
    shade = rb"(?m)^\.929412 \.937255 \.94902 rg$"

    def shaded(*blocks: dict[str, Any]) -> int:
        pdf = render_pdf({"sections": {"grid": list(blocks)}}, None)
        return len(re.findall(shade, _pdf_content_stream(pdf)))

    assert shaded(table) == 1
    assert shaded(table, totals) == 2
