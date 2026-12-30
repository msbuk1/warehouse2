"""Budget CSV import and export (feature 26 slice 4, R2R-77)."""

from __future__ import annotations

import random
import uuid
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, UnprocessableError
from app.domains.finance.budgets.importing import (
    MAX_LISTED_ERRORS,
    BudgetImportService,
    ImportPlan,
)
from app.domains.finance.budgets.models import Budget
from app.domains.finance.dimensions.services import DimensionRegistry
from app.domains.finance.ledger.models import JournalEntry
from app.domains.platform.models import AuditEvent
from app.tests.finance.test_budgets import (
    URL,
    _account,
    _activate,
    _amounts,
    _any_version,
    _budget,
    _row,
    _year,
)
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers

HEAD = "account_code,period,dimension,amount"


def _file(*lines: str, head: str = HEAD) -> bytes:
    return "\r\n".join((head, *lines)).encode()


def _check(session: Session, budget: Budget, content: bytes) -> ImportPlan:
    return BudgetImportService(session).check(budget_id=budget.id, content=content)


def _import(session: Session, budget: Budget, content: bytes) -> None:
    BudgetImportService(session).import_csv(
        actor="test", budget_id=budget.id, check_version=_any_version, content=content
    )
    session.commit()


def _grid(session: Session, budget: Budget) -> dict[tuple[str, str], list[str | None]]:
    session.expire_all()
    return {
        (
            row.account_code,
            ";".join(f"{entry.dimension_code}={entry.value_code}" for entry in row.dimensions),
        ): [None if amount is None else str(amount) for amount in row.amounts]
        for row in BudgetImportService(session).view(budget).rows
    }


def _counts(plan: ImportPlan) -> tuple[int, int, int, int]:
    return plan.added, plan.changed, plan.cleared, plan.unchanged


def _department(session: Session) -> None:
    registry = DimensionRegistry(session)
    dimension = registry.create(actor="test", code="DEPT", name="Department", required_for="NONE")
    for code in ("OPS", "WEB"):
        registry.create_value(actor="test", dimension_id=dimension.id, code=code, name=code.title())
    session.commit()


def test_import_sets_clears_and_leaves_amounts(ledger_session: Session) -> None:
    session = ledger_session
    cost = _account(session, "7100", "EXPENSE")
    _account(session, "4900", "REVENUE")
    other = _account(session, "7200", "EXPENSE")
    budget = _budget(session, _year(session), _row(cost, _amounts()), _row(other, _amounts("7.00")))
    content = _file("7100,1,,250.5", "7100,2,,", "7100,3,,100", "4900,12,,1000.00")

    plan = _check(session, budget, content)
    assert (plan.errors, plan.line_count, _counts(plan)) == ([], 4, (1, 1, 1, 1))
    assert _grid(session, budget)[("7100", "")] == ["100.00"] * 12  # a check saves nothing

    _import(session, budget, content)
    grid = _grid(session, budget)
    assert grid[("7100", "")] == ["250.50", None, *["100.00"] * 10]
    # Income is typed as a positive figure, as in the grid.
    assert grid[("4900", "")] == [None] * 11 + ["1000.00"]
    assert grid[("7200", "")] == ["7.00"] * 12
    assert _counts(_check(session, budget, content)) == (0, 0, 0, 4)


def test_import_keeps_dimension_rows_apart(ledger_session: Session) -> None:
    session = ledger_session
    _account(session, "7100", "EXPENSE")
    _department(session)
    budget = _budget(session, _year(session))
    _import(session, budget, _file("7100,1,dept=ops,10", "7100,1,DEPT = WEB,20", "7100,1,,30"))
    assert {key: amounts[0] for key, amounts in _grid(session, budget).items()} == {
        ("7100", "DEPT=OPS"): "10.00",
        ("7100", "DEPT=WEB"): "20.00",
        ("7100", ""): "30.00",
    }


def test_one_bad_line_stops_the_whole_file_and_every_error_is_listed(
    ledger_session: Session,
) -> None:
    session = ledger_session
    _account(session, "7100", "EXPENSE")
    _account(session, "1900", "ASSET")
    _department(session)
    budget = _budget(session, _year(session))
    content = _file(
        "7100,1,,10",
        "9999,13,,1.234",
        '7100,2,,"1,000.00"',
        "7100,01,,11",
        "1900,1,,5",
        "7100,3,DEPT,1",
        "7100,3,TEAM=OPS,1",
        "7100,3,DEPT=XYZ,1",
        "7100,3,DEPT=OPS;DEPT=WEB,1",
        ",,,£5",
        "7100,4,,99999999999999999",
    )
    errors = [(error.row, error.column) for error in _check(session, budget, content).errors]
    assert errors == [
        (3, "account_code"),
        (3, "period"),
        (3, "amount"),
        (4, "amount"),
        (5, "period"),  # the same period as row 2
        (6, "account_code"),
        (7, "dimension"),
        (8, "dimension"),
        (9, "dimension"),
        (10, "dimension"),
        (11, "account_code"),
        (11, "period"),
        (11, "amount"),
        (12, "amount"),
    ]
    with pytest.raises(UnprocessableError, match="Nothing was imported") as caught:
        _import(session, budget, content)
    session.rollback()
    assert caught.value.details is not None
    assert caught.value.details["error_count"] == len(errors)
    assert _grid(session, budget) == {}


@pytest.mark.parametrize(
    ("content", "message"),
    [
        (b"", "File is empty"),
        (b"\xff\xfe\x00", "not valid UTF-8"),
        (_file(), "no lines"),
        (_file("7100,1", head="account_code,period"), "amount is missing"),
        (_file("7100,1,1,1", head="account_code,period,amount,note"), "note is not used"),
        (_file("7100,1,1,1", head="account_code,period,amount,Amount"), "given twice"),
        (_file("7100,1,,1,9"), "Expected 4 column"),
    ],
)
def test_a_file_of_the_wrong_shape_is_refused(
    ledger_session: Session, content: bytes, message: str
) -> None:
    session = ledger_session
    _account(session, "7100", "EXPENSE")
    plan = _check(session, _budget(session, _year(session)), content)
    assert [message in error.message for error in plan.errors] == [True]
    assert plan.rows == []


def test_a_file_over_the_line_limit_is_refused(
    ledger_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.domains.finance.budgets.importing.MAX_LINES", 2)
    session = ledger_session
    _account(session, "7100", "EXPENSE")
    budget = _budget(session, _year(session))
    plan = _check(session, budget, _file("7100,1,,1", "7100,2,,1", "7100,3,,1"))
    assert [error.row for error in plan.errors] == [4]


def test_inactive_account_can_be_cleared_or_left_but_not_changed(ledger_session: Session) -> None:
    session = ledger_session
    cost = _account(session, "7100", "EXPENSE")
    budget = _budget(session, _year(session), _row(cost, _amounts()))
    cost.is_active = False
    session.commit()

    # A downloaded file can go straight back, even with an account since retired.
    unchanged = BudgetImportService(session).export_csv(budget)
    assert _counts(_check(session, budget, unchanged)) == (0, 0, 0, 12)
    assert _check(session, budget, unchanged).errors == []
    [error] = _check(session, budget, _file("7100,1,,5")).errors
    assert "7100 is inactive" in error.message
    _import(session, budget, _file(*(f"7100,{number},," for number in range(1, 13))))
    assert _grid(session, budget) == {}


def test_only_a_draft_can_be_imported_into(ledger_session: Session) -> None:
    session = ledger_session
    cost = _account(session, "7100", "EXPENSE")
    budget = _budget(session, _year(session), _row(cost, _amounts()))
    _activate(session, budget)
    with pytest.raises(ConflictError):
        _check(session, budget, _file("7100,1,,1"))
    with pytest.raises(ConflictError):
        _import(session, budget, _file("7100,1,,1"))


def test_property_a_downloaded_budget_imports_into_an_equal_budget(ledger_session: Session) -> None:
    session = ledger_session
    _department(session)
    codes = [
        _account(session, code, "REVENUE" if code < "5" else "EXPENSE").code
        for code in ("4900", "4910", "7100", "7110")
    ]
    year = _year(session)
    rng = random.Random(26)
    for _ in range(5):
        lines = [
            f"{code},{period},{dimension},{Decimal(rng.randint(-(10**7), 10**7)).scaleb(-2)}"
            for code in codes
            for dimension in ("", "DEPT=OPS", "DEPT=WEB")
            for period in range(1, 13)
            if rng.random() < 0.6
        ]
        rng.shuffle(lines)
        source, target = _budget(session, year), _budget(session, year)
        _import(session, source, _file(*lines))
        _import(session, target, BudgetImportService(session).export_csv(source))
        assert _grid(session, source) == _grid(session, target)
        assert sum(
            amount is not None for row in _grid(session, target).values() for amount in row
        ) == len(lines)


def test_empty_budget_downloads_a_blank_line_for_each_usable_account(
    ledger_session: Session,
) -> None:
    session = ledger_session
    _account(session, "7100", "EXPENSE")
    _account(session, "1900", "ASSET")
    retired = _account(session, "7200", "EXPENSE")
    retired.is_active = False
    header = _account(session, "7300", "EXPENSE")
    header.is_header = True
    session.commit()
    budget = _budget(session, _year(session))
    content = BudgetImportService(session).export_csv(budget)
    text = content.decode("utf-8-sig").splitlines()
    assert text[0] == "account_code,account_name,period,dimension,amount"
    assert "7100,Account 7100,12,," in text
    assert not [line for line in text if line.startswith(("1900", "7200", "7300"))]
    # Sent back unfilled, it changes nothing.
    plan = _check(session, budget, content)
    assert plan.errors == [] and plan.rows == [] and plan.unchanged == len(text) - 1


def test_import_api_round_trip(admin_client: TestClient, ledger_session: Session) -> None:
    client, session = admin_client, ledger_session
    _account(session, "7100", "EXPENSE")
    budget = _budget(session, _year(session))
    url = f"{URL}/{budget.id}"
    etag = client.get(url).headers["ETag"]
    csv = {"Content-Type": "text/csv"}

    bad = _file(*(f"9999,{number % 12 + 1},,1" for number in range(MAX_LISTED_ERRORS + 5)))
    checked = client.post(f"{url}/import/check", content=bad, headers=csv)
    assert checked.status_code == 200, checked.text
    assert checked.json()["error_count"] == MAX_LISTED_ERRORS + 5
    assert len(checked.json()["errors"]) == MAX_LISTED_ERRORS
    assert checked.json()["errors"][0] == {
        "row": 2,
        "column": "account_code",
        "message": "Account 9999 does not exist.",
        "value": "9999",
    }
    write = {**csv, **idempotency_headers(), "If-Match": etag}
    refused = client.post(f"{url}/import", content=bad, headers=write)
    assert refused.status_code == 422, refused.text
    assert client.get(url).headers["ETag"] == etag

    good = _file("7100,1,,12.50")
    assert client.post(f"{url}/import/check", content=good, headers=csv).json()["added"] == 1
    write = {**write, **idempotency_headers()}
    saved = client.post(f"{url}/import", content=good, headers=write)
    assert saved.status_code == 200, saved.text
    assert saved.json()["rows"][0]["amounts"][0] == "12.50"
    # Sent twice, it is saved once; a later import needs the new version.
    assert client.post(f"{url}/import", content=good, headers=write).json() == saved.json()
    stale = client.post(f"{url}/import", content=good, headers={**write, **idempotency_headers()})
    assert stale.status_code == 409

    download = client.get(f"{url}/amounts.csv")
    assert download.headers["content-type"] == "text/csv; charset=utf-8"
    assert "budget-v1.csv" in download.headers["content-disposition"]
    assert "7100,Account 7100,1,,12.50" in download.content.decode("utf-8-sig")

    event = session.execute(
        select(AuditEvent).where(AuditEvent.action == "finance.budget_imported")
    ).scalar_one()
    assert event.after_values is not None
    assert event.after_values["line_count"] == 1 and len(event.after_values["lines"]) == 1
    # R2R-80: importing never posts.
    assert session.execute(select(func.count()).select_from(JournalEntry)).scalar_one() == 0


def test_import_needs_the_edit_permission(
    ledger_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    budget = _budget(ledger_session, _year(ledger_session))
    create_user(
        ledger_session,
        login="reader",
        password="correct-horse-battery",
        permission_codes=["accounting:budget:view"],
    )
    url = f"{URL}/{budget.id}"
    headers = {**idempotency_headers(), "If-Match": f'"{budget.version}"'}
    assert ledger_client.get(f"{url}/amounts.csv").status_code == 401
    sign_in(ledger_client, platform_engine, "reader", "correct-horse-battery")
    assert ledger_client.get(f"{url}/amounts.csv").status_code == 200
    assert ledger_client.get(f"{URL}/{uuid.uuid4()}/amounts.csv").status_code == 404
    for action in ("import/check", "import"):
        response = ledger_client.post(f"{url}/{action}", content=_file(), headers=headers)
        assert response.status_code == 403
