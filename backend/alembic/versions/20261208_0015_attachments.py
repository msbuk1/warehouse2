"""Attachments and document files (X-31, X-32, feature 27).

Revision ID: 20261208_0015
Revises: 20261206_0014
Create Date: 2026-12-08

Adds the ``attachment`` metadata table: content-addressed files live on
disk under the configured attachment root while PostgreSQL holds the hash,
original filename, MIME type, byte size, record link, status, supersedes
link and uploader. The migration never touches the filesystem.

The table is new and empty, so constraints and indexes are created inline.
Enables ``pg_trgm`` for the case-insensitive filename search index; the
downgrade drops that index's extension again because nothing else uses it.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261208_0015"
down_revision: str | None = "20261206_0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_RECORD_TYPES = (
    "purchase_order",
    "goods_receipt",
    "purchase_invoice",
    "supplier",
    "sales_order",
    "shipment",
    "sales_invoice",
    "credit_note",
    "payment",
    "journal",
    "stock_count",
    "customer",
)


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    record_type_check = ", ".join(f"'{name}'" for name in _RECORD_TYPES)
    op.create_table(
        "attachment",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("original_filename", sa.String(length=255), nullable=False),
        sa.Column("mime_type", sa.String(length=255), nullable=False),
        sa.Column("byte_size", sa.BigInteger(), nullable=False),
        sa.Column("record_type", sa.String(length=40), nullable=False),
        sa.Column("record_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("status", sa.String(length=20), server_default="ACTIVE", nullable=False),
        sa.Column("supersedes_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("supersede_reason", sa.Text(), nullable=True),
        sa.Column("uploader_id", postgresql.UUID(as_uuid=True), nullable=False),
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
        sa.CheckConstraint("sha256 ~ '^[0-9a-f]{64}$'", name="sha256_sha256"),
        sa.CheckConstraint("byte_size > 0", name="byte_size_positive"),
        sa.CheckConstraint(f"record_type IN ({record_type_check})", name="record_type_allowed"),
        sa.CheckConstraint("status IN ('ACTIVE', 'SUPERSEDED')", name="status_allowed"),
        sa.CheckConstraint(
            "length(btrim(original_filename)) BETWEEN 1 AND 255",
            name="original_filename_present",
        ),
        sa.CheckConstraint("length(btrim(mime_type)) > 0", name="mime_type_present"),
        sa.CheckConstraint(
            "supersede_reason IS NULL OR length(btrim(supersede_reason)) > 0",
            name="supersede_reason_present",
        ),
        sa.ForeignKeyConstraint(
            ["supersedes_id"],
            ["attachment.id"],
            name="fk_attachment_supersedes_id_attachment",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["uploader_id"],
            ["app_user.id"],
            name="fk_attachment_uploader_id_app_user",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_attachment"),
    )
    op.create_index(
        "ix_attachment_record_type_record_id",
        "attachment",
        ["record_type", "record_id"],
    )
    op.create_index("ix_attachment_uploader_id", "attachment", ["uploader_id"])
    op.create_index("ix_attachment_sha256", "attachment", ["sha256"])
    op.create_index(
        "uq_attachment_record_hash_active",
        "attachment",
        ["record_type", "record_id", "sha256"],
        unique=True,
        postgresql_where=sa.text("status = 'ACTIVE'"),
    )
    op.create_index(
        "ix_attachment_original_filename_lower_trgm",
        "attachment",
        [sa.text("lower(original_filename)")],
        postgresql_using="gin",
        postgresql_ops={"lower(original_filename)": "gin_trgm_ops"},
    )


def downgrade() -> None:
    op.drop_index(
        "ix_attachment_original_filename_lower_trgm",
        table_name="attachment",
    )
    op.drop_table("attachment")
    op.execute("DROP EXTENSION IF EXISTS pg_trgm")
