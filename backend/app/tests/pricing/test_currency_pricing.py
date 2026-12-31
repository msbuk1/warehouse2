"""Feature 32B slice 3 — document currency and pricing (FX-10).

Covers the six FX-10 tests named in the 32B design section 12: the price-list
currency and tax-inclusive flag, tax-inclusive line derivation (D-P3), the
order currency-mismatch warning (D-P4), the invoice-issue refusal unless every
line is an explicit override, reprice-from-base with skips (D-P5) and the
dry-run write-nothing guarantee.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.core.db import get_db
from app.domains.finance.banking.services import seed_banking_defaults
from app.domains.finance.currency.models import ExchangeRate
from app.domains.finance.currency.service import CurrencyService, seed_currency_defaults
from app.domains.finance.ledger.models import Account, VatCode
from app.domains.finance.ledger.service import FiscalCalendarService, seed_ledger_defaults
from app.domains.identity.seed import seed_identity
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, sign_in
from app.tests.masterdata_helpers import (
    create_customer,
    create_payment_term,
    create_product,
    create_uom,
    create_warehouse,
    ensure_product_type,
    idempotency_headers,
    truncate_master_data,
)


def dec(value: Any) -> Decimal:
    return Decimal(str(value))


# ---------------------------------------------------------------------------
# Fixture: identity + ledger defaults + banking + currency reference data
# ---------------------------------------------------------------------------


@pytest.fixture()
def fx_session(platform_engine: Engine) -> Iterator[Session]:
    truncate_master_data(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        seed_identity(session, admin_login=ADMIN_LOGIN, admin_password=ADMIN_PASSWORD)
        seed_ledger_defaults(session)
        seed_banking_defaults(session)
        seed_currency_defaults(session)
        session.commit()
        yield session
        session.rollback()
    truncate_master_data(platform_engine)


@pytest.fixture()
def fx_admin_client(
    app: FastAPI, fx_session: Session, platform_engine: Engine
) -> Iterator[TestClient]:
    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)

    def override_get_db() -> Iterator[Session]:
        with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as client:
            sign_in(client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
            yield client
    finally:
        app.dependency_overrides.clear()


@pytest.fixture()
def multi_currency_on(monkeypatch: pytest.MonkeyPatch) -> None:
    """Flip the section 15 gate on for one test (the cached settings object)."""

    monkeypatch.setattr(get_settings(), "multi_currency_enabled", True)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _uom_id(client: TestClient) -> str:
    listed = client.get("/api/v1/uoms", params={"filter": "code:EA"})
    assert listed.status_code == 200, listed.text
    rows: list[dict[str, Any]] = listed.json()["data"]
    if rows:
        return str(rows[0]["id"])
    created: dict[str, Any] = create_uom(client)
    return str(created["id"])


def _make_vat(
    client: TestClient, session: Session, *, code: str, rate: str, category: str
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/vat-codes",
        json={
            "code": code,
            "name": f"VAT {code}",
            "category": category,
            "applies_to": "SALES",
            "is_active": True,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    vat_code: dict[str, Any] = response.json()
    rate_response = client.post(
        f"/api/v1/vat-codes/{vat_code['id']}/rates",
        json={"rate_pct": rate},
        headers=idempotency_headers(),
    )
    assert rate_response.status_code == 201, rate_response.text
    # Sales invoices resolve VAT_OUTPUT through the code's own account.
    row = session.get(VatCode, uuid.UUID(vat_code["id"]))
    assert row is not None
    output = session.execute(select(Account).where(Account.code == "2200")).scalar_one()
    row.output_account_id = output.id
    session.commit()
    return vat_code


def _product(
    client: TestClient,
    *,
    sku: str,
    vat_code_id: str | None,
    retail_price: str = "50.0000",
    type_code: str = "SERVICE",
) -> dict[str, Any]:
    type_row = ensure_product_type(client, code=type_code)
    overrides: dict[str, Any] = {
        "type_code": type_row["code"],
        "retail_price": retail_price,
    }
    if vat_code_id is not None:
        overrides["vat_code_id"] = vat_code_id
    return create_product(client, uom_id=_uom_id(client), sku=sku, **overrides)


def _world(client: TestClient, session: Session) -> dict[str, Any]:
    FiscalCalendarService(session).generate_fiscal_year(actor="system")
    session.commit()
    vat = _make_vat(client, session, code="SAL20", rate="20.0000", category="standard")
    vat_zero = _make_vat(client, session, code="ZERO0", rate="0.0000", category="zero")
    term = create_payment_term(client)
    customer = create_customer(
        client,
        code="CUS-FX10",
        vat_code_id=vat["id"],
        payment_term_id=term["id"],
        credit_limit="100000.0000",
        address_line1="1 High Street",
        city="Townsworth",
        postcode="AB1 2CD",
        country_code="GB",
    )
    warehouse = create_warehouse(client)
    product = _product(client, sku="SVC-FX10-A", vat_code_id=vat["id"])
    product_b = _product(client, sku="SVC-FX10-B", vat_code_id=vat["id"])
    zero_product = _product(client, sku="SVC-FX10-Z", vat_code_id=vat_zero["id"])
    return {
        "vat": vat,
        "vat_zero": vat_zero,
        "customer": customer,
        "warehouse": warehouse,
        "product": product,
        "product_b": product_b,
        "zero_product": zero_product,
    }


def _activate(session: Session, code: str) -> None:
    CurrencyService(session).activate(actor="admin", code=code)
    session.commit()


def _add_rate(session: Session, code: str, on: date, rate: str) -> None:
    session.add(
        ExchangeRate(
            currency_code=code,
            rate_date=on,
            rate=Decimal(rate),
            source="FEED",
            entered_by="system",
        )
    )
    session.commit()


def _product_price(
    product_id: str, unit_price: str, breaks: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    return {
        "product_id": product_id,
        "unit_price": unit_price,
        "breaks": breaks or [],
    }


def _range(products: list[dict[str, Any]]) -> dict[str, Any]:
    return {"valid_from": None, "valid_to": None, "products": products}


def _create_price_list(
    client: TestClient,
    name: str,
    ranges: list[dict[str, Any]],
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"name": name, "ranges": ranges}
    payload.update(overrides)
    response = client.post("/api/v1/price-lists", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _patch_price_list(
    client: TestClient,
    price_list_id: str,
    payload: dict[str, Any],
    *,
    etag: str | None = None,
) -> Any:
    headers = idempotency_headers()
    if etag is not None:
        headers["If-Match"] = etag
    return client.patch(f"/api/v1/price-lists/{price_list_id}", json=payload, headers=headers)


def _reprice(
    client: TestClient,
    price_list_id: str,
    version: int,
    payload: dict[str, Any],
) -> Any:
    headers = idempotency_headers()
    headers["If-Match"] = f'"{version}"'
    return client.post(
        f"/api/v1/price-lists/{price_list_id}/reprice", json=payload, headers=headers
    )


def _create_order(
    client: TestClient,
    world: dict[str, Any],
    *,
    lines: list[dict[str, Any]],
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "customer_id": world["customer"]["id"],
        "warehouse_id": world["warehouse"]["id"],
        "lines": lines,
    }
    payload.update(overrides)
    response = client.post("/api/v1/sales-orders", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _command(client: TestClient, sales_order_id: str, name: str) -> Any:
    return client.post(
        f"/api/v1/sales-orders/{sales_order_id}/{name}",
        json={},
        headers=idempotency_headers(),
    )


def _reprice_audit_events(session: Session, price_list_id: str) -> list[AuditEvent]:
    session.expire_all()
    return list(
        session.execute(
            select(AuditEvent).where(
                AuditEvent.action == "sales.price_list_repriced",
                AuditEvent.entity_id == price_list_id,
            )
        )
        .scalars()
        .all()
    )


# ---------------------------------------------------------------------------
# Tests (exact names from the 32B design section 12)
# ---------------------------------------------------------------------------


def test_FX_10_price_list_carries_currency_and_tax_inclusive_flag(
    fx_admin_client: TestClient,
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = fx_admin_client

    # Flag off (the default): a GBP net list saves and both fields round-trip.
    created_response = client.post(
        "/api/v1/price-lists",
        json={"name": "GBP Trade", "ranges": []},
        headers=idempotency_headers(),
    )
    assert created_response.status_code == 201, created_response.text
    created: dict[str, Any] = created_response.json()
    created_etag = str(created_response.headers["ETag"])
    assert created["currency_code"] == "GBP"
    assert created["prices_include_tax"] is False

    got = client.get(f"/api/v1/price-lists/{created['id']}")
    assert got.status_code == 200, got.text
    assert got.json()["currency_code"] == "GBP"
    assert got.json()["prices_include_tax"] is False

    listed = client.get("/api/v1/price-lists", params={"kind": "GENERAL"})
    assert listed.status_code == 200, listed.text
    listed_rows: list[dict[str, Any]] = listed.json()["data"]
    assert any(
        row["id"] == created["id"]
        and row["currency_code"] == "GBP"
        and row["prices_include_tax"] is False
        for row in listed_rows
    )

    patched_response = _patch_price_list(
        client, created["id"], {"name": "GBP Trade 2"}, etag=created_etag
    )
    assert patched_response.status_code == 200, patched_response.text
    patched: dict[str, Any] = patched_response.json()
    assert patched["name"] == "GBP Trade 2"
    assert patched["currency_code"] == "GBP"
    assert patched["prices_include_tax"] is False
    patched_etag = str(patched_response.headers["ETag"])

    # Flag off: a non-base currency or a tax-inclusive list is refused 422.
    eur_response = client.post(
        "/api/v1/price-lists",
        json={"name": "EUR Trade", "currency_code": "EUR", "ranges": []},
        headers=idempotency_headers(),
    )
    assert eur_response.status_code == 422, eur_response.text
    assert eur_response.json()["error"]["code"] == "multi_currency_disabled"

    inclusive_response = client.post(
        "/api/v1/price-lists",
        json={"name": "GBP RRP", "prices_include_tax": True, "ranges": []},
        headers=idempotency_headers(),
    )
    assert inclusive_response.status_code == 422, inclusive_response.text
    assert inclusive_response.json()["error"]["code"] == "multi_currency_disabled"

    patch_eur = _patch_price_list(
        client, created["id"], {"currency_code": "EUR"}, etag=patched_etag
    )
    assert patch_eur.status_code == 422, patch_eur.text
    assert patch_eur.json()["error"]["code"] == "multi_currency_disabled"

    patch_inclusive = _patch_price_list(
        client, created["id"], {"prices_include_tax": True}, etag=patched_etag
    )
    assert patch_inclusive.status_code == 422, patch_inclusive.text
    assert patch_inclusive.json()["error"]["code"] == "multi_currency_disabled"

    untouched = client.get(f"/api/v1/price-lists/{created['id']}").json()
    assert untouched["currency_code"] == "GBP"
    assert untouched["prices_include_tax"] is False

    # Flag on: activate EUR and the same fields are accepted and carried.
    monkeypatch.setattr(get_settings(), "multi_currency_enabled", True)
    _activate(fx_session, "EUR")
    eur_list_response = client.post(
        "/api/v1/price-lists",
        json={
            "name": "EUR RRP",
            "currency_code": "EUR",
            "prices_include_tax": True,
            "ranges": [],
        },
        headers=idempotency_headers(),
    )
    assert eur_list_response.status_code == 201, eur_list_response.text
    eur_list: dict[str, Any] = eur_list_response.json()
    assert eur_list["currency_code"] == "EUR"
    assert eur_list["prices_include_tax"] is True

    eur_got = client.get(f"/api/v1/price-lists/{eur_list['id']}")
    assert eur_got.status_code == 200, eur_got.text
    assert eur_got.json()["currency_code"] == "EUR"
    assert eur_got.json()["prices_include_tax"] is True

    eur_patched_response = _patch_price_list(
        client,
        eur_list["id"],
        {"currency_code": "GBP", "prices_include_tax": False},
        etag=str(eur_list_response.headers["ETag"]),
    )
    assert eur_patched_response.status_code == 200, eur_patched_response.text
    eur_patched: dict[str, Any] = eur_patched_response.json()
    assert eur_patched["currency_code"] == "GBP"
    assert eur_patched["prices_include_tax"] is False


def test_FX_10_tax_inclusive_line_penny_lands_in_vat(
    fx_admin_client: TestClient,
    fx_session: Session,
    multi_currency_on: None,
) -> None:
    client = fx_admin_client
    world = _world(client, fx_session)
    discount_response = client.post(
        "/api/v1/discounts",
        json={
            "scope_type": "PRODUCT",
            "product_id": world["product_b"]["id"],
            "discount_pct": "10",
        },
        headers=idempotency_headers(),
    )
    assert discount_response.status_code == 201, discount_response.text

    rrp = _create_price_list(
        client,
        "RRP 99",
        [
            _range(
                [
                    _product_price(world["product"]["id"], "0.9900"),
                    _product_price(world["product_b"]["id"], "0.9900"),
                    _product_price(world["zero_product"]["id"], "5.0000"),
                ]
            )
        ],
        currency_code="GBP",
        prices_include_tax=True,
    )
    order = _create_order(
        client,
        world,
        price_list_id=rrp["id"],
        lines=[
            {"product_id": world["product"]["id"], "quantity": "1"},
            {"product_id": world["product_b"]["id"], "quantity": "1"},
            {"product_id": world["zero_product"]["id"], "quantity": "1"},
        ],
    )
    by_product = {line["product_id"]: line for line in order["lines"]}

    # D-P3: 0.99 gross at 20% derives net 0.83 and VAT 0.16 — the penny stays
    # in VAT; deriving VAT as net x 20% would wrongly give 0.17 and 1.00 gross.
    penny = by_product[world["product"]["id"]]
    assert dec(penny["unit_price"]) == Decimal("0.9900")
    assert dec(penny["discount_percent"]) == Decimal("0")
    assert dec(penny["gross_amount"]) == Decimal("0.99")
    assert dec(penny["net_amount"]) == Decimal("0.83")
    assert dec(penny["vat_amount"]) == Decimal("0.16")
    assert dec(penny["net_amount"]) + dec(penny["vat_amount"]) == dec(penny["gross_amount"])
    assert dec(penny["vat_amount"]) != Decimal("0.17")

    # The 10% discount applies to the gross first: 0.99 x 90% = 0.89 gross,
    # net 0.74 and VAT 0.15 (net-first discounting would give 0.75 + 0.14).
    discounted = by_product[world["product_b"]["id"]]
    assert dec(discounted["discount_percent"]) == Decimal("10")
    assert dec(discounted["gross_amount"]) == Decimal("0.89")
    assert dec(discounted["net_amount"]) == Decimal("0.74")
    assert dec(discounted["vat_amount"]) == Decimal("0.15")

    # A 0% line gives net == gross and VAT 0.
    zero_rated = by_product[world["zero_product"]["id"]]
    assert dec(zero_rated["gross_amount"]) == Decimal("5.00")
    assert dec(zero_rated["net_amount"]) == Decimal("5.00")
    assert dec(zero_rated["vat_amount"]) == Decimal("0")

    assert dec(order["line_net_total"]) == Decimal("6.57")
    assert dec(order["line_vat_total"]) == Decimal("0.31")
    assert dec(order["grand_total"]) == Decimal("6.88")


def test_FX_10_order_warns_when_list_currency_differs(
    fx_admin_client: TestClient,
    fx_session: Session,
    multi_currency_on: None,
) -> None:
    client = fx_admin_client
    world = _world(client, fx_session)
    _activate(fx_session, "EUR")
    order_date = date.today()
    # The rate row exists so a silent conversion would be possible and visible.
    _add_rate(fx_session, "EUR", order_date, "1.25")
    eur_list = _create_price_list(
        client,
        "EUR Trade",
        [_range([_product_price(world["product"]["id"], "10.0000")])],
        currency_code="EUR",
    )
    order = _create_order(
        client,
        world,
        price_list_id=eur_list["id"],
        currency_code="GBP",
        order_date=order_date.isoformat(),
        lines=[{"product_id": world["product"]["id"], "quantity": "2"}],
    )
    # D-P4: the header warns and names the list's currency; no price converts.
    assert order["currency_code"] == "GBP"
    assert order["exchange_rate"] is None
    assert order["price_list_currency_code"] == "EUR"
    assert order["currency_mismatch"] is True

    line = order["lines"][0]
    assert dec(line["unit_price"]) == Decimal("10.00")
    assert dec(line["discount_percent"]) == Decimal("0")
    assert dec(line["net_amount"]) == Decimal("20.00")
    assert dec(order["line_net_total"]) == Decimal("20.00")
    assert dec(order["grand_total"]) == Decimal("24.00")

    reread = client.get(f"/api/v1/sales-orders/{order['id']}")
    assert reread.status_code == 200, reread.text
    detail: dict[str, Any] = reread.json()
    assert detail["price_list_currency_code"] == "EUR"
    assert detail["currency_mismatch"] is True
    assert detail["currency_code"] == "GBP"


def test_FX_10_invoice_issue_refuses_mismatched_list_currency(
    fx_admin_client: TestClient,
    fx_session: Session,
    multi_currency_on: None,
) -> None:
    client = fx_admin_client
    world = _world(client, fx_session)
    _activate(fx_session, "EUR")
    eur_list = _create_price_list(
        client,
        "EUR Trade",
        [_range([_product_price(world["product"]["id"], "10.0000")])],
        currency_code="EUR",
    )
    order = _create_order(
        client,
        world,
        price_list_id=eur_list["id"],
        lines=[{"product_id": world["product"]["id"], "quantity": "1"}],
    )
    assert order["currency_code"] == "GBP"
    assert order["currency_mismatch"] is True
    acknowledged = _command(client, order["id"], "acknowledge")
    assert acknowledged.status_code == 200, acknowledged.text

    refused = client.post(
        "/api/v1/sales-invoices",
        json={
            "sales_order_id": order["id"],
            "lines": [
                {
                    "sales_order_line_id": order["lines"][0]["id"],
                    "quantity": "1",
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert refused.status_code == 422, refused.text
    error = refused.json()["error"]
    assert error["code"] == "price_list_currency_mismatch"
    assert error["details"]["reason"] == "price_list_currency_mismatch"
    assert error["details"]["price_list_currency_code"] == "EUR"

    # An explicit document-currency override price on every line is the only
    # price known to be in the document's currency, so invoice issue is allowed.
    override_order = _create_order(
        client,
        world,
        price_list_id=eur_list["id"],
        lines=[
            {
                "product_id": world["product"]["id"],
                "quantity": "1",
                "unit_price": "12.0000",
            }
        ],
    )
    assert override_order["currency_mismatch"] is True
    assert override_order["currency_code"] == "GBP"
    assert override_order["lines"][0]["is_price_override"] is True
    assert dec(override_order["lines"][0]["unit_price"]) == Decimal("12.0000")
    override_ack = _command(client, override_order["id"], "acknowledge")
    assert override_ack.status_code == 200, override_ack.text

    issued = client.post(
        "/api/v1/sales-invoices",
        json={
            "sales_order_id": override_order["id"],
            "lines": [
                {
                    "sales_order_line_id": override_order["lines"][0]["id"],
                    "quantity": "1",
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert issued.status_code == 201, issued.text
    invoice: dict[str, Any] = issued.json()
    assert invoice["currency_code"] == "GBP"
    assert dec(invoice["lines"][0]["unit_price"]) == Decimal("12.0000")
    assert dec(invoice["lines"][0]["net_amount"]) == Decimal("12.00")
    assert dec(invoice["lines"][0]["vat_amount"]) == Decimal("2.40")
    assert dec(invoice["grand_total"]) == Decimal("14.40")


def test_FX_10_reprice_from_base_rounds_and_reports_skips(
    fx_admin_client: TestClient,
    fx_session: Session,
    multi_currency_on: None,
) -> None:
    client = fx_admin_client
    world = _world(client, fx_session)
    _activate(fx_session, "EUR")
    base = _create_price_list(
        client,
        "GBP Trade Base",
        [
            _range(
                [
                    _product_price(
                        world["product"]["id"],
                        "10.0000",
                        [{"min_qty": "10", "unit_price": "8.5000"}],
                    )
                ]
            )
        ],
    )
    target = _create_price_list(
        client,
        "EUR Trade Target",
        [
            _range(
                [
                    _product_price(
                        world["product"]["id"],
                        "0.0100",
                        [
                            {"min_qty": "10", "unit_price": "0.0100"},
                            {"min_qty": "20", "unit_price": "0.0100"},
                        ],
                    ),
                    _product_price(world["product_b"]["id"], "5.0000"),
                ]
            )
        ],
        currency_code="EUR",
    )
    today = date.today()
    response = _reprice(
        client,
        target["id"],
        int(target["version"]),
        {"rate": "1.2345", "rate_date": today.isoformat(), "dry_run": False},
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    # Rates are FC per GBP, so base -> target MULTIPLIES: 10 x 1.2345 = 12.345
    # -> 12.35, and the base break 8.5 x 1.2345 = 10.49325 -> 10.49.
    assert body["updated"] == 2
    assert body["dry_run"] is False
    assert dec(body["rate"]) == Decimal("1.2345")
    assert body["rate_source"] == "MANUAL"
    skipped = {(item["product_id"], item["reason"]) for item in body["skipped"]}
    assert skipped == {
        (world["product"]["id"], "no_base_price_break"),
        (world["product_b"]["id"], "no_base_price"),
    }

    reread = client.get(f"/api/v1/price-lists/{target['id']}")
    assert reread.status_code == 200, reread.text
    reread_body: dict[str, Any] = reread.json()
    assert reread_body["version"] == target["version"] + 1
    products = {row["product_id"]: row for row in reread_body["ranges"][0]["products"]}
    updated_product = products[world["product"]["id"]]
    assert dec(updated_product["unit_price"]) == Decimal("12.35")
    breaks = {dec(item["min_qty"]): dec(item["unit_price"]) for item in updated_product["breaks"]}
    assert breaks == {dec("10"): Decimal("10.49"), dec("20"): Decimal("0.01")}
    skipped_product = products[world["product_b"]["id"]]
    assert dec(skipped_product["unit_price"]) == Decimal("5.00")

    events = _reprice_audit_events(fx_session, target["id"])
    assert len(events) == 1
    audit_after = events[0].after_values
    assert audit_after is not None
    assert dec(audit_after["rate"]) == Decimal("1.2345")
    assert audit_after["rate_source"] == "MANUAL"
    assert audit_after["updated"] == 2
    assert audit_after["skipped"] == 2
    assert audit_after["source_price_list_id"] == base["id"]

    # Answer 1: a retail ladder is refused on a trade (not tax-inclusive) list.
    ladder_refused = _reprice(
        client,
        target["id"],
        int(reread_body["version"]),
        {"rate": "1.2345", "dry_run": True, "price_point_rounding": "0.99"},
    )
    assert ladder_refused.status_code == 422, ladder_refused.text
    assert ladder_refused.json()["error"]["details"]["field"] == "price_point_rounding"

    # The same ladder is accepted on a tax-inclusive RRP list: 10 x 1.25 =
    # 12.50 snaps to the nearest .99 point, 12.99.
    rrp = _create_price_list(
        client,
        "EUR RRP",
        [_range([_product_price(world["product"]["id"], "1.0000")])],
        currency_code="EUR",
        prices_include_tax=True,
    )
    rrp_response = _reprice(
        client,
        rrp["id"],
        int(rrp["version"]),
        {"rate": "1.25", "dry_run": False, "price_point_rounding": "0.99"},
    )
    assert rrp_response.status_code == 200, rrp_response.text
    rrp_body: dict[str, Any] = rrp_response.json()
    assert rrp_body["updated"] == 1
    assert rrp_body["skipped"] == []
    rrp_reread = client.get(f"/api/v1/price-lists/{rrp['id']}").json()
    rrp_price = dec(rrp_reread["ranges"][0]["products"][0]["unit_price"])
    assert rrp_price == Decimal("12.99")


def test_FX_10_reprice_dry_run_writes_nothing(
    fx_admin_client: TestClient,
    fx_session: Session,
    multi_currency_on: None,
) -> None:
    client = fx_admin_client
    world = _world(client, fx_session)
    _activate(fx_session, "EUR")
    _create_price_list(
        client,
        "GBP Dry Base",
        [
            _range(
                [
                    _product_price(
                        world["product"]["id"],
                        "10.0000",
                        [{"min_qty": "10", "unit_price": "8.5000"}],
                    )
                ]
            )
        ],
    )
    target = _create_price_list(
        client,
        "EUR Dry Target",
        [
            _range(
                [
                    _product_price(
                        world["product"]["id"],
                        "1.0000",
                        [{"min_qty": "10", "unit_price": "1.0000"}],
                    )
                ]
            )
        ],
        currency_code="EUR",
    )
    before = client.get(f"/api/v1/price-lists/{target['id']}").json()
    payload: dict[str, Any] = {
        "rate": "1.25",
        "rate_date": date.today().isoformat(),
        "dry_run": True,
    }
    dry_response = _reprice(client, target["id"], int(target["version"]), payload)
    assert dry_response.status_code == 200, dry_response.text
    dry: dict[str, Any] = dry_response.json()
    assert dry["dry_run"] is True
    assert dry["updated"] == 2
    assert dry["skipped"] == []
    assert dec(dry["rate"]) == Decimal("1.25")
    assert dry["rate_source"] == "MANUAL"

    after_dry = client.get(f"/api/v1/price-lists/{target['id']}").json()
    assert after_dry["version"] == before["version"]
    assert after_dry["updated_at"] == before["updated_at"]
    assert after_dry["ranges"] == before["ranges"]
    assert _reprice_audit_events(fx_session, target["id"]) == []

    # The identical request with dry_run false reports the same numbers, then
    # actually writes them (8.5 x 1.25 = 10.625 -> 10.63).
    payload["dry_run"] = False
    real_response = _reprice(client, target["id"], int(after_dry["version"]), payload)
    assert real_response.status_code == 200, real_response.text
    real: dict[str, Any] = real_response.json()
    assert real["dry_run"] is False
    for field in ("updated", "skipped", "rate", "rate_source"):
        assert real[field] == dry[field]

    after_real = client.get(f"/api/v1/price-lists/{target['id']}").json()
    assert after_real["version"] == before["version"] + 1
    product_row = after_real["ranges"][0]["products"][0]
    assert dec(product_row["unit_price"]) == Decimal("12.50")
    assert dec(product_row["breaks"][0]["unit_price"]) == Decimal("10.63")
    assert len(_reprice_audit_events(fx_session, target["id"])) == 1

    totals = fx_session.execute(
        select(func.count())
        .select_from(AuditEvent)
        .where(AuditEvent.action == "sales.price_list_repriced")
    ).scalar_one()
    assert totals == 1
