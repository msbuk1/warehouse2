"""Liveness endpoint tests."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.core.config import get_settings


def test_health_returns_settings_data(client: TestClient) -> None:
    settings = get_settings()

    response = client.get("/api/v1/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": settings.app_name,
        "version": settings.app_version,
        "environment": "test",
    }
    assert response.headers.get("X-Request-ID")
