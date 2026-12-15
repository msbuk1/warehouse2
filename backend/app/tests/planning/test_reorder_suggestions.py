"""Feature 18 chunk 2: reorder-suggestion generation (P2I-09..11, P2I-16)."""

from __future__ import annotations

import calendar
import random
import uuid
from datetime import date
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.domains.planning.service import SuggestionService, ceil_to_multiple
from app.tests.identity.conftest import ADMIN_LOGIN
from app.tests.masterdata_helpers import create_supplier, idempotency_headers
from app.tests.planning.helpers import (
    dec,
    ea_uom,
    forecast_payload,
    generate_suggestions,
    get_policy,
    insert_sales_order,
    link_product,
    list_suggestions,
    make_location,
    make_product_warehouse,
    month_start,
    patch_policy_ok,
    post_forecast_ok,
    review_suggestion_response,
    set_balance,
    set_on_order,
)


def _default_supplier(client: TestClient, *, product_id: str, supplier_id: str) -> None:
    response = client.post(
        f"/api/v1/products/{product_id}/suppliers",
        json={"supplier_id": supplier_id, "is_default": True},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text


def _low_stock_policy(
    client: TestClient,
    session: Session,
    *,
    uom_id: str,
    sku: str,
    warehouse: dict[str, Any],
    balance: str = "10",
    rop: str = "50",
    safety_stock: str = "0",
    moq: str = "0",
    order_multiple: str | None = None,
    lead_time_days: int = 3,
    supplier_id: str | None = None,
) -> dict[str, Any]:
    from app.tests.masterdata_helpers import create_product

    product = create_product(client, uom_id=uom_id, sku=sku, lead_time_days=lead_time_days)
    if supplier_id is not None:
        _default_supplier(client, product_id=product["id"], supplier_id=supplier_id)
    link = link_product(client, product_id=product["id"], warehouse_id=warehouse["id"])
    payload: dict[str, Any] = {
        "planning_method": "MANUAL",
        "reorder_point": rop,
        "safety_stock": safety_stock,
        "moq": moq,
        "lead_time_days": lead_time_days,
    }
    if order_multiple is not None:
        payload["order_multiple"] = order_multiple
    policy = patch_policy_ok(client, link_id=link["id"], version=link["version"], payload=payload)
    location = make_location(client, warehouse_id=warehouse["id"], code=f"L-{sku}"[-30:])
    set_balance(session, product_id=product["id"], location_id=location["id"], on_hand=balance)
    return {"product": product, "link": policy, "location": location}


def _rows_for_product(
    client: TestClient, product_id: str, warehouse_id: str
) -> list[dict[str, Any]]:
    return [
        row
        for row in list_suggestions(client, {"warehouse_id": warehouse_id, "page_size": 100})
        if row["product_id"] == product_id
    ]


def test_P2I_09_suggestion_uses_max_gap_moq_rounded_to_multiple(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    _product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I09", code="WH-P2I09"
    )
    setup = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-P2I09-A",
        warehouse=warehouse,
        balance="10",
        rop="100",
        safety_stock="10",
        moq="24",
        order_multiple="8",
    )
    summary = generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    assert summary["open"] == 1
    rows = _rows_for_product(admin_client, setup["product"]["id"], warehouse["id"])
    assert len(rows) == 1
    row = rows[0]
    assert row["status"] == "OPEN"
    assert row["suppression_reason"] is None
    # Gap 100-10=90 beats MOQ 24; rounded up to a multiple of 8 is 96.
    assert dec(row["recommended_qty"]) == Decimal("96")
    assert dec(row["rop_used"]) == Decimal("100")
    assert dec(row["safety_stock"]) == Decimal("10")
    assert dec(row["moq"]) == Decimal("24")
    assert dec(row["order_multiple"]) == Decimal("8")
    assert dec(row["sellable_on_hand"]) == Decimal("10")
    assert dec(row["available"]) == Decimal("10")
    assert row["no_supplier"] is True


def test_P2I_09_safety_stock_is_not_added_twice(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    _product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I09-S", code="WH-P2I09-S"
    )
    setup = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-P2I09-B",
        warehouse=warehouse,
        balance="10",
        rop="50",
        safety_stock="20",
    )
    generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    row = _rows_for_product(admin_client, setup["product"]["id"], warehouse["id"])[0]
    # ROP 50 already includes the 20 safety stock: gap is 40, not 60.
    assert dec(row["recommended_qty"]) == Decimal("40")


def test_P2I_10_suggestion_suppressed_by_covering_open_po(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    _product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I10-C", code="WH-P2I10-C"
    )
    setup = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-P2I10-A",
        warehouse=warehouse,
        balance="10",
        rop="50",
    )
    set_on_order(masterdata_session, link_id=setup["link"]["id"], quantity="45")
    summary = generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    assert summary["suppressed"] == 1
    assert summary["open"] == 0
    row = _rows_for_product(admin_client, setup["product"]["id"], warehouse["id"])[0]
    assert row["status"] == "SUPPRESSED"
    assert row["suppression_reason"] == "OPEN_PO_COVERS_GAP"
    # Available-gap formula: 50 - 10 = 40.
    assert dec(row["recommended_qty"]) == Decimal("40")
    assert dec(row["on_order"]) == Decimal("45")
    assert dec(row["inventory_position"]) == Decimal("55")


def test_P2I_10_suggestion_suppressed_by_active_planned_po(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    _product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I10-P", code="WH-P2I10-P"
    )
    setup = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-P2I10-B",
        warehouse=warehouse,
        balance="10",
        rop="50",
    )
    calls: list[tuple[uuid.UUID, uuid.UUID, uuid.UUID | None]] = []

    def fake_suppressor(
        product_id: uuid.UUID, warehouse_id: uuid.UUID, supplier_id: uuid.UUID | None
    ) -> bool:
        calls.append((product_id, warehouse_id, supplier_id))
        return True

    masterdata_session.expire_all()
    summary = SuggestionService(masterdata_session, planned_po_suppressor=fake_suppressor).generate(
        actor="system", warehouse_id=uuid.UUID(warehouse["id"])
    )
    masterdata_session.commit()
    assert summary.suppressed_count == 1
    assert summary.open_count == 0
    assert calls == [
        (
            uuid.UUID(setup["product"]["id"]),
            uuid.UUID(warehouse["id"]),
            None,
        )
    ]
    row = _rows_for_product(admin_client, setup["product"]["id"], warehouse["id"])[0]
    assert row["status"] == "SUPPRESSED"
    assert row["suppression_reason"] == "PLANNED_PO_ACTIVE"
    # Open-PO-style gap (ROP - position = 40) because it is positive.
    assert dec(row["recommended_qty"]) == Decimal("40")


def test_P2I_10_suppressed_product_can_be_reviewed_explicitly(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    _product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I10-R", code="WH-P2I10-R"
    )
    setup = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-P2I10-C2",
        warehouse=warehouse,
        balance="10",
        rop="50",
    )
    set_on_order(masterdata_session, link_id=setup["link"]["id"], quantity="45")
    generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    row = _rows_for_product(admin_client, setup["product"]["id"], warehouse["id"])[0]
    assert row["status"] == "SUPPRESSED"

    reviewed = review_suggestion_response(
        admin_client, suggestion_id=row["id"], version=row["version"]
    )
    assert reviewed.status_code == 200, reviewed.text
    assert reviewed.json()["status"] == "REVIEWED"
    assert reviewed.json()["version"] == row["version"] + 1

    again = review_suggestion_response(
        admin_client, suggestion_id=row["id"], version=reviewed.json()["version"]
    )
    assert again.status_code == 422, again.text
    assert again.json()["error"]["details"]["reason"] == "already_reviewed"


def test_P2I_11_suggestions_group_by_supplier_and_warehouse(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    _product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I11", code="WH-P2I11"
    )
    supplier_a = create_supplier(admin_client, code="SUP-G-A")
    supplier_b = create_supplier(admin_client, code="SUP-G-B")
    setup_a = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-P2I11-A",
        warehouse=warehouse,
        balance="0",
        supplier_id=supplier_a["id"],
    )
    setup_b = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-P2I11-B",
        warehouse=warehouse,
        balance="0",
        supplier_id=supplier_b["id"],
    )
    setup_c = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-P2I11-C",
        warehouse=warehouse,
        balance="0",
    )
    generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})

    by_supplier_a = list_suggestions(
        admin_client, {"supplier_id": supplier_a["id"], "warehouse_id": warehouse["id"]}
    )
    assert [row["product_id"] for row in by_supplier_a] == [setup_a["product"]["id"]]
    by_supplier_b = list_suggestions(
        admin_client, {"supplier_id": supplier_b["id"], "warehouse_id": warehouse["id"]}
    )
    assert [row["product_id"] for row in by_supplier_b] == [setup_b["product"]["id"]]
    no_supplier = list_suggestions(
        admin_client, {"no_supplier": "true", "warehouse_id": warehouse["id"]}
    )
    assert [row["product_id"] for row in no_supplier] == [setup_c["product"]["id"]]
    assert no_supplier[0]["supplier_id"] is None
    assert no_supplier[0]["no_supplier"] is True


def test_P2I_11_suggestion_records_all_inputs(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    _product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I11-I", code="WH-P2I11-I"
    )
    supplier = create_supplier(admin_client, code="SUP-INPUT")
    setup = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-P2I11-IN",
        warehouse=warehouse,
        balance="40",
        rop="999",
        safety_stock="5",
        moq="12",
        order_multiple="5",
        lead_time_days=10,
        supplier_id=supplier["id"],
    )
    policy = patch_policy_ok(
        admin_client,
        link_id=setup["link"]["id"],
        version=setup["link"]["version"],
        payload={"planning_method": "CALCULATED"},
    )
    assert policy["planning_method"] == "CALCULATED"
    current = month_start()
    days = calendar.monthrange(current.year, current.month)[1]
    forecast_quantity = str(days * 10)
    post_forecast_ok(
        admin_client,
        forecast_payload(
            product_id=setup["product"]["id"],
            warehouse_id=warehouse["id"],
            period_start=current,
            quantity=forecast_quantity,
        ),
    )
    insert_sales_order(
        masterdata_session,
        product_id=setup["product"]["id"],
        product_sku=setup["product"]["sku"],
        uom_id=uom["id"],
        warehouse_id=warehouse["id"],
        location_id=setup["location"]["id"],
        quantity="5",
        allocated_entered="5",
        allocation_stock="5",
    )
    set_on_order(masterdata_session, link_id=setup["link"]["id"], quantity="7")

    generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    row = _rows_for_product(admin_client, setup["product"]["id"], warehouse["id"])[0]
    assert row["supplier_id"] == supplier["id"]
    assert dec(row["sellable_on_hand"]) == Decimal("40")
    assert dec(row["allocated"]) == Decimal("5")
    assert dec(row["backordered"]) == Decimal("0")
    assert dec(row["committed"]) == Decimal("5")
    assert dec(row["on_order"]) == Decimal("7")
    assert dec(row["inventory_position"]) == Decimal("42")
    # Calculated ROP: 5 + 10/day x 10 days = 105; gap 63 -> 65 by multiple 5.
    assert dec(row["rop_used"]) == Decimal("105")
    assert dec(row["safety_stock"]) == Decimal("5")
    assert dec(row["moq"]) == Decimal("12")
    assert dec(row["order_multiple"]) == Decimal("5")
    assert row["lead_time_days"] == 10
    assert row["forecast_period_type"] == "MONTH"
    assert row["forecast_period_start"] == current.isoformat()
    assert dec(row["forecast_quantity"]) == Decimal(forecast_quantity)
    assert dec(row["recommended_qty"]) == Decimal("65")
    assert row["generated_by"] == ADMIN_LOGIN
    assert row["horizon_as_at"] == date.today().isoformat()


def test_P2I_16_planning_horizon_is_explicit(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    _product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I16", code="WH-P2I16"
    )
    setup = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-P2I16-A",
        warehouse=warehouse,
        balance="0",
    )
    summary = generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    assert summary["horizon_as_at"] == date.today().isoformat()
    row = _rows_for_product(admin_client, setup["product"]["id"], warehouse["id"])[0]
    assert row["horizon_as_at"] == date.today().isoformat()


def test_suggestion_regeneration_refreshes_live_row_and_deletes_stale(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    _product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-REGEN", code="WH-REGEN"
    )
    setup_a = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-REGEN-A",
        warehouse=warehouse,
        balance="10",
        rop="50",
    )
    generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    row_a = _rows_for_product(admin_client, setup_a["product"]["id"], warehouse["id"])[0]

    # Re-run with unchanged inputs: same row, no version bump.
    generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    row_a2 = _rows_for_product(admin_client, setup_a["product"]["id"], warehouse["id"])[0]
    assert row_a2["id"] == row_a["id"]
    assert row_a2["version"] == row_a["version"]

    # Changed inputs refresh in place with a version bump.
    set_balance(
        masterdata_session,
        product_id=setup_a["product"]["id"],
        location_id=setup_a["location"]["id"],
        on_hand="5",
    )
    generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    row_a3 = _rows_for_product(admin_client, setup_a["product"]["id"], warehouse["id"])[0]
    assert row_a3["id"] == row_a["id"]
    assert row_a3["version"] == row_a["version"] + 1
    assert dec(row_a3["recommended_qty"]) == Decimal("45")

    # Reviewing freezes that row: later generations never touch it.
    reviewed = review_suggestion_response(
        admin_client, suggestion_id=row_a3["id"], version=row_a3["version"]
    )
    assert reviewed.status_code == 200, reviewed.text
    frozen_version = reviewed.json()["version"]
    set_balance(
        masterdata_session,
        product_id=setup_a["product"]["id"],
        location_id=setup_a["location"]["id"],
        on_hand="2",
    )
    generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    rows_after = _rows_for_product(admin_client, setup_a["product"]["id"], warehouse["id"])
    frozen = next(row for row in rows_after if row["id"] == row_a3["id"])
    assert frozen["status"] == "REVIEWED"
    assert frozen["version"] == frozen_version
    assert dec(frozen["recommended_qty"]) == Decimal("45")

    # A healthy product's stale live row is deleted on the next run.
    setup_b = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-REGEN-B",
        warehouse=warehouse,
        balance="10",
        rop="50",
    )
    generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    assert _rows_for_product(admin_client, setup_b["product"]["id"], warehouse["id"])
    set_balance(
        masterdata_session,
        product_id=setup_b["product"]["id"],
        location_id=setup_b["location"]["id"],
        on_hand="60",
    )
    summary = generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    assert summary["deleted_stale"] == 1
    assert _rows_for_product(admin_client, setup_b["product"]["id"], warehouse["id"]) == []
    frozen_after = _rows_for_product(admin_client, setup_a["product"]["id"], warehouse["id"])
    assert (
        next(row for row in frozen_after if row["id"] == row_a3["id"])["version"] == frozen_version
    )


def test_generation_skips_policies_without_rop_and_deletes_stale(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    _product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-NOROP", code="WH-NOROP"
    )
    setup = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-NOROP-A",
        warehouse=warehouse,
        balance="0",
        rop="50",
    )
    cleared = patch_policy_ok(
        admin_client,
        link_id=setup["link"]["id"],
        version=setup["link"]["version"],
        payload={"reorder_point": None},
    )
    assert get_policy(admin_client, setup["link"]["id"])["rop_flags"] == ["ROP_MISSING"]
    summary = generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    assert summary["skipped_no_rop"] == 1
    assert summary["open"] == 0
    assert _rows_for_product(admin_client, setup["product"]["id"], warehouse["id"]) == []

    restored = patch_policy_ok(
        admin_client,
        link_id=setup["link"]["id"],
        version=cleared["version"],
        payload={"reorder_point": "50"},
    )
    _ = restored
    generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    assert len(_rows_for_product(admin_client, setup["product"]["id"], warehouse["id"])) == 1

    final_policy = get_policy(admin_client, setup["link"]["id"])
    patch_policy_ok(
        admin_client,
        link_id=setup["link"]["id"],
        version=final_policy["version"],
        payload={"reorder_point": None},
    )
    summary = generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    assert summary["skipped_no_rop"] == 1
    assert summary["deleted_stale"] == 1
    assert _rows_for_product(admin_client, setup["product"]["id"], warehouse["id"]) == []


def test_suggestion_generate_scopes_by_supplier(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    _product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-SCOPE", code="WH-SCOPE"
    )
    supplier = create_supplier(admin_client, code="SUP-SCOPE")
    setup_a = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-SCOPE-A",
        warehouse=warehouse,
        balance="0",
        supplier_id=supplier["id"],
    )
    setup_b = _low_stock_policy(
        admin_client,
        masterdata_session,
        uom_id=uom["id"],
        sku="SKU-SCOPE-B",
        warehouse=warehouse,
        balance="0",
    )
    summary = generate_suggestions(
        admin_client, {"warehouse_id": warehouse["id"], "supplier_id": supplier["id"]}
    )
    assert summary["open"] == 1
    assert len(_rows_for_product(admin_client, setup_a["product"]["id"], warehouse["id"])) == 1
    assert _rows_for_product(admin_client, setup_b["product"]["id"], warehouse["id"]) == []


def test_recommended_quantity_invariants_deterministic_loop() -> None:
    rng = random.Random(42)
    multiples: list[Decimal | None] = [None, Decimal("1"), Decimal("2"), Decimal("5"), Decimal("8")]
    for _ in range(300):
        gap = Decimal(rng.randint(1, 500))
        moq = Decimal(rng.randint(0, 500))
        multiple = rng.choice(multiples)
        base = max(gap, moq)
        recommended = ceil_to_multiple(base, multiple)
        step = multiple if multiple is not None else Decimal("1")
        assert recommended >= moq
        assert recommended >= gap
        assert recommended % step == 0
        assert recommended - step < base
