"""Company bank accounts and payment bank resolution tests (feature 13 chunk 1).

Covers R2R-30 (the payment's GL account comes from the selected bank
account: explicit pick, party default, then the generic BANK
determination fallback; an inactive chosen bank account or unusable GL
blocks posting with no silent fallback), the masked/reveal read rules
for company bank account numbers (view-without-reveal sees masked
values, reveal returns full values behind an audited privileged event,
reveal without the scope is denied), the permission catalogue grants,
and the seeded default bank account.
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.finance.ledger.models import Account
from app.domains.finance.ledger.service import FiscalCalendarService
from app.domains.identity.policy import (
    BREAK_GLASS_WITHHELD_PERMISSIONS,
    PERMISSION_CATALOGUE_VERSION,
    ROLE_PERMISSION_BUNDLES,
    SENSITIVE_PERMISSION_PREFIXES,
)
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_user, reauthenticate, sign_in
from app.tests.masterdata_helpers import create_customer, create_supplier, idempotency_headers
from app.tests.purchasing.test_payments_returns import (
    alloc,
    payment_method_id,
    payment_payload,
    post_payment,
    post_payment_ok,
    recorded_invoice,
)
from app.tests.purchasing.test_purchase_invoices import invoice_world, journal_map
from app.tests.purchasing.test_purchase_orders import PASSWORD, dec

BANK_SCOPES = {
    "accounting:bank:view",
    "accounting:bank:edit",
    "accounting:bank:reveal",
    "accounting:reconciliation:view",
    "accounting:reconciliation:run",
    "accounting:reconciliation:finalise",
}


def _account_id(session: Session, code: str) -> uuid.UUID:
    account = session.execute(select(Account).where(Account.code == code)).scalar_one()
    return account.id


def _make_gl_account(session: Session, code: str, name: str) -> str:
    session.add(
        Account(
            code=code,
            name=name,
            account_type="ASSET",
            is_header=False,
            is_control=False,
            is_system=False,
            is_active=True,
            created_by="test",
            updated_by="test",
        )
    )
    session.commit()
    return str(_account_id(session, code))


def _create_bank(
    client: TestClient,
    *,
    gl_account_id: str,
    name: str = "Second Bank",
    account_number: str = "12345678",
    sort_code: str = "01-02-03",
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/bank-accounts",
        json={
            "name": name,
            "gl_account_id": gl_account_id,
            "account_number": account_number,
            "sort_code": sort_code,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    return dict(response.json())


def _audit_row(engine: Engine, entity_id: str, action: str) -> AuditEvent | None:
    with Session(engine) as session:
        return (
            session.execute(
                select(AuditEvent)
                .where(AuditEvent.entity_id == entity_id, AuditEvent.action == action)
                .order_by(AuditEvent.id.desc())
            )
            .scalars()
            .first()
        )


def _generate_fiscal_year(session: Session) -> None:
    FiscalCalendarService(session).generate_fiscal_year(actor="system")
    session.commit()


# ---------------------------------------------------------------------------
# R2R-30: payment bank resolution
# ---------------------------------------------------------------------------


def test_R2R_30_payment_uses_selected_bank_account(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="BANK-R30-1")
    gl_id = _make_gl_account(ledger_session, "1110", "Second Bank GL")
    bank = _create_bank(admin_client, gl_account_id=gl_id)
    body = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "60.00",
            allocations=[alloc(inv["id"], "60.00")],
            bank_account_id=bank["id"],
        ),
    )
    assert body["bank_account_id"] == bank["id"]
    assert body["bank_gl_account_id"] == gl_id
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["1110"] == (Decimal("0.00"), Decimal("60.00"))  # Cr chosen bank GL
    assert lines["2100"] == (Decimal("60.00"), Decimal("0.00"))  # Dr AP
    assert "1100" not in lines
    audit = _audit_row(platform_engine, body["id"], "payment.posted")
    assert audit is not None and audit.after_values is not None
    assert audit.after_values["bank_account_id"] == bank["id"]
    assert audit.after_values["bank_account_source"] == "EXPLICIT"


def test_R2R_30_payment_defaults_from_supplier(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    _generate_fiscal_year(ledger_session)
    gl_id = _make_gl_account(ledger_session, "1110", "Second Bank GL")
    bank = _create_bank(admin_client, gl_account_id=gl_id)
    supplier = create_supplier(admin_client, code="SUP-BANKDEF", default_bank_account_id=bank["id"])
    assert supplier["default_bank_account_id"] == bank["id"]
    body = post_payment_ok(
        admin_client,
        payment_payload(admin_client, supplier["id"], "25.00", is_prepayment=True),
    )
    assert body["bank_account_id"] == bank["id"]
    assert body["bank_gl_account_id"] == gl_id
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["1110"] == (Decimal("0.00"), Decimal("25.00"))
    assert lines["2100"] == (Decimal("25.00"), Decimal("0.00"))
    audit = _audit_row(platform_engine, body["id"], "payment.posted")
    assert audit is not None and audit.after_values is not None
    assert audit.after_values["bank_account_source"] == "PARTY_DEFAULT"


def test_R2R_30_receipt_defaults_from_customer(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    _generate_fiscal_year(ledger_session)
    gl_id = _make_gl_account(ledger_session, "1110", "Second Bank GL")
    bank = _create_bank(admin_client, gl_account_id=gl_id)
    customer = create_customer(admin_client, code="CUS-BANKDEF", default_bank_account_id=bank["id"])
    assert customer["default_bank_account_id"] == bank["id"]
    response = admin_client.post(
        "/api/v1/payments",
        json={
            "payment_type": "RECEIPT",
            "customer_id": customer["id"],
            "payment_method_id": payment_method_id(admin_client),
            "amount": "30.00",
            "is_prepayment": True,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["bank_account_id"] == bank["id"]
    assert body["bank_gl_account_id"] == gl_id
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["1110"] == (Decimal("30.00"), Decimal("0.00"))  # Dr chosen bank GL
    assert lines["1200"] == (Decimal("0.00"), Decimal("30.00"))  # Cr AR
    audit = _audit_row(platform_engine, body["id"], "payment.receipt_posted")
    assert audit is not None and audit.after_values is not None
    assert audit.after_values["bank_account_source"] == "PARTY_DEFAULT"


def test_R2R_30_generic_fallback_without_bank_account(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    _generate_fiscal_year(ledger_session)
    supplier = create_supplier(admin_client, code="SUP-BANKNONE")
    assert supplier["default_bank_account_id"] is None
    body = post_payment_ok(
        admin_client,
        payment_payload(admin_client, supplier["id"], "25.00", is_prepayment=True),
    )
    # Today's behaviour via the generic BANK determination (system 1100).
    assert body["bank_account_id"] is None
    assert body["bank_gl_account_id"] == str(_account_id(ledger_session, "1100"))
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["1100"] == (Decimal("0.00"), Decimal("25.00"))
    audit = _audit_row(platform_engine, body["id"], "payment.posted")
    assert audit is not None and audit.after_values is not None
    assert audit.after_values["bank_account_id"] is None
    assert audit.after_values["bank_account_source"] == "DETERMINATION"


def test_R2R_30_inactive_bank_account_blocks_posting(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    _generate_fiscal_year(ledger_session)
    gl_id = _make_gl_account(ledger_session, "1110", "Second Bank GL")
    bank = _create_bank(admin_client, gl_account_id=gl_id)
    supplier = create_supplier(
        admin_client, code="SUP-BANKINACT", default_bank_account_id=bank["id"]
    )
    # Deactivate the bank account (gl_account_id immutable, is_active flips).
    deactivated = admin_client.patch(
        f"/api/v1/bank-accounts/{bank['id']}",
        json={"is_active": False},
        headers={**idempotency_headers(), "If-Match": f'"{bank["version"]}"'},
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False

    # Explicit pick of an inactive bank account blocks — no fallback.
    explicit = post_payment(
        admin_client,
        payment_payload(
            admin_client,
            supplier["id"],
            "25.00",
            is_prepayment=True,
            bank_account_id=bank["id"],
        ),
    )
    assert explicit.status_code == 422, explicit.text
    assert explicit.json()["error"]["details"]["reason"] == "inactive_bank_account"

    # The party-default path blocks the same way (no silent fallback).
    defaulted = post_payment(
        admin_client,
        payment_payload(admin_client, supplier["id"], "25.00", is_prepayment=True),
    )
    assert defaulted.status_code == 422, defaulted.text
    assert defaulted.json()["error"]["details"]["reason"] == "inactive_bank_account"

    # A missing (inactive) GL under an active bank account also blocks.
    gl2_id = _make_gl_account(ledger_session, "1120", "Third Bank GL")
    bank2 = _create_bank(admin_client, gl_account_id=gl2_id, name="Third Bank")
    with Session(platform_engine) as session:
        gl_row = session.get(Account, uuid.UUID(gl2_id))
        assert gl_row is not None
        gl_row.is_active = False
        session.commit()
    bad_gl = post_payment(
        admin_client,
        payment_payload(
            admin_client,
            supplier["id"],
            "25.00",
            is_prepayment=True,
            bank_account_id=bank2["id"],
        ),
    )
    assert bad_gl.status_code == 422, bad_gl.text
    assert bad_gl.json()["error"]["details"]["reason"] == "bank_gl_account_unusable"


# ---------------------------------------------------------------------------
# Masking, reveal and permissions
# ---------------------------------------------------------------------------


def test_bank_account_masked_without_reveal_and_reveal_audited(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    gl_id = _make_gl_account(ledger_session, "1110", "Second Bank GL")
    bank = _create_bank(admin_client, gl_account_id=gl_id)
    # The create response itself is masked.
    assert bank["account_number"] == "••••5678"
    assert bank["sort_code"] == "••••2-03"
    assert bank["has_full_details"] is False

    # A view-only (no reveal) non-admin user sees masked values everywhere.
    create_user(
        ledger_session,
        login="bankviewer13",
        password=PASSWORD,
        permission_codes=["accounting:bank:view"],
    )
    sign_in(admin_client, platform_engine, "bankviewer13", PASSWORD)
    listing = admin_client.get("/api/v1/bank-accounts")
    assert listing.status_code == 200, listing.text
    rows = {row["id"]: row for row in listing.json()["data"]}
    assert rows[bank["id"]]["account_number"] == "••••5678"
    assert rows[bank["id"]]["sort_code"] == "••••2-03"
    assert rows[bank["id"]]["has_full_details"] is False
    detail = admin_client.get(f"/api/v1/bank-accounts/{bank['id']}")
    assert detail.status_code == 200, detail.text
    assert detail.json()["account_number"] == "••••5678"
    assert detail.json()["has_full_details"] is False

    # Reveal without the reveal scope is denied.
    denied = admin_client.post(
        f"/api/v1/bank-accounts/{bank['id']}/reveal",
        json={},
        headers=idempotency_headers(),
    )
    assert denied.status_code == 403, denied.text
    assert denied.json()["error"]["details"]["required_scope"] == "accounting:bank:reveal"

    # A non-admin FINANCE user (reveal scope via the role bundle) reveals
    # full values behind a privileged audit row carrying masks only.
    create_user(
        ledger_session,
        login="bankfinance13",
        password=PASSWORD,
        role_codes=["FINANCE"],
    )
    sign_in(admin_client, platform_engine, "bankfinance13", PASSWORD)
    reauthenticate(admin_client, platform_engine, "bankfinance13", PASSWORD)
    revealed = admin_client.post(
        f"/api/v1/bank-accounts/{bank['id']}/reveal",
        json={},
        headers=idempotency_headers(),
    )
    assert revealed.status_code == 200, revealed.text
    revealed_body = revealed.json()
    assert revealed_body["account_number"] == "12345678"
    assert revealed_body["sort_code"] == "01-02-03"
    assert revealed_body["has_full_details"] is True

    audit = _audit_row(platform_engine, bank["id"], "finance.bank_account_details_revealed")
    assert audit is not None
    assert audit.privileged is True
    assert audit.actor == "bankfinance13"
    assert audit.after_values is not None
    assert audit.after_values["account_number"] == "••••5678"
    assert "12345678" not in str(audit.after_values)


def test_seeded_default_bank_account(admin_client: TestClient, ledger_session: Session) -> None:
    response = admin_client.get("/api/v1/bank-accounts")
    assert response.status_code == 200, response.text
    rows = {row["name"]: row for row in response.json()["data"]}
    main = rows["Main Bank Account"]
    assert main["gl_account_code"] == "1100"
    assert main["account_number"] is None
    assert main["sort_code"] is None
    assert dec(main["opening_balance"]) == Decimal("0")
    assert main["opening_balance_date"] is None
    assert main["is_active"] is True


def test_bank_account_create_validates_gl_and_gl_is_immutable(
    admin_client: TestClient, ledger_session: Session
) -> None:
    expense_gl = str(_account_id(ledger_session, "5100"))
    wrong_type = admin_client.post(
        "/api/v1/bank-accounts",
        json={"name": "Wrong Bank", "gl_account_id": expense_gl},
        headers=idempotency_headers(),
    )
    assert wrong_type.status_code == 422, wrong_type.text

    gl_id = _make_gl_account(ledger_session, "1110", "Second Bank GL")
    bank = _create_bank(admin_client, gl_account_id=gl_id)
    other_gl = _make_gl_account(ledger_session, "1120", "Third Bank GL")
    changed = admin_client.patch(
        f"/api/v1/bank-accounts/{bank['id']}",
        json={"gl_account_id": other_gl},
        headers={**idempotency_headers(), "If-Match": f'"{bank["version"]}"'},
    )
    assert changed.status_code == 422, changed.text
    assert changed.json()["error"]["details"]["field"] == "gl_account_id"


def test_bank_permission_catalogue_grants() -> None:
    assert PERMISSION_CATALOGUE_VERSION == "2026-12-13.13"
    assert ROLE_PERMISSION_BUNDLES["FINANCE"] >= BANK_SCOPES
    assert ROLE_PERMISSION_BUNDLES["VIEWER"] >= {
        "accounting:bank:view",
        "accounting:reconciliation:view",
    }
    assert "accounting:bank:view" in ROLE_PERMISSION_BUNDLES["OPERATIONS"]
    assert "accounting:bank:reveal" not in ROLE_PERMISSION_BUNDLES["OPERATIONS"]
    assert "accounting:bank:edit" not in ROLE_PERMISSION_BUNDLES["OPERATIONS"]
    assert "accounting:bank:reveal" in SENSITIVE_PERMISSION_PREFIXES
    assert "accounting:bank:reveal" in BREAK_GLASS_WITHHELD_PERMISSIONS
