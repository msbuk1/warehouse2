"""Feature 19 chunk A: planned PO foundation (P2I-12/13, approvals, suppression)."""

from __future__ import annotations

import threading
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.domains.identity.approvals import ApprovalService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import Approval, ApprovalThreshold
from app.domains.identity.service import UserService
from app.domains.planning.models import PlannedPurchaseOrder
from app.domains.planning.planned_pos import DbPlannedPoSuppressor, PlannedPoService
from app.domains.platform.models import AuditEvent, OutboxMessage
from app.domains.purchasing.orders.models import PurchaseOrder
from app.tests.identity.conftest import create_user, reauthenticate, sign_in
from app.tests.masterdata_helpers import (
    create_product,
    create_supplier,
    create_uom,
    create_warehouse,
    idempotency_headers,
)
from app.tests.planning.helpers import (
    generate_suggestions,
    link_product,
    list_suggestions,
    make_location,
    patch_policy_ok,
    set_balance,
)

PASSWORD = "password-123456"
PLANNED_POS = "/api/v1/planning/planned-pos"


def _sign_out(client: TestClient) -> None:
    assert client.post("/api/v1/auth/sign-out").status_code == 204


def _sign_in_as(client: TestClient, session: Session, engine: Any, login: str, role: str) -> Any:
    user = create_user(session, login=login, password=PASSWORD, role_codes=[role])
    sign_in(client, engine, login, PASSWORD)
    return user


def _setup(client: TestClient, *, suffix: str) -> dict[str, Any]:
    uom = create_uom(client)
    supplier = create_supplier(client, code=f"SUP-{suffix}")
    warehouse = create_warehouse(client, code=f"WH-{suffix}")
    product = create_product(client, uom_id=uom["id"], sku=f"SKU-{suffix}")
    return {"uom": uom, "supplier": supplier, "warehouse": warehouse, "product": product}


def _payload(
    setup: dict[str, Any],
    lines: list[dict[str, Any]] | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "supplier_id": setup["supplier"]["id"],
        "warehouse_id": setup["warehouse"]["id"],
        "notes": "Replenishment proposal",
        "requested_date": "2027-01-15",
        "lines": lines
        or [
            {
                "product_id": setup["product"]["id"],
                "quantity": "10",
                "required_date": "2027-01-20",
                "estimated_unit_cost": "12.5000",
            }
        ],
    }
    payload.update(overrides)
    return payload


def _create_ok(client: TestClient, payload: dict[str, Any]) -> dict[str, Any]:
    response = client.post(PLANNED_POS, json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _submit(client: TestClient, planned_po_id: str) -> Any:
    return client.post(
        f"{PLANNED_POS}/{planned_po_id}/submit",
        json={"reason": "Replenishment needed."},
        headers=idempotency_headers(),
    )


def _decide(client: TestClient, planned_po_id: str, decision: str) -> Any:
    return client.post(
        f"{PLANNED_POS}/{planned_po_id}/decide",
        json={"decision": decision, "reason": "Checked against demand."},
        headers=idempotency_headers(),
    )


def _get(client: TestClient, planned_po_id: str) -> dict[str, Any]:
    response = client.get(f"{PLANNED_POS}/{planned_po_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _patch(client: TestClient, planned_po_id: str, version: int, payload: dict[str, Any]) -> Any:
    return client.patch(
        f"{PLANNED_POS}/{planned_po_id}",
        json=payload,
        headers={**idempotency_headers(), "If-Match": f'"{version}"'},
    )


def test_P2I_12_planned_po_is_separate_from_purchase_order(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    setup = _setup(admin_client, suffix="SEP")
    created = _create_ok(admin_client, _payload(setup))
    assert created["document_type"] == "PLANNED_PURCHASE_ORDER"
    assert created["document_number"].startswith("PPO-")
    assert created["status"] == "DRAFT"
    assert created["released_po_id"] is None
    assert len(created["lines"]) == 1

    masterdata_session.expire_all()
    assert masterdata_session.execute(select(PurchaseOrder)).scalars().all() == []
    planned = masterdata_session.get(PlannedPurchaseOrder, uuid.UUID(created["id"]))
    assert planned is not None
    assert planned.document_type == "PLANNED_PURCHASE_ORDER"
    assert planned.status == "DRAFT"


def test_P2I_12_planned_po_status_flow(
    admin_client: TestClient,
    masterdata_client: TestClient,
    masterdata_session: Session,
    platform_engine: Any,
) -> None:
    setup = _setup(admin_client, suffix="FLOW")
    _sign_out(admin_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "ppo-ops", "OPERATIONS")
    created = _create_ok(masterdata_client, _payload(setup))
    submitted = _submit(masterdata_client, created["id"])
    assert submitted.status_code == 200, submitted.text
    assert submitted.json()["status"] == "DRAFT"
    assert submitted.json()["approval_id"] is not None

    _sign_out(masterdata_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "ppo-sup", "SUPERVISOR")
    reauthenticate(masterdata_client, platform_engine, "ppo-sup", PASSWORD)
    decided = _decide(masterdata_client, created["id"], "APPROVED")
    assert decided.status_code == 200, decided.text
    assert decided.json()["status"] == "APPROVED"
    assert _get(masterdata_client, created["id"])["status"] == "APPROVED"

    # Rejection leaves the proposal in DRAFT.
    _sign_out(masterdata_client)
    sign_in(masterdata_client, platform_engine, "ppo-ops", PASSWORD)
    second = _create_ok(masterdata_client, _payload(setup, notes="Second proposal"))
    assert _submit(masterdata_client, second["id"]).status_code == 200
    _sign_out(masterdata_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "ppo-sup2", "SUPERVISOR")
    reauthenticate(masterdata_client, platform_engine, "ppo-sup2", PASSWORD)
    rejected = _decide(masterdata_client, second["id"], "REJECTED")
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["status"] == "DRAFT"
    assert _get(masterdata_client, second["id"])["status"] == "DRAFT"


def test_P2I_13_planned_po_has_header_and_lines_only(admin_client: TestClient) -> None:
    setup = _setup(admin_client, suffix="HDR")
    created = _create_ok(admin_client, _payload(setup))
    assert "product_id" not in created
    assert "quantity" not in created
    assert created["supplier_id"] == setup["supplier"]["id"]
    assert created["warehouse_id"] == setup["warehouse"]["id"]
    line = created["lines"][0]
    assert line["product_id"] == setup["product"]["id"]
    assert Decimal(str(line["quantity"])) == Decimal("10")
    assert line["required_date"] == "2027-01-20"
    assert Decimal(str(line["estimated_unit_cost"])) == Decimal("12.5000")


def test_P2I_13_multi_product_planned_po_shares_supplier_and_warehouse(
    admin_client: TestClient,
) -> None:
    setup = _setup(admin_client, suffix="MULTI")
    other = create_product(admin_client, uom_id=setup["uom"]["id"], sku="SKU-MULTI-B")
    created = _create_ok(
        admin_client,
        _payload(
            setup,
            lines=[
                {"product_id": setup["product"]["id"], "quantity": "5"},
                {"product_id": other["id"], "quantity": "7"},
            ],
        ),
    )
    assert created["supplier_id"] == setup["supplier"]["id"]
    assert created["warehouse_id"] == setup["warehouse"]["id"]
    assert [line["line_number"] for line in created["lines"]] == [1, 2]
    assert {line["product_id"] for line in created["lines"]} == {
        setup["product"]["id"],
        other["id"],
    }


def test_submit_creates_approval_and_blocks_edit_while_pending(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    setup = _setup(admin_client, suffix="PEND")
    created = _create_ok(admin_client, _payload(setup))

    patched = _patch(
        admin_client,
        created["id"],
        created["version"],
        {
            "notes": "Updated notes",
            "lines": [
                {
                    "product_id": setup["product"]["id"],
                    "quantity": "25",
                    "estimated_unit_cost": "3.0000",
                }
            ],
        },
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["notes"] == "Updated notes"
    assert Decimal(str(patched.json()["lines"][0]["quantity"])) == Decimal("25")
    version = patched.json()["version"]

    submitted = _submit(admin_client, created["id"])
    assert submitted.status_code == 200, submitted.text
    assert submitted.json()["approval_id"] is not None

    masterdata_session.expire_all()
    approval = masterdata_session.get(Approval, uuid.UUID(submitted.json()["approval_id"]))
    assert approval is not None
    assert approval.status == "PENDING"
    assert approval.document_type == "PLANNED_PURCHASE_ORDER"
    assert approval.document_id == created["id"]

    blocked = _patch(
        admin_client,
        created["id"],
        submitted.json()["version"],
        {"notes": "Too late"},
    )
    assert blocked.status_code == 409, blocked.text
    _ = version


def test_lazy_sync_after_direct_approval_decide(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    setup = _setup(admin_client, suffix="LAZY")
    created = _create_ok(admin_client, _payload(setup))
    submitted = _submit(admin_client, created["id"])
    assert submitted.status_code == 200, submitted.text
    approval_id = submitted.json()["approval_id"]

    supervisor = create_user(
        masterdata_session,
        login="lazy-sup",
        password=PASSWORD,
        role_codes=["SUPERVISOR"],
    )
    masterdata_session.expire_all()
    access = UserService(masterdata_session, get_settings()).effective_access(supervisor.id)
    actor = ActorContext(
        user_id=supervisor.id,
        login=supervisor.login,
        display_name=supervisor.display_name,
        roles=access.roles,
        permissions=access.permissions,
        explicit_permissions=access.explicit_permissions,
        reauthenticated_at=datetime.now(UTC),
    )
    ApprovalService(masterdata_session, get_settings()).decide(
        actor=actor,
        approval_id=uuid.UUID(approval_id),
        decision="APPROVED",
        reason="Decided directly through the approval service.",
    )
    masterdata_session.expire_all()
    # The planned PO itself was not touched by the direct decide...
    planned = masterdata_session.get(PlannedPurchaseOrder, uuid.UUID(created["id"]))
    assert planned is not None
    assert planned.status == "DRAFT"
    # ...until a read lazy-syncs it.
    refreshed = _get(admin_client, created["id"])
    assert refreshed["status"] == "APPROVED"


def test_P2I_12_concurrent_list_sync_after_direct_approval_decides_once(
    admin_client: TestClient, masterdata_session: Session, platform_engine: Engine
) -> None:
    setup = _setup(admin_client, suffix="CONCSYNC")
    created = _create_ok(admin_client, _payload(setup))
    submitted = _submit(admin_client, created["id"])
    assert submitted.status_code == 200, submitted.text
    approval_id = submitted.json()["approval_id"]
    version_before = submitted.json()["version"]

    supervisor = create_user(
        masterdata_session,
        login="concsync-sup",
        password=PASSWORD,
        role_codes=["SUPERVISOR"],
    )
    masterdata_session.expire_all()
    access = UserService(masterdata_session, get_settings()).effective_access(supervisor.id)
    actor = ActorContext(
        user_id=supervisor.id,
        login=supervisor.login,
        display_name=supervisor.display_name,
        roles=access.roles,
        permissions=access.permissions,
        explicit_permissions=access.explicit_permissions,
        reauthenticated_at=datetime.now(UTC),
    )
    ApprovalService(masterdata_session, get_settings()).decide(
        actor=actor,
        approval_id=uuid.UUID(approval_id),
        decision="APPROVED",
        reason="Decided directly through the approval service.",
    )
    masterdata_session.expire_all()
    planned_id = uuid.UUID(created["id"])
    planned = masterdata_session.get(PlannedPurchaseOrder, planned_id)
    assert planned is not None
    assert planned.status == "DRAFT"
    assert planned.synced_approval_id is None

    supplier_id = uuid.UUID(setup["supplier"]["id"])
    barrier = threading.Barrier(4)
    lock = threading.Lock()
    statuses: list[str] = []
    errors: list[str] = []

    def worker() -> None:
        try:
            with Session(platform_engine, expire_on_commit=False) as session:
                barrier.wait(timeout=15)
                rows, _total, changed = PlannedPoService(session).list_and_sync(
                    offset=0, limit=50, supplier_id=supplier_id
                )
                row_statuses = [row.status for row in rows]
                if changed:
                    session.commit()
                else:
                    session.rollback()
                with lock:
                    statuses.extend(row_statuses)
        except BaseException as exc:  # pragma: no cover - surfaced below
            with lock:
                errors.append(f"unexpected:{type(exc).__name__}:{exc}")

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)

    assert not [thread.is_alive() for thread in threads if thread.is_alive()]
    assert errors == []
    assert statuses == ["APPROVED"] * 4

    masterdata_session.expire_all()
    planned = masterdata_session.get(PlannedPurchaseOrder, planned_id)
    assert planned is not None
    assert planned.status == "APPROVED"
    assert planned.synced_approval_id == uuid.UUID(approval_id)
    assert planned.version == version_before + 1

    dedup_key = f"planned-po-approved:{planned_id}:{approval_id}"
    outbox_rows = (
        masterdata_session.execute(
            select(OutboxMessage).where(OutboxMessage.deduplication_key == dedup_key)
        )
        .scalars()
        .all()
    )
    assert len(outbox_rows) == 1

    audit_rows = (
        masterdata_session.execute(
            select(AuditEvent).where(
                AuditEvent.action == "planning.planned_po_approved",
                AuditEvent.entity_id == str(planned_id),
            )
        )
        .scalars()
        .all()
    )
    assert len(audit_rows) == 1


def test_auto_approve_when_threshold_raised_above_value(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    setup = _setup(admin_client, suffix="AUTO")
    created = _create_ok(admin_client, _payload(setup))
    masterdata_session.expire_all()
    threshold_row = masterdata_session.execute(
        select(ApprovalThreshold).where(ApprovalThreshold.document_type == "PLANNED_PURCHASE_ORDER")
    ).scalar_one()
    original = threshold_row.threshold
    threshold_row.threshold = Decimal("999999.0000")
    masterdata_session.commit()
    try:
        submitted = _submit(admin_client, created["id"])
        assert submitted.status_code == 200, submitted.text
        assert submitted.json()["status"] == "APPROVED"
        assert submitted.json()["approval_id"] is None
    finally:
        masterdata_session.expire_all()
        row = masterdata_session.execute(
            select(ApprovalThreshold).where(
                ApprovalThreshold.document_type == "PLANNED_PURCHASE_ORDER"
            )
        ).scalar_one()
        row.threshold = original
        masterdata_session.commit()
    masterdata_session.expire_all()
    approvals = (
        masterdata_session.execute(select(Approval).where(Approval.document_id == created["id"]))
        .scalars()
        .all()
    )
    assert approvals == []


def test_cancel_while_pending_conflicts(admin_client: TestClient) -> None:
    setup = _setup(admin_client, suffix="CPEND")
    created = _create_ok(admin_client, _payload(setup))
    assert _submit(admin_client, created["id"]).status_code == 200
    cancelled = admin_client.post(
        f"{PLANNED_POS}/{created['id']}/cancel",
        json={"reason": "No longer needed."},
        headers=idempotency_headers(),
    )
    assert cancelled.status_code == 409, cancelled.text


def test_cancel_from_approved_ok_and_sync_does_not_resurrect(
    admin_client: TestClient,
    masterdata_client: TestClient,
    masterdata_session: Session,
    platform_engine: Any,
) -> None:
    setup = _setup(admin_client, suffix="CANAP")
    _sign_out(admin_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "can-ops", "OPERATIONS")
    created = _create_ok(masterdata_client, _payload(setup))
    assert _submit(masterdata_client, created["id"]).status_code == 200
    _sign_out(masterdata_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "can-sup", "SUPERVISOR")
    reauthenticate(masterdata_client, platform_engine, "can-sup", PASSWORD)
    assert _decide(masterdata_client, created["id"], "APPROVED").status_code == 200

    _sign_out(masterdata_client)
    sign_in(masterdata_client, platform_engine, "can-ops", PASSWORD)

    cancelled = masterdata_client.post(
        f"{PLANNED_POS}/{created['id']}/cancel",
        json={"reason": "Supplier cannot fulfil."},
        headers=idempotency_headers(),
    )
    assert cancelled.status_code == 200, cancelled.text
    body = cancelled.json()
    assert body["status"] == "CANCELLED"
    assert body["cancel_reason"] == "Supplier cannot fulfil."
    assert body["cancelled_by"] == "can-ops"
    assert body["cancelled_at"] is not None
    assert _get(masterdata_client, created["id"])["status"] == "CANCELLED"


def test_X_17_planned_po_decide_over_http_without_fresh_reauthentication(
    admin_client: TestClient,
    masterdata_client: TestClient,
    masterdata_session: Session,
    platform_engine: Any,
) -> None:
    setup = _setup(admin_client, suffix="X17DEC")
    _sign_out(admin_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "x17-ops", "OPERATIONS")
    first = _create_ok(masterdata_client, _payload(setup))
    assert _submit(masterdata_client, first["id"]).status_code == 200
    second = _create_ok(masterdata_client, _payload(setup))
    assert _submit(masterdata_client, second["id"]).status_code == 200

    # Signed in but never re-authenticated: the decision still succeeds.
    _sign_out(masterdata_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "x17-sup", "SUPERVISOR")
    decided = _decide(masterdata_client, first["id"], "APPROVED")
    assert decided.status_code == 200, decided.text
    assert decided.json()["status"] == "APPROVED"

    # The permission refusal still applies over HTTP.
    _sign_out(masterdata_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "x17-fin", "FINANCE")
    denied = _decide(masterdata_client, second["id"], "APPROVED")
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "forbidden"


def test_planned_po_permission_matrix(
    admin_client: TestClient,
    masterdata_client: TestClient,
    masterdata_session: Session,
    platform_engine: Any,
) -> None:
    setup = _setup(admin_client, suffix="PERM")
    created = _create_ok(admin_client, _payload(setup))

    # FINANCE: view only.
    _sign_out(admin_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "ppo-fin", "FINANCE")
    assert masterdata_client.get(PLANNED_POS).status_code == 200
    assert masterdata_client.get(f"{PLANNED_POS}/{created['id']}").status_code == 200
    denied_create = masterdata_client.post(
        PLANNED_POS, json=_payload(setup), headers=idempotency_headers()
    )
    assert denied_create.status_code == 403, denied_create.text

    # SUPERVISOR: view (decide coverage is in the flow test).
    _sign_out(masterdata_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "perm-sup", "SUPERVISOR")
    assert masterdata_client.get(f"{PLANNED_POS}/{created['id']}").status_code == 200
    denied_patch = masterdata_client.patch(
        f"{PLANNED_POS}/{created['id']}",
        json={"notes": "Nope"},
        headers={**idempotency_headers(), "If-Match": f'"{created["version"]}"'},
    )
    assert denied_patch.status_code == 403, denied_patch.text

    # OPERATIONS second user may decide (release scope + approvals:decide);
    # segregation of duties only blocks deciding your own proposal.
    _sign_out(masterdata_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "ops-creator", "OPERATIONS")
    own = _create_ok(masterdata_client, _payload(setup, notes="Matrix proposal"))
    assert _submit(masterdata_client, own["id"]).status_code == 200
    _sign_out(masterdata_client)
    _sign_in_as(masterdata_client, masterdata_session, platform_engine, "ops-decider", "OPERATIONS")
    reauthenticate(masterdata_client, platform_engine, "ops-decider", PASSWORD)
    decided = _decide(masterdata_client, own["id"], "APPROVED")
    assert decided.status_code == 200, decided.text
    assert decided.json()["status"] == "APPROVED"


def test_suppressor_real_adapter_and_http_generation(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    setup = _setup(admin_client, suffix="SUPP")
    product = setup["product"]
    warehouse = setup["warehouse"]
    link = link_product(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])
    patch_policy_ok(
        admin_client,
        link_id=link["id"],
        version=link["version"],
        payload={
            "planning_method": "MANUAL",
            "reorder_point": "50",
            "safety_stock": "0",
            "moq": "0",
            "lead_time_days": 3,
        },
    )
    location = make_location(admin_client, warehouse_id=warehouse["id"], code="L-SUPP")
    set_balance(
        masterdata_session,
        product_id=product["id"],
        location_id=location["id"],
        on_hand="10",
    )

    created = _create_ok(admin_client, _payload(setup))
    summary = generate_suggestions(admin_client, {"warehouse_id": warehouse["id"]})
    assert summary["suppressed"] == 1
    assert summary["open"] == 0
    rows = [
        row
        for row in list_suggestions(
            admin_client, {"warehouse_id": warehouse["id"], "page_size": 100}
        )
        if row["product_id"] == product["id"]
    ]
    assert rows[0]["status"] == "SUPPRESSED"
    assert rows[0]["suppression_reason"] == "PLANNED_PO_ACTIVE"

    masterdata_session.expire_all()
    suppressor = DbPlannedPoSuppressor(masterdata_session)
    product_uuid = uuid.UUID(product["id"])
    warehouse_uuid = uuid.UUID(warehouse["id"])
    supplier_uuid = uuid.UUID(setup["supplier"]["id"])
    assert suppressor(product_uuid, warehouse_uuid, supplier_uuid) is True

    # Once ORDERED (released), a planned PO no longer suppresses.
    po = PurchaseOrder(
        document_type="PURCHASE_ORDER",
        document_number="PO-SUPP-ORDERED-1",
        status=20,
        order_date=datetime.now(UTC).date(),
        created_by="system",
        updated_by="system",
    )
    masterdata_session.add(po)
    masterdata_session.flush()
    planned = masterdata_session.get(PlannedPurchaseOrder, uuid.UUID(created["id"]))
    assert planned is not None
    planned.released_po_id = po.id
    planned.status = "ORDERED"
    masterdata_session.commit()
    masterdata_session.expire_all()
    assert suppressor(product_uuid, warehouse_uuid, supplier_uuid) is False


def test_create_rejects_quantity_beyond_uom_precision(admin_client: TestClient) -> None:
    setup = _setup(admin_client, suffix="PREC")
    response = admin_client.post(
        PLANNED_POS,
        json=_payload(
            setup,
            lines=[{"product_id": setup["product"]["id"], "quantity": "1.5"}],
        ),
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text
