"""Readiness endpoint tests."""

from __future__ import annotations

from unittest.mock import MagicMock

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError

from app.core.db import get_db


def test_ready_returns_ok_when_database_answers(
    app: FastAPI,
    client: TestClient,
) -> None:
    session = MagicMock()
    app.dependency_overrides[get_db] = lambda: session

    response = client.get("/api/v1/ready")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "ok"}
    session.execute.assert_called_once()


def test_ready_returns_503_when_database_fails(
    app: FastAPI,
    client: TestClient,
) -> None:
    session = MagicMock()
    session.execute.side_effect = SQLAlchemyError("connection refused")
    app.dependency_overrides[get_db] = lambda: session

    response = client.get("/api/v1/ready")

    assert response.status_code == 503
    error = response.json()["error"]
    assert error["code"] == "service_unavailable"
    assert error["message"] == "Database is unavailable."
    assert error["details"] is None
    assert isinstance(error["request_id"], str)
    assert response.headers["X-Request-ID"] == error["request_id"]
