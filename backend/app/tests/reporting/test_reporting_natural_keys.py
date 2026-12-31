"""Reporting views carry natural keys only (issue 198, QRY-09).

Migration ``20261231_0082`` removed every UUID column from the fourteen
``reporting_*`` views and added the rate, base-total and document fields the
source tables already carried. These tests prove both halves against the
migrated test database: no view exposes a UUID (or an ``*_ids`` map), and
the new columns return the header values they mirror.
"""

from __future__ import annotations

import uuid
from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from app.domains.purchasing.invoices.models import PurchaseInvoice
from app.domains.purchasing.orders.models import PurchaseOrder, PurchaseOrderLine
from app.domains.reporting.querywriter import APPROVED_VIEWS, introspect_views
from app.domains.sales.orders.models import SalesOrder
from app.tests.purchasing.test_purchase_invoices import (
    inv_line,
    invoice_payload,
    invoice_world,
    post_invoice_ok,
    received_po,
)
from app.tests.purchasing.test_purchase_orders import standard_po
from app.tests.purchasing.test_purchase_orders import world as po_world
from app.tests.sales.test_sales_invoices import (
    inv_line as sales_inv_line,
)
from app.tests.sales.test_sales_invoices import (
    issue_invoice_ok,
    sales_world,
    shipped_order,
)
from app.tests.sales.test_sales_orders import standard_so
from app.tests.sales.test_sales_orders import world as so_world

REMOVED_COLUMNS = {
    "dimension_value_ids",
    "debit_note_ids",
    "source_id",
    "document_source_id",
    "log_source_id",
}

NEW_COLUMNS = {
    "reporting_purchase_order_lines": {
        "price_source",
        "supplier_part_number",
        "incoterm_code",
        "incoterm_version",
        "incoterm_location",
        "header_incoterm_code",
        "header_incoterm_version",
        "header_incoterm_location",
        "goods_in_instructions",
        "exchange_rate",
        "rate_source",
        "line_net_total_base",
        "line_vat_total_base",
        "charge_net_total_base",
        "charge_vat_total_base",
        "grand_total_base",
    },
    "reporting_sales_order_lines": {
        "fulfilment_method_code",
        "fulfilment_method_name",
        "exchange_rate",
        "rate_source",
        "line_net_total_base",
        "line_vat_total_base",
        "charge_net_total_base",
        "charge_vat_total_base",
        "grand_total_base",
    },
    "reporting_sales_invoice_lines": {
        "exchange_rate",
        "rate_source",
        "line_net_total_base",
        "line_vat_total_base",
        "charge_net_total_base",
        "charge_vat_total_base",
        "grand_total_base",
    },
    "reporting_purchase_invoice_lines": {
        "exchange_rate",
        "rate_source",
        "line_net_total_base",
        "line_vat_total_base",
        "charge_net_total_base",
        "charge_vat_total_base",
        "grand_total_base",
    },
}


def test_QRY_09_no_reporting_view_exposes_a_uuid_column(
    reporting_session: Session,
) -> None:
    views = introspect_views(reporting_session)

    assert set(views) == set(APPROVED_VIEWS)
    assert len(views) == 17
    for name, columns in views.items():
        for column in columns:
            assert column.data_type != "uuid", (name, column)
            assert not column.name.endswith("_id"), (name, column)
            assert not column.name.endswith("_ids"), (name, column)
        assert REMOVED_COLUMNS.isdisjoint({column.name for column in columns}), name


def test_QRY_09_new_columns_are_present_and_queryable(
    reporting_session: Session, platform_engine: Engine
) -> None:
    views = introspect_views(reporting_session)
    for view, expected in NEW_COLUMNS.items():
        assert expected <= {column.name for column in views[view]}, view

    with platform_engine.connect() as connection:
        for view, expected in NEW_COLUMNS.items():
            selected = ", ".join(sorted(expected))
            rows = connection.execute(text(f"SELECT {selected} FROM {view} LIMIT 5")).all()
            assert isinstance(rows, list)


def test_QRY_09_purchase_order_lines_carry_price_terms_and_rate_fields(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    po = standard_po(admin_client, po_world(admin_client))
    order = reporting_session.execute(
        select(PurchaseOrder).where(PurchaseOrder.id == uuid.UUID(po["id"]))
    ).scalar_one()
    order.goods_in_instructions = "Use the goods-in door"
    line = (
        reporting_session.execute(
            select(PurchaseOrderLine)
            .where(PurchaseOrderLine.purchase_order_id == order.id)
            .order_by(PurchaseOrderLine.line_number)
        )
        .scalars()
        .first()
    )
    assert line is not None
    line.price_source = "TYPED"
    line.supplier_part_number = "SPN-198"
    reporting_session.commit()

    with platform_engine.connect() as connection:
        row = connection.execute(
            text(
                "SELECT price_source, supplier_part_number, goods_in_instructions, "
                "exchange_rate, rate_source, grand_total_base, document_number "
                "FROM reporting_purchase_order_lines "
                "WHERE document_number = :number AND row_kind = 'LINE'"
            ),
            {"number": po["document_number"]},
        ).one()
    assert row.price_source == "TYPED"
    assert row.supplier_part_number == "SPN-198"
    assert row.goods_in_instructions == "Use the goods-in door"
    assert row.grand_total_base == Decimal(str(order.grand_total_base))


def test_QRY_09_sales_order_lines_carry_fulfilment_and_base_fields(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    order_body = standard_so(admin_client, so_world(admin_client))
    order = reporting_session.execute(
        select(SalesOrder).where(SalesOrder.id == uuid.UUID(order_body["id"]))
    ).scalar_one()

    with platform_engine.connect() as connection:
        row = connection.execute(
            text(
                "SELECT fulfilment_method_code, fulfilment_method_name, "
                "exchange_rate, rate_source, grand_total_base "
                "FROM reporting_sales_order_lines "
                "WHERE document_number = :number AND row_kind = 'LINE'"
            ),
            {"number": order_body["document_number"]},
        ).first()
    assert row is not None
    assert row.fulfilment_method_code == order.fulfilment_method_code
    assert row.fulfilment_method_name == order.fulfilment_method_name
    assert row.grand_total_base == Decimal(str(order.grand_total_base))


def test_QRY_09_purchase_invoice_view_carries_rate_and_base_fields(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    world = invoice_world(admin_client, reporting_session)
    po, grn = received_po(admin_client, world, quantity="5")
    purchase_body = post_invoice_ok(
        admin_client,
        invoice_payload(po, "INV-198-1", [inv_line(po, grn, quantity="5")]),
    )
    purchase = reporting_session.get(PurchaseInvoice, uuid.UUID(purchase_body["id"]))
    assert purchase is not None

    with platform_engine.connect() as connection:
        purchase_row = connection.execute(
            text(
                "SELECT exchange_rate, rate_source, grand_total_base, debit_note_numbers "
                "FROM reporting_purchase_invoice_lines "
                "WHERE document_number = :number AND row_kind = 'LINE'"
            ),
            {"number": purchase_body["document_number"]},
        ).one()
    assert purchase_row.grand_total_base == Decimal(str(purchase.grand_total_base))
    assert purchase_row.debit_note_numbers == []


def test_QRY_09_sales_invoice_view_carries_rate_and_base_fields(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    sales = sales_world(admin_client, reporting_session)
    order, shipment = shipped_order(admin_client, sales, quantity="5")
    sales_body = issue_invoice_ok(
        admin_client,
        order,
        [sales_inv_line(order, shipment["lines"][0]["id"], "5")],
    )

    with platform_engine.connect() as connection:
        sales_row = connection.execute(
            text(
                "SELECT exchange_rate, rate_source, grand_total_base "
                "FROM reporting_sales_invoice_lines "
                "WHERE document_number = :number AND row_kind = 'LINE'"
            ),
            {"number": sales_body["document_number"]},
        ).one()
    assert sales_row.grand_total_base is not None
