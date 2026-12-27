"""Feature 32 slices 2+3: document currency and pricing (32B).

Revision ID: 20261227_0058
Revises: 20261226_0057
Create Date: 2026-12-27

Adds the three rate columns (``exchange_rate``, ``rate_source``,
``forward_contract_ref``) to all eight document headers, the base-currency
twin totals (31 columns: ``sales_return`` carries no totals of its own, so it
takes only the rate columns — see the PR note), ``price_list.currency_code``
and ``price_list.prices_include_tax``, seeds system accounts ``5180`` /
``5185`` with their ``FX_REALISED`` / ``FX_UNREALISED`` company-default
determination rules, and widens the determination-role CHECK.

Every existing row is GBP at rate 1, so each ``_base`` twin is backfilled
from its document-currency total before it is made NOT NULL. The downgrade
reverses the whole thing: no table is created or dropped, only columns,
constraints and the four seed rows.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261227_0058"
down_revision: str | None = "20261226_0057"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_RATE_COLUMNS = ("exchange_rate", "rate_source", "forward_contract_ref")

_RATE_TABLES = (
    "sales_order",
    "sales_invoice",
    "sales_return",
    "purchase_order",
    "purchase_invoice",
    "goods_receipt",
    "purchase_return",
    "debit_note",
)

# table -> document-currency totals that gain a ``_base`` twin.
_TWIN_TABLES: dict[str, tuple[str, ...]] = {
    "sales_order": (
        "line_net_total",
        "line_vat_total",
        "charge_net_total",
        "charge_vat_total",
        "grand_total",
    ),
    "sales_invoice": (
        "line_net_total",
        "line_vat_total",
        "charge_net_total",
        "charge_vat_total",
        "grand_total",
    ),
    "purchase_order": (
        "line_net_total",
        "line_vat_total",
        "charge_net_total",
        "charge_vat_total",
        "grand_total",
    ),
    "purchase_invoice": (
        "line_net_total",
        "line_vat_total",
        "charge_net_total",
        "charge_vat_total",
        "grand_total",
    ),
    "goods_receipt": ("receipt_net_total",),
    "purchase_return": (
        "net_total",
        "vat_total",
        "grand_total",
        "inventory_total",
        "ppv_total",
    ),
    "debit_note": (
        "net_total",
        "vat_total",
        "grand_total",
        "inventory_total",
        "ppv_total",
    ),
}

# The full ACCOUNT_ROLES set as of this migration (the CHECK is rebuilt).
_ROLES = (
    "INVENTORY",
    "COGS",
    "SALES_REVENUE",
    "SALES_RETURNS",
    "PURCHASE_EXPENSE",
    "PURCHASE_RETURNS",
    "GRNI",
    "PURCHASE_PRICE_VARIANCE",
    "STOCK_ADJUSTMENT_EXPENSE",
    "AR_CONTROL",
    "AP_CONTROL",
    "VAT_OUTPUT",
    "VAT_INPUT",
    "VAT_CLEARING",
    "YEAR_END_CLEARING",
    "BANK_CHARGES",
    "BANK",
    "BANK_INTEREST_INCOME",
    "INTEREST",
    "WRITE_OFF",
    "FREIGHT_IN",
    "FREIGHT_OUT",
    "FX_REALISED",
    "FX_UNREALISED",
)
_ROLES_SQL = ", ".join(f"'{value}'" for value in _ROLES)

_RATE_CHECKS = (
    ("exchange_rate_positive", "exchange_rate IS NULL OR exchange_rate > 0"),
    (
        "rate_source_allowed",
        "rate_source IS NULL OR rate_source IN ('FEED', 'MANUAL', 'FORWARD')",
    ),
    ("forward_ref_consistent", "forward_contract_ref IS NULL OR rate_source = 'FORWARD'"),
)

# system accounts seeded by this migration: (code, name, role)
_SYSTEM_ACCOUNTS = (
    ("5180", "Exchange Differences", "FX_REALISED"),
    ("5185", "Unrealised Exchange Differences", "FX_UNREALISED"),
)


def upgrade() -> None:
    bind = op.get_bind()

    # 1. Rate columns on all eight headers.
    for table in _RATE_TABLES:
        op.add_column(table, sa.Column("exchange_rate", sa.Numeric(28, 12), nullable=True))
        op.add_column(table, sa.Column("rate_source", sa.String(10), nullable=True))
        op.add_column(table, sa.Column("forward_contract_ref", sa.String(50), nullable=True))
        for name, expression in _RATE_CHECKS:
            op.create_check_constraint(name, table, expression)

    # 2. Base twin totals: add, backfill from the document-currency value
    #    (valid because every existing row is GBP at rate 1), then NOT NULL.
    for table, fields in _TWIN_TABLES.items():
        for field in fields:
            twin = f"{field}_base"
            op.add_column(table, sa.Column(twin, sa.Numeric(18, 4), nullable=True))
            bind.execute(sa.text(f"UPDATE {table} SET {twin} = {field}"))
            op.alter_column(table, twin, nullable=False)

    # 3. Price-list currency and the tax-inclusive flag.
    op.add_column(
        "price_list",
        sa.Column(
            "currency_code",
            sa.String(3),
            nullable=False,
            server_default=sa.text("'GBP'"),
        ),
    )
    op.add_column(
        "price_list",
        sa.Column(
            "prices_include_tax",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
    )
    op.create_check_constraint(
        "currency_code_format",
        "price_list",
        "currency_code ~ '^[A-Z]{3}$'",
    )
    op.create_foreign_key(
        "fk_price_list_currency_code",
        "price_list",
        "currency",
        ["currency_code"],
        ["code"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_price_list_currency_code", "price_list", ["currency_code"])

    # 4. Widen the determination-role CHECK for the two FX roles.
    op.drop_constraint(
        "ck_account_determination_rule_role_allowed",
        "account_determination_rule",
        type_="check",
    )
    op.create_check_constraint(
        "ck_account_determination_rule_role_allowed",
        "account_determination_rule",
        f"role IN ({_ROLES_SQL})",
    )

    # 5. System accounts and their company-default determination rules.
    # The binds are cast explicitly: each parameter is used both as a value
    # and in a comparison, and psycopg leaves both as `unknown`, so the server
    # would otherwise deduce `text` for one occurrence and `varchar` for the
    # other and reject the statement (42P18).
    for code, name, _role in _SYSTEM_ACCOUNTS:
        bind.execute(
            sa.text(
                "INSERT INTO account (id, code, name, account_type, is_control, is_system) "
                "SELECT gen_random_uuid(), CAST(:code AS VARCHAR), CAST(:name AS VARCHAR), "
                "'EXPENSE', false, true "
                "WHERE NOT EXISTS (SELECT 1 FROM account WHERE code = :code)"
            ),
            {"code": code, "name": name},
        )
    for _role, code in (("FX_REALISED", "5180"), ("FX_UNREALISED", "5185")):
        bind.execute(
            sa.text(
                "INSERT INTO account_determination_rule "
                "(id, transaction_type, role, account_id, priority, is_active, "
                " version, created_by, updated_by) "
                "SELECT gen_random_uuid(), 'GENERIC', CAST(:role AS VARCHAR), a.id, "
                " 0, true, 1, 'system', 'system' "
                "FROM account a WHERE a.code = :code "
                "AND NOT EXISTS (SELECT 1 FROM account_determination_rule r "
                "  WHERE r.transaction_type = 'GENERIC' AND r.role = :role "
                "    AND r.account_id = a.id)"
            ),
            {"role": _role, "code": code},
        )


def downgrade() -> None:
    bind = op.get_bind()

    # Seed rows first, in reverse order of the upgrade.
    for _role, code in (("FX_UNREALISED", "5185"), ("FX_REALISED", "5180")):
        bind.execute(
            sa.text(
                "DELETE FROM account_determination_rule r "
                "USING account a WHERE r.account_id = a.id "
                "AND r.transaction_type = 'GENERIC' AND r.role = :role AND a.code = :code"
            ),
            {"role": _role, "code": code},
        )
    for code, _name, _role in reversed(_SYSTEM_ACCOUNTS):
        bind.execute(
            sa.text("DELETE FROM account WHERE code = :code AND is_system = true"),
            {"code": code},
        )
    op.drop_constraint(
        "ck_account_determination_rule_role_allowed",
        "account_determination_rule",
        type_="check",
    )
    _original_roles = ", ".join(f"'{value}'" for value in _ROLES[:-2])
    op.create_check_constraint(
        "ck_account_determination_rule_role_allowed",
        "account_determination_rule",
        f"role IN ({_original_roles})",
    )

    op.drop_index("ix_price_list_currency_code", table_name="price_list")
    op.drop_constraint("fk_price_list_currency_code", "price_list", type_="foreignkey")
    op.drop_constraint("currency_code_format", "price_list", type_="check")
    op.drop_column("price_list", "prices_include_tax")
    op.drop_column("price_list", "currency_code")

    for table, fields in _TWIN_TABLES.items():
        for field in fields:
            op.drop_column(table, f"{field}_base")

    for table in _RATE_TABLES:
        for name, _expression in _RATE_CHECKS:
            op.drop_constraint(name, table, type_="check")
        op.drop_column(table, "forward_contract_ref")
        op.drop_column(table, "rate_source")
        op.drop_column(table, "exchange_rate")
