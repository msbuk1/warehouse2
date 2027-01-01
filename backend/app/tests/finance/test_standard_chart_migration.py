"""Migration test for the standard chart (issue 112, revision 0084)."""

from __future__ import annotations

import os

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import Engine, create_engine, inspect, text

from app.models import Base
from app.tests.identity.test_theme_migration import _alembic_config

PREVIOUS = "20261231_0083"
REVISION = "20261231_0084"


def test_20261231_0084_standard_chart_migration_and_downgrade(
    test_database_url: str, platform_engine: Engine
) -> None:
    from alembic import command

    from app.core.config import get_settings

    _ = platform_engine
    config = _alembic_config()
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        # Rebuild to the previous revision instead of downgrading to it:
        # finance fixtures truncate the seeded master-data tables
        # (account, determination rules, settings) at teardown in a
        # shared worker DB, so the starting state must be reseeded from
        # base, not assumed.
        command.downgrade(config, "base")
        command.upgrade(config, PREVIOUS)
        # Pre-existing install: user accounts already hold two seed codes.
        # 5105 collides with the new Purchases account; 1420 blocks the
        # VAT Input renumber (2300 -> 1420).
        with engine.begin() as connection:
            insert_sql = (
                "INSERT INTO account "
                "(id, code, name, account_type, is_system, created_by, updated_by) "
                "VALUES (gen_random_uuid(), :code, :name, :account_type, "
                "false, 'tester1', 'tester1')"
            )
            connection.execute(
                text(insert_sql),
                {"code": "5105", "name": "User Purchases", "account_type": "EXPENSE"},
            )
            connection.execute(
                text(insert_sql),
                {"code": "1420", "name": "User VAT Thing", "account_type": "ASSET"},
            )

        command.upgrade(config, REVISION)
        with engine.connect() as connection:
            differences = compare_metadata(MigrationContext.configure(connection), Base.metadata)
            assert [item for item in differences if "account" in str(item)] == []

            rows = {
                row[0]: row
                for row in connection.execute(
                    text(
                        "SELECT code, name, account_type, is_system, is_header, "
                        "report_category, parent_id FROM account"
                    )
                ).all()
            }
            # Colliding user accounts are left completely untouched.
            assert rows["5105"][1] == "User Purchases"
            assert rows["5105"][3] is False
            assert rows["5105"][5] is None
            assert rows["5105"][6] is None
            assert rows["1420"][1] == "User VAT Thing"
            assert rows["1420"][3] is False
            # Blocked renumber: the system VAT Input row keeps code 2300.
            assert rows["2300"][1] == "VAT Input"
            assert rows["2300"][3] is True
            # Unblocked renumbers landed; their old codes are gone.
            for code in ("4160", "5620", "5720", "5730", "5735"):
                assert rows[code][3] is True, code
            for code in ("4110", "5160", "5170", "5180", "5185"):
                assert code not in rows, code
            # Headers seeded as system headers; categories backfilled.
            assert rows["5010"][3] is True and rows["5010"][4] is True
            assert rows["5100"][5] == "COST_OF_SALES"
            assert rows["4100"][5] == "TURNOVER"
            assert rows["1100"][5] == "CURRENT_ASSET"
            assert rows["5110"][3] is True  # new system FREIGHT_IN account
            # Existing system account reparented where its parent was empty.
            parent_code = connection.execute(
                text("SELECT code FROM account WHERE id = :parent_id"),
                {"parent_id": rows["1100"][6]},
            ).scalar_one()
            assert parent_code == "1010"
            # Determination defaults wired to system accounts only.
            wired = {
                row[0]: row[1]
                for row in connection.execute(
                    text(
                        "SELECT r.role, a.code FROM account_determination_rule r "
                        "JOIN account a ON a.id = r.account_id "
                        "WHERE r.transaction_type = 'GENERIC'"
                    )
                ).all()
            }
            assert wired["FREIGHT_IN"] == "5110"
            assert wired["SALES_RETURNS"] == "4120"
            # 5105 is a user account here, so no default may point at it.
            assert "PURCHASE_EXPENSE" not in wired
            assert wired["INTEREST"] == "5710"
            assert wired["VAT_INPUT"] == "2300"  # still the system row
            vat_clearing = connection.execute(
                text(
                    "SELECT a.code FROM company_accounting_setting s "
                    "JOIN account a ON a.id = s.vat_clearing_account_id WHERE s.id = 1"
                )
            ).scalar_one()
            assert vat_clearing == "2210"

        # Downgrade removes seeded rows and the column, keeps user rows.
        command.downgrade(config, PREVIOUS)
        columns = {column["name"] for column in inspect(engine).get_columns("account")}
        assert "report_category" not in columns
        with engine.connect() as connection:
            codes = {row[0] for row in connection.execute(text("SELECT code FROM account")).all()}
            assert "5105" in codes and "1420" in codes  # user rows survive
            assert "5010" not in codes  # seeded header removed
            assert "4110" in codes  # renumbered back
            assert "4160" not in codes
    finally:
        try:
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
