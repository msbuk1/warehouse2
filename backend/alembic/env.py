"""Alembic environment for Warehouse 2."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from logging.config import fileConfig

import psycopg
from alembic import context
from sqlalchemy import create_engine, make_url, pool

from app.core.config import get_settings
from app.domains.assistant import models as assistant_models
from app.domains.catalog import models as catalog_models
from app.domains.charges import models as charges_models
from app.domains.documents import models as documents_models
from app.domains.emailing import models as emailing_models
from app.domains.finance.banking import models as banking_models
from app.domains.finance.budgets import models as budget_models
from app.domains.finance.creditcontrol import models as creditcontrol_models
from app.domains.finance.currency import models as currency_models
from app.domains.finance.dimensions import models as dimension_models
from app.domains.finance.ledger import models as ledger_models
from app.domains.finance.paymentruns import models as payment_run_models
from app.domains.finance.payments import models as payment_models
from app.domains.identity import models as identity_models
from app.domains.inventory.counts import models as count_models
from app.domains.inventory.lots import models as lot_models
from app.domains.inventory.stock import models as stock_models
from app.domains.labels import models as label_models
from app.domains.partners import models as partners_models
from app.domains.planning import models as planning_models
from app.domains.platform import models as platform_models
from app.domains.platform.attachments import models as attachment_models
from app.domains.platform.company_settings import models as company_setting_models
from app.domains.platform.imports import load_models as import_load_models
from app.domains.purchasing.invoices import models as purchase_invoice_models
from app.domains.purchasing.orders import models as purchase_orders_models
from app.domains.purchasing.receiving import models as receiving_models
from app.domains.purchasing.returns import models as purchase_return_models
from app.domains.reporting import models as reporting_models
from app.domains.sales.fulfilment import models as sales_fulfilment_models
from app.domains.sales.fulfilment_methods import models as fulfilment_method_models
from app.domains.sales.invoices import models as sales_invoice_models
from app.domains.sales.orders import models as sales_order_models
from app.domains.sales.pricing import models as pricing_models
from app.domains.warehouse import models as warehouse_models
from app.models import Base

# Importing the domain model modules registers every mapped table with the
# metadata. The imports are intentionally for that side effect.
_ = assistant_models
_ = platform_models
_ = import_load_models
_ = identity_models
_ = label_models
_ = catalog_models
_ = warehouse_models
_ = partners_models
_ = planning_models
_ = attachment_models
_ = company_setting_models
_ = ledger_models
_ = budget_models
_ = currency_models
_ = charges_models
_ = dimension_models
_ = stock_models
_ = count_models
_ = lot_models
_ = pricing_models
_ = purchase_orders_models
_ = sales_order_models
_ = fulfilment_method_models
_ = sales_fulfilment_models
_ = receiving_models
_ = purchase_invoice_models
_ = documents_models
_ = emailing_models
_ = payment_models
_ = payment_run_models
_ = banking_models
_ = creditcontrol_models
_ = purchase_return_models
_ = sales_invoice_models
_ = reporting_models

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    """Run migrations without a DBAPI connection."""

    settings = get_settings()
    context.configure(
        url=settings.database_dsn,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
        compare_server_default=True,
    )

    with context.begin_transaction():
        context.run_migrations()


# Advisory-lock key "W2MG" (0x57324D47), taken in the maintenance database
# to serialise schema DDL across processes that share one PostgreSQL server.
_MIGRATION_LOCK_KEY = 0x57324D47


@contextmanager
def _schema_migration_lock(dialect_url: str) -> Iterator[None]:
    """Serialise one full-schema migration cycle cluster-wide.

    PostgreSQL's default lock table (``max_locks_per_transaction`` = 64,
    ~6.4k lock slots cluster-wide at default ``max_connections``) cannot
    hold several concurrent ``downgrade base`` round trips: four
    pytest-xdist workers cycling at session start failed with
    ``psycopg.errors.OutOfMemory: out of shared memory`` while dropping
    indexes (observed on the second local full run, 2026-12-26 — the
    first run's two concurrent cycles survived, four did not). CI never
    shows this because every runner gets a fresh server with empty
    worker databases.

    Every alembic entry point — the test ``platform_engine`` fixture,
    the migration tests and the CLI — runs through this module, so
    taking the lock here guarantees exactly one schema cycle at a time;
    other processes wait instead of exhausting the lock table. The lock
    lives in the maintenance database (``postgres``) on a dedicated
    connection: advisory locks are scoped to the database that holds
    them, so this never interacts with application advisory locks in the
    target database, and a killed process releases it with its session.
    The connection is closed in ``finally``, which releases the lock
    even when the migration itself failed.
    """
    url = make_url(dialect_url)
    connection = psycopg.connect(
        host=url.host,
        port=url.port,
        user=url.username,
        password=url.password,
        dbname="postgres",
        autocommit=True,
    )
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_lock(%s)", (_MIGRATION_LOCK_KEY,))
        yield
    finally:
        try:
            with connection.cursor() as cursor:
                cursor.execute("SELECT pg_advisory_unlock(%s)", (_MIGRATION_LOCK_KEY,))
        finally:
            connection.close()


def run_migrations_online() -> None:
    """Run migrations against a live PostgreSQL connection."""

    settings = get_settings()
    connectable = create_engine(settings.database_dsn, poolclass=pool.NullPool)

    with _schema_migration_lock(settings.database_dsn), connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            compare_type=True,
            compare_server_default=True,
        )

        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
