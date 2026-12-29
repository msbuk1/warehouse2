"""Usage accounting for assistant provider calls (feature 48).

Every case names its governing rule: AST-11 owns the reservations, counters,
windows and reconciliation invariants; the log-boundary case is AST-08
(transcript content never reaches application logs). The concurrency cases
use real PostgreSQL sessions and barrier-started threads — never mocks — so
the atomicity proofs race for real rows. Nothing touches the network.
"""

from __future__ import annotations

import asyncio
import logging
import threading
import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import Engine, func, select, text, update
from sqlalchemy.orm import Session, sessionmaker

from app.core.errors import BudgetExhaustedError, RateLimitedError
from app.domains.assistant import tokens
from app.domains.assistant.models import (
    SCOPE_ACTOR,
    SCOPE_COMPANY,
    WINDOW_DAY,
    WINDOW_MINUTE,
    AssistantUsageCounter,
)
from app.domains.assistant.redaction import allowlisted
from app.domains.assistant.usage import (
    DEFAULT_ORPHAN_GRACE,
    AsyncUsageGate,
    Reconciliation,
    Reservation,
    UsageCoordinator,
)
from app.domains.identity.models import AppUser

_LOG_RECORDS_FOR = "app.domains.assistant.usage"


@pytest.fixture()
def session_factory(platform_engine: Engine) -> Iterator[sessionmaker[Session]]:
    """Per-test session factory; teardown removes every row the tests made.

    This suite is the only writer of ``assistant_usage_counter``, test actors
    carry a unique ``usage_test_`` login prefix, databases are per-worker and
    tests run serially per process, so the scoped deletes touch nothing other
    modules own.
    """

    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)
    yield factory
    with platform_engine.begin() as connection:
        connection.execute(text("DELETE FROM assistant_usage_counter"))
        connection.execute(text("DELETE FROM app_user WHERE login LIKE 'usage_test_%'"))


def _create_actor(factory: sessionmaker[Session]) -> uuid.UUID:
    """Insert one minimal active user and return its id."""

    with factory() as session, session.begin():
        user = AppUser(
            login=f"usage_test_{uuid.uuid4().hex[:12]}",
            display_name="Usage Test",
            password_hash="!" * 60,
        )
        session.add(user)
        session.flush()
        return user.id


def _coordinator(
    factory: sessionmaker[Session],
    *,
    rate_limit_per_minute: int = 0,
    actor_daily_token_budget: int = 0,
    company_daily_token_budget: int = 0,
    wall_clock: Callable[[], datetime] | None = None,
) -> UsageCoordinator:
    return UsageCoordinator(
        factory,
        rate_limit_per_minute=rate_limit_per_minute,
        actor_daily_token_budget=actor_daily_token_budget,
        company_daily_token_budget=company_daily_token_budget,
        wall_clock=wall_clock,
    )


class _Clock:
    """A controllable aware-UTC wall clock for window-boundary tests."""

    def __init__(self, now: datetime) -> None:
        self.now = now

    def __call__(self) -> datetime:
        return self.now

    def advance(self, delta: timedelta) -> None:
        self.now += delta


def _total_rows(factory: sessionmaker[Session]) -> int:
    with factory() as session:
        stmt = select(func.count()).select_from(AssistantUsageCounter)
        return int(session.execute(stmt).scalar_one())


def _call_rows(factory: sessionmaker[Session], actor_id: uuid.UUID) -> list[AssistantUsageCounter]:
    """All counter rows belonging to one actor's calls (including company rows)."""

    with factory() as session:
        stmt = (
            select(AssistantUsageCounter)
            .where(
                (AssistantUsageCounter.scope_id == actor_id)
                | (
                    (AssistantUsageCounter.scope == SCOPE_COMPANY)
                    & (AssistantUsageCounter.scope_id.is_(None))
                )
            )
            .order_by(AssistantUsageCounter.window_kind)
        )
        return list(session.execute(stmt).scalars().all())


def _find_row(
    rows: list[AssistantUsageCounter],
    *,
    scope: str,
    window_kind: str,
) -> AssistantUsageCounter:
    matches = [row for row in rows if row.scope == scope and row.window_kind == window_kind]
    assert len(matches) == 1, [(row.scope, row.window_kind) for row in rows]
    return matches[0]


def _find_rows(
    rows: list[AssistantUsageCounter],
    *,
    window_kind: str,
) -> list[AssistantUsageCounter]:
    return [row for row in rows if row.window_kind == window_kind]


def _window_tokens(rows: list[AssistantUsageCounter], *, scope: str, window_kind: str) -> int:
    return sum(
        row.used_tokens if row.used_tokens is not None else row.reserved_tokens
        for row in rows
        if row.scope == scope and row.window_kind == window_kind
    )


def _age_rows_past_grace(factory: sessionmaker[Session], actor_id: uuid.UUID) -> None:
    """Move one call's rows behind the orphan cutoff, as if a worker died.

    The call's three rows are the actor's rows plus the company-day rows; the
    fixture guarantees only this test's rows exist in the table.
    """

    aged = datetime.now(UTC) - DEFAULT_ORPHAN_GRACE - timedelta(minutes=1)
    with factory() as session, session.begin():
        session.execute(
            update(AssistantUsageCounter)
            .where(
                (AssistantUsageCounter.scope_id == actor_id)
                | (AssistantUsageCounter.scope == SCOPE_COMPANY)
            )
            .values(created_at=aged)
        )


def _race(
    count: int,
    action: Callable[[int], Reservation],
) -> tuple[list[Reservation], list[Exception]]:
    """Start ``count`` threads at a synchronised moment and race ``action``."""

    barrier = threading.Barrier(count)
    reserved: list[Reservation] = []
    denied: list[Exception] = []
    outcome_lock = threading.Lock()

    def worker(index: int) -> None:
        barrier.wait()
        try:
            result = action(index)
        except Exception as exc:
            with outcome_lock:
                denied.append(exc)
        else:
            with outcome_lock:
                reserved.append(result)

    threads = [threading.Thread(target=worker, args=(index,)) for index in range(count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return reserved, denied


def _usage_log_fields(caplog: pytest.LogCaptureFixture) -> list[dict[str, object]]:
    return [dict(record.__dict__) for record in caplog.records if record.name == _LOG_RECORDS_FOR]


def _enable_usage_logging() -> None:
    """Re-enable the usage module's logger for log-record assertions.

    The ``platform_engine`` fixture runs Alembic, whose ``env.py`` calls
    ``logging.config.fileConfig``; its ``disable_existing_loggers`` default
    switches off every logger that already existed — including the usage
    module's, imported at collection time. Tests asserting on records switch
    it back on first.
    """

    logging.getLogger(_LOG_RECORDS_FOR).disabled = False


@pytest.mark.parametrize("call_kind", ["initial", "retry", "summary", "test_connection"])
def test_AST_11_every_call_kind_reserves_first_and_reconciles_after(
    session_factory: sessionmaker[Session],
    call_kind: str,
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory)

    reservation = coordinator.reserve(actor_id=actor, estimated_tokens=100, call_kind=call_kind)

    assert reservation.call_kind == call_kind
    rows = _call_rows(session_factory, actor)
    assert len(rows) == 3
    for row in rows:
        assert row.used_tokens is None
        assert row.reconciled_at is None
    assert _find_row(rows, scope=SCOPE_ACTOR, window_kind=WINDOW_MINUTE).reserved_tokens == 1
    assert _find_row(rows, scope=SCOPE_ACTOR, window_kind=WINDOW_DAY).reserved_tokens == 100
    assert _find_row(rows, scope=SCOPE_COMPANY, window_kind=WINDOW_DAY).reserved_tokens == 100

    result = coordinator.reconcile(reservation, used_tokens=80, source="provider")

    assert result == Reconciliation(used_tokens=80, source="provider", changed=True)
    settled = _call_rows(session_factory, actor)
    for row in settled:
        assert row.reconciled_at is not None
    assert _find_row(settled, scope=SCOPE_ACTOR, window_kind=WINDOW_MINUTE).used_tokens == 1
    assert _find_row(settled, scope=SCOPE_ACTOR, window_kind=WINDOW_DAY).used_tokens == 80
    assert _find_row(settled, scope=SCOPE_COMPANY, window_kind=WINDOW_DAY).used_tokens == 80


def test_AST_11_denied_minute_rate_makes_no_provider_call_and_leaves_no_partial_reservation(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory, rate_limit_per_minute=1)
    coordinator.reserve(actor_id=actor, estimated_tokens=100)

    with pytest.raises(RateLimitedError) as excinfo:
        coordinator.reserve(actor_id=actor, estimated_tokens=100)

    error = excinfo.value
    assert error.status_code == 429
    assert error.details == {"error_code": "RATE_LIMITED"}
    # The denied call raised before any row: the table still holds exactly
    # the three rows of the one permitted call, and no HTTP happened upstream.
    assert _total_rows(session_factory) == 3
    rows = _call_rows(session_factory, actor)
    minute_rows = [row for row in rows if row.window_kind == WINDOW_MINUTE]
    assert len(minute_rows) == 1
    assert all(row.reconciled_at is None for row in rows)


def test_AST_11_denied_actor_daily_budget_makes_no_provider_call_and_no_partial_reservation(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory, actor_daily_token_budget=50)

    with pytest.raises(BudgetExhaustedError) as excinfo:
        coordinator.reserve(actor_id=actor, estimated_tokens=100)

    error = excinfo.value
    assert error.status_code == 429
    assert error.details == {"error_code": "BUDGET_EXHAUSTED"}
    assert _total_rows(session_factory) == 0


def test_AST_11_denied_company_daily_budget_makes_no_provider_call_and_no_partial_reservation(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory, company_daily_token_budget=50)

    with pytest.raises(BudgetExhaustedError) as excinfo:
        coordinator.reserve(actor_id=actor, estimated_tokens=100)

    error = excinfo.value
    assert error.status_code == 429
    assert error.details == {"error_code": "BUDGET_EXHAUSTED"}
    assert _total_rows(session_factory) == 0


def test_AST_11_concurrent_workers_cannot_exceed_the_minute_rate_limit(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory, rate_limit_per_minute=3)

    reserved, denied = _race(
        6, lambda _index: coordinator.reserve(actor_id=actor, estimated_tokens=10)
    )

    assert len(reserved) == 3
    assert len(denied) == 3
    assert all(isinstance(exc, RateLimitedError) for exc in denied)
    assert _total_rows(session_factory) == 9


def test_AST_11_concurrent_calls_cannot_exceed_actor_daily_budget(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory, actor_daily_token_budget=100)

    reserved, denied = _race(
        4, lambda _index: coordinator.reserve(actor_id=actor, estimated_tokens=40)
    )

    # 2 * 40 fits the budget; a third would breach it.
    assert len(reserved) == 2
    assert len(denied) == 2
    assert all(isinstance(exc, BudgetExhaustedError) for exc in denied)
    assert sum(item.estimated_tokens for item in reserved) <= 100
    rows = _call_rows(session_factory, actor)
    assert _window_tokens(rows, scope=SCOPE_ACTOR, window_kind=WINDOW_DAY) <= 100


def test_AST_11_concurrent_calls_cannot_exceed_company_budget(
    session_factory: sessionmaker[Session],
) -> None:
    actors = [_create_actor(session_factory) for _ in range(4)]
    coordinator = _coordinator(session_factory, company_daily_token_budget=100)

    reserved, denied = _race(
        4,
        lambda index: coordinator.reserve(actor_id=actors[index], estimated_tokens=40),
    )

    assert len(reserved) == 2
    assert len(denied) == 2
    assert all(isinstance(exc, BudgetExhaustedError) for exc in denied)
    rows = _call_rows(session_factory, actors[0])
    assert _window_tokens(rows, scope=SCOPE_COMPANY, window_kind=WINDOW_DAY) <= 100
    assert len({item.actor_id for item in reserved}) == len(reserved)


def test_AST_11_zero_limits_are_unlimited(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory)  # rate 0 and both budgets 0

    for _ in range(5):
        reservation = coordinator.reserve(actor_id=actor, estimated_tokens=10_000)
        result = coordinator.reconcile(reservation, used_tokens=20_000, source="provider")
        assert result.changed is True

    # Zero limits never rejected anything and accounting still recorded.
    assert _total_rows(session_factory) == 15
    rows = _call_rows(session_factory, actor)
    assert _window_tokens(rows, scope=SCOPE_COMPANY, window_kind=WINDOW_DAY) == 5 * 20_000


def test_AST_11_minute_and_day_windows_roll_over_without_reset(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    clock = _Clock(datetime(2026, 6, 1, 10, 0, 30, tzinfo=UTC))

    # Minute 10:00 exhausts the rate limit...
    minute_limited = _coordinator(session_factory, rate_limit_per_minute=2, wall_clock=clock)
    minute_limited.reserve(actor_id=actor, estimated_tokens=10)
    minute_limited.reserve(actor_id=actor, estimated_tokens=10)
    with pytest.raises(RateLimitedError):
        minute_limited.reserve(actor_id=actor, estimated_tokens=10)
    # ...a NEW coordinator instance against the same database does not reset
    # the window (windows come from the wall clock, not process state)...
    restarted = _coordinator(session_factory, rate_limit_per_minute=2, wall_clock=clock)
    with pytest.raises(RateLimitedError):
        restarted.reserve(actor_id=actor, estimated_tokens=10)
    # ...and minute 10:01 allows calls again.
    clock.advance(timedelta(minutes=1))
    restarted.reserve(actor_id=actor, estimated_tokens=10)

    # The day budget behaves the same: 2026-06-01 already carries 3 * 10
    # tokens from the minute phase, so one 60-token call fits and one does not.
    day_limited = _coordinator(session_factory, actor_daily_token_budget=100, wall_clock=clock)
    day_limited.reserve(actor_id=actor, estimated_tokens=60)
    with pytest.raises(BudgetExhaustedError):
        day_limited.reserve(actor_id=actor, estimated_tokens=60)
    restarted_day = _coordinator(session_factory, actor_daily_token_budget=100, wall_clock=clock)
    with pytest.raises(BudgetExhaustedError):
        restarted_day.reserve(actor_id=actor, estimated_tokens=60)
    # Only the day boundary resets the budget.
    clock.advance(timedelta(days=1))
    restarted_day.reserve(actor_id=actor, estimated_tokens=60)


def test_AST_11_crash_before_http_settles_orphans_conservatively_once(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory)
    coordinator.reserve(actor_id=actor, estimated_tokens=250)
    _age_rows_past_grace(session_factory, actor)

    settled = coordinator.settle_orphans()

    assert settled == 3
    rows = _call_rows(session_factory, actor)
    assert len(rows) == 3
    for row in rows:
        assert row.reconciled_at is not None
        assert row.used_tokens == row.reserved_tokens
    assert _find_row(rows, scope=SCOPE_ACTOR, window_kind=WINDOW_MINUTE).used_tokens == 1
    assert _find_row(rows, scope=SCOPE_ACTOR, window_kind=WINDOW_DAY).used_tokens == 250
    assert _find_row(rows, scope=SCOPE_COMPANY, window_kind=WINDOW_DAY).used_tokens == 250
    # Settlement is exactly once: a second run changes nothing.
    assert coordinator.settle_orphans() == 0


def test_AST_11_crash_after_http_settles_without_resetting_windows(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory)
    coordinator.reserve(actor_id=actor, estimated_tokens=300)
    rows_before = _call_rows(session_factory, actor)
    assert _window_tokens(rows_before, scope=SCOPE_ACTOR, window_kind=WINDOW_DAY) == 300
    _age_rows_past_grace(session_factory, actor)

    assert coordinator.settle_orphans() == 3

    # Settlement charges used := reserved, so the day sum is unchanged and no
    # new window row appears; the reservation is settled exactly once.
    rows_after = _call_rows(session_factory, actor)
    assert len(rows_after) == len(rows_before) == 3
    assert _window_tokens(rows_after, scope=SCOPE_ACTOR, window_kind=WINDOW_DAY) == 300
    assert all(row.reconciled_at is not None for row in rows_after)


def test_AST_11_failed_attempts_keep_the_rate_unit_and_reconcile_tokens(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory, rate_limit_per_minute=1)
    reservation = coordinator.reserve(actor_id=actor, estimated_tokens=100)

    result = coordinator.reconcile(reservation, used_tokens=25, source="provider")

    assert result == Reconciliation(used_tokens=25, source="provider", changed=True)
    rows = _call_rows(session_factory, actor)
    # The failed attempt keeps its consumed rate unit and reconciles its tokens.
    assert _find_row(rows, scope=SCOPE_ACTOR, window_kind=WINDOW_MINUTE).used_tokens == 1
    assert _find_row(rows, scope=SCOPE_ACTOR, window_kind=WINDOW_DAY).used_tokens == 25
    assert _find_row(rows, scope=SCOPE_COMPANY, window_kind=WINDOW_DAY).used_tokens == 25
    with pytest.raises(RateLimitedError):
        coordinator.reserve(actor_id=actor, estimated_tokens=100)


def test_AST_11_missing_usage_reconciles_a_conservative_estimate_marked_estimate(
    caplog: pytest.LogCaptureFixture,
    session_factory: sessionmaker[Session],
) -> None:
    _enable_usage_logging()
    caplog.set_level(logging.INFO)
    actor = _create_actor(session_factory)
    payload = {
        "user": str(actor),
        "model": "test-model",
        "messages": [{"role": "user", "content": "hello"}],
    }
    received_output = "a partial reply"
    expected = tokens.estimate_request_tokens(payload) + tokens.estimate_text_tokens(
        received_output
    )
    gate = AsyncUsageGate(_coordinator(session_factory))

    attempt = asyncio.run(gate.before_attempt(call_kind="summary", payload=payload))
    asyncio.run(gate.after_attempt(attempt, usage=None, received_output=received_output))

    assert expected > 0  # a missing usage chunk is never a zero-usage result
    rows = _call_rows(session_factory, actor)
    assert _find_row(rows, scope=SCOPE_ACTOR, window_kind=WINDOW_DAY).used_tokens == expected
    assert _find_row(rows, scope=SCOPE_COMPANY, window_kind=WINDOW_DAY).used_tokens == expected
    reconciled = [
        fields
        for fields in _usage_log_fields(caplog)
        if fields.get("event") == "assistant.usage.reconciled"
    ]
    assert reconciled
    assert reconciled[0]["assistant.usage.source"] == "estimate"
    assert reconciled[0]["gen_ai.usage.input_tokens"] == tokens.estimate_request_tokens(payload)
    assert reconciled[0]["gen_ai.usage.output_tokens"] == tokens.estimate_text_tokens(
        received_output
    )


def test_AST_11_gate_reconciles_provider_usage_summing_input_and_output(
    caplog: pytest.LogCaptureFixture,
    session_factory: sessionmaker[Session],
) -> None:
    _enable_usage_logging()
    caplog.set_level(logging.INFO)
    actor = _create_actor(session_factory)
    payload = {"actor_id": actor, "model": "test-model", "messages": []}
    gate = AsyncUsageGate(_coordinator(session_factory))

    attempt = asyncio.run(gate.before_attempt(call_kind="retry", payload=payload))
    asyncio.run(gate.after_attempt(attempt, usage=(120, 80), received_output="ignored"))

    rows = _call_rows(session_factory, actor)
    assert _find_row(rows, scope=SCOPE_ACTOR, window_kind=WINDOW_DAY).used_tokens == 200
    assert _find_row(rows, scope=SCOPE_COMPANY, window_kind=WINDOW_DAY).used_tokens == 200
    reconciled = [
        fields
        for fields in _usage_log_fields(caplog)
        if fields.get("event") == "assistant.usage.reconciled"
    ]
    assert reconciled
    assert reconciled[0]["assistant.usage.source"] == "provider"
    assert reconciled[0]["gen_ai.usage.input_tokens"] == 120
    assert reconciled[0]["gen_ai.usage.output_tokens"] == 80


def test_AST_11_actual_usage_replaces_the_estimate_once_even_above_budget(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory, actor_daily_token_budget=600)
    reservation = coordinator.reserve(actor_id=actor, estimated_tokens=100)

    result = coordinator.reconcile(reservation, used_tokens=500, source="provider")

    assert result.changed is True
    rows = _call_rows(session_factory, actor)
    # Stored truthfully above the estimate: no clamping to the reservation.
    assert _find_row(rows, scope=SCOPE_ACTOR, window_kind=WINDOW_DAY).used_tokens == 500
    # Later reservations enforce the exhausted budget.
    with pytest.raises(BudgetExhaustedError):
        coordinator.reserve(actor_id=actor, estimated_tokens=200)
    # Repeated reconciliation adds nothing.
    repeat = coordinator.reconcile(reservation, used_tokens=500, source="provider")
    assert repeat.changed is False
    rows_after = _call_rows(session_factory, actor)
    assert _find_row(rows_after, scope=SCOPE_ACTOR, window_kind=WINDOW_DAY).used_tokens == 500
    assert _find_row(rows_after, scope=SCOPE_COMPANY, window_kind=WINDOW_DAY).used_tokens == 500


def test_AST_11_gate_denials_propagate_without_rows(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    gate = AsyncUsageGate(_coordinator(session_factory, rate_limit_per_minute=1))
    payload = {"actor_id": actor, "model": "test-model", "messages": []}

    asyncio.run(gate.before_attempt(call_kind="initial", payload=payload))

    with pytest.raises(RateLimitedError):
        asyncio.run(gate.before_attempt(call_kind="retry", payload=payload))
    assert _total_rows(session_factory) == 3


def test_AST_11_after_attempt_rejects_an_unknown_attempt_token(
    session_factory: sessionmaker[Session],
) -> None:
    gate = AsyncUsageGate(_coordinator(session_factory))

    with pytest.raises(TypeError):
        asyncio.run(gate.after_attempt(object(), usage=None, received_output=""))
    assert _total_rows(session_factory) == 0


def test_AST_11_gate_requires_the_actor_in_the_payload(
    session_factory: sessionmaker[Session],
) -> None:
    gate = AsyncUsageGate(_coordinator(session_factory))

    with pytest.raises(TypeError):
        asyncio.run(gate.before_attempt(call_kind="initial", payload={"model": "m"}))
    with pytest.raises(TypeError):
        asyncio.run(gate.before_attempt(call_kind="initial", payload={"user": "not-a-uuid"}))
    assert _total_rows(session_factory) == 0


def test_AST_11_window_starts_are_normalised_to_utc(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    naive_reading = datetime(2026, 6, 1, 10, 0, 30)  # a naive clock reading means UTC
    coordinator = _coordinator(session_factory, wall_clock=lambda: naive_reading)

    coordinator.reserve(actor_id=actor, estimated_tokens=10)

    # The stored instants are the UTC-truncated windows regardless of the
    # connection's display timezone (timestamptz round-trips the instant).
    rows = _call_rows(session_factory, actor)
    assert len(rows) == 3
    minute_row = _find_row(rows, scope=SCOPE_ACTOR, window_kind=WINDOW_MINUTE)
    assert minute_row.window_start.astimezone(UTC) == datetime(2026, 6, 1, 10, 0, tzinfo=UTC)
    for row in _find_rows(rows, window_kind=WINDOW_DAY):
        assert row.window_start.astimezone(UTC) == datetime(2026, 6, 1, 0, 0, tzinfo=UTC)


def test_AST_11_token_counts_are_integers(
    session_factory: sessionmaker[Session],
) -> None:
    actor = _create_actor(session_factory)
    coordinator = _coordinator(session_factory)
    reservation = coordinator.reserve(actor_id=actor, estimated_tokens=100)

    rows = _call_rows(session_factory, actor)
    for row in rows:
        assert type(row.reserved_tokens) is int
    result = coordinator.reconcile(reservation, used_tokens=80, source="provider")
    assert type(result.used_tokens) is int
    settled = _call_rows(session_factory, actor)
    for row in settled:
        assert row.used_tokens is not None
        assert type(row.used_tokens) is int
    assert type(reservation.estimated_tokens) is int


def test_AST_11_token_estimation_is_deterministic_and_conservative() -> None:
    payload_a = {"model": "m", "messages": [{"role": "user", "content": "x" * 40}]}
    payload_b = {"messages": [{"role": "user", "content": "x" * 40}], "model": "m"}

    # Deterministic across calls and key order (canonical JSON).
    assert tokens.estimate_request_tokens(payload_a) == tokens.estimate_request_tokens(payload_a)
    assert tokens.estimate_request_tokens(payload_a) == tokens.estimate_request_tokens(payload_b)

    sample = "word " * 20
    # Conservative: never below the plain chars/4 lower bound.
    assert tokens.estimate_text_tokens(sample) >= -(-len(sample) // 4)
    assert tokens.estimate_text_tokens("") == 0
    # A reservation carries the documented output allowance on top of input.
    assert tokens.reservation_tokens(payload_a) == (
        tokens.estimate_request_tokens(payload_a) + tokens.OUTPUT_TOKEN_ALLOWANCE
    )
    assert tokens.estimate_request_tokens(payload_a) > 0


def test_AST_08_usage_log_records_exclude_content_canaries(
    caplog: pytest.LogCaptureFixture,
    session_factory: sessionmaker[Session],
) -> None:
    _enable_usage_logging()
    caplog.set_level(logging.INFO)
    actor = _create_actor(session_factory)
    canary_prompt = f"CANARY_PROMPT_{uuid.uuid4().hex}"
    canary_output = f"CANARY_OUTPUT_{uuid.uuid4().hex}"
    payload = {
        "user": str(actor),
        "model": "test-model",
        "messages": [{"role": "user", "content": canary_prompt}],
    }
    gate = AsyncUsageGate(_coordinator(session_factory))

    attempt = asyncio.run(gate.before_attempt(call_kind="initial", payload=payload))
    asyncio.run(gate.after_attempt(attempt, usage=None, received_output=canary_output))

    records = [record for record in caplog.records if record.name == _LOG_RECORDS_FOR]
    assert len(records) == 2  # one reservation record, one reconciliation record
    for record in records:
        blob = record.getMessage() + repr(record.__dict__)
        assert canary_prompt not in blob
        assert canary_output not in blob
    # The allowlist is the enforcement: content in the call context is
    # dropped before the record exists, whatever field name carries it.
    assert allowlisted(
        {
            "event": "assistant.usage.reconciled",
            "payload": {"messages": [{"content": canary_prompt}]},
            "received_output": canary_output,
        }
    ) == {"event": "assistant.usage.reconciled"}
