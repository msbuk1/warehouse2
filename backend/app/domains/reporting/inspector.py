"""Read one record's fields and its related records for the inspector (INS-03 to INS-05).

Everything here is driven by the field catalogue. A field the user may not see
is left out of the SQL altogether, so its value never leaves the database.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from sqlalchemy import ColumnElement, FromClause, RowMapping, Select, Table, func, select
from sqlalchemy.orm import Session

from app.core.errors import NotFoundError, PermissionDeniedError
from app.domains.identity.context import ActorContext
from app.domains.platform.audit import json_safe
from app.domains.reporting.field_catalogue import (
    FieldSpec,
    RecordTypeSpec,
    RelationSpec,
    Sensitivity,
)
from app.domains.reporting.record_types import RECORD_TYPES
from app.models.base import Base


class FieldAccess(StrEnum):
    """Whether the inspector returns a field's value to this user."""

    VISIBLE = "visible"
    HIDDEN = "hidden"
    NO_PERMISSION = "no_permission"


@dataclass(frozen=True)
class LinkedRecord:
    """The readable name of the record an ID points to."""

    table: str
    code: str | None
    name: str | None
    can_open: bool


@dataclass(frozen=True)
class FieldValue:
    """One value, with the linked record when the value is a link."""

    value: Any = None
    link: LinkedRecord | None = None


@dataclass(frozen=True)
class RelatedPage:
    """One page of related records and how many there are in all."""

    relation: RelationSpec
    rows: list[tuple[uuid.UUID, dict[str, FieldValue]]]
    total: int


def field_access(actor: ActorContext, spec: FieldSpec) -> FieldAccess:
    """Return whether ``actor`` may see the value of one field (INS-05)."""

    if spec.sensitivity is Sensitivity.HIDDEN:
        return FieldAccess.HIDDEN
    if spec.permission is not None and not actor.has_permission(spec.permission):
        return FieldAccess.NO_PERMISSION
    return FieldAccess.VISIBLE


class InspectorService:
    """Read-only access to declared records, for one user."""

    def __init__(self, session: Session, actor: ActorContext) -> None:
        self._session = session
        self._actor = actor

    def record_type(self, key: str) -> RecordTypeSpec:
        """Return a record type whose own page the user may open (INS-03)."""

        record = RECORD_TYPES.get(key)
        if record is None:
            raise NotFoundError(f"Unknown record type '{key}'.")
        if not self._actor.has_permission(record.view_permission):
            raise PermissionDeniedError(details={"scope": record.view_permission})
        return record

    def values(self, record: RecordTypeSpec, record_id: uuid.UUID) -> dict[str, FieldValue]:
        """Return the values the user may see, keyed by field."""

        visible = [
            spec for spec in record.fields if field_access(self._actor, spec) is FieldAccess.VISIBLE
        ]
        table = Base.metadata.tables[record.model.__tablename__]
        row = self._session.execute(_select(table, visible).where(table.c.id == record_id))
        found = row.mappings().one_or_none()
        if found is None:
            raise NotFoundError(f"{record.label} not found.")
        return self._read(visible, found)

    def counts(
        self, record: RecordTypeSpec, record_id: uuid.UUID
    ) -> list[tuple[RelationSpec, int]]:
        """Count each kind of related record, leaving out those the user may not view."""

        relations = [
            relation
            for relation in record.relations
            if self._actor.has_permission(relation.view_permission)
        ]
        if not relations:
            return []
        totals = self._session.execute(
            select(*(_count(relation, record_id).scalar_subquery() for relation in relations))
        ).one()
        return list(zip(relations, totals, strict=True))

    def related(
        self, record: RecordTypeSpec, record_id: uuid.UUID, key: str, *, page: int, page_size: int
    ) -> RelatedPage:
        """Return one page of related records, in the relation's order."""

        relation = next((item for item in record.relations if item.key == key), None)
        if relation is None:
            raise NotFoundError(f"{record.label} has no related records called '{key}'.")
        if not self._actor.has_permission(relation.view_permission):
            raise PermissionDeniedError(details={"scope": relation.view_permission})
        parent = Base.metadata.tables[record.model.__tablename__]
        if self._session.scalar(select(parent.c.id).where(parent.c.id == record_id)) is None:
            raise NotFoundError(f"{record.label} not found.")
        table = Base.metadata.tables[relation.table]
        rows = self._session.execute(
            _select(table, relation.fields)
            .add_columns(table.c.id.label("_row_id"))
            .where(*_belongs_to(relation, record_id))
            .order_by(
                table.c[relation.order_by] if relation.order_by else table.c.created_at.desc(),
                table.c.id,
            )
            .limit(page_size)
            .offset((page - 1) * page_size)
        ).mappings()
        return RelatedPage(
            relation,
            [(row["_row_id"], self._read(relation.fields, row)) for row in rows],
            self._session.scalar(_count(relation, record_id)) or 0,
        )

    def _read(self, specs: Sequence[FieldSpec], row: RowMapping) -> dict[str, FieldValue]:
        """Turn one row into values that can be sent as JSON."""

        values: dict[str, FieldValue] = {}
        for spec in specs:
            value = json_safe(row[spec.key])
            link = None
            if spec.link and value is not None:
                link = LinkedRecord(
                    spec.link.table,
                    row[f"{spec.key}__code"] if spec.link.code_column else None,
                    row[f"{spec.key}__name"],
                    spec.link.view_permission is not None
                    and self._actor.has_permission(spec.link.view_permission),
                )
            values[spec.key] = FieldValue(value, link)
        return values


def _belongs_to(relation: RelationSpec, record_id: uuid.UUID) -> list[ColumnElement[bool]]:
    """Return the conditions that pick one record's related rows."""

    table = Base.metadata.tables[relation.table]
    conditions = [table.c[relation.parent_column] == record_id]
    if relation.only:
        column, value = relation.only
        conditions.append(table.c[column] == value)
    return conditions


def _count(relation: RelationSpec, record_id: uuid.UUID) -> Select[tuple[int]]:
    """Return the query that counts one record's related rows."""

    table = Base.metadata.tables[relation.table]
    return select(func.count()).select_from(table).where(*_belongs_to(relation, record_id))


def _select(table: Table, specs: Sequence[FieldSpec]) -> Select[Any]:
    """Select the given fields, with the code and name of each linked record."""

    columns: list[ColumnElement[Any]] = []
    source: FromClause = table
    for spec in specs:
        columns.append(table.c[spec.key].label(spec.key))
        if spec.link is None:
            continue
        linked = Base.metadata.tables[spec.link.table].alias(f"{spec.link.prefix}_ref")
        # The linked table is joined on the column the field holds: the
        # surrogate ``id``, or the code itself where the code is the primary
        # key (ADR-0056).
        source = source.outerjoin(linked, linked.c[spec.link.join_column] == table.c[spec.key])
        columns.append(linked.c[spec.link.name_column].label(f"{spec.key}__name"))
        if spec.link.code_column:
            columns.append(linked.c[spec.link.code_column].label(f"{spec.key}__code"))
    return select(*columns).select_from(source)
