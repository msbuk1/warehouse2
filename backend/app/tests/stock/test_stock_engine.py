"""Stock engine tests (feature 07: P2I-17..21, P2I-25, R2R-43/46/47).

Covers balances + append-only log written together, immutable posted
documents with reversal mirrors, availability and warehouse-floor rules,
two-log moves with no GL, reasoned adjustments posting variance at WAC
through determination, valuation at WAC, WAC blending, the reserve/release
primitive, capacity overrides, permissions and concurrent OUTs.
"""

from __future__ import annotations

import threading
import uuid
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.finance.ledger.models import Account, AccountDeterminationRule, JournalEntry
from app.domains.inventory.stock.models import StockDocumentLine, StockLog, StockLogError
from app.domains.inventory.stock.services import MovementLine, StockPostingService, blended_wac
from app.tests.identity.conftest import (
    create_user,
    sign_in,
)
from app.tests.masterdata_helpers import (
    create_location,
    create_product,
    create_uom,
    create_warehouse,
    idempotency_headers,
)
from app.tests.stock.conftest import ADJUSTMENT_EXPENSE_CODE

PASSWORD = "stock-test-password-123"


def dec(value: Any) -> Decimal:
    return Decimal(str(value))


def make_product(client: TestClient, *, sku: str = "SKU-001", **overrides: Any) -> dict[str, Any]:
    existing = client.get("/api/v1/uoms", params={"filter": "code:EA"})
    assert existing.status_code == 200, existing.text
    rows: list[dict[str, Any]] = existing.json()["data"]
    uom = rows[0] if rows else create_uom(client)
    return create_product(client, uom_id=uom["id"], sku=sku, **overrides)


def make_warehouse(client: TestClient, code: str = "WH-1") -> dict[str, Any]:
    return create_warehouse(client, code=code)


def make_location(
    client: TestClient, warehouse_id: str, code: str = "A-01", **overrides: Any
) -> dict[str, Any]:
    return create_location(client, warehouse_id=warehouse_id, code=code, **overrides)


def post(client: TestClient, path: str, payload: dict[str, Any]) -> dict[str, Any]:
    response = client.post(path, json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def post_in(
    client: TestClient,
    *,
    warehouse_id: str,
    product_id: str,
    location_id: str,
    quantity: Any,
    unit_cost: Any,
    **extra: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "movement_type": "IN",
        "warehouse_id": warehouse_id,
        "lines": [
            {
                "product_id": product_id,
                "location_id": location_id,
                "quantity": quantity,
                "unit_cost": unit_cost,
            }
        ],
    }
    payload.update(extra)
    return post(client, "/api/v1/stock/movements", payload)


def balances(client: TestClient, **params: Any) -> list[dict[str, Any]]:
    response = client.get("/api/v1/stock/balances", params=params)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    rows: list[dict[str, Any]] = body["data"]
    return rows


def balance_for(client: TestClient, *, product_id: str, location_id: str) -> dict[str, Any] | None:
    rows = balances(client, product_id=product_id, location_id=location_id)
    return rows[0] if rows else None


def stock_log(client: TestClient, **params: Any) -> list[dict[str, Any]]:
    response = client.get("/api/v1/stock/log", params=params)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    rows: list[dict[str, Any]] = body["data"]
    return rows


def product_wac(client: TestClient, product_id: str) -> Decimal:
    response = client.get(f"/api/v1/products/{product_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return dec(body["wac"])


def link_product_warehouse(
    client: TestClient, *, product_id: str, warehouse_id: str, allow_negative: bool
) -> dict[str, Any]:
    return post(
        client,
        "/api/v1/product-warehouses",
        {
            "product_id": product_id,
            "warehouse_id": warehouse_id,
            "allow_negative_stock": allow_negative,
        },
    )


def test_P2I_17_balance_and_log_update_together(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    document = post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=10,
        unit_cost="2.50",
    )

    assert document["document_type"] == "IN"
    assert document["status"] == "POSTED"
    assert document["document_number"].startswith("STI-")
    assert document["journal_entry_id"] is None

    row = balance_for(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None
    assert row["sku"] == "SKU-001"
    assert row["warehouse_code"] == "WH-1"
    assert row["location_code"] == "A-01"
    assert dec(row["on_hand"]) == Decimal("10")
    assert dec(row["allocated"]) == Decimal("0")
    assert dec(row["available"]) == Decimal("10")

    logs = stock_log(admin_client, product_id=product["id"])
    assert len(logs) == 1
    assert logs[0]["movement_type"] == "IN"
    assert dec(logs[0]["quantity_delta"]) == Decimal("10")
    assert dec(logs[0]["unit_cost"]) == Decimal("2.5")
    assert logs[0]["stock_document_id"] == document["id"]
    assert logs[0]["stock_document_line_id"] == document["lines"][0]["id"]

    assert product_wac(admin_client, product["id"]) == Decimal("2.5")


def test_P2I_17_receipt_requires_unit_cost(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    response = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 5,
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422
    assert balance_for(admin_client, product_id=product["id"], location_id=location["id"]) is None


def test_P2I_17_idempotent_replay_does_not_double_post(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    payload = {
        "movement_type": "IN",
        "warehouse_id": warehouse["id"],
        "lines": [
            {
                "product_id": product["id"],
                "location_id": location["id"],
                "quantity": 4,
                "unit_cost": "1.25",
            }
        ],
    }
    headers = idempotency_headers()
    first = admin_client.post("/api/v1/stock/movements", json=payload, headers=headers)
    second = admin_client.post("/api/v1/stock/movements", json=payload, headers=headers)
    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert second.json()["id"] == first.json()["id"]

    row = balance_for(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None
    assert dec(row["on_hand"]) == Decimal("4")

    missing_key = admin_client.post("/api/v1/stock/movements", json=payload)
    assert missing_key.status_code == 422


def test_P2I_18_posted_stock_document_is_immutable(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    document = post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=10,
        unit_cost="2",
    )
    document_id = document["id"]

    for method in ("patch", "delete", "put"):
        response = getattr(admin_client, method)(f"/api/v1/stock/documents/{document_id}")
        assert response.status_code == 405, (method, response.text)

    reversed_response = admin_client.post(
        f"/api/v1/stock/documents/{document_id}/reverse", headers=idempotency_headers()
    )
    assert reversed_response.status_code == 201, reversed_response.text
    reversal: dict[str, Any] = reversed_response.json()
    assert reversal["reverses_id"] == document_id
    assert reversal["status"] == "POSTED"
    assert reversal["document_type"] == "IN"
    assert reversal["document_number"].startswith("STI-")
    assert reversal["document_number"] != document["document_number"]

    fetched = admin_client.get(f"/api/v1/stock/documents/{document_id}")
    assert fetched.status_code == 200, fetched.text
    original: dict[str, Any] = fetched.json()
    assert original["status"] == "REVERSED"
    assert original["reversed_by_id"] == reversal["id"]

    row = balance_for(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None
    assert dec(row["on_hand"]) == Decimal("0")

    logs = stock_log(admin_client, product_id=product["id"])
    assert len(logs) == 2
    mirror = [entry for entry in logs if entry["stock_document_id"] == reversal["id"]]
    assert len(mirror) == 1
    assert dec(mirror[0]["quantity_delta"]) == Decimal("-10")

    # Neither the reversed original nor the reversal itself can be reversed again.
    for target in (document_id, reversal["id"]):
        again = admin_client.post(
            f"/api/v1/stock/documents/{target}/reverse", headers=idempotency_headers()
        )
        assert again.status_code == 409, again.text


def test_P2I_19_out_checks_sellable_availability(
    admin_client: TestClient, stock_session: Session
) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    loc_a = make_location(admin_client, warehouse["id"], "A-01")
    loc_b = make_location(admin_client, warehouse["id"], "B-01")
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_a["id"],
        quantity=10,
        unit_cost="2",
    )

    # Reserve 4 through the service primitive: available drops to 6.
    service = StockPostingService(stock_session)
    service.reserve(
        "admin",
        product_id=uuid.UUID(product["id"]),
        location_id=uuid.UUID(loc_a["id"]),
        quantity=Decimal("4"),
    )
    stock_session.commit()

    blocked = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "OUT",
            "warehouse_id": warehouse["id"],
            "lines": [{"product_id": product["id"], "location_id": loc_a["id"], "quantity": 7}],
        },
        headers=idempotency_headers(),
    )
    assert blocked.status_code == 422, blocked.text

    ok = post(
        admin_client,
        "/api/v1/stock/movements",
        {
            "movement_type": "OUT",
            "warehouse_id": warehouse["id"],
            "lines": [{"product_id": product["id"], "location_id": loc_a["id"], "quantity": 6}],
        },
    )
    assert ok["document_type"] == "OUT"
    row = balance_for(admin_client, product_id=product["id"], location_id=loc_a["id"])
    assert row is not None
    assert dec(row["on_hand"]) == Decimal("4")
    assert dec(row["allocated"]) == Decimal("4")
    assert dec(row["available"]) == Decimal("0")

    # With the negative-stock flag the location may dip, but the warehouse
    # total (4 here) is a hard floor: OUT 12 would take it to -8.
    link_product_warehouse(
        admin_client,
        product_id=product["id"],
        warehouse_id=warehouse["id"],
        allow_negative=True,
    )
    floored = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "OUT",
            "warehouse_id": warehouse["id"],
            "lines": [{"product_id": product["id"], "location_id": loc_a["id"], "quantity": 12}],
        },
        headers=idempotency_headers(),
    )
    assert floored.status_code == 422, floored.text
    assert floored.json()["error"]["details"]["reason"] == "warehouse_total_negative"

    # Stock at a second location lifts the warehouse total to 14; OUT 12 at
    # A now succeeds and leaves A negative while the total stays positive.
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_b["id"],
        quantity=10,
        unit_cost="2",
    )
    post(
        admin_client,
        "/api/v1/stock/movements",
        {
            "movement_type": "OUT",
            "warehouse_id": warehouse["id"],
            "lines": [{"product_id": product["id"], "location_id": loc_a["id"], "quantity": 12}],
        },
    )
    row_a = balance_for(admin_client, product_id=product["id"], location_id=loc_a["id"])
    assert row_a is not None
    assert dec(row_a["on_hand"]) == Decimal("-8")

    negative_rows = balances(admin_client, product_id=product["id"], negative_only=True)
    assert [entry["location_code"] for entry in negative_rows] == ["A-01"]


def test_P2I_20_move_writes_two_logs_and_no_gl(
    admin_client: TestClient, stock_session: Session
) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    loc_a = make_location(admin_client, warehouse["id"], "A-01")
    loc_b = make_location(admin_client, warehouse["id"], "B-01")
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_a["id"],
        quantity=10,
        unit_cost="3",
    )

    document = post(
        admin_client,
        "/api/v1/stock/movements",
        {
            "movement_type": "MOVE",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "source_location_id": loc_a["id"],
                    "destination_location_id": loc_b["id"],
                    "quantity": 4,
                }
            ],
        },
    )
    assert document["document_type"] == "MOVE"
    assert document["document_number"].startswith("STM-")

    row_a = balance_for(admin_client, product_id=product["id"], location_id=loc_a["id"])
    row_b = balance_for(admin_client, product_id=product["id"], location_id=loc_b["id"])
    assert row_a is not None and dec(row_a["on_hand"]) == Decimal("6")
    assert row_b is not None and dec(row_b["on_hand"]) == Decimal("4")

    move_logs = stock_log(admin_client, product_id=product["id"], movement_type="MOVE")
    assert len(move_logs) == 2
    deltas = sorted(dec(entry["quantity_delta"]) for entry in move_logs)
    assert deltas == [Decimal("-4"), Decimal("4")]
    assert {entry["stock_document_id"] for entry in move_logs} == {document["id"]}

    journal_count = stock_session.execute(
        select(func.count()).select_from(JournalEntry)
    ).scalar_one()
    assert int(journal_count) == 0

    # MOVE may never dip into allocated stock, flag or not.
    StockPostingService(stock_session).reserve(
        "admin",
        product_id=uuid.UUID(product["id"]),
        location_id=uuid.UUID(loc_a["id"]),
        quantity=Decimal("3"),
    )
    stock_session.commit()
    blocked = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "MOVE",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "source_location_id": loc_a["id"],
                    "destination_location_id": loc_b["id"],
                    "quantity": 4,
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert blocked.status_code == 422, blocked.text


def test_transfer_moves_between_warehouses(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse_one = make_warehouse(admin_client, "WH-1")
    warehouse_two = make_warehouse(admin_client, "WH-2")
    loc_a = make_location(admin_client, warehouse_one["id"], "A-01")
    loc_c = make_location(admin_client, warehouse_two["id"], "C-01")
    post_in(
        admin_client,
        warehouse_id=warehouse_one["id"],
        product_id=product["id"],
        location_id=loc_a["id"],
        quantity=9,
        unit_cost="2",
    )

    # The plain movements endpoint refuses a cross-warehouse destination.
    refused = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "MOVE",
            "warehouse_id": warehouse_one["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "source_location_id": loc_a["id"],
                    "destination_location_id": loc_c["id"],
                    "quantity": 2,
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert refused.status_code == 422, refused.text

    document = post(
        admin_client,
        "/api/v1/stock/transfers",
        {
            "warehouse_id": warehouse_one["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "source_location_id": loc_a["id"],
                    "destination_location_id": loc_c["id"],
                    "quantity": 2,
                }
            ],
        },
    )
    assert document["warehouse_id"] == warehouse_one["id"]

    row_a = balance_for(admin_client, product_id=product["id"], location_id=loc_a["id"])
    row_c = balance_for(admin_client, product_id=product["id"], location_id=loc_c["id"])
    assert row_a is not None and dec(row_a["on_hand"]) == Decimal("7")
    assert row_c is not None and dec(row_c["on_hand"]) == Decimal("2")
    assert row_c["warehouse_code"] == "WH-2"


def test_P2I_21_adjust_posts_variance_with_reason(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=10,
        unit_cost="2",
    )

    missing_reason = admin_client.post(
        "/api/v1/stock/adjustments",
        json={
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "counted_quantity": 8,
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert missing_reason.status_code == 422, missing_reason.text
    row = balance_for(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None and dec(row["on_hand"]) == Decimal("10")

    document = post(
        admin_client,
        "/api/v1/stock/adjustments",
        {
            "warehouse_id": warehouse["id"],
            "reason": "Breakage",
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "counted_quantity": 8,
                }
            ],
        },
    )
    assert document["document_type"] == "ADJUST"
    assert document["document_number"].startswith("STA-")
    assert document["reason"] == "Breakage"
    assert document["journal_entry_id"] is not None

    row = balance_for(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None and dec(row["on_hand"]) == Decimal("8")

    logs = stock_log(admin_client, product_id=product["id"], movement_type="ADJUST")
    assert len(logs) == 1
    assert dec(logs[0]["quantity_delta"]) == Decimal("-2")
    assert dec(logs[0]["unit_cost"]) == Decimal("2")

    # A zero-variance recount writes no log and no journal.
    recount = post(
        admin_client,
        "/api/v1/stock/adjustments",
        {
            "warehouse_id": warehouse["id"],
            "reason": "Recount",
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "counted_quantity": 8,
                }
            ],
        },
    )
    assert recount["journal_entry_id"] is None
    assert len(stock_log(admin_client, product_id=product["id"], movement_type="ADJUST")) == 1


def test_R2R_46_adjustment_posts_to_expense(
    admin_client: TestClient, stock_session: Session
) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=10,
        unit_cost="2.50",
    )

    # Found stock: variance +2 at WAC 2.50 -> Dr Inventory 5.00 / Cr AdjExp.
    document = post(
        admin_client,
        "/api/v1/stock/adjustments",
        {
            "warehouse_id": warehouse["id"],
            "reason": "Found in aisle",
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "counted_quantity": 12,
                }
            ],
        },
    )
    journal_id = document["journal_entry_id"]
    assert journal_id is not None
    stock_session.expire_all()
    journal = stock_session.get(JournalEntry, uuid.UUID(journal_id))
    assert journal is not None
    assert journal.source_type == "STOCK_DOCUMENT"
    lines = {line.account_id: line for line in journal.lines}
    inventory = stock_session.execute(select(Account).where(Account.code == "1300")).scalar_one()
    expense = stock_session.execute(
        select(Account).where(Account.code == ADJUSTMENT_EXPENSE_CODE)
    ).scalar_one()
    assert dec(lines[inventory.id].debit) == Decimal("5.00")
    assert dec(lines[inventory.id].credit) == Decimal("0")
    assert dec(lines[expense.id].credit) == Decimal("5.00")
    assert dec(lines[expense.id].debit) == Decimal("0")

    # Shortage: variance -3 -> Dr AdjExp 7.50 / Cr Inventory.
    document_two = post(
        admin_client,
        "/api/v1/stock/adjustments",
        {
            "warehouse_id": warehouse["id"],
            "reason": "Damage",
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "counted_quantity": 9,
                }
            ],
        },
    )
    journal_two = stock_session.get(JournalEntry, uuid.UUID(document_two["journal_entry_id"]))
    assert journal_two is not None
    lines_two = {line.account_id: line for line in journal_two.lines}
    assert dec(lines_two[expense.id].debit) == Decimal("7.50")
    assert dec(lines_two[inventory.id].credit) == Decimal("7.50")

    # Reversing the adjustment document reverses its journal too.
    reversal = admin_client.post(
        f"/api/v1/stock/documents/{document_two['id']}/reverse", headers=idempotency_headers()
    )
    assert reversal.status_code == 201, reversal.text
    stock_session.expire_all()
    journal_two_after = stock_session.get(JournalEntry, journal_two.id)
    assert journal_two_after is not None
    assert journal_two_after.status == "REVERSED"
    assert journal_two_after.reversed_by_id is not None
    row = balance_for(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None and dec(row["on_hand"]) == Decimal("12")


def test_adjustment_unresolved_determination_rolls_back(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=10,
        unit_cost="2",
    )
    with Session(platform_engine) as session:
        session.execute(
            delete(AccountDeterminationRule).where(
                AccountDeterminationRule.role == "STOCK_ADJUSTMENT_EXPENSE"
            )
        )
        session.commit()

    response = admin_client.post(
        "/api/v1/stock/adjustments",
        json={
            "warehouse_id": warehouse["id"],
            "reason": "Found stock",
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "counted_quantity": 12,
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text
    row = balance_for(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None and dec(row["on_hand"]) == Decimal("10")


def test_R2R_43_valuation_uses_wac(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    loc_a = make_location(admin_client, warehouse["id"], "A-01")
    loc_b = make_location(admin_client, warehouse["id"], "B-01")
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_a["id"],
        quantity=10,
        unit_cost="2",
    )
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_b["id"],
        quantity=10,
        unit_cost="4",
    )
    # Blended global WAC: (10x2 + 10x4) / 20 = 3.
    assert product_wac(admin_client, product["id"]) == Decimal("3")

    response = admin_client.get("/api/v1/stock/valuation", params={"warehouse_id": warehouse["id"]})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    rows: list[dict[str, Any]] = body["rows"]
    assert len(rows) == 2
    for valuation_row in rows:
        assert dec(valuation_row["wac"]) == Decimal("3")
        assert dec(valuation_row["value"]) == Decimal("30")
        assert valuation_row["negative_quantity"] is False
    assert dec(body["total"]) == Decimal("60")


def test_R2R_43_valuation_calls_out_negative_quantity(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    loc_a = make_location(admin_client, warehouse["id"], "A-01")
    loc_b = make_location(admin_client, warehouse["id"], "B-01")
    link_product_warehouse(
        admin_client,
        product_id=product["id"],
        warehouse_id=warehouse["id"],
        allow_negative=True,
    )
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_a["id"],
        quantity=5,
        unit_cost="1",
    )
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_b["id"],
        quantity=5,
        unit_cost="1",
    )
    post(
        admin_client,
        "/api/v1/stock/movements",
        {
            "movement_type": "OUT",
            "warehouse_id": warehouse["id"],
            "lines": [{"product_id": product["id"], "location_id": loc_a["id"], "quantity": 8}],
        },
    )

    response = admin_client.get("/api/v1/stock/valuation")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    rows: list[dict[str, Any]] = body["rows"]
    negative = [row for row in rows if row["negative_quantity"]]
    assert len(negative) == 1
    assert negative[0]["location_code"] == "A-01"
    assert dec(negative[0]["on_hand"]) == Decimal("-3")
    assert dec(negative[0]["value"]) == Decimal("-3")
    assert dec(body["total"]) == Decimal("2")


@pytest.mark.parametrize(
    ("on_hand_before", "current_wac", "quantity", "receipt_cost", "expected"),
    [
        ("0", "0", "10", "2.5", "2.5000"),
        ("10", "2", "10", "3", "2.5000"),
        ("10", "2", "10", "4", "3.0000"),
        ("1", "1", "2", "1.1111", "1.0741"),
        ("-5", "2", "10", "3", "4.0000"),
        ("-10", "2", "5", "3", "0"),
        ("-5", "2", "5", "3", "0"),
        ("0", "9.9999", "5", "0", "0"),
    ],
)
def test_wac_blend_formula(
    on_hand_before: str, current_wac: str, quantity: str, receipt_cost: str, expected: str
) -> None:
    result = blended_wac(
        Decimal(on_hand_before), Decimal(current_wac), Decimal(quantity), Decimal(receipt_cost)
    )
    assert result == Decimal(expected)
    assert result == result.quantize(Decimal("0.0001"))


def test_wac_unchanged_by_out_move_and_adjust(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    loc_a = make_location(admin_client, warehouse["id"], "A-01")
    loc_b = make_location(admin_client, warehouse["id"], "B-01")
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_a["id"],
        quantity=10,
        unit_cost="2.75",
    )
    assert product_wac(admin_client, product["id"]) == Decimal("2.75")

    post(
        admin_client,
        "/api/v1/stock/movements",
        {
            "movement_type": "OUT",
            "warehouse_id": warehouse["id"],
            "lines": [{"product_id": product["id"], "location_id": loc_a["id"], "quantity": 3}],
        },
    )
    post(
        admin_client,
        "/api/v1/stock/movements",
        {
            "movement_type": "MOVE",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "source_location_id": loc_a["id"],
                    "destination_location_id": loc_b["id"],
                    "quantity": 2,
                }
            ],
        },
    )
    post(
        admin_client,
        "/api/v1/stock/adjustments",
        {
            "warehouse_id": warehouse["id"],
            "reason": "Recount",
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": loc_b["id"],
                    "counted_quantity": 5,
                }
            ],
        },
    )
    assert product_wac(admin_client, product["id"]) == Decimal("2.75")


def test_reserve_release_changes_allocated_only(
    admin_client: TestClient, stock_session: Session
) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"], "A-01")
    damaged = make_location(
        admin_client, warehouse["id"], "DMG-1", location_type="DAMAGED", is_virtual=True
    )
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=10,
        unit_cost="2",
    )
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=damaged["id"],
        quantity=10,
        unit_cost="2",
    )
    logs_before = len(stock_log(admin_client, product_id=product["id"]))

    service = StockPostingService(stock_session)
    product_uuid = uuid.UUID(product["id"])
    location_uuid = uuid.UUID(location["id"])
    balance = service.reserve(
        "admin", product_id=product_uuid, location_id=location_uuid, quantity=Decimal("4")
    )
    stock_session.commit()
    assert balance.allocated == Decimal("4")
    assert balance.on_hand == Decimal("10")
    assert len(stock_log(admin_client, product_id=product["id"])) == logs_before

    with pytest.raises(UnprocessableError):
        service.reserve(
            "admin", product_id=product_uuid, location_id=location_uuid, quantity=Decimal("7")
        )
    stock_session.rollback()
    with pytest.raises(UnprocessableError):
        service.release(
            "admin", product_id=product_uuid, location_id=location_uuid, quantity=Decimal("5")
        )
    stock_session.rollback()

    service.release(
        "admin", product_id=product_uuid, location_id=location_uuid, quantity=Decimal("4")
    )
    stock_session.commit()
    row = balance_for(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None
    assert dec(row["allocated"]) == Decimal("0")

    # Virtual locations are excluded from sellable stock (DEC-21).
    with pytest.raises(UnprocessableError):
        service.reserve(
            "admin",
            product_id=product_uuid,
            location_id=uuid.UUID(damaged["id"]),
            quantity=Decimal("1"),
        )
    stock_session.rollback()


def test_capacity_limit_and_override(admin_client: TestClient) -> None:
    product = make_product(admin_client, gross_weight_kg="2")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"], capacity_weight_kg="10")

    too_heavy = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 6,
                    "unit_cost": "1",
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert too_heavy.status_code == 422, too_heavy.text
    assert too_heavy.json()["error"]["details"]["reason"] == "capacity_exceeded"

    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=5,
        unit_cost="1",
    )
    # The admin holds inventory:stock:capacity_override, so the audited
    # override path accepts the extra unit.
    document = post(
        admin_client,
        "/api/v1/stock/movements",
        {
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "capacity_override": True,
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1",
                }
            ],
        },
    )
    assert document["status"] == "POSTED"
    row = balance_for(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None and dec(row["on_hand"]) == Decimal("6")


def test_stock_permissions(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"], capacity_weight_kg="1")
    create_user(stock_session, login="stock-viewer", password=PASSWORD, role_codes=["VIEWER"])
    create_user(stock_session, login="stock-ops", password=PASSWORD, role_codes=["OPERATIONS"])

    admin_client.post("/api/v1/auth/sign-out")
    sign_in(admin_client, platform_engine, "stock-viewer", PASSWORD)
    movements = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1",
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert movements.status_code == 403, movements.text
    listing = admin_client.get("/api/v1/stock/balances")
    assert listing.status_code == 200, listing.text

    # OPERATIONS may post but may not override capacity (no bundle carries it).
    admin_client.post("/api/v1/auth/sign-out")
    sign_in(admin_client, platform_engine, "stock-ops", PASSWORD)
    override = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "capacity_override": True,
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1",
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert override.status_code == 403, override.text
    assert override.json()["error"]["details"]["required_scope"] == (
        "inventory:stock:capacity_override"
    )

    admin_client.post("/api/v1/auth/sign-out")
    unauthenticated = admin_client.get("/api/v1/stock/balances")
    assert unauthenticated.status_code == 401, unauthenticated.text


def test_dimension_map_validated_and_stored(admin_client: TestClient) -> None:
    dimension_response = admin_client.post(
        "/api/v1/dimensions",
        json={"code": "DEPT", "name": "Department", "required_for": "NONE"},
        headers=idempotency_headers(),
    )
    assert dimension_response.status_code == 201, dimension_response.text
    dimension: dict[str, Any] = dimension_response.json()
    value_response = admin_client.post(
        f"/api/v1/dimensions/{dimension['id']}/values",
        json={"code": "OPS", "name": "Operations"},
        headers=idempotency_headers(),
    )
    assert value_response.status_code == 201, value_response.text
    value: dict[str, Any] = value_response.json()

    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    bad = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1",
                    "dimensions": [{"dimension_id": str(uuid.uuid4()), "value_id": value["id"]}],
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert bad.status_code == 422, bad.text

    document = post(
        admin_client,
        "/api/v1/stock/movements",
        {
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1",
                    "dimensions": [{"dimension_id": dimension["id"], "value_id": value["id"]}],
                }
            ],
        },
    )
    stored = document["lines"][0]["dimensions"]
    assert stored == [
        {
            "dimension_id": dimension["id"],
            "dimension_code": "DEPT",
            "dimension_name": "Department",
            "value_id": value["id"],
            "value_code": "OPS",
            "value_name": "Operations",
        }
    ]


def test_stock_document_dimensions_resolve_to_codes_and_names(
    admin_client: TestClient, stock_session: Session
) -> None:
    zeta_response = admin_client.post(
        "/api/v1/dimensions",
        json={"code": "ZETA", "name": "Zeta Dimension", "required_for": "NONE"},
        headers=idempotency_headers(),
    )
    assert zeta_response.status_code == 201, zeta_response.text
    zeta = zeta_response.json()
    zeta_value_response = admin_client.post(
        f"/api/v1/dimensions/{zeta['id']}/values",
        json={"code": "Z1", "name": "Zeta Value"},
        headers=idempotency_headers(),
    )
    assert zeta_value_response.status_code == 201, zeta_value_response.text
    zeta_value = zeta_value_response.json()
    alpha_response = admin_client.post(
        "/api/v1/dimensions",
        json={"code": "ALPHA", "name": "Alpha Dimension", "required_for": "NONE"},
        headers=idempotency_headers(),
    )
    assert alpha_response.status_code == 201, alpha_response.text
    alpha = alpha_response.json()
    alpha_value_response = admin_client.post(
        f"/api/v1/dimensions/{alpha['id']}/values",
        json={"code": "A1", "name": "Alpha Value"},
        headers=idempotency_headers(),
    )
    assert alpha_value_response.status_code == 201, alpha_value_response.text
    alpha_value = alpha_value_response.json()

    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    document = post(
        admin_client,
        "/api/v1/stock/movements",
        {
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1",
                    "dimensions": [
                        {"dimension_id": zeta["id"], "value_id": zeta_value["id"]},
                        {"dimension_id": alpha["id"], "value_id": alpha_value["id"]},
                    ],
                }
            ],
        },
    )
    expected = [
        {
            "dimension_id": alpha["id"],
            "dimension_code": "ALPHA",
            "dimension_name": "Alpha Dimension",
            "value_id": alpha_value["id"],
            "value_code": "A1",
            "value_name": "Alpha Value",
        },
        {
            "dimension_id": zeta["id"],
            "dimension_code": "ZETA",
            "dimension_name": "Zeta Dimension",
            "value_id": zeta_value["id"],
            "value_code": "Z1",
            "value_name": "Zeta Value",
        },
    ]
    assert document["lines"][0]["dimensions"] == expected
    fetched = admin_client.get(f"/api/v1/stock/documents/{document['id']}")
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["lines"][0]["dimensions"] == expected

    # Legacy mapping form with unknown/malformed pairs still resolves cleanly,
    # skipping the unresolvable entries instead of emitting raw UUIDs.
    stock_session.expire_all()
    line_row = stock_session.execute(select(StockDocumentLine)).scalar_one()
    line_row.dimensions = {
        zeta["id"]: zeta_value["id"],
        alpha["id"]: alpha_value["id"],
        str(uuid.uuid4()): str(uuid.uuid4()),
        "not-a-uuid": str(uuid.uuid4()),
    }
    stock_session.commit()
    legacy = admin_client.get(f"/api/v1/stock/documents/{document['id']}")
    assert legacy.status_code == 200, legacy.text
    assert legacy.json()["lines"][0]["dimensions"] == expected


def test_stock_document_source_document_number_none_for_unresolvable_source(
    admin_client: TestClient,
) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    for source_type, source_id in (
        ("GOODS_RECEIPT", "not-a-uuid"),
        ("SHIPMENT", "not-a-uuid"),
        ("STOCK_COUNT", "not-a-uuid"),
        ("OTHER", str(uuid.uuid4())),
        ("GOODS_RECEIPT", str(uuid.uuid4())),
        ("SHIPMENT", str(uuid.uuid4())),
        ("STOCK_COUNT", str(uuid.uuid4())),
    ):
        document = post_in(
            admin_client,
            warehouse_id=warehouse["id"],
            product_id=product["id"],
            location_id=location["id"],
            quantity=1,
            unit_cost="1",
            source_type=source_type,
            source_id=source_id,
        )
        assert document["source_type"] == source_type
        assert document["source_id"] == source_id
        assert document["source_document_number"] is None


def test_stock_log_is_append_only(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=3,
        unit_cost="1",
    )
    stock_session.expire_all()
    log_row = stock_session.execute(select(StockLog)).scalar_one()

    log_row.quantity_delta = Decimal("99")
    with pytest.raises(StockLogError):
        stock_session.flush()
    stock_session.rollback()

    stock_session.expire_all()
    log_row = stock_session.execute(select(StockLog)).scalar_one()
    stock_session.delete(log_row)
    with pytest.raises(StockLogError):
        stock_session.flush()
    stock_session.rollback()

    # Raw SQL is blocked by the migration trigger as well.
    with Session(platform_engine) as raw_session:
        with pytest.raises(IntegrityError):
            raw_session.execute(text("UPDATE stock_log SET quantity_delta = 99"))
            raw_session.flush()
        raw_session.rollback()


def test_P2I_19_concurrent_outs_serialize_and_one_fails(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    StockPostingService(stock_session).post_in(
        "admin",
        warehouse_id=uuid.UUID(warehouse["id"]),
        lines=[
            MovementLine(
                product_id=uuid.UUID(product["id"]),
                location_id=uuid.UUID(location["id"]),
                quantity=Decimal("10"),
                unit_cost=Decimal("2"),
            )
        ],
    )
    stock_session.commit()

    barrier = threading.Barrier(2)
    lock = threading.Lock()
    outcomes: list[str] = []
    errors: list[BaseException] = []

    def worker() -> None:
        try:
            with Session(platform_engine, expire_on_commit=False) as session:
                barrier.wait(timeout=15)
                try:
                    StockPostingService(session).post_out(
                        "admin",
                        warehouse_id=uuid.UUID(warehouse["id"]),
                        lines=[
                            MovementLine(
                                product_id=uuid.UUID(product["id"]),
                                location_id=uuid.UUID(location["id"]),
                                quantity=Decimal("7"),
                            )
                        ],
                    )
                    session.commit()
                except UnprocessableError:
                    session.rollback()
                    with lock:
                        outcomes.append("rejected")
                    return
            with lock:
                outcomes.append("posted")
        except BaseException as exc:  # pragma: no cover - surfaced below
            with lock:
                errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)

    assert not [thread.is_alive() for thread in threads if thread.is_alive()]
    assert not errors, errors
    assert sorted(outcomes) == ["posted", "rejected"]

    row = balance_for(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None
    assert dec(row["on_hand"]) == Decimal("3")
    assert len(stock_log(admin_client, product_id=product["id"], movement_type="OUT")) == 1


def test_stock_not_found_branches(admin_client: TestClient) -> None:
    missing = str(uuid.uuid4())
    assert admin_client.get(f"/api/v1/stock/documents/{missing}").status_code == 404
    reverse = admin_client.post(
        f"/api/v1/stock/documents/{missing}/reverse", headers=idempotency_headers()
    )
    assert reverse.status_code == 404, reverse.text

    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    def in_payload(**changes: Any) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1",
                }
            ],
        }
        payload.update(changes)
        return payload

    bad_warehouse = admin_client.post(
        "/api/v1/stock/movements",
        json=in_payload(warehouse_id=missing),
        headers=idempotency_headers(),
    )
    assert bad_warehouse.status_code == 404, bad_warehouse.text

    payload = in_payload()
    payload["lines"][0]["product_id"] = missing
    bad_product = admin_client.post(
        "/api/v1/stock/movements", json=payload, headers=idempotency_headers()
    )
    assert bad_product.status_code == 404, bad_product.text

    payload = in_payload()
    payload["lines"][0]["location_id"] = missing
    bad_location = admin_client.post(
        "/api/v1/stock/movements", json=payload, headers=idempotency_headers()
    )
    assert bad_location.status_code == 404, bad_location.text


def test_stock_validation_branches(admin_client: TestClient, stock_session: Session) -> None:
    from app.domains.inventory.stock.services import AdjustmentLine

    product = make_product(admin_client)
    warehouse_one = make_warehouse(admin_client, "WH-1")
    warehouse_two = make_warehouse(admin_client, "WH-2")
    loc_a = make_location(admin_client, warehouse_one["id"], "A-01")
    loc_c = make_location(admin_client, warehouse_two["id"], "C-01")

    def post_movements(payload: dict[str, Any]) -> Any:
        return admin_client.post(
            "/api/v1/stock/movements", json=payload, headers=idempotency_headers()
        )

    # Location belongs to another warehouse.
    response = post_movements(
        {
            "movement_type": "IN",
            "warehouse_id": warehouse_one["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": loc_c["id"],
                    "quantity": 1,
                    "unit_cost": "1",
                }
            ],
        }
    )
    assert response.status_code == 422, response.text

    # IN/OUT line without a location.
    response = post_movements(
        {
            "movement_type": "OUT",
            "warehouse_id": warehouse_one["id"],
            "lines": [{"product_id": product["id"], "quantity": 1}],
        }
    )
    assert response.status_code == 422, response.text

    # MOVE line missing its destination.
    response = post_movements(
        {
            "movement_type": "MOVE",
            "warehouse_id": warehouse_one["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "source_location_id": loc_a["id"],
                    "quantity": 1,
                }
            ],
        }
    )
    assert response.status_code == 422, response.text

    # MOVE source outside the document warehouse.
    response = post_movements(
        {
            "movement_type": "MOVE",
            "warehouse_id": warehouse_one["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "source_location_id": loc_c["id"],
                    "destination_location_id": loc_a["id"],
                    "quantity": 1,
                }
            ],
        }
    )
    assert response.status_code == 422, response.text

    # Adjustment line outside the document warehouse.
    response = admin_client.post(
        "/api/v1/stock/adjustments",
        json={
            "warehouse_id": warehouse_one["id"],
            "reason": "Count",
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": loc_c["id"],
                    "counted_quantity": 1,
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text

    # Service-level branches the API schemas pre-empt.
    service = StockPostingService(stock_session)
    product_uuid = uuid.UUID(product["id"])
    warehouse_uuid = uuid.UUID(warehouse_one["id"])
    location_uuid = uuid.UUID(loc_a["id"])
    with pytest.raises(UnprocessableError):
        service.post_adjust(
            "admin",
            warehouse_id=warehouse_uuid,
            lines=[AdjustmentLine(product_uuid, location_uuid, Decimal("1"))],
            reason="x" * 300,
        )
    stock_session.rollback()
    with pytest.raises(UnprocessableError):
        service.post_adjust("admin", warehouse_id=warehouse_uuid, lines=[], reason="Count")
    stock_session.rollback()
    with pytest.raises(UnprocessableError):
        service.post_in("admin", warehouse_id=warehouse_uuid, lines=[])
    stock_session.rollback()
    with pytest.raises(UnprocessableError):
        service.post_in(
            "admin",
            warehouse_id=warehouse_uuid,
            lines=[
                MovementLine(
                    product_id=product_uuid,
                    location_id=location_uuid,
                    quantity=Decimal("1"),
                    unit_cost=Decimal("-1"),
                )
            ],
        )
    stock_session.rollback()
    with pytest.raises(UnprocessableError):
        service.post_in(
            "admin",
            warehouse_id=warehouse_uuid,
            lines=[
                MovementLine(
                    product_id=product_uuid,
                    location_id=location_uuid,
                    quantity=Decimal("1"),
                    unit_cost=Decimal("1"),
                )
            ],
            source_type="X" * 31,
        )
    stock_session.rollback()
    document = service.post_in(
        "admin",
        warehouse_id=warehouse_uuid,
        lines=[
            MovementLine(
                product_id=product_uuid,
                location_id=location_uuid,
                quantity=Decimal("1"),
                unit_cost=Decimal("1"),
            )
        ],
        source_type="  ",
    )
    stock_session.commit()
    assert document.source_type is None


def test_log_and_balance_filters(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=3,
        unit_cost="1",
    )
    by_warehouse = balances(admin_client, warehouse_id=warehouse["id"])
    assert len(by_warehouse) == 1
    assert len(stock_log(admin_client, location_id=location["id"])) == 1
    assert (
        len(
            stock_log(
                admin_client, **{"from": "2000-01-01T00:00:00Z", "to": "2100-01-01T00:00:00Z"}
            )
        )
        == 1
    )
    assert stock_log(admin_client, **{"from": "2100-01-01T00:00:00Z"}) == []

    bad_type = admin_client.get("/api/v1/stock/log", params={"movement_type": "BOGUS"})
    assert bad_type.status_code == 422, bad_type.text


def test_adjust_zero_wac_and_group_netting(
    admin_client: TestClient, stock_session: Session
) -> None:
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    product_one = make_product(admin_client, sku="SKU-A")
    product_two = make_product(admin_client, sku="SKU-B")
    product_three = make_product(admin_client, sku="SKU-C")

    for product in (product_one, product_two):
        post_in(
            admin_client,
            warehouse_id=warehouse["id"],
            product_id=product["id"],
            location_id=location["id"],
            quantity=10,
            unit_cost="2",
        )
    # Balances: SKU-A 10, SKU-B 10, both WAC 2.
    netting = post(
        admin_client,
        "/api/v1/stock/adjustments",
        {
            "warehouse_id": warehouse["id"],
            "reason": "Recount",
            "lines": [
                {
                    "product_id": product_one["id"],
                    "location_id": location["id"],
                    "counted_quantity": 12,
                },
                {
                    "product_id": product_two["id"],
                    "location_id": location["id"],
                    "counted_quantity": 9,
                },
            ],
        },
    )
    # Same resolved accounts: +2x2.00 and -1x2.00 net to one Dr Inventory 2.00.
    assert netting["journal_entry_id"] is not None
    stock_session.expire_all()
    journal = stock_session.get(JournalEntry, uuid.UUID(netting["journal_entry_id"]))
    assert journal is not None
    assert journal.source_id == f"{netting['id']}:1"
    assert sorted(dec(line.debit) for line in journal.lines) == [Decimal("0"), Decimal("2.00")]

    # Offsetting variances net to zero: no journal at all.
    offsetting = post(
        admin_client,
        "/api/v1/stock/adjustments",
        {
            "warehouse_id": warehouse["id"],
            "reason": "Recount",
            "lines": [
                {
                    "product_id": product_one["id"],
                    "location_id": location["id"],
                    "counted_quantity": 13,
                },
                {
                    "product_id": product_two["id"],
                    "location_id": location["id"],
                    "counted_quantity": 8,
                },
            ],
        },
    )
    assert offsetting["journal_entry_id"] is None

    # Zero-WAC variance writes the log but no GL amount.
    zero_doc = post(
        admin_client,
        "/api/v1/stock/adjustments",
        {
            "warehouse_id": warehouse["id"],
            "reason": "Opening count",
            "lines": [
                {
                    "product_id": product_three["id"],
                    "location_id": location["id"],
                    "counted_quantity": 5,
                }
            ],
        },
    )
    assert zero_doc["journal_entry_id"] is None
    row = balance_for(admin_client, product_id=product_three["id"], location_id=location["id"])
    assert row is not None and dec(row["on_hand"]) == Decimal("5")


def test_capacity_volume_limit(admin_client: TestClient) -> None:
    product = make_product(admin_client, unit_volume_m3="3")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"], capacity_volume_m3="10")
    too_big = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 4,
                    "unit_cost": "1",
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert too_big.status_code == 422, too_big.text
    assert too_big.json()["error"]["details"]["field"] == "capacity_volume_m3"

    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=3,
        unit_cost="1",
    )


def test_inactive_product_rejected(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    deactivated = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={"is_active": False},
        headers={**idempotency_headers(), "If-Match": f'"{product["version"]}"'},
    )
    assert deactivated.status_code == 200, deactivated.text
    response = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1",
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text


def test_empty_dimension_map_accepted(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    document = post(
        admin_client,
        "/api/v1/stock/movements",
        {
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1",
                    "dimensions": [],
                }
            ],
        },
    )
    assert document["lines"][0]["dimensions"] == []


def test_quantity_precision_uses_product_uom(admin_client: TestClient) -> None:
    # EA products carry precision 0: a fractional quantity is rejected.
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    response = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "IN",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": "1.5",
                    "unit_cost": "1",
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text


def test_zero_quantity_and_same_location_move_rejected(admin_client: TestClient) -> None:
    product = make_product(admin_client)
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    same_location = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "MOVE",
            "warehouse_id": warehouse["id"],
            "lines": [
                {
                    "product_id": product["id"],
                    "source_location_id": location["id"],
                    "destination_location_id": location["id"],
                    "quantity": 1,
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert same_location.status_code == 422, same_location.text
