"""Assistant conversations, messages and usage reservations (feature 48).

``assistant_conversation`` and ``assistant_message`` hold the owner-scoped
full transcripts required by AST-08; retention and owner deletion hard-delete
them while metadata-only audit records elsewhere survive. ``stats`` and
``assistant_usage_counter`` stay content-free (decision 15, AST-11): no
prompts, tool arguments or results, provider bodies, SQL or bound parameters
are stored outside the transcript columns.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin

MESSAGE_ROLES = ("user", "assistant", "tool")
_ROLE_SQL = ", ".join(f"'{value}'" for value in MESSAGE_ROLES)

# Scope and window keys for ``assistant_usage_counter`` rows (AST-11).
SCOPE_ACTOR = "actor"
SCOPE_COMPANY = "company"
WINDOW_MINUTE = "minute"
WINDOW_DAY = "day"


class AssistantConversation(Base, TimestampMixin):
    """One owner-scoped assistant conversation (AST-08).

    Deleting the conversation (owner deletion or a retention purge) cascades
    to its messages; deleting the owning user cascades to their conversations.
    """

    __tablename__ = "assistant_conversation"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    owner_user_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="CASCADE"),
        nullable=False,
    )
    title: Mapped[str | None] = mapped_column(String(200), nullable=True)

    messages: Mapped[list[AssistantMessage]] = relationship(
        back_populates="conversation", cascade="all, delete-orphan"
    )

    __table_args__ = (
        CheckConstraint("title IS NULL OR length(btrim(title)) > 0", name="title_present"),
        Index("ix_assistant_conversation_owner", "owner_user_id", "created_at"),
    )


class AssistantMessage(Base, TimestampMixin):
    """One stored transcript row (AST-08, AST-04).

    ``tool_calls`` keeps the full tool calls an assistant message issued and
    ``tool_call_id`` pairs each ``tool`` row with its original call, so every
    call/result pair stays intact. ``stats`` is the content-free per-turn
    stats snapshot (decision 15) and ``recovery`` holds the normalised
    recovery kind shown as a badge in the panel.
    """

    __tablename__ = "assistant_message"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    conversation_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("assistant_conversation.id", ondelete="CASCADE"),
        nullable=False,
    )
    turn_id: Mapped[uuid.UUID] = mapped_column(PgUUID(as_uuid=True), nullable=False)
    role: Mapped[str] = mapped_column(String(20), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    # Snapshot of the configured model that produced this row; null for user
    # messages and rows written without a provider call.
    model: Mapped[str | None] = mapped_column(String(200), nullable=True)
    tool_calls: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB, nullable=True)
    tool_call_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    stats: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    recovery: Mapped[str | None] = mapped_column(String(32), nullable=True)

    conversation: Mapped[AssistantConversation] = relationship(back_populates="messages")

    __table_args__ = (
        CheckConstraint(f"role IN ({_ROLE_SQL})", name="role_valid"),
        CheckConstraint("model IS NULL OR length(btrim(model)) > 0", name="model_present"),
        CheckConstraint("(role = 'tool') = (tool_call_id IS NOT NULL)", name="tool_call_id_paired"),
        CheckConstraint("role = 'assistant' OR tool_calls IS NULL", name="tool_calls_role"),
        CheckConstraint(
            "tool_calls IS NULL OR jsonb_typeof(tool_calls) = 'array'", name="tool_calls_array"
        ),
        CheckConstraint("stats IS NULL OR jsonb_typeof(stats) = 'object'", name="stats_object"),
        CheckConstraint("recovery IS NULL OR length(btrim(recovery)) > 0", name="recovery_present"),
        Index("ix_assistant_message_conversation", "conversation_id", "created_at"),
        Index("ix_assistant_message_turn_id", "turn_id"),
    )


class AssistantUsageCounter(Base, TimestampMixin):
    """One content-free provider-call reservation in a scope window (AST-11).

    Every reserved provider call writes one row per window it charges in one
    short transaction: the actor's minute window (one rate unit per attempt),
    the actor's day window and the company day window (estimated tokens).
    ``reserved_tokens`` holds the estimate; reconciliation replaces it with
    ``used_tokens`` exactly once and stamps ``reconciled_at``. Rows keep only
    scope/window keys, reservations, usage counters and timestamps — never
    prompts, tool arguments or results, or provider bodies.
    """

    __tablename__ = "assistant_usage_counter"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    scope: Mapped[str] = mapped_column(String(16), nullable=False)
    # The acting user for scope 'actor'; null for the company-wide scope.
    scope_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="CASCADE"),
        nullable=True,
    )
    window_kind: Mapped[str] = mapped_column(String(8), nullable=False)
    # UTC start of the minute or day window; restarts never reset a window.
    window_start: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    reserved_tokens: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default=text("0")
    )
    # Reconciled usage (input plus output); null while the reservation is
    # pending. The estimate counts until it is replaced exactly once.
    used_tokens: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    reconciled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        CheckConstraint(f"scope IN ('{SCOPE_ACTOR}', '{SCOPE_COMPANY}')", name="scope_valid"),
        CheckConstraint(
            f"window_kind IN ('{WINDOW_MINUTE}', '{WINDOW_DAY}')", name="window_kind_valid"
        ),
        CheckConstraint(
            f"(scope = '{SCOPE_ACTOR}') = (scope_id IS NOT NULL)", name="scope_id_paired"
        ),
        # The per-minute rate limit is per user; the company scope only has a
        # daily token window.
        CheckConstraint(
            f"NOT (scope = '{SCOPE_COMPANY}' AND window_kind = '{WINDOW_MINUTE}')",
            name="company_day_only",
        ),
        CheckConstraint("reserved_tokens >= 0", name="reserved_tokens_non_negative"),
        CheckConstraint("used_tokens >= 0", name="used_tokens_non_negative"),
        Index("ix_assistant_usage_counter_window", "scope_id", "window_kind", "window_start"),
        # Pending reservations for crash recovery: settle any row still
        # unreconciled after its call ended.
        Index(
            "ix_assistant_usage_counter_unreconciled",
            "created_at",
            postgresql_where=text("reconciled_at IS NULL"),
        ),
    )


__all__ = [
    "MESSAGE_ROLES",
    "SCOPE_ACTOR",
    "SCOPE_COMPANY",
    "WINDOW_DAY",
    "WINDOW_MINUTE",
    "AssistantConversation",
    "AssistantMessage",
    "AssistantUsageCounter",
]
