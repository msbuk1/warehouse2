"""Shared helpers for the stock-count tests (feature 20)."""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.identity.models import AppUser
from app.domains.inventory.stock.models import StockDocument
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_user,
    reauthenticate,
    sign_in,
)
from app.tests.masterdata_helpers import (
    create_location,
    create_product,
    create_uom,
    create_warehouse,
    idempotency_headers,
)

PASSWORD = "counts-test-password-123"
COUNTER = "counter1"
COUNTER2 = "counter2"
APPROVER = "approver1"
APPROVER2 = "approver2"
APPROVER3 = "approver3"
CREATOR = "creator1"


def dec(value: Any) -> Decimal:
    return Decimal(str(value))


def headers(version: int | None = None) -> dict[str, str]:
    result = idempotency_headers()
    if version is not None:
        result["If-Match"] = f'"{version}"'
    return result


def make_user(
    session: Session,
    login: str,
    *,
    role: str = "OPERATIONS",
    permission_codes: list[str] | None = None,
) -> AppUser:
    return create_user(
        session,
        login=login,
        password=PASSWORD,
        role_codes=[role],
        permission_codes=permission_codes or [],
    )


def sign_in_as(client: TestClient, engine: Engine, login: str) -> None:
    sign_in(client, engine, login, PASSWORD)


def sign_in_admin(client: TestClient, engine: Engine) -> None:
    sign_in(client, engine, ADMIN_LOGIN, ADMIN_PASSWORD)


def reauth_as(client: TestClient, engine: Engine, login: str) -> None:
    reauthenticate(client, engine, login, PASSWORD)


def make_product(client: TestClient, *, sku: str, **overrides: Any) -> dict[str, Any]:
    existing = client.get("/api/v1/uoms", params={"filter": "code:EA"})
    assert existing.status_code == 200, existing.text
    rows: list[dict[str, Any]] = existing.json()["data"]
    uom = rows[0] if rows else create_uom(client)
    return create_product(client, uom_id=uom["id"], sku=sku, **overrides)


def make_warehouse_with_locations(
    client: TestClient, code: str, location_codes: list[str]
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    warehouse = create_warehouse(client, code=code)
    locations = {
        loc_code: create_location(client, warehouse_id=warehouse["id"], code=loc_code)
        for loc_code in location_codes
    }
    return warehouse, locations


def post_movement(
    client: TestClient,
    movement_type: str,
    warehouse_id: str,
    lines: list[dict[str, Any]],
    *,
    expect: int = 201,
) -> Any:
    response = client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": movement_type,
            "warehouse_id": warehouse_id,
            "lines": lines,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == expect, response.text
    return response


def stock_in(
    client: TestClient,
    warehouse_id: str,
    product_id: str,
    location_id: str,
    quantity: Any,
    *,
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
    response = post_movement(client, "IN", warehouse_id, [line])
    body: dict[str, Any] = response.json()
    return body


def balance_on_hand(client: TestClient, *, product_id: str, location_id: str) -> Decimal:
    response = client.get(
        "/api/v1/stock/balances",
        params={"product_id": product_id, "location_id": location_id},
    )
    assert response.status_code == 200, response.text
    rows: list[dict[str, Any]] = response.json()["data"]
    if not rows:
        return Decimal("0")
    return dec(rows[0]["on_hand"])


def find_lot(
    client: TestClient,
    *,
    product_id: str,
    lot_number: str | None = None,
    serial: str | None = None,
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


def lot_qty_at(client: TestClient, lot_id: str, location_id: str) -> Decimal:
    response = client.get(f"/api/v1/lots/{lot_id}")
    assert response.status_code == 200, response.text
    for balance in response.json()["balances"]:
        if balance["location_id"] == location_id:
            return dec(balance["qty"])
    return Decimal("0")


def create_count(
    client: TestClient,
    warehouse_id: str,
    *,
    location_ids: list[str] | None = None,
    product_ids: list[str] | None = None,
    expect: int = 201,
) -> Any:
    payload: dict[str, Any] = {"warehouse_id": warehouse_id}
    if location_ids is not None:
        payload["scope_location_ids"] = location_ids
    if product_ids is not None:
        payload["scope_product_ids"] = product_ids
    response = client.post("/api/v1/stock-counts", json=payload, headers=idempotency_headers())
    assert response.status_code == expect, response.text
    return response


def count_body(response: Any) -> dict[str, Any]:
    body: dict[str, Any] = response.json()
    return body


def start_count(client: TestClient, current: dict[str, Any], *, expect: int = 200) -> Any:
    response = client.post(
        f"/api/v1/stock-counts/{current['id']}/start",
        headers=headers(current["version"]),
    )
    assert response.status_code == expect, response.text
    return response


def get_count(client: TestClient, count_id: str, *, expect: int = 200) -> dict[str, Any]:
    response = client.get(f"/api/v1/stock-counts/{count_id}")
    assert response.status_code == expect, response.text
    body: dict[str, Any] = response.json()
    return body


def get_lines(
    client: TestClient,
    count_id: str,
    *,
    params: dict[str, Any] | None = None,
    expect: int = 200,
) -> list[dict[str, Any]]:
    query: dict[str, Any] = {"page_size": 100}
    if params:
        query.update(params)
    response = client.get(f"/api/v1/stock-counts/{count_id}/lines", params=query)
    assert response.status_code == expect, response.text
    body: dict[str, Any] = response.json()
    return list(body["data"])


def find_line(
    lines: list[dict[str, Any]],
    product_id: str,
    location_id: str | None = None,
    lot_id: str | None = None,
) -> dict[str, Any]:
    for line in lines:
        if line["product_id"] != product_id:
            continue
        if location_id is not None and line["location_id"] != location_id:
            continue
        if lot_id is not None and line["lot_id"] != lot_id:
            continue
        return line
    raise AssertionError(f"line for product {product_id} not found in {lines!r}")


def put_counted(
    client: TestClient,
    count_id: str,
    line_id: str,
    counted: Any,
    *,
    note: str | None = None,
    expect: int = 200,
) -> Any:
    payload: dict[str, Any] = {"counted_quantity": str(counted)}
    if note is not None:
        payload["note"] = note
    response = client.put(
        f"/api/v1/stock-counts/{count_id}/lines/{line_id}",
        json=payload,
        headers=idempotency_headers(),
    )
    assert response.status_code == expect, response.text
    return response


def transition(
    client: TestClient,
    current: dict[str, Any],
    action: str,
    *,
    payload: dict[str, Any] | None = None,
    expect: int = 200,
) -> Any:
    response = client.post(
        f"/api/v1/stock-counts/{current['id']}/{action}",
        json=payload or {},
        headers=headers(current["version"]),
    )
    assert response.status_code == expect, response.text
    return response


def submit_count(
    client: TestClient, current: dict[str, Any], *, reason: str | None = None
) -> dict[str, Any]:
    payload = {"reason": reason} if reason else {}
    return count_body(transition(client, current, "submit", payload=payload))


def decide_count(
    client: TestClient,
    engine: Engine,
    current: dict[str, Any],
    *,
    decision: str,
    login: str = APPROVER,
    reason: str = "Counts checked and agreed.",
) -> dict[str, Any]:
    action = "approve" if decision == "APPROVED" else "reject"
    reauth_as(client, engine, login)
    return count_body(transition(client, current, action, payload={"reason": reason}))


def post_count(
    client: TestClient,
    current: dict[str, Any],
    *,
    reason: str | None = None,
    expect: int = 200,
) -> Any:
    payload = {"reason": reason} if reason else {}
    return transition(client, current, "post", payload=payload, expect=expect)


def adjust_documents(session: Session, count_id: str) -> list[StockDocument]:
    session.expire_all()
    return list(
        session.execute(
            select(StockDocument).where(
                StockDocument.source_type == "STOCK_COUNT",
                StockDocument.source_id == str(count_id),
            )
        )
        .scalars()
        .all()
    )


def user_id_for(session: Session, login: str) -> uuid.UUID:
    session.expire_all()
    user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one()
    return user.id
