"""Shared FastAPI dependencies: pagination, ETags, idempotency, permissions.

Authentication and permissions are implemented in the identity domain. This
module re-exports the seam used by every route so that existing imports keep
working and every endpoint still declares its scope.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated, Any

from fastapi import Depends, Query, Request
from pydantic import BaseModel, computed_field
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.errors import ConflictError, UnprocessableError
from app.domains.identity.context import ActorContext, PermissionScope
from app.domains.identity.dependencies import (
    current_actor,
    require_any_permission,
    require_authenticated,
    require_identity_administration,
    require_permission,
    require_reauthentication,
    require_role_administration,
)
from app.domains.platform.documents import ETagMismatchError, ensure_if_match
from app.domains.platform.idempotency import (
    IdempotencyConflict,
    IdempotencyInProgress,
    IdempotencyReplay,
    IdempotencyService,
)
from app.domains.platform.models import IdempotencyKey


class PaginationParams(BaseModel):
    """Common collection query parameters."""

    page: int
    page_size: int
    sort: str | None = None
    filter: str | None = None

    @property
    def offset(self) -> int:
        return (self.page - 1) * self.page_size

    @property
    def limit(self) -> int:
        return self.page_size


def pagination(
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 50,
    sort: Annotated[str | None, Query()] = None,
    filter: Annotated[str | None, Query(alias="filter")] = None,
) -> PaginationParams:
    """Parse collection paging, sort and filter query parameters."""

    return PaginationParams(page=page, page_size=page_size, sort=sort, filter=filter)


class PageMeta(BaseModel):
    """Pagination metadata returned with a collection."""

    page: int
    page_size: int
    total: int

    @computed_field  # type: ignore[prop-decorator]
    @property
    def pages(self) -> int:
        if self.page_size == 0:
            return 0
        return (self.total + self.page_size - 1) // self.page_size


class Page[T](BaseModel):
    """A paged collection response."""

    data: list[T]
    pagination: PageMeta


def request_id(request: Request) -> str | None:
    value = getattr(request.state, "request_id", None)
    return value if isinstance(value, str) else None


def require_if_match(request: Request, current_version: int) -> None:
    """Enforce ``If-Match`` against an editable aggregate version (X-11)."""

    try:
        ensure_if_match(request.headers.get("If-Match"), current_version)
    except ETagMismatchError as exc:
        raise ConflictError(str(exc)) from exc


def etag_headers(version: int) -> dict[str, str]:
    """Response headers carrying an aggregate's ETag."""

    return {"ETag": f'"{version}"'}


@dataclass
class IdempotencyContext:
    """A reserved idempotency key that the route must complete."""

    service: IdempotencyService
    record: IdempotencyKey

    def complete(
        self,
        *,
        status_code: int,
        body: dict[str, Any],
        headers: dict[str, str] | None = None,
    ) -> None:
        """Store the response and let the caller commit the transaction."""

        self.service.complete(
            self.record,
            status_code=status_code,
            body=body,
            headers=headers,
        )


async def require_idempotency(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
) -> IdempotencyContext:
    """Reserve the request's ``Idempotency-Key`` or replay the stored result.

    Authentication runs first and owns the key: an unauthenticated request is
    rejected before the lookup, and a key reserved by another actor conflicts.
    """

    key = request.headers.get("Idempotency-Key")
    if key is None or not key.strip():
        raise UnprocessableError("The Idempotency-Key header is required for this write.")

    body = await request.body()
    request.state.idempotency_body = body
    service = IdempotencyService(session)
    try:
        reservation = service.reserve(
            key=key,
            method=request.method,
            path=request.url.path,
            query=request.url.query,
            body=body,
            actor_id=actor.user_id,
        )
    except IdempotencyReplay:
        raise
    except IdempotencyConflict as exc:
        raise ConflictError(str(exc)) from exc
    except IdempotencyInProgress as exc:
        raise ConflictError(str(exc)) from exc
    return IdempotencyContext(service=service, record=reservation.record)


__all__ = [
    "ActorContext",
    "IdempotencyContext",
    "Page",
    "PageMeta",
    "PaginationParams",
    "PermissionScope",
    "current_actor",
    "etag_headers",
    "pagination",
    "request_id",
    "require_any_permission",
    "require_authenticated",
    "require_idempotency",
    "require_identity_administration",
    "require_if_match",
    "require_permission",
    "require_reauthentication",
    "require_role_administration",
]
