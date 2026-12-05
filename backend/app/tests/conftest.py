"""Shared pytest fixtures.

The database URL is a dummy on purpose: the suite must never connect to
PostgreSQL. The environment is configured and the settings cache cleared
before ``app.main`` is imported.
"""

from __future__ import annotations

import os
from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

os.environ["WAREHOUSE2_DATABASE_URL"] = (
    "postgresql+psycopg://test:test@localhost:5432/warehouse2_test"
)
os.environ["WAREHOUSE2_ENVIRONMENT"] = "test"

from app.core.config import get_settings

get_settings.cache_clear()

from app.main import create_app  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_settings_cache() -> Iterator[None]:
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture()
def app() -> Iterator[FastAPI]:
    application = create_app()
    yield application
    application.dependency_overrides.clear()


@pytest.fixture()
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client
