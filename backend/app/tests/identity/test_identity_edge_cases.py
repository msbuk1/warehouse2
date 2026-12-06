"""Regressions for the remaining authorization and MFA edge cases (X-13 … X-18, X-26)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, update
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import (
    PermissionDeniedError,
    ReauthenticationRequiredError,
    UnprocessableError,
)
from app.core.field_crypto import FieldCipher
from app.core.security import generate_totp_secret, totp_code, verify_totp_counter
from app.domains.identity.approvals import ApprovalService
from app.domains.identity.context import ActorContext, BreakGlassGrant
from app.domains.identity.models import (
    ApprovalThreshold,
    AppUser,
    MfaCredential,
    Permission,
    Role,
    UserPermission,
    UserRole,
)
from app.domains.identity.policy import (
    ADMINISTRATOR_CODE,
    APPROVAL_DOCUMENT_POLICIES,
    BREAK_GLASS_CODE,
    BREAK_GLASS_WITHHELD_PERMISSIONS,
    THRESHOLDS_MANAGE_PERMISSION,
    is_sensitive_permission,
)
from app.domains.identity.service import (
    BreakGlassService,
    MfaService,
    RoleService,
    SessionService,
    UserService,
)
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import (
    create_role,
    create_user,
    credential_for,
    mfa_code_for,
    reauthenticate,
    sign_in,
)

PASSWORD = "password-123456"


def _admin_actor(*permissions: str, roles: tuple[str, ...] = ()) -> ActorContext:
    return ActorContext(
        user_id=uuid.uuid4(),
        login="admin",
        display_name="Admin",
        roles=roles,
        permissions=frozenset({*permissions, "identity:self"}),
        reauthenticated_at=datetime.now(UTC),
    )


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


def _latest_audit(session: Session, action: str) -> AuditEvent:
    row = (
        session.execute(
            select(AuditEvent).where(AuditEvent.action == action).order_by(AuditEvent.id.desc())
        )
        .scalars()
        .first()
    )
    assert row is not None
    return row


# --------------------------------------------------------------------------
# Finding 1 — role bundle edits must respect the holders' SOD
# --------------------------------------------------------------------------


def test_X_15_role_permission_edit_requires_sod_reason_for_a_holder(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    role = create_role(
        identity_session,
        code="PO_CREATOR",
        permission_codes=["purchasing:order:create"],
    )
    create_user(
        identity_session,
        login="po-creator-holder",
        password=PASSWORD,
        role_codes=["PO_CREATOR"],
    )
    service = RoleService(identity_session, get_settings())
    actor = _admin_actor("identity:roles:manage")

    with pytest.raises(UnprocessableError) as denied:
        service.set_permissions(
            actor=actor,
            role_id=role.id,
            permission_codes=["purchasing:order:create", "purchasing:order:approve"],
        )
    assert denied.value.details is not None
    assert denied.value.details["required_field"] == "sod_override_reason"
    assert denied.value.details["holders"] == 1
    document_types = denied.value.details["document_types"]
    assert isinstance(document_types, list)
    assert "PURCHASE_ORDER" in document_types

    service.set_permissions(
        actor=actor,
        role_id=role.id,
        permission_codes=["purchasing:order:create", "purchasing:order:approve"],
        sod_override_reason="Temporary cover approved by the controller.",
    )
    audit = _latest_audit(identity_session, "identity.role_permissions_changed")
    assert audit.after_values is not None
    assert audit.after_values["sod_conflicts"] == ["PURCHASE_ORDER"]
    assert audit.after_values["sod_override_reason"] == (
        "Temporary cover approved by the controller."
    )

    viewer = identity_session.execute(select(Role).where(Role.code == "VIEWER")).scalar_one()
    with pytest.raises(UnprocessableError) as system_denied:
        service.set_permissions(
            actor=actor,
            role_id=viewer.id,
            permission_codes=["purchasing:order:create", "purchasing:order:approve"],
        )
    assert system_denied.value.details is not None
    assert system_denied.value.details["required_field"] == "sod_override_reason"


# --------------------------------------------------------------------------
# Finding 2 — threshold overrides need fresh re-authentication
# --------------------------------------------------------------------------


def test_X_26_threshold_override_requires_fresh_reauthentication(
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
        login="threshold-override-requester",
        password=PASSWORD,
        role_codes=["REQUESTER"],
    )
    _grant_override(
        identity_session,
        user_id=requester.id,
        permission_code="approvals:override:threshold",
    )
    service = ApprovalService(identity_session, get_settings())

    with pytest.raises(ReauthenticationRequiredError):
        service.request(
            actor=_actor_for(
                identity_session,
                requester,
                reauthenticated_at=datetime.now(UTC) - timedelta(hours=2),
            ),
            document_type="PURCHASE_ORDER",
            document_id="PO-STALE-OVERRIDE",
            document_created_by_user_id=requester.id,
            value=Decimal("500.00"),
            reason="Below-threshold commitment with cover.",
        )

    approval = service.request(
        actor=_actor_for(
            identity_session,
            requester,
            reauthenticated_at=datetime.now(UTC),
        ),
        document_type="PURCHASE_ORDER",
        document_id="PO-STALE-OVERRIDE",
        document_created_by_user_id=requester.id,
        value=Decimal("500.00"),
        reason="Below-threshold commitment with cover.",
    )
    assert approval.status == "PENDING"


# --------------------------------------------------------------------------
# Finding 3 — break-glass cannot carry both sides of an approval pair
# --------------------------------------------------------------------------


def test_X_18_break_glass_bundle_cannot_create_and_approve(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    role = identity_session.execute(select(Role).where(Role.code == BREAK_GLASS_CODE)).scalar_one()
    permissions = set(RoleService(identity_session, get_settings()).permissions_for_role(role.id))
    for policy in APPROVAL_DOCUMENT_POLICIES.values():
        assert not {policy.create_permission, policy.approve_permission}.issubset(permissions)

    target = create_user(
        identity_session,
        login="break-glass-sod-target",
        password=PASSWORD,
        role_codes=["VIEWER"],
    )
    actor = _admin_actor("identity:break_glass:request")
    BreakGlassService(identity_session, get_settings()).grant(
        actor=actor,
        target=target,
        reason="Emergency month-end close while the finance lead is unavailable.",
        duration_minutes=10,
    )
    access = UserService(identity_session, get_settings()).effective_access(target.id)
    for policy in APPROVAL_DOCUMENT_POLICIES.values():
        pair = {policy.create_permission, policy.approve_permission}
        assert not pair.issubset(access.permissions)


# --------------------------------------------------------------------------
# Finding 4 — grant edits load an active break-glass bundle by role id
# --------------------------------------------------------------------------


def test_X_15_grant_edit_includes_active_break_glass_bundle(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    target = create_user(
        identity_session,
        login="grant-break-glass-holder",
        password=PASSWORD,
        role_codes=["VIEWER"],
    )
    role = identity_session.execute(select(Role).where(Role.code == BREAK_GLASS_CODE)).scalar_one()
    identity_session.add(
        UserRole(
            user_id=target.id,
            role_id=role.id,
            assigned_by="test",
            expires_at=datetime.now(UTC) + timedelta(minutes=10),
            reason="Emergency access for the test.",
        )
    )
    identity_session.commit()
    service = UserService(identity_session, get_settings())
    actor = _admin_actor("identity:grants:manage")

    updated = service.set_explicit_permissions(
        actor=actor,
        user_id=target.id,
        permission_codes=["reports:view"],
        reason="Reporting grant alongside the emergency bundle.",
    )
    access = service.effective_access(updated.id)
    assert "reports:view" in access.explicit_permissions
    assert "purchasing:order:create" in access.permissions

    with pytest.raises(UnprocessableError) as denied:
        service.set_explicit_permissions(
            actor=actor,
            user_id=target.id,
            permission_codes=["purchasing:order:approve"],
            reason="Add approval duty without cover.",
        )
    assert denied.value.details is not None
    assert denied.value.details["required_field"] == "sod_override_reason"
    document_types = denied.value.details["document_types"]
    assert isinstance(document_types, list)
    assert "PURCHASE_ORDER" in document_types

    service.set_explicit_permissions(
        actor=actor,
        user_id=target.id,
        permission_codes=["purchasing:order:approve"],
        reason="Add approval duty with cover.",
        sod_override_reason="Emergency cover approved by the controller.",
    )


# --------------------------------------------------------------------------
# Finding 5 — preserving a conflict still requires a reason
# --------------------------------------------------------------------------


def test_X_15_preserving_an_sod_conflict_still_requires_a_reason(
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
        login="preserved-conflict",
        password=PASSWORD,
        role_codes=["BOTH_DUTIES"],
    )
    service = UserService(identity_session, get_settings())
    actor = _admin_actor("identity:users:manage", "identity:grants:manage")

    with pytest.raises(UnprocessableError):
        service.set_roles(actor=actor, user_id=target.id, role_codes=["BOTH_DUTIES"])
    service.set_roles(
        actor=actor,
        user_id=target.id,
        role_codes=["BOTH_DUTIES"],
        sod_override_reason="Controller approved the combined duties.",
    )
    role_audit = _latest_audit(identity_session, "identity.user_roles_changed")
    assert role_audit.after_values is not None
    assert role_audit.after_values["sod_override_reason"] == (
        "Controller approved the combined duties."
    )

    with pytest.raises(UnprocessableError):
        service.set_explicit_permissions(
            actor=actor,
            user_id=target.id,
            permission_codes=["reports:view"],
            reason="Reporting grant on top of the existing conflict.",
        )
    service.set_explicit_permissions(
        actor=actor,
        user_id=target.id,
        permission_codes=["reports:view"],
        reason="Reporting grant on top of the existing conflict.",
        sod_override_reason="Controller approved the combined duties.",
    )
    grant_audit = _latest_audit(identity_session, "identity.user_permissions_changed")
    assert grant_audit.after_values is not None
    assert grant_audit.after_values["sod_override_reason"] == (
        "Controller approved the combined duties."
    )


# --------------------------------------------------------------------------
# Finding 7 — threshold changes are administrator-only at the service level
# --------------------------------------------------------------------------


def test_threshold_update_requires_administrator_at_service_level(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    service = ApprovalService(identity_session, get_settings())
    finance_actor = ActorContext(
        user_id=uuid.uuid4(),
        login="finance-threshold-service",
        display_name="Finance",
        roles=("FINANCE",),
        permissions=frozenset({THRESHOLDS_MANAGE_PERMISSION, "identity:self"}),
        reauthenticated_at=datetime.now(UTC),
    )
    with pytest.raises(PermissionDeniedError) as denied:
        service.set_threshold(
            actor=finance_actor,
            document_type="PURCHASE_ORDER",
            threshold=Decimal("50.0000"),
            currency="GBP",
            requires_approval=True,
        )
    assert denied.value.details is not None
    assert denied.value.details["required_role"] == ADMINISTRATOR_CODE

    admin_actor = ActorContext(
        user_id=uuid.uuid4(),
        login="admin",
        display_name="Admin",
        roles=(ADMINISTRATOR_CODE,),
        permissions=frozenset({THRESHOLDS_MANAGE_PERMISSION, "identity:self"}),
        reauthenticated_at=datetime.now(UTC),
    )
    row = service.set_threshold(
        actor=admin_actor,
        document_type="PURCHASE_ORDER",
        threshold=Decimal("50.0000"),
        currency="GBP",
        requires_approval=True,
    )
    assert row.threshold == Decimal("50.0000")
    audit = _latest_audit(identity_session, "approval.threshold_changed")
    assert audit.after_values is not None
    assert audit.after_values["updated_by"] == "admin"


# --------------------------------------------------------------------------
# Finding 8 — session revocation has an actor-aware break-glass guard
# --------------------------------------------------------------------------


def test_X_18_session_revocation_service_rejects_break_glass(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    target = create_user(
        identity_session,
        login="session-revoke-target",
        password=PASSWORD,
    )
    break_glass_actor = ActorContext(
        user_id=uuid.uuid4(),
        login="emergency-actor",
        display_name="Emergency",
        permissions=frozenset({"identity:sessions:manage"}),
        break_glass_grants=(
            BreakGlassGrant(
                assignment_id=uuid.uuid4(),
                role_code=BREAK_GLASS_CODE,
                expires_at=datetime.now(UTC) + timedelta(minutes=10),
                reason="Emergency access for the test.",
            ),
        ),
    )
    service = SessionService(identity_session, get_settings())

    with pytest.raises(PermissionDeniedError) as denied:
        service.revoke_all_for_user_checked(
            actor=break_glass_actor,
            user_id=target.id,
            request_id=None,
        )
    assert denied.value.details is not None
    assert denied.value.details["policy"] == "no_break_glass_identity_mutation"

    with pytest.raises(PermissionDeniedError):
        service.revoke_other_sessions_checked(
            actor=break_glass_actor,
            user_id=target.id,
            keep_session_id=uuid.uuid4(),
            request_id=None,
        )


# --------------------------------------------------------------------------
# Finding 9 — approvals:request is enforced by the approval service
# --------------------------------------------------------------------------


def test_X_26_request_requires_the_request_scope(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    create_role(
        identity_session,
        code="CREATE_ONLY",
        permission_codes=["purchasing:order:create"],
    )
    requester = create_user(
        identity_session,
        login="request-scope-missing",
        password=PASSWORD,
        role_codes=["CREATE_ONLY"],
    )
    with pytest.raises(PermissionDeniedError) as denied:
        ApprovalService(identity_session, get_settings()).request(
            actor=_actor_for(identity_session, requester, reauthenticated_at=datetime.now(UTC)),
            document_type="PURCHASE_ORDER",
            document_id="PO-NO-REQUEST-SCOPE",
            document_created_by_user_id=requester.id,
            value=Decimal("2500.00"),
            reason="Request without the generic approval scope.",
        )
    assert denied.value.details is not None
    assert denied.value.details["required_scope"] == "approvals:request"


# --------------------------------------------------------------------------
# Finding 10 — a racing success must not clear a lockout
# --------------------------------------------------------------------------


def test_X_17_password_success_does_not_clear_a_racing_lockout(
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    user = create_user(
        identity_session,
        login="racing-password",
        password=PASSWORD,
    )
    stale = identity_session.execute(select(AppUser).where(AppUser.id == user.id)).scalar_one()
    locked_until = datetime.now(UTC) + timedelta(minutes=10)
    max_attempts = get_settings().auth_max_attempts
    with Session(platform_engine) as other:
        other.execute(
            update(AppUser)
            .where(AppUser.id == user.id)
            .values(
                locked_until=locked_until,
                failed_password_attempts=max_attempts,
            )
        )
        other.commit()

    UserService(identity_session, get_settings()).check_password(stale, PASSWORD)

    identity_session.expire_all()
    refreshed = identity_session.get(AppUser, user.id)
    assert refreshed is not None
    assert refreshed.locked_until is not None
    assert refreshed.locked_until > datetime.now(UTC)
    assert refreshed.failed_password_attempts == max_attempts


def test_X_17_totp_success_does_not_clear_a_racing_lockout(
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    user = create_user(
        identity_session,
        login="racing-totp",
        password=PASSWORD,
    )
    with Session(platform_engine) as session:
        stored = session.execute(select(AppUser).where(AppUser.id == user.id)).scalar_one()
        enrolment = MfaService(session, get_settings()).start_enrolment(stored)
        session.commit()
    fixed = datetime(2020, 1, 1, 12, 0, 0, tzinfo=UTC)
    with Session(platform_engine) as session:
        stored = session.execute(select(AppUser).where(AppUser.id == user.id)).scalar_one()
        mfa = MfaService(session, get_settings())
        assert mfa.verify(stored, totp_code(enrolment.secret, at=fixed), at=fixed)
        session.commit()

    stale = identity_session.execute(select(AppUser).where(AppUser.id == user.id)).scalar_one()
    locked_until = datetime.now(UTC) + timedelta(minutes=10)
    max_attempts = get_settings().auth_max_attempts
    with Session(platform_engine) as other:
        other.execute(
            update(AppUser)
            .where(AppUser.id == user.id)
            .values(
                locked_until=locked_until,
                failed_totp_attempts=max_attempts,
            )
        )
        other.commit()

    next_at = fixed + timedelta(seconds=30)
    assert (
        MfaService(identity_session, get_settings()).verify(
            stale,
            totp_code(enrolment.secret, at=next_at),
            at=next_at,
        )
        is True
    )

    identity_session.expire_all()
    refreshed = identity_session.get(AppUser, user.id)
    assert refreshed is not None
    assert refreshed.locked_until is not None
    assert refreshed.locked_until > datetime.now(UTC)
    assert refreshed.failed_totp_attempts == max_attempts


# --------------------------------------------------------------------------
# Finding 11 — TOTP updates are bound to the secret that was verified
# --------------------------------------------------------------------------


def test_X_17_confirmed_totp_rotation_between_read_and_update_is_not_corrupted(
    identity_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = create_user(
        identity_session,
        login="confirmed-rotation-race",
        password=PASSWORD,
    )
    settings = get_settings()
    mfa = MfaService(identity_session, settings)
    enrolment = mfa.start_enrolment(user)
    fixed = datetime(2020, 1, 1, 12, 0, 0, tzinfo=UTC)
    assert mfa.verify(user, totp_code(enrolment.secret, at=fixed), at=fixed)
    identity_session.commit()

    rotated = FieldCipher.from_settings(settings).encrypt(generate_totp_secret())
    original = verify_totp_counter

    def racing(secret: str, code: str, at: datetime | None = None, window: int = 1) -> int | None:
        counter = original(secret, code, at=at, window=window)
        with Session(platform_engine) as other:
            other.execute(
                update(MfaCredential).where(MfaCredential.user_id == user.id).values(secret=rotated)
            )
            other.commit()
        return counter

    monkeypatch.setattr("app.domains.identity.service.verify_totp_counter", racing)
    next_at = fixed + timedelta(seconds=30)
    assert mfa.verify(user, totp_code(enrolment.secret, at=next_at), at=next_at) is False

    identity_session.expire_all()
    stored = credential_for(platform_engine, user.login)
    assert stored is not None
    assert stored.secret == rotated


def test_X_17_pending_totp_rotation_between_read_and_update_is_not_corrupted(
    identity_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = create_user(
        identity_session,
        login="pending-rotation-race",
        password=PASSWORD,
    )
    settings = get_settings()
    mfa = MfaService(identity_session, settings)
    first = mfa.start_enrolment(user)
    fixed = datetime(2020, 1, 1, 12, 0, 0, tzinfo=UTC)
    assert mfa.verify(user, totp_code(first.secret, at=fixed), at=fixed)
    identity_session.commit()
    rotation = mfa.start_enrolment(user, rotate=True)
    identity_session.commit()

    replacement = FieldCipher.from_settings(settings).encrypt(generate_totp_secret())
    original = verify_totp_counter

    def racing(secret: str, code: str, at: datetime | None = None, window: int = 1) -> int | None:
        counter = original(secret, code, at=at, window=window)
        with Session(platform_engine) as other:
            other.execute(
                update(MfaCredential)
                .where(MfaCredential.user_id == user.id)
                .values(
                    pending_secret=replacement,
                    pending_expires_at=datetime.now(UTC) + timedelta(minutes=15),
                )
            )
            other.commit()
        return counter

    monkeypatch.setattr("app.domains.identity.service.verify_totp_counter", racing)
    at = fixed + timedelta(seconds=90)
    assert mfa.verify_pending(user, totp_code(rotation.secret, at=at), at=at) is False

    identity_session.expire_all()
    stored = credential_for(platform_engine, user.login)
    assert stored is not None
    assert stored.pending_secret == replacement
    assert FieldCipher.from_settings(settings).decrypt(stored.secret) == first.secret


# --------------------------------------------------------------------------
# Finding 12 — a pending MFA rotation expires
# --------------------------------------------------------------------------


def test_X_17_pending_mfa_rotation_expires(
    identity_session: Session,
) -> None:
    user = create_user(
        identity_session,
        login="pending-rotation-expiry",
        password=PASSWORD,
    )
    settings = get_settings()
    mfa = MfaService(identity_session, settings)
    first = mfa.start_enrolment(user)
    fixed = datetime(2020, 1, 1, 12, 0, 0, tzinfo=UTC)
    assert mfa.verify(user, totp_code(first.secret, at=fixed), at=fixed)
    identity_session.commit()

    rotation = mfa.start_enrolment(user, rotate=True)
    credential = mfa.credential_for(user.id)
    assert credential is not None
    assert credential.pending_expires_at is not None
    assert credential.pending_expires_at > datetime.now(UTC)
    credential.pending_expires_at = datetime.now(UTC) - timedelta(minutes=1)
    identity_session.commit()

    at = fixed + timedelta(seconds=90)
    assert mfa.verify_pending(user, totp_code(rotation.secret, at=at), at=at) is False

    identity_session.expire_all()
    stored = mfa.credential_for(user.id)
    assert stored is not None
    assert stored.pending_secret is None
    assert stored.pending_expires_at is None
    assert FieldCipher.from_settings(settings).decrypt(stored.secret) == first.secret

    # The confirmed factor stays usable until a successful swap.
    assert mfa.verify(user, totp_code(first.secret, at=at), at=at) is True


# --------------------------------------------------------------------------
# Finding 13 — sensitive scope families match even outside the catalogue
# --------------------------------------------------------------------------


def test_X_17_custom_sensitive_identity_scope_requires_mfa(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    identity_session.add(
        Permission(
            code="identity:grants:custom",
            domain="identity",
            name="Custom grants",
            description="A custom permission in a sensitive family.",
        )
    )
    identity_session.commit()

    assert is_sensitive_permission("identity:grants:custom") is True
    create_role(
        identity_session,
        code="CUSTOM_SENSITIVE",
        permission_codes=["identity:grants:custom"],
    )
    user = create_user(
        identity_session,
        login="custom-sensitive-scope",
        password=PASSWORD,
        role_codes=["CUSTOM_SENSITIVE"],
    )
    assert UserService(identity_session, get_settings()).requires_mfa(user) is True


# --------------------------------------------------------------------------
# Finding 14 — the break-glass bundle cannot be edited back
# --------------------------------------------------------------------------


def test_X_18_break_glass_bundle_cannot_be_edited_back(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    role = identity_session.execute(select(Role).where(Role.code == BREAK_GLASS_CODE)).scalar_one()
    service = RoleService(identity_session, get_settings())
    current = service.permissions_for_role(role.id)

    with pytest.raises(UnprocessableError) as denied:
        service.set_permissions(
            actor=_admin_actor("identity:roles:manage"),
            role_id=role.id,
            permission_codes=[
                *current,
                *sorted(BREAK_GLASS_WITHHELD_PERMISSIONS),
            ],
        )
    assert denied.value.details is not None
    assert denied.value.details["policy"] == "break_glass_bundle_withheld"
    withheld = denied.value.details["withheld_permissions"]
    assert isinstance(withheld, list)
    assert "identity:users:manage" in withheld


# --------------------------------------------------------------------------
# Finding 15 — a re-authentication before MFA enrolment cannot survive it
# --------------------------------------------------------------------------


def test_X_17_reauthentication_before_mfa_enrolment_is_invalid(
    identity_client: TestClient,
    identity_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(
        identity_session,
        code="BASIC",
        permission_codes=["dashboard:view"],
    )
    user = create_user(
        identity_session,
        login="reauth-before-enrolment",
        password=PASSWORD,
        role_codes=["BASIC"],
    )
    sign_in(identity_client, platform_engine, user.login, PASSWORD)
    reauthenticate(identity_client, platform_engine, user.login, PASSWORD)

    identity_session.add(
        UserPermission(
            user_id=user.id,
            permission_code="identity:users:manage",
            granted_by="test",
            reason="Sensitive grant after the re-authentication.",
        )
    )
    identity_session.commit()

    blocked = identity_client.get("/api/v1/admin/users")
    assert blocked.status_code == 403
    assert blocked.json()["error"]["code"] == "mfa_required"

    challenge = identity_client.get("/api/v1/auth/session").json()
    assert challenge["status"] == "mfa_required"
    code = mfa_code_for(platform_engine, user.login)
    assert code is not None
    verified = identity_client.post(
        "/api/v1/auth/mfa/verify",
        json={"challenge_id": challenge["challenge_id"], "code": code},
    )
    assert verified.status_code == 200, verified.text

    session = identity_client.get("/api/v1/auth/session").json()
    assert session["status"] == "authenticated"
    assert session["user"]["reauthenticated_until"] is None

    denied = identity_client.post("/api/v1/auth/mfa/enrol")
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "reauthentication_required"
