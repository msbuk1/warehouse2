"""Feature 32B slices 2+3 — document currency, GRNI split and pricing gate.

Rule IDs from feature 32: FX-01 (base-only journal lines), FX-02 (rates are
units of FC per GBP and conversion divides), FX-04 (rate resolution, override,
tolerance and lock), FX-05 (GRNI / PPV / FX split), FX-11 (minor units) and the
section 15 multi-currency flag. The module owns its own fixture so both the
currency reference rows and the ledger defaults are seeded together.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select, update
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.core.db import get_db
from app.domains.finance.banking.services import seed_banking_defaults
from app.domains.finance.currency.conversion import (
    FX_RATE_TOLERANCE_PCT,
    DocumentCurrencyService,
    grni_split,
)
from app.domains.finance.currency.models import Currency, ExchangeRate
from app.domains.finance.currency.service import CurrencyService, seed_currency_defaults
from app.domains.finance.ledger.models import JournalLine
from app.domains.finance.ledger.service import seed_ledger_defaults
from app.domains.identity.context import ActorContext
from app.domains.identity.seed import seed_identity
from app.domains.platform.models import AuditEvent
from app.domains.purchasing.orders.models import PurchaseOrder
from app.domains.sales.pricing.models import PriceList
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers, truncate_master_data
from app.tests.purchasing.test_purchase_invoices import (
    inv_line,
    invoice_payload,
    invoice_world,
    journal_map,
    post_invoice_ok,
    received_po,
)
from app.tests.purchasing.test_purchase_orders import (
    PASSWORD,
    command,
    dec,
    get_po,
    line_payload,
    make_charge_definition,
    patch_po,
    standard_po,
    world,
)
from app.tests.purchasing.test_receiving import (
    journal_lines,
    post_receipt_ok,
    product_wac,
    receipt_line,
)

GBP = "GBP"
EUR = "EUR"

# Fixed value dates for the resolution tests: purchase orders do not post a
# journal, so these dates only index the exchange-rate feed rows.
DOC_DATE = date(2026, 3, 10)


# ---------------------------------------------------------------------------
# Fixtures and helpers
# ---------------------------------------------------------------------------


@pytest.fixture()
def fx_session(platform_engine: Engine) -> Iterator[Session]:
    """Reset the database and seed identity, ledger, banking and currencies."""

    truncate_master_data(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        seed_identity(session, admin_login=ADMIN_LOGIN, admin_password=ADMIN_PASSWORD)
        seed_ledger_defaults(session)
        seed_banking_defaults(session)
        seed_currency_defaults(session)
        session.commit()
        yield session
        session.rollback()
    truncate_master_data(platform_engine)


@pytest.fixture()
def fx_client(
    app: FastAPI,
    fx_session: Session,
    platform_engine: Engine,
) -> Iterator[TestClient]:
    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)

    def override_get_db() -> Iterator[Session]:
        with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()


@pytest.fixture()
def fx_admin_client(fx_client: TestClient, platform_engine: Engine) -> TestClient:
    sign_in(fx_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    return fx_client


def _enable_flag(monkeypatch: pytest.MonkeyPatch) -> None:
    """Flip the cached settings instance for one test (section 15)."""

    monkeypatch.setattr(get_settings(), "multi_currency_enabled", True)


def _activate(session: Session, code: str) -> None:
    CurrencyService(session).activate(actor="admin", code=code)
    session.commit()


def _feed_rate(session: Session, code: str, on: date, rate: str) -> None:
    session.add(
        ExchangeRate(
            currency_code=code,
            rate_date=on,
            rate=Decimal(rate),
            source="FEED",
            entered_by="test",
        )
    )
    session.commit()


def _divide_two_dp(value: Any, rate: Decimal) -> Decimal:
    """Independent base conversion: FC divided by the rate, 2 dp HALF_UP."""

    return (dec(value) / rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _po_payload(w: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "supplier_id": w["supplier"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "lines": [line_payload(w["product"]["id"])],
    }
    payload.update(overrides)
    return payload


def _fx_purchase(
    client: TestClient,
    w: dict[str, Any],
    *,
    reference: str,
    invoice_unit_cost: str = "10.0000",
    invoice_rate: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """Create a EUR PO, receipt and purchase invoice against an FX world."""

    order = standard_po(
        client,
        w,
        currency_code=EUR,
        lines=[line_payload(w["product"]["id"], quantity="5", unit_cost="10.0000")],
    )
    confirmed = command(client, order["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    po: dict[str, Any] = confirmed.json()
    grn: dict[str, Any] = post_receipt_ok(
        client,
        {
            "purchase_order_id": po["id"],
            "currency_code": EUR,
            "lines": [receipt_line(po, quantity="5", location_id=w["location"]["id"])],
        },
    )
    overrides: dict[str, Any] = {}
    if invoice_rate is not None:
        overrides["exchange_rate"] = invoice_rate
        overrides["rate_source"] = "MANUAL"
    invoice: dict[str, Any] = post_invoice_ok(
        client,
        invoice_payload(
            po,
            reference,
            [inv_line(po, grn, quantity="5", unit_cost=invoice_unit_cost)],
            **overrides,
        ),
    )
    return po, grn, invoice


# ---------------------------------------------------------------------------
# FX-04 — resolution, override, tolerance and lock
# ---------------------------------------------------------------------------


def test_FX_04_document_rate_defaults_from_feed_on_document_date(
    fx_admin_client: TestClient,
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date(2026, 3, 9), "1.100000000000")
    _feed_rate(fx_session, EUR, DOC_DATE, "1.250000000000")
    _feed_rate(fx_session, EUR, date(2026, 3, 11), "1.300000000000")
    w = world(fx_admin_client)

    order = standard_po(
        fx_admin_client,
        w,
        currency_code=EUR,
        order_date=DOC_DATE.isoformat(),
    )
    assert order["currency_code"] == EUR
    assert dec(order["exchange_rate"]) == Decimal("1.25")
    assert order["rate_source"] == "FEED"
    assert order["forward_contract_ref"] is None
    assert order["base_currency_code"] == GBP
    # The row for the document date itself, not a neighbouring date.
    assert dec(order["exchange_rate"]) != Decimal("1.10")
    assert dec(order["exchange_rate"]) != Decimal("1.30")

    base = standard_po(fx_admin_client, w, order_date=DOC_DATE.isoformat())
    assert base["currency_code"] == GBP
    assert base["exchange_rate"] is None
    assert base["rate_source"] is None
    assert base["forward_contract_ref"] is None


def test_FX_04_document_rate_walks_back_seven_days_then_422(
    fx_admin_client: TestClient,
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _activate(fx_session, "USD")
    _feed_rate(fx_session, EUR, date(2026, 3, 13), "1.200000000000")
    _feed_rate(fx_session, "USD", date(2026, 3, 22), "1.300000000000")
    w = world(fx_admin_client)

    inside = standard_po(
        fx_admin_client,
        w,
        currency_code=EUR,
        order_date="2026-03-20",  # exactly 7 days after the feed row
    )
    assert dec(inside["exchange_rate"]) == Decimal("1.20")
    assert inside["rate_source"] == "FEED"

    too_old = fx_admin_client.post(
        "/api/v1/purchase-orders",
        json=_po_payload(w, currency_code=EUR, order_date="2026-03-21"),
        headers=idempotency_headers(),
    )
    assert too_old.status_code == 422, too_old.text
    assert too_old.json()["error"]["code"] == "missing_exchange_rate"
    assert too_old.json()["error"]["details"]["currency_code"] == EUR
    assert too_old.json()["error"]["details"]["document_date"] == "2026-03-21"

    # Never look forward: the only USD row is the day after the document.
    forward_only = fx_admin_client.post(
        "/api/v1/purchase-orders",
        json=_po_payload(w, currency_code="USD", order_date="2026-03-21"),
        headers=idempotency_headers(),
    )
    assert forward_only.status_code == 422, forward_only.text
    assert forward_only.json()["error"]["code"] == "missing_exchange_rate"


def test_FX_04_forward_rate_override_is_locked_and_audited(
    fx_admin_client: TestClient,
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    w = world(fx_admin_client)

    order = standard_po(
        fx_admin_client,
        w,
        currency_code=EUR,
        order_date="2026-03-15",
        exchange_rate="1.300000000000",
        rate_source="FORWARD",
        forward_contract_ref="FWD-2026-001",
    )
    assert order["currency_code"] == EUR
    assert dec(order["exchange_rate"]) == Decimal("1.30")
    assert order["rate_source"] == "FORWARD"
    assert order["forward_contract_ref"] == "FWD-2026-001"

    fx_session.expire_all()
    events = (
        fx_session.execute(
            select(AuditEvent).where(
                AuditEvent.action == "finance.document_currency_updated",
                AuditEvent.entity_id == order["id"],
            )
        )
        .scalars()
        .all()
    )
    assert len(events) == 1
    event = events[0]
    assert event.entity_type == "purchase_order"
    assert event.actor == ADMIN_LOGIN
    assert event.after_values is not None
    assert event.after_values["currency_code"] == EUR
    assert event.after_values["rate_source"] == "FORWARD"
    assert event.after_values["forward_contract_ref"] == "FWD-2026-001"
    assert Decimal(str(event.after_values["exchange_rate"])) == Decimal("1.30")

    confirmed = command(fx_admin_client, order["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    current = get_po(fx_admin_client, order["id"])
    assert current["confirmed_at"] is not None

    locked = patch_po(
        fx_admin_client,
        order["id"],
        {"exchange_rate": "1.400000000000", "rate_source": "MANUAL"},
        etag=f'"{current["version"]}"',
    )
    assert locked.status_code == 409, locked.text
    assert locked.json()["error"]["code"] == "conflict"
    assert locked.json()["error"]["details"]["state"] == "confirmed_at"

    unchanged = get_po(fx_admin_client, order["id"])
    assert dec(unchanged["exchange_rate"]) == Decimal("1.30")
    assert unchanged["rate_source"] == "FORWARD"


def test_FX_04_rate_override_requires_currency_edit_scope(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    w = world(fx_admin_client)
    order = standard_po(fx_admin_client, w)

    suffix = uuid.uuid4().hex[:8]
    buyer = create_user(
        fx_session,
        login=f"buyer-{suffix}",
        password=PASSWORD,
        permission_codes=[
            "purchasing:order:view",
            "purchasing:order:create",
            "purchasing:order:edit",
        ],
    )
    sign_in(fx_admin_client, platform_engine, buyer.login, PASSWORD)

    # The buyer's ordinary edit scope works: the 403 below is the currency
    # edit elevation, not a missing order permission.
    edited = patch_po(
        fx_admin_client,
        order["id"],
        {"reference": "ordinary edit by buyer"},
        etag=f'"{order["version"]}"',
    )
    assert edited.status_code == 200, edited.text

    denied_patch = patch_po(
        fx_admin_client,
        order["id"],
        {
            "currency_code": EUR,
            "exchange_rate": "1.300000000000",
            "rate_source": "MANUAL",
        },
        etag=f'"{edited.json()["version"]}"',
    )
    assert denied_patch.status_code == 403, denied_patch.text
    assert denied_patch.json()["error"]["code"] == "forbidden"
    assert denied_patch.json()["error"]["details"]["required_scope"] == "accounting:currency:edit"

    denied_create = fx_admin_client.post(
        "/api/v1/purchase-orders",
        json=_po_payload(
            w,
            currency_code=EUR,
            exchange_rate="1.300000000000",
            rate_source="MANUAL",
        ),
        headers=idempotency_headers(),
    )
    assert denied_create.status_code == 403, denied_create.text
    assert denied_create.json()["error"]["details"]["required_scope"] == "accounting:currency:edit"

    unchanged = get_po(fx_admin_client, order["id"])
    assert unchanged["currency_code"] == GBP
    assert unchanged["exchange_rate"] is None


def test_FX_04_rate_warns_beyond_feed_tolerance(
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, DOC_DATE, "1.000000000000")
    actor = ActorContext(
        user_id=uuid.uuid4(),
        login="admin",
        display_name="Administrator",
        permissions=frozenset({"accounting:currency:edit"}),
    )
    service = DocumentCurrencyService(fx_session)
    assert Decimal("5") == FX_RATE_TOLERANCE_PCT

    # NOTE: the HTTP responses do not carry a rate_feed_variance_pct field yet
    # (section 5.3 says the response should), so the tolerance warning is
    # pinned at the service level via DocumentRate.variance_pct here.
    within = service.override(
        actor=actor,
        currency_code=EUR,
        document_date=DOC_DATE,
        exchange_rate=Decimal("1.040000000000"),
        rate_source="MANUAL",
    )
    assert within.variance_pct is None
    at_boundary = service.override(
        actor=actor,
        currency_code=EUR,
        document_date=DOC_DATE,
        exchange_rate=Decimal("1.050000000000"),
        rate_source="MANUAL",
    )
    assert at_boundary.variance_pct is None

    beyond = service.override(
        actor=actor,
        currency_code=EUR,
        document_date=DOC_DATE,
        exchange_rate=Decimal("1.060000000000"),
        rate_source="MANUAL",
    )
    assert beyond.rate == Decimal("1.060000000000")
    assert beyond.source == "MANUAL"
    assert beyond.variance_pct is not None
    assert beyond.variance_pct == Decimal("6.00")
    assert beyond.variance_pct > FX_RATE_TOLERANCE_PCT

    forward_negative = service.override(
        actor=actor,
        currency_code=EUR,
        document_date=DOC_DATE,
        exchange_rate=Decimal("0.900000000000"),
        rate_source="FORWARD",
        forward_contract_ref="FWD-TOL-1",
    )
    assert forward_negative.variance_pct == Decimal("-10.00")
    assert abs(forward_negative.variance_pct) > FX_RATE_TOLERANCE_PCT


# ---------------------------------------------------------------------------
# FX-01 / FX-05 — posting in base currency and the GRNI split
# ---------------------------------------------------------------------------


def test_FX_01_journal_lines_stay_base_currency(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.250000000000")
    w = invoice_world(fx_admin_client, fx_session)
    _po, _grn, invoice = _fx_purchase(fx_admin_client, w, reference="INV-FX01-1")
    assert invoice["journal_entry_id"] is not None
    assert invoice["currency_code"] == EUR
    assert dec(invoice["exchange_rate"]) == Decimal("1.25")
    assert invoice["rate_source"] == "FEED"

    assert dec(invoice["line_net_total"]) == Decimal("50.00")
    assert dec(invoice["line_vat_total"]) == Decimal("10.00")
    assert dec(invoice["grand_total"]) == Decimal("60.00")
    twins = {
        dec(invoice["line_net_total_base"]),
        dec(invoice["line_vat_total_base"]),
        dec(invoice["grand_total_base"]),
    }
    assert twins == {Decimal("40.00"), Decimal("8.00"), Decimal("48.00")}

    lines = journal_map(platform_engine, invoice["journal_entry_id"])
    assert lines["2150"] == (Decimal("40.00"), Decimal("0.00"))
    assert lines["1420"] == (Decimal("8.00"), Decimal("0.00"))
    assert lines["2100"] == (Decimal("0.00"), Decimal("48.00"))
    # Every posted amount is one of the header's base twins; no FC amount
    # (50 / 10 / 60) and no second currency column on the line.
    raw_amounts = {
        amount
        for _code, debit, credit in journal_lines(platform_engine, invoice["journal_entry_id"])
        for amount in (debit, credit)
        if amount != 0
    }
    assert raw_amounts == twins

    line_columns = {column.name for column in JournalLine.__table__.columns}
    assert not any("currency" in name for name in line_columns)
    assert line_columns.isdisjoint({"exchange_rate", "rate_source", "forward_contract_ref"})


def test_FX_05_grni_clearing_splits_ppv_and_fx_realised(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.250000000000")
    w = invoice_world(fx_admin_client, fx_session)
    _po, grn, invoice = _fx_purchase(
        fx_admin_client,
        w,
        reference="INV-FX05-1",
        invoice_unit_cost="11.0000",
        invoice_rate="1.200000000000",
    )
    assert dec(grn["receipt_net_total"]) == Decimal("50.00")
    assert dec(grn["receipt_net_total_base"]) == Decimal("40.00")
    assert dec(invoice["line_net_total"]) == Decimal("55.00")
    assert dec(invoice["line_net_total_base"]) == Decimal("45.83")
    assert dec(invoice["exchange_rate"]) == Decimal("1.20")
    assert invoice["rate_source"] == "MANUAL"

    receipt_fc = dec(grn["receipt_net_total"])
    document_fc = dec(invoice["line_net_total"])
    receipt_rate = dec(grn["exchange_rate"])
    document_rate = dec(invoice["exchange_rate"])
    ppv, fx = grni_split(
        receipt_fc=receipt_fc,
        document_fc=document_fc,
        receipt_rate=receipt_rate,
        document_rate=document_rate,
        minor_units=2,
    )
    assert (ppv, fx) == (Decimal("4.16"), Decimal("1.67"))

    # Section 6.2 identity, to the penny:
    # receipt_FC / r_receipt + PPV + FX == document_FC / r_document.
    receipt_base = dec(grn["receipt_net_total_base"])
    document_base = dec(invoice["line_net_total_base"])
    assert receipt_base == _divide_two_dp(receipt_fc, receipt_rate)
    assert document_base == _divide_two_dp(document_fc, document_rate)
    assert receipt_base + ppv + fx == document_base

    lines = journal_map(platform_engine, invoice["journal_entry_id"])
    assert set(lines) == {"2150", "5150", "5730", "1420", "2100"}
    assert lines["2150"] == (Decimal("40.00"), Decimal("0.00"))  # GRNI at receipt rate
    assert lines["5150"] == (Decimal("4.16"), Decimal("0.00"))  # PPV price element
    assert lines["5730"] == (Decimal("1.67"), Decimal("0.00"))  # FX_REALISED rate element
    assert lines["1420"] == (Decimal("9.17"), Decimal("0.00"))  # VAT at invoice rate
    assert lines["2100"] == (Decimal("0.00"), Decimal("55.00"))  # AP = base(net)+base(vat)
    assert lines["2150"][0] + lines["5150"][0] + lines["5730"][0] == Decimal("45.83")

    # Both rates NULL is today's GBP behaviour: raw difference to PPV, FX 0.
    assert grni_split(
        receipt_fc="50",
        document_fc="55",
        receipt_rate=None,
        document_rate=None,
    ) == (Decimal("5.00"), Decimal("0.00"))


def test_FX_05_inventory_converts_at_receipt_rate_not_invoice_rate(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.250000000000")
    w = invoice_world(fx_admin_client, fx_session)
    _po, grn, invoice = _fx_purchase(
        fx_admin_client,
        w,
        reference="INV-FX05-2",
        invoice_rate="1.200000000000",
    )
    assert dec(grn["receipt_net_total"]) == Decimal("50.00")
    assert dec(grn["receipt_net_total_base"]) == Decimal("40.00")
    assert dec(grn["exchange_rate"]) == Decimal("1.25")
    assert dec(invoice["line_net_total_base"]) == Decimal("41.67")
    assert dec(invoice["exchange_rate"]) == Decimal("1.20")

    receipt_lines = journal_map(platform_engine, grn["journal_entry_id"])
    assert receipt_lines["1300"] == (Decimal("40.00"), Decimal("0.00"))
    assert receipt_lines["2150"] == (Decimal("0.00"), Decimal("40.00"))

    invoice_lines = journal_map(platform_engine, invoice["journal_entry_id"])
    assert "1300" not in invoice_lines
    assert "5150" not in invoice_lines  # only the rate move here, PPV is zero
    assert invoice_lines["2150"] == (Decimal("40.00"), Decimal("0.00"))
    assert invoice_lines["5730"] == (Decimal("1.67"), Decimal("0.00"))
    assert invoice_lines["1420"] == (Decimal("8.33"), Decimal("0.00"))
    assert invoice_lines["2100"] == (Decimal("0.00"), Decimal("50.00"))
    # Inventory was debited once at the receipt rate (40.00) and the invoice's
    # 41.67 base never restated it.
    assert invoice_lines["2150"][0] + invoice_lines["5730"][0] + invoice_lines["1420"][0] == (
        Decimal("50.00")
    )


# ---------------------------------------------------------------------------
# FX-02 / FX-11 — base twins and minor units
# ---------------------------------------------------------------------------


def test_FX_02_base_twin_totals_equal_fc_divided_by_rate(
    fx_admin_client: TestClient,
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    rate = Decimal("1.25")
    _feed_rate(fx_session, EUR, date.today(), str(rate))
    w = world(fx_admin_client)
    definition = make_charge_definition(
        fx_admin_client,
        code="FR-FX02-1",
        basis="FLAT",
        applies_per="ORDER",
        rate="4.0000",
        vat_code_id=w["vat"]["id"],
    )
    order = standard_po(
        fx_admin_client,
        w,
        currency_code=EUR,
        lines=[line_payload(w["product"]["id"], quantity="5", unit_cost="10.0000")],
        charges=[{"charge_definition_id": definition["id"]}],
    )
    assert len(order["charges"]) == 1
    assert dec(order["exchange_rate"]) == rate
    assert dec(order["line_net_total"]) == Decimal("50.00")
    assert dec(order["line_vat_total"]) == Decimal("10.00")
    assert dec(order["charge_net_total"]) == Decimal("4.00")
    assert dec(order["charge_vat_total"]) == Decimal("0.80")
    assert dec(order["grand_total"]) == Decimal("64.80")

    for total_field in (
        "line_net_total",
        "line_vat_total",
        "charge_net_total",
        "charge_vat_total",
        "grand_total",
    ):
        assert dec(order[f"{total_field}_base"]) == _divide_two_dp(order[total_field], rate), (
            total_field
        )

    # D-B6 refinement pinned: the grand twin is the sum of the converted
    # components (single line, single charge), not a separate conversion of
    # the FC grand total.
    components = (Decimal("50.00"), Decimal("10.00"), Decimal("4.00"), Decimal("0.80"))
    component_sum = sum((_divide_two_dp(value, rate) for value in components), Decimal("0.00"))
    assert component_sum == Decimal("51.84")
    assert dec(order["grand_total_base"]) == component_sum
    assert dec(order["line_net_total_base"]) == _divide_two_dp(order["line_net_total"], rate)


def test_FX_11_jpy_line_rounds_to_zero_minor_units(
    fx_admin_client: TestClient,
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_flag(monkeypatch)
    _activate(fx_session, "JPY")
    _feed_rate(fx_session, "JPY", date.today(), "190.000000000000")
    jpy = fx_session.get(Currency, "JPY")
    assert jpy is not None
    assert jpy.minor_units == 0
    w = world(fx_admin_client)
    order = standard_po(
        fx_admin_client,
        w,
        currency_code="JPY",
        lines=[line_payload(w["product"]["id"], quantity="3", unit_cost="10.5000")],
    )
    line = order["lines"][0]
    # 3 x 10.50 = 31.50 JPY: half-up to zero minor units is 32, not 31.50.
    assert dec(line["net_amount"]) == Decimal("32")
    assert dec(line["net_amount"]) != Decimal("31.5")
    assert dec(line["vat_amount"]) == Decimal("6")  # 20% of 32 = 6.4 -> 6
    assert dec(line["gross_amount"]) == Decimal("38")
    assert dec(order["line_net_total"]) == Decimal("32")
    assert dec(order["line_vat_total"]) == Decimal("6")
    assert dec(order["grand_total"]) == Decimal("38")

    # Base twins stay at GBP's 2 dp: 32 / 190 = 0.1684..., 6 / 190 = 0.0315...
    assert dec(order["line_net_total_base"]) == Decimal("0.17")
    assert dec(order["line_vat_total_base"]) == Decimal("0.03")
    assert dec(order["grand_total_base"]) == Decimal("0.20")


# ---------------------------------------------------------------------------
# Flag-off pins: GBP unchanged and the section 15 gate
# ---------------------------------------------------------------------------


def test_gbp_documents_unchanged_by_slice_two(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
) -> None:
    assert get_settings().multi_currency_enabled is False
    assert fx_session.execute(select(func.count()).select_from(ExchangeRate)).scalar_one() == 0
    w = invoice_world(fx_admin_client, fx_session)
    po, grn = received_po(fx_admin_client, w, quantity="5")
    invoice = post_invoice_ok(
        fx_admin_client,
        invoice_payload(
            po,
            "INV-GBP-SLICE2",
            [inv_line(po, grn, quantity="5", unit_cost="12.0000")],
        ),
    )

    for document in (po, grn, invoice):
        assert document["currency_code"] == GBP
        assert document["exchange_rate"] is None
        assert document["rate_source"] is None
        assert document["forward_contract_ref"] is None

    assert dec(po["line_net_total"]) == Decimal("50.00")
    assert dec(po["line_vat_total"]) == Decimal("10.00")
    assert dec(po["grand_total"]) == Decimal("60.00")
    for field in (
        "line_net_total",
        "line_vat_total",
        "charge_net_total",
        "charge_vat_total",
        "grand_total",
    ):
        assert dec(po[f"{field}_base"]) == dec(po[field])
        assert dec(invoice[f"{field}_base"]) == dec(invoice[field])

    assert dec(grn["receipt_net_total"]) == Decimal("50.00")
    assert dec(grn["receipt_net_total_base"]) == Decimal("50.00")
    assert dec(invoice["line_net_total"]) == Decimal("60.00")
    assert dec(invoice["line_vat_total"]) == Decimal("12.00")
    assert dec(invoice["grand_total"]) == Decimal("72.00")

    # Byte-identical pre-slice GBP journals (P2P-20 / P2P-10 values).
    assert journal_map(platform_engine, grn["journal_entry_id"]) == {
        "1300": (Decimal("50.00"), Decimal("0.00")),
        "2150": (Decimal("0.00"), Decimal("50.00")),
    }
    assert journal_map(platform_engine, invoice["journal_entry_id"]) == {
        "2150": (Decimal("50.00"), Decimal("0.00")),
        "1420": (Decimal("12.00"), Decimal("0.00")),
        "5150": (Decimal("10.00"), Decimal("0.00")),
        "2100": (Decimal("0.00"), Decimal("72.00")),
    }
    assert fx_session.execute(select(func.count()).select_from(ExchangeRate)).scalar_one() == 0


def test_multi_currency_flag_off_rejects_non_base_currency_and_pricing(
    fx_admin_client: TestClient,
    fx_session: Session,
) -> None:
    assert get_settings().multi_currency_enabled is False
    # Activation is not the gate: every seeded currency is active and the
    # feature flag still refuses non-base documents and pricing.
    fx_session.execute(update(Currency).values(is_active=True))
    fx_session.commit()
    fx_session.expire_all()
    total_currencies = fx_session.execute(select(func.count()).select_from(Currency)).scalar_one()
    active_currencies = fx_session.execute(
        select(func.count()).select_from(Currency).where(Currency.is_active.is_(True))
    ).scalar_one()
    assert total_currencies > 0
    assert active_currencies == total_currencies
    rates_before = fx_session.execute(select(func.count()).select_from(ExchangeRate)).scalar_one()
    assert rates_before == 0

    w = world(fx_admin_client)
    refused_document = fx_admin_client.post(
        "/api/v1/purchase-orders",
        json=_po_payload(w, currency_code=EUR),
        headers=idempotency_headers(),
    )
    assert refused_document.status_code == 422, refused_document.text
    document_error = refused_document.json()["error"]
    assert document_error["code"] == "multi_currency_disabled"
    assert document_error["details"]["currency_code"] == EUR
    assert document_error["details"]["base_currency_code"] == GBP
    # The gate fired before rate resolution: the details carry the currency
    # codes, never a rate.
    assert "rate" not in document_error["details"]
    assert fx_session.execute(select(func.count()).select_from(PurchaseOrder)).scalar_one() == 0

    refused_rate = fx_admin_client.post(
        "/api/v1/purchase-orders",
        json=_po_payload(w, exchange_rate="1.250000000000", rate_source="MANUAL"),
        headers=idempotency_headers(),
    )
    assert refused_rate.status_code == 422, refused_rate.text
    assert refused_rate.json()["error"]["code"] == "multi_currency_disabled"
    assert fx_session.execute(select(func.count()).select_from(PurchaseOrder)).scalar_one() == 0

    # Base-currency documents still work while the flag is off.
    base_document = standard_po(fx_admin_client, w)
    assert base_document["currency_code"] == GBP
    assert base_document["exchange_rate"] is None
    assert base_document["rate_source"] is None

    price_lists_before = fx_session.execute(
        select(func.count()).select_from(PriceList)
    ).scalar_one()
    refused_currency_list = fx_admin_client.post(
        "/api/v1/price-lists",
        json={"name": "EUR list", "currency_code": EUR, "ranges": []},
        headers=idempotency_headers(),
    )
    assert refused_currency_list.status_code == 422, refused_currency_list.text
    assert refused_currency_list.json()["error"]["code"] == "multi_currency_disabled"
    assert refused_currency_list.json()["error"]["details"]["currency_code"] == EUR
    assert refused_currency_list.json()["error"]["details"]["base_currency_code"] == GBP

    refused_tax_list = fx_admin_client.post(
        "/api/v1/price-lists",
        json={"name": "RRP list", "prices_include_tax": True, "ranges": []},
        headers=idempotency_headers(),
    )
    assert refused_tax_list.status_code == 422, refused_tax_list.text
    assert refused_tax_list.json()["error"]["code"] == "multi_currency_disabled"
    assert refused_tax_list.json()["error"]["details"]["prices_include_tax"] is True
    assert (
        fx_session.execute(select(func.count()).select_from(PriceList)).scalar_one()
        == price_lists_before
    )

    price_list = fx_admin_client.post(
        "/api/v1/price-lists",
        json={
            "name": "GBP base list",
            "ranges": [{"products": [{"product_id": w["product"]["id"], "unit_price": "10.00"}]}],
        },
        headers=idempotency_headers(),
    )
    assert price_list.status_code == 201, price_list.text
    list_body: dict[str, Any] = price_list.json()
    assert list_body["currency_code"] == GBP
    assert list_body["prices_include_tax"] is False

    refused_patch_tax = fx_admin_client.patch(
        f"/api/v1/price-lists/{list_body['id']}",
        json={"prices_include_tax": True},
        headers=idempotency_headers(),
    )
    assert refused_patch_tax.status_code == 422, refused_patch_tax.text
    assert refused_patch_tax.json()["error"]["code"] == "multi_currency_disabled"

    refused_patch_currency = fx_admin_client.patch(
        f"/api/v1/price-lists/{list_body['id']}",
        json={"currency_code": EUR},
        headers=idempotency_headers(),
    )
    assert refused_patch_currency.status_code == 422, refused_patch_currency.text
    assert refused_patch_currency.json()["error"]["code"] == "multi_currency_disabled"

    stored = fx_admin_client.get(f"/api/v1/price-lists/{list_body['id']}")
    assert stored.status_code == 200, stored.text
    assert stored.json()["currency_code"] == GBP
    assert stored.json()["prices_include_tax"] is False

    refused_reprice = fx_admin_client.post(
        f"/api/v1/price-lists/{list_body['id']}/reprice",
        json={"dry_run": True},
        headers={**idempotency_headers(), "If-Match": f'"{list_body["version"]}"'},
    )
    assert refused_reprice.status_code == 422, refused_reprice.text
    reprice_error = refused_reprice.json()["error"]
    assert reprice_error["code"] == "multi_currency_disabled"
    assert reprice_error["details"]["price_list_id"] == list_body["id"]
    # Reprice refused before resolution: details carry the list identity, no
    # rate, and nothing was audited.
    assert "rate" not in reprice_error["details"]

    fx_session.expire_all()
    # No exchange_rate row was written. "Not read" is not directly observable;
    # it is pinned above by the 422 firing before resolution, carrying only
    # currency/list identity in its details.
    assert (
        fx_session.execute(select(func.count()).select_from(ExchangeRate)).scalar_one()
        == rates_before
    )
    repriced_actions = fx_session.execute(
        select(func.count())
        .select_from(AuditEvent)
        .where(AuditEvent.action == "sales.price_list_repriced")
    ).scalar_one()
    assert repriced_actions == 0
    unchanged = fx_admin_client.get(f"/api/v1/price-lists/{list_body['id']}")
    assert unchanged.status_code == 200, unchanged.text
    assert unchanged.json()["version"] == list_body["version"]


# ---------------------------------------------------------------------------
# Wizbit's four rulings on the spec gaps (27 December): section 5.2 elevation,
# section 5.3 response field, goods-receipt currency inheritance, section 6.3
# base-only WAC.
# ---------------------------------------------------------------------------


def test_FX_04_currency_without_a_rate_still_requires_currency_edit_scope(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """32B section 5.2: naming a currency with no rate is still an override."""

    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.300000000000")
    w = world(fx_admin_client)
    suffix = uuid.uuid4().hex[:8]
    buyer = create_user(
        fx_session,
        login=f"buyer-{suffix}",
        password=PASSWORD,
        permission_codes=[
            "purchasing:order:view",
            "purchasing:order:create",
            "purchasing:order:edit",
        ],
    )
    sign_in(fx_admin_client, platform_engine, buyer.login, PASSWORD)

    # currency_code on its own: no exchange_rate, no rate_source. That used to
    # walk straight past the elevation an explicit rate demands.
    denied = fx_admin_client.post(
        "/api/v1/purchase-orders",
        json=_po_payload(w, currency_code=EUR),
        headers=idempotency_headers(),
    )
    assert denied.status_code == 403, denied.text
    assert denied.json()["error"]["code"] == "forbidden"
    assert denied.json()["error"]["details"]["required_scope"] == "accounting:currency:edit"
    assert fx_session.execute(select(func.count()).select_from(PurchaseOrder)).scalar_one() == 0

    # With the elevation the same payload resolves the feed rate instead.
    sign_in(fx_admin_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    allowed = fx_admin_client.post(
        "/api/v1/purchase-orders",
        json=_po_payload(w, currency_code=EUR),
        headers=idempotency_headers(),
    )
    assert allowed.status_code == 201, allowed.text
    body: dict[str, Any] = allowed.json()
    assert body["currency_code"] == EUR
    assert dec(body["exchange_rate"]) == Decimal("1.30")
    assert body["rate_source"] == "FEED"


def test_FX_04_rate_feed_variance_pct_is_carried_on_the_response(
    fx_admin_client: TestClient,
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """32B section 5.3: the advisory tolerance warning reaches the client."""

    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.000000000000")
    w = world(fx_admin_client)

    beyond = fx_admin_client.post(
        "/api/v1/purchase-orders",
        json=_po_payload(
            w, currency_code=EUR, exchange_rate="1.060000000000", rate_source="MANUAL"
        ),
        headers=idempotency_headers(),
    )
    assert beyond.status_code == 201, beyond.text
    beyond_body: dict[str, Any] = beyond.json()
    assert dec(beyond_body["exchange_rate"]) == Decimal("1.06")
    assert dec(beyond_body["rate_feed_variance_pct"]) == Decimal("6.00")
    assert dec(beyond_body["rate_feed_variance_pct"]) > FX_RATE_TOLERANCE_PCT

    # The warning is readable again from the document itself.
    reread = fx_admin_client.get(f"/api/v1/purchase-orders/{beyond_body['id']}")
    assert reread.status_code == 200, reread.text
    assert dec(reread.json()["rate_feed_variance_pct"]) == Decimal("6.00")

    # Inside tolerance there is no warning to carry.
    within = fx_admin_client.post(
        "/api/v1/purchase-orders",
        json=_po_payload(
            w, currency_code=EUR, exchange_rate="1.040000000000", rate_source="MANUAL"
        ),
        headers=idempotency_headers(),
    )
    assert within.status_code == 201, within.text
    assert within.json()["rate_feed_variance_pct"] is None

    # Neither has a base-currency document: no conversion, no variance.
    base = standard_po(fx_admin_client, w)
    assert base["exchange_rate"] is None
    assert base["rate_feed_variance_pct"] is None


def test_goods_receipt_inherits_the_purchase_order_currency(
    fx_admin_client: TestClient,
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An FC purchase order keeps one currency chain through the goods door."""

    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.250000000000")
    w = invoice_world(fx_admin_client, fx_session)
    order = standard_po(
        fx_admin_client,
        w,
        currency_code=EUR,
        lines=[line_payload(w["product"]["id"], quantity="5", unit_cost="10.0000")],
    )
    confirmed = command(fx_admin_client, order["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    po: dict[str, Any] = confirmed.json()
    assert po["currency_code"] == EUR

    # No currency_code in the payload: the receipt takes the order's currency
    # and resolves the rate for its own receipt date (FX-04 look-back).
    grn = post_receipt_ok(
        fx_admin_client,
        {
            "purchase_order_id": po["id"],
            "lines": [receipt_line(po, quantity="5", location_id=w["location"]["id"])],
        },
    )
    assert grn["currency_code"] == EUR
    assert dec(grn["exchange_rate"]) == Decimal("1.25")
    assert grn["rate_source"] == "FEED"
    assert dec(grn["receipt_net_total"]) == Decimal("50.00")
    assert dec(grn["receipt_net_total_base"]) == Decimal("40.00")
    assert grn["base_currency_code"] == GBP


def test_FX_05_receipt_blends_wac_from_the_base_currency_unit_cost(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """32B section 6.3: WAC is base-only, so receiving converts the unit cost."""

    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.250000000000")
    w = invoice_world(fx_admin_client, fx_session)
    order = standard_po(
        fx_admin_client,
        w,
        currency_code=EUR,
        lines=[line_payload(w["product"]["id"], quantity="5", unit_cost="10.0000")],
    )
    confirmed = command(fx_admin_client, order["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    po: dict[str, Any] = confirmed.json()
    grn = post_receipt_ok(
        fx_admin_client,
        {
            "purchase_order_id": po["id"],
            "lines": [receipt_line(po, quantity="5", location_id=w["location"]["id"])],
        },
    )
    # The document stays in EUR...
    assert dec(grn["receipt_net_total"]) == Decimal("50.00")
    assert dec(grn["receipt_net_total_base"]) == Decimal("40.00")
    # ...but the stock engine blends base currency: 10.00 EUR / 1.25 = 8.00,
    # never the document-currency 10.00. A NULL rate (GBP) passes through, so
    # flag-off behaviour is byte-identical.
    assert product_wac(platform_engine, w["product"]["id"]) == Decimal("8.0000")
    assert DocumentCurrencyService(fx_session).base_unit_cost("10.0000", None) == Decimal("10.0000")
    assert DocumentCurrencyService(fx_session).base_unit_cost("10.0000", Decimal("1.25")) == (
        Decimal("8.0000")
    )
