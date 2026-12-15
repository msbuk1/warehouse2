"""Payment run confirmation tests (feature 24 chunk 2: R2R-68..70).

Covers one stamped payment per net-positive supplier with DN/credit/cash
splits, idempotent and concurrent confirmation, stale-plan aborts, the
BACS Standard 18 file (80/106 records, pence, 18-char fields, control
totals, stored checksum, download re-verification), remittance downloads,
zero-net stand-alone allocations and their reversal endpoint, SUN and
bank-detail pre-checks, the run bank account as the payment GL source,
unreconciled bank appearance, re-authentication, and masked privileged
audit of bank-detail use.
"""

from __future__ import annotations

import hashlib
import json
import threading
import uuid
from decimal import Decimal
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.core.field_crypto import FieldCipher
from app.domains.documents.models import CompanyDocumentProfile
from app.domains.finance.banking.models import BankAccount, ReconciliationMatch
from app.domains.finance.banking.services import BankAccountService
from app.domains.finance.ledger.models import Account, JournalLine
from app.domains.finance.ledger.service import FiscalCalendarService
from app.domains.finance.paymentruns.models import PaymentRunLineAllocation
from app.domains.finance.paymentruns.services import PaymentRunService
from app.domains.finance.payments.models import Payment, PaymentAllocation
from app.domains.partners.models import Supplier, SupplierBankDetails
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.models import AuditEvent
from app.tests.finance.test_payment_runs import _lines_by_invoice, _propose_ok
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, reauthenticate, sign_in
from app.tests.masterdata_helpers import create_supplier, idempotency_headers
from app.tests.purchasing.test_payments_returns import (
    alloc,
    invoice_status,
    payment_payload,
    post_payment_ok,
    post_return_ok,
    recorded_invoice,
    return_payload,
)
from app.tests.purchasing.test_purchase_invoices import invoice_world
from app.tests.purchasing.test_purchase_orders import dec

RUN_BANK_NUMBER = "87654321"
RUN_BANK_SORT = "60-16-13"


# -- helpers -------------------------------------------------------------------


def _confirm_headers(key: str | None = None) -> dict[str, str]:
    return idempotency_headers(key)


def _set_details(
    client: TestClient,
    supplier_id: str,
    *,
    name: str = "Alpha Supplies Ltd",
    number: str = "12345678",
    sort_code: str = "60-83-71",
) -> None:
    response = client.patch(
        f"/api/v1/suppliers/{supplier_id}/bank-details",
        json={"account_name": name, "account_number": number, "sort_code": sort_code},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text


def _prime_env(
    session: Session,
    app: FastAPI,
    tmp_path: Path,
    *,
    sun: str | None = "123456",
) -> str:
    """SUN in settings, numbers on the seeded bank, isolated file store."""

    app.state.settings.attachment_root = str(tmp_path / "attachments")
    FiscalCalendarService(session).update_settings(actor="admin", payment_run_sun=sun)
    bank = session.execute(
        select(BankAccount).where(BankAccount.name == "Main Bank Account")
    ).scalar_one()
    BankAccountService(session, FieldCipher.from_settings(get_settings())).update(
        actor="admin",
        bank_account_id=bank.id,
        account_number=RUN_BANK_NUMBER,
        sort_code=RUN_BANK_SORT,
    )
    session.commit()
    return str(bank.id)


def _reauth(client: TestClient, engine: Engine) -> None:
    reauthenticate(client, engine, ADMIN_LOGIN, ADMIN_PASSWORD)


def _confirm(client: TestClient, run_id: str, *, key: str | None = None) -> Any:
    return client.post(
        f"/api/v1/payment-runs/{run_id}/confirm",
        json={},
        headers=_confirm_headers(key),
    )


def _confirm_ok(
    client: TestClient, engine: Engine, run_id: str, *, key: str | None = None
) -> dict[str, Any]:
    _reauth(client, engine)
    response = _confirm(client, run_id, key=key)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _second_world(client: TestClient, w: dict[str, Any]) -> dict[str, Any]:
    w2 = dict(w)
    w2["supplier"] = create_supplier(client, code="SUP-002", name="Beta Ltd")
    return w2


def _run_payments(session: Session, run_id: str) -> list[Payment]:
    session.expire_all()
    return list(
        session.execute(
            select(Payment).where(
                Payment.source_document_type == "PAYMENT_RUN",
                Payment.source_document_id == run_id,
            )
        )
        .scalars()
        .all()
    )


def _storage(app: FastAPI) -> AttachmentStorage:
    return AttachmentStorage(app.state.settings.attachment_root)


def _file_records(app: FastAPI, sha256: str) -> list[str]:
    data = _storage(app).read(sha256)
    return data.decode("ascii").split("\r\n")[:-1]


def _confirmed_two_supplier_run(
    client: TestClient, session: Session, engine: Engine, app: FastAPI, tmp_path: Path
) -> dict[str, Any]:
    """Two cash suppliers (60.00 each) confirmed; returns the confirm body."""

    bank_id = _prime_env(session, app, tmp_path)
    w = invoice_world(client, session)
    _set_details(client, w["supplier"]["id"])
    _po, _grn, _inv_a = recorded_invoice(client, w, reference="PR68-A")
    w2 = _second_world(client, w)
    _set_details(client, w2["supplier"]["id"], name="Beta Ltd", number="22223333")
    _po, _grn, _inv_b = recorded_invoice(client, w2, reference="PR68-B")
    run = _propose_ok(client, bank_id)
    return _confirm_ok(client, engine, run["id"])


# ---------------------------------------------------------------------------
# R2R-68 confirmation posting
# ---------------------------------------------------------------------------


def test_R2R_68_confirm_posts_one_payment_per_supplier(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    bank_id = _prime_env(ledger_session, app, tmp_path)
    w = invoice_world(admin_client, ledger_session)
    _set_details(admin_client, w["supplier"]["id"])
    _po, grn, inv_a = recorded_invoice(admin_client, w, reference="PR68-MAIN-A")
    # Supplier A: invoice 60.00 = DN 12.00 + credit 20.00 + cash 28.00.
    post_return_ok(admin_client, return_payload(grn, inv_a, quantity="1"))
    post_payment_ok(
        admin_client,
        payment_payload(admin_client, w["supplier"]["id"], "20.00", is_prepayment=True),
    )
    w2 = _second_world(admin_client, w)
    _set_details(admin_client, w2["supplier"]["id"], name="Beta Ltd", number="22223333")
    _po, _grn, inv_b = recorded_invoice(admin_client, w2, reference="PR68-MAIN-B")

    run = _propose_ok(admin_client, bank_id)
    body = _confirm_ok(admin_client, platform_engine, run["id"])

    assert body["status"] == "CONFIRMED"
    assert body["payment_count"] == 2
    assert dec(body["total_cash_amount"]) == Decimal("88.00")
    assert body["file_sha256"] and body["file_name"] == f"{run['document_number']}.txt"
    payments = _run_payments(ledger_session, run["id"])
    assert len(payments) == 2
    by_supplier = {str(payment.supplier_id): payment for payment in payments}
    for payment in payments:
        assert payment.source_type == "PAYMENT_RUN"
        assert payment.source_document_type == "PAYMENT_RUN"
        assert payment.source_document_id == run["id"]
        assert payment.reference == run["document_number"]
        assert str(payment.bank_account_id) == bank_id
    payment_a = by_supplier[w["supplier"]["id"]]
    assert dec(payment_a.amount) == Decimal("28.00")
    ledger_session.expire_all()
    allocs_a = (
        ledger_session.execute(
            select(PaymentAllocation).where(PaymentAllocation.payment_id == payment_a.id)
        )
        .scalars()
        .all()
    )
    splits = sorted((row.source_type, dec(row.amount)) for row in allocs_a)
    assert splits == [
        ("CASH", Decimal("28.00")),
        ("DEBIT_NOTE", Decimal("12.00")),
        ("PARTY_CREDIT", Decimal("20.00")),
    ]
    # Every planned part is linked from its run line.
    line_a = _lines_by_invoice(body)[inv_a["id"]]
    links = (
        ledger_session.execute(
            select(PaymentRunLineAllocation).where(
                PaymentRunLineAllocation.run_line_id == uuid.UUID(line_a["id"])
            )
        )
        .scalars()
        .all()
    )
    assert sorted(link.source_type for link in links) == ["CASH", "DEBIT_NOTE", "PARTY_CREDIT"]
    assert {link.allocation_id for link in links} == {row.id for row in allocs_a}
    detail_lines = {
        line["purchase_invoice_id"]: line for row in body["suppliers"] for line in row["lines"]
    }
    assert len(detail_lines[inv_a["id"]]["allocations"]) == 3
    assert invoice_status(admin_client, inv_a["id"]) == "PAID"
    assert invoice_status(admin_client, inv_b["id"]) == "PAID"


def test_R2R_68_confirm_is_idempotent(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    body = _confirmed_two_supplier_run(admin_client, ledger_session, platform_engine, app, tmp_path)
    run_id = body["id"]
    assert len(_run_payments(ledger_session, run_id)) == 2

    key = str(uuid.uuid4())
    replay = _confirm(admin_client, run_id, key=key)
    assert replay.status_code == 200, replay.text
    again = _confirm(admin_client, run_id, key=key)
    assert again.status_code == 200, again.text
    assert again.json()["id"] == run_id
    assert again.json()["version"] == body["version"]
    assert len(_run_payments(ledger_session, run_id)) == 2

    # A brand-new key on the CONFIRMED run returns the same detail, no repost.
    fresh = _confirm(admin_client, run_id)
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["file_sha256"] == body["file_sha256"]
    assert len(_run_payments(ledger_session, run_id)) == 2


def test_R2R_68_confirmed_run_cannot_be_edited(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    body = _confirmed_two_supplier_run(admin_client, ledger_session, platform_engine, app, tmp_path)
    line = body["suppliers"][0]["lines"][0]
    adjust = admin_client.patch(
        f"/api/v1/payment-runs/{body['id']}/lines/{line['id']}",
        json={"adjusted_amount": "10.00", "reason": "Too late"},
        headers=idempotency_headers(),
    )
    assert adjust.status_code == 409, adjust.text
    assert adjust.json()["error"]["details"]["reason"] == "run_not_proposed"
    cancel = admin_client.post(
        f"/api/v1/payment-runs/{body['id']}/cancel",
        json={"reason": "Too late"},
        headers=idempotency_headers(),
    )
    assert cancel.status_code == 409, cancel.text
    assert cancel.json()["error"]["details"]["reason"] == "run_not_proposed"


def test_R2R_68_double_confirm_concurrency_posts_once(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    bank_id = _prime_env(ledger_session, app, tmp_path)
    w = invoice_world(admin_client, ledger_session)
    _set_details(admin_client, w["supplier"]["id"])
    _po, _grn, _invoice = recorded_invoice(admin_client, w, reference="PR68-RACE")
    run = _propose_ok(admin_client, bank_id, supplier_id=w["supplier"]["id"])

    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)
    cipher = FieldCipher.from_settings(get_settings())
    storage = AttachmentStorage(str(tmp_path / "race"))
    results: list[str] = []
    errors: list[Exception] = []

    def worker() -> None:
        with factory() as session:
            service = PaymentRunService(session, cipher=cipher, storage=storage)
            try:
                confirmed = service.confirm("admin", uuid.UUID(run["id"]))
                session.commit()
                results.append(str(confirmed.id))
            except Exception as exc:
                errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=90)
    assert all(not thread.is_alive() for thread in threads)
    assert errors == []
    assert results == [run["id"], run["id"]]
    assert len(_run_payments(ledger_session, run["id"])) == 1


def test_R2R_68_stale_run_aborts_confirmation(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    bank_id = _prime_env(ledger_session, app, tmp_path)
    w = invoice_world(admin_client, ledger_session)
    _set_details(admin_client, w["supplier"]["id"])
    _po, _grn, invoice = recorded_invoice(admin_client, w, reference="PR68-STALE")
    run = _propose_ok(admin_client, bank_id, supplier_id=w["supplier"]["id"])
    # Pay the invoice manually after proposing: the plan is now stale.
    post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "60.00",
            allocations=[alloc(invoice["id"], "60.00")],
        ),
    )
    _reauth(admin_client, platform_engine)
    response = _confirm(admin_client, run["id"])
    assert response.status_code == 422, response.text
    details = response.json()["error"]["details"]
    assert details["reason"] == "run_stale"
    changed_ids = {row["purchase_invoice_id"] for row in details["changed_lines"]}
    assert changed_ids == {invoice["id"]}
    assert _run_payments(ledger_session, run["id"]) == []
    still = admin_client.get(f"/api/v1/payment-runs/{run['id']}")
    assert still.status_code == 200, still.text
    assert still.json()["status"] == "PROPOSED"


def test_R2R_68_zero_net_supplier_uses_standalone_allocations_and_reverses(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    bank_id = _prime_env(ledger_session, app, tmp_path)
    w = invoice_world(admin_client, ledger_session)
    _set_details(admin_client, w["supplier"]["id"])
    _po, grn, inv_a = recorded_invoice(admin_client, w, reference="PR68-ZERO-A")
    post_return_ok(admin_client, return_payload(grn, inv_a, quantity="2"))  # DN 24.00
    post_payment_ok(
        admin_client,
        payment_payload(admin_client, w["supplier"]["id"], "36.00", is_prepayment=True),
    )
    w2 = _second_world(admin_client, w)
    _set_details(admin_client, w2["supplier"]["id"], name="Beta Ltd", number="22223333")
    _po, _grn, _inv_b = recorded_invoice(admin_client, w2, reference="PR68-ZERO-B")

    run = _propose_ok(admin_client, bank_id)
    body = _confirm_ok(admin_client, platform_engine, run["id"])
    assert body["payment_count"] == 1
    suppliers_by_id = {row["supplier_id"]: row for row in body["suppliers"]}
    row_a = suppliers_by_id[w["supplier"]["id"]]
    assert row_a["resulting_payment_id"] is None
    assert len(_run_payments(ledger_session, run["id"])) == 1
    # Stand-alone DN + credit allocations settle supplier A's invoice.
    ledger_session.expire_all()
    standalone = (
        ledger_session.execute(
            select(PaymentAllocation).where(
                PaymentAllocation.purchase_invoice_id == uuid.UUID(inv_a["id"]),
                PaymentAllocation.payment_id.is_(None),
                PaymentAllocation.status == "ACTIVE",
            )
        )
        .scalars()
        .all()
    )
    assert sorted((row.source_type, dec(row.amount)) for row in standalone) == [
        ("DEBIT_NOTE", Decimal("24.00")),
        ("PARTY_CREDIT", Decimal("36.00")),
    ]
    assert invoice_status(admin_client, inv_a["id"]) == "PAID"
    # Supplier A is excluded from the BACS file (one STD record).
    records = _file_records(app, body["file_sha256"])
    assert records[-1][37:44] == "0000001"
    assert len([r for r in records if len(r) == 106 and r[15:17] == "99"]) == 1

    # Reverse the stand-alone DN allocation through the run endpoint.
    line_a = _lines_by_invoice(body)[inv_a["id"]]
    dn_link = next(item for item in line_a["allocations"] if item["source_type"] == "DEBIT_NOTE")
    reversed_response = admin_client.post(
        f"/api/v1/payment-runs/{run['id']}/lines/{line_a['id']}"
        f"/allocations/{dn_link['allocation_id']}/reverse",
        json={"reason": "Debit note applied in error"},
        headers=idempotency_headers(),
    )
    assert reversed_response.status_code == 200, reversed_response.text
    assert invoice_status(admin_client, inv_a["id"]) == "PARTIALLY_PAID"
    ledger_session.expire_all()
    reversed_row = ledger_session.get(PaymentAllocation, uuid.UUID(dn_link["allocation_id"]))
    assert reversed_row is not None
    assert reversed_row.status == "REVERSED"
    audit = ledger_session.execute(
        select(AuditEvent).where(AuditEvent.action == "payment_run.standalone_reversed")
    ).scalar_one()
    assert audit.entity_id == line_a["id"]


def test_R2R_68_empty_run_confirm_rejected(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    bank_id = _prime_env(ledger_session, app, tmp_path)
    w = invoice_world(admin_client, ledger_session)
    run = _propose_ok(admin_client, bank_id, supplier_id=w["supplier"]["id"])
    assert run["suppliers"] == []
    _reauth(admin_client, platform_engine)
    response = _confirm(admin_client, run["id"])
    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"]["reason"] == "no_payments"
    assert "no payments to make" in response.json()["error"]["message"]


def test_R2R_68_confirm_requires_reauthentication(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    bank_id = _prime_env(ledger_session, app, tmp_path)
    w = invoice_world(admin_client, ledger_session)
    _set_details(admin_client, w["supplier"]["id"])
    _po, _grn, _invoice = recorded_invoice(admin_client, w, reference="PR68-REAUTH")
    run = _propose_ok(admin_client, bank_id, supplier_id=w["supplier"]["id"])
    # A fresh FINANCE user (no MFA credential, never re-authenticated) holds
    # the pay scope but no recent re-authentication on their session.
    from app.tests.identity.conftest import create_user
    from app.tests.purchasing.test_purchase_orders import PASSWORD

    create_user(ledger_session, login="prunreauth24", password=PASSWORD, role_codes=["FINANCE"])
    sign_in(admin_client, platform_engine, "prunreauth24", PASSWORD)
    denied = _confirm(admin_client, run["id"])
    assert denied.status_code == 403, denied.text
    assert denied.json()["error"]["code"] == "reauthentication_required"
    assert _run_payments(ledger_session, run["id"]) == []
    reauthenticate(admin_client, platform_engine, "prunreauth24", PASSWORD)
    response = _confirm(admin_client, run["id"])
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "CONFIRMED"


def test_R2R_69_bank_details_used_audit_is_masked(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    body = _confirmed_two_supplier_run(admin_client, ledger_session, platform_engine, app, tmp_path)
    ledger_session.expire_all()
    rows = (
        ledger_session.execute(
            select(AuditEvent).where(AuditEvent.action == "payment_run.bank_details_used")
        )
        .scalars()
        .all()
    )
    assert len(rows) == 2
    for row in rows:
        assert row.privileged is True
        assert row.entity_type == "supplier"
        payload = json.dumps(row.after_values or {})
        assert "12345678" not in payload
        assert "22223333" not in payload
        assert RUN_BANK_NUMBER not in payload
        after = row.after_values or {}
        assert after["run_id"] == body["id"]
        assert after["account_number"].startswith("••••")


# ---------------------------------------------------------------------------
# R2R-69 BACS file and remittances
# ---------------------------------------------------------------------------


def test_R2R_69_run_produces_file_and_remittances(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    body = _confirmed_two_supplier_run(admin_client, ledger_session, platform_engine, app, tmp_path)
    assert body["file_sha256"]
    for row in body["suppliers"]:
        assert row["remittance_sha256"]
        assert row["remittance_file_name"].endswith("-remittance.pdf")

    file_response = admin_client.get(f"/api/v1/payment-runs/{body['id']}/file")
    assert file_response.status_code == 200, file_response.text
    assert file_response.headers["content-type"].startswith("text/plain")
    assert body["file_name"] in file_response.headers["content-disposition"]
    assert file_response.content.decode("ascii").startswith("VOL1")

    for row in body["suppliers"]:
        remit = admin_client.get(
            f"/api/v1/payment-runs/{body['id']}/remittances/{row['supplier_id']}"
        )
        assert remit.status_code == 200, remit.text
        assert remit.headers["content-type"].startswith("application/pdf")
        assert remit.content.startswith(b"%PDF")

    ledger_session.expire_all()
    actions = {
        row.action
        for row in ledger_session.execute(
            select(AuditEvent).where(
                AuditEvent.action.in_(
                    ["payment_run.file_downloaded", "payment_run.remittance_downloaded"]
                )
            )
        )
        .scalars()
        .all()
    }
    assert actions == {"payment_run.file_downloaded", "payment_run.remittance_downloaded"}


def test_R2R_69_bacs_has_80_char_labels_and_106_char_data_records(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    body = _confirmed_two_supplier_run(admin_client, ledger_session, platform_engine, app, tmp_path)
    raw = _storage(app).read(body["file_sha256"])
    assert raw.endswith(b"\r\n")
    assert raw.count(b"\r\n") == len(raw.decode("ascii").split("\r\n")) - 1
    records = raw.decode("ascii").split("\r\n")[:-1]
    assert [record[:4] for record in records[:4]] == ["VOL1", "HDR1", "HDR2", "UHL1"]
    assert [record[:4] for record in records[-3:]] == ["EOF1", "EOF2", "UTL1"]
    assert all(len(record) == 80 for record in records[:4] + records[-3:])
    data_records = records[4:-3]
    assert len(data_records) == 3  # two STD + one CONTRA
    assert all(len(record) == 106 for record in data_records)
    assert [record[15:17] for record in data_records] == ["99", "99", "17"]
    assert records[0][41:47] == "123456"  # VOL1 SUN at 42-47
    assert records[1][5:11] == "123456"  # HDR1 SUN at 6-11
    assert records[2][4:15] == "F0200000100"
    assert records[3][10:20] == "999999    "


def test_R2R_69_bacs_amounts_are_in_pence(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    body = _confirmed_two_supplier_run(admin_client, ledger_session, platform_engine, app, tmp_path)
    records = _file_records(app, body["file_sha256"])
    std_records = [r for r in records[4:-3] if r[15:17] == "99"]
    assert std_records[0][35:46] == "00000006000"  # £60.00 in pence
    assert all(record[100:106] == "      " for record in records[4:-3])


def test_R2R_69_bacs_payee_name_and_reference_are_18_characters(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    bank_id = _prime_env(ledger_session, app, tmp_path)
    profile = ledger_session.get(CompanyDocumentProfile, 1)
    if profile is None:
        profile = CompanyDocumentProfile(id=1)
        ledger_session.add(profile)
    profile.company_name = "Warehouse Two Holdings Limited"
    ledger_session.commit()
    w = invoice_world(admin_client, ledger_session)
    _set_details(
        admin_client,
        w["supplier"]["id"],
        name="Alpha Supplies International Limited",
        number="12345678",
    )
    _po, _grn, _invoice = recorded_invoice(admin_client, w, reference="PR69-NAMES")
    run = _propose_ok(admin_client, bank_id, supplier_id=w["supplier"]["id"])
    body = _confirm_ok(admin_client, platform_engine, run["id"])
    std = _file_records(app, body["file_sha256"])[4]
    assert std[46:64] == "Warehouse Two Hold"  # originator truncated to 18
    assert std[64:82] == run["document_number"].ljust(18)
    assert std[82:100] == "Alpha Supplies Int"  # dest name truncated to 18


def test_R2R_69_file_checksum_is_stored(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    body = _confirmed_two_supplier_run(admin_client, ledger_session, platform_engine, app, tmp_path)
    storage = _storage(app)
    data = storage.read(body["file_sha256"])
    assert hashlib.sha256(data).hexdigest() == body["file_sha256"]
    assert len(data) == body["file_byte_size"]
    assert storage.verify(body["file_sha256"], body["file_byte_size"])

    # Tamper with the blob: download re-verification must refuse it.
    path = storage.path_for(body["file_sha256"])
    tampered = data.replace(b"00000006000", b"00000006001", 1)
    assert tampered != data
    path.write_bytes(tampered)
    try:
        refused = admin_client.get(f"/api/v1/payment-runs/{body['id']}/file")
        assert refused.status_code == 409, refused.text
        assert refused.json()["error"]["details"]["reason"] == "file_corrupt_or_missing"
    finally:
        path.write_bytes(data)
    restored = admin_client.get(f"/api/v1/payment-runs/{body['id']}/file")
    assert restored.status_code == 200, restored.text


def test_R2R_69_bacs_control_totals_match_detail(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    body = _confirmed_two_supplier_run(admin_client, ledger_session, platform_engine, app, tmp_path)
    records = _file_records(app, body["file_sha256"])
    std_records = [r for r in records[4:-3] if r[15:17] == "99"]
    contra = records[4:-3][-1]
    utl = records[-1]
    credit_total = sum(int(record[35:46]) for record in std_records)
    assert credit_total == 12000
    assert int(contra[35:46]) == credit_total
    assert utl[4:17] == str(credit_total).zfill(13)
    assert utl[17:30] == str(credit_total).zfill(13)
    assert utl[30:37] == "0000001"
    assert utl[37:44] == "0000002"


def test_R2R_69_invalid_sun_blocks_confirmation(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    bank_id = _prime_env(ledger_session, app, tmp_path, sun="SUN12345")
    w = invoice_world(admin_client, ledger_session)
    _set_details(admin_client, w["supplier"]["id"])
    _po, _grn, _invoice = recorded_invoice(admin_client, w, reference="PR69-SUN")
    run = _propose_ok(admin_client, bank_id, supplier_id=w["supplier"]["id"])
    _reauth(admin_client, platform_engine)
    response = _confirm(admin_client, run["id"])
    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"]["reason"] == "invalid_sun"
    assert _run_payments(ledger_session, run["id"]) == []


# ---------------------------------------------------------------------------
# R2R-70 bank account sourcing and reconciliation appearance
# ---------------------------------------------------------------------------


def test_R2R_70_payment_uses_run_bank_account(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    bank_id = _prime_env(ledger_session, app, tmp_path)
    # A second bank account on its own GL; the supplier defaults to it, but
    # the run's bank account must win (explicit bank_account_id at post).
    second_gl = Account(
        code="1115",
        name="Second Bank GL",
        account_type="ASSET",
        is_header=False,
        is_control=False,
        is_system=False,
        is_active=True,
        created_by="system",
        updated_by="system",
    )
    ledger_session.add(second_gl)
    ledger_session.flush()
    second_bank = BankAccountService(
        ledger_session, FieldCipher.from_settings(get_settings())
    ).create(
        actor="admin",
        name="Second Bank Account",
        gl_account_id=second_gl.id,
        account_number="11223344",
        sort_code="20-00-00",
    )
    w = invoice_world(admin_client, ledger_session)
    supplier = ledger_session.get(Supplier, uuid.UUID(w["supplier"]["id"]))
    assert supplier is not None
    supplier.default_bank_account_id = second_bank.id
    ledger_session.commit()
    _set_details(admin_client, w["supplier"]["id"])
    _po, _grn, _invoice = recorded_invoice(admin_client, w, reference="PR70-BANK")
    run = _propose_ok(admin_client, bank_id, supplier_id=w["supplier"]["id"])
    body = _confirm_ok(admin_client, platform_engine, run["id"])
    assert body["bank_account_id"] == bank_id

    payments = _run_payments(ledger_session, run["id"])
    assert len(payments) == 1
    payment = payments[0]
    assert str(payment.bank_account_id) == bank_id
    run_bank = ledger_session.get(BankAccount, uuid.UUID(bank_id))
    assert run_bank is not None
    assert payment.bank_gl_account_id == run_bank.gl_account_id
    assert payment.bank_gl_account_id != second_gl.id
    ledger_session.expire_all()
    credit_lines = (
        ledger_session.execute(
            select(JournalLine).where(
                JournalLine.journal_entry_id == payment.journal_entry_id,
                JournalLine.account_id == run_bank.gl_account_id,
            )
        )
        .scalars()
        .all()
    )
    assert len(credit_lines) == 1
    assert dec(credit_lines[0].credit) == Decimal("60.00")


def test_R2R_70_payments_appear_unreconciled_in_bank_rec(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    body = _confirmed_two_supplier_run(admin_client, ledger_session, platform_engine, app, tmp_path)
    payments = _run_payments(ledger_session, body["id"])
    assert len(payments) == 2
    ledger_session.expire_all()
    for payment in payments:
        lines = (
            ledger_session.execute(
                select(JournalLine).where(
                    JournalLine.journal_entry_id == payment.journal_entry_id,
                    JournalLine.account_id == payment.bank_gl_account_id,
                )
            )
            .scalars()
            .all()
        )
        assert lines, "payment journal must land on the bank GL"
        matches = ledger_session.execute(
            select(func.count())
            .select_from(ReconciliationMatch)
            .where(ReconciliationMatch.journal_line_id.in_([line.id for line in lines]))
        ).scalar_one()
        assert matches == 0


def test_R2R_70_missing_bank_details_blocks_supplier(
    admin_client: TestClient,
    ledger_session: Session,
    platform_engine: Engine,
    app: FastAPI,
    tmp_path: Path,
) -> None:
    bank_id = _prime_env(ledger_session, app, tmp_path)
    w = invoice_world(admin_client, ledger_session)
    _set_details(admin_client, w["supplier"]["id"])
    _po, _grn, _invoice = recorded_invoice(admin_client, w, reference="PR70-DETAILS")
    run = _propose_ok(admin_client, bank_id, supplier_id=w["supplier"]["id"])
    # Bank details are removed after proposing (encrypted column cleared).
    details_row = ledger_session.execute(
        select(SupplierBankDetails).where(
            SupplierBankDetails.supplier_id == uuid.UUID(w["supplier"]["id"])
        )
    ).scalar_one()
    details_row.account_number = None
    ledger_session.commit()
    _reauth(admin_client, platform_engine)
    response = _confirm(admin_client, run["id"])
    assert response.status_code == 422, response.text
    details = response.json()["error"]["details"]
    assert details["reason"] == "invalid_bank_details"
    assert details["suppliers"][0]["supplier_id"] == w["supplier"]["id"]
    assert "missing_account_number" in details["suppliers"][0]["problems"]
    assert _run_payments(ledger_session, run["id"]) == []
    still_proposed = admin_client.get(f"/api/v1/payment-runs/{run['id']}")
    assert still_proposed.json()["status"] == "PROPOSED"
