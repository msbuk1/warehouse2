"""X-16 sensitive fields and X-18 break-glass tests."""

from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import (
    PermissionDeniedError,
    ReauthenticationRequiredError,
    UnprocessableError,
)
from app.domains.identity.context import ActorContext
from app.domains.identity.models import UserRole
from app.domains.identity.sensitive import SensitiveFieldGate
from app.domains.identity.service import BreakGlassService, UserService
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_user,
    reauthenticate,
    sign_in,
)


def _actor(login: str, *permissions: str) -> ActorContext:
    return ActorContext(
        user_id=uuid.uuid4(),
        login=login,
        display_name=login.upper(),
        permissions=frozenset(permissions),
    )


def test_X_16_bank_detail_access_is_permission_gated_and_audited(
    identity_session: Session,
) -> None:
    no_access = _actor("no-access", "dashboard:view")
    gate = SensitiveFieldGate(identity_session, no_access)
    try:
        gate.read_bank_detail(
            entity_type="partner",
            entity_id="SUP-1",
            field="bank_account_number",
            value="12345678",
        )
    except PermissionDeniedError:
        pass
    else:  # pragma: no cover - the assertion is the test
        raise AssertionError("Reading bank details requires partners:banking:view.")

    view_only = _actor("view-only", "partners:banking:view")
    value = SensitiveFieldGate(identity_session, view_only).read_bank_detail(
        entity_type="partner",
        entity_id="SUP-1",
        field="bank_account_number",
        value="12345678",
    )
    assert value == "12345678"
    read_audit = identity_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "identity.sensitive_field_read",
            AuditEvent.actor == "view-only",
        )
    ).scalar_one()
    assert read_audit.privileged is True
    assert read_audit.after_values is not None
    assert read_audit.after_values["value"] == "****5678"

    try:
        SensitiveFieldGate(identity_session, view_only).write_bank_detail(
            entity_type="partner",
            entity_id="SUP-1",
            field="bank_account_number",
            before="12345678",
            after="87654321",
        )
    except PermissionDeniedError:
        pass
    else:  # pragma: no cover - the assertion is the test
        raise AssertionError("Writing bank details requires partners:banking:edit.")

    editor = _actor("editor", "partners:banking:view", "partners:banking:edit")
    SensitiveFieldGate(identity_session, editor).write_bank_detail(
        entity_type="partner",
        entity_id="SUP-1",
        field="bank_account_number",
        before="12345678",
        after="87654321",
    )
    write_audit = identity_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "identity.sensitive_field_written",
            AuditEvent.actor == "editor",
        )
    ).scalar_one()
    assert write_audit.before_values is not None
    assert write_audit.after_values is not None
    assert write_audit.before_values["value"] == "****5678"
    assert write_audit.after_values["value"] == "****4321"


def test_X_18_break_glass_is_time_bound_and_audited(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    target = create_user(
        identity_session,
        login="break-glass-target",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    sign_in(identity_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    reauthenticate(identity_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)

    response = identity_client.post(
        "/api/v1/admin/break-glass",
        json={
            "user_id": str(target.id),
            "reason": "Emergency month-end close while the finance lead is unavailable.",
            "duration_minutes": 10,
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert response.status_code == 201, response.text
    grant = response.json()
    assert grant["is_active"] is True
    assert grant["reason"].startswith("Emergency month-end close")
    assert datetime.fromisoformat(grant["expires_at"]) > datetime.now(UTC)

    audit = identity_session.execute(
        select(AuditEvent).where(AuditEvent.action == "identity.break_glass_granted")
    ).scalar_one()
    assert audit.privileged is True
    assert audit.actor == ADMIN_LOGIN
    assert audit.reason is not None

    # Replacing normal roles must not silently revoke the explicit break-glass grant.
    UserService(identity_session, get_settings()).set_roles(
        actor=ActorContext(
            user_id=uuid.uuid4(),
            login="admin",
            display_name="Admin",
            permissions=frozenset({"identity:users:manage"}),
        ),
        user_id=target.id,
        role_codes=["VIEWER"],
    )

    assert identity_client.post("/api/v1/auth/sign-out").status_code == 204
    sign_in(identity_client, platform_engine, "break-glass-target", "password-123456")
    elevated = identity_client.get("/api/v1/auth/session").json()
    assert "accounting:period:close" in elevated["user"]["permissions"]
    assert elevated["user"]["break_glass"]

    assignment = identity_session.get(UserRole, uuid.UUID(grant["assignment_id"]))
    assert assignment is not None
    assignment.assigned_at = datetime.now(UTC) - timedelta(minutes=20)
    assignment.expires_at = datetime.now(UTC) - timedelta(minutes=10)
    identity_session.commit()

    expired = identity_client.get("/api/v1/auth/session").json()
    assert "accounting:period:close" not in expired["user"]["permissions"]
    assert expired["user"]["break_glass"] == []


def test_X_18_break_glass_service_requires_the_request_scope(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    target = create_user(
        identity_session,
        login="scope-target",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    actor = ActorContext(
        user_id=uuid.uuid4(),
        login="scope-admin",
        display_name="Scope Admin",
        permissions=frozenset({"identity:users:manage", "identity:break_glass:view"}),
        reauthenticated_at=datetime.now(UTC),
    )

    with pytest.raises(PermissionDeniedError) as denied:
        BreakGlassService(identity_session, get_settings()).grant(
            actor=actor,
            target=target,
            reason="Emergency month-end close while the finance lead is unavailable.",
            duration_minutes=10,
        )

    assert denied.value.details is not None
    assert denied.value.details["required_scope"] == "identity:break_glass:request"


def test_X_18_break_glass_service_requires_fresh_reauthentication(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    target = create_user(
        identity_session,
        login="reauth-target",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    service = BreakGlassService(identity_session, get_settings())
    base = ActorContext(
        user_id=uuid.uuid4(),
        login="reauth-admin",
        display_name="Reauth Admin",
        permissions=frozenset({"identity:break_glass:request"}),
    )

    with pytest.raises(ReauthenticationRequiredError):
        service.grant(
            actor=replace(base, reauthenticated_at=datetime.now(UTC) - timedelta(hours=2)),
            target=target,
            reason="Emergency month-end close while the finance lead is unavailable.",
            duration_minutes=10,
        )

    granted = service.grant(
        actor=replace(base, reauthenticated_at=datetime.now(UTC)),
        target=target,
        reason="Emergency month-end close while the finance lead is unavailable.",
        duration_minutes=10,
    )

    with pytest.raises(ReauthenticationRequiredError):
        service.revoke(actor=base, assignment_id=granted.assignment_id)
    with pytest.raises(ReauthenticationRequiredError):
        service.revoke(
            actor=replace(base, reauthenticated_at=datetime.now(UTC) - timedelta(hours=2)),
            assignment_id=granted.assignment_id,
        )

    service.revoke(
        actor=replace(base, reauthenticated_at=datetime.now(UTC)),
        assignment_id=granted.assignment_id,
    )
    stored = identity_session.get(UserRole, granted.assignment_id)
    assert stored is not None
    assert stored.revoked_at is not None


def test_X_18_no_implicit_god_mode(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    user = create_user(
        identity_session,
        login="no-roles",
        password="password-123456",
    )
    admin_actor = ActorContext(
        user_id=uuid.uuid4(),
        login="admin",
        display_name="Admin",
        permissions=frozenset({"identity:users:manage", "identity:grants:manage"}),
    )
    with pytest.raises(UnprocessableError):
        UserService(identity_session, get_settings()).set_roles(
            actor=admin_actor,
            user_id=user.id,
            role_codes=["BREAK_GLASS"],
        )

    sign_in(identity_client, platform_engine, "no-roles", "password-123456")

    session = identity_client.get("/api/v1/auth/session")
    assert session.status_code == 200
    permissions = set(session.json()["user"]["permissions"])
    assert permissions == {"identity:self"}

    denied = identity_client.get("/api/v1/admin/users")
    assert denied.status_code == 403
    assert "system:admin" not in permissions
