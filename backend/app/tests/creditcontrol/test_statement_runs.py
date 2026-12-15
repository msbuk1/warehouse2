"""Statement run / worker / PDF / download tests (feature 25, chunk 2).

Runs are created over HTTP (202 + idempotency), then driven through the
real worker via ``process_once`` (reporting-export precedent) with a tmp
attachment root, and the stored statements are read back over HTTP.
Documents are posted through the public sales/payment services at pinned
dates (chunk-1 helpers).
"""

from __future__ import annotations

import base64
import re
import uuid
import zlib
from collections.abc import Callable
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session, sessionmaker

from app import worker as worker_module
from app.domains.finance.creditcontrol.models import Statement
from app.domains.finance.creditcontrol.statements import StatementBuild, build
from app.domains.finance.payments.services import PaymentService, ReceiptAllocationInput
from app.domains.platform.attachments.service import ATTACHMENT_CLEANUP_JOB_TYPE
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.jobs import JobService
from app.domains.platform.models import AuditEvent, Job
from app.domains.sales.invoices.models import SalesInvoice
from app.domains.sales.invoices.services import (
    SalesInvoiceLineInput,
    SalesInvoiceService,
)
from app.tests.creditcontrol.conftest import (
    issue_dated_credit_note,
    issue_dated_invoice,
    post_dated_receipt,
    shipped_order,
)
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import create_customer, create_customer_group
from app.tests.sales.test_sales_invoices import sales_world
from app.worker import process_once

RUNS_URL = "/api/v1/creditcontrol/statement-runs"
PASSWORD = "statement-run-password-123"


def _customer_id(w: dict[str, Any]) -> uuid.UUID:
    return uuid.UUID(w["customer"]["id"])


def _factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, expire_on_commit=False)


def _run_worker(app: FastAPI, engine: Engine) -> Any:
    """Drive the worker until idle.

    Looping (not one pass) matters: the shared fixture truncate does not
    clear the ``job`` table, so queued jobs from earlier tests in the same
    session (e.g. selection runs that are never driven) are claimed first;
    looping drains them before the job under test.
    """
    result = None
    for _ in range(20):
        result = process_once(
            session_factory=_factory(engine),
            publish=lambda _message: None,
            settings=app.state.settings,
        )
        if result.jobs_processed == 0:
            break
    return result


def _create_run(
    client: TestClient,
    *,
    period_from: date,
    period_to: date,
    selection: dict[str, Any],
    key: str | None = None,
) -> Any:
    return client.post(
        RUNS_URL,
        json={
            "period_from": period_from.isoformat(),
            "period_to": period_to.isoformat(),
            "selection": selection,
        },
        headers={"Idempotency-Key": key or str(uuid.uuid4())},
    )


def _create_run_ok(
    client: TestClient,
    *,
    period_from: date,
    period_to: date,
    selection: dict[str, Any],
) -> dict[str, Any]:
    response = _create_run(
        client, period_from=period_from, period_to=period_to, selection=selection
    )
    assert response.status_code == 202, response.text
    body: dict[str, Any] = response.json()
    return body


def _statements(session: Session, run_id: uuid.UUID) -> list[Statement]:
    session.expire_all()
    return list(
        session.execute(
            select(Statement)
            .where(Statement.statement_run_id == run_id)
            .order_by(Statement.created_at, Statement.id)
        )
        .scalars()
        .all()
    )


def _statement(session: Session, statement_id: uuid.UUID) -> Statement:
    session.expire_all()
    row = session.get(Statement, statement_id)
    assert row is not None
    return row


def _detail(client: TestClient, statement_id: uuid.UUID) -> dict[str, Any]:
    response = client.get(f"/api/v1/creditcontrol/statements/{statement_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _pdf(client: TestClient, statement_id: uuid.UUID) -> Any:
    return client.get(f"/api/v1/creditcontrol/statements/{statement_id}/pdf")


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


def _make_customer(
    client: TestClient,
    w: dict[str, Any],
    *,
    code: str,
    group_id: uuid.UUID | None = None,
) -> uuid.UUID:
    overrides: dict[str, Any] = {
        "vat_code_id": w["vat"]["id"],
        "payment_term_id": w["term"]["id"],
        "credit_limit": "100000.0000",
    }
    if group_id is not None:
        overrides["customer_group_id"] = str(group_id)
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


# ---------------------------------------------------------------------------
# R2R-71: posted documents only
# ---------------------------------------------------------------------------


def test_R2R_71_statement_uses_posted_documents_only(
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

    keep = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=30))
    voided = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=25))
    void_number = voided.document_number
    SalesInvoiceService(creditcontrol_session).void(
        "admin", voided.id, reason="Issued in error.", today=today - timedelta(days=24)
    )
    creditcontrol_session.commit()
    receipt = post_dated_receipt(
        creditcontrol_session,
        customer_id,
        "60.00",
        today - timedelta(days=15),
        allocations=[ReceiptAllocationInput(sales_invoice_id=keep.id, amount=Decimal("60.00"))],
    )
    receipt_number = receipt.document_number
    PaymentService(creditcontrol_session).reverse(
        "admin", receipt.id, today=today - timedelta(days=10)
    )
    creditcontrol_session.commit()

    created = _create_run_ok(
        admin_client,
        period_from=today - timedelta(days=40),
        period_to=today,
        selection={"kind": "LIST", "customer_ids": [str(customer_id)]},
    )
    _run_worker(app, platform_engine)

    rows = _statements(creditcontrol_session, uuid.UUID(created["run_id"]))
    assert len(rows) == 1
    assert rows[0].status == "RENDERED"

    detail = _detail(admin_client, rows[0].id)
    references = [line["reference"] for line in detail["lines"]]
    assert references == [keep.document_number]
    assert void_number not in references
    assert receipt_number not in references
    assert Decimal(str(detail["closing_balance"])) == Decimal("60.00")


# ---------------------------------------------------------------------------
# R2R-71: opening + movements = closing, tied to a fresh build
# ---------------------------------------------------------------------------


def test_R2R_71_statement_opening_plus_movements_equals_closing(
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

    inv_open = issue_dated_invoice(
        admin_client, creditcontrol_session, w, today - timedelta(days=60)
    )
    inv_in = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=20))
    post_dated_receipt(
        creditcontrol_session,
        customer_id,
        "60.00",
        today - timedelta(days=10),
        allocations=[ReceiptAllocationInput(sales_invoice_id=inv_open.id, amount=Decimal("60.00"))],
    )
    issue_dated_credit_note(creditcontrol_session, inv_in, "1", today - timedelta(days=5))

    period_from = today - timedelta(days=30)
    created = _create_run_ok(
        admin_client,
        period_from=period_from,
        period_to=today,
        selection={"kind": "LIST", "customer_ids": [str(customer_id)]},
    )
    _run_worker(app, platform_engine)

    rows = _statements(creditcontrol_session, uuid.UUID(created["run_id"]))
    assert len(rows) == 1
    detail = _detail(admin_client, rows[0].id)

    opening = Decimal(str(detail["opening_balance"]))
    closing = Decimal(str(detail["closing_balance"]))
    assert opening == Decimal("60.00")
    assert closing == Decimal("48.00")
    movements = sum(
        Decimal(str(line["debit"])) - Decimal(str(line["credit"])) for line in detail["lines"]
    )
    assert opening + movements == closing
    assert [line["type"] for line in detail["lines"]] == [
        "INVOICE",
        "RECEIPT",
        "CREDIT_NOTE",
    ]

    fresh = build(creditcontrol_session, customer_id, period_from, today)
    assert fresh.closing_balance == closing
    assert fresh.opening_balance == opening
    for key, amount in fresh.ageing.buckets_dict().items():
        assert Decimal(str(detail["ageing"][key])) == amount


# ---------------------------------------------------------------------------
# R2R-71: ageing buckets + CREDIT HELD footer in the PDF
# ---------------------------------------------------------------------------


def test_R2R_71_statement_ageing_buckets_are_correct(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    end = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)

    # Due dates are document_date + NET30 (chunk-1 scenario): one bucket each.
    for days_overdue_at_end in (0, 30, 31, 90, 120, 121):
        due = end - timedelta(days=days_overdue_at_end)
        issue_dated_invoice(
            admin_client,
            creditcontrol_session,
            w,
            due - timedelta(days=30),
            quantity="1",
        )
    post_dated_receipt(
        creditcontrol_session, customer_id, "30.00", end - timedelta(days=5), is_prepayment=True
    )

    created = _create_run_ok(
        admin_client,
        period_from=end - timedelta(days=200),
        period_to=end,
        selection={"kind": "LIST", "customer_ids": [str(customer_id)]},
    )
    _run_worker(app, platform_engine)

    rows = _statements(creditcontrol_session, uuid.UUID(created["run_id"]))
    assert len(rows) == 1
    detail = _detail(admin_client, rows[0].id)
    ageing = detail["ageing"]
    assert Decimal(str(ageing["current"])) == Decimal("12.00")
    assert Decimal(str(ageing["days_1_30"])) == Decimal("12.00")
    assert Decimal(str(ageing["days_31_60"])) == Decimal("12.00")
    assert Decimal(str(ageing["days_61_90"])) == Decimal("12.00")
    assert Decimal(str(ageing["days_91_120"])) == Decimal("12.00")
    assert Decimal(str(ageing["over_120"])) == Decimal("12.00")
    assert Decimal(str(ageing["total"])) == Decimal("72.00")
    assert ageing["as_at"] == end.isoformat()
    assert Decimal(str(detail["credit_held_footer"])) == Decimal("30.00")

    download = _pdf(admin_client, rows[0].id)
    assert download.status_code == 200, download.text
    assert download.headers["content-type"].startswith("application/pdf")
    # Statement has no document_number: filename is statement-{id}.pdf.
    assert f"statement-{rows[0].id}.pdf" in download.headers["content-disposition"]
    text = _pdf_text(download.content)
    assert "STATEMENT" in text
    assert re.search(r"CREDIT HELD.{0,12}30\.00", text, re.DOTALL) is not None


# ---------------------------------------------------------------------------
# R2R-71: reissue creates a new version; v1 still downloads
# ---------------------------------------------------------------------------


def test_R2R_71_statement_reissue_creates_new_version(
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
    issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=10))

    period_from = today - timedelta(days=30)
    first = _create_run_ok(
        admin_client,
        period_from=period_from,
        period_to=today,
        selection={"kind": "LIST", "customer_ids": [str(customer_id)]},
    )
    _run_worker(app, platform_engine)
    first_rows = _statements(creditcontrol_session, uuid.UUID(first["run_id"]))
    assert len(first_rows) == 1
    assert first_rows[0].version == 1
    assert _pdf(admin_client, first_rows[0].id).status_code == 200

    second = _create_run_ok(
        admin_client,
        period_from=period_from,
        period_to=today,
        selection={"kind": "LIST", "customer_ids": [str(customer_id)]},
    )
    _run_worker(app, platform_engine)
    second_rows = _statements(creditcontrol_session, uuid.UUID(second["run_id"]))
    assert len(second_rows) == 1
    assert second_rows[0].version == 2
    assert second_rows[0].version > first_rows[0].version

    # v1 retained and still downloadable.
    v1_download = _pdf(admin_client, first_rows[0].id)
    assert v1_download.status_code == 200, v1_download.text
    assert "Version: 1" in _pdf_text(v1_download.content)

    listing = admin_client.get(
        "/api/v1/creditcontrol/statements", params={"customer_id": str(customer_id)}
    )
    assert listing.status_code == 200, listing.text
    listed_ids = {row["id"] for row in listing.json()["data"]}
    assert {str(first_rows[0].id), str(second_rows[0].id)} <= listed_ids


# ---------------------------------------------------------------------------
# Selection semantics: ALL / GROUP / LIST + unknown ids
# ---------------------------------------------------------------------------


def test_statement_run_selection_all_excludes_dormant_customer(
    admin_client: TestClient, creditcontrol_session: Session
) -> None:
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    dormant_id = _make_customer(admin_client, w, code="CUS-DORM")
    # Invoice before the period, unpaid: closing at period_to != 0 with no
    # in-period movement still selects the customer; the dormant one has
    # neither and is excluded.
    issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=60))

    created = _create_run_ok(
        admin_client,
        period_from=today - timedelta(days=30),
        period_to=today - timedelta(days=1),
        selection={"kind": "ALL"},
    )
    assert created["statement_count"] == 1
    rows = _statements(creditcontrol_session, uuid.UUID(created["run_id"]))
    assert [row.customer_id for row in rows] == [customer_id]
    assert dormant_id not in [row.customer_id for row in rows]
    assert all(row.status == "PENDING" for row in rows)


def test_statement_run_selection_group_list_and_unknown_ids(
    admin_client: TestClient, creditcontrol_session: Session
) -> None:
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    world_customer_id = _customer_id(w)
    dormant_id = _make_customer(admin_client, w, code="CUS-DORM2")

    group = create_customer_group(admin_client, code="GRP-STAT")
    group_id = uuid.UUID(group["id"])
    grouped_id = _make_customer(admin_client, w, code="CUS-GRP", group_id=group_id)
    _issue_invoice_for_customer(
        admin_client, creditcontrol_session, w, grouped_id, today - timedelta(days=15)
    )
    issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=15))

    group_created = _create_run_ok(
        admin_client,
        period_from=today - timedelta(days=30),
        period_to=today,
        selection={"kind": "GROUP", "customer_group_id": str(group_id)},
    )
    group_rows = _statements(creditcontrol_session, uuid.UUID(group_created["run_id"]))
    assert [row.customer_id for row in group_rows] == [grouped_id]

    # LIST forces a dormant customer with no activity at all.
    list_created = _create_run_ok(
        admin_client,
        period_from=today - timedelta(days=30),
        period_to=today,
        selection={"kind": "LIST", "customer_ids": [str(dormant_id)]},
    )
    assert list_created["statement_count"] == 1
    list_rows = _statements(creditcontrol_session, uuid.UUID(list_created["run_id"]))
    assert [row.customer_id for row in list_rows] == [dormant_id]

    unknown_customer = _create_run(
        admin_client,
        period_from=today - timedelta(days=30),
        period_to=today,
        selection={"kind": "LIST", "customer_ids": [str(uuid.uuid4())]},
    )
    assert unknown_customer.status_code == 422, unknown_customer.text

    unknown_group = _create_run(
        admin_client,
        period_from=today - timedelta(days=30),
        period_to=today,
        selection={"kind": "GROUP", "customer_group_id": str(uuid.uuid4())},
    )
    assert unknown_group.status_code == 422, unknown_group.text

    # The ungrouped world customer was never in the GROUP run.
    assert world_customer_id not in [row.customer_id for row in group_rows]


# ---------------------------------------------------------------------------
# Worker partial failure + retry-failed
# ---------------------------------------------------------------------------


def test_statement_worker_partial_failure_then_retry_failed(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    good_id = _customer_id(w)
    bad_id = _make_customer(admin_client, w, code="CUS-BAD")
    issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=10))
    _issue_invoice_for_customer(
        admin_client, creditcontrol_session, w, bad_id, today - timedelta(days=10)
    )

    created = _create_run_ok(
        admin_client,
        period_from=today - timedelta(days=30),
        period_to=today,
        selection={"kind": "LIST", "customer_ids": [str(good_id), str(bad_id)]},
    )
    run_id = uuid.UUID(created["run_id"])
    rows_before = _statements(creditcontrol_session, run_id)
    assert len(rows_before) == 2
    bad_statement_id = next(row.id for row in rows_before if row.customer_id == bad_id)

    original_render = cast(
        Callable[..., bytes],
        worker_module.render_statement_pdf,  # type: ignore[attr-defined]
    )

    def flaky_render(
        session: Session, storage: AttachmentStorage, statement: Statement, built: StatementBuild
    ) -> bytes:
        if statement.customer_id == bad_id:
            raise RuntimeError("render boom for test customer")
        return original_render(session, storage, statement, built)

    monkeypatch.setattr("app.worker.render_statement_pdf", flaky_render)
    _run_worker(app, platform_engine)
    monkeypatch.setattr("app.worker.render_statement_pdf", original_render)

    with Session(platform_engine) as session:
        job = session.get(Job, uuid.UUID(created["job_id"]))
        assert job is not None
        assert job.status == "SUCCEEDED"
        assert job.result is not None
        assert job.result["statement_run_id"] == created["run_id"]
        assert job.result["rendered"] == 1
        assert job.result["failed"] == 1

    rows = _statements(creditcontrol_session, run_id)
    by_customer = {row.customer_id: row for row in rows}
    assert by_customer[good_id].status == "RENDERED"
    bad_row = by_customer[bad_id]
    assert bad_row.status == "FAILED"
    assert bad_row.error_text is not None
    assert "render boom" in bad_row.error_text
    assert len(bad_row.error_text) <= 500

    detail = admin_client.get(f"/api/v1/creditcontrol/statement-runs/{run_id}")
    assert detail.status_code == 200, detail.text
    assert detail.json()["counts"] == {"total": 2, "rendered": 1, "failed": 1, "pending": 0}
    assert detail.json()["job_status"] == "SUCCEEDED"

    # Retry: a second retry while the retry job is QUEUED conflicts (409).
    retry = admin_client.post(
        f"/api/v1/creditcontrol/statement-runs/{run_id}/retry-failed",
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert retry.status_code == 202, retry.text
    retry_body = retry.json()
    assert retry_body["reset_count"] == 1
    conflict = admin_client.post(
        f"/api/v1/creditcontrol/statement-runs/{run_id}/retry-failed",
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert conflict.status_code == 409, conflict.text

    creditcontrol_session.expire_all()
    assert _statement(creditcontrol_session, bad_statement_id).status == "PENDING"

    _run_worker(app, platform_engine)
    retried = _statement(creditcontrol_session, bad_statement_id)
    assert retried.status == "RENDERED"
    assert retried.error_text is None
    assert _pdf(admin_client, retried.id).status_code == 200

    with Session(platform_engine) as session:
        job = session.get(Job, uuid.UUID(retry_body["job_id"]))
        assert job is not None
        assert job.status == "SUCCEEDED"
        assert job.result is not None
        assert job.result["failed"] == 0


# ---------------------------------------------------------------------------
# Attachment cleanup exemption
# ---------------------------------------------------------------------------


def test_rendered_statement_survives_attachment_cleanup(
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
    issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=10))

    created = _create_run_ok(
        admin_client,
        period_from=today - timedelta(days=30),
        period_to=today,
        selection={"kind": "LIST", "customer_ids": [str(customer_id)]},
    )
    _run_worker(app, platform_engine)
    rows = _statements(creditcontrol_session, uuid.UUID(created["run_id"]))
    assert len(rows) == 1
    sha256 = rows[0].sha256
    assert sha256 is not None
    storage = AttachmentStorage(app.state.settings.attachment_root)
    assert storage.exists(sha256)

    with Session(platform_engine) as session:
        JobService(session).create(job_type=ATTACHMENT_CLEANUP_JOB_TYPE, requested_by="admin")
        session.commit()
    _run_worker(app, platform_engine)  # cleanup claim (after statement jobs)

    assert storage.exists(sha256)
    assert _pdf(admin_client, rows[0].id).status_code == 200


# ---------------------------------------------------------------------------
# Download permissions, PENDING 409, audit rows
# ---------------------------------------------------------------------------


def test_statement_download_permissions_pending_and_audit(
    app: FastAPI,
    admin_client: TestClient,
    creditcontrol_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=10))

    created = _create_run_ok(
        admin_client,
        period_from=today - timedelta(days=30),
        period_to=today,
        selection={"kind": "LIST", "customer_ids": [str(customer_id)]},
    )
    run_id = uuid.UUID(created["run_id"])
    rows = _statements(creditcontrol_session, run_id)
    assert len(rows) == 1
    statement_id = rows[0].id
    assert rows[0].status == "PENDING"

    create_user(
        creditcontrol_session, login="cc-ops-run", password=PASSWORD, role_codes=["OPERATIONS"]
    )
    create_user(
        creditcontrol_session, login="cc-viewer-run", password=PASSWORD, role_codes=["VIEWER"]
    )

    # PENDING statement: PDF download conflicts for a permitted viewer.
    sign_in(creditcontrol_client, platform_engine, "cc-ops-run", PASSWORD)
    assert _pdf(creditcontrol_client, statement_id).status_code == 409

    _run_worker(app, platform_engine)

    # OPERATIONS (statements:view) downloads fine after rendering.
    assert _pdf(creditcontrol_client, statement_id).status_code == 200

    # VIEWER has no statements scope: 403.
    sign_in(creditcontrol_client, platform_engine, "cc-viewer-run", PASSWORD)
    assert _pdf(creditcontrol_client, statement_id).status_code == 403

    creditcontrol_session.expire_all()
    audits = {
        audit.action: audit
        for audit in creditcontrol_session.execute(
            select(AuditEvent).where(
                AuditEvent.action.in_(
                    [
                        "creditcontrol.statement_run_created",
                        "creditcontrol.statement_downloaded",
                    ]
                )
            )
        )
        .scalars()
        .all()
    }
    assert set(audits) == {
        "creditcontrol.statement_run_created",
        "creditcontrol.statement_downloaded",
    }
    created_row = audits["creditcontrol.statement_run_created"]
    assert created_row.actor == "admin"
    assert created_row.entity_id == str(run_id)
    downloaded_row = audits["creditcontrol.statement_downloaded"]
    assert downloaded_row.actor == "cc-ops-run"
    assert downloaded_row.entity_id == str(statement_id)
