"""Append-only audit recording (X-19)."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from enum import Enum
from typing import Any

from sqlalchemy import event
from sqlalchemy.orm import Session

from app.domains.platform.models import AuditEvent


class AuditError(RuntimeError):
    """An audit record cannot be changed after it is written."""


def json_safe(value: Any) -> Any:
    """Convert domain values into JSONB-safe structures without losing money."""

    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, dict):
        return {str(key): json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [json_safe(item) for item in value]
    return value


class AuditService:
    """Write audit events in the caller's transaction."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def record(
        self,
        *,
        actor: str,
        action: str,
        entity_type: str,
        entity_id: str,
        before: Any | None = None,
        after: Any | None = None,
        source_document_type: str | None = None,
        source_document_id: str | None = None,
        reason: str | None = None,
        request_id: str | None = None,
        privileged: bool = False,
    ) -> AuditEvent:
        """Append one audit event.

        ``before`` and ``after`` cover non-financial fields. Privileged actions
        are recorded separately with ``privileged=True``.
        """

        if not actor.strip():
            raise AuditError("Every audit event requires an actor.")
        if not action.strip():
            raise AuditError("Every audit event requires an action.")
        event = AuditEvent(
            actor=actor.strip(),
            action=action.strip(),
            entity_type=entity_type,
            entity_id=entity_id,
            source_document_type=source_document_type,
            source_document_id=source_document_id,
            before_values=json_safe(before) if before is not None else None,
            after_values=json_safe(after) if after is not None else None,
            reason=reason,
            request_id=request_id,
            privileged=privileged,
        )
        self._session.add(event)
        self._session.flush()
        return event

    def record_state_change(
        self,
        *,
        actor: str,
        entity_type: str,
        entity_id: str,
        from_status: int | str,
        to_status: int | str,
        source_document_type: str | None = None,
        source_document_id: str | None = None,
        reason: str | None = None,
        request_id: str | None = None,
        action: str = "document.status_changed",
    ) -> AuditEvent:
        """Record a named state change with its before and after status."""

        return self.record(
            actor=actor,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            before={"status": from_status},
            after={"status": to_status},
            source_document_type=source_document_type,
            source_document_id=source_document_id,
            reason=reason,
            request_id=request_id,
        )


def _prevent_audit_update(mapper: Any, connection: Any, target: AuditEvent) -> None:
    raise AuditError("Audit events are append-only and cannot be updated.")


def _prevent_audit_delete(mapper: Any, connection: Any, target: AuditEvent) -> None:
    raise AuditError("Audit events are append-only and cannot be deleted.")


event.listen(AuditEvent, "before_update", _prevent_audit_update)
event.listen(AuditEvent, "before_delete", _prevent_audit_delete)
