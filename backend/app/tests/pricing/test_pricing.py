"""Customer pricing tests (feature 14: O2C-07..15, O2C-38, ADR-0026).

Resolution is asserted at service level (the one entry point, O2C-15)
and through the preview endpoint with identical inputs. Quantity breaks
compare against the sales-UoM quantity supplied by the caller (O2C-38).
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.catalog.models import Product
from app.domains.identity.policy import ROLE_PERMISSION_BUNDLES
from app.domains.partners.models import Customer
from app.domains.platform.audit import AuditService
from app.domains.platform.models import AuditEvent
from app.domains.sales.pricing.models import PriceList
from app.domains.sales.pricing.service import (
    DiscountService,
    ManualOverrideLine,
    PricingResolution,
    PricingService,
    RepriceableLine,
    mark_override,
)
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_customer,
    create_customer_group,
    create_product,
    create_product_category,
    create_product_type,
    create_uom,
    idempotency_headers,
)

DOC = date(2026, 6, 15)
ACTOR = "pricing-test"


def _uom_id(client: TestClient) -> str:
    listed = client.get("/api/v1/uoms", params={"filter": "code:EA"})
    assert listed.status_code == 200, listed.text
    rows: list[dict[str, Any]] = listed.json()["data"]
    if rows:
        return str(rows[0]["id"])
    created: dict[str, Any] = create_uom(client)
    return str(created["id"])


def _product(
    client: TestClient, sku: str, retail_price: str = "50", **overrides: Any
) -> dict[str, Any]:
    return create_product(
        client, uom_id=_uom_id(client), sku=sku, retail_price=retail_price, **overrides
    )


def _price_list(
    client: TestClient,
    name: str,
    lines: list[dict[str, Any]],
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"name": name, "lines": lines}
    payload.update(overrides)
    response = client.post("/api/v1/price-lists", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _line(product_id: str, min_qty: str, unit_price: str, **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "product_id": product_id,
        "min_qty": min_qty,
        "unit_price": unit_price,
    }
    payload.update(overrides)
    return payload


def _customer_price(
    client: TestClient, customer_id: str, product_id: str, **overrides: Any
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "customer_id": customer_id,
        "product_id": product_id,
        "min_qty": "1",
        "unit_price": "8",
    }
    payload.update(overrides)
    response = client.post("/api/v1/customer-prices", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _discount(client: TestClient, **overrides: Any) -> dict[str, Any]:
    response = client.post("/api/v1/discounts", json=overrides, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _resolve(
    session: Session,
    product_id: str,
    customer_id: str | None,
    quantity: str,
    header_price_list_id: str | None = None,
    **kwargs: Any,
) -> PricingResolution:
    product = session.get(Product, uuid.UUID(product_id))
    assert product is not None
    customer = session.get(Customer, uuid.UUID(customer_id)) if customer_id else None
    header = (
        session.get(PriceList, uuid.UUID(header_price_list_id)) if header_price_list_id else None
    )
    return PricingService(session).resolve(
        product,
        customer,
        Decimal(quantity),
        header,
        kwargs.pop("document_date", DOC),
        **kwargs,
    )


def _preview(client: TestClient, **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "product_id": None,
        "customer_id": None,
        "quantity": "10",
        "header_price_list_id": None,
        "document_date": DOC.isoformat(),
        "line_override_price": None,
        "line_override_discount_pct": None,
    }
    payload.update(overrides)
    response = client.post("/api/v1/pricing/preview", json=payload)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def test_O2C_07_resolution_order_is_strict(
    admin_client: TestClient, pricing_session: Session
) -> None:
    product = _product(admin_client, "SKU-O2C07", retail_price="11")
    header_list = _price_list(admin_client, "Header List", [_line(product["id"], "1", "9")])
    group_list = _price_list(admin_client, "Group List", [_line(product["id"], "1", "10")])
    group = create_customer_group(
        admin_client, code="GRP07", default_price_list_id=group_list["id"]
    )
    customer = create_customer(admin_client, code="CUS07", customer_group_id=group["id"])
    _customer_price(admin_client, customer["id"], product["id"], unit_price="8")

    overridden = _resolve(
        pricing_session,
        product["id"],
        customer["id"],
        "10",
        header_list["id"],
        line_override_price=Decimal("7"),
    )
    assert overridden.source == "LINE_OVERRIDE"
    assert overridden.unit_price == Decimal("7")

    customer_price = _resolve(
        pricing_session, product["id"], customer["id"], "10", header_list["id"]
    )
    assert customer_price.source == "CUSTOMER_PRICE"
    assert customer_price.unit_price == Decimal("8")
    assert customer_price.matched_min_qty == Decimal("1")

    plain = create_customer(admin_client, code="CUS07B", customer_group_id=group["id"])
    header = _resolve(pricing_session, product["id"], plain["id"], "10", header_list["id"])
    assert header.source == "HEADER_PRICE_LIST"
    assert header.unit_price == Decimal("9")

    grouped = _resolve(pricing_session, product["id"], plain["id"], "10")
    assert grouped.source == "GROUP_DEFAULT_PRICE_LIST"
    assert grouped.unit_price == Decimal("10")
    assert grouped.price_list_id == uuid.UUID(group_list["id"])

    lone = _product(admin_client, "SKU-O2C07B", retail_price="11")
    retail = _resolve(pricing_session, lone["id"], None, "10")
    assert retail.source == "RETAIL_PRICE"
    assert retail.unit_price == Decimal("11")
    assert retail.matched_min_qty is None


def test_O2C_07_line_override_wins(admin_client: TestClient, pricing_session: Session) -> None:
    product = _product(admin_client, "SKU-OVR", retail_price="11")
    customer = create_customer(admin_client, code="CUSOVR")
    _customer_price(admin_client, customer["id"], product["id"], unit_price="8")

    resolved = _resolve(
        pricing_session,
        product["id"],
        customer["id"],
        "5",
        line_override_price=Decimal("3.5"),
        line_override_discount_pct=Decimal("50"),
    )
    assert resolved.source == "LINE_OVERRIDE"
    assert resolved.unit_price == Decimal("3.5")
    assert resolved.discount_pct == Decimal("50")
    assert resolved.line_total == Decimal("8.75")
    assert resolved.matched_min_qty is None
    assert resolved.customer_price_id is None

    # Without a discount override the resolved discount still applies.
    _discount(
        admin_client,
        scope_type="PRODUCT",
        product_id=product["id"],
        discount_pct="20",
    )
    price_only = _resolve(
        pricing_session,
        product["id"],
        customer["id"],
        "5",
        line_override_price=Decimal("10"),
    )
    assert price_only.source == "LINE_OVERRIDE"
    assert price_only.discount_pct == Decimal("20")

    # A discount-only manual override keeps the price source, swaps discount.
    discount_only = _resolve(
        pricing_session,
        product["id"],
        customer["id"],
        "5",
        line_override_discount_pct=Decimal("25"),
    )
    assert discount_only.source == "CUSTOMER_PRICE"
    assert discount_only.unit_price == Decimal("8")
    assert discount_only.discount_pct == Decimal("25")


def test_O2C_08_customer_price_beats_price_list(
    admin_client: TestClient, pricing_session: Session
) -> None:
    product = _product(admin_client, "SKU-O2C08", retail_price="11")
    header_list = _price_list(admin_client, "O2C08 Header", [_line(product["id"], "1", "9")])
    group_list = _price_list(admin_client, "O2C08 Group", [_line(product["id"], "1", "10")])
    group = create_customer_group(
        admin_client, code="GRP08", default_price_list_id=group_list["id"]
    )
    customer = create_customer(admin_client, code="CUS08", customer_group_id=group["id"])
    negotiated = _customer_price(admin_client, customer["id"], product["id"], unit_price="6")

    resolved = _resolve(pricing_session, product["id"], customer["id"], "2", header_list["id"])
    assert resolved.source == "CUSTOMER_PRICE"
    assert resolved.unit_price == Decimal("6")
    assert resolved.customer_price_id == uuid.UUID(negotiated["id"])

    # Header list replaces the group default for that order (O2C-08).
    other = create_customer(admin_client, code="CUS08B", customer_group_id=group["id"])
    with_header = _resolve(pricing_session, product["id"], other["id"], "2", header_list["id"])
    assert with_header.source == "HEADER_PRICE_LIST"
    assert with_header.price_list_id == uuid.UUID(header_list["id"])

    # A header list with no line for the product falls through to the group.
    empty_header = _price_list(admin_client, "O2C08 Empty", [])
    fallthrough = _resolve(pricing_session, product["id"], other["id"], "2", empty_header["id"])
    assert fallthrough.source == "GROUP_DEFAULT_PRICE_LIST"


@pytest.mark.parametrize(
    ("quantity", "expected_price", "expected_break"),
    [
        ("5", "10", "1"),
        ("9", "10", "1"),
        ("10", "9", "10"),
        ("49", "9", "10"),
        ("50", "8", "50"),
        ("1000", "8", "50"),
    ],
)
def test_O2C_09_quantity_break_uses_highest_min_qty(
    admin_client: TestClient,
    pricing_session: Session,
    quantity: str,
    expected_price: str,
    expected_break: str,
) -> None:
    product = _product(admin_client, "SKU-O2C09", retail_price="99")
    price_list = _price_list(
        admin_client,
        "Breaks",
        [
            _line(product["id"], "1", "10"),
            _line(product["id"], "10", "9"),
            _line(product["id"], "50", "8"),
        ],
    )
    resolved = _resolve(pricing_session, product["id"], None, quantity, price_list["id"])
    assert resolved.source == "HEADER_PRICE_LIST"
    assert resolved.unit_price == Decimal(expected_price)
    assert resolved.matched_min_qty == Decimal(expected_break)


def test_O2C_09_below_lowest_break_falls_to_retail(
    admin_client: TestClient, pricing_session: Session
) -> None:
    product = _product(admin_client, "SKU-O2C09B", retail_price="99")
    price_list = _price_list(admin_client, "Breaks High", [_line(product["id"], "5", "10")])
    resolved = _resolve(pricing_session, product["id"], None, "3", price_list["id"])
    assert resolved.source == "RETAIL_PRICE"
    assert resolved.unit_price == Decimal("99")


def test_O2C_10_expired_price_is_ignored(
    admin_client: TestClient, pricing_session: Session
) -> None:
    product = _product(admin_client, "SKU-O2C10", retail_price="11")
    customer = create_customer(admin_client, code="CUS10")
    _customer_price(
        admin_client,
        customer["id"],
        product["id"],
        unit_price="5",
        valid_from="2026-01-01",
        valid_to="2026-05-31",
    )
    _discount(
        admin_client,
        scope_type="PRODUCT",
        product_id=product["id"],
        discount_pct="80",
        valid_to="2026-05-31",
    )
    # Document date 2026-06-15: both are out of date, retail applies bare.
    resolved = _resolve(pricing_session, product["id"], customer["id"], "1")
    assert resolved.source == "RETAIL_PRICE"
    assert resolved.discount_pct == Decimal("0")

    # Inside the validity window (read against the document date) they apply.
    in_date = _resolve(
        pricing_session,
        product["id"],
        customer["id"],
        "1",
        document_date=date(2026, 3, 1),
    )
    assert in_date.source == "CUSTOMER_PRICE"
    assert in_date.discount_pct == Decimal("80")

    # Inactive records are ignored even inside their window.
    _customer_price(
        admin_client,
        customer["id"],
        product["id"],
        min_qty="100",
        unit_price="1",
        is_active=False,
    )
    inactive = _resolve(pricing_session, product["id"], customer["id"], "100")
    assert inactive.source == "RETAIL_PRICE"

    # An expired header list falls through to the retail price.
    stale = _price_list(
        admin_client,
        "Stale List",
        [_line(product["id"], "1", "7")],
        valid_from="2026-01-01",
        valid_to="2026-05-31",
    )
    fell = _resolve(pricing_session, product["id"], None, "1", stale["id"])
    assert fell.source == "RETAIL_PRICE"


def test_O2C_11_header_list_change_reprices_only_non_overrides(
    admin_client: TestClient, pricing_session: Session
) -> None:
    product_a = _product(admin_client, "SKU-O2C11A", retail_price="20")
    product_b = _product(admin_client, "SKU-O2C11B", retail_price="30")
    old_list = _price_list(
        admin_client,
        "Old List",
        [_line(product_a["id"], "1", "15"), _line(product_b["id"], "1", "25")],
    )
    new_list = _price_list(
        admin_client,
        "New List",
        [_line(product_a["id"], "1", "12"), _line(product_b["id"], "1", "22")],
    )
    customer = create_customer(admin_client, code="CUS11")
    prod_a = pricing_session.get(Product, uuid.UUID(product_a["id"]))
    prod_b = pricing_session.get(Product, uuid.UUID(product_b["id"]))
    cust = pricing_session.get(Customer, uuid.UUID(customer["id"]))
    assert prod_a is not None and prod_b is not None and cust is not None
    service = PricingService(pricing_session)
    lines = [
        RepriceableLine(
            product=prod_a,
            quantity=Decimal("2"),
            is_override=True,
            override_price=Decimal("15"),
        ),
        RepriceableLine(product=prod_b, quantity=Decimal("2")),
    ]
    new_header = pricing_session.get(PriceList, uuid.UUID(new_list["id"]))
    assert new_header is not None
    resolutions = service.reprice_lines(lines, new_header, DOC, cust)
    assert resolutions[0].unit_price == Decimal("15")
    assert resolutions[0].source == "LINE_OVERRIDE"
    assert resolutions[1].unit_price == Decimal("22")
    assert resolutions[1].source == "HEADER_PRICE_LIST"
    # The old list id is not consulted: repricing came from the new list.
    assert resolutions[1].price_list_id == uuid.UUID(new_list["id"])
    assert old_list["id"] != new_list["id"]


def test_O2C_12_manual_override_is_sticky_and_audited(
    admin_client: TestClient, pricing_session: Session
) -> None:
    product = _product(admin_client, "SKU-O2C12", retail_price="20")
    price_list = _price_list(admin_client, "O2C12 List", [_line(product["id"], "1", "12")])
    prod = pricing_session.get(Product, uuid.UUID(product["id"]))
    header = pricing_session.get(PriceList, uuid.UUID(price_list["id"]))
    assert prod is not None and header is not None

    line = ManualOverrideLine(unit_price=Decimal("20"), discount_pct=Decimal("0"))
    audit = AuditService(pricing_session)
    returned = mark_override(
        line,
        Decimal("9.5"),
        Decimal("10"),
        ACTOR,
        audit,
        reason="Agreed by phone",
        entity_type="sales_order_line",
        entity_id="line-1",
    )
    assert returned is line
    assert line.unit_price == Decimal("9.5")
    assert line.discount_pct == Decimal("10")
    assert line.is_override is True

    event = pricing_session.execute(
        select(AuditEvent).where(AuditEvent.action == "sales.pricing_override")
    ).scalar_one()
    assert event.actor == ACTOR
    assert event.entity_id == "line-1"
    assert event.reason == "Agreed by phone"
    assert event.before_values == {
        "unit_price": "20",
        "discount_pct": "0",
        "is_override": False,
    }
    assert event.after_values == {
        "unit_price": "9.5000",
        "discount_pct": "10.0000",
        "is_override": True,
    }
    pricing_session.commit()

    # Sticky: repricing against the list never moves the override.
    resolutions = PricingService(pricing_session).reprice_lines(
        [
            RepriceableLine(
                product=prod,
                quantity=Decimal("4"),
                is_override=line.is_override,
                override_price=line.unit_price,
                override_discount_pct=line.discount_pct,
            )
        ],
        header,
        DOC,
    )
    assert resolutions[0].unit_price == Decimal("9.5")
    assert resolutions[0].discount_pct == Decimal("10")
    assert resolutions[0].line_total == Decimal("34.20")

    # The service-shaped alias writes the same audit event.
    other = ManualOverrideLine(unit_price=Decimal("20"), discount_pct=Decimal("0"))
    PricingService.mark_override(other, Decimal("9"), None, ACTOR, audit, entity_id="line-2")
    events = (
        pricing_session.execute(
            select(AuditEvent).where(AuditEvent.action == "sales.pricing_override")
        )
        .scalars()
        .all()
    )
    assert len(events) == 2
    pricing_session.commit()


def test_O2C_13_highest_discount_wins_no_stacking(
    admin_client: TestClient, pricing_session: Session
) -> None:
    category = create_product_category(admin_client, code="CAT13", name="Cat 13")
    ptype = create_product_type(admin_client, code="TYP13", name="Type 13")
    product = _product(
        admin_client,
        "SKU-O2C13",
        retail_price="100",
        category_id=category["id"],
        type_id=ptype["id"],
    )
    _discount(admin_client, scope_type="PRODUCT", product_id=product["id"], discount_pct="5")
    _discount(admin_client, scope_type="TYPE", product_type_id=ptype["id"], discount_pct="12")
    _discount(admin_client, scope_type="CATEGORY", category_id=category["id"], discount_pct="20")
    resolved = _resolve(pricing_session, product["id"], None, "1")
    # Highest single discount (20), never 5 + 12 + 20 stacked.
    assert resolved.discount_pct == Decimal("20")
    assert resolved.line_total == Decimal("80.00")
    prod = pricing_session.get(Product, uuid.UUID(product["id"]))
    assert prod is not None
    assert PricingService(pricing_session).resolve_discount(prod, DOC) == Decimal("20")
    # Explicit override short-circuits the collection.
    assert PricingService(pricing_session).resolve_discount(prod, DOC, Decimal("33")) == Decimal(
        "33"
    )


@pytest.mark.parametrize(
    ("quantity", "unit_price", "discount_pct", "expected_total"),
    [
        ("3", "10", "15", "25.50"),
        ("7", "3.3333", "0", "23.33"),
        ("1", "0.125", "0", "0.13"),
        ("2.5", "4", "0", "10.00"),
        ("1", "2.345", "0", "2.35"),
        ("10", "9.99", "100", "0.00"),
    ],
)
def test_O2C_14_line_total_rounds_to_2dp(
    admin_client: TestClient,
    pricing_session: Session,
    quantity: str,
    unit_price: str,
    discount_pct: str,
    expected_total: str,
) -> None:
    product = _product(
        admin_client, f"SKU-O2C14-{quantity}-{discount_pct}", retail_price=unit_price
    )
    _discount(
        admin_client,
        scope_type="PRODUCT",
        product_id=product["id"],
        discount_pct=discount_pct,
    )
    resolved = _resolve(pricing_session, product["id"], None, quantity)
    assert resolved.line_total == Decimal(expected_total)


def test_O2C_15_pricing_has_one_entry_point(
    admin_client: TestClient, pricing_session: Session
) -> None:
    product = _product(admin_client, "SKU-O2C15", retail_price="11")
    customer = create_customer(admin_client, code="CUS15")
    _customer_price(admin_client, customer["id"], product["id"], unit_price="8")
    _discount(admin_client, scope_type="PRODUCT", product_id=product["id"], discount_pct="10")

    via_service = _resolve(pricing_session, product["id"], customer["id"], "4")
    via_preview = _preview(
        admin_client,
        product_id=product["id"],
        customer_id=customer["id"],
        quantity="4",
    )
    assert via_preview["source"] == via_service.source
    assert Decimal(via_preview["unit_price"]) == via_service.unit_price
    assert Decimal(via_preview["discount_pct"]) == via_service.discount_pct
    assert Decimal(via_preview["line_total"]) == via_service.line_total
    assert isinstance(via_preview["line_total"], str)

    # The override path is the same single service on both sides too.
    via_service_override = _resolve(
        pricing_session,
        product["id"],
        customer["id"],
        "4",
        line_override_price=Decimal("6"),
    )
    via_preview_override = _preview(
        admin_client,
        product_id=product["id"],
        customer_id=customer["id"],
        quantity="4",
        line_override_price="6",
    )
    assert via_preview_override["source"] == "LINE_OVERRIDE"
    assert Decimal(via_preview_override["unit_price"]) == via_service_override.unit_price
    assert Decimal(via_preview_override["line_total"]) == via_service_override.line_total


def test_price_list_crud_replace_wholesale_and_etag(
    admin_client: TestClient,
) -> None:
    product_a = _product(admin_client, "SKU-CRUD-A", retail_price="10")
    product_b = _product(admin_client, "SKU-CRUD-B", retail_price="10")
    created = _price_list(
        admin_client,
        "Crud List",
        [_line(product_a["id"], "1", "9.5", is_active=True)],
    )
    assert created["lines"][0]["product_code"] == "SKU-CRUD-A"
    assert created["lines"][0]["is_active"] is True
    assert isinstance(created["lines"][0]["min_qty"], str)
    assert isinstance(created["lines"][0]["unit_price"], str)

    fetched = admin_client.get(f"/api/v1/price-lists/{created['id']}")
    assert fetched.status_code == 200
    assert fetched.headers["etag"] == '"1"'

    # PATCH without If-Match is tolerated (frontend sends it when it has one).
    renamed = admin_client.patch(
        f"/api/v1/price-lists/{created['id']}",
        json={"name": "Crud List Renamed"},
        headers=idempotency_headers(),
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["version"] == 2
    assert len(renamed.json()["lines"]) == 1

    # A stale If-Match is still rejected.
    stale = admin_client.patch(
        f"/api/v1/price-lists/{created['id']}",
        json={"name": "Nope"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert stale.status_code == 409

    # Supplied lines replace wholesale; omitted lines stay.
    replaced = admin_client.patch(
        f"/api/v1/price-lists/{created['id']}",
        json={"lines": [_line(product_b["id"], "2", "7")]},
        headers={**idempotency_headers(), "If-Match": '"2"'},
    )
    assert replaced.status_code == 200, replaced.text
    lines = replaced.json()["lines"]
    assert len(lines) == 1
    assert lines[0]["product_id"] == product_b["id"]
    assert lines[0]["line_number"] == 1

    deactivated = admin_client.post(
        f"/api/v1/price-lists/{created['id']}/deactivate",
        json={},
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False
    assert admin_client.delete(f"/api/v1/price-lists/{created['id']}").status_code == 405


def test_price_list_and_customer_price_duplicates_conflict(admin_client: TestClient) -> None:
    product = _product(admin_client, "SKU-DUP", retail_price="10")
    _price_list(admin_client, "Dup List", [_line(product["id"], "1", "9")])

    dup_name = admin_client.post(
        "/api/v1/price-lists",
        json={"name": "Dup List", "lines": []},
        headers=idempotency_headers(),
    )
    assert dup_name.status_code == 409

    dup_line = admin_client.post(
        "/api/v1/price-lists",
        json={
            "name": "Dup Line List",
            "lines": [
                _line(product["id"], "1", "9"),
                _line(product["id"], "1", "8"),
            ],
        },
        headers=idempotency_headers(),
    )
    assert dup_line.status_code == 409

    customer = create_customer(admin_client, code="CUSDUP")
    _customer_price(admin_client, customer["id"], product["id"])
    dup_break = admin_client.post(
        "/api/v1/customer-prices",
        json={
            "customer_id": customer["id"],
            "product_id": product["id"],
            "min_qty": "1",
            "unit_price": "7",
        },
        headers=idempotency_headers(),
    )
    assert dup_break.status_code == 409


def test_pricing_validation_rejects_bad_rows(admin_client: TestClient) -> None:
    product = _product(admin_client, "SKU-VAL", retail_price="10")
    customer = create_customer(admin_client, code="CUSVAL")

    bad_qty = admin_client.post(
        "/api/v1/customer-prices",
        json={
            "customer_id": customer["id"],
            "product_id": product["id"],
            "min_qty": "0",
            "unit_price": "7",
        },
        headers=idempotency_headers(),
    )
    assert bad_qty.status_code == 422

    bad_price = admin_client.post(
        "/api/v1/price-lists",
        json={"name": "Bad Price", "lines": [_line(product["id"], "1", "-1")]},
        headers=idempotency_headers(),
    )
    assert bad_price.status_code == 422

    unknown_product = admin_client.post(
        "/api/v1/customer-prices",
        json={
            "customer_id": customer["id"],
            "product_id": str(uuid.uuid4()),
            "min_qty": "1",
            "unit_price": "7",
        },
        headers=idempotency_headers(),
    )
    assert unknown_product.status_code == 422

    inverted = admin_client.post(
        "/api/v1/customer-prices",
        json={
            "customer_id": customer["id"],
            "product_id": product["id"],
            "min_qty": "5",
            "unit_price": "7",
            "valid_from": "2026-02-01",
            "valid_to": "2026-01-01",
        },
        headers=idempotency_headers(),
    )
    assert inverted.status_code == 422

    too_much_discount = admin_client.post(
        "/api/v1/discounts",
        json={
            "scope_type": "PRODUCT",
            "product_id": product["id"],
            "discount_pct": "101",
        },
        headers=idempotency_headers(),
    )
    assert too_much_discount.status_code == 422


def test_discount_scope_must_name_exactly_one_target(admin_client: TestClient) -> None:
    product = _product(admin_client, "SKU-SCOPE", retail_price="10")
    category = create_product_category(admin_client, code="CATS", name="Scope Cat")

    missing_target = admin_client.post(
        "/api/v1/discounts",
        json={"scope_type": "PRODUCT", "discount_pct": "5"},
        headers=idempotency_headers(),
    )
    assert missing_target.status_code == 422

    two_targets = admin_client.post(
        "/api/v1/discounts",
        json={
            "scope_type": "PRODUCT",
            "product_id": product["id"],
            "category_id": category["id"],
            "discount_pct": "5",
        },
        headers=idempotency_headers(),
    )
    assert two_targets.status_code == 422

    created = _discount(
        admin_client, scope_type="PRODUCT", product_id=product["id"], discount_pct="5"
    )
    assert created["product_code"] == "SKU-SCOPE"
    assert created["category_id"] is None

    # Switching scope needs the new target id and the old one cleared.
    bad_switch = admin_client.patch(
        f"/api/v1/discounts/{created['id']}",
        json={"scope_type": "CATEGORY", "category_id": category["id"]},
        headers=idempotency_headers(),
    )
    assert bad_switch.status_code == 422

    switched = admin_client.patch(
        f"/api/v1/discounts/{created['id']}",
        json={
            "scope_type": "CATEGORY",
            "category_id": category["id"],
            "product_id": None,
        },
        headers=idempotency_headers(),
    )
    assert switched.status_code == 200, switched.text
    assert switched.json()["scope_type"] == "CATEGORY"
    assert switched.json()["category_name"] == "Scope Cat"
    assert switched.json()["product_id"] is None


def test_customer_group_default_price_list_id(admin_client: TestClient) -> None:
    price_list = _price_list(admin_client, "Group Default", [])
    group = create_customer_group(
        admin_client, code="GRPDEF", default_price_list_id=price_list["id"]
    )
    assert group["default_price_list_id"] == price_list["id"]

    unknown = admin_client.post(
        "/api/v1/customer-groups",
        json={
            "code": "GRPUNK",
            "name": "Unknown Default",
            "default_price_list_id": str(uuid.uuid4()),
        },
        headers=idempotency_headers(),
    )
    assert unknown.status_code == 422

    cleared = admin_client.patch(
        f"/api/v1/customer-groups/{group['id']}",
        json={"default_price_list_id": None},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["default_price_list_id"] is None


def test_pricing_routes_require_permissions(
    pricing_session: Session,
    admin_client: TestClient,
    platform_engine: Engine,
) -> None:
    # Bundles: FINANCE + OPERATIONS view/edit; SUPERVISOR + VIEWER view only.
    assert "sales:pricing:view" in ROLE_PERMISSION_BUNDLES["FINANCE"]
    assert "sales:pricing:edit" in ROLE_PERMISSION_BUNDLES["FINANCE"]
    assert "sales:pricing:view" in ROLE_PERMISSION_BUNDLES["OPERATIONS"]
    assert "sales:pricing:edit" in ROLE_PERMISSION_BUNDLES["OPERATIONS"]
    assert "sales:pricing:view" in ROLE_PERMISSION_BUNDLES["SUPERVISOR"]
    assert "sales:pricing:edit" not in ROLE_PERMISSION_BUNDLES["SUPERVISOR"]
    assert "sales:pricing:view" in ROLE_PERMISSION_BUNDLES["VIEWER"]
    assert "sales:pricing:edit" not in ROLE_PERMISSION_BUNDLES["VIEWER"]

    create_user(
        pricing_session,
        login="pricing-viewer",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    sign_in(admin_client, platform_engine, "pricing-viewer", "password-123456")
    listed = admin_client.get("/api/v1/price-lists")
    assert listed.status_code == 200, listed.text
    denied_create = admin_client.post(
        "/api/v1/price-lists",
        json={"name": "Viewer List", "lines": []},
        headers=idempotency_headers(),
    )
    assert denied_create.status_code == 403

    create_user(
        pricing_session,
        login="pricing-nobody",
        password="password-123456",
    )
    sign_in(admin_client, platform_engine, "pricing-nobody", "password-123456")
    denied_list = admin_client.get("/api/v1/price-lists")
    assert denied_list.status_code == 403


def test_preview_validation_and_not_found(admin_client: TestClient) -> None:
    product = _product(admin_client, "SKU-PREV", retail_price="10")

    negative = admin_client.post(
        "/api/v1/pricing/preview",
        json={
            "product_id": product["id"],
            "customer_id": None,
            "quantity": "-1",
            "header_price_list_id": None,
            "document_date": DOC.isoformat(),
            "line_override_price": None,
            "line_override_discount_pct": None,
        },
    )
    assert negative.status_code == 422

    missing_product = admin_client.post(
        "/api/v1/pricing/preview",
        json={
            "product_id": str(uuid.uuid4()),
            "customer_id": None,
            "quantity": "1",
            "header_price_list_id": None,
            "document_date": DOC.isoformat(),
            "line_override_price": None,
            "line_override_discount_pct": None,
        },
    )
    assert missing_product.status_code == 404

    missing_customer = admin_client.post(
        "/api/v1/pricing/preview",
        json={
            "product_id": product["id"],
            "customer_id": str(uuid.uuid4()),
            "quantity": "1",
            "header_price_list_id": None,
            "document_date": DOC.isoformat(),
            "line_override_price": None,
            "line_override_discount_pct": None,
        },
    )
    assert missing_customer.status_code == 404

    body = _preview(admin_client, product_id=product["id"], quantity="2")
    assert body["source"] == "RETAIL_PRICE"
    assert body["unit_price"] == "10.0000"
    assert body["line_total"] == "20.00"


def test_resolve_rejects_negative_quantity(pricing_session: Session) -> None:
    # Service-level guard mirrors the API 422 (asserted in the preview test).
    product = Product(
        sku="SKU-NEG",
        description="Negative qty probe",
        category_id=uuid.uuid4(),
        type_id=uuid.uuid4(),
        uom_id=uuid.uuid4(),
        retail_price=Decimal("10"),
    )
    with pytest.raises(UnprocessableError):
        PricingService(pricing_session).resolve(product, None, Decimal("-1"), None, DOC)


def test_customer_price_update_deactivate_and_lists(
    admin_client: TestClient, pricing_session: Session
) -> None:
    product = _product(admin_client, "SKU-CPUPD", retail_price="50")
    customer = create_customer(admin_client, code="CUSUPD")
    created = _customer_price(
        admin_client,
        customer["id"],
        product["id"],
        unit_price="8",
        valid_from="2026-01-01",
        valid_to="2026-12-31",
    )
    second = _customer_price(
        admin_client, customer["id"], product["id"], min_qty="10", unit_price="7"
    )

    listed = admin_client.get(
        "/api/v1/customer-prices",
        params={"search": "SKU-CPUPD", "filter": f"customer_id:{customer['id']}"},
    )
    assert listed.status_code == 200, listed.text
    assert listed.json()["pagination"]["total"] == 2

    fetched = admin_client.get(f"/api/v1/customer-prices/{created['id']}")
    assert fetched.status_code == 200
    assert fetched.headers["etag"] == '"1"'
    assert fetched.json()["customer_code"] == "CUSUPD"

    # Moving the first break onto the second break conflicts (409).
    clash = admin_client.patch(
        f"/api/v1/customer-prices/{created['id']}",
        json={"min_qty": "10"},
        headers=idempotency_headers(),
    )
    assert clash.status_code == 409

    unknown_customer = admin_client.patch(
        f"/api/v1/customer-prices/{created['id']}",
        json={"customer_id": str(uuid.uuid4())},
        headers=idempotency_headers(),
    )
    assert unknown_customer.status_code == 422

    updated = admin_client.patch(
        f"/api/v1/customer-prices/{created['id']}",
        json={"unit_price": "6.5", "valid_to": None},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["unit_price"] == "6.5000"
    assert updated.json()["valid_to"] is None
    assert updated.json()["version"] == 2

    deactivated = admin_client.post(
        f"/api/v1/customer-prices/{second['id']}/deactivate",
        json={},
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False

    missing = admin_client.get(f"/api/v1/customer-prices/{uuid.uuid4()}")
    assert missing.status_code == 404


def test_discount_deactivate_and_lists(admin_client: TestClient, pricing_session: Session) -> None:
    category = create_product_category(admin_client, code="CATDEL", name="Delete Cat")
    created = _discount(
        admin_client,
        scope_type="CATEGORY",
        category_id=category["id"],
        discount_pct="5",
        valid_from="2026-01-01",
    )
    assert created["product_type_name"] is None
    assert created["category_name"] == "Delete Cat"

    searched = admin_client.get("/api/v1/discounts", params={"search": "Delete Cat"})
    assert searched.status_code == 200, searched.text
    assert searched.json()["pagination"]["total"] == 1

    filtered = admin_client.get("/api/v1/discounts", params={"filter": "scope_type:CATEGORY"})
    assert filtered.status_code == 200
    assert filtered.json()["pagination"]["total"] == 1

    bad_scope = admin_client.get("/api/v1/discounts", params={"filter": "scope_type:BOGUS"})
    assert bad_scope.status_code == 422

    updated = admin_client.patch(
        f"/api/v1/discounts/{created['id']}",
        json={"discount_pct": "7", "valid_from": None},
        headers=idempotency_headers(),
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["discount_pct"] == "7.0000"
    assert updated.json()["valid_from"] is None

    fetched = admin_client.get(f"/api/v1/discounts/{created['id']}")
    assert fetched.status_code == 200
    assert fetched.headers["etag"] == '"2"'

    deactivated = admin_client.post(
        f"/api/v1/discounts/{created['id']}/deactivate",
        json={},
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False

    missing = admin_client.get(f"/api/v1/discounts/{uuid.uuid4()}")
    assert missing.status_code == 404


def test_price_list_lists_and_line_validation(admin_client: TestClient) -> None:
    product = _product(admin_client, "SKU-PLIST", retail_price="10")
    _price_list(admin_client, "Alpha List", [_line(product["id"], "1", "9")])
    _price_list(admin_client, "Beta List", [], is_active=False)

    searched = admin_client.get("/api/v1/price-lists", params={"search": "Alpha"})
    assert searched.status_code == 200, searched.text
    assert searched.json()["pagination"]["total"] == 1

    inactive = admin_client.get("/api/v1/price-lists", params={"is_active": "false"})
    assert inactive.status_code == 200
    assert inactive.json()["pagination"]["total"] == 1
    assert inactive.json()["data"][0]["name"] == "Beta List"

    blank_name = admin_client.post(
        "/api/v1/price-lists",
        json={"name": "   ", "lines": []},
        headers=idempotency_headers(),
    )
    assert blank_name.status_code == 422

    too_precise = admin_client.post(
        "/api/v1/price-lists",
        json={
            "name": "Precise List",
            "lines": [_line(product["id"], "1.00001", "9")],
        },
        headers=idempotency_headers(),
    )
    assert too_precise.status_code == 422

    unknown_line_product = admin_client.post(
        "/api/v1/price-lists",
        json={
            "name": "Ghost List",
            "lines": [_line(str(uuid.uuid4()), "1", "9")],
        },
        headers=idempotency_headers(),
    )
    assert unknown_line_product.status_code == 422

    unknown_type = admin_client.post(
        "/api/v1/discounts",
        json={
            "scope_type": "TYPE",
            "product_type_id": str(uuid.uuid4()),
            "discount_pct": "5",
        },
        headers=idempotency_headers(),
    )
    assert unknown_type.status_code == 422

    unknown_category = admin_client.post(
        "/api/v1/discounts",
        json={
            "scope_type": "CATEGORY",
            "category_id": str(uuid.uuid4()),
            "discount_pct": "5",
        },
        headers=idempotency_headers(),
    )
    assert unknown_category.status_code == 422


def test_pricing_edge_branches(admin_client: TestClient, pricing_session: Session) -> None:
    product = _product(admin_client, "SKU-EDGE", retail_price="11")
    group = create_customer_group(admin_client, code="GRP-NODEF")
    customer = create_customer(admin_client, code="CUSNODEF", customer_group_id=group["id"])

    # A group with no default list resolves to retail.
    resolved = _resolve(pricing_session, product["id"], customer["id"], "1")
    assert resolved.source == "RETAIL_PRICE"

    # Preview override validation surfaces as 422 from the service.
    bad_price = admin_client.post(
        "/api/v1/pricing/preview",
        json={
            "product_id": product["id"],
            "customer_id": None,
            "quantity": "1",
            "header_price_list_id": None,
            "document_date": DOC.isoformat(),
            "line_override_price": "-1",
            "line_override_discount_pct": None,
        },
    )
    assert bad_price.status_code == 422
    bad_discount = admin_client.post(
        "/api/v1/pricing/preview",
        json={
            "product_id": product["id"],
            "customer_id": None,
            "quantity": "1",
            "header_price_list_id": None,
            "document_date": DOC.isoformat(),
            "line_override_price": None,
            "line_override_discount_pct": "101",
        },
    )
    assert bad_discount.status_code == 422

    # Service-level scope guards (the API Literal blocks these first).
    with pytest.raises(UnprocessableError):
        DiscountService(pricing_session).create(
            actor=ACTOR, scope_type="BOGUS", discount_pct=Decimal("5")
        )
    with pytest.raises(UnprocessableError):
        DiscountService(pricing_session).create(
            actor=ACTOR, scope_type="PRODUCT", discount_pct=Decimal("5")
        )
    pricing_session.rollback()

    # Sticky discount-only override: price reprices, discount stays.
    price_list = _price_list(admin_client, "Edge List", [_line(product["id"], "1", "9")])
    prod = pricing_session.get(Product, uuid.UUID(product["id"]))
    header = pricing_session.get(PriceList, uuid.UUID(price_list["id"]))
    assert prod is not None and header is not None
    resolutions = PricingService(pricing_session).reprice_lines(
        [
            RepriceableLine(
                product=prod,
                quantity=Decimal("2"),
                is_override=True,
                override_discount_pct=Decimal("30"),
            )
        ],
        header,
        DOC,
    )
    assert resolutions[0].source == "HEADER_PRICE_LIST"
    assert resolutions[0].unit_price == Decimal("9")
    assert resolutions[0].discount_pct == Decimal("30")
    assert resolutions[0].line_total == Decimal("12.60")
