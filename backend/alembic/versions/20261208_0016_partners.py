"""Supplier and customer master data (P2P-01, O2C-02, X-16, X-20, R2R-28, feature 05).

Revision ID: 20261208_0016
Revises: 20261208_0015
Create Date: 2026-12-08

Adds ``payment_term``, ``customer_group``, ``supplier``,
``supplier_bank_details`` and ``customer``. All five tables are new and
therefore empty, so foreign keys and checks are added inside ``CREATE
TABLE`` and validated immediately; indexes are likewise created normally
because there is no existing table to lock (the concurrent-index rule
applies to indexes added to populated tables). Every foreign key has a
supporting index, either directly or as the leftmost column of a unique
constraint.

Bank-detail columns are TEXT holding field-cipher tokens; a check on each
column refuses any value that is not an ``enc:v1:`` token, so plaintext
cannot be stored even by a defective writer. The downgrade drops the
five tables in dependency order.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261208_0016"
down_revision: str | None = "20261208_0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _master_data_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint("version >= 1", name=f"ck_{table}_version_positive"),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name=f"ck_{table}_created_by_present"),
        sa.CheckConstraint("length(btrim(updated_by)) > 0", name=f"ck_{table}_updated_by_present"),
    ]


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


def _id_column() -> sa.Column:
    return sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False)


def _partner_text_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint(
            "vat_registration_number IS NULL "
            "OR length(btrim(vat_registration_number)) BETWEEN 1 AND 50",
            name=f"ck_{table}_vat_registration_number_present",
        ),
        sa.CheckConstraint(
            "tax_status IS NULL OR length(btrim(tax_status)) BETWEEN 1 AND 50",
            name=f"ck_{table}_tax_status_present",
        ),
        sa.CheckConstraint(
            "length(currency) = 3 AND currency = upper(currency)",
            name=f"ck_{table}_currency_code",
        ),
        sa.CheckConstraint(
            "email IS NULL OR length(btrim(email)) BETWEEN 1 AND 255",
            name=f"ck_{table}_email_present",
        ),
        sa.CheckConstraint(
            "phone IS NULL OR length(btrim(phone)) BETWEEN 1 AND 50",
            name=f"ck_{table}_phone_present",
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "payment_term",
        _id_column(),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("days", sa.Integer(), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
        *_master_columns(),
        *_master_data_checks("payment_term"),
        sa.CheckConstraint(
            "length(btrim(code)) BETWEEN 1 AND 30", name="ck_payment_term_code_present"
        ),
        sa.CheckConstraint("code = upper(code)", name="ck_payment_term_code_uppercase"),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 200", name="ck_payment_term_name_present"
        ),
        sa.CheckConstraint("days > 0", name="ck_payment_term_days_positive"),
        sa.CheckConstraint(
            "valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from",
            name="ck_payment_term_validity_range_consistent",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_payment_term"),
        sa.UniqueConstraint("code", name="uq_payment_term_code"),
    )

    op.create_table(
        "customer_group",
        _id_column(),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        *_master_columns(),
        *_master_data_checks("customer_group"),
        sa.CheckConstraint(
            "length(btrim(code)) BETWEEN 1 AND 30", name="ck_customer_group_code_present"
        ),
        sa.CheckConstraint("code = upper(code)", name="ck_customer_group_code_uppercase"),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 200", name="ck_customer_group_name_present"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_customer_group"),
        sa.UniqueConstraint("code", name="uq_customer_group_code"),
    )

    op.create_table(
        "supplier",
        _id_column(),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("payment_term_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("vat_registration_number", sa.String(length=50), nullable=True),
        sa.Column("tax_status", sa.String(length=50), nullable=True),
        sa.Column("currency", sa.String(length=3), server_default=sa.text("'GBP'"), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("phone", sa.String(length=50), nullable=True),
        sa.Column("lead_time_days", sa.Integer(), nullable=True),
        *_master_columns(),
        *_master_data_checks("supplier"),
        sa.CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="ck_supplier_code_present"),
        sa.CheckConstraint("code = upper(code)", name="ck_supplier_code_uppercase"),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 200", name="ck_supplier_name_present"
        ),
        *_partner_text_checks("supplier"),
        sa.CheckConstraint(
            "lead_time_days IS NULL OR lead_time_days >= 0",
            name="ck_supplier_lead_time_non_negative",
        ),
        sa.ForeignKeyConstraint(
            ["payment_term_id"],
            ["payment_term.id"],
            name="fk_supplier_payment_term_id_payment_term",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_supplier"),
        sa.UniqueConstraint("code", name="uq_supplier_code"),
    )
    op.create_index("ix_supplier_payment_term_id", "supplier", ["payment_term_id"])

    op.create_table(
        "supplier_bank_details",
        _id_column(),
        sa.Column("supplier_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("account_name", sa.Text(), nullable=True),
        sa.Column("account_number", sa.Text(), nullable=True),
        sa.Column("sort_code", sa.Text(), nullable=True),
        sa.Column("iban", sa.Text(), nullable=True),
        sa.Column("swift_bic", sa.Text(), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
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
        sa.CheckConstraint("version >= 1", name="ck_supplier_bank_details_version_positive"),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name="ck_supplier_bank_details_created_by_present"
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name="ck_supplier_bank_details_updated_by_present"
        ),
        sa.CheckConstraint(
            "account_name IS NULL OR account_name LIKE 'enc:v1:%'",
            name="ck_supplier_bank_details_account_name_encrypted",
        ),
        sa.CheckConstraint(
            "account_number IS NULL OR account_number LIKE 'enc:v1:%'",
            name="ck_supplier_bank_details_account_number_encrypted",
        ),
        sa.CheckConstraint(
            "sort_code IS NULL OR sort_code LIKE 'enc:v1:%'",
            name="ck_supplier_bank_details_sort_code_encrypted",
        ),
        sa.CheckConstraint(
            "iban IS NULL OR iban LIKE 'enc:v1:%'",
            name="ck_supplier_bank_details_iban_encrypted",
        ),
        sa.CheckConstraint(
            "swift_bic IS NULL OR swift_bic LIKE 'enc:v1:%'",
            name="ck_supplier_bank_details_swift_bic_encrypted",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["supplier.id"],
            name="fk_supplier_bank_details_supplier_id_supplier",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_supplier_bank_details"),
        sa.UniqueConstraint("supplier_id", name="uq_supplier_bank_details_supplier_id"),
    )

    op.create_table(
        "customer",
        _id_column(),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("payment_term_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "credit_limit",
            sa.Numeric(precision=18, scale=4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("currency", sa.String(length=3), server_default=sa.text("'GBP'"), nullable=False),
        sa.Column("vat_registration_number", sa.String(length=50), nullable=True),
        sa.Column("tax_status", sa.String(length=50), nullable=True),
        sa.Column("customer_group_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("credit_hold", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("phone", sa.String(length=50), nullable=True),
        *_master_columns(),
        *_master_data_checks("customer"),
        sa.CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="ck_customer_code_present"),
        sa.CheckConstraint("code = upper(code)", name="ck_customer_code_uppercase"),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 200", name="ck_customer_name_present"
        ),
        sa.CheckConstraint("credit_limit >= 0", name="ck_customer_credit_limit_non_negative"),
        *_partner_text_checks("customer"),
        sa.ForeignKeyConstraint(
            ["payment_term_id"],
            ["payment_term.id"],
            name="fk_customer_payment_term_id_payment_term",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["customer_group_id"],
            ["customer_group.id"],
            name="fk_customer_customer_group_id_customer_group",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_customer"),
        sa.UniqueConstraint("code", name="uq_customer_code"),
    )
    op.create_index("ix_customer_payment_term_id", "customer", ["payment_term_id"])
    op.create_index("ix_customer_customer_group_id", "customer", ["customer_group_id"])
    op.create_index(
        "ix_customer_credit_hold",
        "customer",
        ["credit_hold"],
        postgresql_where=sa.text("credit_hold"),
    )


def downgrade() -> None:
    op.drop_table("supplier_bank_details")
    op.drop_table("customer")
    op.drop_table("supplier")
    op.drop_table("customer_group")
    op.drop_table("payment_term")
