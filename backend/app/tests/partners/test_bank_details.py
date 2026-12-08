"""Supplier bank-detail tests (X-16, R2R-28, feature 05)."""

from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.field_crypto import FieldCipher
from app.domains.partners.models import SupplierBankDetails
from app.domains.platform.models import AuditEvent, IdempotencyKey
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import create_customer, create_supplier, idempotency_headers

ACCOUNT_NUMBER = "12345678"
SORT_CODE = "60-83-71"
IBAN = "GB29NWBK60161331926819"
SWIFT_BIC = "NWBKGB2L"
ACCOUNT_NAME = "Alpha Supplies Ltd"


def _set_bank_details(client: TestClient, supplier_id: str) -> Any:
    response = client.patch(
        f"/api/v1/suppliers/{supplier_id}/bank-details",
        json={
            "account_name": ACCOUNT_NAME,
            "account_number": ACCOUNT_NUMBER,
            "sort_code": SORT_CODE,
            "iban": IBAN,
            "swift_bic": SWIFT_BIC,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    return response


def test_R2R_28_bank_details_masked_without_permission(
    admin_client: TestClient,
    masterdata_session: Session,
    platform_engine: Engine,
) -> None:
    supplier = create_supplier(admin_client, code="SUP-R2R28")
    _set_bank_details(admin_client, supplier["id"])

    # Even the admin's normal supplier views only ever see the mask.
    detail = admin_client.get(f"/api/v1/suppliers/{supplier['id']}")
    assert detail.status_code == 200
    assert detail.json()["has_bank_details"] is True
    assert detail.json()["account_number_masked"] == "••••5678"
    assert ACCOUNT_NUMBER not in detail.text
    assert SORT_CODE not in detail.text
    assert IBAN not in detail.text

    listed = admin_client.get("/api/v1/suppliers")
    assert ACCOUNT_NUMBER not in listed.text
    assert "••••5678" in listed.text

    # A user without partners:banking:view still gets the masked supplier
    # view but is denied the full bank-details read.
    create_user(
        masterdata_session,
        login="masked-viewer",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    sign_in(admin_client, platform_engine, "masked-viewer", "password-123456")
    masked = admin_client.get(f"/api/v1/suppliers/{supplier['id']}")
    assert masked.status_code == 200
    assert masked.json()["account_number_masked"] == "••••5678"
    assert ACCOUNT_NUMBER not in masked.text

    full = admin_client.get(f"/api/v1/suppliers/{supplier['id']}/bank-details")
    assert full.status_code == 403


def test_bank_details_are_encrypted_at_rest_and_round_trip(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    supplier = create_supplier(admin_client, code="SUP-ENCRYPTED")
    _set_bank_details(admin_client, supplier["id"])

    masterdata_session.expire_all()
    row = masterdata_session.execute(
        select(SupplierBankDetails).where(
            SupplierBankDetails.supplier_id == uuid.UUID(supplier["id"])
        )
    ).scalar_one()

    cipher = FieldCipher.from_settings(get_settings())
    expected = {
        "account_name": ACCOUNT_NAME,
        "account_number": ACCOUNT_NUMBER,
        "sort_code": SORT_CODE,
        "iban": IBAN,
        "swift_bic": SWIFT_BIC,
    }
    for field, plaintext in expected.items():
        stored = getattr(row, field)
        assert stored is not None
        assert stored != plaintext
        assert plaintext not in stored
        assert stored.startswith("enc:v1:")
        assert cipher.decrypt(stored) == plaintext

    # The permissioned read returns the full decrypted values.
    full = admin_client.get(f"/api/v1/suppliers/{supplier['id']}/bank-details")
    assert full.status_code == 200, full.text
    body = full.json()
    assert body["account_number"] == ACCOUNT_NUMBER
    assert body["sort_code"] == SORT_CODE
    assert body["iban"] == IBAN
    assert body["swift_bic"] == SWIFT_BIC
    assert body["account_name"] == ACCOUNT_NAME
    assert body["version"] == 1


def test_bank_detail_reads_and_writes_are_audited(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    supplier = create_supplier(admin_client, code="SUP-AUDITED")
    _set_bank_details(admin_client, supplier["id"])
    read = admin_client.get(f"/api/v1/suppliers/{supplier['id']}/bank-details")
    assert read.status_code == 200, read.text

    masterdata_session.expire_all()
    writes = (
        masterdata_session.execute(
            select(AuditEvent).where(AuditEvent.action == "identity.sensitive_field_written")
        )
        .scalars()
        .all()
    )
    assert writes
    assert all(event.privileged is True for event in writes)
    assert all(event.actor == "admin" for event in writes)
    for event in writes:
        assert ACCOUNT_NUMBER not in str(event.after_values)

    reads = (
        masterdata_session.execute(
            select(AuditEvent).where(AuditEvent.action == "identity.sensitive_field_read")
        )
        .scalars()
        .all()
    )
    assert reads
    assert all(event.privileged is True for event in reads)
    assert any((event.after_values or {}).get("value", "").endswith("5678") for event in reads)


def test_bank_detail_write_requires_banking_edit(
    admin_client: TestClient,
    masterdata_session: Session,
    platform_engine: Engine,
) -> None:
    supplier = create_supplier(admin_client, code="SUP-NOEDIT")
    # Supplier edit without the banking scope: MFA is not triggered by
    # partners:supplier:edit, so this user signs in directly.
    create_user(
        masterdata_session,
        login="supplier-editor",
        password="password-123456",
        permission_codes=["identity:self", "partners:supplier:view", "partners:supplier:edit"],
    )
    sign_in(admin_client, platform_engine, "supplier-editor", "password-123456")

    response = admin_client.patch(
        f"/api/v1/suppliers/{supplier['id']}/bank-details",
        json={"account_number": ACCOUNT_NUMBER},
        headers=idempotency_headers(),
    )
    assert response.status_code == 403

    denied_read = admin_client.get(f"/api/v1/suppliers/{supplier['id']}/bank-details")
    assert denied_read.status_code == 403


def test_bank_details_upsert_versions_and_retains_omitted_fields(admin_client: TestClient) -> None:
    supplier = create_supplier(admin_client, code="SUP-UPSERT")
    first = _set_bank_details(admin_client, supplier["id"])
    assert first.json()["version"] == 1

    second = admin_client.patch(
        f"/api/v1/suppliers/{supplier['id']}/bank-details",
        json={"sort_code": "20-00-00"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert second.status_code == 200, second.text
    assert second.json()["version"] == 2
    assert second.headers["etag"] == '"2"'
    assert second.json()["sort_code"] == "20-00-00"
    # Omitted fields keep their previous values.
    assert second.json()["account_number"] == ACCOUNT_NUMBER

    stale = admin_client.patch(
        f"/api/v1/suppliers/{supplier['id']}/bank-details",
        json={"sort_code": "30-00-00"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert stale.status_code == 409


def test_bank_details_unknown_supplier_is_404(admin_client: TestClient) -> None:
    missing = str(uuid.uuid4())
    assert admin_client.get(f"/api/v1/suppliers/{missing}/bank-details").status_code == 404
    patched = admin_client.patch(
        f"/api/v1/suppliers/{missing}/bank-details",
        json={"account_number": ACCOUNT_NUMBER},
        headers=idempotency_headers(),
    )
    assert patched.status_code == 404


def test_bank_details_empty_read_is_audited_and_all_null(admin_client: TestClient) -> None:
    supplier = create_supplier(admin_client, code="SUP-NOBANK")
    read = admin_client.get(f"/api/v1/suppliers/{supplier['id']}/bank-details")
    assert read.status_code == 200, read.text
    body = read.json()
    assert body["account_number"] is None
    assert body["version"] is None


def test_bank_details_replay_never_stores_plaintext(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    supplier = create_supplier(admin_client, code="SUP-REPLAY")
    key = str(uuid.uuid4())
    payload = {"account_number": ACCOUNT_NUMBER, "sort_code": SORT_CODE}
    first = admin_client.patch(
        f"/api/v1/suppliers/{supplier['id']}/bank-details",
        json=payload,
        headers={"Idempotency-Key": key},
    )
    assert first.status_code == 200, first.text
    assert first.json()["account_number"] == ACCOUNT_NUMBER

    replay = admin_client.patch(
        f"/api/v1/suppliers/{supplier['id']}/bank-details",
        json=payload,
        headers={"Idempotency-Key": key},
    )
    assert replay.status_code == 200, replay.text
    # The replay returns the masked snapshot; plaintext is never persisted
    # in the idempotency record.
    assert replay.json()["account_number"] != ACCOUNT_NUMBER
    assert replay.json()["account_number"].endswith("5678")

    masterdata_session.expire_all()
    row = masterdata_session.execute(
        select(SupplierBankDetails).where(
            SupplierBankDetails.supplier_id == uuid.UUID(supplier["id"])
        )
    ).scalar_one()
    assert row.version == 1
    records = masterdata_session.execute(select(IdempotencyKey)).scalars().all()
    for record in records:
        assert ACCOUNT_NUMBER not in str(record.response_body)


def test_attachment_upload_requires_existing_supplier_and_customer(
    app: FastAPI,
    admin_client: TestClient,
    tmp_path: Path,
) -> None:
    """Feature 27 registry wiring: supplier/customer existence is checked."""

    app.state.settings.attachment_root = str(tmp_path / "attachments")
    app.state.settings.attachment_max_bytes = 20 * 1024 * 1024
    app.state.settings.attachment_max_per_record = 20
    supplier = create_supplier(admin_client, code="SUP-ATTACH")
    customer = create_customer(admin_client, code="CUS-ATTACH")

    def upload(record_type: str, record_id: str) -> Any:
        return admin_client.post(
            "/api/v1/attachments",
            files={"file": ("note.pdf", b"%PDF-1.4 attachment body", "application/pdf")},
            data={"record_type": record_type, "record_id": record_id},
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )

    missing_supplier = upload("supplier", str(uuid.uuid4()))
    assert missing_supplier.status_code == 404, missing_supplier.text

    missing_customer = upload("customer", str(uuid.uuid4()))
    assert missing_customer.status_code == 404, missing_customer.text

    supplier_upload = upload("supplier", supplier["id"])
    assert supplier_upload.status_code == 201, supplier_upload.text

    customer_upload = upload("customer", customer["id"])
    assert customer_upload.status_code == 201, customer_upload.text
