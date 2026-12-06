"""Authorization, approval and break-glass hardening regressions (X-13 … X-18)."""

from __future__ import annotations

import uuid
from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.identity.models import UserRole
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_user,
    reauthenticate,
    sign_in,
)

PASSWORD = "password-123456"


def _admin_sign_in(client: TestClient, engine: Engine) -> str:
    session = sign_in(client, engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    reauthenticate(client, engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    user = session["user"]
    assert isinstance(user, dict)
    return str(user["id"])


def test_finance_cannot_manage_approval_thresholds_but_admin_can(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        identity_session,
        login="finance-threshold",
        password=PASSWORD,
        role_codes=["FINANCE"],
    )
    sign_in(identity_client, platform_engine, "finance-threshold", PASSWORD)
    reauthenticate(identity_client, platform_engine, "finance-threshold", PASSWORD)

    denied = identity_client.put(
        "/api/v1/admin/approval-thresholds/STOCK_COUNT",
        json={"threshold": "100.00", "currency": "GBP", "requires_approval": False},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert denied.status_code == 403
    assert denied.json()["error"]["details"]["required_scope"] == "approvals:thresholds:manage"

    assert identity_client.post("/api/v1/auth/sign-out").status_code == 204
    _admin_sign_in(identity_client, platform_engine)

    first = identity_client.put(
        "/api/v1/admin/approval-thresholds/STOCK_COUNT",
        json={"threshold": "100.00", "currency": "GBP", "requires_approval": True},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert first.status_code == 200, first.text
    second = identity_client.put(
        "/api/v1/admin/approval-thresholds/STOCK_COUNT",
        json={"threshold": "200.00", "currency": "GBP", "requires_approval": False},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert second.status_code == 200, second.text

    audit = (
        identity_session.execute(
            select(AuditEvent)
            .where(AuditEvent.action == "approval.threshold_changed")
            .order_by(AuditEvent.id.desc())
        )
        .scalars()
        .first()
    )
    assert audit is not None
    assert audit.before_values is not None
    assert audit.after_values is not None
    assert audit.before_values["threshold"] == "100.0000"
    assert audit.before_values["currency"] == "GBP"
    assert audit.before_values["requires_approval"] is True
    assert Decimal(str(audit.after_values["threshold"])) == Decimal("200.00")
    assert audit.after_values["requires_approval"] is False
    assert audit.after_values["updated_by"] == ADMIN_LOGIN


def test_user_creation_audits_explicit_grants_and_reason(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    _admin_sign_in(identity_client, platform_engine)

    created = identity_client.post(
        "/api/v1/admin/users",
        json={
            "login": "grant-audit",
            "display_name": "Grant Audit",
            "password": PASSWORD,
            "permission_codes": ["reports:view"],
            "grant_reason": "Direct reporting grant.",
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert created.status_code == 201, created.text

    audit = identity_session.execute(
        select(AuditEvent).where(AuditEvent.action == "identity.user_created")
    ).scalar_one()
    assert audit.after_values is not None
    assert audit.after_values["permissions"] == ["reports:view"]
    assert audit.after_values["grant_reason"] == "Direct reporting grant."
    assert audit.after_values["sod_conflicts"] == []

    missing_reason = identity_client.post(
        "/api/v1/admin/users",
        json={
            "login": "grant-no-reason",
            "display_name": "Grant No Reason",
            "password": PASSWORD,
            "permission_codes": ["reports:view"],
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert missing_reason.status_code == 422
    assert missing_reason.json()["error"]["details"]["required_field"] == "grant_reason"


def test_user_creation_requires_sod_override_reason_for_create_and_approve_grants(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    _admin_sign_in(identity_client, platform_engine)

    payload = {
        "login": "sod-grant",
        "display_name": "SOD Grant",
        "password": PASSWORD,
        "permission_codes": [
            "purchasing:order:create",
            "purchasing:order:approve",
        ],
        "grant_reason": "Covers the buyer during the holiday period.",
    }
    denied = identity_client.post(
        "/api/v1/admin/users",
        json=payload,
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert denied.status_code == 422
    details = denied.json()["error"]["details"]
    assert details["required_field"] == "sod_override_reason"
    assert "PURCHASE_ORDER" in details["document_types"]

    allowed = identity_client.post(
        "/api/v1/admin/users",
        json={
            **payload,
            "sod_override_reason": "Temporary cover approved by the controller.",
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert allowed.status_code == 201, allowed.text

    audit = identity_session.execute(
        select(AuditEvent).where(AuditEvent.action == "identity.user_created")
    ).scalar_one()
    assert audit.after_values is not None
    assert audit.after_values["sod_override_reason"] == (
        "Temporary cover approved by the controller."
    )
    assert audit.after_values["sod_conflicts"] == ["PURCHASE_ORDER"]
    assert audit.after_values["permissions"] == [
        "purchasing:order:approve",
        "purchasing:order:create",
    ]


def test_break_glass_cannot_be_granted_to_yourself(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    admin_id = _admin_sign_in(identity_client, platform_engine)

    response = identity_client.post(
        "/api/v1/admin/break-glass",
        json={
            "user_id": admin_id,
            "reason": "Emergency month-end close while the finance lead is unavailable.",
            "duration_minutes": 10,
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert response.status_code == 403
    assert response.json()["error"]["details"]["policy"] == "no_self_grant"


def test_break_glass_revocation_rejects_a_normal_role_assignment(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    target = create_user(
        identity_session,
        login="normal-role-target",
        password=PASSWORD,
        role_codes=["VIEWER"],
    )
    assignment_id = identity_session.execute(
        select(UserRole.id).where(UserRole.user_id == target.id)
    ).scalar_one()

    _admin_sign_in(identity_client, platform_engine)
    response = identity_client.delete(
        f"/api/v1/admin/break-glass/{assignment_id}",
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert response.status_code == 422
    assert response.json()["error"]["details"]["role_code"] == "VIEWER"

    stored = identity_session.get(UserRole, assignment_id)
    assert stored is not None
    assert stored.revoked_at is None


def test_user_list_serializes_an_active_break_glass_grant(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    target = create_user(
        identity_session,
        login="break-glass-list",
        password=PASSWORD,
        role_codes=["VIEWER"],
    )
    _admin_sign_in(identity_client, platform_engine)
    granted = identity_client.post(
        "/api/v1/admin/break-glass",
        json={
            "user_id": str(target.id),
            "reason": "Emergency access for the year-end stock count.",
            "duration_minutes": 10,
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert granted.status_code == 201, granted.text

    listed = identity_client.get("/api/v1/admin/users", params={"page_size": 100})
    assert listed.status_code == 200, listed.text
    row = next(user for user in listed.json()["data"] if user["login"] == "break-glass-list")
    assert row["break_glass"]
    assert row["break_glass"][0]["role_code"] == "BREAK_GLASS"
    assert row["break_glass"][0]["assignment_id"] == granted.json()["assignment_id"]
