"""Shared FastAPI dependencies: pagination, ETags, idempotency, permissions.

Authentication is not part of this slice. ``require_permission`` records the
scope each endpoint declares (deny-by-default in feature 03) and
``current_actor`` is a temporary stand-in for the authenticated principal.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Any

from fastapi import Depends, Query, Request
from pydantic import BaseModel, computed_field
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.errors import ConflictError, UnprocessableError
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


@dataclass(frozen=True)
class PermissionScope:
    """The permission scope an endpoint declares."""

    scope: str


def require_permission(scope: str) -> Callable[[Request], PermissionScope]:
    """Return a dependency that records the endpoint's permission scope.

    Feature 03 replaces the body with the real RBAC check. Keeping the scope on
    every endpoint now means the generated client and review see the contract.
    """

    def dependency(request: Request) -> PermissionScope:
        request.state.required_permission = scope
        return PermissionScope(scope=scope)

    return dependency


def current_actor(request: Request) -> str:
    """Return the acting principal.

    Until feature 03 provides authentication, the API accepts an ``X-Actor``
    header and falls back to ``api``. The value is always audited.
    """

    return request.headers.get("X-Actor", "api")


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

    def complete(self, *, status_code: int, body: dict[str, Any]) -> None:
        """Store the response and let the caller commit the transaction."""

        self.service.complete(self.record, status_code=status_code, body=body)


async def require_idempotency(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
) -> IdempotencyContext:
    """Reserve the request's ``Idempotency-Key`` or replay the stored result."""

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
            body=body,
        )
    except IdempotencyReplay:
        raise
    except IdempotencyConflict as exc:
        raise ConflictError(str(exc)) from exc
    except IdempotencyInProgress as exc:
        raise ConflictError(str(exc)) from exc
    return IdempotencyContext(service=service, record=reservation.record)
