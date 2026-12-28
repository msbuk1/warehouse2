"""The default document layouts migration (feature 28: DOC-32)."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, create_engine, text

from app.domains.documents.fields import SEED_TEMPLATES

_BACKEND_DIR = Path(__file__).resolve().parents[3]
_REVISION = "20261228_0063"
_LABEL_ID = next(str(s.id) for s in SEED_TEMPLATES if s.document_type == "package_label")
_SEED = next(s for s in SEED_TEMPLATES if s.document_type == "sales_order_acknowledgement")


def _layouts(engine: Engine) -> dict[str, Any]:
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT id, layout FROM document_template"))
        return {str(row.id): row.layout for row in rows}


def test_DOC_32_layout_migration_keeps_an_edited_template(
    test_database_url: str, platform_engine: Engine
) -> None:
    from app.core.config import get_settings

    _ = platform_engine
    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    seed_id = str(_SEED.id)
    try:
        command.downgrade(config, "base")
        command.upgrade(config, _REVISION)
        # From an empty database the default is the application's own layout.
        upgraded = _layouts(engine)
        assert upgraded[seed_id] == _SEED.layout

        # Down one step: only the two changed defaults go back, and up again restores it.
        command.downgrade(config, "-1")
        previous = _layouts(engine)
        assert {key for key in previous if previous[key] != upgraded[key]} == {seed_id, _LABEL_ID}
        command.upgrade(config, _REVISION)
        assert _layouts(engine) == upgraded
        command.downgrade(config, "-1")

        # An edited template survives both directions.
        edited = json.loads(json.dumps(previous[seed_id]))
        edited["sections"]["document_footer"] = []
        with engine.begin() as connection:
            connection.execute(
                text("UPDATE document_template SET layout = CAST(:layout AS jsonb) WHERE id = :id"),
                {"layout": json.dumps(edited), "id": seed_id},
            )
        command.upgrade(config, _REVISION)
        assert _layouts(engine)[seed_id] == edited
        command.downgrade(config, "-1")
        assert _layouts(engine)[seed_id] == edited
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
