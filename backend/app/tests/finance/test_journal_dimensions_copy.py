"""Subledger journal dimension copying (DIM-03/DIM-05, ADR-0019 + ruling).

Every subledger journal copies its source line's dimension map onto the
posted journal lines, grouped by (accounts, map) and filtered to the
dimensions applicable to each line's account type: an ALL dimension
(``TSTPROJ``) captures everywhere, a PL_ONLY dimension (``TSTDEPT``)
captures only on P&L lines and drops off balance-sheet lines. A source
line without the dimension posts fine — the line simply carries no row
for it (missing never blocks).
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.finance.dimensions.models import (
    Dimension,
    DimensionValue,
    JournalLineDimension,
    read_dimension_map,
)
from app.domains.finance.dimensions.services import DimensionRegistry
from app.domains.finance.ledger.models import Account, JournalEntry
from app.domains.inventory.stock.models import StockDocumentLine
from app.tests.purchasing.test_payments_returns import (
    alloc,
    payment_payload,
    post_payment_ok,
    post_return_ok,
    return_payload,
)
from app.tests.purchasing.test_purchase_invoices import (
    inv_line,
    invoice_payload,
    invoice_world,
    post_invoice_ok,
)
from app.tests.purchasing.test_purchase_orders import command as po_command
from app.tests.purchasing.test_purchase_orders import line_payload as po_line_payload
from app.tests.purchasing.test_purchase_orders import standard_po
from app.tests.purchasing.test_receiving import (
    payload_for,
    post_receipt_ok,
    receipt_line,
)
from app.tests.sales.test_fulfilment import (
    acknowledge_ok,
    create_shipment_ok,
    dispatch_ok,
    stock_in,
)
from app.tests.sales.test_sales_invoices import (
    create_return_ok,
    credit_line,
    issue_credit_note,
    issue_invoice_ok,
    post_write_off_ok,
    receipt_alloc,
    return_receipt_ok,
    sales_world,
)
from app.tests.sales.test_sales_invoices import (
    inv_line as sales_inv_line,
)
from app.tests.sales.test_sales_invoices import (
    post_receipt_ok as post_customer_receipt_ok,
)
from app.tests.sales.test_sales_orders import get_so, standard_so
from app.tests.sales.test_sales_orders import line_payload as so_line_payload

_BS_DIMS = {"TSTPROJ": "PRJA"}
_PL_DIMS = {"TSTPROJ": "PRJA", "TSTDEPT": "OPS"}


def _dimension_setup(
    session: Session,
) -> tuple[
    tuple[Dimension, dict[str, DimensionValue]], tuple[Dimension, dict[str, DimensionValue]]
]:
    """TSTPROJ (ALL) + TSTDEPT (PL_ONLY), two values each, NO master defaults."""

    registry = DimensionRegistry(session)
    proj = registry.create(actor="system", code="TSTPROJ", name="Test Project", required_for="ALL")
    proj_values = {
        code: registry.create_value(actor="system", dimension_id=proj.id, code=code, name=code)
        for code in ("PRJA", "PRJB")
    }
    dept = registry.create(
        actor="system", code="TSTDEPT", name="Test Department", required_for="PL_ONLY"
    )
    dept_values = {
        code: registry.create_value(actor="system", dimension_id=dept.id, code=code, name=code)
        for code in ("OPS", "FIN")
    }
    session.commit()
    return (proj, proj_values), (dept, dept_values)


def _dim_entries(
    proj_pack: tuple[Dimension, dict[str, DimensionValue]],
    dept_pack: tuple[Dimension, dict[str, DimensionValue]],
) -> list[dict[str, str]]:
    proj, proj_values = proj_pack
    dept, dept_values = dept_pack
    return [
        {"dimension_id": str(proj.id), "value_id": str(proj_values["PRJA"].id)},
        {"dimension_id": str(dept.id), "value_id": str(dept_values["OPS"].id)},
    ]


_JournalRow = tuple[str, Decimal, Decimal, dict[str, str]]


def _journal_rows(engine: Engine, source_type: str, source_prefix: str) -> list[_JournalRow]:
    """(account_code, debit, credit, {dimension_code: value_code}) per journal line."""

    with Session(engine) as session:
        entries = list(
            session.execute(
                select(JournalEntry)
                .where(
                    JournalEntry.source_type == source_type,
                    JournalEntry.source_id.like(f"{source_prefix}%"),
                )
                .order_by(JournalEntry.created_at, JournalEntry.id)
            )
            .scalars()
            .all()
        )
        rows: list[_JournalRow] = []
        for entry in entries:
            for line in sorted(entry.lines, key=lambda row: row.line_number):
                account = session.get(Account, line.account_id)
                assert account is not None
                dims = {
                    row.dimension_code: row.value_code
                    for row in session.execute(
                        select(JournalLineDimension).where(
                            JournalLineDimension.journal_line_id == line.id
                        )
                    )
                    .scalars()
                    .all()
                }
                rows.append((account.code, line.debit, line.credit, dims))
        return rows


def _dims_for(rows: list[_JournalRow], account_code: str) -> dict[str, str]:
    matches = [row for row in rows if row[0] == account_code]
    assert len(matches) == 1, rows
    return matches[0][3]


def _confirmed_po(
    client: TestClient,
    w: dict[str, Any],
    entries: list[dict[str, str]] | None,
    *,
    quantity: str = "5",
    unit_cost: str = "10.0000",
) -> dict[str, Any]:
    line_kwargs: dict[str, Any] = {"quantity": quantity, "unit_cost": unit_cost}
    if entries is not None:
        line_kwargs["dimensions"] = entries
    order = standard_po(client, w, lines=[po_line_payload(w["product"]["id"], **line_kwargs)])
    confirmed = po_command(client, order["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    body: dict[str, Any] = confirmed.json()
    return body


def _receive(client: TestClient, w: dict[str, Any], po: dict[str, Any]) -> dict[str, Any]:
    return post_receipt_ok(
        client,
        payload_for(
            po,
            [receipt_line(po, quantity="5", location_id=w["location"]["id"])],
        ),
    )


def _dimensioned_purchase_invoice(
    client: TestClient,
    session: Session,
    *,
    reference: str,
    invoice_unit_cost: str = "10.0000",
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any], dict[str, Any]]:
    """Invoice world + dimensioned received PO + recorded invoice."""

    proj_pack, dept_pack = _dimension_setup(session)
    w = invoice_world(client, session)
    po = _confirmed_po(client, w, _dim_entries(proj_pack, dept_pack))
    grn = _receive(client, w, po)
    invoice = post_invoice_ok(
        client,
        invoice_payload(
            po,
            reference,
            [inv_line(po, grn, quantity="5", unit_cost=invoice_unit_cost)],
        ),
    )
    return w, po, grn, invoice


def _shipped_dimensioned_order(
    client: TestClient,
    session: Session,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """Sales world + dispatched order whose SO line carries both dimensions."""

    proj_pack, dept_pack = _dimension_setup(session)
    w = sales_world(client, session)
    stock_in(client, w, quantity="10", unit_cost="2.0000")
    order = standard_so(
        client,
        w,
        lines=[
            so_line_payload(
                w["product"]["id"],
                quantity="5",
                dimensions=_dim_entries(proj_pack, dept_pack),
                dimension_override_reason="Dimension copy test.",
            )
        ],
    )
    acknowledge_ok(client, order["id"])
    shipment = create_shipment_ok(client, order["id"])[0]
    dispatched = dispatch_ok(client, shipment["id"], {"carrier": "DPD"})
    return w, get_so(client, order["id"]), dispatched


def test_grn_journal_copies_po_line_dimensions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    proj_pack, dept_pack = _dimension_setup(ledger_session)
    w = invoice_world(admin_client, ledger_session)
    po = _confirmed_po(admin_client, w, _dim_entries(proj_pack, dept_pack))
    grn = _receive(admin_client, w, po)

    # The Stock IN document line snapshots the full PO-line map.
    with Session(platform_engine) as session:
        stock_lines = list(
            session.execute(
                select(StockDocumentLine).where(
                    StockDocumentLine.stock_document_id == uuid.UUID(grn["stock_document_id"])
                )
            )
            .scalars()
            .all()
        )
        assert [read_dimension_map(row) for row in stock_lines] == [
            {
                str(proj_pack[0].id): str(proj_pack[1]["PRJA"].id),
                str(dept_pack[0].id): str(dept_pack[1]["OPS"].id),
            }
        ]

    # GRNI journal: both sides are balance sheet, so only the ALL
    # dimension is captured; the PL_ONLY entry drops off (DIM-03).
    rows = _journal_rows(platform_engine, "GOODS_RECEIPT", grn["id"])
    assert _dims_for(rows, "1300") == _BS_DIMS  # Dr Inventory
    assert _dims_for(rows, "2150") == _BS_DIMS  # Cr GRNI


def test_purchase_invoice_journal_copies_po_line_dimensions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    _w, _po, _grn, invoice = _dimensioned_purchase_invoice(
        admin_client, ledger_session, reference="DIM-PI-1", invoice_unit_cost="11.0000"
    )

    rows = _journal_rows(platform_engine, "PURCHASE_INVOICE", invoice["id"])
    assert _dims_for(rows, "2150") == _BS_DIMS  # Dr GRNI (liability)
    assert _dims_for(rows, "2300") == _BS_DIMS  # Dr VAT Input (asset)
    # PPV is an EXPENSE (P&L) account: it carries the full copied map.
    assert _dims_for(rows, "5150") == _PL_DIMS
    assert _dims_for(rows, "2100") == _BS_DIMS  # Cr AP control (liability)


def test_sales_invoice_journal_copies_so_line_dimensions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    _w, order, dispatched = _shipped_dimensioned_order(admin_client, ledger_session)

    # COGS at dispatch: COGS (P&L) carries both dimensions, Inventory
    # (balance sheet) carries only the ALL dimension.
    cogs_rows = _journal_rows(platform_engine, "SHIPMENT", dispatched["id"])
    assert _dims_for(cogs_rows, "5100") == _PL_DIMS
    assert _dims_for(cogs_rows, "1300") == _BS_DIMS

    invoice = issue_invoice_ok(
        admin_client, order, [sales_inv_line(order, dispatched["lines"][0]["id"], "5")]
    )
    rows = _journal_rows(platform_engine, "SALES_INVOICE", invoice["id"])
    assert _dims_for(rows, "1200") == _BS_DIMS  # Dr AR control (asset)
    assert _dims_for(rows, "4100") == _PL_DIMS  # Cr Revenue (P&L)
    assert _dims_for(rows, "2200") == _BS_DIMS  # Cr VAT Output (liability)


def test_credit_note_journal_copies_original_so_line_dimensions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    _w, order, dispatched = _shipped_dimensioned_order(admin_client, ledger_session)
    invoice = issue_invoice_ok(
        admin_client, order, [sales_inv_line(order, dispatched["lines"][0]["id"], "5")]
    )
    response = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "2")])
    assert response.status_code == 201, response.text
    credit_note = response.json()

    rows = _journal_rows(platform_engine, "CREDIT_NOTE", credit_note["id"])
    assert _dims_for(rows, "4100") == _PL_DIMS  # Dr Revenue (P&L)
    assert _dims_for(rows, "2200") == _BS_DIMS  # Dr VAT Output (liability)
    assert _dims_for(rows, "1200") == _BS_DIMS  # Cr AR control (asset)


def test_supplier_payment_journal_copies_po_line_dimensions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    w, _po, _grn, invoice = _dimensioned_purchase_invoice(
        admin_client, ledger_session, reference="DIM-PAY-1"
    )
    amount = str(invoice["grand_total"])
    payment = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            amount,
            allocations=[alloc(invoice["id"], amount)],
        ),
    )

    rows = _journal_rows(platform_engine, "PAYMENT", payment["id"])
    assert _dims_for(rows, "2100") == _BS_DIMS  # Dr AP control (liability)
    assert _dims_for(rows, "1100") == _BS_DIMS  # Cr Bank (asset), mirrors AP


def test_customer_receipt_journal_copies_so_line_dimensions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    w, order, dispatched = _shipped_dimensioned_order(admin_client, ledger_session)
    invoice = issue_invoice_ok(
        admin_client, order, [sales_inv_line(order, dispatched["lines"][0]["id"], "5")]
    )
    amount = str(invoice["grand_total"])
    receipt = post_customer_receipt_ok(
        admin_client,
        w["customer"]["id"],
        amount,
        allocations=[receipt_alloc(invoice["id"], amount)],
    )

    rows = _journal_rows(platform_engine, "RECEIPT", receipt["id"])
    assert _dims_for(rows, "1100") == _BS_DIMS  # Dr Bank (asset)
    assert _dims_for(rows, "1200") == _BS_DIMS  # Cr AR control (asset)


def test_write_off_journal_copies_so_line_dimensions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    _w, order, dispatched = _shipped_dimensioned_order(admin_client, ledger_session)
    invoice = issue_invoice_ok(
        admin_client, order, [sales_inv_line(order, dispatched["lines"][0]["id"], "5")]
    )
    allocation = post_write_off_ok(admin_client, invoice["id"], "10.00")

    rows = _journal_rows(platform_engine, "WRITE_OFF", allocation["id"])
    # Write-off expense is P&L: full map. AR control is balance sheet: ALL only.
    assert _dims_for(rows, "5160") == _PL_DIMS
    assert _dims_for(rows, "1200") == _BS_DIMS


def test_purchase_return_journal_copies_po_line_dimensions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    _w, _po, grn, invoice = _dimensioned_purchase_invoice(
        admin_client, ledger_session, reference="DIM-RET-1"
    )
    body = post_return_ok(admin_client, return_payload(grn, invoice, quantity="2"))

    rows = _journal_rows(platform_engine, "PURCHASE_RETURN", body["id"])
    assert _dims_for(rows, "2100") == _BS_DIMS  # Dr AP control (liability)
    assert _dims_for(rows, "1300") == _BS_DIMS  # Cr Inventory (asset)
    assert _dims_for(rows, "2300") == _BS_DIMS  # Cr VAT Input (asset)


def test_sales_return_restock_journal_copies_so_line_dimensions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    w, order, dispatched = _shipped_dimensioned_order(admin_client, ledger_session)
    invoice = issue_invoice_ok(
        admin_client, order, [sales_inv_line(order, dispatched["lines"][0]["id"], "5")]
    )
    sales_return = create_return_ok(
        admin_client,
        order,
        [
            {
                "sales_order_line_id": order["lines"][0]["id"],
                "sales_invoice_line_id": invoice["lines"][0]["id"],
                "shipment_line_id": dispatched["lines"][0]["id"],
                "quantity": "2",
                "is_stocked": True,
                "disposition": "RESTOCK",
            }
        ],
    )
    return_receipt_ok(
        admin_client,
        sales_return,
        [
            {
                "sales_return_line_id": sales_return["lines"][0]["id"],
                "location_id": w["loc_a"]["id"],
            }
        ],
    )

    rows = _journal_rows(platform_engine, "SALES_RETURN", sales_return["id"])
    assert _dims_for(rows, "1300") == _BS_DIMS  # Dr Inventory (asset)
    assert _dims_for(rows, "5100") == _PL_DIMS  # Cr COGS (P&L)


def test_missing_applicable_dimension_posts_without_capture(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    # ALL + PL_ONLY dimensions configured, no master defaults, and the PO
    # line carries neither: posting succeeds and the journal lines simply
    # carry no dimension rows (missing never blocks, DIM-03 ruling).
    _dimension_setup(ledger_session)
    w = invoice_world(admin_client, ledger_session)
    po = _confirmed_po(admin_client, w, None)
    grn = _receive(admin_client, w, po)

    rows = _journal_rows(platform_engine, "GOODS_RECEIPT", grn["id"])
    assert len(rows) == 2
    for _code, _debit, _credit, dims in rows:
        assert dims == {}
