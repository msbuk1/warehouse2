"""Reporting schema groundwork tests (feature 21, chunk 0).

Covers the R2R-42 aged-AP inputs stamped at purchase-invoice recording
(due date from the supplier payment term, AP control snapshot), the
``is_opening`` cutover marker on both invoice outs (R2R-62), the
``reports:*`` permission grants (catalogue .12), the export settings
defaults, and that the new reporting views select the posted rows their
later report services will read.
"""

from __future__ import annotations

import os
import uuid
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.domains.catalog.models import Product, ProductCategory
from app.domains.finance.dimensions.services import DimensionRegistry
from app.domains.finance.ledger.models import Account
from app.domains.identity.policy import (
    FINANCE_CODE,
    OPERATIONS_CODE,
    PERMISSION_CATALOGUE_VERSION,
    ROLE_PERMISSION_BUNDLES,
    SUPERVISOR_CODE,
    VIEWER_CODE,
)
from app.domains.partners.models import Supplier
from app.domains.purchasing.invoices.models import PurchaseInvoice
from app.domains.warehouse.models import Location
from app.tests.masterdata_helpers import create_payment_term, idempotency_headers
from app.tests.purchasing.test_payments_returns import post_return_ok, return_payload
from app.tests.purchasing.test_purchase_invoices import (
    inv_line,
    invoice_payload,
    invoice_world,
    post_invoice_ok,
    received_po,
)
from app.tests.purchasing.test_purchase_orders import (
    command as po_command,
)
from app.tests.purchasing.test_purchase_orders import (
    line_payload as po_line_payload,
)
from app.tests.purchasing.test_purchase_orders import (
    link as link_product_warehouse,
)
from app.tests.purchasing.test_purchase_orders import (
    make_charge_definition as make_purchase_charge_definition,
)
from app.tests.purchasing.test_purchase_orders import (
    make_product as make_purchase_product,
)
from app.tests.purchasing.test_purchase_orders import (
    standard_po,
)
from app.tests.sales.test_fulfilment import (
    acknowledge_ok,
    create_shipment_ok,
    dispatch_ok,
    stock_in,
)
from app.tests.sales.test_sales_invoices import (
    credit_line,
    issue_credit_note,
    issue_invoice_ok,
    post_receipt_ok,
    receipt_alloc,
    sales_world,
    shipped_order,
)
from app.tests.sales.test_sales_invoices import (
    inv_line as sales_inv_line,
)
from app.tests.sales.test_sales_orders import (
    command as sales_command,
)
from app.tests.sales.test_sales_orders import (
    line_payload as sales_line_payload,
)
from app.tests.sales.test_sales_orders import (
    make_charge_definition as make_sales_charge_definition,
)
from app.tests.sales.test_sales_orders import (
    make_product as make_sales_product,
)
from app.tests.sales.test_sales_orders import standard_so


def _ap_account_id(session: Session) -> uuid.UUID:
    account = session.execute(select(Account).where(Account.code == "2100")).scalar_one()
    return account.id


def _set_supplier_term(session: Session, w: dict[str, Any], term_id: str) -> None:
    supplier = session.get(Supplier, uuid.UUID(w["supplier"]["id"]))
    assert supplier is not None
    supplier.payment_term_id = uuid.UUID(term_id)
    session.commit()


# ---------------------------------------------------------------------------
# R2R-42: purchase invoice snapshots feed aged AP
# ---------------------------------------------------------------------------


def test_R2R_42_purchase_invoice_stamps_due_date_and_ap_control(
    admin_client: TestClient, reporting_session: Session
) -> None:
    w = invoice_world(admin_client, reporting_session)
    term = create_payment_term(admin_client, code="NET30", days=30)
    _set_supplier_term(reporting_session, w, term["id"])
    po, grn = received_po(admin_client, w, quantity="5")
    body = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-STAMP-1", [inv_line(po, grn, quantity="5")])
    )
    document_date = date.fromisoformat(body["document_date"])
    assert body["due_date"] == (document_date + timedelta(days=30)).isoformat()
    assert body["ap_control_account_id"] == str(_ap_account_id(reporting_session))
    assert body["is_opening"] is False
    # The stamps are persisted on the row, not just projected by the presenter.
    reporting_session.expire_all()
    invoice = reporting_session.get(PurchaseInvoice, uuid.UUID(body["id"]))
    assert invoice is not None
    assert invoice.due_date == document_date + timedelta(days=30)
    assert invoice.ap_control_account_id == _ap_account_id(reporting_session)
    assert invoice.is_opening is False


def test_R2R_42_purchase_invoice_without_term_due_date_is_document_date(
    admin_client: TestClient, reporting_session: Session
) -> None:
    w = invoice_world(admin_client, reporting_session)
    po, grn = received_po(admin_client, w, quantity="5")
    body = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-STAMP-2", [inv_line(po, grn, quantity="5")])
    )
    assert body["due_date"] == body["document_date"]
    assert body["ap_control_account_id"] == str(_ap_account_id(reporting_session))


def test_R2R_42_zero_total_invoice_still_stamps_snapshots(
    admin_client: TestClient, reporting_session: Session
) -> None:
    w = invoice_world(admin_client, reporting_session)
    term = create_payment_term(admin_client, code="NET45", days=45)
    _set_supplier_term(reporting_session, w, term["id"])
    po, grn = received_po(admin_client, w, quantity="5", unit_cost="0.0000")
    body = post_invoice_ok(
        admin_client,
        invoice_payload(
            po,
            "INV-STAMP-3",
            [inv_line(po, grn, quantity="5", unit_cost="0.0000")],
        ),
    )
    # No journal posts for a zero-total invoice, but resolution still stamps.
    assert body["journal_entry_id"] is None
    document_date = date.fromisoformat(body["document_date"])
    assert body["due_date"] == (document_date + timedelta(days=45)).isoformat()
    assert body["ap_control_account_id"] == str(_ap_account_id(reporting_session))


# ---------------------------------------------------------------------------
# R2R-62: is_opening defaults false and is exposed on both invoice outs
# ---------------------------------------------------------------------------


def test_R2R_62_sales_invoice_out_exposes_is_opening_false(
    admin_client: TestClient, reporting_session: Session
) -> None:
    w = sales_world(admin_client, reporting_session)
    order, shipment = shipped_order(admin_client, w, quantity="5")
    body = issue_invoice_ok(
        admin_client,
        order,
        [sales_inv_line(order, shipment["lines"][0]["id"], "5")],
    )
    assert body["is_opening"] is False


# ---------------------------------------------------------------------------
# Catalogue .12 grants and settings defaults
# ---------------------------------------------------------------------------


def test_reports_permission_catalogue_12_grants() -> None:
    assert PERMISSION_CATALOGUE_VERSION == "2026-12-29.22"
    finance = ROLE_PERMISSION_BUNDLES[FINANCE_CODE]
    assert {
        "reports:financial:view",
        "reports:operational:view",
        "reports:export",
        "reports:view",
    } <= finance
    operations = ROLE_PERMISSION_BUNDLES[OPERATIONS_CODE]
    assert {"reports:operational:view", "reports:export"} <= operations
    assert "reports:financial:view" not in operations
    for code in (SUPERVISOR_CODE, VIEWER_CODE):
        bundle = ROLE_PERMISSION_BUNDLES[code]
        assert "reports:operational:view" in bundle
        assert "reports:financial:view" not in bundle
        assert "reports:export" not in bundle


def test_report_export_settings_defaults() -> None:
    assert Settings.model_fields["report_export_max_rows"].default == 100000
    assert Settings.model_fields["report_export_deadline_seconds"].default == 120
    assert Settings.model_fields["report_export_expiry_days"].default == 7
    assert Settings.model_fields["dormant_default_days"].default == 90


# ---------------------------------------------------------------------------
# Reporting views select the posted rows (migration-created read models)
# ---------------------------------------------------------------------------


def test_reporting_views_expose_posted_purchase_invoice(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, reporting_session)
    po, grn = received_po(admin_client, w, quantity="5")
    body = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-VIEW-1", [inv_line(po, grn, quantity="5")])
    )
    with platform_engine.connect() as connection:
        journal_rows = connection.execute(
            text(
                "SELECT account_code, credit, dimensions FROM reporting_journal_lines "
                "WHERE source_id = :source_id AND status = 'POSTED'"
            ),
            {"source_id": body["id"]},
        ).all()
        purchase_rows = connection.execute(
            text(
                "SELECT row_kind, status, ap_control_account_id, due_date "
                "FROM reporting_purchase_invoice_lines WHERE invoice_id = :invoice_id"
            ),
            {"invoice_id": body["id"]},
        ).all()
        allocation_count = connection.execute(
            text("SELECT COUNT(*) FROM reporting_allocations")
        ).scalar_one()
    assert journal_rows
    assert any(
        row.account_code == "2100" and Decimal(str(row.credit)) == Decimal("60.00")
        for row in journal_rows
    )
    # No dimensions were captured on this invoice path: empty objects, not NULL.
    assert all(row.dimensions == {} for row in journal_rows)
    assert len(purchase_rows) == 1
    assert purchase_rows[0].row_kind == "LINE"
    assert purchase_rows[0].ap_control_account_id == _ap_account_id(reporting_session)
    assert purchase_rows[0].due_date is not None
    assert allocation_count == 0


def test_reporting_views_expose_posted_sales_invoice(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, reporting_session)
    order, shipment = shipped_order(admin_client, w, quantity="5")
    body = issue_invoice_ok(
        admin_client,
        order,
        [sales_inv_line(order, shipment["lines"][0]["id"], "5")],
    )
    with platform_engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT row_kind, status, is_opening, net_amount, "
                "sales_order_id, sales_order_number, shipment_id, shipment_number "
                "FROM reporting_sales_invoice_lines WHERE invoice_id = :invoice_id"
            ),
            {"invoice_id": body["id"]},
        ).all()
        balance_rows = connection.execute(
            text("SELECT COUNT(*) FROM reporting_account_daily_balances")
        ).scalar_one()
        stock_balance_count = connection.execute(
            text("SELECT COUNT(*) FROM reporting_stock_balances")
        ).scalar_one()
        movement_count = connection.execute(
            text("SELECT COUNT(*) FROM reporting_stock_movements")
        ).scalar_one()
    assert len(rows) == 1
    assert rows[0].row_kind == "LINE"
    assert rows[0].status == "ISSUED"
    assert rows[0].is_opening is False
    # Each line links to its order and to the shipment it was billed from.
    assert (str(rows[0].sales_order_id), rows[0].sales_order_number) == (
        order["id"],
        order["document_number"],
    )
    assert (str(rows[0].shipment_id), rows[0].shipment_number) == (
        shipment["id"],
        shipment["document_number"],
    )
    assert balance_rows > 0
    assert stock_balance_count > 0
    assert movement_count > 0


# ---------------------------------------------------------------------------
# Migration 0042 backfill (test_dimensions 0022 round-trip precedent)
# ---------------------------------------------------------------------------


def test_0042_backfill_stamps_legacy_purchase_invoices(
    test_database_url: str, platform_engine: Engine
) -> None:
    """Legacy invoices gain the AP control/due-date snapshots at upgrade.

    One distinct LIABILITY control credit stamps the control; several
    distinct credits or no journal leave it NULL; the due date always
    derives from document date plus supplier terms (fallback 0 days).
    """

    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine

    _ = platform_engine  # ensure the suite DB exists before raw alembic runs
    backend_dir = Path(__file__).resolve().parents[3]
    config = Config(str(backend_dir / "alembic.ini"))
    config.set_main_option("script_location", str(backend_dir / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    from app.core.config import get_settings

    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    ids = {
        name: uuid.uuid4()
        for name in (
            "term",
            "sup_term",
            "sup_none",
            "warehouse",
            "po",
            "ap1",
            "ap2",
            "expense",
            "inv1",
            "inv2",
            "inv3",
            "je1",
            "je2",
        )
    }
    try:
        command.downgrade(config, "20261215_0041")
        with engine.begin() as connection:
            connection.execute(
                text(
                    "TRUNCATE purchase_invoice, journal_line, journal_entry, "
                    "purchase_order, supplier, warehouse, payment_term, account CASCADE"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO payment_term (id, code, name, days, version, "
                    "is_active, created_by, updated_by) VALUES (:id, 'BF30', "
                    "'Backfill 30', 30, 1, true, 'system', 'system')"
                ),
                {"id": ids["term"]},
            )
            for key, code, term in (
                ("sup_term", "SUP-BF30", ids["term"]),
                ("sup_none", "SUP-BFNONE", None),
            ):
                connection.execute(
                    text(
                        "INSERT INTO supplier (id, code, name, payment_term_id, "
                        "currency, version, is_active, created_by, updated_by) "
                        "VALUES (:id, :code, :code, :term, 'GBP', 1, true, "
                        "'system', 'system')"
                    ),
                    {"id": ids[key], "code": code, "term": term},
                )
            connection.execute(
                text(
                    "INSERT INTO warehouse (id, code, name, version, is_active, "
                    "created_by, updated_by) VALUES (:id, 'WH-BF', 'Backfill WH', "
                    "1, true, 'system', 'system')"
                ),
                {"id": ids["warehouse"]},
            )
            for key, code, typ, control in (
                ("ap1", "2990", "LIABILITY", True),
                ("ap2", "2991", "LIABILITY", True),
                ("expense", "5990", "EXPENSE", False),
            ):
                connection.execute(
                    text(
                        "INSERT INTO account (id, code, name, account_type, "
                        "is_header, is_control, is_system, version, is_active, "
                        "created_by, updated_by) VALUES (:id, :code, :code, "
                        ":typ, false, :control, false, 1, true, 'system', 'system')"
                    ),
                    {
                        "id": ids[key],
                        "code": code,
                        "typ": typ,
                        "control": control,
                    },
                )
            connection.execute(
                text(
                    "INSERT INTO purchase_order (id, document_type, "
                    "document_number, status, version, currency_code, "
                    "created_by, updated_by, supplier_id, warehouse_id, "
                    "order_date) VALUES (:id, 'PURCHASE_ORDER', 'PO-BF-1', 50, "
                    "1, 'GBP', 'system', 'system', :sup, :wh, DATE '2026-04-01')"
                ),
                {"id": ids["po"], "sup": ids["sup_term"], "wh": ids["warehouse"]},
            )

            def invoice(inv_key: str, sup_key: str, number: str, ref: str, doc: str) -> None:
                connection.execute(
                    text(
                        "INSERT INTO purchase_invoice (id, document_type, "
                        "document_number, status, version, currency_code, "
                        "created_by, updated_by, purchase_order_id, supplier_id, "
                        "invoice_reference, document_date, accounting_date, "
                        "match_result) VALUES (:id, 'PURCHASE_INVOICE', :num, "
                        "'RECORDED', 1, 'GBP', 'system', 'system', :po, :sup, "
                        ":ref, :doc, :doc, 'MATCHED')"
                    ),
                    {
                        "id": ids[inv_key],
                        "num": number,
                        "po": ids["po"],
                        "sup": ids[sup_key],
                        "ref": ref,
                        "doc": doc,
                    },
                )

            def journal(je_key: str, inv_key: str, number: str, lines: Any) -> None:
                connection.execute(
                    text(
                        "INSERT INTO journal_entry (id, journal_number, "
                        "document_date, accounting_date, description, status, "
                        "source_type, source_id, version) VALUES (:id, :num, "
                        "DATE '2026-04-10', DATE '2026-04-10', 'backfill probe', "
                        "'POSTED', 'PURCHASE_INVOICE', :src, 1)"
                    ),
                    {"id": ids[je_key], "num": number, "src": str(ids[inv_key])},
                )
                for line_number, (acct, debit, credit) in enumerate(lines, start=1):
                    connection.execute(
                        text(
                            "INSERT INTO journal_line (id, journal_entry_id, "
                            "line_number, account_id, debit, credit) VALUES "
                            "(gen_random_uuid(), :je, :n, :acct, :debit, :credit)"
                        ),
                        {
                            "je": ids[je_key],
                            "n": line_number,
                            "acct": ids[acct],
                            "debit": debit,
                            "credit": credit,
                        },
                    )

            invoice("inv1", "sup_term", "PIN-BF-1", "BF-REF-1", "2026-04-10")
            journal("je1", "inv1", "JE-BF-1", [("expense", 10, 0), ("ap1", 0, 10)])
            invoice("inv2", "sup_term", "PIN-BF-2", "BF-REF-2", "2026-04-10")
            journal(
                "je2",
                "inv2",
                "JE-BF-2",
                [("expense", 10, 0), ("ap1", 0, 6), ("ap2", 0, 4)],
            )
            invoice("inv3", "sup_none", "PIN-BF-3", "BF-REF-3", "2026-04-15")

        command.upgrade(config, "head")
        with engine.connect() as connection:
            rows = {
                row.document_number: row
                for row in connection.execute(
                    text(
                        "SELECT document_number, due_date, "
                        "ap_control_account_id, is_opening FROM purchase_invoice"
                    )
                )
            }
        assert rows["PIN-BF-1"].ap_control_account_id == ids["ap1"]
        assert rows["PIN-BF-1"].due_date == date(2026, 5, 10)
        assert rows["PIN-BF-2"].ap_control_account_id is None
        assert rows["PIN-BF-2"].due_date == date(2026, 5, 10)
        assert rows["PIN-BF-3"].ap_control_account_id is None
        assert rows["PIN-BF-3"].due_date == date(2026, 4, 15)
        assert all(row.is_opening is False for row in rows.values())
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


# ---------------------------------------------------------------------------
# QRY-09: reporting views expose business-readable codes and names
# ---------------------------------------------------------------------------


def _account_by_code(session: Session, code: str) -> Account:
    account = session.execute(select(Account).where(Account.code == code)).scalar_one()
    return account


def _post_account(client: TestClient, *, code: str, name: str, account_type: str) -> dict[str, Any]:
    response = client.post(
        "/api/v1/accounts",
        json={"code": code, "name": name, "account_type": account_type},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def test_QRY_09_reporting_views_expose_business_codes_and_names(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, reporting_session)
    location_row = reporting_session.get(Location, uuid.UUID(w["loc_a"]["id"]))
    assert location_row is not None
    location_row.name = "Aisle A"
    reporting_session.commit()

    order, shipment = shipped_order(admin_client, w, quantity="5")
    invoice = issue_invoice_ok(
        admin_client,
        order,
        [sales_inv_line(order, shipment["lines"][0]["id"], "5")],
    )
    post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "6.00",
        allocations=[receipt_alloc(invoice["id"], "6.00")],
        document_date=date.today().isoformat(),
    )
    credit_response = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "1")])
    assert credit_response.status_code == 201, credit_response.text
    credit = credit_response.json()

    # Manual journal reversal links and dimension names.
    asset_account = _post_account(
        admin_client, code="9001", name="Query Test Asset", account_type="ASSET"
    )
    revenue_account = _post_account(
        admin_client, code="9002", name="Query Test Revenue", account_type="REVENUE"
    )
    created = admin_client.post(
        "/api/v1/journals",
        json={
            "document_date": date.today().isoformat(),
            "description": "QRY-09 reversal probe",
            "lines": [
                {"account_id": asset_account["id"], "debit": "5.00", "credit": "0"},
                {"account_id": revenue_account["id"], "debit": "0", "credit": "5.00"},
            ],
        },
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    journal = created.json()
    reversed_response = admin_client.post(
        f"/api/v1/journals/{journal['id']}/reverse",
        json={"description": "QRY-09 reversal"},
        headers=idempotency_headers(),
    )
    assert reversed_response.status_code == 200, reversed_response.text
    reversal = reversed_response.json()

    registry = DimensionRegistry(reporting_session)
    dimension = registry.create(actor="test", code="DEPT", name="Department", required_for="NONE")
    dimension_value = registry.create_value(
        actor="test", dimension_id=dimension.id, code="OPS", name="Operations"
    )
    reporting_session.commit()
    dim_journal_response = admin_client.post(
        "/api/v1/journals",
        json={
            "document_date": date.today().isoformat(),
            "description": "QRY-09 dimension probe",
            "lines": [
                {"account_id": asset_account["id"], "debit": "7.00", "credit": "0"},
                {
                    "account_id": revenue_account["id"],
                    "debit": "0",
                    "credit": "7.00",
                    "dimensions": [
                        {
                            "dimension_id": str(dimension.id),
                            "value_id": str(dimension_value.id),
                        }
                    ],
                },
            ],
        },
        headers=idempotency_headers(),
    )
    assert dim_journal_response.status_code == 201, dim_journal_response.text
    dim_journal = dim_journal_response.json()

    # A lot-tracked receipt proves the lot/serial/expiry joins on movements.
    lot_product = make_sales_product(
        admin_client,
        sku="LOT-QRY-09",
        lot_tracked=True,
        lot_policy="FEFO",
        expiry_tracked=True,
    )
    stock_in(
        admin_client,
        w,
        quantity="1",
        unit_cost="1.0000",
        product_id=lot_product["id"],
        lot_number="LOT-QRY-1",
        expiry_date="2027-01-31",
    )

    customer_id = uuid.UUID(w["customer"]["id"])
    product_id = uuid.UUID(w["product"]["id"])
    sales_revenue_account = _account_by_code(reporting_session, "4100")
    ar_account = _account_by_code(reporting_session, "1200")
    product_row = reporting_session.get(Product, product_id)
    assert product_row is not None
    category = reporting_session.get(ProductCategory, product_row.category_id)
    assert category is not None

    with platform_engine.connect() as connection:
        sales_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_sales_invoice_lines "
                    "WHERE invoice_id IN (:invoice_id, :credit_id) ORDER BY line_number"
                ),
                {"invoice_id": invoice["id"], "credit_id": credit["id"]},
            )
            .mappings()
            .all()
        )
        payment_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_allocations WHERE kind = 'PAYMENT_ALLOCATION' "
                    "AND sales_invoice_id = :invoice_id"
                ),
                {"invoice_id": invoice["id"]},
            )
            .mappings()
            .all()
        )
        credit_alloc_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_allocations WHERE kind = 'CREDIT_NOTE_APPLICATION' "
                    "AND allocation_id = :credit_id"
                ),
                {"credit_id": credit["id"]},
            )
            .mappings()
            .all()
        )
        journal_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_journal_lines "
                    "WHERE journal_entry_id IN (:orig_id, :rev_id) "
                    "ORDER BY journal_entry_id, line_number"
                ),
                {"orig_id": journal["id"], "rev_id": reversal["id"]},
            )
            .mappings()
            .all()
        )
        dim_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_journal_lines WHERE journal_entry_id = :journal_id "
                    "ORDER BY line_number"
                ),
                {"journal_id": dim_journal["id"]},
            )
            .mappings()
            .all()
        )
        daily_rows = (
            connection.execute(
                text(
                    "SELECT account_code, account_name FROM reporting_account_daily_balances "
                    "WHERE account_code IN ('4100', '1200')"
                )
            )
            .mappings()
            .all()
        )
        balance_rows = (
            connection.execute(
                text("SELECT * FROM reporting_stock_balances WHERE product_id = :product_id"),
                {"product_id": w["product"]["id"]},
            )
            .mappings()
            .all()
        )
        movement_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_stock_movements WHERE product_id = :product_id "
                    "ORDER BY stock_log_id"
                ),
                {"product_id": w["product"]["id"]},
            )
            .mappings()
            .all()
        )
        lot_movement_rows = (
            connection.execute(
                text("SELECT * FROM reporting_stock_movements WHERE product_id = :product_id"),
                {"product_id": lot_product["id"]},
            )
            .mappings()
            .all()
        )

    # Sales invoice LINE row carries readable customer/product/VAT/account data.
    invoice_rows = [row for row in sales_rows if str(row["invoice_id"]) == invoice["id"]]
    assert len(invoice_rows) == 1
    line_row = invoice_rows[0]
    assert line_row["row_kind"] == "LINE"
    assert line_row["customer_id"] == customer_id
    assert line_row["customer_code"] == w["customer"]["code"]
    assert line_row["customer_name"] == w["customer"]["name"]
    assert line_row["original_invoice_id"] is None
    assert line_row["original_document_number"] is None
    assert line_row["product_id"] == product_id
    assert line_row["product_code"] == w["product"]["sku"]
    assert line_row["product_name"] == w["product"]["description"]
    assert line_row["vat_code"] == w["vat"]["code"]
    assert line_row["vat_code_name"] == w["vat"]["name"]
    assert line_row["posting_account_id"] == sales_revenue_account.id
    assert line_row["posting_account_code"] == sales_revenue_account.code
    assert line_row["posting_account_name"] == sales_revenue_account.name
    assert line_row["ar_control_account_id"] == ar_account.id
    assert line_row["ar_control_account_code"] == ar_account.code
    assert line_row["ar_control_account_name"] == ar_account.name

    # Credit-note line resolves the original invoice document number.
    credit_rows = [row for row in sales_rows if str(row["invoice_id"]) == credit["id"]]
    assert len(credit_rows) == 1
    credit_row = credit_rows[0]
    assert credit_row["invoice_type"] == "CREDIT_NOTE"
    assert str(credit_row["original_invoice_id"]) == invoice["id"]
    assert credit_row["original_document_number"] == invoice["document_number"]
    assert credit_row["customer_code"] == w["customer"]["code"]
    assert credit_row["customer_name"] == w["customer"]["name"]
    assert credit_row["product_code"] == w["product"]["sku"]
    assert credit_row["product_name"] == w["product"]["description"]
    assert credit_row["posting_account_code"] == sales_revenue_account.code

    # Allocations resolve party and control account names; credit-note rows
    # carry the credit note document number.
    assert len(payment_rows) == 1
    payment_row = payment_rows[0]
    assert payment_row["party_type"] == "CUSTOMER"
    assert payment_row["party_id"] == customer_id
    assert payment_row["party_code"] == w["customer"]["code"]
    assert payment_row["party_name"] == w["customer"]["name"]
    assert payment_row["control_account_id"] == ar_account.id
    assert payment_row["control_account_code"] == ar_account.code
    assert payment_row["control_account_name"] == ar_account.name
    assert payment_row["credit_note_number"] is None
    assert len(credit_alloc_rows) == 1
    credit_alloc = credit_alloc_rows[0]
    assert credit_alloc["party_code"] == w["customer"]["code"]
    assert credit_alloc["party_name"] == w["customer"]["name"]
    assert credit_alloc["credit_note_number"] == credit["document_number"]
    assert credit_alloc["control_account_code"] == ar_account.code
    assert credit_alloc["control_account_name"] == ar_account.name

    # Journal reversal journal numbers and dimension value names.
    original_rows = [row for row in journal_rows if str(row["journal_entry_id"]) == journal["id"]]
    reversal_rows = [row for row in journal_rows if str(row["journal_entry_id"]) == reversal["id"]]
    assert original_rows and reversal_rows
    assert all(row["reverses_journal_number"] is None for row in original_rows)
    assert all(
        row["reversed_by_journal_number"] == reversal["journal_number"] for row in original_rows
    )
    assert all(row["dimension_value_names"] == {} for row in original_rows)
    assert all(row["reverses_journal_number"] == journal["journal_number"] for row in reversal_rows)
    assert all(row["reversed_by_journal_number"] is None for row in reversal_rows)
    assert len(dim_rows) == 2
    assert dim_rows[0]["dimensions"] == {}
    assert dim_rows[0]["dimension_value_names"] == {}
    assert dim_rows[1]["dimensions"] == {"DEPT": "OPS"}
    assert dim_rows[1]["dimension_value_ids"] == {"DEPT": str(dimension_value.id)}
    assert dim_rows[1]["dimension_value_names"] == {"DEPT": "Operations"}

    # Daily balances include the account name.
    assert {row["account_name"] for row in daily_rows if row["account_code"] == "4100"} == {
        sales_revenue_account.name
    }

    # Stock balances include category, warehouse and location names.
    loc_a_balances = [row for row in balance_rows if str(row["location_id"]) == w["loc_a"]["id"]]
    assert len(loc_a_balances) == 1
    balance = loc_a_balances[0]
    assert balance["product_code"] == w["product"]["sku"]
    assert balance["product_name"] == w["product"]["description"]
    assert balance["category_code"] == category.code
    assert balance["category_name"] == category.name
    assert balance["warehouse_code"] == w["warehouse"]["code"]
    assert balance["warehouse_name"] == w["warehouse"]["name"]
    assert balance["location_code"] == w["loc_a"]["code"]
    assert balance["location_name"] == "Aisle A"

    # Stock movements include product/location/warehouse labels; untracked
    # movements leave lot columns NULL and a lot receipt resolves its lot.
    assert movement_rows
    for row in movement_rows:
        assert row["product_code"] == w["product"]["sku"]
        assert row["product_name"] == w["product"]["description"]
        assert row["location_code"] == w["loc_a"]["code"]
        assert row["location_name"] == "Aisle A"
        assert row["warehouse_code"] == w["warehouse"]["code"]
        assert row["warehouse_name"] == w["warehouse"]["name"]
        assert row["lot_number"] is None
        assert row["serial_number"] is None
        assert row["lot_expiry_date"] is None
    assert len(lot_movement_rows) == 1
    lot_movement = lot_movement_rows[0]
    assert lot_movement["product_code"] == "LOT-QRY-09"
    assert lot_movement["product_name"] == lot_product["description"]
    assert lot_movement["lot_number"] == "LOT-QRY-1"
    assert lot_movement["serial_number"] is None
    assert lot_movement["lot_expiry_date"] == date(2027, 1, 31)


def test_QRY_09_purchase_views_expose_business_codes_and_names(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, reporting_session)
    po, grn = received_po(admin_client, w, quantity="5")
    invoice = post_invoice_ok(
        admin_client,
        invoice_payload(po, "INV-QRY09-1", [inv_line(po, grn, quantity="5")]),
    )
    returned = post_return_ok(admin_client, return_payload(grn, invoice, quantity="2"))
    debit_note = returned["debit_note"]
    assert debit_note is not None

    service_product = make_purchase_product(
        admin_client,
        sku="SKU-QRY-SVC",
        type_code="SERVICE",
        vat_code_id=w["vat"]["id"],
    )
    link_product_warehouse(
        admin_client, product_id=service_product["id"], warehouse_id=w["warehouse"]["id"]
    )
    service_po = standard_po(
        admin_client,
        w,
        lines=[po_line_payload(service_product["id"], quantity="3", unit_cost="10.0000")],
    )
    confirmed = po_command(admin_client, service_po["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    service_po_body = confirmed.json()
    service_invoice = post_invoice_ok(
        admin_client,
        invoice_payload(
            service_po_body,
            "INV-QRY09-SVC",
            [
                {
                    "purchase_order_line_id": service_po_body["lines"][0]["id"],
                    "quantity": "3",
                    "unit_cost": "10.0000",
                }
            ],
        ),
    )

    ap_account = _account_by_code(reporting_session, "2100")
    expense_account = reporting_session.get(Account, uuid.UUID(w["expense_account_id"]))
    assert expense_account is not None

    with platform_engine.connect() as connection:
        rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_purchase_invoice_lines WHERE invoice_id = :invoice_id"
                ),
                {"invoice_id": invoice["id"]},
            )
            .mappings()
            .all()
        )
        service_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_purchase_invoice_lines WHERE invoice_id = :invoice_id"
                ),
                {"invoice_id": service_invoice["id"]},
            )
            .mappings()
            .all()
        )

    assert len(rows) == 1
    row = rows[0]
    assert row["row_kind"] == "LINE"
    assert row["supplier_id"] == uuid.UUID(w["supplier"]["id"])
    assert row["supplier_code"] == w["supplier"]["code"]
    assert row["supplier_name"] == w["supplier"]["name"]
    assert row["purchase_order_id"] == uuid.UUID(po["id"])
    assert row["purchase_order_number"] == po["document_number"]
    assert row["warehouse_id"] == uuid.UUID(w["warehouse"]["id"])
    assert row["warehouse_code"] == w["warehouse"]["code"]
    assert row["warehouse_name"] == w["warehouse"]["name"]
    assert row["product_id"] == uuid.UUID(w["product"]["id"])
    assert row["product_code"] == w["product"]["sku"]
    assert row["product_name"] == w["product"]["description"]
    assert row["vat_code"] == w["vat"]["code"]
    assert row["vat_code_name"] == w["vat"]["name"]
    # Stock lines clear GRNI, so no purchase-expense posting account.
    assert row["posting_account_id"] is None
    assert row["posting_account_code"] is None
    assert row["posting_account_name"] is None
    assert row["ap_control_account_id"] == ap_account.id
    assert row["ap_control_account_code"] == ap_account.code
    assert row["ap_control_account_name"] == ap_account.name
    assert [str(value) for value in row["debit_note_ids"]] == [debit_note["id"]]
    assert row["debit_note_numbers"] == [debit_note["document_number"]]

    assert len(service_rows) == 1
    service_row = service_rows[0]
    assert service_row["product_code"] == "SKU-QRY-SVC"
    assert service_row["product_name"] == service_product["description"]
    assert service_row["posting_account_id"] == expense_account.id
    assert service_row["posting_account_code"] == expense_account.code
    assert service_row["posting_account_name"] == expense_account.name
    assert service_row["ap_control_account_code"] == ap_account.code
    assert service_row["debit_note_numbers"] == []


def test_QRY_09_all_reporting_views_expose_expected_business_columns(
    platform_engine: Engine,
) -> None:
    expected_columns: dict[str, set[str]] = {
        "reporting_journal_lines": {
            "reverses_journal_number",
            "reversed_by_journal_number",
            "dimension_value_names",
        },
        "reporting_account_daily_balances": {"account_name"},
        "reporting_sales_invoice_lines": {
            "customer_code",
            "customer_name",
            "sales_order_number",
            "shipment_number",
            "original_document_number",
            "product_code",
            "product_name",
            "vat_code",
            "vat_code_name",
            "posting_account_code",
            "posting_account_name",
            "ar_control_account_code",
            "ar_control_account_name",
        },
        "reporting_purchase_invoice_lines": {
            "supplier_code",
            "supplier_name",
            "purchase_order_number",
            "warehouse_code",
            "warehouse_name",
            "product_code",
            "product_name",
            "vat_code",
            "vat_code_name",
            "posting_account_code",
            "posting_account_name",
            "ap_control_account_code",
            "ap_control_account_name",
            "debit_note_numbers",
        },
        "reporting_allocations": {
            "party_code",
            "party_name",
            "control_account_code",
            "control_account_name",
            "credit_note_number",
        },
        "reporting_stock_balances": {
            "category_code",
            "category_name",
            "warehouse_code",
            "warehouse_name",
            "location_name",
        },
        "reporting_stock_movements": {
            "product_code",
            "product_name",
            "location_code",
            "location_name",
            "warehouse_code",
            "warehouse_name",
            "lot_number",
            "serial_number",
            "lot_expiry_date",
        },
        "reporting_sales_order_lines": {
            "status_label",
            "customer_code",
            "customer_name",
            "warehouse_code",
            "warehouse_name",
            "product_code",
            "product_name",
            "vat_code",
            "vat_code_name",
            "posting_account_code",
            "posting_account_name",
            "charge_description",
            "definition_code",
            "definition_name",
        },
        "reporting_purchase_order_lines": {
            "status_label",
            "supplier_code",
            "supplier_name",
            "warehouse_code",
            "warehouse_name",
            "planned_po_number",
            "product_code",
            "product_name",
            "vat_code",
            "vat_code_name",
            "posting_account_code",
            "posting_account_name",
            "charge_description",
            "definition_code",
            "definition_name",
        },
        "reporting_goods_receipt_lines": {
            "status_label",
            "purchase_order_number",
            "supplier_code",
            "supplier_name",
            "warehouse_code",
            "warehouse_name",
            "stock_document_number",
            "product_code",
            "product_name",
            "location_code",
            "location_name",
            "lot_number",
            "serial_number",
            "expiry_date",
            "vat_code",
            "vat_code_name",
            "charge_description",
            "definition_code",
            "definition_name",
            "posting_account_code",
            "posting_account_name",
        },
        "reporting_shipment_lines": {
            "status_label",
            "sales_order_number",
            "customer_code",
            "customer_name",
            "warehouse_code",
            "warehouse_name",
            "stock_document_number",
            "journal_number",
            "product_code",
            "product_name",
            "vat_code",
            "vat_code_name",
            "charge_description",
            "definition_code",
            "definition_name",
            "posting_account_code",
            "posting_account_name",
        },
    }
    companion_columns: dict[str, dict[str, set[str]]] = {
        "reporting_journal_lines": {
            "account_id": {"account_code", "account_name"},
            "reverses_id": {"reverses_journal_number"},
            "reversed_by_id": {"reversed_by_journal_number"},
            "dimension_value_ids": {"dimension_value_names"},
        },
        "reporting_account_daily_balances": {
            "account_id": {"account_code", "account_name"},
        },
        "reporting_sales_invoice_lines": {
            "customer_id": {"customer_code", "customer_name"},
            "sales_order_id": {"sales_order_number"},
            "shipment_id": {"shipment_number"},
            "original_invoice_id": {"original_document_number"},
            "product_id": {"product_code", "product_name"},
            "vat_code_id": {"vat_code", "vat_code_name"},
            "posting_account_id": {"posting_account_code", "posting_account_name"},
            "ar_control_account_id": {
                "ar_control_account_code",
                "ar_control_account_name",
            },
        },
        "reporting_purchase_invoice_lines": {
            "supplier_id": {"supplier_code", "supplier_name"},
            "purchase_order_id": {"purchase_order_number"},
            "warehouse_id": {"warehouse_code", "warehouse_name"},
            "product_id": {"product_code", "product_name"},
            "vat_code_id": {"vat_code", "vat_code_name"},
            "posting_account_id": {"posting_account_code", "posting_account_name"},
            "ap_control_account_id": {
                "ap_control_account_code",
                "ap_control_account_name",
            },
            "debit_note_ids": {"debit_note_numbers"},
        },
        "reporting_allocations": {
            "party_id": {"party_code", "party_name"},
            "control_account_id": {"control_account_code", "control_account_name"},
        },
        "reporting_stock_balances": {
            "category_id": {"category_code", "category_name"},
            "warehouse_id": {"warehouse_code", "warehouse_name"},
            "location_id": {"location_code", "location_name"},
        },
        "reporting_stock_movements": {
            "product_id": {"product_code", "product_name"},
            "location_id": {"location_code", "location_name"},
            "warehouse_id": {"warehouse_code", "warehouse_name"},
            "lot_id": {"lot_number", "serial_number", "lot_expiry_date"},
        },
        "reporting_sales_order_lines": {
            "sales_order_id": {"document_number"},
            "customer_id": {"customer_code", "customer_name"},
            "warehouse_id": {"warehouse_code", "warehouse_name"},
            "product_id": {"product_code", "product_name"},
            "vat_code_id": {"vat_code", "vat_code_name"},
            "posting_account_id": {"posting_account_code", "posting_account_name"},
        },
        "reporting_purchase_order_lines": {
            "purchase_order_id": {"document_number"},
            "supplier_id": {"supplier_code", "supplier_name"},
            "warehouse_id": {"warehouse_code", "warehouse_name"},
            "planned_po_id": {"planned_po_number"},
            "product_id": {"product_code", "product_name"},
            "vat_code_id": {"vat_code", "vat_code_name"},
            "posting_account_id": {"posting_account_code", "posting_account_name"},
        },
        "reporting_goods_receipt_lines": {
            "goods_receipt_id": {"document_number"},
            "purchase_order_id": {"purchase_order_number"},
            "supplier_id": {"supplier_code", "supplier_name"},
            "warehouse_id": {"warehouse_code", "warehouse_name"},
            "stock_document_id": {"stock_document_number"},
            "product_id": {"product_code", "product_name"},
            "location_id": {"location_code", "location_name"},
            "lot_id": {"lot_number", "serial_number", "expiry_date"},
            "vat_code_id": {"vat_code", "vat_code_name"},
            "posting_account_id": {"posting_account_code", "posting_account_name"},
        },
        "reporting_shipment_lines": {
            "shipment_id": {"document_number"},
            "sales_order_id": {"sales_order_number"},
            "customer_id": {"customer_code", "customer_name"},
            "warehouse_id": {"warehouse_code", "warehouse_name"},
            "stock_document_id": {"stock_document_number"},
            "journal_entry_id": {"journal_number"},
            "product_id": {"product_code", "product_name"},
            "vat_code_id": {"vat_code", "vat_code_name"},
            "posting_account_id": {"posting_account_code", "posting_account_name"},
        },
    }
    with platform_engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT table_name, column_name FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = ANY(:views)"
            ),
            {"views": list(expected_columns)},
        ).all()
    columns: dict[str, set[str]] = {view: set() for view in expected_columns}
    for table_name, column_name in rows:
        columns.setdefault(table_name, set()).add(column_name)
    for view, needed in expected_columns.items():
        missing = needed - columns[view]
        assert not missing, f"{view} missing business columns {sorted(missing)}"
    for view, pairs in companion_columns.items():
        for key_column, readable_columns in pairs.items():
            assert key_column in columns[view], f"{view} missing key column {key_column}"
            missing = readable_columns - columns[view]
            assert not missing, (
                f"{view} key {key_column} missing readable companions {sorted(missing)}"
            )
    assert len(expected_columns) == 11
    assert set(companion_columns) == set(expected_columns)


def test_QRY_09_sales_order_and_shipment_cubes_expose_business_columns(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, reporting_session)
    charge_definition = make_sales_charge_definition(
        admin_client,
        code="SHIP-QRY",
        basis="FLAT",
        applies_per="SHIPMENT",
        rate="5.0000",
        vat_code_id=w["vat"]["id"],
    )
    stock_in(admin_client, w, quantity="10", unit_cost="2.0000")
    order = standard_so(
        admin_client,
        w,
        lines=[sales_line_payload(w["product"]["id"], quantity="5")],
        charges=[{"charge_definition_id": charge_definition["id"]}],
    )
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})

    cancelled = standard_so(
        admin_client,
        w,
        lines=[sales_line_payload(w["product"]["id"], quantity="1")],
    )
    cancel_response = sales_command(
        admin_client, cancelled["id"], "cancel", {"reason": "QRY-09 cancel probe"}
    )
    assert cancel_response.status_code == 200, cancel_response.text

    packed_order = standard_so(
        admin_client,
        w,
        lines=[sales_line_payload(w["product"]["id"], quantity="5")],
    )
    acknowledge_ok(admin_client, packed_order["id"])
    packed_shipment = create_shipment_ok(admin_client, packed_order["id"])[0]

    with platform_engine.connect() as connection:
        order_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_sales_order_lines "
                    "WHERE sales_order_id = :order_id ORDER BY row_kind, line_number"
                ),
                {"order_id": order["id"]},
            )
            .mappings()
            .all()
        )
        shipment_rows = (
            connection.execute(
                text("SELECT * FROM reporting_shipment_lines WHERE shipment_id = :shipment_id"),
                {"shipment_id": shipment["id"]},
            )
            .mappings()
            .all()
        )
        packed_rows = (
            connection.execute(
                text("SELECT * FROM reporting_shipment_lines WHERE shipment_id = :shipment_id"),
                {"shipment_id": packed_shipment["id"]},
            )
            .mappings()
            .all()
        )
        cancelled_rows = (
            connection.execute(
                text("SELECT * FROM reporting_sales_order_lines WHERE sales_order_id = :order_id"),
                {"order_id": cancelled["id"]},
            )
            .mappings()
            .all()
        )

    assert len(order_rows) == 2
    order_line = next(row for row in order_rows if row["row_kind"] == "LINE")
    order_charge = next(row for row in order_rows if row["row_kind"] == "CHARGE")
    assert order_line["sales_order_id"] == uuid.UUID(order["id"])
    assert order_line["document_number"] == order["document_number"]
    assert order_line["status"] == 60
    assert order_line["status_label"] == "Shipped"
    assert order_line["order_date"] == date.fromisoformat(order["order_date"])
    if order.get("required_date"):
        assert order_line["required_date"] == date.fromisoformat(order["required_date"])
    if order.get("due_date"):
        assert order_line["due_date"] == date.fromisoformat(order["due_date"])
    assert order_line["reference"] == order.get("reference")
    assert order_line["customer_id"] == uuid.UUID(w["customer"]["id"])
    assert order_line["customer_code"] == w["customer"]["code"]
    assert order_line["customer_name"] == w["customer"]["name"]
    assert order_line["warehouse_id"] == uuid.UUID(w["warehouse"]["id"])
    assert order_line["warehouse_code"] == w["warehouse"]["code"]
    assert order_line["warehouse_name"] == w["warehouse"]["name"]
    assert order_line["currency_code"] == order["currency_code"]
    for key in (
        "line_net_total",
        "line_vat_total",
        "charge_net_total",
        "charge_vat_total",
        "grand_total",
    ):
        assert order_line[key] == Decimal(str(order[key]))
        assert order_charge[key] == Decimal(str(order[key]))
    assert order_line["acknowledged_at"] is not None

    so_line = order["lines"][0]
    assert order_line["line_id"] == uuid.UUID(so_line["id"])
    assert order_line["line_number"] == so_line["line_number"]
    assert order_line["product_id"] == uuid.UUID(w["product"]["id"])
    assert order_line["product_code"] == w["product"]["sku"]
    assert order_line["product_name"] == w["product"]["description"]
    assert order_line["product_type_code"] == "STOCK"
    assert order_line["uom_code"] == "EA"
    assert order_line["stock_uom_code"] == "EA"
    assert order_line["quantity"] == Decimal("5")
    assert order_line["unit_price"] == Decimal("10")
    assert order_line["discount_percent"] == Decimal("0")
    assert "price_source" in order_line
    assert order_line["is_price_override"] is False
    assert order_line["vat_code_id"] == uuid.UUID(w["vat"]["id"])
    assert order_line["vat_code"] == w["vat"]["code"]
    assert order_line["vat_code_name"] == w["vat"]["name"]
    assert order_line["vat_rate_pct"] == Decimal("20")
    assert order_line["net_amount"] == Decimal("50")
    assert order_line["vat_amount"] == Decimal("10")
    assert order_line["gross_amount"] == Decimal("60")
    assert order_line["fulfilment_status"] == "shipped"
    assert order_line["quantity_allocated"] is not None
    assert order_line["quantity_fulfilled"] == Decimal("5")
    assert order_line["quantity_invoiced"] == Decimal("0")
    assert order_line["quantity_invoiced_stock_uom"] == Decimal("0")
    assert order_line["quantity_closed"] == Decimal("0")
    assert order_line["dimensions"] is None or order_line["dimensions"] == []
    assert order_line["charge_description"] is None
    assert order_line["posting_account_id"] is None

    sales_revenue_account = _account_by_code(reporting_session, "4100")
    so_charge = order["charges"][0]
    assert order_charge["line_id"] == uuid.UUID(so_charge["id"])
    assert order_charge["line_number"] == so_charge["line_number"]
    assert order_charge["product_id"] is None
    assert order_charge["product_code"] is None
    assert order_charge["product_name"] is None
    assert order_charge["product_type_code"] is None
    assert order_charge["quantity"] is None
    assert order_charge["unit_price"] is None
    assert order_charge["charge_description"] == "SHIP-QRY"
    assert order_charge["definition_code"] == "SHIP-QRY"
    assert order_charge["definition_name"] is None
    assert order_charge["basis"] == "FLAT"
    assert order_charge["applies_per"] == "SHIPMENT"
    assert order_charge["rate"] == Decimal("5")
    assert order_charge["basis_quantity"] == Decimal("1")
    assert order_charge["account_role"] == "SALES_REVENUE"
    assert order_charge["vat_code_id"] == uuid.UUID(w["vat"]["id"])
    assert order_charge["vat_code"] == w["vat"]["code"]
    assert order_charge["vat_code_name"] == w["vat"]["name"]
    assert order_charge["vat_rate_pct"] == Decimal("20")
    assert order_charge["net_amount"] == Decimal("5")
    assert order_charge["vat_amount"] == Decimal("1")
    assert order_charge["gross_amount"] == Decimal("6")
    assert order_charge["posting_account_id"] == sales_revenue_account.id
    assert order_charge["posting_account_code"] == "4100"
    assert order_charge["posting_account_name"] == sales_revenue_account.name

    assert len(shipment_rows) == 2
    ship_line = next(row for row in shipment_rows if row["row_kind"] == "LINE")
    ship_charge = next(row for row in shipment_rows if row["row_kind"] == "CHARGE")
    assert ship_line["shipment_id"] == uuid.UUID(shipment["id"])
    assert ship_line["document_number"] == dispatched["document_number"]
    assert ship_line["status"] == "DISPATCHED"
    assert ship_line["status_label"] == "Dispatched"
    assert ship_line["dispatch_date"] is not None
    assert ship_line["dispatched_at"] is not None
    assert ship_line["carrier"] == "DPD"
    assert ship_line["sales_order_id"] == uuid.UUID(order["id"])
    assert ship_line["sales_order_number"] == order["document_number"]
    assert ship_line["customer_id"] == uuid.UUID(w["customer"]["id"])
    assert ship_line["customer_code"] == w["customer"]["code"]
    assert ship_line["customer_name"] == w["customer"]["name"]
    assert ship_line["warehouse_id"] == uuid.UUID(w["warehouse"]["id"])
    assert ship_line["warehouse_code"] == w["warehouse"]["code"]
    assert ship_line["warehouse_name"] == w["warehouse"]["name"]
    assert ship_line["stock_document_id"] is not None
    assert ship_line["stock_document_number"] is not None
    assert ship_line["journal_entry_id"] is not None
    assert ship_line["journal_number"] is not None
    assert ship_line["line_id"] == uuid.UUID(shipment["lines"][0]["id"])
    assert ship_line["line_number"] == shipment["lines"][0]["line_number"]
    assert ship_line["sales_order_line_id"] == uuid.UUID(so_line["id"])
    assert ship_line["sales_order_allocation_id"] is not None
    assert ship_line["product_id"] == uuid.UUID(w["product"]["id"])
    assert ship_line["product_code"] == w["product"]["sku"]
    assert ship_line["product_name"] == w["product"]["description"]
    assert ship_line["product_type_code"] == "STOCK"
    assert ship_line["quantity_allocated"] == Decimal("5")
    assert ship_line["quantity_picked"] == Decimal("5")
    assert ship_line["quantity_shipped"] == Decimal("5")
    assert ship_line["short_pick_reason"] is None
    assert ship_line["cogs_unit_cost"] == Decimal("2")
    assert ship_line["stock_document_line_id"] is not None
    assert ship_line["net_amount"] is None
    assert ship_line["vat_amount"] is None
    assert ship_line["gross_amount"] is None
    assert ship_line["charge_description"] is None
    assert ship_line["posting_account_id"] is None

    assert ship_charge["line_id"] == uuid.UUID(dispatched["charges"][0]["id"])
    assert ship_charge["document_number"] == dispatched["document_number"]
    assert ship_charge["status_label"] == "Dispatched"
    assert ship_charge["product_id"] is None
    assert ship_charge["product_code"] is None
    assert ship_charge["product_name"] is None
    assert ship_charge["quantity_allocated"] is None
    assert ship_charge["charge_description"] == "SHIP-QRY"
    assert ship_charge["definition_code"] == "SHIP-QRY"
    assert ship_charge["definition_name"] is None
    assert ship_charge["basis"] == "FLAT"
    assert ship_charge["applies_per"] == "SHIPMENT"
    assert ship_charge["rate"] == Decimal("5")
    assert ship_charge["basis_quantity"] == Decimal("1")
    assert ship_charge["account_role"] == "SALES_REVENUE"
    assert ship_charge["vat_code_id"] == uuid.UUID(w["vat"]["id"])
    assert ship_charge["vat_code"] == w["vat"]["code"]
    assert ship_charge["vat_code_name"] == w["vat"]["name"]
    assert ship_charge["vat_rate_pct"] == Decimal("20")
    assert ship_charge["net_amount"] == Decimal("5")
    assert ship_charge["vat_amount"] == Decimal("1")
    assert ship_charge["gross_amount"] == Decimal("6")
    assert ship_charge["posting_account_id"] == sales_revenue_account.id
    assert ship_charge["posting_account_code"] == "4100"
    assert ship_charge["posting_account_name"] == sales_revenue_account.name

    assert len(packed_rows) == 1
    packed_row = packed_rows[0]
    assert packed_row["row_kind"] == "LINE"
    assert packed_row["status"] == "PACKED"
    assert packed_row["status_label"] == "Packed"
    assert packed_row["dispatch_date"] is None
    assert packed_row["dispatched_at"] is None
    assert packed_row["stock_document_id"] is None
    assert packed_row["stock_document_number"] is None
    assert packed_row["journal_entry_id"] is None

    assert len(cancelled_rows) == 1
    cancelled_row = cancelled_rows[0]
    assert cancelled_row["row_kind"] == "LINE"
    assert cancelled_row["status"] == 99
    assert cancelled_row["status_label"] == "Cancelled"


def test_QRY_09_purchase_order_and_goods_receipt_cubes_expose_business_columns(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, reporting_session)
    location_row = reporting_session.get(Location, uuid.UUID(w["location"]["id"]))
    assert location_row is not None
    location_row.name = "Receiving Aisle"
    reporting_session.commit()

    receipt_charge_definition = make_purchase_charge_definition(
        admin_client,
        code="RCPT-QRY",
        basis="FLAT",
        applies_per="RECEIPT",
        rate="4.0000",
        vat_code_id=w["vat"]["id"],
    )
    order_charge_definition = make_purchase_charge_definition(
        admin_client,
        code="ORD-QRY",
        basis="FLAT",
        applies_per="ORDER",
        rate="5.0000",
        vat_code_id=w["vat"]["id"],
    )
    po, grn = received_po(
        admin_client,
        w,
        quantity="5",
        charges=[
            {"charge_definition_id": receipt_charge_definition["id"]},
            {"charge_definition_id": order_charge_definition["id"]},
        ],
    )

    cancelled_po = standard_po(admin_client, w, lines=[po_line_payload(w["product"]["id"])])
    cancel_response = po_command(
        admin_client, cancelled_po["id"], "cancel", {"reason": "QRY-09 cancel probe"}
    )
    assert cancel_response.status_code == 200, cancel_response.text

    _po2, grn2 = received_po(admin_client, w, quantity="2")
    reverse_response = admin_client.post(
        f"/api/v1/goods-receipts/{grn2['id']}/reverse",
        json={},
        headers=idempotency_headers(),
    )
    assert reverse_response.status_code == 200, reverse_response.text

    with platform_engine.connect() as connection:
        po_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_purchase_order_lines "
                    "WHERE purchase_order_id = :po_id ORDER BY row_kind, line_number"
                ),
                {"po_id": po["id"]},
            )
            .mappings()
            .all()
        )
        grn_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_goods_receipt_lines "
                    "WHERE goods_receipt_id = :grn_id ORDER BY row_kind, line_number"
                ),
                {"grn_id": grn["id"]},
            )
            .mappings()
            .all()
        )
        reversed_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_goods_receipt_lines WHERE goods_receipt_id = :grn_id"
                ),
                {"grn_id": grn2["id"]},
            )
            .mappings()
            .all()
        )
        cancelled_po_rows = (
            connection.execute(
                text(
                    "SELECT * FROM reporting_purchase_order_lines WHERE purchase_order_id = :po_id"
                ),
                {"po_id": cancelled_po["id"]},
            )
            .mappings()
            .all()
        )

    assert len(po_rows) == 3
    po_line = next(row for row in po_rows if row["row_kind"] == "LINE")
    po_charges = {row["definition_code"]: row for row in po_rows if row["row_kind"] == "CHARGE"}
    assert set(po_charges) == {"RCPT-QRY", "ORD-QRY"}
    assert po_line["purchase_order_id"] == uuid.UUID(po["id"])
    assert po_line["document_number"] == po["document_number"]
    assert po_line["status"] == 50
    assert po_line["status_label"] == "Received"
    assert po_line["order_date"] == date.fromisoformat(po["order_date"])
    assert po_line["reference"] == po.get("reference")
    assert po_line["supplier_id"] == uuid.UUID(w["supplier"]["id"])
    assert po_line["supplier_code"] == w["supplier"]["code"]
    assert po_line["supplier_name"] == w["supplier"]["name"]
    assert po_line["warehouse_id"] == uuid.UUID(w["warehouse"]["id"])
    assert po_line["warehouse_code"] == w["warehouse"]["code"]
    assert po_line["warehouse_name"] == w["warehouse"]["name"]
    assert po_line["planned_po_id"] is None
    assert po_line["planned_po_number"] is None
    assert po_line["currency_code"] == po["currency_code"]
    for key in (
        "line_net_total",
        "line_vat_total",
        "charge_net_total",
        "charge_vat_total",
        "grand_total",
    ):
        assert po_line[key] == Decimal(str(po[key]))

    pol = po["lines"][0]
    assert po_line["line_id"] == uuid.UUID(pol["id"])
    assert po_line["line_number"] == pol["line_number"]
    assert po_line["product_id"] == uuid.UUID(w["product"]["id"])
    assert po_line["product_code"] == w["product"]["sku"]
    assert po_line["product_name"] == w["product"]["description"]
    assert po_line["product_type_code"] == "STANDARD"
    assert po_line["uom_code"] == "EA"
    assert po_line["quantity"] == Decimal("5")
    assert po_line["unit_cost"] == Decimal("10")
    assert po_line["discount_percent"] == Decimal("0")
    assert po_line["expected_date"] == date.fromisoformat(pol["expected_date"])
    assert po_line["vat_code_id"] == uuid.UUID(w["vat"]["id"])
    assert po_line["vat_code"] == w["vat"]["code"]
    assert po_line["vat_code_name"] == w["vat"]["name"]
    assert po_line["vat_rate_pct"] == Decimal("20")
    assert po_line["net_amount"] == Decimal("50")
    assert po_line["vat_amount"] == Decimal("10")
    assert po_line["gross_amount"] == Decimal("60")
    assert po_line["quantity_received"] == Decimal("5")
    assert po_line["quantity_invoiced"] == Decimal("0")
    assert po_line["quantity_closed"] == Decimal("0")
    assert po_line["dimensions"] is None or po_line["dimensions"] == []
    assert po_line["charge_description"] is None
    assert po_line["posting_account_id"] is None

    expense_account = reporting_session.get(Account, uuid.UUID(w["expense_account_id"]))
    assert expense_account is not None
    for code, applies_per, rate, net, vat in (
        ("RCPT-QRY", "RECEIPT", Decimal("4"), Decimal("4"), Decimal("0.80")),
        ("ORD-QRY", "ORDER", Decimal("5"), Decimal("5"), Decimal("1.00")),
    ):
        charge_row = po_charges[code]
        assert charge_row["product_id"] is None
        assert charge_row["product_code"] is None
        assert charge_row["product_name"] is None
        assert charge_row["quantity"] is None
        assert charge_row["unit_cost"] is None
        assert charge_row["expected_date"] is None
        assert charge_row["charge_description"] == code
        assert charge_row["definition_code"] == code
        assert charge_row["definition_name"] is None
        assert charge_row["basis"] == "FLAT"
        assert charge_row["applies_per"] == applies_per
        assert charge_row["rate"] == rate
        assert charge_row["basis_quantity"] == Decimal("1")
        assert charge_row["account_role"] == "PURCHASE_EXPENSE"
        assert charge_row["vat_code_id"] == uuid.UUID(w["vat"]["id"])
        assert charge_row["vat_code"] == w["vat"]["code"]
        assert charge_row["vat_code_name"] == w["vat"]["name"]
        assert charge_row["vat_rate_pct"] == Decimal("20")
        assert charge_row["net_amount"] == net
        assert charge_row["vat_amount"] == vat
        assert charge_row["gross_amount"] == net + vat
        assert charge_row["posting_account_id"] == expense_account.id
        assert charge_row["posting_account_code"] == expense_account.code
        assert charge_row["posting_account_name"] == expense_account.name

    assert len(grn_rows) == 2
    grn_line = next(row for row in grn_rows if row["row_kind"] == "LINE")
    grn_charge = next(row for row in grn_rows if row["row_kind"] == "CHARGE")
    assert grn_line["goods_receipt_id"] == uuid.UUID(grn["id"])
    assert grn_line["document_number"] == grn["document_number"]
    assert grn_line["status"] == 30
    assert grn_line["status_label"] == "Posted"
    assert grn_line["receipt_date"] == date.fromisoformat(grn["receipt_date"])
    assert grn_line["reference"] == grn.get("reference")
    assert grn_line["purchase_order_id"] == uuid.UUID(po["id"])
    assert grn_line["purchase_order_number"] == po["document_number"]
    assert grn_line["supplier_id"] == uuid.UUID(w["supplier"]["id"])
    assert grn_line["supplier_code"] == w["supplier"]["code"]
    assert grn_line["supplier_name"] == w["supplier"]["name"]
    assert grn_line["warehouse_id"] == uuid.UUID(w["warehouse"]["id"])
    assert grn_line["warehouse_code"] == w["warehouse"]["code"]
    assert grn_line["warehouse_name"] == w["warehouse"]["name"]
    assert grn_line["stock_document_id"] == uuid.UUID(grn["stock_document_id"])
    assert grn_line["stock_document_number"] is not None
    assert grn_line["total_quantity"] == Decimal("5")
    assert grn_line["receipt_net_total"] == Decimal("50")
    assert grn_line["is_reversed"] is False
    assert grn_line["reversed_at"] is None

    grl = grn["lines"][0]
    assert grn_line["line_id"] == uuid.UUID(grl["id"])
    assert grn_line["line_number"] == grl["line_number"]
    assert grn_line["purchase_order_line_id"] == uuid.UUID(po["lines"][0]["id"])
    assert grn_line["product_id"] == uuid.UUID(w["product"]["id"])
    assert grn_line["product_code"] == w["product"]["sku"]
    assert grn_line["product_name"] == w["product"]["description"]
    assert grn_line["product_type_code"] == "STANDARD"
    assert grn_line["uom_code"] == "EA"
    assert grn_line["quantity"] == Decimal("5")
    assert grn_line["unit_cost"] == Decimal("10")
    assert grn_line["line_net_amount"] == Decimal("50")
    assert grn_line["net_amount"] == Decimal("50")
    assert grn_line["vat_amount"] is None
    assert grn_line["gross_amount"] is None
    assert grn_line["vat_code_id"] is None
    assert grn_line["vat_code"] is None
    assert grn_line["vat_code_name"] is None
    assert grn_line["vat_rate_pct"] is None
    assert grn_line["ordered_quantity"] == Decimal("5")
    assert grn_line["quantity_received_before"] == Decimal("0")
    assert grn_line["quantity_received_after"] == Decimal("5")
    assert grn_line["is_stock_line"] is True
    assert grn_line["location_id"] == uuid.UUID(w["location"]["id"])
    assert grn_line["location_code"] == w["location"]["code"]
    assert grn_line["location_name"] == "Receiving Aisle"
    assert grn_line["lot_id"] is None
    assert grn_line["lot_number"] is None
    assert grn_line["serial_number"] is None
    assert grn_line["expiry_date"] is None
    assert grn_line["stock_document_line_id"] is not None
    assert grn_line["charge_description"] is None
    assert grn_line["posting_account_id"] is None

    expected_receipt_charge = next(
        charge for charge in grn["charges"] if charge["applies_per"] == "RECEIPT"
    )
    assert grn_charge["line_id"] == uuid.UUID(expected_receipt_charge["id"])
    assert grn_charge["product_id"] is None
    assert grn_charge["product_code"] is None
    assert grn_charge["product_name"] is None
    assert grn_charge["quantity"] is None
    assert grn_charge["location_id"] is None
    assert grn_charge["lot_id"] is None
    assert grn_charge["line_net_amount"] is None
    assert grn_charge["charge_description"] == "RCPT-QRY"
    assert grn_charge["definition_code"] == "RCPT-QRY"
    assert grn_charge["definition_name"] is None
    assert grn_charge["basis"] == "FLAT"
    assert grn_charge["applies_per"] == "RECEIPT"
    assert grn_charge["rate"] == Decimal("4")
    assert grn_charge["basis_quantity"] == Decimal("1")
    assert grn_charge["account_role"] == "PURCHASE_EXPENSE"
    assert grn_charge["vat_code_id"] == uuid.UUID(w["vat"]["id"])
    assert grn_charge["vat_code"] == w["vat"]["code"]
    assert grn_charge["vat_code_name"] == w["vat"]["name"]
    assert grn_charge["vat_rate_pct"] == Decimal("20")
    assert grn_charge["net_amount"] == Decimal("4")
    assert grn_charge["vat_amount"] == Decimal("0.80")
    assert grn_charge["gross_amount"] == Decimal("4.80")
    assert grn_charge["posting_account_id"] == expense_account.id
    assert grn_charge["posting_account_code"] == expense_account.code
    assert grn_charge["posting_account_name"] == expense_account.name

    assert len(reversed_rows) == 1
    reversed_row = reversed_rows[0]
    assert reversed_row["row_kind"] == "LINE"
    assert reversed_row["status"] == 99
    assert reversed_row["status_label"] == "Reversed"
    assert reversed_row["is_reversed"] is True
    assert reversed_row["reversed_at"] is not None

    assert len(cancelled_po_rows) == 1
    cancelled_po_row = cancelled_po_rows[0]
    assert cancelled_po_row["row_kind"] == "LINE"
    assert cancelled_po_row["status"] == 99
    assert cancelled_po_row["status_label"] == "Cancelled"
