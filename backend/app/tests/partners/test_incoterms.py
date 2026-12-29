"""Delivery terms picked from the Incoterms list (feature 41, slice 2, SIT-06)."""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_product,
    create_supplier,
    create_uom,
    idempotency_headers,
)

URL = "/api/v1/incoterms"
PASSWORD = "password-123456"
FIELDS = ("incoterm_code", "incoterm_version", "incoterm_location")
_BACKEND_DIR = Path(__file__).resolve().parents[3]


@pytest.fixture(autouse=True)
def every_rule_active(platform_engine: Engine) -> Iterator[None]:
    """The list is seeded by migration, not emptied between tests, so put it back."""

    yield
    with platform_engine.begin() as connection:
        connection.execute(text("UPDATE incoterm SET is_active = true, row_version = 1"))


def _terms(code: str | None, location: str | None, version: str | None = "2020") -> dict[str, Any]:
    return dict(zip(FIELDS, (code, version if code else None, location), strict=True))


def _patch(client: TestClient, url: str, version: int, **fields: Any) -> Any:
    headers = {**idempotency_headers(), "If-Match": f'"{version}"'}
    return client.patch(url, json=fields, headers=headers)


def _patch_record(client: TestClient, url: str, **fields: Any) -> Any:
    return _patch(client, url, client.get(url).json()["version"], **fields)


@pytest.fixture(params=["supplier", "supplier item"])
def record_url(request: pytest.FixtureRequest, admin_client: TestClient) -> str:
    """One record of each kind that holds terms: they must all follow the same rules."""

    supplier = create_supplier(admin_client, code="SUP-ONE")
    if request.param == "supplier":
        return f"/api/v1/suppliers/{supplier['id']}"
    product = create_product(admin_client, uom_id=create_uom(admin_client)["id"], sku="SKU-ONE")
    created = admin_client.post(
        "/api/v1/supplier-items",
        json={"product_id": product["id"], "supplier_id": supplier["id"]},
        headers=idempotency_headers(),
    )
    return f"/api/v1/supplier-items/{created.json()['id']}"


def test_SIT_06_the_list_is_the_eleven_incoterms_2020_rules(admin_client: TestClient) -> None:
    rules = admin_client.get(URL).json()

    assert " ".join(rule["code"] for rule in rules) == "EXW FCA CPT CIP DAP DPU DDP FAS FOB CFR CIF"
    assert {rule["version"] for rule in rules} == {"2020"}
    assert [rule["code"] for rule in rules if rule["seller_unloads"]] == ["DPU"]
    assert [rule["code"] for rule in rules if rule["transport_mode"] == "SEA"] == [
        "FAS",
        "FOB",
        "CFR",
        "CIF",
    ]
    assert all(rule["requires_named_place"] and rule["is_active"] for rule in rules)


def test_SIT_06_only_listed_active_incoterms_can_be_chosen(
    admin_client: TestClient, record_url: str
) -> None:
    for refused in (_terms("DAT", "Crewe"), _terms("DAP", "Crewe", version="2010")):
        response = _patch_record(admin_client, record_url, **refused)
        assert response.status_code == 422, response.text
        assert response.json()["error"]["details"]["field"] == "incoterm_code"
    assert _patch_record(admin_client, record_url, incoterm_location="Crewe").status_code == 422

    chosen = _patch_record(admin_client, record_url, **_terms("dap", " Crewe "))
    assert chosen.status_code == 200, chosen.text
    assert [chosen.json()[field] for field in FIELDS] == ["DAP", "2020", "Crewe"]

    assert _patch(admin_client, f"{URL}/FOB/2020", 1, is_active=False).status_code == 200
    refused_rule = _patch_record(admin_client, record_url, **_terms("FOB", "Felixstowe"))
    assert refused_rule.status_code == 422


def test_SIT_06_named_place_is_required_when_the_rule_needs_one(
    admin_client: TestClient, record_url: str
) -> None:
    response = _patch_record(admin_client, record_url, **_terms("DAP", "  "))

    assert response.status_code == 422
    assert response.json()["error"]["details"]["field"] == "incoterm_location"


def test_SIT_06_a_record_keeps_a_deactivated_term_until_it_is_changed(
    admin_client: TestClient, record_url: str
) -> None:
    _patch_record(admin_client, record_url, **_terms("DAP", "Crewe"))
    assert _patch(admin_client, f"{URL}/DAP/2020", 1, is_active=False).status_code == 200

    # The held term does not block other changes, nor a new place.
    moved = _patch_record(admin_client, record_url, lead_time_days=4, **_terms("DAP", "Derby"))
    assert moved.status_code == 200, moved.text
    assert moved.json()["incoterm_location"] == "Derby"

    # Left out, the terms stay. Sent as null, they are cleared, and cannot be picked again.
    kept = _patch_record(admin_client, record_url, lead_time_days=5)
    assert kept.json()["incoterm_code"] == "DAP"
    cleared = _patch_record(admin_client, record_url, **_terms(None, None))
    assert [cleared.json()[field] for field in FIELDS] == [None, None, None]
    assert _patch_record(admin_client, record_url, **_terms("DAP", "Crewe")).status_code == 422


def test_SIT_06_terms_can_be_set_when_a_record_is_created(admin_client: TestClient) -> None:
    supplier = admin_client.post(
        "/api/v1/suppliers",
        json={"code": "SUP-TWO", "name": "Two", **_terms("FCA", "Leeds")},
        headers=idempotency_headers(),
    )
    assert supplier.status_code == 201, supplier.text
    product = create_product(admin_client, uom_id=create_uom(admin_client)["id"], sku="SKU-TWO")
    item = admin_client.post(
        f"/api/v1/products/{product['id']}/suppliers",
        json={"supplier_id": supplier.json()["id"], **_terms("EXW", "Hull")},
        headers=idempotency_headers(),
    )
    assert item.status_code == 201, item.text

    held = [[response.json()[field] for field in FIELDS] for response in (supplier, item)]
    assert held == [["FCA", "2020", "Leeds"], ["EXW", "2020", "Hull"]]


def test_SIT_06_the_database_refuses_a_term_that_is_not_listed(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    create_supplier(admin_client, code="SUP-ONE")

    with pytest.raises(IntegrityError, match="fk_supplier_incoterm"), platform_engine.begin() as db:
        db.execute(text("UPDATE supplier SET incoterm_code = 'ZZZ', incoterm_version = '2020'"))


def test_SIT_06_only_the_active_flag_of_a_rule_can_change(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    rule = f"{URL}/CIF/2020"
    renamed = _patch(admin_client, rule, 1, is_active=True, name="Renamed")
    assert renamed.status_code == 422
    assert admin_client.delete(rule).status_code == 405
    assert _patch(admin_client, f"{URL}/ZZZ/2020", 1, is_active=False).status_code == 404

    switched_off = _patch(admin_client, rule, 1, is_active=False)
    assert switched_off.status_code == 200, switched_off.text
    assert (switched_off.json()["is_active"], switched_off.headers["etag"]) == (False, '"2"')
    assert _patch(admin_client, rule, 1, is_active=True).status_code == 409

    audited = masterdata_session.execute(
        select(AuditEvent.entity_id, AuditEvent.after_values)
        .where(AuditEvent.action == "partners.incoterm_updated")
        .order_by(AuditEvent.id.desc())
        .limit(1)
    ).one()
    assert audited.entity_id == "CIF 2020"
    assert audited.after_values["is_active"] is False


def test_SIT_06_changing_the_list_needs_the_supplier_edit_permission(
    admin_client: TestClient, masterdata_session: Session, platform_engine: Engine
) -> None:
    create_user(
        masterdata_session,
        login="reader",
        password=PASSWORD,
        permission_codes=["partners:supplier:view"],
    )
    sign_in(admin_client, platform_engine, "reader", PASSWORD)

    assert admin_client.get(URL).status_code == 200
    assert _patch(admin_client, f"{URL}/FOB/2020", 1, is_active=False).status_code == 403


def test_SIT_06_migration_keeps_suppliers_in_both_directions(
    test_database_url: str, platform_engine: Engine, admin_client: TestClient
) -> None:
    from app.core.config import get_settings

    create_supplier(admin_client, code="SUP-ONE", **_terms("DAP", "Crewe"))
    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()

    def report() -> dict[str, Any]:
        with platform_engine.connect() as connection:
            row = connection.execute(text("SELECT * FROM reporting_suppliers")).one()
            return dict(row._mapping)

    try:
        assert [report()[field] for field in FIELDS] == ["DAP", "2020", "Crewe"]
        platform_engine.dispose()
        command.downgrade(config, "20261228_0069")
        assert report()["supplier_code"] == "SUP-ONE"
        assert set(FIELDS).isdisjoint(report())
        platform_engine.dispose()
        command.upgrade(config, "head")
        assert [report()[field] for field in FIELDS] == [None, None, None]
    finally:
        command.upgrade(config, "head")
        os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
        get_settings.cache_clear()
