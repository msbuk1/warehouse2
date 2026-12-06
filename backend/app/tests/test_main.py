"""Application factory and root endpoint tests."""

from __future__ import annotations

from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import get_settings


def test_root_reports_service_and_links(client: TestClient) -> None:
    settings = get_settings()

    response = client.get("/")

    assert response.status_code == 200
    assert response.json() == {
        "service": settings.app_name,
        "version": settings.app_version,
        "docs": "/docs",
        "openapi": "/openapi.json",
        "health": "/api/v1/health",
        "ready": "/api/v1/ready",
    }


def test_root_is_excluded_from_openapi_schema(client: TestClient) -> None:
    application = cast(FastAPI, client.app)
    schema = application.openapi()

    assert "/" not in schema["paths"]
