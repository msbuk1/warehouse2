"""Budget, supplier-item and price-list reporting views (issue 199, QRY-09).

Migration ``20261231_0083`` added three hand-written views —
``reporting_budgets``, ``reporting_supplier_items`` and
``reporting_price_lists`` — on the natural-key terms of issue 198: no
UUID columns, business codes and names throughout. These tests prove
the views exist with the expected columns, round-trip real rows
through them, are approved by the query writer, and carry the
assistant registry permissions and finance gating of AST-06.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from app.domains.assistant.registry import (
    ASSISTANT_VIEWS,
    AssistantQueryRefused,
    require_view,
    visible_columns,
)
from app.domains.catalog.models import ItemSupplier
from app.domains.finance.budgets.models import Budget, BudgetLine
from app.domains.finance.currency.models import Currency
from app.domains.finance.dimensions.models import Dimension, DimensionValue
from app.domains.finance.ledger.models import Account, AccountingPeriod, FiscalYear
from app.domains.identity.context import ActorContext
from app.domains.identity.policy import ASSISTANT_USE_PERMISSION
from app.domains.partners.models import Supplier
from app.domains.reporting.querywriter import (
    APPROVED_VIEWS,
    introspect_views,
    validate_raw_sql,
)
from app.domains.sales.pricing.models import (
    PriceList,
    PriceListBreak,
    PriceListProduct,
    PriceListRange,
)
from app.tests.masterdata_helpers import create_customer, create_product, create_uom

NEW_VIEWS = {
    "reporting_budgets",
    "reporting_supplier_items",
    "reporting_price_lists",
}

EXPECTED_COLUMNS = {
    "reporting_budgets": {
        "fiscal_year_name",
        "fiscal_year_start_date",
        "fiscal_year_end_date",
        "fiscal_year_status",
        "version_number",
        "budget_name",
        "budget_status",
        "account_code",
        "account_name",
        "account_type",
        "period_number",
        "period_start_date",
        "period_end_date",
        "period_status",
        "amount",
        "dimensions",
        "dimension_value_names",
        "dimension_names",
    },
    "reporting_supplier_items": {
        "supplier_code",
        "supplier_name",
        "product_code",
        "product_name",
        "supplier_part_number",
        "unit_cost",
        "currency_code",
        "lead_time_days",
        "moq",
        "order_multiple",
        "is_default",
        "incoterm_code",
        "incoterm_version",
        "incoterm_location",
        "is_active",
    },
    "reporting_price_lists": {
        "price_list_name",
        "customer_code",
        "customer_name",
        "valid_from",
        "valid_to",
        "product_code",
        "product_name",
        "row_kind",
        "minimum_quantity",
        "unit_price",
        "currency_code",
        "prices_include_tax",
        "price_list_is_active",
    },
}


def _actor(*permissions: str) -> ActorContext:
    return ActorContext(
        user_id=uuid.uuid4(),
        login="admin",
        display_name="Admin",
        permissions=frozenset(permissions),
        location_scope=None,
    )


def _ensure_gbp(session: Session) -> None:
    if session.get(Currency, "GBP") is None:
        session.add(Currency(code="GBP", name="Pound sterling", symbol="GBP"))
        session.flush()


# --- QRY-09: the three views exist, carry no UUIDs, and are approved ----


def test_QRY_09_issue_199_views_exist_without_uuid_columns(
    reporting_session: Session,
) -> None:
    views = introspect_views(reporting_session)

    for name in NEW_VIEWS:
        assert name in views, name
        columns = views[name]
        assert columns, name
        for column in columns:
            assert column.data_type != "uuid", (name, column)
            assert not column.name.endswith("_id"), (name, column)
            assert not column.name.endswith("_ids"), (name, column)
        assert EXPECTED_COLUMNS[name] <= {column.name for column in columns}, name


def test_QRY_09_issue_199_views_are_querywriter_approved() -> None:
    assert set(APPROVED_VIEWS) >= NEW_VIEWS
    for name in NEW_VIEWS:
        validation = validate_raw_sql(f"SELECT * FROM {name}")
        assert validation.statement == f"SELECT * FROM {name}"


def test_QRY_09_issue_199_views_carry_view_comments(
    reporting_session: Session,
) -> None:
    comments = reporting_session.execute(
        text(
            "SELECT c.relname, obj_description(c.oid) FROM pg_class c WHERE c.relname = ANY(:views)"
        ),
        {"views": sorted(NEW_VIEWS)},
    ).all()
    by_name = {str(name): comment for name, comment in comments}
    assert set(by_name) == NEW_VIEWS
    for name, comment in by_name.items():
        assert comment, name
        assert "issue 199" in comment, name


# --- AST-06: registry permissions and finance gating ---------------------


def test_AST_06_issue_199_registry_permissions_and_finance_columns() -> None:
    budgets = ASSISTANT_VIEWS["reporting_budgets"]
    assert budgets.permission == "reports:financial:view"
    assert budgets.finance_columns == {"amount"}

    supplier_items = ASSISTANT_VIEWS["reporting_supplier_items"]
    assert supplier_items.permission == "catalog:product:view"
    assert supplier_items.finance_columns == {"unit_cost"}

    price_lists = ASSISTANT_VIEWS["reporting_price_lists"]
    assert price_lists.permission == "sales:pricing:view"
    assert price_lists.finance_columns == {"unit_price"}


def test_AST_06_issue_199_finance_columns_hidden_without_finance_permission(
    reporting_session: Session,
) -> None:
    views = introspect_views(reporting_session)

    cases = [
        ("reporting_budgets", "reports:financial:view", "amount"),
        ("reporting_supplier_items", "catalog:product:view", "unit_cost"),
        ("reporting_price_lists", "sales:pricing:view", "unit_price"),
    ]
    for view_name, permission, finance_column in cases:
        entry = ASSISTANT_VIEWS[view_name]
        columns = views[view_name]

        actor = _actor(ASSISTANT_USE_PERMISSION, permission)
        assert require_view(actor, view_name) == entry
        visible = visible_columns(actor, entry, columns)
        assert finance_column not in visible, view_name
        assert "amount" not in visible or view_name != "reporting_budgets"

        finance_actor = _actor(ASSISTANT_USE_PERMISSION, permission, "assistant:finance:view")
        assert finance_column in visible_columns(finance_actor, entry, columns), view_name

        outsider = _actor(ASSISTANT_USE_PERMISSION)
        with pytest.raises(AssistantQueryRefused):
            require_view(outsider, view_name)


# --- Row round-trips through the views -----------------------------------


def test_QRY_09_reporting_budgets_round_trips_a_budget_line(
    reporting_session: Session, platform_engine: Engine
) -> None:
    account = Account(code="8199", name="Budget 199 Account", account_type="EXPENSE")
    dimension = Dimension(code="REGION199", name="Region 199")
    reporting_session.add_all([account, dimension])
    reporting_session.flush()
    value = DimensionValue(dimension_id=dimension.id, code="NW199", name="North West 199")
    reporting_session.add(value)
    fiscal_year = FiscalYear(
        name="FY199",
        start_month=4,
        start_date=date(2026, 4, 1),
        end_date=date(2027, 3, 31),
        status="OPEN",
    )
    reporting_session.add(fiscal_year)
    reporting_session.flush()
    period = AccountingPeriod(
        fiscal_year_id=fiscal_year.id,
        period_number=1,
        start_date=date(2026, 4, 1),
        end_date=date(2026, 4, 30),
        status="OPEN",
        ar_cutoff_date=date(2026, 4, 30),
        ap_cutoff_date=date(2026, 4, 30),
    )
    reporting_session.add(period)
    reporting_session.flush()

    draft = Budget(
        fiscal_year_id=fiscal_year.id,
        version_number=1,
        name="Budget 199 Draft",
        status="DRAFT",
    )
    active = Budget(
        fiscal_year_id=fiscal_year.id,
        version_number=2,
        name="Budget 199 Active",
        status="ACTIVE",
        activated_by="tester",
        activated_at=datetime(2026, 1, 1, tzinfo=UTC),
    )
    reporting_session.add_all([draft, active])
    reporting_session.flush()
    dimensions = [{"dimension_id": str(dimension.id), "value_id": str(value.id)}]
    reporting_session.add_all(
        [
            BudgetLine(
                budget_id=draft.id,
                account_id=account.id,
                period_id=period.id,
                dimensions=dimensions,
                amount=Decimal("-250.50"),
            ),
            BudgetLine(
                budget_id=active.id,
                account_id=account.id,
                period_id=period.id,
                dimensions=[],
                amount=Decimal("100.00"),
            ),
        ]
    )
    reporting_session.commit()

    with platform_engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT fiscal_year_name, version_number, budget_name, budget_status, "
                "account_code, account_name, period_number, amount, dimensions, "
                "dimension_value_names, dimension_names "
                "FROM reporting_budgets WHERE fiscal_year_name = 'FY199' "
                "ORDER BY version_number"
            )
        ).all()

    assert len(rows) == 2
    draft_row, active_row = rows
    assert draft_row.budget_name == "Budget 199 Draft"
    assert draft_row.budget_status == "DRAFT"
    assert draft_row.version_number == 1
    assert draft_row.account_code == "8199"
    assert draft_row.period_number == 1
    assert draft_row.amount == Decimal("-250.50")
    assert draft_row.dimensions == {"REGION199": "NW199"}
    assert draft_row.dimension_value_names == {"REGION199": "North West 199"}
    assert draft_row.dimension_names == {"REGION199": "Region 199"}
    # Non-active versions stay visible beside the ACTIVE one.
    assert active_row.budget_status == "ACTIVE"
    assert active_row.dimensions == {}
    assert active_row.dimension_value_names == {}


def test_QRY_09_reporting_supplier_items_round_trips_a_supplier_item(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    uom = create_uom(admin_client, code="EA199")
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-199")
    supplier = Supplier(code="SUP199", name="Supplier 199")
    reporting_session.add(supplier)
    reporting_session.flush()
    reporting_session.add(
        ItemSupplier(
            product_id=uuid.UUID(product["id"]),
            supplier_id=supplier.id,
            supplier_part_number="SPN-199",
            unit_cost=Decimal("9.99"),
            lead_time_days=5,
            moq=Decimal("10"),
            order_multiple=Decimal("5"),
            is_default=True,
        )
    )
    reporting_session.commit()

    with platform_engine.connect() as connection:
        row = connection.execute(
            text(
                "SELECT supplier_code, supplier_name, product_code, product_name, "
                "supplier_part_number, unit_cost, currency_code, lead_time_days, "
                "moq, order_multiple, is_default, incoterm_code, is_active "
                "FROM reporting_supplier_items WHERE supplier_code = 'SUP199'"
            )
        ).one()

    assert row.supplier_name == "Supplier 199"
    assert row.product_code == "SKU-199"
    assert row.supplier_part_number == "SPN-199"
    assert row.unit_cost == Decimal("9.99")
    assert row.currency_code == "GBP"
    assert row.lead_time_days == 5
    assert row.moq == Decimal("10")
    assert row.order_multiple == Decimal("5")
    assert row.is_default is True
    assert row.incoterm_code is None
    assert row.is_active is True


def test_QRY_09_reporting_price_lists_round_trip_base_and_break_rows(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    _ensure_gbp(reporting_session)
    reporting_session.flush()
    uom = create_uom(admin_client, code="EA198")
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-198")
    customer = create_customer(admin_client, code="CUS199", name="Customer 199")

    general = PriceList(name="General 199", currency_code="GBP")
    specific = PriceList(
        name="Customer 199 List",
        currency_code="GBP",
        customer_id=uuid.UUID(customer["id"]),
    )
    reporting_session.add_all([general, specific])
    reporting_session.flush()
    valid_range = PriceListRange(
        price_list_id=general.id,
        valid_from=date(2026, 1, 1),
        valid_to=None,
    )
    customer_range = PriceListRange(price_list_id=specific.id)
    reporting_session.add_all([valid_range, customer_range])
    reporting_session.flush()
    priced = PriceListProduct(
        range_id=valid_range.id,
        product_id=uuid.UUID(product["id"]),
        unit_price=Decimal("10.00"),
    )
    reporting_session.add(priced)
    reporting_session.flush()
    reporting_session.add(
        PriceListBreak(
            price_list_product_id=priced.id,
            min_qty=Decimal("10"),
            unit_price=Decimal("9.00"),
        )
    )
    reporting_session.add(
        PriceListProduct(
            range_id=customer_range.id,
            product_id=uuid.UUID(product["id"]),
            unit_price=Decimal("8.00"),
        )
    )
    reporting_session.commit()

    with platform_engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT price_list_name, customer_code, customer_name, valid_from, "
                "valid_to, product_code, row_kind, minimum_quantity, unit_price, "
                "currency_code, prices_include_tax "
                "FROM reporting_price_lists "
                "WHERE price_list_name IN ('General 199', 'Customer 199 List') "
                "ORDER BY price_list_name, row_kind"
            )
        ).all()

    assert len(rows) == 3
    by_kind = {(row.price_list_name, row.row_kind): row for row in rows}

    base = by_kind[("General 199", "BASE")]
    assert base.customer_code is None
    assert base.customer_name is None
    assert base.valid_from == date(2026, 1, 1)
    assert base.valid_to is None
    assert base.product_code == "SKU-198"
    assert base.minimum_quantity == Decimal("1")
    assert base.unit_price == Decimal("10.00")
    assert base.currency_code == "GBP"
    assert base.prices_include_tax is False

    brk = by_kind[("General 199", "BREAK")]
    assert brk.minimum_quantity == Decimal("10")
    assert brk.unit_price == Decimal("9.00")

    specific_row = by_kind[("Customer 199 List", "BASE")]
    assert specific_row.customer_code == "CUS199"
    assert specific_row.customer_name == "Customer 199"
    assert specific_row.unit_price == Decimal("8.00")


def test_QRY_09_issue_199_views_are_selectable(platform_engine: Engine) -> None:
    with platform_engine.connect() as connection:
        for name in sorted(NEW_VIEWS):
            count = connection.execute(text(f"SELECT COUNT(*) FROM {name}")).scalar_one()
            assert isinstance(count, int)
