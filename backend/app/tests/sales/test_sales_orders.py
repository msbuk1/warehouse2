"""Sales order tests (feature 15: O2C-01..06, O2C-16, O2C-17, O2C-24, GLD-08, X-28).

Covers strict vs Planned creation, numbering, required-date defaulting,
snapshots, server totals, acknowledgment (credit/hold gates, allocation port,
shortfall tolerance), non-stock lines, header charges, dimensions, the
acknowledged-edit guard, cancel/close-short, permissions, ETag/idempotency
and the attachments existence checker. 40/60/70 transitions belong to
features 16/17 and are only modelled here (status codes + line counters).
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Sequence
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.finance.dimensions.services import DimensionRegistry
from app.domains.finance.ledger.models import CompanyAccountingSetting
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.partners.models import Customer
from app.domains.platform.models import AuditEvent, OutboxMessage
from app.domains.sales.orders.credit import (
    CREDIT_OVERRIDE_PERMISSION,
    CreditService,
    StubCreditExposurePort,
)
from app.domains.sales.orders.models import SalesOrder
from app.domains.sales.orders.ports import (
    AllocationLineResult,
    AllocationOutcome,
    AllocationRequestLine,
)
from app.domains.sales.orders.services import SalesOrderService
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_customer,
    create_payment_term,
    create_product,
    create_uom,
    create_warehouse,
    ensure_product_type,
    idempotency_headers,
)

PASSWORD = "so-test-password-123"


def dec(value: Any) -> Decimal:
    return Decimal(str(value))


def today_iso() -> str:
    return date.today().isoformat()


# ---------------------------------------------------------------------------
# Recording allocation port (service-level tests)
# ---------------------------------------------------------------------------


class RecordingPort:
    """Fake feature-16 allocator: allocates the full request (or nothing)."""

    def __init__(self, *, allocate_full: bool = True) -> None:
        self.allocate_full = allocate_full
        self.allocate_calls: list[tuple[uuid.UUID, tuple[AllocationRequestLine, ...]]] = []
        self.release_calls: list[tuple[uuid.UUID, tuple[AllocationRequestLine, ...]]] = []

    def allocate_for_order(
        self, *, sales_order_id: uuid.UUID, lines: Sequence[AllocationRequestLine]
    ) -> AllocationOutcome:
        recorded = tuple(lines)
        self.allocate_calls.append((sales_order_id, recorded))
        return AllocationOutcome(
            results=tuple(
                AllocationLineResult(
                    line_id=line.line_id,
                    line_number=line.line_number,
                    requested_quantity=line.quantity,
                    allocated_quantity=line.quantity if self.allocate_full else Decimal("0"),
                )
                for line in recorded
            )
        )

    def release_for_order(
        self, *, sales_order_id: uuid.UUID, lines: Sequence[AllocationRequestLine]
    ) -> AllocationOutcome:
        recorded = tuple(lines)
        self.release_calls.append((sales_order_id, recorded))
        return AllocationOutcome(
            results=tuple(
                AllocationLineResult(
                    line_id=line.line_id,
                    line_number=line.line_number,
                    requested_quantity=line.quantity,
                    allocated_quantity=Decimal("0"),
                )
                for line in recorded
            )
        )


def _actor(session: Session, permissions: frozenset[str]) -> ActorContext:
    user = session.execute(select(AppUser).where(AppUser.login == "admin")).scalar_one()
    return ActorContext(
        user_id=user.id,
        login="admin",
        display_name="Admin",
        permissions=permissions,
    )


# ---------------------------------------------------------------------------
# Fixture builders
# ---------------------------------------------------------------------------


def make_vat(
    client: TestClient,
    *,
    code: str = "SAL20",
    rate: str = "20.0000",
    applies_to: str = "SALES",
    is_active: bool = True,
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/vat-codes",
        json={
            "code": code,
            "name": f"VAT {code}",
            "category": "standard",
            "applies_to": applies_to,
            "is_active": is_active,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    vat_code: dict[str, Any] = response.json()
    if rate is not None:
        rate_response = client.post(
            f"/api/v1/vat-codes/{vat_code['id']}/rates",
            json={"rate_pct": rate},
            headers=idempotency_headers(),
        )
        assert rate_response.status_code == 201, rate_response.text
    return vat_code


def make_product(
    client: TestClient,
    *,
    sku: str = "SKU-001",
    uom_id: str | None = None,
    type_code: str = "STOCK",
    **overrides: Any,
) -> dict[str, Any]:
    if uom_id is None:
        existing = client.get("/api/v1/uoms", params={"filter": "code:EA"})
        rows = existing.json()["data"]
        uom_id = rows[0]["id"] if rows else create_uom(client)["id"]
    overrides.setdefault("type_id", ensure_product_type(client, code=type_code)["id"])
    return create_product(client, uom_id=uom_id, sku=sku, **overrides)


def make_customer(client: TestClient, **overrides: Any) -> dict[str, Any]:
    return create_customer(client, **overrides)


def world(client: TestClient, **customer_overrides: Any) -> dict[str, Any]:
    """Standard VAT/customer/warehouse/product set (no stock link needed in 15)."""
    vat = make_vat(client)
    term = create_payment_term(client)
    customer_fields: dict[str, Any] = {
        "vat_code_id": vat["id"],
        "payment_term_id": term["id"],
        "credit_limit": "100000.0000",
        "address_line1": "1 High Street",
        "city": "Townsworth",
        "postcode": "AB1 2CD",
        "country_code": "GB",
    }
    customer_fields.update(customer_overrides)
    customer = make_customer(client, **customer_fields)
    warehouse = create_warehouse(client)
    product = make_product(
        client,
        vat_code_id=vat["id"],
        retail_price="10.0000",
        gross_weight_kg="2.000",
        unit_volume_m3="0.500",
    )
    service_product = make_product(
        client,
        sku="SVC-001",
        type_code="SERVICE",
        vat_code_id=vat["id"],
        retail_price="50.0000",
    )
    charge_product = make_product(
        client,
        sku="CHG-001",
        type_code="CHARGE",
        vat_code_id=vat["id"],
        retail_price="5.0000",
    )
    return {
        "vat": vat,
        "term": term,
        "customer": customer,
        "warehouse": warehouse,
        "product": product,
        "service_product": service_product,
        "charge_product": charge_product,
    }


def line_payload(product_id: str, **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {"product_id": product_id, "quantity": "5"}
    payload.update(overrides)
    return payload


def create_so(client: TestClient, payload: dict[str, Any]) -> dict[str, Any]:
    response = client.post("/api/v1/sales-orders", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def standard_so(client: TestClient, w: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "customer_id": w["customer"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "lines": [line_payload(w["product"]["id"])],
    }
    payload.update(overrides)
    return create_so(client, payload)


def get_so(client: TestClient, so_id: str) -> dict[str, Any]:
    response = client.get(f"/api/v1/sales-orders/{so_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def patch_so(
    client: TestClient,
    so_id: str,
    payload: dict[str, Any],
    *,
    etag: str | None = None,
) -> Any:
    headers = idempotency_headers()
    if etag is not None:
        headers["If-Match"] = etag
    return client.patch(f"/api/v1/sales-orders/{so_id}", json=payload, headers=headers)


def patch_ok(client: TestClient, so_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    current = get_so(client, so_id)
    response = patch_so(client, so_id, payload, etag=f'"{current["version"]}"')
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def command(
    client: TestClient, so_id: str, name: str, payload: dict[str, Any] | None = None
) -> Any:
    return client.post(
        f"/api/v1/sales-orders/{so_id}/{name}",
        json=payload if payload is not None else {},
        headers=idempotency_headers(),
    )


def make_charge_definition(
    client: TestClient,
    *,
    code: str = "DEL-001",
    basis: str = "FLAT",
    applies_per: str = "ORDER",
    rate: str = "5.0000",
    vat_code_id: str | None = None,
    side: str = "SALES",
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "code": code,
        "side": side,
        "basis": basis,
        "applies_per": applies_per,
        "rate": rate,
        "account_role": "SALES_REVENUE" if side == "SALES" else "PURCHASE_EXPENSE",
    }
    if vat_code_id is not None:
        payload["vat_code_id"] = vat_code_id
    response = client.post(
        "/api/v1/charge-definitions", json=payload, headers=idempotency_headers()
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


# ---------------------------------------------------------------------------
# O2C-01 / O2C-02 strict creation; Planned 10 may be incomplete
# ---------------------------------------------------------------------------


def test_O2C_01_order_requires_active_customer_and_lines(admin_client: TestClient) -> None:
    w = world(admin_client)
    inactive = make_customer(admin_client, code="CUS-OLD", is_active=False)
    on_hold = make_customer(admin_client, code="CUS-HOLD", credit_hold=True)

    def post(payload: dict[str, Any]) -> Any:
        return admin_client.post(
            "/api/v1/sales-orders", json=payload, headers=idempotency_headers()
        )

    base = {
        "customer_id": w["customer"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "lines": [line_payload(w["product"]["id"])],
    }
    # Inactive and blocked (credit-hold) customers cannot receive new orders.
    assert post({**base, "customer_id": inactive["id"]}).status_code == 422
    assert post({**base, "customer_id": on_hold["id"]}).status_code == 422
    # Missing customer / warehouse / lines are rejected at Entered.
    assert post({**base, "customer_id": None}).status_code == 422
    assert post({**base, "warehouse_id": None}).status_code == 422
    assert post({**base, "lines": []}).status_code == 422
    # Positive quantities only (schema-level).
    assert (
        post({**base, "lines": [line_payload(w["product"]["id"], quantity="0")]}).status_code == 422
    )
    assert (
        post({**base, "lines": [line_payload(w["product"]["id"], quantity="-1")]}).status_code
        == 422
    )
    # Inactive warehouse rejected.
    inactive_wh = create_warehouse(admin_client, code="WH-OLD", is_active=False)
    assert post({**base, "warehouse_id": inactive_wh["id"]}).status_code == 422
    # Unknown product rejected.
    assert post({**base, "lines": [line_payload(str(uuid.uuid4()))]}).status_code == 422

    order = standard_so(admin_client, w)
    assert order["status"] == 20
    assert order["status_label"] == "Entered"


def test_O2C_02_inactive_or_blocked_customer_cannot_receive_orders(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    blocked = make_customer(admin_client, code="CUS-BLK", credit_hold=True)
    response = admin_client.post(
        "/api/v1/sales-orders",
        json={
            "customer_id": blocked["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"])],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422
    assert "credit hold" in response.json()["error"]["message"]

    # Planned (10) may reference the blocked customer as work-in-progress...
    planned = create_so(
        admin_client,
        {
            "initial_status": 10,
            "customer_id": blocked["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"])],
        },
    )
    assert planned["status"] == 10
    # ...but entering it re-runs the strict gate.
    assert command(admin_client, planned["id"], "enter").status_code == 422


def test_planned_10_may_be_incomplete_and_enter_plan_roundtrip(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    planned = create_so(admin_client, {"initial_status": 10})
    assert planned["status"] == 10
    assert planned["customer_id"] is None
    assert planned["required_date"] is None
    assert planned["lines"] == []

    # Enter refuses the incomplete order.
    assert command(admin_client, planned["id"], "enter").status_code == 422

    patched = patch_ok(
        admin_client,
        planned["id"],
        {
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "required_date": (date.today() + timedelta(days=3)).isoformat(),
            "lines": [line_payload(w["product"]["id"])],
        },
    )
    assert patched["status"] == 10
    entered = command(admin_client, planned["id"], "enter")
    assert entered.status_code == 200, entered.text
    assert entered.json()["status"] == 20

    back = command(admin_client, planned["id"], "plan")
    assert back.status_code == 200, back.text
    assert back.json()["status"] == 10
    # Plan is only legal from Entered.
    assert command(admin_client, planned["id"], "plan").status_code == 409


# ---------------------------------------------------------------------------
# O2C-03 numbering
# ---------------------------------------------------------------------------


def test_O2C_03_order_number_is_not_reused(admin_client: TestClient) -> None:
    w = world(admin_client)
    first = standard_so(admin_client, w)
    assert re.fullmatch(r"SO-\d{8}-\d+", first["document_number"])
    cancelled = command(admin_client, first["id"], "cancel", {"reason": "Customer withdrew."})
    assert cancelled.status_code == 200, cancelled.text
    second = standard_so(admin_client, w)
    assert second["document_number"] != first["document_number"]
    first_seq = int(first["document_number"].rsplit("-", 1)[1])
    second_seq = int(second["document_number"].rsplit("-", 1)[1])
    assert second_seq == first_seq + 1


# ---------------------------------------------------------------------------
# O2C-04 required date
# ---------------------------------------------------------------------------


def test_O2C_04_required_date_defaults_and_is_required_to_acknowledge(
    admin_client: TestClient, so_session: Session
) -> None:
    w = world(admin_client)
    # Default: today + sales_leadtime_days (seeded default 5).
    order = standard_so(admin_client, w)
    expected = (date.today() + timedelta(days=5)).isoformat()
    assert order["required_date"] == expected

    # The configured lead time drives the default.
    row = so_session.get(CompanyAccountingSetting, 1)
    assert row is not None
    row.sales_leadtime_days = 9
    so_session.commit()
    try:
        order9 = standard_so(admin_client, w)
        assert order9["required_date"] == (date.today() + timedelta(days=9)).isoformat()
    finally:
        row.sales_leadtime_days = 5
        so_session.commit()

    # An explicit required date wins.
    explicit = (date.today() + timedelta(days=30)).isoformat()
    assert standard_so(admin_client, w, required_date=explicit)["required_date"] == explicit

    # A Planned order without a date cannot be acknowledged; nor can one whose
    # stored date was cleared behind the service's back.
    planned = create_so(
        admin_client,
        {
            "initial_status": 10,
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"])],
        },
    )
    assert planned["required_date"] is None
    assert command(admin_client, planned["id"], "acknowledge").status_code == 409

    entered = standard_so(admin_client, w)
    stored = so_session.get(SalesOrder, uuid.UUID(entered["id"]))
    assert stored is not None
    stored.required_date = None
    so_session.commit()
    response = command(admin_client, entered["id"], "acknowledge")
    assert response.status_code == 422
    assert "required date" in response.json()["error"]["message"]


# ---------------------------------------------------------------------------
# O2C-05 snapshots; O2C-06 server totals
# ---------------------------------------------------------------------------


def test_O2C_05_line_snapshots_survive_master_data_edit(admin_client: TestClient) -> None:
    w = world(admin_client)
    customer = make_customer(
        admin_client, code="CUS-SNAP", name="Snapshot Customer", vat_code_id=w["vat"]["id"]
    )
    order = standard_so(admin_client, w, customer_id=customer["id"])
    original_description = w["product"]["description"]

    product_view = admin_client.get(f"/api/v1/products/{w['product']['id']}").json()
    response = admin_client.patch(
        f"/api/v1/products/{w['product']['id']}",
        json={"description": "Renamed product", "retail_price": "99.0000"},
        headers={**idempotency_headers(), "If-Match": f'"{product_view["version"]}"'},
    )
    assert response.status_code == 200, response.text
    customer_view = admin_client.get(f"/api/v1/customers/{customer['id']}").json()
    response = admin_client.patch(
        f"/api/v1/customers/{customer['id']}",
        json={"name": "Renamed Customer"},
        headers={**idempotency_headers(), "If-Match": f'"{customer_view["version"]}"'},
    )
    assert response.status_code == 200, response.text
    rate_response = admin_client.post(
        f"/api/v1/vat-codes/{w['vat']['id']}/rates",
        json={"rate_pct": "25.0000", "valid_from": order["order_date"]},
        headers=idempotency_headers(),
    )
    assert rate_response.status_code == 201, rate_response.text

    fetched = get_so(admin_client, order["id"])
    line = fetched["lines"][0]
    assert line["product_description"] == original_description
    assert line["product_sku"] == w["product"]["sku"]
    assert dec(line["unit_price"]) == Decimal("10")
    assert dec(line["vat_rate_pct"]) == Decimal("20")
    assert fetched["customer_name"] == "Snapshot Customer"


def test_O2C_06_totals_are_derived_from_lines(admin_client: TestClient) -> None:
    w = world(admin_client)
    # Resolved retail price 10.0000, explicit 10% discount: net 45.00.
    order = create_so(
        admin_client,
        {
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [
                line_payload(w["product"]["id"], quantity="5", discount_percent="10"),
                line_payload(w["service_product"]["id"], quantity="2"),
            ],
        },
    )
    line1, line2 = order["lines"]
    assert dec(line1["net_amount"]) == Decimal("45.00")
    assert dec(line1["vat_amount"]) == Decimal("9.00")
    assert dec(line1["gross_amount"]) == Decimal("54.00")
    assert dec(line2["net_amount"]) == Decimal("100.00")  # 2 x 50 retail
    assert dec(order["line_net_total"]) == Decimal("145.00")
    assert dec(order["line_vat_total"]) == Decimal("29.00")
    assert dec(order["grand_total"]) == Decimal("174.00")

    # Client-supplied authoritative totals are forbidden outright.
    response = admin_client.post(
        "/api/v1/sales-orders",
        json={
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "grand_total": "1.0000",
            "lines": [line_payload(w["product"]["id"])],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422


def test_due_date_from_payment_terms_and_delivery_defaults(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w, order_date="2026-12-01")
    assert order["due_date"] == "2026-12-31"  # NET30 from world()
    assert order["payment_term_code"] == "NET30"
    # Delivery defaults from the customer postal address (X-33).
    assert order["delivery_address_line1"] == "1 High Street"
    assert order["delivery_city"] == "Townsworth"
    assert order["delivery_postcode"] == "AB1 2CD"
    assert order["delivery_country_code"] == "GB"

    explicit = standard_so(
        admin_client,
        w,
        delivery_address_line1="Unit 9 Logistics Park",
        delivery_city="Deliverton",
        delivery_postcode="DE2 3LI",
    )
    assert explicit["delivery_address_line1"] == "Unit 9 Logistics Park"
    assert explicit["delivery_city"] == "Deliverton"
    # Unsupplied delivery fields still default from the customer.
    assert explicit["delivery_postcode"] == "DE2 3LI"


# ---------------------------------------------------------------------------
# O2C-16 acknowledgment + allocation port
# ---------------------------------------------------------------------------


def test_O2C_16_acknowledgment_sends_confirmation_and_triggers_allocation(
    admin_client: TestClient, so_session: Session
) -> None:
    client = admin_client
    w = world(client)
    order = standard_so(client, w)

    port = RecordingPort()
    service = SalesOrderService(so_session, allocation_port=port)
    actor = _actor(so_session, frozenset({"sales:order:acknowledge"}))
    result = service.acknowledge(actor, uuid.UUID(order["id"]))
    so_session.commit()

    assert result.order.status == 30
    assert result.order.acknowledged_by == "admin"
    assert result.order.acknowledged_at is not None
    # The allocator was triggered exactly once, for the one stock line.
    assert len(port.allocate_calls) == 1
    called_order_id, called_lines = port.allocate_calls[0]
    assert called_order_id == uuid.UUID(order["id"])
    assert [line.line_id for line in called_lines] == [uuid.UUID(order["lines"][0]["id"])]
    assert called_lines[0].quantity == Decimal("5")
    assert result.allocation.allocated_line_count == 1
    assert result.allocation.shortfall_line_count == 0

    fetched = get_so(client, order["id"])
    assert fetched["status"] == 30
    assert fetched["lines"][0]["fulfilment_status"] == "allocated"
    assert dec(fetched["lines"][0]["quantity_allocated"]) == Decimal("5")

    outbox_rows = (
        so_session.execute(
            select(OutboxMessage).where(OutboxMessage.event_type == "SalesOrderAcknowledged")
        )
        .scalars()
        .all()
    )
    assert len(outbox_rows) == 1
    assert outbox_rows[0].payload["document_number"] == order["document_number"]
    audit_rows = (
        so_session.execute(
            select(AuditEvent).where(AuditEvent.action == "sales_order.acknowledged")
        )
        .scalars()
        .all()
    )
    assert len(audit_rows) == 1


def test_O2C_16_shortfall_does_not_block_acknowledgment(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w)
    response = command(admin_client, order["id"], "acknowledge")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == 30
    assert body["acknowledged_by"] == "admin"
    assert body["acknowledged_at"] is not None
    # The default (feature-16) allocator reserves nothing here - this world
    # has posted no stock: full shortfall, no block.
    assert body["allocation_requested_lines"] == 1
    assert body["allocation_allocated_lines"] == 0
    assert body["allocation_shortfall_lines"] == 1
    assert dec(body["credit_exposure"]) <= dec(body["credit_limit"])
    assert body["lines"][0]["fulfilment_status"] == "unfulfilled"

    # Acknowledging again (new idempotency key) is a status conflict.
    assert command(admin_client, order["id"], "acknowledge").status_code == 409


def test_GLD_08_non_stock_line_is_not_allocated(
    admin_client: TestClient, so_session: Session
) -> None:
    client = admin_client
    w = world(client)
    order = create_so(
        client,
        {
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [
                line_payload(w["product"]["id"], quantity="3"),
                line_payload(w["service_product"]["id"], quantity="1"),
                line_payload(w["charge_product"]["id"], quantity="2"),
            ],
        },
    )
    assert len(order["lines"]) == 3  # mixed order is allowed on one header

    port = RecordingPort()
    service = SalesOrderService(so_session, allocation_port=port)
    actor = _actor(so_session, frozenset({"sales:order:acknowledge"}))
    service.acknowledge(actor, uuid.UUID(order["id"]))
    so_session.commit()

    assert len(port.allocate_calls) == 1
    _, called_lines = port.allocate_calls[0]
    assert [line.line_id for line in called_lines] == [uuid.UUID(order["lines"][0]["id"])]

    fetched = get_so(client, order["id"])
    assert fetched["lines"][0]["fulfilment_status"] == "allocated"
    for line in fetched["lines"][1:]:
        assert line["fulfilment_status"] == "unfulfilled"
        assert dec(line["quantity_allocated"]) == Decimal("0")


# ---------------------------------------------------------------------------
# O2C-17 credit
# ---------------------------------------------------------------------------


def test_O2C_17_credit_limit_blocks_confirmation(admin_client: TestClient) -> None:
    w = world(admin_client, credit_limit="10.0000")
    order = standard_so(admin_client, w)  # grand total 60.00
    response = command(admin_client, order["id"], "acknowledge")
    assert response.status_code == 409
    assert "credit" in response.json()["error"]["message"].lower()
    assert get_so(admin_client, order["id"])["status"] == 20

    # Exposure counts already-acknowledged orders: 60 + 60 > 100 limit blocks.
    customer = make_customer(admin_client, code="CUS-LIM", credit_limit="100.0000")
    first = standard_so(admin_client, w, customer_id=customer["id"])
    assert command(admin_client, first["id"], "acknowledge").status_code == 200
    second = standard_so(admin_client, w, customer_id=customer["id"])
    blocked = command(admin_client, second["id"], "acknowledge")
    assert blocked.status_code == 409


def test_O2C_17_override_requires_permission_and_reason(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = world(admin_client, credit_limit="10.0000")
    order = standard_so(admin_client, w)

    # Override attempted with a blank reason -> validation error.
    blank = command(admin_client, order["id"], "acknowledge", {"credit_override_reason": "  "})
    assert blank.status_code == 422

    # A user with acknowledge but without sales:credit:override -> forbidden.
    create_user(
        so_session,
        login="salesrep",
        password=PASSWORD,
        permission_codes=["sales:order:acknowledge", "sales:order:view"],
    )
    sign_in(admin_client, platform_engine, "salesrep", PASSWORD)
    denied = command(
        admin_client, order["id"], "acknowledge", {"credit_override_reason": "Key account."}
    )
    assert denied.status_code == 403
    assert get_so(admin_client, order["id"])["status"] == 20

    # Admin holds the override scope: reason + permission proceeds, audited.
    sign_in(admin_client, platform_engine, "admin", "admin-password-123")
    allowed = command(
        admin_client, order["id"], "acknowledge", {"credit_override_reason": "Payment in transit."}
    )
    assert allowed.status_code == 200, allowed.text
    body = allowed.json()
    assert body["credit_override_used"] is True
    assert body["credit_override_reason"] == "Payment in transit."
    assert dec(body["credit_exposure"]) == Decimal("60.00")

    audit_rows = (
        so_session.execute(
            select(AuditEvent).where(AuditEvent.action == "sales_order.credit_override")
        )
        .scalars()
        .all()
    )
    assert len(audit_rows) == 1
    assert audit_rows[0].reason == "Payment in transit."


def test_warn_only_customer_acknowledges_with_warning(admin_client: TestClient) -> None:
    w = world(admin_client, credit_limit="10.0000", credit_warn_only=True)
    assert w["customer"]["credit_warn_only"] is True
    order = standard_so(admin_client, w)
    response = command(admin_client, order["id"], "acknowledge")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == 30
    assert body["credit_override_used"] is False
    assert body["credit_warning"] is not None
    assert "warn-only" in body["credit_warning"]


def test_credit_service_exposure_formula_with_stub_port(
    admin_client: TestClient, so_session: Session
) -> None:
    w = world(admin_client, credit_limit="100.0000")
    customer = so_session.get(Customer, uuid.UUID(w["customer"]["id"]))
    assert customer is not None

    service = CreditService(
        so_session,
        StubCreditExposurePort(
            unpaid_invoice_balances=Decimal("80"), unapplied_credit=Decimal("30")
        ),
    )
    breakdown = service.exposure(customer)
    assert breakdown.exposure == Decimal("50.00")  # 80 + 0 open - 30
    assert not breakdown.over_limit

    service = CreditService(
        so_session, StubCreditExposurePort(unpaid_invoice_balances=Decimal("150"))
    )
    breakdown = service.exposure(customer)
    assert breakdown.exposure == Decimal("150.00")
    check = service.check(customer)
    assert check.allowed is False
    override = service.check(
        customer,
        permissions=frozenset({CREDIT_OVERRIDE_PERMISSION}),
        override_reason="Discussed with finance.",
    )
    assert override.allowed is True
    assert override.override_used is True


# ---------------------------------------------------------------------------
# O2C-24 customer hold
# ---------------------------------------------------------------------------


def test_O2C_24_customer_hold_blocks_acknowledgment(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w)
    customer_id = w["customer"]["id"]

    def hold(name: str, payload: dict[str, Any]) -> Any:
        return admin_client.post(
            f"/api/v1/customers/{customer_id}/{name}",
            json=payload,
            headers=idempotency_headers(),
        )

    # A reason is mandatory.
    assert hold("hold", {"reason": "  "}).status_code == 422
    held = hold("hold", {"reason": "Overdue beyond terms."})
    assert held.status_code == 200, held.text
    assert held.json()["credit_hold"] is True
    # Holding twice conflicts.
    assert hold("hold", {"reason": "Again."}).status_code == 409

    blocked = command(admin_client, order["id"], "acknowledge")
    assert blocked.status_code == 409
    assert "credit hold" in blocked.json()["error"]["message"]

    released = hold("unhold", {"reason": "Paid in full."})
    assert released.status_code == 200, released.text
    assert released.json()["credit_hold"] is False
    assert command(admin_client, order["id"], "acknowledge").status_code == 200


# ---------------------------------------------------------------------------
# X-28 header charges
# ---------------------------------------------------------------------------


def test_X_28_sales_order_flat_charge(admin_client: TestClient) -> None:
    w = world(admin_client)
    definition = make_charge_definition(
        admin_client, code="DEL-FLAT", basis="FLAT", rate="5.0000", vat_code_id=w["vat"]["id"]
    )
    order = standard_so(
        admin_client,
        w,
        charges=[{"charge_definition_id": definition["id"]}],
    )
    assert len(order["charges"]) == 1
    charge = order["charges"][0]
    assert charge["basis"] == "FLAT"
    assert dec(charge["basis_quantity"]) == Decimal("1")
    assert dec(charge["amount"]) == Decimal("5.00")
    assert dec(charge["vat_amount"]) == Decimal("1.00")
    assert dec(order["charge_net_total"]) == Decimal("5.00")
    assert dec(order["charge_vat_total"]) == Decimal("1.00")
    # Lines untouched by the charge (it is not a CHARGE product line).
    assert dec(order["grand_total"]) == Decimal("66.00")  # 60 line gross + 6 charge gross


def test_X_28_sales_order_weight_charge(admin_client: TestClient) -> None:
    w = world(admin_client)
    definition = make_charge_definition(
        admin_client,
        code="DEL-WGT",
        basis="WEIGHT",
        rate="1.5000",
        vat_code_id=w["vat"]["id"],
    )
    order = standard_so(
        admin_client,
        w,
        charges=[{"charge_definition_id": definition["id"]}],
    )
    charge = order["charges"][0]
    # 5 units x 2.000 kg gross = 10.000 kg basis; 10 x 1.5000 = 15.00.
    assert dec(charge["basis_quantity"]) == Decimal("10.000")
    assert dec(charge["amount"]) == Decimal("15.00")
    assert dec(charge["vat_amount"]) == Decimal("3.00")
    assert dec(order["grand_total"]) == Decimal("78.00")


def test_X_28_sales_order_charge_override_requires_reason(admin_client: TestClient) -> None:
    w = world(admin_client)
    definition = make_charge_definition(
        admin_client, code="DEL-OVR", basis="FLAT", rate="5.0000", vat_code_id=w["vat"]["id"]
    )
    payload = {
        "customer_id": w["customer"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "lines": [line_payload(w["product"]["id"])],
        "charges": [{"charge_definition_id": definition["id"], "override_amount": "9.0000"}],
    }
    no_reason = admin_client.post(
        "/api/v1/sales-orders", json=payload, headers=idempotency_headers()
    )
    assert no_reason.status_code == 422

    payload["charges"] = [
        {
            "charge_definition_id": definition["id"],
            "override_amount": "9.0000",
            "override_reason": "Customer collects ex works.",
        }
    ]
    created = admin_client.post("/api/v1/sales-orders", json=payload, headers=idempotency_headers())
    assert created.status_code == 201, created.text
    charge = created.json()["charges"][0]
    assert charge["is_overridden"] is True
    assert dec(charge["effective_amount"]) == Decimal("9.00")
    assert charge["override_reason"] == "Customer collects ex works."
    assert dec(created.json()["charge_net_total"]) == Decimal("9.00")

    # A PURCHASE-side definition cannot be used on a sales order.
    purchase_def = make_charge_definition(
        admin_client, code="FRG-PUR", basis="FLAT", rate="5.0000", side="PURCHASE"
    )
    wrong_side = admin_client.post(
        "/api/v1/sales-orders",
        json={
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"])],
            "charges": [{"charge_definition_id": purchase_def["id"]}],
        },
        headers=idempotency_headers(),
    )
    assert wrong_side.status_code == 422


def test_sales_uom_conversion_snapshot_and_charge_basis(admin_client: TestClient) -> None:
    """O2C-38: entered qty is in sales UoM; charge basis uses converted stock qty."""
    vat = make_vat(admin_client)
    customer = make_customer(admin_client, vat_code_id=vat["id"])
    warehouse = create_warehouse(admin_client)
    ea = create_uom(admin_client, code="EA", precision=0)
    case_uom = create_uom(admin_client, code="CASE", precision=0)
    product = make_product(
        admin_client,
        sku="CASE-001",
        uom_id=ea["id"],
        vat_code_id=vat["id"],
        retail_price="120.0000",
        gross_weight_kg="0.500",
        sales_uom_id=case_uom["id"],
        sales_uom_conversion="12",
    )
    definition = make_charge_definition(
        admin_client, code="DEL-CASE", basis="WEIGHT", rate="1.5000", vat_code_id=vat["id"]
    )
    order = create_so(
        admin_client,
        {
            "customer_id": customer["id"],
            "warehouse_id": warehouse["id"],
            "lines": [line_payload(product["id"], quantity="2")],
            "charges": [{"charge_definition_id": definition["id"]}],
        },
    )
    line = order["lines"][0]
    assert line["uom_code"] == "CASE"
    assert line["stock_uom_code"] == "EA"
    assert dec(line["sales_uom_conversion"]) == Decimal("12")
    assert dec(line["quantity"]) == Decimal("2")
    # Basis: 2 cases x 12 x 0.500 kg = 12.000 kg -> 18.00.
    charge = order["charges"][0]
    assert dec(charge["basis_quantity"]) == Decimal("12.000")
    assert dec(charge["amount"]) == Decimal("18.00")


# ---------------------------------------------------------------------------
# Dimensions (06D): defaults customer/product/warehouse; override needs reason
# ---------------------------------------------------------------------------


def _dimension_setup(so_session: Session) -> tuple[Any, dict[str, Any]]:
    registry = DimensionRegistry(so_session)
    dimension = registry.create(actor="system", code="DEPT", name="Department", required_for="NONE")
    values: dict[str, Any] = {}
    for code in ("VAL-P", "VAL-C", "VAL-X"):
        values[code] = registry.create_value(
            actor="system", dimension_id=dimension.id, code=code, name=code
        )
    so_session.commit()
    return dimension, values


def test_dimensions_default_and_override_requires_reason(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    dimension, values = _dimension_setup(so_session)
    registry = DimensionRegistry(so_session)
    w = world(admin_client)
    registry.put_defaults(
        actor="system",
        owner_type="product",
        owner_id=uuid.UUID(w["product"]["id"]),
        defaults=[(dimension.id, values["VAL-P"].id)],
    )
    registry.put_defaults(
        actor="system",
        owner_type="customer",
        owner_id=uuid.UUID(w["customer"]["id"]),
        defaults=[(dimension.id, values["VAL-C"].id)],
    )
    so_session.commit()

    def dim_value(order: dict[str, Any]) -> str:
        entries = order["lines"][0]["dimensions"] or []
        mapping = {e["dimension_id"]: e["value_id"] for e in entries}
        value: str = mapping[str(dimension.id)]
        return value

    # Product default wins over customer (resolution order product->...->customer).
    order = standard_so(admin_client, w)
    assert dim_value(order) == str(values["VAL-P"].id)

    explicit = [{"dimension_id": str(dimension.id), "value_id": str(values["VAL-X"].id)}]
    # Deviation without a reason is rejected even for an admin (has permission).
    payload = {
        "customer_id": w["customer"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "lines": [line_payload(w["product"]["id"], dimensions=explicit)],
    }
    response = admin_client.post(
        "/api/v1/sales-orders", json=payload, headers=idempotency_headers()
    )
    assert response.status_code == 422
    assert "reason" in response.json()["error"]["message"]

    # With a reason (and the override permission) it succeeds and is stored.
    payload["lines"] = [
        line_payload(
            w["product"]["id"],
            dimensions=explicit,
            dimension_override_reason="Project-specific department.",
        )
    ]
    created = admin_client.post("/api/v1/sales-orders", json=payload, headers=idempotency_headers())
    assert created.status_code == 201, created.text
    assert dim_value(created.json()) == str(values["VAL-X"].id)

    # A user without accounting:dimension:override is refused the deviation
    # even with a reason, but may echo the resolved default explicitly.
    create_user(
        so_session,
        login="seller",
        password=PASSWORD,
        permission_codes=["sales:order:create", "sales:order:view"],
    )
    sign_in(admin_client, platform_engine, "seller", PASSWORD)
    response = admin_client.post(
        "/api/v1/sales-orders", json=payload, headers=idempotency_headers()
    )
    assert response.status_code == 403
    same = [{"dimension_id": str(dimension.id), "value_id": str(values["VAL-P"].id)}]
    payload["lines"] = [line_payload(w["product"]["id"], dimensions=same)]
    response = admin_client.post(
        "/api/v1/sales-orders", json=payload, headers=idempotency_headers()
    )
    assert response.status_code == 201, response.text


# ---------------------------------------------------------------------------
# Editing guards, cancel, close-short
# ---------------------------------------------------------------------------


def test_edit_after_acknowledge_guard(admin_client: TestClient, so_session: Session) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w)
    line_id = order["lines"][0]["id"]

    port = RecordingPort()
    service = SalesOrderService(so_session, allocation_port=port)
    actor = _actor(so_session, frozenset({"sales:order:acknowledge"}))
    service.acknowledge(actor, uuid.UUID(order["id"]))
    so_session.commit()

    # Reducing below the allocated quantity (5) is refused at 30...
    response = patch_so(
        admin_client,
        order["id"],
        {"lines": [line_payload(w["product"]["id"], id=line_id, quantity="3")]},
        etag=f'"{get_so(admin_client, order["id"])["version"]}"',
    )
    assert response.status_code == 409
    # ...keeping the quantity is fine and the order stays Acknowledged...
    kept = patch_ok(
        admin_client,
        order["id"],
        {"lines": [line_payload(w["product"]["id"], id=line_id, quantity="5")]},
    )
    assert kept["status"] == 30
    assert dec(kept["lines"][0]["quantity_allocated"]) == Decimal("5")
    # ...and increasing is allowed (lines replace wholesale, so echo the new id).
    grown = patch_ok(
        admin_client,
        order["id"],
        {"lines": [line_payload(w["product"]["id"], id=kept["lines"][0]["id"], quantity="7")]},
    )
    assert grown["status"] == 30

    # From Shipped (60) the order is locked entirely.
    stored = so_session.get(SalesOrder, uuid.UUID(order["id"]))
    assert stored is not None
    stored.status = 60
    so_session.commit()
    locked = patch_so(
        admin_client,
        order["id"],
        {"lines": [line_payload(w["product"]["id"], id=line_id, quantity="7")]},
        etag=f'"{get_so(admin_client, order["id"])["version"]}"',
    )
    assert locked.status_code == 409


def test_cancel_from_acknowledged_releases_allocations(
    admin_client: TestClient, so_session: Session
) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w)
    port = RecordingPort()
    service = SalesOrderService(so_session, allocation_port=port)
    actor = _actor(so_session, frozenset({"sales:order:acknowledge", "sales:order:cancel"}))
    service.acknowledge(actor, uuid.UUID(order["id"]))
    assert len(port.allocate_calls) == 1

    cancelled = service.cancel(actor, uuid.UUID(order["id"]), reason="Customer withdrew.")
    so_session.commit()
    assert cancelled.status == 99
    assert len(port.release_calls) == 1
    _, released = port.release_calls[0]
    assert [line.line_id for line in released] == [uuid.UUID(order["lines"][0]["id"])]
    assert released[0].quantity == Decimal("5")

    fetched = get_so(admin_client, order["id"])
    assert fetched["status"] == 99
    assert dec(fetched["lines"][0]["quantity_allocated"]) == Decimal("0")

    # Cancel needs a reason, and is refused from terminal states.
    assert command(admin_client, order["id"], "cancel", {"reason": " "}).status_code == 422
    assert command(admin_client, order["id"], "cancel", {"reason": "Again."}).status_code == 409


def test_close_short_mixed_order(admin_client: TestClient, so_session: Session) -> None:
    w = world(admin_client)
    order = create_so(
        admin_client,
        {
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [
                line_payload(w["product"]["id"], quantity="4"),
                line_payload(w["service_product"]["id"], quantity="2"),
            ],
        },
    )
    # Close-short before acknowledgment is refused; a reason is mandatory.
    assert (
        command(admin_client, order["id"], "close-short", {"reason": "Too early."}).status_code
        == 409
    )
    assert command(admin_client, order["id"], "acknowledge").status_code == 200
    assert command(admin_client, order["id"], "close-short", {"reason": " "}).status_code == 422

    closed = command(
        admin_client, order["id"], "close-short", {"reason": "Customer accepted short."}
    )
    assert closed.status_code == 200, closed.text
    body = closed.json()
    assert body["status"] == 90
    assert body["closed_by"] == "admin"
    assert dec(body["lines"][0]["quantity_closed"]) == Decimal("4")
    assert dec(body["lines"][1]["quantity_closed"]) == Decimal("2")

    stored = so_session.get(SalesOrder, uuid.UUID(order["id"]))
    assert stored is not None and stored.is_complete is True


def test_acknowledge_requires_entered_status(admin_client: TestClient) -> None:
    w = world(admin_client)
    planned = create_so(admin_client, {"initial_status": 10})
    assert command(admin_client, planned["id"], "acknowledge").status_code == 409
    order = standard_so(admin_client, w)
    assert command(admin_client, order["id"], "acknowledge").status_code == 200
    assert command(admin_client, order["id"], "acknowledge").status_code == 409


# ---------------------------------------------------------------------------
# Permissions, ETag/idempotency, list
# ---------------------------------------------------------------------------


def test_permissions_deny_sales_order_commands(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w)
    create_user(
        so_session, login="viewer15", password=PASSWORD, permission_codes=["sales:order:view"]
    )
    create_user(
        so_session,
        login="acker15",
        password=PASSWORD,
        permission_codes=["sales:order:view", "sales:order:acknowledge"],
    )
    create_user(
        so_session, login="noperm15", password=PASSWORD, permission_codes=["dashboard:view"]
    )

    sign_in(admin_client, platform_engine, "viewer15", PASSWORD)
    assert admin_client.get("/api/v1/sales-orders").status_code == 200
    assert admin_client.get(f"/api/v1/sales-orders/{order['id']}").status_code == 200
    assert (
        admin_client.post(
            "/api/v1/sales-orders",
            json={
                "customer_id": w["customer"]["id"],
                "warehouse_id": w["warehouse"]["id"],
                "lines": [line_payload(w["product"]["id"])],
            },
            headers=idempotency_headers(),
        ).status_code
        == 403
    )
    assert command(admin_client, order["id"], "acknowledge").status_code == 403
    assert command(admin_client, order["id"], "cancel", {"reason": "Nope."}).status_code == 403
    assert (
        patch_so(admin_client, order["id"], {"reference": "Nope."}, etag='"1"').status_code == 403
    )

    sign_in(admin_client, platform_engine, "acker15", PASSWORD)
    assert command(admin_client, order["id"], "acknowledge").status_code == 200
    # Acknowledge permission does not imply cancel.
    assert command(admin_client, order["id"], "cancel", {"reason": "Nope."}).status_code == 403

    sign_in(admin_client, platform_engine, "noperm15", PASSWORD)
    assert admin_client.get("/api/v1/sales-orders").status_code == 403
    assert admin_client.get(f"/api/v1/sales-orders/{order['id']}").status_code == 403


def test_patch_if_match_and_idempotency_replay(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w)
    detail = admin_client.get(f"/api/v1/sales-orders/{order['id']}")
    assert detail.headers.get("etag") == f'"{order["version"]}"'
    assert patch_so(admin_client, order["id"], {"reference": "No etag."}).status_code == 409
    assert (
        patch_so(admin_client, order["id"], {"reference": "Stale."}, etag='"999"').status_code
        == 409
    )
    patched = patch_ok(admin_client, order["id"], {"reference": "Fresh."})
    assert patched["version"] == order["version"] + 1

    payload = {
        "customer_id": w["customer"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "reference": "IDEMP-15",
        "lines": [line_payload(w["product"]["id"])],
    }
    headers = idempotency_headers()
    first = admin_client.post("/api/v1/sales-orders", json=payload, headers=headers)
    assert first.status_code == 201, first.text
    second = admin_client.post("/api/v1/sales-orders", json=payload, headers=headers)
    assert second.status_code == 201, second.text
    assert second.json()["id"] == first.json()["id"]
    listing = admin_client.get("/api/v1/sales-orders", params={"search": "IDEMP-15"}).json()
    assert listing["pagination"]["total"] == 1


def test_list_filters_and_summary(admin_client: TestClient) -> None:
    w = world(admin_client)
    other = make_customer(admin_client, code="CUS-LIST")
    first = standard_so(admin_client, w)
    second = standard_so(admin_client, w, customer_id=other["id"])

    listing = admin_client.get("/api/v1/sales-orders").json()
    assert listing["pagination"]["total"] == 2
    assert listing["summary"]["open_so_count"] == 2
    assert listing["summary"]["open_customer_count"] == 2
    assert dec(listing["summary"]["value_on_order"]) == Decimal("120.00")

    by_customer = admin_client.get(
        "/api/v1/sales-orders", params={"customer_id": other["id"]}
    ).json()
    assert by_customer["pagination"]["total"] == 1
    assert by_customer["data"][0]["id"] == second["id"]

    by_status = admin_client.get("/api/v1/sales-orders", params={"status": 99}).json()
    assert by_status["pagination"]["total"] == 0
    # Invalid status values are rejected.
    assert admin_client.get("/api/v1/sales-orders", params={"status": 25}).status_code == 422
    _ = first


def test_attachments_sales_order_existence_checker(
    admin_client: TestClient, so_session: Session
) -> None:
    from app.domains.platform.attachments.registry import RECORD_TYPES

    definition = RECORD_TYPES["sales_order"]
    assert definition.existence_checker is not None
    assert definition.view_permission == "sales:order:view"
    assert definition.edit_permission == "sales:order:edit"
    w = world(admin_client)
    order = standard_so(admin_client, w)
    assert definition.existence_checker(so_session, order["id"]) is True
    assert definition.existence_checker(so_session, str(uuid.uuid4())) is False
    assert definition.existence_checker(so_session, "not-a-uuid") is False


def test_header_price_list_change_reprices_non_override_lines(admin_client: TestClient) -> None:
    """O2C-11/12: changing the header list reprices resolved lines only."""
    w = world(admin_client)
    price_list = admin_client.post(
        "/api/v1/price-lists",
        json={
            "name": "Trade List",
            "ranges": [
                {
                    "products": [
                        {
                            "product_id": w["product"]["id"],
                            "unit_price": "8.0000",
                            "breaks": [],
                        }
                    ]
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert price_list.status_code == 201, price_list.text
    list_id = price_list.json()["id"]

    order = create_so(
        admin_client,
        {
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [
                line_payload(w["product"]["id"], quantity="2"),
                line_payload(w["product"]["id"], quantity="1", unit_price="9.0000"),
            ],
        },
    )
    assert dec(order["lines"][0]["unit_price"]) == Decimal("10")  # retail fallback
    assert order["lines"][1]["is_price_override"] is True

    repriced = patch_ok(admin_client, order["id"], {"price_list_id": list_id})
    line1, line2 = repriced["lines"]
    assert dec(line1["unit_price"]) == Decimal("8")
    assert line1["price_source"] == "HEADER_PRICE_LIST"
    # The manual override is sticky (O2C-12).
    assert dec(line2["unit_price"]) == Decimal("9")
    assert dec(repriced["line_net_total"]) == Decimal("25.00")  # 2x8 + 1x9

    # A customer-specific price structure is never selectable as a header list.
    structure = admin_client.post(
        "/api/v1/price-lists",
        json={
            "customer_id": w["customer"]["id"],
            "ranges": [{"products": [{"product_id": w["product"]["id"], "unit_price": "5.0000"}]}],
        },
        headers=idempotency_headers(),
    )
    assert structure.status_code == 201, structure.text
    rejected = admin_client.post(
        "/api/v1/sales-orders",
        json={
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "price_list_id": structure.json()["id"],
            "lines": [line_payload(w["product"]["id"])],
        },
        headers=idempotency_headers(),
    )
    assert rejected.status_code == 422, rejected.text
    assert rejected.json()["error"]["details"]["reason"] == "customer_price_list_not_selectable"


def test_list_filter_terms(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w)
    by_filter = admin_client.get(
        "/api/v1/sales-orders", params={"filter": f"customer_id:{w['customer']['id']}"}
    ).json()
    assert by_filter["pagination"]["total"] == 1
    assert by_filter["data"][0]["id"] == order["id"]
    bad_status = admin_client.get("/api/v1/sales-orders", params={"filter": "status:abc"})
    assert bad_status.status_code == 422
    bad_customer = admin_client.get(
        "/api/v1/sales-orders", params={"filter": "customer_id:not-a-uuid"}
    )
    assert bad_customer.status_code == 422


def test_stub_ports_directly() -> None:
    """The default stub adapters: zero balances, full-shortfall allocation."""
    from app.domains.sales.orders.ports import StubSalesAllocationPort

    stub = StubSalesAllocationPort()
    lines = [
        AllocationRequestLine(
            line_id=uuid.uuid4(),
            line_number=1,
            product_id=uuid.uuid4(),
            warehouse_id=uuid.uuid4(),
            quantity=Decimal("5"),
        )
    ]
    outcome = stub.allocate_for_order(sales_order_id=uuid.uuid4(), lines=lines)
    assert outcome.results[0].allocated_quantity == Decimal("0")
    assert outcome.results[0].shortfall_quantity == Decimal("5")
    released = stub.release_for_order(sales_order_id=uuid.uuid4(), lines=lines)
    assert released.results[0].allocated_quantity == Decimal("0")
    assert len(stub.release_calls) == 1

    credit_stub = StubCreditExposurePort()
    assert credit_stub.balances_for(uuid.uuid4()) == (Decimal("0"), Decimal("0"))


# ---------------------------------------------------------------------------
# Copy order (new Planned draft from any source status)
# ---------------------------------------------------------------------------


def test_sales_order_copy_from_acknowledged_creates_planned_draft(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    definition = make_charge_definition(admin_client, vat_code_id=w["vat"]["id"])
    required = (date.today() + timedelta(days=9)).isoformat()
    order = create_so(
        admin_client,
        {
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "order_date": (date.today() - timedelta(days=30)).isoformat(),
            "required_date": required,
            "reference": "COPY-15",
            "lines": [
                line_payload(
                    w["product"]["id"],
                    quantity="5",
                    unit_price="12.5000",
                    discount_percent="10",
                )
            ],
            "charges": [{"charge_definition_id": definition["id"]}],
        },
    )
    assert command(admin_client, order["id"], "acknowledge").status_code == 200
    source = get_so(admin_client, order["id"])

    response = command(admin_client, order["id"], "copy")
    assert response.status_code == 201, response.text
    copied = response.json()
    assert copied["id"] != source["id"]
    assert copied["document_number"] != source["document_number"]
    assert copied["status"] == 10
    assert copied["status_label"] == "Planned"
    assert copied["order_date"] == today_iso()
    assert copied["required_date"] == source["required_date"] == required
    assert copied["due_date"] == source["due_date"]
    assert copied["customer_id"] == source["customer_id"]
    assert copied["warehouse_id"] == source["warehouse_id"]
    assert copied["payment_term_id"] == source["payment_term_id"]
    assert copied["reference"] == "COPY-15"
    assert copied["created_by"] == "admin"
    assert copied["acknowledged_by"] is None
    assert copied["acknowledged_at"] is None

    source_line = source["lines"][0]
    copied_line = copied["lines"][0]
    assert copied_line["id"] != source_line["id"]
    assert copied_line["product_id"] == source_line["product_id"]
    assert dec(copied_line["quantity"]) == dec(source_line["quantity"]) == Decimal("5")
    assert dec(copied_line["unit_price"]) == dec(source_line["unit_price"])
    assert dec(copied_line["discount_percent"]) == dec(source_line["discount_percent"])
    assert copied_line["vat_code_id"] == source_line["vat_code_id"]
    assert dec(copied_line["net_amount"]) == dec(source_line["net_amount"])
    assert copied_line["fulfilment_status"] == "unfulfilled"
    assert dec(copied_line["quantity_allocated"]) == Decimal("0")
    assert dec(copied_line["quantity_fulfilled"]) == Decimal("0")
    assert dec(copied_line["quantity_invoiced"]) == Decimal("0")
    assert dec(copied_line["quantity_invoiced_stock_uom"]) == Decimal("0")
    assert dec(copied_line["quantity_closed"]) == Decimal("0")

    assert len(copied["charges"]) == 1
    assert copied["charges"][0]["id"] != source["charges"][0]["id"]
    assert copied["charges"][0]["charge_definition_id"] == definition["id"]
    assert dec(copied["charges"][0]["amount"]) == dec(source["charges"][0]["amount"])

    totals = (
        "line_net_total",
        "line_vat_total",
        "charge_net_total",
        "charge_vat_total",
        "grand_total",
    )
    for total in totals:
        assert dec(copied[total]) == dec(source[total])

    # The source order is untouched by the copy.
    after = get_so(admin_client, order["id"])
    assert after["status"] == 30
    assert after["version"] == source["version"]
    assert dec(after["lines"][0]["quantity"]) == Decimal("5")
    assert dec(after["grand_total"]) == dec(source["grand_total"])

    assert command(admin_client, str(uuid.uuid4()), "copy").status_code == 404


def test_sales_order_copy_from_cancelled_and_closed_orders(admin_client: TestClient) -> None:
    w = world(admin_client)
    cancelled = standard_so(admin_client, w, reference="COPY-CXL")
    assert (
        command(admin_client, cancelled["id"], "cancel", {"reason": "Withdrawn."}).status_code
        == 200
    )
    copied = command(admin_client, cancelled["id"], "copy")
    assert copied.status_code == 201, copied.text
    body = copied.json()
    assert body["status"] == 10
    assert body["cancelled_by"] is None
    assert dec(body["lines"][0]["quantity"]) == Decimal("5")
    assert dec(body["lines"][0]["quantity_closed"]) == Decimal("0")
    assert get_so(admin_client, cancelled["id"])["status"] == 99

    closed = standard_so(admin_client, w, reference="COPY-CLS")
    assert command(admin_client, closed["id"], "acknowledge").status_code == 200
    assert (
        command(admin_client, closed["id"], "close-short", {"reason": "Short."}).status_code == 200
    )
    copied_closed = command(admin_client, closed["id"], "copy")
    assert copied_closed.status_code == 201, copied_closed.text
    closed_body = copied_closed.json()
    assert closed_body["status"] == 10
    assert closed_body["closed_by"] is None
    assert dec(closed_body["lines"][0]["quantity"]) == Decimal("5")
    assert dec(closed_body["lines"][0]["quantity_closed"]) == Decimal("0")
    assert get_so(admin_client, closed["id"])["status"] == 90


def test_sales_order_copy_requires_create_permission(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w)
    create_user(
        so_session,
        login="viewer-copy15",
        password=PASSWORD,
        permission_codes=["sales:order:view"],
    )
    create_user(
        so_session,
        login="copier15",
        password=PASSWORD,
        permission_codes=["sales:order:view", "sales:order:create"],
    )

    sign_in(admin_client, platform_engine, "viewer-copy15", PASSWORD)
    assert command(admin_client, order["id"], "copy").status_code == 403

    sign_in(admin_client, platform_engine, "copier15", PASSWORD)
    copied = command(admin_client, order["id"], "copy")
    assert copied.status_code == 201, copied.text
    assert copied.json()["created_by"] == "copier15"
    assert copied.json()["status"] == 10


def test_sales_order_copy_idempotency_replay(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w, reference="COPY-IDEMP-15")
    headers = idempotency_headers()
    first = admin_client.post(f"/api/v1/sales-orders/{order['id']}/copy", json={}, headers=headers)
    assert first.status_code == 201, first.text
    second = admin_client.post(f"/api/v1/sales-orders/{order['id']}/copy", json={}, headers=headers)
    assert second.status_code == 201, second.text
    assert second.json()["id"] == first.json()["id"]
    assert second.json()["document_number"] == first.json()["document_number"]
    listing = admin_client.get("/api/v1/sales-orders", params={"search": "COPY-IDEMP-15"}).json()
    assert listing["pagination"]["total"] == 2
