"""ETag/If-Match: a mismatch returns 409 and nothing is written."""

from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.api.deps import require_if_match
from app.api.errors import register_exception_handlers
from app.domains.platform.documents import etag_for_version


def test_X_11_concurrent_edit_returns_409() -> None:
    application = FastAPI()
    register_exception_handlers(application)

    @application.post("/edit")
    def edit(request: Request) -> dict[str, bool]:
        require_if_match(request, 3)
        return {"ok": True}

    with TestClient(application) as client:
        missing = client.post("/edit")
        stale = client.post("/edit", headers={"If-Match": '"2"'})
        current = client.post("/edit", headers={"If-Match": etag_for_version(3)})
        wildcard = client.post("/edit", headers={"If-Match": "*"})

    assert missing.status_code == 409
    assert stale.status_code == 409
    assert current.status_code == 200
    assert wildcard.status_code == 200
    assert etag_for_version(7) == '"7"'
