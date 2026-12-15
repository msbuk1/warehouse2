"""Statement import and reconciliation tests (feature 13 chunk 2).

Covers R2R-35 (statement CSV import: idempotent re-import, external_id and
in-file dedupe, debit/credit exports, UK dates, structural header rejects,
per-row rejects), R2R-36 (exact/fuzzy/manual matching, no double matching,
finalised locking, derived reconciled state) and R2R-37 (bank charges and
interest postings from the reconciliation screen, exclusions). The
exact-match journals come from the real supplier-payment path wherever the
scenario allows it.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.finance.ledger.models import Account, FiscalYear, JournalLine
from app.domains.finance.ledger.service import FiscalCalendarService, JournalPostingService
from app.tests.finance.test_banking import _account_id, _create_bank, _make_gl_account
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers
from app.tests.purchasing.test_payments_returns import (
    alloc,
    payment_payload,
    post_payment_ok,
    recorded_invoice,
)
from app.tests.purchasing.test_purchase_invoices import invoice_world, journal_dates, journal_map
from app.tests.purchasing.test_purchase_orders import PASSWORD


def _dec(value: object) -> Decimal:
    return Decimal(str(value))


def _headers(version: int | None = None) -> dict[str, str]:
    headers = idempotency_headers()
    if version is not None:
        headers["If-Match"] = f'"{version}"'
    return headers


def _etag_version(response: Any) -> int:
    return int(str(response.headers["etag"]).strip('"'))


def _main_bank_id(client: TestClient) -> str:
    response = client.get("/api/v1/bank-accounts", params={"page_size": 100})
    assert response.status_code == 200, response.text
    for row in response.json()["data"]:
        if row["name"] == "Main Bank Account":
            return str(row["id"])
    raise AssertionError("seeded Main Bank Account not found")


def _ensure_fiscal_year(session: Session) -> None:
    exists = session.execute(select(FiscalYear).limit(1)).scalars().first()
    if exists is None:
        FiscalCalendarService(session).generate_fiscal_year(actor="system")
        session.commit()


def _base_date(session: Session) -> date:
    """A date safely inside the generated fiscal year (offsets stay in-year)."""
    _ensure_fiscal_year(session)
    year = (
        session.execute(select(FiscalYear).order_by(FiscalYear.start_date.desc())).scalars().first()
    )
    assert year is not None
    earliest = year.start_date + timedelta(days=10)
    latest = year.end_date - timedelta(days=10)
    return min(max(date.today(), earliest), latest)


def _import_statement(
    client: TestClient, bank_account_id: str, content: str, *, filename: str = "stmt.csv"
) -> Any:
    return client.post(
        "/api/v1/bank-statements/import",
        data={"bank_account_id": bank_account_id},
        files={"file": (filename, content.encode("utf-8"), "text/csv")},
        headers=idempotency_headers(),
    )


def _import_ok(client: TestClient, bank_account_id: str, content: str) -> dict[str, Any]:
    response = _import_statement(client, bank_account_id, content)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _bank_txns_by_reference(client: TestClient, bank_account_id: str) -> dict[str, dict[str, Any]]:
    response = client.get(
        "/api/v1/bank-transactions",
        params={"bank_account_id": bank_account_id, "page": 1, "page_size": 100},
    )
    assert response.status_code == 200, response.text
    return {
        str(row["reference"]): row
        for row in response.json()["data"]
        if row["reference"] is not None
    }


def _create_reconciliation(client: TestClient, bank_account_id: str, as_at: date) -> dict[str, Any]:
    response = client.post(
        "/api/v1/reconciliations",
        json={"bank_account_id": bank_account_id, "as_at_date": as_at.isoformat()},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _detail(client: TestClient, reconciliation_id: str) -> dict[str, Any]:
    response = client.get(f"/api/v1/reconciliations/{reconciliation_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _post_bank_journal(
    session: Session,
    *,
    signed_amount: Decimal,
    accounting_date: date,
    gl_account_id: uuid.UUID,
    description: str = "Direct bank journal",
) -> tuple[str, str]:
    """Post a real balanced journal touching the bank GL; return (journal, bank line)."""
    counter_id = _account_id(session, "5100")
    amount = abs(signed_amount)
    if signed_amount >= 0:
        lines: list[dict[str, Any]] = [
            {
                "account_id": gl_account_id,
                "debit": amount,
                "credit": Decimal("0"),
                "description": description,
            },
            {
                "account_id": counter_id,
                "debit": Decimal("0"),
                "credit": amount,
                "description": description,
            },
        ]
    else:
        lines = [
            {
                "account_id": counter_id,
                "debit": amount,
                "credit": Decimal("0"),
                "description": description,
            },
            {
                "account_id": gl_account_id,
                "debit": Decimal("0"),
                "credit": amount,
                "description": description,
            },
        ]
    entry = JournalPostingService(session).post(
        "admin",
        lines,
        accounting_date,
        description,
        accounting_date=accounting_date,
        today=accounting_date,
        allow_system=True,
    )
    session.commit()
    bank_line = next(line for line in entry.lines if line.account_id == gl_account_id)
    return str(entry.id), str(bank_line.id)


def _bank_line_for_journal(engine: Engine, journal_id: str, gl_code: str = "1100") -> str:
    with Session(engine) as session:
        account = session.execute(select(Account).where(Account.code == gl_code)).scalar_one()
        line = session.execute(
            select(JournalLine).where(
                JournalLine.journal_entry_id == uuid.UUID(journal_id),
                JournalLine.account_id == account.id,
            )
        ).scalar_one()
        return str(line.id)


def _match(
    client: TestClient,
    reconciliation_id: str,
    *,
    version: int,
    bank_transaction_id: str,
    journal_line_id: str,
) -> Any:
    return client.post(
        f"/api/v1/reconciliations/{reconciliation_id}/match",
        json={"bank_transaction_id": bank_transaction_id, "journal_line_id": journal_line_id},
        headers=_headers(version),
    )


# ---------------------------------------------------------------------------
# R2R-35: statement import
# ---------------------------------------------------------------------------


def test_R2R_35_statement_import_is_idempotent(
    admin_client: TestClient, ledger_session: Session
) -> None:
    bank_id = _main_bank_id(admin_client)
    content = (
        "Date,Amount,Reference,External_ID,Balance,Description,Extra\n"
        "2026-01-05,100.00,R1,EXT1,1000.00,Opening receipt,ignored\n"
        "05/01/2026,-25.50,R2,,974.50,Payment,\n"
    )
    first = _import_ok(admin_client, bank_id, content)
    assert first == {"imported": 2, "duplicates": 0, "rejected": 0, "errors": []}

    # Same file again under a fresh idempotency key: every row dedupes.
    second = _import_ok(admin_client, bank_id, content)
    assert second["imported"] == 0
    assert second["duplicates"] == 2
    assert second["rejected"] == 0

    overlapping = (
        "date,amount,reference,external_id,balance\n"
        "2026-01-06,999.00,OTHER,EXT1,1.00\n"
        "2026-01-05,100.00,R1,EXT1,1000.00\n"
        "2026-01-07,50.00,R3,,1024.50\n"
        "2026-01-08,0,RZERO,,1024.50\n"
        "2026-01-07,50.00,R3,,1024.50\n"
    )
    third = _import_ok(admin_client, bank_id, overlapping)
    # EXT1 with a different reference still dedupes on external_id; the
    # repeated R3 line dedupes in-file; the zero row rejects per-row.
    assert third["imported"] == 1
    assert third["duplicates"] == 3
    assert third["rejected"] == 1
    assert third["errors"][0]["row"] == 5
    assert third["errors"][0]["column"] == "amount"

    pair_content = (
        "date,debit,credit,reference\n"
        "2026-01-09,10.00,,D1\n"
        "2026-01-09,,20.00,C1\n"
        "2026-01-10,5.00,5.00,Z1\n"
    )
    pair = _import_ok(admin_client, bank_id, pair_content)
    assert pair["imported"] == 2
    assert pair["rejected"] == 1
    assert pair["errors"][0]["column"] == "amount"
    by_reference = _bank_txns_by_reference(admin_client, bank_id)
    assert _dec(by_reference["D1"]["amount"]) == Decimal("-10.00")  # debit = money out
    assert _dec(by_reference["C1"]["amount"]) == Decimal("20.00")  # credit = money in
    assert _dec(by_reference["R2"]["amount"]) == Decimal("-25.50")  # DD/MM/YYYY parsed
    assert _dec(by_reference["R1"]["statement_balance"]) == Decimal("1000.00")

    bad_header = _import_statement(admin_client, bank_id, "date,foo\n2026-01-01,1.00\n")
    assert bad_header.status_code == 422, bad_header.text
    details = bad_header.json()["error"]["details"]
    assert "amount" in details["expected_columns"]

    duplicate_header = _import_statement(
        admin_client, bank_id, "Date,DATE,Amount\n2026-01-01,2026-01-01,1.00\n"
    )
    assert duplicate_header.status_code == 422, duplicate_header.text

    both_shapes = _import_statement(
        admin_client,
        bank_id,
        "date,amount,debit,credit\n2026-01-01,1.00,,1.00\n",
    )
    assert both_shapes.status_code == 422, both_shapes.text

    # Coordinator pin: importing onto an inactive bank account is refused.
    gl_id = _make_gl_account(ledger_session, "1190", "Import Test Bank GL")
    bank = _create_bank(admin_client, gl_account_id=gl_id, name="Import Test Bank")
    deactivated = admin_client.patch(
        f"/api/v1/bank-accounts/{bank['id']}",
        json={"is_active": False},
        headers=_headers(bank["version"]),
    )
    assert deactivated.status_code == 200, deactivated.text
    inactive = _import_statement(admin_client, bank["id"], content)
    assert inactive.status_code == 422, inactive.text
    assert inactive.json()["error"]["details"]["reason"] == "inactive_bank_account"


# ---------------------------------------------------------------------------
# R2R-36: matching tiers
# ---------------------------------------------------------------------------


def test_R2R_36_exact_then_fuzzy_then_manual_matching(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, ledger_session)
    base = _base_date(ledger_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="REC-R36-1")
    bank_id = _main_bank_id(admin_client)
    payment = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "60.00",
            allocations=[alloc(inv["id"], "60.00")],
            bank_account_id=bank_id,
            document_date=base.isoformat(),
        ),
    )
    payment_date = date.fromisoformat(str(payment["accounting_date"]))
    assert payment_date == base
    payment_line_id = _bank_line_for_journal(platform_engine, str(payment["journal_entry_id"]))

    _import_ok(
        admin_client,
        bank_id,
        "date,amount,reference,balance\n"
        f"{(payment_date - timedelta(days=2)).isoformat()},-50.00,MANUAL1,-50.00\n"
        f"{(payment_date - timedelta(days=1)).isoformat()},-59.99,FUZZ1,-109.99\n"
        f"{payment_date.isoformat()},-60.00,PAY60,-169.99\n",
    )
    by_reference = _bank_txns_by_reference(admin_client, bank_id)
    recon = _create_reconciliation(admin_client, bank_id, payment_date)
    version = int(recon["version"])
    assert _dec(recon["statement_closing_balance"]) == Decimal("-169.99")

    gl_1100 = _account_id(ledger_session, "1100")
    _fuzzy_journal, fuzzy_line_id = _post_bank_journal(
        ledger_session,
        signed_amount=Decimal("-59.99"),
        accounting_date=payment_date,
        gl_account_id=gl_1100,
        description="Fuzzy bank journal",
    )
    _manual_journal, manual_line_id = _post_bank_journal(
        ledger_session,
        signed_amount=Decimal("-80.00"),
        accounting_date=payment_date,
        gl_account_id=gl_1100,
        description="Manual bank journal",
    )

    suggestions = admin_client.get(
        f"/api/v1/reconciliations/{recon['id']}/suggestions",
        params={"bank_transaction_id": by_reference["PAY60"]["id"]},
    )
    assert suggestions.status_code == 200, suggestions.text
    body = suggestions.json()
    assert [row["journal_line_id"] for row in body["exact"]] == [payment_line_id]
    assert _dec(body["exact"][0]["signed_amount"]) == Decimal("-60.00")
    assert _dec(body["exact"][0]["amount_diff"]) == Decimal("0.00")
    assert body["exact"][0]["date_diff_days"] == 0
    assert [row["journal_line_id"] for row in body["fuzzy"]] == [fuzzy_line_id]
    assert _dec(body["fuzzy"][0]["amount_diff"]) == Decimal("0.01")
    assert body["fuzzy"][0]["date_diff_days"] == 0

    candidates = admin_client.get(
        f"/api/v1/reconciliations/{recon['id']}/candidates",
        params={"bank_transaction_id": by_reference["MANUAL1"]["id"], "page": 1, "page_size": 100},
    )
    assert candidates.status_code == 200, candidates.text
    candidate_ids = [row["journal_line_id"] for row in candidates.json()["data"]]
    assert manual_line_id in candidate_ids
    assert payment_line_id in candidate_ids

    exact_match = _match(
        admin_client,
        recon["id"],
        version=version,
        bank_transaction_id=by_reference["PAY60"]["id"],
        journal_line_id=payment_line_id,
    )
    assert exact_match.status_code == 201, exact_match.text
    assert exact_match.json()["match_type"] == "EXACT"
    version = _etag_version(exact_match)

    fuzzy_match = _match(
        admin_client,
        recon["id"],
        version=version,
        bank_transaction_id=by_reference["FUZZ1"]["id"],
        journal_line_id=fuzzy_line_id,
    )
    assert fuzzy_match.status_code == 201, fuzzy_match.text
    assert fuzzy_match.json()["match_type"] == "FUZZY"
    version = _etag_version(fuzzy_match)

    manual_match = _match(
        admin_client,
        recon["id"],
        version=version,
        bank_transaction_id=by_reference["MANUAL1"]["id"],
        journal_line_id=manual_line_id,
    )
    assert manual_match.status_code == 201, manual_match.text
    assert manual_match.json()["match_type"] == "MANUAL"
    assert _dec(manual_match.json()["amount_diff"]) == Decimal("-30.00")


# ---------------------------------------------------------------------------
# R2R-36: finalised locking, closing figures, next opening
# ---------------------------------------------------------------------------


def test_R2R_36_finalised_reconciliation_is_locked(
    admin_client: TestClient, ledger_session: Session
) -> None:
    base = _base_date(ledger_session)
    bank_id = _main_bank_id(admin_client)
    gl_1100 = _account_id(ledger_session, "1100")
    dates = [base - timedelta(days=offset) for offset in (3, 2, 1, 0)]
    _import_ok(
        admin_client,
        bank_id,
        "date,amount,reference,balance\n"
        f"{dates[0].isoformat()},100.00,L1,100.00\n"
        f"{dates[1].isoformat()},-30.00,L2,70.00\n"
        f"{dates[2].isoformat()},-10.00,L3,60.00\n"
        f"{dates[3].isoformat()},999.00,L4,1059.00\n",
    )
    by_reference = _bank_txns_by_reference(admin_client, bank_id)
    _journal, journal_line_id = _post_bank_journal(
        ledger_session,
        signed_amount=Decimal("100.00"),
        accounting_date=dates[0],
        gl_account_id=gl_1100,
        description="Receipt journal",
    )
    _journal2, other_line_id = _post_bank_journal(
        ledger_session,
        signed_amount=Decimal("-30.00"),
        accounting_date=dates[1],
        gl_account_id=gl_1100,
        description="Payment journal",
    )

    recon = _create_reconciliation(admin_client, bank_id, base)
    version = int(recon["version"])
    duplicate = admin_client.post(
        "/api/v1/reconciliations",
        json={"bank_account_id": bank_id, "as_at_date": base.isoformat()},
        headers=idempotency_headers(),
    )
    assert duplicate.status_code == 409, duplicate.text

    matched = _match(
        admin_client,
        recon["id"],
        version=version,
        bank_transaction_id=by_reference["L1"]["id"],
        journal_line_id=journal_line_id,
    )
    assert matched.status_code == 201, matched.text
    version = _etag_version(matched)

    charged = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/bank-transactions/{by_reference['L3']['id']}/post-charge",
        json={"kind": "CHARGE"},
        headers=_headers(version),
    )
    assert charged.status_code == 201, charged.text
    version = _etag_version(charged)

    excluded = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/exclude",
        json={
            "bank_transaction_id": by_reference["L4"]["id"],
            "reason": "Duplicate statement feed.",
        },
        headers=_headers(version),
    )
    assert excluded.status_code == 201, excluded.text
    version = _etag_version(excluded)

    before = _detail(admin_client, recon["id"])
    # Opening 0 + matched L1 (+100) + CHARGE L3 (-10); L2 unmatched and the
    # EXCLUDED L4 do not count.
    assert _dec(before["closing_current"]) == Decimal("90.00")
    assert _dec(before["statement_closing_balance"]) == Decimal("1059.00")
    assert _dec(before["difference_current"]) == Decimal("969.00")
    lines = {row["reference"]: row for row in before["lines"]}
    assert lines["L1"]["state"] == "MATCHED"
    assert lines["L3"]["state"] == "CHARGE"
    assert lines["L4"]["state"] == "EXCLUDED"
    assert lines["L2"]["state"] == "UNMATCHED"

    finalised = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/finalise",
        headers=_headers(version),
    )
    assert finalised.status_code == 200, finalised.text
    finalised_body = finalised.json()
    assert finalised_body["status"] == "FINALISED"
    assert _dec(finalised_body["closing_balance"]) == Decimal("90.00")
    assert _dec(finalised_body["difference"]) == Decimal("969.00")
    version = _etag_version(finalised)

    locked_attempts = [
        _match(
            admin_client,
            recon["id"],
            version=version,
            bank_transaction_id=by_reference["L2"]["id"],
            journal_line_id=other_line_id,
        ),
        admin_client.post(
            f"/api/v1/reconciliations/{recon['id']}/unmatch",
            json={"bank_transaction_id": by_reference["L1"]["id"]},
            headers=_headers(version),
        ),
        admin_client.post(
            f"/api/v1/reconciliations/{recon['id']}/exclude",
            json={"bank_transaction_id": by_reference["L2"]["id"], "reason": "too late"},
            headers=_headers(version),
        ),
        admin_client.post(
            f"/api/v1/reconciliations/{recon['id']}/bank-transactions/{by_reference['L2']['id']}/post-charge",
            json={"kind": "CHARGE"},
            headers=_headers(version),
        ),
    ]
    for attempt in locked_attempts:
        assert attempt.status_code == 409, attempt.text
        assert attempt.json()["error"]["details"]["reason"] == "reconciliation_finalised"

    next_recon = _create_reconciliation(admin_client, bank_id, base + timedelta(days=1))
    assert _dec(next_recon["opening_balance"]) == Decimal("90.00")


# ---------------------------------------------------------------------------
# R2R-36: double matching and manual flows
# ---------------------------------------------------------------------------


def test_R2R_36_line_cannot_be_matched_twice(
    admin_client: TestClient, ledger_session: Session
) -> None:
    base = _base_date(ledger_session)
    bank_id = _main_bank_id(admin_client)
    gl_1100 = _account_id(ledger_session, "1100")
    _import_ok(
        admin_client,
        bank_id,
        f"date,amount,reference\n{base.isoformat()},100.00,AA\n{base.isoformat()},100.00,BB\n",
    )
    by_reference = _bank_txns_by_reference(admin_client, bank_id)
    _j1, line1 = _post_bank_journal(
        ledger_session,
        signed_amount=Decimal("100.00"),
        accounting_date=base,
        gl_account_id=gl_1100,
        description="First journal",
    )
    _j2, line2 = _post_bank_journal(
        ledger_session,
        signed_amount=Decimal("100.00"),
        accounting_date=base,
        gl_account_id=gl_1100,
        description="Second journal",
    )
    recon = _create_reconciliation(admin_client, bank_id, base)
    version = int(recon["version"])
    matched = _match(
        admin_client,
        recon["id"],
        version=version,
        bank_transaction_id=by_reference["AA"]["id"],
        journal_line_id=line1,
    )
    assert matched.status_code == 201, matched.text
    version = _etag_version(matched)

    same_bank_line = _match(
        admin_client,
        recon["id"],
        version=version,
        bank_transaction_id=by_reference["AA"]["id"],
        journal_line_id=line2,
    )
    assert same_bank_line.status_code == 409, same_bank_line.text
    assert same_bank_line.json()["error"]["details"]["reason"] == "bank_transaction_already_matched"

    same_journal_line = _match(
        admin_client,
        recon["id"],
        version=version,
        bank_transaction_id=by_reference["BB"]["id"],
        journal_line_id=line1,
    )
    assert same_journal_line.status_code == 409, same_journal_line.text
    assert same_journal_line.json()["error"]["details"]["reason"] == "journal_line_already_matched"


def test_R2R_36_manual_match_and_unmatch(admin_client: TestClient, ledger_session: Session) -> None:
    base = _base_date(ledger_session)
    bank_id = _main_bank_id(admin_client)
    gl_1100 = _account_id(ledger_session, "1100")
    _import_ok(
        admin_client,
        bank_id,
        f"date,amount,reference\n{base.isoformat()},77.00,M77\n{base.isoformat()},5.00,M5\n",
    )
    by_reference = _bank_txns_by_reference(admin_client, bank_id)
    _journal, journal_line_id = _post_bank_journal(
        ledger_session,
        signed_amount=Decimal("77.00"),
        accounting_date=base - timedelta(days=5),
        gl_account_id=gl_1100,
        description="Old receipt journal",
    )
    recon = _create_reconciliation(admin_client, bank_id, base)
    version = int(recon["version"])

    matched = _match(
        admin_client,
        recon["id"],
        version=version,
        bank_transaction_id=by_reference["M77"]["id"],
        journal_line_id=journal_line_id,
    )
    assert matched.status_code == 201, matched.text
    assert matched.json()["match_type"] == "MANUAL"
    version = _etag_version(matched)

    unmatched = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/unmatch",
        json={"bank_transaction_id": by_reference["M77"]["id"]},
        headers=_headers(version),
    )
    assert unmatched.status_code == 200, unmatched.text
    assert unmatched.json()["state"] == "UNMATCHED"
    version = _etag_version(unmatched)

    detail = _detail(admin_client, recon["id"])
    lines = {row["reference"]: row for row in detail["lines"]}
    assert lines["M77"]["state"] == "UNMATCHED"
    assert lines["M77"]["matched_session_id"] is None

    candidates = admin_client.get(
        f"/api/v1/reconciliations/{recon['id']}/candidates",
        params={"page": 1, "page_size": 100},
    )
    assert candidates.status_code == 200, candidates.text
    assert journal_line_id in [row["journal_line_id"] for row in candidates.json()["data"]]

    blank_reason = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/exclude",
        json={"bank_transaction_id": by_reference["M77"]["id"], "reason": "   "},
        headers=_headers(version),
    )
    assert blank_reason.status_code == 422, blank_reason.text
    assert blank_reason.json()["error"]["details"]["field"] == "reason"

    excluded = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/exclude",
        json={
            "bank_transaction_id": by_reference["M5"]["id"],
            "reason": "Internal transfer, not a receipt.",
        },
        headers=_headers(version),
    )
    assert excluded.status_code == 201, excluded.text
    assert excluded.json()["match_type"] == "EXCLUDED"
    version = _etag_version(excluded)

    detail = _detail(admin_client, recon["id"])
    lines = {row["reference"]: row for row in detail["lines"]}
    assert lines["M5"]["state"] == "EXCLUDED"

    unexcluded = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/unexclude",
        json={"bank_transaction_id": by_reference["M5"]["id"]},
        headers=_headers(version),
    )
    assert unexcluded.status_code == 200, unexcluded.text
    assert unexcluded.json()["state"] == "UNMATCHED"


def test_R2R_36_reconciled_state_derived_from_finalised_matches(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    base = _base_date(ledger_session)
    bank_id = _main_bank_id(admin_client)
    gl_1100 = _account_id(ledger_session, "1100")
    _import_ok(
        admin_client,
        bank_id,
        f"date,amount,reference,balance\n{base.isoformat()},40.00,DERIVED1,40.00\n",
    )
    by_reference = _bank_txns_by_reference(admin_client, bank_id)
    _journal, journal_line_id = _post_bank_journal(
        ledger_session,
        signed_amount=Decimal("40.00"),
        accounting_date=base,
        gl_account_id=gl_1100,
        description="Derived state journal",
    )

    def line_snapshot() -> tuple[Decimal, Decimal, uuid.UUID, str | None, uuid.UUID]:
        with Session(platform_engine) as session:
            line = session.get(JournalLine, uuid.UUID(journal_line_id))
            assert line is not None
            return (
                _dec(line.debit),
                _dec(line.credit),
                line.account_id,
                line.description,
                line.journal_entry_id,
            )

    before_snapshot = line_snapshot()
    recon = _create_reconciliation(admin_client, bank_id, base)
    matched = _match(
        admin_client,
        recon["id"],
        version=int(recon["version"]),
        bank_transaction_id=by_reference["DERIVED1"]["id"],
        journal_line_id=journal_line_id,
    )
    assert matched.status_code == 201, matched.text

    open_detail = _detail(admin_client, recon["id"])
    open_line = open_detail["lines"][0]
    assert open_line["reference"] == "DERIVED1"
    assert open_line["state"] == "MATCHED"
    assert open_line["matched_finalised"] is False
    assert open_line["matched_session_id"] == recon["id"]

    finalised = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/finalise",
        headers=_headers(_etag_version(matched)),
    )
    assert finalised.status_code == 200, finalised.text

    final_detail = _detail(admin_client, recon["id"])
    final_line = final_detail["lines"][0]
    assert final_line["state"] == "MATCHED"
    assert final_line["matched_finalised"] is True

    listing = admin_client.get(
        "/api/v1/bank-transactions",
        params={"bank_account_id": bank_id, "state": "MATCHED", "page": 1, "page_size": 100},
    )
    assert listing.status_code == 200, listing.text
    rows = {row["reference"]: row for row in listing.json()["data"]}
    assert rows["DERIVED1"]["matched_finalised"] is True

    unmatched_listing = admin_client.get(
        "/api/v1/bank-transactions",
        params={"bank_account_id": bank_id, "state": "UNMATCHED", "page": 1, "page_size": 100},
    )
    assert unmatched_listing.status_code == 200, unmatched_listing.text
    assert "DERIVED1" not in {row["reference"] for row in unmatched_listing.json()["data"]}

    # Derivation never writes back onto the journal line itself.
    assert line_snapshot() == before_snapshot


# ---------------------------------------------------------------------------
# R2R-37: bank charges posted or excluded
# ---------------------------------------------------------------------------


def test_R2R_37_bank_charge_is_posted_or_excluded(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    base = _base_date(ledger_session)
    bank_id = _main_bank_id(admin_client)
    _import_ok(
        admin_client,
        bank_id,
        "date,amount,reference\n"
        f"{base.isoformat()},-12.50,FEE1\n"
        f"{base.isoformat()},3.25,INT1\n"
        f"{base.isoformat()},50.00,WRONG1\n"
        f"{base.isoformat()},-2.00,NEG1\n"
        f"{base.isoformat()},-1.00,EXCL1\n",
    )
    by_reference = _bank_txns_by_reference(admin_client, bank_id)
    recon = _create_reconciliation(admin_client, bank_id, base)
    version = int(recon["version"])

    charged = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/bank-transactions/{by_reference['FEE1']['id']}/post-charge",
        json={"kind": "CHARGE"},
        headers=_headers(version),
    )
    assert charged.status_code == 201, charged.text
    charge_body = charged.json()
    assert charge_body["account_code"] == "5170"
    assert charge_body["match"]["match_type"] == "CHARGE"
    lines = journal_map(platform_engine, str(charge_body["journal_entry_id"]))
    assert lines["5170"] == (Decimal("12.50"), Decimal("0.00"))  # Dr bank charges
    assert lines["1100"] == (Decimal("0.00"), Decimal("12.50"))  # Cr bank GL
    assert journal_dates(platform_engine, str(charge_body["journal_entry_id"])) == (base, base)
    version = _etag_version(charged)

    interest = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/bank-transactions/{by_reference['INT1']['id']}/post-charge",
        json={"kind": "INTEREST_RECEIVED"},
        headers=_headers(version),
    )
    assert interest.status_code == 201, interest.text
    interest_body = interest.json()
    assert interest_body["account_code"] == "4110"
    lines = journal_map(platform_engine, str(interest_body["journal_entry_id"]))
    assert lines["1100"] == (Decimal("3.25"), Decimal("0.00"))  # Dr bank GL
    assert lines["4110"] == (Decimal("0.00"), Decimal("3.25"))  # Cr interest income
    version = _etag_version(interest)

    wrong_sign = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/bank-transactions/{by_reference['WRONG1']['id']}/post-charge",
        json={"kind": "CHARGE"},
        headers=_headers(version),
    )
    assert wrong_sign.status_code == 422, wrong_sign.text
    assert wrong_sign.json()["error"]["details"]["reason"] == "sign_mismatch"

    wrong_sign_income = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/bank-transactions/{by_reference['NEG1']['id']}/post-charge",
        json={"kind": "INTEREST_RECEIVED"},
        headers=_headers(version),
    )
    assert wrong_sign_income.status_code == 422, wrong_sign_income.text

    revenue_account = str(_account_id(ledger_session, "4100"))
    wrong_type = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/bank-transactions/{by_reference['NEG1']['id']}/post-charge",
        json={"kind": "CHARGE", "account_id": revenue_account},
        headers=_headers(version),
    )
    assert wrong_type.status_code == 422, wrong_type.text

    # A CHARGE match cannot be unmatched — charge journals are immutable.
    unmatch_charge = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/unmatch",
        json={"bank_transaction_id": by_reference["FEE1"]["id"]},
        headers=_headers(version),
    )
    assert unmatch_charge.status_code == 422, unmatch_charge.text
    assert unmatch_charge.json()["error"]["details"]["reason"] == "charge_match_immutable"

    no_reason = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/exclude",
        json={"bank_transaction_id": by_reference["EXCL1"]["id"], "reason": "  "},
        headers=_headers(version),
    )
    assert no_reason.status_code == 422, no_reason.text

    # Explicit expense override posts to the supplied account.
    override_gl = Account(
        code="5199",
        name="Statement Fees",
        account_type="EXPENSE",
        is_header=False,
        is_control=False,
        is_system=False,
        is_active=True,
        created_by="test",
        updated_by="test",
    )
    ledger_session.add(override_gl)
    ledger_session.commit()
    overridden = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/bank-transactions/{by_reference['NEG1']['id']}/post-charge",
        json={"kind": "CHARGE", "account_id": str(override_gl.id)},
        headers=_headers(version),
    )
    assert overridden.status_code == 201, overridden.text
    assert overridden.json()["account_code"] == "5199"
    version = _etag_version(overridden)

    detail = _detail(admin_client, recon["id"])
    lines_by_reference = {row["reference"]: row for row in detail["lines"]}
    assert lines_by_reference["FEE1"]["state"] == "CHARGE"
    assert lines_by_reference["INT1"]["state"] == "CHARGE"
    assert lines_by_reference["NEG1"]["state"] == "CHARGE"
    assert lines_by_reference["EXCL1"]["state"] == "UNMATCHED"


# ---------------------------------------------------------------------------
# Permissions
# ---------------------------------------------------------------------------


def test_R2R_36_reconciliation_permissions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    base = _base_date(ledger_session)
    bank_id = _main_bank_id(admin_client)
    gl_1100 = _account_id(ledger_session, "1100")
    _import_ok(
        admin_client,
        bank_id,
        f"date,amount,reference\n{base.isoformat()},9.00,PERM1\n",
    )
    by_reference = _bank_txns_by_reference(admin_client, bank_id)
    _journal, journal_line_id = _post_bank_journal(
        ledger_session,
        signed_amount=Decimal("9.00"),
        accounting_date=base,
        gl_account_id=gl_1100,
        description="Permission journal",
    )
    recon = _create_reconciliation(admin_client, bank_id, base)
    version = int(recon["version"])

    create_user(
        ledger_session,
        login="reconviewer13",
        password=PASSWORD,
        permission_codes=["accounting:reconciliation:view"],
    )
    sign_in(admin_client, platform_engine, "reconviewer13", PASSWORD)
    viewed = admin_client.get(f"/api/v1/reconciliations/{recon['id']}")
    assert viewed.status_code == 200, viewed.text

    denied_import = _import_statement(
        admin_client, bank_id, f"date,amount,reference\n{base.isoformat()},1.00,NOPE\n"
    )
    assert denied_import.status_code == 403, denied_import.text
    assert (
        denied_import.json()["error"]["details"]["required_scope"]
        == "accounting:reconciliation:run"
    )

    denied_match = _match(
        admin_client,
        recon["id"],
        version=version,
        bank_transaction_id=by_reference["PERM1"]["id"],
        journal_line_id=journal_line_id,
    )
    assert denied_match.status_code == 403, denied_match.text
    assert (
        denied_match.json()["error"]["details"]["required_scope"] == "accounting:reconciliation:run"
    )

    create_user(
        ledger_session,
        login="reconrunner13",
        password=PASSWORD,
        permission_codes=["accounting:reconciliation:view", "accounting:reconciliation:run"],
    )
    sign_in(admin_client, platform_engine, "reconrunner13", PASSWORD)
    denied_finalise = admin_client.post(
        f"/api/v1/reconciliations/{recon['id']}/finalise",
        headers=_headers(version),
    )
    assert denied_finalise.status_code == 403, denied_finalise.text
    assert (
        denied_finalise.json()["error"]["details"]["required_scope"]
        == "accounting:reconciliation:finalise"
    )
