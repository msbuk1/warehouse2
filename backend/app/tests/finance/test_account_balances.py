"""GL account balance and movement-history read API tests.

Covers the reporting slice pulled forward from feature 21: normal-side
balances (debit-normal ASSET/EXPENSE, credit-normal LIABILITY/EQUITY/
REVENUE), header-subtree rollups, as-at cutoffs, running balances across
filtered/paged ranges, reversal netting with both entries visible,
dimension snapshots on movement rows, closing entries, the
``accounting:account:view`` permission and the unknown-account 404.

Journal fixtures mirror ``test_ledger.py``: system accounts are posted
through their non-system ``<code>T`` mirrors (R2R-86) in an April 2026
fiscal year.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.finance.dimensions.models import Dimension, DimensionValue
from app.domains.finance.dimensions.services import DimensionRegistry
from app.domains.finance.ledger.models import (
    Account,
    AccountingPeriod,
    FiscalYear,
    JournalEntry,
)
from app.domains.finance.ledger.service import (
    AccountService,
    FiscalCalendarService,
    JournalPostingService,
)
from app.tests.identity.conftest import create_user, sign_in


def _account(session: Session, code: str) -> Account:
    account = AccountService(session).get_by_code(code)
    assert account is not None, code
    return account


def _manual_account(session: Session, code: str) -> Account:
    """Non-system mirror of a seeded account for manual-journal tests (R2R-86)."""
    source = _account(session, code)
    if not source.is_system:
        return source
    mirror = AccountService(session).get_by_code(f"{code}T")
    if mirror is not None:
        return mirror
    return AccountService(session).create(
        actor="test", code=f"{code}T", name=source.name, account_type=source.account_type
    )


def _line(
    session: Session,
    code: str,
    debit: str = "0",
    credit: str = "0",
    description: str | None = None,
    dimensions: list[dict[str, object]] | None = None,
) -> dict[str, Any]:
    line: dict[str, Any] = {
        "account_id": _manual_account(session, code).id,
        "debit": Decimal(debit),
        "credit": Decimal(credit),
        "description": description,
    }
    if dimensions is not None:
        line["dimensions"] = dimensions
    return line


def _generate(session: Session) -> FiscalYear:
    year = FiscalCalendarService(session).generate_fiscal_year(
        4, actor="admin", today=date(2026, 4, 15)
    )
    session.commit()
    return year


def _period(session: Session, fiscal_year_id: uuid.UUID, number: int) -> AccountingPeriod:
    return session.execute(
        select(AccountingPeriod).where(
            AccountingPeriod.fiscal_year_id == fiscal_year_id,
            AccountingPeriod.period_number == number,
        )
    ).scalar_one()


def _close_all_periods(session: Session, fiscal_year: FiscalYear) -> None:
    for number in range(1, 13):
        period = _period(session, fiscal_year.id, number)
        FiscalCalendarService(session).close_period(
            actor="admin", period_id=period.id, today=period.ap_cutoff_date + timedelta(days=1)
        )
        session.commit()


def _post(
    session: Session,
    lines: list[dict[str, Any]],
    *,
    document_date: date = date(2026, 4, 10),
    description: str = "Test journal",
) -> JournalEntry:
    entry = JournalPostingService(session).post(
        "admin", lines, document_date, description, today=document_date
    )
    session.commit()
    return entry


def _simple_lines(
    session: Session, debit_code: str, credit_code: str, amount: str
) -> list[dict[str, Any]]:
    return [
        _line(session, debit_code, debit=amount),
        _line(session, credit_code, credit=amount),
    ]


def _dec(value: object) -> Decimal:
    return Decimal(str(value))


def _balance(client: TestClient, account_id: uuid.UUID | str, **params: Any) -> dict[str, Any]:
    response = client.get(f"/api/v1/accounts/{account_id}/balance", params=params or None)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _movements(client: TestClient, account_id: uuid.UUID | str, **params: Any) -> dict[str, Any]:
    response = client.get(f"/api/v1/accounts/{account_id}/movements", params=params or None)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _dimension(
    session: Session, code: str, values: tuple[str, ...]
) -> tuple[Dimension, dict[str, DimensionValue]]:
    registry = DimensionRegistry(session)
    dimension = registry.create(
        actor="test", code=code, name=f"Dimension {code}", required_for="NONE"
    )
    created = {
        value_code: registry.create_value(
            actor="test", dimension_id=dimension.id, code=value_code, name=f"Value {value_code}"
        )
        for value_code in values
    }
    session.commit()
    return dimension, created


# ---------------------------------------------------------------------------
# Balances
# ---------------------------------------------------------------------------


def test_debit_normal_balance_reports_dr_minus_cr_and_totals(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    _post(ledger_session, _simple_lines(ledger_session, "1100", "4100", "250.00"))
    _post(
        ledger_session,
        _simple_lines(ledger_session, "1100", "4100", "50.00"),
        document_date=date(2026, 4, 12),
    )
    cash = _manual_account(ledger_session, "1100")

    body = _balance(admin_client, cash.id, as_at="2026-04-30")
    assert body["account_id"] == str(cash.id)
    assert body["account_code"] == "1100T"
    assert body["account_type"] == "ASSET"
    assert body["is_header"] is False
    assert body["normal_side"] == "DEBIT"
    assert body["as_at"] == "2026-04-30"
    assert _dec(body["balance"]) == Decimal("300.00")
    assert _dec(body["total_debit"]) == Decimal("300.00")
    assert _dec(body["total_credit"]) == Decimal("0")


def test_credit_normal_balance_reports_cr_minus_dr(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    _post(ledger_session, _simple_lines(ledger_session, "1100", "4100", "400.00"))
    # Debit the revenue account back by 100 (Cr cash): credit-normal 400 - 100.
    _post(
        ledger_session,
        [
            _line(ledger_session, "4100", debit="100.00"),
            _line(ledger_session, "1100", credit="100.00"),
        ],
        document_date=date(2026, 4, 12),
    )
    # EQUITY is credit-normal too: Retained Earnings mirror credited 75.
    _post(
        ledger_session,
        _simple_lines(ledger_session, "1100", "3200", "75.00"),
        document_date=date(2026, 4, 13),
    )
    ledger_session.commit()

    revenue = _balance(admin_client, _manual_account(ledger_session, "4100").id, as_at="2026-04-30")
    assert revenue["account_type"] == "REVENUE"
    assert revenue["normal_side"] == "CREDIT"
    assert _dec(revenue["balance"]) == Decimal("300.00")
    assert _dec(revenue["total_debit"]) == Decimal("100.00")
    assert _dec(revenue["total_credit"]) == Decimal("400.00")

    retained = _balance(
        admin_client, _manual_account(ledger_session, "3200").id, as_at="2026-04-30"
    )
    assert retained["account_type"] == "EQUITY"
    assert retained["normal_side"] == "CREDIT"
    assert _dec(retained["balance"]) == Decimal("75.00")


def test_expense_is_debit_normal_and_negative_balance_is_not_clamped(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    _post(ledger_session, _simple_lines(ledger_session, "5100", "1100", "100.00"))
    # Credit the expense account beyond its debits: 100 Dr - 130 Cr = -30.
    _post(
        ledger_session,
        [
            _line(ledger_session, "1100", debit="130.00"),
            _line(ledger_session, "5100", credit="130.00"),
        ],
        document_date=date(2026, 4, 12),
    )

    body = _balance(admin_client, _manual_account(ledger_session, "5100").id, as_at="2026-04-30")
    assert body["account_type"] == "EXPENSE"
    assert body["normal_side"] == "DEBIT"
    assert _dec(body["balance"]) == Decimal("-30.00")


def test_header_balance_rolls_up_descendants_recursively(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    service = AccountService(ledger_session)
    header = service.create(
        actor="test", code="8000", name="Cash Group", account_type="ASSET", is_header=True
    )
    mid = service.create(
        actor="test",
        code="8001",
        name="Cash Subgroup",
        account_type="ASSET",
        parent_id=header.id,
        is_header=True,
    )
    leaf_a = service.create(
        actor="test", code="8002", name="Cash A", account_type="ASSET", parent_id=mid.id
    )
    leaf_b = service.create(
        actor="test", code="8003", name="Cash B", account_type="ASSET", parent_id=header.id
    )
    counterparty = service.create(
        actor="test", code="8010", name="Cash Counterparty", account_type="LIABILITY"
    )
    ledger_session.commit()

    def post_to(account: Account, amount: str, doc_date: date) -> None:
        _post(
            ledger_session,
            [
                {"account_id": account.id, "debit": Decimal(amount), "credit": Decimal("0")},
                {"account_id": counterparty.id, "debit": Decimal("0"), "credit": Decimal(amount)},
            ],
            document_date=doc_date,
        )

    post_to(leaf_a, "100.00", date(2026, 4, 10))
    post_to(leaf_b, "40.00", date(2026, 4, 11))

    root = _balance(admin_client, header.id, as_at="2026-04-30")
    assert root["is_header"] is True
    assert _dec(root["balance"]) == Decimal("140.00")
    assert _dec(root["total_debit"]) == Decimal("140.00")

    subgroup = _balance(admin_client, mid.id, as_at="2026-04-30")
    assert subgroup["is_header"] is True
    assert _dec(subgroup["balance"]) == Decimal("100.00")

    leaf = _balance(admin_client, leaf_b.id, as_at="2026-04-30")
    assert leaf["is_header"] is False
    assert _dec(leaf["balance"]) == Decimal("40.00")

    # Header movement history carries the descendant lines with their own codes.
    history = _movements(admin_client, header.id)
    assert history["pagination"]["total"] == 2
    assert {row["account_code"] for row in history["data"]} == {"8002", "8003"}
    assert _dec(history["closing_balance"]) == Decimal("140.00")


def test_as_at_excludes_later_postings_and_defaults_to_today(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    _post(ledger_session, _simple_lines(ledger_session, "1100", "4100", "100.00"))
    _post(
        ledger_session,
        _simple_lines(ledger_session, "1100", "4100", "50.00"),
        document_date=date(2026, 4, 20),
    )
    cash = _manual_account(ledger_session, "1100")

    early = _balance(admin_client, cash.id, as_at="2026-04-15")
    assert _dec(early["balance"]) == Decimal("100.00")

    late = _balance(admin_client, cash.id, as_at="2026-04-30")
    assert _dec(late["balance"]) == Decimal("150.00")

    defaulted = _balance(admin_client, cash.id)
    assert defaulted["as_at"] == date.today().isoformat()
    assert _dec(defaulted["balance"]) == Decimal("150.00")


# ---------------------------------------------------------------------------
# Movements
# ---------------------------------------------------------------------------


def test_movements_running_balance_across_filtered_range_includes_opening(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    _post(
        ledger_session,
        _simple_lines(ledger_session, "1100", "4100", "100.00"),
        document_date=date(2026, 4, 5),
    )
    _post(
        ledger_session,
        _simple_lines(ledger_session, "1100", "4100", "50.00"),
        document_date=date(2026, 4, 15),
    )
    _post(
        ledger_session,
        [
            _line(ledger_session, "5100", debit="30.00"),
            _line(ledger_session, "1100", credit="30.00"),
        ],
        document_date=date(2026, 4, 25),
    )
    cash = _manual_account(ledger_session, "1100")

    filtered = _movements(admin_client, cash.id, from_date="2026-04-10", to_date="2026-04-20")
    assert _dec(filtered["opening_balance"]) == Decimal("100.00")
    assert filtered["pagination"]["total"] == 1
    assert len(filtered["data"]) == 1
    row = filtered["data"][0]
    assert row["accounting_date"] == "2026-04-15"
    assert row["journal_number"] is not None
    assert _dec(row["debit"]) == Decimal("50.00")
    # First row in the filtered range starts from the opening balance.
    assert _dec(row["running_balance"]) == Decimal("150.00")
    assert _dec(filtered["closing_balance"]) == Decimal("150.00")
    assert _dec(filtered["total_debit"]) == Decimal("50.00")
    assert _dec(filtered["total_credit"]) == Decimal("0")

    everything = _movements(admin_client, cash.id)
    assert _dec(everything["opening_balance"]) == Decimal("0")
    assert everything["pagination"]["total"] == 3
    assert [_dec(item["running_balance"]) for item in everything["data"]] == [
        Decimal("100.00"),
        Decimal("150.00"),
        Decimal("120.00"),
    ]
    assert _dec(everything["closing_balance"]) == Decimal("120.00")
    assert _dec(everything["total_debit"]) == Decimal("150.00")
    assert _dec(everything["total_credit"]) == Decimal("30.00")

    # Running balance stays correct on later pages too.
    page_two = _movements(admin_client, cash.id, page=2, page_size=2)
    assert page_two["pagination"] == {"page": 2, "page_size": 2, "total": 3, "pages": 2}
    assert len(page_two["data"]) == 1
    assert _dec(page_two["data"][0]["running_balance"]) == Decimal("120.00")
    assert _dec(page_two["closing_balance"]) == Decimal("120.00")


def test_movements_ordered_by_accounting_date_then_journal_number_then_line(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    first = _post(ledger_session, _simple_lines(ledger_session, "1100", "4100", "10.00"))
    second = _post(
        ledger_session,
        _simple_lines(ledger_session, "1100", "4100", "20.00"),
        document_date=date(2026, 4, 10),
    )
    cash = _manual_account(ledger_session, "1100")

    body = _movements(admin_client, cash.id)
    assert [row["journal_id"] for row in body["data"]] == [str(first.id), str(second.id)]
    assert [row["journal_number"] for row in body["data"]] == sorted(
        row["journal_number"] for row in body["data"]
    )
    assert all(row["line_number"] == 1 for row in body["data"])


def test_movements_rejects_from_date_after_to_date(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    cash = _manual_account(ledger_session, "1100")
    ledger_session.commit()
    response = admin_client.get(
        f"/api/v1/accounts/{cash.id}/movements",
        params={"from_date": "2026-04-20", "to_date": "2026-04-10"},
    )
    assert response.status_code == 422, response.text


# ---------------------------------------------------------------------------
# Reversal and closing entries
# ---------------------------------------------------------------------------


def test_reversal_nets_to_zero_while_both_lines_remain_visible(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    original = _post(
        ledger_session,
        [
            _line(ledger_session, "1100", debit="100.00", description="Receipt"),
            _line(ledger_session, "4100", credit="100.00"),
        ],
    )
    reversal = JournalPostingService(ledger_session).reverse(
        "admin",
        original.id,
        accounting_date=date(2026, 4, 12),
        description="Posted in error",
        today=date(2026, 4, 12),
    )
    ledger_session.commit()
    # Reversal representation: original flips to REVERSED, reversal is a new
    # POSTED entry whose reverses_id points back at the original.
    assert reversal.status == "POSTED"
    assert reversal.reverses_id == original.id
    ledger_session.expire_all()
    assert JournalPostingService(ledger_session).get(original.id).status == "REVERSED"

    cash = _manual_account(ledger_session, "1100")

    before_reversal = _balance(admin_client, cash.id, as_at="2026-04-10")
    assert _dec(before_reversal["balance"]) == Decimal("100.00")

    after_reversal = _balance(admin_client, cash.id, as_at="2026-04-30")
    assert _dec(after_reversal["balance"]) == Decimal("0")
    assert _dec(after_reversal["total_debit"]) == Decimal("100.00")
    assert _dec(after_reversal["total_credit"]) == Decimal("100.00")

    history = _movements(admin_client, cash.id)
    assert history["pagination"]["total"] == 2
    first_row, second_row = history["data"]
    assert first_row["journal_id"] == str(original.id)
    assert first_row["journal_status"] == "REVERSED"
    assert first_row["reversed_by_id"] == str(reversal.id)
    assert first_row["reverses_id"] is None
    assert first_row["description"] == "Receipt"
    assert _dec(first_row["running_balance"]) == Decimal("100.00")
    assert second_row["journal_id"] == str(reversal.id)
    assert second_row["journal_status"] == "POSTED"
    assert second_row["reverses_id"] == str(original.id)
    assert second_row["reversed_by_id"] is None
    assert _dec(second_row["running_balance"]) == Decimal("0")
    assert _dec(history["closing_balance"]) == Decimal("0")


def test_closing_entry_is_included_in_balance_and_history(
    admin_client: TestClient, ledger_session: Session
) -> None:
    fiscal_year = _generate(ledger_session)
    _post(ledger_session, _simple_lines(ledger_session, "1100", "4100", "1000.00"))
    _post(
        ledger_session,
        _simple_lines(ledger_session, "5100", "1100", "600.00"),
        document_date=date(2026, 4, 11),
    )
    _close_all_periods(ledger_session, fiscal_year)
    FiscalCalendarService(ledger_session).close_fiscal_year("admin", fiscal_year.id)
    ledger_session.commit()
    ledger_session.expire_all()
    closing = FiscalCalendarService(ledger_session).get_closing_journal(fiscal_year.id)
    assert closing is not None
    assert closing.is_closing is True
    assert closing.status == "POSTED"

    revenue = _balance(
        admin_client,
        _manual_account(ledger_session, "4100").id,
        as_at=fiscal_year.end_date.isoformat(),
    )
    # Original credit 1000 plus the closing debit 1000: both are included.
    assert _dec(revenue["total_credit"]) == Decimal("1000.00")
    assert _dec(revenue["total_debit"]) == Decimal("1000.00")
    assert _dec(revenue["balance"]) == Decimal("0")

    expense = _balance(
        admin_client,
        _manual_account(ledger_session, "5100").id,
        as_at=fiscal_year.end_date.isoformat(),
    )
    assert _dec(expense["total_debit"]) == Decimal("600.00")
    assert _dec(expense["total_credit"]) == Decimal("600.00")
    assert _dec(expense["balance"]) == Decimal("0")

    history = _movements(admin_client, _manual_account(ledger_session, "4100").id)
    closing_rows = [row for row in history["data"] if row["is_closing"]]
    assert len(closing_rows) == 1
    assert closing_rows[0]["journal_id"] == str(closing.id)
    assert _dec(closing_rows[0]["running_balance"]) == Decimal("0")


# ---------------------------------------------------------------------------
# Dimensions, permissions, 404
# ---------------------------------------------------------------------------


def test_dimensions_appear_on_movement_rows(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    _manual_account(ledger_session, "1100")
    _manual_account(ledger_session, "4100")
    ledger_session.commit()
    dept, dept_values = _dimension(ledger_session, "DEPT", ("OPS", "FIN"))

    _post(
        ledger_session,
        [
            _line(
                ledger_session,
                "1100",
                debit="80.00",
                dimensions=[{"dimension_id": str(dept.id), "value_id": str(dept_values["OPS"].id)}],
            ),
            _line(ledger_session, "4100", credit="80.00"),
        ],
    )
    cash = _manual_account(ledger_session, "1100")

    history = _movements(admin_client, cash.id)
    assert history["pagination"]["total"] == 1
    row = history["data"][0]
    assert row["dimensions"] == [
        {
            "dimension_id": str(dept.id),
            "dimension_code": "DEPT",
            "value_id": str(dept_values["OPS"].id),
            "value_code": "OPS",
            "source": "LINE",
        }
    ]


def test_balance_and_movements_require_account_view_permission(
    ledger_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    _generate(ledger_session)
    cash = _manual_account(ledger_session, "1100")
    ledger_session.commit()

    # Unauthenticated: 401 before any permission check.
    unauthenticated = ledger_client.get(f"/api/v1/accounts/{cash.id}/balance")
    assert unauthenticated.status_code == 401, unauthenticated.text

    # Authenticated but without accounting:account:view: 403 on both reads.
    create_user(
        ledger_session,
        login="balance-denied",
        password="password-123456",
        permission_codes=["catalog:product:view"],
    )
    sign_in(ledger_client, platform_engine, "balance-denied", "password-123456")
    for suffix in ("balance", "movements"):
        denied = ledger_client.get(f"/api/v1/accounts/{cash.id}/{suffix}")
        assert denied.status_code == 403, denied.text


def test_empty_history_returns_zero_balance_and_totals(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    cash = _manual_account(ledger_session, "1100")
    ledger_session.commit()

    balance = _balance(admin_client, cash.id, as_at="2026-04-30")
    assert _dec(balance["balance"]) == Decimal("0")
    assert _dec(balance["total_debit"]) == Decimal("0")
    assert _dec(balance["total_credit"]) == Decimal("0")

    history = _movements(admin_client, cash.id, from_date="2026-04-01", to_date="2026-04-30")
    assert history["data"] == []
    assert history["pagination"]["total"] == 0
    assert _dec(history["opening_balance"]) == Decimal("0")
    assert _dec(history["closing_balance"]) == Decimal("0")
    assert _dec(history["total_debit"]) == Decimal("0")
    assert _dec(history["total_credit"]) == Decimal("0")


def test_unknown_account_returns_404(admin_client: TestClient) -> None:
    unknown_id = uuid.uuid4()
    for suffix in ("balance", "movements"):
        response = admin_client.get(f"/api/v1/accounts/{unknown_id}/{suffix}")
        assert response.status_code == 404, response.text
