"""Alembic environment for Warehouse 2."""

from __future__ import annotations

from logging.config import fileConfig

from alembic import context
from sqlalchemy import create_engine, pool

from app.core.config import get_settings
from app.domains.catalog import models as catalog_models
from app.domains.charges import models as charges_models
from app.domains.documents import models as documents_models
from app.domains.finance.banking import models as banking_models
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
from app.domains.partners import models as partners_models
from app.domains.planning import models as planning_models
from app.domains.platform import models as platform_models
from app.domains.platform.attachments import models as attachment_models
from app.domains.purchasing.invoices import models as purchase_invoice_models
from app.domains.purchasing.orders import models as purchase_orders_models
from app.domains.purchasing.receiving import models as receiving_models
from app.domains.purchasing.returns import models as purchase_return_models
from app.domains.reporting import models as reporting_models
from app.domains.sales.fulfilment import models as sales_fulfilment_models
from app.domains.sales.invoices import models as sales_invoice_models
from app.domains.sales.orders import models as sales_order_models
from app.domains.sales.pricing import models as pricing_models
from app.domains.warehouse import models as warehouse_models
from app.models import Base

# Importing the domain model modules registers every mapped table with the
# metadata. The imports are intentionally for that side effect.
_ = platform_models
_ = identity_models
_ = catalog_models
_ = warehouse_models
_ = partners_models
_ = planning_models
_ = attachment_models
_ = ledger_models
_ = currency_models
_ = charges_models
_ = dimension_models
_ = stock_models
_ = count_models
_ = lot_models
_ = pricing_models
_ = purchase_orders_models
_ = sales_order_models
_ = sales_fulfilment_models
_ = receiving_models
_ = purchase_invoice_models
_ = documents_models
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


def run_migrations_online() -> None:
    """Run migrations against a live PostgreSQL connection."""

    settings = get_settings()
    connectable = create_engine(settings.database_dsn, poolclass=pool.NullPool)

    with connectable.connect() as connection:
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
