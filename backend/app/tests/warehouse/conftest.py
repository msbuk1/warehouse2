"""Fixtures for the warehouse tests."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.db import get_db
from app.domains.identity.seed import SeedResult, seed_identity
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, sign_in
from app.tests.masterdata_helpers import truncate_master_data


@pytest.fixture()
def masterdata_session(platform_engine: Engine) -> Iterator[Session]:
    truncate_master_data(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        yield session
        session.rollback()
    truncate_master_data(platform_engine)


@pytest.fixture()
def seeded_master_data(masterdata_session: Session) -> SeedResult:
    return seed_identity(
        masterdata_session,
        admin_login=ADMIN_LOGIN,
        admin_password=ADMIN_PASSWORD,
    )


@pytest.fixture()
def masterdata_client(
    app: FastAPI,
    seeded_master_data: SeedResult,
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
def admin_client(masterdata_client: TestClient, platform_engine: Engine) -> TestClient:
    sign_in(masterdata_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    return masterdata_client
