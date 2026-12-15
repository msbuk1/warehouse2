"""Stock-count flow tests (feature 20): blind payloads, one-active,
cross-checks, thresholds, rejection/resubmit, ADD LINE, allocated flag,
attachments checker, lot/serial posting."""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.catalog.models import Product
from app.domains.identity.models import ApprovalThreshold
from app.domains.inventory.counts.models import StockCountLine
from app.domains.inventory.stock.models import InventoryBalance
from app.domains.platform.attachments.registry import RECORD_TYPES
from app.tests.counts.helpers import (
    APPROVER,
    COUNTER,
    adjust_documents,
    balance_on_hand,
    count_body,
    create_count,
    decide_count,
    find_line,
    find_lot,
    get_count,
    get_lines,
    lot_qty_at,
    make_product,
    make_user,
    make_warehouse_with_locations,
    post_count,
    post_movement,
    put_counted,
    sign_in_as,
    start_count,
    stock_in,
    submit_count,
    transition,
)
from app.tests.masterdata_helpers import idempotency_headers


def _users(session: Session) -> None:
    make_user(session, COUNTER)
    make_user(session, APPROVER, role="SUPERVISOR")
    # Fresh supervisor per decision (see test_stock_counts._users).
    make_user(session, "approver2", role="SUPERVISOR")


def _started(
    client: TestClient, warehouse_id: str, **scope: Any
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    created = count_body(create_count(client, warehouse_id, **scope))
    started = count_body(start_count(client, created))
    return started, get_lines(client, str(started["id"]))


def test_stock_count_blind_payload_hides_snapshot_from_counter(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-BLIND")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-BLIND", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started(admin_client, warehouse["id"])
    line = find_line(lines, product["id"], loc["id"])

    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(admin_client, str(started["id"]), str(line["id"]), 8)
    blind_lines = get_lines(admin_client, str(started["id"]))
    blind_line = find_line(blind_lines, product["id"], loc["id"])
    for field in (
        "snapshot_qty",
        "expected_at_submit",
        "variance_at_submit",
        "variance_value_at_submit",
        "expected_at_posting",
        "variance_at_posting",
    ):
        assert blind_line[field] is None, field
    assert get_count(admin_client, str(started["id"]))["variance_value_at_submit"] is None
    # The mutation response itself is blind too (checked via line payload above).

    sign_in_as(admin_client, platform_engine, APPROVER)
    approver_line = find_line(get_lines(admin_client, str(started["id"])), product["id"], loc["id"])
    assert Decimal(str(approver_line["snapshot_qty"])) == Decimal("10")

    sign_in_as(admin_client, platform_engine, COUNTER)
    submitted = submit_count(admin_client, started)
    assert Decimal(str(submitted["variance_value_at_submit"])) == Decimal("2.00")
    after_submit = find_line(get_lines(admin_client, str(started["id"])), product["id"], loc["id"])
    assert Decimal(str(after_submit["snapshot_qty"])) == Decimal("10")
    assert Decimal(str(after_submit["expected_at_submit"])) == Decimal("10")


def test_stock_count_one_active_session_per_warehouse_409_at_start(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-ONE")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-ONE", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 3)
    first = count_body(create_count(admin_client, warehouse["id"]))
    second = count_body(create_count(admin_client, warehouse["id"]))
    started = count_body(start_count(admin_client, first))
    assert started["status"] == "COUNTING"
    blocked = start_count(admin_client, second, expect=409)
    assert blocked.status_code == 409, blocked.text


def test_stock_count_cross_check_mismatch_blocks_submit_422(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-XCHECK")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-XCHECK", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started(admin_client, warehouse["id"])

    # Simulate a boundary miss: move the balance with no stock-log row.
    stock_session.expire_all()
    balance = stock_session.execute(
        select(InventoryBalance).where(
            InventoryBalance.product_id == uuid.UUID(product["id"]),
            InventoryBalance.location_id == uuid.UUID(loc["id"]),
        )
    ).scalar_one()
    balance.on_hand = Decimal("13")
    stock_session.commit()

    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(
        admin_client,
        str(started["id"]),
        str(find_line(lines, product["id"], loc["id"])["id"]),
        13,
    )
    blocked = transition(admin_client, started, "submit", expect=422)
    assert blocked.status_code == 422, blocked.text
    assert "stock moved across the snapshot boundary" in blocked.text
    assert get_count(admin_client, str(started["id"]))["status"] == "COUNTING"


def test_stock_count_target_below_zero_blocks_posting(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-NEG")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-NEG", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started(admin_client, warehouse["id"])
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(
        admin_client,
        str(started["id"]),
        str(find_line(lines, product["id"], loc["id"])["id"]),
        5,
    )
    # Eight units leave after the count: target = 2 + (5 - 10) = -3.
    sign_in_as(admin_client, platform_engine, COUNTER)
    post_movement(
        admin_client,
        "OUT",
        warehouse["id"],
        [{"product_id": product["id"], "location_id": loc["id"], "quantity": 8}],
    )
    sign_in_as(admin_client, platform_engine, COUNTER)
    submitted = submit_count(admin_client, started)
    sign_in_as(admin_client, platform_engine, APPROVER)
    approved = decide_count(admin_client, platform_engine, submitted, decision="APPROVED")
    sign_in_as(admin_client, platform_engine, COUNTER)
    blocked = post_count(admin_client, approved, expect=422)
    assert blocked.status_code == 422, blocked.text
    assert get_count(admin_client, str(started["id"]))["status"] == "APPROVED"


def test_stock_count_auto_approves_below_threshold(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    stock_session.expire_all()
    threshold = stock_session.execute(
        select(ApprovalThreshold).where(ApprovalThreshold.document_type == "STOCK_COUNT")
    ).scalar_one()
    threshold.threshold = Decimal("1000")
    stock_session.commit()

    product = make_product(admin_client, sku="CNT-AUTO")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-AUTO", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started(admin_client, warehouse["id"])
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(
        admin_client,
        str(started["id"]),
        str(find_line(lines, product["id"], loc["id"])["id"]),
        9,
    )
    submitted = submit_count(admin_client, started)
    assert submitted["status"] == "APPROVED"
    assert submitted["approval_id"] is None
    history = admin_client.get(f"/api/v1/stock-counts/{started['id']}/approvals")
    assert history.json()["data"] == []
    posted = count_body(post_count(admin_client, submitted))
    assert posted["status"] == "POSTED"
    sign_in_as(admin_client, platform_engine, COUNTER)
    assert balance_on_hand(
        admin_client, product_id=product["id"], location_id=loc["id"]
    ) == Decimal("9")


def test_stock_count_rejection_returns_to_counting_and_resubmits(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-REJ")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-REJ", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started(admin_client, warehouse["id"])
    line = find_line(lines, product["id"], loc["id"])
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(admin_client, str(started["id"]), str(line["id"]), 8)
    submitted = submit_count(admin_client, started)
    first_approval = submitted["approval_id"]

    sign_in_as(admin_client, platform_engine, APPROVER)
    rejected = decide_count(
        admin_client,
        platform_engine,
        submitted,
        decision="REJECTED",
        reason="Recount required please.",
    )
    assert rejected["status"] == "COUNTING"
    assert rejected["submitted_at"] is None
    assert rejected["variance_value_at_submit"] is None
    rejected_lines = get_lines(admin_client, str(started["id"]))
    rejected_line = find_line(rejected_lines, product["id"], loc["id"])
    assert rejected_line["expected_at_submit"] is None
    assert rejected_line["variance_at_submit"] is None

    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(admin_client, str(started["id"]), str(line["id"]), 10)
    resubmitted = submit_count(admin_client, rejected)
    assert resubmitted["status"] == "SUBMITTED"
    assert resubmitted["approval_id"] is not None
    assert resubmitted["approval_id"] != first_approval
    history = admin_client.get(f"/api/v1/stock-counts/{started['id']}/approvals")
    statuses = sorted(row["status"] for row in history.json()["data"])
    assert statuses == ["PENDING", "REJECTED"]

    sign_in_as(admin_client, platform_engine, "approver2")
    approved = decide_count(
        admin_client, platform_engine, resubmitted, decision="APPROVED", login="approver2"
    )
    sign_in_as(admin_client, platform_engine, COUNTER)
    posted = count_body(post_count(admin_client, approved))
    assert posted["status"] == "POSTED"
    assert posted["stock_document_id"] is None


def test_stock_count_blank_lines_are_skipped_and_listed_at_posting(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    counted_product = make_product(admin_client, sku="CNT-BLANK1")
    blank_product = make_product(admin_client, sku="CNT-BLANK2")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-BLANK", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], counted_product["id"], loc["id"], 5)
    stock_in(admin_client, warehouse["id"], blank_product["id"], loc["id"], 6)
    started, lines = _started(admin_client, warehouse["id"])
    blank_line = find_line(lines, blank_product["id"], loc["id"])

    sign_in_as(admin_client, platform_engine, COUNTER)
    # Submit needs at least one counted line.
    assert transition(admin_client, started, "submit", expect=422).status_code == 422
    put_counted(
        admin_client,
        str(started["id"]),
        str(find_line(lines, counted_product["id"], loc["id"])["id"]),
        4,
    )
    submitted = submit_count(admin_client, started)
    sign_in_as(admin_client, platform_engine, APPROVER)
    approved = decide_count(admin_client, platform_engine, submitted, decision="APPROVED")
    sign_in_as(admin_client, platform_engine, COUNTER)
    posted = count_body(post_count(admin_client, approved))
    assert posted["status"] == "POSTED"
    assert str(blank_line["id"]) in posted["skipped_blank_line_ids"]
    assert posted["blank_line_count"] == 1
    assert posted["counted_line_count"] == 1
    sign_in_as(admin_client, platform_engine, COUNTER)
    assert balance_on_hand(
        admin_client, product_id=blank_product["id"], location_id=loc["id"]
    ) == Decimal("6")


def test_stock_count_add_line_validations_and_duplicate_409(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    untracked = make_product(admin_client, sku="CNT-ADD-U")
    lot_product = make_product(admin_client, sku="CNT-ADD-L", lot_tracked=True, lot_policy="FEFO")
    other_lot_product = make_product(
        admin_client, sku="CNT-ADD-L2", lot_tracked=True, lot_policy="FEFO"
    )
    serial_product = make_product(admin_client, sku="CNT-ADD-S", serial_tracked=True)
    inactive_product = make_product(admin_client, sku="CNT-ADD-X")
    warehouse, locations = make_warehouse_with_locations(
        admin_client, "WH-ADD", ["A-01", "B-01", "C-01"]
    )
    loc_a, loc_b, loc_c = locations["A-01"], locations["B-01"], locations["C-01"]
    stock_in(
        admin_client,
        warehouse["id"],
        lot_product["id"],
        loc_a["id"],
        5,
        lot_number="ADD-L1",
    )
    stock_in(
        admin_client,
        warehouse["id"],
        other_lot_product["id"],
        loc_a["id"],
        5,
        lot_number="ADD-L2",
    )
    stock_in(
        admin_client,
        warehouse["id"],
        serial_product["id"],
        loc_a["id"],
        1,
        serial_number="SN-ADD-1",
    )
    lot_row = find_lot(admin_client, product_id=lot_product["id"], lot_number="ADD-L1")
    other_lot_row = find_lot(admin_client, product_id=other_lot_product["id"], lot_number="ADD-L2")
    serial_row = find_lot(admin_client, product_id=serial_product["id"], serial="SN-ADD-1")
    # Deactivate the spare product directly (test setup only).
    stock_session.expire_all()
    inactive_row = stock_session.execute(
        select(Product).where(Product.id == uuid.UUID(inactive_product["id"]))
    ).scalar_one()
    inactive_row.is_active = False
    stock_session.commit()

    started, _lines = _started(
        admin_client,
        warehouse["id"],
        location_ids=[loc_a["id"], loc_b["id"]],
    )
    sign_in_as(admin_client, platform_engine, COUNTER)
    count_url = f"/api/v1/stock-counts/{started['id']}/lines"

    def add(payload: dict[str, Any]) -> Any:
        return admin_client.post(count_url, json=payload, headers=idempotency_headers())

    # Happy path: found untracked stock at B, counted in the same call.
    added = add(
        {
            "product_id": untracked["id"],
            "location_id": loc_b["id"],
            "counted_quantity": "3",
        }
    )
    assert added.status_code == 201, added.text
    added_body = added.json()
    # Blind while counting: the payload hides the (zero) snapshot.
    assert added_body["snapshot_qty"] is None
    stock_session.expire_all()
    orm_added = stock_session.execute(
        select(StockCountLine).where(StockCountLine.id == uuid.UUID(added_body["id"]))
    ).scalar_one()
    assert orm_added.snapshot_qty == Decimal("0")
    assert orm_added.counted_quantity == Decimal("3")

    # Duplicate -> 409.
    duplicate = add({"product_id": untracked["id"], "location_id": loc_b["id"]})
    assert duplicate.status_code == 409, duplicate.text

    # Lot-tracked requires an existing lot of the same product.
    assert add({"product_id": lot_product["id"], "location_id": loc_b["id"]}).status_code == 422
    assert (
        add(
            {
                "product_id": lot_product["id"],
                "location_id": loc_b["id"],
                "lot_id": str(uuid.uuid4()),
            }
        ).status_code
        == 422
    )
    assert (
        add(
            {
                "product_id": lot_product["id"],
                "location_id": loc_b["id"],
                "lot_id": other_lot_row["id"],
            }
        ).status_code
        == 422
    )
    lot_added = add(
        {
            "product_id": lot_product["id"],
            "location_id": loc_b["id"],
            "lot_id": lot_row["id"],
        }
    )
    assert lot_added.status_code == 201, lot_added.text

    # Serial-tracked requires a serial row of the product.
    assert add({"product_id": serial_product["id"], "location_id": loc_b["id"]}).status_code == 422
    assert (
        add(
            {
                "product_id": serial_product["id"],
                "location_id": loc_b["id"],
                "lot_id": lot_row["id"],
            }
        ).status_code
        == 422
    )
    serial_added = add(
        {
            "product_id": serial_product["id"],
            "location_id": loc_b["id"],
            "lot_id": serial_row["id"],
        }
    )
    assert serial_added.status_code == 201, serial_added.text

    # Untracked rejects a lot; inactive product and out-of-scope location reject.
    assert (
        add(
            {
                "product_id": untracked["id"],
                "location_id": loc_a["id"],
                "lot_id": lot_row["id"],
            }
        ).status_code
        == 422
    )
    assert (
        add({"product_id": inactive_product["id"], "location_id": loc_b["id"]}).status_code == 422
    )
    assert add({"product_id": untracked["id"], "location_id": loc_c["id"]}).status_code == 422


def test_stock_count_allocated_exceeds_counted_flag(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-ALLOC")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-ALLOC", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started(admin_client, warehouse["id"])

    stock_session.expire_all()
    balance = stock_session.execute(
        select(InventoryBalance).where(
            InventoryBalance.product_id == uuid.UUID(product["id"]),
            InventoryBalance.location_id == uuid.UUID(loc["id"]),
        )
    ).scalar_one()
    balance.allocated = Decimal("8")
    stock_session.commit()

    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(
        admin_client,
        str(started["id"]),
        str(find_line(lines, product["id"], loc["id"])["id"]),
        5,
    )
    submitted = submit_count(admin_client, started)
    assert submitted["status"] == "SUBMITTED"
    line_after = find_line(get_lines(admin_client, str(started["id"])), product["id"], loc["id"])
    assert Decimal(str(line_after["allocated_at_submit"])) == Decimal("8")
    assert line_after["allocated_exceeds_counted"] is True


def test_stock_count_attachments_checker_rejects_unknown_record(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    """Cheap checker-level version: known id passes, unknown/other-type ids fail."""
    _users(stock_session)
    warehouse, _locations = make_warehouse_with_locations(admin_client, "WH-ATT", ["A-01"])
    created = count_body(create_count(admin_client, warehouse["id"]))
    definition = RECORD_TYPES["stock_count"]
    assert definition.existence_checker is not None
    checker = definition.existence_checker
    assert checker(stock_session, str(created["id"])) is True
    assert checker(stock_session, str(uuid.uuid4())) is False
    # Cross-type misuse: a warehouse id is not a stock count.
    assert checker(stock_session, warehouse["id"]) is False
    assert checker(stock_session, "not-a-uuid") is False


def test_stock_count_lot_and_serial_snapshot_and_posting(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    lot_product = make_product(admin_client, sku="CNT-LOT", lot_tracked=True, lot_policy="FEFO")
    serial_product = make_product(admin_client, sku="CNT-SER", serial_tracked=True)
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-LOTS", ["A-01"])
    loc = locations["A-01"]
    stock_in(
        admin_client,
        warehouse["id"],
        lot_product["id"],
        loc["id"],
        10,
        lot_number="CNT-L1",
    )
    stock_in(
        admin_client,
        warehouse["id"],
        serial_product["id"],
        loc["id"],
        1,
        serial_number="SN-CNT-1",
    )
    lot_row = find_lot(admin_client, product_id=lot_product["id"], lot_number="CNT-L1")
    serial_row = find_lot(admin_client, product_id=serial_product["id"], serial="SN-CNT-1")
    started, lines = _started(admin_client, warehouse["id"])
    lot_line = find_line(lines, lot_product["id"], loc["id"], lot_row["id"])
    serial_line = find_line(lines, serial_product["id"], loc["id"], serial_row["id"])
    assert lot_line["lot_id"] == lot_row["id"]
    assert serial_line["lot_id"] == serial_row["id"]

    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(admin_client, str(started["id"]), str(lot_line["id"]), 7)
    put_counted(admin_client, str(started["id"]), str(serial_line["id"]), 0)
    submitted = submit_count(admin_client, started)
    sign_in_as(admin_client, platform_engine, APPROVER)
    approved = decide_count(admin_client, platform_engine, submitted, decision="APPROVED")
    sign_in_as(admin_client, platform_engine, COUNTER)
    posted = count_body(post_count(admin_client, approved))
    assert posted["status"] == "POSTED"
    assert posted["stock_document_id"] is not None

    sign_in_as(admin_client, platform_engine, COUNTER)
    assert lot_qty_at(admin_client, lot_row["id"], loc["id"]) == Decimal("7")
    assert lot_qty_at(admin_client, serial_row["id"], loc["id"]) == Decimal("0")
    assert balance_on_hand(
        admin_client, product_id=lot_product["id"], location_id=loc["id"]
    ) == Decimal("7")
    assert balance_on_hand(
        admin_client, product_id=serial_product["id"], location_id=loc["id"]
    ) == Decimal("0")
    documents = adjust_documents(stock_session, str(started["id"]))
    assert len(documents) == 1
    assert {line.lot_id for line in documents[0].lines} == {
        uuid.UUID(lot_row["id"]),
        uuid.UUID(serial_row["id"]),
    }
