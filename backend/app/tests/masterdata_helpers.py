"""Shared helpers for the catalog and warehouse database-backed tests."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from app.domains.finance.currency.service import seed_currency_defaults

MASTER_DATA_TABLES = (
    "budget_line",
    "budget",
    "exchange_rate",
    "company_currency_setting",
    "company_email_setting",
    "currency",
    "query_run",
    "saved_query",
    "payment_run_line_allocation",
    "payment_run_exception",
    "payment_run_line",
    "payment_run_supplier",
    "payment_run",
    "reminder_invoice",
    "promise_to_pay",
    "invoice_dispute",
    "reminder",
    "statement",
    "statement_run",
    "reminder_policy_step",
    "reminder_policy",
    "message_template",
    "report_export",
    "stock_count_line",
    "stock_count",
    "reconciliation_match",
    "reconciliation",
    "bank_transaction",
    "bank_account",
    "planned_purchase_order_line",
    "planned_purchase_order",
    "reorder_suggestion",
    "demand_forecast",
    "debit_note_line",
    "debit_note",
    "purchase_return_line",
    "purchase_return",
    "payment_allocation",
    "party_credit",
    "payment",
    "shipment_charge",
    "shipment_package",
    "shipment_line",
    "shipment",
    "sales_order_allocation",
    "sales_order_charge",
    "sales_order_line",
    "sales_order",
    "fulfilment_method",
    "despatch_method",
    "receiving_discrepancy",
    "goods_receipt_charge",
    "goods_receipt_line",
    "goods_receipt",
    "purchase_order_charge",
    "purchase_order_line",
    "purchase_order",
    "email_outbox",
    "outbox_message",
    "discount",
    "price_list_break",
    "price_list_product",
    "price_list_range",
    "price_list",
    "inventory_lot_balance",
    "inventory_lot",
    "stock_log",
    "stock_document_line",
    "inventory_balance",
    "stock_document",
    "dimension_default",
    "journal_line_dimension",
    "dimension_value",
    "dimension",
    "scheduled_reversal",
    "recurring_journal_run_line",
    "recurring_journal_run",
    "recurring_journal_line",
    "recurring_journal",
    "journal_template_line",
    "journal_template",
    "charge_definition",
    "account_determination_rule",
    "journal_line",
    "journal_entry",
    "vat_rate",
    "vat_code",
    "accounting_period",
    "fiscal_year",
    "company_accounting_setting",
    "account",
    "supplier_bank_details",
    "customer_bank_details",
    "customer_delivery_address",
    "customer",
    "supplier",
    "customer_group",
    "payment_term",
    "payment_method",
    "item_supplier",
    "product_barcode",
    "product_warehouse",
    "location",
    "warehouse",
    "product",
    "product_category",
    "product_type",
    "uom",
    "approval",
    "approval_threshold",
    "mfa_credential",
    "user_session",
    "user_permission",
    "user_role",
    "role_permission",
    "permission",
    "role",
    "app_user",
    "audit_event",
    "idempotency_key",
)


def truncate_master_data(engine: Engine) -> None:
    """Reset the master-data, identity and shared audit/idempotency rows.

    ``audit_event`` rejects ``TRUNCATE`` at the database boundary, so the reset
    disables the statement trigger for its own transaction and enables it again.
    """

    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE audit_event DISABLE TRIGGER audit_event_no_truncate"))
        connection.execute(
            text(f"TRUNCATE TABLE {', '.join(MASTER_DATA_TABLES)} RESTART IDENTITY CASCADE")
        )
        connection.execute(text("ALTER TABLE audit_event ENABLE TRIGGER audit_event_no_truncate"))
        # Mirror the migration 0018 seed so tests start from the migrated
        # state (the ledger fixture re-seeds its own defaults the same way).
        connection.execute(
            text(
                "INSERT INTO payment_method (id, code, name) VALUES "
                "(gen_random_uuid(), 'BACS', 'Bank Transfer (BACS)'), "
                "(gen_random_uuid(), 'CHEQUE', 'Cheque'), "
                "(gen_random_uuid(), 'CARD', 'Card'), "
                "(gen_random_uuid(), 'TRANSFER', 'Transfer')"
            )
        )
        # Mirror the migration 20261228_0066 fulfilment-method seed (feature 47).
        connection.execute(
            text(
                "INSERT INTO fulfilment_method "
                "(id, code, name, allocation_mode, ship_complete, non_stock_invoicing, "
                "invoice_timing) VALUES "
                "('119a358a-dbce-5b64-9c19-3a8b3805a239', 'STANDARD', 'Standard', "
                "'AUTOMATIC', false, 'WITH_GOODS', 'ON_DESPATCH'), "
                "('204705db-a640-5a94-b676-eadea7cb45a1', 'SERVICE', 'Service', "
                "'AUTOMATIC', false, 'STRAIGHT_TO_INVOICE', 'ON_ACKNOWLEDGEMENT'), "
                "('ca1cba46-98f5-50c6-a2e6-22b14fcd08b7', 'MANUAL', 'Manual allocation', "
                "'MANUAL', false, 'WITH_GOODS', 'ON_DESPATCH')"
            )
        )
        # Mirror the migration 0052 seed for the same reason: `currency` is in
        # MASTER_DATA_TABLES, and `price_list.currency_code` is an FK to it
        # (32B D-P1), so an emptied `currency` would reject every price-list
        # insert made after this reset (it shows up as a 409 name conflict).
        with Session(bind=connection) as session:
            seed_currency_defaults(session)


def idempotency_headers(key: str | None = None) -> dict[str, str]:
    return {"Idempotency-Key": key or str(uuid.uuid4())}


def create_uom(
    client: TestClient,
    *,
    code: str = "EA",
    description: str | None = None,
    precision: int = 0,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "code": code,
        "description": description or f"Unit {code}",
        "precision": precision,
    }
    payload.update(overrides)
    response = client.post("/api/v1/uoms", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def create_product_category(
    client: TestClient,
    *,
    code: str = "GEN",
    name: str | None = None,
    description: str | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "code": code,
        "name": name or f"Category {code}",
    }
    if description is not None:
        payload["description"] = description
    payload.update(overrides)
    response = client.post(
        "/api/v1/product-categories", json=payload, headers=idempotency_headers()
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def ensure_product_category(
    client: TestClient,
    *,
    code: str = "GEN",
    name: str | None = None,
) -> dict[str, Any]:
    response = client.get("/api/v1/product-categories", params={"filter": f"code:{code}"})
    assert response.status_code == 200, response.text
    rows: list[dict[str, Any]] = response.json()["data"]
    if rows:
        return rows[0]
    return create_product_category(client, code=code, name=name)


def create_product_type(
    client: TestClient,
    *,
    code: str = "STANDARD",
    name: str | None = None,
    requires_refrigeration: bool = False,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "code": code,
        "name": name or f"Type {code}",
        "requires_refrigeration": requires_refrigeration,
    }
    payload.update(overrides)
    response = client.post("/api/v1/product-types", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def ensure_product_type(
    client: TestClient,
    *,
    code: str = "STANDARD",
    name: str | None = None,
) -> dict[str, Any]:
    response = client.get("/api/v1/product-types", params={"filter": f"code:{code}"})
    assert response.status_code == 200, response.text
    rows: list[dict[str, Any]] = response.json()["data"]
    if rows:
        return rows[0]
    return create_product_type(client, code=code, name=name)


def create_product(
    client: TestClient,
    *,
    uom_id: str,
    sku: str = "SKU-001",
    **overrides: Any,
) -> dict[str, Any]:
    # ADR 0056: products address their category and type by code. The legacy
    # category_id/type_id keyword is accepted as an alias so older call sites
    # keep working; pass a CODE through it, not a UUID.
    category_code = overrides.pop("category_code", None)
    if category_code is None:
        category_code = overrides.pop("category_id", None)
    type_code = overrides.pop("type_code", None)
    if type_code is None:
        type_code = overrides.pop("type_id", None)
    if category_code is None:
        category_code = ensure_product_category(client)["code"]
    if type_code is None:
        type_code = ensure_product_type(client)["code"]
    payload: dict[str, Any] = {
        "sku": sku,
        "description": f"Product {sku}",
        "category_code": category_code,
        "type_code": type_code,
        "uom_id": uom_id,
        "lead_time_days": 3,
    }
    payload.update(overrides)
    response = client.post("/api/v1/products", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def create_warehouse(
    client: TestClient,
    *,
    code: str = "WH-1",
    name: str | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"code": code, "name": name or f"Warehouse {code}"}
    payload.update(overrides)
    response = client.post("/api/v1/warehouses", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def create_payment_term(
    client: TestClient,
    *,
    code: str = "NET30",
    name: str | None = None,
    days: int = 30,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "code": code,
        "name": name or f"Term {code}",
        "days": days,
    }
    payload.update(overrides)
    response = client.post("/api/v1/payment-terms", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def create_customer_group(
    client: TestClient,
    *,
    code: str = "RETAIL",
    name: str | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "code": code,
        "name": name or f"Group {code}",
    }
    payload.update(overrides)
    response = client.post("/api/v1/customer-groups", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def create_supplier(
    client: TestClient,
    *,
    code: str = "SUP-001",
    name: str | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "code": code,
        "name": name or f"Supplier {code}",
    }
    payload.update(overrides)
    response = client.post("/api/v1/suppliers", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def create_customer(
    client: TestClient,
    *,
    code: str = "CUS-001",
    name: str | None = None,
    session: Session | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    # Credit hold can no longer be set via create (feature 25 chunk 3): strip
    # it from the payload, create clear, then place the hold through the
    # audited hold command — via the service when a session is supplied, else
    # via the HTTP hold endpoint.
    requested_hold = bool(overrides.pop("credit_hold", False))
    payload: dict[str, Any] = {
        "code": code,
        "name": name or f"Customer {code}",
    }
    payload.update(overrides)
    response = client.post("/api/v1/customers", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    if not requested_hold:
        return body
    if session is not None:
        from app.domains.partners.service import CustomerService

        held = CustomerService(session).set_credit_hold(
            actor="test",
            customer_id=uuid.UUID(body["id"]),
            hold=True,
            reason="test credit hold",
        )
        held_version = held.version
        session.commit()
        body["credit_hold"] = True
        body["version"] = held_version
        return body
    hold_response = client.post(
        f"/api/v1/customers/{body['id']}/hold",
        json={"reason": "test credit hold"},
        headers=idempotency_headers(),
    )
    assert hold_response.status_code == 200, hold_response.text
    held_body: dict[str, Any] = hold_response.json()
    return held_body


def create_location(
    client: TestClient,
    *,
    warehouse_id: str,
    code: str = "A-01",
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"warehouse_id": warehouse_id, "code": code}
    payload.update(overrides)
    response = client.post("/api/v1/locations", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body
