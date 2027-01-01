"""Identity services: users, roles, grants, sessions, MFA and break-glass."""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import (
    AuthenticationRequiredError,
    ConflictError,
    MfaRequiredError,
    NotFoundError,
    PermissionDeniedError,
    ReauthenticationRequiredError,
    SessionExpiredError,
    UnprocessableError,
)
from app.core.field_crypto import FieldCipher, FieldCipherError
from app.core.security import (
    generate_session_token,
    generate_totp_secret,
    hash_password,
    otpauth_uri,
    password_needs_rehash,
    session_token_hash,
    verify_password,
    verify_totp_counter,
)
from app.domains.identity.context import ActorContext, BreakGlassGrant
from app.domains.identity.models import (
    DENSITIES,
    THEMES,
    AppUser,
    MfaCredential,
    Permission,
    Role,
    RolePermission,
    UserPermission,
    UserRole,
    UserSession,
)
from app.domains.identity.policy import (
    ADMINISTRATOR_CODE,
    ADMINISTRATOR_ONLY_PERMISSIONS,
    ADMINISTRATOR_ONLY_SCOPE_LABELS,
    ADMINISTRATOR_ONLY_SCOPE_POLICIES,
    APPROVAL_DOCUMENT_POLICIES,
    BREAK_GLASS_CODE,
    BREAK_GLASS_WITHHELD_PERMISSIONS,
    INSPECTOR_PERMISSION,
    ensure_not_break_glass,
    is_sensitive_permission,
)
from app.domains.labels.models import LabelLanguage
from app.domains.platform.audit import AuditService

_SESSION_TOUCH_SECONDS = 30
_SELF_PERMISSION = "identity:self"
_MFA_RESET_PERMISSION = "identity:mfa:reset"
_BREAK_GLASS_REQUEST_PERMISSION = "identity:break_glass:request"
# Feature 48 (AST-09): cap for the editable assistant preference text.
_ASSISTANT_CONTEXT_MAX_CHARS = 1000
_TOTP_SECRET_RE = re.compile(r"^[A-Z2-7]{16,64}$")
# Mirrors the frontend pattern (frontend/src/features/partners/schemas.ts).
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def now_utc() -> datetime:
    return datetime.now(UTC)


def normalise_login(login: str) -> str:
    return login.strip()


def ensure_location_access(actor: ActorContext, location_id: str) -> None:
    """Raise 403 when a location-scoped actor touches another location (X-14)."""

    if not actor.allows_location(location_id):
        raise PermissionDeniedError(
            "This record belongs to a location outside your scope.",
            details={"location_id": location_id},
        )


def ensure_administrator_only_scopes(
    codes: set[str] | frozenset[str],
    *,
    administrator_holder: bool,
    holder: str,
) -> None:
    """Only an administrator may hold a scope in ADMINISTRATOR_ONLY_PERMISSIONS.

    ``holder`` picks the wording: ``"user"`` for user grants, ``"role"`` for
    role bundles.
    """

    for permission in sorted(set(codes) & ADMINISTRATOR_ONLY_PERMISSIONS):
        if administrator_holder:
            continue
        label = ADMINISTRATOR_ONLY_SCOPE_LABELS[permission]
        if holder == "role":
            message = f"{label.capitalize()} may only be held by the administrator role."
        else:
            message = f"{label.capitalize()} may only be held by an administrator."
        raise UnprocessableError(
            message,
            details={
                "permission": permission,
                "policy": ADMINISTRATOR_ONLY_SCOPE_POLICIES[permission],
            },
        )


@dataclass(frozen=True)
class EffectiveAccess:
    roles: tuple[str, ...]
    permissions: frozenset[str]
    explicit_permissions: frozenset[str]
    break_glass_grants: tuple[BreakGlassGrant, ...]


class UserService:
    """User records, role bundles and explicit grants."""

    def __init__(self, session: Session, settings: Settings) -> None:
        self._session = session
        self._settings = settings
        self._audit = AuditService(session)

    # -- reads ---------------------------------------------------------

    def get_user(self, user_id: uuid.UUID) -> AppUser:
        user = self._session.get(AppUser, user_id)
        if user is None:
            raise NotFoundError("User not found.")
        return user

    def get_user_by_login(self, login: str) -> AppUser | None:
        return self._session.execute(
            select(AppUser).where(func.lower(AppUser.login) == login.strip().lower())
        ).scalar_one_or_none()

    def get_user_by_email(self, email: str) -> AppUser | None:
        return self._session.execute(
            select(AppUser).where(func.lower(AppUser.email) == email.strip().lower())
        ).scalar_one_or_none()

    def _normalise_email(self, email: str, *, exclude_user_id: uuid.UUID | None = None) -> str:
        """Validate an optional contact email (X-34) and check CI uniqueness."""

        cleaned = email.strip()
        if not cleaned or len(cleaned) > 255 or _EMAIL_RE.match(cleaned) is None:
            raise UnprocessableError(
                "email must be a valid email address.",
                details={"field": "email"},
            )
        existing = self.get_user_by_email(cleaned)
        if existing is not None and existing.id != exclude_user_id:
            raise ConflictError("That email is already in use.", details={"field": "email"})
        return cleaned

    def list_users(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
    ) -> tuple[list[AppUser], int]:
        filters = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    AppUser.login.ilike(pattern),
                    AppUser.display_name.ilike(pattern),
                )
            )
        if is_active is not None:
            filters.append(AppUser.is_active.is_(is_active))
        total = self._session.execute(
            select(func.count()).select_from(AppUser).where(*filters)
        ).scalar_one()
        users = (
            self._session.execute(
                select(AppUser).where(*filters).order_by(AppUser.login).offset(offset).limit(limit)
            )
            .scalars()
            .all()
        )
        return list(users), total

    def effective_access(self, user_id: uuid.UUID, at: datetime | None = None) -> EffectiveAccess:
        moment = at or now_utc()
        assignments = (
            self._session.execute(
                select(UserRole).where(
                    UserRole.user_id == user_id,
                    UserRole.revoked_at.is_(None),
                    or_(UserRole.expires_at.is_(None), UserRole.expires_at > moment),
                )
            )
            .scalars()
            .all()
        )
        role_ids = [assignment.role_id for assignment in assignments]
        roles: list[Role] = []
        if role_ids:
            roles = list(
                self._session.execute(select(Role).where(Role.id.in_(role_ids))).scalars().all()
            )
        permissions: set[str] = set()
        if role_ids:
            permissions.update(
                self._session.execute(
                    select(RolePermission.permission_code).where(
                        RolePermission.role_id.in_(role_ids)
                    )
                )
                .scalars()
                .all()
            )
        explicit = set(
            self._session.execute(
                select(UserPermission.permission_code).where(UserPermission.user_id == user_id)
            )
            .scalars()
            .all()
        )
        permissions.update(explicit)
        permissions.add(_SELF_PERMISSION)
        grants = tuple(
            BreakGlassGrant(
                assignment_id=assignment.id,
                role_code=role.code,
                expires_at=assignment.expires_at or moment,
                reason=assignment.reason,
            )
            for assignment, role in (
                (assignment, next((r for r in roles if r.id == assignment.role_id), None))
                for assignment in assignments
            )
            if role is not None and role.is_break_glass and assignment.expires_at is not None
        )
        return EffectiveAccess(
            roles=tuple(sorted({role.code for role in roles})),
            permissions=frozenset(permissions),
            explicit_permissions=frozenset(explicit),
            break_glass_grants=grants,
        )

    def role_summaries(self, user_id: uuid.UUID) -> list[Role]:
        moment = now_utc()
        role_ids = [
            link.role_id
            for link in self._session.execute(
                select(UserRole).where(
                    UserRole.user_id == user_id,
                    UserRole.revoked_at.is_(None),
                    or_(UserRole.expires_at.is_(None), UserRole.expires_at > moment),
                )
            )
            .scalars()
            .all()
        ]
        if not role_ids:
            return []
        return list(
            self._session.execute(select(Role).where(Role.id.in_(role_ids))).scalars().all()
        )

    # -- writes --------------------------------------------------------

    def create_user(
        self,
        *,
        actor: ActorContext,
        login: str,
        display_name: str,
        password: str,
        email: str | None = None,
        role_codes: list[str] | None = None,
        permission_codes: list[str] | None = None,
        grant_reason: str | None = None,
        sod_override_reason: str | None = None,
        location_scope: list[str] | None = None,
        mfa_required: bool = False,
        request_id: str | None = None,
    ) -> AppUser:
        login = normalise_login(login)
        ensure_not_break_glass(actor, "create_user")
        if not login or len(login) > 50:
            raise UnprocessableError("A login of 1 to 50 characters is required.")
        if self.get_user_by_login(login) is not None:
            raise ConflictError("That login is already in use.")
        clean_email = self._normalise_email(email) if email is not None else None
        self._validate_password(password)
        permission_reason = (grant_reason or "").strip()
        sod_reason = (sod_override_reason or "").strip()
        if permission_codes:
            if not actor.has_permission("identity:grants:manage"):
                raise PermissionDeniedError(
                    "You do not have permission to grant explicit permissions.",
                    details={"required_scope": "identity:grants:manage"},
                )
            if len(permission_reason) < 3:
                raise UnprocessableError(
                    "A reason of at least 3 characters is required when explicit permissions "
                    "are granted.",
                    details={"required_field": "grant_reason"},
                )
        # Segregation of duties is judged on the effective permission set: the
        # role bundles the user will hold plus any explicit grants. Checking only
        # explicit grants would let a role bundle smuggle in the other duty.
        granted_codes = {code.strip() for code in permission_codes or [] if code.strip()}
        assigned_roles = self._roles_for_assignment(role_codes or [])
        effective = self._permissions_for_roles(assigned_roles) | granted_codes
        ensure_administrator_only_scopes(
            effective,
            administrator_holder=ADMINISTRATOR_CODE in {role.code for role in assigned_roles},
            holder="user",
        )
        sod_conflicts = self._sod_conflicts(effective)
        if sod_conflicts and len(sod_reason) < 3:
            raise UnprocessableError(
                "A segregation-of-duties override reason is required when the effective "
                "permissions give the same user both create and approve duties.",
                details={
                    "required_field": "sod_override_reason",
                    "document_types": sod_conflicts,
                },
            )
        user = AppUser(
            login=login,
            email=clean_email,
            display_name=display_name.strip() or login,
            password_hash=hash_password(
                password,
                n=self._settings.scrypt_n,
                r=self._settings.scrypt_r,
                p=self._settings.scrypt_p,
            ),
            is_active=True,
            mfa_required=mfa_required,
            location_scope=location_scope,
        )
        self._session.add(user)
        self._session.flush()
        if role_codes:
            self._replace_roles(actor=actor, user=user, role_codes=role_codes)
        if permission_codes:
            self._replace_permissions(
                actor=actor,
                user=user,
                permission_codes=permission_codes,
                reason=permission_reason,
            )
        self._audit.record(
            actor=actor.login,
            action="identity.user_created",
            entity_type="app_user",
            entity_id=str(user.id),
            after={
                "login": user.login,
                "email": user.email,
                "display_name": user.display_name,
                "roles": sorted(role_codes or []),
                "permissions": sorted(set(permission_codes or [])),
                "grant_reason": permission_reason or None,
                "sod_override_reason": sod_reason or None,
                "sod_conflicts": sod_conflicts,
                "mfa_required": mfa_required,
                "location_scope": location_scope,
            },
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()
        return user

    def update_user(
        self,
        *,
        actor: ActorContext,
        user_id: uuid.UUID,
        display_name: str | None = None,
        email: str | None = None,
        clear_email: bool = False,
        is_active: bool | None = None,
        location_scope: list[str] | None = None,
        clear_location_scope: bool = False,
        mfa_required: bool | None = None,
        request_id: str | None = None,
    ) -> AppUser:
        user = self.get_user(user_id)
        ensure_not_break_glass(actor, "update_user")
        before: dict[str, object] = {
            "display_name": user.display_name,
            "email": user.email,
            "is_active": user.is_active,
            "location_scope": user.location_scope,
            "mfa_required": user.mfa_required,
        }
        if clear_email:
            user.email = None
        elif email is not None:
            user.email = self._normalise_email(email, exclude_user_id=user.id)
        if display_name is not None:
            user.display_name = display_name.strip() or user.login
        if is_active is not None:
            user.is_active = is_active
        if clear_location_scope:
            user.location_scope = None
        elif location_scope is not None:
            user.location_scope = location_scope
        if mfa_required is not None:
            user.mfa_required = mfa_required
        security_changed = (is_active is not None and is_active != before["is_active"]) or (
            mfa_required is not None and mfa_required != before["mfa_required"]
        )
        if security_changed:
            SessionService(self._session, self._settings).revoke_all_for_user(
                user.id,
                actor=actor.login,
                request_id=request_id,
                reason="user_security_changed",
            )
        self._audit.record(
            actor=actor.login,
            action="identity.user_updated",
            entity_type="app_user",
            entity_id=str(user.id),
            before=before,
            after={
                "display_name": user.display_name,
                "email": user.email,
                "is_active": user.is_active,
                "location_scope": user.location_scope,
                "mfa_required": user.mfa_required,
            },
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()
        return user

    def set_roles(
        self,
        *,
        actor: ActorContext,
        user_id: uuid.UUID,
        role_codes: list[str],
        reason: str | None = None,
        sod_override_reason: str | None = None,
        request_id: str | None = None,
    ) -> AppUser:
        user = self.get_user(user_id)
        ensure_not_break_glass(actor, "set_user_roles")
        before = [role.code for role in self.role_summaries(user.id)]
        new_roles = self._roles_for_assignment(role_codes)
        self._ensure_administrator_only_scopes_survive_roles(user, new_roles)
        # Replacing normal roles preserves any active break-glass assignment.
        # Include its bundle so its permissions still count in the conflict set.
        break_glass_roles = [role for role in self.role_summaries(user.id) if role.is_break_glass]
        after_conflicts = self._sod_conflicts(
            self._permissions_for_roles([*new_roles, *break_glass_roles])
            | self._explicit_permission_codes(user.id)
        )
        sod_reason = (sod_override_reason or "").strip()
        if after_conflicts and len(sod_reason) < 3:
            raise UnprocessableError(
                "A segregation-of-duties override reason is required when the resulting "
                "roles give the user both create and approve duties.",
                details={
                    "required_field": "sod_override_reason",
                    "document_types": after_conflicts,
                },
            )
        changed = self._replace_roles(actor=actor, user=user, role_codes=role_codes)
        if changed:
            SessionService(self._session, self._settings).revoke_all_for_user(
                user.id,
                actor=actor.login,
                request_id=request_id,
                reason="roles_changed",
            )
        self._audit.record(
            actor=actor.login,
            action="identity.user_roles_changed",
            entity_type="app_user",
            entity_id=str(user.id),
            before={"roles": sorted(before)},
            after={
                "roles": sorted(set(role_codes)),
                "sod_conflicts": after_conflicts,
                "sod_override_reason": sod_reason or None,
            },
            reason=reason,
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()
        return user

    def set_explicit_permissions(
        self,
        *,
        actor: ActorContext,
        user_id: uuid.UUID,
        permission_codes: list[str],
        reason: str,
        sod_override_reason: str | None = None,
        request_id: str | None = None,
    ) -> AppUser:
        user = self.get_user(user_id)
        ensure_not_break_glass(actor, "set_user_grants")
        before = sorted(
            self._session.execute(
                select(UserPermission.permission_code).where(UserPermission.user_id == user.id)
            )
            .scalars()
            .all()
        )
        # Resolve the holder's active roles by id. Passing role codes through
        # the assignment validator would reject an active break-glass bundle and
        # then omit its permissions from the conflict calculation (X-15, X-18).
        after_conflicts = self._sod_conflicts(
            self._permissions_for_roles(self.role_summaries(user.id))
            | {code.strip() for code in permission_codes if code.strip()}
        )
        sod_reason = (sod_override_reason or "").strip()
        if after_conflicts and len(sod_reason) < 3:
            raise UnprocessableError(
                "A segregation-of-duties override reason is required when the resulting "
                "grants give the user both create and approve duties.",
                details={
                    "required_field": "sod_override_reason",
                    "document_types": after_conflicts,
                },
            )
        self._replace_permissions(
            actor=actor, user=user, permission_codes=permission_codes, reason=reason
        )
        if set(before) != {code.strip() for code in permission_codes if code.strip()}:
            SessionService(self._session, self._settings).revoke_all_for_user(
                user.id,
                actor=actor.login,
                request_id=request_id,
                reason="grants_changed",
            )
        self._audit.record(
            actor=actor.login,
            action="identity.user_permissions_changed",
            entity_type="app_user",
            entity_id=str(user.id),
            before={"permissions": before},
            after={
                "permissions": sorted(set(permission_codes)),
                "sod_conflicts": after_conflicts,
                "sod_override_reason": sod_reason or None,
            },
            reason=reason,
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()
        return user

    def set_display_preferences(
        self,
        *,
        actor: ActorContext,
        user: AppUser,
        theme: str | None,
        theme_mode: str | None,
        density: str | None = None,
        inspector_enabled: bool | None = None,
        language: str | None = None,
        assistant_context: str | None = None,
        request_id: str | None = None,
    ) -> AppUser:
        before = {
            "theme": user.theme,
            "theme_mode": user.theme_mode,
            "density": user.density,
            "inspector_enabled": user.inspector_enabled,
            "language": user.language,
            "assistant_context": user.assistant_context,
        }
        if theme is not None:
            if theme not in THEMES:
                raise UnprocessableError("Unknown theme.")
            user.theme = theme
        if theme_mode is not None:
            if theme_mode not in {"light", "dark"}:
                raise UnprocessableError("theme_mode must be 'light' or 'dark'.")
            user.theme_mode = theme_mode
        if density is not None:
            if density not in DENSITIES:
                raise UnprocessableError("density must be 'comfy' or 'compact'.")
            user.density = density
        if inspector_enabled is not None:
            if inspector_enabled and not actor.has_permission(INSPECTOR_PERMISSION):
                raise PermissionDeniedError("The record inspector needs the Reporting role.")
            user.inspector_enabled = inspector_enabled
        if language is not None:
            row = self._session.get(LabelLanguage, language)
            if row is None or not row.is_active:
                raise UnprocessableError("This language is not available.")
            user.language = language
        if assistant_context is not None:
            cleaned_context = assistant_context.strip()
            if len(cleaned_context) > _ASSISTANT_CONTEXT_MAX_CHARS:
                raise UnprocessableError(
                    "Assistant preferences must be 1,000 characters or fewer.",
                    details={"field": "assistant_context"},
                )
            user.assistant_context = cleaned_context
        self._audit.record(
            actor=actor.login,
            action="identity.display_preferences_changed",
            entity_type="app_user",
            entity_id=str(user.id),
            before=before,
            after={
                "theme": user.theme,
                "theme_mode": user.theme_mode,
                "density": user.density,
                "inspector_enabled": user.inspector_enabled,
                "language": user.language,
                "assistant_context": user.assistant_context,
            },
            request_id=request_id,
        )
        self._session.commit()
        return user

    def authenticate(self, login: str, password: str, *, request_id: str | None = None) -> AppUser:
        user = self.get_user_by_login(login)
        if user is None:
            raise AuthenticationRequiredError("Invalid login or password.")
        self.check_password(user, password, request_id=request_id)
        if not user.is_active:
            raise PermissionDeniedError("This account is inactive.")
        user.last_login_at = now_utc()
        return user

    def check_password(
        self,
        user: AppUser,
        password: str,
        *,
        request_id: str | None = None,
    ) -> None:
        """Verify a password, count failures and upgrade a weak hash."""

        moment = now_utc()
        if user.locked_until is not None and user.locked_until > moment:
            self._audit.record(
                actor=user.login,
                action="identity.authentication_blocked",
                entity_type="app_user",
                entity_id=str(user.id),
                reason="The account is temporarily locked.",
                request_id=request_id,
                privileged=True,
            )
            raise AuthenticationRequiredError("Invalid login or password.")
        if not verify_password(password, user.password_hash):
            self.record_failed_attempt(user, factor="password", request_id=request_id)
            raise AuthenticationRequiredError("Invalid login or password.")
        if password_needs_rehash(
            user.password_hash,
            n=self._settings.scrypt_n,
            r=self._settings.scrypt_r,
            p=self._settings.scrypt_p,
        ):
            user.password_hash = hash_password(
                password,
                n=self._settings.scrypt_n,
                r=self._settings.scrypt_r,
                p=self._settings.scrypt_p,
            )
            self._audit.record(
                actor=user.login,
                action="identity.password_rehashed",
                entity_type="app_user",
                entity_id=str(user.id),
                request_id=request_id,
                privileged=True,
            )
        # A success must not clear a lock a concurrent failure has just set. The
        # reset is conditional on the lock being absent or already expired.
        self._session.execute(
            update(AppUser)
            .where(
                AppUser.id == user.id,
                or_(AppUser.locked_until.is_(None), AppUser.locked_until <= moment),
            )
            .values(failed_password_attempts=0, locked_until=None)
            .execution_options(synchronize_session=False)
        )
        self._session.expire(user, ["failed_password_attempts", "locked_until"])
        self._session.flush()

    def record_failed_attempt(
        self,
        user: AppUser,
        *,
        factor: str,
        request_id: str | None = None,
    ) -> None:
        """Atomically increment a failed factor counter and lock if needed.

        Parallel guesses must not under-count: the increment is a single
        ``UPDATE … RETURNING`` and the lock decision reads the returned value.
        """

        user_id = user.id
        login = user.login
        if factor == "password":
            stmt = (
                update(AppUser)
                .where(AppUser.id == user_id)
                .values(failed_password_attempts=AppUser.failed_password_attempts + 1)
                .returning(AppUser.failed_password_attempts)
            )
        else:
            stmt = (
                update(AppUser)
                .where(AppUser.id == user_id)
                .values(failed_totp_attempts=AppUser.failed_totp_attempts + 1)
                .returning(AppUser.failed_totp_attempts)
            )
        attempts = int(
            self._session.execute(stmt.execution_options(synchronize_session=False)).scalar_one()
        )
        self._session.expire(
            user,
            ["failed_password_attempts", "failed_totp_attempts", "locked_until"],
        )
        if attempts >= self._settings.auth_max_attempts:
            locked_until = now_utc() + timedelta(minutes=self._settings.auth_lock_minutes)
            self._session.execute(
                update(AppUser)
                .where(AppUser.id == user_id)
                .values(locked_until=locked_until)
                .execution_options(synchronize_session=False)
            )
            self._audit.record(
                actor=login,
                action="identity.account_locked",
                entity_type="app_user",
                entity_id=str(user_id),
                after={
                    "factor": factor,
                    "attempts": attempts,
                    "locked_until": locked_until,
                },
                request_id=request_id,
                privileged=True,
            )
        self._session.flush()

    def requires_mfa(self, user: AppUser) -> bool:
        """Whether this user must hold a verified factor (X-17).

        The role flags are not the whole story: a sensitive scope obtained
        through a direct grant or an edited role bundle also requires MFA.
        """

        if user.mfa_required:
            return True
        roles = self.role_summaries(user.id)
        if any(role.requires_mfa for role in roles):
            return True
        access = self.effective_access(user.id)
        return any(is_sensitive_permission(code) for code in access.permissions)

    def change_password(
        self,
        *,
        actor: ActorContext,
        user: AppUser,
        current_password: str,
        new_password: str,
        keep_session_id: uuid.UUID | None = None,
        request_id: str | None = None,
    ) -> None:
        if not verify_password(current_password, user.password_hash):
            self.record_failed_attempt(user, factor="password", request_id=request_id)
            self._audit.record(
                actor=actor.login,
                action="identity.password_change_failed",
                entity_type="app_user",
                entity_id=str(user.id),
                request_id=request_id,
                privileged=True,
            )
            self._session.commit()
            raise AuthenticationRequiredError("The current password is not correct.")
        self._validate_password(new_password)
        user.password_hash = hash_password(
            new_password,
            n=self._settings.scrypt_n,
            r=self._settings.scrypt_r,
            p=self._settings.scrypt_p,
        )
        moment = now_utc()
        self._session.execute(
            update(AppUser)
            .where(
                AppUser.id == user.id,
                or_(AppUser.locked_until.is_(None), AppUser.locked_until <= moment),
            )
            .values(failed_password_attempts=0, locked_until=None)
            .execution_options(synchronize_session=False)
        )
        self._session.expire(user, ["failed_password_attempts", "locked_until"])
        sessions = SessionService(self._session, self._settings)
        if keep_session_id is not None:
            sessions.revoke_other_sessions(
                user.id,
                keep_session_id=keep_session_id,
                actor=actor.login,
                request_id=request_id,
                reason="password_changed",
            )
        else:
            sessions.revoke_all_for_user(
                user.id,
                actor=actor.login,
                request_id=request_id,
                reason="password_changed",
            )
        self._audit.record(
            actor=actor.login,
            action="identity.password_changed",
            entity_type="app_user",
            entity_id=str(user.id),
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()

    # -- helpers -------------------------------------------------------

    def _validate_password(self, password: str) -> None:
        minimum = self._settings.password_min_length
        if len(password) < minimum:
            raise UnprocessableError(f"The password must be at least {minimum} characters long.")

    def _roles_for_assignment(self, role_codes: list[str]) -> list[Role]:
        """Validate role codes and return the roles, rejecting break-glass."""

        codes = {code.strip().upper() for code in role_codes if code.strip()}
        roles = (
            list(self._session.execute(select(Role).where(Role.code.in_(codes))).scalars().all())
            if codes
            else []
        )
        found = {role.code for role in roles}
        missing = codes - found
        if missing:
            raise UnprocessableError(f"Unknown roles: {', '.join(sorted(missing))}.")
        break_glass = [role.code for role in roles if role.is_break_glass]
        if break_glass:
            raise UnprocessableError(
                "Break-glass roles must be granted through the break-glass endpoint "
                "with a reason and an expiry."
            )
        return roles

    def _permissions_for_roles(self, roles: list[Role]) -> set[str]:
        if not roles:
            return set()
        return set(
            self._session.execute(
                select(RolePermission.permission_code).where(
                    RolePermission.role_id.in_([role.id for role in roles])
                )
            )
            .scalars()
            .all()
        )

    def _explicit_permission_codes(self, user_id: uuid.UUID) -> set[str]:
        return set(
            self._session.execute(
                select(UserPermission.permission_code).where(UserPermission.user_id == user_id)
            )
            .scalars()
            .all()
        )

    @staticmethod
    def _sod_conflicts(permissions: set[str] | frozenset[str]) -> list[str]:
        return [
            policy.document_type
            for policy in APPROVAL_DOCUMENT_POLICIES.values()
            if {policy.create_permission, policy.approve_permission}.issubset(permissions)
        ]

    def _user_holds_administrator_role(self, user_id: uuid.UUID) -> bool:
        moment = now_utc()
        return (
            self._session.execute(
                select(UserRole.id)
                .join(Role, Role.id == UserRole.role_id)
                .where(
                    UserRole.user_id == user_id,
                    UserRole.revoked_at.is_(None),
                    or_(UserRole.expires_at.is_(None), UserRole.expires_at > moment),
                    Role.code == ADMINISTRATOR_CODE,
                )
            ).first()
            is not None
        )

    def _ensure_administrator_only_scopes_for_user(self, user: AppUser, codes: set[str]) -> None:
        """Only an administrator may hold the administrator-only scopes."""

        ensure_administrator_only_scopes(
            codes,
            administrator_holder=self._user_holds_administrator_role(user.id),
            holder="user",
        )

    def _ensure_administrator_only_scopes_survive_roles(
        self, user: AppUser, roles: list[Role]
    ) -> None:
        """Do not leave a non-administrator holding an administrator-only scope."""

        role_codes = {role.code for role in roles}
        if ADMINISTRATOR_CODE in role_codes:
            return
        held = self._explicit_permission_codes(user.id) | self._permissions_for_roles(roles)
        for permission in sorted(ADMINISTRATOR_ONLY_PERMISSIONS & held):
            raise UnprocessableError(
                f"Remove {ADMINISTRATOR_ONLY_SCOPE_LABELS[permission]} before removing the "
                "administrator role.",
                details={
                    "permission": permission,
                    "policy": ADMINISTRATOR_ONLY_SCOPE_POLICIES[permission],
                },
            )

    def _replace_roles(self, *, actor: ActorContext, user: AppUser, role_codes: list[str]) -> bool:
        roles = self._roles_for_assignment(role_codes)
        current = {
            link.role_id
            for link, role in self._session.execute(
                select(UserRole, Role)
                .join(Role, Role.id == UserRole.role_id)
                .where(
                    UserRole.user_id == user.id,
                    UserRole.revoked_at.is_(None),
                )
            ).all()
            if not role.is_break_glass
        }
        wanted = {role.id for role in roles}
        active_links = self._session.execute(
            select(UserRole, Role)
            .join(Role, Role.id == UserRole.role_id)
            .where(
                UserRole.user_id == user.id,
                UserRole.revoked_at.is_(None),
            )
        ).all()
        changed = False
        for link, role in active_links:
            if not role.is_break_glass and link.role_id not in wanted:
                link.revoked_at = now_utc()
                changed = True
        for role_id in wanted - current:
            self._session.add(
                UserRole(
                    user_id=user.id,
                    role_id=role_id,
                    assigned_by=actor.login,
                    reason="Administrator role assignment.",
                )
            )
            changed = True
        self._session.flush()
        return changed

    def _replace_permissions(
        self,
        *,
        actor: ActorContext,
        user: AppUser,
        permission_codes: list[str],
        reason: str | None = None,
    ) -> None:
        codes = {code.strip() for code in permission_codes if code.strip()}
        if codes:
            found = set(
                self._session.execute(select(Permission.code).where(Permission.code.in_(codes)))
                .scalars()
                .all()
            )
            missing = codes - found
            if missing:
                raise UnprocessableError(f"Unknown permissions: {', '.join(sorted(missing))}.")
        self._ensure_administrator_only_scopes_for_user(user, codes)
        for link in self._session.execute(
            select(UserPermission).where(UserPermission.user_id == user.id)
        ).scalars():
            self._session.delete(link)
        for code in sorted(codes):
            self._session.add(
                UserPermission(
                    user_id=user.id,
                    permission_code=code,
                    granted_by=actor.login,
                    reason=reason,
                )
            )
        self._session.flush()


class SessionService:
    """Server-side sessions with idle and absolute timeouts (X-17)."""

    def __init__(self, session: Session, settings: Settings) -> None:
        self._session = session
        self._settings = settings
        self._audit = AuditService(session)

    def create(
        self,
        *,
        user: AppUser,
        state: str,
        ip_address: str | None = None,
        user_agent: str | None = None,
    ) -> tuple[UserSession, str]:
        token = generate_session_token()
        moment = now_utc()
        idle_minutes = (
            self._settings.mfa_challenge_minutes
            if state == "PENDING_MFA"
            else self._settings.session_idle_minutes
        )
        row = UserSession(
            user_id=user.id,
            token_hash=session_token_hash(token, self._settings.secret_key.get_secret_value()),
            state=state,
            last_seen_at=moment,
            idle_expires_at=moment + timedelta(minutes=idle_minutes),
            absolute_expires_at=moment + timedelta(minutes=self._settings.session_absolute_minutes),
            ip_address=ip_address,
            user_agent=(user_agent or "")[:255] or None,
        )
        self._session.add(row)
        self._session.flush()
        return row, token

    def find_by_token(self, token: str) -> UserSession | None:
        token_hash = session_token_hash(token, self._settings.secret_key.get_secret_value())
        return self._session.execute(
            select(UserSession).where(UserSession.token_hash == token_hash)
        ).scalar_one_or_none()

    def resolve(self, token: str) -> tuple[UserSession, AppUser]:
        row = self.find_by_token(token)
        if row is None:
            raise AuthenticationRequiredError()
        moment = now_utc()
        if row.revoked_at is not None:
            raise SessionExpiredError()
        if moment >= row.absolute_expires_at or moment >= row.idle_expires_at:
            row.revoked_at = moment
            self._session.commit()
            raise SessionExpiredError()
        user = self._session.get(AppUser, row.user_id)
        if user is None or not user.is_active:
            row.revoked_at = moment
            self._session.commit()
            raise AuthenticationRequiredError("This account is inactive.")
        if row.state != "ACTIVE":
            raise AuthenticationRequiredError("MFA verification is required.")
        if (moment - row.last_seen_at).total_seconds() > _SESSION_TOUCH_SECONDS:
            row.last_seen_at = moment
            row.idle_expires_at = min(
                moment + timedelta(minutes=self._settings.session_idle_minutes),
                row.absolute_expires_at,
            )
            self._session.commit()
        return row, user

    def resolve_pending(self, token: str) -> tuple[UserSession, AppUser]:
        row = self.find_by_token(token)
        if row is None:
            raise AuthenticationRequiredError("MFA challenge not found.")
        moment = now_utc()
        if (
            row.revoked_at is not None
            or moment >= row.absolute_expires_at
            or moment >= row.idle_expires_at
        ):
            row.revoked_at = moment
            self._session.commit()
            raise SessionExpiredError()
        if row.state != "PENDING_MFA":
            raise ConflictError("This session is already verified.")
        user = self._session.get(AppUser, row.user_id)
        if user is None or not user.is_active:
            raise AuthenticationRequiredError("This account is inactive.")
        return row, user

    def actor_for(self, row: UserSession, user: AppUser) -> ActorContext:
        access = UserService(self._session, self._settings).effective_access(user.id)
        reauthenticated_at = row.reauthenticated_at
        if reauthenticated_at is not None:
            credential = self._session.execute(
                select(MfaCredential).where(MfaCredential.user_id == user.id)
            ).scalar_one_or_none()
            # A password-only confirmation obtained before MFA enrolment must
            # not satisfy privileged actions after the factor is confirmed.
            if (
                credential is not None
                and credential.confirmed_at is not None
                and reauthenticated_at < credential.confirmed_at
            ):
                reauthenticated_at = None
        return ActorContext(
            user_id=user.id,
            login=user.login,
            display_name=user.display_name,
            roles=access.roles,
            permissions=access.permissions,
            explicit_permissions=access.explicit_permissions,
            location_scope=(
                frozenset(user.location_scope) if user.location_scope is not None else None
            ),
            session_id=row.id,
            reauthenticated_at=reauthenticated_at,
            break_glass_grants=access.break_glass_grants,
        )

    def ensure_mfa(self, row: UserSession, user: AppUser) -> None:
        """Reject an active session that now needs a verified MFA factor."""

        if row.state != "ACTIVE" or row.mfa_verified_at is not None:
            return
        if not UserService(self._session, self._settings).requires_mfa(user):
            return
        moment = now_utc()
        row.state = "PENDING_MFA"
        row.idle_expires_at = min(
            moment + timedelta(minutes=self._settings.mfa_challenge_minutes),
            row.absolute_expires_at,
        )
        self._session.commit()
        raise MfaRequiredError(details={"challenge_id": str(row.id)})

    def activate_after_mfa(self, row: UserSession) -> None:
        moment = now_utc()
        row.state = "ACTIVE"
        row.mfa_verified_at = moment
        row.last_seen_at = moment
        row.idle_expires_at = moment + timedelta(minutes=self._settings.session_idle_minutes)
        self._session.commit()

    def mark_reauthenticated(self, row: UserSession) -> datetime:
        moment = now_utc()
        row.reauthenticated_at = moment
        self._session.commit()
        return moment + timedelta(minutes=self._settings.reauthentication_minutes)

    def revoke(self, row: UserSession, *, actor: str, action: str, request_id: str | None) -> None:
        row.revoked_at = now_utc()
        self._audit.record(
            actor=actor,
            action=action,
            entity_type="user_session",
            entity_id=str(row.id),
            request_id=request_id,
        )
        self._session.commit()

    def revoke_all_for_user(
        self,
        user_id: uuid.UUID,
        *,
        actor: str,
        request_id: str | None,
        reason: str | None = None,
    ) -> int:
        rows = (
            self._session.execute(
                select(UserSession).where(
                    UserSession.user_id == user_id,
                    UserSession.revoked_at.is_(None),
                )
            )
            .scalars()
            .all()
        )
        moment = now_utc()
        for row in rows:
            row.revoked_at = moment
        self._audit.record(
            actor=actor,
            action="identity.sessions_revoked",
            entity_type="app_user",
            entity_id=str(user_id),
            after={"revoked": len(rows), "reason": reason},
            request_id=request_id,
            privileged=True,
        )
        self._session.flush()
        return len(rows)

    def revoke_other_sessions(
        self,
        user_id: uuid.UUID,
        *,
        keep_session_id: uuid.UUID,
        actor: str,
        request_id: str | None,
        reason: str | None = None,
    ) -> int:
        rows = (
            self._session.execute(
                select(UserSession).where(
                    UserSession.user_id == user_id,
                    UserSession.id != keep_session_id,
                    UserSession.revoked_at.is_(None),
                )
            )
            .scalars()
            .all()
        )
        moment = now_utc()
        for row in rows:
            row.revoked_at = moment
        self._audit.record(
            actor=actor,
            action="identity.sessions_revoked",
            entity_type="app_user",
            entity_id=str(user_id),
            after={
                "revoked": len(rows),
                "reason": reason,
                "kept_session_id": str(keep_session_id),
            },
            request_id=request_id,
            privileged=True,
        )
        self._session.flush()
        return len(rows)

    def revoke_all_for_user_checked(
        self,
        *,
        actor: ActorContext,
        user_id: uuid.UUID,
        request_id: str | None,
        reason: str | None = None,
    ) -> int:
        """Actor-aware session revocation that rejects break-glass (X-18)."""

        ensure_not_break_glass(actor, "revoke_sessions")
        return self.revoke_all_for_user(
            user_id, actor=actor.login, request_id=request_id, reason=reason
        )

    def revoke_other_sessions_checked(
        self,
        *,
        actor: ActorContext,
        user_id: uuid.UUID,
        keep_session_id: uuid.UUID,
        request_id: str | None,
        reason: str | None = None,
    ) -> int:
        """Actor-aware sibling-session revocation that rejects break-glass (X-18)."""

        ensure_not_break_glass(actor, "revoke_sessions")
        return self.revoke_other_sessions(
            user_id,
            keep_session_id=keep_session_id,
            actor=actor.login,
            request_id=request_id,
            reason=reason,
        )


@dataclass(frozen=True)
class MfaEnrolment:
    credential: MfaCredential
    secret: str
    otpauth_uri: str


class MfaService:
    """TOTP credentials: self-enrolment and administrator reset."""

    def __init__(self, session: Session, settings: Settings) -> None:
        self._session = session
        self._settings = settings
        self._audit = AuditService(session)
        self._cipher = FieldCipher.from_settings(settings)

    def credential_for(self, user_id: uuid.UUID) -> MfaCredential | None:
        return self._session.execute(
            select(MfaCredential).where(MfaCredential.user_id == user_id)
        ).scalar_one_or_none()

    def _plaintext_secret(self, stored: str) -> tuple[str, bool]:
        """Return ``(secret, is_legacy_plaintext)`` for a stored secret."""

        if self._cipher.is_encrypted(stored):
            return self._cipher.decrypt(stored), False
        if _TOTP_SECRET_RE.fullmatch(stored):
            return stored, True
        raise FieldCipherError("The stored MFA secret is neither encrypted nor plain base32.")

    def start_enrolment(self, user: AppUser, *, rotate: bool = False) -> MfaEnrolment:
        """Create or rotate a TOTP credential and return the provisioning URI.

        A confirmed credential is only replaced when the caller has already
        proved the current factor and passes ``rotate=True``. A rotation stages
        the new secret in ``pending_secret`` and leaves the confirmed secret and
        replay counter active until :meth:`verify_pending` swaps them.
        """

        credential = self.credential_for(user.id)
        if credential is None:
            secret = generate_totp_secret()
            credential = MfaCredential(user_id=user.id, secret=self._cipher.encrypt(secret))
            self._session.add(credential)
        elif credential.confirmed_at is None:
            secret = generate_totp_secret()
            credential.secret = self._cipher.encrypt(secret)
            credential.pending_secret = None
            credential.pending_expires_at = None
            credential.last_used_at = None
            credential.last_used_counter = None
        elif rotate:
            secret = generate_totp_secret()
            credential.pending_secret = self._cipher.encrypt(secret)
            credential.pending_expires_at = now_utc() + timedelta(
                minutes=self._settings.mfa_pending_minutes
            )
        else:
            secret, _ = self._plaintext_secret(credential.secret)
        self._session.flush()
        return MfaEnrolment(
            credential=credential,
            secret=secret,
            otpauth_uri=otpauth_uri(self._settings.mfa_issuer, user.login, secret),
        )

    def challenge_uri(self, user: AppUser) -> tuple[bool, str | None]:
        """Return ``(enrolment_required, otpauth_uri)`` for a sign-in challenge."""

        credential = self.credential_for(user.id)
        if credential is not None and credential.confirmed_at is not None:
            return False, None
        enrolment = self.start_enrolment(user, rotate=False)
        return True, enrolment.otpauth_uri

    def verify(
        self,
        user: AppUser,
        code: str,
        *,
        at: datetime | None = None,
        request_id: str | None = None,
    ) -> bool:
        """Verify a TOTP code and reject a replayed time step (X-17).

        The replay check and counter write are one conditional ``UPDATE``: a
        concurrent request presenting the same step updates zero rows.
        """

        moment = now_utc()
        if user.locked_until is not None and user.locked_until > moment:
            self._audit.record(
                actor=user.login,
                action="identity.authentication_blocked",
                entity_type="app_user",
                entity_id=str(user.id),
                reason="The account is temporarily locked.",
                request_id=request_id,
                privileged=True,
            )
            return False
        credential = self.credential_for(user.id)
        if credential is None:
            return False
        try:
            secret, legacy_plaintext = self._plaintext_secret(credential.secret)
        except FieldCipherError:
            return False
        counter = verify_totp_counter(secret, code, at=at)
        if counter is None:
            self._record_failed_totp(user, request_id=request_id)
            return False
        accepted = self._session.execute(
            update(MfaCredential)
            .where(
                MfaCredential.user_id == user.id,
                MfaCredential.secret == credential.secret,
                or_(
                    MfaCredential.last_used_counter.is_(None),
                    MfaCredential.last_used_counter < counter,
                ),
            )
            .values(
                last_used_counter=counter,
                last_used_at=moment,
                confirmed_at=func.coalesce(MfaCredential.confirmed_at, moment),
            )
            .returning(MfaCredential.id)
            .execution_options(synchronize_session=False)
        ).scalar_one_or_none()
        if accepted is None:
            self._record_failed_totp(user, request_id=request_id)
            return False
        if legacy_plaintext:
            self._session.execute(
                update(MfaCredential)
                .where(
                    MfaCredential.id == credential.id,
                    MfaCredential.secret == credential.secret,
                )
                .values(secret=self._cipher.encrypt(secret))
                .execution_options(synchronize_session=False)
            )
        self._session.expire(credential)
        self._clear_totp_failures(user)
        return True

    def verify_pending(
        self,
        user: AppUser,
        code: str,
        *,
        at: datetime | None = None,
        request_id: str | None = None,
    ) -> bool:
        """Verify a staged rotation factor and swap it in atomically."""

        moment = now_utc()
        if user.locked_until is not None and user.locked_until > moment:
            return False
        credential = self.credential_for(user.id)
        if credential is None:
            return False
        if credential.pending_secret is None:
            if credential.confirmed_at is not None:
                return False
            return self.verify(user, code, at=at, request_id=request_id)
        if credential.pending_expires_at is None or credential.pending_expires_at <= moment:
            credential.pending_secret = None
            credential.pending_expires_at = None
            self._session.flush()
            self._audit.record(
                actor=user.login,
                action="identity.mfa_rotation_expired",
                entity_type="app_user",
                entity_id=str(user.id),
                request_id=request_id,
                privileged=True,
            )
            return False
        try:
            secret, _ = self._plaintext_secret(credential.pending_secret)
        except FieldCipherError:
            return False
        counter = verify_totp_counter(secret, code, at=at)
        if counter is None:
            self._record_failed_totp(user, request_id=request_id)
            return False
        swapped = self._session.execute(
            update(MfaCredential)
            .where(
                MfaCredential.user_id == user.id,
                MfaCredential.pending_secret == credential.pending_secret,
            )
            .values(
                secret=MfaCredential.pending_secret,
                pending_secret=None,
                pending_expires_at=None,
                last_used_counter=counter,
                last_used_at=moment,
                confirmed_at=moment,
            )
            .returning(MfaCredential.id)
            .execution_options(synchronize_session=False)
        ).scalar_one_or_none()
        if swapped is None:
            self._record_failed_totp(user, request_id=request_id)
            return False
        self._session.expire(credential)
        self._clear_totp_failures(user)
        self._audit.record(
            actor=user.login,
            action="identity.mfa_rotated",
            entity_type="app_user",
            entity_id=str(user.id),
            request_id=request_id,
            privileged=True,
        )
        return True

    def _record_failed_totp(self, user: AppUser, *, request_id: str | None) -> None:
        UserService(self._session, self._settings).record_failed_attempt(
            user, factor="totp", request_id=request_id
        )

    def _clear_totp_failures(self, user: AppUser) -> None:
        moment = now_utc()
        self._session.execute(
            update(AppUser)
            .where(
                AppUser.id == user.id,
                or_(AppUser.locked_until.is_(None), AppUser.locked_until <= moment),
            )
            .values(failed_totp_attempts=0, locked_until=None)
            .execution_options(synchronize_session=False)
        )
        self._session.expire(user, ["failed_totp_attempts", "locked_until"])

    def reset(
        self,
        *,
        actor: ActorContext,
        user: AppUser,
        request_id: str | None = None,
    ) -> None:
        """Delete another user's factor, revoke their sessions and audit it."""

        ensure_not_break_glass(actor, "reset_mfa")
        if not actor.has_permission(_MFA_RESET_PERMISSION):
            raise PermissionDeniedError(
                "You do not have permission to reset MFA credentials.",
                details={"required_scope": _MFA_RESET_PERMISSION},
            )
        credential = self.credential_for(user.id)
        enrolled = credential is not None
        if credential is not None:
            self._session.delete(credential)
        user.failed_totp_attempts = 0
        user.locked_until = None
        SessionService(self._session, self._settings).revoke_all_for_user(
            user.id,
            actor=actor.login,
            request_id=request_id,
            reason="mfa_reset",
        )
        self._audit.record(
            actor=actor.login,
            action="identity.mfa_reset",
            entity_type="app_user",
            entity_id=str(user.id),
            before={"enrolled": enrolled},
            after={"enrolled": False},
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()


@dataclass(frozen=True)
class BreakGlassRecord:
    assignment_id: uuid.UUID
    user_id: uuid.UUID
    login: str
    role_code: str
    assigned_by: str | None
    assigned_at: datetime
    expires_at: datetime
    reason: str | None
    revoked_at: datetime | None
    is_active: bool


class BreakGlassService:
    """Explicit, time-bound emergency access (X-18)."""

    def __init__(self, session: Session, settings: Settings) -> None:
        self._session = session
        self._settings = settings
        self._audit = AuditService(session)

    def _ensure_authority(self, actor: ActorContext, action: str) -> None:
        """Guard every break-glass write, not only the HTTP route (X-18)."""

        ensure_not_break_glass(actor, action)
        if not actor.has_permission(_BREAK_GLASS_REQUEST_PERMISSION):
            raise PermissionDeniedError(
                "You do not have permission to change break-glass access.",
                details={"required_scope": _BREAK_GLASS_REQUEST_PERMISSION},
            )
        moment = now_utc()
        if actor.reauthenticated_at is None or moment - actor.reauthenticated_at > timedelta(
            minutes=self._settings.reauthentication_minutes
        ):
            raise ReauthenticationRequiredError()

    def grant(
        self,
        *,
        actor: ActorContext,
        target: AppUser,
        reason: str,
        duration_minutes: int,
        request_id: str | None = None,
    ) -> BreakGlassRecord:
        self._ensure_authority(actor, "grant_break_glass")
        cleaned = reason.strip()
        if len(cleaned) < 10:
            raise UnprocessableError(
                "Break-glass access requires a reason of at least 10 characters."
            )
        if target.id == actor.user_id:
            raise PermissionDeniedError(
                "Break-glass access cannot be granted to yourself.",
                details={"policy": "no_self_grant"},
            )
        moment = now_utc()
        if duration_minutes < 5 or duration_minutes > self._settings.break_glass_max_minutes:
            raise UnprocessableError(
                f"Break-glass duration must be between 5 and "
                f"{self._settings.break_glass_max_minutes} minutes."
            )
        if not target.is_active:
            raise UnprocessableError("Break-glass access cannot be granted to an inactive user.")
        role = self._session.execute(
            select(Role).where(Role.code == BREAK_GLASS_CODE)
        ).scalar_one_or_none()
        if role is None or not role.is_break_glass:
            raise UnprocessableError("The break-glass role is not configured.")
        existing = (
            self._session.execute(
                select(UserRole).where(
                    UserRole.user_id == target.id,
                    UserRole.role_id == role.id,
                    UserRole.revoked_at.is_(None),
                    or_(UserRole.expires_at.is_(None), UserRole.expires_at > moment),
                )
            )
            .scalars()
            .all()
        )
        if existing:
            raise ConflictError("This user already holds active break-glass access.")
        expires_at = moment + timedelta(minutes=duration_minutes)
        assignment = UserRole(
            user_id=target.id,
            role_id=role.id,
            assigned_by=actor.login,
            expires_at=expires_at,
            reason=cleaned,
        )
        self._session.add(assignment)
        self._session.flush()
        SessionService(self._session, self._settings).revoke_all_for_user(
            target.id,
            actor=actor.login,
            request_id=request_id,
            reason="break_glass_granted",
        )
        self._audit.record(
            actor=actor.login,
            action="identity.break_glass_granted",
            entity_type="app_user",
            entity_id=str(target.id),
            after={
                "assignment_id": str(assignment.id),
                "role": role.code,
                "expires_at": expires_at,
                "duration_minutes": duration_minutes,
            },
            reason=cleaned,
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()
        return self._to_record(assignment, target, role, moment)

    def list(
        self,
        *,
        include_expired: bool = True,
        user_id: uuid.UUID | None = None,
    ) -> list[BreakGlassRecord]:
        moment = now_utc()
        stmt = (
            select(UserRole, Role, AppUser)
            .join(Role, Role.id == UserRole.role_id)
            .join(AppUser, AppUser.id == UserRole.user_id)
            .where(Role.is_break_glass.is_(True))
            .order_by(UserRole.assigned_at.desc())
        )
        if user_id is not None:
            stmt = stmt.where(UserRole.user_id == user_id)
        rows = self._session.execute(stmt).all()
        records: list[BreakGlassRecord] = []
        for assignment, role, user in rows:
            active = (
                assignment.revoked_at is None
                and assignment.expires_at is not None
                and assignment.expires_at > moment
            )
            if not include_expired and not active:
                continue
            records.append(self._to_record(assignment, user, role, moment))
        return records

    def revoke(
        self,
        *,
        actor: ActorContext,
        assignment_id: uuid.UUID,
        request_id: str | None = None,
    ) -> None:
        self._ensure_authority(actor, "revoke_break_glass")
        row = self._session.execute(
            select(UserRole, Role)
            .join(Role, Role.id == UserRole.role_id)
            .where(UserRole.id == assignment_id)
        ).one_or_none()
        if row is None:
            raise NotFoundError("Break-glass assignment not found.")
        assignment, role = row
        if not role.is_break_glass:
            raise UnprocessableError(
                "Only break-glass role assignments can be revoked through this endpoint.",
                details={"role_code": role.code},
            )
        if assignment.revoked_at is not None:
            raise ConflictError("Break-glass access is already revoked.")
        moment = now_utc()
        assignment.revoked_at = moment
        SessionService(self._session, self._settings).revoke_all_for_user(
            assignment.user_id,
            actor=actor.login,
            request_id=request_id,
            reason="break_glass_revoked",
        )
        self._audit.record(
            actor=actor.login,
            action="identity.break_glass_revoked",
            entity_type="user_role",
            entity_id=str(assignment.id),
            before={
                "role": role.code,
                "user_id": str(assignment.user_id),
                "expires_at": assignment.expires_at,
                "revoked_at": None,
            },
            after={"role": role.code, "revoked_at": moment},
            reason="Break-glass access revoked.",
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()

    @staticmethod
    def _to_record(
        assignment: UserRole, user: AppUser, role: Role, moment: datetime
    ) -> BreakGlassRecord:
        active = (
            assignment.revoked_at is None
            and assignment.expires_at is not None
            and assignment.expires_at > moment
        )
        return BreakGlassRecord(
            assignment_id=assignment.id,
            user_id=user.id,
            login=user.login,
            role_code=role.code,
            assigned_by=assignment.assigned_by,
            assigned_at=assignment.assigned_at,
            expires_at=assignment.expires_at or assignment.assigned_at,
            reason=assignment.reason,
            revoked_at=assignment.revoked_at,
            is_active=active,
        )


class RoleService:
    """Role bundles and the permission catalogue."""

    def __init__(self, session: Session, settings: Settings) -> None:
        self._session = session
        self._settings = settings
        self._audit = AuditService(session)

    def list_roles(self) -> list[Role]:
        return list(self._session.execute(select(Role).order_by(Role.code)).scalars().all())

    def get_role(self, role_id: uuid.UUID) -> Role:
        role = self._session.get(Role, role_id)
        if role is None:
            raise NotFoundError("Role not found.")
        return role

    def permissions_for_role(self, role_id: uuid.UUID) -> list[str]:
        return sorted(
            self._session.execute(
                select(RolePermission.permission_code).where(RolePermission.role_id == role_id)
            )
            .scalars()
            .all()
        )

    def list_permissions(self) -> list[Permission]:
        return list(
            self._session.execute(select(Permission).order_by(Permission.domain, Permission.code))
            .scalars()
            .all()
        )

    def create_role(
        self,
        *,
        actor: ActorContext,
        code: str,
        name: str,
        description: str,
        requires_mfa: bool,
        permission_codes: list[str],
        request_id: str | None = None,
    ) -> Role:
        code = code.strip().upper()
        ensure_not_break_glass(actor, "create_role")
        if not code:
            raise UnprocessableError("A role code is required.")
        ensure_administrator_only_scopes(
            {item.strip() for item in permission_codes if item.strip()},
            administrator_holder=(code == ADMINISTRATOR_CODE),
            holder="role",
        )
        existing = self._session.execute(select(Role).where(Role.code == code)).scalar_one_or_none()
        if existing is not None:
            raise ConflictError("That role code already exists.")
        role = Role(
            code=code,
            name=name.strip() or code,
            description=description,
            requires_mfa=requires_mfa,
        )
        self._session.add(role)
        self._session.flush()
        self._set_permissions(role, permission_codes)
        self._audit.record(
            actor=actor.login,
            action="identity.role_created",
            entity_type="role",
            entity_id=str(role.id),
            after={"code": code, "permissions": sorted(set(permission_codes))},
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()
        return role

    def update_role(
        self,
        *,
        actor: ActorContext,
        role_id: uuid.UUID,
        name: str | None = None,
        description: str | None = None,
        requires_mfa: bool | None = None,
        request_id: str | None = None,
    ) -> Role:
        role = self.get_role(role_id)
        ensure_not_break_glass(actor, "update_role")
        if role.is_system and requires_mfa is not None and requires_mfa != role.requires_mfa:
            raise UnprocessableError("requires_mfa cannot be changed on a system role.")
        before = {
            "name": role.name,
            "description": role.description,
            "requires_mfa": role.requires_mfa,
        }
        if name is not None:
            role.name = name.strip() or role.code
        if description is not None:
            role.description = description
        if requires_mfa is not None:
            role.requires_mfa = requires_mfa
        if role.requires_mfa != before["requires_mfa"]:
            user_ids = self._session.execute(
                select(UserRole.user_id).where(
                    UserRole.role_id == role.id,
                    UserRole.revoked_at.is_(None),
                )
            ).scalars()
            sessions = SessionService(self._session, self._settings)
            for user_id in sorted(set(user_ids.all())):
                sessions.revoke_all_for_user(
                    user_id,
                    actor=actor.login,
                    request_id=request_id,
                    reason="role_mfa_changed",
                )
        self._audit.record(
            actor=actor.login,
            action="identity.role_updated",
            entity_type="role",
            entity_id=str(role.id),
            before=before,
            after={
                "name": role.name,
                "description": role.description,
                "requires_mfa": role.requires_mfa,
            },
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()
        return role

    def set_permissions(
        self,
        *,
        actor: ActorContext,
        role_id: uuid.UUID,
        permission_codes: list[str],
        sod_override_reason: str | None = None,
        request_id: str | None = None,
    ) -> Role:
        role = self.get_role(role_id)
        ensure_not_break_glass(actor, "set_role_permissions")
        codes = {code.strip() for code in permission_codes if code.strip()}
        self._ensure_break_glass_bundle_allowed(role, codes)
        before = self.permissions_for_role(role.id)
        bundle_conflicts = self._sod_conflicts(codes)
        holder_conflicts = self._holder_conflicts(role, codes)
        conflicts = sorted(
            set(bundle_conflicts)
            | {document_type for found in holder_conflicts.values() for document_type in found}
        )
        sod_reason = (sod_override_reason or "").strip()
        needs_reason = bool(holder_conflicts) or (role.is_system and bool(bundle_conflicts))
        if needs_reason and len(sod_reason) < 3:
            raise UnprocessableError(
                "A segregation-of-duties override reason is required when the role edit "
                "would give a holder both create and approve duties.",
                details={
                    "required_field": "sod_override_reason",
                    "document_types": conflicts or bundle_conflicts,
                    "holders": len(holder_conflicts),
                },
            )
        self._set_permissions(role, permission_codes)
        if set(before) != codes:
            self._revoke_holder_sessions(
                role.id,
                actor=actor.login,
                request_id=request_id,
                reason="role_permissions_changed",
            )
        self._audit.record(
            actor=actor.login,
            action="identity.role_permissions_changed",
            entity_type="role",
            entity_id=str(role.id),
            before={"permissions": before},
            after={
                "permissions": sorted(codes),
                "sod_conflicts": conflicts,
                "sod_override_reason": sod_reason or None,
            },
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()
        return role

    @staticmethod
    def _sod_conflicts(permissions: set[str] | frozenset[str]) -> list[str]:
        return [
            policy.document_type
            for policy in APPROVAL_DOCUMENT_POLICIES.values()
            if {policy.create_permission, policy.approve_permission}.issubset(permissions)
        ]

    def _explicit_permission_codes(self, user_id: uuid.UUID) -> set[str]:
        return set(
            self._session.execute(
                select(UserPermission.permission_code).where(UserPermission.user_id == user_id)
            )
            .scalars()
            .all()
        )

    def _holder_conflicts(self, role: Role, codes: set[str]) -> dict[str, list[str]]:
        """SOD conflicts the edited bundle would give each active holder."""

        moment = now_utc()
        user_ids = sorted(
            set(
                self._session.execute(
                    select(UserRole.user_id).where(
                        UserRole.role_id == role.id,
                        UserRole.revoked_at.is_(None),
                        or_(UserRole.expires_at.is_(None), UserRole.expires_at > moment),
                    )
                )
                .scalars()
                .all()
            )
        )
        conflicts: dict[str, list[str]] = {}
        for user_id in user_ids:
            other_role_ids = list(
                self._session.execute(
                    select(UserRole.role_id).where(
                        UserRole.user_id == user_id,
                        UserRole.role_id != role.id,
                        UserRole.revoked_at.is_(None),
                        or_(UserRole.expires_at.is_(None), UserRole.expires_at > moment),
                    )
                )
                .scalars()
                .all()
            )
            permissions = (
                codes
                | self._permissions_for_role_ids(other_role_ids)
                | self._explicit_permission_codes(user_id)
            )
            found = self._sod_conflicts(permissions)
            if found:
                conflicts[str(user_id)] = found
        return conflicts

    def _permissions_for_role_ids(self, role_ids: list[uuid.UUID]) -> set[str]:
        if not role_ids:
            return set()
        return set(
            self._session.execute(
                select(RolePermission.permission_code).where(RolePermission.role_id.in_(role_ids))
            )
            .scalars()
            .all()
        )

    def _ensure_break_glass_bundle_allowed(self, role: Role, codes: set[str]) -> None:
        if not role.is_break_glass:
            return
        withheld = sorted(codes & BREAK_GLASS_WITHHELD_PERMISSIONS)
        if withheld:
            raise UnprocessableError(
                "The break-glass bundle cannot include permanent or approval duties.",
                details={
                    "policy": "break_glass_bundle_withheld",
                    "withheld_permissions": withheld,
                },
            )

    def _set_permissions(self, role: Role, permission_codes: list[str]) -> None:
        codes = {code.strip() for code in permission_codes if code.strip()}
        self._ensure_break_glass_bundle_allowed(role, codes)
        if codes:
            found = set(
                self._session.execute(select(Permission.code).where(Permission.code.in_(codes)))
                .scalars()
                .all()
            )
            missing = codes - found
            if missing:
                raise UnprocessableError(f"Unknown permissions: {', '.join(sorted(missing))}.")
        ensure_administrator_only_scopes(
            codes, administrator_holder=(role.code == ADMINISTRATOR_CODE), holder="role"
        )
        for link in self._session.execute(
            select(RolePermission).where(RolePermission.role_id == role.id)
        ).scalars():
            self._session.delete(link)
        for code in sorted(codes):
            self._session.add(RolePermission(role_id=role.id, permission_code=code))
        self._session.flush()

    def _revoke_holder_sessions(
        self,
        role_id: uuid.UUID,
        *,
        actor: str,
        request_id: str | None,
        reason: str,
    ) -> None:
        user_ids = self._session.execute(
            select(UserRole.user_id).where(
                UserRole.role_id == role_id,
                UserRole.revoked_at.is_(None),
            )
        ).scalars()
        sessions = SessionService(self._session, self._settings)
        for user_id in sorted(set(user_ids.all())):
            sessions.revoke_all_for_user(
                user_id,
                actor=actor,
                request_id=request_id,
                reason=reason,
            )


__all__ = [
    "ActorContext",
    "BreakGlassRecord",
    "BreakGlassService",
    "EffectiveAccess",
    "MfaService",
    "RoleService",
    "SessionService",
    "UserService",
    "ensure_location_access",
    "now_utc",
]
