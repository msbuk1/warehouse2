"""Attachment store tests (X-31, X-32, feature 27)."""

from __future__ import annotations

import hashlib
import uuid
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.domains.identity.context import ActorContext
from app.domains.identity.dependencies import require_authenticated
from app.domains.platform.attachments.service import ATTACHMENT_CLEANUP_JOB_TYPE
from app.domains.platform.jobs import JobService
from app.domains.sales.orders.models import SalesOrder
from app.tests.platform.conftest import PLATFORM_ACTOR
from app.worker import process_once

_PDF = b"%PDF-1.4 attachment body"


@pytest.fixture()
def attachment_client(
    app: FastAPI, db_client: TestClient, tmp_path: Path
) -> Iterator[tuple[TestClient, Path]]:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    app.state.settings.attachment_max_bytes = 20 * 1024 * 1024
    app.state.settings.attachment_max_per_record = 20
    yield db_client, tmp_path / "attachments"


def _set_actor(app: FastAPI, permissions: frozenset[str]) -> None:
    actor = ActorContext(
        user_id=PLATFORM_ACTOR.user_id,
        login=PLATFORM_ACTOR.login,
        display_name=PLATFORM_ACTOR.display_name,
        permissions=permissions,
    )
    app.dependency_overrides[require_authenticated] = lambda: actor


def _upload(
    client: TestClient,
    *,
    # goods_receipt is still existence-unchecked (its checker lands with
    # feature 10); purchase_order gained a real checker in feature 09, and
    # the store mechanics exercised here do not need a real order row.
    record_type: str = "goods_receipt",
    record_id: uuid.UUID | None = None,
    filename: str = "note.pdf",
    content: bytes = _PDF,
    mime: str = "application/pdf",
) -> Response:
    return client.post(
        "/api/v1/attachments",
        files={"file": (filename, content, mime)},
        data={"record_type": record_type, "record_id": str(record_id or uuid.uuid4())},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )


def _upload_ok(client: TestClient, **kwargs: Any) -> dict[str, Any]:
    response = _upload(client, **kwargs)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _supersede(
    client: TestClient,
    attachment_id: str,
    *,
    reason: str,
    filename: str = "replacement.pdf",
    content: bytes = b"%PDF-1.4 replacement body",
    mime: str = "application/pdf",
) -> Response:
    return client.post(
        f"/api/v1/attachments/{attachment_id}/supersede",
        files={"file": (filename, content, mime)},
        data={"reason": reason},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )


def _stored_files(root: Path) -> list[Path]:
    if not root.exists():
        return []
    return [path for path in root.rglob("*") if path.is_file() and ".tmp" not in path.parts]


def _run_cleanup(app: FastAPI, platform_engine: Engine) -> None:
    with Session(platform_engine) as session:
        JobService(session).create(
            job_type=ATTACHMENT_CLEANUP_JOB_TYPE, requested_by=PLATFORM_ACTOR.login
        )
        session.commit()
    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)
    run = process_once(
        session_factory=factory,
        publish=lambda _message: None,
        settings=app.state.settings,
    )
    assert run.jobs_processed == 1


def test_X_31_duplicate_file_is_stored_once(
    attachment_client: tuple[TestClient, Path],
) -> None:
    client, root = attachment_client
    record_a = uuid.uuid4()
    record_b = uuid.uuid4()

    first = _upload_ok(client, record_id=record_a)
    second = _upload_ok(client, record_id=record_b)
    assert second["id"] != first["id"]
    assert second["sha256"] == first["sha256"]
    assert len(_stored_files(root)) == 1

    # The same hash already ACTIVE on the same record returns the existing row.
    replay = _upload(client, record_id=record_a)
    assert replay.status_code == 200, replay.text
    assert replay.json()["id"] == first["id"]
    assert len(_stored_files(root)) == 1


def test_X_31_attachment_is_content_addressed(
    attachment_client: tuple[TestClient, Path],
) -> None:
    client, root = attachment_client
    body = _upload_ok(client)

    expected = hashlib.sha256(_PDF).hexdigest()
    assert body["sha256"] == expected
    stored_path = root / expected[:2] / expected[2:4] / expected
    assert stored_path.read_bytes() == _PDF


def test_X_31_file_size_limit_is_enforced(
    app: FastAPI, attachment_client: tuple[TestClient, Path]
) -> None:
    client, root = attachment_client
    app.state.settings.attachment_max_bytes = 8

    response = _upload(client, content=b"0123456789abcdef")
    assert response.status_code == 422, response.text
    assert _stored_files(root) == []


def test_X_31_disallowed_type_is_rejected(
    attachment_client: tuple[TestClient, Path],
) -> None:
    client, _root = attachment_client

    executable = _upload(
        client, filename="evil.exe", content=b"MZ", mime="application/x-msdownload"
    )
    assert executable.status_code == 422, executable.text

    archive = _upload(client, filename="data.zip", content=b"PK", mime="application/zip")
    assert archive.status_code == 422, archive.text

    mismatched = _upload(client, filename="fake.pdf", content=_PDF, mime="text/plain")
    assert mismatched.status_code == 422, mismatched.text


def test_X_31_attachment_count_limit_is_enforced(
    app: FastAPI, attachment_client: tuple[TestClient, Path]
) -> None:
    client, _root = attachment_client
    app.state.settings.attachment_max_per_record = 2
    record_id = uuid.uuid4()

    _upload_ok(client, record_id=record_id, filename="one.pdf", content=b"%PDF one")
    _upload_ok(client, record_id=record_id, filename="two.pdf", content=b"%PDF two")
    third = _upload(client, record_id=record_id, filename="three.pdf", content=b"%PDF three")
    assert third.status_code == 422, third.text


def test_X_31_orphan_file_is_cleaned_up(
    app: FastAPI,
    attachment_client: tuple[TestClient, Path],
    platform_engine: Engine,
) -> None:
    client, root = attachment_client

    status = client.get("/api/v1/attachments/cleanup/status")
    assert status.status_code == 200, status.text
    assert status.json() == {"last_run_at": None, "orphans_removed": None, "missing_files": 0}

    body = _upload_ok(client)
    referenced_path = root / body["sha256"][:2] / body["sha256"][2:4] / body["sha256"]

    orphan_sha = hashlib.sha256(b"orphan-bytes").hexdigest()
    orphan_path = root / orphan_sha[:2] / orphan_sha[2:4] / orphan_sha
    orphan_path.parent.mkdir(parents=True, exist_ok=True)
    orphan_path.write_bytes(b"orphan-bytes")

    _run_cleanup(app, platform_engine)

    assert not orphan_path.exists()
    assert referenced_path.exists()
    status = client.get("/api/v1/attachments/cleanup/status")
    assert status.json()["orphans_removed"] == 1
    assert status.json()["missing_files"] == 0
    assert status.json()["last_run_at"] is not None

    # A referenced file missing on disk is reported, never row-deleted.
    referenced_path.unlink()
    _run_cleanup(app, platform_engine)
    status = client.get("/api/v1/attachments/cleanup/status")
    assert status.json()["orphans_removed"] == 0
    assert status.json()["missing_files"] == 1
    assert client.get(f"/api/v1/attachments/{body['id']}").status_code == 200


def test_X_31_download_verifies_hash(
    attachment_client: tuple[TestClient, Path],
) -> None:
    client, root = attachment_client
    body = _upload_ok(client)

    stored_path = root / body["sha256"][:2] / body["sha256"][2:4] / body["sha256"]
    stored_path.write_bytes(b"tampered bytes")

    response = client.get(f"/api/v1/attachments/{body['id']}/content")
    assert response.status_code == 409, response.text
    assert response.content != _PDF


def test_X_32_attachment_requires_record_view_permission(
    app: FastAPI, attachment_client: tuple[TestClient, Path]
) -> None:
    client, _root = attachment_client
    body = _upload_ok(client)

    _set_actor(app, frozenset({"documents:attachment:view"}))
    assert client.get(f"/api/v1/attachments/{body['id']}").status_code == 403
    assert client.get(f"/api/v1/attachments/{body['id']}/content").status_code == 403

    _set_actor(app, frozenset({"purchasing:receipt:view"}))
    assert client.get(f"/api/v1/attachments/{body['id']}").status_code == 403
    assert client.get(f"/api/v1/attachments/{body['id']}/content").status_code == 403


def test_X_32_supersede_requires_reason(
    attachment_client: tuple[TestClient, Path],
) -> None:
    client, _root = attachment_client
    body = _upload_ok(client)

    blank = _supersede(client, body["id"], reason="   ")
    assert blank.status_code == 422, blank.text

    current = client.get(f"/api/v1/attachments/{body['id']}")
    assert current.status_code == 200
    assert current.json()["status"] == "ACTIVE"


def test_X_32_attachment_is_never_deleted(
    attachment_client: tuple[TestClient, Path],
) -> None:
    client, _root = attachment_client
    body = _upload_ok(client)

    replacement = _supersede(client, body["id"], reason="Wrong delivery note.")
    assert replacement.status_code == 201, replacement.text
    assert replacement.json()["supersedes_id"] == body["id"]
    assert replacement.json()["supersede_reason"] == "Wrong delivery note."

    deleted = client.delete(f"/api/v1/attachments/{body['id']}")
    assert deleted.status_code == 405, deleted.text

    old = client.get(f"/api/v1/attachments/{body['id']}")
    assert old.status_code == 200
    assert old.json()["status"] == "SUPERSEDED"
    old_content = client.get(f"/api/v1/attachments/{body['id']}/content")
    assert old_content.status_code == 200
    assert old_content.content == _PDF


def test_X_32_no_public_url_exists(
    app: FastAPI, attachment_client: tuple[TestClient, Path]
) -> None:
    client, root = attachment_client
    response = _upload(client)
    assert response.status_code == 201, response.text
    body = response.json()

    assert set(body) == {
        "id",
        "sha256",
        "original_filename",
        "mime_type",
        "byte_size",
        "record_type",
        "record_id",
        "status",
        "supersedes_id",
        "supersede_reason",
        "uploader_id",
        "uploader",
        "created_at",
        "updated_at",
    }
    assert str(root) not in response.text
    for value in body.values():
        if isinstance(value, str):
            assert not Path(value).is_absolute()

    app.dependency_overrides.pop(require_authenticated, None)
    unauthenticated = client.get(f"/api/v1/attachments/{body['id']}/content")
    assert unauthenticated.status_code == 401, unauthenticated.text


def test_X_32_unknown_record_type_is_rejected(
    attachment_client: tuple[TestClient, Path],
) -> None:
    client, _root = attachment_client

    response = _upload(client, record_type="invoice")
    assert response.status_code == 422, response.text

    listed = client.get(f"/api/v1/records/invoice/{uuid.uuid4()}/attachments")
    assert listed.status_code == 422, listed.text

    searched = client.get("/api/v1/attachments", params={"record_type": "invoice"})
    assert searched.status_code == 422, searched.text


def test_X_32_attachment_search_excludes_unviewable_record_types(
    app: FastAPI, attachment_client: tuple[TestClient, Path], platform_engine: Engine
) -> None:
    client, _root = attachment_client
    token = uuid.uuid4().hex[:8]
    # sales_order gained a real existence checker in feature 15, so the
    # upload target must be a real row (a bare Planned-shaped header).
    with Session(platform_engine, expire_on_commit=False) as session:
        sales_record = uuid.uuid4()
        session.add(
            SalesOrder(
                id=sales_record,
                document_type="SALES_ORDER",
                document_number=f"SO-{token.upper()}",
                status=20,
                version=1,
                currency_code="GBP",
                order_date=date.today(),
                created_by="test",
                updated_by="test",
            )
        )
        session.commit()
    _upload_ok(client, filename=f"{token}-order.pdf", record_type="goods_receipt")
    _upload_ok(
        client, filename=f"{token}-sale.pdf", record_type="sales_order", record_id=sales_record
    )

    _set_actor(app, frozenset({"documents:attachment:view", "purchasing:receipt:view"}))
    searched = client.get("/api/v1/attachments", params={"filename": token})
    assert searched.status_code == 200, searched.text
    names = [row["original_filename"] for row in searched.json()["data"]]
    assert names == [f"{token}-order.pdf"]

    listed = client.get(f"/api/v1/records/sales_order/{sales_record}/attachments")
    assert listed.status_code == 403, listed.text


def test_attachment_search_filters_by_filename_type_and_date(
    attachment_client: tuple[TestClient, Path],
    platform_engine: Engine,
) -> None:
    client, _root = attachment_client
    # The payment checker landed with feature 12: seed a real payment row
    # (plus its supplier/method parents) to attach against.
    from decimal import Decimal

    from app.domains.finance.payments.models import Payment
    from app.domains.partners.models import PaymentMethod, Supplier

    suffix = uuid.uuid4().hex[:8].upper()
    with Session(platform_engine) as session:
        supplier = Supplier(
            code=f"SUP-{suffix}",
            name="Attachment Supplier",
            created_by="platform-test",
            updated_by="platform-test",
        )
        method = PaymentMethod(
            code=f"BACS-{suffix}",
            name="Attachment BACS",
            created_by="platform-test",
            updated_by="platform-test",
        )
        session.add_all([supplier, method])
        session.flush()
        payment = Payment(
            document_type="PAYMENT",
            document_number=f"PAY-{suffix}",
            status="POSTED",
            version=1,
            payment_type="PAYMENT",
            party_type="SUPPLIER",
            source_type="MANUAL_ENTRY",
            supplier_id=supplier.id,
            payment_method_id=method.id,
            amount=Decimal("1.00"),
            amount_base=Decimal("1.00"),
            allocated_amount=Decimal("1.00"),
            unallocated_amount=Decimal("0.00"),
            document_date=date.today(),
            accounting_date=date.today(),
            created_by="platform-test",
            updated_by="platform-test",
        )
        session.add(payment)
        session.commit()
        payment_id = payment.id
    _upload_ok(client, filename="alpha-invoice.pdf", record_type="payment", record_id=payment_id)
    _upload_ok(client, filename="beta-receipt.pdf", record_type="goods_receipt")

    by_name = client.get("/api/v1/attachments", params={"filename": "ALPHA"})
    assert by_name.status_code == 200, by_name.text
    assert [row["original_filename"] for row in by_name.json()["data"]] == ["alpha-invoice.pdf"]

    by_type = client.get(
        "/api/v1/attachments",
        params={"filename": "beta", "record_type": "goods_receipt"},
    )
    assert [row["original_filename"] for row in by_type.json()["data"]] == ["beta-receipt.pdf"]

    today = datetime.now(UTC).date()
    in_range = client.get(
        "/api/v1/attachments",
        params={"from": today.isoformat(), "to": today.isoformat()},
    )
    assert in_range.json()["pagination"]["total"] == 2

    tomorrow = (today + timedelta(days=1)).isoformat()
    out_of_range = client.get("/api/v1/attachments", params={"from": tomorrow, "to": tomorrow})
    assert out_of_range.json()["pagination"]["total"] == 0

    by_uploader = client.get("/api/v1/attachments", params={"uploader": "PLATFORM"})
    assert by_uploader.json()["pagination"]["total"] == 2
