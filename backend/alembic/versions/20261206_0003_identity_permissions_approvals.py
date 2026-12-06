"""Identity, permissions, sessions, MFA and approvals.

Revision ID: 20261206_0003
Revises: 20261206_0002
Create Date: 2026-12-06

Every table is reversible. The partial unique index makes one PENDING approval
per document possible while allowing a new request after a decision. The
document status is deliberately absent from ``approval`` (X-26).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261206_0003"
down_revision: str | None = "20261206_0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_THEMES = "('as400', 'classic', 'nord', 'gruvbox', 'solarized')"
_THEME_MODES = "('light', 'dark')"
_SESSION_STATES = "('PENDING_MFA', 'ACTIVE', 'REVOKED')"
_APPROVAL_STATUSES = "('PENDING', 'APPROVED', 'REJECTED')"
_APPROVAL_DOCUMENT_TYPES = (
    "('PURCHASE_ORDER', 'SALES_ORDER', 'PLANNED_PURCHASE_ORDER', 'STOCK_COUNT')"
)


def upgrade() -> None:
    op.create_table(
        "app_user",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("login", sa.String(length=50), nullable=False),
        sa.Column("display_name", sa.String(length=100), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("mfa_required", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("location_scope", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("theme", sa.String(length=20), nullable=True),
        sa.Column("theme_mode", sa.String(length=10), nullable=True),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "length(btrim(login)) BETWEEN 1 AND 50", name="ck_app_user_login_present"
        ),
        sa.CheckConstraint(
            "length(btrim(display_name)) BETWEEN 1 AND 100",
            name="ck_app_user_display_name_present",
        ),
        sa.CheckConstraint(
            f"theme IS NULL OR theme IN {_THEMES}",
            name="ck_app_user_theme_allowed",
        ),
        sa.CheckConstraint(
            f"theme_mode IS NULL OR theme_mode IN {_THEME_MODES}",
            name="ck_app_user_theme_mode_allowed",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_app_user"),
    )
    op.create_index(
        "uq_app_user_login_lower",
        "app_user",
        [sa.text("lower(login)")],
        unique=True,
    )

    op.create_table(
        "role",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=50), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column("requires_mfa", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("is_break_glass", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("is_system", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("length(btrim(code)) BETWEEN 1 AND 50", name="ck_role_code_present"),
        sa.CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="ck_role_name_present"),
        sa.PrimaryKeyConstraint("id", name="pk_role"),
        sa.UniqueConstraint("code", name="uq_role_code"),
    )

    op.create_table(
        "permission",
        sa.Column("code", sa.String(length=100), nullable=False),
        sa.Column("domain", sa.String(length=40), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.CheckConstraint(
            "length(btrim(code)) BETWEEN 1 AND 100", name="ck_permission_code_present"
        ),
        sa.CheckConstraint(
            "length(btrim(domain)) BETWEEN 1 AND 40",
            name="ck_permission_domain_present",
        ),
        sa.PrimaryKeyConstraint("code", name="pk_permission"),
    )
    op.create_index("ix_permission_domain", "permission", ["domain"])

    op.create_table(
        "role_permission",
        sa.Column("role_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("permission_code", sa.String(length=100), nullable=False),
        sa.ForeignKeyConstraint(
            ["role_id"],
            ["role.id"],
            name="fk_role_permission_role_id_role",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["permission_code"],
            ["permission.code"],
            name="fk_role_permission_permission_code_permission",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("role_id", "permission_code", name="pk_role_permission"),
    )

    op.create_table(
        "user_role",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("role_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("assigned_by", sa.String(length=100), nullable=True),
        sa.Column(
            "assigned_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "expires_at IS NULL OR expires_at > assigned_at",
            name="ck_user_role_expiry_after_assignment",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app_user.id"],
            name="fk_user_role_user_id_app_user",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["role_id"],
            ["role.id"],
            name="fk_user_role_role_id_role",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_user_role"),
    )
    op.create_index("ix_user_role_user_active", "user_role", ["user_id", "role_id"])

    op.create_table(
        "user_permission",
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("permission_code", sa.String(length=100), nullable=False),
        sa.Column("granted_by", sa.String(length=100), nullable=True),
        sa.Column(
            "granted_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app_user.id"],
            name="fk_user_permission_user_id_app_user",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["permission_code"],
            ["permission.code"],
            name="fk_user_permission_permission_code_permission",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", "permission_code", name="pk_user_permission"),
    )

    op.create_table(
        "user_session",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("state", sa.String(length=20), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "last_seen_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("idle_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("absolute_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("mfa_verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reauthenticated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ip_address", sa.String(length=64), nullable=True),
        sa.Column("user_agent", sa.String(length=255), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            f"state IN {_SESSION_STATES}",
            name="ck_user_session_state_allowed",
        ),
        sa.CheckConstraint(
            "absolute_expires_at > created_at",
            name="ck_user_session_absolute_after_creation",
        ),
        sa.CheckConstraint(
            "idle_expires_at > created_at",
            name="ck_user_session_idle_after_creation",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app_user.id"],
            name="fk_user_session_user_id_app_user",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_user_session"),
        sa.UniqueConstraint("token_hash", name="uq_user_session_token_hash"),
    )
    op.create_index("ix_user_session_user_state", "user_session", ["user_id", "state"])

    op.create_table(
        "mfa_credential",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("secret", sa.String(length=64), nullable=False),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "length(secret) BETWEEN 16 AND 64",
            name="ck_mfa_credential_secret_length",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app_user.id"],
            name="fk_mfa_credential_user_id_app_user",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_mfa_credential"),
        sa.UniqueConstraint("user_id", name="uq_mfa_credential_user_id"),
    )

    op.create_table(
        "approval_threshold",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_type", sa.String(length=40), nullable=False),
        sa.Column("threshold", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("currency", sa.String(length=3), server_default="GBP", nullable=False),
        sa.Column(
            "requires_approval",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
        sa.Column("updated_by", sa.String(length=100), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            f"document_type IN {_APPROVAL_DOCUMENT_TYPES}",
            name="ck_approval_threshold_document_type_allowed",
        ),
        sa.CheckConstraint("threshold >= 0", name="ck_approval_threshold_threshold_non_negative"),
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="ck_approval_threshold_currency_code"),
        sa.PrimaryKeyConstraint("id", name="pk_approval_threshold"),
        sa.UniqueConstraint("document_type", name="uq_approval_threshold_document_type"),
    )

    op.create_table(
        "approval",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_type", sa.String(length=40), nullable=False),
        sa.Column("document_id", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("requested_by", sa.String(length=100), nullable=False),
        sa.Column(
            "requested_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("decided_by", sa.String(length=100), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("threshold", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("value", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("decision_reason", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            f"document_type IN {_APPROVAL_DOCUMENT_TYPES}",
            name="ck_approval_document_type_allowed",
        ),
        sa.CheckConstraint(
            f"status IN {_APPROVAL_STATUSES}",
            name="ck_approval_status_allowed",
        ),
        sa.CheckConstraint("threshold >= 0", name="ck_approval_threshold_non_negative"),
        sa.CheckConstraint("value >= 0", name="ck_approval_value_non_negative"),
        sa.CheckConstraint(
            "length(btrim(requested_by)) > 0",
            name="ck_approval_requested_by_present",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_approval"),
    )
    op.create_index("ix_approval_status_requested_at", "approval", ["status", "requested_at"])
    op.create_index("ix_approval_document", "approval", ["document_type", "document_id"])
    op.create_index(
        "uq_approval_pending_document",
        "approval",
        ["document_type", "document_id"],
        unique=True,
        postgresql_where=sa.text("status = 'PENDING'"),
    )


def downgrade() -> None:
    op.drop_index("uq_approval_pending_document", table_name="approval")
    op.drop_index("ix_approval_document", table_name="approval")
    op.drop_index("ix_approval_status_requested_at", table_name="approval")
    op.drop_table("approval")
    op.drop_table("approval_threshold")
    op.drop_table("mfa_credential")
    op.drop_index("ix_user_session_user_state", table_name="user_session")
    op.drop_table("user_session")
    op.drop_table("user_permission")
    op.drop_index("ix_user_role_user_active", table_name="user_role")
    op.drop_table("user_role")
    op.drop_table("role_permission")
    op.drop_index("ix_permission_domain", table_name="permission")
    op.drop_table("permission")
    op.drop_table("role")
    op.drop_index("uq_app_user_login_lower", table_name="app_user")
    op.drop_table("app_user")
