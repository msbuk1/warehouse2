"""HTTP security header tests."""

from __future__ import annotations

from typing import Literal

from fastapi.testclient import TestClient
from httpx2 import Response
from pydantic import SecretStr

from app.core.config import Settings
from app.main import create_app

_DUMMY_DATABASE_URL = "postgresql+psycopg://test:test@localhost:5432/warehouse2_test"


def _unhandled_exception_response(environment: Literal["test", "local"]) -> Response:
    application = create_app(
        Settings(
            environment=environment,
            database_url=SecretStr(_DUMMY_DATABASE_URL),
        )
    )

    @application.get("/_test/unhandled")
    def _unhandled() -> None:
        raise RuntimeError("boom")

    with TestClient(application, raise_server_exceptions=False) as client:
        return client.get("/_test/unhandled")


def test_health_response_carries_security_headers(client: TestClient) -> None:
    response = client.get("/api/v1/health")

    assert response.status_code == 200
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Referrer-Policy"] == "no-referrer"
    assert response.headers["Content-Security-Policy"] == (
        "default-src 'none'; frame-ancestors 'none'"
    )
    assert "Strict-Transport-Security" not in response.headers


def test_error_response_carries_security_headers(client: TestClient) -> None:
    response = client.get("/api/v1/does-not-exist")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Referrer-Policy"] == "no-referrer"
    assert response.headers["Content-Security-Policy"] == (
        "default-src 'none'; frame-ancestors 'none'"
    )


def test_local_environment_omits_content_security_policy() -> None:
    application = create_app(
        Settings(
            environment="local",
            database_url=SecretStr(_DUMMY_DATABASE_URL),
        )
    )

    with TestClient(application) as client:
        response = client.get("/api/v1/health")

    assert response.status_code == 200
    assert "Content-Security-Policy" not in response.headers
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Referrer-Policy"] == "no-referrer"
    assert "Strict-Transport-Security" not in response.headers


def test_unhandled_exception_response_carries_security_headers() -> None:
    response = _unhandled_exception_response("test")

    assert response.status_code == 500
    assert response.json()["error"]["code"] == "internal_error"
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Referrer-Policy"] == "no-referrer"
    assert response.headers["Content-Security-Policy"] == (
        "default-src 'none'; frame-ancestors 'none'"
    )
    assert "Strict-Transport-Security" not in response.headers


def test_unhandled_exception_in_local_omits_content_security_policy() -> None:
    response = _unhandled_exception_response("local")

    assert response.status_code == 500
    assert response.json()["error"]["code"] == "internal_error"
    assert "Content-Security-Policy" not in response.headers
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Referrer-Policy"] == "no-referrer"
    assert "Strict-Transport-Security" not in response.headers
