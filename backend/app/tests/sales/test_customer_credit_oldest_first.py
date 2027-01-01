"""Customer credit oldest-first application tests (feature 17, DEC-17/R2R-34).

Covers applying held customer credit across open sales invoices oldest-first
(document date, then invoice number): ordering, partial settlement across
invoices, leftover credit when the request exceeds open AR, status/open
balance derivation, validation, permissions, idempotency replay and
supplier-credit rejection.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.domains.finance.payments.models import PaymentAllocation
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers
from app.tests.purchasing.test_payments_returns import (
    alloc,
    open_credits,
    payment_payload,
    post_payment_ok,
    recorded_invoice,
)
from app.tests.purchasing.test_purchase_invoices import invoice_world
from app.tests.sales.test_fulfilment import (
    acknowledge_ok,
    create_shipment_ok,
    dispatch_ok,
    stock_in,
)
from app.tests.sales.test_sales_invoices import (
    get_invoice,
    issue_invoice_ok,
    post_receipt_ok,
    sales_world,
)
from app.tests.sales.test_sales_invoices import (
    inv_line as sales_inv_line,
)
from app.tests.sales.test_sales_orders import PASSWORD, line_payload, standard_so

BASE = "/api/v1/party-credits"


def _dec(value: Any) -> Decimal:
    return Decimal(str(value))


def _document_dates(today: date, count: int) -> list[date]:
    """``count`` distinct document dates, oldest first, inside the open period.

    An AR document dated in a period that has already ended is refused (the
    AR cutoff, R2R-11), so back-dating has to stop at the first day of the
    month that contains ``today``. On the 1st or 2nd of a month there is not
    enough room behind ``today``, so the window runs forward instead: that
    period is still open, so those dates are accepted too.
    """
    start = max(today.replace(day=1), today - timedelta(days=count - 1))
    return [start + timedelta(days=offset) for offset in range(count)]


def _credit_from_prepayment(client: TestClient, w: dict[str, Any], amount: str) -> str:
    body = post_receipt_ok(client, w["customer"]["id"], amount, is_prepayment=True)
    assert body["unallocated_amount"] is not None
    credit_id = body["party_credit_id"]
    assert credit_id is not None
    return str(credit_id)


def _invoice_359_70(
    client: TestClient,
    w: dict[str, Any],
    *,
    document_date: date | None = None,
) -> dict[str, Any]:
    """Issue one 359.70 invoice (299.75 net + 20% VAT) for the world customer."""

    stock_in(client, w, quantity="3", unit_cost="1.0000")
    order = standard_so(
        client,
        w,
        lines=[
            line_payload(
                w["product"]["id"],
                quantity="1",
                unit_price="299.75",
            )
        ],
    )
    acknowledge_ok(client, order["id"])
    shipment = create_shipment_ok(client, order["id"])[0]
    dispatched = dispatch_ok(client, shipment["id"], {"carrier": "DPD"})
    overrides: dict[str, Any] = {}
    if document_date is not None:
        overrides["document_date"] = document_date.isoformat()
    invoice = issue_invoice_ok(
        client,
        order,
        [sales_inv_line(order, dispatched["lines"][0]["id"], "1")],
        **overrides,
    )
    assert _dec(invoice["grand_total"]) == Decimal("359.70")
    return invoice


def _apply(
    client: TestClient,
    credit_id: str,
    amount: str,
    *,
    idempotency_key: str | None = None,
) -> Any:
    headers = (
        {"Idempotency-Key": idempotency_key}
        if idempotency_key is not None
        else idempotency_headers()
    )
    return client.post(
        f"{BASE}/{credit_id}/apply-oldest-first",
        json={"amount": amount},
        headers=headers,
    )


def test_R2R_34_oldest_first_credit_apply_orders_by_date_then_number(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    paid_older_date, earlier_date, same_date = _document_dates(date.today(), 3)
    paid_older = _invoice_359_70(admin_client, w, document_date=paid_older_date)
    post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "359.70",
        allocations=[{"sales_invoice_id": paid_older["id"], "amount": "359.70"}],
    )
    same_a = _invoice_359_70(admin_client, w, document_date=same_date)
    same_b = _invoice_359_70(admin_client, w, document_date=same_date)
    earlier = _invoice_359_70(admin_client, w, document_date=earlier_date)
    assert same_a["document_number"] < same_b["document_number"]
    credit_id = _credit_from_prepayment(admin_client, w, "729.40")

    response = _apply(admin_client, credit_id, "729.40")
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {
        "id",
        "status",
        "amount",
        "applied_amount",
        "remaining_amount",
        "amount_requested",
        "amount_applied",
        "applications",
    }
    assert body["id"] == credit_id
    assert body["status"] == "APPLIED"
    assert _dec(body["amount"]) == Decimal("729.40")
    assert _dec(body["applied_amount"]) == Decimal("729.40")
    assert _dec(body["remaining_amount"]) == Decimal("0")
    assert _dec(body["amount_requested"]) == Decimal("729.40")
    assert _dec(body["amount_applied"]) == Decimal("729.40")
    applications = body["applications"]
    assert [row["document_number"] for row in applications] == [
        earlier["document_number"],
        same_a["document_number"],
        same_b["document_number"],
    ]
    assert paid_older["document_number"] not in [row["document_number"] for row in applications]
    assert [row["sales_invoice_id"] for row in applications] == [
        earlier["id"],
        same_a["id"],
        same_b["id"],
    ]
    assert [row["invoice_status"] for row in applications] == [
        "PAID",
        "PAID",
        "PARTIALLY_PAID",
    ]
    assert [_dec(row["amount"]) for row in applications] == [
        Decimal("359.70"),
        Decimal("359.70"),
        Decimal("10.00"),
    ]
    assert [_dec(row["invoice_open_balance"]) for row in applications] == [
        Decimal("0"),
        Decimal("0"),
        Decimal("349.70"),
    ]
    for row in applications:
        assert set(row) == {
            "allocation_id",
            "sales_invoice_id",
            "document_number",
            "invoice_status",
            "invoice_open_balance",
            "amount",
        }
        assert uuid.UUID(row["allocation_id"])
    assert get_invoice(admin_client, earlier["id"])["status"] == "PAID"
    assert get_invoice(admin_client, same_a["id"])["status"] == "PAID"
    assert get_invoice(admin_client, same_b["id"])["status"] == "PARTIALLY_PAID"
    assert _dec(get_invoice(admin_client, same_b["id"])["open_balance"]) == Decimal("349.70")


def test_R2R_34_oldest_first_credit_apply_partial_settlement_matches_example(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    first_date, second_date = _document_dates(date.today(), 2)
    first = _invoice_359_70(admin_client, w, document_date=first_date)
    second = _invoice_359_70(admin_client, w, document_date=second_date)
    credit_id = _credit_from_prepayment(admin_client, w, "600.00")

    response = _apply(admin_client, credit_id, "600.00")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "APPLIED"
    assert _dec(body["amount"]) == Decimal("600.00")
    assert _dec(body["applied_amount"]) == Decimal("600.00")
    assert _dec(body["remaining_amount"]) == Decimal("0")
    assert _dec(body["amount_requested"]) == Decimal("600.00")
    assert _dec(body["amount_applied"]) == Decimal("600.00")
    applications = body["applications"]
    assert [row["sales_invoice_id"] for row in applications] == [first["id"], second["id"]]
    assert applications[0]["invoice_status"] == "PAID"
    assert _dec(applications[0]["amount"]) == Decimal("359.70")
    assert _dec(applications[0]["invoice_open_balance"]) == Decimal("0")
    assert applications[1]["invoice_status"] == "PARTIALLY_PAID"
    assert _dec(applications[1]["amount"]) == Decimal("240.30")
    assert _dec(applications[1]["invoice_open_balance"]) == Decimal("119.40")
    assert get_invoice(admin_client, first["id"])["status"] == "PAID"
    second_after = get_invoice(admin_client, second["id"])
    assert second_after["status"] == "PARTIALLY_PAID"
    assert _dec(second_after["open_balance"]) == Decimal("119.40")

    so_session.expire_all()
    allocations = (
        so_session.execute(
            select(PaymentAllocation)
            .where(PaymentAllocation.party_credit_id == uuid.UUID(credit_id))
            .order_by(PaymentAllocation.created_at)
        )
        .scalars()
        .all()
    )
    assert len(allocations) == 2
    assert all(row.source_type == "PARTY_CREDIT" for row in allocations)
    assert all(row.payment_id is None for row in allocations)
    assert sorted(row.amount for row in allocations) == [
        Decimal("240.30"),
        Decimal("359.70"),
    ]
    audits = (
        so_session.execute(
            select(AuditEvent).where(
                AuditEvent.action == "party_credit.applied",
                AuditEvent.entity_id == credit_id,
            )
        )
        .scalars()
        .all()
    )
    assert len(audits) == 2


def test_R2R_34_oldest_first_credit_apply_amount_above_open_ar_leaves_credit(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    first_date, second_date = _document_dates(date.today(), 2)
    first = _invoice_359_70(admin_client, w, document_date=first_date)
    second = _invoice_359_70(admin_client, w, document_date=second_date)
    credit_id = _credit_from_prepayment(admin_client, w, "1000.00")

    response = _apply(admin_client, credit_id, "900.00")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "OPEN"
    assert _dec(body["amount"]) == Decimal("1000.00")
    assert _dec(body["applied_amount"]) == Decimal("719.40")
    assert _dec(body["remaining_amount"]) == Decimal("280.60")
    assert _dec(body["amount_requested"]) == Decimal("900.00")
    assert _dec(body["amount_applied"]) == Decimal("719.40")
    assert [row["sales_invoice_id"] for row in body["applications"]] == [
        first["id"],
        second["id"],
    ]
    assert all(row["invoice_status"] == "PAID" for row in body["applications"])
    assert all(_dec(row["invoice_open_balance"]) == Decimal("0") for row in body["applications"])
    assert get_invoice(admin_client, first["id"])["status"] == "PAID"
    assert get_invoice(admin_client, second["id"])["status"] == "PAID"

    credits = admin_client.get(BASE, params={"customer_id": w["customer"]["id"], "status": "OPEN"})
    assert credits.status_code == 200, credits.text
    credit_row = next(row for row in credits.json()["data"] if row["id"] == credit_id)
    assert _dec(credit_row["applied_amount"]) == Decimal("719.40")
    assert _dec(credit_row["remaining_amount"]) == Decimal("280.60")


def test_R2R_34_oldest_first_credit_apply_status_open_until_remaining_zero(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    first_date, second_date = _document_dates(date.today(), 2)
    _invoice_359_70(admin_client, w, document_date=first_date)
    _invoice_359_70(admin_client, w, document_date=second_date)
    credit_id = _credit_from_prepayment(admin_client, w, "500.00")

    first = _apply(admin_client, credit_id, "100.00")
    assert first.status_code == 200, first.text
    first_body = first.json()
    assert first_body["status"] == "OPEN"
    assert _dec(first_body["applied_amount"]) == Decimal("100.00")
    assert _dec(first_body["remaining_amount"]) == Decimal("400.00")
    assert len(first_body["applications"]) == 1
    assert _dec(first_body["applications"][0]["amount"]) == Decimal("100.00")
    assert first_body["applications"][0]["invoice_status"] == "PARTIALLY_PAID"

    second = _apply(admin_client, credit_id, "400.00")
    assert second.status_code == 200, second.text
    second_body = second.json()
    assert second_body["status"] == "APPLIED"
    assert _dec(second_body["applied_amount"]) == Decimal("500.00")
    assert _dec(second_body["remaining_amount"]) == Decimal("0")
    assert _dec(second_body["amount_applied"]) == Decimal("400.00")
    assert [row["invoice_status"] for row in second_body["applications"]] == [
        "PAID",
        "PARTIALLY_PAID",
    ]
    assert _dec(second_body["applications"][0]["amount"]) == Decimal("259.70")
    assert _dec(second_body["applications"][1]["amount"]) == Decimal("140.30")

    exhausted = _apply(admin_client, credit_id, "1.00")
    assert exhausted.status_code == 422, exhausted.text
    assert exhausted.json()["error"]["details"]["reason"] == "credit_not_open"


def test_R2R_34_oldest_first_credit_apply_rejects_amount_above_credit_remaining(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    invoice = _invoice_359_70(admin_client, w)
    credit_id = _credit_from_prepayment(admin_client, w, "100.00")

    too_much = _apply(admin_client, credit_id, "100.01")
    assert too_much.status_code == 422, too_much.text
    error = too_much.json()["error"]
    assert error["details"]["field"] == "amount"
    assert error["details"]["reason"] == "amount_exceeds_credit"
    assert _dec(error["details"]["remaining_amount"]) == Decimal("100.00")
    assert _dec(get_invoice(admin_client, invoice["id"])["open_balance"]) == Decimal("359.70")
    assert (
        so_session.execute(
            select(func.count())
            .select_from(PaymentAllocation)
            .where(PaymentAllocation.party_credit_id == uuid.UUID(credit_id))
        ).scalar_one()
        == 0
    )

    assert _apply(admin_client, credit_id, "0").status_code == 422
    assert _apply(admin_client, credit_id, "-5.00").status_code == 422
    extra = admin_client.post(
        f"{BASE}/{credit_id}/apply-oldest-first",
        json={"amount": "10.00", "sales_invoice_id": invoice["id"]},
        headers=idempotency_headers(),
    )
    assert extra.status_code == 422


def test_R2R_34_oldest_first_credit_apply_rejects_no_open_invoices(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    credit_id = _credit_from_prepayment(admin_client, w, "50.00")
    response = _apply(admin_client, credit_id, "50.00")
    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["message"] == "No open invoices to apply credit to."
    assert error["details"]["reason"] == "no_open_invoices"


def test_R2R_27_oldest_first_credit_apply_rejects_supplier_credit(
    admin_client: TestClient, so_session: Session
) -> None:
    w = invoice_world(admin_client, so_session)
    _po, _grn, invoice = recorded_invoice(admin_client, w, reference="SUP-OLDEST-1")
    post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "60.00",
            allocations=[alloc(invoice["id"], "50.00")],
        ),
    )
    credits = open_credits(admin_client, w["supplier"]["id"])
    assert len(credits) == 1
    response = admin_client.post(
        f"{BASE}/{credits[0]['id']}/apply-oldest-first",
        json={"amount": "10.00"},
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert "customer credit" in error["message"].lower()
    assert error["details"]["reason"] == "unsupported_party_type"


def test_R2R_34_oldest_first_credit_apply_permissions_and_idempotency_key(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    _invoice_359_70(admin_client, w)
    credit_id = _credit_from_prepayment(admin_client, w, "100.00")

    missing_key = admin_client.post(
        f"{BASE}/{credit_id}/apply-oldest-first", json={"amount": "10.00"}
    )
    assert missing_key.status_code == 422, missing_key.text

    create_user(
        so_session,
        login="credit-viewer",
        password=PASSWORD,
        permission_codes=[
            "dashboard:view",
            "finance:receipt:view",
            "sales:invoice:view",
        ],
    )
    sign_in(admin_client, platform_engine, "credit-viewer", PASSWORD)
    denied_viewer = _apply(admin_client, credit_id, "10.00")
    assert denied_viewer.status_code == 403, denied_viewer.text

    create_user(
        so_session,
        login="credit-ap-only",
        password=PASSWORD,
        permission_codes=["dashboard:view", "purchasing:payment:create"],
    )
    sign_in(admin_client, platform_engine, "credit-ap-only", PASSWORD)
    denied_ap = _apply(admin_client, credit_id, "10.00")
    assert denied_ap.status_code == 403, denied_ap.text
    assert denied_ap.json()["error"]["details"]["required_scope"] == "finance:receipt:post"


def test_R2R_32_oldest_first_credit_apply_idempotency_replay_no_double_apply(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    invoice = _invoice_359_70(admin_client, w)
    credit_id = _credit_from_prepayment(admin_client, w, "200.00")
    key = str(uuid.uuid4())
    payload = {"amount": "100.00"}
    first = admin_client.post(
        f"{BASE}/{credit_id}/apply-oldest-first",
        json=payload,
        headers={"Idempotency-Key": key},
    )
    assert first.status_code == 200, first.text
    first_body = first.json()
    assert first_body["status"] == "OPEN"
    assert _dec(first_body["amount_applied"]) == Decimal("100.00")
    assert _dec(first_body["remaining_amount"]) == Decimal("100.00")
    assert _dec(get_invoice(admin_client, invoice["id"])["open_balance"]) == Decimal("259.70")

    replay = admin_client.post(
        f"{BASE}/{credit_id}/apply-oldest-first",
        json=payload,
        headers={"Idempotency-Key": key},
    )
    assert replay.status_code == 200, replay.text
    assert replay.json() == first_body
    assert _dec(get_invoice(admin_client, invoice["id"])["open_balance"]) == Decimal("259.70")
    so_session.expire_all()
    allocation_count = so_session.execute(
        select(func.count())
        .select_from(PaymentAllocation)
        .where(PaymentAllocation.party_credit_id == uuid.UUID(credit_id))
    ).scalar_one()
    assert allocation_count == 1
    audit_count = so_session.execute(
        select(func.count())
        .select_from(AuditEvent)
        .where(
            AuditEvent.action == "party_credit.applied",
            AuditEvent.entity_id == credit_id,
        )
    ).scalar_one()
    assert audit_count == 1
