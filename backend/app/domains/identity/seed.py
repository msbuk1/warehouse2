"""Versioned, idempotent identity seed.

Run with::

    python -m app.domains.identity.seed

The command upserts the permission catalogue and system roles, then creates the
initial administrator only when that login does not exist. Re-running it is
safe and never resets an existing password or MFA credential.
"""

from __future__ import annotations

import argparse
import os
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import get_engine
from app.core.security import hash_password
from app.domains.identity.models import (
    ApprovalThreshold,
    AppUser,
    Permission,
    Role,
    RolePermission,
    UserPermission,
    UserRole,
)
from app.domains.identity.policy import (
    ADMINISTRATOR_CODE,
    ADMINISTRATOR_ONLY_PERMISSIONS,
    APPROVAL_DOCUMENT_POLICIES,
    PERMISSION_CATALOGUE,
    PERMISSION_CATALOGUE_VERSION,
    ROLE_DEFINITIONS,
    ROLE_PERMISSION_BUNDLES,
)
from app.domains.platform.audit import AuditService


@dataclass(frozen=True)
class SeedResult:
    admin_login: str
    created_admin: bool
    permissions_created: int
    permissions_updated: int
    roles_created: int
    roles_updated: int
    catalogue_version: str


def seed_identity(
    session: Session,
    *,
    admin_login: str = "admin",
    admin_display_name: str = "Administrator",
    admin_password: str | None = None,
    commit: bool = True,
) -> SeedResult:
    """Upsert the catalogue and roles, and create the initial administrator."""

    settings = get_settings()
    permissions_created = 0
    permissions_updated = 0
    for definition in PERMISSION_CATALOGUE:
        permission = session.get(Permission, definition.code)
        if permission is None:
            session.add(
                Permission(
                    code=definition.code,
                    domain=definition.domain,
                    name=definition.name,
                    description=definition.description,
                )
            )
            permissions_created += 1
        else:
            permission.domain = definition.domain
            permission.name = definition.name
            permission.description = definition.description
            permissions_updated += 1
    session.flush()

    roles_created = 0
    roles_updated = 0
    for role_definition in ROLE_DEFINITIONS:
        code = str(role_definition["code"])
        role = session.execute(select(Role).where(Role.code == code)).scalar_one_or_none()
        if role is None:
            role = Role(
                code=code,
                name=str(role_definition["name"]),
                description=str(role_definition["description"]),
                requires_mfa=bool(role_definition["requires_mfa"]),
                is_break_glass=bool(role_definition["is_break_glass"]),
                is_system=bool(role_definition["is_system"]),
            )
            session.add(role)
            session.flush()
            roles_created += 1
        else:
            role.name = str(role_definition["name"])
            role.description = str(role_definition["description"])
            role.requires_mfa = bool(role_definition["requires_mfa"])
            role.is_break_glass = bool(role_definition["is_break_glass"])
            role.is_system = bool(role_definition["is_system"])
            roles_updated += 1
        bundle = ROLE_PERMISSION_BUNDLES[code]
        existing = {
            link.permission_code
            for link in session.execute(
                select(RolePermission).where(RolePermission.role_id == role.id)
            )
            .scalars()
            .all()
        }
        for permission_code in sorted(existing - bundle):
            link = session.get(RolePermission, (role.id, permission_code))
            if link is not None:
                session.delete(link)
        for permission_code in sorted(bundle - existing):
            session.add(RolePermission(role_id=role.id, permission_code=permission_code))
    session.flush()

    # Administrator-only scopes are administrator duties. Migration
    # 20261206_0009 cleans existing threshold data; the seed keeps it clean if
    # a custom role or a direct grant was added after the migration. The
    # assistant administration scope (feature 48, AST-01) follows the same
    # rule.
    administrator_role = session.execute(
        select(Role).where(Role.code == ADMINISTRATOR_CODE)
    ).scalar_one()
    for permission_code in sorted(ADMINISTRATOR_ONLY_PERMISSIONS):
        for link in (
            session.execute(
                select(RolePermission)
                .join(Role, Role.id == RolePermission.role_id)
                .where(
                    RolePermission.permission_code == permission_code,
                    RolePermission.role_id != administrator_role.id,
                )
            )
            .scalars()
            .all()
        ):
            session.delete(link)
        for grant in (
            session.execute(
                select(UserPermission).where(UserPermission.permission_code == permission_code)
            )
            .scalars()
            .all()
        ):
            session.delete(grant)
    session.flush()

    # Fail-closed defaults: every allowed document type starts requiring an
    # approval at a zero threshold. Administrators adjust the values.
    for document_type in sorted(APPROVAL_DOCUMENT_POLICIES):
        threshold = session.execute(
            select(ApprovalThreshold).where(ApprovalThreshold.document_type == document_type)
        ).scalar_one_or_none()
        if threshold is None:
            session.add(
                ApprovalThreshold(
                    document_type=document_type,
                    threshold=Decimal("0.0000"),
                    currency="GBP",
                    requires_approval=True,
                    updated_by="system",
                )
            )
    session.flush()

    login = admin_login.strip()
    admin = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
    created_admin = False
    if admin is None:
        if admin_password is None:
            raise SystemExit(
                "An initial administrator password is required: pass --admin-password "
                "or set WAREHOUSE2_SEED_ADMIN_PASSWORD."
            )
        if len(admin_password) < settings.password_min_length:
            raise SystemExit(
                f"The administrator password must be at least "
                f"{settings.password_min_length} characters."
            )
        admin = AppUser(
            login=login,
            display_name=admin_display_name.strip() or "Administrator",
            password_hash=hash_password(
                admin_password,
                n=settings.scrypt_n,
                r=settings.scrypt_r,
                p=settings.scrypt_p,
            ),
            is_active=True,
            mfa_required=False,
        )
        session.add(admin)
        session.flush()
        created_admin = True

    active_link = session.execute(
        select(UserRole).where(
            UserRole.user_id == admin.id,
            UserRole.role_id == administrator_role.id,
            UserRole.revoked_at.is_(None),
        )
    ).scalar_one_or_none()
    if active_link is None:
        session.add(
            UserRole(
                user_id=admin.id,
                role_id=administrator_role.id,
                assigned_by="system",
                reason="Initial administrator seed.",
            )
        )

    AuditService(session).record(
        actor="system",
        action="identity.seeded",
        entity_type="identity_seed",
        entity_id=PERMISSION_CATALOGUE_VERSION,
        after={
            "catalogue_version": PERMISSION_CATALOGUE_VERSION,
            "permissions_created": permissions_created,
            "roles_created": roles_created,
            "admin_login": login,
            "created_admin": created_admin,
        },
        privileged=True,
    )
    if commit:
        session.commit()
    else:
        session.flush()
    return SeedResult(
        admin_login=login,
        created_admin=created_admin,
        permissions_created=permissions_created,
        permissions_updated=permissions_updated,
        roles_created=roles_created,
        roles_updated=roles_updated,
        catalogue_version=PERMISSION_CATALOGUE_VERSION,
    )


def _parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Seed the Warehouse 2 permission catalogue and administrator."
    )
    parser.add_argument("--admin-login", default="admin")
    parser.add_argument("--admin-display-name", default="Administrator")
    parser.add_argument(
        "--admin-password",
        default=None,
        help="Password for a newly created administrator. Existing users are not changed.",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    password = args.admin_password or os.environ.get("WAREHOUSE2_SEED_ADMIN_PASSWORD")
    with Session(get_engine(), expire_on_commit=False) as session:
        result = seed_identity(
            session,
            admin_login=args.admin_login,
            admin_display_name=args.admin_display_name,
            admin_password=password,
        )
    print(f"permission catalogue {result.catalogue_version}")
    print(f"permissions created={result.permissions_created} updated={result.permissions_updated}")
    print(f"roles created={result.roles_created} updated={result.roles_updated}")
    print(
        f"administrator {result.admin_login} "
        f"{'created' if result.created_admin else 'already present'}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
