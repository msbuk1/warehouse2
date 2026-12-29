"""Assistant provider endpoints (feature 48, slice 1; AST-01, AST-02, X-10).

Exactly three routes: capabilities for any ``assistant:use`` holder, and the
provider view and Test connection for ``assistant:admin`` holders. The admin
scope is sensitive, so ``require_authenticated``'s MFA gate demands a verified
factor automatically (AST-01), and only administrators may hold the scope
(policy seed). Routes delegate to :mod:`app.domains.assistant.service` and
never touch tables directly; response models are the service's Pydantic models
so the OpenAPI schema is correct. Test connection is a state-changing write
under X-10: it requires an actor-scoped ``Idempotency-Key`` and replays the
recorded result without repeating provider work.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    PermissionScope,
    require_authenticated,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import ConflictError, UnprocessableError
from app.domains.assistant.service import (
    AssistantService,
    Capabilities,
    ProviderSettings,
    TestConnectionResult,
)
from app.domains.identity.policy import ASSISTANT_ADMIN_PERMISSION, ASSISTANT_USE_PERMISSION
from app.domains.platform.idempotency import (
    IdempotencyConflict,
    IdempotencyInProgress,
    IdempotencyReplay,
    IdempotencyService,
)

router = APIRouter(prefix="/assistant", tags=["assistant"])


def _service(request: Request, session: Session, actor: ActorContext) -> AssistantService:
    """Build the use cases from application state, the request session and actor."""

    state = request.app.state
    return AssistantService(
        settings=state.settings,
        http=state.assistant_http,
        gate=state.assistant_usage_gate,
        session=session,
        actor=actor,
        request_id=getattr(request.state, "request_id", None),
    )


def _reserve_idempotency(
    request: Request,
    session: Session,
    actor_id: uuid.UUID,
    body: bytes,
) -> IdempotencyContext:
    """Reserve the request's ``Idempotency-Key`` with the house X-10 mechanism.

    The same contract as :func:`app.api.deps.require_idempotency`, in the
    shape of ``documents/routes.py::_reserve_multipart_idempotency`` (the
    house pattern for adapting the mechanism to an endpoint's I/O): actor
    ownership, global key uniqueness and request fingerprinting from
    :class:`~app.domains.platform.idempotency.IdempotencyService`, with the
    house error mapping — a completed key re-raises ``IdempotencyReplay`` for
    the global handler, anything else becomes ``409 conflict``.
    """

    key = request.headers.get("Idempotency-Key")
    if key is None or not key.strip():
        raise UnprocessableError("The Idempotency-Key header is required for this write.")
    service = IdempotencyService(session)
    try:
        reservation = service.reserve(
            key=key,
            method=request.method,
            path=request.url.path,
            query=request.url.query,
            body=body,
            actor_id=actor_id,
        )
    except IdempotencyReplay:
        raise
    except IdempotencyConflict as exc:
        raise ConflictError(str(exc)) from exc
    except IdempotencyInProgress as exc:
        raise ConflictError(str(exc)) from exc
    return IdempotencyContext(service=service, record=reservation.record)


async def _require_idempotency(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
) -> IdempotencyContext:
    """``require_idempotency`` for this async route, with the reserve off-loop.

    Test connection streams from the provider on the event loop, so the
    blocking reserve runs in the threadpool like a sync house route's body:
    a duplicate key waiting on the unique index can then never park the loop
    while the original run is still streaming. The reservation shares the
    request transaction with the run's audit write and stored result (X-10).
    """

    body = await request.body()
    request.state.idempotency_body = body
    return await run_in_threadpool(_reserve_idempotency, request, session, actor.user_id, body)


@router.get("/capabilities", summary="Assistant capabilities")
def get_capabilities(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(ASSISTANT_USE_PERMISSION))],
) -> Capabilities:
    return _service(request, session, actor).capabilities()


@router.get("/admin/provider", summary="Active provider settings (masked key)")
def get_provider_settings(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission(ASSISTANT_ADMIN_PERMISSION))
    ],
) -> ProviderSettings:
    return _service(request, session, actor).provider_settings()


@router.post("/admin/test-connection", summary="Test the provider connection")
async def post_test_connection(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission(ASSISTANT_ADMIN_PERMISSION))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(_require_idempotency)],
) -> TestConnectionResult:
    result = await _service(request, session, actor).test_connection()
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result
