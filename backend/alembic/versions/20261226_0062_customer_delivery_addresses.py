"""Feature 39 slice 1: saved customer delivery addresses (X-33, CDA-02, CDA-03).

Revision ID: 20261226_0062
Revises: 20261226_0053
Create Date: 2026-12-26

Creates ``customer_delivery_address`` and gives every existing customer one
default address, ``MAIN``, marked the same as billing, so new orders keep
defaulting to the customer's address. Orders are not touched. The downgrade
drops the table and with it any saved delivery addresses.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261226_0062"
down_revision: str | None = "20261226_0053"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "customer_delivery_address"

_CHECKS: tuple[tuple[str, str], ...] = (
    ("version_positive", "version >= 1"),
    ("created_by_present", "length(btrim(created_by)) > 0"),
    ("updated_by_present", "length(btrim(updated_by)) > 0"),
    ("code_present", "length(btrim(code)) BETWEEN 1 AND 30"),
    ("code_uppercase", "code = upper(code)"),
    ("name_present", "length(btrim(name)) BETWEEN 1 AND 200"),
    ("default_is_active", "is_active OR NOT is_default"),
    (
        "same_as_billing_has_no_address",
        "NOT same_as_billing OR (address_line1 IS NULL AND address_line2 IS NULL "
        "AND city IS NULL AND county IS NULL AND postcode IS NULL AND country_code IS NULL)",
    ),
    ("own_address_has_line1", "same_as_billing OR address_line1 IS NOT NULL"),
    (
        "address_line1_present",
        "address_line1 IS NULL OR length(btrim(address_line1)) BETWEEN 1 AND 200",
    ),
    (
        "address_line2_present",
        "address_line2 IS NULL OR length(btrim(address_line2)) BETWEEN 1 AND 200",
    ),
    ("city_present", "city IS NULL OR length(btrim(city)) BETWEEN 1 AND 100"),
    ("county_present", "county IS NULL OR length(btrim(county)) BETWEEN 1 AND 100"),
    ("postcode_present", "postcode IS NULL OR length(btrim(postcode)) BETWEEN 1 AND 20"),
    (
        "country_code_format",
        "country_code IS NULL OR (length(country_code) = 2 AND country_code = upper(country_code))",
    ),
)


def upgrade() -> None:
    op.create_table(
        _TABLE,
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("customer_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("same_as_billing", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("is_default", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("address_line1", sa.String(length=200), nullable=True),
        sa.Column("address_line2", sa.String(length=200), nullable=True),
        sa.Column("city", sa.String(length=100), nullable=True),
        sa.Column("county", sa.String(length=100), nullable=True),
        sa.Column("postcode", sa.String(length=20), nullable=True),
        sa.Column("country_code", sa.String(length=2), nullable=True),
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
        *(
            sa.CheckConstraint(condition, name=op.f(f"ck_{_TABLE}_{name}"))
            for name, condition in _CHECKS
        ),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customer.id"],
            name=op.f("fk_customer_delivery_address_customer_id_customer"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_customer_delivery_address")),
        sa.UniqueConstraint(
            "customer_id", "code", name="uq_customer_delivery_address_customer_code"
        ),
    )
    op.create_index(
        "uq_customer_delivery_address_default",
        _TABLE,
        ["customer_id"],
        unique=True,
        postgresql_where=sa.text("is_default"),
    )
    op.execute(
        "INSERT INTO customer_delivery_address "
        "(id, customer_id, code, name, same_as_billing, is_default) "
        "SELECT gen_random_uuid(), id, 'MAIN', 'Main address', true, true FROM customer"
    )


def downgrade() -> None:
    op.drop_index("uq_customer_delivery_address_default", table_name=_TABLE)
    op.drop_table(_TABLE)
