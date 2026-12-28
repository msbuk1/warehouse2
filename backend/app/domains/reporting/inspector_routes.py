"""Record inspector routes (feature 40; INS-01, INS-03 to INS-05).

Both are read-only. Each needs ``reports:query:view``, which only the Reporting
role holds, and the service then asks for the record's own view permission.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    Page,
    PageMeta,
    PermissionScope,
    require_authenticated,
    require_permission,
)
from app.core.db import get_db
from app.domains.identity.policy import INSPECTOR_PERMISSION
from app.domains.reporting.field_catalogue import FieldKind, FieldSpec
from app.domains.reporting.inspector import FieldAccess, FieldValue, InspectorService, field_access

router = APIRouter(prefix="/inspector", tags=["inspector"])


class LinkedRecordOut(BaseModel):
    """The record an ID points to; ``can_open`` says whether the user may view it."""

    model_config = ConfigDict(from_attributes=True)

    table: str
    code: str | None
    name: str | None
    can_open: bool


class InspectorValueOut(BaseModel):
    """One value. Money and quantities are strings, so no digits are lost."""

    model_config = ConfigDict(from_attributes=True)

    value: bool | int | str | None
    link: LinkedRecordOut | None


class InspectorColumnOut(BaseModel):
    key: str
    label: str
    kind: FieldKind


class InspectorFieldOut(InspectorColumnOut):
    """One field. ``content`` is null when ``access`` is not ``visible``."""

    access: FieldAccess
    content: InspectorValueOut | None


class RelatedCountOut(BaseModel):
    key: str
    label: str
    count: int


class InspectorRecordOut(BaseModel):
    record_type: str
    label: str
    id: uuid.UUID
    fields: list[InspectorFieldOut]
    related: list[RelatedCountOut]


class RelatedRowOut(BaseModel):
    id: uuid.UUID
    values: dict[str, InspectorValueOut]


class RelatedPageOut(Page[RelatedRowOut]):
    """One page of related records; ``table`` says what the row IDs identify."""

    key: str
    label: str
    table: str
    columns: list[InspectorColumnOut]


def _service(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(INSPECTOR_PERMISSION))],
) -> InspectorService:
    return InspectorService(session, actor)


InspectorDep = Annotated[InspectorService, Depends(_service)]


def _column(spec: FieldSpec) -> InspectorColumnOut:
    return InspectorColumnOut(key=spec.key, label=spec.label, kind=spec.kind)


def _value(value: FieldValue) -> InspectorValueOut:
    return InspectorValueOut.model_validate(value)


@router.get("/{record_type}/{record_id}", summary="Show every field of one record")
def inspect_record(
    record_type: str,
    record_id: uuid.UUID,
    inspector: InspectorDep,
    actor: Annotated[ActorContext, Depends(require_authenticated)],
) -> InspectorRecordOut:
    """Return each declared field in order, and the count of each related type."""

    record = inspector.record_type(record_type)
    values = inspector.values(record, record_id)
    return InspectorRecordOut(
        record_type=record.key,
        label=record.label,
        id=record_id,
        fields=[
            InspectorFieldOut(
                **_column(spec).model_dump(),
                access=field_access(actor, spec),
                content=_value(values[spec.key]) if spec.key in values else None,
            )
            for spec in record.fields
        ],
        related=[
            RelatedCountOut(key=relation.key, label=relation.label, count=count)
            for relation, count in inspector.counts(record, record_id)
        ],
    )


@router.get(
    "/{record_type}/{record_id}/related/{relation}", summary="List one kind of related record"
)
def list_related_records(
    record_type: str,
    record_id: uuid.UUID,
    relation: str,
    inspector: InspectorDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 50,
) -> RelatedPageOut:
    """Return one page of a record's related records: lines in order, others newest first."""

    found = inspector.related(
        inspector.record_type(record_type), record_id, relation, page=page, page_size=page_size
    )
    return RelatedPageOut(
        key=found.relation.key,
        label=found.relation.label,
        table=found.relation.table,
        columns=[_column(spec) for spec in found.relation.fields],
        data=[
            RelatedRowOut(id=row_id, values={key: _value(value) for key, value in values.items()})
            for row_id, values in found.rows
        ],
        pagination=PageMeta(page=page, page_size=page_size, total=found.total),
    )
