"""Stock-count spec-rule tests (feature 20: P2I-22..24, R2R-46, GLD-12)."""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.finance.ledger.models import Account, AccountDeterminationRule, JournalLine
from app.domains.inventory.counts.models import StockCountLine
from app.domains.platform.models import OutboxMessage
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
    headers,
    lot_qty_at,
    make_product,
    make_user,
    make_warehouse_with_locations,
    post_count,
    post_movement,
    put_counted,
    reauth_as,
    sign_in_as,
    start_count,
    stock_in,
    submit_count,
    transition,
)
from app.tests.masterdata_helpers import idempotency_headers


def _users(session: Session, *, counter_permissions: list[str] | None = None) -> None:
    make_user(session, COUNTER, permission_codes=counter_permissions or [])
    make_user(session, APPROVER, role="SUPERVISOR")
    # A supervisor login can only sign in once per test (MFA-sensitive
    # role), so multi-approval flows use a fresh approver per decision.
    make_user(session, "approver2", role="SUPERVISOR")
    make_user(session, "approver3", role="SUPERVISOR")


def _started_count(
    client: TestClient, warehouse_id: str
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    created = count_body(create_count(client, warehouse_id))
    started = count_body(start_count(client, created))
    lines = get_lines(client, str(started["id"]))
    return started, lines


# ---------------------------------------------------------------------------
# P2I-22: a session, not an adjustment; immutable snapshot
# ---------------------------------------------------------------------------


def test_P2I_22_stock_count_is_a_session_not_an_adjustment(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-22-A")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-22A", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)

    started, lines = _started_count(admin_client, warehouse["id"])
    line = find_line(lines, product["id"], loc["id"])

    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(admin_client, str(started["id"]), str(line["id"]), 8)
    submitted = submit_count(admin_client, started)
    assert submitted["status"] == "SUBMITTED"

    sign_in_as(admin_client, platform_engine, APPROVER)
    approved = decide_count(admin_client, platform_engine, submitted, decision="APPROVED")
    assert approved["status"] == "APPROVED"

    # Nothing has moved and no adjustment document exists before posting.
    sign_in_as(admin_client, platform_engine, COUNTER)
    assert balance_on_hand(
        admin_client, product_id=product["id"], location_id=loc["id"]
    ) == Decimal("10")
    assert adjust_documents(stock_session, str(started["id"])) == []

    sign_in_as(admin_client, platform_engine, COUNTER)
    posted = count_body(post_count(admin_client, approved))
    assert posted["status"] == "POSTED"
    assert posted["stock_document_id"] is not None
    stock_document = admin_client.get(f"/api/v1/stock/documents/{posted['stock_document_id']}")
    assert stock_document.status_code == 200, stock_document.text
    stock_body = stock_document.json()
    assert stock_body["source_type"] == "STOCK_COUNT"
    assert stock_body["source_document_number"] == approved["document_number"]
    sign_in_as(admin_client, platform_engine, COUNTER)
    assert balance_on_hand(
        admin_client, product_id=product["id"], location_id=loc["id"]
    ) == Decimal("8")
    assert len(adjust_documents(stock_session, str(started["id"]))) == 1


def test_P2I_22_snapshot_is_immutable(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-22-B")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-22B", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)

    started, lines = _started_count(admin_client, warehouse["id"])
    line = find_line(lines, product["id"], loc["id"])

    # Stock moves after the snapshot; the snapshot line must not.
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 5)
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(admin_client, str(started["id"]), str(line["id"]), 15)

    sign_in_as(admin_client, platform_engine, APPROVER)
    approver_lines = get_lines(admin_client, str(started["id"]))
    approver_line = find_line(approver_lines, product["id"], loc["id"])
    assert Decimal(str(approver_line["snapshot_qty"])) == Decimal("10")

    stock_session.expire_all()
    orm_line = stock_session.execute(
        select(StockCountLine).where(StockCountLine.id == uuid.UUID(str(line["id"])))
    ).scalar_one()
    assert orm_line.snapshot_qty == Decimal("10")


# ---------------------------------------------------------------------------
# P2I-23: status flow, separation of duties, blank != zero
# ---------------------------------------------------------------------------


def test_P2I_23_status_flow_is_enforced(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-23-A")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-23A", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    created = count_body(create_count(admin_client, warehouse["id"]))

    # DRAFT: cannot submit or post yet.
    assert transition(admin_client, created, "submit", expect=422).status_code == 422
    assert post_count(admin_client, created, expect=422).status_code == 422

    started = count_body(start_count(admin_client, created))
    # Cannot start twice (current version, so the status check is what fires).
    assert start_count(admin_client, started, expect=422).status_code == 422
    lines = get_lines(admin_client, str(started["id"]))
    line = find_line(lines, product["id"], loc["id"])

    sign_in_as(admin_client, platform_engine, COUNTER)
    # COUNTING with nothing counted: submit needs at least one counted line.
    assert transition(admin_client, started, "submit", expect=422).status_code == 422
    # Cannot post before approval.
    assert post_count(admin_client, started, expect=422).status_code == 422
    # Cannot patch scope after DRAFT.
    patch = admin_client.patch(
        f"/api/v1/stock-counts/{started['id']}",
        json={"scope_product_ids": [product["id"]]},
        headers=headers(started["version"]),
    )
    assert patch.status_code == 422, patch.text

    put_response = put_counted(admin_client, str(started["id"]), str(line["id"]), 10)
    assert put_response.status_code == 200

    sign_in_as(admin_client, platform_engine, APPROVER)
    reauth_as(admin_client, platform_engine, APPROVER)
    approve_response = admin_client.post(
        f"/api/v1/stock-counts/{started['id']}/approve",
        json={"reason": "Looks fine to me."},
        headers=headers(started["version"]),
    )
    assert approve_response.status_code == 422, approve_response.text

    sign_in_as(admin_client, platform_engine, COUNTER)
    cancelled = count_body(
        transition(admin_client, started, "cancel", payload={"reason": "Count abandoned."})
    )
    assert cancelled["status"] == "CANCELLED"
    assert cancelled["cancelled_by"] == COUNTER
    assert cancelled["cancellation_reason"] == "Count abandoned."
    # A cancelled count is dead: no counting, submitting or starting.
    assert (
        put_counted(admin_client, str(started["id"]), str(line["id"]), 9, expect=422).status_code
        == 422
    )
    assert transition(admin_client, cancelled, "submit", expect=422).status_code == 422
    assert start_count(admin_client, cancelled, expect=422).status_code == 422


def test_P2I_23_counter_and_approver_must_differ(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    # The counter also holds decide rights, so the generic approvals
    # endpoint would let them decide (creator is admin, not the counter);
    # the stock-count wrapper and the lazy sync must still refuse/back out.
    _users(
        stock_session,
        counter_permissions=["approvals:decide", "inventory:count:approve"],
    )
    product = make_product(admin_client, sku="CNT-23-B")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-23B", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started_count(admin_client, warehouse["id"])
    line = find_line(lines, product["id"], loc["id"])

    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(admin_client, str(started["id"]), str(line["id"]), 8)
    submitted = submit_count(admin_client, started)
    assert submitted["status"] == "SUBMITTED"
    approval_id = submitted["approval_id"]
    assert approval_id is not None

    # Wrapper refuses the counter as approver (422, approval stays pending).
    reauth_as(admin_client, platform_engine, COUNTER)
    refused = admin_client.post(
        f"/api/v1/stock-counts/{started['id']}/approve",
        json={"reason": "I counted it and it looks right."},
        headers=headers(submitted["version"]),
    )
    assert refused.status_code == 422, refused.text
    assert refused.json()["error"]["details"]["reason"] == "counter_and_approver_must_differ"
    sign_in_as(admin_client, platform_engine, APPROVER)
    history = admin_client.get(f"/api/v1/stock-counts/{started['id']}/approvals")
    assert history.json()["data"][0]["status"] == "PENDING"

    # The counter decides through the generic approvals endpoint instead;
    # the next stock-count read syncs it back to COUNTING (SoD rejection).
    sign_in_as(admin_client, platform_engine, COUNTER)
    reauth_as(admin_client, platform_engine, COUNTER)
    decided = admin_client.post(
        f"/api/v1/admin/approvals/{approval_id}/decide",
        json={"decision": "APPROVED", "reason": "Counted and approved by counter."},
        headers=idempotency_headers(),
    )
    assert decided.status_code == 200, decided.text

    sign_in_as(admin_client, platform_engine, APPROVER)
    synced = get_count(admin_client, str(started["id"]))
    assert synced["status"] == "COUNTING"
    assert synced["submitted_at"] is None
    assert synced["variance_value_at_submit"] is None
    synced_lines = get_lines(admin_client, str(started["id"]))
    synced_line = find_line(synced_lines, product["id"], loc["id"])
    assert synced_line["expected_at_submit"] is None
    assert synced_line["variance_at_submit"] is None
    assert synced_line["variance_value_at_submit"] is None


def test_X_17_stock_count_decide_over_http_without_fresh_reauthentication(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-X17-A")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-X17A", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started_count(admin_client, warehouse["id"])
    line = find_line(lines, product["id"], loc["id"])

    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(admin_client, str(started["id"]), str(line["id"]), 8)
    submitted = submit_count(admin_client, started)
    assert submitted["status"] == "SUBMITTED"

    # The permission refusal still applies over HTTP.
    refused = transition(
        admin_client,
        submitted,
        "approve",
        payload={"reason": "I counted it and it looks right."},
        expect=403,
    )
    assert refused.status_code == 403

    # Signed in but never re-authenticated: the decision still succeeds.
    sign_in_as(admin_client, platform_engine, APPROVER)
    approved = count_body(
        transition(admin_client, submitted, "approve", payload={"reason": "Counts checked."})
    )
    assert approved["status"] == "APPROVED"


def test_P2I_23_blank_line_is_not_zero(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    counted_product = make_product(admin_client, sku="CNT-23-C1")
    blank_product = make_product(admin_client, sku="CNT-23-C2")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-23C", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], counted_product["id"], loc["id"], 7)
    stock_in(admin_client, warehouse["id"], blank_product["id"], loc["id"], 10)
    started, lines = _started_count(admin_client, warehouse["id"])
    counted_line = find_line(lines, counted_product["id"], loc["id"])
    blank_line = find_line(lines, blank_product["id"], loc["id"])
    assert blank_line["counted_quantity"] is None

    sign_in_as(admin_client, platform_engine, COUNTER)
    # Only the first product is counted; the blank stays blank through post.
    put_counted(admin_client, str(started["id"]), str(counted_line["id"]), 7)
    submitted = submit_count(admin_client, started)
    sign_in_as(admin_client, platform_engine, APPROVER)
    approved = decide_count(admin_client, platform_engine, submitted, decision="APPROVED")
    sign_in_as(admin_client, platform_engine, COUNTER)
    posted = count_body(post_count(admin_client, approved))
    assert posted["status"] == "POSTED"
    assert str(blank_line["id"]) in posted["skipped_blank_line_ids"]

    sign_in_as(admin_client, platform_engine, COUNTER)
    assert balance_on_hand(
        admin_client, product_id=blank_product["id"], location_id=loc["id"]
    ) == Decimal("10")
    assert balance_on_hand(
        admin_client, product_id=counted_product["id"], location_id=loc["id"]
    ) == Decimal("7")


# ---------------------------------------------------------------------------
# P2I-24: posting recomputes expected, needs approval, immutable, idempotent
# ---------------------------------------------------------------------------


def test_P2I_24_posting_creates_one_adjust_per_location(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    """Name kept from the spec; the locked design posts ONE document per
    warehouse (both locations' lines in a single ADJUST)."""
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-24-A")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-24A", ["A-01", "B-01"])
    loc_a, loc_b = locations["A-01"], locations["B-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc_a["id"], 10)
    stock_in(admin_client, warehouse["id"], product["id"], loc_b["id"], 10)
    started, lines = _started_count(admin_client, warehouse["id"])

    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(
        admin_client,
        str(started["id"]),
        str(find_line(lines, product["id"], loc_a["id"])["id"]),
        8,
    )
    put_counted(
        admin_client,
        str(started["id"]),
        str(find_line(lines, product["id"], loc_b["id"])["id"]),
        12,
    )
    submitted = submit_count(admin_client, started)
    sign_in_as(admin_client, platform_engine, APPROVER)
    approved = decide_count(admin_client, platform_engine, submitted, decision="APPROVED")
    sign_in_as(admin_client, platform_engine, COUNTER)
    posted = count_body(post_count(admin_client, approved))
    assert posted["status"] == "POSTED"

    documents = adjust_documents(stock_session, str(started["id"]))
    assert len(documents) == 1
    assert documents[0].document_type == "ADJUST"
    assert {str(line.destination_location_id) for line in documents[0].lines} == {
        loc_a["id"],
        loc_b["id"],
    }
    sign_in_as(admin_client, platform_engine, COUNTER)
    assert balance_on_hand(
        admin_client, product_id=product["id"], location_id=loc_a["id"]
    ) == Decimal("8")
    assert balance_on_hand(
        admin_client, product_id=product["id"], location_id=loc_b["id"]
    ) == Decimal("12")


def test_P2I_24_variance_uses_recomputed_expected_at_posting(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)

    # (a) Interim receipt before the count reconciles: the receipt is
    # inside the counted-at bound, so variance is zero.
    product_a = make_product(admin_client, sku="CNT-24-B1")
    wh_a, locs_a = make_warehouse_with_locations(admin_client, "WH-24B", ["A-01"])
    loc_a = locs_a["A-01"]
    stock_in(admin_client, wh_a["id"], product_a["id"], loc_a["id"], 10)
    started_a, lines_a = _started_count(admin_client, wh_a["id"])
    stock_in(admin_client, wh_a["id"], product_a["id"], loc_a["id"], 5)
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(
        admin_client,
        str(started_a["id"]),
        str(find_line(lines_a, product_a["id"], loc_a["id"])["id"]),
        15,
    )
    submitted_a = submit_count(admin_client, started_a)
    sign_in_as(admin_client, platform_engine, APPROVER)
    approved_a = decide_count(admin_client, platform_engine, submitted_a, decision="APPROVED")
    sign_in_as(admin_client, platform_engine, COUNTER)
    posted_a = count_body(post_count(admin_client, approved_a))
    assert posted_a["status"] == "POSTED"
    assert posted_a["stock_document_id"] is None
    lines_after_a = get_lines(admin_client, str(started_a["id"]))
    line_a = find_line(lines_after_a, product_a["id"], loc_a["id"])
    assert Decimal(str(line_a["expected_at_posting"])) == Decimal("15")
    assert Decimal(str(line_a["variance_at_posting"])) == Decimal("0")
    sign_in_as(admin_client, platform_engine, COUNTER)
    assert balance_on_hand(
        admin_client, product_id=product_a["id"], location_id=loc_a["id"]
    ) == Decimal("15")

    # (b) Interim MOVE after the count is not duplicated at posting.
    product_b = make_product(admin_client, sku="CNT-24-B2")
    wh_b, locs_b = make_warehouse_with_locations(admin_client, "WH-24C", ["A-01", "B-01"])
    loc_ba, loc_bb = locs_b["A-01"], locs_b["B-01"]
    stock_in(admin_client, wh_b["id"], product_b["id"], loc_ba["id"], 10)
    started_b, lines_b = _started_count(admin_client, wh_b["id"])
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(
        admin_client,
        str(started_b["id"]),
        str(find_line(lines_b, product_b["id"], loc_ba["id"])["id"]),
        10,
    )
    sign_in_as(admin_client, platform_engine, COUNTER)
    post_movement(
        admin_client,
        "MOVE",
        wh_b["id"],
        [
            {
                "product_id": product_b["id"],
                "source_location_id": loc_ba["id"],
                "destination_location_id": loc_bb["id"],
                "quantity": 10,
            }
        ],
    )
    sign_in_as(admin_client, platform_engine, COUNTER)
    submitted_b = submit_count(admin_client, started_b)
    sign_in_as(admin_client, platform_engine, "approver2")
    approved_b = decide_count(
        admin_client, platform_engine, submitted_b, decision="APPROVED", login="approver2"
    )
    sign_in_as(admin_client, platform_engine, COUNTER)
    posted_b = count_body(post_count(admin_client, approved_b))
    assert posted_b["status"] == "POSTED"
    assert posted_b["stock_document_id"] is None
    sign_in_as(admin_client, platform_engine, COUNTER)
    assert balance_on_hand(
        admin_client, product_id=product_b["id"], location_id=loc_ba["id"]
    ) == Decimal("0")
    assert balance_on_hand(
        admin_client, product_id=product_b["id"], location_id=loc_bb["id"]
    ) == Decimal("10")

    # (c) A serial dispatched after the count is not resurrected.
    serial_product = make_product(admin_client, sku="CNT-24-B3", serial_tracked=True)
    wh_c, locs_c = make_warehouse_with_locations(admin_client, "WH-24D", ["A-01"])
    loc_c = locs_c["A-01"]
    stock_in(
        admin_client,
        wh_c["id"],
        serial_product["id"],
        loc_c["id"],
        1,
        serial_number="SN-24-C",
    )
    started_c, lines_c = _started_count(admin_client, wh_c["id"])
    serial_line = find_line(lines_c, serial_product["id"], loc_c["id"])
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(admin_client, str(started_c["id"]), str(serial_line["id"]), 1)
    sign_in_as(admin_client, platform_engine, COUNTER)
    post_movement(
        admin_client,
        "OUT",
        wh_c["id"],
        [
            {
                "product_id": serial_product["id"],
                "location_id": loc_c["id"],
                "quantity": 1,
                "serial_number": "SN-24-C",
            }
        ],
    )
    sign_in_as(admin_client, platform_engine, COUNTER)
    submitted_c = submit_count(admin_client, started_c)
    sign_in_as(admin_client, platform_engine, "approver3")
    approved_c = decide_count(
        admin_client, platform_engine, submitted_c, decision="APPROVED", login="approver3"
    )
    sign_in_as(admin_client, platform_engine, COUNTER)
    posted_c = count_body(post_count(admin_client, approved_c))
    assert posted_c["status"] == "POSTED"
    assert posted_c["stock_document_id"] is None
    sign_in_as(admin_client, platform_engine, COUNTER)
    serial_lot = find_lot(admin_client, product_id=serial_product["id"], serial="SN-24-C")
    assert lot_qty_at(admin_client, serial_lot["id"], loc_c["id"]) == Decimal("0")
    assert balance_on_hand(
        admin_client, product_id=serial_product["id"], location_id=loc_c["id"]
    ) == Decimal("0")


def test_P2I_24_variance_cannot_post_without_approval(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-24-C")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-24E", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started_count(admin_client, warehouse["id"])
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(
        admin_client,
        str(started["id"]),
        str(find_line(lines, product["id"], loc["id"])["id"]),
        4,
    )
    assert post_count(admin_client, started, expect=422).status_code == 422
    submitted = submit_count(admin_client, started)
    assert submitted["status"] == "SUBMITTED"
    assert post_count(admin_client, submitted, expect=422).status_code == 422
    sign_in_as(admin_client, platform_engine, COUNTER)
    assert balance_on_hand(
        admin_client, product_id=product["id"], location_id=loc["id"]
    ) == Decimal("10")
    assert adjust_documents(stock_session, str(started["id"])) == []


def test_P2I_24_posted_count_is_immutable(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-24-D")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-24F", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started_count(admin_client, warehouse["id"])
    line = find_line(lines, product["id"], loc["id"])
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(admin_client, str(started["id"]), str(line["id"]), 9)
    submitted = submit_count(admin_client, started)
    sign_in_as(admin_client, platform_engine, APPROVER)
    approved = decide_count(admin_client, platform_engine, submitted, decision="APPROVED")
    sign_in_as(admin_client, platform_engine, COUNTER)
    posted = count_body(post_count(admin_client, approved))
    assert posted["status"] == "POSTED"

    assert (
        put_counted(admin_client, str(posted["id"]), str(line["id"]), 1, expect=422).status_code
        == 422
    )
    patch = admin_client.patch(
        f"/api/v1/stock-counts/{posted['id']}",
        json={"scope_product_ids": None},
        headers=headers(posted["version"]),
    )
    assert patch.status_code == 422, patch.text
    assert transition(admin_client, posted, "submit", expect=422).status_code == 422
    assert (
        transition(
            admin_client, posted, "cancel", payload={"reason": "Too late."}, expect=422
        ).status_code
        == 422
    )
    assert start_count(admin_client, posted, expect=422).status_code == 422


def test_P2I_24_posting_is_idempotent(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-24-E")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-24G", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started_count(admin_client, warehouse["id"])
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(
        admin_client,
        str(started["id"]),
        str(find_line(lines, product["id"], loc["id"])["id"]),
        6,
    )
    submitted = submit_count(admin_client, started)
    sign_in_as(admin_client, platform_engine, APPROVER)
    approved = decide_count(admin_client, platform_engine, submitted, decision="APPROVED")
    sign_in_as(admin_client, platform_engine, COUNTER)
    posted = count_body(post_count(admin_client, approved))
    assert posted["status"] == "POSTED"
    first_document = posted["stock_document_id"]
    assert first_document is not None

    again = count_body(post_count(admin_client, posted))
    assert again["status"] == "POSTED"
    assert again["stock_document_id"] == first_document
    documents = adjust_documents(stock_session, str(started["id"]))
    assert len(documents) == 1
    stock_session.expire_all()
    outbox_rows = list(
        stock_session.execute(
            select(OutboxMessage).where(
                OutboxMessage.event_type == "StockCountPosted",
                OutboxMessage.aggregate_id == str(started["id"]),
            )
        )
        .scalars()
        .all()
    )
    assert len(outbox_rows) == 1
    sign_in_as(admin_client, platform_engine, COUNTER)
    assert balance_on_hand(
        admin_client, product_id=product["id"], location_id=loc["id"]
    ) == Decimal("6")


# ---------------------------------------------------------------------------
# R2R-46 / GLD-12: WAC through account determination; missing account blocks
# ---------------------------------------------------------------------------


def test_R2R_46_variance_posts_at_wac_through_account_determination(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-R2R46")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-R2R46", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10, unit_cost="2.50")
    started, lines = _started_count(admin_client, warehouse["id"])
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(
        admin_client,
        str(started["id"]),
        str(find_line(lines, product["id"], loc["id"])["id"]),
        6,
    )
    submitted = submit_count(admin_client, started)
    # Variance -4 at WAC 2.50 is a 10.00 approval value.
    assert Decimal(str(submitted["variance_value_at_submit"])) == Decimal("10.00")
    history = admin_client.get(f"/api/v1/stock-counts/{started['id']}/approvals")
    assert Decimal(str(history.json()["data"][0]["value"])) == Decimal("10.0000")

    sign_in_as(admin_client, platform_engine, APPROVER)
    approved = decide_count(admin_client, platform_engine, submitted, decision="APPROVED")
    sign_in_as(admin_client, platform_engine, COUNTER)
    posted = count_body(post_count(admin_client, approved, reason="Cycle count variance"))
    assert posted["status"] == "POSTED"

    documents = adjust_documents(stock_session, str(started["id"]))
    assert len(documents) == 1
    assert documents[0].reason == "Cycle count variance"
    journal_id = documents[0].journal_entry_id
    assert journal_id is not None
    stock_session.expire_all()
    rows = stock_session.execute(
        select(Account.code, JournalLine.debit, JournalLine.credit)
        .join(Account, JournalLine.account_id == Account.id)
        .where(JournalLine.journal_entry_id == journal_id)
    ).all()
    by_code = {code: (Decimal(str(debit)), Decimal(str(credit))) for code, debit, credit in rows}
    assert by_code["5190"] == (Decimal("10.0000"), Decimal("0.0000"))
    assert by_code["1300"] == (Decimal("0.0000"), Decimal("10.0000"))


def test_GLD_12_missing_adjustment_account_blocks_posting(
    admin_client: TestClient, stock_session: Session, platform_engine: Engine
) -> None:
    _users(stock_session)
    product = make_product(admin_client, sku="CNT-GLD12")
    warehouse, locations = make_warehouse_with_locations(admin_client, "WH-GLD12", ["A-01"])
    loc = locations["A-01"]
    stock_in(admin_client, warehouse["id"], product["id"], loc["id"], 10)
    started, lines = _started_count(admin_client, warehouse["id"])
    sign_in_as(admin_client, platform_engine, COUNTER)
    put_counted(
        admin_client,
        str(started["id"]),
        str(find_line(lines, product["id"], loc["id"])["id"]),
        6,
    )
    submitted = submit_count(admin_client, started)
    sign_in_as(admin_client, platform_engine, APPROVER)
    approved = decide_count(admin_client, platform_engine, submitted, decision="APPROVED")
    assert approved["status"] == "APPROVED"

    # Deactivate the seeded adjustment-expense account and its rules.
    stock_session.expire_all()
    account = stock_session.execute(select(Account).where(Account.code == "5190")).scalar_one()
    account.is_active = False
    rules = list(
        stock_session.execute(
            select(AccountDeterminationRule).where(
                AccountDeterminationRule.role == "STOCK_ADJUSTMENT_EXPENSE"
            )
        )
        .scalars()
        .all()
    )
    assert rules
    for rule in rules:
        rule.is_active = False
    stock_session.commit()

    sign_in_as(admin_client, platform_engine, COUNTER)
    blocked = post_count(admin_client, approved, expect=422)
    assert blocked.status_code == 422, blocked.text
    assert get_count(admin_client, str(started["id"]))["status"] == "APPROVED"
    sign_in_as(admin_client, platform_engine, COUNTER)
    assert balance_on_hand(
        admin_client, product_id=product["id"], location_id=loc["id"]
    ) == Decimal("10")
    assert adjust_documents(stock_session, str(started["id"])) == []
