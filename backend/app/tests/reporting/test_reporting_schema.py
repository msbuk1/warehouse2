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
from app.tests.masterdata_helpers import create_payment_term
from app.tests.purchasing.test_purchase_invoices import (
    inv_line,
    invoice_payload,
    invoice_world,
    post_invoice_ok,
    received_po,
)
from app.tests.sales.test_sales_invoices import (
    inv_line as sales_inv_line,
)
from app.tests.sales.test_sales_invoices import (
    issue_invoice_ok,
    sales_world,
    shipped_order,
)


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
    assert PERMISSION_CATALOGUE_VERSION == "2026-12-13.13"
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
                "SELECT row_kind, status, is_opening, net_amount "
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
