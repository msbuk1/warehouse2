"""Post-build ledger amendments (feature 06, migration 0018 + user additions).

Covers account description, VAT applies_to (R2R-87), the R2R-86 manual
system-account rejection, hard delete of unused accounts/VAT codes, and
partial PATCH bodies carrying only non-key fields.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.finance.ledger.models import VatRate
from app.domains.finance.ledger.service import (
    AccountService,
    FiscalCalendarService,
    JournalPostingService,
    VatRateService,
)
from app.domains.platform.models import AuditEvent
from app.tests.masterdata_helpers import (
    create_product,
    create_supplier,
    create_uom,
    idempotency_headers,
)


def _api_account(client: TestClient, code: str) -> dict[str, Any]:
    response = client.get("/api/v1/accounts", params={"filter": f"code:{code}"})
    assert response.status_code == 200, response.text
    rows = response.json()["data"]
    assert rows, code
    body: dict[str, Any] = rows[0]
    return body


def _create_account_via_api(client: TestClient, code: str, **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {"code": code, "name": f"Account {code}", "account_type": "ASSET"}
    payload.update(overrides)
    response = client.post("/api/v1/accounts", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def test_account_description_roundtrip_and_partial_patch(admin_client: TestClient) -> None:
    created = _create_account_via_api(
        admin_client, "9001", description="Petty cash float for the office"
    )
    assert created["description"] == "Petty cash float for the office"

    # Name-only PATCH leaves every other field unchanged.
    renamed = admin_client.patch(
        f"/api/v1/accounts/{created['id']}",
        json={"name": "Petty Cash Renamed"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["name"] == "Petty Cash Renamed"
    assert renamed.json()["description"] == "Petty cash float for the office"
    assert renamed.json()["code"] == "9001"

    # Description-only PATCH works too, and an explicit null clears it.
    described = admin_client.patch(
        f"/api/v1/accounts/{created['id']}",
        json={"description": "Float counted weekly"},
        headers={**idempotency_headers(), "If-Match": '"2"'},
    )
    assert described.status_code == 200, described.text
    assert described.json()["description"] == "Float counted weekly"

    cleared = admin_client.patch(
        f"/api/v1/accounts/{created['id']}",
        json={"description": None},
        headers={**idempotency_headers(), "If-Match": '"3"'},
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["description"] is None


def test_R2R_87_vat_applies_to_default_and_validation(
    admin_client: TestClient, ledger_session: Session
) -> None:
    created = admin_client.post(
        "/api/v1/vat-codes",
        json={"code": "AMEND", "name": "Amendment VAT", "category": "standard"},
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    assert created.json()["applies_to"] == "BOTH"

    # Seeded codes backfill to BOTH via the column default.
    listed = admin_client.get("/api/v1/vat-codes")
    standard = next(row for row in listed.json()["data"] if row["code"] == "STANDARD")
    assert standard["applies_to"] == "BOTH"

    # Name-only PATCH is accepted and leaves applies_to unchanged.
    renamed = admin_client.patch(
        f"/api/v1/vat-codes/{created.json()['id']}",
        json={"name": "Amendment VAT Renamed"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["applies_to"] == "BOTH"

    changed = admin_client.patch(
        f"/api/v1/vat-codes/{created.json()['id']}",
        json={"applies_to": "SALES"},
        headers={**idempotency_headers(), "If-Match": '"2"'},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["applies_to"] == "SALES"

    invalid_api = admin_client.post(
        "/api/v1/vat-codes",
        json={
            "code": "BADAPPLY",
            "name": "Bad",
            "category": "standard",
            "applies_to": "EVERYTHING",
        },
        headers=idempotency_headers(),
    )
    assert invalid_api.status_code == 422

    with pytest.raises(UnprocessableError):
        VatRateService(ledger_session).create(
            actor="test",
            code="BADAPP2",
            name="Bad",
            category="standard",
            applies_to="EVERYTHING",
        )
    ledger_session.rollback()


def _generate_year(session: Session) -> None:
    FiscalCalendarService(session).generate_fiscal_year(4, actor="admin", today=date(2026, 4, 15))
    session.commit()


def test_R2R_86_manual_journal_rejects_system_account(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate_year(ledger_session)
    system = AccountService(ledger_session).get_by_code("1100")
    assert system is not None and system.is_system
    other = AccountService(ledger_session).create(
        actor="test", code="8600", name="Manual Suspense", account_type="EXPENSE"
    )
    ledger_session.commit()

    lines = [
        {"account_id": system.id, "debit": Decimal("10"), "credit": Decimal("0")},
        {"account_id": other.id, "debit": Decimal("0"), "credit": Decimal("10")},
    ]
    with pytest.raises(UnprocessableError) as caught:
        JournalPostingService(ledger_session).post(
            "admin", lines, date(2026, 4, 10), "manual to system", today=date(2026, 4, 10)
        )
    assert "system account" in str(caught.value).lower()
    ledger_session.rollback()

    # The privileged seam admits the same lines explicitly.
    entry = JournalPostingService(ledger_session).post(
        "admin",
        lines,
        date(2026, 4, 10),
        "privileged to system",
        today=date(2026, 4, 10),
        allow_system=True,
    )
    ledger_session.commit()
    assert entry.status == "POSTED"

    # The API manual path rejects system accounts too.
    api_lines = [
        {"account_id": str(system.id), "debit": "5", "credit": "0", "description": None},
        {"account_id": str(other.id), "debit": "0", "credit": "5", "description": None},
    ]
    response = admin_client.post(
        "/api/v1/journals",
        json={
            "document_date": date(2026, 4, 10).isoformat(),
            "description": "API manual to system",
            "lines": api_lines,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text
    assert "system account" in response.text.lower()

    # CSV import is a manual path: a system-account row fails validation.
    imported = admin_client.post(
        "/api/v1/journals/import",
        files={
            "file": (
                "journal.csv",
                b"account_code,debit,credit,description\n1100,7.00,0,Bank\n8600,0,7.00,Suspense\n",
                "text/csv",
            )
        },
        headers=idempotency_headers(),
    )
    assert imported.status_code == 422, imported.text
    assert "system account" in imported.text.lower()


def test_account_delete_happy_path(admin_client: TestClient, ledger_session: Session) -> None:
    created = _create_account_via_api(admin_client, "9101")
    deleted = admin_client.delete(f"/api/v1/accounts/{created['id']}")
    assert deleted.status_code == 204

    ledger_session.expire_all()
    assert AccountService(ledger_session).get_by_code("9101") is None

    events = (
        ledger_session.execute(
            select(AuditEvent).where(AuditEvent.action == "finance.account_deleted")
        )
        .scalars()
        .all()
    )
    assert events
    assert (events[-1].before_values or {}).get("code") == "9101"

    # A second DELETE on the missing id is a 404.
    again = admin_client.delete(f"/api/v1/accounts/{created['id']}")
    assert again.status_code == 404


def test_account_delete_blocked_for_system_account(admin_client: TestClient) -> None:
    cash = _api_account(admin_client, "1100")
    response = admin_client.delete(f"/api/v1/accounts/{cash['id']}")
    assert response.status_code == 409
    assert response.json()["error"]["details"]["reason"] == "system_account"


def test_account_delete_blocked_by_journal_line(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate_year(ledger_session)
    debit_account = AccountService(ledger_session).create(
        actor="test", code="9201", name="Delete Debit", account_type="EXPENSE"
    )
    credit_account = AccountService(ledger_session).create(
        actor="test", code="9202", name="Delete Credit", account_type="REVENUE"
    )
    ledger_session.commit()
    JournalPostingService(ledger_session).post(
        "admin",
        [
            {"account_id": debit_account.id, "debit": Decimal("3"), "credit": Decimal("0")},
            {"account_id": credit_account.id, "debit": Decimal("0"), "credit": Decimal("3")},
        ],
        date(2026, 4, 10),
        "posting before delete",
        today=date(2026, 4, 10),
    )
    ledger_session.commit()

    response = admin_client.delete(f"/api/v1/accounts/{debit_account.id}")
    assert response.status_code == 409
    assert response.json()["error"]["details"]["reason"] == "journal_lines_exist"


def test_account_delete_blocked_as_parent(admin_client: TestClient) -> None:
    # Issue 112: a parent must be a header account.
    parent = _create_account_via_api(admin_client, "9301", is_header=True)
    _create_account_via_api(admin_client, "9302", parent_id=parent["id"], name="Child Account")
    response = admin_client.delete(f"/api/v1/accounts/{parent['id']}")
    assert response.status_code == 409
    assert response.json()["error"]["details"]["reason"] == "child_accounts_exist"


def test_account_delete_blocked_as_vat_account_ref(
    admin_client: TestClient, ledger_session: Session
) -> None:
    account = _create_account_via_api(admin_client, "9401")
    VatRateService(ledger_session).create(
        actor="test",
        code="VATREF",
        name="VAT Ref",
        category="standard",
        output_account_id=uuid.UUID(account["id"]),
    )
    ledger_session.commit()

    response = admin_client.delete(f"/api/v1/accounts/{account['id']}")
    assert response.status_code == 409
    assert response.json()["error"]["details"]["reason"] == "vat_code_reference"


def test_vat_code_delete_happy_path(admin_client: TestClient, ledger_session: Session) -> None:
    # ZERO is seeded without rates, so it is deletable.
    zero = admin_client.get("/api/v1/vat-codes", params={"filter": "code:ZERO"})
    assert zero.status_code == 200
    zero_row = zero.json()["data"][0]

    deleted = admin_client.delete(f"/api/v1/vat-codes/{zero_row['id']}")
    assert deleted.status_code == 204

    ledger_session.expire_all()
    assert VatRateService(ledger_session).get_by_code("ZERO") is None

    events = (
        ledger_session.execute(
            select(AuditEvent).where(AuditEvent.action == "finance.vat_code_deleted")
        )
        .scalars()
        .all()
    )
    assert events
    assert (events[-1].before_values or {}).get("code") == "ZERO"

    again = admin_client.delete(f"/api/v1/vat-codes/{zero_row['id']}")
    assert again.status_code == 404


def test_vat_code_delete_cascades_rates(admin_client: TestClient, ledger_session: Session) -> None:
    vat_code = VatRateService(ledger_session).create(
        actor="test", code="RATED", name="Rated", category="standard"
    )
    VatRateService(ledger_session).create_rate(actor="test", vat_code_id=vat_code.id, rate_pct="20")
    VatRateService(ledger_session).create_rate(actor="test", vat_code_id=vat_code.id, rate_pct="5")
    vat_code_id = vat_code.id
    ledger_session.commit()

    response = admin_client.delete(f"/api/v1/vat-codes/{vat_code_id}")
    assert response.status_code == 204, response.text

    ledger_session.expire_all()
    assert VatRateService(ledger_session).get_by_code("RATED") is None
    remaining_rates = (
        ledger_session.execute(select(VatRate).where(VatRate.vat_code_id == vat_code_id))
        .scalars()
        .all()
    )
    assert remaining_rates == []
    gone = admin_client.get(f"/api/v1/vat-codes/{vat_code_id}")
    assert gone.status_code == 404

    events = (
        ledger_session.execute(
            select(AuditEvent).where(AuditEvent.action == "finance.vat_code_deleted")
        )
        .scalars()
        .all()
    )
    assert events
    assert (events[-1].after_values or {}).get("deleted_rate_count") == 2


def test_vat_code_delete_blocked_by_product_reference(
    admin_client: TestClient, ledger_session: Session
) -> None:
    vat_code = VatRateService(ledger_session).create(
        actor="test", code="PRODREF", name="Product Ref VAT", category="standard"
    )
    ledger_session.commit()
    uom = create_uom(admin_client)
    create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-VATREF",
        vat_code_id=str(vat_code.id),
    )

    response = admin_client.delete(f"/api/v1/vat-codes/{vat_code.id}")
    assert response.status_code == 409
    assert response.json()["error"]["details"]["reason"] == "master_data_reference"

    # A supplier reference blocks it the same way.
    other_code = VatRateService(ledger_session).create(
        actor="test", code="SUPREF", name="Supplier Ref VAT", category="standard"
    )
    ledger_session.commit()
    create_supplier(admin_client, code="SUP-VATREF", vat_code_id=str(other_code.id))
    blocked = admin_client.delete(f"/api/v1/vat-codes/{other_code.id}")
    assert blocked.status_code == 409
