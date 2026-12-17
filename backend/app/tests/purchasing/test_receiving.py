"""Goods receipt tests (feature 10: P2P-09..16, X-27, X-28, R2R-25).

Covers eligibility and tolerance boundaries (posts either way, discrepancy
outside tolerance), atomic stock + GRNI + PO rollup posting, tracked
receipts, price discrepancies driving WAC/GRNI, receipt-charge
recalculation with WAC neutrality, service-line receipts without stock,
multi-line atomicity, reversal restoring every counter, and permissions.
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.domains.catalog.models import Product
from app.domains.finance.ledger.models import Account, JournalEntry
from app.domains.finance.ledger.service import FiscalCalendarService
from app.domains.inventory.stock.models import InventoryBalance
from app.domains.purchasing.receiving.models import GoodsReceipt
from app.domains.warehouse.models import ProductWarehouse
from app.tests.identity.conftest import sign_in
from app.tests.masterdata_helpers import create_location, idempotency_headers
from app.tests.purchasing.test_purchase_orders import (
    PASSWORD,
    command,
    dec,
    get_po,
    line_payload,
    link,
    make_charge_definition,
    make_product,
    standard_po,
    world,
)


def receiving_world(client: TestClient, session: Session) -> dict[str, Any]:
    """Standard PO world plus a location and an open fiscal year for GRNI."""

    FiscalCalendarService(session).generate_fiscal_year(actor="system")
    session.commit()
    w = world(client)
    w["location"] = create_location(client, warehouse_id=w["warehouse"]["id"])
    return w


def set_default_location(session: Session, w: dict[str, Any]) -> None:
    link_row = session.execute(
        select(ProductWarehouse).where(
            ProductWarehouse.product_id == uuid.UUID(w["product"]["id"]),
            ProductWarehouse.warehouse_id == uuid.UUID(w["warehouse"]["id"]),
        )
    ).scalar_one()
    link_row.default_location_id = uuid.UUID(w["location"]["id"])
    session.commit()


def confirmed_po(
    client: TestClient,
    w: dict[str, Any],
    *,
    quantity: str = "5",
    unit_cost: str = "10.0000",
    charges: list[dict[str, Any]] | None = None,
    extra_lines: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    lines = [line_payload(w["product"]["id"], quantity=quantity, unit_cost=unit_cost)]
    lines.extend(extra_lines or [])
    payload: dict[str, Any] = {"lines": lines}
    if charges is not None:
        payload["charges"] = charges
    order = standard_po(client, w, **payload)
    confirmed = command(client, order["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    body: dict[str, Any] = confirmed.json()
    return body


def receipt_line(
    po: dict[str, Any],
    *,
    quantity: str = "5",
    line_index: int = 0,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "purchase_order_line_id": po["lines"][line_index]["id"],
        "quantity": quantity,
    }
    payload.update(overrides)
    return payload


def post_receipt(client: TestClient, payload: dict[str, Any]) -> Any:
    return client.post("/api/v1/goods-receipts", json=payload, headers=idempotency_headers())


def post_receipt_ok(client: TestClient, payload: dict[str, Any]) -> dict[str, Any]:
    response = post_receipt(client, payload)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def payload_for(po: dict[str, Any], lines: list[dict[str, Any]]) -> dict[str, Any]:
    return {"purchase_order_id": po["id"], "lines": lines}


def on_hand(engine: Engine, product_id: str) -> Decimal:
    with Session(engine) as session:
        total = session.execute(
            select(func.coalesce(func.sum(InventoryBalance.on_hand), Decimal("0"))).where(
                InventoryBalance.product_id == uuid.UUID(product_id)
            )
        ).scalar_one()
        return dec(total)


def product_wac(engine: Engine, product_id: str) -> Decimal:
    with Session(engine) as session:
        product = session.get(Product, uuid.UUID(product_id))
        assert product is not None
        return dec(product.wac)


def journal_lines(engine: Engine, journal_id: str) -> list[tuple[str, Decimal, Decimal]]:
    with Session(engine) as session:
        entry = session.get(JournalEntry, uuid.UUID(journal_id))
        assert entry is not None
        rows: list[tuple[str, Decimal, Decimal]] = []
        for line in entry.lines:
            account = session.get(Account, line.account_id)
            assert account is not None
            rows.append((account.code, dec(line.debit), dec(line.credit)))
        return rows


def discrepancy_types(body: dict[str, Any]) -> list[str]:
    return [row["discrepancy_type"] for row in body["discrepancies"]]


def set_tolerance(client: TestClient, **settings: str) -> dict[str, Any]:
    response = client.patch(
        "/api/v1/accounting-settings", json=settings, headers=idempotency_headers()
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


# ---------------------------------------------------------------------------
# P2P-09 eligibility
# ---------------------------------------------------------------------------


def test_P2P_09_receipt_requires_confirmed_or_partial_po(
    admin_client: TestClient, po_session: Session
) -> None:
    w = receiving_world(admin_client, po_session)
    entered = standard_po(admin_client, w)  # status 20, never confirmed
    response = post_receipt(
        admin_client,
        payload_for(
            entered,
            [receipt_line(entered, location_id=w["location"]["id"])],
        ),
    )
    assert response.status_code == 409, response.text
    assert response.json()["error"]["details"]["reason"] == "not_receivable"


# ---------------------------------------------------------------------------
# P2P-10 atomic posting
# ---------------------------------------------------------------------------


def test_P2P_10_receipt_posts_stock_and_grn_together(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")
    body = post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, location_id=w["location"]["id"])]),
    )
    assert body["document_number"].startswith("GRN-")
    assert body["status"] == 30
    assert body["stock_document_id"] is not None
    stock_document = admin_client.get(f"/api/v1/stock/documents/{body['stock_document_id']}")
    assert stock_document.status_code == 200, stock_document.text
    stock_body = stock_document.json()
    assert stock_body["source_type"] == "GOODS_RECEIPT"
    assert stock_body["source_document_number"] == body["document_number"]
    assert body["journal_entry_id"] is not None
    assert dec(body["receipt_net_total"]) == Decimal("50.00")
    # Stock balance/WAC and the GRNI journal committed with the GRN.
    assert on_hand(platform_engine, w["product"]["id"]) == Decimal("5")
    assert product_wac(platform_engine, w["product"]["id"]) == dec("10.0000")
    lines = {
        code: (debit, credit)
        for code, debit, credit in journal_lines(platform_engine, body["journal_entry_id"])
    }
    assert lines["1300"] == (Decimal("50.00"), Decimal("0.00"))  # Dr Inventory
    assert lines["2150"] == (Decimal("0.00"), Decimal("50.00"))  # Cr GRNI
    # PO counter and status rolled up in the same transaction.
    after = get_po(admin_client, po["id"])
    assert dec(after["lines"][0]["quantity_received"]) == Decimal("5")
    assert after["status"] == 50


# ---------------------------------------------------------------------------
# P2P-11 over-receipt tolerance
# ---------------------------------------------------------------------------


def test_P2P_11_over_receipt_posts_and_records_discrepancy(
    admin_client: TestClient, po_session: Session
) -> None:
    w = receiving_world(admin_client, po_session)
    # Defaults are zero tolerance: any excess raises a discrepancy but posts.
    po = confirmed_po(admin_client, w, quantity="5")
    body = post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="6", location_id=w["location"]["id"])]),
    )
    assert discrepancy_types(body) == ["QUANTITY"]
    discrepancy = body["discrepancies"][0]
    assert dec(discrepancy["quantity_variance"]) == Decimal("1")
    assert dec(discrepancy["ordered_quantity"]) == Decimal("5")
    assert dec(discrepancy["received_quantity"]) == Decimal("6")
    after = get_po(admin_client, po["id"])
    assert dec(after["lines"][0]["quantity_received"]) == Decimal("6")


def test_tolerance_boundary_inside_posts_clean_outside_posts_with_discrepancy(
    admin_client: TestClient, po_session: Session
) -> None:
    w = receiving_world(admin_client, po_session)
    settings = set_tolerance(admin_client, over_receipt_tolerance_percent="10.0000")
    assert dec(settings["over_receipt_tolerance_percent"]) == Decimal("10.0000")
    # 11 against 10 ordered is exactly at the 10% boundary: posts clean.
    inside_po = confirmed_po(admin_client, w, quantity="10")
    inside = post_receipt_ok(
        admin_client,
        payload_for(
            inside_po,
            [receipt_line(inside_po, quantity="11", location_id=w["location"]["id"])],
        ),
    )
    assert discrepancy_types(inside) == []
    # 12 against 10 is outside: still posts, with a quantity discrepancy.
    outside_po = confirmed_po(admin_client, w, quantity="10")
    outside = post_receipt_ok(
        admin_client,
        payload_for(
            outside_po,
            [receipt_line(outside_po, quantity="12", location_id=w["location"]["id"])],
        ),
    )
    assert discrepancy_types(outside) == ["QUANTITY"]
    # The absolute tolerance allows the greater of the two bounds.
    set_tolerance(
        admin_client,
        over_receipt_tolerance_percent="0",
        over_receipt_tolerance_quantity="3",
    )
    absolute_po = confirmed_po(admin_client, w, quantity="10")
    absolute = post_receipt_ok(
        admin_client,
        payload_for(
            absolute_po,
            [receipt_line(absolute_po, quantity="13", location_id=w["location"]["id"])],
        ),
    )
    assert discrepancy_types(absolute) == []


# ---------------------------------------------------------------------------
# P2P-12 under-receipt and completion
# ---------------------------------------------------------------------------


def test_P2P_12_under_receipt_leaves_line_open(
    admin_client: TestClient, po_session: Session
) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")
    body = post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="2", location_id=w["location"]["id"])]),
    )
    assert discrepancy_types(body) == []
    after = get_po(admin_client, po["id"])
    assert dec(after["lines"][0]["quantity_received"]) == Decimal("2")
    assert after["status"] == 40


def test_P2P_12_po_becomes_50_when_all_lines_received(
    admin_client: TestClient, po_session: Session
) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(
        admin_client,
        w,
        quantity="5",
        extra_lines=[line_payload(w["product"]["id"], quantity="3")],
    )
    # First line only: 30 -> 40 (not yet 50).
    post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="5", location_id=w["location"]["id"])]),
    )
    assert get_po(admin_client, po["id"])["status"] == 40
    # Second line completes the order: 40 -> 50.
    post_receipt_ok(
        admin_client,
        payload_for(
            po,
            [receipt_line(po, quantity="3", line_index=1, location_id=w["location"]["id"])],
        ),
    )
    assert get_po(admin_client, po["id"])["status"] == 50


def test_po_status_progression_30_40_50(admin_client: TestClient, po_session: Session) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")
    assert po["status"] == 30
    post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="2", location_id=w["location"]["id"])]),
    )
    assert get_po(admin_client, po["id"])["status"] == 40
    post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="3", location_id=w["location"]["id"])]),
    )
    assert get_po(admin_client, po["id"])["status"] == 50


# ---------------------------------------------------------------------------
# P2P-13 tracked receipts
# ---------------------------------------------------------------------------


def test_P2P_13_tracked_receipt_requires_lot(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = receiving_world(admin_client, po_session)
    tracked = make_product(
        admin_client,
        sku="SKU-LOT10",
        vat_code_id=w["vat"]["id"],
        lot_tracked=True,
        lot_policy="FEFO",
        expiry_tracked=True,
        gross_weight_kg="1.000",
        unit_volume_m3="0.100",
    )
    link(admin_client, product_id=tracked["id"], warehouse_id=w["warehouse"]["id"])
    tracked_po = standard_po(
        admin_client,
        w,
        lines=[line_payload(tracked["id"], quantity="4")],
        warehouse_id=w["warehouse"]["id"],
    )
    confirmed = command(admin_client, tracked_po["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    po = confirmed.json()

    missing_lot = post_receipt(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="4", location_id=w["location"]["id"])]),
    )
    assert missing_lot.status_code == 422, missing_lot.text

    missing_expiry = post_receipt(
        admin_client,
        payload_for(
            po,
            [
                receipt_line(
                    po,
                    quantity="4",
                    location_id=w["location"]["id"],
                    lot_number="LOT-1",
                )
            ],
        ),
    )
    assert missing_expiry.status_code == 422, missing_expiry.text

    body = post_receipt_ok(
        admin_client,
        payload_for(
            po,
            [
                receipt_line(
                    po,
                    quantity="4",
                    location_id=w["location"]["id"],
                    lot_number="LOT-1",
                    expiry_date="2999-01-01",
                )
            ],
        ),
    )
    line = body["lines"][0]
    assert line["lot_id"] is not None
    assert line["lot_number"] == "LOT-1"
    assert on_hand(platform_engine, tracked["id"]) == Decimal("4")


# ---------------------------------------------------------------------------
# P2P-14 discrepancies are informational
# ---------------------------------------------------------------------------


def test_P2P_14_discrepancy_is_informational(admin_client: TestClient, po_session: Session) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")
    body = post_receipt_ok(
        admin_client,
        payload_for(
            po,
            [
                receipt_line(
                    po,
                    quantity="5",
                    location_id=w["location"]["id"],
                    discrepancy_type="CONDITION",
                    discrepancy_notes="Carton dented on arrival.",
                    evidence_reference="photo-123",
                )
            ],
        ),
    )
    assert discrepancy_types(body) == ["CONDITION"]
    assert body["discrepancies"][0]["evidence_reference"] == "photo-123"
    # Listed with filters; the receipt itself posted normally.
    listing = admin_client.get(
        "/api/v1/receiving-discrepancies",
        params={"discrepancy_type": "CONDITION", "purchase_order_id": po["id"]},
    )
    assert listing.status_code == 200, listing.text
    rows = listing.json()["data"]
    assert len(rows) == 1
    assert rows[0]["goods_receipt_number"] == body["document_number"]
    assert rows[0]["status"] == "OPEN"


# ---------------------------------------------------------------------------
# P2P-15 immutable posted receipts; reversal
# ---------------------------------------------------------------------------


def test_P2P_15_posted_receipt_cannot_be_deleted(
    admin_client: TestClient, po_session: Session
) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")
    body = post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, location_id=w["location"]["id"])]),
    )
    assert admin_client.delete(f"/api/v1/goods-receipts/{body['id']}").status_code == 405
    assert (
        admin_client.patch(
            f"/api/v1/goods-receipts/{body['id']}",
            json={},
            headers=idempotency_headers(),
        ).status_code
        == 405
    )
    # Still readable and Posted.
    fetched = admin_client.get(f"/api/v1/goods-receipts/{body['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["status"] == 30


def test_reversal_restores_counters_status_stock_and_grni(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")
    body = post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, location_id=w["location"]["id"])]),
    )
    assert get_po(admin_client, po["id"])["status"] == 50

    reversed_response = admin_client.post(
        f"/api/v1/goods-receipts/{body['id']}/reverse",
        json={},
        headers=idempotency_headers(),
    )
    assert reversed_response.status_code == 200, reversed_response.text
    reversed_body = reversed_response.json()
    assert reversed_body["status"] == 99
    assert reversed_body["reversal_stock_document_id"] is not None
    assert reversed_body["reversal_journal_entry_id"] is not None

    after = get_po(admin_client, po["id"])
    assert dec(after["lines"][0]["quantity_received"]) == Decimal("0")
    assert after["status"] == 30
    assert on_hand(platform_engine, w["product"]["id"]) == Decimal("0")
    with Session(platform_engine) as session:
        original = session.get(JournalEntry, uuid.UUID(body["journal_entry_id"]))
        assert original is not None
        assert original.status == "REVERSED"
        reversal = session.get(JournalEntry, uuid.UUID(reversed_body["reversal_journal_entry_id"]))
        assert reversal is not None
        assert reversal.status == "POSTED"

    # A second reversal conflicts.
    again = admin_client.post(
        f"/api/v1/goods-receipts/{body['id']}/reverse",
        json={},
        headers=idempotency_headers(),
    )
    assert again.status_code == 409, again.text


# ---------------------------------------------------------------------------
# P2P-16 recorded cost drives WAC and GRNI; price discrepancy
# ---------------------------------------------------------------------------


def test_P2P_16_receipt_cost_drives_wac_and_grni(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5", unit_cost="10.0000")
    body = post_receipt_ok(
        admin_client,
        payload_for(
            po,
            [
                receipt_line(
                    po,
                    quantity="5",
                    location_id=w["location"]["id"],
                    unit_cost="12.0000",
                )
            ],
        ),
    )
    assert dec(body["lines"][0]["unit_cost"]) == Decimal("12.0000")
    assert dec(body["receipt_net_total"]) == Decimal("60.00")
    assert product_wac(platform_engine, w["product"]["id"]) == dec("12.0000")
    lines = {
        code: (debit, credit)
        for code, debit, credit in journal_lines(platform_engine, body["journal_entry_id"])
    }
    assert lines["1300"][0] == Decimal("60.00")
    assert lines["2150"][1] == Decimal("60.00")
    assert discrepancy_types(body) == ["PRICE"]
    discrepancy = body["discrepancies"][0]
    assert dec(discrepancy["expected_unit_cost"]) == Decimal("10.0000")
    assert dec(discrepancy["recorded_unit_cost"]) == Decimal("12.0000")
    # The PO snapshot itself is untouched.
    assert dec(get_po(admin_client, po["id"])["lines"][0]["unit_cost"]) == dec("10.0000")


# ---------------------------------------------------------------------------
# X-27 lineage
# ---------------------------------------------------------------------------


def test_X_27_receipt_line_references_po_line(
    admin_client: TestClient, po_session: Session
) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")
    body = post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, location_id=w["location"]["id"])]),
    )
    assert body["lines"][0]["purchase_order_line_id"] == po["lines"][0]["id"]
    assert body["purchase_order_id"] == po["id"]
    # A line from another PO is rejected (child must belong to the header).
    other = confirmed_po(admin_client, w, quantity="5")
    response = post_receipt(
        admin_client,
        payload_for(other, [receipt_line(po, location_id=w["location"]["id"])]),
    )
    assert response.status_code == 422, response.text


# ---------------------------------------------------------------------------
# X-28 receipt charges
# ---------------------------------------------------------------------------


def test_X_28_goods_receipt_charge_recalculates_on_received_quantity(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = receiving_world(admin_client, po_session)
    receipt_definition = make_charge_definition(
        admin_client, code="RCPT-WGT", basis="WEIGHT", applies_per="RECEIPT", rate="1.0000"
    )
    order_definition = make_charge_definition(
        admin_client, code="ORD-FLAT", basis="FLAT", applies_per="ORDER", rate="5.0000"
    )
    po = confirmed_po(
        admin_client,
        w,
        quantity="4",
        charges=[
            {"charge_definition_id": receipt_definition["id"]},
            {"charge_definition_id": order_definition["id"]},
        ],
    )
    po_receipt_charge = next(
        charge for charge in po["charges"] if charge["applies_per"] == "RECEIPT"
    )
    # Receive 2 of the ordered 4: the WEIGHT receipt charge recalculates on
    # the received stock lines only (2 x 2 kg = 4 kg at rate 1).
    body = post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="2", location_id=w["location"]["id"])]),
    )
    assert len(body["charges"]) == 1  # ORDER charges are not recalculated here
    charge = body["charges"][0]
    assert charge["applies_per"] == "RECEIPT"
    assert dec(charge["basis_quantity"]) == Decimal("4.0000")
    assert dec(charge["amount"]) == Decimal("4.00")
    assert charge["source_charge_id"] == po_receipt_charge["id"]
    assert charge["source_purchase_order_charge_id"] == po_receipt_charge["id"]
    assert charge["source_fulfilment_type"] == "RECEIPT"
    # WAC neutrality: the charge does not change the receipt-cost WAC.
    assert product_wac(platform_engine, w["product"]["id"]) == dec("10.0000")
    assert dec(body["receipt_net_total"]) == Decimal("20.00")


# ---------------------------------------------------------------------------
# Service lines, atomicity, default location, permissions
# ---------------------------------------------------------------------------


def test_service_line_receipt_without_stock(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = receiving_world(admin_client, po_session)
    service_product = make_product(
        admin_client,
        sku="SKU-SVC",
        type_code="SERVICE",
        vat_code_id=w["vat"]["id"],
    )
    link(admin_client, product_id=service_product["id"], warehouse_id=w["warehouse"]["id"])
    po = standard_po(
        admin_client,
        w,
        lines=[line_payload(service_product["id"], quantity="3", unit_cost="10.0000")],
    )
    confirmed = command(admin_client, po["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    po = confirmed.json()
    body = post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="3")]),
    )
    assert body["stock_document_id"] is None
    assert body["journal_entry_id"] is None
    assert dec(body["receipt_net_total"]) == Decimal("0.00")
    assert body["lines"][0]["is_stock_line"] is False
    assert body["lines"][0]["location_id"] is None
    assert on_hand(platform_engine, service_product["id"]) == Decimal("0")
    after = get_po(admin_client, po["id"])
    assert dec(after["lines"][0]["quantity_received"]) == Decimal("3")
    assert after["status"] == 50


def test_multi_line_grn_atomicity_rolls_back_on_invalid_second_line(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(
        admin_client,
        w,
        quantity="5",
        extra_lines=[line_payload(w["product"]["id"], quantity="3")],
    )
    body = post_receipt_ok(
        admin_client,
        payload_for(
            po,
            [
                receipt_line(po, quantity="5", location_id=w["location"]["id"]),
                receipt_line(po, quantity="3", line_index=1, location_id=w["location"]["id"]),
            ],
        ),
    )
    assert len(body["lines"]) == 2
    assert on_hand(platform_engine, w["product"]["id"]) == Decimal("8")

    # A second receipt whose second line is invalid must leave no trace.
    po2 = confirmed_po(
        admin_client,
        w,
        quantity="5",
        extra_lines=[line_payload(w["product"]["id"], quantity="3")],
    )
    with Session(platform_engine) as session:
        grn_before = session.execute(select(func.count()).select_from(GoodsReceipt)).scalar_one()
    failed = post_receipt(
        admin_client,
        payload_for(
            po2,
            [
                receipt_line(po2, quantity="5", location_id=w["location"]["id"]),
                receipt_line(po2, quantity="3", line_index=1, location_id=str(uuid.uuid4())),
            ],
        ),
    )
    assert failed.status_code == 422, failed.text
    with Session(platform_engine) as session:
        grn_after = session.execute(select(func.count()).select_from(GoodsReceipt)).scalar_one()
    assert grn_after == grn_before
    assert on_hand(platform_engine, w["product"]["id"]) == Decimal("8")
    after = get_po(admin_client, po2["id"])
    assert dec(after["lines"][0]["quantity_received"]) == Decimal("0")
    assert after["status"] == 30


def test_default_location_prefilled_from_product_warehouse(
    admin_client: TestClient, po_session: Session
) -> None:
    w = receiving_world(admin_client, po_session)
    set_default_location(po_session, w)
    po = confirmed_po(admin_client, w, quantity="5")
    body = post_receipt_ok(admin_client, payload_for(po, [receipt_line(po, quantity="5")]))
    assert body["lines"][0]["location_id"] == w["location"]["id"]


def test_receipt_permissions_denied(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    from app.tests.identity.conftest import create_user

    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")
    payload = payload_for(po, [receipt_line(po, location_id=w["location"]["id"])])

    create_user(
        po_session,
        login="receiptviewer10",
        password=PASSWORD,
        permission_codes=["purchasing:receipt:view"],
    )
    create_user(
        po_session,
        login="receiptcreator10",
        password=PASSWORD,
        permission_codes=[
            "purchasing:receipt:view",
            "purchasing:receipt:create",
        ],
    )
    create_user(
        po_session,
        login="receiptnoperm10",
        password=PASSWORD,
        permission_codes=["dashboard:view"],
    )

    sign_in(admin_client, platform_engine, "receiptviewer10", PASSWORD)
    assert admin_client.get("/api/v1/goods-receipts").status_code == 200
    assert admin_client.get("/api/v1/receiving-discrepancies").status_code == 200
    assert post_receipt(admin_client, payload).status_code == 403

    sign_in(admin_client, platform_engine, "receiptcreator10", PASSWORD)
    created = post_receipt(admin_client, payload)
    assert created.status_code == 201, created.text
    created_id = created.json()["id"]
    denied_reverse = admin_client.post(
        f"/api/v1/goods-receipts/{created_id}/reverse",
        json={},
        headers=idempotency_headers(),
    )
    assert denied_reverse.status_code == 403

    sign_in(admin_client, platform_engine, "receiptnoperm10", PASSWORD)
    assert admin_client.get("/api/v1/goods-receipts").status_code == 403
    assert admin_client.get("/api/v1/receiving-discrepancies").status_code == 403
    assert post_receipt(admin_client, payload).status_code == 403


def test_goods_receipt_list_and_detail_endpoints(
    admin_client: TestClient, po_session: Session
) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")
    body = post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="6", location_id=w["location"]["id"])]),
    )
    listing = admin_client.get("/api/v1/goods-receipts", params={"purchase_order_id": po["id"]})
    assert listing.status_code == 200, listing.text
    rows = listing.json()["data"]
    assert len(rows) == 1
    assert rows[0]["purchase_order_number"] == po["document_number"]
    detail = admin_client.get(f"/api/v1/goods-receipts/{body['id']}")
    assert detail.status_code == 200
    assert detail.headers.get("ETag") == f'"{body["version"]}"'
    assert discrepancy_types(detail.json()) == ["QUANTITY"]
    missing = admin_client.get(f"/api/v1/goods-receipts/{uuid.uuid4()}")
    assert missing.status_code == 404


def test_list_filters_and_validation_branches(
    admin_client: TestClient, po_session: Session
) -> None:
    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")
    post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="6", location_id=w["location"]["id"])]),
    )
    by_status = admin_client.get("/api/v1/goods-receipts", params={"status": 30})
    assert by_status.status_code == 200, by_status.text
    assert len(by_status.json()["data"]) == 1
    by_search = admin_client.get("/api/v1/goods-receipts", params={"search": "GRN-"})
    assert len(by_search.json()["data"]) == 1
    by_supplier = admin_client.get(
        "/api/v1/goods-receipts", params={"supplier_id": w["supplier"]["id"]}
    )
    assert len(by_supplier.json()["data"]) == 1
    by_warehouse = admin_client.get(
        "/api/v1/goods-receipts", params={"warehouse_id": w["warehouse"]["id"]}
    )
    assert len(by_warehouse.json()["data"]) == 1
    by_filter = admin_client.get("/api/v1/goods-receipts", params={"filter": "status:30"})
    assert len(by_filter.json()["data"]) == 1
    assert admin_client.get("/api/v1/goods-receipts", params={"status": 999}).status_code == 422
    assert (
        admin_client.get("/api/v1/goods-receipts", params={"filter": "status:abc"}).status_code
        == 422
    )

    discrepancies = admin_client.get(
        "/api/v1/receiving-discrepancies", params={"filter": "discrepancy_type:QUANTITY"}
    )
    assert discrepancies.status_code == 200, discrepancies.text
    assert len(discrepancies.json()["data"]) == 1
    assert (
        admin_client.get(
            "/api/v1/receiving-discrepancies", params={"discrepancy_type": "NOPE"}
        ).status_code
        == 422
    )
    assert (
        admin_client.get("/api/v1/receiving-discrepancies", params={"status": "NOPE"}).status_code
        == 422
    )


def test_serial_tracked_receipt_requires_serial_number(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = receiving_world(admin_client, po_session)
    serial_product = make_product(
        admin_client,
        sku="SKU-SER10",
        vat_code_id=w["vat"]["id"],
        serial_tracked=True,
        gross_weight_kg="1.000",
        unit_volume_m3="0.100",
    )
    link(admin_client, product_id=serial_product["id"], warehouse_id=w["warehouse"]["id"])
    order = standard_po(
        admin_client,
        w,
        lines=[line_payload(serial_product["id"], quantity="1")],
    )
    confirmed = command(admin_client, order["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    po = confirmed.json()

    missing_serial = post_receipt(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="1", location_id=w["location"]["id"])]),
    )
    assert missing_serial.status_code == 422, missing_serial.text

    wrong_quantity = post_receipt(
        admin_client,
        payload_for(
            po,
            [
                receipt_line(
                    po,
                    quantity="2",
                    location_id=w["location"]["id"],
                    serial_number="SN-1",
                )
            ],
        ),
    )
    assert wrong_quantity.status_code == 422, wrong_quantity.text

    body = post_receipt_ok(
        admin_client,
        payload_for(
            po,
            [
                receipt_line(
                    po,
                    quantity="1",
                    location_id=w["location"]["id"],
                    serial_number="SN-1",
                )
            ],
        ),
    )
    assert body["lines"][0]["serial_number"] == "SN-1"
    assert body["lines"][0]["lot_id"] is not None
    assert on_hand(platform_engine, serial_product["id"]) == Decimal("1")


def test_inactive_supplier_blocks_receipt(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    from app.domains.partners.models import Supplier

    w = receiving_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")
    with Session(platform_engine) as session:
        supplier = session.get(Supplier, uuid.UUID(w["supplier"]["id"]))
        assert supplier is not None
        supplier.is_active = False
        session.commit()
    response = post_receipt(
        admin_client,
        payload_for(po, [receipt_line(po, location_id=w["location"]["id"])]),
    )
    assert response.status_code == 422, response.text


def test_status_label_fallbacks() -> None:
    from app.domains.purchasing.receiving.models import GoodsReceipt
    from app.domains.purchasing.receiving.schemas import status_label

    receipt = GoodsReceipt(status=12345)
    assert receipt.status_label == "12345"
    assert status_label(30) == "Posted"
    assert status_label(12345) == "12345"
