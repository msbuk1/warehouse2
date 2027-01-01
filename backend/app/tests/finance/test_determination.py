"""GL account determination tests (GLD-01..GLD-12, feature 06A).

Feature 06C added the ``charge_definition_id`` dimension (weight 90, the
most specific): ``test_GLD_03_charge_definition_shows_effective_account``
and ``test_GLD_04_charge_definition_rule_beats_company_default`` at the end
of this file exercise it.

GLD-05 is asserted at the determination/journal layer because the invoice
aggregates land in features 11/17: resolving a customer's AR control,
stamping it on a posted journal, then changing the rule proves the snapshot
mechanic the invoice will use; distinct resolved controls per customer prove
the aging grouping key. GLD-08 is likewise asserted at the resolution layer:
non-stock lines resolve expense/revenue roles; the stock-step skipping itself
belongs to the receipt/shipment use cases (features 10/16).
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.charges.models import ChargeDefinition
from app.domains.charges.service import ChargeDefinitionService
from app.domains.finance.ledger.determination import (
    ROLE_METADATA,
    AccountDeterminationService,
    AmbiguousResolutionError,
    ResolutionContext,
    ResolvedAccount,
)
from app.domains.finance.ledger.models import Account, AccountDeterminationRule, JournalEntry
from app.domains.finance.ledger.service import (
    AccountService,
    FiscalCalendarService,
    JournalPostingService,
    VatRateService,
)
from app.domains.platform.models import AuditEvent
from app.tests.masterdata_helpers import (
    create_customer,
    create_customer_group,
    create_product,
    create_product_category,
    create_product_type,
    create_supplier,
    create_uom,
    create_warehouse,
    idempotency_headers,
)


def _account(session: Session, code: str) -> Account:
    account = AccountService(session).get_by_code(code)
    assert account is not None, code
    return account


def _make_account(
    session: Session,
    code: str,
    account_type: str,
    *,
    is_control: bool = False,
    is_header: bool = False,
    is_active: bool = True,
) -> Account:
    account = AccountService(session).create(
        actor="test",
        code=code,
        name=f"Account {code}",
        account_type=account_type,
        is_control=is_control,
        is_header=is_header,
        is_active=is_active,
    )
    session.commit()
    return account


def _masters(admin_client: TestClient) -> dict[str, str]:
    """Create one of each master record through the API; return their ids."""
    uom = create_uom(admin_client, code="EA-GLD")
    category = create_product_category(admin_client, code="GLDCAT")
    product_type = create_product_type(admin_client, code="GLDTYPE")
    product = create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-GLD-1",
        category_code=category["code"],
        type_code=product_type["code"],
    )
    warehouse = create_warehouse(admin_client, code="WH-GLD")
    group = create_customer_group(admin_client, code="GLDGROUP")
    customer = create_customer(admin_client, code="CUS-GLD", customer_group_id=group["id"])
    supplier = create_supplier(admin_client, code="SUP-GLD")
    return {
        "uom_id": uom["id"],
        "category_code": category["code"],
        "type_code": product_type["code"],
        "product_id": product["id"],
        "warehouse_id": warehouse["id"],
        "customer_group_id": group["id"],
        "customer_id": customer["id"],
        "supplier_id": supplier["id"],
    }


def _service(session: Session) -> AccountDeterminationService:
    return AccountDeterminationService(session)


def _rule(session: Session, **kwargs: object) -> AccountDeterminationRule:
    rule = _service(session).create_rule(actor="test", **kwargs)  # type: ignore[arg-type]
    session.commit()
    return rule


def _resolve(session: Session, **context: object) -> ResolvedAccount:
    return _service(session).resolve(ResolutionContext(**context))  # type: ignore[arg-type]


def _must_account(resolved: ResolvedAccount) -> Account:
    assert resolved.account is not None
    return resolved.account


def _generate_period(session: Session) -> None:
    today = date.today()
    FiscalCalendarService(session).generate_fiscal_year(today.month, actor="admin", today=today)
    session.commit()


def _post_with(session: Session, resolved: ResolvedAccount, debit_account: Account) -> JournalEntry:
    today = date.today()
    cash = _account(session, "1100")
    entry = JournalPostingService(session).post(
        "admin",
        [
            {"account_id": debit_account.id, "debit": Decimal("100"), "credit": Decimal("0")},
            {"account_id": cash.id, "debit": Decimal("0"), "credit": Decimal("100")},
        ],
        today,
        "GLD determination journal",
        today=today,
        allow_control=True,
        allow_system=True,
        determination=resolved,
    )
    session.commit()
    session.expire_all()
    return entry


# ---------------------------------------------------------------------------
# GLD-01 / GLD-09: posting stamps the resolved rule and trace
# ---------------------------------------------------------------------------


def test_GLD_01_posting_uses_account_determination_service(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    revenue = _make_account(ledger_session, "4290", "REVENUE")
    rule = _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
        account_id=revenue.id,
        product_id=uuid.UUID(ids["product_id"]),
    )
    resolved = _resolve(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
        product_id=uuid.UUID(ids["product_id"]),
    )
    assert _must_account(resolved).id == revenue.id
    assert resolved.rule is not None and resolved.rule.id == rule.id

    _generate_period(ledger_session)
    entry = _post_with(ledger_session, resolved, revenue)
    assert entry.determination_rule_id == rule.id
    trace = entry.determination_trace
    assert isinstance(trace, list)
    first_entry = trace[0]
    assert isinstance(first_entry, dict)
    assert first_entry["outcome"] == "SELECTED"
    assert first_entry["rule_id"] == str(rule.id)
    assert {line.account_id for line in entry.lines} == {
        revenue.id,
        _account(ledger_session, "1100").id,
    }


def test_GLD_09_rule_change_does_not_change_posted_journal(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    first = _make_account(ledger_session, "5119", "EXPENSE")
    second = _make_account(ledger_session, "5129", "EXPENSE")
    rule = _rule(
        ledger_session,
        transaction_type="SHIPMENT",
        role="COGS",
        account_id=first.id,
        product_id=uuid.UUID(ids["product_id"]),
    )
    resolved = _resolve(
        ledger_session,
        transaction_type="SHIPMENT",
        role="COGS",
        product_id=uuid.UUID(ids["product_id"]),
    )
    _generate_period(ledger_session)
    entry = _post_with(ledger_session, resolved, first)
    assert entry.determination_rule_id == rule.id

    _service(ledger_session).update_rule(actor="test", rule_id=rule.id, account_id=second.id)
    ledger_session.commit()
    ledger_session.expire_all()

    stored = JournalPostingService(ledger_session).get(entry.id)
    assert stored.determination_rule_id == rule.id
    assert first.id in {line.account_id for line in stored.lines}
    assert second.id not in {line.account_id for line in stored.lines}
    assert isinstance(stored.determination_trace, list)
    stored_first = stored.determination_trace[0]
    assert isinstance(stored_first, dict)
    assert stored_first["account_id"] == str(first.id)


# ---------------------------------------------------------------------------
# GLD-02: role account type / control enforcement + metadata coverage
# ---------------------------------------------------------------------------


def test_GLD_02_role_account_type_is_enforced(ledger_session: Session) -> None:
    expense = _account(ledger_session, "5100")
    with pytest.raises(UnprocessableError):
        _rule(
            ledger_session,
            transaction_type="GENERIC",
            role="INVENTORY",
            account_id=expense.id,
        )
    ledger_session.rollback()
    # INVENTORY requires a control account (seeded 1300 is control): the
    # non-control Cash at Bank account is refused for the role.
    cash = _account(ledger_session, "1100")
    with pytest.raises(UnprocessableError):
        _rule(
            ledger_session,
            transaction_type="GENERIC",
            role="INVENTORY",
            account_id=cash.id,
        )
    ledger_session.rollback()
    # A matching control ASSET account is accepted. An exact-type rule is
    # used because the seeded GENERIC company default already owns that scope.
    stock = _make_account(ledger_session, "1390", "ASSET", is_control=True)
    rule = _rule(
        ledger_session,
        transaction_type="GOODS_RECEIPT",
        role="INVENTORY",
        account_id=stock.id,
        priority=5,
    )
    assert rule is not None


def test_GLD_02_every_role_has_validated_metadata() -> None:
    assert set(ROLE_METADATA) == {
        "INVENTORY",
        "COGS",
        "SALES_REVENUE",
        "SALES_RETURNS",
        "PURCHASE_EXPENSE",
        "PURCHASE_RETURNS",
        "GRNI",
        "PURCHASE_PRICE_VARIANCE",
        "STOCK_ADJUSTMENT_EXPENSE",
        "AR_CONTROL",
        "AP_CONTROL",
        "VAT_OUTPUT",
        "VAT_INPUT",
        "VAT_CLEARING",
        "YEAR_END_CLEARING",
        "BANK_CHARGES",
        "BANK",
        "BANK_INTEREST_INCOME",
        "INTEREST",
        "WRITE_OFF",
        "FREIGHT_IN",
        "FREIGHT_OUT",
        # Feature 32 (32B): realised/unrealised exchange differences; both
        # carry validated metadata like every other role.
        "FX_REALISED",
        "FX_UNREALISED",
    }
    for metadata in ROLE_METADATA.values():
        assert metadata.account_types <= {"ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"}
        assert metadata.dimensions <= {
            "warehouse_id",
            "product_category_code",
            "product_id",
            "supplier_id",
            "customer_id",
            "customer_group_id",
            "country",
            "charge_definition_id",
        }
    # Seeded canonical accounts pin the control flags.
    assert ROLE_METADATA["INVENTORY"].requires_control is True
    assert ROLE_METADATA["AR_CONTROL"].requires_control is True
    assert ROLE_METADATA["AP_CONTROL"].requires_control is True
    assert ROLE_METADATA["GRNI"].requires_control is True
    assert ROLE_METADATA["VAT_OUTPUT"].requires_control is False
    assert ROLE_METADATA["VAT_INPUT"].requires_control is False
    assert ROLE_METADATA["YEAR_END_CLEARING"].account_types == frozenset({"EQUITY"})


# ---------------------------------------------------------------------------
# GLD-03: master record shows effective account + source (via /effective)
# ---------------------------------------------------------------------------


def test_GLD_03_master_record_shows_effective_account_and_source(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    stock_product = _make_account(ledger_session, "1329", "ASSET", is_control=True)
    stock_category = _make_account(ledger_session, "1330", "ASSET", is_control=True)
    stock_warehouse = _make_account(ledger_session, "1340", "ASSET", is_control=True)

    def effective(**params: str) -> dict[str, object]:
        query = {"role": "INVENTORY", "transaction_type": "GOODS_RECEIPT", **params}
        response = admin_client.get("/api/v1/account-determination/effective", params=query)
        assert response.status_code == 200, response.text
        body: dict[str, object] = response.json()
        return body

    # Company default before any record-level rule exists.
    seeded = effective(product_id=ids["product_id"])
    assert seeded["code"] == "1300"
    assert seeded["source"] == "COMPANY_DEFAULT"

    # Editing the account on the record writes a record-level rule.
    created = admin_client.post(
        "/api/v1/account-determination/rules",
        json={
            "transaction_type": "GOODS_RECEIPT",
            "role": "INVENTORY",
            "account_id": str(stock_product.id),
            "product_id": ids["product_id"],
        },
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    shown = effective(product_id=ids["product_id"])
    assert shown["account_id"] == str(stock_product.id)
    assert shown["source"] == "RULE_PRODUCT"

    # Inherited sources: category beats warehouse.
    _rule(
        ledger_session,
        transaction_type="GOODS_RECEIPT",
        role="INVENTORY",
        account_id=stock_category.id,
        product_category_code=ids["category_code"],
    )
    _rule(
        ledger_session,
        transaction_type="GOODS_RECEIPT",
        role="INVENTORY",
        account_id=stock_warehouse.id,
        warehouse_id=uuid.UUID(ids["warehouse_id"]),
    )
    other_product = create_product(
        admin_client,
        uom_id=ids["uom_id"],
        sku="SKU-GLD-2",
        category_code=ids["category_code"],
        type_code=ids["type_code"],
    )
    inherited = effective(product_id=other_product["id"], warehouse_id=ids["warehouse_id"])
    assert inherited["account_id"] == str(stock_category.id)
    assert inherited["source"] == "RULE_CATEGORY"
    warehouse_only = effective(warehouse_id=ids["warehouse_id"])
    assert warehouse_only["account_id"] == str(stock_warehouse.id)
    assert warehouse_only["source"] == "RULE_WAREHOUSE"

    # The rule list filters by role.
    listed = admin_client.get("/api/v1/account-determination/rules", params={"role": "INVENTORY"})
    assert listed.status_code == 200, listed.text
    assert listed.json()["pagination"]["total"] >= 3


# ---------------------------------------------------------------------------
# GLD-04: precedence, ambiguity at save and at resolve
# ---------------------------------------------------------------------------


def test_GLD_04_product_beats_category_beats_warehouse_beats_default(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    acct_product = _make_account(ledger_session, "1350", "ASSET", is_control=True)
    acct_category = _make_account(ledger_session, "1360", "ASSET", is_control=True)
    acct_warehouse = _make_account(ledger_session, "1370", "ASSET", is_control=True)
    warehouse_rule = _rule(
        ledger_session,
        transaction_type="GOODS_RECEIPT",
        role="INVENTORY",
        account_id=acct_warehouse.id,
        warehouse_id=uuid.UUID(ids["warehouse_id"]),
    )
    category_rule = _rule(
        ledger_session,
        transaction_type="GOODS_RECEIPT",
        role="INVENTORY",
        account_id=acct_category.id,
        product_category_code=ids["category_code"],
    )
    product_rule = _rule(
        ledger_session,
        transaction_type="GOODS_RECEIPT",
        role="INVENTORY",
        account_id=acct_product.id,
        product_id=uuid.UUID(ids["product_id"]),
    )
    context = {
        "transaction_type": "GOODS_RECEIPT",
        "role": "INVENTORY",
        "product_id": uuid.UUID(ids["product_id"]),
        "product_category_code": ids["category_code"],
        "warehouse_id": uuid.UUID(ids["warehouse_id"]),
    }
    service = _service(ledger_session)
    assert _must_account(_resolve(ledger_session, **context)).id == acct_product.id
    service.deactivate_rule(actor="test", rule_id=product_rule.id)
    ledger_session.commit()
    assert _must_account(_resolve(ledger_session, **context)).id == acct_category.id
    service.deactivate_rule(actor="test", rule_id=category_rule.id)
    ledger_session.commit()
    assert _must_account(_resolve(ledger_session, **context)).id == acct_warehouse.id
    service.deactivate_rule(actor="test", rule_id=warehouse_rule.id)
    ledger_session.commit()
    defaulted = _resolve(ledger_session, **context)
    assert _must_account(defaulted).code == "1300"
    assert defaulted.source == "COMPANY_DEFAULT"


def test_GLD_04_resolution_precedence_cases(
    admin_client: TestClient, ledger_session: Session
) -> None:
    """Lightweight precedence matrix: customer>group, supplier>country, exact>generic."""
    ids = _masters(admin_client)
    ledger_session.expire_all()
    # AR control: customer beats customer group beats seeded company default.
    ar_customer = _make_account(ledger_session, "1219", "ASSET", is_control=True)
    ar_group = _make_account(ledger_session, "1220", "ASSET", is_control=True)
    _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="AR_CONTROL",
        account_id=ar_group.id,
        customer_group_id=uuid.UUID(ids["customer_group_id"]),
    )
    _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="AR_CONTROL",
        account_id=ar_customer.id,
        customer_id=uuid.UUID(ids["customer_id"]),
    )
    resolved = _resolve(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="AR_CONTROL",
        customer_id=uuid.UUID(ids["customer_id"]),
    )
    assert _must_account(resolved).id == ar_customer.id
    assert resolved.source == "RULE_CUSTOMER"

    # AP control: supplier beats country.
    ap_supplier = _make_account(ledger_session, "2119", "LIABILITY", is_control=True)
    ap_country = _make_account(ledger_session, "2129", "LIABILITY", is_control=True)
    _rule(
        ledger_session,
        transaction_type="PURCHASE_INVOICE",
        role="AP_CONTROL",
        account_id=ap_country.id,
        country="GB",
    )
    _rule(
        ledger_session,
        transaction_type="PURCHASE_INVOICE",
        role="AP_CONTROL",
        account_id=ap_supplier.id,
        supplier_id=uuid.UUID(ids["supplier_id"]),
    )
    resolved_ap = _resolve(
        ledger_session,
        transaction_type="PURCHASE_INVOICE",
        role="AP_CONTROL",
        supplier_id=uuid.UUID(ids["supplier_id"]),
        country="GB",
    )
    assert _must_account(resolved_ap).id == ap_supplier.id

    # Exact transaction type beats the GENERIC company default at equal scope.
    exact = _make_account(ledger_session, "1380", "ASSET", is_control=True)
    _rule(
        ledger_session,
        transaction_type="GOODS_RECEIPT",
        role="INVENTORY",
        account_id=exact.id,
    )
    resolved_exact = _resolve(ledger_session, transaction_type="GOODS_RECEIPT", role="INVENTORY")
    assert _must_account(resolved_exact).id == exact.id
    resolved_generic = _resolve(ledger_session, transaction_type="MANUAL_JOURNAL", role="INVENTORY")
    assert _must_account(resolved_generic).code == "1300"


def test_GLD_04_country_dimension_requires_alpha2(
    admin_client: TestClient, ledger_session: Session
) -> None:
    """The country dimension is ISO alpha-2 only; alpha-3 is rejected."""
    _ = admin_client
    account = _make_account(ledger_session, "5199", "EXPENSE")
    for bad in ("GBR", "GB1"):
        with pytest.raises(UnprocessableError) as excinfo:
            _rule(
                ledger_session,
                transaction_type="SHIPMENT",
                role="COGS",
                account_id=account.id,
                country=bad,
            )
        ledger_session.rollback()
        assert "two-letter ISO" in str(excinfo.value)


def test_GLD_04_ambiguous_rule_is_rejected(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    first = _make_account(ledger_session, "5139", "EXPENSE")
    second = _make_account(ledger_session, "5149", "EXPENSE")
    _rule(
        ledger_session,
        transaction_type="SHIPMENT",
        role="COGS",
        account_id=first.id,
        product_id=uuid.UUID(ids["product_id"]),
    )
    with pytest.raises(UnprocessableError) as excinfo:
        _rule(
            ledger_session,
            transaction_type="SHIPMENT",
            role="COGS",
            account_id=second.id,
            product_id=uuid.UUID(ids["product_id"]),
        )
    ledger_session.rollback()
    assert "ambiguous" in str(excinfo.value).lower()


def test_GLD_04_ambiguous_resolution_is_rejected_at_resolve(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    by_category = _make_account(ledger_session, "4219", "REVENUE")
    by_customer_country = _make_account(ledger_session, "4220", "REVENUE")
    _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
        account_id=by_category.id,
        product_category_code=ids["category_code"],
    )
    _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
        account_id=by_customer_country.id,
        customer_id=uuid.UUID(ids["customer_id"]),
        country="GB",
    )
    # Category (40) ties customer (30) + country (10) at equal priority but
    # names a different account, so resolution is ambiguous.
    with pytest.raises(AmbiguousResolutionError):
        _resolve(
            ledger_session,
            transaction_type="SALES_INVOICE",
            role="SALES_REVENUE",
            product_category_code=ids["category_code"],
            customer_id=uuid.UUID(ids["customer_id"]),
            country="GB",
        )


# ---------------------------------------------------------------------------
# GLD-05: AR/AP control snapshotting and aging grouping (service level)
# ---------------------------------------------------------------------------


def test_GLD_05_ar_control_is_snapshotted_on_invoice(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    first_ar = _make_account(ledger_session, "1230", "ASSET", is_control=True)
    second_ar = _make_account(ledger_session, "1240", "ASSET", is_control=True)
    rule = _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="AR_CONTROL",
        account_id=first_ar.id,
        customer_id=uuid.UUID(ids["customer_id"]),
    )
    resolved = _resolve(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="AR_CONTROL",
        customer_id=uuid.UUID(ids["customer_id"]),
    )
    _generate_period(ledger_session)
    entry = _post_with(ledger_session, resolved, first_ar)
    assert entry.determination_rule_id == rule.id

    _service(ledger_session).update_rule(actor="test", rule_id=rule.id, account_id=second_ar.id)
    ledger_session.commit()
    ledger_session.expire_all()

    stored = JournalPostingService(ledger_session).get(entry.id)
    assert first_ar.id in {line.account_id for line in stored.lines}
    assert second_ar.id not in {line.account_id for line in stored.lines}
    fresh = _resolve(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="AR_CONTROL",
        customer_id=uuid.UUID(ids["customer_id"]),
    )
    assert _must_account(fresh).id == second_ar.id


def test_GLD_05_aging_groups_by_control_account(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    other_customer = create_customer(admin_client, code="CUS-GLD2")
    ledger_session.expire_all()
    ar_one = _make_account(ledger_session, "1250", "ASSET", is_control=True)
    ar_two = _make_account(ledger_session, "1260", "ASSET", is_control=True)
    _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="AR_CONTROL",
        account_id=ar_one.id,
        customer_id=uuid.UUID(ids["customer_id"]),
    )
    _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="AR_CONTROL",
        account_id=ar_two.id,
        customer_id=uuid.UUID(other_customer["id"]),
    )
    resolved_one = _resolve(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="AR_CONTROL",
        customer_id=uuid.UUID(ids["customer_id"]),
    )
    resolved_two = _resolve(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="AR_CONTROL",
        customer_id=uuid.UUID(other_customer["id"]),
    )
    # Aging groups by this account, so the two customers land in distinct groups.
    assert _must_account(resolved_one).id == ar_one.id
    assert _must_account(resolved_two).id == ar_two.id
    assert _must_account(resolved_one).id != _must_account(resolved_two).id


# ---------------------------------------------------------------------------
# GLD-06 / GLD-07: VAT code accounts, direction, company-level settings
# ---------------------------------------------------------------------------


def test_GLD_06_vat_accounts_come_from_vat_code(ledger_session: Session) -> None:
    output = _make_account(ledger_session, "2219", "LIABILITY")
    input_account = _make_account(ledger_session, "2310", "ASSET")
    vat_code = VatRateService(ledger_session).create(
        actor="test",
        code="GLDVAT",
        name="GLD VAT",
        category="standard",
        applies_to="BOTH",
        output_account_id=output.id,
        input_account_id=input_account.id,
    )
    ledger_session.commit()
    out_resolved = _resolve(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="VAT_OUTPUT",
        vat_code_id=vat_code.id,
    )
    assert _must_account(out_resolved).id == output.id
    assert out_resolved.source == "VAT_CODE"
    in_resolved = _resolve(
        ledger_session,
        transaction_type="PURCHASE_INVOICE",
        role="VAT_INPUT",
        vat_code_id=vat_code.id,
    )
    assert _must_account(in_resolved).id == input_account.id
    assert in_resolved.source == "VAT_CODE"


def test_GLD_06_vat_applies_to_direction_is_checked(ledger_session: Session) -> None:
    output = _make_account(ledger_session, "2229", "LIABILITY")
    input_account = _make_account(ledger_session, "2320", "ASSET")
    sales_only = VatRateService(ledger_session).create(
        actor="test",
        code="GLDSALES",
        name="Sales VAT",
        category="standard",
        applies_to="SALES",
        output_account_id=output.id,
        input_account_id=input_account.id,
    )
    ledger_session.commit()
    with pytest.raises(UnprocessableError):
        _resolve(
            ledger_session,
            transaction_type="PURCHASE_INVOICE",
            role="VAT_INPUT",
            vat_code_id=sales_only.id,
        )
    purchase_only = VatRateService(ledger_session).create(
        actor="test",
        code="GLDPURCH",
        name="Purchase VAT",
        category="standard",
        applies_to="PURCHASE",
        output_account_id=output.id,
        input_account_id=input_account.id,
    )
    ledger_session.commit()
    with pytest.raises(UnprocessableError):
        _resolve(
            ledger_session,
            transaction_type="SALES_INVOICE",
            role="VAT_OUTPUT",
            vat_code_id=purchase_only.id,
        )


def test_GLD_07_grni_is_company_level_only(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    grni = _account(ledger_session, "2150")
    # A dimensioned GRNI rule is refused: GRNI is never record-selectable.
    with pytest.raises(UnprocessableError):
        _rule(
            ledger_session,
            transaction_type="GOODS_RECEIPT",
            role="GRNI",
            account_id=grni.id,
            product_id=uuid.UUID(ids["product_id"]),
        )
    ledger_session.rollback()
    # The settings path resolves it.
    settings = FiscalCalendarService(ledger_session).get_settings()
    assert settings.grni_account_id == grni.id
    resolved = _resolve(
        ledger_session,
        transaction_type="GOODS_RECEIPT",
        role="GRNI",
        product_id=None,
    )
    assert _must_account(resolved).id == grni.id
    assert resolved.source == "COMPANY_SETTING"

    # Company settings also carry VAT/year-end clearing + payment origin (X-35).
    vat_clearing = _make_account(ledger_session, "2239", "LIABILITY")
    patched = admin_client.patch(
        "/api/v1/accounting-settings",
        json={
            "vat_clearing_account_id": str(vat_clearing.id),
            "payment_run_sun": "12345",
            "originating_sort_code": "20-00-00",
            "originating_account_number": "12345678",
        },
        headers=idempotency_headers(),
    )
    assert patched.status_code == 200, patched.text
    body = patched.json()
    assert body["vat_clearing_account_id"] == str(vat_clearing.id)
    assert body["payment_run_sun"] == "12345"
    ledger_session.expire_all()
    resolved_clearing = _resolve(
        ledger_session, transaction_type="MANUAL_JOURNAL", role="VAT_CLEARING"
    )
    assert _must_account(resolved_clearing).id == vat_clearing.id
    # A wrong-type GRNI account is refused through the settings endpoint.
    bad = admin_client.patch(
        "/api/v1/accounting-settings",
        json={"grni_account_id": str(_account(ledger_session, "4100").id)},
        headers=idempotency_headers(),
    )
    assert bad.status_code == 422, bad.text


# ---------------------------------------------------------------------------
# GLD-08: non-stock lines use expense/revenue roles
# ---------------------------------------------------------------------------


def test_GLD_08_non_stock_line_uses_expense_and_skips_cogs(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    service_type = create_product_type(admin_client, code="SERVICE")
    service_product = create_product(
        admin_client,
        uom_id=ids["uom_id"],
        sku="SKU-GLD-SVC",
        category_code=ids["category_code"],
        type_code=service_type["code"],
    )
    ledger_session.expire_all()
    expense = _make_account(ledger_session, "6110", "EXPENSE")
    _rule(
        ledger_session,
        transaction_type="PURCHASE_INVOICE",
        role="PURCHASE_EXPENSE",
        account_id=expense.id,
        product_id=uuid.UUID(service_product["id"]),
    )
    purchase = _resolve(
        ledger_session,
        transaction_type="PURCHASE_INVOICE",
        role="PURCHASE_EXPENSE",
        product_id=uuid.UUID(service_product["id"]),
    )
    assert _must_account(purchase).id == expense.id
    assert _must_account(purchase).account_type == "EXPENSE"
    # A non-stock sale resolves revenue, never COGS/INVENTORY.
    sale = _resolve(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
        product_id=uuid.UUID(service_product["id"]),
    )
    assert _must_account(sale).id != _account(ledger_session, "5100").id
    assert _must_account(sale).account_type == "REVENUE"


# ---------------------------------------------------------------------------
# GLD-10 / GLD-11 / GLD-12
# ---------------------------------------------------------------------------


def test_GLD_10_rule_change_and_override_are_audited(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    first = _make_account(ledger_session, "1390", "ASSET", is_control=True)
    second = _make_account(ledger_session, "1395", "ASSET", is_control=True)
    rule = _rule(
        ledger_session,
        transaction_type="GOODS_RECEIPT",
        role="INVENTORY",
        account_id=first.id,
        product_id=uuid.UUID(ids["product_id"]),
    )
    _service(ledger_session).update_rule(actor="test", rule_id=rule.id, account_id=second.id)
    ledger_session.commit()

    simulated = admin_client.post(
        "/api/v1/account-determination/simulate",
        json={
            "transaction_type": "GOODS_RECEIPT",
            "role": "INVENTORY",
            "product_id": ids["product_id"],
        },
        headers=idempotency_headers(),
    )
    assert simulated.status_code == 200, simulated.text
    assert simulated.json()["account_id"] == str(second.id)
    assert simulated.json()["source"] == "RULE_PRODUCT"

    ledger_session.expire_all()
    actions = set(ledger_session.execute(select(AuditEvent.action)).scalars().all())
    assert "finance.account_determination_rule_created" in actions
    assert "finance.account_determination_rule_updated" in actions
    assert "finance.account_determination_simulated" in actions


def test_GLD_11_invalid_account_is_rejected(ledger_session: Session) -> None:
    header = _account(ledger_session, "1000")  # seeded Assets header (issue 112)
    with pytest.raises(UnprocessableError):
        _rule(
            ledger_session,
            transaction_type="GENERIC",
            role="INVENTORY",
            account_id=header.id,
        )
    ledger_session.rollback()
    inactive = _make_account(ledger_session, "1490", "ASSET", is_control=True, is_active=False)
    with pytest.raises(UnprocessableError):
        _rule(
            ledger_session,
            transaction_type="GENERIC",
            role="INVENTORY",
            account_id=inactive.id,
        )
    ledger_session.rollback()
    with pytest.raises(UnprocessableError):
        _rule(
            ledger_session,
            transaction_type="GENERIC",
            role="INVENTORY",
            account_id=uuid.uuid4(),
        )
    ledger_session.rollback()
    # A dimension the role does not allow is rejected with the dimension named.
    with pytest.raises(UnprocessableError) as excinfo:
        _rule(
            ledger_session,
            transaction_type="GENERIC",
            role="INVENTORY",
            account_id=_account(ledger_session, "1300").id,
            customer_id=uuid.uuid4(),
        )
    ledger_session.rollback()
    assert "customer_id" in str(excinfo.value)


def test_GLD_12_missing_account_blocks_posting(ledger_session: Session) -> None:
    # Issue 112 wires a seeded GENERIC default for every rule role, so the
    # blocked path is exercised by deactivating the FREIGHT_OUT default:
    # with no rule and no settings fallback, resolution (which every
    # posting must pass through, GLD-01) is blocked.
    default_rule = ledger_session.execute(
        select(AccountDeterminationRule).where(
            AccountDeterminationRule.transaction_type == "GENERIC",
            AccountDeterminationRule.role == "FREIGHT_OUT",
        )
    ).scalar_one()
    default_rule.is_active = False
    ledger_session.commit()
    with pytest.raises(UnprocessableError) as excinfo:
        _resolve(
            ledger_session,
            transaction_type="MANUAL_JOURNAL",
            role="FREIGHT_OUT",
        )
    assert "blocked" in str(excinfo.value).lower()
    # The read-side panel wrapper reports UNRESOLVED instead of raising.
    effective = _service(ledger_session).effective_for(
        ResolutionContext(transaction_type="MANUAL_JOURNAL", role="FREIGHT_OUT")
    )
    assert effective.account is None
    assert effective.source == "UNRESOLVED"


# ---------------------------------------------------------------------------
# Feature 06C: the charge_definition dimension (X-28)
# ---------------------------------------------------------------------------


def _charge_definition(session: Session, **kwargs: object) -> ChargeDefinition:
    definition = ChargeDefinitionService(session).create(actor="test", **kwargs)  # type: ignore[arg-type]
    session.commit()
    return definition


def test_GLD_03_charge_definition_shows_effective_account(
    admin_client: TestClient, ledger_session: Session
) -> None:
    freight_income = _make_account(ledger_session, "4300", "REVENUE")
    _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
        account_id=freight_income.id,
        charge_definition_id=_charge_definition(
            ledger_session,
            code="GLD-FREIGHT",
            side="SALES",
            basis="WEIGHT",
            applies_per="SHIPMENT",
            rate=Decimal("1.5000"),
            account_role="SALES_REVENUE",
        ).id,
    )
    ledger_session.expire_all()
    definitions = admin_client.get("/api/v1/charge-definitions")
    assert definitions.status_code == 200, definitions.text
    definition_id = definitions.json()["data"][0]["id"]

    shown = admin_client.get(f"/api/v1/charge-definitions/{definition_id}/effective-account")
    assert shown.status_code == 200, shown.text
    body = shown.json()
    assert body["account_id"] == str(freight_income.id)
    assert body["code"] == "4300"
    assert body["name"] == "Account 4300"
    assert body["source"] == "RULE_CHARGE_DEFINITION"
    assert body["role"] == "SALES_REVENUE"

    # FREIGHT_IN gained a seeded GENERIC default in issue 112, so a
    # purchase charge with no charge-scoped rule shows that default.
    purchase = _charge_definition(
        ledger_session,
        code="GLD-FREIGHT-IN",
        side="PURCHASE",
        basis="FLAT",
        applies_per="RECEIPT",
        rate=Decimal("5.0000"),
        account_role="FREIGHT_IN",
    )
    ledger_session.expire_all()
    resolved_default = admin_client.get(
        f"/api/v1/charge-definitions/{purchase.id}/effective-account"
    )
    assert resolved_default.status_code == 200, resolved_default.text
    default_body = resolved_default.json()
    freight_in = _account(ledger_session, "5110")
    assert default_body["account_id"] == str(freight_in.id)
    assert default_body["code"] == "5110"
    assert default_body["source"] == "COMPANY_DEFAULT"


def test_GLD_04_charge_definition_rule_beats_company_default(
    admin_client: TestClient, ledger_session: Session
) -> None:
    ids = _masters(admin_client)
    ledger_session.expire_all()
    by_product = _make_account(ledger_session, "4310", "REVENUE")
    by_charge = _make_account(ledger_session, "4320", "REVENUE")
    charge_id = _charge_definition(
        ledger_session,
        code="GLD-CHARGE",
        side="SALES",
        basis="FLAT",
        applies_per="ORDER",
        rate=Decimal("10.0000"),
        account_role="SALES_REVENUE",
    ).id
    _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
        account_id=by_product.id,
        product_id=uuid.UUID(ids["product_id"]),
    )
    _rule(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
        account_id=by_charge.id,
        charge_definition_id=charge_id,
    )
    # Charge definition (90) beats product (80) and the seeded company
    # default (4100) when both dimensions are in context.
    resolved = _resolve(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
        product_id=uuid.UUID(ids["product_id"]),
        charge_definition_id=charge_id,
    )
    assert _must_account(resolved).id == by_charge.id
    assert resolved.source == "RULE_CHARGE_DEFINITION"
    # Without the charge dimension the product rule still beats the default.
    product_only = _resolve(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
        product_id=uuid.UUID(ids["product_id"]),
    )
    assert _must_account(product_only).id == by_product.id
    # And with neither dimension the company default resolves.
    ledger_session.expire_all()
    defaulted = _resolve(
        ledger_session,
        transaction_type="SALES_INVOICE",
        role="SALES_REVENUE",
    )
    assert _must_account(defaulted).code == "4100"


def test_GLD_04_seeded_defaults_point_at_existing_non_header_accounts(
    ledger_session: Session,
) -> None:
    """Issue 112: every GENERIC default resolves to a seeded non-header."""
    from app.domains.finance.ledger.determination import GENERIC_DEFAULTS
    from app.domains.finance.ledger.models import CompanyAccountingSetting

    for role, code in GENERIC_DEFAULTS:
        account = _account(ledger_session, code)
        assert account.is_system, (role, code)
        assert not account.is_header, (role, code)
        resolved = _resolve(ledger_session, transaction_type="GENERIC", role=role)
        assert _must_account(resolved).code == code, role

    # The six roles wired by issue 112 decision 3.
    defaults = dict(GENERIC_DEFAULTS)
    assert defaults["SALES_RETURNS"] == "4120"
    assert defaults["PURCHASE_RETURNS"] == "5140"
    assert defaults["FREIGHT_IN"] == "5110"
    assert defaults["FREIGHT_OUT"] == "5570"
    assert defaults["PURCHASE_EXPENSE"] == "5105"
    assert defaults["INTEREST"] == "5710"

    settings = ledger_session.get(CompanyAccountingSetting, 1)
    assert settings is not None
    assert settings.grni_account_id == _account(ledger_session, "2150").id
    assert settings.vat_clearing_account_id == _account(ledger_session, "2210").id
    assert settings.year_end_clearing_account_id == _account(ledger_session, "3900").id
    clearing = _resolve(ledger_session, transaction_type="MANUAL_JOURNAL", role="VAT_CLEARING")
    assert _must_account(clearing).code == "2210"
