"""Assistant chat-turn endpoints (feature 48 slice 2b3b; AST-08/10/11/12).

Two routes behind ``assistant:use``:

- ``POST /assistant/chat`` takes ``Idempotency-Key`` and
  ``{conversation_id?, message, page?}`` and answers ``text/event-stream``
  with the feature-48 event catalogue. Before any provider call it validates
  the body, resolves the assistant configuration (``NOT_CONFIGURED`` when
  disabled or invalid), requires a non-blank idempotency key and reserves it
  via the house X-10 mechanism. The optional ``page`` reference is validated
  server-side (slice 2c, AST-09) and resolved to server-derived record
  details, or omitted silently when unsupported or invisible; it is part of
  the raw body, so it joins the request fingerprint (same key with a
  different page is ``409``). A replay returns only ``replay`` plus the
  original terminal event; an in-progress duplicate answers
  ``409 TURN_IN_PROGRESS`` with the stored ``turn_id``; a different payload
  on the same key is ``409``.
- ``POST /assistant/chat/{turn_id}/cancel`` cancels the producer task in the
  application's :class:`TurnRegistry` and answers ``{"cancelled": true}``.
  Owner scoping runs first, so another actor's turn is ``404`` and the
  registry is never touched; unknown or already-finished turns are ``404``.

The live producer runs as an ``asyncio.Task`` registered in the registry.
Engine events are queued and forwarded 1:1; the consumer waits with a
heartbeat timeout and emits ``heartbeat`` only while the producer waits on a
provider or tool. Every turn ends with exactly one terminal event
(``message_complete`` XOR ``error`` XOR ``cancelled``) on streams still being
read, and its transcript, metadata-only audit row and idempotency completion
are finalised even when the client disconnects (the ``finally`` block
finalises as cancelled, so the turn survives the HTTP boundary).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
import uuid
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass
from typing import Annotated, Any

import anyio
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, field_validator
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    PermissionScope,
    request_id,
    require_authenticated,
    require_idempotency,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import (
    AppError,
    BudgetExhaustedError,
    ConflictError,
    NotFoundError,
    RateLimitedError,
    UnprocessableError,
)
from app.domains.assistant.chat_turns import (
    ReplayData,
    TurnClaim,
    TurnRegistry,
    claim,
    finalize,
    pending_turn_id,
    replay_data,
    turn_belongs_to_actor,
)
from app.domains.assistant.engine import (
    EngineEvent,
    TranscriptCollector,
    TurnOutcome,
    run_turn,
)
from app.domains.assistant.errors import ERROR_MESSAGES, AssistantErrorCode
from app.domains.assistant.page_context import PageContext
from app.domains.assistant.service import AssistantService, Capabilities
from app.domains.identity.policy import ASSISTANT_USE_PERMISSION
from app.domains.platform.idempotency import (
    IdempotencyConflict,
    IdempotencyInProgress,
    IdempotencyReplay,
    IdempotencyService,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/assistant", tags=["assistant"])

#: Heartbeat interval while a provider call or tool wait is outstanding
#: (design section 8.1: every 15 seconds). Module constant so tests can
#: monkeypatch a short interval without sleeping for real seconds.
HEARTBEAT_SECONDS = 15.0

_SSE_HEADERS: dict[str, str] = {
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
}
_GENERIC_ERROR_MESSAGE = "The assistant could not complete this turn."
_INTERNAL_ERROR_CODE = "internal_error"


class ChatRequest(BaseModel):
    """Body of ``POST /assistant/chat``.

    ``page`` is the optional page context (slice 2c, AST-09): the final wire
    shape is ``{"entity_type": "<record type>", "entity_id": "<uuid>"}`` —
    see :class:`~app.domains.assistant.page_context.PageContext` for the
    supported entity types. The server validates it against the actor's
    permissions and location scope and derives every prompt detail from the
    loaded record; an unsupported, missing, malformed or invisible entity is
    omitted silently and the turn proceeds normally. ``page`` is part of the
    request body, so it joins the X-10 idempotency fingerprint.
    """

    conversation_id: uuid.UUID | None = None
    message: str
    page: PageContext | None = None

    @field_validator("message")
    @classmethod
    def _message_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("The message must not be empty.")
        return value


class CancelTurnResponse(BaseModel):
    """Result of stopping a running assistant turn."""

    cancelled: bool


def _sse(event: str, data: Mapping[str, Any]) -> bytes:
    """Frame one Server-Sent Event as bytes (JSON with strict finite values)."""

    payload = json.dumps(dict(data), ensure_ascii=False, allow_nan=False)
    return f"event: {event}\ndata: {payload}\n\n".encode()


def _completion_stats(stats: Mapping[str, Any]) -> dict[str, Any]:
    """The ``message_complete`` stats subset fixed by the event catalogue."""

    return {
        "ttft_ms": stats.get("ttft_ms"),
        "tokens_per_sec": stats.get("tokens_per_sec"),
        "llm_calls": stats.get("llm_calls", 0),
        "prompt_tokens": stats.get("prompt_tokens", 0),
        "completion_tokens": stats.get("completion_tokens", 0),
    }


def _error_payload(code: str | None, message: str | None = None) -> dict[str, Any]:
    """Plain-language ``error`` event payload; retryable only for RATE_LIMITED."""

    resolved_code = code or _INTERNAL_ERROR_CODE
    resolved_message = message
    if resolved_message is None or not resolved_message.strip():
        try:
            resolved_message = ERROR_MESSAGES[AssistantErrorCode(resolved_code)]
        except ValueError:
            resolved_message = _GENERIC_ERROR_MESSAGE
    return {
        "code": resolved_code,
        "message": resolved_message,
        "retryable": resolved_code == AssistantErrorCode.RATE_LIMITED.value,
    }


def _event_frame(event: EngineEvent) -> tuple[str, dict[str, Any]]:
    """Map an :class:`EngineEvent` to its SSE event name and payload."""

    if event.kind == "token":
        return "token", {"text": event.text or ""}
    if event.kind == "tool_call":
        return "tool_call", {"tool": event.tool or "", "label": event.label or ""}
    if event.kind == "tool_result":
        return "tool_result", {
            "tool": event.tool or "",
            "retrieval_status": event.retrieval_status or "",
            "summary": event.summary or "",
        }
    return "recovery", {"kind": event.label or "", "detail": event.detail or ""}


def _capabilities(request: Request, session: Session, actor: ActorContext) -> Capabilities:
    """Reuse slice 1's local/private vs cloud derivation (service.py)."""

    state = request.app.state
    service = AssistantService(
        settings=state.settings,
        http=state.assistant_http,
        gate=state.assistant_usage_gate,
        session=session,
        actor=actor,
        request_id=request_id(request),
    )
    return service.capabilities()


def _reserve_chat_idempotency(
    request: Request,
    session: Session,
    actor_id: uuid.UUID,
    key: str,
    body: bytes,
) -> IdempotencyContext:
    """Reserve the chat key off-loop with the house X-10 mechanism."""

    service = IdempotencyService(session)
    reservation = service.reserve(
        key=key,
        method=request.method,
        path=request.url.path,
        query=request.url.query,
        body=body,
        actor_id=actor_id,
    )
    return IdempotencyContext(service=service, record=reservation.record)


async def _replay_stream(replay: ReplayData) -> AsyncIterator[bytes]:
    """Yield only ``replay`` and the original terminal event (AST-12)."""

    yield _sse(
        "replay",
        {
            "turn_id": str(replay.turn_id),
            "conversation_id": str(replay.conversation_id),
            "answer": replay.answer,
            "outcome": replay.outcome,
            "stats": replay.stats,
        },
    )
    if replay.outcome == "completed":
        yield _sse(
            "message_complete",
            {
                "message_id": (str(replay.message_id) if replay.message_id is not None else None),
                "stats": _completion_stats(replay.stats),
            },
        )
    elif replay.outcome == "cancelled":
        yield _sse("cancelled", {})
    else:
        yield _sse("error", _error_payload(replay.error_code))


@dataclass(frozen=True)
class _ProducerResult:
    """Normalised terminal outcome from the background producer task."""

    kind: str  # completed | failed | denied | cancelled | internal
    outcome: TurnOutcome | None = None
    error_code: str | None = None
    message: str | None = None


async def _stream_turn(
    *,
    request: Request,
    session: Session,
    actor: ActorContext,
    message: str,
    claim_result: TurnClaim,
    capabilities: Capabilities,
    req_id: str | None,
) -> AsyncIterator[bytes]:
    """Run one claimed turn, forward engine events and finalise exactly once."""

    queue: asyncio.Queue[tuple[str, object]] = asyncio.Queue()
    collector = TranscriptCollector()
    registry: TurnRegistry = request.app.state.assistant_turn_registry
    producer: asyncio.Task[None] | None = None
    result: _ProducerResult | None = None
    finalized = False
    started_at = time.monotonic()

    async def _finalize_cancelled() -> None:
        nonlocal finalized
        if finalized or claim_result.finalized:
            finalized = True
            return
        await run_in_threadpool(
            finalize,
            session,
            actor=actor,
            claim=claim_result,
            entries=collector.entries,
            outcome="cancelled",
            model=capabilities.model,
            request_id=req_id,
            duration_ms=max(0, int((time.monotonic() - started_at) * 1000)),
        )
        finalized = True

    async def _finalize_failed(failure: _ProducerResult) -> None:
        nonlocal finalized
        outcome = failure.outcome
        code = failure.error_code
        if code is None and outcome is not None and outcome.error_code is not None:
            code = outcome.error_code.value
        if code is None:
            code = _INTERNAL_ERROR_CODE
        await run_in_threadpool(
            finalize,
            session,
            actor=actor,
            claim=claim_result,
            entries=collector.entries,
            outcome="failed",
            turn_outcome=outcome,
            error_code=code,
            model=capabilities.model,
            request_id=req_id,
            duration_ms=max(0, int((time.monotonic() - started_at) * 1000)),
        )
        finalized = True

    def _emit(event: EngineEvent) -> None:
        queue.put_nowait(("event", event))

    async def _produce() -> None:
        nonlocal result
        try:
            turn_outcome = await run_turn(
                actor=actor,
                history=claim_result.history,
                user_message=message,
                settings=request.app.state.settings,
                http=request.app.state.assistant_http,
                usage_gate=request.app.state.assistant_usage_gate,
                session=session,
                request_id=req_id,
                assistant_context=claim_result.assistant_context,
                page_context=claim_result.page_context,
                emit=_emit,
                transcript=collector,
            )
            if turn_outcome.outcome == "completed":
                result = _ProducerResult(kind="completed", outcome=turn_outcome)
            else:
                code = (
                    turn_outcome.error_code.value if turn_outcome.error_code is not None else None
                )
                result = _ProducerResult(
                    kind="failed",
                    outcome=turn_outcome,
                    error_code=code,
                    message=turn_outcome.message,
                )
        except asyncio.CancelledError:
            result = _ProducerResult(kind="cancelled")
            raise
        except RateLimitedError:
            result = _ProducerResult(
                kind="denied",
                error_code=AssistantErrorCode.RATE_LIMITED.value,
                message=ERROR_MESSAGES[AssistantErrorCode.RATE_LIMITED],
            )
        except BudgetExhaustedError:
            result = _ProducerResult(
                kind="denied",
                error_code=AssistantErrorCode.BUDGET_EXHAUSTED.value,
                message=ERROR_MESSAGES[AssistantErrorCode.BUDGET_EXHAUSTED],
            )
        except AppError as exc:
            code = _app_error_code(exc)
            result = _ProducerResult(kind="failed", error_code=code, message=exc.message)
        except Exception:
            logger.warning(
                "assistant.turn_unhandled request_id=%s turn_id=%s",
                req_id,
                claim_result.turn_id,
            )
            result = _ProducerResult(
                kind="internal",
                error_code=_INTERNAL_ERROR_CODE,
                message=_GENERIC_ERROR_MESSAGE,
            )
        finally:
            done = result or _ProducerResult(kind="cancelled")
            queue.put_nowait(("done", done))

    try:
        yield _sse(
            "turn_started",
            {
                "turn_id": str(claim_result.turn_id),
                "conversation_id": str(claim_result.conversation_id),
                "model": capabilities.model,
                "cloud": capabilities.cloud_model,
            },
        )
        producer = asyncio.create_task(_produce())
        registry.register(claim_result.turn_id, producer)

        while True:
            try:
                item = await asyncio.wait_for(queue.get(), timeout=HEARTBEAT_SECONDS)
            except TimeoutError:
                if not producer.done():
                    yield _sse("heartbeat", {})
                    continue
                # The producer finished; drain the already-queued event or
                # done message without emitting a further heartbeat.
                try:
                    item = queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
            kind, payload_item = item
            if kind == "event":
                if isinstance(payload_item, EngineEvent):
                    event_name, event_data = _event_frame(payload_item)
                    yield _sse(event_name, event_data)
                continue
            if kind == "done":
                if isinstance(payload_item, _ProducerResult):
                    result = payload_item
                break

        if result is None:
            result = _ProducerResult(
                kind="internal",
                error_code=_INTERNAL_ERROR_CODE,
                message=_GENERIC_ERROR_MESSAGE,
            )

        if result.kind == "completed":
            finalized_turn = await run_in_threadpool(
                finalize,
                session,
                actor=actor,
                claim=claim_result,
                entries=collector.entries,
                outcome="completed",
                turn_outcome=result.outcome,
                error_code=None,
                model=capabilities.model,
                request_id=req_id,
                duration_ms=max(0, int((time.monotonic() - started_at) * 1000)),
            )
            finalized = True
            yield _sse(
                "message_complete",
                {
                    "message_id": (
                        str(finalized_turn.message_id)
                        if finalized_turn.message_id is not None
                        else None
                    ),
                    "stats": _completion_stats(finalized_turn.stats),
                },
            )
        elif result.kind == "cancelled":
            await _finalize_cancelled()
            yield _sse("cancelled", {})
        else:
            await _finalize_failed(result)
            code = result.error_code or _INTERNAL_ERROR_CODE
            message_text = result.message
            if message_text is None and result.outcome is not None:
                message_text = result.outcome.message
            yield _sse("error", _error_payload(code, message_text))
    finally:
        # A client disconnect cancels the streaming task inside Starlette's
        # cancel scope; shield the cleanup so the producer unwinds, the audit
        # row is written and the idempotency row completes as cancelled
        # instead of being cancelled again mid-write (ADR-0055 section 5).
        with anyio.CancelScope(shield=True):
            if producer is not None:
                registry.discard(claim_result.turn_id)
                if not producer.done():
                    producer.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await producer
            if not finalized and not claim_result.finalized:
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await _finalize_cancelled()
            finalized = True


def _app_error_code(exc: AppError) -> str:
    """Map an unexpected house application error to an SSE error code."""

    details = exc.details if isinstance(exc.details, Mapping) else {}
    value = details.get("error_code")
    if isinstance(value, str) and value:
        return value
    return _INTERNAL_ERROR_CODE


@router.post("/chat", summary="Send an assistant message (SSE)")
async def post_chat(
    request: Request,
    chat: ChatRequest,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(ASSISTANT_USE_PERMISSION))],
) -> Response:
    """Validate, claim and stream one assistant turn (AST-01, AST-12)."""

    settings = request.app.state.settings
    # (b) Disabled or invalid assistant answers NOT_CONFIGURED before any
    # idempotency row or provider work (AST-01).
    settings.assistant_config()
    # (c) The chat turn is an idempotent write; the key is mandatory.
    key = request.headers.get("Idempotency-Key")
    if key is None or not key.strip():
        raise UnprocessableError("The Idempotency-Key header is required for this write.")
    capabilities = _capabilities(request, session, actor)
    raw_body = await request.body()
    # (d) Reserve the key off-loop, fingerprinting the raw body bytes.
    try:
        idempotency = await run_in_threadpool(
            _reserve_chat_idempotency, request, session, actor.user_id, key, raw_body
        )
    except IdempotencyReplay as replay:
        stored_body: Mapping[str, Any] = replay.body if isinstance(replay.body, dict) else {}
        data = await run_in_threadpool(replay_data, session, actor=actor, stored_body=stored_body)
        return StreamingResponse(
            _replay_stream(data),
            media_type="text/event-stream",
            headers=_SSE_HEADERS,
        )
    except IdempotencyConflict as exc:
        raise ConflictError(str(exc)) from exc
    except IdempotencyInProgress as exc:
        turn_id = await run_in_threadpool(pending_turn_id, session, actor_id=actor.user_id, key=key)
        raise ConflictError(
            "This assistant turn is still running.",
            details={"error_code": "TURN_IN_PROGRESS", "turn_id": turn_id},
        ) from exc

    claim_result = await run_in_threadpool(
        claim,
        session,
        actor=actor,
        idempotency_service=idempotency.service,
        idempotency_record=idempotency.record,
        conversation_id=chat.conversation_id,
        message=chat.message,
        page=chat.page,
    )
    return StreamingResponse(
        _stream_turn(
            request=request,
            session=session,
            actor=actor,
            message=chat.message,
            claim_result=claim_result,
            capabilities=capabilities,
            req_id=request_id(request),
        ),
        media_type="text/event-stream",
        headers=_SSE_HEADERS,
    )


@router.post("/chat/{turn_id}/cancel", summary="Stop a running assistant turn")
async def cancel_turn(
    turn_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(ASSISTANT_USE_PERMISSION))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CancelTurnResponse:
    """Stop a running turn in this process, owner-scoped (AST-08, AST-10)."""

    owned = await run_in_threadpool(
        turn_belongs_to_actor, session, turn_id=turn_id, actor_id=actor.user_id
    )
    if not owned:
        raise NotFoundError("Turn not found.")
    registry: TurnRegistry = request.app.state.assistant_turn_registry
    if not registry.cancel(turn_id):
        raise NotFoundError("Turn not found.")

    def _complete() -> None:
        idempotency.complete(status_code=200, body={"cancelled": True})
        session.commit()

    await run_in_threadpool(_complete)
    return CancelTurnResponse(cancelled=True)
