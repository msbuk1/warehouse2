"""Add the assistant transcript, usage-counter storage and per-user context.

Revision ID: 20261229_0075
Revises: 20261229_0074
Create Date: 2026-12-29

Feature 48 slice 1 (AST-08, AST-09, AST-11): ``assistant_conversation`` and
``assistant_message`` hold the owner-scoped full transcripts, and
``assistant_usage_counter`` holds only content-free rate and token
reservations (scope/window keys, reservations, usage counters and
timestamps). ``app_user.assistant_context`` is the user's editable assistant
preference: nullable, blank by default, and never a permission or scope
change.

Downgrade drops exactly these three tables and the column, including any
stored transcript and reservation rows.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261229_0075"
down_revision: str | None = "20261229_0074"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _timestamps() -> list[sa.Column[object]]:
    return [
        sa.Column(name, sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)
        for name in ("created_at", "updated_at")
    ]


def upgrade() -> None:
    op.create_table(
        "assistant_conversation",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("owner_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "title IS NULL OR length(btrim(title)) > 0",
            name=op.f("ck_assistant_conversation_title_present"),
        ),
        sa.ForeignKeyConstraint(
            ["owner_user_id"],
            ["app_user.id"],
            name=op.f("fk_assistant_conversation_owner_user_id_app_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_assistant_conversation")),
    )
    op.create_index(
        "ix_assistant_conversation_owner",
        "assistant_conversation",
        ["owner_user_id", "created_at"],
    )

    op.create_table(
        "assistant_message",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("conversation_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("turn_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("role", sa.String(length=20), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=True),
        sa.Column("tool_calls", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("tool_call_id", sa.String(length=100), nullable=True),
        sa.Column("stats", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("recovery", sa.String(length=32), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "role IN ('user', 'assistant', 'tool')", name=op.f("ck_assistant_message_role_valid")
        ),
        sa.CheckConstraint(
            "model IS NULL OR length(btrim(model)) > 0",
            name=op.f("ck_assistant_message_model_present"),
        ),
        sa.CheckConstraint(
            "(role = 'tool') = (tool_call_id IS NOT NULL)",
            name=op.f("ck_assistant_message_tool_call_id_paired"),
        ),
        sa.CheckConstraint(
            "role = 'assistant' OR tool_calls IS NULL",
            name=op.f("ck_assistant_message_tool_calls_role"),
        ),
        sa.CheckConstraint(
            "tool_calls IS NULL OR jsonb_typeof(tool_calls) = 'array'",
            name=op.f("ck_assistant_message_tool_calls_array"),
        ),
        sa.CheckConstraint(
            "stats IS NULL OR jsonb_typeof(stats) = 'object'",
            name=op.f("ck_assistant_message_stats_object"),
        ),
        sa.CheckConstraint(
            "recovery IS NULL OR length(btrim(recovery)) > 0",
            name=op.f("ck_assistant_message_recovery_present"),
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["assistant_conversation.id"],
            name=op.f("fk_assistant_message_conversation_id_assistant_conversation"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_assistant_message")),
    )
    op.create_index(
        "ix_assistant_message_conversation", "assistant_message", ["conversation_id", "created_at"]
    )
    op.create_index("ix_assistant_message_turn_id", "assistant_message", ["turn_id"])

    op.create_table(
        "assistant_usage_counter",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("scope", sa.String(length=16), nullable=False),
        sa.Column("scope_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("window_kind", sa.String(length=8), nullable=False),
        sa.Column("window_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("reserved_tokens", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("used_tokens", sa.BigInteger(), nullable=True),
        sa.Column("reconciled_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "scope IN ('actor', 'company')", name=op.f("ck_assistant_usage_counter_scope_valid")
        ),
        sa.CheckConstraint(
            "window_kind IN ('minute', 'day')",
            name=op.f("ck_assistant_usage_counter_window_kind_valid"),
        ),
        sa.CheckConstraint(
            "(scope = 'actor') = (scope_id IS NOT NULL)",
            name=op.f("ck_assistant_usage_counter_scope_id_paired"),
        ),
        sa.CheckConstraint(
            "NOT (scope = 'company' AND window_kind = 'minute')",
            name=op.f("ck_assistant_usage_counter_company_day_only"),
        ),
        sa.CheckConstraint(
            "reserved_tokens >= 0",
            name=op.f("ck_assistant_usage_counter_reserved_tokens_non_negative"),
        ),
        sa.CheckConstraint(
            "used_tokens >= 0", name=op.f("ck_assistant_usage_counter_used_tokens_non_negative")
        ),
        sa.ForeignKeyConstraint(
            ["scope_id"],
            ["app_user.id"],
            name=op.f("fk_assistant_usage_counter_scope_id_app_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_assistant_usage_counter")),
    )
    op.create_index(
        "ix_assistant_usage_counter_window",
        "assistant_usage_counter",
        ["scope_id", "window_kind", "window_start"],
    )
    op.create_index(
        "ix_assistant_usage_counter_unreconciled",
        "assistant_usage_counter",
        ["created_at"],
        postgresql_where=sa.text("reconciled_at IS NULL"),
    )

    op.add_column(
        "app_user",
        sa.Column(
            "assistant_context", sa.String(length=1000), server_default=sa.text("''"), nullable=True
        ),
    )


def downgrade() -> None:
    op.drop_column("app_user", "assistant_context")
    op.drop_index("ix_assistant_usage_counter_unreconciled", table_name="assistant_usage_counter")
    op.drop_index("ix_assistant_usage_counter_window", table_name="assistant_usage_counter")
    op.drop_table("assistant_usage_counter")
    op.drop_index("ix_assistant_message_turn_id", table_name="assistant_message")
    op.drop_index("ix_assistant_message_conversation", table_name="assistant_message")
    op.drop_table("assistant_message")
    op.drop_index("ix_assistant_conversation_owner", table_name="assistant_conversation")
    op.drop_table("assistant_conversation")
