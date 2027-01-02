"""Lots, serials and traceability tests (feature 08: P2I-27..34).

Covers the lot master unique per product, per-location lot balances,
FEFO/FIFO consumption (including ordering property tests), serial
non-reuse, tracked-receipt data requirements, blocked-lot issue with the
audited supervisor override, forward/backward trace, lot-to-inventory
reconciliation (clean and with a deliberate mismatch), tracked moves and
adjustments, and reversal mirroring lot balances.
"""

from __future__ import annotations

import random
import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.inventory.lots.models import InventoryLotBalance
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_location,
    create_product,
    create_supplier,
    create_uom,
    create_warehouse,
    idempotency_headers,
)

PASSWORD = "lots-test-password-123"
FUTURE = "2999-01-01"
PAST = "2020-01-01"


def dec(value: Any) -> Decimal:
    return Decimal(str(value))


def make_product(client: TestClient, *, sku: str, **overrides: Any) -> dict[str, Any]:
    existing = client.get("/api/v1/uoms", params={"filter": "code:EA"})
    assert existing.status_code == 200, existing.text
    rows: list[dict[str, Any]] = existing.json()["data"]
    uom = rows[0] if rows else create_uom(client)
    return create_product(client, uom_id=uom["id"], sku=sku, **overrides)


def lot_product(
    client: TestClient, *, sku: str, policy: str = "FEFO", **overrides: Any
) -> dict[str, Any]:
    return make_product(client, sku=sku, lot_tracked=True, lot_policy=policy, **overrides)


def expiry_product(client: TestClient, *, sku: str) -> dict[str, Any]:
    return lot_product(client, sku=sku, policy="FEFO", expiry_tracked=True)


def serial_product(client: TestClient, *, sku: str) -> dict[str, Any]:
    return make_product(client, sku=sku, serial_tracked=True)


def make_warehouse(client: TestClient, code: str = "WH-LOT") -> dict[str, Any]:
    return create_warehouse(client, code=code)


def make_location(
    client: TestClient, warehouse_id: str, code: str = "A-01", **overrides: Any
) -> dict[str, Any]:
    return create_location(client, warehouse_id=warehouse_id, code=code, **overrides)


def post_movements(client: TestClient, payload: dict[str, Any], *, expect: int = 201) -> Any:
    response = client.post("/api/v1/stock/movements", json=payload, headers=idempotency_headers())
    assert response.status_code == expect, response.text
    return response


def movement_payload(
    client: TestClient,
    movement_type: str,
    warehouse_id: str,
    lines: list[dict[str, Any]],
    **extra: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "movement_type": movement_type,
        "warehouse_id": warehouse_id,
        "lines": lines,
    }
    payload.update(extra)
    return payload


def post_in_tracked(
    client: TestClient,
    *,
    warehouse_id: str,
    product_id: str,
    location_id: str,
    quantity: int,
    unit_cost: str = "1.00",
    **line_fields: Any,
) -> dict[str, Any]:
    line: dict[str, Any] = {
        "product_id": product_id,
        "location_id": location_id,
        "quantity": quantity,
        "unit_cost": unit_cost,
    }
    line.update(line_fields)
    response = post_movements(client, movement_payload(client, "IN", warehouse_id, [line]))
    body: dict[str, Any] = response.json()
    return body


def post_out(
    client: TestClient,
    *,
    warehouse_id: str,
    lines: list[dict[str, Any]],
    expect: int = 201,
    **extra: Any,
) -> Any:
    return post_movements(
        client, movement_payload(client, "OUT", warehouse_id, lines, **extra), expect=expect
    )


def post_move(
    client: TestClient,
    *,
    warehouse_id: str,
    lines: list[dict[str, Any]],
    expect: int = 201,
    **extra: Any,
) -> Any:
    return post_movements(
        client, movement_payload(client, "MOVE", warehouse_id, lines, **extra), expect=expect
    )


def post_adjust(
    client: TestClient,
    *,
    warehouse_id: str,
    lines: list[dict[str, Any]],
    reason: str | None = "Cycle count",
    expect: int = 201,
) -> Any:
    payload: dict[str, Any] = {"warehouse_id": warehouse_id, "reason": reason, "lines": lines}
    response = client.post("/api/v1/stock/adjustments", json=payload, headers=idempotency_headers())
    assert response.status_code == expect, response.text
    return response


def generic_balance(
    client: TestClient, *, product_id: str, location_id: str
) -> dict[str, Any] | None:
    response = client.get(
        "/api/v1/stock/balances", params={"product_id": product_id, "location_id": location_id}
    )
    assert response.status_code == 200, response.text
    rows: list[dict[str, Any]] = response.json()["data"]
    return rows[0] if rows else None


def lot_detail(client: TestClient, lot_id: str) -> dict[str, Any]:
    response = client.get(f"/api/v1/lots/{lot_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def lot_qty_at(client: TestClient, lot_id: str, location_id: str) -> Decimal:
    detail = lot_detail(client, lot_id)
    for balance in detail["balances"]:
        if balance["location_id"] == location_id:
            return dec(balance["qty"])
    return Decimal("0")


def find_lot(
    client: TestClient, *, product_id: str, lot_number: str | None = None, serial: str | None = None
) -> dict[str, Any]:
    if serial is not None:
        response = client.get(f"/api/v1/serials/{serial}", params={"product_id": product_id})
        assert response.status_code == 200, response.text
        body: dict[str, Any] = response.json()
        return body
    response = client.get("/api/v1/lots", params={"product_id": product_id})
    assert response.status_code == 200, response.text
    for lot in response.json()["data"]:
        if lot["lot_number"] == lot_number:
            found: dict[str, Any] = lot
            return found
    raise AssertionError(f"lot {lot_number} not found for product {product_id}")


# ---------------------------------------------------------------------------
# P2I-27: lot master unique per (product, lot_number)
# ---------------------------------------------------------------------------


def test_P2I_27_lot_number_is_unique_per_product(admin_client: TestClient) -> None:
    product = expiry_product(admin_client, sku="LOT-27-A")
    other = expiry_product(admin_client, sku="LOT-27-B")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    created = admin_client.post(
        "/api/v1/lots",
        json={
            "product_id": product["id"],
            "lot_number": "L-100",
            "expiry_date": "2027-01-01",
        },
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    lot_id = created.json()["id"]

    duplicate = admin_client.post(
        "/api/v1/lots",
        json={
            "product_id": product["id"],
            "lot_number": "L-100",
            "expiry_date": "2027-01-01",
        },
        headers=idempotency_headers(),
    )
    assert duplicate.status_code == 409, duplicate.text
    assert duplicate.json()["error"]["details"]["reason"] == "lot_exists"

    # The same lot number is fine for a different product.
    other_created = admin_client.post(
        "/api/v1/lots",
        json={
            "product_id": other["id"],
            "lot_number": "L-100",
            "expiry_date": "2027-01-01",
        },
        headers=idempotency_headers(),
    )
    assert other_created.status_code == 201, other_created.text
    assert other_created.json()["id"] != lot_id

    # A receipt naming the lot reuses the one master row.
    document = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=5,
        lot_number="L-100",
        expiry_date="2027-01-01",
    )
    assert document["lines"][0]["lot_id"] == lot_id


# ---------------------------------------------------------------------------
# P2I-28: one lot, balances per location
# ---------------------------------------------------------------------------


def test_P2I_28_same_lot_can_exist_in_two_locations(admin_client: TestClient) -> None:
    product = lot_product(admin_client, sku="LOT-28")
    warehouse = make_warehouse(admin_client)
    loc_a = make_location(admin_client, warehouse["id"], code="A-28")
    loc_b = make_location(admin_client, warehouse["id"], code="B-28")

    first = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_a["id"],
        quantity=10,
        lot_number="L-28",
    )
    second = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_b["id"],
        quantity=4,
        lot_number="L-28",
    )
    lot_id = first["lines"][0]["lot_id"]
    assert second["lines"][0]["lot_id"] == lot_id

    detail = lot_detail(admin_client, lot_id)
    assert len(detail["balances"]) == 2
    assert lot_qty_at(admin_client, lot_id, loc_a["id"]) == Decimal("10")
    assert lot_qty_at(admin_client, lot_id, loc_b["id"]) == Decimal("4")

    row_a = generic_balance(admin_client, product_id=product["id"], location_id=loc_a["id"])
    row_b = generic_balance(admin_client, product_id=product["id"], location_id=loc_b["id"])
    assert row_a is not None and dec(row_a["on_hand"]) == Decimal("10")
    assert row_b is not None and dec(row_b["on_hand"]) == Decimal("4")

    # Moving part of the lot transfers its balance; no second lot appears.
    moved = post_move(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "source_location_id": loc_a["id"],
                "destination_location_id": loc_b["id"],
                "quantity": 3,
                "lot_number": "L-28",
            }
        ],
    )
    assert moved.status_code == 201, moved.text
    assert lot_qty_at(admin_client, lot_id, loc_a["id"]) == Decimal("7")
    assert lot_qty_at(admin_client, lot_id, loc_b["id"]) == Decimal("7")
    assert len(lot_detail(admin_client, lot_id)["balances"]) == 2


# ---------------------------------------------------------------------------
# P2I-29: FEFO and FIFO consumption
# ---------------------------------------------------------------------------


def test_P2I_29_fefo_consumes_earliest_expiry(admin_client: TestClient) -> None:
    product = expiry_product(admin_client, sku="FEFO-29")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    # Expiries are relative to today so the lots stay sellable (P2I-32);
    # a fixed date would turn these lots expired and fail the suite.
    today = date.today()
    specs = [
        ("LATE", (today + timedelta(days=180)).isoformat(), "2026-01-01", 5),
        ("EARLY", (today + timedelta(days=30)).isoformat(), "2026-02-01", 5),
        ("MID", (today + timedelta(days=90)).isoformat(), "2026-01-15", 5),
    ]
    lot_ids: dict[str, str] = {}
    for lot_number, expiry, received, qty in specs:
        document = post_in_tracked(
            admin_client,
            warehouse_id=warehouse["id"],
            product_id=product["id"],
            location_id=location["id"],
            quantity=qty,
            lot_number=lot_number,
            expiry_date=expiry,
            received_date=received,
        )
        lot_ids[lot_number] = document["lines"][0]["lot_id"]

    response = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[{"product_id": product["id"], "location_id": location["id"], "quantity": 7}],
    )
    document = response.json()
    slices = [(line["lot_id"], dec(line["quantity"])) for line in document["lines"]]
    assert slices == [
        (lot_ids["EARLY"], Decimal("5")),
        (lot_ids["MID"], Decimal("2")),
    ]
    assert lot_qty_at(admin_client, lot_ids["EARLY"], location["id"]) == Decimal("0")
    assert lot_qty_at(admin_client, lot_ids["MID"], location["id"]) == Decimal("3")
    assert lot_qty_at(admin_client, lot_ids["LATE"], location["id"]) == Decimal("5")
    row = generic_balance(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None and dec(row["on_hand"]) == Decimal("8")


def test_P2I_29_fifo_consumes_earliest_receipt(admin_client: TestClient) -> None:
    product = lot_product(admin_client, sku="FIFO-29", policy="FIFO")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    # Received dates deliberately out of insertion order.
    specs = [
        ("B", "2026-02-01", 5),
        ("A", "2026-01-01", 5),
        ("C", "2026-03-01", 5),
    ]
    lot_ids: dict[str, str] = {}
    for lot_number, received, qty in specs:
        document = post_in_tracked(
            admin_client,
            warehouse_id=warehouse["id"],
            product_id=product["id"],
            location_id=location["id"],
            quantity=qty,
            lot_number=lot_number,
            received_date=received,
        )
        lot_ids[lot_number] = document["lines"][0]["lot_id"]

    response = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[{"product_id": product["id"], "location_id": location["id"], "quantity": 6}],
    )
    document = response.json()
    slices = [(line["lot_id"], dec(line["quantity"])) for line in document["lines"]]
    assert slices == [
        (lot_ids["A"], Decimal("5")),
        (lot_ids["B"], Decimal("1")),
    ]
    assert lot_qty_at(admin_client, lot_ids["C"], location["id"]) == Decimal("5")


def test_P2I_29_fefo_ordering_property(admin_client: TestClient) -> None:
    """Randomised FEFO receipts always consume in expiry/received order."""

    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"], code="PROP-F")
    # Relative expiries keep every lot sellable (P2I-32); fixed dates would
    # expire the earliest lots and make this property test fail over time.
    today = date.today()
    expiry_pool: list[date | None] = [
        today + timedelta(days=30),
        today + timedelta(days=90),
        today + timedelta(days=180),
        None,
    ]
    for trial in range(4):
        rng = random.Random(2900 + trial)
        product = lot_product(admin_client, sku=f"FEFO-PROP-{trial}", policy="FEFO")
        specs: list[dict[str, Any]] = []
        for n in range(5):
            received = date(2026, 1, 1) + timedelta(days=rng.randrange(0, 20))
            specs.append(
                {
                    "lot_number": f"P{trial}-{n}",
                    "expiry": rng.choice(expiry_pool),
                    "received": received,
                    "qty": rng.randrange(2, 6),
                    "order": n,
                }
            )
        lot_ids: dict[str, str] = {}
        for spec in specs:
            fields: dict[str, Any] = {
                "lot_number": spec["lot_number"],
                "received_date": spec["received"].isoformat(),
            }
            if spec["expiry"] is not None:
                fields["expiry_date"] = spec["expiry"].isoformat()
            document = post_in_tracked(
                admin_client,
                warehouse_id=warehouse["id"],
                product_id=product["id"],
                location_id=location["id"],
                quantity=spec["qty"],
                **fields,
            )
            lot_ids[spec["lot_number"]] = document["lines"][0]["lot_id"]

        total = sum(spec["qty"] for spec in specs)
        issue = total // 2
        ordered = sorted(
            specs,
            key=lambda s: (
                s["expiry"] is None,
                s["expiry"] or date.max,
                s["received"],
                s["order"],
            ),
        )
        expected: list[tuple[str, Decimal]] = []
        remaining = issue
        expected_left: dict[str, Decimal] = {}
        for spec in ordered:
            take = min(spec["qty"], remaining)
            if take > 0:
                expected.append((lot_ids[spec["lot_number"]], Decimal(str(take))))
            remaining -= take
            expected_left[spec["lot_number"]] = Decimal(str(spec["qty"] - take))

        response = post_out(
            admin_client,
            warehouse_id=warehouse["id"],
            lines=[{"product_id": product["id"], "location_id": location["id"], "quantity": issue}],
        )
        slices = [(line["lot_id"], dec(line["quantity"])) for line in response.json()["lines"]]
        assert slices == expected, f"trial {trial}"
        for lot_number, left in expected_left.items():
            assert lot_qty_at(admin_client, lot_ids[lot_number], location["id"]) == left


def test_P2I_29_fifo_ordering_property(admin_client: TestClient) -> None:
    """Randomised FIFO receipts always consume in received-date order."""

    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"], code="PROP-I")
    for trial in range(4):
        rng = random.Random(3900 + trial)
        product = lot_product(admin_client, sku=f"FIFO-PROP-{trial}", policy="FIFO")
        specs: list[dict[str, Any]] = []
        received_pool = [date(2026, 1, 1) + timedelta(days=d) for d in (0, 3, 7, 15)]
        for n in range(5):
            specs.append(
                {
                    "lot_number": f"Q{trial}-{n}",
                    "received": rng.choice(received_pool),
                    "qty": rng.randrange(2, 6),
                    "order": n,
                }
            )
        lot_ids: dict[str, str] = {}
        for spec in specs:
            document = post_in_tracked(
                admin_client,
                warehouse_id=warehouse["id"],
                product_id=product["id"],
                location_id=location["id"],
                quantity=spec["qty"],
                lot_number=spec["lot_number"],
                received_date=spec["received"].isoformat(),
            )
            lot_ids[spec["lot_number"]] = document["lines"][0]["lot_id"]

        total = sum(spec["qty"] for spec in specs)
        issue = total // 2
        ordered = sorted(specs, key=lambda s: (s["received"], s["order"]))
        expected: list[tuple[str, Decimal]] = []
        remaining = issue
        for spec in ordered:
            take = min(spec["qty"], remaining)
            if take > 0:
                expected.append((lot_ids[spec["lot_number"]], Decimal(str(take))))
            remaining -= take

        response = post_out(
            admin_client,
            warehouse_id=warehouse["id"],
            lines=[{"product_id": product["id"], "location_id": location["id"], "quantity": issue}],
        )
        slices = [(line["lot_id"], dec(line["quantity"])) for line in response.json()["lines"]]
        assert slices == expected, f"trial {trial}"


# ---------------------------------------------------------------------------
# P2I-30: serials
# ---------------------------------------------------------------------------


def test_P2I_30_serial_cannot_be_reused(admin_client: TestClient) -> None:
    product = serial_product(admin_client, sku="SER-30")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=1,
        serial_number="SN-30-1",
    )
    again = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1.00",
                    "serial_number": "SN-30-1",
                }
            ],
        ),
        expect=422,
    )
    assert again.json()["error"]["details"]["reason"] == "serial_reused"

    duplicate_master = admin_client.post(
        "/api/v1/lots",
        json={"product_id": product["id"], "serial_number": "SN-30-1"},
        headers=idempotency_headers(),
    )
    assert duplicate_master.status_code == 409, duplicate_master.text
    assert duplicate_master.json()["error"]["details"]["reason"] == "serial_exists"

    # Even after the unit is issued, its serial cannot come back as new stock.
    issued = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "location_id": location["id"],
                "quantity": 1,
                "serial_number": "SN-30-1",
            }
        ],
    )
    assert issued.status_code == 201, issued.text
    reuse = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1.00",
                    "serial_number": "SN-30-1",
                }
            ],
        ),
        expect=422,
    )
    assert reuse.json()["error"]["details"]["reason"] == "serial_reused"


# ---------------------------------------------------------------------------
# P2I-31: tracked receipt / issue / move / adjust requirements
# ---------------------------------------------------------------------------


def test_P2I_31_tracked_receipt_requires_lot(admin_client: TestClient) -> None:
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    lot_tracked = lot_product(admin_client, sku="REQ-31-L")
    missing_lot = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                {
                    "product_id": lot_tracked["id"],
                    "location_id": location["id"],
                    "quantity": 2,
                    "unit_cost": "1.00",
                }
            ],
        ),
        expect=422,
    )
    assert missing_lot.json()["error"]["details"]["reason"] == "lot_data_required"

    expiry_tracked = expiry_product(admin_client, sku="REQ-31-E")
    missing_expiry = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                {
                    "product_id": expiry_tracked["id"],
                    "location_id": location["id"],
                    "quantity": 2,
                    "unit_cost": "1.00",
                    "lot_number": "L-NOEXP",
                }
            ],
        ),
        expect=422,
    )
    assert missing_expiry.json()["error"]["details"]["reason"] == "expiry_required"

    serial_tracked = serial_product(admin_client, sku="REQ-31-S")
    missing_serial = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                {
                    "product_id": serial_tracked["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1.00",
                }
            ],
        ),
        expect=422,
    )
    assert missing_serial.json()["error"]["details"]["reason"] == "serial_data_required"

    # A serial line for more than one unit is rejected too.
    bulk_serial = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                {
                    "product_id": serial_tracked["id"],
                    "location_id": location["id"],
                    "quantity": 2,
                    "unit_cost": "1.00",
                    "serial_number": "SN-BULK",
                }
            ],
        ),
        expect=422,
    )
    assert bulk_serial.json()["error"]["details"]["reason"] == "serial_quantity_must_be_one"


def test_P2I_31_serial_issue_consumes_specific_serial(admin_client: TestClient) -> None:
    product = serial_product(admin_client, sku="SER-31")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    received = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "3.00",
                    "serial_number": "SN-A",
                },
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "3.00",
                    "serial_number": "SN-B",
                },
            ],
        ),
    )
    assert received.status_code == 201, received.text

    unpinned = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[{"product_id": product["id"], "location_id": location["id"], "quantity": 1}],
        expect=422,
    )
    assert unpinned.json()["error"]["details"]["reason"] == "serial_data_required"

    issued = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "location_id": location["id"],
                "quantity": 1,
                "serial_number": "SN-B",
            }
        ],
    )
    assert issued.status_code == 201, issued.text

    serial_b = find_lot(admin_client, product_id=product["id"], serial="SN-B")
    serial_a = find_lot(admin_client, product_id=product["id"], serial="SN-A")
    assert lot_qty_at(admin_client, serial_b["id"], location["id"]) == Decimal("0")
    assert lot_qty_at(admin_client, serial_a["id"], location["id"]) == Decimal("1")
    row = generic_balance(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None and dec(row["on_hand"]) == Decimal("1")

    missing = admin_client.get("/api/v1/serials/SN-NOPE")
    assert missing.status_code == 404, missing.text


def test_P2I_31_move_transfers_lot_balances(admin_client: TestClient) -> None:
    product = expiry_product(admin_client, sku="MOV-31")
    warehouse = make_warehouse(admin_client)
    loc_a = make_location(admin_client, warehouse["id"], code="A-31")
    loc_b = make_location(admin_client, warehouse["id"], code="B-31")

    early = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_a["id"],
        quantity=5,
        lot_number="EARLY",
        expiry_date="2027-01-01",
    )
    late = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_a["id"],
        quantity=5,
        lot_number="LATE",
        expiry_date="2027-06-01",
    )
    early_id = early["lines"][0]["lot_id"]
    late_id = late["lines"][0]["lot_id"]

    moved = post_move(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "source_location_id": loc_a["id"],
                "destination_location_id": loc_b["id"],
                "quantity": 7,
            }
        ],
    )
    assert moved.status_code == 201, moved.text
    slices = [(line["lot_id"], dec(line["quantity"])) for line in moved.json()["lines"]]
    assert slices == [(early_id, Decimal("5")), (late_id, Decimal("2"))]
    assert lot_qty_at(admin_client, early_id, loc_a["id"]) == Decimal("0")
    assert lot_qty_at(admin_client, early_id, loc_b["id"]) == Decimal("5")
    assert lot_qty_at(admin_client, late_id, loc_a["id"]) == Decimal("3")
    assert lot_qty_at(admin_client, late_id, loc_b["id"]) == Decimal("2")
    row_a = generic_balance(admin_client, product_id=product["id"], location_id=loc_a["id"])
    row_b = generic_balance(admin_client, product_id=product["id"], location_id=loc_b["id"])
    assert row_a is not None and dec(row_a["on_hand"]) == Decimal("3")
    assert row_b is not None and dec(row_b["on_hand"]) == Decimal("7")


def test_P2I_31_adjust_preserves_lot_identity(admin_client: TestClient) -> None:
    product = lot_product(admin_client, sku="ADJ-31")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    first = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=10,
        lot_number="ADJ-1",
    )
    second = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=5,
        lot_number="ADJ-2",
    )
    lot_one = first["lines"][0]["lot_id"]
    lot_two = second["lines"][0]["lot_id"]

    unpinned = post_adjust(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "location_id": location["id"],
                "counted_quantity": 12,
            }
        ],
        expect=422,
    )
    assert unpinned.json()["error"]["details"]["reason"] == "lot_required"

    adjusted = post_adjust(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "location_id": location["id"],
                "counted_quantity": 8,
                "lot_id": lot_one,
            }
        ],
    )
    assert adjusted.status_code == 201, adjusted.text
    assert adjusted.json()["lines"][0]["lot_id"] == lot_one
    assert lot_qty_at(admin_client, lot_one, location["id"]) == Decimal("8")
    assert lot_qty_at(admin_client, lot_two, location["id"]) == Decimal("5")
    row = generic_balance(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None and dec(row["on_hand"]) == Decimal("13")


def test_P2I_31_reversal_restores_lot_balances(admin_client: TestClient) -> None:
    product = lot_product(admin_client, sku="REV-31")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    received = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=6,
        lot_number="REV-1",
    )
    lot_id = received["lines"][0]["lot_id"]
    issued = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[{"product_id": product["id"], "location_id": location["id"], "quantity": 4}],
    )
    assert issued.status_code == 201, issued.text
    assert lot_qty_at(admin_client, lot_id, location["id"]) == Decimal("2")

    reversal = admin_client.post(
        f"/api/v1/stock/documents/{issued.json()['id']}/reverse",
        json={},
        headers=idempotency_headers(),
    )
    assert reversal.status_code == 201, reversal.text
    assert lot_qty_at(admin_client, lot_id, location["id"]) == Decimal("6")
    row = generic_balance(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None and dec(row["on_hand"]) == Decimal("6")


# ---------------------------------------------------------------------------
# P2I-32: expired / QC-held lots are not sellable
# ---------------------------------------------------------------------------


def test_P2I_32_expired_lot_is_not_sellable(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    product = expiry_product(admin_client, sku="EXP-32")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    old = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=5,
        lot_number="OLD",
        expiry_date=PAST,
    )
    new = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=5,
        lot_number="NEW",
        expiry_date=FUTURE,
    )
    old_id = old["lines"][0]["lot_id"]
    new_id = new["lines"][0]["lot_id"]

    # The sellable lot is consumed even though the expired lot expires first.
    issued = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[{"product_id": product["id"], "location_id": location["id"], "quantity": 5}],
    )
    assert issued.status_code == 201, issued.text
    assert issued.json()["lines"][0]["lot_id"] == new_id

    # Only the expired lot remains: automatic and pinned issues are blocked.
    blocked_auto = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[{"product_id": product["id"], "location_id": location["id"], "quantity": 1}],
        expect=422,
    )
    assert blocked_auto.json()["error"]["details"]["reason"] == "lot_blocked"

    blocked_pin = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "location_id": location["id"],
                "quantity": 1,
                "lot_id": old_id,
            }
        ],
        expect=422,
    )
    assert blocked_pin.json()["error"]["details"]["reason"] == "lot_blocked"

    # A supervisor may override, but only with a reason, and it is audited.
    create_user(stock_session, login="lot-supervisor", password=PASSWORD, role_codes=["SUPERVISOR"])
    create_user(stock_session, login="lot-ops", password=PASSWORD, role_codes=["OPERATIONS"])

    admin_client.post("/api/v1/auth/sign-out")
    sign_in(admin_client, platform_engine, "lot-supervisor", PASSWORD)
    no_reason = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "location_id": location["id"],
                "quantity": 1,
                "lot_id": old_id,
            }
        ],
        lot_override=True,
        expect=422,
    )
    assert no_reason.json()["error"]["details"]["reason"] == "override_reason_required"

    overridden = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "location_id": location["id"],
                "quantity": 2,
                "lot_id": old_id,
            }
        ],
        lot_override=True,
        lot_override_reason="QA approved short-dated sale",
    )
    assert overridden.status_code == 201, overridden.text

    # OPERATIONS holds stock:post but not the override scope.
    admin_client.post("/api/v1/auth/sign-out")
    sign_in(admin_client, platform_engine, "lot-ops", PASSWORD)
    forbidden = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "location_id": location["id"],
                "quantity": 1,
                "lot_id": old_id,
            }
        ],
        lot_override=True,
        lot_override_reason="please",
        expect=403,
    )
    assert forbidden.json()["error"]["details"]["required_scope"] == "inventory:lot:override"

    audits = (
        stock_session.execute(
            select(AuditEvent).where(AuditEvent.action == "stock.lot_override_used")
        )
        .scalars()
        .all()
    )
    assert len(audits) == 1
    assert audits[0].actor == "lot-supervisor"
    assert audits[0].entity_id == old_id
    assert lot_qty_at(admin_client, old_id, location["id"]) == Decimal("3")


def test_P2I_32_qc_held_lot_is_not_sellable(admin_client: TestClient) -> None:
    product = lot_product(admin_client, sku="QC-32")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    received = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=5,
        lot_number="QC-1",
    )
    lot_id = received["lines"][0]["lot_id"]

    held = admin_client.patch(
        f"/api/v1/lots/{lot_id}",
        json={"status": "QC_HOLD"},
        headers=idempotency_headers(),
    )
    assert held.status_code == 200, held.text
    assert held.json()["status"] == "QC_HOLD"
    assert held.json()["version"] == 2

    blocked = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[{"product_id": product["id"], "location_id": location["id"], "quantity": 1}],
        expect=422,
    )
    assert blocked.json()["error"]["details"]["reason"] == "lot_blocked"
    row = generic_balance(admin_client, product_id=product["id"], location_id=location["id"])
    assert row is not None and dec(row["on_hand"]) == Decimal("5")

    released = admin_client.patch(
        f"/api/v1/lots/{lot_id}",
        json={"status": "SELLABLE"},
        headers={**idempotency_headers(), "If-Match": '"2"'},
    )
    assert released.status_code == 200, released.text
    issued = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[{"product_id": product["id"], "location_id": location["id"], "quantity": 1}],
    )
    assert issued.status_code == 201, issued.text


# ---------------------------------------------------------------------------
# P2I-33: traceability
# ---------------------------------------------------------------------------


def test_P2I_33_recall_traces_forward_and_back(admin_client: TestClient) -> None:
    product = lot_product(admin_client, sku="TRC-33")
    warehouse = make_warehouse(admin_client)
    loc_a = make_location(admin_client, warehouse["id"], code="A-33")
    loc_b = make_location(admin_client, warehouse["id"], code="B-33")

    received = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                {
                    "product_id": product["id"],
                    "location_id": loc_a["id"],
                    "quantity": 10,
                    "unit_cost": "2.00",
                    "lot_number": "TRACE-1",
                }
            ],
            source_type="PURCHASE_ORDER",
            source_id="PO-9001",
        ),
    )
    assert received.status_code == 201, received.text
    receipt_number = received.json()["document_number"]
    lot_id = received.json()["lines"][0]["lot_id"]

    moved = post_move(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "source_location_id": loc_a["id"],
                "destination_location_id": loc_b["id"],
                "quantity": 4,
            }
        ],
        source_type="TRANSFER",
        source_id="TR-1",
    )
    assert moved.status_code == 201, moved.text

    issued = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product["id"],
                "location_id": loc_b["id"],
                "quantity": 3,
            }
        ],
        source_type="SALES_ORDER",
        source_id="SO-77",
    )
    assert issued.status_code == 201, issued.text

    trace_response = admin_client.get(f"/api/v1/lots/{lot_id}/trace")
    assert trace_response.status_code == 200, trace_response.text
    trace = trace_response.json()
    assert trace["lot"]["id"] == lot_id
    assert trace["lot"]["lot_number"] == "TRACE-1"

    # Backward: the receipt document is the origin of the trace.
    documents = {doc["document_number"]: doc for doc in trace["documents"]}
    assert receipt_number in documents
    assert documents[receipt_number]["document_type"] == "IN"
    assert documents[receipt_number]["source_type"] == "PURCHASE_ORDER"
    assert documents[receipt_number]["source_id"] == "PO-9001"

    # Forward: every movement in order, ending at the sales order source.
    movements = trace["movements"]
    assert [m["movement_type"] for m in movements] == ["IN", "MOVE", "MOVE", "OUT"]
    assert [dec(m["quantity_delta"]) for m in movements] == [
        Decimal("10"),
        Decimal("-4"),
        Decimal("4"),
        Decimal("-3"),
    ]
    assert movements[-1]["source_type"] == "SALES_ORDER"
    assert movements[-1]["source_id"] == "SO-77"
    assert movements[-1]["document_number"] == issued.json()["document_number"]

    # Serials trace the same way through their lot row.
    serial = serial_product(admin_client, sku="TRC-33-S")
    post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=serial["id"],
        location_id=loc_a["id"],
        quantity=1,
        serial_number="SN-TRACE",
    )
    serial_lot = find_lot(admin_client, product_id=serial["id"], serial="SN-TRACE")
    post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": serial["id"],
                "location_id": loc_a["id"],
                "quantity": 1,
                "serial_number": "SN-TRACE",
            }
        ],
        source_type="SALES_ORDER",
        source_id="SO-78",
    )
    serial_trace = admin_client.get(f"/api/v1/lots/{serial_lot['id']}/trace")
    assert serial_trace.status_code == 200, serial_trace.text
    serial_movements = serial_trace.json()["movements"]
    assert [m["movement_type"] for m in serial_movements] == ["IN", "OUT"]
    assert serial_movements[-1]["source_id"] == "SO-78"


# ---------------------------------------------------------------------------
# P2I-34: reconciliation
# ---------------------------------------------------------------------------


def test_P2I_34_lot_balance_reconciles_to_inventory_balance(
    admin_client: TestClient, stock_session: Session
) -> None:
    product = lot_product(admin_client, sku="REC-34")
    warehouse = make_warehouse(admin_client)
    loc_a = make_location(admin_client, warehouse["id"], code="A-34")
    loc_b = make_location(admin_client, warehouse["id"], code="B-34")

    received = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_a["id"],
        quantity=10,
        lot_number="REC-1",
    )
    lot_id = received["lines"][0]["lot_id"]
    post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=loc_b["id"],
        quantity=4,
        lot_number="REC-1",
    )
    issued = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[{"product_id": product["id"], "location_id": loc_a["id"], "quantity": 3}],
    )
    assert issued.status_code == 201, issued.text

    clean = admin_client.get("/api/v1/lots/reconciliation")
    assert clean.status_code == 200, clean.text
    body = clean.json()
    assert body["mismatches"] == 0, body
    assert body["checked"] >= 2

    # Deliberate mismatch: corrupt one lot balance behind the service's back.
    stock_session.rollback()
    balance_row = stock_session.execute(
        select(InventoryLotBalance).where(
            InventoryLotBalance.lot_id == uuid.UUID(lot_id),
            InventoryLotBalance.location_id == uuid.UUID(loc_a["id"]),
        )
    ).scalar_one()
    balance_row.qty = balance_row.qty + Decimal("3")
    stock_session.commit()

    dirty = admin_client.get("/api/v1/lots/reconciliation")
    assert dirty.status_code == 200, dirty.text
    report = dirty.json()
    assert report["mismatches"] == 1, report
    row = report["rows"][0]
    assert row["product_id"] == product["id"]
    assert row["sku"] == "REC-34"
    assert row["location_id"] == loc_a["id"]
    assert dec(row["inventory_on_hand"]) == Decimal("7")
    assert dec(row["lot_on_hand"]) == Decimal("10")
    assert dec(row["difference"]) == Decimal("3")

    balance_row.qty = balance_row.qty - Decimal("3")
    stock_session.commit()
    restored = admin_client.get("/api/v1/lots/reconciliation")
    assert restored.json()["mismatches"] == 0


# ---------------------------------------------------------------------------
# API surface: permissions and untracked-product behaviour
# ---------------------------------------------------------------------------


def test_lot_api_permissions(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    product = lot_product(admin_client, sku="PERM-08")
    create_user(stock_session, login="lot-viewer", password=PASSWORD, role_codes=["VIEWER"])

    admin_client.post("/api/v1/auth/sign-out")
    anonymous = admin_client.get("/api/v1/lots")
    assert anonymous.status_code == 401, anonymous.text

    sign_in(admin_client, platform_engine, "lot-viewer", PASSWORD)
    listing = admin_client.get("/api/v1/lots")
    assert listing.status_code == 200, listing.text
    forbidden = admin_client.post(
        "/api/v1/lots",
        json={"product_id": product["id"], "lot_number": "NOPE-1"},
        headers=idempotency_headers(),
    )
    assert forbidden.status_code == 403, forbidden.text
    assert forbidden.json()["error"]["details"]["required_scope"] == "inventory:lot:create"


def test_untracked_product_behaves_as_before(admin_client: TestClient) -> None:
    product = make_product(admin_client, sku="PLAIN-08")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    document = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=4,
    )
    assert document["lines"][0]["lot_id"] is None
    issued = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[{"product_id": product["id"], "location_id": location["id"], "quantity": 1}],
    )
    assert issued.status_code == 201, issued.text
    assert issued.json()["lines"][0]["lot_id"] is None

    # Lot data for an untracked product is rejected rather than stored.
    rejected = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                {
                    "product_id": product["id"],
                    "location_id": location["id"],
                    "quantity": 1,
                    "unit_cost": "1.00",
                    "lot_number": "UNTRACKED-LOT",
                }
            ],
        ),
        expect=422,
    )
    assert rejected.json()["error"]["details"]["reason"] == "tracking_mismatch"

    # Untracked stock never appears in the lot reconciliation.
    report = admin_client.get("/api/v1/lots/reconciliation")
    assert report.status_code == 200, report.text
    assert all(row["product_id"] != product["id"] for row in report.json()["rows"])


# ---------------------------------------------------------------------------
# Validation branches: master-data creation and movement line shapes
# ---------------------------------------------------------------------------


def create_lot_raw(client: TestClient, payload: dict[str, Any]) -> Any:
    return client.post("/api/v1/lots", json=payload, headers=idempotency_headers())


def test_P2I_27_lot_creation_validation(admin_client: TestClient) -> None:
    plain = make_product(admin_client, sku="VAL-PLAIN")
    lot_tracked = lot_product(admin_client, sku="VAL-LOT")
    expiry_tracked = expiry_product(admin_client, sku="VAL-EXP")
    serial_tracked = serial_product(admin_client, sku="VAL-SER")
    supplier = create_supplier(admin_client, code="SUP-VAL")

    untracked = create_lot_raw(admin_client, {"product_id": plain["id"], "lot_number": "X-1"})
    assert untracked.status_code == 422, untracked.text
    assert untracked.json()["error"]["details"]["reason"] == "product_not_tracked"

    serial_on_lot = create_lot_raw(
        admin_client,
        {"product_id": lot_tracked["id"], "lot_number": "X-2", "serial_number": "SN-X"},
    )
    assert serial_on_lot.status_code == 422, serial_on_lot.text
    assert serial_on_lot.json()["error"]["details"]["field"] == "serial_number"

    missing_number = create_lot_raw(admin_client, {"product_id": lot_tracked["id"]})
    assert missing_number.status_code == 422, missing_number.text
    assert missing_number.json()["error"]["details"]["field"] == "lot_number"

    missing_expiry = create_lot_raw(
        admin_client, {"product_id": expiry_tracked["id"], "lot_number": "X-3"}
    )
    assert missing_expiry.status_code == 422, missing_expiry.text
    assert missing_expiry.json()["error"]["details"]["reason"] == "expiry_required"

    lot_on_serial = create_lot_raw(
        admin_client,
        {"product_id": serial_tracked["id"], "lot_number": "X-4", "serial_number": "SN-4"},
    )
    assert lot_on_serial.status_code == 422, lot_on_serial.text
    assert lot_on_serial.json()["error"]["details"]["field"] == "lot_number"

    missing_serial = create_lot_raw(admin_client, {"product_id": serial_tracked["id"]})
    assert missing_serial.status_code == 422, missing_serial.text
    assert missing_serial.json()["error"]["details"]["field"] == "serial_number"

    unknown_supplier = create_lot_raw(
        admin_client,
        {
            "product_id": lot_tracked["id"],
            "lot_number": "X-5",
            "supplier_id": str(uuid.uuid4()),
        },
    )
    assert unknown_supplier.status_code == 404, unknown_supplier.text

    unknown_product = create_lot_raw(
        admin_client, {"product_id": str(uuid.uuid4()), "lot_number": "X-6"}
    )
    assert unknown_product.status_code == 404, unknown_product.text

    created = create_lot_raw(
        admin_client,
        {
            "product_id": lot_tracked["id"],
            "lot_number": "X-7",
            "supplier_id": supplier["id"],
            "received_date": "2026-12-01",
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["supplier_id"] == supplier["id"]
    assert created.json()["received_date"] == "2026-12-01"

    # An inactive product cannot receive lots.
    current = admin_client.get(f"/api/v1/products/{lot_tracked['id']}")
    assert current.status_code == 200, current.text
    deactivated = admin_client.patch(
        f"/api/v1/products/{lot_tracked['id']}",
        json={"is_active": False},
        headers={**idempotency_headers(), "If-Match": current.headers["etag"]},
    )
    assert deactivated.status_code == 200, deactivated.text
    inactive = create_lot_raw(admin_client, {"product_id": lot_tracked["id"], "lot_number": "X-8"})
    assert inactive.status_code == 422, inactive.text
    assert inactive.json()["error"]["details"]["reason"] == "inactive_product"


def test_P2I_31_movement_lot_shape_rejections(admin_client: TestClient) -> None:
    product_a = lot_product(admin_client, sku="SHAPE-A")
    product_b = lot_product(admin_client, sku="SHAPE-B")
    serial = serial_product(admin_client, sku="SHAPE-S")
    warehouse = make_warehouse(admin_client)
    loc_a = make_location(admin_client, warehouse["id"], code="A-SHAPE")
    loc_b = make_location(admin_client, warehouse["id"], code="B-SHAPE")

    def in_line(pid: str, lid: str, **kw: Any) -> dict[str, Any]:
        line: dict[str, Any] = {
            "product_id": pid,
            "location_id": lid,
            "quantity": 1,
            "unit_cost": "1.00",
        }
        line.update(kw)
        return line

    # Serial data on a lot-tracked product.
    wrong_tracking = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product_a["id"],
                "location_id": loc_a["id"],
                "quantity": 1,
                "serial_number": "SN-WRONG",
            }
        ],
        expect=422,
    )
    assert wrong_tracking.json()["error"]["details"]["reason"] == "tracking_mismatch"

    # Unknown pinned lot.
    unknown_lot = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [in_line(product_a["id"], loc_a["id"], lot_id=str(uuid.uuid4()))],
        ),
        expect=422,
    )
    assert unknown_lot.json()["error"]["details"]["reason"] == "lot_not_found"

    # Lots for the pinned-lot checks below.
    first = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product_a["id"],
        location_id=loc_a["id"],
        quantity=2,
        lot_number="SHAPE-1",
    )
    lot_one_id = first["lines"][0]["lot_id"]
    second = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product_a["id"],
        location_id=loc_a["id"],
        quantity=5,
        lot_number="SHAPE-2",
    )
    assert second["lines"][0]["lot_id"] != lot_one_id

    other_product_pin = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [in_line(product_b["id"], loc_a["id"], lot_id=lot_one_id)],
        ),
        expect=422,
    )
    assert other_product_pin.json()["error"]["details"]["reason"] == "lot_product_mismatch"

    mismatched_number = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [in_line(product_a["id"], loc_a["id"], lot_id=lot_one_id, lot_number="OTHER")],
        ),
        expect=422,
    )
    assert mismatched_number.json()["error"]["details"]["reason"] == "lot_number_mismatch"

    # Pinned-lot issue cannot exceed that lot even when the location can cover it.
    pinned_short = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product_a["id"],
                "location_id": loc_a["id"],
                "quantity": 4,
                "lot_id": lot_one_id,
            }
        ],
        expect=422,
    )
    assert pinned_short.json()["error"]["details"]["reason"] == "insufficient_lot_stock"

    # Expiry must agree with the lot master on reuse, and fills in when unset.
    fefo = lot_product(admin_client, sku="SHAPE-F", policy="FEFO")
    post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=fefo["id"],
        location_id=loc_a["id"],
        quantity=3,
        lot_number="SHAPE-F1",
        expiry_date="2027-01-01",
    )
    expiry_clash = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                in_line(
                    fefo["id"],
                    loc_a["id"],
                    quantity=1,
                    lot_number="SHAPE-F1",
                    expiry_date="2027-02-01",
                )
            ],
        ),
        expect=422,
    )
    assert expiry_clash.json()["error"]["details"]["reason"] == "expiry_mismatch"

    filled = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=fefo["id"],
        location_id=loc_a["id"],
        quantity=2,
        lot_number="SHAPE-F2",
    )
    filled_id = filled["lines"][0]["lot_id"]
    post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=fefo["id"],
        location_id=loc_a["id"],
        quantity=1,
        lot_number="SHAPE-F2",
        expiry_date="2027-05-05",
    )
    assert lot_detail(admin_client, filled_id)["expiry_date"] == "2027-05-05"

    # Serial pins: reuse by lot id, unknown serial, bulk quantity, unpinned move.
    post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=serial["id"],
        location_id=loc_a["id"],
        quantity=1,
        serial_number="SN-SHAPE",
    )
    serial_lot = find_lot(admin_client, product_id=serial["id"], serial="SN-SHAPE")
    reuse_by_pin = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [in_line(serial["id"], loc_a["id"], lot_id=serial_lot["id"])],
        ),
        expect=422,
    )
    assert reuse_by_pin.json()["error"]["details"]["reason"] == "serial_reused"

    unknown_serial = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": serial["id"],
                "location_id": loc_a["id"],
                "quantity": 1,
                "serial_number": "SN-GHOST",
            }
        ],
        expect=422,
    )
    assert unknown_serial.json()["error"]["details"]["reason"] == "lot_not_found"

    bulk_out = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": serial["id"],
                "location_id": loc_a["id"],
                "quantity": 2,
                "serial_number": "SN-SHAPE",
            }
        ],
        expect=422,
    )
    assert bulk_out.json()["error"]["details"]["reason"] == "serial_quantity_must_be_one"

    unpinned_move = post_move(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": serial["id"],
                "source_location_id": loc_a["id"],
                "destination_location_id": loc_b["id"],
                "quantity": 1,
            }
        ],
        expect=422,
    )
    assert unpinned_move.json()["error"]["details"]["reason"] == "serial_data_required"

    # Moving a blocked (expired) lot is allowed: only issue is blocked (P2I-32).
    expiring = expiry_product(admin_client, sku="SHAPE-EXP")
    expired = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=expiring["id"],
        location_id=loc_a["id"],
        quantity=3,
        lot_number="SHAPE-OLD",
        expiry_date=PAST,
    )
    expired_id = expired["lines"][0]["lot_id"]
    moved = post_move(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": expiring["id"],
                "source_location_id": loc_a["id"],
                "destination_location_id": loc_b["id"],
                "quantity": 3,
            }
        ],
    )
    assert moved.status_code == 201, moved.text
    assert lot_qty_at(admin_client, expired_id, loc_b["id"]) == Decimal("3")


def test_P2I_30_serial_lookup_disambiguation(admin_client: TestClient) -> None:
    product_a = serial_product(admin_client, sku="SER-DUP-A")
    product_b = serial_product(admin_client, sku="SER-DUP-B")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])

    for product in (product_a, product_b):
        post_in_tracked(
            admin_client,
            warehouse_id=warehouse["id"],
            product_id=product["id"],
            location_id=location["id"],
            quantity=1,
            serial_number="SN-DUP",
        )

    ambiguous = admin_client.get("/api/v1/serials/SN-DUP")
    assert ambiguous.status_code == 409, ambiguous.text
    assert ambiguous.json()["error"]["details"]["reason"] == "ambiguous_serial"

    resolved_a = admin_client.get("/api/v1/serials/SN-DUP", params={"product_id": product_a["id"]})
    assert resolved_a.status_code == 200, resolved_a.text
    assert resolved_a.json()["product_id"] == product_a["id"]

    # A blocked serial unit cannot be issued (P2I-32 applies to serials too).
    held = admin_client.patch(
        f"/api/v1/lots/{resolved_a.json()['id']}",
        json={"status": "BLOCKED"},
        headers=idempotency_headers(),
    )
    assert held.status_code == 200, held.text
    blocked = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": product_a["id"],
                "location_id": location["id"],
                "quantity": 1,
                "serial_number": "SN-DUP",
            }
        ],
        expect=422,
    )
    assert blocked.json()["error"]["details"]["reason"] == "lot_blocked"


def test_P2I_32_status_update_noop_and_not_found(admin_client: TestClient) -> None:
    product = lot_product(admin_client, sku="STA-32")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"])
    received = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=product["id"],
        location_id=location["id"],
        quantity=2,
        lot_number="STA-1",
    )
    lot_id = received["lines"][0]["lot_id"]

    noop = admin_client.patch(
        f"/api/v1/lots/{lot_id}",
        json={"status": "SELLABLE"},
        headers=idempotency_headers(),
    )
    assert noop.status_code == 200, noop.text
    assert noop.json()["version"] == 1

    bad_status = admin_client.get("/api/v1/lots", params={"status": "BOGUS"})
    assert bad_status.status_code == 422, bad_status.text

    filtered = admin_client.get(
        "/api/v1/lots", params={"status": "SELLABLE", "product_id": product["id"]}
    )
    assert filtered.status_code == 200, filtered.text
    assert any(lot["id"] == lot_id for lot in filtered.json()["data"])

    missing = admin_client.get(f"/api/v1/lots/{uuid.uuid4()}")
    assert missing.status_code == 404, missing.text
    missing_trace = admin_client.get(f"/api/v1/lots/{uuid.uuid4()}/trace")
    assert missing_trace.status_code == 404, missing_trace.text


def test_P2I_31_more_lot_shape_rejections(admin_client: TestClient) -> None:
    serial = serial_product(admin_client, sku="SHAPE2-S")
    lot_tracked = lot_product(admin_client, sku="SHAPE2-L")
    warehouse = make_warehouse(admin_client)
    loc_a = make_location(admin_client, warehouse["id"], code="A-SH2")
    loc_b = make_location(admin_client, warehouse["id"], code="B-SH2")

    both_refs = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                {
                    "product_id": serial["id"],
                    "location_id": loc_a["id"],
                    "quantity": 1,
                    "unit_cost": "1.00",
                    "serial_number": "SN-BOTH",
                    "lot_number": "L-BOTH",
                }
            ],
        ),
        expect=422,
    )
    assert both_refs.json()["error"]["details"]["reason"] == "tracking_mismatch"

    bogus_supplier = post_movements(
        admin_client,
        movement_payload(
            admin_client,
            "IN",
            warehouse["id"],
            [
                {
                    "product_id": lot_tracked["id"],
                    "location_id": loc_a["id"],
                    "quantity": 1,
                    "unit_cost": "1.00",
                    "lot_number": "L-SUP",
                    "supplier_id": str(uuid.uuid4()),
                }
            ],
        ),
        expect=422,
    )
    assert bogus_supplier.json()["error"]["details"]["reason"] == "supplier_not_found"

    post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=serial["id"],
        location_id=loc_a["id"],
        quantity=1,
        serial_number="SN-HERE",
    )
    post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=serial["id"],
        location_id=loc_b["id"],
        quantity=1,
        serial_number="SN-THERE",
    )
    # SN-HERE is at A, but the issue is from B where generic stock exists.
    wrong_location = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": serial["id"],
                "location_id": loc_b["id"],
                "quantity": 1,
                "serial_number": "SN-HERE",
            }
        ],
        expect=422,
    )
    assert wrong_location.json()["error"]["details"]["reason"] == "insufficient_lot_stock"

    ghost_pin = post_out(
        admin_client,
        warehouse_id=warehouse["id"],
        lines=[
            {
                "product_id": lot_tracked["id"],
                "location_id": loc_a["id"],
                "quantity": 1,
                "lot_number": "GHOST",
            }
        ],
        expect=422,
    )
    # No stock at all for the lot product: the pin resolution reports it.
    assert ghost_pin.json()["error"]["details"]["reason"] in {
        "lot_not_found",
        "insufficient_available_stock",
    }


def test_P2I_34_reconciliation_filters(admin_client: TestClient, stock_session: Session) -> None:
    tracked = lot_product(admin_client, sku="RECF-34")
    plain = make_product(admin_client, sku="RECF-PLAIN")
    warehouse = make_warehouse(admin_client)
    location = make_location(admin_client, warehouse["id"], code="RF-34")
    other_location = make_location(admin_client, warehouse["id"], code="RF-34-B")

    received = post_in_tracked(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=tracked["id"],
        location_id=location["id"],
        quantity=3,
        lot_number="RECF-1",
    )
    lot_id = received["lines"][0]["lot_id"]

    untracked_only = admin_client.get(
        "/api/v1/lots/reconciliation", params={"product_id": plain["id"]}
    )
    assert untracked_only.status_code == 200, untracked_only.text
    assert untracked_only.json()["checked"] == 0
    assert untracked_only.json()["mismatches"] == 0

    scoped = admin_client.get("/api/v1/lots/reconciliation", params={"product_id": tracked["id"]})
    assert scoped.json()["checked"] == 1
    assert scoped.json()["mismatches"] == 0

    wrong_warehouse = admin_client.get(
        "/api/v1/lots/reconciliation", params={"warehouse_id": str(uuid.uuid4())}
    )
    assert wrong_warehouse.json()["checked"] == 0

    # A lot balance with no generic balance at all is also a mismatch.
    stock_session.rollback()
    stock_session.add(
        InventoryLotBalance(
            lot_id=uuid.UUID(lot_id),
            location_id=uuid.UUID(other_location["id"]),
            qty=Decimal("2"),
            created_by="test",
            updated_by="test",
        )
    )
    stock_session.commit()
    orphan = admin_client.get("/api/v1/lots/reconciliation")
    assert orphan.json()["mismatches"] == 1, orphan.text
    row = orphan.json()["rows"][0]
    assert row["location_id"] == other_location["id"]
    assert dec(row["inventory_on_hand"]) == Decimal("0")
    assert dec(row["lot_on_hand"]) == Decimal("2")
