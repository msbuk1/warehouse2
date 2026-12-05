"""Error envelope tests."""

from __future__ import annotations

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient


def test_unknown_path_returns_not_found_envelope(client: TestClient) -> None:
    response = client.get("/api/v1/does-not-exist")

    assert response.status_code == 404
    error = response.json()["error"]
    assert error["code"] == "not_found"
    assert error["message"] == "Not Found"
    assert error["details"] is None
    assert isinstance(error["request_id"], str)
    assert response.headers["X-Request-ID"] == error["request_id"]


def test_validation_error_returns_envelope(app: FastAPI) -> None:
    @app.get("/_test/validation")
    def _validation(value: int) -> dict[str, int]:
        return {"value": value}

    with TestClient(app) as client:
        response = client.get("/_test/validation", params={"value": "not-a-number"})

    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "validation_error"
    assert error["message"] == "Request validation failed."
    errors = error["details"]["errors"]
    assert errors
    assert errors[0]["loc"][-1] == "value"


def test_http_exception_with_non_string_detail_uses_status_phrase(app: FastAPI) -> None:
    @app.get("/_test/http-error")
    def _http_error() -> None:
        raise HTTPException(status_code=400, detail={"field": "bad"})

    with TestClient(app) as client:
        response = client.get("/_test/http-error")

    assert response.status_code == 400
    error = response.json()["error"]
    assert error["code"] == "http_error"
    assert error["message"] == "Bad Request"


def test_http_exception_with_unknown_status_uses_generic_message(app: FastAPI) -> None:
    @app.get("/_test/http-error-unknown-status")
    def _http_error() -> None:
        raise HTTPException(status_code=499, detail={"field": "bad"})

    with TestClient(app) as client:
        response = client.get("/_test/http-error-unknown-status")

    assert response.status_code == 499
    error = response.json()["error"]
    assert error["code"] == "http_error"
    assert error["message"] == "HTTP error"


def test_unhandled_exception_returns_internal_error_envelope(app: FastAPI) -> None:
    @app.get("/_test/unhandled")
    def _unhandled() -> None:
        raise RuntimeError("boom")

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/_test/unhandled")

    assert response.status_code == 500
    assert "boom" not in response.text
    error = response.json()["error"]
    assert error["code"] == "internal_error"
    assert error["message"] == "An unexpected error occurred."
    assert error["details"] is None
    assert isinstance(error["request_id"], str)
    assert response.headers["X-Request-ID"] == error["request_id"]
