"""Accounting dimensions (feature 06D, DIM-01..08, ADR-0019).

Revision ID: 20261209_0022
Revises: 20261209_0021
Create Date: 2026-12-09

Adds the dimension registry: ``dimension`` (unique uppercase code,
``required_for`` NONE/PL_ONLY/ALL, nullable dimension-level default value,
master-data audit columns so records deactivate instead of deleting) and
``dimension_value`` (code unique per dimension). The default-value FK is
added after both tables exist because the two tables reference each other.
``journal_line_dimension`` snapshots one posted journal line's value per
dimension with the resolution source; ``dimension_default`` holds
master-record defaults keyed by polymorphic (owner_type, owner_id) with no
FK to the owner tables — the registry service proves the owner exists.
The downgrade drops all four tables.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261209_0022"
down_revision: str | None = "20261209_0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_REQUIRED_FOR_SQL = "'NONE', 'PL_ONLY', 'ALL'"
_SOURCE_SQL = "'LINE', 'SOURCE_LINE', 'SOURCE_HEADER', 'MASTER', 'DEFAULT'"
_OWNER_SQL = "'customer', 'supplier', 'product', 'warehouse'"


def _master_columns() -> list[sa.Column]:
    return [
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column(
            "created_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column(
            "updated_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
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


def _master_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint("version >= 1", name=f"ck_{table}_version_positive"),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name=f"ck_{table}_created_by_present"),
        sa.CheckConstraint("length(btrim(updated_by)) > 0", name=f"ck_{table}_updated_by_present"),
    ]


def _timestamp_columns() -> list[sa.Column]:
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
        "dimension",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column(
            "required_for", sa.String(length=10), server_default=sa.text("'NONE'"), nullable=False
        ),
        sa.Column("default_value_id", postgresql.UUID(as_uuid=True), nullable=True),
        *_master_columns(),
        *_master_checks("dimension"),
        sa.CheckConstraint(
            "length(btrim(code)) BETWEEN 1 AND 30", name="ck_dimension_code_present"
        ),
        sa.CheckConstraint("code = upper(code)", name="ck_dimension_code_uppercase"),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 100", name="ck_dimension_name_present"
        ),
        sa.CheckConstraint(
            f"required_for IN ({_REQUIRED_FOR_SQL})", name="ck_dimension_required_for_allowed"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_dimension"),
        sa.UniqueConstraint("code", name="uq_dimension_code"),
    )
    op.create_table(
        "dimension_value",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("dimension_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        *_master_columns(),
        *_master_checks("dimension_value"),
        sa.CheckConstraint(
            "length(btrim(code)) BETWEEN 1 AND 30", name="ck_dimension_value_code_present"
        ),
        sa.CheckConstraint("code = upper(code)", name="ck_dimension_value_code_uppercase"),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 100", name="ck_dimension_value_name_present"
        ),
        sa.ForeignKeyConstraint(
            ["dimension_id"],
            ["dimension.id"],
            name="fk_dimension_value_dimension_id_dimension",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_dimension_value"),
        sa.UniqueConstraint("dimension_id", "code", name="uq_dimension_value_dimension_code"),
    )
    # The dimension default points back at dimension_value; both tables now exist.
    op.create_foreign_key(
        "fk_dimension_default_value_id_dimension_value",
        "dimension",
        "dimension_value",
        ["default_value_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_dimension_default_value_id", "dimension", ["default_value_id"])
    op.create_index("ix_dimension_is_active", "dimension", ["is_active"])
    op.create_index("ix_dimension_required_for", "dimension", ["required_for"])
    op.create_index("ix_dimension_value_dimension_id", "dimension_value", ["dimension_id"])
    op.create_index("ix_dimension_value_is_active", "dimension_value", ["is_active"])

    op.create_table(
        "journal_line_dimension",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("journal_line_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("dimension_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("value_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("dimension_code", sa.String(length=30), nullable=False),
        sa.Column("value_code", sa.String(length=30), nullable=False),
        sa.Column("source", sa.String(length=20), nullable=False),
        *_timestamp_columns(),
        sa.CheckConstraint(
            f"source IN ({_SOURCE_SQL})", name="ck_journal_line_dimension_source_allowed"
        ),
        sa.CheckConstraint(
            "length(btrim(dimension_code)) BETWEEN 1 AND 30",
            name="ck_journal_line_dimension_dimension_code_present",
        ),
        sa.CheckConstraint(
            "length(btrim(value_code)) BETWEEN 1 AND 30",
            name="ck_journal_line_dimension_value_code_present",
        ),
        sa.ForeignKeyConstraint(
            ["journal_line_id"],
            ["journal_line.id"],
            name="fk_journal_line_dimension_journal_line_id_journal_line",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["dimension_id"],
            ["dimension.id"],
            name="fk_journal_line_dimension_dimension_id_dimension",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["value_id"],
            ["dimension_value.id"],
            name="fk_journal_line_dimension_value_id_dimension_value",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_journal_line_dimension"),
        sa.UniqueConstraint(
            "journal_line_id", "dimension_id", name="uq_journal_line_dimension_line_dimension"
        ),
    )
    op.create_index(
        "ix_journal_line_dimension_journal_line_id", "journal_line_dimension", ["journal_line_id"]
    )
    op.create_index(
        "ix_journal_line_dimension_dimension_id", "journal_line_dimension", ["dimension_id"]
    )
    op.create_index("ix_journal_line_dimension_value_id", "journal_line_dimension", ["value_id"])
    op.create_index(
        "ix_journal_line_dimension_dimension_value",
        "journal_line_dimension",
        ["dimension_id", "value_id"],
    )

    op.create_table(
        "dimension_default",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("owner_type", sa.String(length=20), nullable=False),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("dimension_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("value_id", postgresql.UUID(as_uuid=True), nullable=False),
        *_timestamp_columns(),
        sa.CheckConstraint(
            f"owner_type IN ({_OWNER_SQL})", name="ck_dimension_default_owner_type_allowed"
        ),
        sa.ForeignKeyConstraint(
            ["dimension_id"],
            ["dimension.id"],
            name="fk_dimension_default_dimension_id_dimension",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["value_id"],
            ["dimension_value.id"],
            name="fk_dimension_default_value_id_dimension_value",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_dimension_default"),
        sa.UniqueConstraint(
            "owner_type", "owner_id", "dimension_id", name="uq_dimension_default_owner_dimension"
        ),
    )
    op.create_index("ix_dimension_default_owner", "dimension_default", ["owner_type", "owner_id"])
    op.create_index("ix_dimension_default_dimension_id", "dimension_default", ["dimension_id"])
    op.create_index("ix_dimension_default_row_value_id", "dimension_default", ["value_id"])


def downgrade() -> None:
    op.drop_index("ix_dimension_default_row_value_id", table_name="dimension_default")
    op.drop_index("ix_dimension_default_dimension_id", table_name="dimension_default")
    op.drop_index("ix_dimension_default_owner", table_name="dimension_default")
    op.drop_table("dimension_default")
    op.drop_index("ix_journal_line_dimension_dimension_value", table_name="journal_line_dimension")
    op.drop_index("ix_journal_line_dimension_value_id", table_name="journal_line_dimension")
    op.drop_index("ix_journal_line_dimension_dimension_id", table_name="journal_line_dimension")
    op.drop_index("ix_journal_line_dimension_journal_line_id", table_name="journal_line_dimension")
    op.drop_table("journal_line_dimension")
    op.drop_index("ix_dimension_value_is_active", table_name="dimension_value")
    op.drop_index("ix_dimension_value_dimension_id", table_name="dimension_value")
    op.drop_constraint(
        "fk_dimension_default_value_id_dimension_value", "dimension", type_="foreignkey"
    )
    op.drop_index("ix_dimension_required_for", table_name="dimension")
    op.drop_index("ix_dimension_is_active", table_name="dimension")
    op.drop_index("ix_dimension_default_value_id", table_name="dimension")
    op.drop_table("dimension_value")
    op.drop_table("dimension")
