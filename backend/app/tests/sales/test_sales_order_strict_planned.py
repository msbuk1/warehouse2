"""DL-07 strict-at-Planned sales order creation (feature 23 stage 2).

``create(initial_status=10, validation="STRICT")`` runs the full strict
validation but persists at Planned with no allocation, no credit-exposure
check and no acknowledgement side effects; later enter/acknowledge behave
normally. ``validation=None`` keeps the historical strict-iff-Entered
coupling for existing callers.
"""

from __future__ import annotations

import uuid
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.platform.models import AuditEvent, OutboxMessage
from app.domains.sales.orders.credit import StubCreditExposurePort
from app.domains.sales.orders.services import LineInput, SalesOrderService
from app.tests.sales.test_sales_orders import RecordingPort, make_customer, world


class RecordingCreditPort(StubCreditExposurePort):
    """Credit port spy: records every exposure lookup."""

    def __init__(self) -> None:
        super().__init__()
        self.calls: list[uuid.UUID] = []

    def balances_for(self, customer_id: uuid.UUID) -> tuple[Decimal, Decimal]:
        self.calls.append(customer_id)
        return super().balances_for(customer_id)


def _complete_line(product_id: str) -> LineInput:
    return LineInput(
        product_id=uuid.UUID(product_id),
        quantity=Decimal("5"),
        unit_price=Decimal("10.0000"),
    )


def test_DL_07_sales_strict_planned_create_has_no_later_command_side_effects(
    admin_client: TestClient, so_session: Session
) -> None:
    w = world(admin_client)
    allocation_port = RecordingPort()
    credit_port = RecordingCreditPort()
    service = SalesOrderService(
        so_session, allocation_port=allocation_port, credit_port=credit_port
    )

    order = service.create(
        "admin",
        customer_id=uuid.UUID(w["customer"]["id"]),
        warehouse_id=uuid.UUID(w["warehouse"]["id"]),
        initial_status=10,
        validation="STRICT",
        lines=[_complete_line(w["product"]["id"])],
    )
    so_session.commit()

    assert order.status == 10
    assert order.customer_id == uuid.UUID(w["customer"]["id"])
    assert order.approval_id is None
    # No enter/acknowledge side effects at create: the allocator and the
    # credit port were never called, and no confirmation went out.
    assert allocation_port.allocate_calls == []
    assert credit_port.calls == []
    acknowledged = (
        so_session.execute(
            select(OutboxMessage).where(OutboxMessage.event_type == "SalesOrderAcknowledged")
        )
        .scalars()
        .all()
    )
    assert acknowledged == []
    created_audits = (
        so_session.execute(select(AuditEvent).where(AuditEvent.action == "sales_order.created"))
        .scalars()
        .all()
    )
    assert len(created_audits) == 1

    # Later commands revalidate and apply their usual effects.
    entered = service.enter("admin", order.id)
    so_session.commit()
    assert entered.status == 20
    assert allocation_port.allocate_calls == []

    result = service.acknowledge("admin", order.id)
    so_session.commit()
    assert result.order.status == 30
    assert len(allocation_port.allocate_calls) == 1
    assert credit_port.calls == [uuid.UUID(w["customer"]["id"])]


def test_DL_07_sales_strict_planned_create_rejects_customer_on_hold(
    admin_client: TestClient, so_session: Session
) -> None:
    w = world(admin_client)
    on_hold = make_customer(admin_client, code="CUS-HOLD", credit_hold=True)
    service = SalesOrderService(so_session)

    with pytest.raises(UnprocessableError) as excinfo:
        service.create(
            "admin",
            customer_id=uuid.UUID(on_hold["id"]),
            warehouse_id=uuid.UUID(w["warehouse"]["id"]),
            initial_status=10,
            validation="STRICT",
            lines=[_complete_line(w["product"]["id"])],
        )
    so_session.rollback()
    assert excinfo.value.details == {
        "field": "customer_id",
        "reason": "blocked_customer",
    }


def test_DL_07_sales_create_default_validation_keeps_lax_planned(
    admin_client: TestClient, so_session: Session
) -> None:
    world(admin_client)
    service = SalesOrderService(so_session)

    # validation=None preserves today's behaviour: Planned is lax, so an
    # incomplete order (no customer, no lines) is still creatable at 10.
    order = service.create("admin", initial_status=10)
    so_session.commit()
    assert order.status == 10
    assert order.customer_id is None
    assert order.lines == []


def test_DL_07_sales_create_lax_forces_lax_at_entered(
    admin_client: TestClient, so_session: Session
) -> None:
    world(admin_client)
    service = SalesOrderService(so_session)

    order = service.create("admin", initial_status=20, validation="LAX")
    so_session.commit()
    assert order.status == 20
    assert order.customer_id is None


def test_DL_07_sales_create_rejects_unknown_validation(
    admin_client: TestClient, so_session: Session
) -> None:
    world(admin_client)
    service = SalesOrderService(so_session)

    with pytest.raises(UnprocessableError) as excinfo:
        service.create("admin", initial_status=10, validation="medium")
    so_session.rollback()
    assert excinfo.value.details == {"field": "validation"}
