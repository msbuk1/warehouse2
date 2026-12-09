"""GL account determination (feature 06A, GLD-01..GLD-12).

Revision ID: 20261209_0019
Revises: 20261209_0018
Create Date: 2026-12-09

Adds ``account_determination_rule`` (central rule table, ADR-0010) with
nullable dimension FKs (warehouse, product category, product, supplier,
customer, customer group, country), an expression unique index on
(transaction type, role, scope) over active rows so a scope carries one
competing override, and company-default ``GENERIC`` rows seeded for the
canonical system accounts. ``CompanyAccountingSetting`` gains the
company-level ``grni_account_id`` / ``vat_clearing_account_id`` /
``year_end_clearing_account_id`` accounts (GLD-06, GLD-07) and the
payment-run origin fields (X-35). ``journal_entry`` gains the resolved
``determination_rule_id`` and ``determination_trace`` snapshot (GLD-09).

The ``charge_definition_id`` dimension is NOT added here; feature 06C adds
it in its own migration and the dimension registry stays open for it.

The downgrade drops everything added here. Seeded GENERIC rules and the
settings account assignments disappear with the table/columns.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261209_0019"
down_revision: str | None = "20261209_0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NULL_UUID = "'00000000-0000-0000-0000-000000000000'::uuid"

_ROLES_SQL = (
    "'INVENTORY', 'COGS', 'SALES_REVENUE', 'SALES_RETURNS', 'PURCHASE_EXPENSE', "
    "'PURCHASE_RETURNS', 'GRNI', 'PURCHASE_PRICE_VARIANCE', "
    "'STOCK_ADJUSTMENT_EXPENSE', 'AR_CONTROL', 'AP_CONTROL', 'VAT_OUTPUT', "
    "'VAT_INPUT', 'VAT_CLEARING', 'YEAR_END_CLEARING', 'BANK_CHARGES', "
    "'INTEREST', 'WRITE_OFF', 'FREIGHT_IN', 'FREIGHT_OUT'"
)
_TRANSACTION_TYPES_SQL = (
    "'GENERIC', 'GOODS_RECEIPT', 'SHIPMENT', 'STOCK_ADJUSTMENT', "
    "'PURCHASE_INVOICE', 'SALES_INVOICE', 'PAYMENT', 'MANUAL_JOURNAL'"
)


def upgrade() -> None:
    op.create_table(
        "account_determination_rule",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("transaction_type", sa.String(length=30), nullable=False),
        sa.Column("role", sa.String(length=40), nullable=False),
        sa.Column("warehouse_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("product_category_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("supplier_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("customer_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("customer_group_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("country", sa.String(length=3), nullable=True),
        sa.Column("account_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("priority", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
        sa.Column("notes", sa.String(length=500), nullable=True),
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
        sa.CheckConstraint(
            f"transaction_type IN ({_TRANSACTION_TYPES_SQL})",
            name="ck_account_determination_rule_transaction_type_allowed",
        ),
        sa.CheckConstraint(
            f"role IN ({_ROLES_SQL})",
            name="ck_account_determination_rule_role_allowed",
        ),
        sa.CheckConstraint(
            "valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from",
            name="ck_account_determination_rule_validity_range_consistent",
        ),
        sa.CheckConstraint(
            "country IS NULL OR (length(country) BETWEEN 2 AND 3 AND country = upper(country))",
            name="ck_account_determination_rule_country_format",
        ),
        sa.CheckConstraint(
            "notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND 500",
            name="ck_account_determination_rule_notes_present",
        ),
        sa.CheckConstraint("version >= 1", name="ck_account_determination_rule_version_positive"),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0",
            name="ck_account_determination_rule_created_by_present",
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0",
            name="ck_account_determination_rule_updated_by_present",
        ),
        sa.ForeignKeyConstraint(
            ["warehouse_id"],
            ["warehouse.id"],
            name="fk_adr_warehouse_id_warehouse",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_category_id"],
            ["product_category.id"],
            name="fk_adr_product_category_id_product_category",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_adr_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["supplier.id"],
            name="fk_adr_supplier_id_supplier",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customer.id"],
            name="fk_adr_customer_id_customer",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["customer_group_id"],
            ["customer_group.id"],
            name="fk_adr_customer_group_id_customer_group",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["account_id"],
            ["account.id"],
            name="fk_adr_account_id_account",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_account_determination_rule"),
    )
    op.execute(
        """
        CREATE UNIQUE INDEX uq_account_determination_rule_scope
        ON account_determination_rule (
            transaction_type,
            role,
            coalesce(warehouse_id, '00000000-0000-0000-0000-000000000000'::uuid),
            coalesce(product_category_id, '00000000-0000-0000-0000-000000000000'::uuid),
            coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid),
            coalesce(supplier_id, '00000000-0000-0000-0000-000000000000'::uuid),
            coalesce(customer_id, '00000000-0000-0000-0000-000000000000'::uuid),
            coalesce(customer_group_id, '00000000-0000-0000-0000-000000000000'::uuid),
            coalesce(country, '')
        )
        WHERE is_active
        """
    )
    op.create_index(
        "ix_account_determination_rule_role_type_active_from",
        "account_determination_rule",
        ["role", "transaction_type", "is_active", "valid_from"],
    )
    for column in (
        "warehouse_id",
        "product_category_id",
        "product_id",
        "supplier_id",
        "customer_id",
        "customer_group_id",
        "account_id",
    ):
        op.create_index(
            f"ix_account_determination_rule_{column}",
            "account_determination_rule",
            [column],
        )

    # Company defaults: GENERIC rows resolving to the canonical system
    # accounts (R2R-01). GRNI, VAT clearing and year-end clearing are
    # settings, not rules, so they are not seeded here.
    op.execute(
        """
        INSERT INTO account_determination_rule (
            id, transaction_type, role, account_id, priority, is_active,
            version, created_by, updated_by
        )
        VALUES
            (gen_random_uuid(), 'GENERIC', 'INVENTORY',
             (SELECT id FROM account WHERE code = '1300'), 0, true, 1, 'system', 'system'),
            (gen_random_uuid(), 'GENERIC', 'COGS',
             (SELECT id FROM account WHERE code = '5100'), 0, true, 1, 'system', 'system'),
            (gen_random_uuid(), 'GENERIC', 'SALES_REVENUE',
             (SELECT id FROM account WHERE code = '4100'), 0, true, 1, 'system', 'system'),
            (gen_random_uuid(), 'GENERIC', 'AR_CONTROL',
             (SELECT id FROM account WHERE code = '1200'), 0, true, 1, 'system', 'system'),
            (gen_random_uuid(), 'GENERIC', 'AP_CONTROL',
             (SELECT id FROM account WHERE code = '2100'), 0, true, 1, 'system', 'system'),
            (gen_random_uuid(), 'GENERIC', 'VAT_OUTPUT',
             (SELECT id FROM account WHERE code = '2200'), 0, true, 1, 'system', 'system'),
            (gen_random_uuid(), 'GENERIC', 'VAT_INPUT',
             (SELECT id FROM account WHERE code = '2300'), 0, true, 1, 'system', 'system'),
            (gen_random_uuid(), 'GENERIC', 'PURCHASE_PRICE_VARIANCE',
             (SELECT id FROM account WHERE code = '5150'), 0, true, 1, 'system', 'system')
        """
    )

    # Company settings: company-level determination accounts + payment origin.
    for column in (
        "grni_account_id",
        "vat_clearing_account_id",
        "year_end_clearing_account_id",
    ):
        op.add_column(
            "company_accounting_setting",
            sa.Column(column, postgresql.UUID(as_uuid=True), nullable=True),
        )
        op.create_foreign_key(
            f"fk_cas_{column}_account",
            "company_accounting_setting",
            "account",
            [column],
            ["id"],
            ondelete="RESTRICT",
        )
        op.create_index(f"ix_cas_{column}", "company_accounting_setting", [column])
    op.add_column(
        "company_accounting_setting",
        sa.Column("payment_run_sun", sa.String(length=10), nullable=True),
    )
    op.add_column(
        "company_accounting_setting",
        sa.Column("originating_sort_code", sa.String(length=20), nullable=True),
    )
    op.add_column(
        "company_accounting_setting",
        sa.Column("originating_account_number", sa.String(length=30), nullable=True),
    )
    op.create_check_constraint(
        "ck_company_accounting_setting_payment_run_sun_present",
        "company_accounting_setting",
        "payment_run_sun IS NULL OR length(btrim(payment_run_sun)) BETWEEN 1 AND 10",
    )
    op.create_check_constraint(
        "ck_company_accounting_setting_originating_sort_code_present",
        "company_accounting_setting",
        "originating_sort_code IS NULL OR length(btrim(originating_sort_code)) BETWEEN 1 AND 20",
    )
    op.create_check_constraint(
        "ck_company_accounting_setting_orig_acct_number_present",
        "company_accounting_setting",
        "originating_account_number IS NULL "
        "OR length(btrim(originating_account_number)) BETWEEN 1 AND 30",
    )
    # GRNI (2150) and Year-End Clearing (3900) have canonical system accounts;
    # VAT clearing has none seeded — the accountant picks one in settings.
    op.execute(
        """
        UPDATE company_accounting_setting
        SET grni_account_id = (SELECT id FROM account WHERE code = '2150'),
            year_end_clearing_account_id = (SELECT id FROM account WHERE code = '3900')
        WHERE id = 1
        """
    )

    # Journal snapshot (GLD-09).
    op.add_column(
        "journal_entry",
        sa.Column("determination_rule_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column(
        "journal_entry", sa.Column("determination_trace", postgresql.JSONB(), nullable=True)
    )
    op.create_foreign_key(
        "fk_journal_entry_det_rule_adr",
        "journal_entry",
        "account_determination_rule",
        ["determination_rule_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_journal_entry_determination_rule_id", "journal_entry", ["determination_rule_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_journal_entry_determination_rule_id", table_name="journal_entry")
    op.drop_constraint(
        "fk_journal_entry_det_rule_adr",
        "journal_entry",
        type_="foreignkey",
    )
    op.drop_column("journal_entry", "determination_trace")
    op.drop_column("journal_entry", "determination_rule_id")

    op.drop_constraint(
        "ck_company_accounting_setting_orig_acct_number_present",
        "company_accounting_setting",
        type_="check",
    )
    op.drop_constraint(
        "ck_company_accounting_setting_originating_sort_code_present",
        "company_accounting_setting",
        type_="check",
    )
    op.drop_constraint(
        "ck_company_accounting_setting_payment_run_sun_present",
        "company_accounting_setting",
        type_="check",
    )
    op.drop_column("company_accounting_setting", "originating_account_number")
    op.drop_column("company_accounting_setting", "originating_sort_code")
    op.drop_column("company_accounting_setting", "payment_run_sun")
    for column in (
        "year_end_clearing_account_id",
        "vat_clearing_account_id",
        "grni_account_id",
    ):
        op.drop_index(f"ix_cas_{column}", table_name="company_accounting_setting")
        op.drop_constraint(
            f"fk_cas_{column}_account",
            "company_accounting_setting",
            type_="foreignkey",
        )
        op.drop_column("company_accounting_setting", column)

    for column in (
        "account_id",
        "customer_group_id",
        "customer_id",
        "supplier_id",
        "product_id",
        "product_category_id",
        "warehouse_id",
    ):
        op.drop_index(
            f"ix_account_determination_rule_{column}", table_name="account_determination_rule"
        )
    op.drop_index(
        "ix_account_determination_rule_role_type_active_from",
        table_name="account_determination_rule",
    )
    op.drop_index("uq_account_determination_rule_scope", table_name="account_determination_rule")
    op.drop_table("account_determination_rule")
