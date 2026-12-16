"""Query report writer schema (feature 22, chunk 1).

Revision ID: 20261215_0045
Revises: 20261215_0044
Create Date: 2026-12-16

Saved queries (owner-private by default, QRY-06) and the immutable run
history written for every query-writer run including blocked, timed-out and
errored attempts (QRY-05). Result rows are never stored. No database-role
DDL lives here: the read-only reporting role and its grants are a deployment
step (`docs/reporting-role.sql`), per ADR-0009 and feature 22 step 3.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261215_0045"
down_revision: str | None = "20261215_0044"
branch_labels: str | Sequence[str] | None = None
depends_on: str | None = None


def _timestamps() -> list[sa.Column]:
    return [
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
    ]


def upgrade() -> None:
    op.create_table(
        "saved_query",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "owner_user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("app_user.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("mode", sa.Text(), nullable=False),
        sa.Column("definition", postgresql.JSONB(), nullable=True),
        sa.Column("sql_text", sa.Text(), nullable=True),
        sa.Column(
            "shared",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
        *_timestamps(),
        sa.CheckConstraint("mode IN ('BUILDER', 'RAW')", name="mode_allowed"),
        sa.CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
        sa.CheckConstraint(
            "(mode = 'BUILDER' AND definition IS NOT NULL AND sql_text IS NULL) "
            "OR (mode = 'RAW' AND sql_text IS NOT NULL AND definition IS NULL)",
            name="payload_matches_mode",
        ),
    )
    op.create_index("ix_saved_query_owner_user_id", "saved_query", ["owner_user_id"])
    op.create_index("ix_saved_query_shared", "saved_query", ["shared"])

    op.create_table(
        "query_run",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "actor_user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("app_user.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "saved_query_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("saved_query.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("mode", sa.Text(), nullable=False),
        sa.Column("statement_text", sa.Text(), nullable=False),
        sa.Column(
            "params",
            postgresql.JSONB(),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("row_count", sa.Integer(), nullable=False),
        sa.Column(
            "truncated",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
        sa.Column("outcome", sa.Text(), nullable=False),
        sa.Column("error_code", sa.Text(), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        *_timestamps(),
        sa.CheckConstraint("mode IN ('BUILDER', 'RAW')", name="mode_allowed"),
        sa.CheckConstraint(
            "outcome IN ('SUCCEEDED', 'BLOCKED', 'TIMEOUT', 'ERROR')",
            name="outcome_allowed",
        ),
        sa.CheckConstraint("duration_ms >= 0", name="duration_non_negative"),
        sa.CheckConstraint("row_count >= 0", name="row_count_non_negative"),
        sa.CheckConstraint("jsonb_typeof(params) = 'object'", name="params_object"),
    )
    op.create_index("ix_query_run_actor_user_id", "query_run", ["actor_user_id"])
    op.create_index("ix_query_run_saved_query_id", "query_run", ["saved_query_id"])
    op.create_index("ix_query_run_created_at", "query_run", ["created_at"])
    op.create_index("ix_query_run_outcome", "query_run", ["outcome"])


def downgrade() -> None:
    op.drop_table("query_run")
    op.drop_table("saved_query")
