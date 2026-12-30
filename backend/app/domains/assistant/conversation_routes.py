"""Assistant conversation endpoints (feature 48 slice 2b3; AST-08, X-10).

Conversation list, detail, message page and owner deletion, all behind
``assistant:use`` and all scoped to the acting user: a conversation owned by
somebody else answers ``404`` rather than ``403`` (AST-08 isolation). Reads
are cursor-paginated exactly as the feature spec fixes them — 20 conversations
per page, up to 50 messages per fetch, both latest first — and no endpoint
returns a whole history.

Deletion is a state-changing write, so it carries the house X-10
``Idempotency-Key``: the key is reserved before the delete and the stored
``204`` replays without touching the tables again. Routes delegate to
:mod:`app.domains.assistant.conversations` and never touch tables directly.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.orm import Session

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
from app.domains.assistant.conversations import (
    MESSAGE_PAGE_SIZE,
    ConversationCursorPage,
    ConversationService,
    ConversationSummary,
    MessageCursorPage,
)
from app.domains.identity.policy import ASSISTANT_USE_PERMISSION

router = APIRouter(prefix="/assistant", tags=["assistant"])


def _service(request: Request, session: Session, actor: ActorContext) -> ConversationService:
    """Build the use cases from the request session and the acting user."""

    return ConversationService(session=session, actor=actor, request_id=request_id(request))


@router.get("/conversations", summary="List my conversations")
def list_conversations(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(ASSISTANT_USE_PERMISSION))],
    cursor: Annotated[str | None, Query()] = None,
) -> ConversationCursorPage:
    return _service(request, session, actor).list_conversations(cursor=cursor)


@router.get("/conversations/{conversation_id}", summary="Conversation metadata")
def get_conversation(
    conversation_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(ASSISTANT_USE_PERMISSION))],
) -> ConversationSummary:
    return _service(request, session, actor).get_conversation(conversation_id)


@router.get("/conversations/{conversation_id}/messages", summary="One page of messages")
def list_messages(
    conversation_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(ASSISTANT_USE_PERMISSION))],
    cursor: Annotated[str | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=MESSAGE_PAGE_SIZE)] = MESSAGE_PAGE_SIZE,
) -> MessageCursorPage:
    return _service(request, session, actor).list_messages(
        conversation_id, cursor=cursor, limit=limit
    )


@router.delete(
    "/conversations/{conversation_id}",
    status_code=204,
    summary="Delete my conversation",
    responses={404: {"description": "Conversation not found."}},
)
def delete_conversation(
    conversation_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(ASSISTANT_USE_PERMISSION))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    _service(request, session, actor).delete_conversation(conversation_id)
    idempotency.complete(status_code=204, body={})
    session.commit()
    return Response(status_code=204)
