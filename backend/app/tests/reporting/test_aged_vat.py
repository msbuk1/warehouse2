"""Aged AR/AP + VAT return tests (feature 21, chunk 2: R2R-39/40/42/62/81).

Bucket, VAT-box and opening-item scenarios seed documents directly so
stored line VAT, categories and due dates are exact; the reconciliation
ties and the debit-note single-source proof run through the real
sales/purchase/payment/return flows so the journals behind the trial
balance are genuine.
"""

from __future__ import annotations

import calendar
import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.finance.ledger.models import Account, VatCode
from app.domains.platform.models import AuditEvent
from app.domains.purchasing.invoices.models import (
    PurchaseInvoice,
    PurchaseInvoiceCharge,
    PurchaseInvoiceLine,
)
from app.domains.purchasing.orders.models import (
    PurchaseOrder,
    PurchaseOrderCharge,
    PurchaseOrderLine,
)
from app.domains.sales.invoices.models import (
    SalesInvoice,
    SalesInvoiceCharge,
    SalesInvoiceLine,
)
from app.domains.sales.orders.models import SalesOrderCharge, SalesOrderLine
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import create_supplier
from app.tests.purchasing.test_payments_returns import (
    post_return_ok,
    recorded_invoice,
    return_payload,
)
from app.tests.purchasing.test_purchase_invoices import invoice_world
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
from app.tests.sales.test_sales_orders import PASSWORD, dec, standard_so

AR_URL = "/api/v1/reports/financial/aged-receivables"
AP_URL = "/api/v1/reports/financial/aged-payables"
VAT_URL = "/api/v1/reports/financial/vat-return"
APR_FROM = "2026-04-01"
APR_TO = "2026-04-30"


def _get(client: TestClient, url: str, **params: Any) -> dict[str, Any]:
    response = client.get(url, params=params)
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def _account_id(session: Session, code: str) -> uuid.UUID:
    account = session.execute(select(Account).where(Account.code == code)).scalar_one()
    return account.id


# ---------------------------------------------------------------------------
# Direct-document seeding helpers
# ---------------------------------------------------------------------------


def _parents(client: TestClient, session: Session) -> dict[str, Any]:
    """Sales world (customer/warehouse/product/VAT) + direct PO/supplier."""
    w = sales_world(client, session)
    order = standard_so(client, w)
    session.expire_all()
    so_line = session.get(SalesOrderLine, uuid.UUID(order["lines"][0]["id"]))
    assert so_line is not None
    supplier_body = create_supplier(client, code="SUP-AGED", name="Aged Supplier")
    po = PurchaseOrder(
        document_type="PURCHASE_ORDER",
        document_number="PO-AGED-1",
        status=50,
        version=1,
        currency_code="GBP",
        supplier_id=uuid.UUID(supplier_body["id"]),
        warehouse_id=uuid.UUID(w["warehouse"]["id"]),
        order_date=date(2026, 1, 1),
        created_by="test",
        updated_by="test",
    )
    session.add(po)
    session.flush()
    po_line = PurchaseOrderLine(
        purchase_order_id=po.id,
        line_number=1,
        product_id=so_line.product_id,
        product_sku=so_line.product_sku,
        product_description=so_line.product_description,
        product_type_code=so_line.product_type_code,
        uom_id=so_line.uom_id,
        uom_code=so_line.uom_code,
        quantity=Decimal("1000"),
        unit_cost=Decimal("10.0000"),
    )
    session.add(po_line)
    session.flush()
    vats: dict[str, VatCode] = {}
    for code, category in (
        ("RED5", "reduced"),
        ("ZER0", "zero"),
        ("EXMPT", "exempt"),
        ("OUTSC", "outside-scope"),
    ):
        vat = VatCode(
            code=code,
            name=f"VAT {code}",
            category=category,
            applies_to="BOTH",
            created_by="test",
            updated_by="test",
        )
        session.add(vat)
        vats[category] = vat
    session.commit()
    return {
        "w": w,
        "so_line": so_line,
        "po": po,
        "po_line": po_line,
        "supplier_id": uuid.UUID(supplier_body["id"]),
        "warehouse_id": uuid.UUID(w["warehouse"]["id"]),
        "customer_id": so_line.sales_order.customer_id,
        "ar_account_id": _account_id(session, "1200"),
        "ap_account_id": _account_id(session, "2100"),
        "vat_std": session.get(VatCode, uuid.UUID(w["vat"]["id"])),
        "vats": vats,
        "so_charge_seq": 0,
        "po_charge_seq": 0,
    }


def _insert_sales_invoice(
    session: Session,
    p: dict[str, Any],
    *,
    number: str,
    document_date: date,
    due_date: date | None = None,
    lines: list[tuple[str, str, uuid.UUID | None, str | None]],
    charges: list[dict[str, Any]] | None = None,
    invoice_type: str = "INVOICE",
    status: str = "ISSUED",
    is_opening: bool = False,
    original_invoice_id: uuid.UUID | None = None,
    applied_amount: str = "0.00",
) -> SalesInvoice:
    charges = charges or []
    line_net = sum((Decimal(net) for net, _vat, _code, _rate in lines), Decimal("0"))
    line_vat = sum((Decimal(vat) for _net, vat, _code, _rate in lines), Decimal("0"))
    charge_net = sum((Decimal(c["net"]) for c in charges), Decimal("0"))
    charge_vat = sum((Decimal(c["vat"]) for c in charges), Decimal("0"))
    grand = line_net + line_vat + charge_net + charge_vat
    so_line: SalesOrderLine = p["so_line"]
    invoice = SalesInvoice(
        document_type="CREDIT_NOTE" if invoice_type == "CREDIT_NOTE" else "SALES_INVOICE",
        document_number=number,
        status=status,
        version=1,
        currency_code="GBP",
        invoice_type=invoice_type,
        sales_order_id=so_line.sales_order_id,
        customer_id=p["customer_id"],
        warehouse_id=p["warehouse_id"],
        customer_code="CUS-001",
        customer_name="Customer CUS-001",
        original_invoice_id=original_invoice_id,
        ar_control_account_id=p["ar_account_id"],
        document_date=document_date,
        accounting_date=document_date,
        due_date=due_date if due_date is not None else document_date,
        is_opening=is_opening,
        line_net_total=line_net,
        line_vat_total=line_vat,
        charge_net_total=charge_net,
        charge_vat_total=charge_vat,
        grand_total=grand,
        applied_amount=Decimal(applied_amount),
        unapplied_amount=Decimal("0.00"),
        created_by="test",
        updated_by="test",
    )
    session.add(invoice)
    session.flush()
    for index, (net, vat, vat_code_id, vat_rate) in enumerate(lines, start=1):
        session.add(
            SalesInvoiceLine(
                sales_invoice_id=invoice.id,
                line_number=index,
                sales_order_line_id=so_line.id,
                product_id=so_line.product_id,
                product_sku=so_line.product_sku,
                product_description=so_line.product_description,
                product_type_code=so_line.product_type_code,
                is_stock_line=False,
                uom_id=so_line.uom_id,
                uom_code=so_line.uom_code,
                stock_uom_id=so_line.stock_uom_id,
                stock_uom_code=so_line.stock_uom_code,
                sales_uom_conversion=so_line.sales_uom_conversion,
                quantity=Decimal("1"),
                quantity_stock_uom=Decimal("1"),
                unit_price=Decimal(net),
                vat_code_id=vat_code_id,
                vat_rate_pct=Decimal(vat_rate) if vat_rate is not None else Decimal("0"),
                net_amount=Decimal(net),
                vat_amount=Decimal(vat),
                gross_amount=Decimal(net) + Decimal(vat),
            )
        )
    for charge in charges:
        p["so_charge_seq"] += 1
        seq = p["so_charge_seq"]
        parent = SalesOrderCharge(
            sales_order_id=so_line.sales_order_id,
            line_number=seq,
            definition_code=f"CHG-{seq}",
            definition_name="Direct charge",
            side="SALES",
            basis="FLAT",
            applies_per="ORDER",
            rate=Decimal("0"),
            basis_quantity=Decimal("1"),
            amount=Decimal(charge["net"]),
            vat_code_id=charge.get("vat_code_id"),
            vat_rate_pct=(
                Decimal(charge["vat_rate_pct"]) if charge.get("vat_rate_pct") is not None else None
            ),
            account_role="SALES_REVENUE",
        )
        session.add(parent)
        session.flush()
        session.add(
            SalesInvoiceCharge(
                sales_invoice_id=invoice.id,
                line_number=seq,
                source_charge_id=parent.id,
                definition_code=f"CHG-{seq}",
                definition_name="Direct charge",
                side="SALES",
                basis="FLAT",
                applies_per="ORDER",
                rate=Decimal("0"),
                basis_quantity=Decimal("1"),
                amount=Decimal(charge["net"]),
                vat_code_id=charge.get("vat_code_id"),
                vat_rate_pct=(
                    Decimal(charge["vat_rate_pct"])
                    if charge.get("vat_rate_pct") is not None
                    else None
                ),
                account_role="SALES_REVENUE",
            )
        )
    session.flush()
    return invoice


def _insert_purchase_invoice(
    session: Session,
    p: dict[str, Any],
    *,
    number: str,
    reference: str,
    document_date: date,
    due_date: date | None,
    lines: list[tuple[str, str, uuid.UUID | None, str | None]],
    charges: list[dict[str, Any]] | None = None,
    status: str = "RECORDED",
    is_opening: bool = False,
    with_control: bool = True,
) -> PurchaseInvoice:
    charges = charges or []
    line_net = sum((Decimal(net) for net, _vat, _code, _rate in lines), Decimal("0"))
    line_vat = sum((Decimal(vat) for _net, vat, _code, _rate in lines), Decimal("0"))
    charge_net = sum((Decimal(c["net"]) for c in charges), Decimal("0"))
    charge_vat = sum((Decimal(c["vat"]) for c in charges), Decimal("0"))
    grand = line_net + line_vat + charge_net + charge_vat
    so_line: SalesOrderLine = p["so_line"]
    invoice = PurchaseInvoice(
        document_type="PURCHASE_INVOICE",
        document_number=number,
        status=status,
        version=1,
        currency_code="GBP",
        purchase_order_id=p["po"].id,
        supplier_id=p["supplier_id"],
        warehouse_id=p["warehouse_id"],
        invoice_reference=reference,
        document_date=document_date,
        accounting_date=document_date,
        due_date=due_date,
        ap_control_account_id=p["ap_account_id"] if with_control else None,
        is_opening=is_opening,
        match_result="MATCHED",
        line_net_total=line_net,
        line_vat_total=line_vat,
        charge_net_total=charge_net,
        charge_vat_total=charge_vat,
        grand_total=grand,
        created_by="test",
        updated_by="test",
    )
    session.add(invoice)
    session.flush()
    for index, (net, vat, vat_code_id, vat_rate) in enumerate(lines, start=1):
        session.add(
            PurchaseInvoiceLine(
                purchase_invoice_id=invoice.id,
                line_number=index,
                purchase_order_line_id=p["po_line"].id,
                goods_receipt_line_id=None,
                product_id=so_line.product_id,
                product_sku=so_line.product_sku,
                product_description=so_line.product_description,
                product_type_code=so_line.product_type_code,
                is_stock_line=False,
                uom_id=so_line.uom_id,
                uom_code=so_line.uom_code,
                quantity=Decimal("1"),
                unit_cost=Decimal(net),
                expected_unit_cost=Decimal(net),
                price_variance_amount=Decimal("0"),
                vat_code_id=vat_code_id,
                vat_rate_pct=Decimal(vat_rate) if vat_rate is not None else Decimal("0"),
                net_amount=Decimal(net),
                vat_amount=Decimal(vat),
                gross_amount=Decimal(net) + Decimal(vat),
                match_result="MATCHED",
            )
        )
    for charge in charges:
        p["po_charge_seq"] += 1
        seq = p["po_charge_seq"]
        parent = PurchaseOrderCharge(
            purchase_order_id=p["po"].id,
            line_number=seq,
            definition_code=f"PCHG-{seq}",
            definition_name="Direct purchase charge",
            side="PURCHASE",
            basis="FLAT",
            applies_per="ORDER",
            rate=Decimal("0"),
            basis_quantity=Decimal("1"),
            amount=Decimal(charge["net"]),
            vat_code_id=charge.get("vat_code_id"),
            vat_rate_pct=(
                Decimal(charge["vat_rate_pct"]) if charge.get("vat_rate_pct") is not None else None
            ),
            account_role="PURCHASE_EXPENSE",
        )
        session.add(parent)
        session.flush()
        session.add(
            PurchaseInvoiceCharge(
                purchase_invoice_id=invoice.id,
                line_number=seq,
                source_charge_id=parent.id,
                definition_code=f"PCHG-{seq}",
                definition_name="Direct purchase charge",
                side="PURCHASE",
                basis="FLAT",
                applies_per="ORDER",
                rate=Decimal("0"),
                basis_quantity=Decimal("1"),
                amount=Decimal(charge["net"]),
                vat_code_id=charge.get("vat_code_id"),
                vat_rate_pct=(
                    Decimal(charge["vat_rate_pct"])
                    if charge.get("vat_rate_pct") is not None
                    else None
                ),
                account_role="PURCHASE_EXPENSE",
            )
        )
    session.flush()
    return invoice


def _row_for(body: dict[str, Any], control_code: str | None) -> dict[str, Any]:
    matches = [r for r in body["data"] if r["control_account_code"] == control_code]
    assert len(matches) == 1, f"expected one row for control {control_code!r}: {matches}"
    result: dict[str, Any] = matches[0]
    return result


def _control(body: dict[str, Any], code: str) -> dict[str, Any]:
    matches = [
        c for c in body["reconciliation"]["per_control"] if c["control_account_code"] == code
    ]
    assert len(matches) == 1, f"expected one reconciliation control {code!r}: {matches}"
    result: dict[str, Any] = matches[0]
    return result


# ---------------------------------------------------------------------------
# R2R-42: aging buckets by due date (AR + AP boundaries, footnotes)
# ---------------------------------------------------------------------------


def test_R2R_42_aging_buckets_use_due_date(
    admin_client: TestClient, reporting_session: Session
) -> None:
    p = _parents(admin_client, reporting_session)
    as_of = date(2026, 6, 30)
    document_date = date(2026, 1, 1)
    # (days overdue at as_of, grand total): due exactly on as_of is Current.
    cases = [
        (0, "100.00"),
        (1, "110.00"),
        (30, "120.00"),
        (31, "130.00"),
        (60, "140.00"),
        (61, "150.00"),
        (90, "160.00"),
        (91, "170.00"),
        (120, "180.00"),
        (121, "190.00"),
    ]
    for index, (days_overdue, amount) in enumerate(cases):
        due = as_of - timedelta(days=days_overdue)
        _insert_sales_invoice(
            reporting_session,
            p,
            number=f"SI-B{index}",
            document_date=document_date,
            due_date=due,
            lines=[(amount, "0.00", None, "0")],
        )
        _insert_purchase_invoice(
            reporting_session,
            p,
            number=f"PI-B{index}",
            reference=f"REF-B{index}",
            document_date=document_date,
            due_date=due,
            lines=[(amount, "0.00", None, "0")],
        )
    # AP-only edges: null due date counts as Current; null control groups apart.
    _insert_purchase_invoice(
        reporting_session,
        p,
        number="PI-NULL",
        reference="REF-NULL",
        document_date=document_date,
        due_date=None,
        lines=[("77.00", "0.00", None, "0")],
    )
    _insert_purchase_invoice(
        reporting_session,
        p,
        number="PI-NC",
        reference="REF-NC",
        document_date=document_date,
        due_date=as_of,
        lines=[("55.00", "0.00", None, "0")],
        with_control=False,
    )
    reporting_session.commit()

    expected = {
        "current": Decimal("100.00"),
        "days_1_30": Decimal("230.00"),
        "days_31_60": Decimal("270.00"),
        "days_61_90": Decimal("310.00"),
        "days_91_120": Decimal("350.00"),
        "over_120": Decimal("190.00"),
    }

    ar = _get(admin_client, AR_URL, as_of=as_of.isoformat())
    ar_row = _row_for(ar, "1200")
    for key, expected_amount in expected.items():
        assert dec(ar_row[key]) == expected_amount, key
    assert dec(ar_row["total"]) == Decimal("1450.00")
    assert ar_row["nearest_due_date"] == "2026-03-01"
    assert dec(ar["grand_total_buckets"]["total"]) == Decimal("1450.00")
    assert ar["control_totals"][0]["control_account_code"] == "1200"
    assert dec(ar["control_totals"][0]["total"]) == Decimal("1450.00")
    assert ar["meta"]["null_due_count"] == 0
    assert ar["meta"]["no_control_count"] == 0
    assert ar["meta"]["tie_claimed"] is False  # past as-of never claims the tie
    assert ar["reconciliation"]["tie_claimed"] is False
    assert ar["reconciliation"]["per_control"] == []

    ap = _get(admin_client, AP_URL, as_of=as_of.isoformat())
    ap_row = _row_for(ap, "2100")
    assert dec(ap_row["current"]) == Decimal("177.00")  # 100 dated + 77 null-due
    for key in ("days_1_30", "days_31_60", "days_61_90", "days_91_120", "over_120"):
        assert dec(ap_row[key]) == expected[key], key
    assert dec(ap_row["total"]) == Decimal("1527.00")
    no_control = _row_for(ap, None)
    assert no_control["control_account_name"] == "NO CONTROL ACCOUNT"
    assert dec(no_control["current"]) == Decimal("55.00")
    assert ap["meta"]["null_due_count"] == 1
    assert ap["meta"]["no_control_count"] == 1
    assert ap["meta"]["tie_claimed"] is False
    # Pagination slices rows; grand totals always cover the full set.
    page = _get(admin_client, AP_URL, as_of=as_of.isoformat(), page=1, page_size=1)
    assert len(page["data"]) == 1
    assert page["pagination"]["total"] == 2
    assert dec(page["grand_total_buckets"]["total"]) == Decimal("1582.00")


# ---------------------------------------------------------------------------
# R2R-39/40: VAT boxes, categories, charges pin, per-line rounding
# ---------------------------------------------------------------------------


def test_R2R_39_vat_return_boxes_are_correct(
    admin_client: TestClient, reporting_session: Session
) -> None:
    p = _parents(admin_client, reporting_session)
    std = p["vat_std"]
    assert std is not None
    vats = p["vats"]
    _insert_sales_invoice(
        reporting_session,
        p,
        number="SI-V1",
        document_date=date(2026, 4, 10),
        lines=[
            ("1000.00", "200.00", std.id, "20"),
            ("200.00", "10.00", vats["reduced"].id, "5"),
            ("50.00", "0.00", vats["zero"].id, "0"),
            ("300.00", "0.00", vats["exempt"].id, "0"),
            ("70.00", "0.00", vats["outside-scope"].id, "0"),
            ("40.00", "8.00", None, "20"),
            ("33.33", "6.67", std.id, "20"),
        ],
        charges=[
            {"net": "50.00", "vat": "10.00", "vat_code_id": std.id, "vat_rate_pct": "20"},
            {"net": "30.00", "vat": "0.00", "vat_code_id": None, "vat_rate_pct": None},
        ],
    )
    _insert_purchase_invoice(
        reporting_session,
        p,
        number="PI-V1",
        reference="REF-V1",
        document_date=date(2026, 4, 12),
        due_date=date(2026, 4, 12),
        lines=[
            ("500.00", "100.00", std.id, "20"),
            ("100.00", "5.00", vats["reduced"].id, "5"),
            ("20.00", "0.00", vats["zero"].id, "0"),
            ("999.00", "0.00", vats["exempt"].id, "0"),
            ("60.00", "12.00", None, "20"),
        ],
        charges=[
            {"net": "40.00", "vat": "8.00", "vat_code_id": std.id, "vat_rate_pct": "20"},
            {"net": "25.00", "vat": "0.00", "vat_code_id": None, "vat_rate_pct": None},
        ],
    )
    reporting_session.commit()

    body = _get(admin_client, VAT_URL, **{"from": APR_FROM, "to": APR_TO})
    assert dec(body["box1"]) == Decimal("234.67")
    assert dec(body["box2"]) == Decimal("0")
    assert dec(body["box3"]) == Decimal("234.67")
    assert dec(body["box4"]) == Decimal("125.00")
    assert dec(body["box5"]) == Decimal("109.67")
    assert body["is_repayment"] is False
    assert dec(body["box6"]) == Decimal("1373")  # raw 1373.33 truncated toward zero
    assert dec(body["box6_net_raw"]) == Decimal("1373.33")
    assert dec(body["box7"]) == Decimal("720")
    assert dec(body["box7_net_raw"]) == Decimal("720.00")
    assert dec(body["box8"]) == Decimal("0")
    assert dec(body["box9"]) == Decimal("0")
    assert body["due_date"] == "2026-06-06"  # 2026-04-30 + 1 month + 7 days
    assert dec(body["sales_output_vat"]) == Decimal("234.67")
    assert dec(body["credit_note_output_vat"]) == Decimal("0.00")
    assert dec(body["purchase_input_vat"]) == Decimal("125.00")
    assert dec(body["debit_note_input_vat"]) == Decimal("0.00")

    # Repayment case: a purchases-only month makes Box 5 negative.
    _insert_purchase_invoice(
        reporting_session,
        p,
        number="PI-V2",
        reference="REF-V2",
        document_date=date(2026, 5, 10),
        due_date=date(2026, 5, 10),
        lines=[("1000.00", "200.00", std.id, "20")],
    )
    reporting_session.commit()
    may = _get(admin_client, VAT_URL, **{"from": "2026-05-01", "to": "2026-05-31"})
    assert dec(may["box1"]) == Decimal("0.00")
    assert dec(may["box4"]) == Decimal("200.00")
    assert dec(may["box5"]) == Decimal("-200.00")
    assert may["is_repayment"] is True
    assert may["box5_label"] == "REPAYMENT"


def test_R2R_39_credit_note_reduces_vat_in_issue_period(
    admin_client: TestClient, reporting_session: Session
) -> None:
    p = _parents(admin_client, reporting_session)
    std = p["vat_std"]
    assert std is not None
    invoice = _insert_sales_invoice(
        reporting_session,
        p,
        number="SI-CN1",
        document_date=date(2026, 4, 10),
        lines=[("1000.00", "200.00", std.id, "20")],
    )
    _insert_sales_invoice(
        reporting_session,
        p,
        number="CN-CN1",
        document_date=date(2026, 5, 5),
        lines=[("250.00", "50.00", std.id, "20")],
        invoice_type="CREDIT_NOTE",
        original_invoice_id=invoice.id,
        applied_amount="300.00",
    )
    reporting_session.commit()

    april = _get(admin_client, VAT_URL, **{"from": APR_FROM, "to": APR_TO})
    assert dec(april["box1"]) == Decimal("200.00")  # May-dated CN does not touch April
    assert dec(april["box6_net_raw"]) == Decimal("1000.00")

    may = _get(admin_client, VAT_URL, **{"from": "2026-05-01", "to": "2026-05-31"})
    assert dec(may["box1"]) == Decimal("-50.00")
    assert dec(may["credit_note_output_vat"]) == Decimal("50.00")
    assert dec(may["box6_net_raw"]) == Decimal("-250.00")
    assert dec(may["box6"]) == Decimal("-250")
    assert dec(may["box5"]) == Decimal("-50.00")
    assert may["is_repayment"] is True


def test_R2R_40_vat_is_rounded_per_line(
    admin_client: TestClient, reporting_session: Session
) -> None:
    p = _parents(admin_client, reporting_session)
    std = p["vat_std"]
    assert std is not None
    # Stored per-line VAT as rounded at entry (half-up): 5% of 2.50 = 0.125 -> 0.13;
    # 20% of 33.33 = 6.666 -> 6.67. Boxes sum the stored amounts, never recompute.
    _insert_sales_invoice(
        reporting_session,
        p,
        number="SI-R1",
        document_date=date(2026, 4, 10),
        lines=[
            ("2.50", "0.13", p["vats"]["reduced"].id, "5"),
            ("33.33", "6.67", std.id, "20"),
            ("10.00", "0.00", p["vats"]["zero"].id, "0"),
        ],
    )
    reporting_session.commit()
    body = _get(admin_client, VAT_URL, **{"from": APR_FROM, "to": APR_TO})
    assert dec(body["sales_output_vat"]) == Decimal("6.80")
    assert dec(body["box1"]) == Decimal("6.80")
    assert dec(body["box6_net_raw"]) == Decimal("45.83")


def test_R2R_62_vat_return_excludes_opening_items(
    admin_client: TestClient, reporting_session: Session
) -> None:
    p = _parents(admin_client, reporting_session)
    std = p["vat_std"]
    assert std is not None
    _insert_sales_invoice(
        reporting_session,
        p,
        number="SI-OPEN",
        document_date=date(2026, 4, 5),
        due_date=date(2026, 4, 30),
        lines=[("500.00", "100.00", std.id, "20")],
        is_opening=True,
    )
    _insert_sales_invoice(
        reporting_session,
        p,
        number="SI-NORM",
        document_date=date(2026, 4, 6),
        due_date=date(2026, 4, 30),
        lines=[("100.00", "20.00", std.id, "20")],
    )
    _insert_purchase_invoice(
        reporting_session,
        p,
        number="PI-OPEN",
        reference="REF-OPEN",
        document_date=date(2026, 4, 7),
        due_date=date(2026, 4, 30),
        lines=[("400.00", "80.00", std.id, "20")],
        is_opening=True,
    )
    reporting_session.commit()

    body = _get(admin_client, VAT_URL, **{"from": APR_FROM, "to": APR_TO})
    assert dec(body["box1"]) == Decimal("20.00")  # opening sales VAT excluded (R2R-62)
    assert dec(body["box4"]) == Decimal("0.00")  # opening purchase VAT excluded
    assert dec(body["box6_net_raw"]) == Decimal("100.00")

    # ...but opening items are aged like any other item.
    ar = _get(admin_client, AR_URL, as_of=APR_TO)
    ar_row = _row_for(ar, "1200")
    assert dec(ar_row["total"]) == Decimal("720.00")  # 600 opening + 120 normal
    ap = _get(admin_client, AP_URL, as_of=APR_TO)
    ap_row = _row_for(ap, "2100")
    assert dec(ap_row["total"]) == Decimal("480.00")  # opening purchase included


# ---------------------------------------------------------------------------
# Debit notes (single source) + AP reconciliation tie (real flows)
# ---------------------------------------------------------------------------


def _today_month_range() -> tuple[date, date]:
    today = date.today()
    last_day = calendar.monthrange(today.year, today.month)[1]
    return today.replace(day=1), today.replace(day=last_day)


def _return_world(admin_client: TestClient, reporting_session: Session) -> dict[str, Any]:
    w = invoice_world(admin_client, reporting_session)
    _po, grn, invoice = recorded_invoice(admin_client, w, reference="VAT-DN-1")
    post_return_ok(admin_client, return_payload(grn, invoice, quantity="2"))
    return invoice


def test_R2R_39_debit_note_reduces_input_vat_once(
    admin_client: TestClient, reporting_session: Session
) -> None:
    invoice = _return_world(admin_client, reporting_session)
    # Invoice: net 50.00 + VAT 10.00; return of 2 units: debit note net 20.00 + VAT 4.00.
    assert dec(invoice["grand_total"]) == Decimal("60.00")
    from_date, to_date = _today_month_range()
    body = _get(
        admin_client,
        VAT_URL,
        **{"from": from_date.isoformat(), "to": to_date.isoformat()},
    )
    assert dec(body["purchase_input_vat"]) == Decimal("10.00")
    assert dec(body["debit_note_input_vat"]) == Decimal("4.00")
    # Counted once via the debit note (not again via the purchase return): 10 - 4.
    assert dec(body["box4"]) == Decimal("6.00")
    assert dec(body["box7_net_raw"]) == Decimal("30.00")  # 50 - 20


def test_R2R_42_aged_payables_reconcile_to_trial_balance(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _return_world(admin_client, reporting_session)
    body = _get(admin_client, AP_URL)  # as_of defaults to today: tie may be claimed
    reconciliation = body["reconciliation"]
    assert reconciliation["tie_claimed"] is True
    control = _control(body, "2100")
    # Aged AP still carries the invoice gross (60.00); the posted debit note
    # (Dr AP 24.00) is the only difference to the credit-normal TB balance.
    assert dec(control["aged_total"]) == Decimal("60.00")
    assert dec(control["tb_balance"]) == Decimal("36.00")
    assert dec(control["difference"]) == Decimal("-24.00")
    assert dec(control["unapplied_credit"]) == Decimal("0")
    assert dec(control["debit_notes"]) == Decimal("-24.00")
    assert dec(control["residual_other"]) == Decimal("0")
    assert dec(control["aged_total"]) == (
        dec(control["tb_balance"])
        - dec(control["unapplied_credit"])
        - dec(control["debit_notes"])
        - dec(control["residual_other"])
    )
    assert dec(reconciliation["grand_aged_total"]) == (
        dec(reconciliation["grand_tb_balance"])
        - dec(reconciliation["grand_unapplied_credit"])
        - dec(reconciliation["grand_debit_notes"])
        - dec(reconciliation["grand_residual_other"])
    )


# ---------------------------------------------------------------------------
# AR reconciliation ties (real flows): overpayment + credit-note credit
# ---------------------------------------------------------------------------


def test_R2R_42_aged_receivables_reconcile_to_trial_balance(
    admin_client: TestClient, reporting_session: Session
) -> None:
    w = sales_world(admin_client, reporting_session)
    order, shipment = shipped_order(admin_client, w, quantity="5")
    invoice = issue_invoice_ok(
        admin_client, order, [sales_inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    assert dec(invoice["grand_total"]) == Decimal("60.00")
    post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "75.00",
        allocations=[receipt_alloc(invoice["id"], "60.00")],
        is_prepayment=True,
    )
    body = _get(admin_client, AR_URL)
    assert body["data"] == []  # invoice fully settled: nothing aged
    reconciliation = body["reconciliation"]
    assert reconciliation["tie_claimed"] is True
    control = _control(body, "1200")
    # TB AR: Dr 60 (invoice) - Cr 60 (allocated) - Cr 15 (unapplied) = -15.00;
    # the unapplied customer credit component explains the whole difference.
    assert dec(control["aged_total"]) == Decimal("0")
    assert dec(control["tb_balance"]) == Decimal("-15.00")
    assert dec(control["difference"]) == Decimal("-15.00")
    assert dec(control["unapplied_credit"]) == Decimal("-15.00")
    assert dec(control["residual_other"]) == Decimal("0")
    assert dec(control["aged_total"]) + dec(control["unapplied_credit"]) == dec(
        control["tb_balance"]
    )
    assert dec(reconciliation["grand_aged_total"]) + dec(
        reconciliation["grand_unapplied_credit"]
    ) == dec(reconciliation["grand_tb_balance"])


def test_R2R_42_aged_receivables_credit_note_credit_reconciles(
    admin_client: TestClient, reporting_session: Session
) -> None:
    w = sales_world(admin_client, reporting_session)
    order, shipment = shipped_order(admin_client, w, quantity="5")
    invoice = issue_invoice_ok(
        admin_client, order, [sales_inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "60.00",
        allocations=[receipt_alloc(invoice["id"], "60.00")],
    )
    response = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "5")])
    assert response.status_code == 201, response.text
    credit_note = response.json()
    assert dec(credit_note["unapplied_amount"]) == Decimal("60.00")

    body = _get(admin_client, AR_URL)
    control = _control(body, "1200")
    # TB AR: 60 - 60 (receipt) - 60 (credit note) = -60.00; the CN-sourced
    # unapplied credit (via the credit note's party_credit_id) explains it.
    assert dec(control["aged_total"]) == Decimal("0")
    assert dec(control["tb_balance"]) == Decimal("-60.00")
    assert dec(control["unapplied_credit"]) == Decimal("-60.00")
    assert dec(control["residual_other"]) == Decimal("0")


# ---------------------------------------------------------------------------
# Audit, permissions, validation
# ---------------------------------------------------------------------------


def test_aged_and_vat_runs_are_audited(
    admin_client: TestClient, reporting_session: Session
) -> None:
    _get(admin_client, AR_URL, as_of="2026-04-30")
    _get(admin_client, AP_URL, as_of="2026-04-30")
    _get(admin_client, VAT_URL, **{"from": APR_FROM, "to": APR_TO})
    reporting_session.expire_all()
    events = list(
        reporting_session.execute(
            select(AuditEvent).where(
                AuditEvent.action == "report.financial_run",
                AuditEvent.entity_type == "report",
            )
        )
        .scalars()
        .all()
    )
    by_key = {event.entity_id: event for event in events}
    assert {"aged_receivables", "aged_payables", "vat_return"} <= set(by_key)
    assert by_key["aged_receivables"].actor == "admin"
    ar_after = by_key["aged_receivables"].after_values
    vat_after = by_key["vat_return"].after_values
    assert ar_after is not None and vat_after is not None
    assert ar_after["as_of"] == "2026-04-30"
    assert vat_after["from_date"] == APR_FROM
    assert vat_after["to_date"] == APR_TO


def test_aged_and_vat_require_financial_view_permission(
    reporting_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    create_user(reporting_session, login="ops-aged", password=PASSWORD, role_codes=["OPERATIONS"])
    create_user(reporting_session, login="finance-aged", password=PASSWORD, role_codes=["FINANCE"])
    sign_in(reporting_client, platform_engine, "ops-aged", PASSWORD)
    for url, params in (
        (AR_URL, {"as_of": "2026-04-30"}),
        (AP_URL, {"as_of": "2026-04-30"}),
        (VAT_URL, {"from": APR_FROM, "to": APR_TO}),
    ):
        response = reporting_client.get(url, params=params)
        assert response.status_code == 403, (url, response.text)
    sign_in(reporting_client, platform_engine, "finance-aged", PASSWORD)
    response = reporting_client.get(AR_URL, params={"as_of": "2026-04-30"})
    assert response.status_code == 200, response.text


def test_vat_return_bad_range_is_422(admin_client: TestClient, reporting_session: Session) -> None:
    response = admin_client.get(VAT_URL, params={"from": APR_TO, "to": APR_FROM})
    assert response.status_code == 422, response.text
