"""Document charges tests (X-28, P2P-25, O2C-37, P2I-35, feature 06C).

No document aggregates exist yet (features 09/10/11/15/16/17 own the typed
document-charge tables), so calculation, snapshotting, override and
billed-once behaviour are asserted at the service layer, and the P2P-25 /
O2C-37 posting tests assert the resolved account through
``DocumentChargeService.resolve_charge_account`` — the seam those invoice
aggregates will post through (the GLD-05 precedent from 06A).
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, UnprocessableError
from app.domains.catalog.models import Product
from app.domains.charges.calculation import ChargeCalculationService
from app.domains.charges.document import DocumentChargeService
from app.domains.charges.models import (
    ChargeDefinition,
    DocumentChargeMixin,
    document_charge_table_args,
)
from app.domains.charges.service import ChargeDefinitionService
from app.domains.finance.ledger.determination import AccountDeterminationService
from app.domains.finance.ledger.models import Account, VatCode
from app.domains.finance.ledger.service import AccountService, VatRateService
from app.domains.identity.policy import ROLE_PERMISSION_BUNDLES
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_product,
    create_product_category,
    create_product_type,
    create_uom,
    ensure_product_type,
    idempotency_headers,
)

TODAY = date.today()


def _definition(session: Session, **kwargs: object) -> ChargeDefinition:
    defaults: dict[str, object] = {
        "code": "CHG-1",
        "side": "SALES",
        "basis": "FLAT",
        "applies_per": "ORDER",
        "rate": Decimal("10.0000"),
        "account_role": "SALES_REVENUE",
    }
    defaults.update(kwargs)
    definition = ChargeDefinitionService(session).create(actor="test", **defaults)  # type: ignore[arg-type]
    session.commit()
    return definition


def _account(session: Session, code: str) -> Account:
    account = AccountService(session).get_by_code(code)
    assert account is not None, code
    return account


def _make_account(session: Session, code: str, account_type: str) -> Account:
    account = AccountService(session).create(
        actor="test", code=code, name=f"Account {code}", account_type=account_type
    )
    session.commit()
    return account


def _masters(
    admin_client: TestClient,
    *,
    sku: str = "SKU-CHG-1",
    type_code: str = "STANDARD",
    suffix: str = "1",
    **product_overrides: object,
) -> dict[str, str]:
    uom = create_uom(admin_client, code=f"EA-CHG{suffix}")
    category = create_product_category(admin_client, code=f"CHGCAT{suffix}")
    product_type = ensure_product_type(admin_client, code=type_code)
    product = create_product(
        admin_client,
        uom_id=uom["id"],
        sku=sku,
        category_code=category["code"],
        type_code=product_type["code"],
        **product_overrides,
    )
    return {"uom_id": uom["id"], "product_id": product["id"]}


def _product(session: Session, product_id: str) -> Product:
    product = session.get(Product, uuid.UUID(product_id))
    assert product is not None
    return product


def _vat(
    session: Session,
    *,
    code: str = "CHGVAT",
    applies_to: str = "SALES",
    rate_pct: str = "20.0000",
    valid_from: date = date(2026, 1, 1),
) -> VatCode:
    vat_code = VatRateService(session).create(
        actor="test", code=code, name=f"VAT {code}", category="standard", applies_to=applies_to
    )
    VatRateService(session).create_rate(
        actor="test",
        vat_code_id=vat_code.id,
        rate_pct=Decimal(rate_pct),
        valid_from=valid_from,
    )
    session.commit()
    return vat_code


def _rule(session: Session, **kwargs: object) -> None:
    AccountDeterminationService(session).create_rule(actor="test", **kwargs)  # type: ignore[arg-type]
    session.commit()


def _api_definition(admin_client: TestClient, **overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "code": "CHG-API",
        "side": "PURCHASE",
        "basis": "FLAT",
        "applies_per": "ORDER",
        "rate": "12.5000",
        "account_role": "FREIGHT_IN",
    }
    payload.update(overrides)
    response = admin_client.post(
        "/api/v1/charge-definitions", json=payload, headers=idempotency_headers()
    )
    assert response.status_code == 201, response.text
    body: dict[str, object] = response.json()
    return body


# ---------------------------------------------------------------------------
# X-28: basis calculation
# ---------------------------------------------------------------------------


def test_X_28_flat_charge_uses_rate(ledger_session: Session, admin_client: TestClient) -> None:
    ids = _masters(admin_client)
    flat = _definition(ledger_session, code="CHG-FLAT", rate=Decimal("10.0050"))
    service = ChargeCalculationService(ledger_session)
    result = service.calculate(flat, [{"product_id": ids["product_id"], "quantity": Decimal("99")}])
    assert result.basis_quantity == Decimal("1.0000")
    # 10.005 rounds half-up to 10.01 (banker's rounding would give 10.00).
    assert result.amount == Decimal("10.01")

    zero = _definition(ledger_session, code="CHG-FLAT-Z", rate=Decimal("0"))
    assert service.calculate(zero, []).amount == Decimal("0.00")


def test_X_28_weight_charge_uses_quantity_times_unit_weight(
    ledger_session: Session, admin_client: TestClient
) -> None:
    # Net and gross differ on purpose: WEIGHT charges on gross weight (the
    # shipped weight; migration 0014 split legacy unit_weight_kg into both).
    ids = _masters(
        admin_client, net_weight_kg="1.000", gross_weight_kg="2.500", unit_volume_m3="0.010"
    )
    weighted = _definition(
        ledger_session,
        code="CHG-WGT",
        basis="WEIGHT",
        applies_per="SHIPMENT",
        rate=Decimal("1.2500"),
    )
    service = ChargeCalculationService(ledger_session)
    result = service.calculate(
        weighted, [{"product_id": ids["product_id"], "quantity": Decimal("4")}]
    )
    assert result.basis_quantity == Decimal("10.0000")  # 4 x 2.500 gross kg
    assert result.amount == Decimal("12.50")

    # Half-up rounding at the amount: basis 1.000 x rate 1.005 -> 1.01.
    light_ids = _masters(
        admin_client,
        sku="SKU-CHG-LIGHT",
        suffix="2",
        net_weight_kg="1.000",
        gross_weight_kg="1.000",
    )
    penny = _definition(
        ledger_session,
        code="CHG-WGT-R",
        basis="WEIGHT",
        applies_per="SHIPMENT",
        rate=Decimal("1.0050"),
    )
    rounded = service.calculate(
        penny, [{"product_id": light_ids["product_id"], "quantity": Decimal("1")}]
    )
    assert rounded.basis_quantity == Decimal("1.0000")
    assert rounded.amount == Decimal("1.01")


def test_X_28_volume_charge_uses_quantity_times_unit_volume(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, unit_volume_m3="0.250", gross_weight_kg="1.000")
    bulky = _definition(
        ledger_session,
        code="CHG-VOL",
        basis="VOLUME",
        applies_per="SHIPMENT",
        rate=Decimal("3.0000"),
    )
    service = ChargeCalculationService(ledger_session)
    result = service.calculate(
        bulky, [{"product": _product(ledger_session, ids["product_id"]), "quantity": Decimal("8")}]
    )
    assert result.basis_quantity == Decimal("2.0000")  # 8 x 0.250 m3
    assert result.amount == Decimal("6.00")

    penny_ids = _masters(admin_client, sku="SKU-CHG-VOL1", suffix="3", unit_volume_m3="1.000")
    penny = _definition(
        ledger_session,
        code="CHG-VOL-R",
        basis="VOLUME",
        applies_per="SHIPMENT",
        rate=Decimal("2.5050"),
    )
    rounded = service.calculate(
        penny, [{"product_id": penny_ids["product_id"], "quantity": Decimal("1")}]
    )
    assert rounded.amount == Decimal("2.51")  # 2.505 half-up


def test_X_28_non_stock_lines_are_excluded_from_basis(
    ledger_session: Session, admin_client: TestClient
) -> None:
    stock = _masters(admin_client, gross_weight_kg="2.000", suffix="4")
    service_type = create_product_type(admin_client, code="SERVICE")
    service_product = create_product(
        admin_client,
        uom_id=stock["uom_id"],
        sku="SKU-CHG-SVC",
        type_code=service_type["code"],
        gross_weight_kg="9.000",
    )
    charge_type = create_product_type(admin_client, code="charge")
    ledger_session.expire_all()
    charge_product = create_product(
        admin_client,
        uom_id=stock["uom_id"],
        sku="SKU-CHG-FEE",
        type_code=charge_type["code"],
        gross_weight_kg="9.000",
    )
    ledger_session.expire_all()
    weighted = _definition(
        ledger_session,
        code="CHG-EXCL",
        basis="WEIGHT",
        applies_per="SHIPMENT",
        rate=Decimal("1.0000"),
    )
    lines = [
        {"product_id": stock["product_id"], "quantity": Decimal("2")},
        {"product_id": service_product["id"], "quantity": Decimal("10")},
        {"product_id": charge_product["id"], "quantity": Decimal("10")},
        {"product_id": stock["product_id"], "quantity": Decimal("100"), "is_stock": False},
    ]
    service = ChargeCalculationService(ledger_session)
    result = service.calculate(weighted, lines)
    assert result.basis_quantity == Decimal("4.0000")  # only the 2 stocked units
    assert result.amount == Decimal("4.00")

    # FLAT is 1 even when every line is non-stock.
    flat = _definition(ledger_session, code="CHG-EXCL-F", rate=Decimal("7.5000"))
    assert service.calculate(flat, lines[1:]).basis_quantity == Decimal("1.0000")


def test_X_28_fulfilment_charge_recalculates_on_fulfilled_quantity(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, gross_weight_kg="2.000", suffix="5")
    shipment_charge = _definition(
        ledger_session,
        code="CHG-FULF",
        basis="WEIGHT",
        applies_per="SHIPMENT",
        rate=Decimal("2.0000"),
    )
    lines = [{"product_id": ids["product_id"], "quantity": Decimal("10")}]
    service = DocumentChargeService(ledger_session)
    ordered = service.snapshot(shipment_charge, lines, document_date=TODAY)
    assert ordered.basis_quantity == Decimal("20.0000")
    assert ordered.amount == Decimal("40.00")

    # Short-pick: only 4 of 10 shipped, keyed by line index.
    picked = service.snapshot(
        shipment_charge,
        lines,
        {0: Decimal("4")},
        document_date=TODAY,
        source_fulfilment_type="SHIPMENT",
        source_fulfilment_id="shipment-1",
    )
    assert picked.basis_quantity == Decimal("8.0000")
    assert picked.amount == Decimal("16.00")
    assert picked.source_fulfilment_type == "SHIPMENT"
    assert picked.source_fulfilment_id == "shipment-1"

    # The same recalculation keyed by product id.
    by_product = service.snapshot(
        shipment_charge,
        lines,
        {uuid.UUID(ids["product_id"]): Decimal("3")},
        document_date=TODAY,
    )
    assert by_product.basis_quantity == Decimal("6.0000")
    assert by_product.amount == Decimal("12.00")

    with pytest.raises(UnprocessableError):
        service.snapshot(
            shipment_charge,
            lines,
            document_date=TODAY,
            source_fulfilment_type="ORDER",
            source_fulfilment_id="x",
        )


def test_X_28_order_charge_is_billed_once(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, suffix="6", gross_weight_kg="1.000")
    order_charge = _definition(ledger_session, code="CHG-ONCE", rate=Decimal("25.0000"))
    shipment_charge = _definition(
        ledger_session,
        code="CHG-ONCE-S",
        basis="WEIGHT",
        applies_per="SHIPMENT",
        rate=Decimal("1.0000"),
    )
    lines = [{"product_id": ids["product_id"], "quantity": Decimal("1")}]
    service = DocumentChargeService(ledger_session)
    order_snapshot = service.snapshot(order_charge, lines, document_date=TODAY)
    shipment_snapshot = service.snapshot(shipment_charge, lines, document_date=TODAY)

    # First invoice bills the order charge; fulfilment charges never appear here.
    assert service.billable_order_charges([order_snapshot, shipment_snapshot], set()) == [
        order_snapshot
    ]
    assert order_snapshot.charge_definition_id is not None
    billed: set[uuid.UUID | str] = {order_snapshot.charge_definition_id}
    assert service.billable_order_charges([order_snapshot], billed) == []
    # An invoice copy carrying the source order-charge id is likewise spent.
    invoice_copy = service.snapshot(
        order_charge,
        lines,
        document_date=TODAY,
        source_charge_id=uuid.uuid4(),
    )
    assert invoice_copy.source_charge_id is not None
    assert service.billable_order_charges([invoice_copy], {invoice_copy.source_charge_id}) == []
    assert service.billable_order_charges([invoice_copy], set()) == [invoice_copy]


def test_X_28_charge_carries_own_vat(ledger_session: Session, admin_client: TestClient) -> None:
    ids = _masters(admin_client, suffix="7")
    vat_code = _vat(ledger_session)
    definition = _definition(
        ledger_session, code="CHG-VAT", rate=Decimal("100.0000"), vat_code_id=vat_code.id
    )
    lines = [{"product_id": ids["product_id"], "quantity": Decimal("1")}]
    service = DocumentChargeService(ledger_session)
    snapshot = service.snapshot(definition, lines, document_date=date(2026, 6, 1))
    assert snapshot.vat_code_id == vat_code.id
    assert snapshot.vat_rate_pct == Decimal("20.0000")
    assert snapshot.amount == Decimal("100.00")
    assert snapshot.vat_amount == Decimal("20.00")
    assert snapshot.gross_amount == Decimal("120.00")

    # Direction is re-checked at snapshot: flipping the VAT code to
    # PURCHASE-only after the definition was created blocks the snapshot.
    vat_code.applies_to = "PURCHASE"
    ledger_session.commit()
    with pytest.raises(UnprocessableError) as excinfo:
        service.snapshot(definition, lines, document_date=date(2026, 6, 1))
    assert (excinfo.value.details or {})["field"] == "vat_code_id"


def test_X_28_charge_override_requires_reason(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, suffix="8")
    definition = _definition(ledger_session, code="CHG-OVR", rate=Decimal("10.0000"))
    lines = [{"product_id": ids["product_id"], "quantity": Decimal("1")}]
    service = DocumentChargeService(ledger_session)
    snapshot = service.snapshot(definition, lines, document_date=TODAY)

    with pytest.raises(UnprocessableError) as excinfo:
        service.override(snapshot, amount=Decimal("5.0000"), reason="   ", actor="test")
    assert (excinfo.value.details or {})["field"] == "override_reason"
    with pytest.raises(UnprocessableError):
        service.override(snapshot, amount=Decimal("-1"), reason="neg", actor="test")
    ledger_session.rollback()

    overridden = service.override(
        snapshot, amount=Decimal("7.5000"), reason="agreed freight", actor="test"
    )
    ledger_session.commit()
    assert overridden.effective_amount == Decimal("7.5000")
    assert overridden.recalculation_locked is True
    assert overridden.override_by == "test"
    assert overridden.override_at is not None
    actions = set(ledger_session.execute(select(AuditEvent.action)).scalars().all())
    assert "charges.document_charge_overridden" in actions

    reset = service.reset_override(overridden, actor="test")
    ledger_session.commit()
    assert reset.effective_amount == reset.amount == Decimal("10.00")
    assert reset.recalculation_locked is False
    assert reset.override_reason is None


# ---------------------------------------------------------------------------
# X-28: definition lifecycle, validation, permissions
# ---------------------------------------------------------------------------


def test_X_28_charge_definition_shows_effective_account(
    ledger_session: Session, admin_client: TestClient
) -> None:
    created = _api_definition(admin_client)
    assert created["code"] == "CHG-API"
    # Issue 112 wires FREIGHT_IN to the seeded company default (5110).
    before = admin_client.get(f"/api/v1/charge-definitions/{created['id']}/effective-account")
    assert before.status_code == 200, before.text
    assert before.json()["source"] == "COMPANY_DEFAULT"
    assert before.json()["account_id"] == str(_account(ledger_session, "5110").id)
    assert before.json()["code"] == "5110"

    expense = _make_account(ledger_session, "6150", "EXPENSE")
    _rule(
        ledger_session,
        transaction_type="PURCHASE_INVOICE",
        role="FREIGHT_IN",
        account_id=expense.id,
        charge_definition_id=uuid.UUID(str(created["id"])),
    )
    ledger_session.expire_all()
    shown = admin_client.get(f"/api/v1/charge-definitions/{created['id']}/effective-account")
    assert shown.status_code == 200, shown.text
    body = shown.json()
    assert body["account_id"] == str(expense.id)
    assert body["code"] == "6150"
    assert body["source"] == "RULE_CHARGE_DEFINITION"


def test_X_28_charge_definition_is_deactivated_not_deleted(
    ledger_session: Session, admin_client: TestClient
) -> None:
    definition = _definition(ledger_session, code="CHG-DEACT")
    deactivated = admin_client.post(
        f"/api/v1/charge-definitions/{definition.id}/deactivate",
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False

    still_there = admin_client.get(f"/api/v1/charge-definitions/{definition.id}")
    assert still_there.status_code == 200, still_there.text
    assert still_there.json()["is_active"] is False

    deleted = admin_client.delete(f"/api/v1/charge-definitions/{definition.id}")
    assert deleted.status_code == 405, deleted.text

    ledger_session.expire_all()
    with pytest.raises(UnprocessableError):
        DocumentChargeService(ledger_session).snapshot(
            _definition_get(ledger_session, definition.id), [], document_date=TODAY
        )


def _definition_get(session: Session, definition_id: uuid.UUID) -> ChargeDefinition:
    definition = ChargeDefinitionService(session).get(definition_id)
    session.expire_all()
    return definition


def test_X_28_side_basis_applies_and_role_combinations_are_validated(
    ledger_session: Session, admin_client: TestClient
) -> None:
    service = ChargeDefinitionService(ledger_session)
    base = {
        "actor": "test",
        "code": "CHG-X",
        "side": "SALES",
        "basis": "FLAT",
        "applies_per": "ORDER",
        "rate": Decimal("1.0000"),
        "account_role": "SALES_REVENUE",
    }
    with pytest.raises(UnprocessableError) as applies_exc:
        service.create(**{**base, "applies_per": "RECEIPT"})  # type: ignore[arg-type]
    assert (applies_exc.value.details or {})["field"] == "applies_per"
    ledger_session.rollback()
    with pytest.raises(UnprocessableError) as role_exc:
        service.create(**{**base, "account_role": "FREIGHT_IN"})  # type: ignore[arg-type]
    assert (role_exc.value.details or {})["field"] == "account_role"
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.create(**{**base, "side": "PURCHASE", "applies_per": "SHIPMENT"})  # type: ignore[arg-type]
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.create(**{**base, "side": "PURCHASE", "account_role": "SALES_REVENUE"})  # type: ignore[arg-type]
    ledger_session.rollback()
    with pytest.raises(UnprocessableError) as rate_exc:
        service.create(**{**base, "rate": Decimal("-0.0100")})  # type: ignore[arg-type]
    assert (rate_exc.value.details or {})["field"] == "rate"
    ledger_session.rollback()

    # HTTP mirrors the service: mismatched combination is a 422 naming the field.
    bad = admin_client.post(
        "/api/v1/charge-definitions",
        json={
            "code": "CHG-BADCOMBO",
            "side": "SALES",
            "basis": "WEIGHT",
            "applies_per": "RECEIPT",
            "rate": "1.0000",
            "account_role": "SALES_REVENUE",
        },
        headers=idempotency_headers(),
    )
    assert bad.status_code == 422, bad.text
    assert bad.json()["error"]["details"]["field"] == "applies_per"


def test_X_28_duplicate_code_conflicts_and_code_is_immutable(
    ledger_session: Session, admin_client: TestClient
) -> None:
    created = _api_definition(admin_client, code="CHG-DUP")
    duplicate = admin_client.post(
        "/api/v1/charge-definitions",
        json={
            "code": "CHG-DUP",
            "side": "PURCHASE",
            "basis": "FLAT",
            "applies_per": "ORDER",
            "rate": "1.0000",
            "account_role": "FREIGHT_IN",
        },
        headers=idempotency_headers(),
    )
    assert duplicate.status_code == 409, duplicate.text

    with pytest.raises(ConflictError):
        ChargeDefinitionService(ledger_session).create(
            actor="test",
            code="chg-dup",
            side="SALES",
            basis="FLAT",
            applies_per="ORDER",
            rate=Decimal("1.0000"),
            account_role="SALES_REVENUE",
        )
    ledger_session.rollback()

    ledger_session.expire_all()
    definition = ChargeDefinitionService(ledger_session).get(uuid.UUID(str(created["id"])))
    headers = {**idempotency_headers(), "If-Match": f'"{definition.version}"'}
    renamed = admin_client.patch(
        f"/api/v1/charge-definitions/{created['id']}",
        json={"code": "CHG-OTHER"},
        headers=headers,
    )
    assert renamed.status_code == 422, renamed.text
    assert renamed.json()["error"]["details"]["field"] == "code"

    # Echoing the same code back is accepted and bumps the version.
    ledger_session.expire_all()
    definition = ChargeDefinitionService(ledger_session).get(uuid.UUID(str(created["id"])))
    headers = {**idempotency_headers(), "If-Match": f'"{definition.version}"'}
    echoed = admin_client.patch(
        f"/api/v1/charge-definitions/{created['id']}",
        json={"code": "CHG-DUP", "rate": "13.0000"},
        headers=headers,
    )
    assert echoed.status_code == 200, echoed.text
    assert echoed.json()["version"] == definition.version + 1


def test_X_28_inactive_vat_and_effective_dates_are_validated(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, suffix="9")
    service = ChargeDefinitionService(ledger_session)

    # Inactive and direction-mismatched VAT codes are refused at creation.
    inactive_vat = _vat(ledger_session, code="CHGINACT", applies_to="BOTH")
    inactive_vat.is_active = False
    ledger_session.commit()
    with pytest.raises(UnprocessableError) as inactive_exc:
        service.create(
            actor="test",
            code="CHG-VATIN",
            side="SALES",
            basis="FLAT",
            applies_per="ORDER",
            rate=Decimal("1.0000"),
            account_role="SALES_REVENUE",
            vat_code_id=inactive_vat.id,
        )
    assert (inactive_exc.value.details or {})["field"] == "vat_code_id"
    ledger_session.rollback()

    sales_only = _vat(ledger_session, code="CHGSALES", applies_to="SALES")
    with pytest.raises(UnprocessableError):
        service.create(
            actor="test",
            code="CHG-VATDIR",
            side="PURCHASE",
            basis="FLAT",
            applies_per="ORDER",
            rate=Decimal("1.0000"),
            account_role="PURCHASE_EXPENSE",
            vat_code_id=sales_only.id,
        )
    ledger_session.rollback()

    not_yet = _definition(
        ledger_session,
        code="CHG-FUTURE",
        valid_from=date(2999, 1, 1),
    )
    lines = [{"product_id": ids["product_id"], "quantity": Decimal("1")}]
    documents = DocumentChargeService(ledger_session)
    with pytest.raises(UnprocessableError) as future_exc:
        documents.snapshot(not_yet, lines, document_date=TODAY)
    assert (future_exc.value.details or {})["field"] == "document_date"

    expired = _definition(ledger_session, code="CHG-PAST", valid_to=date(2000, 1, 1))
    with pytest.raises(UnprocessableError):
        documents.snapshot(expired, lines, document_date=TODAY)

    with pytest.raises(UnprocessableError) as validity_exc:
        service.create(
            actor="test",
            code="CHG-DATES",
            side="SALES",
            basis="FLAT",
            applies_per="ORDER",
            rate=Decimal("1.0000"),
            account_role="SALES_REVENUE",
            valid_from=date(2026, 2, 1),
            valid_to=date(2026, 1, 1),
        )
    assert (validity_exc.value.details or {})["field"] == "valid_to"
    ledger_session.rollback()

    with pytest.raises(UnprocessableError):
        documents.snapshot(expired, lines, document_date=TODAY, line_number=0)


def test_X_28_definition_routes_require_permissions(
    ledger_session: Session,
    admin_client: TestClient,
    platform_engine: Engine,
) -> None:
    # Bundles: FINANCE edits, SUPERVISOR and OPERATIONS view (06C wiring).
    assert "charges:definition:edit" in ROLE_PERMISSION_BUNDLES["FINANCE"]
    assert "charges:definition:view" in ROLE_PERMISSION_BUNDLES["FINANCE"]
    assert "charges:definition:view" in ROLE_PERMISSION_BUNDLES["SUPERVISOR"]
    assert "charges:definition:view" in ROLE_PERMISSION_BUNDLES["OPERATIONS"]
    assert "charges:definition:edit" not in ROLE_PERMISSION_BUNDLES["OPERATIONS"]
    assert "charges:override" not in ROLE_PERMISSION_BUNDLES["FINANCE"]

    create_user(
        ledger_session,
        login="charge-ops",
        password="password-123456",
        role_codes=["OPERATIONS"],
    )
    sign_in(admin_client, platform_engine, "charge-ops", "password-123456")
    listed = admin_client.get("/api/v1/charge-definitions")
    assert listed.status_code == 200, listed.text
    denied = admin_client.post(
        "/api/v1/charge-definitions",
        json={
            "code": "CHG-DENIED",
            "side": "SALES",
            "basis": "FLAT",
            "applies_per": "ORDER",
            "rate": "1.0000",
            "account_role": "SALES_REVENUE",
        },
        headers=idempotency_headers(),
    )
    assert denied.status_code == 403, denied.text

    create_user(
        ledger_session,
        login="charge-viewer",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    sign_in(admin_client, platform_engine, "charge-viewer", "password-123456")
    denied_list = admin_client.get("/api/v1/charge-definitions")
    assert denied_list.status_code == 403, denied_list.text


def test_X_28_list_filters_and_not_found(ledger_session: Session, admin_client: TestClient) -> None:
    _definition(ledger_session, code="CHG-LIST-A")
    _definition(
        ledger_session,
        code="CHG-LIST-B",
        side="PURCHASE",
        basis="WEIGHT",
        applies_per="RECEIPT",
        account_role="FREIGHT_IN",
    )
    listed = admin_client.get("/api/v1/charge-definitions", params={"side": "PURCHASE"})
    assert listed.status_code == 200, listed.text
    assert listed.json()["pagination"]["total"] == 1
    assert listed.json()["data"][0]["code"] == "CHG-LIST-B"

    searched = admin_client.get("/api/v1/charge-definitions", params={"filter": "basis:WEIGHT"})
    assert searched.status_code == 200, searched.text
    assert searched.json()["pagination"]["total"] == 1

    missing = admin_client.get(f"/api/v1/charge-definitions/{uuid.uuid4()}")
    assert missing.status_code == 404, missing.text


# ---------------------------------------------------------------------------
# P2P-25 / O2C-37: posting accounts (resolution layer, pre-aggregate)
# ---------------------------------------------------------------------------


def test_P2P_25_purchase_charge_posts_to_expense_not_inventory(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, suffix="10")
    purchase_charge = _definition(
        ledger_session,
        code="CHG-P2P",
        side="PURCHASE",
        applies_per="ORDER",
        rate=Decimal("40.0000"),
        account_role="PURCHASE_EXPENSE",
    )
    expense = _make_account(ledger_session, "6160", "EXPENSE")
    _rule(
        ledger_session,
        transaction_type="GENERIC",
        role="PURCHASE_EXPENSE",
        account_id=expense.id,
        charge_definition_id=purchase_charge.id,
    )
    ledger_session.expire_all()
    # No purchase-invoice aggregate exists yet (feature 11): the posting seam
    # DocumentChargeService.resolve_charge_account is what it will call, and
    # it must never land on the inventory account (1300).
    resolved = DocumentChargeService(ledger_session).resolve_charge_account(purchase_charge)
    assert resolved.account is not None
    assert resolved.account.id == expense.id
    assert resolved.account.account_type == "EXPENSE"
    assert resolved.account.id != _account(ledger_session, "1300").id

    snapshot = DocumentChargeService(ledger_session).snapshot(
        purchase_charge,
        [{"product_id": ids["product_id"], "quantity": Decimal("1")}],
        document_date=TODAY,
    )
    assert snapshot.resolved_account_id == expense.id
    assert snapshot.determination_rule_id is not None


def test_O2C_37_sales_charge_posts_to_income_not_cogs(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, suffix="11")
    sales_charge = _definition(
        ledger_session, code="CHG-O2C", rate=Decimal("40.0000"), account_role="SALES_REVENUE"
    )
    income = _make_account(ledger_session, "4410", "REVENUE")
    _rule(
        ledger_session,
        transaction_type="GENERIC",
        role="SALES_REVENUE",
        account_id=income.id,
        charge_definition_id=sales_charge.id,
    )
    ledger_session.expire_all()
    # No sales-invoice aggregate exists yet (feature 17): resolution through
    # the shared helper proves the charge posts to income, never COGS (5100).
    resolved = DocumentChargeService(ledger_session).resolve_charge_account(sales_charge)
    assert resolved.account is not None
    assert resolved.account.id == income.id
    assert resolved.account.account_type == "REVENUE"
    assert resolved.account.id != _account(ledger_session, "5100").id
    assert resolved.account.id != _account(ledger_session, "1300").id

    snapshot = DocumentChargeService(ledger_session).snapshot(
        sales_charge,
        [{"product_id": ids["product_id"], "quantity": Decimal("1")}],
        document_date=TODAY,
    )
    assert snapshot.resolved_account_id == income.id


# ---------------------------------------------------------------------------
# P2I-35: product weight/volume required
# ---------------------------------------------------------------------------


def test_P2I_35_weight_charge_requires_product_weight(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(
        admin_client, sku="SKU-CHG-NOWGT", suffix="12", net_weight_kg="0", gross_weight_kg="0"
    )
    weighted = _definition(
        ledger_session,
        code="CHG-NOWGT",
        basis="WEIGHT",
        applies_per="SHIPMENT",
        rate=Decimal("1.0000"),
    )
    with pytest.raises(UnprocessableError) as excinfo:
        ChargeCalculationService(ledger_session).calculate(
            weighted, [{"product_id": ids["product_id"], "quantity": Decimal("1")}]
        )
    assert "SKU-CHG-NOWGT" in str(excinfo.value)
    assert (excinfo.value.details or {})["product_sku"] == "SKU-CHG-NOWGT"
    assert (excinfo.value.details or {})["field"] == "basis"


def test_P2I_35_volume_charge_requires_product_volume(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, sku="SKU-CHG-NOVOL", suffix="13", unit_volume_m3="0")
    bulky = _definition(
        ledger_session,
        code="CHG-NOVOL",
        basis="VOLUME",
        applies_per="RECEIPT",
        side="PURCHASE",
        account_role="FREIGHT_IN",
        rate=Decimal("1.0000"),
    )
    with pytest.raises(UnprocessableError) as excinfo:
        ChargeCalculationService(ledger_session).calculate(
            bulky, [{"product_id": ids["product_id"], "quantity": Decimal("2")}]
        )
    assert "SKU-CHG-NOVOL" in str(excinfo.value)
    assert (excinfo.value.details or {})["basis"] == "VOLUME"


# ---------------------------------------------------------------------------
# Calculation input shapes (stub lines, no DB products)
# ---------------------------------------------------------------------------


def test_X_28_calculation_accepts_mapping_and_object_lines() -> None:
    service = ChargeCalculationService()
    weighted = SimpleNamespace(basis="WEIGHT", rate=Decimal("2.0000"))
    stock_product = SimpleNamespace(
        id=uuid.uuid4(),
        sku="STUB-1",
        gross_weight_kg=Decimal("2.000"),
        type_code="STANDARD",
    )
    service_product = SimpleNamespace(
        id=uuid.uuid4(), sku="STUB-SVC", gross_weight_kg=Decimal("9.000"), type_code="service"
    )
    result = service.calculate(
        weighted,
        [
            {"product": stock_product, "quantity": Decimal("3")},
            SimpleNamespace(product=service_product, quantity=Decimal("10")),
            {
                "product": {
                    "sku": "STUB-2",
                    "unit_weight_kg": Decimal("1.000"),
                    "type_code": "STANDARD",
                },
                "stock_quantity": Decimal("2"),
            },
        ],
    )
    # 3 x 2.000 + 2 x 1.000 (legacy unit_weight_kg fallback); service excluded.
    assert result.basis_quantity == Decimal("8.0000")
    assert result.amount == Decimal("16.00")

    with pytest.raises(UnprocessableError):
        service.calculate(weighted, [{"quantity": Decimal("1")}])
    with pytest.raises(UnprocessableError):
        service.calculate(weighted, [{"product": stock_product, "quantity": Decimal("-1")}])
    with pytest.raises(UnprocessableError):
        service.calculate(
            weighted,
            [{"product": stock_product, "quantity": Decimal("1")}],
            {0: Decimal("-1")},
        )
    with pytest.raises(UnprocessableError):
        service.calculate(SimpleNamespace(basis="AREA", rate=Decimal("1")), [])
    with pytest.raises(UnprocessableError):
        service.calculate(SimpleNamespace(basis="WEIGHT", rate=Decimal("-1.0000")), [])
    with pytest.raises(UnprocessableError):
        ChargeCalculationService().calculate(
            weighted, [{"product_id": uuid.uuid4(), "quantity": Decimal("1")}]
        )


def test_X_28_calculation_edge_branches() -> None:
    service = ChargeCalculationService()
    weighted = SimpleNamespace(basis="WEIGHT", rate=Decimal("1.0000"))
    stock_product = SimpleNamespace(id="prod-1", sku="EDGE-1", gross_weight_kg=Decimal("2.000"))
    # Fulfilled override keyed by the string form of a string product id.
    by_string_id = service.calculate(
        weighted,
        [{"product": stock_product, "quantity": Decimal("9")}],
        {"prod-1": Decimal("2")},
    )
    assert by_string_id.basis_quantity == Decimal("4.0000")
    # Fulfilled override keyed by a uuid string.
    with_uuid = SimpleNamespace(id=uuid.uuid4(), sku="EDGE-2", gross_weight_kg=Decimal("1.000"))
    by_uuid_string = service.calculate(
        weighted,
        [{"product": with_uuid, "quantity": Decimal("9")}],
        {str(with_uuid.id): Decimal("3")},
    )
    assert by_uuid_string.basis_quantity == Decimal("3.0000")
    # A zero-quantity line contributes nothing and needs no weight.
    weightless = SimpleNamespace(sku="EDGE-0", gross_weight_kg=Decimal("0"))
    assert service.calculate(
        weighted, [{"product": weightless, "quantity": Decimal("0")}]
    ).amount == Decimal("0.00")
    # Line-level product_type string excludes the line.
    excluded = service.calculate(
        weighted,
        [
            {
                "product": stock_product,
                "product_type": "service",
                "quantity": Decimal("5"),
            }
        ],
    )
    assert excluded.basis_quantity == Decimal("0.0000")
    # A product_type object carrying a code excludes the line too.
    typed = SimpleNamespace(
        sku="EDGE-3",
        gross_weight_kg=Decimal("5.000"),
        product_type=SimpleNamespace(code="CHARGE"),
    )
    assert service.calculate(
        weighted, [{"product": typed, "quantity": Decimal("5")}]
    ).basis_quantity == Decimal("0.0000")
    # Non-decimal quantity, missing quantity, bad fulfilled keys, bad product.
    with pytest.raises(UnprocessableError):
        service.calculate(weighted, [{"product": stock_product, "quantity": "abc"}])
    with pytest.raises(UnprocessableError):
        service.calculate(weighted, [{"product": stock_product}])
    with pytest.raises(UnprocessableError):
        service.calculate(
            weighted,
            [{"product": stock_product, "quantity": Decimal("1")}],
            {True: Decimal("1")},
        )
    with pytest.raises(UnprocessableError):
        service.calculate(weighted, [{"product": "not-a-uuid", "quantity": Decimal("1")}])
    with pytest.raises(UnprocessableError) as excinfo:
        service.calculate(weighted, [{"product": 12345, "quantity": Decimal("1")}])
    assert "unknown product" in str(excinfo.value)


def test_X_28_service_validation_edge_branches(
    ledger_session: Session, admin_client: TestClient
) -> None:
    service = ChargeDefinitionService(ledger_session)
    base = {
        "actor": "test",
        "side": "SALES",
        "basis": "FLAT",
        "applies_per": "ORDER",
        "rate": Decimal("1.0000"),
        "account_role": "SALES_REVENUE",
    }
    with pytest.raises(UnprocessableError):
        service.create(code="  ", **base)  # type: ignore[arg-type]
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.create(code="X" * 31, **base)  # type: ignore[arg-type]
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.create(code="CHG-E1", **{**base, "side": "BOTH"})  # type: ignore[arg-type]
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.create(code="CHG-E2", **{**base, "basis": "AREA"})  # type: ignore[arg-type]
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.create(code="CHG-E3", **{**base, "applies_per": "DAILY"})  # type: ignore[arg-type]
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.create(code="CHG-E4", **{**base, "rate": "abc"})  # type: ignore[arg-type]
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.create(code="CHG-E5", **{**base, "vat_code_id": uuid.uuid4()})  # type: ignore[arg-type]
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.create(code="CHG-E6", description="x" * 501, **base)  # type: ignore[arg-type]
    ledger_session.rollback()

    definition = service.create(code="CHG-EDGE", description="   ", **base)  # type: ignore[arg-type]
    ledger_session.commit()
    assert definition.description is None
    # Updating without a code leaves the immutable-code check dormant.
    updated = service.update(actor="test", definition_id=definition.id, rate=Decimal("2.0000"))
    ledger_session.commit()
    assert updated.rate == Decimal("2.0000")

    # Deactivate accepts a correct If-Match header.
    second = _api_definition(admin_client, code="CHG-EDGE-2")
    deactivated = admin_client.post(
        f"/api/v1/charge-definitions/{second['id']}/deactivate",
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert deactivated.status_code == 200, deactivated.text

    # List search, query filters and filter terms.
    _definition(
        ledger_session, code="CHG-EDGE-VAT", vat_code_id=_vat(ledger_session, code="CHGEDGE").id
    )
    searched = admin_client.get("/api/v1/charge-definitions", params={"search": "EDGE-VAT"})
    assert searched.status_code == 200, searched.text
    assert searched.json()["pagination"]["total"] == 1
    queried = admin_client.get(
        "/api/v1/charge-definitions",
        params={
            "basis": "FLAT",
            "applies_per": "ORDER",
            "account_role": "SALES_REVENUE",
            "is_active": True,
        },
    )
    assert queried.status_code == 200, queried.text
    assert queried.json()["pagination"]["total"] >= 2
    filtered = admin_client.get(
        "/api/v1/charge-definitions",
        params={
            "filter": (
                "code:CHG-EDGE-VAT,side:SALES,applies_per:ORDER,"
                "account_role:SALES_REVENUE,is_active:true"
            )
        },
    )
    assert filtered.status_code == 200, filtered.text
    assert filtered.json()["pagination"]["total"] == 1
    vat_filtered = admin_client.get(
        "/api/v1/charge-definitions",
        params={"filter": f"vat_code_id:{_account_vat_id(ledger_session)}"},
    )
    assert vat_filtered.status_code == 200, vat_filtered.text
    assert vat_filtered.json()["pagination"]["total"] == 1


def _account_vat_id(session: Session) -> uuid.UUID:
    vat_code = session.execute(select(VatCode).where(VatCode.code == "CHGEDGE")).scalar_one()
    return vat_code.id


def test_X_28_document_and_mixin_edge_branches(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, suffix="14")
    definition = _definition(ledger_session, code="CHG-DOCEDGE")
    lines = [{"product_id": ids["product_id"], "quantity": Decimal("1")}]
    service = DocumentChargeService(ledger_session)
    snapshot = service.snapshot(definition, lines, document_date=TODAY)
    assert snapshot.vat_amount == Decimal("0.00")  # no VAT code on the definition
    assert snapshot.gross_amount == snapshot.amount

    with pytest.raises(UnprocessableError):
        service.override(snapshot, amount=Decimal("1.0000"), reason="x" * 256, actor="test")
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.override(snapshot, amount="abc", reason="bad amount", actor="test")
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        service.snapshot(
            definition,
            lines,
            document_date=TODAY,
            source_fulfilment_type="SHIPMENT",
            source_fulfilment_id=None,
        )

    # Unknown product id through a real session names the field.
    weighted = _definition(
        ledger_session, code="CHG-DOCEDGE-W", basis="WEIGHT", applies_per="SHIPMENT"
    )
    with pytest.raises(UnprocessableError):
        ChargeCalculationService(ledger_session).calculate(
            weighted, [{"product_id": uuid.uuid4(), "quantity": Decimal("1")}]
        )

    # The mixin properties and table-args helper, without a concrete table.
    class _Row(DocumentChargeMixin):
        pass

    row = _Row()
    row.amount = Decimal("10.0000")
    row.override_amount = None
    assert row.is_overridden is False
    assert row.effective_amount == Decimal("10.0000")
    row.override_amount = Decimal("4.0000")
    assert row.is_overridden is True
    assert row.effective_amount == Decimal("4.0000")
    args = document_charge_table_args("sample_charge")
    assert any("sample_charge_line_number_positive" in str(arg) for arg in args)


# ---------------------------------------------------------------------------
# X-28: calculate preview endpoint
# ---------------------------------------------------------------------------


def _calculate(admin_client: TestClient, payload: dict[str, object]) -> Any:
    return admin_client.post("/api/v1/charge-definitions/calculate", json=payload)


def test_X_28_calculate_preview_flat_with_vat_and_account(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, suffix="21")
    vat_code = _vat(ledger_session)
    definition = _definition(
        ledger_session, code="CHG-PREV-FLAT", rate=Decimal("12.5000"), vat_code_id=vat_code.id
    )
    income = _make_account(ledger_session, "4420", "REVENUE")
    _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
        account_id=income.id,
        charge_definition_id=definition.id,
    )
    ledger_session.expire_all()
    response = _calculate(
        admin_client,
        {
            "definition_id": str(definition.id),
            "document_date": "2026-06-01",
            "lines": [{"product_id": ids["product_id"], "quantity_stock": "5"}],
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["definition_id"] == str(definition.id)
    assert body["basis_quantity"] == "1.0000"
    assert body["amount"] == "12.50"
    assert body["vat_code_id"] == str(vat_code.id)
    assert body["vat_rate_pct"] == "20.0000"
    assert body["account_id"] == str(income.id)
    assert body["account_code"] == "4420"
    assert body["account_name"] == "Account 4420"
    assert body["account_role"] == "SALES_REVENUE"
    assert body["source"] == "RULE_CHARGE_DEFINITION"
    assert body["rule_id"] is not None
    assert body["trace"][0]["outcome"] == "SELECTED"


def test_X_28_calculate_preview_weight_with_fulfilled_quantities(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, suffix="22", gross_weight_kg="2.500", net_weight_kg="1.000")
    definition = _definition(
        ledger_session,
        code="CHG-PREV-WGT",
        basis="WEIGHT",
        applies_per="SHIPMENT",
        rate=Decimal("1.2500"),
    )
    ledger_session.expire_all()
    payload: dict[str, object] = {
        "definition_id": str(definition.id),
        "lines": [{"product_id": ids["product_id"], "quantity_stock": "4"}],
    }
    response = _calculate(admin_client, payload)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["basis_quantity"] == "10.0000"  # 4 x 2.500 gross kg
    assert body["amount"] == "12.50"
    assert body["vat_code_id"] is None
    assert body["vat_rate_pct"] is None
    # SALES_REVENUE company default resolves when no charge rule exists.
    assert body["account_code"] == "4100"
    assert body["source"] == "COMPANY_DEFAULT"

    # Fulfilled override by zero-based string line index recalculates.
    picked = _calculate(admin_client, {**payload, "fulfilled_quantities": {"0": "2"}})
    assert picked.status_code == 200, picked.text
    picked_body = picked.json()
    assert picked_body["basis_quantity"] == "5.0000"
    assert picked_body["amount"] == "6.25"

    for bad_key in ("x", "-1"):
        rejected = _calculate(admin_client, {**payload, "fulfilled_quantities": {bad_key: "1"}})
        assert rejected.status_code == 422, rejected.text
        assert rejected.json()["error"]["details"]["field"] == "fulfilled_quantities"


def test_X_28_calculate_preview_rejects_inactive_definition(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, suffix="23")
    inactive = _definition(ledger_session, code="CHG-PREV-IN")
    ChargeDefinitionService(ledger_session).deactivate(actor="test", definition_id=inactive.id)
    ledger_session.commit()
    ledger_session.expire_all()
    lines = [{"product_id": ids["product_id"], "quantity_stock": "1"}]

    missing = _calculate(admin_client, {"definition_id": str(uuid.uuid4()), "lines": lines})
    assert missing.status_code == 404, missing.text

    response = _calculate(admin_client, {"definition_id": str(inactive.id), "lines": lines})
    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"]["field"] == "charge_definition_id"

    future = _definition(ledger_session, code="CHG-PREV-FUT", valid_from=date(2999, 1, 1))
    ledger_session.expire_all()
    not_effective = _calculate(admin_client, {"definition_id": str(future.id), "lines": lines})
    assert not_effective.status_code == 422, not_effective.text
    assert not_effective.json()["error"]["details"]["field"] == "document_date"


def test_P2I_35_calculate_preview_requires_product_weight(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(
        admin_client, sku="SKU-PREV-NOWGT", suffix="24", net_weight_kg="0", gross_weight_kg="0"
    )
    definition = _definition(
        ledger_session,
        code="CHG-PREV-NOWGT",
        basis="WEIGHT",
        applies_per="SHIPMENT",
        rate=Decimal("1.0000"),
    )
    ledger_session.expire_all()
    response = _calculate(
        admin_client,
        {
            "definition_id": str(definition.id),
            "lines": [{"product_id": ids["product_id"], "quantity_stock": "1"}],
        },
    )
    assert response.status_code == 422, response.text
    details = response.json()["error"]["details"]
    assert details["field"] == "basis"
    assert details["product_sku"] == "SKU-PREV-NOWGT"


def test_X_28_calculate_preview_shows_seeded_default_account(
    ledger_session: Session, admin_client: TestClient
) -> None:
    ids = _masters(admin_client, suffix="25")
    definition = _definition(
        ledger_session,
        code="CHG-PREV-UNRES",
        side="PURCHASE",
        applies_per="RECEIPT",
        rate=Decimal("9.0000"),
        account_role="FREIGHT_IN",
    )
    ledger_session.expire_all()
    response = _calculate(
        admin_client,
        {
            "definition_id": str(definition.id),
            "lines": [{"product_id": ids["product_id"], "quantity_stock": "3"}],
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["amount"] == "9.00"
    # Issue 112: FREIGHT_IN previews resolve to the seeded default (5110).
    freight_in = _account(ledger_session, "5110")
    assert body["account_id"] == str(freight_in.id)
    assert body["account_code"] == "5110"
    assert body["account_name"] == freight_in.name
    assert body["account_role"] == "FREIGHT_IN"
    assert body["source"] == "COMPANY_DEFAULT"
    assert body["rule_id"] is not None


def test_X_28_calculate_preview_requires_view_permission(
    ledger_session: Session,
    admin_client: TestClient,
    platform_engine: Engine,
) -> None:
    ids = _masters(admin_client, suffix="26")
    definition = _definition(ledger_session, code="CHG-PREV-PERM")
    ledger_session.commit()
    create_user(
        ledger_session,
        login="charge-preview-viewer",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    sign_in(admin_client, platform_engine, "charge-preview-viewer", "password-123456")
    response = _calculate(
        admin_client,
        {
            "definition_id": str(definition.id),
            "lines": [{"product_id": ids["product_id"], "quantity_stock": "1"}],
        },
    )
    assert response.status_code == 403, response.text
