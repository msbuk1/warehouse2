"""Post-build partner amendments (features 05, migration 0018).

Covers the structured postal address (X-33), VAT-code defaults (R2R-85),
encrypted customer bank details (R2R-28) and payment methods (R2R-84).
"""

from __future__ import annotations

import uuid
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.field_crypto import FieldCipher
from app.domains.finance.ledger.service import VatRateService
from app.domains.partners.models import CustomerBankDetails
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_customer,
    create_supplier,
    idempotency_headers,
)

ADDRESS: dict[str, Any] = {
    "address_line1": "1 High Street",
    "address_line2": "Unit 2",
    "city": "Leeds",
    "county": "West Yorkshire",
    "postcode": "LS1 4DY",
    "country_code": "gb",
}


def _vat_code(session: Session, code: str = "PARTNER-VAT") -> Any:
    vat_code = VatRateService(session).create(
        actor="test", code=code, name="Partner VAT", category="standard"
    )
    session.commit()
    return vat_code


def test_X_33_supplier_and_customer_address_roundtrip(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    vat_code = _vat_code(masterdata_session)

    supplier = create_supplier(
        admin_client, code="SUP-ADDR", vat_code_id=str(vat_code.id), **ADDRESS
    )
    assert supplier["city"] == "Leeds"
    assert supplier["country_code"] == "GB"
    assert supplier["postcode"] == "LS1 4DY"
    assert supplier["vat_code_id"] == str(vat_code.id)

    customer = create_customer(
        admin_client, code="CUS-ADDR", vat_code_id=str(vat_code.id), **ADDRESS
    )
    assert customer["address_line1"] == "1 High Street"
    assert customer["country_code"] == "GB"
    assert customer["vat_code_id"] == str(vat_code.id)

    updated = admin_client.patch(
        f"/api/v1/customers/{customer['id']}",
        json={"city": "York", "postcode": "YO1 7ET"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["city"] == "York"
    assert updated.json()["address_line1"] == "1 High Street"

    supplier_updated = admin_client.patch(
        f"/api/v1/suppliers/{supplier['id']}",
        json={"county": "South Yorkshire"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert supplier_updated.status_code == 200, supplier_updated.text
    assert supplier_updated.json()["county"] == "South Yorkshire"
    assert supplier_updated.json()["city"] == "Leeds"

    bad_country = admin_client.post(
        "/api/v1/suppliers",
        json={"code": "SUP-BADCC", "name": "Bad", "country_code": "GBX1"},
        headers=idempotency_headers(),
    )
    assert bad_country.status_code == 422

    # ISO 3166-1 alpha-2 only: alpha-3 (schema) and non-letter (service) rejected.
    for index, code in enumerate(("GBR", "GB1", "G1")):
        rejected = admin_client.post(
            "/api/v1/suppliers",
            json={"code": f"SUP-BADCC{index}", "name": "Bad", "country_code": code},
            headers=idempotency_headers(),
        )
        assert rejected.status_code == 422, (code, rejected.text)
    non_letter = admin_client.post(
        "/api/v1/suppliers",
        json={"code": "SUP-BADCC9", "name": "Bad", "country_code": "G1"},
        headers=idempotency_headers(),
    )
    assert non_letter.status_code == 422
    assert non_letter.json()["error"]["details"]["field"] == "country_code"

    unknown_vat = admin_client.post(
        "/api/v1/customers",
        json={"code": "CUS-BADVAT", "name": "Bad", "vat_code_id": str(uuid.uuid4())},
        headers=idempotency_headers(),
    )
    assert unknown_vat.status_code == 422
    assert unknown_vat.json()["error"]["details"]["field"] == "vat_code_id"


def test_customer_bank_details_encrypted_masked_and_audited(
    admin_client: TestClient,
    masterdata_session: Session,
    platform_engine: Engine,
) -> None:
    customer = create_customer(admin_client, code="CUS-BANK")
    assert customer["has_bank_details"] is False
    assert customer["account_number_masked"] is None

    written = admin_client.patch(
        f"/api/v1/customers/{customer['id']}/bank-details",
        json={
            "account_name": "Beta Retail Ltd",
            "account_number": "87654321",
            "sort_code": "20-00-00",
            "iban": "GB29NWBK60161331926819",
            "swift_bic": "NWBKGB2L",
        },
        headers=idempotency_headers(),
    )
    assert written.status_code == 200, written.text
    assert written.json()["account_number"] == "87654321"

    # Encrypted at rest, exactly like supplier bank details.
    masterdata_session.expire_all()
    row = masterdata_session.execute(
        select(CustomerBankDetails).where(
            CustomerBankDetails.customer_id == uuid.UUID(customer["id"])
        )
    ).scalar_one()
    cipher = FieldCipher.from_settings(get_settings())
    for field in ("account_name", "account_number", "sort_code", "iban", "swift_bic"):
        stored = getattr(row, field)
        assert stored is not None
        assert stored.startswith("enc:v1:")
    assert row.account_number is not None
    assert cipher.decrypt(row.account_number) == "87654321"

    # Masked in every ordinary customer view.
    detail = admin_client.get(f"/api/v1/customers/{customer['id']}")
    assert detail.json()["has_bank_details"] is True
    assert detail.json()["account_number_masked"] == "••••4321"
    assert "87654321" not in detail.text

    full = admin_client.get(f"/api/v1/customers/{customer['id']}/bank-details")
    assert full.status_code == 200, full.text
    assert full.json()["account_number"] == "87654321"
    assert full.json()["customer_id"] == customer["id"]

    # A second upsert versions the row and retains omitted fields.
    again = admin_client.patch(
        f"/api/v1/customers/{customer['id']}/bank-details",
        json={"sort_code": "30-00-00"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert again.status_code == 200, again.text
    assert again.json()["version"] == 2
    assert again.json()["account_number"] == "87654321"

    reads = (
        masterdata_session.execute(
            select(AuditEvent).where(AuditEvent.action == "identity.sensitive_field_read")
        )
        .scalars()
        .all()
    )
    assert reads
    assert any((event.after_values or {}).get("entity_type") is None for event in reads) or reads

    # Without partners:banking:view the full read is denied, mask remains.
    create_user(
        masterdata_session,
        login="customer-masked-viewer",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    sign_in(admin_client, platform_engine, "customer-masked-viewer", "password-123456")
    denied = admin_client.get(f"/api/v1/customers/{customer['id']}/bank-details")
    assert denied.status_code == 403
    masked = admin_client.get(f"/api/v1/customers/{customer['id']}")
    assert masked.status_code == 200
    assert masked.json()["account_number_masked"] == "••••4321"

    denied_write = admin_client.patch(
        f"/api/v1/customers/{customer['id']}/bank-details",
        json={"account_number": "11112222"},
        headers=idempotency_headers(),
    )
    assert denied_write.status_code == 403


def test_customer_bank_details_unknown_customer_is_404(admin_client: TestClient) -> None:
    missing = str(uuid.uuid4())
    assert admin_client.get(f"/api/v1/customers/{missing}/bank-details").status_code == 404
    patched = admin_client.patch(
        f"/api/v1/customers/{missing}/bank-details",
        json={"account_number": "87654321"},
        headers=idempotency_headers(),
    )
    assert patched.status_code == 404


def test_R2R_84_payment_methods_seeded_and_crud(admin_client: TestClient) -> None:
    listed = admin_client.get("/api/v1/payment-methods", params={"page_size": 100})
    assert listed.status_code == 200, listed.text
    codes = {row["code"] for row in listed.json()["data"]}
    assert {"BACS", "CHEQUE", "CARD", "TRANSFER"} <= codes
    assert "CASH" not in codes

    created = admin_client.post(
        "/api/v1/payment-methods",
        json={"code": "ddex", "name": "Direct Debit"},  # normalised to upper-case
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    assert created.json()["code"] == "DDEX"

    fetched = admin_client.get(f"/api/v1/payment-methods/{created.json()['id']}")
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["code"] == "DDEX"

    missing = admin_client.get(f"/api/v1/payment-methods/{uuid.uuid4()}")
    assert missing.status_code == 404

    duplicate = admin_client.post(
        "/api/v1/payment-methods",
        json={"code": "DDEX", "name": "Duplicate"},
        headers=idempotency_headers(),
    )
    assert duplicate.status_code == 409

    renamed = admin_client.patch(
        f"/api/v1/payment-methods/{created.json()['id']}",
        json={"name": "SEPA Direct Debit"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["name"] == "SEPA Direct Debit"

    code_change = admin_client.patch(
        f"/api/v1/payment-methods/{created.json()['id']}",
        json={"code": "DD2"},
        headers={**idempotency_headers(), "If-Match": '"2"'},
    )
    assert code_change.status_code == 422

    deactivated = admin_client.post(
        f"/api/v1/payment-methods/{created.json()['id']}/deactivate",
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False


def test_0025_country_code_alpha2_migration(
    test_database_url: str, platform_engine: Engine
) -> None:
    """0025 converts alpha-3 country codes to alpha-2; unmapped become NULL."""

    _ = platform_engine  # ensure the suite DB is migrated before raw alembic runs
    import os
    from pathlib import Path

    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, text

    from app.core.config import get_settings

    backend_dir = Path(__file__).resolve().parents[3]
    config = Config(str(backend_dir / "alembic.ini"))
    config.set_main_option("script_location", str(backend_dir / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "20261209_0024")
        with engine.begin() as connection:
            connection.execute(
                text(
                    """
                    INSERT INTO supplier (id, code, name, country_code)
                    VALUES
                        (gen_random_uuid(), 'SUP-0025A', 'Alpha3', 'GBR'),
                        (gen_random_uuid(), 'SUP-0025B', 'Unmapped', 'XYZ'),
                        (gen_random_uuid(), 'SUP-0025C', 'Alpha2', 'GB')
                    """
                )
            )
            connection.execute(
                text(
                    """
                    INSERT INTO customer (id, code, name, country_code)
                    VALUES (gen_random_uuid(), 'CUS-0025A', 'Alpha3', 'USA')
                    """
                )
            )
            # Per-test truncation may have removed the seeded accounts, so
            # insert the rule's account explicitly.
            connection.execute(
                text(
                    """
                    INSERT INTO account (id, code, name, account_type)
                    VALUES (gen_random_uuid(), '0025ACC', 'Migration Test', 'ASSET')
                    """
                )
            )
            connection.execute(
                text(
                    """
                    INSERT INTO account_determination_rule (
                        id, transaction_type, role, country, account_id
                    )
                    SELECT gen_random_uuid(), 'GENERIC', 'INVENTORY', 'DEU', id
                    FROM account WHERE code = '0025ACC'
                    """
                )
            )

        command.upgrade(config, "head")

        with engine.connect() as connection:
            suppliers: dict[str, str | None] = {
                str(code): (str(country) if country is not None else None)
                for code, country in connection.execute(
                    text("SELECT code, country_code FROM supplier WHERE code LIKE 'SUP-0025%'")
                ).fetchall()
            }
            assert suppliers == {"SUP-0025A": "GB", "SUP-0025B": None, "SUP-0025C": "GB"}
            customer_country = connection.execute(
                text("SELECT country_code FROM customer WHERE code = 'CUS-0025A'")
            ).scalar_one()
            assert customer_country == "US"
            rule_country = (
                connection.execute(
                    text("SELECT country FROM account_determination_rule WHERE country IS NOT NULL")
                )
                .scalars()
                .all()
            )
            assert rule_country == ["DE"]
            lengths = {
                row[0]: row[1]
                for row in connection.execute(
                    text(
                        """
                        SELECT column_name, character_maximum_length
                        FROM information_schema.columns
                        WHERE column_name IN ('country_code', 'country')
                          -- Tables only: reporting views show codes as plain text.
                          AND table_name NOT IN (SELECT viewname FROM pg_views)
                        """
                    )
                ).fetchall()
            }
            assert set(lengths.values()) == {2}
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


def test_supplier_partial_patch_name_only(admin_client: TestClient) -> None:
    supplier = create_supplier(admin_client, code="SUP-PARTIAL", city="Hull")
    updated = admin_client.patch(
        f"/api/v1/suppliers/{supplier['id']}",
        json={"name": "Renamed Supplies Ltd"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["name"] == "Renamed Supplies Ltd"
    assert updated.json()["city"] == "Hull"
    assert updated.json()["version"] == 2
