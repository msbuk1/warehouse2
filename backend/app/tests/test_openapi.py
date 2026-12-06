"""OpenAPI contract tests."""

from __future__ import annotations

from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient


def test_openapi_schema_includes_system_routes(client: TestClient) -> None:
    application = cast(FastAPI, client.app)
    paths = application.openapi()["paths"]

    assert "/api/v1/health" in paths
    assert "/api/v1/ready" in paths
    assert "/api/v1/auth/sign-in" in paths
    assert "/api/v1/admin/users" in paths
    assert "/api/v1/audit" in paths
    assert "/" not in paths
