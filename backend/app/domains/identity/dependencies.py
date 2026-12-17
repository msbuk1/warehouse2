"""FastAPI dependencies for authentication, permissions and re-authentication.

Deny by default: every non-public route depends on :func:`require_permission`.
The dependency reads the server-side session cookie, resolves the actor, checks
the scope and records the declared scope on the request for auditing.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.db import get_db
from app.core.errors import AuthenticationRequiredError, ReauthenticationRequiredError
from app.domains.identity.context import ActorContext, PermissionScope
from app.domains.identity.policy import ensure_not_break_glass
from app.domains.identity.service import SessionService


def session_token(request: Request) -> str | None:
    """Read the opaque session token from the HttpOnly cookie."""

    settings: Settings = request.app.state.settings
    return request.cookies.get(settings.session_cookie_name)


def require_authenticated(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
) -> ActorContext:
    """Resolve the active session or answer 401 (X-13)."""

    token = session_token(request)
    if not token:
        raise AuthenticationRequiredError()
    settings: Settings = request.app.state.settings
    sessions = SessionService(session, settings)
    row, user = sessions.resolve(token)
    sessions.ensure_mfa(row, user)
    actor = sessions.actor_for(row, user)
    request.state.actor = actor
    return actor


def current_actor(
    actor: Annotated[ActorContext, Depends(require_authenticated)],
) -> str:
    """Return the acting principal's login for audit and document fields."""

    return actor.login


def require_permission(scope: str) -> Callable[..., PermissionScope]:
    """Return a dependency that enforces ``scope`` on the current actor."""

    def dependency(
        request: Request,
        actor: Annotated[ActorContext, Depends(require_authenticated)],
    ) -> PermissionScope:
        request.state.required_permission = scope
        if not actor.has_permission(scope):
            from app.core.errors import PermissionDeniedError

            raise PermissionDeniedError(
                "You do not have permission to perform this action.",
                details={"required_scope": scope},
            )
        return PermissionScope(scope=scope)

    dependency.permission_scope = scope  # type: ignore[attr-defined]
    return dependency


def require_any_permission(*scopes: str) -> Callable[..., PermissionScope]:
    """Return a dependency that accepts any one of ``scopes``."""

    joined = ",".join(scopes)

    def dependency(
        request: Request,
        actor: Annotated[ActorContext, Depends(require_authenticated)],
    ) -> PermissionScope:
        request.state.required_permission = joined
        if not actor.has_any_permission(scopes):
            from app.core.errors import PermissionDeniedError

            raise PermissionDeniedError(
                "You do not have permission to perform this action.",
                details={"required_scopes": list(scopes)},
            )
        return PermissionScope(scope=joined)

    dependency.permission_scope = joined  # type: ignore[attr-defined]
    return dependency


def _ensure_reauthenticated(request: Request, actor: ActorContext) -> None:
    settings: Settings = request.app.state.settings
    if actor.reauthenticated_at is None:
        raise ReauthenticationRequiredError()
    moment = datetime.now(UTC)
    expires = actor.reauthenticated_at + timedelta(minutes=settings.reauthentication_minutes)
    if moment > expires:
        raise ReauthenticationRequiredError()


def require_reauthentication(
    request: Request,
    actor: Annotated[ActorContext, Depends(require_authenticated)],
) -> ActorContext:
    """Require a recent password (+ TOTP) confirmation for a privileged action."""

    _ensure_reauthenticated(request, actor)
    return actor


def require_identity_administration(
    request: Request,
    actor: Annotated[ActorContext, Depends(require_authenticated)],
) -> ActorContext:
    """Re-authenticated actor that is not acting under break-glass (X-18).

    Break-glass is time-bound emergency access. It may operate the business but
    it may never change users, roles or grants, because that would turn the
    temporary grant into permanent access.
    """

    ensure_not_break_glass(actor, request.url.path)
    _ensure_reauthenticated(request, actor)
    return actor


def require_role_administration(
    request: Request,
    actor: Annotated[ActorContext, Depends(require_authenticated)],
) -> ActorContext:
    """Authenticated actor that is not acting under break-glass (X-17/X-18).

    Role saves require ``identity:roles:manage`` but not a fresh
    password/TOTP challenge; break-glass remains barred from changing roles
    because that would turn temporary emergency access into permanent access.
    """

    ensure_not_break_glass(actor, request.url.path)
    return actor


__all__ = [
    "ActorContext",
    "PermissionScope",
    "current_actor",
    "require_any_permission",
    "require_authenticated",
    "require_identity_administration",
    "require_permission",
    "require_reauthentication",
    "require_role_administration",
    "session_token",
]
