"""Document charges (feature 06C, X-28, ADR-0014).

Revision ID: 20261209_0021
Revises: 20261209_0020
Create Date: 2026-12-09

Adds ``charge_definition`` (unique immutable code, side/basis/applies-per
and account-role combination checks, rate >= 0, nullable default VAT code,
effective dates; master-data audit columns so records deactivate instead of
deleting, X-20) and the nullable ``charge_definition_id`` dimension on
``account_determination_rule`` (FK to ``charge_definition``, indexed), which
joins the active-rule scope unique index so a charge-scoped rule is its own
scope. Charge rules created against the new column are dropped with it on
downgrade.

The downgrade drops the FK/index/column, restores the pre-06C scope index
and drops ``charge_definition``.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261209_0021"
down_revision: str | None = "20261209_0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NULL_UUID = "'00000000-0000-0000-0000-000000000000'::uuid"
_SIDES_SQL = "'SALES', 'PURCHASE'"
_BASES_SQL = "'FLAT', 'WEIGHT', 'VOLUME'"
_APPLIES_SQL = "'ORDER', 'SHIPMENT', 'RECEIPT'"
_ROLES_SQL = "'PURCHASE_EXPENSE', 'FREIGHT_IN', 'SALES_REVENUE'"
_SIDE_APPLIES_SQL = (
    "(side = 'SALES' AND applies_per IN ('ORDER', 'SHIPMENT')) "
    "OR (side = 'PURCHASE' AND applies_per IN ('ORDER', 'RECEIPT'))"
)
_SIDE_ROLE_SQL = (
    "(side = 'PURCHASE' AND account_role IN ('PURCHASE_EXPENSE', 'FREIGHT_IN')) "
    "OR (side = 'SALES' AND account_role = 'SALES_REVENUE')"
)


def _create_scope_index(with_charge_dimension: bool) -> None:
    charge_clause = (
        f",\n            coalesce(charge_definition_id, {_NULL_UUID})"
        if with_charge_dimension
        else ""
    )
    op.execute(
        f"""
        CREATE UNIQUE INDEX uq_account_determination_rule_scope
        ON account_determination_rule (
            transaction_type,
            role,
            coalesce(warehouse_id, {_NULL_UUID}),
            coalesce(product_category_id, {_NULL_UUID}),
            coalesce(product_id, {_NULL_UUID}),
            coalesce(supplier_id, {_NULL_UUID}),
            coalesce(customer_id, {_NULL_UUID}),
            coalesce(customer_group_id, {_NULL_UUID}),
            coalesce(country, ''){charge_clause}
        )
        WHERE is_active
        """
    )


def upgrade() -> None:
    op.create_table(
        "charge_definition",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("side", sa.String(length=10), nullable=False),
        sa.Column("basis", sa.String(length=10), nullable=False),
        sa.Column("applies_per", sa.String(length=10), nullable=False),
        sa.Column(
            "rate", sa.Numeric(precision=18, scale=4), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("vat_code_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("account_role", sa.String(length=30), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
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
        sa.CheckConstraint("version >= 1", name="ck_charge_definition_version_positive"),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name="ck_charge_definition_created_by_present"
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name="ck_charge_definition_updated_by_present"
        ),
        sa.CheckConstraint(
            "length(btrim(code)) BETWEEN 1 AND 30", name="ck_charge_definition_code_present"
        ),
        sa.CheckConstraint("code = upper(code)", name="ck_charge_definition_code_uppercase"),
        sa.CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 500",
            name="ck_charge_definition_description_present",
        ),
        sa.CheckConstraint(f"side IN ({_SIDES_SQL})", name="ck_charge_definition_side_allowed"),
        sa.CheckConstraint(f"basis IN ({_BASES_SQL})", name="ck_charge_definition_basis_allowed"),
        sa.CheckConstraint(
            f"applies_per IN ({_APPLIES_SQL})", name="ck_charge_definition_applies_per_allowed"
        ),
        sa.CheckConstraint(
            _SIDE_APPLIES_SQL, name="ck_charge_definition_side_applies_per_consistent"
        ),
        sa.CheckConstraint(
            f"account_role IN ({_ROLES_SQL})", name="ck_charge_definition_account_role_allowed"
        ),
        sa.CheckConstraint(
            _SIDE_ROLE_SQL, name="ck_charge_definition_side_account_role_consistent"
        ),
        sa.CheckConstraint("rate >= 0", name="ck_charge_definition_rate_non_negative"),
        sa.CheckConstraint(
            "valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from",
            name="ck_charge_definition_validity_range_consistent",
        ),
        sa.ForeignKeyConstraint(
            ["vat_code_id"],
            ["vat_code.id"],
            name="fk_charge_definition_vat_code_id",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_charge_definition"),
        sa.UniqueConstraint("code", name="uq_charge_definition_code"),
    )
    op.create_index("ix_charge_definition_vat_code_id", "charge_definition", ["vat_code_id"])
    op.create_index("ix_charge_definition_side", "charge_definition", ["side"])
    op.create_index("ix_charge_definition_is_active", "charge_definition", ["is_active"])

    # The charge-definition dimension on the determination rule table.
    op.add_column(
        "account_determination_rule",
        sa.Column("charge_definition_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        "fk_adr_charge_definition_id_charge_definition",
        "account_determination_rule",
        "charge_definition",
        ["charge_definition_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_account_determination_rule_charge_definition_id",
        "account_determination_rule",
        ["charge_definition_id"],
    )
    op.drop_index("uq_account_determination_rule_scope", table_name="account_determination_rule")
    _create_scope_index(with_charge_dimension=True)


def downgrade() -> None:
    op.drop_index("uq_account_determination_rule_scope", table_name="account_determination_rule")
    _create_scope_index(with_charge_dimension=False)
    op.drop_index(
        "ix_account_determination_rule_charge_definition_id",
        table_name="account_determination_rule",
    )
    op.drop_constraint(
        "fk_adr_charge_definition_id_charge_definition",
        "account_determination_rule",
        type_="foreignkey",
    )
    op.drop_column("account_determination_rule", "charge_definition_id")
    op.drop_index("ix_charge_definition_is_active", table_name="charge_definition")
    op.drop_index("ix_charge_definition_side", table_name="charge_definition")
    op.drop_index("ix_charge_definition_vat_code_id", table_name="charge_definition")
    op.drop_table("charge_definition")
