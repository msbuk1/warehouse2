"""Shared parsing for collection ``sort`` and ``filter`` query parameters.

Every list endpoint accepts the same conventions: ``sort`` is a comma-separated
list of allowlisted field names (a leading ``-`` means descending) and ``filter``
is a comma-separated list of ``field:value`` equality terms. Unknown fields are
rejected so a caller cannot probe arbitrary columns or trigger a database error.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from typing import Any

from app.core.errors import UnprocessableError


def parse_sort(
    value: str | None,
    columns: Mapping[str, Any],
    *,
    default: Sequence[Any] = (),
) -> list[Any]:
    """Turn an allowlisted ``sort`` value into ``ORDER BY`` expressions."""

    if value is None or not value.strip():
        return list(default)
    ordering: list[Any] = []
    for raw in value.split(","):
        token = raw.strip()
        if not token:
            raise UnprocessableError("sort contains an empty field.")
        descending = token.startswith("-")
        name = token[1:] if descending else token
        column = columns.get(name)
        if column is None:
            allowed = ", ".join(sorted(columns))
            raise UnprocessableError(f"sort must use one of: {allowed}.")
        ordering.append(column.desc() if descending else column.asc())
    return ordering


def parse_filter_terms(value: str | None, allowed: frozenset[str]) -> list[tuple[str, str]]:
    """Parse ``field:value`` pairs from the allowlisted ``filter`` parameter."""

    if value is None or not value.strip():
        return []
    terms: list[tuple[str, str]] = []
    for raw in value.split(","):
        token = raw.strip()
        if not token:
            raise UnprocessableError("filter contains an empty term.")
        separator = ":" if ":" in token else "="
        if separator not in token:
            raise UnprocessableError("filter terms must use field:value.")
        field, raw_value = (part.strip() for part in token.split(separator, 1))
        if field not in allowed:
            allowed_fields = ", ".join(sorted(allowed))
            raise UnprocessableError(f"filter must use one of: {allowed_fields}.")
        terms.append((field, raw_value))
    return terms


def parse_bool(value: str, *, field: str) -> bool:
    """Parse a filter boolean value."""

    normalised = value.strip().lower()
    if normalised in {"true", "1", "yes"}:
        return True
    if normalised in {"false", "0", "no"}:
        return False
    raise UnprocessableError(f"{field} must be true or false.")


def parse_uuid(value: str, *, field: str) -> uuid.UUID:
    """Parse a filter UUID value."""

    try:
        return uuid.UUID(value)
    except ValueError as exc:
        raise UnprocessableError(f"{field} must be a UUID.") from exc
