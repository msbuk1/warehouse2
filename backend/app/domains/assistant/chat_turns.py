"""Chat-turn use cases: history, claim, finalize, replay and cancellation.

The HTTP layer (``chat_routes.py``) calls these use cases and never writes
tables directly. One turn is claimed before any provider work: the owner's
conversation (created on demand) and user row are persisted, the reserved
idempotency row records turn metadata with a null status while the turn is in
progress, and the transaction commits so a concurrent duplicate sees
``TURN_IN_PROGRESS``. Finalising writes the collected transcript rows, one
metadata-only ``assistant.turn`` audit row and the idempotency completion in
one transaction.

AST-08/AST-12 content rules enforced here:

- Full transcript rows are owner-scoped. The platform idempotency row and the
  audit row carry turn metadata only — never prompt, answer, tool calls or
  tool results.
- Later prompts get only past user messages and final assistant answers
  (:func:`history_for` excludes every tool row and every assistant row that
  carries tool calls, together, and windows to the newest complete turns).
- Replay reads any final answer from the owner-scoped transcript row; a
  deleted conversation yields ``None`` rather than resurrecting content from
  metadata.

The cancel registry is process-local (``TurnRegistry``) because the spec and
ADR-0055 require server-side cancellation of a turn running in this process;
cross-worker cancellation is a recorded limitation.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.errors import NotFoundError
from app.domains.assistant.engine import (
    ConversationMessage,
    TranscriptEntry,
    TurnOutcome,
)
from app.domains.assistant.models import AssistantConversation, AssistantMessage
from app.domains.assistant.page_context import (
    PageContext,
    ResolvedPageContext,
    resolve_page_context,
)
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.platform.audit import AuditService
from app.domains.platform.idempotency import IdempotencyService
from app.domains.platform.models import IdempotencyKey

__all__ = [
    "HISTORY_TURN_WINDOW",
    "FinalizedTurn",
    "ReplayData",
    "TurnClaim",
    "TurnRegistry",
    "claim",
    "finalize",
    "history_for",
    "pending_turn_id",
    "replay_data",
    "turn_belongs_to_actor",
]

#: Complete turns of history sent to the model (redesign spec default 20).
#: Feature 48's environment list has no ``HISTORY_TURN_WINDOW`` setting, so
#: this is a constant mirroring how slice 2b2 treated the recovery budget.
HISTORY_TURN_WINDOW = 20


def history_for(session: Session, conversation_id: uuid.UUID) -> list[ConversationMessage]:
    """Return the newest complete turns as model history (AST-08, decision 18).

    Turn boundaries are the distinct ``turn_id`` values ordered by their
    newest message. Only rows with ``role IN ('user', 'assistant')`` and no
    ``tool_calls`` are loaded, so past user messages and final assistant
    answers enter the prompt while old assistant tool-call rows and old tool
    result rows are omitted together.
    """

    turn_ids = list(
        session.execute(
            select(AssistantMessage.turn_id)
            .where(AssistantMessage.conversation_id == conversation_id)
            .group_by(AssistantMessage.turn_id)
            .order_by(
                func.max(AssistantMessage.created_at).desc(),
                AssistantMessage.turn_id.desc(),
            )
            .limit(HISTORY_TURN_WINDOW)
        )
        .scalars()
        .all()
    )
    if not turn_ids:
        return []
    rows = list(
        session.execute(
            select(AssistantMessage)
            .where(
                AssistantMessage.conversation_id == conversation_id,
                AssistantMessage.turn_id.in_(turn_ids),
                AssistantMessage.role.in_(("user", "assistant")),
                AssistantMessage.tool_calls.is_(None),
            )
            .order_by(
                AssistantMessage.created_at.asc(),
                case((AssistantMessage.role == "user", 0), else_=1),
                AssistantMessage.id.asc(),
            )
        )
        .scalars()
        .all()
    )
    return [
        ConversationMessage(role=row.role, content=row.content)
        for row in rows
        if row.role in ("user", "assistant")
    ]


@dataclass
class TurnClaim:
    """A claimed turn before any provider work: persisted metadata and history."""

    turn_id: uuid.UUID
    conversation_id: uuid.UUID
    history: list[ConversationMessage]
    assistant_context: str
    idempotency_service: IdempotencyService
    idempotency_record: IdempotencyKey
    page_context: ResolvedPageContext | None = None
    finalized: bool = False
    finalized_result: FinalizedTurn | None = None


@dataclass(frozen=True)
class FinalizedTurn:
    """The stored terminal metadata for one turn returned by :func:`finalize`."""

    outcome: str
    message_id: uuid.UUID | None
    stats: dict[str, Any]
    error_code: str | None
    message_row_count: int


@dataclass(frozen=True)
class ReplayData:
    """Owner-scoped replay content read from stored turn metadata (AST-12)."""

    turn_id: uuid.UUID
    conversation_id: uuid.UUID
    outcome: str
    message_id: uuid.UUID | None
    answer: str | None
    stats: dict[str, Any]
    error_code: str | None


def claim(
    session: Session,
    *,
    actor: ActorContext,
    idempotency_service: IdempotencyService,
    idempotency_record: IdempotencyKey,
    conversation_id: uuid.UUID | None,
    message: str,
    page: PageContext | None = None,
) -> TurnClaim:
    """Claim one turn, persist its user row and commit before provider work.

    A supplied ``conversation_id`` must exist and be owned by the acting user;
    a foreign or unknown conversation is ``404`` (never ``403``) so its
    existence is not leaked. The reserved idempotency row gets only turn
    metadata in ``response_body`` with ``status_code`` left null, so a
    concurrent identical request learns the ``turn_id`` for
    ``409 TURN_IN_PROGRESS``. The optional ``page`` reference is validated and
    resolved server-side here (slice 2c, AST-09): the claim carries the
    server-derived :class:`ResolvedPageContext`, or ``None`` when the page is
    unsupported, missing, malformed or invisible to the actor. The caller
    commits inside this use case because the pending state must be visible
    across requests and processes before the stream begins.
    """

    resolved_conversation_id: uuid.UUID
    if conversation_id is None:
        conversation = AssistantConversation(owner_user_id=actor.user_id)
        session.add(conversation)
        session.flush()
        resolved_conversation_id = conversation.id
    else:
        existing = session.get(AssistantConversation, conversation_id)
        if existing is None or existing.owner_user_id != actor.user_id:
            raise NotFoundError("Conversation not found.")
        resolved_conversation_id = existing.id

    history = history_for(session, resolved_conversation_id)
    assistant_context = (
        session.execute(
            select(AppUser.assistant_context).where(AppUser.id == actor.user_id)
        ).scalar_one_or_none()
        or ""
    )
    page_context = resolve_page_context(session, actor=actor, page=page)
    turn_id = uuid.uuid4()
    session.add(
        AssistantMessage(
            conversation_id=resolved_conversation_id,
            turn_id=turn_id,
            role="user",
            content=message,
        )
    )
    idempotency_record.response_body = {
        "turn_id": str(turn_id),
        "conversation_id": str(resolved_conversation_id),
        "outcome": "in_progress",
    }
    session.flush()
    session.commit()
    return TurnClaim(
        turn_id=turn_id,
        conversation_id=resolved_conversation_id,
        history=history,
        assistant_context=assistant_context,
        page_context=page_context,
        idempotency_service=idempotency_service,
        idempotency_record=idempotency_record,
    )


def _stats_payload(outcome: TurnOutcome) -> dict[str, Any]:
    """Render the JSON-safe stats snapshot in the engine's stored shape."""

    stats = outcome.stats
    return {
        "llm_calls": stats.llm_calls,
        "tool_iterations": stats.tool_iterations,
        "tool_calls": stats.tool_calls,
        "tool_executions": stats.tool_executions,
        "tool_duration_ms": stats.tool_duration_ms,
        "prompt_tokens": stats.prompt_tokens,
        "completion_tokens": stats.completion_tokens,
        "usage_estimated": stats.usage_estimated,
        "recovery_events": stats.recovery_events,
        "forced_summary": stats.forced_summary,
        "provider_status": stats.provider_status,
        "ttft_ms": stats.ttft_ms,
        "tokens_per_sec": stats.tokens_per_sec,
        "duration_ms": stats.duration_ms,
    }


def _int_stat(stats: Mapping[str, Any], key: str) -> int:
    value = stats.get(key)
    return value if isinstance(value, int) else 0


def finalize(
    session: Session,
    *,
    actor: ActorContext,
    claim: TurnClaim,
    entries: Sequence[TranscriptEntry],
    outcome: str,
    turn_outcome: TurnOutcome | None = None,
    error_code: str | None = None,
    model: str | None = None,
    request_id: str | None = None,
    duration_ms: int | None = None,
) -> FinalizedTurn:
    """Persist one turn's transcript, audit row and idempotency completion.

    The collected transcript entries become ``assistant_message`` rows in the
    claimed conversation and turn. Exactly one metadata-only ``assistant.turn``
    audit row is recorded (no prompt, answer, tool content or arguments), and
    the idempotency completion stores turn metadata only. Everything commits in
    one transaction and the call is guarded so a stream's ``finally`` cannot
    finalize the same claim twice.
    """

    if claim.finalized and claim.finalized_result is not None:
        return claim.finalized_result

    final_message_id: uuid.UUID | None = None
    final_stats: dict[str, Any] | None = None
    for entry in entries:
        row_id = uuid.uuid4()
        message = AssistantMessage(
            id=row_id,
            conversation_id=claim.conversation_id,
            turn_id=claim.turn_id,
            role=entry.role,
            content=entry.content,
            model=entry.model,
            tool_call_id=entry.tool_call_id,
            recovery=entry.recovery,
        )
        # JSONB columns hold SQL NULL when omitted; setting an attribute to
        # ``None`` would bind JSON ``null`` and violate the array/object
        # checks in the slice-1 schema.
        if entry.tool_calls is not None:
            message.tool_calls = entry.tool_calls
        if entry.stats is not None:
            message.stats = entry.stats
        session.add(message)
        if entry.role == "assistant" and entry.stats is not None:
            final_message_id = row_id
            final_stats = dict(entry.stats)
    message_row_count = len(entries)

    if final_stats is not None:
        stats = final_stats
    elif turn_outcome is not None:
        stats = _stats_payload(turn_outcome)
    else:
        stats = {}

    provider_status: Any = stats.get("provider_status")
    if provider_status is None and outcome == "cancelled":
        provider_status = "cancelled"
    duration_value: Any = stats.get("duration_ms")
    if duration_value is None:
        duration_value = duration_ms if duration_ms is not None else 0

    AuditService(session).record(
        actor=actor.login,
        action="assistant.turn",
        entity_type="assistant_conversation",
        entity_id=str(claim.conversation_id),
        after={
            "turn_id": str(claim.turn_id),
            "outcome": outcome,
            "model": model,
            "duration_ms": duration_value,
            "llm_calls": _int_stat(stats, "llm_calls"),
            "tool_iterations": _int_stat(stats, "tool_iterations"),
            "tool_calls": _int_stat(stats, "tool_calls"),
            "prompt_tokens": _int_stat(stats, "prompt_tokens"),
            "completion_tokens": _int_stat(stats, "completion_tokens"),
            "usage_estimated": bool(stats.get("usage_estimated", False)),
            "provider_status": provider_status,
            "error_code": error_code,
            "message_row_count": message_row_count,
        },
        request_id=request_id,
    )
    claim.idempotency_service.complete(
        claim.idempotency_record,
        status_code=200,
        body={
            "turn_id": str(claim.turn_id),
            "conversation_id": str(claim.conversation_id),
            "outcome": outcome,
            "message_id": str(final_message_id) if final_message_id is not None else None,
            "stats": stats,
            "error_code": error_code,
        },
    )
    session.flush()
    session.commit()
    result = FinalizedTurn(
        outcome=outcome,
        message_id=final_message_id,
        stats=stats,
        error_code=error_code,
        message_row_count=message_row_count,
    )
    claim.finalized = True
    claim.finalized_result = result
    return result


def pending_turn_id(session: Session, *, actor_id: uuid.UUID, key: str) -> str | None:
    """Return the ``turn_id`` stored on an in-progress idempotency row."""

    record = session.execute(
        select(IdempotencyKey).where(
            IdempotencyKey.key == key.strip(),
            IdempotencyKey.actor_id == actor_id,
        )
    ).scalar_one_or_none()
    if record is None or not isinstance(record.response_body, dict):
        return None
    value = record.response_body.get("turn_id")
    return str(value) if value is not None else None


def turn_belongs_to_actor(session: Session, *, turn_id: uuid.UUID, actor_id: uuid.UUID) -> bool:
    """Whether any message row for ``turn_id`` joins an actor-owned conversation."""

    row = session.execute(
        select(AssistantMessage.id)
        .join(
            AssistantConversation,
            AssistantConversation.id == AssistantMessage.conversation_id,
        )
        .where(
            AssistantMessage.turn_id == turn_id,
            AssistantConversation.owner_user_id == actor_id,
        )
        .limit(1)
    ).scalar_one_or_none()
    return row is not None


def replay_data(
    session: Session, *, actor: ActorContext, stored_body: Mapping[str, Any]
) -> ReplayData:
    """Build owner-scoped replay metadata from a completed idempotency record.

    The final answer is read only through the actor's conversation rows for
    the stored ``turn_id``; when the conversation was deleted (or no final row
    exists, as for failed/cancelled turns) the answer is ``None``.
    """

    turn_id = uuid.UUID(str(stored_body["turn_id"]))
    conversation_id = uuid.UUID(str(stored_body["conversation_id"]))
    outcome = str(stored_body.get("outcome", "failed"))
    raw_message_id = stored_body.get("message_id")
    message_id = uuid.UUID(str(raw_message_id)) if raw_message_id else None
    raw_stats = stored_body.get("stats")
    stats = dict(raw_stats) if isinstance(raw_stats, dict) else {}
    raw_error_code = stored_body.get("error_code")
    error_code = str(raw_error_code) if raw_error_code is not None else None

    answer_row = session.execute(
        select(AssistantMessage)
        .join(
            AssistantConversation,
            AssistantConversation.id == AssistantMessage.conversation_id,
        )
        .where(
            AssistantMessage.turn_id == turn_id,
            AssistantMessage.role == "assistant",
            AssistantMessage.stats.is_not(None),
            AssistantConversation.owner_user_id == actor.user_id,
            AssistantMessage.conversation_id == conversation_id,
        )
        .order_by(AssistantMessage.created_at.desc(), AssistantMessage.id.desc())
        .limit(1)
    ).scalar_one_or_none()
    answer = answer_row.content if answer_row is not None else None
    if message_id is None and answer_row is not None:
        message_id = answer_row.id
    return ReplayData(
        turn_id=turn_id,
        conversation_id=conversation_id,
        outcome=outcome,
        message_id=message_id,
        answer=answer,
        stats=stats,
        error_code=error_code,
    )


class TurnRegistry:
    """Process-local running-turn tasks keyed by ``turn_id``.

    Stop via the cancel endpoint and client disconnect both funnel through
    this registry: the route registers the producer task, the cancel endpoint
    cancels it, and the stream's ``finally`` cancels/discards the same task.
    A cancel arriving at a different worker process finds no task and answers
    ``404`` (recorded cross-process limitation; the spec does not mandate
    cross-worker cancellation).
    """

    def __init__(self) -> None:
        self._tasks: dict[uuid.UUID, asyncio.Task[None]] = {}

    def register(self, turn_id: uuid.UUID, task: asyncio.Task[None]) -> None:
        """Remember the producer task for ``turn_id``."""

        self._tasks[turn_id] = task

    def get(self, turn_id: uuid.UUID) -> asyncio.Task[None] | None:
        """Return the running task for ``turn_id``, if this process owns it."""

        return self._tasks.get(turn_id)

    def discard(self, turn_id: uuid.UUID) -> None:
        """Forget ``turn_id`` once its stream finished."""

        self._tasks.pop(turn_id, None)

    def cancel(self, turn_id: uuid.UUID) -> bool:
        """Cancel a running task; false for unknown or already-finished turns."""

        task = self._tasks.get(turn_id)
        if task is None or task.done():
            return False
        task.cancel()
        return True
