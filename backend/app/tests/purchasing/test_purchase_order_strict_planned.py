"""DL-07 strict-at-Planned purchase order creation (feature 23 stage 2).

``create(initial_status=10, validation="STRICT")`` runs the full strict
validation but persists at Planned with no on-order quantities and no
approval request; later enter/confirm behave normally.
``validation=None`` keeps the historical strict-iff-Entered coupling for
existing callers.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.identity.models import Approval
from app.domains.platform.models import AuditEvent, OutboxMessage
from app.domains.purchasing.orders.services import LineInput, PurchaseOrderService
from app.tests.purchasing.test_purchase_orders import dec, make_supplier, on_order, world


def _complete_line(product_id: str) -> LineInput:
    return LineInput(
        product_id=uuid.UUID(product_id),
        quantity=Decimal("5"),
        unit_cost=Decimal("10.0000"),
        expected_date=date.today() + timedelta(days=7),
    )


def test_DL_07_purchase_strict_planned_create_has_no_on_order_or_approval(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = world(admin_client)
    service = PurchaseOrderService(po_session)

    order = service.create(
        "admin",
        supplier_id=uuid.UUID(w["supplier"]["id"]),
        warehouse_id=uuid.UUID(w["warehouse"]["id"]),
        initial_status=10,
        validation="STRICT",
        lines=[_complete_line(w["product"]["id"])],
    )
    po_session.commit()

    assert order.status == 10
    assert dec(order.lines[0].quantity) == Decimal("5")
    # On-order quantity only moves at confirm, never at create.
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("0")
    # No approval is requested (or crossed) by the strict Planned create,
    # and no confirmation event is emitted.
    approval_count = po_session.execute(select(func.count()).select_from(Approval)).scalar_one()
    assert approval_count == 0
    confirmed = (
        po_session.execute(
            select(OutboxMessage).where(OutboxMessage.event_type == "PurchaseOrderConfirmed")
        )
        .scalars()
        .all()
    )
    assert confirmed == []
    created_audits = (
        po_session.execute(select(AuditEvent).where(AuditEvent.action == "purchase_order.created"))
        .scalars()
        .all()
    )
    assert len(created_audits) == 1

    # Later commands revalidate and apply their usual on-order effect.
    entered = service.enter("admin", order.id)
    po_session.commit()
    assert entered.status == 20
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("0")

    confirmed_order = service.confirm("admin", order.id)
    po_session.commit()
    assert confirmed_order.status == 30
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("5")


def test_DL_07_purchase_strict_planned_create_rejects_inactive_supplier(
    admin_client: TestClient, po_session: Session
) -> None:
    w = world(admin_client)
    inactive = make_supplier(
        admin_client, code="SUP-OLD", is_active=False, vat_code_id=w["vat"]["id"]
    )
    service = PurchaseOrderService(po_session)

    with pytest.raises(UnprocessableError) as excinfo:
        service.create(
            "admin",
            supplier_id=uuid.UUID(inactive["id"]),
            warehouse_id=uuid.UUID(w["warehouse"]["id"]),
            initial_status=10,
            validation="STRICT",
            lines=[_complete_line(w["product"]["id"])],
        )
    po_session.rollback()
    assert excinfo.value.details == {
        "field": "supplier_id",
        "reason": "inactive_supplier",
    }


def test_DL_07_purchase_create_default_validation_keeps_lax_planned(
    admin_client: TestClient, po_session: Session
) -> None:
    world(admin_client)
    service = PurchaseOrderService(po_session)

    # validation=None preserves today's behaviour: Planned is lax, so an
    # incomplete order (no supplier, no lines) is still creatable at 10.
    order = service.create("admin", initial_status=10)
    po_session.commit()
    assert order.status == 10
    assert order.supplier_id is None
    assert order.lines == []


def test_DL_07_purchase_create_lax_forces_lax_at_entered(
    admin_client: TestClient, po_session: Session
) -> None:
    world(admin_client)
    service = PurchaseOrderService(po_session)

    order = service.create("admin", initial_status=20, validation="LAX")
    po_session.commit()
    assert order.status == 20
    assert order.supplier_id is None


def test_DL_07_purchase_create_rejects_unknown_validation(
    admin_client: TestClient, po_session: Session
) -> None:
    world(admin_client)
    service = PurchaseOrderService(po_session)

    with pytest.raises(UnprocessableError) as excinfo:
        service.create("admin", initial_status=10, validation="medium")
    po_session.rollback()
    assert excinfo.value.details == {"field": "validation"}
