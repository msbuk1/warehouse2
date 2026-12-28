"""Customer delivery addresses (feature 39: X-33, CDA-02, CDA-03)."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, select, text
from sqlalchemy.orm import Session

from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import create_customer, idempotency_headers

BILLING: dict[str, Any] = {
    "address_line1": "1 High Street",
    "city": "Leeds",
    "postcode": "LS1 4DY",
    "country_code": "GB",
}
DEPOT: dict[str, Any] = {
    "code": "depot",
    "name": "Crewe depot",
    "address_line1": "Unit 9",
    "city": "Crewe",
    "postcode": "CW1 2AB",
    "country_code": "gb",
}


def _url(customer: dict[str, Any], address: dict[str, Any] | None = None) -> str:
    base = f"/api/v1/customers/{customer['id']}/delivery-addresses"
    return base if address is None else f"{base}/{address['id']}"


def _list(client: TestClient, customer: dict[str, Any], **params: Any) -> list[dict[str, Any]]:
    response = client.get(_url(customer), params=params)
    assert response.status_code == 200, response.text
    rows: list[dict[str, Any]] = response.json()["data"]
    return rows


def _add(client: TestClient, customer: dict[str, Any], **values: Any) -> dict[str, Any]:
    response = client.post(_url(customer), json={**DEPOT, **values}, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    assert response.headers["ETag"] == '"1"'
    body: dict[str, Any] = response.json()
    return body


def _patch(
    client: TestClient, customer: dict[str, Any], address: dict[str, Any], **values: Any
) -> Any:
    return client.patch(
        _url(customer, address),
        json=values,
        headers={**idempotency_headers(), "If-Match": f'"{address["version"]}"'},
    )


def _reason(response: Any) -> Any:
    return response.json()["error"]["details"].get("reason")


def test_CDA_02_new_customer_starts_with_main_default(admin_client: TestClient) -> None:
    customer = create_customer(admin_client, code="CDA-MAIN", **BILLING)

    (main,) = _list(admin_client, customer)

    assert (main["code"], main["is_default"], main["is_active"]) == ("MAIN", True, True)
    assert main["same_as_billing"] is True
    assert {field: main[field] for field in BILLING} == BILLING


def test_CDA_02_exactly_one_active_default(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    customer = create_customer(admin_client, code="CDA-ONE", **BILLING)
    depot = _add(admin_client, customer, is_default=True)
    rows = _list(admin_client, customer)
    assert [(row["code"], row["is_default"]) for row in rows] == [("DEPOT", True), ("MAIN", False)]
    main = rows[1]

    cleared = _patch(admin_client, customer, depot, is_default=False)
    assert (cleared.status_code, _reason(cleared)) == (409, "default_required")
    stopped = _patch(admin_client, customer, depot, is_active=False)
    assert (stopped.status_code, _reason(stopped)) == (409, "default_must_be_active")

    inactive = _patch(admin_client, customer, main, is_active=False)
    assert inactive.status_code == 200, inactive.text
    refused = _patch(admin_client, customer, inactive.json(), is_default=True)
    assert (refused.status_code, _reason(refused)) == (409, "default_must_be_active")
    assert [row["code"] for row in _list(admin_client, customer, is_active=True)] == ["DEPOT"]

    restored = _patch(admin_client, customer, inactive.json(), is_default=True, is_active=True)
    assert restored.status_code == 200, restored.text
    defaults = [row["code"] for row in _list(admin_client, customer) if row["is_default"]]
    assert defaults == ["MAIN"]

    # Every change is audited, including the default that was replaced.
    actions = (
        masterdata_session.execute(
            select(AuditEvent.action).where(AuditEvent.entity_type == "customer_delivery_address")
        )
        .scalars()
        .all()
    )
    assert actions.count("partners.customer_delivery_address_created") == 2
    assert actions.count("partners.customer_delivery_address_updated") == 4


def test_CDA_03_same_as_billing_follows_billing_change(admin_client: TestClient) -> None:
    customer = create_customer(admin_client, code="CDA-SAME", **BILLING)
    depot = _add(admin_client, customer)

    moved = admin_client.patch(
        f"/api/v1/customers/{customer['id']}",
        json={"address_line1": "22 New Road", "city": "York"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert moved.status_code == 200, moved.text

    main, unchanged = _list(admin_client, customer)
    assert (main["address_line1"], main["city"]) == ("22 New Road", "York")
    assert unchanged["city"] == "Crewe"

    ticked = _patch(admin_client, customer, depot, same_as_billing=True)
    assert ticked.status_code == 200, ticked.text
    assert ticked.json()["city"] == "York"

    # Clearing the tick keeps the billing values as a starting point.
    unticked = _patch(admin_client, customer, ticked.json(), same_as_billing=False, city="Selby")
    assert unticked.status_code == 200, unticked.text
    assert unticked.json()["address_line1"] == "22 New Road"
    assert unticked.json()["city"] == "Selby"


def test_CDA_04_picker_search_finds_addresses_by_name_town_and_postcode(
    admin_client: TestClient,
) -> None:
    customer = create_customer(admin_client, code="CDA-FIND", **BILLING)
    _add(admin_client, customer)

    def codes(search: str) -> list[str]:
        return [row["code"] for row in _list(admin_client, customer, search=search)]

    assert codes("crewe dep") == ["DEPOT"]
    assert codes("cw1") == ["DEPOT"]
    # MAIN has no address of its own, so it is found by the billing town.
    assert codes("leeds") == ["MAIN"]
    assert codes("nowhere") == []


def test_CDA_03_same_as_billing_has_no_address_of_its_own(admin_client: TestClient) -> None:
    customer = create_customer(admin_client, code="CDA-OWN")
    (main,) = _list(admin_client, customer)

    both = _patch(admin_client, customer, main, city="Selby")
    assert (both.status_code, _reason(both)) == (422, "address_not_allowed")
    empty = _patch(admin_client, customer, main, same_as_billing=False)
    assert (empty.status_code, _reason(empty)) == (422, "address_required")


def test_X_33_delivery_address_validation_and_ownership(admin_client: TestClient) -> None:
    customer = create_customer(admin_client, code="CDA-A", **BILLING)
    other = create_customer(admin_client, code="CDA-B", **BILLING)
    depot = _add(admin_client, customer)
    assert (depot["code"], depot["country_code"]) == ("DEPOT", "GB")
    _add(admin_client, other)  # The same code is fine for another customer.

    duplicate = admin_client.post(_url(customer), json=DEPOT, headers=idempotency_headers())
    assert duplicate.status_code == 409
    renamed = _patch(admin_client, customer, depot, code="OTHER")
    assert renamed.status_code == 422
    bad_country = _patch(admin_client, customer, depot, country_code="G1")
    assert bad_country.status_code == 422
    assert _patch(admin_client, other, depot, name="Taken").status_code == 404

    cleared = _patch(admin_client, customer, depot, postcode=None, name="Crewe yard")
    assert cleared.status_code == 200, cleared.text
    assert (cleared.json()["postcode"], cleared.json()["name"]) == (None, "Crewe yard")
    stale = _patch(admin_client, customer, depot, name="Late")
    assert stale.status_code in (409, 412)

    assert [row["code"] for row in _list(admin_client, customer, sort="code")] == ["DEPOT", "MAIN"]
    assert len(_list(admin_client, customer, filter="code:main")) == 1
    assert len(_list(admin_client, customer, filter="is_active:false")) == 0


def test_X_13_delivery_address_changes_need_customer_edit(
    admin_client: TestClient, masterdata_session: Session, platform_engine: Engine
) -> None:
    customer = create_customer(admin_client, code="CDA-VIEW", **BILLING)
    (main,) = _list(admin_client, customer)
    create_user(
        masterdata_session,
        login="address-viewer",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    sign_in(admin_client, platform_engine, "address-viewer", "password-123456")

    assert len(_list(admin_client, customer)) == 1
    assert _patch(admin_client, customer, main, name="Nope").status_code == 403
    denied = admin_client.post(_url(customer), json=DEPOT, headers=idempotency_headers())
    assert denied.status_code == 403


def test_20261226_0055_gives_existing_customers_a_main_address(
    test_database_url: str, platform_engine: Engine
) -> None:
    from alembic import command
    from alembic.config import Config

    from app.core.config import get_settings

    _ = platform_engine
    backend_dir = Path(__file__).resolve().parents[3]
    config = Config(str(backend_dir / "alembic.ini"))
    config.set_main_option("script_location", str(backend_dir / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "20261226_0054")
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO customer (id, code, name, city) "
                    "VALUES (gen_random_uuid(), 'CDA-0062', 'Existing', 'Crewe')"
                )
            )
        command.upgrade(config, "head")
        with engine.connect() as connection:
            rows = connection.execute(
                text(
                    "SELECT a.code, a.same_as_billing, a.is_default, a.city "
                    "FROM customer_delivery_address a JOIN customer c ON c.id = a.customer_id "
                    "WHERE c.code = 'CDA-0062'"
                )
            ).all()
        assert [tuple(row) for row in rows] == [("MAIN", True, True, None)]
    finally:
        command.upgrade(config, "head")
        with engine.begin() as connection:
            connection.execute(text("TRUNCATE customer CASCADE"))
        engine.dispose()
        os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
        get_settings.cache_clear()
