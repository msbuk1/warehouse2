"""UoM master data, quantity precision, ETags and idempotent writes (X-04)."""

from __future__ import annotations

import uuid
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.catalog.models import Uom
from app.domains.catalog.service import UomService
from app.tests.masterdata_helpers import (
    create_uom,
    idempotency_headers,
)


def test_unique_uom_code_is_rejected(admin_client: TestClient) -> None:
    create_uom(admin_client, code="EA", precision=0)

    duplicate = admin_client.post(
        "/api/v1/uoms",
        json={"code": "ea", "description": "Each again", "precision": 0},
        headers=idempotency_headers(),
    )

    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["code"] == "conflict"
    assert duplicate.json()["error"]["details"]["field"] == "code"


def test_X_04_quantity_rejects_excess_precision(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    each = create_uom(admin_client, code="EA", precision=0)
    kilogram = create_uom(admin_client, code="KG", precision=3)

    accepted = admin_client.post(
        f"/api/v1/uoms/{kilogram['id']}/validate-quantity",
        json={"value": "1.234"},
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["precision"] == 3

    for uom, value in ((kilogram, "1.2345"), (each, "1.5")):
        rejected = admin_client.post(
            f"/api/v1/uoms/{uom['id']}/validate-quantity",
            json={"value": value},
        )
        assert rejected.status_code == 422, rejected.text
        assert rejected.json()["error"]["code"] == "unprocessable"

    service = UomService(masterdata_session)
    with pytest.raises(UnprocessableError):
        service.validate_quantity(uom_id=uuid.UUID(kilogram["id"]), value=Decimal("1.2345"))
    assert service.validate_quantity(
        uom_id=uuid.UUID(kilogram["id"]), value=Decimal("1.234")
    ) == Decimal("1.234")


def test_uom_precision_range_is_enforced(admin_client: TestClient) -> None:
    too_precise = admin_client.post(
        "/api/v1/uoms",
        json={"code": "TOO", "description": "Too precise", "precision": 5},
        headers=idempotency_headers(),
    )
    negative = admin_client.post(
        "/api/v1/uoms",
        json={"code": "NEG", "description": "Negative", "precision": -1},
        headers=idempotency_headers(),
    )

    assert too_precise.status_code == 422
    assert negative.status_code == 422


def test_uom_etag_and_if_match(admin_client: TestClient) -> None:
    created = create_uom(admin_client, code="EA", precision=0)
    detail = admin_client.get(f"/api/v1/uoms/{created['id']}")
    assert detail.status_code == 200
    assert detail.headers["ETag"] == '"1"'

    missing = admin_client.patch(
        f"/api/v1/uoms/{created['id']}",
        json={"description": "Changed"},
        headers=idempotency_headers(),
    )
    assert missing.status_code == 409
    assert missing.json()["error"]["code"] == "conflict"

    stale = admin_client.patch(
        f"/api/v1/uoms/{created['id']}",
        json={"description": "Changed"},
        headers={**idempotency_headers(), "If-Match": '"0"'},
    )
    assert stale.status_code == 409

    updated = admin_client.patch(
        f"/api/v1/uoms/{created['id']}",
        json={"description": "Changed"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.headers["ETag"] == '"2"'
    assert updated.json()["version"] == 2
    assert updated.json()["description"] == "Changed"


def test_uom_post_is_idempotent(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    key = str(uuid.uuid4())
    payload = {"code": "BOX", "description": "Box", "precision": 0}

    first = admin_client.post("/api/v1/uoms", json=payload, headers={"Idempotency-Key": key})
    replay = admin_client.post("/api/v1/uoms", json=payload, headers={"Idempotency-Key": key})

    assert first.status_code == 201, first.text
    assert replay.status_code == 201
    assert replay.headers["ETag"] == first.headers["ETag"]
    assert replay.json() == first.json()

    conflict = admin_client.post(
        "/api/v1/uoms",
        json={"code": "BAG", "description": "Bag", "precision": 0},
        headers={"Idempotency-Key": key},
    )
    assert conflict.status_code == 409

    count = masterdata_session.execute(select(func.count()).select_from(Uom)).scalar_one()
    assert count == 1


def test_uom_patch_is_idempotent(admin_client: TestClient) -> None:
    created = create_uom(admin_client, code="EA", precision=0)
    key = str(uuid.uuid4())
    headers = {"Idempotency-Key": key, "If-Match": '"1"'}

    first = admin_client.patch(
        f"/api/v1/uoms/{created['id']}",
        json={"description": "Replayed"},
        headers=headers,
    )
    replay = admin_client.patch(
        f"/api/v1/uoms/{created['id']}",
        json={"description": "Replayed"},
        headers=headers,
    )

    assert first.status_code == 200, first.text
    assert replay.status_code == 200
    assert replay.headers["ETag"] == '"2"'
    assert replay.json() == first.json()


def test_uom_list_filter_and_sort(admin_client: TestClient) -> None:
    create_uom(admin_client, code="EA", precision=0)
    create_uom(admin_client, code="KG", precision=3)

    filtered = admin_client.get("/api/v1/uoms", params={"filter": "code:KG"})
    assert filtered.status_code == 200
    assert [item["code"] for item in filtered.json()["data"]] == ["KG"]

    sorted_response = admin_client.get("/api/v1/uoms", params={"sort": "-code"})
    assert [item["code"] for item in sorted_response.json()["data"]] == ["KG", "EA"]

    invalid = admin_client.get("/api/v1/uoms", params={"sort": "unknown"})
    assert invalid.status_code == 422
