"""Read-only audit trail endpoint (X-19)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.api.deps import (
    Page,
    PageMeta,
    PaginationParams,
    PermissionScope,
    pagination,
    require_permission,
)
from app.core.db import get_db
from app.domains.identity.schemas import AuditEventOut
from app.domains.platform.models import AuditEvent

router = APIRouter(tags=["audit"])


@router.get(
    "/audit",
    response_model=Page[AuditEventOut],
    summary="List audit events",
)
def list_audit_events(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("audit:view"))],
    actor: Annotated[str | None, Query(max_length=100)] = None,
    action: Annotated[str | None, Query(max_length=100)] = None,
    entity_type: Annotated[str | None, Query(max_length=100)] = None,
    privileged: Annotated[bool | None, Query()] = None,
    occurred_after: Annotated[datetime | None, Query()] = None,
    occurred_before: Annotated[datetime | None, Query()] = None,
) -> Page[AuditEventOut]:
    """Return audit events newest first with pagination metadata."""

    filters: list[ColumnElement[bool]] = []
    if actor:
        filters.append(AuditEvent.actor.ilike(f"%{actor.strip()}%"))
    if action:
        filters.append(AuditEvent.action.ilike(f"%{action.strip()}%"))
    if entity_type:
        filters.append(AuditEvent.entity_type == entity_type)
    if privileged is not None:
        filters.append(AuditEvent.privileged.is_(privileged))
    if occurred_after is not None:
        filters.append(AuditEvent.occurred_at >= occurred_after)
    if occurred_before is not None:
        filters.append(AuditEvent.occurred_at <= occurred_before)

    total = session.execute(
        select(func.count()).select_from(AuditEvent).where(*filters)
    ).scalar_one()
    events = (
        session.execute(
            select(AuditEvent)
            .where(*filters)
            .order_by(AuditEvent.occurred_at.desc(), AuditEvent.id.desc())
            .offset(paging.offset)
            .limit(paging.limit)
        )
        .scalars()
        .all()
    )
    return Page[AuditEventOut](
        data=[AuditEventOut.model_validate(event) for event in events],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )
