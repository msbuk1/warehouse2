"""Presentation helpers that turn identity models into API schemas."""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from app.core.config import Settings
from app.domains.identity.context import ActorContext, BreakGlassGrant
from app.domains.identity.models import AppUser, Role
from app.domains.identity.policy import INSPECTOR_PERMISSION
from app.domains.identity.schemas import (
    ActiveBreakGlassOut,
    AuthUserOut,
    RoleOut,
    RoleSummaryOut,
    UserOut,
)
from app.domains.identity.service import MfaService, UserService


def role_summary(role: Role) -> RoleSummaryOut:
    return RoleSummaryOut(
        id=role.id,
        code=role.code,
        name=role.name,
        requires_mfa=role.requires_mfa,
        is_break_glass=role.is_break_glass,
    )


def role_out(role: Role, permissions: list[str]) -> RoleOut:
    return RoleOut(
        id=role.id,
        code=role.code,
        name=role.name,
        description=role.description,
        requires_mfa=role.requires_mfa,
        is_break_glass=role.is_break_glass,
        is_system=role.is_system,
        permissions=permissions,
        created_at=role.created_at,
        updated_at=role.updated_at,
    )


def active_break_glass_out(grant: BreakGlassGrant) -> ActiveBreakGlassOut:
    return ActiveBreakGlassOut(
        assignment_id=grant.assignment_id,
        role_code=grant.role_code,
        expires_at=grant.expires_at,
        reason=grant.reason,
    )


def auth_user(
    user: AppUser,
    actor: ActorContext,
    *,
    reauthenticated_until: datetime | None = None,
) -> AuthUserOut:
    access = actor
    return AuthUserOut(
        id=user.id,
        login=user.login,
        display_name=user.display_name,
        role=" / ".join(access.roles) if access.roles else "NO ROLE",
        roles=list(access.roles),
        permissions=sorted(access.permissions),
        explicit_permissions=sorted(access.explicit_permissions),
        location_scope=list(user.location_scope) if user.location_scope is not None else None,
        theme=user.theme,
        theme_mode=user.theme_mode,
        density=user.density,
        # Off for anyone who has lost the Reporting role since turning it on (INS-01).
        inspector_enabled=user.inspector_enabled and access.has_permission(INSPECTOR_PERMISSION),
        language=user.language,
        assistant_context=user.assistant_context or "",
        break_glass=[active_break_glass_out(grant) for grant in access.break_glass_grants],
        reauthenticated_until=reauthenticated_until,
    )


def user_out(session: Session, settings: Settings, user: AppUser) -> UserOut:
    access = UserService(session, settings).effective_access(user.id)
    mfa = MfaService(session, settings).credential_for(user.id)
    roles = UserService(session, settings).role_summaries(user.id)
    return UserOut(
        id=user.id,
        login=user.login,
        email=user.email,
        display_name=user.display_name,
        is_active=user.is_active,
        mfa_required=user.mfa_required,
        mfa_enrolled=mfa is not None and mfa.confirmed_at is not None,
        location_scope=user.location_scope,
        theme=user.theme,
        theme_mode=user.theme_mode,
        density=user.density,
        language=user.language,
        roles=[role_summary(role) for role in roles],
        permissions=sorted(access.permissions),
        explicit_permissions=sorted(access.explicit_permissions),
        break_glass=[active_break_glass_out(grant) for grant in access.break_glass_grants],
        last_login_at=user.last_login_at,
        created_at=user.created_at,
        updated_at=user.updated_at,
    )


def reauthenticated_until(actor: ActorContext, settings: Settings) -> datetime | None:
    if actor.reauthenticated_at is None:
        return None
    return actor.reauthenticated_at + timedelta(minutes=settings.reauthentication_minutes)
