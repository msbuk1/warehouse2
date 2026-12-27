"""Migration 20261226_0056 (email settings, outbox, seeded templates) tests.

Upgrade from empty, downgrade to 20261226_0055 (the delivery-addresses
revision) and re-upgrade, pinning the seeded ``message_template`` rows and
the plaintext-password and duplicate queued-document rejections.
"""

from __future__ import annotations

import os
import uuid
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import IntegrityError

from app.core.config import get_settings

_BACKEND_DIR = Path(__file__).resolve().parents[3]
_SEED_CODES = (
    "email.sales_invoice",
    "email.statement",
    "email.sales_acknowledgement",
)
_SEED_CODES_SQL = ", ".join(f"'{code}'" for code in _SEED_CODES)

_OUTBOX_INSERT_SQL = (
    "INSERT INTO email_outbox "
    "(id, document_type, document_id, partner_id, to_address, subject, body, "
    "attachment_sha256, attachment_filename, attachment_byte_size, status, "
    "attempts, next_attempt_at, job_id, created_by, updated_by) "
    "VALUES (gen_random_uuid(), 'SALES_INVOICE', :document_id, gen_random_uuid(), "
    "'customer@example.com', 'Invoice', 'Body', :sha, 'invoice.pdf', 1024, "
    "'QUEUED', 0, now(), :job_id, 'test', 'test')"
)


def _alembic_config() -> Any:
    from alembic.config import Config

    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    return config


def test_migration_0056_email_outbox_round_trip(
    test_database_url: str, platform_engine: Engine
) -> None:
    from alembic import command

    _ = platform_engine
    config = _alembic_config()
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "base")
        command.upgrade(config, "head")
        with engine.connect() as connection:
            seeded = (
                connection.execute(
                    text(f"SELECT code FROM message_template WHERE code IN ({_SEED_CODES_SQL})")
                )
                .scalars()
                .all()
            )
        assert sorted(seeded) == sorted(_SEED_CODES)

        # A plain (unencrypted) password value is rejected by the check.
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO company_email_setting "
                    "(id, host, from_address, password_encrypted) "
                    "VALUES (1, 'smtp.example.com', 'billing@example.com', 'plain-text')"
                )
            )
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO company_email_setting "
                    "(id, host, from_address, password_encrypted) "
                    "VALUES (1, 'smtp.example.com', 'billing@example.com', "
                    "'enc:v1:test-token')"
                )
            )

        document_id = uuid.uuid4()
        sha = "a" * 64
        with engine.begin() as connection:
            job_id = connection.execute(
                text(
                    "INSERT INTO job (id, job_type) "
                    "VALUES (gen_random_uuid(), 'email.dispatch') RETURNING id"
                )
            ).scalar_one()
            connection.execute(
                text(_OUTBOX_INSERT_SQL),
                {"document_id": document_id, "sha": sha, "job_id": job_id},
            )
        # A second QUEUED row for the same document hits the partial unique index.
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(
                text(_OUTBOX_INSERT_SQL),
                {"document_id": document_id, "sha": sha, "job_id": job_id},
            )

        command.downgrade(config, "20261226_0055")
        with engine.connect() as connection:
            remaining = connection.execute(
                text(f"SELECT COUNT(*) FROM message_template WHERE code IN ({_SEED_CODES_SQL})")
            ).scalar_one()
            outbox_table = connection.execute(
                text("SELECT to_regclass('public.email_outbox')")
            ).scalar_one()
            setting_table = connection.execute(
                text("SELECT to_regclass('public.company_email_setting')")
            ).scalar_one()
        assert remaining == 0
        assert outbox_table is None
        assert setting_table is None

        command.upgrade(config, "head")
        with engine.connect() as connection:
            re_seeded = connection.execute(
                text(f"SELECT COUNT(*) FROM message_template WHERE code IN ({_SEED_CODES_SQL})")
            ).scalar_one()
            outbox_exists = connection.execute(
                text("SELECT to_regclass('public.email_outbox')")
            ).scalar_one()
        assert re_seeded == len(_SEED_CODES)
        assert outbox_exists is not None
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
