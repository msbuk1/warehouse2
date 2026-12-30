"""Validated server-derived page context for the assistant chat (slice 2c; AST-09).

The client sends an optional ``page`` reference with each chat message. The
final wire shape is ``{"entity_type": "<record type>", "entity_id": "<uuid>"}``;
no other keys are accepted (the request model forbids extras, so a
client-supplied ``name`` or ``status`` is rejected rather than trusted).

Validation is entirely server-side and reuses the existing assistant seams:

* :func:`~app.domains.assistant.registry.require_record_type` maps the entity
  type to the six assistant record types (``customer``, ``supplier``,
  ``product``, ``sales_order``, ``purchase_order``, ``sales_invoice``) and
  enforces each record type's own ``view_permission``;
* :class:`~app.domains.reporting.inspector.InspectorService` loads the record
  with INS-05 field visibility, and
  :func:`~app.domains.assistant.registry.visible_record_fields` applies the
  assistant's finance-field filter;
* :func:`~app.domains.assistant.registry.record_in_location_scope` checks the
  actor's location scope against any location column the record type declares
  (none does today — feature 40's open question 2 — so the check is a no-op
  until one does).

Every detail that reaches the prompt (entity kind, code, name, status) is
derived here from the loaded record, never from request text. An unsupported
entity type, a malformed or unknown id, a missing record or a record outside
the actor's permissions or location scope is omitted silently: the resolver
returns ``None`` and the turn proceeds normally without a page-context block.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy.orm import Session

from app.core.errors import NotFoundError, PermissionDeniedError
from app.domains.assistant.registry import (
    ASSISTANT_RECORDS,
    AssistantQueryRefused,
    record_in_location_scope,
    require_record_type,
    visible_record_fields,
)
from app.domains.identity.context import ActorContext
from app.domains.reporting.inspector import FieldValue, InspectorService
from app.domains.reporting.record_types import RECORD_TYPES

__all__ = [
    "PAGE_CONTEXT_SUPPORTED_ENTITY_TYPES",
    "PageContext",
    "ResolvedPageContext",
    "resolve_page_context",
]

#: Entity types page context may reference: the assistant record types, each
#: with its own existing view permission (see the module docstring). Every
#: other entity type is omitted silently.
PAGE_CONTEXT_SUPPORTED_ENTITY_TYPES: tuple[str, ...] = tuple(ASSISTANT_RECORDS)


class PageContext(BaseModel):
    """Page reference sent with a chat message (feature 48 slice 2c).

    Final wire shape: ``{"entity_type": "<type>", "entity_id": "<uuid>"}``.
    Supported ``entity_type`` values are the assistant record types:
    ``customer``, ``supplier``, ``product``, ``sales_order``,
    ``purchase_order`` and ``sales_invoice``. Any other type, an unknown or
    malformed id, a missing record or a record outside the actor's
    permissions or location scope is omitted silently by the server: the turn
    still runs, without a page-context block.

    The client supplies only the type and id. Name, code and status in the
    model prompt are derived from the loaded record; unknown keys (including
    a client-supplied ``name`` or ``status``) are rejected.
    """

    model_config = ConfigDict(extra="forbid")

    entity_type: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=64),
        Field(
            description=(
                "Record type: customer, supplier, product, sales_order, "
                "purchase_order or sales_invoice."
            )
        ),
    ]
    entity_id: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=64),
        Field(description="UUID of the record on the current page."),
    ]


@dataclass(frozen=True)
class ResolvedPageContext:
    """Server-derived page context after permission and location checks (AST-09).

    Only :func:`resolve_page_context` constructs this from a loaded record;
    ``entity_label``/``entity_type``/``entity_id`` are catalogue/uuid values
    and ``code``/``name``/``status`` are the visible field values of the
    record the actor is allowed to see.
    """

    entity_type: str
    entity_label: str
    entity_id: str
    code: str | None = None
    name: str | None = None
    status: str | None = None


def resolve_page_context(
    session: Session,
    *,
    actor: ActorContext,
    page: PageContext | None,
) -> ResolvedPageContext | None:
    """Load and authorise the page entity, or return ``None`` to omit it.

    Unsupported entity types, malformed ids, missing records and records the
    actor may not see or that fall outside the actor's location scope all
    return ``None``; nothing is raised and nothing is audited here (the turn's
    own metadata-only audit row is unchanged).
    """

    if page is None:
        return None
    try:
        record = require_record_type(actor, page.entity_type)
    except AssistantQueryRefused:
        return None
    try:
        record_id = uuid.UUID(page.entity_id)
    except ValueError:
        return None
    spec = RECORD_TYPES.get(record.key)
    if spec is None:  # pragma: no cover - every registry entry is a record type
        return None
    inspector = InspectorService(session, actor)
    try:
        values = inspector.values(spec, record_id)
    except (NotFoundError, PermissionDeniedError):
        return None
    if record.location_column is not None:
        location_entry = values.get(record.location_column)
        location_value = None if location_entry is None else location_entry.value
        if not record_in_location_scope(actor, record, location_value):
            return None
    visible_keys = {field.key for field in visible_record_fields(actor, record, list(spec.fields))}
    return ResolvedPageContext(
        entity_type=record.key,
        entity_label=record.label,
        entity_id=str(record_id),
        code=_derived_text(values, record.code_field, visible_keys),
        name=_derived_text(values, record.name_field, visible_keys),
        status=_derived_text(values, "status", visible_keys),
    )


def _derived_text(
    values: Mapping[str, FieldValue],
    key: str,
    visible_keys: set[str],
) -> str | None:
    """One visible field value as text, or ``None`` when absent or hidden."""

    if key not in visible_keys:
        return None
    entry = values.get(key)
    if entry is None or entry.value is None:
        return None
    return str(entry.value)
