"""Supplier/customer master-data tests (P2P-01, O2C-02, X-20, feature 05).

P2P-01 and O2C-02 are asserted at master-data level: the predicates the
purchase-order and sales-order aggregates will consume once they exist
(``SupplierService.is_orderable`` / ``CustomerService.is_orderable``)
follow the ``is_active`` / ``credit_hold`` state maintained through this
API. Order-level enforcement lands with those aggregates (features 09
and 15).
"""

from __future__ import annotations

import os
import uuid
from decimal import Decimal
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.identity.models import Permission, Role, RolePermission
from app.domains.identity.policy import PERMISSION_CATALOGUE_VERSION
from app.domains.identity.seed import SeedResult
from app.domains.partners.service import CustomerService, SupplierService
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_customer,
    create_customer_group,
    create_payment_term,
    create_supplier,
    idempotency_headers,
)

PARTNER_SCOPES = {
    "partners:supplier:view",
    "partners:supplier:edit",
    "partners:customer:view",
    "partners:customer:edit",
    "partners:customer-group:view",
    "partners:customer-group:edit",
    "partners:payment-term:view",
    "partners:payment-term:edit",
    "partners:banking:view",
    "partners:banking:edit",
}


def _role_permissions(session: Session, role_code: str) -> set[str]:
    role_id = session.execute(select(Role.id).where(Role.code == role_code)).scalar_one()
    return set(
        session.execute(
            select(RolePermission.permission_code).where(RolePermission.role_id == role_id)
        )
        .scalars()
        .all()
    )


def test_P2P_01_inactive_supplier_cannot_receive_po(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    # PO enforcement lands in feature 09; the master-data predicate it will
    # consume is is_active, exposed as SupplierService.is_orderable.
    supplier = create_supplier(admin_client, code="SUP-P2P")
    assert supplier["is_active"] is True
    stored = SupplierService(masterdata_session).get(uuid.UUID(supplier["id"]))
    assert SupplierService.is_orderable(stored) is True

    deactivated = admin_client.post(
        f"/api/v1/suppliers/{supplier['id']}/deactivate",
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False

    masterdata_session.expire_all()
    stored = SupplierService(masterdata_session).get(uuid.UUID(supplier["id"]))
    assert SupplierService.is_orderable(stored) is False

    # Deactivation replaces deletion: the row is still readable.
    detail = admin_client.get(f"/api/v1/suppliers/{supplier['id']}")
    assert detail.status_code == 200
    assert detail.json()["is_active"] is False
    assert admin_client.delete(f"/api/v1/suppliers/{supplier['id']}").status_code == 405


def test_O2C_02_blocked_customer_cannot_receive_order(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    # Order enforcement lands in feature 15; the master-data predicate it
    # will consume is is_active and not credit_hold.
    customer = create_customer(admin_client, code="CUS-O2C", credit_limit="10000")
    assert Decimal(customer["credit_limit"]) == Decimal("10000")
    assert customer["credit_hold"] is False
    stored = CustomerService(masterdata_session).get(uuid.UUID(customer["id"]))
    assert CustomerService.is_orderable(stored) is True

    # Holds go through the audited hold/unhold commands, not the
    # customer update (feature 25 chunk 3 hold-bypass closure).
    held = admin_client.post(
        f"/api/v1/customers/{customer['id']}/hold",
        json={"reason": "Overdue beyond terms."},
        headers=idempotency_headers(),
    )
    assert held.status_code == 200, held.text
    assert held.json()["credit_hold"] is True
    masterdata_session.expire_all()
    stored = CustomerService(masterdata_session).get(uuid.UUID(customer["id"]))
    assert CustomerService.is_orderable(stored) is False

    released = admin_client.post(
        f"/api/v1/customers/{customer['id']}/unhold",
        json={"reason": "Paid in full."},
        headers=idempotency_headers(),
    )
    assert released.status_code == 200, released.text
    assert released.json()["credit_hold"] is False
    masterdata_session.expire_all()
    stored = CustomerService(masterdata_session).get(uuid.UUID(customer["id"]))
    assert CustomerService.is_orderable(stored) is True

    deactivated = admin_client.post(
        f"/api/v1/customers/{customer['id']}/deactivate",
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    masterdata_session.expire_all()
    stored = CustomerService(masterdata_session).get(uuid.UUID(customer["id"]))
    assert CustomerService.is_orderable(stored) is False


def test_X_20_supplier_code_is_unique_and_immutable(admin_client: TestClient) -> None:
    supplier = create_supplier(admin_client, code="SUP-UNIQ")

    duplicate = admin_client.post(
        "/api/v1/suppliers",
        json={"code": "sup-uniq", "name": "Copy"},
        headers=idempotency_headers(),
    )
    assert duplicate.status_code == 409

    renamed = admin_client.patch(
        f"/api/v1/suppliers/{supplier['id']}",
        json={"code": "SUP-OTHER"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert renamed.status_code == 422
    assert "immutable" in renamed.json()["error"]["message"].lower()

    # Resubmitting the same code with other changes is fine.
    updated = admin_client.patch(
        f"/api/v1/suppliers/{supplier['id']}",
        json={"code": "SUP-UNIQ", "name": "Renamed Ltd"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["name"] == "Renamed Ltd"
    assert updated.json()["version"] == 2
    assert updated.headers["etag"] == '"2"'


def test_X_20_customer_and_term_codes_are_immutable(admin_client: TestClient) -> None:
    customer = create_customer(admin_client, code="CUS-IMM")
    refused = admin_client.patch(
        f"/api/v1/customers/{customer['id']}",
        json={"code": "CUS-NEW"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert refused.status_code == 422
    assert "immutable" in refused.json()["error"]["message"].lower()

    term = create_payment_term(admin_client, code="NET60", days=60)
    refused_term = admin_client.patch(
        f"/api/v1/payment-terms/{term['id']}",
        json={"code": "NET90"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert refused_term.status_code == 422

    group = create_customer_group(admin_client, code="WHOLESALE")
    refused_group = admin_client.patch(
        f"/api/v1/customer-groups/{group['id']}",
        json={"code": "RETAIL2"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert refused_group.status_code == 422


def test_payment_term_days_must_be_positive_and_range_consistent(admin_client: TestClient) -> None:
    zero_days = admin_client.post(
        "/api/v1/payment-terms",
        json={"code": "ZERO", "name": "Zero days", "days": 0},
        headers=idempotency_headers(),
    )
    assert zero_days.status_code == 422

    inverted = admin_client.post(
        "/api/v1/payment-terms",
        json={
            "code": "INVERTED",
            "name": "Inverted",
            "days": 30,
            "valid_from": "2026-12-31",
            "valid_to": "2026-01-01",
        },
        headers=idempotency_headers(),
    )
    assert inverted.status_code == 422

    term = create_payment_term(
        admin_client,
        code="NET14",
        days=14,
        valid_from="2026-01-01",
        valid_to="2026-12-31",
    )
    assert term["valid_from"] == "2026-01-01"
    clash = admin_client.post(
        "/api/v1/payment-terms",
        json={"code": "NET14", "name": "Clash", "days": 14},
        headers=idempotency_headers(),
    )
    assert clash.status_code == 409


def test_customer_group_and_payment_term_must_exist_before_reference(
    admin_client: TestClient,
) -> None:
    missing_group = admin_client.post(
        "/api/v1/customers",
        json={"code": "CUS-NOGROUP", "name": "No group", "customer_group_id": str(uuid.uuid4())},
        headers=idempotency_headers(),
    )
    assert missing_group.status_code == 422

    missing_term = admin_client.post(
        "/api/v1/suppliers",
        json={"code": "SUP-NOTERM", "name": "No term", "payment_term_id": str(uuid.uuid4())},
        headers=idempotency_headers(),
    )
    assert missing_term.status_code == 422

    group = create_customer_group(admin_client, code="TRADE")
    term = create_payment_term(admin_client, code="NET30", days=30)
    customer = create_customer(
        admin_client,
        code="CUS-TRADE",
        customer_group_id=group["id"],
        payment_term_id=term["id"],
    )
    assert customer["customer_group_id"] == group["id"]
    assert customer["payment_term_id"] == term["id"]

    supplier = create_supplier(admin_client, code="SUP-TRADE", payment_term_id=term["id"])
    assert supplier["payment_term_id"] == term["id"]
    assert supplier["currency"] == "GBP"


def test_credit_limit_must_not_be_negative(admin_client: TestClient) -> None:
    negative = admin_client.post(
        "/api/v1/customers",
        json={"code": "CUS-NEG", "name": "Negative", "credit_limit": "-0.01"},
        headers=idempotency_headers(),
    )
    assert negative.status_code == 422

    customer = create_customer(admin_client, code="CUS-SMALL", credit_limit="250.5")
    assert Decimal(customer["credit_limit"]) == Decimal("250.5000")
    refused = admin_client.patch(
        f"/api/v1/customers/{customer['id']}",
        json={"credit_limit": "-1"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert refused.status_code == 422


def test_customer_group_and_payment_term_deactivate_not_delete(admin_client: TestClient) -> None:
    group = create_customer_group(admin_client, code="LEGACY")
    deactivated_group = admin_client.post(
        f"/api/v1/customer-groups/{group['id']}/deactivate",
        headers=idempotency_headers(),
    )
    assert deactivated_group.status_code == 200, deactivated_group.text
    assert deactivated_group.json()["is_active"] is False
    assert admin_client.get(f"/api/v1/customer-groups/{group['id']}").status_code == 200
    assert admin_client.delete(f"/api/v1/customer-groups/{group['id']}").status_code == 405

    term = create_payment_term(admin_client, code="OLD30", days=30)
    deactivated_term = admin_client.post(
        f"/api/v1/payment-terms/{term['id']}/deactivate",
        headers=idempotency_headers(),
    )
    assert deactivated_term.status_code == 200, deactivated_term.text
    assert deactivated_term.json()["is_active"] is False
    assert admin_client.delete(f"/api/v1/payment-terms/{term['id']}").status_code == 405


def test_supplier_create_does_not_accept_bank_fields(admin_client: TestClient) -> None:
    response = admin_client.post(
        "/api/v1/suppliers",
        json={
            "code": "SUP-BANKY",
            "name": "Banky Ltd",
            "account_number": "12345678",
            "sort_code": "60-83-71",
            "iban": "GB29 NWBK 6016 1331 9268 19",
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert "account_number" not in body
    assert body["has_bank_details"] is False
    assert body["account_number_masked"] is None
    assert "12345678" not in response.text


def test_view_only_user_cannot_edit_partners(
    admin_client: TestClient,
    masterdata_session: Session,
    platform_engine: Engine,
) -> None:
    supplier = create_supplier(admin_client, code="SUP-VIEWONLY")
    create_user(
        masterdata_session,
        login="partner-viewer",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    sign_in(admin_client, platform_engine, "partner-viewer", "password-123456")

    assert admin_client.get(f"/api/v1/suppliers/{supplier['id']}").status_code == 200
    patched = admin_client.patch(
        f"/api/v1/suppliers/{supplier['id']}",
        json={"name": "Nope"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert patched.status_code == 403
    created = admin_client.post(
        "/api/v1/customers",
        json={"code": "CUS-DENIED", "name": "Denied"},
        headers=idempotency_headers(),
    )
    assert created.status_code == 403
    deactivated = admin_client.post(
        f"/api/v1/suppliers/{supplier['id']}/deactivate",
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 403


def test_permission_catalogue_includes_partner_scopes(
    seeded_master_data: SeedResult,
    masterdata_session: Session,
) -> None:
    catalogue = set(masterdata_session.execute(select(Permission.code)).scalars().all())
    assert catalogue >= PARTNER_SCOPES
    assert PERMISSION_CATALOGUE_VERSION == "2026-12-13.16"

    operations = _role_permissions(masterdata_session, "OPERATIONS")
    finance = _role_permissions(masterdata_session, "FINANCE")
    viewer = _role_permissions(masterdata_session, "VIEWER")

    assert operations >= PARTNER_SCOPES - {"partners:banking:view", "partners:banking:edit"}
    assert finance >= {
        "partners:supplier:view",
        "partners:customer:view",
        "partners:customer-group:view",
        "partners:payment-term:view",
        "partners:banking:view",
        "partners:banking:edit",
    }
    assert "partners:supplier:edit" not in finance
    assert viewer >= {
        "partners:supplier:view",
        "partners:customer:view",
        "partners:customer-group:view",
        "partners:payment-term:view",
    }
    assert "partners:supplier:edit" not in viewer
    assert "partners:banking:view" not in viewer


def test_partner_lists_search_and_filter(admin_client: TestClient) -> None:
    create_supplier(admin_client, code="SUP-ALPHA", name="Alpha Supplies")
    create_supplier(admin_client, code="SUP-BETA", name="Beta Supplies")
    create_customer(admin_client, code="CUS-ALPHA", name="Alpha Retail", credit_hold=True)
    create_customer(admin_client, code="CUS-BETA", name="Beta Retail")

    suppliers = admin_client.get("/api/v1/suppliers", params={"search": "alpha"})
    assert suppliers.status_code == 200, suppliers.text
    assert suppliers.json()["pagination"]["total"] == 1

    held = admin_client.get("/api/v1/customers", params={"credit_hold": True})
    assert held.status_code == 200, held.text
    assert [row["code"] for row in held.json()["data"]] == ["CUS-ALPHA"]


def test_0016_migration_reversibility_and_encryption_check(test_database_url: str) -> None:
    """0016 upgrades and downgrades cleanly; bank columns refuse plaintext."""

    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, text

    backend_dir = Path(__file__).resolve().parents[3]
    config = Config(str(backend_dir / "alembic.ini"))
    config.set_main_option("script_location", str(backend_dir / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    from app.core.config import get_settings

    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "base")
        command.upgrade(config, "20261208_0015")
        with engine.connect() as connection:
            present = connection.execute(
                text("SELECT count(*) FROM information_schema.tables WHERE table_name = 'supplier'")
            ).scalar_one()
            assert present == 0

        command.upgrade(config, "head")
        with engine.begin() as connection:
            supplier_id = connection.execute(
                text(
                    "INSERT INTO supplier (id, code, name) "
                    "VALUES (gen_random_uuid(), 'MIG-SUP', 'Migration Supplier') "
                    "RETURNING id"
                )
            ).scalar_one()
            # Plaintext bank data must be refused by the enc:v1 check.
            try:
                connection.execute(
                    text(
                        "INSERT INTO supplier_bank_details (id, supplier_id, account_number) "
                        "VALUES (gen_random_uuid(), :supplier_id, '12345678')"
                    ),
                    {"supplier_id": supplier_id},
                )
            except Exception as exc:
                assert "encrypted" in str(exc) or "check" in str(exc).lower()
            else:  # pragma: no cover - the assertion is the test
                raise AssertionError("Plaintext bank details were accepted.")

        command.downgrade(config, "20261208_0015")
        with engine.connect() as connection:
            present = connection.execute(
                text("SELECT count(*) FROM information_schema.tables WHERE table_name = 'supplier'")
            ).scalar_one()
            assert present == 0
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
