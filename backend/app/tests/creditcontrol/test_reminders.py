"""Reminder policies, suggestion generation and release (feature 25, chunk 4).

Generation is driven through the real worker (run-now POST -> queued
``creditcontrol.suggest`` job -> ``process_once`` drained to idle, since
the fixture truncate does not clear the ``job`` table). Invoices are
issued at pinned document dates on NET30 terms, so an invoice that is
``age`` days overdue has ``document_date = today - 30 - age``.
"""

from __future__ import annotations

import base64
import re
import threading
import uuid
import zlib
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.errors import AppError
from app.domains.finance.creditcontrol.models import (
    PromiseToPay,
    Reminder,
    ReminderInvoice,
    ReminderPolicy,
    ReminderPolicyStep,
)
from app.domains.finance.creditcontrol.reminders import ReminderService
from app.domains.finance.payments.services import PaymentService, ReceiptAllocationInput
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.models import AuditEvent, Job
from app.domains.sales.invoices.models import SalesInvoice
from app.domains.sales.invoices.services import SalesInvoiceLineInput, SalesInvoiceService
from app.tests.creditcontrol.conftest import (
    issue_dated_invoice,
    post_dated_receipt,
    shipped_order,
)
from app.tests.masterdata_helpers import create_customer, idempotency_headers
from app.tests.sales.test_sales_invoices import sales_world
from app.worker import process_once

RUN_NOW_URL = "/api/v1/creditcontrol/reminders/run-now"
REMINDERS_URL = "/api/v1/creditcontrol/reminders"


def _factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, expire_on_commit=False)


def _run_worker(app: FastAPI, engine: Engine) -> Any:
    """Drive the worker until idle (truncate does not clear ``job``)."""
    result = None
    for _ in range(50):
        result = process_once(
            session_factory=_factory(engine),
            publish=lambda _message: None,
            settings=app.state.settings,
        )
        if result.jobs_processed == 0:
            break
    return result


def _post(client: TestClient, url: str, payload: dict[str, Any] | None = None) -> Any:
    return client.post(
        url, json=payload if payload is not None else {}, headers=idempotency_headers()
    )


def _customer_id(w: dict[str, Any]) -> uuid.UUID:
    return uuid.UUID(w["customer"]["id"])


def _suggest(app: FastAPI, client: TestClient, engine: Engine) -> Job:
    """POST run-now (202), drain the worker, and return the succeeded job."""
    response = _post(client, RUN_NOW_URL)
    assert response.status_code == 202, response.text
    job_id = uuid.UUID(response.json()["job_id"])
    _run_worker(app, engine)
    with Session(engine, expire_on_commit=False) as session:
        job = session.get(Job, job_id)
        assert job is not None
        assert job.job_type == "creditcontrol.suggest"
        assert job.status == "SUCCEEDED", job.error
        return job


def _reminders(session: Session, customer_id: uuid.UUID | None = None) -> list[Reminder]:
    session.expire_all()
    stmt = select(Reminder).order_by(Reminder.created_at, Reminder.id)
    if customer_id is not None:
        stmt = stmt.where(Reminder.customer_id == customer_id)
    return list(session.execute(stmt).scalars().all())


def _coverage_rows(session: Session, reminder_id: uuid.UUID) -> list[ReminderInvoice]:
    session.expire_all()
    return list(
        session.execute(
            select(ReminderInvoice)
            .where(ReminderInvoice.reminder_id == reminder_id)
            .order_by(ReminderInvoice.sales_invoice_id)
        )
        .scalars()
        .all()
    )


def _active_rows(session: Session, invoice_id: uuid.UUID) -> list[ReminderInvoice]:
    session.expire_all()
    return list(
        session.execute(
            select(ReminderInvoice).where(
                ReminderInvoice.sales_invoice_id == invoice_id,
                ReminderInvoice.coverage_status == "ACTIVE",
            )
        )
        .scalars()
        .all()
    )


def _detail(client: TestClient, reminder_id: uuid.UUID) -> dict[str, Any]:
    response = client.get(f"{REMINDERS_URL}/{reminder_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _release(client: TestClient, reminder_id: uuid.UUID) -> Any:
    return _post(client, f"{REMINDERS_URL}/{reminder_id}/release")


def _pdf_text(data: bytes) -> str:
    """Decode PDF text streams (ReportLab: ASCII85 + Flate; raw as fallback)."""
    parts: list[str] = []
    for match in re.finditer(rb"stream(?:\r\n|\n|\r)(.*?)endstream", data, re.DOTALL):
        raw = match.group(1).rstrip(b"\r\n")
        chunk = raw
        try:
            chunk = zlib.decompress(raw)
        except zlib.error:
            try:
                chunk = zlib.decompress(base64.a85decode(raw, adobe=True))
            except Exception:
                chunk = raw
        parts.append(chunk.decode("latin-1", errors="ignore"))
    if not parts:
        parts.append(data.decode("latin-1", errors="ignore"))
    return "\n".join(parts)


def _overdue_invoice(
    client: TestClient,
    session: Session,
    w: dict[str, Any],
    days_overdue: int,
    *,
    quantity: str = "5",
) -> SalesInvoice:
    """Invoice on the world customer, due ``days_overdue`` days ago (NET30)."""
    today = date.today()
    return issue_dated_invoice(
        client, session, w, today - timedelta(days=30 + days_overdue), quantity=quantity
    )


def _make_customer(
    client: TestClient,
    w: dict[str, Any],
    *,
    code: str,
    credit_hold: bool = False,
) -> uuid.UUID:
    overrides: dict[str, Any] = {
        "vat_code_id": w["vat"]["id"],
        "payment_term_id": w["term"]["id"],
        "credit_limit": "100000.0000",
    }
    if credit_hold:
        overrides["credit_hold"] = True
    customer = create_customer(client, code=code, **overrides)
    return uuid.UUID(customer["id"])


def _issue_invoice_for_customer(
    client: TestClient,
    session: Session,
    w: dict[str, Any],
    customer_id: uuid.UUID,
    document_date: date,
    *,
    quantity: str = "5",
) -> SalesInvoice:
    order, shipment = shipped_order(client, w, quantity=quantity, customer_id=str(customer_id))
    invoice = SalesInvoiceService(session).issue(
        "admin",
        sales_order_id=uuid.UUID(order["id"]),
        lines=[
            SalesInvoiceLineInput(
                sales_order_line_id=uuid.UUID(order["lines"][0]["id"]),
                quantity=Decimal(quantity),
                shipment_line_id=uuid.UUID(shipment["lines"][0]["id"]),
            )
        ],
        document_date=document_date,
        today=document_date,
    )
    session.commit()
    return invoice


def _overdue_invoice_for(
    client: TestClient,
    session: Session,
    w: dict[str, Any],
    customer_id: uuid.UUID,
    days_overdue: int,
) -> SalesInvoice:
    today = date.today()
    return _issue_invoice_for_customer(
        client, session, w, customer_id, today - timedelta(days=30 + days_overdue)
    )


# ---------------------------------------------------------------------------
# R2R-72: policy steps, activation and CRUD
# ---------------------------------------------------------------------------


def test_R2R_72_reminder_policy_steps_are_ordered(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    templates = admin_client.get("/api/v1/creditcontrol/message-templates")
    assert templates.status_code == 200, templates.text
    template_id = templates.json()["data"][0]["id"]

    created = _post(
        admin_client, "/api/v1/creditcontrol/reminder-policies", {"name": "Alt Dunning"}
    )
    assert created.status_code == 201, created.text
    alt = created.json()
    assert alt["is_active"] is False
    assert alt["steps"] == []
    alt_id = alt["id"]

    # Steps created out of order; the policy read returns them ordered.
    step_ids: dict[int, str] = {}
    for days in (14, 7, 1):
        response = client_post_step(admin_client, alt_id, days, template_id)
        assert response.status_code == 201, response.text
        step_ids[days] = response.json()["id"]

    duplicate = client_post_step(admin_client, alt_id, 7, template_id)
    assert duplicate.status_code == 422, duplicate.text

    # Deactivate the day-1 step: it must never fire.
    deactivated = admin_client.patch(
        f"/api/v1/creditcontrol/reminder-policies/steps/{step_ids[1]}",
        json={"is_active": False},
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False

    policy = admin_client.get(f"/api/v1/creditcontrol/reminder-policies/{alt_id}")
    assert policy.status_code == 200, policy.text
    assert [step["days_overdue"] for step in policy.json()["steps"]] == [1, 7, 14]

    # Activation deactivates the seeded policy in the same transaction:
    # exactly one active policy remains.
    activated = _post(admin_client, f"/api/v1/creditcontrol/reminder-policies/{alt_id}/activate")
    assert activated.status_code == 200, activated.text
    assert activated.json()["is_active"] is True
    listed = admin_client.get("/api/v1/creditcontrol/reminder-policies")
    assert listed.status_code == 200, listed.text
    actives = [row for row in listed.json()["data"] if row["is_active"]]
    assert [row["id"] for row in actives] == [alt_id]
    creditcontrol_session.expire_all()
    active_count = (
        creditcontrol_session.execute(
            select(ReminderPolicy).where(ReminderPolicy.is_active.is_(True))
        )
        .scalars()
        .all()
    )
    assert len(active_count) == 1

    # Inactive day-1 step is skipped: a 3-days-overdue invoice earns nothing;
    # an 8-days-overdue invoice fires the day-7 step covering both.
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    young = _overdue_invoice(admin_client, creditcontrol_session, w, 3)
    _suggest(app, admin_client, platform_engine)
    assert _reminders(creditcontrol_session, customer_id) == []
    old = _overdue_invoice(admin_client, creditcontrol_session, w, 8)
    _suggest(app, admin_client, platform_engine)
    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 1
    assert rows[0].step_days_overdue == 7
    coverage = _coverage_rows(creditcontrol_session, rows[0].id)
    assert {row.sales_invoice_id for row in coverage} == {young.id, old.id}
    assert all(row.coverage_status == "ACTIVE" for row in coverage)

    # An unreferenced step deletes; a referenced step only deactivates.
    deleted = admin_client.delete(
        f"/api/v1/creditcontrol/reminder-policies/steps/{step_ids[14]}",
        headers=idempotency_headers(),
    )
    assert deleted.status_code == 204, deleted.text
    policy = admin_client.get(f"/api/v1/creditcontrol/reminder-policies/{alt_id}")
    assert [step["days_overdue"] for step in policy.json()["steps"]] == [1, 7]

    deactivated_step = admin_client.delete(
        f"/api/v1/creditcontrol/reminder-policies/steps/{step_ids[7]}",
        headers=idempotency_headers(),
    )
    assert deactivated_step.status_code == 200, deactivated_step.text
    assert deactivated_step.json()["is_active"] is False
    policy = admin_client.get(f"/api/v1/creditcontrol/reminder-policies/{alt_id}")
    assert [step["days_overdue"] for step in policy.json()["steps"]] == [1, 7]


def client_post_step(
    client: TestClient, policy_id: str, days_overdue: int, template_id: str
) -> Any:
    return client.post(
        f"/api/v1/creditcontrol/reminder-policies/{policy_id}/steps",
        json={
            "days_overdue": days_overdue,
            "interval_days": 7,
            "template_id": template_id,
            "is_active": True,
        },
        headers=idempotency_headers(),
    )


def test_R2R_72_reminder_suggest_without_active_policy_is_noop(
    admin_client: TestClient,
    creditcontrol_session: Session,
) -> None:
    w = sales_world(admin_client, creditcontrol_session)
    _overdue_invoice(admin_client, creditcontrol_session, w, 10)
    creditcontrol_session.expire_all()
    policy = creditcontrol_session.execute(
        select(ReminderPolicy).where(ReminderPolicy.is_active.is_(True))
    ).scalar_one()
    policy.is_active = False
    creditcontrol_session.commit()

    result = ReminderService(creditcontrol_session).suggest(date.today(), actor="test")
    assert result.customers_considered == 0
    assert result.reminders_created == 0
    assert result.invoices_covered == 0
    assert _reminders(creditcontrol_session) == []


def test_R2R_72_template_token_validation_rejects_unknown_fields(
    admin_client: TestClient,
) -> None:
    bad = _post(
        admin_client,
        "/api/v1/creditcontrol/message-templates",
        {
            "code": "BAD_TOKENS",
            "subject": "Hello {{customer_name}}",
            "body": "Balance {{bogus_field}} and {{also_bad}}.",
        },
    )
    assert bad.status_code == 422, bad.text
    details = bad.json()["error"]["details"]
    assert details["unknown_fields"] == ["also_bad", "bogus_field"]

    created = _post(
        admin_client,
        "/api/v1/creditcontrol/message-templates",
        {
            "code": "CUSTOM_REMINDER",
            "subject": "Payment due {{customer_name}}",
            "body": "Dear {{customer_name}}, {{overdue_amount}} overdue.",
        },
    )
    assert created.status_code == 201, created.text
    template_id = created.json()["id"]
    assert created.json()["version"] == 1

    bad_patch = admin_client.patch(
        f"/api/v1/creditcontrol/message-templates/{template_id}",
        json={"body": "Now {{nope}}."},
        headers=idempotency_headers(),
    )
    assert bad_patch.status_code == 422, bad_patch.text
    assert bad_patch.json()["error"]["details"]["unknown_fields"] == ["nope"]

    code_change = admin_client.patch(
        f"/api/v1/creditcontrol/message-templates/{template_id}",
        json={"code": "RENAMED"},
        headers=idempotency_headers(),
    )
    assert code_change.status_code == 422, code_change.text

    patched = admin_client.patch(
        f"/api/v1/creditcontrol/message-templates/{template_id}",
        json={"subject": "Updated {{customer_name}}", "is_active": False},
        headers=idempotency_headers(),
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["version"] == 2
    assert patched.json()["is_active"] is False
    assert patched.json()["code"] == "CUSTOM_REMINDER"


# ---------------------------------------------------------------------------
# R2R-72: run creates suggestions only; release sends
# ---------------------------------------------------------------------------


def test_R2R_72_reminder_run_creates_suggestions_only(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    _overdue_invoice(admin_client, creditcontrol_session, w, 10)

    queued = _post(admin_client, RUN_NOW_URL)
    assert queued.status_code == 202, queued.text
    job_id = queued.json()["job_id"]

    # A second run-now while the job is queued conflicts.
    conflict = _post(admin_client, RUN_NOW_URL)
    assert conflict.status_code == 409, conflict.text

    _run_worker(app, platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        job = session.get(Job, uuid.UUID(job_id))
        assert job is not None
        assert job.job_type == "creditcontrol.suggest"
        assert job.status == "SUCCEEDED"
        assert job.result is not None
        assert job.result["reminders_created"] == 1
        assert job.result["invoices_covered"] == 1
        assert job.result["customers_considered"] >= 1

    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 1
    assert rows[0].status == "SUGGESTED"
    assert rows[0].sha256 is None
    assert rows[0].byte_size is None
    assert rows[0].issued_at is None
    assert rows[0].issued_by is None

    # Nothing issued yet: the PDF download conflicts.
    pdf = admin_client.get(f"{REMINDERS_URL}/{rows[0].id}/pdf")
    assert pdf.status_code == 409, pdf.text


def test_R2R_72_release_sends_and_records_outcome(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    oldest = _overdue_invoice(admin_client, creditcontrol_session, w, 20)
    younger = _overdue_invoice(admin_client, creditcontrol_session, w, 3, quantity="1")
    # Not-yet-due invoice: counts towards the closing balance only.
    issue_dated_invoice(
        admin_client, creditcontrol_session, w, today - timedelta(days=20), quantity="1"
    )

    _suggest(app, admin_client, platform_engine)
    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 1
    reminder = rows[0]

    released = _release(admin_client, reminder.id)
    assert released.status_code == 200, released.text
    body = released.json()
    assert body["status"] == "ISSUED"
    assert body["issued_by"] == "admin"
    assert body["issued_at"] is not None
    assert body["sha256"] is not None
    assert len(body["sha256"]) == 64
    assert body["byte_size"] is not None and body["byte_size"] > 0
    assert Decimal(str(body["overdue_amount"])) == Decimal("72.00")
    assert body["oldest_due_date"] == oldest.due_date.isoformat()
    active = [row for row in body["invoices"] if row["coverage_status"] == "ACTIVE"]
    assert {row["sales_invoice_id"] for row in active} == {str(oldest.id), str(younger.id)}

    second = _release(admin_client, reminder.id)
    assert second.status_code == 409, second.text

    download = admin_client.get(f"{REMINDERS_URL}/{reminder.id}/pdf")
    assert download.status_code == 200, download.text
    assert download.headers["content-type"].startswith("application/pdf")
    assert f"reminder-{reminder.id}.pdf" in download.headers["content-disposition"]
    text = _pdf_text(download.content)
    assert "REMINDER" in text
    assert "DAYS OVERDUE" in text
    assert "Payment reminder" in text
    assert w["customer"]["name"] in text
    assert oldest.document_number in text
    assert oldest.due_date.isoformat() in text
    # Template substitution: overdue 72.00 (60 + 12), closing 84.00 (+12 current).
    assert "72.00" in text
    assert "84.00" in text
    assert f"as at {today.isoformat()}" in text

    creditcontrol_session.expire_all()
    released_audit = creditcontrol_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "creditcontrol.reminder_released",
            AuditEvent.entity_id == str(reminder.id),
        )
    ).scalar_one()
    assert released_audit.actor == "admin"
    downloaded_audit = creditcontrol_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "creditcontrol.reminder_downloaded",
            AuditEvent.entity_id == str(reminder.id),
        )
    ).scalar_one()
    assert downloaded_audit.actor == "admin"


# ---------------------------------------------------------------------------
# R2R-73: eligibility
# ---------------------------------------------------------------------------


def test_R2R_73_reminder_skips_paid_invoices(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    paid = _overdue_invoice(admin_client, creditcontrol_session, w, 10)
    unpaid = _overdue_invoice(admin_client, creditcontrol_session, w, 5, quantity="1")
    post_dated_receipt(
        creditcontrol_session,
        customer_id,
        str(paid.grand_total),
        today - timedelta(days=2),
        allocations=[ReceiptAllocationInput(sales_invoice_id=paid.id, amount=paid.grand_total)],
    )

    _suggest(app, admin_client, platform_engine)
    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 1
    coverage = {
        row.sales_invoice_id: row for row in _coverage_rows(creditcontrol_session, rows[0].id)
    }
    assert coverage[paid.id].coverage_status == "EXCLUDED"
    assert coverage[paid.id].exclusion_reason == "PAID"
    assert coverage[unpaid.id].coverage_status == "ACTIVE"
    assert _active_rows(creditcontrol_session, paid.id) == []


def test_R2R_73_reminder_skips_disputed_invoices(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    disputed = _overdue_invoice(admin_client, creditcontrol_session, w, 10)
    clean = _overdue_invoice(admin_client, creditcontrol_session, w, 5, quantity="1")

    opened = _post(
        admin_client,
        f"/api/v1/creditcontrol/sales-invoices/{disputed.id}/disputes",
        {"reason": "Customer queries the quantity billed."},
    )
    assert opened.status_code == 201, opened.text

    _suggest(app, admin_client, platform_engine)
    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 1
    coverage = {
        row.sales_invoice_id: row for row in _coverage_rows(creditcontrol_session, rows[0].id)
    }
    assert coverage[disputed.id].coverage_status == "EXCLUDED"
    assert coverage[disputed.id].exclusion_reason == "DISPUTED"
    assert coverage[clean.id].coverage_status == "ACTIVE"
    assert _active_rows(creditcontrol_session, disputed.id) == []


def test_R2R_73_reminder_skips_customer_on_credit_hold(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    w = sales_world(admin_client, creditcontrol_session)
    held_id = _make_customer(admin_client, w, code="CUS-HELD")
    _overdue_invoice_for(admin_client, creditcontrol_session, w, held_id, 10)
    # A hold blocks new orders (chunk 3), so it is placed after invoicing.
    held = _post(
        admin_client,
        f"/api/v1/customers/{held_id}/hold",
        {"reason": "Overdue beyond terms."},
    )
    assert held.status_code == 200, held.text

    job = _suggest(app, admin_client, platform_engine)
    assert job.result is not None
    assert job.result["reminders_created"] == 0
    assert _reminders(creditcontrol_session, held_id) == []


def test_R2R_73_same_invoice_not_reminded_twice_at_same_step(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    invoice = _overdue_invoice(admin_client, creditcontrol_session, w, 20)

    first_job = _suggest(app, admin_client, platform_engine)
    assert first_job.result is not None and first_job.result["reminders_created"] == 1
    second_job = _suggest(app, admin_client, platform_engine)
    assert second_job.result is not None and second_job.result["reminders_created"] == 0

    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 1
    assert len(_active_rows(creditcontrol_session, invoice.id)) == 1

    # After release, a same-day run still creates nothing (interval gate).
    assert _release(admin_client, rows[0].id).status_code == 200
    third_job = _suggest(app, admin_client, platform_engine)
    assert third_job.result is not None and third_job.result["reminders_created"] == 0
    assert len(_reminders(creditcontrol_session, customer_id)) == 1
    assert len(_active_rows(creditcontrol_session, invoice.id)) == 1


def test_R2R_73_one_reminder_per_customer_covers_all_eligible_invoices(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    first = _overdue_invoice(admin_client, creditcontrol_session, w, 10)
    second = _overdue_invoice(admin_client, creditcontrol_session, w, 3, quantity="1")

    job = _suggest(app, admin_client, platform_engine)
    assert job.result is not None
    assert job.result["reminders_created"] == 1
    assert job.result["invoices_covered"] == 2

    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 1
    coverage = _coverage_rows(creditcontrol_session, rows[0].id)
    assert {row.sales_invoice_id for row in coverage} == {first.id, second.id}
    assert all(row.coverage_status == "ACTIVE" for row in coverage)


def test_R2R_73_reminder_interval_gate_blocks_until_interval_elapses(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    invoice = _overdue_invoice(admin_client, creditcontrol_session, w, 8)

    _suggest(app, admin_client, platform_engine)
    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 1 and rows[0].step_days_overdue == 7
    assert _release(admin_client, rows[0].id).status_code == 200

    # Issued today with interval 7: regeneration creates nothing.
    job = _suggest(app, admin_client, platform_engine)
    assert job.result is not None and job.result["reminders_created"] == 0
    assert len(_reminders(creditcontrol_session, customer_id)) == 1

    # Simulate 8 days passing: backdate the issue and age the invoice into
    # the next step (due_date moves with the simulated clock).
    creditcontrol_session.expire_all()
    issued = creditcontrol_session.get(Reminder, rows[0].id)
    assert issued is not None
    issued.issued_at = datetime.now(UTC) - timedelta(days=8)
    stored_invoice = creditcontrol_session.get(SalesInvoice, invoice.id)
    assert stored_invoice is not None
    stored_invoice.due_date = stored_invoice.due_date - timedelta(days=7)
    creditcontrol_session.commit()

    _suggest(app, admin_client, platform_engine)
    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 2
    next_step = rows[1]
    assert next_step.status == "SUGGESTED"
    assert next_step.step_days_overdue == 14
    coverage = _coverage_rows(creditcontrol_session, next_step.id)
    assert len(coverage) == 1
    assert coverage[0].coverage_status == "ACTIVE"
    assert coverage[0].step_id == next_step.step_id

    # Same-step repeat after the interval: the elapsed ISSUED coverage is
    # superseded (FREED) and a fresh ACTIVE row takes its place.
    assert _release(admin_client, next_step.id).status_code == 200
    creditcontrol_session.expire_all()
    repeat_source = creditcontrol_session.get(Reminder, next_step.id)
    assert repeat_source is not None
    repeat_source.issued_at = datetime.now(UTC) - timedelta(days=8)
    creditcontrol_session.commit()

    _suggest(app, admin_client, platform_engine)
    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 3
    assert rows[2].step_days_overdue == 14
    assert rows[2].status == "SUGGESTED"
    superseded = _coverage_rows(creditcontrol_session, next_step.id)
    assert superseded[0].coverage_status == "FREED"
    assert superseded[0].exclusion_reason == "SUPERSEDED"
    active_at_step = [
        row
        for row in _active_rows(creditcontrol_session, invoice.id)
        if row.step_id == rows[2].step_id
    ]
    assert len(active_at_step) == 1
    assert active_at_step[0].reminder_id == rows[2].id


def test_R2R_73_highest_step_fires_for_oldest_invoice(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    _overdue_invoice(admin_client, creditcontrol_session, w, 20)

    _suggest(app, admin_client, platform_engine)
    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 1
    creditcontrol_session.expire_all()
    step14 = creditcontrol_session.execute(
        select(ReminderPolicyStep)
        .join(ReminderPolicy, ReminderPolicyStep.policy_id == ReminderPolicy.id)
        .where(ReminderPolicy.is_active.is_(True), ReminderPolicyStep.days_overdue == 14)
    ).scalar_one()
    assert rows[0].step_days_overdue == 14
    assert rows[0].step_id == step14.id
    assert rows[0].interval_days == 7


# ---------------------------------------------------------------------------
# R2R-74: promise suppression / auto-break, release revalidation, concurrency
# ---------------------------------------------------------------------------


def test_R2R_74_promise_suppresses_reminders_until_broken(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    promised_customer = _customer_id(w)
    _overdue_invoice(admin_client, creditcontrol_session, w, 10)

    future = _post(
        admin_client,
        f"/api/v1/creditcontrol/customers/{promised_customer}/promises",
        {"promised_date": (today + timedelta(days=7)).isoformat(), "amount": "60.00"},
    )
    assert future.status_code == 201, future.text

    broken_customer_id = _make_customer(admin_client, w, code="CUS-BROKEN-PROM")
    _overdue_invoice_for(admin_client, creditcontrol_session, w, broken_customer_id, 10)
    past = _post(
        admin_client,
        f"/api/v1/creditcontrol/customers/{broken_customer_id}/promises",
        {"promised_date": (today - timedelta(days=1)).isoformat(), "amount": "60.00"},
    )
    assert past.status_code == 201, past.text

    job = _suggest(app, admin_client, platform_engine)
    assert job.result is not None
    assert job.result["reminders_created"] == 1

    # Future promise: suppressed, still ACTIVE after evaluation.
    assert _reminders(creditcontrol_session, promised_customer) == []
    creditcontrol_session.expire_all()
    future_row = creditcontrol_session.get(PromiseToPay, uuid.UUID(future.json()["id"]))
    assert future_row is not None
    assert future_row.status == "ACTIVE"

    # Past-due unpaid promise: broken by generation, reminder suggested.
    creditcontrol_session.expire_all()
    past_row = creditcontrol_session.get(PromiseToPay, uuid.UUID(past.json()["id"]))
    assert past_row is not None
    assert past_row.status == "BROKEN"
    assert past_row.broken_at is not None
    broken_rows = _reminders(creditcontrol_session, broken_customer_id)
    assert len(broken_rows) == 1
    assert broken_rows[0].status == "SUGGESTED"


def test_R2R_73_release_revalidation_and_cancel_frees_coverage(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    invoice = _overdue_invoice(admin_client, creditcontrol_session, w, 10)

    _suggest(app, admin_client, platform_engine)
    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 1
    reminder_id = rows[0].id

    # Pay in full after the suggestion: release now revalidates to 422 and
    # the suggestion is untouched (still SUGGESTED, coverage still ACTIVE).
    receipt = post_dated_receipt(
        creditcontrol_session,
        customer_id,
        str(invoice.grand_total),
        today,
        allocations=[
            ReceiptAllocationInput(sales_invoice_id=invoice.id, amount=invoice.grand_total)
        ],
    )
    refused = _release(admin_client, reminder_id)
    assert refused.status_code == 422, refused.text
    detail = _detail(admin_client, reminder_id)
    assert detail["status"] == "SUGGESTED"
    assert detail["invoices"][0]["coverage_status"] == "ACTIVE"

    cancelled = _post(
        admin_client,
        f"{REMINDERS_URL}/{reminder_id}/cancel",
        {"reason": "Invoice paid; letter no longer needed."},
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "CANCELLED"
    assert cancelled.json()["cancel_reason"] == "Invoice paid; letter no longer needed."
    assert cancelled.json()["invoices"][0]["coverage_status"] == "FREED"

    cancelled_again = _post(
        admin_client,
        f"{REMINDERS_URL}/{reminder_id}/cancel",
        {"reason": "Again."},
    )
    assert cancelled_again.status_code == 409, cancelled_again.text

    # Reverse the receipt: the invoice is open again and the freed coverage
    # no longer blocks a fresh suggestion.
    PaymentService(creditcontrol_session).reverse("admin", receipt.id, today=today)
    creditcontrol_session.commit()

    _suggest(app, admin_client, platform_engine)
    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 2
    fresh = rows[1]
    assert fresh.status == "SUGGESTED"
    coverage = _coverage_rows(creditcontrol_session, fresh.id)
    assert len(coverage) == 1
    assert coverage[0].coverage_status == "ACTIVE"
    assert coverage[0].sales_invoice_id == invoice.id
    # The cancelled reminder's history is retained untouched.
    old_coverage = _coverage_rows(creditcontrol_session, reminder_id)
    assert old_coverage[0].coverage_status == "FREED"


def test_R2R_73_concurrent_double_release_issues_once(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    root = str(tmp_path / "attachments")
    app.state.settings.attachment_root = root
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    _overdue_invoice(admin_client, creditcontrol_session, w, 10)

    _suggest(app, admin_client, platform_engine)
    rows = _reminders(creditcontrol_session, customer_id)
    assert len(rows) == 1
    reminder_id = rows[0].id
    max_bytes = app.state.settings.attachment_max_bytes

    barrier = threading.Barrier(2)
    lock = threading.Lock()
    outcomes: list[str] = []

    def worker(tag: str) -> None:
        try:
            with Session(platform_engine, expire_on_commit=False) as session:
                barrier.wait(timeout=15)
                try:
                    ReminderService(session).release(
                        reminder_id,
                        actor="admin",
                        storage=AttachmentStorage(root),
                        max_bytes=max_bytes,
                    )
                    session.commit()
                except AppError as exc:
                    session.rollback()
                    with lock:
                        outcomes.append(f"app:{exc.status_code}")
                    return
                with lock:
                    outcomes.append("released")
        except BaseException as exc:  # pragma: no cover - surfaced below
            with lock:
                outcomes.append(f"unexpected:{type(exc).__name__}:{exc}")

    threads = [threading.Thread(target=worker, args=(str(i),)) for i in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)

    assert not [thread.is_alive() for thread in threads if thread.is_alive()]
    assert not [item for item in outcomes if item.startswith("unexpected:")], outcomes
    assert sorted(outcomes) == ["app:409", "released"], outcomes

    creditcontrol_session.expire_all()
    stored = creditcontrol_session.get(Reminder, reminder_id)
    assert stored is not None
    assert stored.status == "ISSUED"
    assert stored.sha256 is not None
    assert stored.issued_by == "admin"
    assert len(_reminders(creditcontrol_session, customer_id)) == 1
