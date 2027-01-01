"""X-15 segregation of duties and X-26 approval aggregate tests."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import PermissionDeniedError, UnprocessableError
from app.domains.identity.approvals import ApprovalPolicyService, ApprovalService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import (
    Approval,
    ApprovalThreshold,
    AppUser,
    Role,
    RolePermission,
    UserPermission,
)
from app.domains.identity.policy import (
    ADMINISTRATOR_CODE,
    APPROVAL_DOCUMENT_POLICIES,
    OPERATIONS_CODE,
    SUPERVISOR_CODE,
    THRESHOLDS_MANAGE_PERMISSION,
)
from app.domains.identity.seed import seed_identity
from app.domains.identity.service import RoleService, UserService
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    create_role,
    create_user,
    reauthenticate,
    sign_in,
)

PASSWORD = "password-123456"


def _set_threshold(
    session: Session,
    document_type: str = "PURCHASE_ORDER",
    *,
    threshold: str = "1000.0000",
    requires_approval: bool = True,
) -> None:
    existing = session.execute(
        select(ApprovalThreshold).where(ApprovalThreshold.document_type == document_type)
    ).scalar_one_or_none()
    if existing is None:
        session.add(
            ApprovalThreshold(
                document_type=document_type,
                threshold=Decimal(threshold),
                requires_approval=requires_approval,
            )
        )
    else:
        existing.threshold = Decimal(threshold)
        existing.requires_approval = requires_approval
    session.commit()


def _actor_for(
    session: Session,
    user: AppUser,
    *,
    reauthenticated_at: datetime | None = None,
) -> ActorContext:
    access = UserService(session, get_settings()).effective_access(user.id)
    return ActorContext(
        user_id=user.id,
        login=user.login,
        display_name=user.display_name,
        roles=access.roles,
        permissions=access.permissions,
        explicit_permissions=access.explicit_permissions,
        reauthenticated_at=reauthenticated_at,
    )


def _request_approval(
    session: Session,
    *,
    requester: AppUser,
    value: str = "2500.00",
    reason: str = "High value commitment.",
    document_type: str = "PURCHASE_ORDER",
    document_id: str = "PO-20261206-001",
    reauthenticated_at: datetime | None = None,
) -> Approval:
    return ApprovalService(session, get_settings()).request(
        actor=_actor_for(session, requester, reauthenticated_at=reauthenticated_at),
        document_type=document_type,
        document_id=document_id,
        document_created_by_user_id=requester.id,
        value=Decimal(value),
        reason=reason,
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


def _admin_actor(*permissions: str) -> ActorContext:
    return ActorContext(
        user_id=uuid.uuid4(),
        login="admin",
        display_name="Admin",
        permissions=frozenset({*permissions, "identity:self"}),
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
        password=PASSWORD,
        role_codes=["ORDER_CREATOR"],
    )
    approval = _request_approval(identity_session, requester=creator)

    sign_in(identity_client, platform_engine, "order-creator", PASSWORD)
    reauthenticate(identity_client, platform_engine, "order-creator", PASSWORD)
    denied = _decide(identity_client, str(approval.id))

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
        password=PASSWORD,
        role_codes=["ORDER_BOTH"],
    )
    approval = _request_approval(identity_session, requester=creator)
    assert approval.document_created_by_user_id == creator.id

    sign_in(identity_client, platform_engine, "order-both", PASSWORD)
    reauthenticate(identity_client, platform_engine, "order-both", PASSWORD)

    denied = _decide(identity_client, str(approval.id))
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

    allowed = _decide(identity_client, str(approval.id))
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
    assert audit.after_values["creator_unknown"] is False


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
        password=PASSWORD,
        role_codes=["REQUESTER"],
    )
    create_user(
        identity_session,
        login="approver",
        password=PASSWORD,
        role_codes=["APPROVER"],
    )
    approval = _request_approval(identity_session, requester=requester)

    assert approval.status == "PENDING"
    assert approval.requested_by == "requester"
    assert approval.document_created_by_user_id == requester.id
    assert approval.decided_by is None
    assert approval.requested_at
    assert approval.threshold == Decimal("1000.0000")
    assert approval.value == Decimal("2500.00")
    assert approval.reason == "High value commitment."
    assert "document_status" not in Approval.__table__.columns

    sign_in(identity_client, platform_engine, "approver", PASSWORD)
    reauthenticate(identity_client, platform_engine, "approver", PASSWORD)
    decided = _decide(identity_client, str(approval.id))

    assert decided.status_code == 200, decided.text
    assert decided.json()["status"] == "APPROVED"
    assert decided.json()["document_id"] == "PO-20261206-001"


def test_X_26_approval_creation_is_service_only_and_requires_creator_and_reason(
    identity_client: TestClient,
    identity_session: Session,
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
        password=PASSWORD,
        role_codes=["REQUESTER"],
    )
    service = ApprovalService(identity_session, get_settings())
    actor = _actor_for(identity_session, requester)

    with pytest.raises(UnprocessableError):
        service.request(
            actor=actor,
            document_type="PURCHASE_ORDER",
            document_id="PO-NO-CREATOR",
            document_created_by_user_id=uuid.uuid4(),
            value=Decimal("2500.00"),
            reason="High value commitment.",
        )
    for reason in ("", "  ", "ab"):
        with pytest.raises(UnprocessableError) as denied:
            service.request(
                actor=actor,
                document_type="PURCHASE_ORDER",
                document_id="PO-NO-REASON",
                document_created_by_user_id=requester.id,
                value=Decimal("2500.00"),
                reason=reason,
            )
        assert denied.value.details == {"required_field": "reason"}

    removed = identity_client.post(
        "/api/v1/admin/approvals",
        json={
            "document_type": "PURCHASE_ORDER",
            "document_id": "PO-FORGED",
            "document_created_by_user_id": str(requester.id),
            "value": "2500.00",
            "reason": "Forged creator.",
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert removed.status_code == 405


def test_X_26_below_threshold_requires_explicit_override(
    seeded_identity: object,
    identity_session: Session,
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
        password=PASSWORD,
        role_codes=["REQUESTER"],
    )

    with pytest.raises(UnprocessableError):
        _request_approval(identity_session, requester=requester, value="500.00")

    _grant_override(
        identity_session,
        user_id=requester.id,
        permission_code="approvals:override:threshold",
    )
    allowed = _request_approval(
        identity_session,
        requester=requester,
        value="500.00",
        reauthenticated_at=datetime.now(UTC),
    )
    assert allowed.status == "PENDING"

    audit = identity_session.execute(
        select(AuditEvent).where(AuditEvent.action == "approval.requested")
    ).scalar_one()
    assert audit.privileged is True
    assert audit.after_values is not None
    assert audit.after_values["threshold_override"] is True
    assert audit.reason == "High value commitment."


def test_X_26_disabled_approval_policy_requires_explicit_override(
    seeded_identity: object,
    identity_session: Session,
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
        password=PASSWORD,
        role_codes=["COUNTER"],
    )

    with pytest.raises(UnprocessableError):
        _request_approval(
            identity_session,
            requester=counter,
            document_type="STOCK_COUNT",
            document_id="COUNT-1",
            value="5000.00",
            reason="Count variance needs a second pair of eyes.",
        )

    _grant_override(
        identity_session,
        user_id=counter.id,
        permission_code="approvals:override:threshold",
    )
    allowed = _request_approval(
        identity_session,
        requester=counter,
        document_type="STOCK_COUNT",
        document_id="COUNT-1",
        value="5000.00",
        reason="Count variance needs a second pair of eyes.",
        reauthenticated_at=datetime.now(UTC),
    )
    assert allowed.status == "PENDING"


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
        password=PASSWORD,
        role_codes=["REQUESTER"],
    )
    create_user(
        identity_session,
        login="generic-approver",
        password=PASSWORD,
        role_codes=["GENERIC_APPROVER"],
    )
    approval = _request_approval(identity_session, requester=requester)

    sign_in(identity_client, platform_engine, "generic-approver", PASSWORD)
    reauthenticate(identity_client, platform_engine, "generic-approver", PASSWORD)
    denied = _decide(identity_client, str(approval.id))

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
        password=PASSWORD,
        role_codes=["REQUESTER"],
    )
    create_user(
        identity_session,
        login="approver",
        password=PASSWORD,
        role_codes=["APPROVER"],
    )
    approval = _request_approval(identity_session, requester=requester)

    sign_in(identity_client, platform_engine, "approver", PASSWORD)
    reauthenticate(identity_client, platform_engine, "approver", PASSWORD)

    first = _decide(identity_client, str(approval.id))
    assert first.status_code == 200, first.text
    second = _decide(identity_client, str(approval.id))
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
        ApprovalService(identity_session, get_settings()).request(
            actor=actor,
            document_type=document_type,
            document_id="DOC-1",
            document_created_by_user_id=uuid.uuid4(),
            value=Decimal("10.00"),
            reason="Event documents have no approval gate.",
        )


def test_X_15_role_bundle_conflict_requires_override_at_creation(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    create_role(
        identity_session,
        code="BOTH_DUTIES",
        permission_codes=["purchasing:order:create", "purchasing:order:approve"],
    )
    service = UserService(identity_session, get_settings())
    actor = _admin_actor("identity:users:manage", "identity:grants:manage")

    with pytest.raises(UnprocessableError) as denied:
        service.create_user(
            actor=actor,
            login="role-conflict",
            display_name="Role Conflict",
            password=PASSWORD,
            role_codes=["BOTH_DUTIES"],
        )
    assert denied.value.details is not None
    assert denied.value.details["required_field"] == "sod_override_reason"
    document_types = denied.value.details["document_types"]
    assert isinstance(document_types, list)
    assert "PURCHASE_ORDER" in document_types

    service.create_user(
        actor=actor,
        login="role-conflict",
        display_name="Role Conflict",
        password=PASSWORD,
        role_codes=["BOTH_DUTIES"],
        sod_override_reason="Temporary cover approved by the controller.",
    )
    audit = identity_session.execute(
        select(AuditEvent).where(AuditEvent.action == "identity.user_created")
    ).scalar_one()
    assert audit.after_values is not None
    assert audit.after_values["sod_conflicts"] == ["PURCHASE_ORDER"]
    assert audit.after_values["sod_override_reason"] == (
        "Temporary cover approved by the controller."
    )


def test_X_15_mixed_role_and_grant_conflict_requires_override(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    create_role(
        identity_session,
        code="PO_CREATOR_ONLY",
        permission_codes=["purchasing:order:create"],
    )
    service = UserService(identity_session, get_settings())
    actor = _admin_actor("identity:users:manage", "identity:grants:manage")

    with pytest.raises(UnprocessableError) as denied:
        service.create_user(
            actor=actor,
            login="mixed-conflict",
            display_name="Mixed Conflict",
            password=PASSWORD,
            role_codes=["PO_CREATOR_ONLY"],
            permission_codes=["purchasing:order:approve"],
            grant_reason="Direct approval grant.",
        )
    assert denied.value.details is not None
    assert denied.value.details["required_field"] == "sod_override_reason"

    user = service.create_user(
        actor=actor,
        login="mixed-conflict",
        display_name="Mixed Conflict",
        password=PASSWORD,
        role_codes=["PO_CREATOR_ONLY"],
        permission_codes=["purchasing:order:approve"],
        grant_reason="Direct approval grant.",
        sod_override_reason="Cover approved by the controller.",
    )

    create_role(
        identity_session,
        code="PO_CREATOR_GRANTS",
        permission_codes=["purchasing:order:create"],
    )
    target = create_user(
        identity_session,
        login="grant-change",
        password=PASSWORD,
        role_codes=["PO_CREATOR_GRANTS"],
    )
    with pytest.raises(UnprocessableError) as denied_grant:
        service.set_explicit_permissions(
            actor=actor,
            user_id=target.id,
            permission_codes=["purchasing:order:approve"],
            reason="Grant approval duty.",
        )
    assert denied_grant.value.details is not None
    assert denied_grant.value.details["required_field"] == "sod_override_reason"

    service.set_explicit_permissions(
        actor=actor,
        user_id=target.id,
        permission_codes=["purchasing:order:approve"],
        reason="Grant approval duty.",
        sod_override_reason="Cover approved by the controller.",
    )
    audit = (
        identity_session.execute(
            select(AuditEvent)
            .where(AuditEvent.action == "identity.user_permissions_changed")
            .order_by(AuditEvent.id.desc())
        )
        .scalars()
        .first()
    )
    assert audit is not None
    assert audit.after_values is not None
    assert audit.after_values["sod_conflicts"] == ["PURCHASE_ORDER"]
    assert audit.after_values["sod_override_reason"] == ("Cover approved by the controller.")
    assert user.login == "mixed-conflict"


def test_X_15_role_change_into_conflict_requires_override(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    create_role(
        identity_session,
        code="BOTH_DUTIES",
        permission_codes=["purchasing:order:create", "purchasing:order:approve"],
    )
    target = create_user(
        identity_session,
        login="role-change",
        password=PASSWORD,
        role_codes=["VIEWER"],
    )
    service = UserService(identity_session, get_settings())
    actor = _admin_actor("identity:users:manage")

    with pytest.raises(UnprocessableError) as denied:
        service.set_roles(actor=actor, user_id=target.id, role_codes=["BOTH_DUTIES"])
    assert denied.value.details is not None
    assert denied.value.details["required_field"] == "sod_override_reason"

    service.set_roles(
        actor=actor,
        user_id=target.id,
        role_codes=["BOTH_DUTIES"],
        sod_override_reason="Temporary cover approved by the controller.",
    )
    audit = (
        identity_session.execute(
            select(AuditEvent)
            .where(AuditEvent.action == "identity.user_roles_changed")
            .order_by(AuditEvent.id.desc())
        )
        .scalars()
        .first()
    )
    assert audit is not None
    assert audit.after_values is not None
    assert audit.after_values["sod_conflicts"] == ["PURCHASE_ORDER"]
    assert audit.after_values["sod_override_reason"] == (
        "Temporary cover approved by the controller."
    )


def test_X_15_operations_bundle_separates_count_creation_and_approval(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    def permissions_for(code: str) -> set[str]:
        role = identity_session.execute(select(Role).where(Role.code == code)).scalar_one()
        return set(
            identity_session.execute(
                select(RolePermission.permission_code).where(RolePermission.role_id == role.id)
            )
            .scalars()
            .all()
        )

    operations = permissions_for(OPERATIONS_CODE)
    assert "inventory:count:create" in operations
    assert "inventory:count:approve" not in operations
    assert "approvals:request" in operations

    supervisor = permissions_for(SUPERVISOR_CODE)
    assert {"inventory:count:approve", "approvals:decide"} <= supervisor


def test_seed_removes_a_stale_operations_count_approval(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    operations = identity_session.execute(
        select(Role).where(Role.code == OPERATIONS_CODE)
    ).scalar_one()
    identity_session.add(
        RolePermission(
            role_id=operations.id,
            permission_code="inventory:count:approve",
        )
    )
    identity_session.commit()

    seed_identity(identity_session, admin_login=ADMIN_LOGIN, commit=True)

    assert (
        identity_session.execute(
            select(RolePermission).where(
                RolePermission.role_id == operations.id,
                RolePermission.permission_code == "inventory:count:approve",
            )
        ).scalar_one_or_none()
        is None
    )


def test_X_26_missing_threshold_row_fails_closed(identity_session: Session) -> None:
    required, threshold = ApprovalPolicyService(identity_session).requires_approval(
        "PURCHASE_ORDER", Decimal("10.00")
    )

    assert required is True
    assert threshold is None


def test_seed_creates_fail_closed_thresholds(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    rows = identity_session.execute(select(ApprovalThreshold)).scalars().all()

    assert {row.document_type for row in rows} == set(APPROVAL_DOCUMENT_POLICIES)
    for row in rows:
        assert row.requires_approval is True
        assert row.threshold == Decimal("0.0000")


def test_threshold_scope_is_limited_to_administrators_by_seed(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    custom = create_role(
        identity_session,
        code="CUSTOM_ADMIN",
        permission_codes=[THRESHOLDS_MANAGE_PERMISSION],
    )
    create_user(
        identity_session,
        login="threshold-grant",
        password=PASSWORD,
        permission_codes=[THRESHOLDS_MANAGE_PERMISSION],
    )

    seed_identity(identity_session, admin_login=ADMIN_LOGIN, commit=True)

    assert (
        identity_session.execute(
            select(RolePermission).where(
                RolePermission.role_id == custom.id,
                RolePermission.permission_code == THRESHOLDS_MANAGE_PERMISSION,
            )
        ).scalar_one_or_none()
        is None
    )
    assert (
        identity_session.execute(
            select(UserPermission).where(
                UserPermission.permission_code == THRESHOLDS_MANAGE_PERMISSION
            )
        ).scalar_one_or_none()
        is None
    )
    administrator = identity_session.execute(
        select(Role).where(Role.code == ADMINISTRATOR_CODE)
    ).scalar_one()
    assert (
        identity_session.execute(
            select(RolePermission).where(
                RolePermission.role_id == administrator.id,
                RolePermission.permission_code == THRESHOLDS_MANAGE_PERMISSION,
            )
        ).scalar_one_or_none()
        is not None
    )


def test_threshold_scope_cannot_be_granted_outside_the_administrator(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    actor = _admin_actor("identity:roles:manage", "identity:users:manage", "identity:grants:manage")
    roles = RoleService(identity_session, get_settings())
    users = UserService(identity_session, get_settings())

    with pytest.raises(UnprocessableError):
        roles.create_role(
            actor=actor,
            code="THRESHOLD_MANAGER",
            name="Threshold manager",
            description="Should be rejected.",
            requires_mfa=False,
            permission_codes=[THRESHOLDS_MANAGE_PERMISSION],
        )

    custom = create_role(identity_session, code="CUSTOM", permission_codes=["dashboard:view"])
    with pytest.raises(UnprocessableError):
        roles.set_permissions(
            actor=actor,
            role_id=custom.id,
            permission_codes=[THRESHOLDS_MANAGE_PERMISSION],
        )

    viewer = create_user(
        identity_session,
        login="threshold-viewer",
        password=PASSWORD,
        role_codes=["VIEWER"],
    )
    with pytest.raises(UnprocessableError):
        users.set_explicit_permissions(
            actor=actor,
            user_id=viewer.id,
            permission_codes=[THRESHOLDS_MANAGE_PERMISSION],
            reason="Attempt to hold the threshold scope.",
        )

    admin = identity_session.execute(
        select(AppUser).where(AppUser.login == ADMIN_LOGIN)
    ).scalar_one()
    users.set_roles(
        actor=actor,
        user_id=admin.id,
        role_codes=[ADMINISTRATOR_CODE],
        sod_override_reason="Administrators hold every duty by definition.",
    )
    users.set_explicit_permissions(
        actor=actor,
        user_id=admin.id,
        permission_codes=[THRESHOLDS_MANAGE_PERMISSION],
        reason="Administrator keeps the threshold scope.",
        sod_override_reason="Administrators hold every duty by definition.",
    )

    with pytest.raises(UnprocessableError):
        users.set_roles(actor=actor, user_id=admin.id, role_codes=["VIEWER"])


def test_X_17_decide_does_not_require_fresh_reauthentication(
    seeded_identity: object,
    identity_session: Session,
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
        password=PASSWORD,
        role_codes=["REQUESTER"],
    )
    approval = _request_approval(identity_session, requester=requester)
    service = ApprovalService(identity_session, get_settings())

    def service_approver(reauthenticated_at: datetime | None = None) -> ActorContext:
        return ActorContext(
            user_id=uuid.uuid4(),
            login="service-approver",
            display_name="Service Approver",
            permissions=frozenset({"approvals:decide", "purchasing:order:approve"}),
            reauthenticated_at=reauthenticated_at,
        )

    # A signed-in approver without fresh re-authentication may still decide
    # (issue 153); blank reasons and missing permissions still refuse.
    with pytest.raises(UnprocessableError):
        service.decide(
            actor=service_approver(),
            approval_id=approval.id,
            decision="APPROVED",
            reason=" ",
        )
    with pytest.raises(PermissionDeniedError):
        service.decide(
            actor=ActorContext(
                user_id=uuid.uuid4(),
                login="unscoped-approver",
                display_name="Unscoped Approver",
                permissions=frozenset(),
            ),
            approval_id=approval.id,
            decision="APPROVED",
            reason="Checked against budget.",
        )

    decided = service.decide(
        actor=service_approver(),
        approval_id=approval.id,
        decision="APPROVED",
        reason="Checked against budget.",
    )
    assert decided.status == "APPROVED"

    second = _request_approval(
        identity_session,
        requester=requester,
        document_id="PO-20261206-002",
    )
    rejected = service.decide(
        actor=service_approver(datetime.now(UTC) - timedelta(hours=2)),
        approval_id=second.id,
        decision="REJECTED",
        reason="Checked against budget.",
    )
    assert rejected.status == "REJECTED"


def test_X_17_decide_over_http_without_fresh_reauthentication(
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
        login="http-requester",
        password=PASSWORD,
        role_codes=["REQUESTER"],
    )
    create_user(
        identity_session,
        login="http-approver",
        password=PASSWORD,
        role_codes=["APPROVER"],
    )
    approval = _request_approval(identity_session, requester=requester)

    # Signed in but never re-authenticated: the decision still succeeds.
    sign_in(identity_client, platform_engine, "http-approver", PASSWORD)
    decided = _decide(identity_client, str(approval.id))
    assert decided.status_code == 200, decided.text
    assert decided.json()["status"] == "APPROVED"

    # The permission refusal still applies over HTTP.
    second = _request_approval(
        identity_session,
        requester=requester,
        document_id="PO-20261206-002",
    )
    sign_in(identity_client, platform_engine, "http-requester", PASSWORD)
    denied = _decide(identity_client, str(second.id))
    assert denied.status_code == 403
    body = denied.json()
    assert body["error"]["code"] == "forbidden"
    assert body["error"]["details"]["required_scope"] == "approvals:decide"


def test_X_26_unknown_creator_requires_segregation_override(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    _set_threshold(identity_session)
    create_role(
        identity_session,
        code="APPROVER",
        permission_codes=["purchasing:order:approve", "approvals:decide"],
    )
    approver = create_user(
        identity_session,
        login="legacy-approver",
        password=PASSWORD,
        role_codes=["APPROVER"],
    )
    approval = Approval(
        document_type="PURCHASE_ORDER",
        document_id="PO-LEGACY",
        status="PENDING",
        requested_by="legacy-requester",
        document_created_by_user_id=None,
        threshold=Decimal("1000.0000"),
        value=Decimal("2500.00"),
        reason="Legacy row with unknown creator.",
    )
    identity_session.add(approval)
    identity_session.commit()

    service = ApprovalService(identity_session, get_settings())
    with pytest.raises(PermissionDeniedError):
        service.decide(
            actor=_actor_for(identity_session, approver, reauthenticated_at=datetime.now(UTC)),
            approval_id=approval.id,
            decision="APPROVED",
            reason="Checked against budget.",
        )

    _grant_override(
        identity_session,
        user_id=approver.id,
        permission_code="approvals:override:segregation",
    )
    decided = service.decide(
        actor=_actor_for(identity_session, approver, reauthenticated_at=datetime.now(UTC)),
        approval_id=approval.id,
        decision="APPROVED",
        reason="Checked against budget.",
    )
    assert decided.status == "APPROVED"

    audit = identity_session.execute(
        select(AuditEvent).where(AuditEvent.action == "approval.approved")
    ).scalar_one()
    assert audit.after_values is not None
    assert audit.after_values["creator_unknown"] is True
    assert audit.after_values["self_approval"] is False
    assert audit.after_values["segregation_override"] is True
