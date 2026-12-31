"""Shared helpers for the feature 23 master-data import definitions.

Handlers call only the owning service create/update commands; these helpers
only resolve natural-key references (code -> id) for reading, pick the
values a row handler must apply (subset updates, reversal), and convert
owning-service errors to ``ImportCommandError`` row failures.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Mapping
from datetime import date
from decimal import Decimal
from typing import Any, Protocol

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, PermissionDeniedError, UnprocessableError
from app.domains.catalog.models import Product
from app.domains.platform.imports.definition import (
    ImportContext,
    ImportMode,
    ImportRow,
    command_error,
)


class _CodedModel(Protocol):
    """A master-data modelClass carrying ``code`` and ``id`` attributes."""

    code: Any
    id: Any


class _CodeKeyedModel(Protocol):
    """A master-data model carrying a natural ``code`` key (ADR 0056).

    The category and type tables key on ``code`` directly and have no ``id``
    column to lock or resolve through.
    """

    code: Any


_SERVICE_ERRORS = (ConflictError, NotFoundError, PermissionDeniedError, UnprocessableError)


def parse_bool(value: str) -> bool:
    """Parse a CSV boolean cell (true/false/1/0/yes/no, case-insensitive)."""

    cleaned = value.strip().lower()
    if cleaned in {"true", "1", "yes", "y"}:
        return True
    if cleaned in {"false", "0", "no", "n"}:
        return False
    raise ValueError("must be true or false")


def parse_int(value: str) -> int:
    """Parse a plain integer cell."""

    cleaned = value.strip()
    try:
        return int(cleaned)
    except ValueError as exc:
        raise ValueError("must be a whole number") from exc


def parse_code(value: str) -> str:
    """Normalise an immutable code cell the way the owning services do."""

    return value.strip().upper()


def coerce_date(value: Any) -> date | None:
    """Accept a date, an ISO date string (plan/reversal JSON), or blank."""

    if value is None or value == "":
        return None
    if isinstance(value, date):
        return value
    return date.fromisoformat(str(value))


def coerce_decimal(value: Any) -> Decimal:
    """Accept a Decimal/int/str quantity from parsed rows or plan JSON."""

    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def values_to_apply(row: ImportRow, context: ImportContext) -> dict[str, Any]:
    """Return the field values this handler invocation must write.

    Reversal (``apply_values``) wins verbatim. Effective updates apply only
    ``present_fields`` (omitted columns stay unchanged even though the
    session engine merges before-values into ``row.parsed``). Creates and
    legacy whole-file imports apply every parsed column.
    """

    if context.apply_values is not None:
        return dict(context.apply_values)
    if context.mode is ImportMode.UPDATE and context.present_fields is not None:
        return {name: row.parsed[name] for name in context.present_fields if name in row.parsed}
    return dict(row.parsed)


def run_command[T](column: str, fn: Callable[[], T]) -> T:
    """Run one owning-service command, converting its errors to row errors."""

    try:
        return fn()
    except (ConflictError, NotFoundError, PermissionDeniedError, UnprocessableError) as exc:
        field = column
        details = getattr(exc, "details", None)
        if isinstance(details, Mapping):
            detail_field = details.get("field")
            if isinstance(detail_field, str) and detail_field:
                field = detail_field
        raise command_error(str(exc), column=field) from exc


def permission_allowed(context: ImportContext, scope: str) -> bool:
    """Real permission result for the actor, fail-closed when unavailable."""

    if context.permission_checker is None:
        return False
    return bool(context.permission_checker(scope))


def lock_by_code[T: _CodeKeyedModel](session: Session, model: type[T], code: Any) -> T | None:
    """Select one master-data row by its upper-cased code, locked for update.

    The lock is taken on the id alone first: several master models eager-load
    ``joined`` relationships, and locking the joined query would try to lock
    the nullable side of an outer join, which PostgreSQL rejects. A row keyed
    by its code (ADR 0056) has no id, so its code carries the lock.
    """

    if code is None or (isinstance(code, str) and not code.strip()):
        return None
    column = model.code
    upper = str(code).strip().upper()
    id_column = getattr(model, "id", None)
    if id_column is None:
        row_code = session.execute(
            select(model.code).where(column == upper).with_for_update(of=model)
        ).scalar_one_or_none()
        if row_code is None:
            return None
        return session.get(model, row_code)
    row_id = session.execute(
        select(id_column).where(column == upper).with_for_update(of=model)
    ).scalar_one_or_none()
    if row_id is None:
        return None
    return session.get(model, row_id)


def lock_by_sku(session: Session, sku: Any) -> Product | None:
    """Select one product by SKU, locked for update (id lock, see above)."""

    if sku is None or (isinstance(sku, str) and not sku.strip()):
        return None
    row_id = session.execute(
        select(Product.id)
        .where(Product.sku == str(sku).strip().upper())
        .with_for_update(of=Product)
    ).scalar_one_or_none()
    if row_id is None:
        return None
    return session.get(Product, row_id)


def resolve_code_id[T: _CodedModel](
    session: Session,
    model: type[T],
    code: Any,
    *,
    column: str,
    label: str,
) -> uuid.UUID | None:
    """Resolve a reference code to its row id, or ``None`` for a blank code."""

    if code is None or (isinstance(code, str) and not code.strip()):
        return None
    row_column = model.code
    row = session.execute(
        select(model).where(row_column == str(code).strip().upper())
    ).scalar_one_or_none()
    if row is None:
        raise command_error(f"Unknown {label} code {str(code).strip().upper()!r}.", column=column)
    row_id = row.id
    return uuid.UUID(str(row_id)) if not isinstance(row_id, uuid.UUID) else row_id


def resolve_product_id(
    session: Session, sku: Any, *, column: str = "product_sku"
) -> uuid.UUID | None:
    """Resolve a product SKU to its id, or ``None`` for a blank SKU."""

    if sku is None or (isinstance(sku, str) and not sku.strip()):
        return None
    product = session.execute(
        select(Product).where(Product.sku == str(sku).strip().upper())
    ).scalar_one_or_none()
    if product is None:
        raise command_error(f"Unknown product SKU {str(sku).strip().upper()!r}.", column=column)
    return product.id


def code_for_id[T: _CodedModel](session: Session, model: type[T], row_id: Any) -> str | None:
    """Return the code for a referenced row id (find_existing diff values)."""

    if row_id is None:
        return None
    code_column = model.code
    code = session.execute(select(code_column).where(model.id == row_id)).scalar_one_or_none()
    return str(code) if code is not None else None


def sku_for_id(session: Session, product_id: Any) -> str | None:
    """Return the SKU for a referenced product id."""

    if product_id is None:
        return None
    sku = session.execute(select(Product.sku).where(Product.id == product_id)).scalar_one_or_none()
    return str(sku) if sku is not None else None


def clear_text(value: Any) -> str:
    """Blank-clear value for services that treat ``""`` as clear (not None)."""

    return "" if value is None else str(value)


def require_create_value(values: Mapping[str, Any], column: str) -> Any:
    """Return a required create value or fail the row as a command error."""

    value = values.get(column)
    if value is None or (isinstance(value, str) and not value.strip()):
        raise command_error(f"Column {column!r} is required to create this record.", column=column)
    return value


def decide_operation(
    context: ImportContext,
    *,
    exists: bool,
) -> str:
    """Return ``"create"`` or ``"update"`` for one handler invocation.

    The session engine already decided per-row operations; the legacy batch
    service passes the file mode, so UPSERT is decided here from the
    current row (via the definition's ``find_existing`` result).
    """

    if context.apply_values is not None:
        return "update"
    if context.mode is ImportMode.CREATE:
        return "create"
    if context.mode is ImportMode.UPDATE:
        return "update"
    return "update" if exists else "create"
