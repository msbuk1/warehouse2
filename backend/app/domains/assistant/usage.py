"""Atomic provider-call reservations and usage reconciliation (feature 48, AST-11).

Every outbound provider call — initial, retry, recovery, forced summary and
Test connection — reserves capacity before network I/O and reconciles exactly
once afterwards. One call writes three ``assistant_usage_counter`` rows (actor
minute, actor day, company day) in one short transaction under deterministic
``pg_advisory_xact_lock`` ordering. The reservation commits before the caller
touches the network, so no lock survives the call and no worker or restart can
reset a window: windows derive from the UTC wall clock, never process state.

A denied reservation rolls back as a unit — no partial reservation is left
anywhere and the caller makes no provider call. Reconciliation settles the
reservation exactly once with provider usage or a conservative local
estimate, stored truthfully even above the estimate or remaining budget;
repeating it changes nothing. Crash recovery settles orphaned reservations
conservatively (the full reserved estimate, never zero) exactly once.

Rows hold only scope/window keys, counters and timestamps. No prompts, tool
arguments or results, or provider bodies are stored (AST-08/AST-11); the
structured log records below pass through ``redaction.allowlisted`` so the
allowlist is what keeps content out of operational logs.
"""

from __future__ import annotations

import hashlib
import logging
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, cast

from sqlalchemy import func, select, text, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.sql.elements import ColumnElement
from starlette.concurrency import run_in_threadpool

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

logger = logging.getLogger(__name__)

#: A pending provider call cannot legitimately outlive the turn deadline, so
#: a reservation still unreconciled after this grace period is a crash orphan
#: and is settled at its full reserved estimate.
DEFAULT_ORPHAN_GRACE = timedelta(minutes=15)


@dataclass(frozen=True)
class Reservation:
    """One committed provider-call reservation across the three windows."""

    actor_id: uuid.UUID
    call_kind: str
    estimated_tokens: int
    reserved_at: datetime
    minute_row_id: uuid.UUID
    actor_day_row_id: uuid.UUID
    company_day_row_id: uuid.UUID


@dataclass(frozen=True)
class Reconciliation:
    """The outcome of settling one reservation exactly once."""

    used_tokens: int
    source: Literal["provider", "estimate"]
    changed: bool  # False when this call was a repeat no-op


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _as_utc(moment: datetime) -> datetime:
    """Return ``moment`` as an aware UTC datetime; naive readings mean UTC."""

    if moment.tzinfo is None:
        return moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC)


def _lock_key(
    scope: str,
    scope_id: uuid.UUID | None,
    window_kind: str,
    window_start: datetime,
) -> int:
    """Return the stable signed 64-bit advisory-lock key for one window.

    The key derives from a canonical string hashed with ``blake2s`` (digest
    size 8), so every worker computes the same key for the same window, and
    every code path takes the windows in the same order — actor minute, actor
    day, company day — which makes deadlocks impossible.
    """

    canonical = f"assistant_usage:{scope}:{scope_id or ''}:{window_kind}:{window_start.isoformat()}"
    digest = hashlib.blake2s(canonical.encode("utf-8"), digest_size=8).digest()
    return int.from_bytes(digest, "big", signed=True)


def _window_conditions(
    scope: str,
    scope_id: uuid.UUID | None,
    window_kind: str,
    window_start: datetime,
) -> list[ColumnElement[bool]]:
    conditions: list[ColumnElement[bool]] = [
        AssistantUsageCounter.scope == scope,
        AssistantUsageCounter.window_kind == window_kind,
        AssistantUsageCounter.window_start == window_start,
    ]
    if scope_id is None:
        conditions.append(AssistantUsageCounter.scope_id.is_(None))
    else:
        conditions.append(AssistantUsageCounter.scope_id == scope_id)
    return conditions


class UsageCoordinator:
    """Reserve, reconcile and settle ``assistant_usage_counter`` rows (AST-11).

    ``session_factory`` is the only database access; each public method runs
    exactly one short transaction and holds no lock afterwards. The
    ``wall_clock`` callable must return aware UTC time (naive readings are
    taken as UTC) and drives both window keys and orphan ageing so tests can
    cross window boundaries deterministically.
    """

    def __init__(
        self,
        session_factory: sessionmaker[Session],
        *,
        rate_limit_per_minute: int,
        actor_daily_token_budget: int,
        company_daily_token_budget: int,
        wall_clock: Callable[[], datetime] | None = None,
        orphan_grace: timedelta = DEFAULT_ORPHAN_GRACE,
    ) -> None:
        self._session_factory = session_factory
        self._rate_limit_per_minute = rate_limit_per_minute
        self._actor_daily_token_budget = actor_daily_token_budget
        self._company_daily_token_budget = company_daily_token_budget
        self._wall_clock = wall_clock or _utc_now
        self._orphan_grace = orphan_grace

    def reserve(
        self,
        *,
        actor_id: uuid.UUID,
        estimated_tokens: int,
        call_kind: str = "initial",
    ) -> Reservation:
        """Reserve one rate unit and the estimated tokens for one provider call.

        The transaction commits before the caller performs network I/O. Any
        denial (``RateLimitedError`` or ``BudgetExhaustedError``) rolls back
        the whole reservation: no row is written anywhere and the caller must
        make no provider call.
        """

        now = _as_utc(self._wall_clock())
        minute_start = now.replace(second=0, microsecond=0)
        day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
        with self._session_factory() as session, session.begin():
            # Recovery first: settling orphans is sum-neutral for the current
            # windows (used := reserved), so it needs no locks of its own.
            self._settle_orphan_rows(session, cutoff=now - self._orphan_grace, now=now)
            # Deterministic lock order everywhere: actor minute, actor day,
            # company day. The locks live only for this short transaction.
            for scope, scope_id, window_kind, window_start in (
                (SCOPE_ACTOR, actor_id, WINDOW_MINUTE, minute_start),
                (SCOPE_ACTOR, actor_id, WINDOW_DAY, day_start),
                (SCOPE_COMPANY, None, WINDOW_DAY, day_start),
            ):
                session.execute(
                    text("SELECT pg_advisory_xact_lock(:lock_key)"),
                    {"lock_key": _lock_key(scope, scope_id, window_kind, window_start)},
                )
            # Rate check: every attempted call keeps its unit for the whole
            # minute; reconciliation never refunds it.
            if self._rate_limit_per_minute > 0:
                attempts = self._count_rows(
                    session,
                    scope=SCOPE_ACTOR,
                    scope_id=actor_id,
                    window_kind=WINDOW_MINUTE,
                    window_start=minute_start,
                )
                if attempts >= self._rate_limit_per_minute:
                    raise RateLimitedError()
            # Daily budgets count reconciled usage once settled and the full
            # estimate while pending. Zero means unlimited.
            if self._actor_daily_token_budget > 0:
                actor_used = self._window_tokens(
                    session,
                    scope=SCOPE_ACTOR,
                    scope_id=actor_id,
                    window_kind=WINDOW_DAY,
                    window_start=day_start,
                )
                if actor_used + estimated_tokens > self._actor_daily_token_budget:
                    raise BudgetExhaustedError()
            if self._company_daily_token_budget > 0:
                company_used = self._window_tokens(
                    session,
                    scope=SCOPE_COMPANY,
                    scope_id=None,
                    window_kind=WINDOW_DAY,
                    window_start=day_start,
                )
                if company_used + estimated_tokens > self._company_daily_token_budget:
                    raise BudgetExhaustedError()
            minute_row = AssistantUsageCounter(
                scope=SCOPE_ACTOR,
                scope_id=actor_id,
                window_kind=WINDOW_MINUTE,
                window_start=minute_start,
                reserved_tokens=1,
            )
            actor_day_row = AssistantUsageCounter(
                scope=SCOPE_ACTOR,
                scope_id=actor_id,
                window_kind=WINDOW_DAY,
                window_start=day_start,
                reserved_tokens=estimated_tokens,
            )
            company_day_row = AssistantUsageCounter(
                scope=SCOPE_COMPANY,
                scope_id=None,
                window_kind=WINDOW_DAY,
                window_start=day_start,
                reserved_tokens=estimated_tokens,
            )
            session.add_all([minute_row, actor_day_row, company_day_row])
            session.flush()
            return Reservation(
                actor_id=actor_id,
                call_kind=call_kind,
                estimated_tokens=estimated_tokens,
                reserved_at=now,
                minute_row_id=minute_row.id,
                actor_day_row_id=actor_day_row.id,
                company_day_row_id=company_day_row.id,
            )

    def reconcile(
        self,
        reservation: Reservation,
        *,
        used_tokens: int,
        source: Literal["provider", "estimate"],
    ) -> Reconciliation:
        """Settle one reservation exactly once; a repeat call changes nothing.

        The minute row keeps its consumed rate unit (``used_tokens = 1``). Both
        day rows record the actual input-plus-output total truthfully, even
        above the estimate or the remaining budget — later reservations
        enforce the exhausted budget. ``source`` is carried out for the
        structured log only; the table stores no source and no content.
        """

        now = _as_utc(self._wall_clock())
        with self._session_factory() as session, session.begin():
            changed = self._settle_rows(
                session,
                [
                    (reservation.minute_row_id, 1),
                    (reservation.actor_day_row_id, used_tokens),
                    (reservation.company_day_row_id, used_tokens),
                ],
                now=now,
            )
        return Reconciliation(used_tokens=used_tokens, source=source, changed=changed)

    def settle_orphans(self) -> int:
        """Settle crash-orphaned reservations conservatively and return the row count.

        Rows still unreconciled after the orphan grace are charged their full
        reserved estimate (used := reserved), exactly once. Settlement is
        sum-neutral and per-row guarded, so it needs no locks and can never
        double-charge: a later ``reconcile`` for the same call is then a no-op.
        """

        now = _as_utc(self._wall_clock())
        with self._session_factory() as session, session.begin():
            return self._settle_orphan_rows(session, cutoff=now - self._orphan_grace, now=now)

    @staticmethod
    def _settle_rows(
        session: Session,
        assignments: list[tuple[uuid.UUID, int]],
        *,
        now: datetime,
    ) -> bool:
        """Apply guarded one-shot settlements; return True when any row changed."""

        changed = False
        for row_id, settled_tokens in assignments:
            result = cast(
                "CursorResult[Any]",
                session.execute(
                    update(AssistantUsageCounter)
                    .where(
                        AssistantUsageCounter.id == row_id,
                        AssistantUsageCounter.reconciled_at.is_(None),
                    )
                    .values(used_tokens=settled_tokens, reconciled_at=now),
                ),
            )
            changed = changed or result.rowcount > 0
        return changed

    @staticmethod
    def _settle_orphan_rows(session: Session, *, cutoff: datetime, now: datetime) -> int:
        result = cast(
            "CursorResult[Any]",
            session.execute(
                update(AssistantUsageCounter)
                .where(
                    AssistantUsageCounter.reconciled_at.is_(None),
                    AssistantUsageCounter.created_at < cutoff,
                )
                .values(used_tokens=AssistantUsageCounter.reserved_tokens, reconciled_at=now),
            ),
        )
        return result.rowcount

    @staticmethod
    def _count_rows(
        session: Session,
        *,
        scope: str,
        scope_id: uuid.UUID | None,
        window_kind: str,
        window_start: datetime,
    ) -> int:
        stmt = (
            select(func.count())
            .select_from(AssistantUsageCounter)
            .where(*_window_conditions(scope, scope_id, window_kind, window_start))
        )
        return int(session.execute(stmt).scalar_one())

    @staticmethod
    def _window_tokens(
        session: Session,
        *,
        scope: str,
        scope_id: uuid.UUID | None,
        window_kind: str,
        window_start: datetime,
    ) -> int:
        """Return SUM(COALESCE(used, reserved)) over one scope window."""

        stmt = select(
            func.coalesce(
                func.sum(
                    func.coalesce(
                        AssistantUsageCounter.used_tokens,
                        AssistantUsageCounter.reserved_tokens,
                    )
                ),
                0,
            )
        ).where(*_window_conditions(scope, scope_id, window_kind, window_start))
        return int(session.execute(stmt).scalar_one())


@dataclass(frozen=True)
class _Attempt:
    """The opaque token returned by :meth:`AsyncUsageGate.before_attempt`."""

    reservation: Reservation
    payload: Mapping[str, Any]


def _actor_from_payload(payload: Mapping[str, Any]) -> uuid.UUID:
    """Return the acting user carried by the outbound request.

    The gate protocol passes the outbound request dict and no separate actor,
    so the acting user rides in the request's OpenAI-compatible ``user`` field
    or in an explicit ``actor_id`` gate key. Both accept a UUID or its
    canonical string form.
    """

    raw = payload.get("actor_id")
    if raw is None:
        raw = payload.get("user")
    if isinstance(raw, uuid.UUID):
        return raw
    if isinstance(raw, str):
        try:
            return uuid.UUID(raw)
        except ValueError:
            pass
    raise TypeError("the outbound payload must carry the acting user as 'actor_id' or 'user'")


class AsyncUsageGate:
    """Adapter implementing the provider client's gate protocol.

    The provider client (built by another package) calls exactly::

      await gate.before_attempt(call_kind=..., payload=<outbound request dict>) -> object
      await gate.after_attempt(token, usage=(input_tokens, output_tokens) | None,
                               received_output=str) -> None

    Sync coordinator work runs in a threadpool so the async provider loop is
    never blocked by database work. ``RateLimitedError`` and
    ``BudgetExhaustedError`` from ``before_attempt`` propagate untouched: the
    caller then makes no provider call. ``after_attempt`` is safe to call on
    cancellation (it is awaited from a ``finally`` block): the threadpool work
    runs to completion even when the awaiting task is cancelled.
    """

    def __init__(self, coordinator: UsageCoordinator) -> None:
        self._coordinator = coordinator

    async def before_attempt(self, *, call_kind: str, payload: Mapping[str, Any]) -> object:
        actor_id = _actor_from_payload(payload)
        estimated_tokens = tokens.reservation_tokens(payload)
        reservation = await run_in_threadpool(
            self._coordinator.reserve,
            actor_id=actor_id,
            estimated_tokens=estimated_tokens,
            call_kind=call_kind,
        )
        logger.info(
            "assistant.usage.reserved",
            extra=allowlisted(
                {
                    "event": "assistant.usage.reserved",
                    "assistant.call_kind": call_kind,
                    "assistant.usage.source": "estimate",
                    "gen_ai.usage.input_tokens": tokens.estimate_request_tokens(payload),
                    "gen_ai.usage.output_tokens": tokens.OUTPUT_TOKEN_ALLOWANCE,
                    # The call context may carry content; the allowlist above
                    # is the enforcement that keeps it out of the record.
                    "payload": payload,
                }
            ),
        )
        return _Attempt(reservation=reservation, payload=payload)

    async def after_attempt(
        self,
        token: object,
        *,
        usage: tuple[int, int] | None,
        received_output: str,
    ) -> None:
        if not isinstance(token, _Attempt):
            raise TypeError("after_attempt expects the token returned by before_attempt")
        if usage is not None:
            input_tokens, output_tokens = usage
            source: Literal["provider", "estimate"] = "provider"
        else:
            # Missing usage is never a zero-usage result: estimate input from
            # the outbound request and output from what actually arrived.
            input_tokens = tokens.estimate_request_tokens(token.payload)
            output_tokens = tokens.estimate_text_tokens(received_output)
            source = "estimate"
        used_tokens = input_tokens + output_tokens
        await run_in_threadpool(
            self._coordinator.reconcile,
            token.reservation,
            used_tokens=used_tokens,
            source=source,
        )
        logger.info(
            "assistant.usage.reconciled",
            extra=allowlisted(
                {
                    "event": "assistant.usage.reconciled",
                    "assistant.call_kind": token.reservation.call_kind,
                    "assistant.usage.source": source,
                    "gen_ai.usage.input_tokens": input_tokens,
                    "gen_ai.usage.output_tokens": output_tokens,
                    # Content: dropped by the allowlist above (AST-08).
                    "received_output": received_output,
                }
            ),
        )


__all__ = [
    "DEFAULT_ORPHAN_GRACE",
    "AsyncUsageGate",
    "Reconciliation",
    "Reservation",
    "UsageCoordinator",
]
