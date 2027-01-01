"""Standard SMB chart, renumbered codes and report_category (issue 112).

Revision ID: 20261231_0084
Revises: 20261231_0083
Create Date: 2026-12-31

Adds ``account.report_category`` and seeds the one standard chart
(``CHART_SEED`` in ``ledger/service.py``: band headers plus posting
accounts, parents before children).

Renumbering (pre-v1, decision 1): VAT Input 2300->1420, Bank Interest
Received 4110->4160, Bad Debt Write-Off 5160->5620, Bank Charges
5170->5720, Exchange Differences 5180/5185->5730/5735. Determination
rules, VAT codes and company settings all reference accounts by id, so
renaming the system row in place keeps every posting link and journal
history attached to the same account; the code is only the display /
seed identity. A rename is skipped when a user account already holds
the target code (the system row keeps its old code and history, and no
default is wired to the user's account).

Existing installs are insert-missing-only: no row a user already holds
at a seed code is overwritten, system accounts are reparented only
where their parent is still empty, report categories are backfilled
only where unset, missing GENERIC determination defaults are inserted
only for system accounts, the INTEREST default is repointed from Bank
Charges to the new 5710 only while it still points at the seeded Bank
Charges system account, and the VAT clearing setting is filled only
where empty.

Downgrade removes the defaults and seeded rows this migration added
(never pre-112 system accounts), renumbers back, and drops the column.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261231_0084"
down_revision: str | None = "20261231_0083"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CATEGORIES_SQL = (
    "'FIXED_ASSET', 'CURRENT_ASSET', 'CURRENT_LIABILITY', "
    "'LONG_TERM_LIABILITY', 'EQUITY', 'TURNOVER', 'COST_OF_SALES', "
    "'OVERHEAD', 'FINANCE', 'TAX'"
)

# (old code, new code) for the renumbered system accounts.
_RENAMES: tuple[tuple[str, str], ...] = (
    ("2300", "1420"),
    ("4110", "4160"),
    ("5160", "5620"),
    ("5170", "5720"),
    ("5180", "5730"),
    ("5185", "5735"),
)

# (code, name, type, parent code, is_header, is_control, is_system, category)
_CHART: tuple[tuple[str, str, str, str | None, bool, bool, bool, str | None], ...] = (
    ("1000", "Assets", "ASSET", None, True, False, True, None),
    ("1010", "Current Assets", "ASSET", "1000", True, False, True, "CURRENT_ASSET"),
    ("1100", "Cash at Bank", "ASSET", "1010", False, False, True, "CURRENT_ASSET"),
    ("1110", "Petty Cash", "ASSET", "1010", False, False, False, "CURRENT_ASSET"),
    ("1120", "Bank Deposit Account", "ASSET", "1010", False, False, False, "CURRENT_ASSET"),
    ("1200", "Accounts Receivable", "ASSET", "1010", False, True, True, "CURRENT_ASSET"),
    ("1210", "Provision for Doubtful Debts", "ASSET", "1010", False, False, False, "CURRENT_ASSET"),
    ("1300", "Inventory", "ASSET", "1010", False, True, True, "CURRENT_ASSET"),
    ("1310", "Work in Progress", "ASSET", "1010", False, False, False, "CURRENT_ASSET"),
    ("1320", "Goods in Transit", "ASSET", "1010", False, False, False, "CURRENT_ASSET"),
    ("1400", "Prepayments", "ASSET", "1010", False, False, False, "CURRENT_ASSET"),
    ("1410", "Other Debtors", "ASSET", "1010", False, False, False, "CURRENT_ASSET"),
    ("1420", "VAT Input", "ASSET", "1010", False, False, True, "CURRENT_ASSET"),
    ("1500", "Fixed Assets", "ASSET", "1000", True, False, True, "FIXED_ASSET"),
    ("1510", "Land and Buildings", "ASSET", "1500", False, False, False, "FIXED_ASSET"),
    ("1520", "Plant and Machinery", "ASSET", "1500", False, False, False, "FIXED_ASSET"),
    ("1530", "Motor Vehicles", "ASSET", "1500", False, False, False, "FIXED_ASSET"),
    ("1540", "Office Equipment", "ASSET", "1500", False, False, False, "FIXED_ASSET"),
    ("1550", "Computer Equipment", "ASSET", "1500", False, False, False, "FIXED_ASSET"),
    ("1560", "Fixtures and Fittings", "ASSET", "1500", False, False, False, "FIXED_ASSET"),
    ("1570", "Intangible Assets", "ASSET", "1500", False, False, False, "FIXED_ASSET"),
    ("1590", "Accumulated Depreciation", "ASSET", "1500", False, False, False, "FIXED_ASSET"),
    ("2000", "Liabilities", "LIABILITY", None, True, False, True, None),
    ("2010", "Current Liabilities", "LIABILITY", "2000", True, False, True, "CURRENT_LIABILITY"),
    ("2100", "Accounts Payable", "LIABILITY", "2010", False, True, True, "CURRENT_LIABILITY"),
    ("2110", "Other Creditors", "LIABILITY", "2010", False, False, False, "CURRENT_LIABILITY"),
    ("2120", "Credit Cards", "LIABILITY", "2010", False, False, False, "CURRENT_LIABILITY"),
    ("2150", "GRNI", "LIABILITY", "2010", False, True, True, "CURRENT_LIABILITY"),
    ("2200", "VAT Output", "LIABILITY", "2010", False, False, True, "CURRENT_LIABILITY"),
    ("2210", "VAT Clearing", "LIABILITY", "2010", False, False, True, "CURRENT_LIABILITY"),
    ("2220", "Accruals", "LIABILITY", "2010", False, False, False, "CURRENT_LIABILITY"),
    ("2230", "Deferred Income", "LIABILITY", "2010", False, False, False, "CURRENT_LIABILITY"),
    (
        "2240",
        "PAYE and National Insurance",
        "LIABILITY",
        "2010",
        False,
        False,
        False,
        "CURRENT_LIABILITY",
    ),
    (
        "2250",
        "Pension Contributions Payable",
        "LIABILITY",
        "2010",
        False,
        False,
        False,
        "CURRENT_LIABILITY",
    ),
    ("2260", "Wages Payable", "LIABILITY", "2010", False, False, False, "CURRENT_LIABILITY"),
    (
        "2270",
        "Corporation Tax Payable",
        "LIABILITY",
        "2010",
        False,
        False,
        False,
        "CURRENT_LIABILITY",
    ),
    (
        "2280",
        "Directors' Loan (current)",
        "LIABILITY",
        "2010",
        False,
        False,
        False,
        "CURRENT_LIABILITY",
    ),
    (
        "2290",
        "Current Portion of Long-Term Debt",
        "LIABILITY",
        "2010",
        False,
        False,
        False,
        "CURRENT_LIABILITY",
    ),
    (
        "2400",
        "Long-Term Liabilities",
        "LIABILITY",
        "2000",
        True,
        False,
        True,
        "LONG_TERM_LIABILITY",
    ),
    ("2410", "Bank Loans", "LIABILITY", "2400", False, False, False, "LONG_TERM_LIABILITY"),
    (
        "2420",
        "Hire Purchase and Finance Leases",
        "LIABILITY",
        "2400",
        False,
        False,
        False,
        "LONG_TERM_LIABILITY",
    ),
    ("2430", "Mortgages", "LIABILITY", "2400", False, False, False, "LONG_TERM_LIABILITY"),
    (
        "2440",
        "Directors' Loan (long-term)",
        "LIABILITY",
        "2400",
        False,
        False,
        False,
        "LONG_TERM_LIABILITY",
    ),
    ("2450", "Deferred Tax", "LIABILITY", "2400", False, False, False, "LONG_TERM_LIABILITY"),
    ("2460", "Provisions", "LIABILITY", "2400", False, False, False, "LONG_TERM_LIABILITY"),
    ("3000", "Capital and Reserves", "EQUITY", None, True, False, True, "EQUITY"),
    ("3100", "Share Capital", "EQUITY", "3000", False, False, False, "EQUITY"),
    ("3110", "Share Premium", "EQUITY", "3000", False, False, False, "EQUITY"),
    ("3200", "Retained Earnings", "EQUITY", "3000", False, False, True, "EQUITY"),
    ("3300", "Dividends Paid", "EQUITY", "3000", False, False, False, "EQUITY"),
    ("3400", "Revaluation Reserve", "EQUITY", "3000", False, False, False, "EQUITY"),
    ("3900", "Year-End Clearing", "EQUITY", "3000", False, False, True, "EQUITY"),
    ("4000", "Income", "REVENUE", None, True, False, True, None),
    ("4010", "Turnover", "REVENUE", "4000", True, False, True, "TURNOVER"),
    ("4100", "Sales Revenue", "REVENUE", "4010", False, False, True, "TURNOVER"),
    ("4120", "Sales Returns", "REVENUE", "4010", False, False, True, "TURNOVER"),
    ("4130", "Delivery Income", "REVENUE", "4010", False, False, False, "TURNOVER"),
    ("4140", "Discounts Allowed", "REVENUE", "4010", False, False, False, "TURNOVER"),
    ("4150", "Other Income", "REVENUE", "4000", True, False, True, "TURNOVER"),
    ("4160", "Bank Interest Received", "REVENUE", "4150", False, False, True, "FINANCE"),
    ("4200", "Other Income", "REVENUE", "4150", False, False, False, "TURNOVER"),
    ("4210", "Profit on Disposal of Assets", "REVENUE", "4150", False, False, False, "TURNOVER"),
    ("5000", "Expenses", "EXPENSE", None, True, False, True, None),
    ("5010", "Cost of Sales", "EXPENSE", "5000", True, False, True, "COST_OF_SALES"),
    ("5100", "COGS", "EXPENSE", "5010", False, False, True, "COST_OF_SALES"),
    ("5105", "Purchases", "EXPENSE", "5010", False, False, True, "COST_OF_SALES"),
    ("5110", "Freight In", "EXPENSE", "5010", False, False, True, "COST_OF_SALES"),
    ("5120", "Direct Wages", "EXPENSE", "5010", False, False, False, "COST_OF_SALES"),
    ("5130", "Subcontractors", "EXPENSE", "5010", False, False, False, "COST_OF_SALES"),
    ("5140", "Purchase Returns", "EXPENSE", "5010", False, False, True, "COST_OF_SALES"),
    ("5150", "PPV", "EXPENSE", "5010", False, False, True, "COST_OF_SALES"),
    ("5190", "Stock Adjustment Expense", "EXPENSE", "5010", False, False, True, "COST_OF_SALES"),
    ("5020", "Overheads", "EXPENSE", "5000", True, False, True, "OVERHEAD"),
    ("5200", "Gross Wages and Salaries", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5210", "Employer's National Insurance", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5220", "Pension Costs", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5230", "Staff Welfare and Training", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5300", "Rent", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5310", "Business Rates", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5320", "Light Heat and Power", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5330", "Insurance", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5340", "Repairs and Maintenance", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5400", "Motor Expenses", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5410", "Travel and Subsistence", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5420", "Entertainment", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5500", "Advertising and Marketing", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5510", "Professional Fees", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5520", "Software and IT", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5530", "Office Expenses", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5540", "Printing and Stationery", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5550", "Telephone and Internet", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5560", "Postage and Courier", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5570", "Freight Out", "EXPENSE", "5020", False, False, True, "OVERHEAD"),
    ("5600", "Depreciation", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5620", "Bad Debt Write-Off", "EXPENSE", "5020", False, False, True, "OVERHEAD"),
    ("5610", "Sundry Expenses", "EXPENSE", "5020", False, False, False, "OVERHEAD"),
    ("5700", "Finance Costs", "EXPENSE", "5000", True, False, True, "FINANCE"),
    ("5720", "Bank Charges", "EXPENSE", "5700", False, False, True, "FINANCE"),
    ("5710", "Interest Payable", "EXPENSE", "5700", False, False, True, "FINANCE"),
    ("5730", "Exchange Differences", "EXPENSE", "5700", False, False, True, "FINANCE"),
    ("5735", "Unrealised Exchange Differences", "EXPENSE", "5700", False, False, True, "FINANCE"),
    ("5800", "Taxation", "EXPENSE", "5000", True, False, True, "TAX"),
    ("5810", "Corporation Tax", "EXPENSE", "5800", False, False, False, "TAX"),
    ("5900", "Suspense", "EXPENSE", "5000", True, False, True, "OVERHEAD"),
    ("5910", "Suspense Account", "EXPENSE", "5900", False, False, False, "OVERHEAD"),
)

# GENERIC company defaults wired by this migration: (role, account code).
_GENERIC_DEFAULTS: tuple[tuple[str, str], ...] = (
    ("INVENTORY", "1300"),
    ("COGS", "5100"),
    ("SALES_REVENUE", "4100"),
    ("SALES_RETURNS", "4120"),
    ("PURCHASE_EXPENSE", "5105"),
    ("PURCHASE_RETURNS", "5140"),
    ("FREIGHT_IN", "5110"),
    ("FREIGHT_OUT", "5570"),
    ("AR_CONTROL", "1200"),
    ("AP_CONTROL", "2100"),
    ("VAT_OUTPUT", "2200"),
    ("VAT_INPUT", "1420"),
    ("PURCHASE_PRICE_VARIANCE", "5150"),
    ("BANK", "1100"),
    ("BANK_CHARGES", "5720"),
    ("BANK_INTEREST_INCOME", "4160"),
    ("WRITE_OFF", "5620"),
    ("STOCK_ADJUSTMENT_EXPENSE", "5190"),
    ("FX_REALISED", "5730"),
    ("FX_UNREALISED", "5735"),
)

_NEW_ROLES: tuple[str, ...] = (
    "PURCHASE_EXPENSE",
    "SALES_RETURNS",
    "PURCHASE_RETURNS",
    "FREIGHT_IN",
    "FREIGHT_OUT",
)

_HEADER_CODES: tuple[str, ...] = tuple(row[0] for row in _CHART if row[4])
_NEW_SYSTEM_CODES: tuple[str, ...] = (
    "2210",
    "4120",
    "5105",
    "5110",
    "5140",
    "5570",
    "5710",
)
_ORDINARY_CODES: tuple[str, ...] = tuple(row[0] for row in _CHART if not row[6])

_GENERIC_SCOPE_SQL = (
    "r.warehouse_id IS NULL AND r.product_category_code IS NULL "
    "AND r.product_id IS NULL AND r.supplier_id IS NULL "
    "AND r.customer_id IS NULL AND r.customer_group_id IS NULL "
    "AND r.country IS NULL AND r.charge_definition_id IS NULL"
)


def upgrade() -> None:
    bind = op.get_bind()

    # 1. report_category column, check and index.
    op.add_column("account", sa.Column("report_category", sa.String(length=20), nullable=True))
    op.create_check_constraint(
        "ck_account_report_category_allowed",
        "account",
        f"report_category IS NULL OR report_category IN ({_CATEGORIES_SQL})",
    )
    op.create_index("ix_account_report_category", "account", ["report_category"])

    # 2. Renumber system accounts in place (same row id). Skipped where a
    # user account already holds the target code.
    for old_code, new_code in _RENAMES:
        bind.execute(
            sa.text(
                "UPDATE account SET code = CAST(:new_code AS VARCHAR) "
                "WHERE code = CAST(:old_code AS VARCHAR) AND is_system = true "
                "AND NOT EXISTS (SELECT 1 FROM account WHERE code = :new_code)"
            ),
            {"old_code": old_code, "new_code": new_code},
        )

    # 3. Insert missing chart accounts, parents first. A code already
    # held by any account is left completely untouched.
    for code, name, account_type, parent_code, is_header, is_control, is_system, category in _CHART:
        bind.execute(
            sa.text(
                "INSERT INTO account "
                "(id, code, name, account_type, parent_id, is_header, is_control, "
                " is_system, report_category, created_by, updated_by) "
                "SELECT gen_random_uuid(), CAST(:code AS VARCHAR), CAST(:name AS VARCHAR), "
                "CAST(:account_type AS VARCHAR), "
                "(SELECT id FROM account WHERE code = :parent_code), "
                "CAST(:is_header AS BOOLEAN), CAST(:is_control AS BOOLEAN), "
                "CAST(:is_system AS BOOLEAN), CAST(:category AS VARCHAR), "
                "'system', 'system' "
                "WHERE NOT EXISTS (SELECT 1 FROM account WHERE code = :code)"
            ),
            {
                "code": code,
                "name": name,
                "account_type": account_type,
                "parent_code": parent_code,
                "is_header": is_header,
                "is_control": is_control,
                "is_system": is_system,
                "category": category,
            },
        )

    # 4. Backfill report categories and reparent system accounts, each
    # only where the current value is still empty. Renumber-blocked
    # system rows still sit at their old codes, so those are covered too.
    old_by_new = {new: old for old, new in _RENAMES}
    for code, _name, _type, parent_code, _hdr, _ctl, _sys, category in _CHART:
        codes = [code]
        if code in old_by_new:
            codes.append(old_by_new[code])
        for effective_code in codes:
            if category is not None:
                bind.execute(
                    sa.text(
                        "UPDATE account SET report_category = CAST(:category AS VARCHAR) "
                        "WHERE code = CAST(:code AS VARCHAR) AND is_system = true "
                        "AND report_category IS NULL"
                    ),
                    {"category": category, "code": effective_code},
                )
            if parent_code is not None:
                bind.execute(
                    sa.text(
                        "UPDATE account a SET parent_id = p.id FROM account p "
                        "WHERE a.code = CAST(:code AS VARCHAR) AND a.is_system = true "
                        "AND a.parent_id IS NULL AND p.code = CAST(:parent_code AS VARCHAR)"
                    ),
                    {"code": effective_code, "parent_code": parent_code},
                )

    # 5. Missing GENERIC determination defaults, wired only to system
    # accounts (never to a user account colliding with a seed code).
    for role, code in _GENERIC_DEFAULTS:
        bind.execute(
            sa.text(
                "INSERT INTO account_determination_rule "
                "(id, transaction_type, role, account_id, priority, is_active, "
                " version, created_by, updated_by) "
                "SELECT gen_random_uuid(), 'GENERIC', CAST(:role AS VARCHAR), a.id, "
                "0, true, 1, 'system', 'system' "
                "FROM account a WHERE a.code = :code AND a.is_system = true "
                "AND NOT EXISTS (SELECT 1 FROM account_determination_rule r "
                " WHERE r.transaction_type = 'GENERIC' AND r.role = :role "
                f" AND {_GENERIC_SCOPE_SQL})"
            ),
            {"role": role, "code": code},
        )

    # 6. INTEREST gets its own account (5710). Repoint the seeded default
    # only while it still points at the Bank Charges system account; a
    # user-customised INTEREST default is left alone.
    bind.execute(
        sa.text(
            "UPDATE account_determination_rule r "
            "SET account_id = (SELECT id FROM account WHERE code = '5710' AND is_system = true) "
            "WHERE r.transaction_type = 'GENERIC' AND r.role = 'INTEREST' "
            f"AND {_GENERIC_SCOPE_SQL} "
            "AND EXISTS (SELECT 1 FROM account a WHERE a.id = r.account_id "
            " AND a.is_system = true AND a.code IN ('5170', '5720')) "
            "AND EXISTS (SELECT 1 FROM account WHERE code = '5710' AND is_system = true)"
        )
    )

    # 7. VAT clearing setting: fill only where still empty.
    bind.execute(
        sa.text(
            "UPDATE company_accounting_setting "
            "SET vat_clearing_account_id = "
            "(SELECT id FROM account WHERE code = '2210' AND is_system = true) "
            "WHERE id = 1 AND vat_clearing_account_id IS NULL "
            "AND EXISTS (SELECT 1 FROM account WHERE code = '2210' AND is_system = true)"
        )
    )


def downgrade() -> None:
    bind = op.get_bind()

    # 0. Renumber the pre-existing system accounts back FIRST, before any
    # delete below can touch them: once restored to their old codes they
    # match none of the seeded-row delete lists (which use new/chart
    # codes), so they provably survive. A row whose upgrade renumber was
    # blocked already sits at its old code and is a no-op here.
    for old_code, new_code in _RENAMES:
        bind.execute(
            sa.text(
                "UPDATE account SET code = CAST(:old_code AS VARCHAR) "
                "WHERE code = CAST(:new_code AS VARCHAR) AND is_system = true "
                "AND NOT EXISTS (SELECT 1 FROM account WHERE code = CAST(:old_code AS VARCHAR))"
            ),
            {"old_code": old_code, "new_code": new_code},
        )

    # 1. Remove the GENERIC defaults this migration wired for new roles.
    for role in _NEW_ROLES:
        bind.execute(
            sa.text(
                "DELETE FROM account_determination_rule r "
                "USING account a WHERE r.account_id = a.id AND a.is_system = true "
                "AND r.transaction_type = 'GENERIC' AND r.role = CAST(:role AS VARCHAR) "
                f"AND {_GENERIC_SCOPE_SQL}"
            ),
            {"role": role},
        )

    # 2. INTEREST back to the Bank Charges system account.
    bind.execute(
        sa.text(
            "UPDATE account_determination_rule r "
            "SET account_id = (SELECT id FROM account WHERE code IN ('5720', '5170') "
            " AND is_system = true ORDER BY code LIMIT 1) "
            "WHERE r.transaction_type = 'GENERIC' AND r.role = 'INTEREST' "
            f"AND {_GENERIC_SCOPE_SQL} "
            "AND EXISTS (SELECT 1 FROM account a WHERE a.id = r.account_id "
            " AND a.is_system = true AND a.code = '5710')"
        )
    )

    # 3. VAT clearing setting back to empty where it points at 2210.
    bind.execute(
        sa.text(
            "UPDATE company_accounting_setting SET vat_clearing_account_id = NULL "
            "WHERE id = 1 AND EXISTS (SELECT 1 FROM account a "
            " WHERE a.id = company_accounting_setting.vat_clearing_account_id "
            " AND a.is_system = true AND a.code = '2210')"
        )
    )

    # 4. Unparent children of the seeded headers, then delete the seeded
    # rows this migration added (headers and new system accounts by
    # system flag; ordinary seeded accounts by created_by = 'system').
    # Code lists below are module constants (no user input), so they are
    # inlined as literals rather than bound as an array parameter.
    header_codes = ", ".join(f"'{code}'" for code in _HEADER_CODES)
    seeded_system_codes = ", ".join(f"'{code}'" for code in (*_HEADER_CODES, *_NEW_SYSTEM_CODES))
    ordinary_codes = ", ".join(f"'{code}'" for code in _ORDINARY_CODES)
    bind.execute(
        sa.text(
            "UPDATE account SET parent_id = NULL WHERE parent_id IN "
            f"(SELECT id FROM account WHERE is_system = true AND code IN ({header_codes}))"
        )
    )
    bind.execute(
        sa.text(f"DELETE FROM account WHERE is_system = true AND code IN ({seeded_system_codes})")
    )
    # Ordinary rows inserted by this migration carry created_by='system'
    # (NULL in databases built before that was recorded); user accounts
    # always carry their actor login, so neither guard can match one.
    bind.execute(
        sa.text(
            "DELETE FROM account WHERE (created_by = 'system' OR created_by IS NULL) "
            f"AND is_system = false AND code IN ({ordinary_codes})"
        )
    )

    # 6. Drop the column, its check and its index.
    op.drop_index("ix_account_report_category", table_name="account")
    op.drop_constraint("ck_account_report_category_allowed", "account", type_="check")
    op.drop_column("account", "report_category")
