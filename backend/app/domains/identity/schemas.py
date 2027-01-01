"""Pydantic request and response models for identity endpoints."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

Theme = Literal["standard", "colour-blind"]
ThemeMode = Literal["light", "dark"]
Density = Literal["comfy", "compact"]
ApprovalStatus = Literal["PENDING", "APPROVED", "REJECTED"]

# Mirrors the frontend email pattern (frontend/src/features/partners/schemas.ts).
EMAIL_PATTERN = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"


class PermissionOut(BaseModel):
    code: str
    domain: str
    name: str
    description: str


class RoleSummaryOut(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    requires_mfa: bool
    is_break_glass: bool


class RoleOut(RoleSummaryOut):
    description: str
    is_system: bool
    permissions: list[str]
    created_at: datetime
    updated_at: datetime


class ActiveBreakGlassOut(BaseModel):
    assignment_id: uuid.UUID
    role_code: str
    expires_at: datetime
    reason: str | None


class BreakGlassOut(BaseModel):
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


class AuthUserOut(BaseModel):
    id: uuid.UUID
    login: str
    display_name: str
    role: str
    roles: list[str]
    permissions: list[str]
    explicit_permissions: list[str]
    location_scope: list[str] | None
    theme: Theme | None
    theme_mode: ThemeMode | None
    density: Density | None
    inspector_enabled: bool
    language: str | None
    assistant_context: str
    break_glass: list[ActiveBreakGlassOut]
    reauthenticated_until: datetime | None


class AuthenticatedSessionOut(BaseModel):
    status: Literal["authenticated"] = "authenticated"
    user: AuthUserOut


class MfaRequiredSessionOut(BaseModel):
    status: Literal["mfa_required"] = "mfa_required"
    challenge_id: uuid.UUID
    login: str
    enrollment_required: bool
    otpauth_uri: str | None = None


class AnonymousSessionOut(BaseModel):
    status: Literal["anonymous"] = "anonymous"


class ExpiredSessionOut(BaseModel):
    status: Literal["expired"] = "expired"


SessionOut = Annotated[
    AuthenticatedSessionOut | MfaRequiredSessionOut | AnonymousSessionOut | ExpiredSessionOut,
    Field(discriminator="status"),
]


class SignInRequest(BaseModel):
    login: str = Field(min_length=1, max_length=50)
    password: str = Field(min_length=1, max_length=256)


class MfaVerifyRequest(BaseModel):
    challenge_id: uuid.UUID
    code: str = Field(pattern=r"^\d{6}$")


class MfaCodeRequest(BaseModel):
    code: str = Field(pattern=r"^\d{6}$")


class ReauthenticateRequest(BaseModel):
    password: str = Field(min_length=1, max_length=256)
    code: str | None = Field(default=None, pattern=r"^\d{6}$")


class ReauthenticatedOut(BaseModel):
    reauthenticated_until: datetime


class MfaEnrolmentOut(BaseModel):
    secret: str
    otpauth_uri: str


class DisplayPreferenceRequest(BaseModel):
    theme: Theme | None = None
    theme_mode: ThemeMode | None = None
    density: Density | None = None
    inspector_enabled: bool | None = None
    language: str | None = Field(default=None, max_length=12)
    assistant_context: str | None = Field(default=None, max_length=1000)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=1, max_length=256)


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    login: str
    email: str | None
    display_name: str
    is_active: bool
    mfa_required: bool
    mfa_enrolled: bool
    location_scope: list[str] | None
    theme: Theme | None
    theme_mode: ThemeMode | None
    density: Density | None
    language: str | None
    roles: list[RoleSummaryOut]
    permissions: list[str]
    explicit_permissions: list[str]
    break_glass: list[ActiveBreakGlassOut]
    last_login_at: datetime | None
    created_at: datetime
    updated_at: datetime


class UserCreateRequest(BaseModel):
    login: str = Field(min_length=1, max_length=50)
    email: str | None = Field(default=None, max_length=255, pattern=EMAIL_PATTERN)
    display_name: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=8, max_length=256)
    role_codes: list[str] = Field(default_factory=list)
    permission_codes: list[str] = Field(default_factory=list)
    grant_reason: str | None = Field(default=None, min_length=3, max_length=500)
    sod_override_reason: str | None = Field(default=None, min_length=3, max_length=500)
    location_scope: list[str] | None = None
    mfa_required: bool = False


class UserUpdateRequest(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=100)
    email: str | None = Field(default=None, max_length=255, pattern=EMAIL_PATTERN)
    clear_email: bool = False
    is_active: bool | None = None
    location_scope: list[str] | None = None
    clear_location_scope: bool = False
    mfa_required: bool | None = None


class UserRolesRequest(BaseModel):
    role_codes: list[str]
    reason: str | None = None
    sod_override_reason: str | None = Field(default=None, min_length=3, max_length=500)


class UserPermissionsRequest(BaseModel):
    permission_codes: list[str]
    reason: str = Field(min_length=3, max_length=500)
    sod_override_reason: str | None = Field(default=None, min_length=3, max_length=500)


class RoleCreateRequest(BaseModel):
    code: str = Field(min_length=1, max_length=50)
    name: str = Field(min_length=1, max_length=100)
    description: str = ""
    requires_mfa: bool = False
    permission_codes: list[str] = Field(default_factory=list)


class RoleUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = None
    requires_mfa: bool | None = None


class RolePermissionsRequest(BaseModel):
    permission_codes: list[str]
    sod_override_reason: str | None = Field(default=None, min_length=3, max_length=500)


class ApprovalThresholdOut(BaseModel):
    document_type: str
    threshold: Decimal
    currency: str
    requires_approval: bool
    updated_by: str | None


class ApprovalThresholdUpdateRequest(BaseModel):
    threshold: Decimal = Field(ge=0)
    currency: Literal["GBP"] = "GBP"
    requires_approval: bool = True


class ApprovalOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_id: str
    status: ApprovalStatus
    requested_by: str
    requested_at: datetime
    document_created_by_user_id: uuid.UUID | None
    decided_by: str | None
    decided_at: datetime | None
    threshold: Decimal
    value: Decimal
    reason: str | None
    decision_reason: str | None


class ApprovalDecisionRequest(BaseModel):
    decision: Literal["APPROVED", "REJECTED"]
    reason: str = Field(min_length=3, max_length=500)


class BreakGlassRequest(BaseModel):
    user_id: uuid.UUID
    reason: str = Field(min_length=10, max_length=500)
    duration_minutes: int = Field(ge=5, le=1440)


class AuditEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    occurred_at: datetime
    actor: str
    action: str
    entity_type: str
    entity_id: str
    source_document_type: str | None
    source_document_id: str | None
    before_values: dict[str, object] | None
    after_values: dict[str, object] | None
    reason: str | None
    request_id: str | None
    privileged: bool
