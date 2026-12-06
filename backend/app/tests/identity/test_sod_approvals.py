"""X-15 segregation of duties and X-26 approval aggregate tests."""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.identity.approvals import ApprovalService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import Approval, ApprovalThreshold, UserPermission
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import (
    create_role,
    create_user,
    reauthenticate,
    sign_in,
)


def _set_threshold(session: Session, document_type: str = "PURCHASE_ORDER") -> None:
    session.add(
        ApprovalThreshold(
            document_type=document_type,
            threshold=Decimal("1000.0000"),
            requires_approval=True,
        )
    )
    session.commit()


def _request_approval(
    client: TestClient, *, value: str = "2500.00", key: str | None = None
) -> dict[str, object]:
    response = client.post(
        "/api/v1/admin/approvals",
        json={
            "document_type": "PURCHASE_ORDER",
            "document_id": "PO-20261206-001",
            "value": value,
            "reason": "High value commitment.",
        },
        headers={"Idempotency-Key": key or str(uuid.uuid4())},
    )
    assert response.status_code == 201, response.text
    body: dict[str, object] = response.json()
    return body


def _decide(client: TestClient, approval_id: str, decision: str = "APPROVED") -> Any:
    return client.post(
        f"/api/v1/admin/approvals/{approval_id}/decide",
        json={"decision": decision, "reason": "Checked against budget."},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )


def test_X_15_create_and_approve_are_separate_permissions(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    _set_threshold(identity_session)
    create_role(
        identity_session,
        code="ORDER_CREATOR",
        permission_codes=[
            "purchasing:order:create",
            "approvals:request",
            "approvals:decide",
        ],
    )
    create_user(
        identity_session,
        login="order-creator",
        password="password-123456",
        role_codes=["ORDER_CREATOR"],
    )
    sign_in(identity_client, platform_engine, "order-creator", "password-123456")
    reauthenticate(identity_client, platform_engine, "order-creator", "password-123456")

    approval = _request_approval(identity_client)
    denied = _decide(identity_client, str(approval["id"]))

    assert denied.status_code == 403
    body = denied.json()
    assert body["error"]["code"] == "forbidden"
    assert body["error"]["details"]["required_scope"] == "purchasing:order:approve"


def test_X_15_self_approval_requires_explicit_grant_and_audit(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    _set_threshold(identity_session)
    create_role(
        identity_session,
        code="ORDER_BOTH",
        permission_codes=[
            "purchasing:order:create",
            "purchasing:order:approve",
            "approvals:request",
            "approvals:decide",
        ],
    )
    user = create_user(
        identity_session,
        login="order-both",
        password="password-123456",
        role_codes=["ORDER_BOTH"],
    )
    sign_in(identity_client, platform_engine, "order-both", "password-123456")
    reauthenticate(identity_client, platform_engine, "order-both", "password-123456")

    approval = _request_approval(identity_client)
    denied = _decide(identity_client, str(approval["id"]))

    assert denied.status_code == 403
    assert denied.json()["error"]["details"]["required_explicit_permissions"] == [
        "purchasing:order:create",
        "purchasing:order:approve",
    ]

    identity_session.add_all(
        [
            UserPermission(
                user_id=user.id,
                permission_code="purchasing:order:create",
                granted_by="test",
                reason="Explicit self-approval grant.",
            ),
            UserPermission(
                user_id=user.id,
                permission_code="purchasing:order:approve",
                granted_by="test",
                reason="Explicit self-approval grant.",
            ),
        ]
    )
    identity_session.commit()

    allowed = _decide(identity_client, str(approval["id"]))
    assert allowed.status_code == 200, allowed.text
    assert allowed.json()["status"] == "APPROVED"
    assert allowed.json()["decided_by"] == "order-both"

    audit = identity_session.execute(
        select(AuditEvent).where(AuditEvent.action == "approval.approved")
    ).scalar_one()
    assert audit.privileged is True
    assert audit.actor == "order-both"
    assert audit.after_values is not None
    assert audit.after_values["self_approval"] is True


def test_X_26_approval_is_a_record_not_a_status(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    _set_threshold(identity_session)
    create_role(
        identity_session,
        code="REQUESTER",
        permission_codes=["purchasing:order:create", "approvals:request"],
    )
    create_role(
        identity_session,
        code="APPROVER",
        permission_codes=["purchasing:order:approve", "approvals:decide"],
    )
    create_user(
        identity_session,
        login="requester",
        password="password-123456",
        role_codes=["REQUESTER"],
    )
    create_user(
        identity_session,
        login="approver",
        password="password-123456",
        role_codes=["APPROVER"],
    )
    sign_in(identity_client, platform_engine, "requester", "password-123456")
    approval = _request_approval(identity_client)

    assert approval["status"] == "PENDING"
    assert approval["requested_by"] == "requester"
    assert approval["decided_by"] is None
    assert approval["requested_at"]
    assert Decimal(str(approval["threshold"])) == Decimal("1000.0000")
    assert Decimal(str(approval["value"])) == Decimal("2500.00")
    assert approval["reason"] == "High value commitment."
    assert "document_status" not in Approval.__table__.columns

    assert identity_client.post("/api/v1/auth/sign-out").status_code == 204
    sign_in(identity_client, platform_engine, "approver", "password-123456")
    reauthenticate(identity_client, platform_engine, "approver", "password-123456")
    decided = _decide(identity_client, str(approval["id"]))
    assert decided.status_code == 200, decided.text
    assert decided.json()["status"] == "APPROVED"
    assert decided.json()["document_id"] == "PO-20261206-001"


@pytest.mark.parametrize("document_type", ["JOURNAL", "GOODS_RECEIPT", "SALES_INVOICE"])
def test_X_26_event_documents_have_no_approval_gate(
    identity_session: Session, document_type: str
) -> None:
    actor = ActorContext(
        user_id=uuid.uuid4(),
        login="creator",
        display_name="Creator",
        permissions=frozenset(
            {
                "approvals:request",
                "purchasing:order:create",
                "sales:invoice:issue",
                "stock:post",
            }
        ),
    )

    with pytest.raises(UnprocessableError):
        ApprovalService(identity_session).request(
            actor=actor,
            document_type=document_type,
            document_id="DOC-1",
            value=Decimal("10.00"),
        )
