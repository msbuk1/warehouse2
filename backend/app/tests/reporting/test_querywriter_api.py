"""Feature 22 chunk 2 API tests (QRY-01, QRY-05...QRY-07).

Reporter users sign in for real (the REPORTING role requires MFA; the
identity test helper completes the auto-enrolled challenge). Exports are
driven through the real worker with a tmp attachment root, then downloaded
through the feature-21 endpoints.
"""

from __future__ import annotations

import re
import uuid
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.domains.platform.models import AuditEvent
from app.domains.reporting.querywriter import APPROVED_VIEWS, introspect_views
from app.domains.reporting.record_types import RECORD_TYPES
from app.tests.identity.conftest import create_role, create_user, sign_in
from app.tests.sales.test_sales_invoices import (
    credit_line,
    inv_line,
    issue_credit_note,
    issue_invoice_ok,
    sales_world,
    shipped_order,
)
from app.worker import process_once

BASE = "/api/v1/reports/query"
PASSWORD = "query-password-123"


@pytest.fixture(scope="session")
def reporting_role_grants(platform_engine: Engine) -> str | None:
    dsn = get_settings().test_reporting_database_dsn
    if not dsn:
        return None
    username = make_url(dsn).username
    database = make_url(platform_engine.url).database
    if not username or not re.fullmatch(r"[a-z_][a-z0-9_]*", username):
        return None
    if not database or not re.fullmatch(r"[a-z_][a-z0-9_]*", database):
        return None
    views = ", ".join(APPROVED_VIEWS)
    with platform_engine.begin() as connection:
        connection.execute(text(f'GRANT CONNECT ON DATABASE "{database}" TO {username}'))
        connection.execute(text(f"GRANT USAGE ON SCHEMA public TO {username}"))
        connection.execute(text(f"REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {username}"))
        connection.execute(text(f"GRANT SELECT ON {views} TO {username}"))
    return dsn


def _reporter(
    client: TestClient,
    session: Session,
    engine: Engine,
    login: str,
    *,
    manage: bool = True,
) -> None:
    if manage:
        create_user(session, login=login, password=PASSWORD, role_codes=["REPORTING"])
    else:
        from app.domains.identity.models import Role

        exists = session.execute(
            select(Role).where(Role.code == "QUERY_NO_MANAGE")
        ).scalar_one_or_none()
        if exists is None:
            create_role(
                session,
                code="QUERY_NO_MANAGE",
                permission_codes=[
                    "reports:query:view",
                    "reports:query:run",
                    "reports:query:save",
                ],
            )
        create_user(session, login=login, password=PASSWORD, role_codes=["QUERY_NO_MANAGE"])
    sign_in(client, engine, login, PASSWORD)


def _run_worker(app: FastAPI, engine: Engine) -> Any:
    return process_once(
        session_factory=sessionmaker(bind=engine, expire_on_commit=False),
        publish=lambda _message: None,
        settings=app.state.settings,
    )


# --- QRY-01 ---------------------------------------------------------------


def test_QRY_01_ordinary_user_cannot_open_query_workspace(
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    admin_client: TestClient,
) -> None:
    # Administrators do not hold the query scopes (seeded exclusion).
    assert admin_client.get(f"{BASE}/schema").status_code == 403
    create_role(reporting_session, code="PLAIN_VIEWER", permission_codes=["dashboard:view"])
    create_user(
        reporting_session,
        login="plain-viewer",
        password=PASSWORD,
        role_codes=["PLAIN_VIEWER"],
    )
    sign_in(reporting_client, platform_engine, "plain-viewer", PASSWORD)
    assert reporting_client.get(f"{BASE}/schema").status_code == 403


def test_QRY_01_reporter_can_open_workspace_and_see_schema(
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    reporting_role_grants: str | None,
) -> None:
    _reporter(reporting_client, reporting_session, platform_engine, "reporter-schema")
    response = reporting_client.get(f"{BASE}/schema")
    assert response.status_code == 200, response.text
    body = response.json()
    assert {view["name"] for view in body["views"]} == set(APPROVED_VIEWS)
    columns = [col for view in body["views"] for col in view["columns"]]
    assert columns
    assert all("is_key" in col for col in columns)
    schema_by_view = {
        view["name"]: {col["name"]: col for col in view["columns"]} for view in body["views"]
    }
    assert schema_by_view["reporting_sales_invoice_lines"]["customer_id"]["is_key"] is True
    assert schema_by_view["reporting_sales_invoice_lines"]["customer_code"]["is_key"] is False
    assert body["limits"]["max_limit"] >= body["limits"]["default_limit"]
    if reporting_role_grants is not None:
        assert body["configured"] is True


# --- Runs (QRY-02/03/05 via API) -------------------------------------------


def test_run_raw_and_builder_over_http(
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    reporting_role_grants: str | None,
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    _reporter(reporting_client, reporting_session, platform_engine, "reporter-run")
    raw = reporting_client.post(
        f"{BASE}/run",
        json={
            "mode": "RAW",
            "sql": "SELECT current_user AS db_user FROM reporting_stock_balances LIMIT 1",
        },
    )
    assert raw.status_code == 200, raw.text
    raw_body = raw.json()
    assert raw_body["outcome"] == "SUCCEEDED"
    assert raw_body["columns"] == ["db_user"]
    built = reporting_client.post(
        f"{BASE}/run",
        json={
            "mode": "BUILDER",
            "definition": {
                "view": "reporting_account_daily_balances",
                "fields": ["account_code"],
            },
        },
    )
    assert built.status_code == 200, built.text
    assert built.json()["columns"] == ["account_code"]


def test_QRY_07_query_cannot_write(
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    reporting_role_grants: str | None,
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    _reporter(reporting_client, reporting_session, platform_engine, "reporter-write")
    response = reporting_client.post(
        f"{BASE}/run",
        json={"mode": "RAW", "sql": "DELETE FROM reporting_stock_balances"},
    )
    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"]["error_code"] == "NOT_A_SELECT"


# --- INS-06: the record inspector's queries ---------------------------------


def test_INS_06_panel_query_is_validated_and_audited(
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    reporting_role_grants: str | None,
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    _reporter(reporting_client, reporting_session, platform_engine, "reporter-panel")
    record_id = str(uuid.uuid4())

    # The starting query for every view that holds the record's ID.
    views = introspect_views(reporting_session)
    ran = 0
    for record_type, record in RECORD_TYPES.items():
        main = record.view_name or f"reporting_{record_type}_lines"
        for view, columns in views.items():
            wanted = {f"{record_type}_id", "party_id"}
            if view == main == "reporting_sales_invoice_lines":
                wanted = {"invoice_id"}
            elif view == "reporting_allocations" and record_type == "sales_invoice":
                continue  # needs two columns: see the credit note test below
            names = {c.name for c in columns} & wanted
            assert names or view != main
            for column in names:
                sql = f"SELECT * FROM {view}\nWHERE {column} = :record_id"
                body = {"mode": "RAW", "sql": sql, "params": {"record_id": record_id}}
                response = reporting_client.post(f"{BASE}/run", json=body)
                assert response.status_code == 200, response.text
                ran += 1

    refused = reporting_client.post(
        f"{BASE}/run", json={"mode": "RAW", "sql": "SELECT * FROM customer"}
    )
    assert refused.json()["error"]["details"]["error_code"] == "UNAPPROVED_RELATION"

    history = reporting_client.get(f"{BASE}/runs").json()
    assert sorted({run["outcome"] for run in history}) == ["BLOCKED", "SUCCEEDED"]
    audited = reporting_session.scalars(
        select(AuditEvent.action).where(AuditEvent.action.like("query.run_%"))
    ).all()
    assert audited.count("query.run_succeeded") == ran
    assert audited.count("query.run_blocked") == 1


def test_INS_06_settlements_query_finds_an_invoice_and_its_credit_note(
    reporting_client: TestClient,
    admin_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    reporting_role_grants: str | None,
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    world = sales_world(admin_client, reporting_session)
    order, shipment = shipped_order(admin_client, world)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    credited = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "1")])
    assert credited.status_code == 201, credited.text
    note = credited.json()
    _reporter(reporting_client, reporting_session, platform_engine, "reporter-notes")

    # The popup's own query: an applied credit note is the allocation itself, and
    # sales_invoice_id is the invoice it was applied to.
    sql = (
        "SELECT * FROM reporting_allocations\n"
        "WHERE sales_invoice_id = :record_id OR allocation_id = :record_id"
    )
    for record_id in (invoice["id"], note["id"]):
        body = {"mode": "RAW", "sql": sql, "params": {"record_id": record_id}}
        response = reporting_client.post(f"{BASE}/run", json=body)
        assert response.status_code == 200, response.text
        (row,) = response.json()["rows"]
        assert row["kind"] == "CREDIT_NOTE_APPLICATION"
        assert row["credit_note_number"] == note["document_number"]


# --- QRY-06: owner privacy and sharing -------------------------------------


def _save(client: TestClient, **overrides: Any) -> Any:
    body: dict[str, Any] = {
        "name": "My balances",
        "mode": "RAW",
        "sql_text": "SELECT account_code FROM reporting_account_daily_balances",
    }
    body.update(overrides)
    return client.post(f"{BASE}/saved", json=body)


def test_QRY_06_saved_query_is_owner_private(
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
) -> None:
    _reporter(reporting_client, reporting_session, platform_engine, "owner-one", manage=False)
    created = _save(reporting_client)
    assert created.status_code == 201, created.text
    saved_id = created.json()["id"]
    assert created.json()["shared"] is False

    _reporter(reporting_client, reporting_session, platform_engine, "owner-two", manage=False)
    assert reporting_client.get(f"{BASE}/saved/{saved_id}").status_code == 404
    listed = reporting_client.get(f"{BASE}/saved")
    assert listed.status_code == 200
    assert all(row["id"] != saved_id for row in listed.json())


def test_QRY_06_sharing_requires_manage_permission(
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
) -> None:
    _reporter(reporting_client, reporting_session, platform_engine, "no-manage", manage=False)
    denied = _save(reporting_client, shared=True)
    assert denied.status_code == 403, denied.text
    created = _save(reporting_client)
    assert created.status_code == 201, created.text
    saved_id = created.json()["id"]

    # The share endpoint itself is manage-gated at the route level.
    blocked = reporting_client.post(f"{BASE}/saved/{saved_id}/share", json={"shared": True})
    assert blocked.status_code == 403, blocked.text

    # A manage holder (REPORTING bundle) can share, and then it is visible.
    _reporter(reporting_client, reporting_session, platform_engine, "manager-one")
    shared = reporting_client.post(f"{BASE}/saved/{saved_id}/share", json={"shared": True})
    assert shared.status_code == 200, shared.text
    assert shared.json()["shared"] is True

    _reporter(reporting_client, reporting_session, platform_engine, "viewer-one")
    visible = reporting_client.get(f"{BASE}/saved/{saved_id}")
    assert visible.status_code == 200, visible.text


def test_saved_update_and_delete_are_audited(
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
) -> None:
    _reporter(reporting_client, reporting_session, platform_engine, "editor-one")
    created = _save(reporting_client)
    saved_id = created.json()["id"]
    updated = reporting_client.patch(f"{BASE}/saved/{saved_id}", json={"name": "Renamed balances"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["name"] == "Renamed balances"
    assert reporting_client.delete(f"{BASE}/saved/{saved_id}").status_code == 204
    assert reporting_client.get(f"{BASE}/saved/{saved_id}").status_code == 404
    actions = {
        row.action
        for row in reporting_session.execute(
            select(AuditEvent).where(AuditEvent.entity_type == "saved_query")
        ).scalars()
    }
    assert {"query.saved", "query.saved_updated", "query.saved_deleted"} <= actions


# --- Run history privacy ----------------------------------------------------


def test_run_history_is_owner_scoped_unless_manage(
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    reporting_role_grants: str | None,
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    _reporter(reporting_client, reporting_session, platform_engine, "hist-owner", manage=False)
    ran = reporting_client.post(
        f"{BASE}/run",
        json={"mode": "RAW", "sql": "SELECT 1 AS one FROM reporting_stock_balances"},
    )
    assert ran.status_code == 200, ran.text
    run_id = ran.json()["run_id"]

    _reporter(reporting_client, reporting_session, platform_engine, "hist-other")
    listed = reporting_client.get(f"{BASE}/runs")
    assert listed.status_code == 200
    # Manager sees every run, including the other user's.
    assert any(row["id"] == run_id for row in listed.json())


# --- QRY-07: export is an audited async job --------------------------------


def test_QRY_07_export_is_an_audited_async_job(
    app: FastAPI,
    reporting_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    reporting_role_grants: str | None,
    tmp_path: Any,
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    _reporter(reporting_client, reporting_session, platform_engine, "exporter-one")
    created = reporting_client.post(
        f"{BASE}/export",
        json={"mode": "RAW", "sql": "SELECT current_user AS db_user"},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert created.status_code == 202, created.text
    export_id = created.json()["export_id"]

    _run_worker(app, platform_engine)

    status = reporting_client.get(f"/api/v1/reports/exports/{export_id}")
    assert status.status_code == 200, status.text
    body = status.json()
    assert body["status"] == "SUCCEEDED", body
    assert [c["key"] for c in body["columns"]] == ["db_user"]

    download = reporting_client.get(f"/api/v1/reports/exports/{export_id}/download")
    assert download.status_code == 200, download.text
    assert "warehouse2_reporting" in download.text

    actions = {
        row.action
        for row in reporting_session.execute(
            select(AuditEvent).where(AuditEvent.entity_type == "report_export")
        ).scalars()
    }
    assert "report.export_created" in actions
    assert "report.export_downloaded" in actions
