"""Idempotency-key handling (X-10).

A write reserves a key before doing work, stores the request fingerprint, the
response status and the response body in the same transaction as the domain
change, and returns the stored result on replay. The fingerprint covers the
method, path, canonical query string and raw body, so a dry run cannot replay
as a real import and a different definition cannot reuse the same key. A
different payload for the same key is a conflict. Every key is owned by the
authenticated actor that reserved it: a different actor presenting the same key
is a conflict, and the lookup is scoped to the actor.
"""

from __future__ import annotations

import hashlib
import uuid
from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qsl, urlencode

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.domains.platform.models import IdempotencyKey


class IdempotencyError(RuntimeError):
    """Base class for idempotency contract failures."""


class IdempotencyConflict(IdempotencyError):
    """The same key was used for a different request."""


class IdempotencyInProgress(IdempotencyError):
    """The same key is already being processed."""


class IdempotencyReplay(IdempotencyError):
    """Raised to return the stored response for a completed key."""

    def __init__(
        self,
        status_code: int,
        body: Any,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__("Idempotent replay.")
        self.status_code = status_code
        self.body = body
        self.headers = headers


def canonical_query_string(query: str) -> str:
    """Return the query string sorted by parameter name only.

    Sorting by name makes ``a=1&b=2`` and ``b=2&a=1`` the same request. The
    stable sort preserves the original order of repeated names, so
    ``x=1&x=2`` and ``x=2&x=1`` stay distinct: FastAPI resolves a scalar query
    parameter to the last value, so their meaning differs.
    """

    pairs = parse_qsl(query, keep_blank_values=True)
    return urlencode(sorted(pairs, key=lambda pair: pair[0]), doseq=True)


def fingerprint_request(method: str, path: str, body: bytes, query: str = "") -> str:
    """Return a stable SHA-256 fingerprint of method, path, query and body."""

    digest = hashlib.sha256()
    digest.update(method.upper().encode("utf-8"))
    digest.update(b"\x00")
    digest.update(path.encode("utf-8"))
    digest.update(b"\x00")
    digest.update(canonical_query_string(query).encode("utf-8"))
    digest.update(b"\x00")
    digest.update(body)
    return digest.hexdigest()


@dataclass
class IdempotencyReservation:
    """A newly reserved key that the caller must complete and commit."""

    record: IdempotencyKey


class IdempotencyService:
    """Reserve, complete and replay idempotency keys."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def _find(
        self,
        key: str,
        actor_id: uuid.UUID | None = None,
    ) -> IdempotencyKey | None:
        query = select(IdempotencyKey).where(IdempotencyKey.key == key)
        if actor_id is not None:
            query = query.where(IdempotencyKey.actor_id == actor_id)
        return self._session.execute(query).scalar_one_or_none()

    def _check_existing(
        self,
        existing: IdempotencyKey,
        *,
        fingerprint: str,
        actor_id: uuid.UUID,
    ) -> IdempotencyReservation:
        if existing.actor_id != actor_id:
            raise IdempotencyConflict("This Idempotency-Key was already used by a different actor.")
        if existing.request_fingerprint != fingerprint:
            raise IdempotencyConflict(
                "This Idempotency-Key was already used with a different payload."
            )
        if existing.status_code is None:
            raise IdempotencyInProgress("This Idempotency-Key is still being processed.")
        raise IdempotencyReplay(
            existing.status_code,
            existing.response_body,
            existing.response_headers,
        )

    def reserve(
        self,
        *,
        key: str,
        method: str,
        path: str,
        body: bytes,
        query: str = "",
        actor_id: uuid.UUID,
    ) -> IdempotencyReservation:
        """Reserve a key owned by ``actor_id`` or raise a replay/conflict.

        The inserted row is flushed but not committed; it shares the caller's
        transaction with the domain change. The key is globally unique, so a
        second actor presenting it conflicts even though the lookup is scoped
        to the actor.
        """

        key = key.strip()
        if not key:
            raise IdempotencyConflict("Idempotency-Key must not be blank.")
        fingerprint = fingerprint_request(method, path, body, query)

        existing = self._find(key, actor_id)
        if existing is not None:
            return self._check_existing(existing, fingerprint=fingerprint, actor_id=actor_id)

        record = IdempotencyKey(
            key=key,
            actor_id=actor_id,
            request_fingerprint=fingerprint,
            method=method.upper(),
            path=path,
            status_code=None,
            response_body=None,
        )
        try:
            with self._session.begin_nested():
                self._session.add(record)
                self._session.flush()
        except IntegrityError:
            existing = self._find(key)
            if existing is None:
                raise
            return self._check_existing(existing, fingerprint=fingerprint, actor_id=actor_id)
        return IdempotencyReservation(record=record)

    def complete(
        self,
        record: IdempotencyKey,
        *,
        status_code: int,
        body: Any,
        headers: dict[str, str] | None = None,
    ) -> None:
        """Store the response for a reserved key; caller commits the transaction."""

        record.status_code = status_code
        record.response_body = body
        record.response_headers = dict(headers) if headers else None
        self._session.flush()
