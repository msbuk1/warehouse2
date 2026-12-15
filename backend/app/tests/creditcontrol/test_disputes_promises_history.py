"""Disputes, promises, hold-bypass closure and account history (chunk 3).

R2R-74 halves testable in this chunk: an active dispute is recorded and
exposed for reminder suppression (chunk 4 consumes
``active_dispute_invoice_ids``) while statement builds still include the
disputed invoice; a promise to pay suppresses via its fulfilment measure
(``evaluate_promise`` / ``promise_is_overdue``). Reminder generation
itself lands in chunk 4.

The credit-hold acknowledgment test mirrors the canonical O2C-24 pattern
in ``test_sales_orders.py`` but reuses the lightweight sales-order world
(no shipment/invoice setup) since acknowledgment is blocked at the
credit-hold gate before allocation.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.finance.creditcontrol.disputes import active_dispute_invoice_ids
from app.domains.finance.creditcontrol.models import (
    InvoiceDispute,
    PromiseToPay,
    Reminder,
    ReminderPolicy,
    ReminderPolicyStep,
    Statement,
    StatementRun,
)
from app.domains.finance.creditcontrol.promises import (
    evaluate_promise,
    fulfilment_measure,
    promise_is_overdue,
)
from app.domains.finance.creditcontrol.statements import build
from app.domains.finance.payments.services import ReceiptAllocationInput
from app.domains.partners.models import Customer
from app.domains.platform.models import AuditEvent
from app.tests.creditcontrol.conftest import (
    issue_dated_credit_note,
    issue_dated_invoice,
    post_dated_receipt,
)
from app.tests.masterdata_helpers import create_customer, idempotency_headers
from app.tests.sales.test_sales_invoices import sales_world
from app.tests.sales.test_sales_orders import command as sales_command
from app.tests.sales.test_sales_orders import standard_so, world


def _post(client: TestClient, url: str, payload: dict[str, Any]) -> Any:
    return client.post(url, json=payload, headers=idempotency_headers())


def _customer_id(w: dict[str, Any]) -> uuid.UUID:
    return uuid.UUID(w["customer"]["id"])


# ---------------------------------------------------------------------------
# Hold-bypass closure (feature 25 chunk 3)
# ---------------------------------------------------------------------------


def test_credit_hold_bypass_on_create_and_update(
    admin_client: TestClient,
    creditcontrol_session: Session,
) -> None:
    blocked_create = _post(
        admin_client,
        "/api/v1/customers",
        {"code": "CUS-HB-1", "name": "Blocked Create", "credit_hold": True},
    )
    assert blocked_create.status_code == 422, blocked_create.text
    assert "/hold" in blocked_create.json()["error"]["message"]

    clear_create = _post(
        admin_client,
        "/api/v1/customers",
        {"code": "CUS-HB-2", "name": "Clear Create", "credit_hold": False},
    )
    assert clear_create.status_code == 201, clear_create.text
    assert clear_create.json()["credit_hold"] is False

    customer = create_customer(admin_client, code="CUS-HB-3", credit_limit="1000")
    customer_id = customer["id"]

    def patch(payload: dict[str, Any], version: int) -> Any:
        return admin_client.patch(
            f"/api/v1/customers/{customer_id}",
            json=payload,
            headers={**idempotency_headers(), "If-Match": f'"{version}"'},
        )

    # Toggling the hold through update is refused in both directions.
    toggled_on = patch({"credit_hold": True}, 1)
    assert toggled_on.status_code == 422, toggled_on.text
    assert "/hold" in toggled_on.json()["error"]["message"]

    # Same-value echo and omitted field are both fine.
    echoed = patch({"credit_hold": False}, 1)
    assert echoed.status_code == 200, echoed.text
    omitted = patch({"name": "Renamed Customer"}, 2)
    assert omitted.status_code == 200, omitted.text

    held = _post(
        admin_client,
        f"/api/v1/customers/{customer_id}/hold",
        {"reason": "Overdue beyond terms."},
    )
    assert held.status_code == 200, held.text
    version = int(held.json()["version"])

    toggled_off = patch({"credit_hold": False}, version)
    assert toggled_off.status_code == 422, toggled_off.text
    echoed_on = patch({"credit_hold": True}, version)
    assert echoed_on.status_code == 200, echoed_on.text

    # The test helper strips credit_hold from the create payload and places
    # the hold through the audited command (session and HTTP paths).
    held_by_session = create_customer(
        admin_client,
        code="CUS-HB-4",
        credit_hold=True,
        session=creditcontrol_session,
    )
    assert held_by_session["credit_hold"] is True
    creditcontrol_session.expire_all()
    stored = creditcontrol_session.get(Customer, uuid.UUID(held_by_session["id"]))
    assert stored is not None
    assert stored.credit_hold is True

    held_by_http = create_customer(admin_client, code="CUS-HB-5", credit_hold=True)
    assert held_by_http["credit_hold"] is True


# ---------------------------------------------------------------------------
# R2R-74 disputes
# ---------------------------------------------------------------------------


def test_R2R_74_dispute_removes_invoice_from_reminders_but_not_statements(
    admin_client: TestClient,
    creditcontrol_session: Session,
) -> None:
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    invoice = issue_dated_invoice(
        admin_client, creditcontrol_session, w, today - timedelta(days=30)
    )

    opened = _post(
        admin_client,
        f"/api/v1/creditcontrol/sales-invoices/{invoice.id}/disputes",
        {"reason": "Customer queries the quantity billed."},
    )
    assert opened.status_code == 201, opened.text
    dispute_body = opened.json()
    assert dispute_body["status"] == "ACTIVE"
    assert dispute_body["sales_invoice_id"] == str(invoice.id)

    second = _post(
        admin_client,
        f"/api/v1/creditcontrol/sales-invoices/{invoice.id}/disputes",
        {"reason": "Still querying."},
    )
    assert second.status_code == 409, second.text

    assert active_dispute_invoice_ids(creditcontrol_session, [invoice.id, uuid.uuid4()]) == {
        invoice.id
    }

    # Disputes never remove the invoice from statements (chunk 1 build).
    result = build(creditcontrol_session, customer_id, today - timedelta(days=60), today)
    assert any(line.source_id == invoice.id for line in result.lines)

    listed = admin_client.get(f"/api/v1/creditcontrol/sales-invoices/{invoice.id}/disputes")
    assert listed.status_code == 200, listed.text
    assert [row["id"] for row in listed.json()["data"]] == [dispute_body["id"]]

    short_close = _post(
        admin_client,
        f"/api/v1/creditcontrol/disputes/{dispute_body['id']}/close",
        {"outcome": "no"},
    )
    assert short_close.status_code == 422, short_close.text

    closed = _post(
        admin_client,
        f"/api/v1/creditcontrol/disputes/{dispute_body['id']}/close",
        {"outcome": "Agreed to credit the disputed quantity."},
    )
    assert closed.status_code == 200, closed.text
    assert closed.json()["status"] == "CLOSED"
    assert closed.json()["closed_at"] is not None
    assert active_dispute_invoice_ids(creditcontrol_session, [invoice.id]) == set()

    closed_again = _post(
        admin_client,
        f"/api/v1/creditcontrol/disputes/{dispute_body['id']}/close",
        {"outcome": "Closed twice."},
    )
    assert closed_again.status_code == 409, closed_again.text

    note = issue_dated_credit_note(creditcontrol_session, invoice, "1", today - timedelta(days=5))
    note_dispute = _post(
        admin_client,
        f"/api/v1/creditcontrol/sales-invoices/{note.id}/disputes",
        {"reason": "Disputing a credit note."},
    )
    assert note_dispute.status_code == 422, note_dispute.text

    unknown = _post(
        admin_client,
        f"/api/v1/creditcontrol/sales-invoices/{uuid.uuid4()}/disputes",
        {"reason": "No such invoice."},
    )
    assert unknown.status_code == 404, unknown.text


# ---------------------------------------------------------------------------
# R2R-74 promises to pay
# ---------------------------------------------------------------------------


def test_R2R_74_promise_to_pay_suppresses_reminders(
    admin_client: TestClient,
    creditcontrol_session: Session,
) -> None:
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    invoice = issue_dated_invoice(
        admin_client, creditcontrol_session, w, today - timedelta(days=30)
    )
    promised_date = today + timedelta(days=7)
    amount = invoice.grand_total

    # The broken/overdue flows below use a second customer with no
    # receipts: the fulfilment measure counts receipts on/after the
    # promised date, so the first customer's receipt would otherwise
    # fulfil any earlier-dated promise.
    other = create_customer(admin_client, code="CUS-PROM-OTHER")
    other_customer_id = uuid.UUID(other["id"])

    def create_promise(date_value: date, amount_value: str, target: uuid.UUID | None = None) -> Any:
        return _post(
            admin_client,
            f"/api/v1/creditcontrol/customers/{target or customer_id}/promises",
            {"promised_date": date_value.isoformat(), "amount": amount_value},
        )

    created = _post(
        admin_client,
        f"/api/v1/creditcontrol/customers/{customer_id}/promises",
        {
            "promised_date": promised_date.isoformat(),
            "amount": str(amount),
            "note": "Will pay by BACS.",
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["status"] == "ACTIVE"
    assert created.json()["is_overdue"] is False

    # A zero amount is refused at the schema boundary.
    assert create_promise(promised_date, "0").status_code == 422
    # One ACTIVE promise per customer.
    assert create_promise(promised_date, "10.00").status_code == 409

    creditcontrol_session.expire_all()
    promise = creditcontrol_session.get(PromiseToPay, uuid.UUID(created.json()["id"]))
    assert promise is not None
    # Before the promised date with nothing received: still ACTIVE.
    assert evaluate_promise(creditcontrol_session, promise, actor="test", today=today) == "ACTIVE"

    # A receipt after the promised date, partly allocated (25) and partly
    # unallocated (the rest): the measure counts both portions.
    post_dated_receipt(
        creditcontrol_session,
        customer_id,
        str(amount),
        promised_date + timedelta(days=1),
        allocations=[ReceiptAllocationInput(sales_invoice_id=invoice.id, amount=Decimal("25.00"))],
    )
    creditcontrol_session.expire_all()
    promise = creditcontrol_session.get(PromiseToPay, uuid.UUID(created.json()["id"]))
    assert promise is not None
    assert fulfilment_measure(creditcontrol_session, promise) == amount
    assert (
        evaluate_promise(
            creditcontrol_session, promise, actor="test", today=promised_date + timedelta(days=2)
        )
        == "FULFILLED"
    )
    creditcontrol_session.commit()
    creditcontrol_session.expire_all()
    fulfilled = creditcontrol_session.get(PromiseToPay, uuid.UUID(created.json()["id"]))
    assert fulfilled is not None
    assert fulfilled.status == "FULFILLED"
    assert fulfilled.fulfilled_at is not None
    assert fulfilled.fulfilled_by == "test"

    # A separate promise left unpaid past its date breaks on evaluation.
    past_due = create_promise(today - timedelta(days=3), "10.00", other_customer_id)
    assert past_due.status_code == 201, past_due.text
    creditcontrol_session.expire_all()
    past_row = creditcontrol_session.get(PromiseToPay, uuid.UUID(past_due.json()["id"]))
    assert past_row is not None
    assert evaluate_promise(creditcontrol_session, past_row, actor="test", today=today) == "BROKEN"
    creditcontrol_session.commit()

    # is_overdue is compute-only: no status write in the DB.
    overdue = create_promise(today - timedelta(days=1), "999.00", other_customer_id)
    assert overdue.status_code == 201, overdue.text
    creditcontrol_session.expire_all()
    overdue_row = creditcontrol_session.get(PromiseToPay, uuid.UUID(overdue.json()["id"]))
    assert overdue_row is not None
    assert promise_is_overdue(creditcontrol_session, overdue_row, today=today) is True
    creditcontrol_session.expire_all()
    reloaded = creditcontrol_session.get(PromiseToPay, uuid.UUID(overdue.json()["id"]))
    assert reloaded is not None
    assert reloaded.status == "ACTIVE"

    listed = admin_client.get(f"/api/v1/creditcontrol/customers/{other_customer_id}/promises")
    assert listed.status_code == 200, listed.text
    listed_overdue = [row for row in listed.json()["data"] if row["id"] == overdue.json()["id"]]
    assert listed_overdue and listed_overdue[0]["is_overdue"] is True
    creditcontrol_session.expire_all()
    reloaded = creditcontrol_session.get(PromiseToPay, uuid.UUID(overdue.json()["id"]))
    assert reloaded is not None
    assert reloaded.status == "ACTIVE"

    # Cancel requires a reason, then succeeds exactly once.
    no_body = _post(
        admin_client, f"/api/v1/creditcontrol/promises/{overdue.json()['id']}/cancel", {}
    )
    assert no_body.status_code == 422, no_body.text
    blank_reason = _post(
        admin_client,
        f"/api/v1/creditcontrol/promises/{overdue.json()['id']}/cancel",
        {"reason": "   "},
    )
    assert blank_reason.status_code == 422, blank_reason.text
    cancelled = _post(
        admin_client,
        f"/api/v1/creditcontrol/promises/{overdue.json()['id']}/cancel",
        {"reason": "Customer withdrew the promise."},
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "CANCELLED"
    assert cancelled.json()["cancel_reason"] == "Customer withdrew the promise."
    assert cancelled.json()["is_overdue"] is False
    cancelled_again = _post(
        admin_client,
        f"/api/v1/creditcontrol/promises/{overdue.json()['id']}/cancel",
        {"reason": "Again."},
    )
    assert cancelled_again.status_code == 409, cancelled_again.text

    # The manual break endpoint breaks an ACTIVE promise (audited).
    breakable = create_promise(today + timedelta(days=5), "15.00", other_customer_id)
    assert breakable.status_code == 201, breakable.text
    broken = _post(
        admin_client,
        f"/api/v1/creditcontrol/promises/{breakable.json()['id']}/break",
        {"reason": "Payment bounced back."},
    )
    assert broken.status_code == 200, broken.text
    assert broken.json()["status"] == "BROKEN"
    assert broken.json()["broken_reason"] == "Payment bounced back."


# ---------------------------------------------------------------------------
# R2R-74 credit hold blocks acknowledgment (canonical O2C-24 pattern)
# ---------------------------------------------------------------------------


def test_R2R_74_credit_hold_blocks_acknowledgment(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w)
    customer_id = w["customer"]["id"]

    held = _post(
        admin_client,
        f"/api/v1/customers/{customer_id}/hold",
        {"reason": "Overdue beyond terms."},
    )
    assert held.status_code == 200, held.text

    blocked = sales_command(admin_client, order["id"], "acknowledge")
    assert blocked.status_code == 409, blocked.text
    assert "credit hold" in blocked.json()["error"]["message"].lower()


# ---------------------------------------------------------------------------
# Account history merge
# ---------------------------------------------------------------------------


def test_R2R_74_account_history_merges_all_streams(
    admin_client: TestClient,
    creditcontrol_session: Session,
) -> None:
    today = date.today()
    now = datetime.now(UTC)
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    invoice = issue_dated_invoice(
        admin_client, creditcontrol_session, w, today - timedelta(days=30)
    )
    policy = creditcontrol_session.execute(select(ReminderPolicy)).scalar_one()
    step = (
        creditcontrol_session.execute(
            select(ReminderPolicyStep)
            .where(ReminderPolicyStep.policy_id == policy.id)
            .order_by(ReminderPolicyStep.days_overdue)
        )
        .scalars()
        .first()
    )
    assert step is not None

    run = StatementRun(
        period_from=today - timedelta(days=60),
        period_to=today,
        selection_kind="LIST",
        customer_ids=[str(customer_id)],
        created_by="test",
        updated_by="test",
    )
    creditcontrol_session.add(run)
    creditcontrol_session.flush()
    rendered_statement = Statement(
        statement_run_id=run.id,
        customer_id=customer_id,
        version=1,
        period_from=today - timedelta(days=60),
        period_to=today - timedelta(days=1),
        opening_balance=Decimal("0.00"),
        closing_balance=Decimal("60.00"),
        status="RENDERED",
        rendered_at=now - timedelta(days=4),
        created_at=now - timedelta(days=20),
        updated_at=now - timedelta(days=20),
        created_by="test",
        updated_by="test",
    )
    pending_statement = Statement(
        statement_run_id=run.id,
        customer_id=customer_id,
        version=2,
        period_from=today - timedelta(days=60),
        period_to=today - timedelta(days=1),
        opening_balance=Decimal("0.00"),
        closing_balance=Decimal("60.00"),
        status="PENDING",
        rendered_at=None,
        created_at=now - timedelta(days=5),
        updated_at=now - timedelta(days=5),
        created_by="test",
        updated_by="test",
    )
    reminder = Reminder(
        customer_id=customer_id,
        policy_id=policy.id,
        step_id=step.id,
        step_days_overdue=step.days_overdue,
        interval_days=step.interval_days,
        status="ISSUED",
        generation_date=today - timedelta(days=1),
        issued_at=now - timedelta(days=1),
        issued_by="admin",
        created_at=now - timedelta(days=9),
        updated_at=now - timedelta(days=9),
        created_by="test",
        updated_by="test",
    )
    dispute = InvoiceDispute(
        sales_invoice_id=invoice.id,
        status="ACTIVE",
        reason="Quantity queried.",
        opened_by="admin",
        opened_at=now - timedelta(days=3),
        created_at=now - timedelta(days=3),
        updated_at=now - timedelta(days=3),
    )
    promise = PromiseToPay(
        customer_id=customer_id,
        promised_date=today + timedelta(days=7),
        amount=Decimal("60.00"),
        note="BACS next week.",
        status="ACTIVE",
        created_at=now - timedelta(days=2),
        updated_at=now - timedelta(days=2),
        created_by="test",
        updated_by="test",
    )
    hold_event = AuditEvent(
        actor="admin",
        action="partners.customer_credit_hold_set",
        entity_type="customer",
        entity_id=str(customer_id),
        occurred_at=now - timedelta(hours=1),
        reason="Overdue beyond terms.",
    )
    creditcontrol_session.add_all(
        [rendered_statement, pending_statement, reminder, dispute, promise, hold_event]
    )
    creditcontrol_session.commit()

    url = f"/api/v1/creditcontrol/customers/{customer_id}/account-history"
    response = admin_client.get(url)
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert response.json()["pagination"]["total"] == 6
    assert [row["kind"] for row in data] == [
        "hold",
        "reminder",
        "promise",
        "dispute",
        "statement",
        "statement",
    ]
    # The rendered statement sorts by rendered_at (not its older created_at);
    # the pending one falls back to created_at.
    assert [row["id"] for row in data if row["kind"] == "statement"] == [
        str(rendered_statement.id),
        str(pending_statement.id),
    ]
    statement_entry = next(row for row in data if row["kind"] == "statement")
    assert statement_entry["version"] == 1
    assert statement_entry["status"] == "RENDERED"
    assert Decimal(str(statement_entry["closing_balance"])) == Decimal("60.00")
    reminder_entry = next(row for row in data if row["kind"] == "reminder")
    assert reminder_entry["step_days_overdue"] == step.days_overdue
    dispute_entry = next(row for row in data if row["kind"] == "dispute")
    assert dispute_entry["sales_invoice_id"] == str(invoice.id)
    assert dispute_entry["outcome"] is None
    assert dispute_entry["closed_at"] is None
    promise_entry = next(row for row in data if row["kind"] == "promise")
    assert Decimal(str(promise_entry["amount"])) == Decimal("60.00")
    assert promise_entry["promised_date"] == (today + timedelta(days=7)).isoformat()
    hold_entry = data[0]
    assert hold_entry["actor"] == "admin"
    assert hold_entry["action"] == "partners.customer_credit_hold_set"

    filtered = admin_client.get(url, params={"types": "statement,hold"})
    assert filtered.status_code == 200, filtered.text
    assert [row["kind"] for row in filtered.json()["data"]] == [
        "hold",
        "statement",
        "statement",
    ]
    assert filtered.json()["pagination"]["total"] == 3

    page_one = admin_client.get(url, params={"page": 1, "page_size": 2})
    assert [row["kind"] for row in page_one.json()["data"]] == ["hold", "reminder"]
    assert page_one.json()["pagination"] == {
        "page": 1,
        "page_size": 2,
        "total": 6,
        "pages": 3,
    }
    page_two = admin_client.get(url, params={"page": 2, "page_size": 2})
    assert [row["kind"] for row in page_two.json()["data"]] == ["promise", "dispute"]
    page_three = admin_client.get(url, params={"page": 3, "page_size": 2})
    assert [row["kind"] for row in page_three.json()["data"]] == ["statement", "statement"]

    unknown_customer = admin_client.get(
        f"/api/v1/creditcontrol/customers/{uuid.uuid4()}/account-history"
    )
    assert unknown_customer.status_code == 404, unknown_customer.text

    unknown_type = admin_client.get(url, params={"types": "bogus"})
    assert unknown_type.status_code == 422, unknown_type.text
