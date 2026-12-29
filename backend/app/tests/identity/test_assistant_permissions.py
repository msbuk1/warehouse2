"""Assistant permissions: seeding and administrator-only admin (feature 48).

AST-01: ``ADMINISTRATOR`` is seeded with assistant use, administration and
finance access; only administrators may hold ``assistant:admin``; other roles
receive ``assistant:use`` and ``assistant:finance:view`` only through explicit
grants, and never ``reports:query:run`` with them.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import UnprocessableError
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser, Role, RolePermission, UserPermission
from app.domains.identity.policy import (
    ADMINISTRATOR_CODE,
    ASSISTANT_ADMIN_PERMISSION,
    ASSISTANT_FINANCE_VIEW_PERMISSION,
    ASSISTANT_USE_PERMISSION,
    BREAK_GLASS_CODE,
    BREAK_GLASS_WITHHELD_PERMISSIONS,
    PERMISSION_CATALOGUE,
    ROLE_PERMISSION_BUNDLES,
    is_sensitive_permission,
)
from app.domains.identity.seed import seed_identity
from app.domains.identity.service import RoleService, UserService
from app.tests.identity.conftest import ADMIN_LOGIN, create_role, create_user

PASSWORD = "password-123456"
ASSISTANT_SCOPES = {
    ASSISTANT_USE_PERMISSION,
    ASSISTANT_ADMIN_PERMISSION,
    ASSISTANT_FINANCE_VIEW_PERMISSION,
}


def _admin_actor(*permissions: str) -> ActorContext:
    return ActorContext(
        user_id=uuid.uuid4(),
        login="admin",
        display_name="Admin",
        permissions=frozenset({*permissions, "identity:self"}),
    )


def _seeded_permissions(identity_session: Session, role_code: str) -> set[str]:
    role = identity_session.execute(select(Role).where(Role.code == role_code)).scalar_one()
    return set(
        identity_session.execute(
            select(RolePermission.permission_code).where(RolePermission.role_id == role.id)
        )
        .scalars()
        .all()
    )


def test_AST_01_assistant_permissions_are_seeded_to_administrator(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    catalogue_codes = {definition.code for definition in PERMISSION_CATALOGUE}

    assert catalogue_codes >= ASSISTANT_SCOPES
    assert _seeded_permissions(identity_session, ADMINISTRATOR_CODE) >= ASSISTANT_SCOPES
    # Break-glass access may use the assistant but never administer it.
    assert ASSISTANT_ADMIN_PERMISSION in BREAK_GLASS_WITHHELD_PERMISSIONS
    assert ASSISTANT_ADMIN_PERMISSION not in ROLE_PERMISSION_BUNDLES[BREAK_GLASS_CODE]
    assert {ASSISTANT_USE_PERMISSION, ASSISTANT_FINANCE_VIEW_PERMISSION} <= (
        ROLE_PERMISSION_BUNDLES[BREAK_GLASS_CODE]
    )
    # Every other seeded role leaves assistant access to explicit grants.
    for code, bundle in ROLE_PERMISSION_BUNDLES.items():
        if code in {ADMINISTRATOR_CODE, BREAK_GLASS_CODE}:
            continue
        assert not (bundle & ASSISTANT_SCOPES), code
        assert not (_seeded_permissions(identity_session, code) & ASSISTANT_SCOPES), code


def test_AST_01_assistant_admin_use_requires_verified_mfa() -> None:
    assert is_sensitive_permission(ASSISTANT_ADMIN_PERMISSION) is True
    assert is_sensitive_permission(ASSISTANT_USE_PERMISSION) is False
    assert is_sensitive_permission(ASSISTANT_FINANCE_VIEW_PERMISSION) is False


def test_AST_01_assistant_admin_cannot_be_granted_outside_the_administrator(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    actor = _admin_actor("identity:roles:manage", "identity:users:manage", "identity:grants:manage")
    roles = RoleService(identity_session, get_settings())
    users = UserService(identity_session, get_settings())

    with pytest.raises(UnprocessableError):
        roles.create_role(
            actor=actor,
            code="ASSISTANT_MANAGER",
            name="Assistant manager",
            description="Should be rejected.",
            requires_mfa=False,
            permission_codes=[ASSISTANT_ADMIN_PERMISSION],
        )

    custom = create_role(identity_session, code="CUSTOM", permission_codes=["dashboard:view"])
    with pytest.raises(UnprocessableError):
        roles.set_permissions(
            actor=actor,
            role_id=custom.id,
            permission_codes=[ASSISTANT_USE_PERMISSION, ASSISTANT_ADMIN_PERMISSION],
        )

    viewer = create_user(
        identity_session, login="assistant-viewer", password=PASSWORD, role_codes=["VIEWER"]
    )
    with pytest.raises(UnprocessableError):
        users.set_explicit_permissions(
            actor=actor,
            user_id=viewer.id,
            permission_codes=[ASSISTANT_ADMIN_PERMISSION],
            reason="Attempt to hold assistant administration.",
        )

    with pytest.raises(UnprocessableError):
        users.create_user(
            actor=actor,
            login="assistant-admin-grant",
            display_name="Assistant Admin",
            password=PASSWORD,
            role_codes=["VIEWER"],
            permission_codes=[ASSISTANT_ADMIN_PERMISSION],
            grant_reason="Attempt to smuggle assistant administration.",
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
        permission_codes=[ASSISTANT_ADMIN_PERMISSION],
        reason="Administrator keeps assistant administration.",
        sod_override_reason="Administrators hold every duty by definition.",
    )

    with pytest.raises(UnprocessableError):
        users.set_roles(actor=actor, user_id=admin.id, role_codes=["VIEWER"])


def test_AST_01_assistant_use_and_finance_are_grantable_to_other_roles(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    actor = _admin_actor("identity:roles:manage", "identity:users:manage", "identity:grants:manage")
    roles = RoleService(identity_session, get_settings())
    users = UserService(identity_session, get_settings())

    role = roles.create_role(
        actor=actor,
        code="ASSISTANT_USERS",
        name="Assistant users",
        description="Read-only assistant access.",
        requires_mfa=False,
        permission_codes=[ASSISTANT_USE_PERMISSION, ASSISTANT_FINANCE_VIEW_PERMISSION],
    )
    bundle = _seeded_permissions(identity_session, role.code)
    assert bundle == {ASSISTANT_USE_PERMISSION, ASSISTANT_FINANCE_VIEW_PERMISSION}
    assert "reports:query:run" not in bundle

    viewer = create_user(
        identity_session, login="assistant-explicit", password=PASSWORD, role_codes=["VIEWER"]
    )
    users.set_explicit_permissions(
        actor=actor,
        user_id=viewer.id,
        permission_codes=[ASSISTANT_USE_PERMISSION, ASSISTANT_FINANCE_VIEW_PERMISSION],
        reason="Assistant access for the warehouse team.",
    )
    grants = set(
        identity_session.execute(
            select(UserPermission.permission_code).where(UserPermission.user_id == viewer.id)
        )
        .scalars()
        .all()
    )

    assert {ASSISTANT_USE_PERMISSION, ASSISTANT_FINANCE_VIEW_PERMISSION} <= grants
    assert ASSISTANT_ADMIN_PERMISSION not in grants
    assert "reports:query:run" not in grants


def test_AST_01_assistant_admin_is_limited_to_administrators_by_seed(
    seeded_identity: object,
    identity_session: Session,
) -> None:
    custom = create_role(
        identity_session,
        code="CUSTOM_ASSISTANT_ADMIN",
        permission_codes=[ASSISTANT_ADMIN_PERMISSION],
    )
    create_user(
        identity_session,
        login="assistant-grant",
        password=PASSWORD,
        permission_codes=[ASSISTANT_ADMIN_PERMISSION],
    )

    seed_identity(identity_session, admin_login=ADMIN_LOGIN, commit=True)

    assert (
        identity_session.execute(
            select(RolePermission).where(
                RolePermission.role_id == custom.id,
                RolePermission.permission_code == ASSISTANT_ADMIN_PERMISSION,
            )
        ).scalar_one_or_none()
        is None
    )
    assert (
        identity_session.execute(
            select(UserPermission).where(
                UserPermission.permission_code == ASSISTANT_ADMIN_PERMISSION
            )
        ).scalar_one_or_none()
        is None
    )
    assert _seeded_permissions(identity_session, ADMINISTRATOR_CODE) >= ASSISTANT_SCOPES
