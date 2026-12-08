"""Ledger core: accounts, journals, fiscal calendar and VAT (R2R-01..09, feature 06).

Revision ID: 20261208_0017
Revises: 20261208_0016
Create Date: 2026-12-08

Adds ``account``, ``fiscal_year``, ``accounting_period``,
``company_accounting_setting``, ``journal_entry``, ``journal_line``,
``vat_code`` and ``vat_rate``. All eight tables are new and therefore empty,
so foreign keys and checks are added inside ``CREATE TABLE`` and validated
immediately; indexes are likewise created normally (the concurrent-index
rule applies to indexes on populated tables). Every foreign key has a
supporting index.

Seed data rides with the tables (the downgrade drops both): the 12 system
accounts of R2R-01, the five static VAT codes of R2R-38 (no rates; rates are
entered via the API) and the default company accounting setting
(start month April, AP cutoff 5 days). Money columns are NUMERIC(18,4).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261208_0017"
down_revision: str | None = "20261208_0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _id_column() -> sa.Column:
    return sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False)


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
        *_timestamps(),
    ]


def _master_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint("version >= 1", name=f"ck_{table}_version_positive"),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name=f"ck_{table}_created_by_present"),
        sa.CheckConstraint("length(btrim(updated_by)) > 0", name=f"ck_{table}_updated_by_present"),
    ]


def _actor_columns() -> list[sa.Column]:
    return [
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column(
            "updated_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        *_timestamps(),
    ]


def _actor_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint("version >= 1", name=f"ck_{table}_version_positive"),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name=f"ck_{table}_created_by_present"),
        sa.CheckConstraint("length(btrim(updated_by)) > 0", name=f"ck_{table}_updated_by_present"),
    ]


def upgrade() -> None:
    op.create_table(
        "account",
        _id_column(),
        sa.Column("code", sa.String(length=20), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("account_type", sa.String(length=20), nullable=False),
        sa.Column("parent_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("is_header", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("is_control", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("is_system", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        *_master_columns(),
        *_master_checks("account"),
        sa.CheckConstraint("length(btrim(code)) BETWEEN 1 AND 20", name="ck_account_code_present"),
        sa.CheckConstraint("code = upper(code)", name="ck_account_code_uppercase"),
        sa.CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="ck_account_name_present"),
        sa.CheckConstraint(
            "account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE')",
            name="ck_account_account_type_allowed",
        ),
        sa.CheckConstraint(
            "parent_id IS NULL OR parent_id <> id", name="ck_account_parent_not_self"
        ),
        sa.ForeignKeyConstraint(
            ["parent_id"], ["account.id"], name="fk_account_parent_id_account", ondelete="RESTRICT"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_account"),
        sa.UniqueConstraint("code", name="uq_account_code"),
    )
    op.create_index("ix_account_parent_id", "account", ["parent_id"])
    op.create_index("ix_account_account_type", "account", ["account_type"])

    op.create_table(
        "fiscal_year",
        _id_column(),
        sa.Column("name", sa.String(length=100), nullable=True),
        sa.Column("start_month", sa.Integer(), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(length=20), server_default=sa.text("'OPEN'"), nullable=False),
        sa.Column("closed_by", sa.String(length=100), nullable=True),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        *_actor_columns(),
        *_actor_checks("fiscal_year"),
        sa.CheckConstraint("start_month BETWEEN 1 AND 12", name="ck_fiscal_year_start_month_range"),
        sa.CheckConstraint("end_date >= start_date", name="ck_fiscal_year_date_range_consistent"),
        sa.CheckConstraint("status IN ('OPEN', 'CLOSED')", name="ck_fiscal_year_status_allowed"),
        sa.CheckConstraint(
            "name IS NULL OR length(btrim(name)) BETWEEN 1 AND 100",
            name="ck_fiscal_year_name_present",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_fiscal_year"),
    )
    op.create_index("ix_fiscal_year_start_date", "fiscal_year", ["start_date"])
    op.create_index("ix_fiscal_year_end_date", "fiscal_year", ["end_date"])

    op.create_table(
        "accounting_period",
        _id_column(),
        sa.Column("fiscal_year_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("period_number", sa.Integer(), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(length=20), server_default=sa.text("'OPEN'"), nullable=False),
        sa.Column("ar_cutoff_date", sa.Date(), nullable=False),
        sa.Column("ap_cutoff_date", sa.Date(), nullable=False),
        sa.Column("closed_by", sa.String(length=100), nullable=True),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reopened_by", sa.String(length=100), nullable=True),
        sa.Column("reopened_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reopen_reason", sa.String(length=255), nullable=True),
        *_actor_columns(),
        *_actor_checks("accounting_period"),
        sa.CheckConstraint(
            "period_number BETWEEN 1 AND 12", name="ck_accounting_period_period_number_range"
        ),
        sa.CheckConstraint(
            "end_date >= start_date", name="ck_accounting_period_date_range_consistent"
        ),
        sa.CheckConstraint(
            "status IN ('OPEN', 'CLOSED')", name="ck_accounting_period_status_allowed"
        ),
        sa.CheckConstraint(
            "ar_cutoff_date = end_date", name="ck_accounting_period_ar_cutoff_is_period_end"
        ),
        sa.CheckConstraint(
            "ap_cutoff_date >= end_date", name="ck_accounting_period_ap_cutoff_not_before_end"
        ),
        sa.ForeignKeyConstraint(
            ["fiscal_year_id"],
            ["fiscal_year.id"],
            name="fk_accounting_period_fiscal_year_id_fiscal_year",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_accounting_period"),
        sa.UniqueConstraint("fiscal_year_id", "period_number", name="uq_accounting_period_number"),
    )
    op.create_index("ix_accounting_period_fiscal_year_id", "accounting_period", ["fiscal_year_id"])
    op.create_index(
        "ix_accounting_period_start_end", "accounting_period", ["start_date", "end_date"]
    )

    op.create_table(
        "company_accounting_setting",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column(
            "fiscal_year_start_month", sa.Integer(), server_default=sa.text("4"), nullable=False
        ),
        sa.Column("ap_cutoff_days", sa.Integer(), server_default=sa.text("5"), nullable=False),
        *_actor_columns(),
        *_actor_checks("company_accounting_setting"),
        sa.CheckConstraint("id = 1", name="ck_company_accounting_setting_singleton_row"),
        sa.CheckConstraint(
            "fiscal_year_start_month BETWEEN 1 AND 12",
            name="ck_company_accounting_setting_start_month_range",
        ),
        sa.CheckConstraint(
            "ap_cutoff_days >= 0",
            name="ck_company_accounting_setting_ap_cutoff_days_non_negative",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_company_accounting_setting"),
    )

    op.create_table(
        "journal_entry",
        _id_column(),
        sa.Column("journal_number", sa.String(length=30), nullable=True),
        sa.Column("document_date", sa.Date(), nullable=False),
        sa.Column("accounting_date", sa.Date(), nullable=False),
        sa.Column("description", sa.String(length=255), nullable=True),
        sa.Column(
            "status", sa.String(length=20), server_default=sa.text("'POSTED'"), nullable=False
        ),
        sa.Column("is_closing", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("closing_fiscal_year_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("reverses_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("reversed_by_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("source_type", sa.String(length=100), nullable=True),
        sa.Column("source_id", sa.String(length=100), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "status IN ('POSTED', 'REVERSED')", name="ck_journal_entry_status_allowed"
        ),
        sa.CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 255",
            name="ck_journal_entry_description_present",
        ),
        sa.CheckConstraint(
            "(source_type IS NULL AND source_id IS NULL) "
            "OR (length(btrim(source_type)) BETWEEN 1 AND 100 "
            "AND length(btrim(source_id)) BETWEEN 1 AND 100)",
            name="ck_journal_entry_source_consistent",
        ),
        sa.CheckConstraint(
            "is_closing = false OR closing_fiscal_year_id IS NOT NULL",
            name="ck_journal_entry_closing_year_present",
        ),
        sa.CheckConstraint("version >= 1", name="ck_journal_entry_version_positive"),
        sa.ForeignKeyConstraint(
            ["closing_fiscal_year_id"],
            ["fiscal_year.id"],
            name="fk_journal_entry_closing_fiscal_year_id_fiscal_year",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["reverses_id"],
            ["journal_entry.id"],
            name="fk_journal_entry_reverses_id_journal_entry",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["reversed_by_id"],
            ["journal_entry.id"],
            name="fk_journal_entry_reversed_by_id_journal_entry",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["app_user.id"],
            name="fk_journal_entry_created_by_app_user",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_journal_entry"),
        sa.UniqueConstraint("journal_number", name="uq_journal_entry_journal_number"),
    )
    op.create_index(
        "uq_journal_entry_source",
        "journal_entry",
        ["source_type", "source_id"],
        unique=True,
        postgresql_where=sa.text("source_type IS NOT NULL"),
    )
    op.create_index("ix_journal_entry_accounting_date", "journal_entry", ["accounting_date"])
    op.create_index("ix_journal_entry_document_date", "journal_entry", ["document_date"])
    op.create_index("ix_journal_entry_status", "journal_entry", ["status"])
    op.create_index(
        "ix_journal_entry_closing_fiscal_year_id", "journal_entry", ["closing_fiscal_year_id"]
    )
    op.create_index("ix_journal_entry_reverses_id", "journal_entry", ["reverses_id"])
    op.create_index("ix_journal_entry_reversed_by_id", "journal_entry", ["reversed_by_id"])
    op.create_index("ix_journal_entry_created_by", "journal_entry", ["created_by"])

    op.create_table(
        "journal_line",
        _id_column(),
        sa.Column("journal_entry_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("line_number", sa.Integer(), nullable=False),
        sa.Column("account_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "debit",
            sa.Numeric(precision=18, scale=4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column(
            "credit",
            sa.Numeric(precision=18, scale=4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("description", sa.String(length=255), nullable=True),
        *_timestamps(),
        sa.CheckConstraint("line_number >= 1", name="ck_journal_line_line_number_positive"),
        sa.CheckConstraint("debit >= 0", name="ck_journal_line_debit_non_negative"),
        sa.CheckConstraint("credit >= 0", name="ck_journal_line_credit_non_negative"),
        sa.CheckConstraint(
            "(debit > 0 AND credit = 0) OR (debit = 0 AND credit > 0)",
            name="ck_journal_line_exactly_one_side_positive",
        ),
        sa.CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 255",
            name="ck_journal_line_description_present",
        ),
        sa.ForeignKeyConstraint(
            ["journal_entry_id"],
            ["journal_entry.id"],
            name="fk_journal_line_journal_entry_id_journal_entry",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["account_id"],
            ["account.id"],
            name="fk_journal_line_account_id_account",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_journal_line"),
        sa.UniqueConstraint("journal_entry_id", "line_number", name="uq_journal_line_number"),
    )
    op.create_index("ix_journal_line_journal_entry_id", "journal_line", ["journal_entry_id"])
    op.create_index("ix_journal_line_account_id", "journal_line", ["account_id"])

    op.create_table(
        "vat_code",
        _id_column(),
        sa.Column("code", sa.String(length=20), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("category", sa.String(length=20), nullable=False),
        sa.Column("output_account_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("input_account_id", postgresql.UUID(as_uuid=True), nullable=True),
        *_master_columns(),
        *_master_checks("vat_code"),
        sa.CheckConstraint("length(btrim(code)) BETWEEN 1 AND 20", name="ck_vat_code_code_present"),
        sa.CheckConstraint("code = upper(code)", name="ck_vat_code_code_uppercase"),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 100", name="ck_vat_code_name_present"
        ),
        sa.CheckConstraint(
            "category IN ('standard', 'reduced', 'zero', 'exempt', 'outside-scope')",
            name="ck_vat_code_category_allowed",
        ),
        sa.ForeignKeyConstraint(
            ["output_account_id"],
            ["account.id"],
            name="fk_vat_code_output_account_id_account",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["input_account_id"],
            ["account.id"],
            name="fk_vat_code_input_account_id_account",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_vat_code"),
        sa.UniqueConstraint("code", name="uq_vat_code_code"),
    )
    op.create_index("ix_vat_code_output_account_id", "vat_code", ["output_account_id"])
    op.create_index("ix_vat_code_input_account_id", "vat_code", ["input_account_id"])

    op.create_table(
        "vat_rate",
        _id_column(),
        sa.Column("vat_code_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "rate_pct",
            sa.Numeric(precision=18, scale=4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
        sa.Column(
            "created_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column(
            "updated_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        *_timestamps(),
        sa.CheckConstraint("rate_pct >= 0", name="ck_vat_rate_rate_non_negative"),
        sa.CheckConstraint(
            "valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from",
            name="ck_vat_rate_validity_range_consistent",
        ),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name="ck_vat_rate_created_by_present"),
        sa.CheckConstraint("length(btrim(updated_by)) > 0", name="ck_vat_rate_updated_by_present"),
        sa.ForeignKeyConstraint(
            ["vat_code_id"],
            ["vat_code.id"],
            name="fk_vat_rate_vat_code_id_vat_code",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_vat_rate"),
    )
    op.create_index("ix_vat_rate_vat_code_id", "vat_rate", ["vat_code_id"])
    op.create_index("ix_vat_rate_valid_from", "vat_rate", ["valid_from"])

    # Seed data (R2R-01 system accounts, R2R-38 VAT codes, default settings).
    op.execute(
        """
        INSERT INTO account (id, code, name, account_type, is_control, is_system)
        VALUES
            (gen_random_uuid(), '1100', 'Cash at Bank', 'ASSET', false, true),
            (gen_random_uuid(), '1200', 'Accounts Receivable', 'ASSET', true, true),
            (gen_random_uuid(), '1300', 'Inventory', 'ASSET', true, true),
            (gen_random_uuid(), '2100', 'Accounts Payable', 'LIABILITY', true, true),
            (gen_random_uuid(), '2150', 'GRNI', 'LIABILITY', true, true),
            (gen_random_uuid(), '2200', 'VAT Output', 'LIABILITY', false, true),
            (gen_random_uuid(), '2300', 'VAT Input', 'ASSET', false, true),
            (gen_random_uuid(), '3200', 'Retained Earnings', 'EQUITY', false, true),
            (gen_random_uuid(), '3900', 'Year-End Clearing', 'EQUITY', false, true),
            (gen_random_uuid(), '4100', 'Sales Revenue', 'REVENUE', false, true),
            (gen_random_uuid(), '5100', 'COGS', 'EXPENSE', false, true),
            (gen_random_uuid(), '5150', 'PPV', 'EXPENSE', false, true)
        """
    )
    op.execute(
        """
        INSERT INTO vat_code (id, code, name, category)
        VALUES
            (gen_random_uuid(), 'STANDARD', 'Standard', 'standard'),
            (gen_random_uuid(), 'REDUCED', 'Reduced', 'reduced'),
            (gen_random_uuid(), 'ZERO', 'Zero', 'zero'),
            (gen_random_uuid(), 'EXEMPT', 'Exempt', 'exempt'),
            (gen_random_uuid(), 'OUTSIDE', 'Outside Scope', 'outside-scope')
        """
    )
    op.execute(
        "INSERT INTO company_accounting_setting (id, fiscal_year_start_month, ap_cutoff_days) "
        "VALUES (1, 4, 5)"
    )


def downgrade() -> None:
    op.drop_table("vat_rate")
    op.drop_table("vat_code")
    op.drop_table("journal_line")
    op.drop_table("journal_entry")
    op.drop_table("company_accounting_setting")
    op.drop_table("accounting_period")
    op.drop_table("fiscal_year")
    op.drop_table("account")
