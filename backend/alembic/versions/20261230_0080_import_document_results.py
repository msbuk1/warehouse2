"""Add persisted transactional import results and order sources (feature 23).

Revision ID: 20261230_0080
Revises: 20261230_0079
Create Date: 2026-12-30

Stage 2 of the data load tool (DL-07, implementation notes 3 and 6):

* ``import_document_result`` holds one persisted outcome per document
  group in a transactional batch, unique on ``(batch_id, document_group_key)``.
  ``document_id`` is a plain (unconstrained) identity of the created
  document -- sales/purchases orders are also claimed in
  ``import_order_source``, and stock adjustments have their own document
  store -- so no single FK target exists for it.
* ``import_row_result`` holds one persisted outcome per source row, unique
  on ``(batch_id, source_row)``. ``document_result_id`` is nullable for
  rows that never grouped (for example a blank source reference).
* ``import_order_source`` claims each imported order's normalised source
  reference, unique on ``(order_definition_key, normalised_source_reference)``,
  with exactly one of ``sales_order_id`` / ``purchase_order_id`` set.
  Cancellation and reversal never release a claim.

Indexes are created with plain ``op.create_index`` inside the migration
transaction. That is the dev/test pattern used throughout this repo (stage 1
precedent); on a large production database the new-table indexes would
normally be built with ``postgresql_concurrently=True`` in an autocommit
block instead, which Alembic's transactional ``env.py`` cannot do here.

Downgrade drops the three new tables.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261230_0080"
down_revision: str | None = "20261230_0079"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OUTCOME_CHECK = "outcome IN ('COMMITTED', 'SKIPPED', 'FAILED', 'REVERSED', 'REVERSAL_REFUSED')"


def _timestamps() -> list[sa.Column[object]]:
    return [
        sa.Column(name, sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)
        for name in ("created_at", "updated_at")
    ]


def _jsonb(name: str, **kwargs: object) -> sa.Column[object]:
    return sa.Column(name, postgresql.JSONB(astext_type=sa.Text()), **kwargs)  # type: ignore[arg-type]


def upgrade() -> None:
    op.create_table(
        "import_document_result",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("batch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("definition_key", sa.String(length=100), nullable=False),
        sa.Column("document_group_key", sa.String(length=255), nullable=False),
        sa.Column("document_type", sa.String(length=50), nullable=True),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("document_number", sa.String(length=100), nullable=True),
        sa.Column("outcome", sa.String(length=20), nullable=False),
        _jsonb("issues", server_default=sa.text("'[]'::jsonb"), nullable=False),
        _jsonb("reversal_outcome", nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            _OUTCOME_CHECK,
            name=op.f("ck_import_document_result_outcome_allowed"),
        ),
        sa.ForeignKeyConstraint(
            ["batch_id"],
            ["import_batch.id"],
            name=op.f("fk_import_document_result_batch_id_import_batch"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_import_document_result")),
        sa.UniqueConstraint(
            "batch_id",
            "document_group_key",
            name="uq_import_document_result_batch_group",
        ),
    )
    op.create_index(
        "ix_import_document_result_batch_id",
        "import_document_result",
        ["batch_id"],
    )
    op.create_index(
        "ix_import_document_result_document_id",
        "import_document_result",
        ["document_id"],
    )

    op.create_table(
        "import_row_result",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("batch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_result_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("document_group_key", sa.String(length=255), nullable=True),
        sa.Column("source_row", sa.Integer(), nullable=False),
        sa.Column("outcome", sa.String(length=20), nullable=False),
        _jsonb("issues", server_default=sa.text("'[]'::jsonb"), nullable=False),
        *_timestamps(),
        sa.CheckConstraint(
            _OUTCOME_CHECK,
            name=op.f("ck_import_row_result_outcome_allowed"),
        ),
        sa.ForeignKeyConstraint(
            ["batch_id"],
            ["import_batch.id"],
            name=op.f("fk_import_row_result_batch_id_import_batch"),
        ),
        sa.ForeignKeyConstraint(
            ["document_result_id"],
            ["import_document_result.id"],
            name=op.f("fk_import_row_result_document_result_id_import_document_result"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_import_row_result")),
        sa.UniqueConstraint(
            "batch_id",
            "source_row",
            name="uq_import_row_result_batch_row",
        ),
    )
    op.create_index("ix_import_row_result_batch_id", "import_row_result", ["batch_id"])
    op.create_index(
        "ix_import_row_result_document_result_id",
        "import_row_result",
        ["document_result_id"],
    )

    op.create_table(
        "import_order_source",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("order_definition_key", sa.String(length=100), nullable=False),
        sa.Column(
            "normalised_source_reference",
            sa.String(length=255),
            nullable=False,
        ),
        sa.Column("sales_order_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("purchase_order_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("import_batch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "(sales_order_id IS NOT NULL) <> (purchase_order_id IS NOT NULL)",
            name=op.f("ck_import_order_source_one_order"),
        ),
        sa.ForeignKeyConstraint(
            ["sales_order_id"],
            ["sales_order.id"],
            name=op.f("fk_import_order_source_sales_order_id_sales_order"),
        ),
        sa.ForeignKeyConstraint(
            ["purchase_order_id"],
            ["purchase_order.id"],
            name=op.f("fk_import_order_source_purchase_order_id_purchase_order"),
        ),
        sa.ForeignKeyConstraint(
            ["import_batch_id"],
            ["import_batch.id"],
            name=op.f("fk_import_order_source_import_batch_id_import_batch"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_import_order_source")),
        sa.UniqueConstraint(
            "order_definition_key",
            "normalised_source_reference",
            name="uq_import_order_source_definition_reference",
        ),
    )
    op.create_index(
        "ix_import_order_source_import_batch_id",
        "import_order_source",
        ["import_batch_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_import_order_source_import_batch_id", table_name="import_order_source")
    op.drop_table("import_order_source")
    op.drop_index("ix_import_row_result_document_result_id", table_name="import_row_result")
    op.drop_index("ix_import_row_result_batch_id", table_name="import_row_result")
    op.drop_table("import_row_result")
    op.drop_index("ix_import_document_result_document_id", table_name="import_document_result")
    op.drop_index("ix_import_document_result_batch_id", table_name="import_document_result")
    op.drop_table("import_document_result")
