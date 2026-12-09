"""Country codes become ISO 3166-1 alpha-2 (feature 05, X-33).

Revision ID: 20261209_0025
Revises: 20261209_0024
Create Date: 2026-12-09

``supplier.country_code``, ``customer.country_code`` and the GL
determination rule ``country`` dimension were ``varchar(3)`` accepting
two- or three-letter codes. They are now exactly two letters (alpha-2,
e.g. ``GB``): the service/schemas layer rejects anything else and the
database checks require ``length = 2`` uppercase.

Existing three-letter values are converted alpha-3 -> alpha-2 through
the CASE map below; already-two-letter values are untouched. Unmapped
three-letter values become NULL rather than a guessed mapping: the
code cannot be derived reliably, and clearing the field forces the
partner/rule to be re-entered with a valid alpha-2 code instead of
silently carrying wrong data. The downgrade restores ``varchar(3)``
and the 2-3 letter checks; alpha-2 data stays valid under them.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261209_0025"
down_revision: str | None = "20261209_0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ALPHA3_TO_ALPHA2: dict[str, str] = {
    "GBR": "GB",
    "USA": "US",
    "DEU": "DE",
    "FRA": "FR",
    "IRL": "IE",
    "NLD": "NL",
    "BEL": "BE",
    "ITA": "IT",
    "ESP": "ES",
    "POL": "PL",
    "SWE": "SE",
    "NOR": "NO",
    "DNK": "DK",
    "FIN": "FI",
    "AUT": "AT",
    "CHE": "CH",
    "PRT": "PT",
    "CZE": "CZ",
    "SVK": "SK",
    "HUN": "HU",
    "CAN": "CA",
    "AUS": "AU",
    "NZL": "NZ",
    "JPN": "JP",
    "CHN": "CN",
    "IND": "IN",
    "TUR": "TR",
}

# (table, column, check constraint name). Names carry the ck_ prefix
# exactly as migrations 0018/0019 created them: the naming convention
# expands them once more in the database, and 0018's downgrade drops
# constraints by that expanded name, so 0025 must recreate the same
# names for a full downgrade-to-base round trip to keep working.
_COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("supplier", "country_code", "ck_supplier_country_code_format"),
    ("customer", "country_code", "ck_customer_country_code_format"),
    ("account_determination_rule", "country", "ck_account_determination_rule_country_format"),
)


def _conversion_sql(table: str, column: str) -> str:
    whens = " ".join(
        f"WHEN '{alpha3}' THEN '{alpha2}'" for alpha3, alpha2 in _ALPHA3_TO_ALPHA2.items()
    )
    return (
        f"UPDATE {table} SET {column} = CASE "
        f"WHEN {column} IS NULL THEN NULL "
        f"WHEN length({column}) = 2 THEN upper({column}) "
        f"WHEN length({column}) = 3 THEN CASE upper({column}) {whens} ELSE NULL END "
        f"ELSE NULL END "
        f"WHERE {column} IS NOT NULL"
    )


def _drop_country_checks(table: str, column: str) -> None:
    # Drop by definition, not name: databases built from the models carry
    # convention-generated (doubled/hashed) names for these checks.
    op.execute(
        f"""
        DO $$
        DECLARE
            r record;
        BEGIN
            FOR r IN
                SELECT conname
                FROM pg_constraint
                WHERE conrelid = '{table}'::regclass
                  AND pg_get_constraintdef(oid) LIKE '%length(%{column}%'
            LOOP
                EXECUTE format('ALTER TABLE {table} DROP CONSTRAINT %I', r.conname);
            END LOOP;
        END $$;
        """
    )


def upgrade() -> None:
    for table, column, _name in _COLUMNS:
        op.execute(_conversion_sql(table, column))
    for table, column, check_name in _COLUMNS:
        _drop_country_checks(table, column)
        op.alter_column(
            table,
            column,
            existing_type=sa.String(length=3),
            type_=sa.String(length=2),
            existing_nullable=True,
        )
        op.create_check_constraint(
            check_name,
            table,
            f"{column} IS NULL OR (length({column}) = 2 AND {column} = upper({column}))",
        )


def downgrade() -> None:
    for table, column, check_name in _COLUMNS:
        _drop_country_checks(table, column)
        op.alter_column(
            table,
            column,
            existing_type=sa.String(length=2),
            type_=sa.String(length=3),
            existing_nullable=True,
        )
        op.create_check_constraint(
            check_name,
            table,
            f"{column} IS NULL OR (length({column}) BETWEEN 2 AND 3 "
            f"AND {column} = upper({column}))",
        )
