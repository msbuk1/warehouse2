"""Administrative identity, approval and break-glass endpoints."""

from __future__ import annotations

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import (
    IdempotencyContext,
    Page,
    PageMeta,
    PaginationParams,
    PermissionScope,
    pagination,
    require_authenticated,
    require_idempotency,
    require_identity_administration,
    require_permission,
    require_reauthentication,
)
from app.core.config import Settings
from app.core.db import get_db
from app.domains.identity.approvals import ApprovalPolicyService, ApprovalService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import ApprovalThreshold
from app.domains.identity.presenters import role_out, user_out
from app.domains.identity.schemas import (
    ApprovalDecisionRequest,
    ApprovalOut,
    ApprovalRequestInput,
    ApprovalThresholdOut,
    ApprovalThresholdUpdateRequest,
    BreakGlassOut,
    BreakGlassRequest,
    PermissionOut,
    RoleCreateRequest,
    RoleOut,
    RolePermissionsRequest,
    RoleUpdateRequest,
    UserCreateRequest,
    UserOut,
    UserPermissionsRequest,
    UserRolesRequest,
    UserUpdateRequest,
)
from app.domains.identity.service import (
    BreakGlassRecord,
    BreakGlassService,
    MfaService,
    RoleService,
    SessionService,
    UserService,
)
from app.domains.platform.audit import AuditService

router = APIRouter(prefix="/admin", tags=["identity-admin"])


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _request_id(request: Request) -> str | None:
    value = getattr(request.state, "request_id", None)
    return value if isinstance(value, str) else None


def _threshold_out(threshold: ApprovalThreshold) -> ApprovalThresholdOut:
    return ApprovalThresholdOut(
        document_type=threshold.document_type,
        threshold=threshold.threshold,
        currency=threshold.currency,
        requires_approval=threshold.requires_approval,
        updated_by=threshold.updated_by,
    )


def _break_glass_out(record: BreakGlassRecord) -> BreakGlassOut:
    return BreakGlassOut(
        assignment_id=record.assignment_id,
        user_id=record.user_id,
        login=record.login,
        role_code=record.role_code,
        assigned_by=record.assigned_by,
        assigned_at=record.assigned_at,
        expires_at=record.expires_at,
        reason=record.reason,
        revoked_at=record.revoked_at,
        is_active=record.is_active,
    )


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


# --------------------------------------------------------------------------
# Users
# --------------------------------------------------------------------------


@router.get(
    "/users",
    response_model=Page[UserOut],
    summary="List application users",
)
def list_users(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:users:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[UserOut]:
    settings = _settings(request)
    users, total = UserService(session, settings).list_users(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
    )
    return _page(
        [user_out(session, settings, user) for user in users],
        paging,
        total,
    )


@router.post(
    "/users",
    response_model=UserOut,
    status_code=201,
    summary="Create an application user",
)
def create_user(
    payload: UserCreateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_identity_administration)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:users:manage"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> UserOut:
    settings = _settings(request)
    user = UserService(session, settings).create_user(
        actor=actor,
        login=payload.login,
        display_name=payload.display_name,
        password=payload.password,
        role_codes=payload.role_codes,
        permission_codes=payload.permission_codes,
        grant_reason=payload.grant_reason,
        sod_override_reason=payload.sod_override_reason,
        location_scope=payload.location_scope,
        mfa_required=payload.mfa_required,
        request_id=_request_id(request),
    )
    result = user_out(session, settings, user)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get(
    "/users/{user_id}",
    response_model=UserOut,
    summary="Get one application user",
    responses={404: {"description": "User not found."}},
)
def get_user(
    user_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:users:view"))],
) -> UserOut:
    settings = _settings(request)
    user = UserService(session, settings).get_user(user_id)
    return user_out(session, settings, user)


@router.patch(
    "/users/{user_id}",
    response_model=UserOut,
    summary="Update an application user",
)
def update_user(
    user_id: uuid.UUID,
    payload: UserUpdateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_identity_administration)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:users:manage"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> UserOut:
    settings = _settings(request)
    user = UserService(session, settings).update_user(
        actor=actor,
        user_id=user_id,
        display_name=payload.display_name,
        is_active=payload.is_active,
        location_scope=payload.location_scope,
        clear_location_scope=payload.clear_location_scope,
        mfa_required=payload.mfa_required,
        request_id=_request_id(request),
    )
    result = user_out(session, settings, user)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.put(
    "/users/{user_id}/roles",
    response_model=UserOut,
    summary="Replace a user's roles",
)
def set_user_roles(
    user_id: uuid.UUID,
    payload: UserRolesRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_identity_administration)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:users:manage"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> UserOut:
    settings = _settings(request)
    user = UserService(session, settings).set_roles(
        actor=actor,
        user_id=user_id,
        role_codes=payload.role_codes,
        reason=payload.reason,
        request_id=_request_id(request),
    )
    result = user_out(session, settings, user)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.put(
    "/users/{user_id}/permissions",
    response_model=UserOut,
    summary="Replace a user's explicit permission grants",
)
def set_user_permissions(
    user_id: uuid.UUID,
    payload: UserPermissionsRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_identity_administration)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:grants:manage"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> UserOut:
    settings = _settings(request)
    user = UserService(session, settings).set_explicit_permissions(
        actor=actor,
        user_id=user_id,
        permission_codes=payload.permission_codes,
        reason=payload.reason,
        request_id=_request_id(request),
    )
    result = user_out(session, settings, user)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.post(
    "/users/{user_id}/mfa/reset",
    status_code=204,
    summary="Reset a user's MFA credential",
)
def reset_user_mfa(
    user_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_identity_administration)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:mfa:reset"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    settings = _settings(request)
    user = UserService(session, settings).get_user(user_id)
    MfaService(session, settings).reset(actor=actor, user=user, request_id=_request_id(request))
    idempotency.complete(status_code=204, body={})
    session.commit()
    return Response(status_code=204)


@router.post(
    "/users/{user_id}/sessions/revoke",
    status_code=204,
    summary="Revoke every active session for a user",
)
def revoke_user_sessions(
    user_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_identity_administration)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("identity:sessions:manage"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    settings = _settings(request)
    UserService(session, settings).get_user(user_id)
    SessionService(session, settings).revoke_all_for_user(
        user_id, actor=actor.login, request_id=_request_id(request)
    )
    idempotency.complete(status_code=204, body={})
    session.commit()
    return Response(status_code=204)


# --------------------------------------------------------------------------
# Roles and permissions
# --------------------------------------------------------------------------


@router.get(
    "/roles",
    response_model=list[RoleOut],
    summary="List roles",
)
def list_roles(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:roles:view"))],
) -> list[RoleOut]:
    settings = _settings(request)
    roles = RoleService(session, settings)
    return [role_out(role, roles.permissions_for_role(role.id)) for role in roles.list_roles()]


@router.post(
    "/roles",
    response_model=RoleOut,
    status_code=201,
    summary="Create a role",
)
def create_role(
    payload: RoleCreateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_identity_administration)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:roles:manage"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> RoleOut:
    settings = _settings(request)
    role = RoleService(session, settings).create_role(
        actor=actor,
        code=payload.code,
        name=payload.name,
        description=payload.description,
        requires_mfa=payload.requires_mfa,
        permission_codes=payload.permission_codes,
        request_id=_request_id(request),
    )
    result = role_out(role, RoleService(session, settings).permissions_for_role(role.id))
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get(
    "/roles/{role_id}",
    response_model=RoleOut,
    summary="Get one role",
)
def get_role(
    role_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:roles:view"))],
) -> RoleOut:
    settings = _settings(request)
    roles = RoleService(session, settings)
    role = roles.get_role(role_id)
    return role_out(role, roles.permissions_for_role(role.id))


@router.patch(
    "/roles/{role_id}",
    response_model=RoleOut,
    summary="Update a role",
)
def update_role(
    role_id: uuid.UUID,
    payload: RoleUpdateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_identity_administration)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:roles:manage"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> RoleOut:
    settings = _settings(request)
    roles = RoleService(session, settings)
    role = roles.update_role(
        actor=actor,
        role_id=role_id,
        name=payload.name,
        description=payload.description,
        requires_mfa=payload.requires_mfa,
        request_id=_request_id(request),
    )
    result = role_out(role, roles.permissions_for_role(role.id))
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.put(
    "/roles/{role_id}/permissions",
    response_model=RoleOut,
    summary="Replace a role's permission bundle",
)
def set_role_permissions(
    role_id: uuid.UUID,
    payload: RolePermissionsRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_identity_administration)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:roles:manage"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> RoleOut:
    settings = _settings(request)
    roles = RoleService(session, settings)
    role = roles.set_permissions(
        actor=actor,
        role_id=role_id,
        permission_codes=payload.permission_codes,
        request_id=_request_id(request),
    )
    result = role_out(role, roles.permissions_for_role(role.id))
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get(
    "/permissions",
    response_model=list[PermissionOut],
    summary="List the permission catalogue",
)
def list_permissions(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("identity:permissions:view"))
    ],
) -> list[PermissionOut]:
    settings = _settings(request)
    return [
        PermissionOut(
            code=permission.code,
            domain=permission.domain,
            name=permission.name,
            description=permission.description,
        )
        for permission in RoleService(session, settings).list_permissions()
    ]


# --------------------------------------------------------------------------
# Approval configuration and records
# --------------------------------------------------------------------------


@router.get(
    "/approval-thresholds",
    response_model=list[ApprovalThresholdOut],
    summary="List approval thresholds",
)
def list_thresholds(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("approvals:view"))],
) -> list[ApprovalThresholdOut]:
    thresholds = (
        session.execute(select(ApprovalThreshold).order_by(ApprovalThreshold.document_type))
        .scalars()
        .all()
    )
    return [_threshold_out(threshold) for threshold in thresholds]


@router.put(
    "/approval-thresholds/{document_type}",
    response_model=ApprovalThresholdOut,
    summary="Configure an approval threshold",
)
def set_threshold(
    document_type: str,
    payload: ApprovalThresholdUpdateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_reauthentication)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("approvals:thresholds:manage"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ApprovalThresholdOut:
    policy = ApprovalPolicyService(session)
    policy.policy_for(document_type)
    threshold = policy.threshold_for(document_type)
    before = (
        {
            "threshold": str(threshold.threshold),
            "currency": threshold.currency,
            "requires_approval": threshold.requires_approval,
            "updated_by": threshold.updated_by,
        }
        if threshold is not None
        else None
    )
    if threshold is None:
        threshold = ApprovalThreshold(
            document_type=document_type,
            threshold=payload.threshold,
            currency=payload.currency,
            requires_approval=payload.requires_approval,
            updated_by=actor.login,
        )
        session.add(threshold)
    else:
        threshold.threshold = payload.threshold
        threshold.currency = payload.currency
        threshold.requires_approval = payload.requires_approval
        threshold.updated_by = actor.login
    AuditService(session).record(
        actor=actor.login,
        action="approval.threshold_changed",
        entity_type="approval_threshold",
        entity_id=document_type,
        before=before,
        after={
            "threshold": str(payload.threshold),
            "currency": payload.currency,
            "requires_approval": payload.requires_approval,
            "updated_by": actor.login,
        },
        reason="Approval threshold configuration changed.",
        request_id=_request_id(request),
        privileged=True,
    )
    session.flush()
    result = _threshold_out(threshold)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get(
    "/approvals",
    response_model=Page[ApprovalOut],
    summary="List approval records",
)
def list_approvals(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("approvals:view"))],
    status: Annotated[Literal["PENDING", "APPROVED", "REJECTED"] | None, Query()] = None,
    inbox: Annotated[bool, Query()] = False,
) -> Page[ApprovalOut]:
    service = ApprovalService(session)
    actionable_by = actor if inbox else None
    rows, total = service.list(
        status=status,
        offset=paging.offset,
        limit=paging.limit,
        actionable_by=actionable_by,
    )
    return _page([ApprovalOut.model_validate(row) for row in rows], paging, total)


@router.post(
    "/approvals",
    response_model=ApprovalOut,
    status_code=201,
    summary="Request approval for an eligible document",
)
def request_approval(
    payload: ApprovalRequestInput,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("approvals:request"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ApprovalOut:
    approval = ApprovalService(session).request(
        actor=actor,
        document_type=payload.document_type,
        document_id=payload.document_id,
        document_created_by_user_id=payload.document_created_by_user_id,
        value=payload.value,
        reason=payload.reason,
        request_id=_request_id(request),
    )
    result = ApprovalOut.model_validate(approval)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.get(
    "/approvals/{approval_id}",
    response_model=ApprovalOut,
    summary="Get one approval record",
)
def get_approval(
    approval_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("approvals:view"))],
) -> ApprovalOut:
    return ApprovalOut.model_validate(ApprovalService(session).get(approval_id))


@router.post(
    "/approvals/{approval_id}/decide",
    response_model=ApprovalOut,
    summary="Approve or reject a pending record",
)
def decide_approval(
    approval_id: uuid.UUID,
    payload: ApprovalDecisionRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_reauthentication)],
    _permission: Annotated[PermissionScope, Depends(require_permission("approvals:decide"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ApprovalOut:
    service = ApprovalService(session)
    approval = service.get(approval_id)
    service.ensure_document_scope(actor, approval.document_type)
    approval = service.decide(
        actor=actor,
        approval_id=approval_id,
        decision=payload.decision,
        reason=payload.reason,
        request_id=_request_id(request),
    )
    result = ApprovalOut.model_validate(approval)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


# --------------------------------------------------------------------------
# Break-glass
# --------------------------------------------------------------------------


@router.get(
    "/break-glass",
    response_model=list[BreakGlassOut],
    summary="List break-glass grants",
)
def list_break_glass(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("identity:break_glass:view"))
    ],
    include_expired: Annotated[bool, Query()] = True,
    user_id: Annotated[uuid.UUID | None, Query()] = None,
) -> list[BreakGlassOut]:
    settings = _settings(request)
    records = BreakGlassService(session, settings).list(
        include_expired=include_expired, user_id=user_id
    )
    return [_break_glass_out(record) for record in records]


@router.post(
    "/break-glass",
    response_model=BreakGlassOut,
    status_code=201,
    summary="Grant explicit time-bound break-glass access",
)
def grant_break_glass(
    payload: BreakGlassRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_identity_administration)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("identity:break_glass:request"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BreakGlassOut:
    settings = _settings(request)
    target = UserService(session, settings).get_user(payload.user_id)
    record = BreakGlassService(session, settings).grant(
        actor=actor,
        target=target,
        reason=payload.reason,
        duration_minutes=payload.duration_minutes,
        request_id=_request_id(request),
    )
    result = _break_glass_out(record)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result


@router.delete(
    "/break-glass/{assignment_id}",
    status_code=204,
    summary="Revoke a break-glass grant",
)
def revoke_break_glass(
    assignment_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_identity_administration)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("identity:break_glass:request"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    settings = _settings(request)
    BreakGlassService(session, settings).revoke(
        actor=actor, assignment_id=assignment_id, request_id=_request_id(request)
    )
    idempotency.complete(status_code=204, body={})
    session.commit()
    return Response(status_code=204)
