"""Sign-in, MFA, session, re-authentication and preference endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.db import get_db
from app.core.errors import (
    AuthenticationRequiredError,
    MfaRequiredError,
    ReauthenticationRequiredError,
    SessionExpiredError,
)
from app.domains.identity.context import ActorContext, PermissionScope
from app.domains.identity.dependencies import (
    require_authenticated,
    require_permission,
    require_reauthentication,
    session_token,
)
from app.domains.identity.models import AppUser, UserSession
from app.domains.identity.presenters import auth_user, reauthenticated_until
from app.domains.identity.schemas import (
    AnonymousSessionOut,
    AuthenticatedSessionOut,
    ChangePasswordRequest,
    DisplayPreferenceRequest,
    ExpiredSessionOut,
    MfaCodeRequest,
    MfaEnrolmentOut,
    MfaRequiredSessionOut,
    MfaVerifyRequest,
    ReauthenticatedOut,
    ReauthenticateRequest,
    SessionOut,
    SignInRequest,
)
from app.domains.identity.service import MfaService, SessionService, UserService
from app.domains.platform.audit import AuditService

router = APIRouter(prefix="/auth", tags=["auth"])


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _request_id(request: Request) -> str | None:
    value = getattr(request.state, "request_id", None)
    return value if isinstance(value, str) else None


def _set_session_cookie(response: Response, settings: Settings, token: str) -> None:
    response.set_cookie(
        key=settings.session_cookie_name,
        value=token,
        httponly=True,
        samesite="lax",
        secure=settings.session_cookie_secure,
        max_age=settings.session_absolute_minutes * 60,
        path="/",
    )


def _clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(key=settings.session_cookie_name, path="/")


def _authenticated_session(
    session: Session, settings: Settings, row: UserSession, user: AppUser
) -> AuthenticatedSessionOut:
    actor = SessionService(session, settings).actor_for(row, user)
    return AuthenticatedSessionOut(
        user=auth_user(
            user,
            actor,
            reauthenticated_until=reauthenticated_until(actor, settings),
        )
    )


def _mfa_required_out(
    session: Session, settings: Settings, row: UserSession, user: AppUser
) -> MfaRequiredSessionOut:
    mfa = MfaService(session, settings)
    enrolment_required, otpauth_uri = mfa.challenge_uri(user)
    session.commit()
    return MfaRequiredSessionOut(
        challenge_id=row.id,
        login=user.login,
        enrollment_required=enrolment_required,
        otpauth_uri=otpauth_uri,
    )


@router.post(
    "/sign-in",
    response_model=SessionOut,
    summary="Sign in",
    responses={401: {"description": "Invalid credentials."}},
)
def sign_in(
    payload: SignInRequest,
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
) -> SessionOut:
    """Verify credentials and either start a session or an MFA challenge."""

    settings = _settings(request)
    audit = AuditService(session)
    users = UserService(session, settings)
    try:
        user = users.authenticate(
            payload.login,
            payload.password,
            request_id=_request_id(request),
        )
    except AuthenticationRequiredError:
        audit.record(
            actor=payload.login.strip()[:100] or "unknown",
            action="identity.sign_in_failed",
            entity_type="app_user",
            entity_id=payload.login.strip()[:64] or "unknown",
            reason="Invalid credentials.",
            request_id=_request_id(request),
        )
        session.commit()
        raise
    requires_mfa = users.requires_mfa(user)
    sessions = SessionService(session, settings)
    row, token = sessions.create(
        user=user,
        state="PENDING_MFA" if requires_mfa else "ACTIVE",
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("User-Agent"),
    )
    _set_session_cookie(response, settings, token)
    if not requires_mfa:
        audit.record(
            actor=user.login,
            action="identity.signed_in",
            entity_type="app_user",
            entity_id=str(user.id),
            request_id=_request_id(request),
        )
        session.commit()
        return _authenticated_session(session, settings, row, user)

    audit.record(
        actor=user.login,
        action="identity.mfa_challenge_issued",
        entity_type="app_user",
        entity_id=str(user.id),
        request_id=_request_id(request),
    )
    return _mfa_required_out(session, settings, row, user)


@router.get(
    "/session",
    response_model=SessionOut,
    summary="Read the current session",
)
def read_session(
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
) -> SessionOut:
    """Return the cookie session state without raising for anonymous callers."""

    settings = _settings(request)
    token = session_token(request)
    if not token:
        return AnonymousSessionOut()
    sessions = SessionService(session, settings)
    row = sessions.find_by_token(token)
    if row is None:
        _clear_session_cookie(response, settings)
        return AnonymousSessionOut()
    try:
        if row.state == "PENDING_MFA":
            pending, user = sessions.resolve_pending(token)
            return _mfa_required_out(session, settings, pending, user)
        resolved, user = sessions.resolve(token)
        sessions.ensure_mfa(resolved, user)
    except MfaRequiredError:
        return _mfa_required_out(session, settings, row, user)
    except SessionExpiredError:
        _clear_session_cookie(response, settings)
        return ExpiredSessionOut()
    except AuthenticationRequiredError:
        _clear_session_cookie(response, settings)
        return AnonymousSessionOut()
    return _authenticated_session(session, settings, resolved, user)


@router.post(
    "/mfa/verify",
    response_model=AuthenticatedSessionOut,
    summary="Verify an MFA challenge",
    responses={401: {"description": "Challenge or code rejected."}},
)
def verify_mfa(
    payload: MfaVerifyRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
) -> AuthenticatedSessionOut:
    """Verify the six-digit TOTP code and activate the pending session."""

    settings = _settings(request)
    token = session_token(request)
    if not token:
        raise AuthenticationRequiredError("MFA challenge not found.")
    sessions = SessionService(session, settings)
    row, user = sessions.resolve_pending(token)
    if row.id != payload.challenge_id:
        raise AuthenticationRequiredError("MFA challenge not found.")
    mfa = MfaService(session, settings)
    credential = mfa.credential_for(user.id)
    was_confirmed = credential is not None and credential.confirmed_at is not None
    if not mfa.verify(user, payload.code, request_id=_request_id(request)):
        AuditService(session).record(
            actor=user.login,
            action="identity.mfa_failed",
            entity_type="app_user",
            entity_id=str(user.id),
            request_id=_request_id(request),
        )
        session.commit()
        raise AuthenticationRequiredError("The MFA code was rejected.")
    sessions.activate_after_mfa(row)
    if not was_confirmed:
        sessions.revoke_other_sessions(
            user.id,
            keep_session_id=row.id,
            actor=user.login,
            request_id=_request_id(request),
            reason="mfa_enrolment_confirmed",
        )
    AuditService(session).record(
        actor=user.login,
        action="identity.mfa_verified",
        entity_type="app_user",
        entity_id=str(user.id),
        request_id=_request_id(request),
    )
    session.commit()
    return _authenticated_session(session, settings, row, user)


@router.post("/sign-out", status_code=204, summary="Sign out")
def sign_out(
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
) -> Response:
    """Revoke the server-side session and clear the HttpOnly cookie."""

    settings = _settings(request)
    token = session_token(request)
    if token:
        sessions = SessionService(session, settings)
        row = sessions.find_by_token(token)
        if row is not None and row.revoked_at is None:
            sessions.revoke(
                row,
                actor=row.user.login if row.user is not None else "session",
                action="identity.signed_out",
                request_id=_request_id(request),
            )
    _clear_session_cookie(response, settings)
    response.status_code = 204
    return response


@router.post(
    "/mfa/enrol",
    response_model=MfaEnrolmentOut,
    summary="Start or restart own MFA enrolment",
)
def enrol_mfa(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_reauthentication)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:self"))],
) -> MfaEnrolmentOut:
    """Replace the current user's TOTP factor after fresh re-authentication."""

    settings = _settings(request)
    if actor.session_id is None:  # pragma: no cover - authenticated actors have a session
        raise AuthenticationRequiredError()
    user = UserService(session, settings).get_user(actor.user_id)
    mfa = MfaService(session, settings)
    credential = mfa.credential_for(user.id)
    if credential is not None and credential.confirmed_at is not None:
        row = session.get(UserSession, actor.session_id)
        if (
            row is None
            or row.reauthenticated_at is None
            or row.reauthenticated_at < credential.confirmed_at
        ):
            raise ReauthenticationRequiredError(
                "Re-authenticate with the current TOTP before replacing it."
            )
    enrolment = mfa.start_enrolment(user, rotate=True)
    SessionService(session, settings).revoke_other_sessions(
        user.id,
        keep_session_id=actor.session_id,
        actor=actor.login,
        request_id=_request_id(request),
        reason="mfa_enrolment_started",
    )
    AuditService(session).record(
        actor=actor.login,
        action="identity.mfa_enrolment_started",
        entity_type="app_user",
        entity_id=str(user.id),
        after={"rotated": True},
        request_id=_request_id(request),
        privileged=True,
    )
    session.commit()
    return MfaEnrolmentOut(secret=enrolment.secret, otpauth_uri=enrolment.otpauth_uri)


@router.post(
    "/mfa/enrol/verify",
    response_model=AuthenticatedSessionOut,
    summary="Confirm own MFA enrolment",
)
def verify_enrolment(
    payload: MfaCodeRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_reauthentication)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:self"))],
) -> AuthenticatedSessionOut:
    """Verify a code against the pending or unconfirmed own credential."""

    settings = _settings(request)
    if actor.session_id is None:  # pragma: no cover - authenticated actors have a session
        raise AuthenticationRequiredError()
    user = UserService(session, settings).get_user(actor.user_id)
    mfa = MfaService(session, settings)
    credential = mfa.credential_for(user.id)
    was_confirmed = credential is not None and credential.confirmed_at is not None
    if not mfa.verify_pending(user, payload.code, request_id=_request_id(request)):
        AuditService(session).record(
            actor=user.login,
            action="identity.mfa_failed",
            entity_type="app_user",
            entity_id=str(user.id),
            request_id=_request_id(request),
        )
        session.commit()
        raise AuthenticationRequiredError("The MFA code was rejected.")
    sessions = SessionService(session, settings)
    if not was_confirmed:
        sessions.revoke_other_sessions(
            user.id,
            keep_session_id=actor.session_id,
            actor=actor.login,
            request_id=_request_id(request),
            reason="mfa_enrolment_confirmed",
        )
    AuditService(session).record(
        actor=user.login,
        action="identity.mfa_enrolment_confirmed",
        entity_type="app_user",
        entity_id=str(user.id),
        request_id=_request_id(request),
        privileged=True,
    )
    session.commit()
    row = session.get(UserSession, actor.session_id)
    if row is None:  # pragma: no cover - the actor always comes from a session
        raise AuthenticationRequiredError()
    return _authenticated_session(session, settings, row, user)


@router.post(
    "/reauthenticate",
    response_model=ReauthenticatedOut,
    summary="Confirm password and TOTP for a privileged action",
)
def reauthenticate(
    payload: ReauthenticateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:self"))],
) -> ReauthenticatedOut:
    """Refresh the session's re-authentication window."""

    settings = _settings(request)
    user = UserService(session, settings).get_user(actor.user_id)
    users = UserService(session, settings)
    try:
        users.check_password(user, payload.password, request_id=_request_id(request))
    except AuthenticationRequiredError:
        AuditService(session).record(
            actor=user.login,
            action="identity.reauthentication_failed",
            entity_type="app_user",
            entity_id=str(user.id),
            request_id=_request_id(request),
            privileged=True,
        )
        session.commit()
        raise
    mfa = MfaService(session, settings)
    credential = mfa.credential_for(user.id)
    if (
        credential is not None
        and credential.confirmed_at is not None
        and (
            payload.code is None
            or not mfa.verify(user, payload.code, request_id=_request_id(request))
        )
    ):
        AuditService(session).record(
            actor=user.login,
            action="identity.mfa_failed",
            entity_type="app_user",
            entity_id=str(user.id),
            request_id=_request_id(request),
        )
        session.commit()
        raise AuthenticationRequiredError("The MFA code was rejected.")
    row = session.get(UserSession, actor.session_id)
    if row is None:  # pragma: no cover - defensive
        raise AuthenticationRequiredError()
    until = SessionService(session, settings).mark_reauthenticated(row)
    AuditService(session).record(
        actor=user.login,
        action="identity.reauthenticated",
        entity_type="user_session",
        entity_id=str(row.id),
        request_id=_request_id(request),
        privileged=True,
    )
    session.commit()
    return ReauthenticatedOut(reauthenticated_until=until)


@router.patch(
    "/preferences",
    response_model=AuthenticatedSessionOut,
    summary="Persist the current user's display preferences",
)
def update_preferences(
    payload: DisplayPreferenceRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:self"))],
) -> AuthenticatedSessionOut:
    """Write the display preferences sent to the user record."""

    settings = _settings(request)
    user = UserService(session, settings).get_user(actor.user_id)
    UserService(session, settings).set_display_preferences(
        actor=actor,
        user=user,
        theme=payload.theme,
        theme_mode=payload.theme_mode,
        density=payload.density,
        inspector_enabled=payload.inspector_enabled,
        language=payload.language,
        assistant_context=payload.assistant_context,
        request_id=_request_id(request),
    )
    row = session.get(UserSession, actor.session_id)
    if row is None:  # pragma: no cover - defensive
        raise AuthenticationRequiredError()
    return _authenticated_session(session, settings, row, user)


@router.post(
    "/password",
    status_code=204,
    summary="Change own password",
)
def change_password(
    payload: ChangePasswordRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_reauthentication)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:self"))],
) -> Response:
    """Change the current user's password after fresh re-authentication."""

    settings = _settings(request)
    user = UserService(session, settings).get_user(actor.user_id)
    UserService(session, settings).change_password(
        actor=actor,
        user=user,
        current_password=payload.current_password,
        new_password=payload.new_password,
        keep_session_id=actor.session_id,
        request_id=_request_id(request),
    )
    return Response(status_code=204)
