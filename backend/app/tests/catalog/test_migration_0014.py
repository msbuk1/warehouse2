"""Migration 0014 maps the legacy product master data (P2I-35)."""

from __future__ import annotations

import os
from decimal import Decimal
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text

_BACKEND_DIR = Path(__file__).resolve().parents[3]


def _alembic_config() -> Config:
    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    return config


def test_0014_migrates_legacy_product(test_database_url: str) -> None:
    """A pre-0014 product survives with ELC, STANDARD and three-decimal values."""

    from app.core.config import get_settings

    config = _alembic_config()
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "base")
        command.upgrade(config, "20261206_0013")
        with engine.begin() as connection:
            connection.execute(
                text(
                    """
                    INSERT INTO product (
                        id, sku, description, category, uom_id, retail_price, wac,
                        lead_time_days, unit_weight_kg, unit_volume_m3, lot_tracked,
                        lot_policy, serial_tracked, created_by, updated_by
                    )
                    VALUES (
                        gen_random_uuid(), 'A1000', 'Legacy electrical product',
                        'Electrical', (SELECT id FROM uom WHERE code = 'EA'),
                        0, 0, 1, 1.0000, 1.0000, false, NULL, false,
                        'migration-test', 'migration-test'
                    )
                    """
                )
            )

        command.upgrade(config, "head")

        with engine.connect() as connection:
            row = (
                connection.execute(
                    text(
                        """
                        SELECT c.code AS category_code, c.name AS category_name,
                               t.code AS type_code, t.name AS type_name,
                               p.net_weight_kg, p.gross_weight_kg, p.unit_volume_m3
                        FROM product AS p
                        JOIN product_category AS c ON c.code = p.category_code
                        JOIN product_type AS t ON t.code = p.type_code
                        WHERE p.sku = 'A1000'
                        """
                    )
                )
                .mappings()
                .one()
            )
            category_count = connection.execute(
                text("SELECT count(*) FROM product_category")
            ).scalar_one()
            type_count = connection.execute(text("SELECT count(*) FROM product_type")).scalar_one()
            test_rows = (
                connection.execute(
                    text(
                        "SELECT count(*) FROM product_category WHERE name ILIKE 'Test %' "
                        "UNION ALL SELECT count(*) FROM product_type WHERE name ILIKE 'Test %'"
                    )
                )
                .scalars()
                .all()
            )

        assert row["category_code"] == "ELC"
        assert row["category_name"] == "Electrical"
        assert row["type_code"] == "STANDARD"
        assert row["type_name"] == "Standard"
        assert row["net_weight_kg"] == Decimal("1.000")
        assert row["gross_weight_kg"] == Decimal("1.000")
        assert row["unit_volume_m3"] == Decimal("1.000")
        assert category_count == 8
        assert type_count == 5
        assert all(count == 0 for count in test_rows)
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
