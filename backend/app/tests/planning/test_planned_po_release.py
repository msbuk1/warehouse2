"""Feature 19 chunk B: suggestion conversion and transactional release.

Covers P2I-12 (release requires approval, creates one PO at 20, links both
records, idempotent), P2I-14 (on-order untouched by release), X-27
(line-level source stamps), P2P-06 (a real PO cannot be released; a
cancelled released PO does not reopen the planned PO), source-stamp
survival across PO PATCH, conversion grouping/atomicity, and concurrent
double-release.
"""

from __future__ import annotations

import threading
import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.domains.catalog.models import ItemSupplier
from app.domains.planning.models import PlannedPurchaseOrder, ReorderSuggestion
from app.domains.planning.planned_pos import PlannedPoService
from app.domains.purchasing.orders.models import PurchaseOrder
from app.domains.warehouse.models import ProductWarehouse
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_user,
    reauthenticate,
    sign_in,
)
from app.tests.masterdata_helpers import (
    create_product,
    create_supplier,
    create_uom,
    create_warehouse,
    idempotency_headers,
)
from app.tests.planning.helpers import link_product, patch_policy_ok

PASSWORD = "password-123456"
PLANNED_POS = "/api/v1/planning/planned-pos"
SUGGESTIONS = "/api/v1/planning/suggestions"


def dec(value: Any) -> Decimal:
    return Decimal(str(value))


def make_vat(client: TestClient, code: str = "PUR20") -> dict[str, Any]:
    response = client.post(
        "/api/v1/vat-codes",
        json={
            "code": code,
            "name": f"VAT {code}",
            "category": "standard",
            "applies_to": "PURCHASE",
            "is_active": True,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    vat_code: dict[str, Any] = response.json()
    rate_response = client.post(
        f"/api/v1/vat-codes/{vat_code['id']}/rates",
        json={"rate_pct": "20.0000"},
        headers=idempotency_headers(),
    )
    assert rate_response.status_code == 201, rate_response.text
    return vat_code


def _world(client: TestClient, suffix: str) -> dict[str, Any]:
    vat = make_vat(client, code=f"VAT-{suffix}")
    uom = create_uom(client)
    supplier = create_supplier(client, code=f"SUP-{suffix}", vat_code_id=vat["id"])
    warehouse = create_warehouse(client, code=f"WH-{suffix}")
    product = create_product(client, uom_id=uom["id"], sku=f"SKU-{suffix}", vat_code_id=vat["id"])
    link = link_product(client, product_id=product["id"], warehouse_id=warehouse["id"])
    return {
        "vat": vat,
        "uom": uom,
        "supplier": supplier,
        "warehouse": warehouse,
        "product": product,
        "link": link,
    }


def _planned_payload(world: dict[str, Any], lines: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "supplier_id": world["supplier"]["id"],
        "warehouse_id": world["warehouse"]["id"],
        "notes": "Replenishment proposal",
        "lines": lines,
    }


def _create_planned_ok(
    client: TestClient, world: dict[str, Any], lines: list[dict[str, Any]]
) -> dict[str, Any]:
    response = client.post(
        PLANNED_POS, json=_planned_payload(world, lines), headers=idempotency_headers()
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _get_planned(client: TestClient, planned_po_id: str) -> dict[str, Any]:
    response = client.get(f"{PLANNED_POS}/{planned_po_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _release(client: TestClient, planned_po_id: str) -> Any:
    return client.post(f"{PLANNED_POS}/{planned_po_id}/release", headers=idempotency_headers())


def _release_ok(client: TestClient, planned_po_id: str) -> dict[str, Any]:
    response = _release(client, planned_po_id)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _auto_approve(client: TestClient, session: Session, planned_po_id: str) -> dict[str, Any]:
    """Submit with the approval threshold raised above the value (chunk A)."""
    from app.domains.identity.models import ApprovalThreshold

    session.expire_all()
    threshold_row = session.execute(
        select(ApprovalThreshold).where(ApprovalThreshold.document_type == "PLANNED_PURCHASE_ORDER")
    ).scalar_one()
    original = threshold_row.threshold
    threshold_row.threshold = Decimal("999999.0000")
    session.commit()
    try:
        response = client.post(
            f"{PLANNED_POS}/{planned_po_id}/submit",
            json={"reason": "Replenishment needed."},
            headers=idempotency_headers(),
        )
        assert response.status_code == 200, response.text
        body: dict[str, Any] = response.json()
        assert body["status"] == "APPROVED", body
        return body
    finally:
        session.expire_all()
        row = session.execute(
            select(ApprovalThreshold).where(
                ApprovalThreshold.document_type == "PLANNED_PURCHASE_ORDER"
            )
        ).scalar_one()
        row.threshold = original
        session.commit()
        session.expire_all()


def _sign_out(client: TestClient) -> None:
    assert client.post("/api/v1/auth/sign-out").status_code == 204


def _po_count_for_planned(session: Session, planned_po_id: str) -> int:
    session.expire_all()
    rows = (
        session.execute(
            select(PurchaseOrder).where(PurchaseOrder.planned_po_id == uuid.UUID(planned_po_id))
        )
        .scalars()
        .all()
    )
    return len(rows)


def _on_order(session: Session, world: dict[str, Any]) -> Decimal:
    session.expire_all()
    link = session.get(ProductWarehouse, uuid.UUID(world["link"]["id"]))
    assert link is not None
    return dec(link.on_order_qty)


def _insert_suggestion(
    session: Session,
    *,
    product_id: str,
    warehouse_id: str,
    supplier_id: str | None,
    status: str = "OPEN",
    recommended_qty: str | None = "10",
    lead_time_days: int | None = None,
    suppression_reason: str | None = None,
) -> ReorderSuggestion:
    row = ReorderSuggestion(
        product_id=uuid.UUID(product_id),
        warehouse_id=uuid.UUID(warehouse_id),
        supplier_id=uuid.UUID(supplier_id) if supplier_id is not None else None,
        status=status,
        suppression_reason=suppression_reason,
        sellable_on_hand=Decimal("0"),
        allocated=Decimal("0"),
        backordered=Decimal("0"),
        committed=Decimal("0"),
        on_order=Decimal("0"),
        inventory_position=Decimal("0"),
        rop_used=Decimal("5"),
        safety_stock=Decimal("0"),
        moq=Decimal("0"),
        order_multiple=None,
        lead_time_days=lead_time_days,
        recommended_qty=Decimal(recommended_qty) if recommended_qty is not None else None,
        horizon_as_at=date.today(),
        version=1,
        generated_by="system",
        created_by="system",
        updated_by="system",
    )
    session.add(row)
    session.commit()
    session.expire_all()
    return row


def _insert_item_supplier(
    session: Session,
    *,
    product_id: str,
    supplier_id: str,
    lead_time_days: int | None,
    unit_cost: str | None,
) -> ItemSupplier:
    row = ItemSupplier(
        product_id=uuid.UUID(product_id),
        supplier_id=uuid.UUID(supplier_id),
        lead_time_days=lead_time_days,
        unit_cost=Decimal(unit_cost) if unit_cost is not None else None,
        is_default=True,
        is_active=True,
        version=1,
        created_by="system",
        updated_by="system",
    )
    session.add(row)
    session.commit()
    session.expire_all()
    return row


# ---------------------------------------------------------------------------
# Release
# ---------------------------------------------------------------------------


def test_P2I_12_release_requires_approval(
    admin_client: TestClient,
    masterdata_client: TestClient,
    masterdata_session: Session,
    platform_engine: Engine,
) -> None:
    world = _world(admin_client, "RELREQ")
    created = _create_planned_ok(
        admin_client,
        world,
        [
            {
                "product_id": world["product"]["id"],
                "quantity": "10",
                "required_date": "2027-01-20",
                "estimated_unit_cost": "12.5000",
            }
        ],
    )
    # DRAFT cannot be released.
    draft_release = _release(admin_client, created["id"])
    assert draft_release.status_code == 422, draft_release.text

    # PENDING (submitted, awaiting a decision) cannot be released either.
    submitted = admin_client.post(
        f"{PLANNED_POS}/{created['id']}/submit",
        json={"reason": "Replenishment needed."},
        headers=idempotency_headers(),
    )
    assert submitted.status_code == 200, submitted.text
    assert submitted.json()["status"] == "DRAFT"
    pending_release = _release(admin_client, created["id"])
    assert pending_release.status_code == 422, pending_release.text

    # Respined to APPROVED through the real decide flow, release works.
    create_user(masterdata_session, login="rel-sup", password=PASSWORD, role_codes=["SUPERVISOR"])
    _sign_out(admin_client)
    sign_in(masterdata_client, platform_engine, "rel-sup", PASSWORD)
    reauthenticate(masterdata_client, platform_engine, "rel-sup", PASSWORD)
    decided = masterdata_client.post(
        f"{PLANNED_POS}/{created['id']}/decide",
        json={"decision": "APPROVED", "reason": "Checked against demand."},
        headers=idempotency_headers(),
    )
    assert decided.status_code == 200, decided.text
    assert decided.json()["status"] == "APPROVED"

    _sign_out(masterdata_client)
    sign_in(masterdata_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    released = _release_ok(masterdata_client, created["id"])
    assert released["status"] == 20
    assert _get_planned(masterdata_client, created["id"])["status"] == "ORDERED"


def test_P2I_12_release_creates_one_po_at_20_entered(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "REL20")
    # Lead-chain end for the dateless line: item_supplier absent, link lead 5.
    patch_policy_ok(
        admin_client,
        link_id=world["link"]["id"],
        version=world["link"]["version"],
        payload={
            "planning_method": "MANUAL",
            "reorder_point": "50",
            "safety_stock": "0",
            "moq": "0",
            "lead_time_days": 5,
        },
    )
    created = _create_planned_ok(
        admin_client,
        world,
        [
            {
                "product_id": world["product"]["id"],
                "quantity": "10",
                "required_date": "2027-02-01",
                "estimated_unit_cost": "12.5000",
            },
            {
                "product_id": world["product"]["id"],
                "quantity": "4",
                "estimated_unit_cost": "0",
            },
        ],
    )
    _auto_approve(admin_client, masterdata_session, created["id"])

    released = _release_ok(admin_client, created["id"])
    assert released["status"] == 20
    assert released["status_label"] == "Entered"
    assert released["document_number"].startswith("PO-")
    assert released["reference"] == created["document_number"]
    assert released["supplier_id"] == world["supplier"]["id"]
    assert released["warehouse_id"] == world["warehouse"]["id"]
    assert len(released["lines"]) == 2
    first, second = released["lines"]
    assert dec(first["quantity"]) == Decimal("10")
    assert dec(first["unit_cost"]) == Decimal("12.5000")
    assert first["expected_date"] == "2027-02-01"
    assert dec(second["quantity"]) == Decimal("4")
    assert dec(second["unit_cost"]) == Decimal("0")
    assert second["expected_date"] == (date.today() + timedelta(days=5)).isoformat()
    # Net 125.00 + 0, VAT 20% on the priced line only.
    assert dec(released["line_net_total"]) == Decimal("125.0000")
    assert dec(released["line_vat_total"]) == Decimal("25.0000")
    assert dec(released["grand_total"]) == Decimal("150.0000")
    assert _po_count_for_planned(masterdata_session, created["id"]) == 1


def test_P2I_12_release_links_both_records(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "RELLNK")
    created = _create_planned_ok(
        admin_client,
        world,
        [{"product_id": world["product"]["id"], "quantity": "3", "estimated_unit_cost": "2.0000"}],
    )
    _auto_approve(admin_client, masterdata_session, created["id"])
    released = _release_ok(admin_client, created["id"])

    masterdata_session.expire_all()
    planned = masterdata_session.get(PlannedPurchaseOrder, uuid.UUID(created["id"]))
    assert planned is not None
    assert planned.status == "ORDERED"
    assert str(planned.released_po_id) == released["id"]
    po = masterdata_session.get(PurchaseOrder, uuid.UUID(released["id"]))
    assert po is not None
    assert str(po.planned_po_id) == created["id"]

    # Both links are UNIQUE: a second PO cannot claim the planned PO...
    other_po = PurchaseOrder(
        document_type="PURCHASE_ORDER",
        document_number="PO-LINK-DUP-1",
        status=20,
        order_date=date.today(),
        planned_po_id=planned.id,
        created_by="system",
        updated_by="system",
    )
    masterdata_session.add(other_po)
    try:
        masterdata_session.flush()
        raise AssertionError("duplicate planned_po_id on purchase_order must fail")
    except IntegrityError:
        masterdata_session.rollback()
    # ...and a second planned PO cannot claim the same released PO.
    masterdata_session.expire_all()
    second_planned = PlannedPurchaseOrder(
        document_type="PLANNED_PURCHASE_ORDER",
        document_number="PPO-LINK-DUP-1",
        status="ORDERED",
        version=1,
        currency_code="GBP",
        supplier_id=planned.supplier_id,
        warehouse_id=planned.warehouse_id,
        released_po_id=po.id,
        created_by="system",
        updated_by="system",
    )
    masterdata_session.add(second_planned)
    try:
        masterdata_session.flush()
        raise AssertionError("duplicate released_po_id on planned_purchase_order must fail")
    except IntegrityError:
        masterdata_session.rollback()
    masterdata_session.expire_all()


def test_P2I_12_release_is_idempotent(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "RELIDEM")
    created = _create_planned_ok(
        admin_client,
        world,
        [{"product_id": world["product"]["id"], "quantity": "6", "estimated_unit_cost": "1.0000"}],
    )
    _auto_approve(admin_client, masterdata_session, created["id"])

    first = _release_ok(admin_client, created["id"])
    # Second release under a NEW idempotency key returns the same PO.
    second = _release_ok(admin_client, created["id"])
    assert second["id"] == first["id"]
    assert second["document_number"] == first["document_number"]
    assert _po_count_for_planned(masterdata_session, created["id"]) == 1
    assert _get_planned(admin_client, created["id"])["status"] == "ORDERED"


def test_P2I_14_on_order_not_changed_by_release(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "RELONO")
    created = _create_planned_ok(
        admin_client,
        world,
        [{"product_id": world["product"]["id"], "quantity": "8", "estimated_unit_cost": "3.0000"}],
    )
    _auto_approve(admin_client, masterdata_session, created["id"])
    assert _on_order(masterdata_session, world) == Decimal("0")

    released = _release_ok(admin_client, created["id"])
    assert _on_order(masterdata_session, world) == Decimal("0")

    confirmed = admin_client.post(
        f"/api/v1/purchase-orders/{released['id']}/confirm",
        json={},
        headers=idempotency_headers(),
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["status"] == 30
    assert _on_order(masterdata_session, world) == Decimal("8")


def test_X_27_released_po_line_references_planned_po_line(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "RELX27")
    created = _create_planned_ok(
        admin_client,
        world,
        [{"product_id": world["product"]["id"], "quantity": "2", "estimated_unit_cost": "4.0000"}],
    )
    _auto_approve(admin_client, masterdata_session, created["id"])
    released = _release_ok(admin_client, created["id"])

    planned_line_id = created["lines"][0]["id"]
    line = released["lines"][0]
    assert line["source_document_type"] == "PLANNED_PURCHASE_ORDER"
    assert line["source_document_id"] == created["id"]
    assert line["source_line_id"] == planned_line_id


def test_P2P_06_po_in_10_planned_cannot_be_released(
    admin_client: TestClient, masterdata_session: Session, app: FastAPI
) -> None:
    world = _world(admin_client, "REL10")
    created = _create_planned_ok(
        admin_client,
        world,
        [{"product_id": world["product"]["id"], "quantity": "2", "estimated_unit_cost": "4.0000"}],
    )
    _auto_approve(admin_client, masterdata_session, created["id"])
    released = _release_ok(admin_client, created["id"])

    # A real purchase order id is not a planned PO: release 404s.
    response = _release(admin_client, released["id"])
    assert response.status_code == 404, response.text

    # And there is no release route on purchase-orders at all.
    paths = app.openapi()["paths"]
    assert not any(
        path.startswith("/api/v1/purchase-orders") and path.endswith("/release") for path in paths
    )
    assert "/api/v1/planning/planned-pos/{planned_po_id}/release" in paths


def test_P2P_06_cancelled_po_does_not_reopen_planned_po(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "RELCAN")
    created = _create_planned_ok(
        admin_client,
        world,
        [{"product_id": world["product"]["id"], "quantity": "2", "estimated_unit_cost": "4.0000"}],
    )
    _auto_approve(admin_client, masterdata_session, created["id"])
    released = _release_ok(admin_client, created["id"])

    cancelled = admin_client.post(
        f"/api/v1/purchase-orders/{released['id']}/cancel",
        json={"reason": "Supplier cannot fulfil."},
        headers=idempotency_headers(),
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == 99

    planned = _get_planned(admin_client, created["id"])
    assert planned["status"] == "ORDERED"
    assert planned["released_po_id"] == released["id"]


def test_source_stamp_survives_po_patch(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "STAMP")
    created = _create_planned_ok(
        admin_client,
        world,
        [{"product_id": world["product"]["id"], "quantity": "10", "estimated_unit_cost": "5.0000"}],
    )
    _auto_approve(admin_client, masterdata_session, created["id"])
    released = _release_ok(admin_client, created["id"])
    line = released["lines"][0]
    stamps = {
        "source_document_type": line["source_document_type"],
        "source_document_id": line["source_document_id"],
        "source_line_id": line["source_line_id"],
    }
    assert stamps["source_document_type"] == "PLANNED_PURCHASE_ORDER"

    def _patch_po(payload_line: dict[str, Any]) -> Any:
        # Wholesale replacement recreates line rows, so echo the CURRENT id.
        current = admin_client.get(f"/api/v1/purchase-orders/{released['id']}")
        assert current.status_code == 200, current.text
        payload_line = {**payload_line, "id": current.json()["lines"][0]["id"]}
        return admin_client.patch(
            f"/api/v1/purchase-orders/{released['id']}",
            json={"lines": [payload_line]},
            headers={
                **idempotency_headers(),
                "If-Match": f'"{current.json()["version"]}"',
            },
        )

    base_line = {
        "product_id": world["product"]["id"],
        "quantity": "11",
        "unit_cost": "5.0000",
        "expected_date": line["expected_date"],
    }
    # Qty PATCH without source fields (the PO screen shape): stamps survive.
    patched = _patch_po(base_line)
    assert patched.status_code == 200, patched.text
    patched_line = patched.json()["lines"][0]
    assert dec(patched_line["quantity"]) == Decimal("11")
    assert patched_line["source_document_type"] == stamps["source_document_type"]
    assert patched_line["source_document_id"] == stamps["source_document_id"]
    assert patched_line["source_line_id"] == stamps["source_line_id"]

    # Attempting to change the stamps rejects with 422 and changes nothing.
    bad = _patch_po(
        {
            **base_line,
            "quantity": "12",
            "source_document_type": "SOMETHING_ELSE",
            "source_document_id": "00000000-0000-0000-0000-000000000000",
            "source_line_id": "00000000-0000-0000-0000-000000000001",
        }
    )
    assert bad.status_code == 422, bad.text
    after = admin_client.get(f"/api/v1/purchase-orders/{released['id']}").json()
    assert dec(after["lines"][0]["quantity"]) == Decimal("11")
    assert after["lines"][0]["source_line_id"] == stamps["source_line_id"]

    # Supplying the matching stamps verbatim is accepted.
    matching = _patch_po({**base_line, "quantity": "13", **stamps})
    assert matching.status_code == 200, matching.text
    assert dec(matching.json()["lines"][0]["quantity"]) == Decimal("13")
    assert matching.json()["lines"][0]["source_line_id"] == stamps["source_line_id"]


def test_concurrent_double_release_creates_exactly_one_po(
    admin_client: TestClient, masterdata_session: Session, platform_engine: Engine
) -> None:
    world = _world(admin_client, "RELCONC")
    created = _create_planned_ok(
        admin_client,
        world,
        [{"product_id": world["product"]["id"], "quantity": "5", "estimated_unit_cost": "2.0000"}],
    )
    _auto_approve(admin_client, masterdata_session, created["id"])
    planned_id = uuid.UUID(created["id"])

    barrier = threading.Barrier(2)
    lock = threading.Lock()
    po_ids: list[str] = []
    errors: list[str] = []

    def worker(tag: str) -> None:
        try:
            with Session(platform_engine, expire_on_commit=False) as session:
                barrier.wait(timeout=15)
                try:
                    po = PlannedPoService(session).release(
                        "admin", planned_id, request_id=f"conc-{tag}"
                    )
                    session.commit()
                except AppError as exc:
                    session.rollback()
                    with lock:
                        errors.append(f"app:{exc.status_code}:{exc.message}")
                    return
                with lock:
                    po_ids.append(str(po.id))
        except BaseException as exc:  # pragma: no cover - surfaced below
            with lock:
                errors.append(f"unexpected:{type(exc).__name__}:{exc}")

    threads = [threading.Thread(target=worker, args=(str(i),)) for i in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)

    assert not [thread.is_alive() for thread in threads if thread.is_alive()]
    assert not [e for e in errors if e.startswith("unexpected:")], errors
    # One winner; the loser either got the same PO or a clean AppError.
    assert po_ids, errors
    assert len(set(po_ids)) == 1
    assert _po_count_for_planned(masterdata_session, created["id"]) == 1
    planned = _get_planned(admin_client, created["id"])
    assert planned["status"] == "ORDERED"
    assert planned["released_po_id"] == po_ids[0]


# ---------------------------------------------------------------------------
# Conversion
# ---------------------------------------------------------------------------


def test_convert_groups_by_supplier_and_warehouse(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "CONVG")
    supplier_b = create_supplier(admin_client, code="SUP-CONVG-B", vat_code_id=world["vat"]["id"])
    product2 = create_product(
        client=admin_client,
        uom_id=world["uom"]["id"],
        sku="SKU-CONVG-2",
        vat_code_id=world["vat"]["id"],
    )
    product3 = create_product(
        client=admin_client,
        uom_id=world["uom"]["id"],
        sku="SKU-CONVG-3",
        vat_code_id=world["vat"]["id"],
    )
    link2 = link_product(
        admin_client, product_id=product2["id"], warehouse_id=world["warehouse"]["id"]
    )
    # Link lead 99 must lose to the item_supplier lead (chain order).
    patch_policy_ok(
        admin_client,
        link_id=link2["id"],
        version=link2["version"],
        payload={
            "planning_method": "MANUAL",
            "reorder_point": "50",
            "safety_stock": "0",
            "moq": "0",
            "lead_time_days": 99,
        },
    )
    link3 = link_product(
        admin_client, product_id=product3["id"], warehouse_id=world["warehouse"]["id"]
    )
    patch_policy_ok(
        admin_client,
        link_id=link3["id"],
        version=link3["version"],
        payload={
            "planning_method": "MANUAL",
            "reorder_point": "50",
            "safety_stock": "0",
            "moq": "0",
            "lead_time_days": 2,
        },
    )
    _insert_item_supplier(
        masterdata_session,
        product_id=product2["id"],
        supplier_id=world["supplier"]["id"],
        lead_time_days=7,
        unit_cost="9.5000",
    )
    today = date.today()
    s1 = _insert_suggestion(
        masterdata_session,
        product_id=world["product"]["id"],
        warehouse_id=world["warehouse"]["id"],
        supplier_id=world["supplier"]["id"],
        recommended_qty="12",
        lead_time_days=4,
    )
    s2 = _insert_suggestion(
        masterdata_session,
        product_id=product2["id"],
        warehouse_id=world["warehouse"]["id"],
        supplier_id=world["supplier"]["id"],
        status="REVIEWED",
        recommended_qty="3",
        lead_time_days=None,
    )
    s3 = _insert_suggestion(
        masterdata_session,
        product_id=product3["id"],
        warehouse_id=world["warehouse"]["id"],
        supplier_id=supplier_b["id"],
        recommended_qty="5",
        lead_time_days=None,
    )

    response = admin_client.post(
        f"{SUGGESTIONS}/convert",
        json={"suggestion_ids": [str(s1.id), str(s2.id), str(s3.id)]},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    groups = response.json()["planned_purchase_orders"]
    assert len(groups) == 2
    by_supplier = {g["supplier_id"]: g for g in groups}
    group_a = by_supplier[world["supplier"]["id"]]
    group_b = by_supplier[supplier_b["id"]]
    assert group_a["warehouse_id"] == world["warehouse"]["id"]
    assert group_a["line_count"] == 2
    assert set(group_a["suggestion_ids"]) == {str(s1.id), str(s2.id)}
    assert group_b["line_count"] == 1
    assert group_b["suggestion_ids"] == [str(s3.id)]

    planned_a = _get_planned(admin_client, group_a["id"])
    assert planned_a["status"] == "DRAFT"
    lines_a = {line["source_suggestion_id"]: line for line in planned_a["lines"]}
    assert dec(lines_a[str(s1.id)]["quantity"]) == Decimal("12")
    assert lines_a[str(s1.id)]["required_date"] == (today + timedelta(days=4)).isoformat()
    assert lines_a[str(s1.id)]["estimated_unit_cost"] is None
    assert dec(lines_a[str(s2.id)]["quantity"]) == Decimal("3")
    assert lines_a[str(s2.id)]["required_date"] == (today + timedelta(days=7)).isoformat()
    assert dec(lines_a[str(s2.id)]["estimated_unit_cost"]) == Decimal("9.5000")

    planned_b = _get_planned(admin_client, group_b["id"])
    assert planned_b["status"] == "DRAFT"
    line_b = planned_b["lines"][0]
    assert line_b["source_suggestion_id"] == str(s3.id)
    assert line_b["required_date"] == (today + timedelta(days=2)).isoformat()
    assert line_b["estimated_unit_cost"] is None

    masterdata_session.expire_all()
    for suggestion, group in ((s1, group_a), (s2, group_a), (s3, group_b)):
        row = masterdata_session.get(ReorderSuggestion, suggestion.id)
        assert row is not None
        assert row.status == "CONVERTED"
        assert str(row.planned_po_id) == group["id"]
        assert row.version == 2


def test_convert_rejects_ineligible_batch_atomically(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "CONVAT")
    ok = _insert_suggestion(
        masterdata_session,
        product_id=world["product"]["id"],
        warehouse_id=world["warehouse"]["id"],
        supplier_id=world["supplier"]["id"],
        recommended_qty="5",
    )
    product2 = create_product(
        client=admin_client,
        uom_id=world["uom"]["id"],
        sku="SKU-CONVAT-2",
        vat_code_id=world["vat"]["id"],
    )
    suppressed = _insert_suggestion(
        masterdata_session,
        product_id=product2["id"],
        warehouse_id=world["warehouse"]["id"],
        supplier_id=world["supplier"]["id"],
        status="SUPPRESSED",
        suppression_reason="OPEN_PO_COVERS_GAP",
        recommended_qty="5",
    )

    response = admin_client.post(
        f"{SUGGESTIONS}/convert",
        json={"suggestion_ids": [str(ok.id), str(suppressed.id)]},
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text
    details = response.json()["error"]["details"]
    assert str(suppressed.id) in details["ineligible_suggestion_ids"]

    masterdata_session.expire_all()
    assert masterdata_session.execute(select(PlannedPurchaseOrder)).scalars().all() == []
    ok_row = masterdata_session.get(ReorderSuggestion, ok.id)
    assert ok_row is not None
    assert ok_row.status == "OPEN"
    assert ok_row.planned_po_id is None


def test_convert_excludes_no_supplier_and_zero_qty(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "CONVEX")
    no_supplier = _insert_suggestion(
        masterdata_session,
        product_id=world["product"]["id"],
        warehouse_id=world["warehouse"]["id"],
        supplier_id=None,
        recommended_qty="5",
    )
    product2 = create_product(
        client=admin_client,
        uom_id=world["uom"]["id"],
        sku="SKU-CONVEX-2",
        vat_code_id=world["vat"]["id"],
    )
    zero_qty = _insert_suggestion(
        masterdata_session,
        product_id=product2["id"],
        warehouse_id=world["warehouse"]["id"],
        supplier_id=world["supplier"]["id"],
        recommended_qty="0",
    )

    response = admin_client.post(
        f"{SUGGESTIONS}/convert",
        json={"suggestion_ids": [str(no_supplier.id), str(zero_qty.id)]},
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text
    ineligible = response.json()["error"]["details"]["ineligible_suggestion_ids"]
    assert set(ineligible) == {str(no_supplier.id), str(zero_qty.id)}

    masterdata_session.expire_all()
    assert masterdata_session.execute(select(PlannedPurchaseOrder)).scalars().all() == []


def test_convert_partial_group(admin_client: TestClient, masterdata_session: Session) -> None:
    world = _world(admin_client, "CONVPG")
    product2 = create_product(
        client=admin_client,
        uom_id=world["uom"]["id"],
        sku="SKU-CONVPG-2",
        vat_code_id=world["vat"]["id"],
    )
    picked = _insert_suggestion(
        masterdata_session,
        product_id=world["product"]["id"],
        warehouse_id=world["warehouse"]["id"],
        supplier_id=world["supplier"]["id"],
        recommended_qty="6",
    )
    untouched = _insert_suggestion(
        masterdata_session,
        product_id=product2["id"],
        warehouse_id=world["warehouse"]["id"],
        supplier_id=world["supplier"]["id"],
        recommended_qty="9",
    )

    response = admin_client.post(
        f"{SUGGESTIONS}/convert",
        json={"suggestion_ids": [str(picked.id)]},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    groups = response.json()["planned_purchase_orders"]
    assert len(groups) == 1
    assert groups[0]["line_count"] == 1
    assert groups[0]["suggestion_ids"] == [str(picked.id)]

    masterdata_session.expire_all()
    picked_row = masterdata_session.get(ReorderSuggestion, picked.id)
    assert picked_row is not None
    assert picked_row.status == "CONVERTED"
    assert str(picked_row.planned_po_id) == groups[0]["id"]
    other_row = masterdata_session.get(ReorderSuggestion, untouched.id)
    assert other_row is not None
    assert other_row.status == "OPEN"
    assert other_row.planned_po_id is None


# ---------------------------------------------------------------------------
# Prices (feature 41, SIT-03/SIT-04)
# ---------------------------------------------------------------------------


def _agree_price(client: TestClient, world: dict[str, Any], price: str) -> dict[str, Any]:
    response = client.post(
        "/api/v1/supplier-items",
        json={
            "product_id": world["product"]["id"],
            "supplier_id": world["supplier"]["id"],
            "unit_cost": price,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def test_SIT_03_release_without_a_price_is_refused(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "NOPRICE")
    created = _create_planned_ok(
        admin_client, world, [{"product_id": world["product"]["id"], "quantity": "3"}]
    )
    assert created["lines"][0]["estimated_unit_cost"] is None
    _auto_approve(admin_client, masterdata_session, created["id"])

    refused = _release(admin_client, created["id"])
    assert refused.status_code == 422
    assert refused.json()["error"]["details"] == {
        "field": "unit_cost",
        "line": 1,
        "reason": "no_price",
    }
    assert _get_planned(admin_client, created["id"])["status"] == "APPROVED"

    # A price agreed since then is enough.
    _agree_price(admin_client, world, "4.1000")
    line = _release_ok(admin_client, created["id"])["lines"][0]
    assert (dec(line["unit_cost"]), line["price_source"]) == (Decimal("4.1"), "SUPPLIER_ITEM")


def test_SIT_04_release_keeps_the_approved_price_and_its_source(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    world = _world(admin_client, "KEEPSRC")
    item = _agree_price(admin_client, world, "4.1000")
    product_id = world["product"]["id"]
    created = _create_planned_ok(
        admin_client,
        world,
        [
            {"product_id": product_id, "quantity": "3"},
            {"product_id": product_id, "quantity": "2", "estimated_unit_cost": "3.9000"},
        ],
    )
    _auto_approve(admin_client, masterdata_session, created["id"])
    changed = admin_client.patch(
        f"/api/v1/supplier-items/{item['id']}",
        json={"unit_cost": "9.0000"},
        headers={**idempotency_headers(), "If-Match": f'"{item["version"]}"'},
    )
    assert changed.status_code == 200, changed.text

    lines = _release_ok(admin_client, created["id"])["lines"]
    assert [(dec(line["unit_cost"]), line["price_source"]) for line in lines] == [
        (Decimal("4.1"), "SUPPLIER_ITEM"),
        (Decimal("3.9"), "TYPED"),
    ]


def test_SIT_03_changing_a_planned_orders_supplier_finds_prices_again(
    admin_client: TestClient,
) -> None:
    world = _world(admin_client, "NEWSUP")
    _agree_price(admin_client, world, "4.1000")
    other = create_supplier(admin_client, code="SUP-OTHER")
    _agree_price(admin_client, {**world, "supplier": other}, "5.0000")
    product_id = world["product"]["id"]
    created = _create_planned_ok(
        admin_client,
        world,
        [
            {"product_id": product_id, "quantity": "3"},
            {"product_id": product_id, "quantity": "2", "estimated_unit_cost": "3.9000"},
        ],
    )

    moved = admin_client.patch(
        f"{PLANNED_POS}/{created['id']}",
        json={"supplier_id": other["id"]},
        headers={**idempotency_headers(), "If-Match": f'"{created["version"]}"'},
    )
    assert moved.status_code == 200, moved.text
    assert [
        (dec(line["estimated_unit_cost"]), line["price_source"]) for line in moved.json()["lines"]
    ] == [(Decimal("5"), "SUPPLIER_ITEM"), (Decimal("3.9"), "TYPED")]


def test_SIT_04_removing_a_planned_line_leaves_the_others_their_own_price(
    admin_client: TestClient,
) -> None:
    world = _world(admin_client, "REMOVE")
    _agree_price(admin_client, world, "4.1000")
    product_id = world["product"]["id"]
    created = _create_planned_ok(
        admin_client,
        world,
        [
            {"product_id": product_id, "quantity": "2", "estimated_unit_cost": "3.9000"},
            {"product_id": product_id, "quantity": "3"},
        ],
    )

    saved = admin_client.patch(
        f"{PLANNED_POS}/{created['id']}",
        json={
            "lines": [
                {"id": created["lines"][1]["id"], "product_id": product_id, "quantity": "3"},
                {"product_id": product_id, "quantity": "1"},
            ]
        },
        headers={**idempotency_headers(), "If-Match": f'"{created["version"]}"'},
    )
    assert saved.status_code == 200, saved.text
    assert [
        (dec(line["estimated_unit_cost"]), line["price_source"]) for line in saved.json()["lines"]
    ] == [(Decimal("4.1"), "SUPPLIER_ITEM")] * 2
