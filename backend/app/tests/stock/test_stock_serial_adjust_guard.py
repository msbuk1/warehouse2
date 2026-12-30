"""DL-07 serial-on-hand-elsewhere guard in ``post_adjust`` (feature 23).

A serial counted as 1 while the same serial is on hand at a different
location rejects the whole adjustment; counting 1 where the serial
already is and counting 0 anywhere stay allowed.
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.inventory.lots.models import InventoryLotBalance
from app.domains.inventory.stock.models import StockDocument
from app.domains.inventory.stock.services import (
    AdjustmentLine,
    MovementLine,
    StockPostingService,
)
from app.tests.stock.test_stock_engine import make_location, make_product, make_warehouse


def _world(admin_client: TestClient) -> dict[str, Any]:
    product = make_product(admin_client, sku="SER-DL07", serial_tracked=True)
    warehouse = make_warehouse(admin_client, "WH-1")
    loc_a = make_location(admin_client, warehouse["id"], "A-01")
    loc_b = make_location(admin_client, warehouse["id"], "B-01")
    return {
        "product": product,
        "warehouse": warehouse,
        "loc_a": loc_a,
        "loc_b": loc_b,
    }


def _receive_serial_at_a(
    stock_session: Session, w: dict[str, Any], *, serial: str = "SN-DL07-1"
) -> uuid.UUID:
    service = StockPostingService(stock_session)
    document = service.post_in(
        "admin",
        warehouse_id=uuid.UUID(w["warehouse"]["id"]),
        lines=[
            MovementLine(
                product_id=uuid.UUID(w["product"]["id"]),
                location_id=uuid.UUID(w["loc_a"]["id"]),
                quantity=Decimal("1"),
                unit_cost=Decimal("1.00"),
                serial_number=serial,
            )
        ],
    )
    stock_session.commit()
    lot_id = document.lines[0].lot_id
    assert lot_id is not None
    return lot_id


def _adjust(
    stock_session: Session,
    w: dict[str, Any],
    *,
    location_key: str,
    counted: str,
    lot_id: uuid.UUID,
) -> Any:
    service = StockPostingService(stock_session)
    return service.post_adjust(
        "admin",
        warehouse_id=uuid.UUID(w["warehouse"]["id"]),
        lines=[
            AdjustmentLine(
                product_id=uuid.UUID(w["product"]["id"]),
                location_id=uuid.UUID(w[location_key]["id"]),
                counted_quantity=Decimal(counted),
                lot_id=lot_id,
            )
        ],
        reason="Cycle count",
    )


def _lot_qty(stock_session: Session, lot_id: uuid.UUID, location_id: str) -> Decimal | None:
    row = stock_session.execute(
        select(InventoryLotBalance).where(
            InventoryLotBalance.lot_id == lot_id,
            InventoryLotBalance.location_id == uuid.UUID(location_id),
        )
    ).scalar_one_or_none()
    return row.qty if row is not None else None


def test_DL_07_stock_service_blocks_serial_on_hand_elsewhere(
    admin_client: TestClient, stock_session: Session
) -> None:
    w = _world(admin_client)
    lot_id = _receive_serial_at_a(stock_session, w)

    with pytest.raises(UnprocessableError) as excinfo:
        _adjust(stock_session, w, location_key="loc_b", counted="1", lot_id=lot_id)
    stock_session.rollback()

    assert excinfo.value.details == {
        "field": "counted_quantity",
        "line": 1,
        "reason": "serial_on_hand_elsewhere",
    }
    # The whole adjustment was rejected: no ADJUST document, no lot
    # balance at B, and the serial is still on hand at A.
    adjustments = (
        stock_session.execute(select(StockDocument).where(StockDocument.document_type == "ADJUST"))
        .scalars()
        .all()
    )
    assert adjustments == []
    assert _lot_qty(stock_session, lot_id, w["loc_b"]["id"]) is None
    assert _lot_qty(stock_session, lot_id, w["loc_a"]["id"]) == Decimal("1")

    # The same rejection applies within one adjustment: counting the
    # serial as 1 at A and again at B reports the second line.
    service = StockPostingService(stock_session)
    with pytest.raises(UnprocessableError) as second_line:
        service.post_adjust(
            "admin",
            warehouse_id=uuid.UUID(w["warehouse"]["id"]),
            lines=[
                AdjustmentLine(
                    product_id=uuid.UUID(w["product"]["id"]),
                    location_id=uuid.UUID(w["loc_a"]["id"]),
                    counted_quantity=Decimal("1"),
                    lot_id=lot_id,
                ),
                AdjustmentLine(
                    product_id=uuid.UUID(w["product"]["id"]),
                    location_id=uuid.UUID(w["loc_b"]["id"]),
                    counted_quantity=Decimal("1"),
                    lot_id=lot_id,
                ),
            ],
            reason="Cycle count",
        )
    stock_session.rollback()
    assert second_line.value.details == {
        "field": "counted_quantity",
        "line": 2,
        "reason": "serial_on_hand_elsewhere",
    }


def test_DL_07_stock_service_allows_serial_counted_at_its_location(
    admin_client: TestClient, stock_session: Session
) -> None:
    w = _world(admin_client)
    lot_id = _receive_serial_at_a(stock_session, w)

    document = _adjust(stock_session, w, location_key="loc_a", counted="1", lot_id=lot_id)
    stock_session.commit()

    assert document.document_type == "ADJUST"
    assert document.status == "POSTED"
    assert _lot_qty(stock_session, lot_id, w["loc_a"]["id"]) == Decimal("1")


def test_DL_07_stock_service_allows_serial_counted_zero_elsewhere(
    admin_client: TestClient, stock_session: Session
) -> None:
    w = _world(admin_client)
    lot_id = _receive_serial_at_a(stock_session, w)

    document = _adjust(stock_session, w, location_key="loc_b", counted="0", lot_id=lot_id)
    stock_session.commit()

    assert document.document_type == "ADJUST"
    assert document.status == "POSTED"
    assert _lot_qty(stock_session, lot_id, w["loc_b"]["id"]) == Decimal("0")
    assert _lot_qty(stock_session, lot_id, w["loc_a"]["id"]) == Decimal("1")
