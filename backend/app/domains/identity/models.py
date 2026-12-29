"""Identity, permission, session and approval tables (X-13 … X-18, X-26).

Roles are bundles of atomic permissions. A user may hold several roles plus
explicit grants; effective permissions are the union. Approvals are an
aggregate of their own and never a document status.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.labels.models import LabelLanguage
from app.models.base import Base, TimestampMixin

THEMES = ("standard", "colour-blind")
THEME_MODES = ("light", "dark")
DENSITIES = ("comfy", "compact")
SESSION_STATES = ("PENDING_MFA", "ACTIVE", "REVOKED")
APPROVAL_STATUSES = ("PENDING", "APPROVED", "REJECTED")
APPROVAL_DOCUMENT_TYPES = (
    "PURCHASE_ORDER",
    "SALES_ORDER",
    "PLANNED_PURCHASE_ORDER",
    "STOCK_COUNT",
)

_THEME_SQL = ", ".join(f"'{value}'" for value in THEMES)
_THEME_MODE_SQL = ", ".join(f"'{value}'" for value in THEME_MODES)
_DENSITY_SQL = ", ".join(f"'{value}'" for value in DENSITIES)
_SESSION_STATE_SQL = ", ".join(f"'{value}'" for value in SESSION_STATES)
_APPROVAL_STATUS_SQL = ", ".join(f"'{value}'" for value in APPROVAL_STATUSES)
_APPROVAL_DOCUMENT_TYPE_SQL = ", ".join(f"'{value}'" for value in APPROVAL_DOCUMENT_TYPES)


class AppUser(Base, TimestampMixin):
    """An application login with an optional location scope."""

    __tablename__ = "app_user"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    login: Mapped[str] = mapped_column(String(50), nullable=False)
    email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    display_name: Mapped[str] = mapped_column(String(100), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    mfa_required: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    location_scope: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)
    theme: Mapped[str | None] = mapped_column(String(20), nullable=True)
    theme_mode: Mapped[str | None] = mapped_column(String(10), nullable=True)
    density: Mapped[str | None] = mapped_column(String(10), nullable=True)
    inspector_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    language: Mapped[str | None] = mapped_column(
        String(12), ForeignKey(LabelLanguage.code, ondelete="RESTRICT"), nullable=True
    )
    # Feature 48 (AST-09): the user's editable assistant preference text.
    # Blank by default, capped at 1,000 characters; it shapes tone and focus
    # only and never grants permissions or widens data scope.
    assistant_context: Mapped[str | None] = mapped_column(
        String(1000), nullable=True, server_default=text("''"), default=""
    )
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    failed_password_attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    failed_totp_attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    role_links: Mapped[list[UserRole]] = relationship(
        back_populates="user", cascade="all, delete-orphan", lazy="selectin"
    )
    permission_grants: Mapped[list[UserPermission]] = relationship(
        back_populates="user", cascade="all, delete-orphan", lazy="selectin"
    )
    sessions: Mapped[list[UserSession]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    mfa_credential: Mapped[MfaCredential | None] = relationship(
        back_populates="user", cascade="all, delete-orphan", uselist=False
    )

    __table_args__ = (
        CheckConstraint("length(btrim(login)) BETWEEN 1 AND 50", name="login_present"),
        CheckConstraint(
            "email IS NULL OR length(btrim(email)) BETWEEN 1 AND 255", name="email_present"
        ),
        CheckConstraint(
            "length(btrim(display_name)) BETWEEN 1 AND 100", name="display_name_present"
        ),
        CheckConstraint(
            f"theme IS NULL OR theme IN ({_THEME_SQL})",
            name="theme_allowed",
        ),
        CheckConstraint(
            f"theme_mode IS NULL OR theme_mode IN ({_THEME_MODE_SQL})",
            name="theme_mode_allowed",
        ),
        CheckConstraint(
            f"density IS NULL OR density IN ({_DENSITY_SQL})",
            name="density_allowed",
        ),
        Index("uq_app_user_login_lower", text("lower(login)"), unique=True),
        Index(
            "uq_app_user_email_lower",
            text("lower(email)"),
            unique=True,
            postgresql_where=text("email IS NOT NULL"),
        ),
    )


class Role(Base, TimestampMixin):
    """A named bundle of permissions, optionally requiring MFA."""

    __tablename__ = "role"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(50), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    requires_mfa: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    is_break_glass: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    is_system: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    permission_links: Mapped[list[RolePermission]] = relationship(
        back_populates="role", cascade="all, delete-orphan", lazy="selectin"
    )
    user_links: Mapped[list[UserRole]] = relationship(
        back_populates="role", cascade="all, delete-orphan"
    )

    __table_args__ = (
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 50", name="code_present"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
    )


class Permission(Base):
    """One atomic permission scope declared by the API."""

    __tablename__ = "permission"

    code: Mapped[str] = mapped_column(String(100), primary_key=True)
    domain: Mapped[str] = mapped_column(String(40), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")

    __table_args__ = (
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 100", name="code_present"),
        CheckConstraint("length(btrim(domain)) BETWEEN 1 AND 40", name="domain_present"),
        Index("ix_permission_domain", "domain"),
    )


class RolePermission(Base):
    """A permission included in a role bundle."""

    __tablename__ = "role_permission"

    role_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey("role.id", ondelete="CASCADE"), primary_key=True
    )
    permission_code: Mapped[str] = mapped_column(
        String(100),
        ForeignKey("permission.code", ondelete="CASCADE"),
        primary_key=True,
    )

    role: Mapped[Role] = relationship(back_populates="permission_links")
    permission: Mapped[Permission] = relationship()


class UserRole(Base):
    """A role assignment, optionally time-bound (break-glass, X-18)."""

    __tablename__ = "user_role"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False
    )
    role_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey("role.id", ondelete="CASCADE"), nullable=False
    )
    assigned_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    assigned_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    user: Mapped[AppUser] = relationship(back_populates="role_links")
    role: Mapped[Role] = relationship(back_populates="user_links")

    __table_args__ = (
        Index("ix_user_role_user_active", "user_id", "role_id"),
        CheckConstraint(
            "expires_at IS NULL OR expires_at > assigned_at",
            name="expiry_after_assignment",
        ),
    )

    @property
    def is_active(self) -> bool:
        now = datetime.now(UTC)
        if self.revoked_at is not None:
            return False
        return self.expires_at is None or self.expires_at > now


class UserPermission(Base):
    """An explicit permission grant to a user, independent of roles (X-14)."""

    __tablename__ = "user_permission"

    user_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey("app_user.id", ondelete="CASCADE"), primary_key=True
    )
    permission_code: Mapped[str] = mapped_column(
        String(100),
        ForeignKey("permission.code", ondelete="CASCADE"),
        primary_key=True,
    )
    granted_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    granted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)

    user: Mapped[AppUser] = relationship(back_populates="permission_grants")
    permission: Mapped[Permission] = relationship()


class UserSession(Base):
    """A server-side session; only a keyed hash of the cookie token is stored."""

    __tablename__ = "user_session"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False
    )
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    state: Mapped[str] = mapped_column(String(20), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    idle_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    absolute_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    mfa_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reauthenticated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(255), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    user: Mapped[AppUser] = relationship(back_populates="sessions")

    __table_args__ = (
        CheckConstraint(f"state IN ({_SESSION_STATE_SQL})", name="state_allowed"),
        CheckConstraint("absolute_expires_at > created_at", name="absolute_after_creation"),
        CheckConstraint("idle_expires_at > created_at", name="idle_after_creation"),
        Index("ix_user_session_user_state", "user_id", "state"),
    )


class MfaCredential(Base):
    """A user's TOTP credential. Reset by an administrator on demand."""

    __tablename__ = "mfa_credential"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    secret: Mapped[str] = mapped_column(String(255), nullable=False)
    pending_secret: Mapped[str | None] = mapped_column(String(255), nullable=True)
    pending_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_used_counter: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    user: Mapped[AppUser] = relationship(back_populates="mfa_credential")

    __table_args__ = (
        CheckConstraint("length(secret) BETWEEN 16 AND 255", name="secret_length"),
        CheckConstraint(
            "pending_secret IS NULL OR length(pending_secret) BETWEEN 16 AND 255",
            name="pending_secret_length",
        ),
    )


class ApprovalThreshold(Base, TimestampMixin):
    """Configuration read by the owning use case, not by the approval record."""

    __tablename__ = "approval_threshold"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    document_type: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    threshold: Mapped[Decimal] = mapped_column(Numeric(18, 4), nullable=False)
    currency: Mapped[str] = mapped_column(
        String(3), nullable=False, default="GBP", server_default="GBP"
    )
    requires_approval: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    updated_by: Mapped[str | None] = mapped_column(String(100), nullable=True)

    __table_args__ = (
        CheckConstraint(
            f"document_type IN ({_APPROVAL_DOCUMENT_TYPE_SQL})", name="document_type_allowed"
        ),
        CheckConstraint("threshold >= 0", name="threshold_non_negative"),
        CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_code"),
    )


class Approval(Base):
    """An approval decision record for a document (X-26).

    It never carries or changes the document's status. The document's owning
    use case reads the policy and reacts to this record.
    """

    __tablename__ = "approval"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    document_type: Mapped[str] = mapped_column(String(40), nullable=False)
    document_id: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="PENDING")
    requested_by: Mapped[str] = mapped_column(String(100), nullable=False)
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    document_created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    decided_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    threshold: Mapped[Decimal] = mapped_column(Numeric(18, 4), nullable=False)
    value: Mapped[Decimal] = mapped_column(Numeric(18, 4), nullable=False)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    decision_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        CheckConstraint(
            f"document_type IN ({_APPROVAL_DOCUMENT_TYPE_SQL})",
            name="document_type_allowed",
        ),
        CheckConstraint(f"status IN ({_APPROVAL_STATUS_SQL})", name="status_allowed"),
        CheckConstraint("threshold >= 0", name="threshold_non_negative"),
        CheckConstraint("value >= 0", name="value_non_negative"),
        CheckConstraint("length(btrim(requested_by)) > 0", name="requested_by_present"),
        Index("ix_approval_status_requested_at", "status", "requested_at"),
        Index("ix_approval_document", "document_type", "document_id"),
        Index("ix_approval_document_created_by", "document_created_by_user_id"),
        Index(
            "uq_approval_pending_document",
            "document_type",
            "document_id",
            unique=True,
            postgresql_where=text("status = 'PENDING'"),
        ),
    )

    @property
    def is_pending(self) -> bool:
        return self.status == "PENDING"


def model_metadata() -> list[type[Base]]:
    """Return the identity model classes, used by seeds and tests."""

    return [
        AppUser,
        Role,
        Permission,
        RolePermission,
        UserRole,
        UserPermission,
        UserSession,
        MfaCredential,
        ApprovalThreshold,
        Approval,
    ]
