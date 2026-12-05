"""OpenAPI contract tests."""

from __future__ import annotations

from fastapi.testclient import TestClient


def test_openapi_schema_includes_system_routes(client: TestClient) -> None:
    response = client.get("/openapi.json")

    assert response.status_code == 200
    paths = response.json()["paths"]
    assert "/api/v1/health" in paths
    assert "/api/v1/ready" in paths
    assert "/" not in paths
