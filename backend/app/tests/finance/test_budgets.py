"""Budget tests (feature 26, R2R-76..78 and the no-posting half of R2R-80)."""

from __future__ import annotations

import random
import threading
import uuid
from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, UnprocessableError
from app.domains.finance.budgets.models import Budget, BudgetLine
from app.domains.finance.budgets.services import BudgetRow, BudgetService, dimension_key
from app.domains.finance.budgets.spreading import spread_by_percentages, spread_evenly
from app.domains.finance.dimensions.services import DimensionRegistry
from app.domains.finance.ledger.models import Account, FiscalYear, JournalEntry, JournalLine
from app.domains.finance.ledger.service import AccountService, FiscalCalendarService
from app.domains.identity.policy import ROLE_PERMISSION_BUNDLES
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers

ZERO = Decimal("0")
URL = "/api/v1/budgets"


def _any_version(_current: int) -> None:
    """Service tests skip the If-Match comparison; the API tests cover it."""


def _year(session: Session) -> FiscalYear:
    year = FiscalCalendarService(session).generate_fiscal_year(
        4, actor="admin", today=date(2026, 4, 15)
    )
    session.commit()
    return year


def _account(session: Session, code: str, account_type: str) -> Account:
    account = AccountService(session).create(
        actor="test", code=code, name=f"Account {code}", account_type=account_type
    )
    session.commit()
    return account


def _amounts(value: str | None = "100.00") -> list[Decimal | None]:
    return [None if value is None else Decimal(value)] * 12


def _row(
    account: Account, amounts: Sequence[Decimal | None], dimensions: Sequence[Any] = ()
) -> BudgetRow:
    return BudgetRow(account.id, dimension_key(dimensions), amounts)


def _budget(session: Session, year: FiscalYear, *rows: BudgetRow, name: str = "Plan") -> Budget:
    service = BudgetService(session)
    budget = service.create(actor="test", fiscal_year_id=year.id, name=name)
    if rows:
        service.update(actor="test", budget_id=budget.id, check_version=_any_version, rows=rows)
    session.commit()
    return budget


def _activate(session: Session, budget: Budget) -> None:
    BudgetService(session).activate(actor="test", budget_id=budget.id, check_version=_any_version)
    session.commit()


def _stored(session: Session, budget: Budget) -> list[Decimal]:
    return [
        line.amount
        for line in session.execute(
            select(BudgetLine)
            .join(BudgetLine.period)
            .where(BudgetLine.budget_id == budget.id)
            .order_by(BudgetLine.account_id, BudgetLine.period_id)
        ).scalars()
    ]


# ---------------------------------------------------------------------------
# R2R-76: versions and lifecycle
# ---------------------------------------------------------------------------


def test_R2R_76_one_active_budget_per_fiscal_year(ledger_session: Session) -> None:
    session = ledger_session
    year = _year(session)
    cost = _account(session, "7100", "EXPENSE")
    active = _budget(session, year, _row(cost, _amounts()))
    _activate(session, active)
    draft = _budget(session, year, _row(cost, _amounts()))

    # The database refuses a second active version even outside the service.
    draft.status = "ACTIVE"
    draft.activated_by = "test"
    draft.activated_at = active.activated_at
    with pytest.raises(IntegrityError, match="uq_budget_one_active_per_year"):
        session.flush()
    session.rollback()


def test_R2R_76_versions_number_within_the_fiscal_year(ledger_session: Session) -> None:
    session = ledger_session
    first_year, second_year = _year(session), _year(session)
    numbers = [
        _budget(session, year).version_number for year in (first_year, first_year, second_year)
    ]
    assert numbers == [1, 2, 1]


def test_R2R_76_activating_archives_the_previous_budget(ledger_session: Session) -> None:
    session = ledger_session
    year = _year(session)
    cost = _account(session, "7100", "EXPENSE")
    first = _budget(session, year, _row(cost, _amounts("10.00")))
    second = _budget(session, year, _row(cost, _amounts("20.00")))
    _activate(session, first)
    _activate(session, second)

    session.expire_all()
    assert (first.status, second.status) == ("ARCHIVED", "ACTIVE")
    assert second.activated_by == "test" and second.activated_at is not None
    assert _stored(session, first) == [Decimal("10.0000")] * 12  # nothing is deleted
    actions = (
        session.execute(
            select(AuditEvent.action)
            .where(AuditEvent.entity_type == "budget", AuditEvent.entity_id == str(first.id))
            .order_by(AuditEvent.id)
        )
        .scalars()
        .all()
    )
    assert actions[-2:] == ["finance.budget_activated", "finance.budget_archived"]


def test_R2R_76_active_budget_is_read_only(ledger_session: Session) -> None:
    session = ledger_session
    year = _year(session)
    cost = _account(session, "7100", "EXPENSE")
    budget = _budget(session, year, _row(cost, _amounts()))
    _activate(session, budget)
    service = BudgetService(session)
    common: dict[str, Any] = {
        "actor": "test",
        "budget_id": budget.id,
        "check_version": _any_version,
    }
    with pytest.raises(ConflictError, match="Copy it to a new draft"):
        service.update(**common, name="Changed")
    with pytest.raises(ConflictError):
        service.spread(
            **common, account_id=cost.id, dimensions=(), method="EVEN", amount=Decimal(1)
        )
    with pytest.raises(ConflictError):
        service.activate(**common)
    with pytest.raises(ConflictError):
        service.archive(**common)

    # Changing it means a new version.
    copy = service.copy(actor="test", budget_id=budget.id)
    assert (copy.status, copy.version_number, copy.copied_from_id) == ("DRAFT", 2, budget.id)


def test_R2R_76_empty_budget_cannot_be_activated(ledger_session: Session) -> None:
    budget = _budget(ledger_session, _year(ledger_session))
    with pytest.raises(UnprocessableError, match="at least one amount"):
        _activate(ledger_session, budget)


def test_R2R_76_unwanted_draft_is_archived(ledger_session: Session) -> None:
    budget = _budget(ledger_session, _year(ledger_session))
    BudgetService(ledger_session).archive(
        actor="test", budget_id=budget.id, check_version=_any_version
    )
    assert budget.status == "ARCHIVED"


def test_R2R_76_concurrent_activations_leave_one_active(
    ledger_session: Session, platform_engine: Engine
) -> None:
    session = ledger_session
    year = _year(session)
    cost = _account(session, "7100", "EXPENSE")
    ids = [_budget(session, year, _row(cost, _amounts())).id for _ in range(4)]
    barrier = threading.Barrier(len(ids))
    errors: list[BaseException] = []

    def worker(budget_id: uuid.UUID) -> None:
        try:
            with Session(platform_engine) as own:
                barrier.wait(timeout=10)
                BudgetService(own).activate(
                    actor="test", budget_id=budget_id, check_version=_any_version
                )
                own.commit()
        except BaseException as exc:  # pragma: no cover - surfaced below
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(budget_id,)) for budget_id in ids]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert not errors
    session.expire_all()
    statuses = sorted(session.execute(select(Budget.status)).scalars())
    assert statuses == ["ACTIVE", "ARCHIVED", "ARCHIVED", "ARCHIVED"]


# ---------------------------------------------------------------------------
# R2R-77: lines
# ---------------------------------------------------------------------------


def test_R2R_77_budget_line_key_is_unique(ledger_session: Session) -> None:
    session = ledger_session
    cost = _account(session, "7100", "EXPENSE")
    budget = _budget(session, _year(session), _row(cost, _amounts()))
    line = session.execute(select(BudgetLine).limit(1)).scalar_one()

    # The key covers rows without dimensions too.
    session.add(
        BudgetLine(
            budget_id=budget.id,
            account_id=line.account_id,
            period_id=line.period_id,
            dimensions=[],
            amount=Decimal("1.00"),
        )
    )
    with pytest.raises(IntegrityError, match="uq_budget_line_account_period_dimensions"):
        session.flush()
    session.rollback()

    with pytest.raises(UnprocessableError, match="appears more than once"):
        BudgetService(session).update(
            actor="test",
            budget_id=budget.id,
            check_version=_any_version,
            rows=[_row(cost, _amounts("1.00")), _row(cost, _amounts("2.00"))],
        )


def test_R2R_77_rows_with_different_dimensions_are_separate(ledger_session: Session) -> None:
    session = ledger_session
    cost = _account(session, "7100", "EXPENSE")
    registry = DimensionRegistry(session)
    pairs = []
    for code in ("DEPT", "SITE"):
        dimension = registry.create(actor="test", code=code, name=code, required_for="NONE")
        value = registry.create_value(
            actor="test", dimension_id=dimension.id, code="A", name=f"{code} A"
        )
        pairs.append((dimension.id, value.id))
    session.commit()
    budget = _budget(
        session,
        _year(session),
        _row(cost, _amounts("1.00")),
        _row(cost, _amounts("2.00"), pairs[:1]),
        _row(cost, _amounts("3.00"), pairs),
    )

    # The order the dimensions are given in does not make a different row.
    service = BudgetService(session)
    service.update(
        actor="test",
        budget_id=budget.id,
        check_version=_any_version,
        rows=[_row(cost, _amounts("4.00"), list(reversed(pairs)))],
    )
    rows = service.view(budget).rows
    assert [([label.dimension_code for label in row.dimensions], row.total) for row in rows] == [
        ([], Decimal("12.00")),
        (["DEPT"], Decimal("24.00")),
        (["DEPT", "SITE"], Decimal("48")),
    ]

    with pytest.raises(UnprocessableError, match="only one value for each dimension"):
        dimension_key([pairs[0], pairs[0]])
    with pytest.raises(UnprocessableError):
        service.update(
            actor="test",
            budget_id=budget.id,
            check_version=_any_version,
            rows=[_row(cost, _amounts(), [(pairs[0][0], pairs[1][1])])],
        )


@pytest.mark.parametrize(
    ("account_type", "flags", "reason"),
    [
        ("EXPENSE", {"is_header": True}, "header account"),
        ("EXPENSE", {"is_control": True}, "control account"),
        ("ASSET", {}, "not an income or expense account"),
        ("EXPENSE", {"is_active": False}, "inactive"),
    ],
)
def test_R2R_77_control_and_header_accounts_cannot_be_budgeted(
    ledger_session: Session, account_type: str, flags: dict[str, bool], reason: str
) -> None:
    session = ledger_session
    account = _account(session, "7999", account_type)
    AccountService(session).update(actor="test", account_id=account.id, **flags)  # type: ignore[arg-type]
    session.commit()
    budget = _budget(session, _year(session))
    with pytest.raises(UnprocessableError, match=reason):
        BudgetService(session).update(
            actor="test",
            budget_id=budget.id,
            check_version=_any_version,
            rows=[_row(account, _amounts())],
        )


def test_R2R_77_account_that_became_a_header_blocks_activation_until_cleared(
    ledger_session: Session,
) -> None:
    session = ledger_session
    cost, other = _account(session, "7100", "EXPENSE"), _account(session, "7200", "EXPENSE")
    budget = _budget(session, _year(session), _row(cost, _amounts()), _row(other, _amounts()))
    AccountService(session).update(actor="test", account_id=cost.id, is_header=True)
    session.commit()
    with pytest.raises(UnprocessableError, match="7100 is a header account"):
        _activate(session, budget)
    session.rollback()

    BudgetService(session).update(
        actor="test",
        budget_id=budget.id,
        check_version=_any_version,
        rows=[_row(cost, _amounts(None))],
    )
    _activate(session, budget)
    assert budget.status == "ACTIVE"


def test_R2R_77_income_is_entered_positive_and_stored_debit_positive(
    ledger_session: Session,
) -> None:
    session = ledger_session
    income, cost = _account(session, "4900", "REVENUE"), _account(session, "7100", "EXPENSE")
    budget = _budget(
        session,
        _year(session),
        _row(income, [Decimal("500.00"), Decimal("0"), *[None] * 10]),
        _row(cost, [Decimal("200.00"), *[None] * 11]),
    )
    stored = {
        (line.account_id, line.period.period_number): line.amount
        for line in session.execute(select(BudgetLine)).scalars()
    }
    assert stored == {(income.id, 1): -500, (income.id, 2): 0, (cost.id, 1): 200}

    view = BudgetService(session).view(budget)
    assert [row.amounts[:3] for row in view.rows] == [
        [Decimal("500.00"), Decimal("0.00"), None],  # zero stays distinct from blank
        [Decimal("200.00"), None, None],
    ]
    first = view.periods[0]
    assert [first.income, first.expenses, first.profit] == [
        Decimal(500),
        Decimal(200),
        Decimal(300),
    ]


# ---------------------------------------------------------------------------
# R2R-78: spreading and copying
# ---------------------------------------------------------------------------


def test_R2R_78_spread_residual_lands_in_final_period() -> None:
    assert spread_evenly(Decimal("100.00")) == [Decimal("8.33")] * 11 + [Decimal("8.37")]
    assert spread_evenly(Decimal("0.05")) == [ZERO] * 11 + [Decimal("0.05")]


def test_R2R_78_pattern_spread_leaves_zero_percent_periods_at_zero() -> None:
    thirds = [Decimal("33.33"), Decimal("33.33"), Decimal("33.34"), *[ZERO] * 9]
    assert spread_by_percentages(Decimal("100.01"), thirds) == [
        Decimal("33.33"),
        Decimal("33.33"),
        Decimal("33.35"),
        *[ZERO] * 9,
    ]


@pytest.mark.parametrize(
    "percentages",
    [[Decimal("8")] * 12, [Decimal("110"), Decimal("-10"), *[ZERO] * 10], [Decimal("100")]],
)
def test_R2R_78_pattern_must_be_twelve_percentages_totalling_100(
    percentages: list[Decimal],
) -> None:
    with pytest.raises(UnprocessableError):
        spread_by_percentages(Decimal("100"), percentages)


def test_R2R_78_property_spreads_total_exactly_and_keep_their_sign() -> None:
    generator = random.Random(26)
    for _ in range(500):
        total = Decimal(generator.randint(-(10**9), 10**9)).scaleb(-2)
        cuts = sorted(generator.randint(0, 10_000) for _ in range(11))
        percentages = [
            Decimal(high - low).scaleb(-2)
            for low, high in zip([0, *cuts], [*cuts, 10_000], strict=True)
        ]
        for shares in (spread_evenly(total), spread_by_percentages(total, percentages)):
            assert sum(shares) == total
            assert all(share * total >= 0 for share in shares)
            assert all(share == share.quantize(Decimal("0.01")) for share in shares)


def test_R2R_78_repeat_fills_only_the_selected_periods(ledger_session: Session) -> None:
    session = ledger_session
    income = _account(session, "4900", "REVENUE")
    budget = _budget(session, _year(session), _row(income, [Decimal("7.00"), *[None] * 11]))
    service = BudgetService(session)
    service.spread(
        actor="test",
        budget_id=budget.id,
        check_version=_any_version,
        account_id=income.id,
        dimensions=(),
        method="REPEAT",
        amount=Decimal("50.00"),
        period_numbers=[3, 12],
    )
    [row] = service.view(budget).rows
    assert row.amounts == [Decimal(7), None, Decimal(50), *[None] * 8, Decimal(50)]


def test_R2R_78_copy_with_uplift_re_rounds_each_line(ledger_session: Session) -> None:
    session = ledger_session
    first_year, next_year = _year(session), _year(session)
    income, cost = _account(session, "4900", "REVENUE"), _account(session, "7100", "EXPENSE")
    source = _budget(
        session,
        first_year,
        _row(income, [Decimal("10.10"), None, Decimal("0"), *[None] * 9]),
        _row(cost, _amounts("33.33")),
    )
    # An account retired since the source was written is still copied.
    AccountService(session).update(actor="test", account_id=cost.id, is_active=False)
    service = BudgetService(session)
    copy = service.copy(
        actor="test",
        budget_id=source.id,
        fiscal_year_id=next_year.id,
        name="Next year",
        uplift_percentage=Decimal("2.5"),
    )
    session.commit()

    view = service.view(copy)
    # 10.10 x 1.025 = 10.3525 and 33.33 x 1.025 = 34.16325.
    assert view.rows[0].amounts[:3] == [Decimal("10.35"), None, Decimal("0")]
    assert view.rows[1].amounts == [Decimal("34.16")] * 12
    assert view.periods[0].start_date == next_year.start_date
    assert (copy.version_number, copy.name, copy.notes) == (1, "Next year", None)
    assert service.view(source).rows[1].amounts == [Decimal("33.33")] * 12


# ---------------------------------------------------------------------------
# R2R-80: no ledger effect
# ---------------------------------------------------------------------------


def test_R2R_80_budget_never_posts_to_the_ledger(ledger_session: Session) -> None:
    session = ledger_session
    cost = _account(session, "7100", "EXPENSE")
    budget = _budget(session, _year(session), _row(cost, _amounts()))
    _activate(session, budget)

    for table in (JournalEntry, JournalLine):
        assert session.execute(select(func.count()).select_from(table)).scalar_one() == 0
    assert AccountService(session).get_balance(cost.id).balance == 0


# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------


def _headers(response: Any) -> dict[str, str]:
    return {**idempotency_headers(), "If-Match": response.headers["ETag"]}


def test_budget_api_round_trip(admin_client: TestClient, ledger_session: Session) -> None:
    client, session = admin_client, ledger_session
    year = _year(session)
    income = _account(session, "4900", "REVENUE")

    key = idempotency_headers()
    body = {"fiscal_year_id": str(year.id), "name": "Plan", "notes": "First cut"}
    created = client.post(URL, json=body, headers=key)
    assert created.status_code == 201, created.text
    budget_id = created.json()["id"]
    assert client.post(URL, json=body, headers=key).json()["id"] == budget_id

    spread = client.post(
        f"{URL}/{budget_id}/spread",
        json={"account_id": str(income.id), "method": "EVEN", "amount": "100.00"},
        headers=_headers(created),
    )
    assert spread.status_code == 200, spread.text
    assert spread.json()["rows"][0]["amounts"] == ["8.33"] * 11 + ["8.37"]
    assert spread.json()["rows"][0]["total"] == "100.00"

    # The ETag from before the spread no longer matches.
    stale = client.patch(f"{URL}/{budget_id}", json={"name": "X"}, headers=_headers(created))
    assert stale.status_code == 409

    patched = client.patch(
        f"{URL}/{budget_id}",
        json={
            "notes": None,
            "rows": [{"account_id": str(income.id), "amounts": ["5.00", "0", *[None] * 10]}],
        },
        headers=_headers(spread),
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["notes"] is None and patched.json()["name"] == "Plan"
    assert patched.json()["rows"][0]["amounts"] == ["5.00", "0.00", *[None] * 10]

    active = client.post(f"{URL}/{budget_id}/activate", headers=_headers(patched))
    assert active.status_code == 200, active.text
    copied = client.post(
        f"{URL}/{budget_id}/copy", json={"uplift_percentage": "10"}, headers=idempotency_headers()
    )
    assert copied.status_code == 201, copied.text
    assert copied.json()["rows"][0]["amounts"][0] == "5.50"

    listed = client.get(URL, params={"fiscal_year_id": str(year.id)}).json()
    assert [(row["version_number"], row["status"]) for row in listed["data"]] == [
        (2, "DRAFT"),
        (1, "ACTIVE"),
    ]
    assert client.get(URL, params={"status": "ACTIVE"}).json()["pagination"]["total"] == 1
    archived = client.post(f"{URL}/{copied.json()['id']}/archive", headers=_headers(copied))
    assert archived.json()["status"] == "ARCHIVED"
    assert client.get(f"{URL}/{uuid.uuid4()}").status_code == 404


@pytest.mark.parametrize(
    "change",
    [
        {"amount": "1.001"},
        {"method": "PATTERN"},
        {"method": "REPEAT"},
        {"percentages": ["100", *["0"] * 11]},
        {"method": "REPEAT", "period_numbers": [13]},
    ],
)
def test_budget_spread_request_is_validated(
    admin_client: TestClient, ledger_session: Session, change: dict[str, Any]
) -> None:
    budget = _budget(ledger_session, _year(ledger_session))
    body = {"account_id": str(uuid.uuid4()), "method": "EVEN", "amount": "1.00", **change}
    response = admin_client.post(
        f"{URL}/{budget.id}/spread",
        json=body,
        headers={**idempotency_headers(), "If-Match": f'"{budget.version}"'},
    )
    assert response.status_code == 422, response.text


def test_budget_routes_require_their_permission(
    ledger_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    year = _year(ledger_session)
    budget = _budget(ledger_session, year)
    create_user(
        ledger_session,
        login="planner",
        password="correct-horse-battery",
        permission_codes=["accounting:budget:view", "accounting:budget:edit"],
    )
    create_user(
        ledger_session,
        login="reader",
        password="correct-horse-battery",
        permission_codes=["accounting:budget:view"],
    )
    headers = {**idempotency_headers(), "If-Match": f'"{budget.version}"'}
    assert ledger_client.get(URL).status_code == 401

    sign_in(ledger_client, platform_engine, "planner", "correct-horse-battery")
    # Editing does not include activating.
    assert ledger_client.post(f"{URL}/{budget.id}/activate", headers=headers).status_code == 403
    assert (
        ledger_client.patch(f"{URL}/{budget.id}", json={"name": "New"}, headers=headers).status_code
        == 200
    )

    sign_in(ledger_client, platform_engine, "reader", "correct-horse-battery")
    assert ledger_client.get(f"{URL}/{budget.id}").status_code == 200
    body = {"fiscal_year_id": str(year.id), "name": "No"}
    assert ledger_client.post(URL, json=body, headers=idempotency_headers()).status_code == 403


def test_budget_scopes_are_in_the_role_bundles() -> None:
    scopes = {f"accounting:budget:{action}" for action in ("view", "edit", "activate")}
    assert ROLE_PERMISSION_BUNDLES["FINANCE"] >= scopes
    assert ROLE_PERMISSION_BUNDLES["SUPERVISOR"] & scopes == {"accounting:budget:view"}
