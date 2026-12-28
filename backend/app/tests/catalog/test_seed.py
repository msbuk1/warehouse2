"""The versioned seed assigns the new master-data scopes to system roles."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.identity.models import Permission, Role, RolePermission
from app.domains.identity.seed import SeedResult, seed_identity

MASTER_DATA_SCOPES = {
    "catalog:uom:view",
    "catalog:uom:edit",
    "catalog:product:view",
    "catalog:product:edit",
    "catalog:supplier-price:edit",
    "warehouse:warehouse:view",
    "warehouse:warehouse:edit",
    "warehouse:location:view",
    "warehouse:location:edit",
}

EDIT_SCOPES = {
    "catalog:uom:edit",
    "catalog:product:edit",
    "catalog:supplier-price:edit",
    "warehouse:warehouse:edit",
    "warehouse:location:edit",
}
VIEW_SCOPES = MASTER_DATA_SCOPES - EDIT_SCOPES


def _permissions_for(session: Session, role_code: str) -> set[str]:
    role_id = session.execute(select(Role.id).where(Role.code == role_code)).scalar_one()
    return set(
        session.execute(
            select(RolePermission.permission_code).where(RolePermission.role_id == role_id)
        )
        .scalars()
        .all()
    )


def test_seed_assigns_master_data_scopes(
    seeded_master_data: SeedResult,
    masterdata_session: Session,
) -> None:
    catalogue = set(masterdata_session.execute(select(Permission.code)).scalars().all())
    assert catalogue >= MASTER_DATA_SCOPES

    operations = _permissions_for(masterdata_session, "OPERATIONS")
    finance = _permissions_for(masterdata_session, "FINANCE")
    viewer = _permissions_for(masterdata_session, "VIEWER")

    assert operations >= MASTER_DATA_SCOPES
    assert viewer >= VIEW_SCOPES
    assert finance >= VIEW_SCOPES
    assert not EDIT_SCOPES & finance
    assert not EDIT_SCOPES & viewer


def test_seed_is_idempotent_for_master_data_scopes(
    seeded_master_data: SeedResult,
    masterdata_session: Session,
) -> None:
    second = seed_identity(
        masterdata_session,
        admin_login=seeded_master_data.admin_login,
        admin_password="admin-password-123",
    )

    assert second.permissions_created == 0
    assert second.roles_created == 0
    assert second.created_admin is False

    operations = _permissions_for(masterdata_session, "OPERATIONS")
    assert operations >= MASTER_DATA_SCOPES
    count = masterdata_session.execute(
        select(RolePermission).where(
            RolePermission.role_id
            == masterdata_session.execute(
                select(Role.id).where(Role.code == "OPERATIONS")
            ).scalar_one(),
            RolePermission.permission_code.in_(MASTER_DATA_SCOPES),
        )
    ).all()
    assert len(count) == len(MASTER_DATA_SCOPES)
