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
from app.domains.identity.models import (
    Approval,
    ApprovalThreshold,
    UserPermission,
)
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import (
    create_role,
    create_user,
    reauthenticate,
    sign_in,
)


def _set_threshold(
    session: Session,
    document_type: str = "PURCHASE_ORDER",
    *,
    threshold: str = "1000.0000",
    requires_approval: bool = True,
) -> None:
    session.add(
        ApprovalThreshold(
            document_type=document_type,
            threshold=Decimal(threshold),
            requires_approval=requires_approval,
        )
    )
    session.commit()


def _request_approval(
    client: TestClient,
    *,
    creator_id: uuid.UUID,
    value: str = "2500.00",
    key: str | None = None,
) -> Any:
    return client.post(
        "/api/v1/admin/approvals",
        json={
            "document_type": "PURCHASE_ORDER",
            "document_id": "PO-20261206-001",
            "document_created_by_user_id": str(creator_id),
            "value": value,
            "reason": "High value commitment.",
        },
        headers={"Idempotency-Key": key or str(uuid.uuid4())},
    )


def _grant_override(session: Session, *, user_id: uuid.UUID, permission_code: str) -> None:
    session.add(
        UserPermission(
            user_id=user_id,
            permission_code=permission_code,
            granted_by="test",
            reason="Explicit override granted for the test.",
        )
    )
    session.commit()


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
    creator = create_user(
        identity_session,
        login="order-creator",
        password="password-123456",
        role_codes=["ORDER_CREATOR"],
    )
    sign_in(identity_client, platform_engine, "order-creator", "password-123456")
    reauthenticate(identity_client, platform_engine, "order-creator", "password-123456")

    requested = _request_approval(identity_client, creator_id=creator.id)
    assert requested.status_code == 201, requested.text
    denied = _decide(identity_client, requested.json()["id"])

    assert denied.status_code == 403
    body = denied.json()
    assert body["error"]["code"] == "forbidden"
    assert body["error"]["details"]["required_scope"] == "purchasing:order:approve"


def test_X_15_creator_cannot_approve_without_explicit_override(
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
    creator = create_user(
        identity_session,
        login="order-both",
        password="password-123456",
        role_codes=["ORDER_BOTH"],
    )
    sign_in(identity_client, platform_engine, "order-both", "password-123456")
    reauthenticate(identity_client, platform_engine, "order-both", "password-123456")

    requested = _request_approval(identity_client, creator_id=creator.id)
    assert requested.status_code == 201, requested.text
    approval_id = str(requested.json()["id"])
    assert requested.json()["document_created_by_user_id"] == str(creator.id)

    denied = _decide(identity_client, approval_id)
    assert denied.status_code == 403
    assert (
        denied.json()["error"]["details"]["required_explicit_permission"]
        == "approvals:override:segregation"
    )

    _grant_override(
        identity_session,
        user_id=creator.id,
        permission_code="approvals:override:segregation",
    )

    allowed = _decide(identity_client, approval_id)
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
    assert audit.after_values["segregation_override"] is True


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
    requester = create_user(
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
    requested = _request_approval(identity_client, creator_id=requester.id)
    assert requested.status_code == 201, requested.text
    approval = requested.json()

    assert approval["status"] == "PENDING"
    assert approval["requested_by"] == "requester"
    assert approval["document_created_by_user_id"] == str(requester.id)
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


def test_X_26_request_requires_creator_and_reason(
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
    requester = create_user(
        identity_session,
        login="requester",
        password="password-123456",
        role_codes=["REQUESTER"],
    )
    sign_in(identity_client, platform_engine, "requester", "password-123456")

    missing_creator = identity_client.post(
        "/api/v1/admin/approvals",
        json={
            "document_type": "PURCHASE_ORDER",
            "document_id": "PO-NO-CREATOR",
            "value": "2500.00",
            "reason": "High value commitment.",
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert missing_creator.status_code == 422

    missing_reason = identity_client.post(
        "/api/v1/admin/approvals",
        json={
            "document_type": "PURCHASE_ORDER",
            "document_id": "PO-NO-REASON",
            "document_created_by_user_id": str(requester.id),
            "value": "2500.00",
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert missing_reason.status_code == 422


def test_X_26_below_threshold_requires_explicit_override(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    _set_threshold(identity_session, threshold="1000.0000")
    create_role(
        identity_session,
        code="REQUESTER",
        permission_codes=["purchasing:order:create", "approvals:request"],
    )
    requester = create_user(
        identity_session,
        login="requester",
        password="password-123456",
        role_codes=["REQUESTER"],
    )
    sign_in(identity_client, platform_engine, "requester", "password-123456")

    denied = _request_approval(identity_client, creator_id=requester.id, value="500.00")
    assert denied.status_code == 422
    assert denied.json()["error"]["code"] == "unprocessable"

    _grant_override(
        identity_session,
        user_id=requester.id,
        permission_code="approvals:override:threshold",
    )
    allowed = _request_approval(identity_client, creator_id=requester.id, value="500.00")
    assert allowed.status_code == 201, allowed.text

    audit = identity_session.execute(
        select(AuditEvent).where(AuditEvent.action == "approval.requested")
    ).scalar_one()
    assert audit.privileged is True
    assert audit.after_values is not None
    assert audit.after_values["threshold_override"] is True
    assert audit.reason == "High value commitment."


def test_X_26_disabled_approval_policy_requires_explicit_override(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    _set_threshold(
        identity_session,
        document_type="STOCK_COUNT",
        threshold="0.0000",
        requires_approval=False,
    )
    create_role(
        identity_session,
        code="COUNTER",
        permission_codes=["inventory:count:create", "approvals:request"],
    )
    counter = create_user(
        identity_session,
        login="counter",
        password="password-123456",
        role_codes=["COUNTER"],
    )
    sign_in(identity_client, platform_engine, "counter", "password-123456")

    payload = {
        "document_type": "STOCK_COUNT",
        "document_id": "COUNT-1",
        "document_created_by_user_id": str(counter.id),
        "value": "5000.00",
        "reason": "Count variance needs a second pair of eyes.",
    }
    denied = identity_client.post(
        "/api/v1/admin/approvals",
        json=payload,
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert denied.status_code == 422
    assert denied.json()["error"]["code"] == "unprocessable"

    _grant_override(
        identity_session,
        user_id=counter.id,
        permission_code="approvals:override:threshold",
    )
    allowed = identity_client.post(
        "/api/v1/admin/approvals",
        json=payload,
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert allowed.status_code == 201, allowed.text


def test_X_26_decision_requires_document_scope(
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
        code="GENERIC_APPROVER",
        permission_codes=["approvals:decide"],
    )
    requester = create_user(
        identity_session,
        login="requester",
        password="password-123456",
        role_codes=["REQUESTER"],
    )
    create_user(
        identity_session,
        login="generic-approver",
        password="password-123456",
        role_codes=["GENERIC_APPROVER"],
    )
    sign_in(identity_client, platform_engine, "requester", "password-123456")
    requested = _request_approval(identity_client, creator_id=requester.id)
    assert requested.status_code == 201, requested.text

    assert identity_client.post("/api/v1/auth/sign-out").status_code == 204
    sign_in(identity_client, platform_engine, "generic-approver", "password-123456")
    reauthenticate(identity_client, platform_engine, "generic-approver", "password-123456")
    denied = _decide(identity_client, requested.json()["id"])

    assert denied.status_code == 403
    assert denied.json()["error"]["details"]["required_scope"] == "purchasing:order:approve"


def test_X_26_concurrent_decision_returns_conflict(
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
    requester = create_user(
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
    requested = _request_approval(identity_client, creator_id=requester.id)
    assert requested.status_code == 201, requested.text

    assert identity_client.post("/api/v1/auth/sign-out").status_code == 204
    sign_in(identity_client, platform_engine, "approver", "password-123456")
    reauthenticate(identity_client, platform_engine, "approver", "password-123456")

    first = _decide(identity_client, requested.json()["id"])
    assert first.status_code == 200, first.text
    second = _decide(identity_client, requested.json()["id"])
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "conflict"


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
            document_created_by_user_id=uuid.uuid4(),
            value=Decimal("10.00"),
        )
