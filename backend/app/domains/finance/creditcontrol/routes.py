"""Credit-control routes (feature 25, chunk 1).

Only the statement preview lands in this chunk. Preview is a pure build,
not a run: it writes nothing and records NO audit row (financial statement
RUNS are audited at run level from chunk 2). Scope:
``sales:statements:view``.
"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import ActorContext, PermissionScope, require_authenticated, require_permission
from app.core.db import get_db
from app.domains.finance.creditcontrol.schemas import StatementPreviewOut
from app.domains.finance.creditcontrol.statements import build

router = APIRouter(prefix="/creditcontrol/statements", tags=["credit-control"])


@router.get("/preview", response_model=StatementPreviewOut, summary="Preview a customer statement")
def preview_statement(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:statements:view"))],
    customer_id: Annotated[uuid.UUID, Query()],
    from_date: Annotated[date, Query(alias="from")],
    to_date: Annotated[date, Query(alias="to")],
) -> StatementPreviewOut:
    """Build (but do not persist or audit) one customer's statement."""
    result = build(session, customer_id, from_date, to_date)
    return StatementPreviewOut.model_validate(result)
