"""Fixtures for the stock engine tests.

Mirrors the ledger fixture (identity + ledger defaults re-seeded after the
shared reset) plus the stock-specific seeds: a non-system Stock Adjustment
Expense account with its STOCK_ADJUSTMENT determination rule and an open
fiscal year so adjustment journals can post.
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.db import get_db
from app.domains.finance.ledger.models import Account, AccountDeterminationRule
from app.domains.finance.ledger.service import FiscalCalendarService, seed_ledger_defaults
from app.domains.identity.seed import seed_identity
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, sign_in
from app.tests.masterdata_helpers import truncate_master_data

ADJUSTMENT_EXPENSE_CODE = "5190"


def seed_adjustment_expense(session: Session) -> Account:
    """Create the Stock Adjustment Expense account and its rule when absent."""

    account = session.execute(
        select(Account).where(Account.code == ADJUSTMENT_EXPENSE_CODE)
    ).scalar_one_or_none()
    if account is None:
        account = Account(
            code=ADJUSTMENT_EXPENSE_CODE,
            name="Stock Adjustment Expense",
            account_type="EXPENSE",
            parent_id=None,
            is_header=False,
            is_control=False,
            is_system=False,
            is_active=True,
            created_by="system",
            updated_by="system",
        )
        session.add(account)
        session.flush()
    rule = session.execute(
        select(AccountDeterminationRule).where(
            AccountDeterminationRule.transaction_type == "STOCK_ADJUSTMENT",
            AccountDeterminationRule.role == "STOCK_ADJUSTMENT_EXPENSE",
        )
    ).scalar_one_or_none()
    if rule is None:
        session.add(
            AccountDeterminationRule(
                transaction_type="STOCK_ADJUSTMENT",
                role="STOCK_ADJUSTMENT_EXPENSE",
                account_id=account.id,
                priority=0,
                is_active=True,
                created_by="system",
                updated_by="system",
            )
        )
    session.flush()
    return account


@pytest.fixture()
def stock_session(platform_engine: Engine) -> Iterator[Session]:
    truncate_master_data(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        seed_identity(session, admin_login=ADMIN_LOGIN, admin_password=ADMIN_PASSWORD)
        seed_ledger_defaults(session)
        seed_adjustment_expense(session)
        FiscalCalendarService(session).generate_fiscal_year(actor="system")
        session.commit()
        yield session
        session.rollback()
    truncate_master_data(platform_engine)


@pytest.fixture()
def stock_client(
    app: FastAPI,
    stock_session: Session,
    platform_engine: Engine,
) -> Iterator[TestClient]:
    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)

    def override_get_db() -> Iterator[Session]:
        with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()


@pytest.fixture()
def admin_client(stock_client: TestClient, platform_engine: Engine) -> TestClient:
    sign_in(stock_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    return stock_client
