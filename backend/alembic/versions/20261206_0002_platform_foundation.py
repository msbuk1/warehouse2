"""Platform foundation: sequences, idempotency, audit, outbox, jobs, imports.

Revision ID: 20261206_0002
Revises: 20261205_0001
Create Date: 2026-12-06

The shared document mixin is not a table; concrete document slices create
their own headers with ``DocumentMixin``. No platform table stores money, so
money precision is carried by the shared ``Money`` type (``NUMERIC(18,4)``)
and its type test; the status and sequence-key checks are created here.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261206_0002"
down_revision: str | None = "20261205_0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "document_sequence",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("document_type", sa.String(length=40), nullable=False),
        sa.Column("sequence_date", sa.Date(), nullable=False),
        sa.Column("last_number", sa.Integer(), nullable=False),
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
            "last_number >= 0", name="ck_document_sequence_last_number_non_negative"
        ),
        sa.CheckConstraint(
            "length(btrim(document_type)) BETWEEN 1 AND 40",
            name="ck_document_sequence_document_type_present",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_document_sequence"),
        sa.UniqueConstraint(
            "document_type",
            "sequence_date",
            name="uq_document_sequence_document_type_sequence_date",
        ),
    )

    op.create_table(
        "idempotency_key",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("key", sa.String(length=128), nullable=False),
        sa.Column("request_fingerprint", sa.String(length=64), nullable=False),
        sa.Column("method", sa.String(length=10), nullable=False),
        sa.Column("path", sa.String(length=255), nullable=False),
        sa.Column("status_code", sa.Integer(), nullable=True),
        sa.Column("response_body", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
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
        sa.CheckConstraint("length(btrim(key)) > 0", name="ck_idempotency_key_key_present"),
        sa.CheckConstraint(
            "length(request_fingerprint) = 64", name="ck_idempotency_key_fingerprint_length"
        ),
        sa.CheckConstraint(
            "status_code IS NULL OR (status_code BETWEEN 100 AND 599)",
            name="ck_idempotency_key_status_code_range",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_idempotency_key"),
        sa.UniqueConstraint("key", name="uq_idempotency_key_key"),
    )

    op.create_table(
        "audit_event",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column(
            "occurred_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("actor", sa.String(length=100), nullable=False),
        sa.Column("action", sa.String(length=100), nullable=False),
        sa.Column("entity_type", sa.String(length=100), nullable=False),
        sa.Column("entity_id", sa.String(length=64), nullable=False),
        sa.Column("source_document_type", sa.String(length=40), nullable=True),
        sa.Column("source_document_id", sa.String(length=64), nullable=True),
        sa.Column("before_values", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("after_values", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("request_id", sa.String(length=64), nullable=True),
        sa.Column("privileged", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.CheckConstraint("length(btrim(actor)) > 0", name="ck_audit_event_actor_present"),
        sa.CheckConstraint("length(btrim(action)) > 0", name="ck_audit_event_action_present"),
        sa.PrimaryKeyConstraint("id", name="pk_audit_event"),
    )
    op.create_index("ix_audit_event_entity", "audit_event", ["entity_type", "entity_id"])
    op.create_index("ix_audit_event_occurred_at", "audit_event", ["occurred_at"])

    op.create_table(
        "outbox_message",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("event_type", sa.String(length=100), nullable=False),
        sa.Column("aggregate_type", sa.String(length=100), nullable=False),
        sa.Column("aggregate_id", sa.String(length=64), nullable=False),
        sa.Column(
            "payload",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("status", sa.String(length=20), server_default="PENDING", nullable=False),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "available_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("deduplication_key", sa.String(length=128), nullable=True),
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
            "status IN ('PENDING', 'PUBLISHED', 'FAILED')",
            name="ck_outbox_message_status_allowed",
        ),
        sa.CheckConstraint("attempts >= 0", name="ck_outbox_message_attempts_non_negative"),
        sa.PrimaryKeyConstraint("id", name="pk_outbox_message"),
        sa.UniqueConstraint("deduplication_key", name="uq_outbox_message_deduplication_key"),
    )
    op.create_index(
        "ix_outbox_message_status_available_at",
        "outbox_message",
        ["status", "available_at"],
    )

    op.create_table(
        "job",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("job_type", sa.String(length=100), nullable=False),
        sa.Column("status", sa.String(length=20), server_default="QUEUED", nullable=False),
        sa.Column("progress", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("result", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("requested_by", sa.String(length=100), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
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
            "status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED')",
            name="ck_job_status_allowed",
        ),
        sa.CheckConstraint("progress BETWEEN 0 AND 100", name="ck_job_progress_range"),
        sa.PrimaryKeyConstraint("id", name="pk_job"),
    )
    op.create_index("ix_job_status", "job", ["status"])

    op.create_table(
        "import_batch",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("definition_key", sa.String(length=100), nullable=False),
        sa.Column("mode", sa.String(length=10), nullable=False),
        sa.Column("file_name", sa.String(length=255), nullable=False),
        sa.Column("checksum", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=20), server_default="VALIDATING", nullable=False),
        sa.Column("row_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("valid_row_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("error_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "errors",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "summary",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("actor", sa.String(length=100), nullable=False),
        sa.Column(
            "started_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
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
        sa.CheckConstraint("mode IN ('CREATE', 'UPDATE')", name="ck_import_batch_mode_allowed"),
        sa.CheckConstraint(
            "status IN ('VALIDATING', 'VALIDATED', 'COMMITTED', 'FAILED')",
            name="ck_import_batch_status_allowed",
        ),
        sa.CheckConstraint("row_count >= 0", name="ck_import_batch_row_count_non_negative"),
        sa.CheckConstraint(
            "valid_row_count >= 0", name="ck_import_batch_valid_row_count_non_negative"
        ),
        sa.CheckConstraint("error_count >= 0", name="ck_import_batch_error_count_non_negative"),
        sa.CheckConstraint("checksum ~ '^[0-9a-f]{64}$'", name="ck_import_batch_checksum_sha256"),
        sa.PrimaryKeyConstraint("id", name="pk_import_batch"),
        sa.UniqueConstraint(
            "definition_key",
            "mode",
            "checksum",
            name="uq_import_batch_definition_key_mode_checksum",
        ),
    )
    op.create_index(
        "ix_import_batch_definition_status",
        "import_batch",
        ["definition_key", "status"],
    )

    # Derived read model. Each document slice replaces this view with its own
    # branch in its own migration; it is never written directly (X-27).
    op.execute(
        """
        CREATE VIEW document_chain AS
        SELECT
            CAST(NULL AS character varying(40)) AS upstream_document_type,
            CAST(NULL AS character varying(64)) AS upstream_document_id,
            CAST(NULL AS character varying(64)) AS upstream_line_id,
            CAST(NULL AS character varying(40)) AS downstream_document_type,
            CAST(NULL AS character varying(64)) AS downstream_document_id,
            CAST(NULL AS character varying(64)) AS downstream_line_id,
            CAST(NULL AS character varying(20)) AS relationship,
            CAST(NULL AS numeric(18,4)) AS quantity,
            CAST(NULL AS timestamp with time zone) AS created_at
        WHERE FALSE
        """
    )


def downgrade() -> None:
    op.execute("DROP VIEW IF EXISTS document_chain")
    op.drop_index("ix_import_batch_definition_status", table_name="import_batch")
    op.drop_table("import_batch")
    op.drop_index("ix_job_status", table_name="job")
    op.drop_table("job")
    op.drop_index("ix_outbox_message_status_available_at", table_name="outbox_message")
    op.drop_table("outbox_message")
    op.drop_index("ix_audit_event_occurred_at", table_name="audit_event")
    op.drop_index("ix_audit_event_entity", table_name="audit_event")
    op.drop_table("audit_event")
    op.drop_table("idempotency_key")
    op.drop_table("document_sequence")
