"""Transactional outbox write and dispatch (X-22).

Domain code writes an :class:`~app.domains.platform.models.OutboxMessage` in the
same transaction as the state change. A dispatcher claims pending rows, invokes
the integration and marks the row published. Delivery is at least once;
consumers are idempotent and can use ``deduplication_key``.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from app.domains.platform.audit import json_safe
from app.domains.platform.models import OutboxMessage

Publisher = Callable[[OutboxMessage], None]


class OutboxError(RuntimeError):
    """The outbox cannot accept a message."""


class OutboxService:
    """Write outbox messages inside the caller's transaction."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def add(
        self,
        *,
        event_type: str,
        aggregate_type: str,
        aggregate_id: str,
        payload: dict[str, Any] | None = None,
        deduplication_key: str | None = None,
        available_at: datetime | None = None,
    ) -> OutboxMessage:
        if not event_type.strip():
            raise OutboxError("event_type is required.")
        if not aggregate_type.strip() or not aggregate_id.strip():
            raise OutboxError("aggregate_type and aggregate_id are required.")
        message = OutboxMessage(
            event_type=event_type.strip(),
            aggregate_type=aggregate_type.strip(),
            aggregate_id=aggregate_id,
            payload=json_safe(payload or {}),
            status="PENDING",
            attempts=0,
            available_at=available_at or datetime.now(UTC),
            deduplication_key=deduplication_key,
        )
        self._session.add(message)
        self._session.flush()
        return message


class OutboxDispatcher:
    """Dispatch pending outbox rows with ``FOR UPDATE SKIP LOCKED``."""

    def __init__(
        self,
        session_factory: sessionmaker[Session],
        publish: Publisher,
        *,
        batch_size: int = 100,
        max_attempts: int = 5,
    ) -> None:
        if batch_size < 1:
            raise OutboxError("batch_size must be positive.")
        self._session_factory = session_factory
        self._publish = publish
        self._batch_size = batch_size
        self._max_attempts = max_attempts

    def dispatch_once(self) -> int:
        """Claim and publish one batch; return the number of rows claimed."""

        now = datetime.now(UTC)
        with self._session_factory() as session, session.begin():
            rows = (
                session.execute(
                    select(OutboxMessage)
                    .where(
                        OutboxMessage.status == "PENDING",
                        OutboxMessage.available_at <= now,
                    )
                    .order_by(OutboxMessage.available_at, OutboxMessage.created_at)
                    .limit(self._batch_size)
                    .with_for_update(skip_locked=True)
                )
                .scalars()
                .all()
            )
            for row in rows:
                try:
                    self._publish(row)
                except Exception as exc:  # pragma: no cover - caller integration failure
                    row.attempts += 1
                    row.last_error = str(exc)
                    row.available_at = now + timedelta(seconds=min(60, 2**row.attempts))
                    if row.attempts >= self._max_attempts:
                        row.status = "FAILED"
                else:
                    row.status = "PUBLISHED"
                    row.published_at = now
                    row.last_error = None
            session.flush()
            return len(rows)
