"""The default document layouts migration (feature 28: DOC-32)."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, create_engine, text

from app.domains.documents.fields import SEED_TEMPLATES

_BACKEND_DIR = Path(__file__).resolve().parents[3]
_LABEL_ID = next(str(s.id) for s in SEED_TEMPLATES if s.document_type == "package_label")
_INVOICE_ID = next(str(s.id) for s in SEED_TEMPLATES if s.document_type == "sales_invoice")
_ORDER_ID = next(str(s.id) for s in SEED_TEMPLATES if s.document_type == "purchase_order")
_SEED_LAYOUTS = {str(seed.id): seed.layout for seed in SEED_TEMPLATES}
_ACKNOWLEDGEMENT_ID = next(
    str(s.id) for s in SEED_TEMPLATES if s.document_type == "sales_order_acknowledgement"
)


def _layouts(engine: Engine) -> dict[str, Any]:
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT id, layout FROM document_template"))
        return {str(row.id): row.layout for row in rows}


@pytest.mark.parametrize(
    ("revision", "seed_id", "changed"),
    [
        ("20261228_0063", _ACKNOWLEDGEMENT_ID, {_ACKNOWLEDGEMENT_ID, _LABEL_ID}),
        ("20261228_0065", _ORDER_ID, {_ORDER_ID}),
        ("20261228_0067", _INVOICE_ID, {_INVOICE_ID}),
        ("20261228_0073", _ORDER_ID, {_ORDER_ID}),
    ],
)
def test_DOC_32_layout_migration_keeps_an_edited_template(
    test_database_url: str,
    platform_engine: Engine,
    revision: str,
    seed_id: str,
    changed: set[str],
) -> None:
    from app.core.config import get_settings

    _ = platform_engine
    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "base")
        command.upgrade(config, revision)
        upgraded = _layouts(engine)
        # From an empty database the default is the application's own layout, once
        # the last migration that changes it has run.
        if (revision, seed_id) != ("20261228_0065", _ORDER_ID):
            assert upgraded[seed_id] == _SEED_LAYOUTS[seed_id]

        # Down one step: only the changed defaults go back, and up again restores it.
        command.downgrade(config, "-1")
        previous = _layouts(engine)
        assert {key for key in previous if previous[key] != upgraded[key]} == changed
        command.upgrade(config, revision)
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
        command.upgrade(config, revision)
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
