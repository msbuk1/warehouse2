"""ETag/If-Match: a mismatch returns 409 and nothing is written."""

from __future__ import annotations

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.api.deps import require_if_match
from app.api.errors import register_exception_handlers
from app.domains.platform.documents import etag_for_version, if_match_matches


def _edit_client(version: int) -> TestClient:
    application = FastAPI()
    register_exception_handlers(application)

    @application.post("/edit")
    def edit(request: Request) -> dict[str, bool]:
        require_if_match(request, version)
        return {"ok": True}

    return TestClient(application)


def test_X_11_concurrent_edit_returns_409() -> None:
    with _edit_client(3) as client:
        missing = client.post("/edit")
        stale = client.post("/edit", headers={"If-Match": '"2"'})
        current = client.post("/edit", headers={"If-Match": etag_for_version(3)})
        wildcard = client.post("/edit", headers={"If-Match": "*"})

    assert missing.status_code == 409
    assert stale.status_code == 409
    assert current.status_code == 200
    assert wildcard.status_code == 200
    assert etag_for_version(7) == '"7"'


@pytest.mark.parametrize(
    "if_match",
    [
        '"2-gzip"',
        'W/"2-gzip"',
        '"2-zstd"',
        'W/"2-zstd"',
        '"2-br"',
        'W/"2-br"',
        '"2-GZIP"',
        '"2-identity"',
        '"2-deflate"',
        '"1-gzip", "2-zstd"',
    ],
)
def test_X_11_if_match_accepts_proxy_encoded_etags(if_match: str) -> None:
    with _edit_client(2) as client:
        response = client.post("/edit", headers={"If-Match": if_match})

    assert response.status_code == 200


@pytest.mark.parametrize("if_match", ['"1-gzip"', 'W/"3-zstd"', '"2-gzip-extra"'])
def test_X_11_if_match_rejects_encoded_etag_for_other_version(if_match: str) -> None:
    with _edit_client(2) as client:
        response = client.post("/edit", headers={"If-Match": if_match})

    assert response.status_code == 409


def test_X_11_if_match_normalisation_covers_encoding_suffixes() -> None:
    assert if_match_matches('"2-gzip"', 2)
    assert if_match_matches('W/"2-zstd"', 2)
    assert if_match_matches('"2-br"', 2)
    assert not if_match_matches('"1-gzip"', 2)
