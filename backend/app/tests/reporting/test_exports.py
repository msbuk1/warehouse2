"""Async CSV export tests (feature 21, chunk 4: R2R-44, R2R-81, X-19).

Exports are created over HTTP (202 + idempotency), then driven through the
real worker via ``process_once`` (platform-test precedent) with a tmp
attachment root, and downloaded back over HTTP. Trial-balance rows tie to
the chunk-1 service and VAT boxes to ``compute_vat_return`` for the same
seeded data.
"""

from __future__ import annotations

import csv
import io
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session, sessionmaker

from app.domains.platform.attachments.service import ATTACHMENT_CLEANUP_JOB_TYPE
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.jobs import JobService
from app.domains.platform.models import AuditEvent, Job
from app.domains.reporting.exports import REPORT_REGISTRY
from app.domains.reporting.gl_reports import GlFinancialReportService
from app.domains.reporting.models import ReportExport
from app.domains.reporting.vat import compute_vat_return
from app.tests.identity.conftest import create_user, sign_in
from app.tests.reporting.test_aged_vat import (
    _insert_purchase_invoice,
    _insert_sales_invoice,
    _parents,
)
from app.tests.reporting.test_gl_reports import _fy, _trade
from app.worker import process_once

EXPORTS_URL = "/api/v1/reports/exports"
PASSWORD = "export-password-123"


def _factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, expire_on_commit=False)


def _run_worker(app: FastAPI, engine: Engine) -> Any:
    return process_once(
        session_factory=_factory(engine),
        publish=lambda _message: None,
        settings=app.state.settings,
    )


def _create(
    client: TestClient,
    report_key: str,
    params: dict[str, Any] | None = None,
    *,
    key: str | None = None,
) -> Any:
    return client.post(
        EXPORTS_URL,
        json={"report_key": report_key, "params": params or {}},
        headers={"Idempotency-Key": key or str(uuid.uuid4())},
    )


def _create_ok(
    client: TestClient,
    report_key: str,
    params: dict[str, Any] | None = None,
    *,
    key: str | None = None,
) -> dict[str, Any]:
    response = _create(client, report_key, params, key=key)
    assert response.status_code == 202, response.text
    body: dict[str, Any] = response.json()
    return body


def _status(client: TestClient, export_id: str) -> Any:
    return client.get(f"{EXPORTS_URL}/{export_id}")


def _download(client: TestClient, export_id: str) -> Any:
    return client.get(f"{EXPORTS_URL}/{export_id}/download")


def _csv_rows(response: Any, report_key: str) -> list[dict[str, str]]:
    """Parse a download, translating header labels back to column keys."""
    label_to_key = {
        column["label"]: column["key"] for column in REPORT_REGISTRY[report_key].columns_snapshot()
    }
    reader = csv.DictReader(io.StringIO(response.text))
    return [
        {(label_to_key.get(key, key)): (value or "") for key, value in row.items()}
        for row in reader
    ]


def _export_row(session: Session, export_id: str) -> ReportExport:
    session.expire_all()
    row = session.get(ReportExport, uuid.UUID(export_id))
    assert row is not None
    return row


def _force_expiry(session: Session, export_id: str) -> None:
    row = session.get(ReportExport, uuid.UUID(export_id))
    assert row is not None
    row.expires_at = datetime.now(UTC) - timedelta(days=1)
    session.commit()


def _storage(app: FastAPI) -> AttachmentStorage:
    return AttachmentStorage(app.state.settings.attachment_root)


# ---------------------------------------------------------------------------
# R2R-44: exports are asynchronous jobs tied to the screen calculations
# ---------------------------------------------------------------------------


def test_R2R_44_exports_are_asynchronous_jobs(
    app: FastAPI,
    admin_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    _fy(reporting_session)
    _trade(reporting_session)

    created = _create_ok(admin_client, "trial_balance", {"as_at": "2026-04-30"}, key="tb-export-1")
    assert created["status"] == "QUEUED"
    assert created["report_key"] == "trial_balance"
    export_id = created["export_id"]
    # Idempotent replay returns the same export; no second row/job.
    replay = _create_ok(admin_client, "trial_balance", {"as_at": "2026-04-30"}, key="tb-export-1")
    assert replay["export_id"] == export_id

    with Session(platform_engine) as session:
        job = session.get(Job, uuid.UUID(created["job_id"]))
        assert job is not None
        assert job.job_type == "report.export"
        assert job.status == "QUEUED"
        assert job.requested_by == "admin"
        export_count = session.execute(select(func.count()).select_from(ReportExport)).scalar_one()
        assert export_count == 1
    row = _export_row(reporting_session, export_id)
    assert row.columns == REPORT_REGISTRY["trial_balance"].columns_snapshot()
    assert row.params == {"as_at": "2026-04-30"}
    assert row.requested_by == "admin"
    assert row.expires_at is not None

    status = _status(admin_client, export_id)
    assert status.status_code == 200, status.text
    status_body = status.json()
    assert status_body["status"] == "QUEUED"
    assert status_body["job_id"] == created["job_id"]
    assert status_body["columns"] == REPORT_REGISTRY["trial_balance"].columns_snapshot()
    # Not finished yet: download is a conflict, not an empty file.
    assert _download(admin_client, export_id).status_code == 409

    run = _run_worker(app, platform_engine)
    assert run.jobs_processed == 1

    with Session(platform_engine) as session:
        job = session.get(Job, uuid.UUID(created["job_id"]))
        assert job is not None
        assert job.status == "SUCCEEDED"
        assert job.result is not None
        assert job.result["report_export_id"] == export_id
    row = _export_row(reporting_session, export_id)
    assert row.sha256 is not None
    assert row.byte_size is not None and row.byte_size > 0
    assert _storage(app).exists(row.sha256)

    status_body = _status(admin_client, export_id).json()
    assert status_body["status"] == "SUCCEEDED"
    assert status_body["sha256"] == row.sha256

    expected = GlFinancialReportService(reporting_session).trial_balance(as_at=date(2026, 4, 30))
    download = _download(admin_client, export_id)
    assert download.status_code == 200, download.text
    assert download.headers["content-type"].startswith("text/csv")
    assert f"trial_balance-{export_id}.csv" in download.headers["content-disposition"]
    parsed = _csv_rows(download, "trial_balance")
    assert len(parsed) == len(expected.rows)
    for csv_row, service_row in zip(parsed, expected.rows, strict=True):
        assert csv_row["account_code"] == (service_row.account_code or "")
        assert csv_row["account_name"] == service_row.account_name
        assert csv_row["debit"] == format(service_row.debit, ".2f")
        assert csv_row["credit"] == format(service_row.credit, ".2f")


# ---------------------------------------------------------------------------
# X-19: export creation and download are audited
# ---------------------------------------------------------------------------


def test_X_19_report_exports_are_audited(
    app: FastAPI,
    admin_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    created = _create_ok(admin_client, "stock_position", {"below_rop": True})
    _run_worker(app, platform_engine)
    assert _download(admin_client, created["export_id"]).status_code == 200

    reporting_session.expire_all()
    audits = {
        audit.action: audit
        for audit in reporting_session.execute(
            select(AuditEvent).where(
                AuditEvent.action.in_(["report.export_created", "report.export_downloaded"])
            )
        )
        .scalars()
        .all()
    }
    assert set(audits) == {"report.export_created", "report.export_downloaded"}
    created_row = audits["report.export_created"]
    assert created_row.actor == "admin"
    assert created_row.entity_id == created["export_id"]
    assert created_row.after_values is not None
    assert created_row.after_values["report_key"] == "stock_position"
    assert created_row.after_values["params"] == {"below_rop": True}
    assert created_row.after_values["job_id"] == created["job_id"]
    downloaded_row = audits["report.export_downloaded"]
    assert downloaded_row.actor == "admin"
    assert downloaded_row.entity_id == created["export_id"]
    assert downloaded_row.after_values is not None
    assert downloaded_row.after_values["report_key"] == "stock_position"
    assert downloaded_row.after_values["sha256"] is not None


# ---------------------------------------------------------------------------
# R2R-81: VAT return export matches the screen calculation
# ---------------------------------------------------------------------------


def test_R2R_81_vat_return_export_matches_boxes(
    app: FastAPI,
    admin_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    p = _parents(admin_client, reporting_session)
    std = p["vat_std"]
    assert std is not None
    vats = p["vats"]
    _insert_sales_invoice(
        reporting_session,
        p,
        number="SI-EXP1",
        document_date=date(2026, 4, 10),
        lines=[
            ("1000.00", "200.00", std.id, "20"),
            ("200.00", "10.00", vats["reduced"].id, "5"),
        ],
    )
    _insert_purchase_invoice(
        reporting_session,
        p,
        number="PI-EXP1",
        reference="REF-EXP1",
        document_date=date(2026, 4, 12),
        due_date=date(2026, 4, 12),
        lines=[("500.00", "100.00", std.id, "20")],
    )
    reporting_session.commit()

    expected = compute_vat_return(reporting_session, date(2026, 4, 1), date(2026, 4, 30))
    created = _create_ok(
        admin_client,
        "vat_return",
        {"from_date": "2026-04-01", "to_date": "2026-04-30"},
    )
    _run_worker(app, platform_engine)
    download = _download(admin_client, created["export_id"])
    assert download.status_code == 200, download.text
    rows = _csv_rows(download, "vat_return")

    assert [row["section"] for row in rows[:3]] == ["META", "META", "META"]
    assert all(row["box"] == "" for row in rows[:3])
    meta = {row["description"]: row["amount_gbp"] for row in rows if row["section"] == "META"}
    assert meta == {
        "PERIOD_FROM": expected.from_date.isoformat(),
        "PERIOD_TO": expected.to_date.isoformat(),
        "FILING_DUE_DATE": expected.due_date.isoformat(),
    }
    boxes = {row["box"]: Decimal(row["amount_gbp"]) for row in rows if row["section"] == "BOX"}
    assert boxes == {
        "BOX1": expected.box1,
        "BOX2": expected.box2,
        "BOX3": expected.box3,
        "BOX4": expected.box4,
        "BOX5": expected.box5,
        "BOX6": expected.box6,
        "BOX7": expected.box7,
        "BOX8": expected.box8,
        "BOX9": expected.box9,
    }
    breakdown = {
        row["description"]: Decimal(row["amount_gbp"])
        for row in rows
        if row["section"] == "BREAKDOWN"
    }
    assert breakdown == {
        "Sales output VAT": expected.sales_output_vat,
        "Credit note output VAT": expected.credit_note_output_vat,
        "Purchase input VAT": expected.purchase_input_vat,
        "Debit note input VAT": expected.debit_note_input_vat,
        "Box 6 net (raw)": expected.box6_net_raw,
        "Box 7 net (raw)": expected.box7_net_raw,
    }
    assert len(rows) == 3 + 9 + 6


# ---------------------------------------------------------------------------
# Permissions: export scope + group view, creator or privileged peer
# ---------------------------------------------------------------------------


def test_report_export_permissions(
    app: FastAPI,
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    create_user(reporting_session, login="ops-exp", password=PASSWORD, role_codes=["OPERATIONS"])
    create_user(reporting_session, login="fin-exp", password=PASSWORD, role_codes=["FINANCE"])
    create_user(reporting_session, login="fin-exp-2", password=PASSWORD, role_codes=["FINANCE"])
    create_user(reporting_session, login="view-exp", password=PASSWORD, role_codes=["VIEWER"])

    # OPERATIONS: operational export allowed, financial create denied.
    sign_in(reporting_client, platform_engine, "ops-exp", PASSWORD)
    ops_created = _create_ok(reporting_client, "stock_position", {})
    assert _create(reporting_client, "trial_balance", {"as_at": "2026-04-30"}).status_code == 403

    # VIEWER has operational view but no reports:export.
    sign_in(reporting_client, platform_engine, "view-exp", PASSWORD)
    assert _create(reporting_client, "stock_position", {}).status_code == 403

    # FINANCE creates a financial export.
    sign_in(reporting_client, platform_engine, "fin-exp", PASSWORD)
    fin_created = _create_ok(reporting_client, "aged_payables", {})

    _run_worker(app, platform_engine)
    _run_worker(app, platform_engine)

    # Creator downloads their own financial export.
    assert _download(reporting_client, fin_created["export_id"]).status_code == 200
    assert _status(reporting_client, fin_created["export_id"]).status_code == 200

    # A second FINANCE user (export + financial view) may also access it.
    sign_in(reporting_client, platform_engine, "fin-exp-2", PASSWORD)
    assert _download(reporting_client, fin_created["export_id"]).status_code == 200
    assert _status(reporting_client, fin_created["export_id"]).status_code == 200

    # VIEWER: non-creator without reports:export gets 403 on both exports.
    sign_in(reporting_client, platform_engine, "view-exp", PASSWORD)
    assert _download(reporting_client, fin_created["export_id"]).status_code == 403
    assert _status(reporting_client, fin_created["export_id"]).status_code == 403
    assert _download(reporting_client, ops_created["export_id"]).status_code == 403

    # OPERATIONS creator reaches their operational export, not FINANCE's.
    sign_in(reporting_client, platform_engine, "ops-exp", PASSWORD)
    assert _download(reporting_client, ops_created["export_id"]).status_code == 200
    assert _download(reporting_client, fin_created["export_id"]).status_code == 403


# ---------------------------------------------------------------------------
# Expiry: 410 pin, sweep deletion, shared-sha protection, cleanup set
# ---------------------------------------------------------------------------


def test_report_export_expiry_returns_410_and_sweep_deletes_blob(
    app: FastAPI,
    admin_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    created = _create_ok(admin_client, "stock_position", {})
    _run_worker(app, platform_engine)
    row = _export_row(reporting_session, created["export_id"])
    assert row.sha256 is not None
    sha256 = row.sha256
    assert _storage(app).exists(sha256)
    assert _download(admin_client, created["export_id"]).status_code == 200

    _force_expiry(reporting_session, created["export_id"])
    expired = _download(admin_client, created["export_id"])
    assert expired.status_code == 410, expired.text
    assert expired.json()["error"]["code"] == "gone"

    run = _run_worker(app, platform_engine)
    assert run.jobs_processed == 0
    assert not _storage(app).exists(sha256)

    row = _export_row(reporting_session, created["export_id"])
    assert row.expires_at is not None  # row retained for 410 semantics
    assert row.sha256 is None  # cleared once swept
    audits = (
        reporting_session.execute(
            select(AuditEvent).where(AuditEvent.action == "report.export_expired")
        )
        .scalars()
        .all()
    )
    assert len(audits) == 1
    assert audits[0].actor == "system"
    assert audits[0].entity_id == created["export_id"]

    # A second idle pass does not re-audit the swept row.
    _run_worker(app, platform_engine)
    reporting_session.expire_all()
    assert (
        reporting_session.execute(
            select(func.count())
            .select_from(AuditEvent)
            .where(AuditEvent.action == "report.export_expired")
        ).scalar_one()
        == 1
    )


def test_report_export_sweep_keeps_blob_for_live_shared_sha(
    app: FastAPI,
    admin_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    first = _create_ok(admin_client, "stock_position", {})
    second = _create_ok(admin_client, "stock_position", {})
    _run_worker(app, platform_engine)
    _run_worker(app, platform_engine)
    first_row = _export_row(reporting_session, first["export_id"])
    second_row = _export_row(reporting_session, second["export_id"])
    assert first_row.sha256 is not None
    assert first_row.sha256 == second_row.sha256
    sha256 = first_row.sha256

    _force_expiry(reporting_session, first["export_id"])
    _run_worker(app, platform_engine)  # sweep pass: second export still live
    assert _storage(app).exists(sha256)

    _force_expiry(reporting_session, second["export_id"])
    _run_worker(app, platform_engine)
    assert not _storage(app).exists(sha256)


def test_report_export_live_blob_survives_attachment_cleanup(
    app: FastAPI,
    admin_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    created = _create_ok(admin_client, "stock_position", {})
    _run_worker(app, platform_engine)
    row = _export_row(reporting_session, created["export_id"])
    assert row.sha256 is not None
    sha256 = row.sha256

    with Session(platform_engine) as session:
        JobService(session).create(job_type=ATTACHMENT_CLEANUP_JOB_TYPE, requested_by="admin")
        session.commit()
    _run_worker(app, platform_engine)  # cleanup claim
    # Referenced by a live report export: not an orphan.
    assert _storage(app).exists(sha256)


# ---------------------------------------------------------------------------
# Abort paths and validation
# ---------------------------------------------------------------------------


def test_report_export_row_limit_aborts_job(
    app: FastAPI,
    admin_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    _fy(reporting_session)
    _trade(reporting_session)
    monkeypatch.setattr(app.state.settings, "report_export_max_rows", 1)

    created = _create_ok(admin_client, "trial_balance", {"as_at": "2026-04-30"})
    _run_worker(app, platform_engine)

    with Session(platform_engine) as session:
        job = session.get(Job, uuid.UUID(created["job_id"]))
        assert job is not None
        assert job.status == "FAILED"
        assert job.error == "row limit exceeded"
    row = _export_row(reporting_session, created["export_id"])
    assert row.sha256 is None
    assert list(_storage(app).iter_hashes()) == []
    assert _download(admin_client, created["export_id"]).status_code == 409


def test_report_export_deadline_aborts_job(
    app: FastAPI,
    admin_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    tmp_path: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    _fy(reporting_session)
    _trade(reporting_session)
    monkeypatch.setattr(app.state.settings, "report_export_deadline_seconds", 0)

    created = _create_ok(admin_client, "trial_balance", {"as_at": "2026-04-30"})
    _run_worker(app, platform_engine)

    with Session(platform_engine) as session:
        job = session.get(Job, uuid.UUID(created["job_id"]))
        assert job is not None
        assert job.status == "FAILED"
        assert job.error == "deadline exceeded"
    row = _export_row(reporting_session, created["export_id"])
    assert row.sha256 is None
    assert list(_storage(app).iter_hashes()) == []


def test_report_export_unknown_key_422_and_missing_export_404(
    admin_client: TestClient, reporting_session: Session
) -> None:
    response = _create(admin_client, "no_such_report", {})
    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "unprocessable"

    missing_id = str(uuid.uuid4())
    assert _status(admin_client, missing_id).status_code == 404
    assert _download(admin_client, missing_id).status_code == 404
