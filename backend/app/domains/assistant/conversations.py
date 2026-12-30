"""Owner-scoped conversation persistence (feature 48 slice 2b3; AST-08, X-10).

The three slice-1 tables already hold the full transcripts AST-08 requires.
This module owns reading and deleting them: every query is scoped to the
acting user, so one actor can never see, page through or delete another
actor's conversation (a foreign conversation is ``404``, never ``403``, so
its existence is not leaked). Deletion hard-deletes the conversation and its
messages while the metadata-only audit row written here survives, which is
exactly the AST-08 split between transcript content and audit metadata.

Pagination is keyset ("cursor") because the spec fixes it: conversations are
20 per page and messages up to 50 per fetch, both latest first. The cursor is
an opaque urlsafe-base64 ``(created_at, id)`` pair; it is validated on the way
in and a malformed one is ``422``, never a crash or a full scan.

Nothing in this module writes prompt, answer or tool content to audit or to a
log: the only audit fields are the conversation id, the owner and a message
count.
"""

from __future__ import annotations

import base64
import uuid
from datetime import datetime, timedelta

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import NotFoundError, UnprocessableError
from app.domains.assistant.models import AssistantConversation, AssistantMessage
from app.domains.identity.context import ActorContext
from app.domains.platform.audit import AuditService

__all__ = [
    "CONVERSATION_PAGE_SIZE",
    "KEEP_CONVERSATIONS_PER_USER",
    "MESSAGE_PAGE_SIZE",
    "ConversationCursorPage",
    "ConversationService",
    "ConversationSummary",
    "MessageCursorPage",
    "StoredMessage",
    "decode_cursor",
    "encode_cursor",
    "purge_for_retention",
]

#: Fixed conversation page size (decision 14: cursor pages of 20).
CONVERSATION_PAGE_SIZE = 20
#: Maximum messages per fetch (decision 14: cursor fetches of up to 50).
MESSAGE_PAGE_SIZE = 50
#: Retention keeps the last 50 conversations per user (AST-08).
KEEP_CONVERSATIONS_PER_USER = 50
#: Conversations one retention pass may purge, so the sweep stays bounded.
RETENTION_BATCH_SIZE = 20


class ConversationSummary(BaseModel):
    """Conversation metadata for the panel list and detail views (AST-08)."""

    id: uuid.UUID
    title: str | None
    created_at: datetime
    updated_at: datetime


class ConversationCursorPage(BaseModel):
    """One page of conversations, latest first."""

    data: list[ConversationSummary]
    next_cursor: str | None


class StoredMessage(BaseModel):
    """One stored transcript row as the owner may read it back (AST-08).

    ``content`` is the owner's own transcript, which the panel is allowed to
    render; it never reaches audit or application logs. ``stats`` and
    ``recovery`` are the content-free per-turn fields (decision 15).
    """

    id: uuid.UUID
    conversation_id: uuid.UUID
    turn_id: uuid.UUID
    role: str
    content: str
    model: str | None
    stats: dict[str, object] | None
    recovery: str | None
    created_at: datetime


class MessageCursorPage(BaseModel):
    """One page of messages, latest first."""

    data: list[StoredMessage]
    next_cursor: str | None


def encode_cursor(created_at: datetime, row_id: uuid.UUID) -> str:
    """Encode one keyset position as an opaque cursor."""

    raw = f"{created_at.isoformat()}|{row_id}".encode()
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_cursor(value: str) -> tuple[datetime, uuid.UUID]:
    """Decode a cursor, rejecting anything that is not one of ours."""

    try:
        padded = value + "=" * (-len(value) % 4)
        text = base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
        stamp, separator, ident = text.partition("|")
        if not separator:
            raise ValueError("missing separator")
        return datetime.fromisoformat(stamp), uuid.UUID(ident)
    except (ValueError, UnicodeError) as exc:
        raise UnprocessableError("The cursor is not valid.") from exc


class ConversationService:
    """Read and delete use cases for one actor's conversations (AST-08).

    Built per request from the request session and the authenticated actor.
    Routes call these use cases and never touch tables directly; every method
    flushes its writes and lets the route commit, matching the house
    idempotency contract (X-10).
    """

    def __init__(self, *, session: Session, actor: ActorContext, request_id: str | None = None):
        self._session = session
        self._actor = actor
        self._request_id = request_id

    # ------------------------------------------------------------------
    # Reads
    # ------------------------------------------------------------------

    def list_conversations(self, *, cursor: str | None = None) -> ConversationCursorPage:
        """Return the actor's conversations, newest first, 20 per page."""

        stmt = (
            select(AssistantConversation)
            .where(AssistantConversation.owner_user_id == self._actor.user_id)
            .order_by(AssistantConversation.created_at.desc(), AssistantConversation.id.desc())
            .limit(CONVERSATION_PAGE_SIZE + 1)
        )
        if cursor:
            created_at, row_id = decode_cursor(cursor)
            stmt = stmt.where(
                (AssistantConversation.created_at < created_at)
                | (
                    (AssistantConversation.created_at == created_at)
                    & (AssistantConversation.id < row_id)
                )
            )
        rows = list(self._session.execute(stmt).scalars().all())
        has_more = len(rows) > CONVERSATION_PAGE_SIZE
        page = rows[:CONVERSATION_PAGE_SIZE]
        next_cursor = encode_cursor(page[-1].created_at, page[-1].id) if has_more and page else None
        return ConversationCursorPage(
            data=[self._summary(row) for row in page],
            next_cursor=next_cursor,
        )

    def get_conversation(self, conversation_id: uuid.UUID) -> ConversationSummary:
        """Return one owned conversation, or ``404`` when it is not the actor's."""

        return self._summary(self._owned(conversation_id))

    def list_messages(
        self,
        conversation_id: uuid.UUID,
        *,
        cursor: str | None = None,
        limit: int = MESSAGE_PAGE_SIZE,
    ) -> MessageCursorPage:
        """Return one page of an owned conversation's messages, latest first."""

        self._owned(conversation_id)
        stmt = (
            select(AssistantMessage)
            .where(AssistantMessage.conversation_id == conversation_id)
            .order_by(AssistantMessage.created_at.desc(), AssistantMessage.id.desc())
            .limit(limit + 1)
        )
        if cursor:
            created_at, row_id = decode_cursor(cursor)
            stmt = stmt.where(
                (AssistantMessage.created_at < created_at)
                | ((AssistantMessage.created_at == created_at) & (AssistantMessage.id < row_id))
            )
        rows = list(self._session.execute(stmt).scalars().all())
        has_more = len(rows) > limit
        page = rows[:limit]
        next_cursor = encode_cursor(page[-1].created_at, page[-1].id) if has_more and page else None
        return MessageCursorPage(
            data=[self._message(row) for row in page],
            next_cursor=next_cursor,
        )

    # ------------------------------------------------------------------
    # Writes
    # ------------------------------------------------------------------

    def delete_conversation(self, conversation_id: uuid.UUID) -> None:
        """Hard-delete one owned conversation and its messages (AST-08).

        The audit row written afterwards holds metadata only, so the
        transcript content is gone while the deletion itself stays auditable.
        The route commits the delete together with the stored X-10 result.
        """

        conversation = self._owned(conversation_id)
        message_count = self._session.execute(
            select(func.count())
            .select_from(AssistantMessage)
            .where(AssistantMessage.conversation_id == conversation_id)
        ).scalar_one()
        self._session.delete(conversation)
        AuditService(self._session).record(
            actor=self._actor.login,
            action="assistant.conversation_deleted",
            entity_type="assistant_conversation",
            entity_id=str(conversation_id),
            after={
                "owner_user_id": str(self._actor.user_id),
                "message_count": int(message_count),
            },
            request_id=self._request_id,
        )
        self._session.flush()

    # ------------------------------------------------------------------
    # Internals
    # ------------------------------------------------------------------

    def _owned(self, conversation_id: uuid.UUID) -> AssistantConversation:
        """Fetch one conversation owned by the actor, else ``404``."""

        conversation = self._session.get(AssistantConversation, conversation_id)
        if conversation is None or conversation.owner_user_id != self._actor.user_id:
            raise NotFoundError("Conversation not found.")
        return conversation

    @staticmethod
    def _summary(conversation: AssistantConversation) -> ConversationSummary:
        return ConversationSummary(
            id=conversation.id,
            title=conversation.title,
            created_at=conversation.created_at,
            updated_at=conversation.updated_at,
        )

    @staticmethod
    def _message(message: AssistantMessage) -> StoredMessage:
        return StoredMessage(
            id=message.id,
            conversation_id=message.conversation_id,
            turn_id=message.turn_id,
            role=message.role,
            content=message.content,
            model=message.model,
            stats=message.stats,
            recovery=message.recovery,
            created_at=message.created_at,
        )


def _purge(session: Session, conversation: AssistantConversation, *, reason: str) -> None:
    """Hard-delete one conversation and leave its metadata-only audit row."""

    message_count = session.execute(
        select(func.count())
        .select_from(AssistantMessage)
        .where(AssistantMessage.conversation_id == conversation.id)
    ).scalar_one()
    AuditService(session).record(
        actor="system",
        action="assistant.conversation_purged",
        entity_type="assistant_conversation",
        entity_id=str(conversation.id),
        after={
            "owner_user_id": str(conversation.owner_user_id),
            "message_count": int(message_count),
            "reason": reason,
        },
    )
    session.delete(conversation)


def purge_for_retention(
    session: Session,
    *,
    retention_days: int,
    now: datetime,
    batch: int = RETENTION_BATCH_SIZE,
) -> int:
    """Purge conversations past the age limit and each user's oldest surplus.

    Both AST-08 limits apply together: a conversation is purged when it is
    older than ``retention_days`` (``0`` disables the age limit) *or* when its
    owner already has a newer ``KEEP_CONVERSATIONS_PER_USER`` conversations.
    Age is measured from ``created_at``. The pass is bounded to ``batch``
    conversations so the worker sweep stays short, and every purge writes a
    metadata-only ``assistant.conversation_purged`` audit row while the
    transcript rows are hard-deleted. The caller commits.
    """

    candidates: list[tuple[AssistantConversation, str]] = []
    seen: set[uuid.UUID] = set()

    if retention_days > 0:
        cutoff = now - timedelta(days=retention_days)
        expired = list(
            session.execute(
                select(AssistantConversation)
                .where(AssistantConversation.created_at <= cutoff)
                .order_by(AssistantConversation.created_at.asc(), AssistantConversation.id.asc())
                .limit(batch)
            )
            .scalars()
            .all()
        )
        for conversation in expired:
            candidates.append((conversation, "retention_age"))
            seen.add(conversation.id)

    if len(candidates) < batch:
        rank = (
            func.row_number()
            .over(
                partition_by=AssistantConversation.owner_user_id,
                order_by=(
                    AssistantConversation.created_at.desc(),
                    AssistantConversation.id.desc(),
                ),
            )
            .label("conversation_rank")
        )
        ranked = select(AssistantConversation.id, rank).subquery()
        surplus_ids = list(
            session.execute(
                select(ranked.c.id)
                .where(ranked.c.conversation_rank > KEEP_CONVERSATIONS_PER_USER)
                .order_by(ranked.c.conversation_rank.desc())
                .limit(batch)
            )
            .scalars()
            .all()
        )
        wanted = [row_id for row_id in surplus_ids if row_id not in seen][: batch - len(candidates)]
        if wanted:
            surplus = list(
                session.execute(
                    select(AssistantConversation).where(AssistantConversation.id.in_(wanted))
                )
                .scalars()
                .all()
            )
            candidates.extend((conversation, "retention_limit") for conversation in surplus)

    for conversation, reason in candidates:
        _purge(session, conversation, reason=reason)
    session.flush()
    return len(candidates)
