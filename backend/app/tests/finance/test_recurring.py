"""Journal template and recurring journal tests (R2R-55..58, R2R-06, 06B).

Service-level tests use a fixed fiscal year (April 2026 start) and pass
``today`` explicitly, mirroring the ledger suite's fixed-clock handling in
``FiscalCalendarService``; the API-level tests anchor to the real today so
server-side posting dates land in an open period.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.finance.ledger.models import (
    Account,
    AccountingPeriod,
    FiscalYear,
    JournalEntry,
    RecurringJournalRun,
    ScheduledReversal,
)
from app.domains.finance.ledger.recurring import (
    JournalTemplateService,
    RecurringJournalService,
)
from app.domains.finance.ledger.service import (
    AccountService,
    FiscalCalendarService,
    JournalPostingService,
)
from app.domains.identity.models import Approval
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers

APR_15 = date(2026, 4, 15)


def _account(session: Session, code: str) -> Account:
    account = AccountService(session).get_by_code(code)
    assert account is not None, code
    return account


def _manual_account(session: Session, code: str) -> Account:
    """Non-system mirror account for manual-path lines (R2R-86)."""

    source = _account(session, code)
    if not source.is_system:
        return source
    mirror = AccountService(session).get_by_code(f"{code}T")
    if mirror is not None:
        return mirror
    return AccountService(session).create(
        actor="test", code=f"{code}T", name=source.name, account_type=source.account_type
    )


def _line(session: Session, code: str, debit: str = "0", credit: str = "0") -> dict[str, object]:
    return {
        "account_id": _manual_account(session, code).id,
        "debit": Decimal(debit),
        "credit": Decimal(credit),
        "description": None,
    }


def _balanced(session: Session, amount: str = "250.00") -> list[dict[str, object]]:
    return [
        _line(session, "5100", debit=amount),
        _line(session, "1100", credit=amount),
    ]


def _generate(session: Session) -> FiscalYear:
    year = FiscalCalendarService(session).generate_fiscal_year(4, actor="admin", today=APR_15)
    session.commit()
    return year


def _generate_for_today(session: Session) -> FiscalYear:
    today = date.today()
    year = FiscalCalendarService(session).generate_fiscal_year(
        today.month, actor="admin", today=today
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


def _template(session: Session, amount: str = "250.00") -> Any:
    template = JournalTemplateService(session).create(
        actor="admin", name="Rent template", lines=_balanced(session, amount)
    )
    session.commit()
    return template


def _schedule(
    session: Session,
    *,
    template: Any | None = None,
    amount: str = "250.00",
    start_date: date = date(2026, 4, 1),
    posting_day: int = 15,
    reversal_day: int = 1,
    frequency: str = "MONTHLY",
) -> Any:
    service = RecurringJournalService(session)
    schedule = service.create_schedule(
        actor="admin",
        name="Monthly rent",
        template_id=template.id if template is not None else None,
        frequency=frequency,
        posting_day=posting_day,
        start_date=start_date,
        reversal_day=reversal_day,
        lines=None if template is not None else _balanced(session, amount),
    )
    session.commit()
    return schedule


def _journal_count(session: Session) -> int:
    return int(session.execute(select(func.count()).select_from(JournalEntry)).scalar_one())


def _only_run(session: Session) -> RecurringJournalRun:
    runs = list(session.execute(select(RecurringJournalRun)).scalars().all())
    assert len(runs) == 1
    return runs[0]


def _only_reversal(session: Session) -> ScheduledReversal:
    rows = list(session.execute(select(ScheduledReversal)).scalars().all())
    assert len(rows) == 1
    return rows[0]


def _post_run_in_april(session: Session) -> tuple[Any, RecurringJournalRun, JournalEntry]:
    schedule = _schedule(session)
    RecurringJournalService(session).generate_due_suggestions(APR_15)
    session.commit()
    run = _only_run(session)
    entry = RecurringJournalService(session).post_run(actor="admin", run_id=run.id, today=APR_15)
    session.commit()
    session.expire_all()
    return schedule, run, entry


def _api_manual_account_id(client: TestClient, code: str) -> str:
    response = client.get("/api/v1/accounts", params={"page_size": 100})
    assert response.status_code == 200, response.text
    rows = {row["code"]: row for row in response.json()["data"]}
    if f"{code}T" in rows:
        return str(rows[f"{code}T"]["id"])
    source = rows[code]
    if not source["is_system"]:
        return str(source["id"])
    created = client.post(
        "/api/v1/accounts",
        json={"code": f"{code}T", "name": source["name"], "account_type": source["account_type"]},
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    return str(created.json()["id"])


def _api_lines(client: TestClient, amount: str = "250.00") -> list[dict[str, Any]]:
    return [
        {
            "account_id": _api_manual_account_id(client, "5100"),
            "debit": amount,
            "credit": "0",
            "description": None,
        },
        {
            "account_id": _api_manual_account_id(client, "1100"),
            "debit": "0",
            "credit": amount,
            "description": None,
        },
    ]


# ---------------------------------------------------------------------------
# R2R-55: templates
# ---------------------------------------------------------------------------


def test_R2R_55_template_has_no_accounting_effect(ledger_session: Session) -> None:
    template = _template(ledger_session)
    assert template.is_active
    assert len(template.lines) == 2
    assert _journal_count(ledger_session) == 0

    updated = JournalTemplateService(ledger_session).update(
        actor="admin",
        template_id=template.id,
        name="Rent template v2",
        lines=_balanced(ledger_session, "300.00"),
    )
    ledger_session.commit()
    assert updated.name == "Rent template v2"
    assert updated.lines[0].debit == Decimal("300.00")
    assert _journal_count(ledger_session) == 0


def test_R2R_55_template_requires_balanced_lines(ledger_session: Session) -> None:
    unbalanced = [
        _line(ledger_session, "5100", debit="100.00"),
        _line(ledger_session, "1100", credit="50.00"),
    ]
    with pytest.raises(UnprocessableError):
        JournalTemplateService(ledger_session).create(
            actor="admin", name="Broken", lines=unbalanced
        )
    ledger_session.rollback()

    template = _template(ledger_session)
    with pytest.raises(UnprocessableError):
        JournalTemplateService(ledger_session).update(
            actor="admin", template_id=template.id, lines=unbalanced
        )
    ledger_session.rollback()


def test_R2R_55_template_is_deactivated_not_deleted(
    admin_client: TestClient, ledger_session: Session
) -> None:
    template = _template(ledger_session)

    deleted = admin_client.delete(f"/api/v1/journal-templates/{template.id}")
    assert deleted.status_code == 405, deleted.text

    response = admin_client.post(
        f"/api/v1/journal-templates/{template.id}/deactivate",
        json={},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    assert response.json()["is_active"] is False

    ledger_session.expire_all()
    still_there = JournalTemplateService(ledger_session).get(template.id)
    assert still_there.is_active is False


# ---------------------------------------------------------------------------
# R2R-56: suggestions
# ---------------------------------------------------------------------------


def test_R2R_56_due_recurring_journal_creates_suggestion_only(
    ledger_session: Session,
) -> None:
    _generate(ledger_session)
    schedule = _schedule(ledger_session)
    assert schedule.next_run_date == APR_15

    early = RecurringJournalService(ledger_session).generate_due_suggestions(date(2026, 4, 14))
    ledger_session.commit()
    assert early.suggestions_created == 0

    due = RecurringJournalService(ledger_session).generate_due_suggestions(APR_15)
    ledger_session.commit()
    assert due.suggestions_created == 1

    run = _only_run(ledger_session)
    assert run.status == "SUGGESTED"
    assert run.due_date == APR_15
    assert run.journal_entry_id is None
    assert len(run.lines) == 2
    assert _journal_count(ledger_session) == 0

    # Generation advanced the schedule to the following occurrence.
    assert RecurringJournalService(ledger_session).get_schedule(schedule.id).next_run_date == (
        date(2026, 5, 15)
    )


def test_R2R_56_recurring_suggestion_is_not_auto_posted(ledger_session: Session) -> None:
    _generate(ledger_session)
    _schedule(ledger_session)

    RecurringJournalService(ledger_session).generate_due_suggestions(APR_15)
    ledger_session.commit()
    again = RecurringJournalService(ledger_session).generate_due_suggestions(APR_15)
    ledger_session.commit()

    assert again.suggestions_created == 0
    run = _only_run(ledger_session)
    assert run.status == "SUGGESTED"
    assert _journal_count(ledger_session) == 0


def test_R2R_56_suggestion_can_be_edited_without_changing_template(
    ledger_session: Session,
) -> None:
    _generate(ledger_session)
    template = _template(ledger_session)
    schedule = _schedule(ledger_session, template=template)
    RecurringJournalService(ledger_session).generate_due_suggestions(APR_15)
    ledger_session.commit()
    run = _only_run(ledger_session)

    edited = RecurringJournalService(ledger_session).edit_run_lines(
        actor="admin", run_id=run.id, lines=_balanced(ledger_session, "300.00")
    )
    ledger_session.commit()
    assert edited.lines[0].debit == Decimal("300.00")

    fresh_template = JournalTemplateService(ledger_session).get(template.id)
    assert fresh_template.lines[0].debit == Decimal("250.00")
    fresh_schedule = RecurringJournalService(ledger_session).get_schedule(schedule.id)
    assert fresh_schedule.lines[0].debit == Decimal("250.00")

    # A posted run's lines can no longer be edited.
    RecurringJournalService(ledger_session).post_run(actor="admin", run_id=run.id, today=APR_15)
    ledger_session.commit()
    with pytest.raises(ConflictError):
        RecurringJournalService(ledger_session).edit_run_lines(
            actor="admin", run_id=run.id, lines=_balanced(ledger_session, "300.00")
        )
    ledger_session.rollback()


def test_R2R_56_missed_suggestion_carries_forward_and_is_flagged(
    ledger_session: Session,
) -> None:
    _generate(ledger_session)
    _schedule(ledger_session)

    RecurringJournalService(ledger_session).generate_due_suggestions(date(2026, 4, 20))
    ledger_session.commit()

    run = _only_run(ledger_session)
    assert run.status == "SUGGESTED"
    assert run.due_date == APR_15
    assert run.due_date < date(2026, 4, 20)
    assert run.is_overdue is True
    assert _journal_count(ledger_session) == 0


def test_skip_requires_reason_and_is_audited(ledger_session: Session) -> None:
    _generate(ledger_session)
    _schedule(ledger_session)
    RecurringJournalService(ledger_session).generate_due_suggestions(APR_15)
    ledger_session.commit()
    run = _only_run(ledger_session)

    with pytest.raises(UnprocessableError):
        RecurringJournalService(ledger_session).skip_run(actor="admin", run_id=run.id, reason="   ")
    ledger_session.rollback()

    skipped = RecurringJournalService(ledger_session).skip_run(
        actor="admin", run_id=run.id, reason="Duplicate run"
    )
    ledger_session.commit()
    assert skipped.status == "SKIPPED"
    assert skipped.skip_reason == "Duplicate run"
    assert _journal_count(ledger_session) == 0


# ---------------------------------------------------------------------------
# R2R-57: posting a suggestion
# ---------------------------------------------------------------------------


def test_R2R_57_posting_suggestion_records_run_and_advances_schedule(
    ledger_session: Session,
) -> None:
    _generate(ledger_session)
    schedule = _schedule(ledger_session)
    RecurringJournalService(ledger_session).generate_due_suggestions(APR_15)
    ledger_session.commit()
    run = _only_run(ledger_session)

    entry = RecurringJournalService(ledger_session).post_run(
        actor="admin", run_id=run.id, today=APR_15
    )
    ledger_session.commit()
    ledger_session.expire_all()

    fresh_run = RecurringJournalService(ledger_session).get_run(run.id)
    assert fresh_run.status == "POSTED"
    assert fresh_run.journal_entry_id == entry.id
    assert fresh_run.posted_by == "admin"
    assert fresh_run.posted_at is not None
    assert entry.document_date == APR_15
    assert entry.accounting_date == APR_15
    assert entry.description == "Monthly rent"
    assert entry.source_type == "RECURRING_JOURNAL_RUN"

    # The schedule was advanced at generation; posting must not advance twice.
    fresh_schedule = RecurringJournalService(ledger_session).get_schedule(schedule.id)
    assert fresh_schedule.next_run_date == date(2026, 5, 15)


def test_R2R_57_posting_is_idempotent(ledger_session: Session) -> None:
    _generate(ledger_session)
    _, run, entry = _post_run_in_april(ledger_session)

    again = RecurringJournalService(ledger_session).post_run(
        actor="admin", run_id=run.id, today=date(2026, 4, 16)
    )
    ledger_session.commit()

    assert again.id == entry.id
    assert _journal_count(ledger_session) == 1
    assert len(list(ledger_session.execute(select(ScheduledReversal)).scalars().all())) == 1


def test_R2R_57_posting_creates_one_scheduled_reversal(ledger_session: Session) -> None:
    _generate(ledger_session)
    _, run, entry = _post_run_in_april(ledger_session)

    reversal = _only_reversal(ledger_session)
    assert reversal.original_journal_id == entry.id
    assert reversal.run_id == run.id
    assert reversal.status == "SCHEDULED"
    # Reversal day 1 of the following period (May 2026).
    assert reversal.due_date == date(2026, 5, 1)
    assert reversal.posted_journal_id is None


# ---------------------------------------------------------------------------
# R2R-58: scheduled reversals
# ---------------------------------------------------------------------------


def test_R2R_58_scheduled_reversal_posts_on_due_date(ledger_session: Session) -> None:
    _generate(ledger_session)
    _, _, entry = _post_run_in_april(ledger_session)

    early = RecurringJournalService(ledger_session).process_due_reversals(date(2026, 4, 30))
    ledger_session.commit()
    assert early.posted == 0
    assert _only_reversal(ledger_session).status == "SCHEDULED"

    due = RecurringJournalService(ledger_session).process_due_reversals(date(2026, 5, 1))
    ledger_session.commit()
    assert due.posted == 1

    reversal = _only_reversal(ledger_session)
    assert reversal.status == "POSTED"
    assert reversal.posted_journal_id is not None
    original = JournalPostingService(ledger_session).get(entry.id)
    assert original.status == "REVERSED"
    assert original.reversed_by_id == reversal.posted_journal_id


def test_R2R_58_scheduled_reversal_uses_swapped_lines(ledger_session: Session) -> None:
    _generate(ledger_session)
    _, _, entry = _post_run_in_april(ledger_session)
    RecurringJournalService(ledger_session).process_due_reversals(date(2026, 5, 1))
    ledger_session.commit()

    reversal = _only_reversal(ledger_session)
    assert reversal.posted_journal_id is not None
    reversal_entry = JournalPostingService(ledger_session).get(reversal.posted_journal_id)
    assert reversal_entry.reverses_id == entry.id
    assert reversal_entry.document_date == date(2026, 5, 1)

    original_by_account = {line.account_id: line for line in entry.lines}
    for line in reversal_entry.lines:
        original_line = original_by_account[line.account_id]
        assert line.debit == original_line.credit
        assert line.credit == original_line.debit


def _close_may_period(ledger_session: Session) -> FiscalYear:
    year = FiscalCalendarService(ledger_session).get_fiscal_year(
        ledger_session.execute(select(FiscalYear)).scalar_one().id
    )
    april = _period(ledger_session, year.id, 1)
    FiscalCalendarService(ledger_session).close_period(
        actor="admin", period_id=april.id, today=date(2026, 5, 6)
    )
    ledger_session.commit()
    may = _period(ledger_session, year.id, 2)
    FiscalCalendarService(ledger_session).close_period(
        actor="admin", period_id=may.id, today=date(2026, 6, 6)
    )
    ledger_session.commit()
    return year


def test_R2R_58_closed_period_creates_exception_not_posting(
    ledger_session: Session,
) -> None:
    _generate(ledger_session)
    _, _, entry = _post_run_in_april(ledger_session)
    _close_may_period(ledger_session)

    result = RecurringJournalService(ledger_session).process_due_reversals(date(2026, 6, 6))
    ledger_session.commit()

    assert result.exceptions == 1
    assert result.posted == 0
    reversal = _only_reversal(ledger_session)
    assert reversal.status == "EXCEPTION"
    assert reversal.posted_journal_id is None
    assert _journal_count(ledger_session) == 1
    original = JournalPostingService(ledger_session).get(entry.id)
    assert original.status == "POSTED"


def test_R2R_58_reopened_period_allows_exception_to_post(
    ledger_session: Session,
) -> None:
    year = _generate(ledger_session)
    _post_run_in_april(ledger_session)
    _close_may_period(ledger_session)
    RecurringJournalService(ledger_session).process_due_reversals(date(2026, 6, 6))
    ledger_session.commit()
    assert _only_reversal(ledger_session).status == "EXCEPTION"

    may = _period(ledger_session, year.id, 2)
    FiscalCalendarService(ledger_session).reopen_period(
        actor="admin", period_id=may.id, reason="Correct the May accrual"
    )
    ledger_session.commit()

    result = RecurringJournalService(ledger_session).process_due_reversals(date(2026, 6, 6))
    ledger_session.commit()

    assert result.posted == 1
    reversal = _only_reversal(ledger_session)
    assert reversal.status == "POSTED"
    assert reversal.posted_journal_id is not None
    assert _journal_count(ledger_session) == 2


def test_R2R_58_manual_reversal_cancels_scheduled_reversal(
    ledger_session: Session,
) -> None:
    _generate(ledger_session)
    _, _, entry = _post_run_in_april(ledger_session)

    JournalPostingService(ledger_session).reverse(
        "admin", entry.id, accounting_date=date(2026, 4, 20), today=date(2026, 4, 20)
    )
    ledger_session.commit()

    reversal = _only_reversal(ledger_session)
    assert reversal.status == "CANCELLED"
    assert reversal.cancelled_reason == "ORIGINAL_REVERSED"

    # The scheduler must not post it afterwards.
    result = RecurringJournalService(ledger_session).process_due_reversals(date(2026, 5, 1))
    ledger_session.commit()
    assert result.posted == 0
    assert _journal_count(ledger_session) == 2


def test_cancel_exception_requires_reason(ledger_session: Session) -> None:
    _generate(ledger_session)
    _post_run_in_april(ledger_session)
    _close_may_period(ledger_session)
    RecurringJournalService(ledger_session).process_due_reversals(date(2026, 6, 6))
    ledger_session.commit()
    reversal = _only_reversal(ledger_session)

    with pytest.raises(UnprocessableError):
        RecurringJournalService(ledger_session).cancel_scheduled_reversal(
            actor="admin", reversal_id=reversal.id, reason=""
        )
    ledger_session.rollback()

    cancelled = RecurringJournalService(ledger_session).cancel_scheduled_reversal(
        actor="admin", reversal_id=reversal.id, reason="Reversed by a new journal"
    )
    ledger_session.commit()
    assert cancelled.status == "CANCELLED"
    assert cancelled.cancelled_reason == "Reversed by a new journal"


# ---------------------------------------------------------------------------
# R2R-06: no approval workflow
# ---------------------------------------------------------------------------


def test_R2R_06_recurring_journal_has_no_approval_record(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    schedule, _, _ = _post_run_in_april(ledger_session)

    approvals = int(ledger_session.execute(select(func.count()).select_from(Approval)).scalar_one())
    assert approvals == 0

    approve = admin_client.post(
        f"/api/v1/recurring-journals/{schedule.id}/approve",
        json={},
        headers=idempotency_headers(),
    )
    assert approve.status_code == 404, approve.text


# ---------------------------------------------------------------------------
# API surface
# ---------------------------------------------------------------------------


def test_template_and_schedule_api_round_trip(admin_client: TestClient) -> None:
    created = admin_client.post(
        "/api/v1/journal-templates",
        json={"name": "API template", "lines": _api_lines(admin_client)},
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    template = created.json()
    assert template["is_active"] is True
    assert template["lines"][0]["account_code"] == "5100T"
    assert Decimal(template["lines"][0]["debit"]) == Decimal("250.00")

    schedule = admin_client.post(
        "/api/v1/recurring-journals",
        json={
            "name": "API rent",
            "template_id": template["id"],
            "frequency": "MONTHLY",
            "posting_day": 15,
            "start_date": "2026-04-01",
            "reversal_day": 1,
        },
        headers=idempotency_headers(),
    )
    assert schedule.status_code == 201, schedule.text
    body = schedule.json()
    assert body["template_id"] == template["id"]
    # Lines were snapshotted from the template server-side.
    assert len(body["lines"]) == 2
    assert body["next_run_date"] == "2026-04-15"


def test_run_api_post_and_idempotent_repost(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate_for_today(ledger_session)
    today = date.today()
    start = date(today.year, today.month, 1)

    schedule = admin_client.post(
        "/api/v1/recurring-journals",
        json={
            "name": "API monthly",
            "template_id": None,
            "frequency": "MONTHLY",
            "posting_day": 1,
            "start_date": start.isoformat(),
            "reversal_day": 1,
            "lines": _api_lines(admin_client),
        },
        headers=idempotency_headers(),
    )
    assert schedule.status_code == 201, schedule.text

    RecurringJournalService(ledger_session).generate_due_suggestions(today)
    ledger_session.commit()

    runs = admin_client.get("/api/v1/recurring-journal-runs", params={"status": "SUGGESTED"})
    assert runs.status_code == 200, runs.text
    rows = runs.json()["data"]
    assert len(rows) == 1
    run = rows[0]
    assert run["recurring_name"] == "API monthly"

    posted = admin_client.post(
        f"/api/v1/recurring-journal-runs/{run['id']}/post",
        json={},
        headers=idempotency_headers(),
    )
    assert posted.status_code == 201, posted.text
    journal = posted.json()
    assert journal["description"] == "API monthly"

    reposted = admin_client.post(
        f"/api/v1/recurring-journal-runs/{run['id']}/post",
        json={},
        headers=idempotency_headers(),
    )
    assert reposted.status_code == 200, reposted.text
    assert reposted.json()["id"] == journal["id"]

    reversal_response = admin_client.get(f"/api/v1/journals/{journal['id']}/scheduled-reversal")
    assert reversal_response.status_code == 200, reversal_response.text
    reversal = reversal_response.json()
    assert reversal["original_journal_number"] == journal["journal_number"]
    assert reversal["status"] == "SCHEDULED"


def test_recurring_routes_require_permissions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Engine
) -> None:
    create_user(
        ledger_session,
        login="recurring-viewer",
        password="password-123456",
        role_codes=["VIEWER"],
    )
    sign_in(admin_client, platform_engine, "recurring-viewer", "password-123456")

    denied = admin_client.get("/api/v1/journal-templates")
    assert denied.status_code == 403, denied.text

    denied_runs = admin_client.get("/api/v1/recurring-journal-runs")
    assert denied_runs.status_code == 403, denied_runs.text


def test_template_rejects_system_account_lines(admin_client: TestClient) -> None:
    """Manual-path rules apply to templates too (R2R-86)."""

    system_id = _account_id_via_api(admin_client, "1100")
    response = admin_client.post(
        "/api/v1/journal-templates",
        json={
            "name": "System lines",
            "lines": [
                {"account_id": system_id, "debit": "10.00", "credit": "0"},
                {
                    "account_id": _api_manual_account_id(admin_client, "4100"),
                    "debit": "0",
                    "credit": "10.00",
                },
            ],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text


def test_schedule_update_snapshots_and_inactive_template_rejected(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    template_one = _template(ledger_session)
    template_two = JournalTemplateService(ledger_session).create(
        actor="admin", name="Deposit", lines=_balanced(ledger_session, "400.00")
    )
    ledger_session.commit()
    schedule = _schedule(ledger_session, template=template_one)
    service = RecurringJournalService(ledger_session)

    renamed = service.update_schedule(actor="admin", schedule_id=schedule.id, name="Renamed rent")
    ledger_session.commit()
    assert renamed.name == "Renamed rent"
    assert renamed.lines[0].debit == Decimal("250.0000")

    switched = service.update_schedule(
        actor="admin", schedule_id=schedule.id, template_id=template_two.id
    )
    ledger_session.commit()
    assert switched.lines[0].debit == Decimal("400.0000")

    moved = service.update_schedule(actor="admin", schedule_id=schedule.id, posting_day=20)
    ledger_session.commit()
    assert moved.next_run_date == date(2026, 4, 20)

    JournalTemplateService(ledger_session).deactivate(actor="admin", template_id=template_two.id)
    ledger_session.commit()
    with pytest.raises(UnprocessableError):
        service.update_schedule(actor="admin", schedule_id=schedule.id, template_id=template_two.id)
    ledger_session.rollback()

    # API reads/writes over the same aggregates.
    templates = admin_client.get("/api/v1/journal-templates", params={"search": "Rent"})
    assert templates.status_code == 200, templates.text
    assert templates.json()["pagination"]["total"] >= 1

    one_template = admin_client.get(f"/api/v1/journal-templates/{template_one.id}")
    assert one_template.status_code == 200, one_template.text

    patched = admin_client.patch(
        f"/api/v1/journal-templates/{template_one.id}",
        json={"description": "Updated template"},
        headers=idempotency_headers(),
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["description"] == "Updated template"

    schedules = admin_client.get("/api/v1/recurring-journals", params={"search": "Renamed"})
    assert schedules.status_code == 200, schedules.text
    assert schedules.json()["pagination"]["total"] == 1

    one_schedule = admin_client.get(f"/api/v1/recurring-journals/{schedule.id}")
    assert one_schedule.status_code == 200, one_schedule.text

    deactivated = admin_client.post(
        f"/api/v1/recurring-journals/{schedule.id}/deactivate",
        json={},
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False


def test_run_api_edit_and_skip(admin_client: TestClient, ledger_session: Session) -> None:
    _generate_for_today(ledger_session)
    today = date.today()
    start = date(today.year, today.month, 1)

    schedule = admin_client.post(
        "/api/v1/recurring-journals",
        json={
            "name": "API skip target",
            "frequency": "MONTHLY",
            "posting_day": 1,
            "start_date": start.isoformat(),
            "reversal_day": 1,
            "lines": _api_lines(admin_client),
        },
        headers=idempotency_headers(),
    )
    assert schedule.status_code == 201, schedule.text

    RecurringJournalService(ledger_session).generate_due_suggestions(today)
    ledger_session.commit()
    run = _only_run(ledger_session)

    edited = admin_client.patch(
        f"/api/v1/recurring-journal-runs/{run.id}",
        json={"lines": _api_lines(admin_client, "275.00")},
        headers=idempotency_headers(),
    )
    assert edited.status_code == 200, edited.text
    assert Decimal(edited.json()["lines"][0]["debit"]) == Decimal("275.00")

    skipped = admin_client.post(
        f"/api/v1/recurring-journal-runs/{run.id}/skip",
        json={"reason": "Duplicate run"},
        headers=idempotency_headers(),
    )
    assert skipped.status_code == 200, skipped.text
    assert skipped.json()["status"] == "SKIPPED"
    assert skipped.json()["skip_reason"] == "Duplicate run"

    missing = admin_client.get(f"/api/v1/journals/{uuid.uuid4()}/scheduled-reversal")
    assert missing.status_code == 404, missing.text


def test_reversal_api_cancel_and_list_filters(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _generate(ledger_session)
    _, _, entry = _post_run_in_april(ledger_session)

    listed = admin_client.get("/api/v1/scheduled-reversals", params={"status": "SCHEDULED"})
    assert listed.status_code == 200, listed.text
    rows = listed.json()["data"]
    assert len(rows) == 1
    assert rows[0]["posted_journal_number"] is None

    cancelled = admin_client.post(
        f"/api/v1/scheduled-reversals/{rows[0]['id']}/cancel",
        json={"reason": "No longer needed"},
        headers=idempotency_headers(),
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "CANCELLED"

    detail = admin_client.get(f"/api/v1/journals/{entry.id}/scheduled-reversal")
    assert detail.status_code == 200, detail.text
    assert detail.json()["status"] == "CANCELLED"


def test_list_filters_and_not_found_branches(ledger_session: Session) -> None:
    _template(ledger_session)
    _schedule(ledger_session)

    templates, total = JournalTemplateService(ledger_session).list(
        offset=0, limit=10, search="Rent", is_active=True
    )
    assert total == 1
    assert len(templates) == 1

    schedules, schedule_total = RecurringJournalService(ledger_session).list_schedules(
        offset=0, limit=10, search="Monthly", is_active=True
    )
    assert schedule_total == 1
    assert len(schedules) == 1

    with pytest.raises(UnprocessableError):
        RecurringJournalService(ledger_session).list_runs(offset=0, limit=10, status="BOGUS")
    with pytest.raises(UnprocessableError):
        RecurringJournalService(ledger_session).list_scheduled_reversals(
            offset=0, limit=10, status="BOGUS"
        )
    with pytest.raises(UnprocessableError):
        RecurringJournalService(ledger_session).create_schedule(
            actor="admin",
            name="No lines",
            frequency="MONTHLY",
            posting_day=1,
            start_date=date(2026, 4, 1),
        )
    ledger_session.rollback()

    missing = uuid.uuid4()
    with pytest.raises(NotFoundError):
        JournalTemplateService(ledger_session).get(missing)
    with pytest.raises(NotFoundError):
        RecurringJournalService(ledger_session).get_schedule(missing)
    with pytest.raises(NotFoundError):
        RecurringJournalService(ledger_session).get_run(missing)
    with pytest.raises(NotFoundError):
        RecurringJournalService(ledger_session).get_scheduled_reversal(missing)
    with pytest.raises(NotFoundError):
        RecurringJournalService(ledger_session).get_scheduled_reversal_for_journal(missing)


def _account_id_via_api(client: TestClient, code: str) -> str:
    response = client.get("/api/v1/accounts", params={"page_size": 100})
    assert response.status_code == 200, response.text
    for row in response.json()["data"]:
        if row["code"] == code:
            return str(row["id"])
    raise AssertionError(f"account {code} not listed")
