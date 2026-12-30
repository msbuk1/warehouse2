"""Add data-load sessions and the extended import-batch identity (feature 23).

Revision ID: 20261230_0079
Revises: 20261230_0078
Create Date: 2026-12-30

Stage 1 of the data load tool (DL-01, X-29/X-30, implementation notes 3-4):

* ``load_session`` / ``load_session_file`` hold owner-scoped uploads, pinned
  mapping/recipes/aliases, profiles, issues, plans and revisions.
  ``load_session_file.import_batch_id`` is a plain (non-unique) FK: with
  two-checksum replay, a second session file replaying an already-committed
  batch legitimately points at the same ``ImportBatch``.
* ``import_mapping_profile`` and ``import_code_alias`` hold shared
  company-wide cleansing configuration (DL-03).
* ``import_batch_change`` holds per-field committed before/after evidence
  (DL-06).
* ``import_batch`` gains the load-spec snapshot columns. Replay identity
  becomes ``(definition_key, mode, checksum, load_spec_checksum, dry_run)``
  and ``UPSERT`` joins the allowed modes. Existing journal/cutover batches
  are backfilled with the fixed empty legacy ``load_spec_checksum`` (spec
  note 4), so their replay behaviour is unchanged; the column is then made
  NOT NULL with server default ``''``.

Indexes are created with plain ``op.create_index`` inside the migration
transaction. That is the dev/test pattern used throughout this repo; on a
large production database the new-table indexes would normally be built
with ``postgresql_concurrently=True`` in an autocommit block instead,
which Alembic's transactional ``env.py`` cannot do here.

Downgrade drops the five new tables and the new batch columns. Rows the
old schema cannot represent are removed first, mirroring revision 0010:
``UPSERT`` batches (the old mode check has no such value) and duplicate
``(definition_key, mode, checksum, dry_run)`` rows that differ only by
``load_spec_checksum`` (the legacy empty-load-spec row is kept).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261230_0079"
down_revision: str | None = "20261230_0078"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD_UNIQUE = "uq_import_batch_definition_key_mode_checksum_dry_run"
_NEW_UNIQUE = "uq_import_batch_definition_key_mode_checksum_load_spec_dry_run"
_MODE_CHECK = "ck_import_batch_mode_allowed"


def _timestamps() -> list[sa.Column[object]]:
    return [
        sa.Column(name, sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)
        for name in ("created_at", "updated_at")
    ]


def _jsonb(name: str, **kwargs: object) -> sa.Column[object]:
    return sa.Column(name, postgresql.JSONB(astext_type=sa.Text()), **kwargs)  # type: ignore[arg-type]


def _count(name: str) -> sa.Column[object]:
    return sa.Column(name, sa.Integer(), server_default=sa.text("0"), nullable=False)


def upgrade() -> None:
    # import_batch: new evidence columns, legacy backfill, identity swap.
    op.add_column(
        "import_batch",
        sa.Column("load_spec_checksum", sa.String(length=64), nullable=True),
    )
    op.execute("UPDATE import_batch SET load_spec_checksum = ''")
    op.alter_column(
        "import_batch",
        "load_spec_checksum",
        existing_type=sa.String(length=64),
        nullable=False,
        server_default=sa.text("''"),
    )
    op.add_column(
        "import_batch",
        sa.Column("definition_version", sa.String(length=50), nullable=True),
    )
    op.add_column(
        "import_batch",
        sa.Column("load_spec", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.add_column(
        "import_batch",
        sa.Column("approved_plan", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.add_column(
        "import_batch",
        sa.Column("approved_plan_checksum", sa.String(length=64), nullable=True),
    )
    op.drop_constraint(_OLD_UNIQUE, "import_batch", type_="unique")
    op.create_unique_constraint(
        _NEW_UNIQUE,
        "import_batch",
        ["definition_key", "mode", "checksum", "load_spec_checksum", "dry_run"],
    )
    op.drop_constraint(_MODE_CHECK, "import_batch", type_="check")
    op.create_check_constraint(
        _MODE_CHECK,
        "import_batch",
        "mode IN ('CREATE', 'UPDATE', 'UPSERT')",
    )

    op.create_table(
        "load_session",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("owner", sa.String(length=100), nullable=False),
        sa.Column("status", sa.String(length=20), server_default="DRAFT", nullable=False),
        *_timestamps(),
        sa.CheckConstraint(
            "status IN ('DRAFT', 'COMMITTED', 'PARTIAL', 'DISCARDED', 'EXPIRED')",
            name=op.f("ck_load_session_status_allowed"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_load_session")),
    )
    op.create_index("ix_load_session_owner", "load_session", ["owner"])

    op.create_table(
        "import_mapping_profile",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("definition_key", sa.String(length=100), nullable=False),
        sa.Column("source_system", sa.String(length=100), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        _jsonb("mapping", server_default=sa.text("'{}'::jsonb"), nullable=False),
        _jsonb("recipes", server_default=sa.text("'[]'::jsonb"), nullable=False),
        sa.Column("created_by", sa.String(length=100), nullable=False),
        sa.Column("updated_by", sa.String(length=100), nullable=True),
        *_timestamps(),
        sa.UniqueConstraint(
            "definition_key",
            "source_system",
            "name",
            name="uq_import_mapping_profile_definition_key_source_system_name",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_import_mapping_profile")),
    )
    op.create_index(
        "ix_import_mapping_profile_definition_key",
        "import_mapping_profile",
        ["definition_key"],
    )

    op.create_table(
        "load_session_file",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("session_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("definition_key", sa.String(length=100), nullable=False),
        sa.Column("mode", sa.String(length=10), nullable=False),
        sa.Column("position", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("file_name", sa.String(length=255), nullable=False),
        sa.Column("raw_content", sa.LargeBinary(), nullable=True),
        sa.Column("source_checksum", sa.String(length=64), nullable=False),
        sa.Column(
            "load_spec_checksum",
            sa.String(length=64),
            server_default=sa.text("''"),
            nullable=False,
        ),
        _jsonb("load_spec", nullable=True),
        sa.Column("mapping_profile_id", postgresql.UUID(as_uuid=True), nullable=True),
        _jsonb("mapping", server_default=sa.text("'{}'::jsonb"), nullable=True),
        _jsonb("recipes", server_default=sa.text("'[]'::jsonb"), nullable=True),
        _jsonb("resolved_aliases", server_default=sa.text("'{}'::jsonb"), nullable=True),
        _jsonb("column_profile", nullable=True),
        _jsonb("cleanliness", nullable=True),
        _jsonb("issues", server_default=sa.text("'[]'::jsonb"), nullable=False),
        _jsonb("execution_plan", nullable=True),
        sa.Column("plan_checksum", sa.String(length=64), nullable=True),
        sa.Column("revision", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("status", sa.String(length=20), server_default="UPLOADED", nullable=False),
        sa.Column("import_batch_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("job_id", postgresql.UUID(as_uuid=True), nullable=True),
        _count("valid_row_count"),
        _count("error_count"),
        _count("warning_count"),
        _count("skip_count"),
        sa.Column(
            "last_touched_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        *_timestamps(),
        sa.CheckConstraint(
            "mode IN ('CREATE', 'UPDATE', 'UPSERT')",
            name=op.f("ck_load_session_file_mode_allowed"),
        ),
        sa.CheckConstraint(
            "status IN ('UPLOADED', 'PROFILED', 'VALIDATING', 'VALIDATED', "
            "'FAILED', 'COMMITTED', 'SKIPPED', 'DISCARDED')",
            name=op.f("ck_load_session_file_status_allowed"),
        ),
        sa.CheckConstraint(
            "source_checksum ~ '^[0-9a-f]{64}$'",
            name=op.f("ck_load_session_file_source_checksum_sha256"),
        ),
        sa.CheckConstraint(
            "position >= 0", name=op.f("ck_load_session_file_position_non_negative")
        ),
        sa.CheckConstraint("revision >= 1", name=op.f("ck_load_session_file_revision_positive")),
        sa.CheckConstraint(
            "valid_row_count >= 0",
            name=op.f("ck_load_session_file_valid_row_count_non_negative"),
        ),
        sa.CheckConstraint(
            "error_count >= 0", name=op.f("ck_load_session_file_error_count_non_negative")
        ),
        sa.CheckConstraint(
            "warning_count >= 0",
            name=op.f("ck_load_session_file_warning_count_non_negative"),
        ),
        sa.CheckConstraint(
            "skip_count >= 0", name=op.f("ck_load_session_file_skip_count_non_negative")
        ),
        sa.ForeignKeyConstraint(
            ["session_id"],
            ["load_session.id"],
            name=op.f("fk_load_session_file_session_id_load_session"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["mapping_profile_id"],
            ["import_mapping_profile.id"],
            name=op.f("fk_load_session_file_mapping_profile_id_import_mapping_profile"),
        ),
        sa.ForeignKeyConstraint(
            ["import_batch_id"],
            ["import_batch.id"],
            name=op.f("fk_load_session_file_import_batch_id_import_batch"),
        ),
        sa.ForeignKeyConstraint(
            ["job_id"],
            ["job.id"],
            name=op.f("fk_load_session_file_job_id_job"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_load_session_file")),
    )
    op.create_index("ix_load_session_file_session_id", "load_session_file", ["session_id"])
    op.create_index(
        "ix_load_session_file_mapping_profile_id", "load_session_file", ["mapping_profile_id"]
    )
    op.create_index(
        "ix_load_session_file_import_batch_id", "load_session_file", ["import_batch_id"]
    )
    op.create_index("ix_load_session_file_job_id", "load_session_file", ["job_id"])

    op.create_table(
        "import_code_alias",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("domain", sa.String(length=100), nullable=False),
        sa.Column("alias", sa.String(length=200), nullable=False),
        sa.Column("canonical", sa.String(length=200), nullable=False),
        sa.Column("created_by", sa.String(length=100), nullable=True),
        *_timestamps(),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_import_code_alias")),
        sa.UniqueConstraint("domain", "alias", name="uq_import_code_alias_domain_alias"),
    )

    op.create_table(
        "import_batch_change",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("batch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("definition_key", sa.String(length=100), nullable=False),
        sa.Column("natural_key", sa.Text(), nullable=False),
        sa.Column("field", sa.String(length=100), nullable=False),
        _jsonb("before_value", nullable=True),
        _jsonb("after_value", nullable=True),
        sa.Column("source_row", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["batch_id"],
            ["import_batch.id"],
            name=op.f("fk_import_batch_change_batch_id_import_batch"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_import_batch_change")),
    )
    op.create_index("ix_import_batch_change_batch_id", "import_batch_change", ["batch_id"])


def downgrade() -> None:
    op.drop_index("ix_import_batch_change_batch_id", table_name="import_batch_change")
    op.drop_table("import_batch_change")
    op.drop_table("import_code_alias")
    op.drop_index("ix_load_session_file_job_id", table_name="load_session_file")
    op.drop_index("ix_load_session_file_import_batch_id", table_name="load_session_file")
    op.drop_index("ix_load_session_file_mapping_profile_id", table_name="load_session_file")
    op.drop_index("ix_load_session_file_session_id", table_name="load_session_file")
    op.drop_table("load_session_file")
    op.drop_index("ix_import_mapping_profile_definition_key", table_name="import_mapping_profile")
    op.drop_table("import_mapping_profile")
    op.drop_index("ix_load_session_owner", table_name="load_session")
    op.drop_table("load_session")

    # The old schema cannot represent UPSERT batches or batches that differ
    # only by load_spec_checksum; remove those rows (revision 0010 pattern),
    # keeping the legacy empty-load-spec row for each old identity.
    op.execute("DELETE FROM import_batch WHERE mode = 'UPSERT'")
    op.execute(
        """
        DELETE FROM import_batch
        WHERE id IN (
            SELECT id FROM (
                SELECT
                    id,
                    ROW_NUMBER() OVER (
                        PARTITION BY definition_key, mode, checksum, dry_run
                        ORDER BY (load_spec_checksum <> ''), created_at, id
                    ) AS rn
                FROM import_batch
            ) AS ranked
            WHERE ranked.rn > 1
        )
        """
    )
    op.drop_constraint(_NEW_UNIQUE, "import_batch", type_="unique")
    op.create_unique_constraint(
        _OLD_UNIQUE,
        "import_batch",
        ["definition_key", "mode", "checksum", "dry_run"],
    )
    op.drop_constraint(_MODE_CHECK, "import_batch", type_="check")
    op.create_check_constraint(
        _MODE_CHECK,
        "import_batch",
        "mode IN ('CREATE', 'UPDATE')",
    )
    op.drop_column("import_batch", "approved_plan_checksum")
    op.drop_column("import_batch", "approved_plan")
    op.drop_column("import_batch", "load_spec")
    op.drop_column("import_batch", "definition_version")
    op.drop_column("import_batch", "load_spec_checksum")
