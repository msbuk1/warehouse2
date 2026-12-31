"""Accounting dimension registry tables and the document-line mixin (DIM-01..08, ADR-0019).

A ``Dimension`` (department, cost centre, project, ...) is configuration,
not code: it carries a unique uppercase code, a ``required_for`` declaration
(``NONE``/``PL_ONLY``/``ALL``) and an optional dimension-level default value.
``DimensionValue`` rows are the flat code list owned by one dimension;
codes are unique per dimension and a used value is deactivated, never
deleted (DIM-01, DIM-08). ``JournalLineDimension`` snapshots one posted
journal line's value per dimension together with the resolution source
(DIM-02, DIM-05); rows are immutable once written — corrections reverse.

Master defaults live in the ``dimension_default`` join table keyed by
``(owner_type, owner_id)`` with no FK to the owner tables (DIM-05): the
dimension set is data-driven, so a join table avoids a column per dimension
on customer/supplier/product/warehouse and their product-category /
customer-group parents; the registry service validates owner existence per
type instead. ``DimensionedLineMixin`` is not a table:
future document-line tables (09/10/11/15/16/17/20) inherit its typed JSONB
``dimensions`` map and the read/validate/copy helpers, mirroring
``DocumentChargeMixin`` (feature 06C).
"""

from __future__ import annotations

import copy
import uuid
from collections.abc import Iterable, Mapping
from typing import TYPE_CHECKING, Any

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, MasterDataMixin, TimestampMixin, master_data_table_args

if TYPE_CHECKING:
    from app.domains.finance.dimensions.services import DimensionValidationService
    from app.domains.finance.ledger.models import JournalLine

DIMENSION_REQUIRED_FOR = ("NONE", "PL_ONLY", "ALL")
_REQUIRED_FOR_SQL = ", ".join(f"'{value}'" for value in DIMENSION_REQUIRED_FOR)
# Resolution sources recorded on posted rows (DIM-05). ``NONE`` is only a
# resolution-preview outcome (06D frontend union) and is never stored.
DIMENSION_SOURCES = ("LINE", "SOURCE_LINE", "SOURCE_HEADER", "MASTER", "DEFAULT")
_SOURCE_SQL = ", ".join(f"'{value}'" for value in DIMENSION_SOURCES)
# Master-record owners that may carry dimension defaults (DIM-05, DIM-04
# inheritance): product categories and customer groups act as parent owners
# whose defaults a product/customer inherits when it has none of its own.
DIMENSION_OWNER_TYPES = (
    "customer",
    "supplier",
    "product",
    "warehouse",
    "product_category",
    "customer_group",
)
_OWNER_SQL = ", ".join(f"'{value}'" for value in DIMENSION_OWNER_TYPES)
# Account types a PL_ONLY dimension is required on (DIM-03).
PL_ACCOUNT_TYPES = ("REVENUE", "EXPENSE")

DIMENSION_CODE_MAX_LENGTH = 30
DIMENSION_NAME_MAX_LENGTH = 100


class Dimension(Base, MasterDataMixin):
    """One analysis dimension in the registry (DIM-01, DIM-03)."""

    __tablename__ = "dimension"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(DIMENSION_CODE_MAX_LENGTH), nullable=False)
    name: Mapped[str] = mapped_column(String(DIMENSION_NAME_MAX_LENGTH), nullable=False)
    required_for: Mapped[str] = mapped_column(
        String(10), nullable=False, default="NONE", server_default=text("'NONE'")
    )
    default_value_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "dimension_value.id",
            ondelete="RESTRICT",
            name="fk_dimension_default_value_id_dimension_value",
        ),
        nullable=True,
    )

    default_value: Mapped[DimensionValue | None] = relationship(
        foreign_keys=[default_value_id], lazy="joined"
    )
    values: Mapped[list[DimensionValue]] = relationship(
        back_populates="dimension",
        cascade="all, delete-orphan",
        order_by="DimensionValue.code",
        foreign_keys="DimensionValue.dimension_id",
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_dimension_code"),
        CheckConstraint(
            f"length(btrim(code)) BETWEEN 1 AND {DIMENSION_CODE_MAX_LENGTH}", name="code_present"
        ),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint(
            f"length(btrim(name)) BETWEEN 1 AND {DIMENSION_NAME_MAX_LENGTH}", name="name_present"
        ),
        CheckConstraint(f"required_for IN ({_REQUIRED_FOR_SQL})", name="required_for_allowed"),
        Index("ix_dimension_default_value_id", "default_value_id"),
        Index("ix_dimension_is_active", "is_active"),
        Index("ix_dimension_required_for", "required_for"),
    )


class DimensionValue(Base, MasterDataMixin):
    """One flat value owned by a dimension; code unique per dimension (DIM-01)."""

    __tablename__ = "dimension_value"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    dimension_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "dimension.id",
            ondelete="RESTRICT",
            name="fk_dimension_value_dimension_id_dimension",
        ),
        nullable=False,
    )
    code: Mapped[str] = mapped_column(String(DIMENSION_CODE_MAX_LENGTH), nullable=False)
    name: Mapped[str] = mapped_column(String(DIMENSION_NAME_MAX_LENGTH), nullable=False)

    dimension: Mapped[Dimension] = relationship(
        back_populates="values", foreign_keys=[dimension_id]
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("dimension_id", "code", name="uq_dimension_value_dimension_code"),
        CheckConstraint(
            f"length(btrim(code)) BETWEEN 1 AND {DIMENSION_CODE_MAX_LENGTH}", name="code_present"
        ),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint(
            f"length(btrim(name)) BETWEEN 1 AND {DIMENSION_NAME_MAX_LENGTH}", name="name_present"
        ),
        Index("ix_dimension_value_dimension_id", "dimension_id"),
        Index("ix_dimension_value_is_active", "is_active"),
    )


class JournalLineDimension(Base, TimestampMixin):
    """The immutable snapshot of one dimension on one posted journal line (DIM-02, DIM-05).

    Codes are copied at posting time so later registry edits (renames,
    deactivation, a new dimension default) never rewrite posted history;
    corrections post a linked reversal instead.
    """

    __tablename__ = "journal_line_dimension"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    journal_line_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "journal_line.id",
            ondelete="CASCADE",
            name="fk_journal_line_dimension_journal_line_id_journal_line",
        ),
        nullable=False,
    )
    dimension_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "dimension.id",
            ondelete="RESTRICT",
            name="fk_journal_line_dimension_dimension_id_dimension",
        ),
        nullable=False,
    )
    value_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "dimension_value.id",
            ondelete="RESTRICT",
            name="fk_journal_line_dimension_value_id_dimension_value",
        ),
        nullable=False,
    )
    dimension_code: Mapped[str] = mapped_column(String(DIMENSION_CODE_MAX_LENGTH), nullable=False)
    value_code: Mapped[str] = mapped_column(String(DIMENSION_CODE_MAX_LENGTH), nullable=False)
    source: Mapped[str] = mapped_column(String(20), nullable=False)

    journal_line: Mapped[JournalLine] = relationship(back_populates="dimensions")
    dimension: Mapped[Dimension] = relationship(lazy="joined")
    value: Mapped[DimensionValue] = relationship(lazy="joined")

    __table_args__ = (
        UniqueConstraint(
            "journal_line_id", "dimension_id", name="uq_journal_line_dimension_line_dimension"
        ),
        CheckConstraint(f"source IN ({_SOURCE_SQL})", name="source_allowed"),
        CheckConstraint(
            f"length(btrim(dimension_code)) BETWEEN 1 AND {DIMENSION_CODE_MAX_LENGTH}",
            name="dimension_code_present",
        ),
        CheckConstraint(
            f"length(btrim(value_code)) BETWEEN 1 AND {DIMENSION_CODE_MAX_LENGTH}",
            name="value_code_present",
        ),
        Index("ix_journal_line_dimension_journal_line_id", "journal_line_id"),
        Index("ix_journal_line_dimension_dimension_id", "dimension_id"),
        Index("ix_journal_line_dimension_value_id", "value_id"),
        Index("ix_journal_line_dimension_dimension_value", "dimension_id", "value_id"),
    )


class DimensionDefault(Base, TimestampMixin):
    """One master-record default value for one dimension (DIM-05).

    ``owner_type``/``owner_id`` are polymorphic by design: the dimension set
    is data-driven, so there is deliberately no FK to the customer, supplier,
    product, warehouse, product-category or customer-group tables —
    ``DimensionRegistry`` validates that the owner exists for the declared
    type before writing. ``owner_id`` is text for every owner type
    (ADR-0056): a product-category owner stores the category code, every
    other owner type stores its UUID identifier as text.
    """

    __tablename__ = "dimension_default"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    owner_type: Mapped[str] = mapped_column(String(20), nullable=False)
    owner_id: Mapped[str] = mapped_column(Text, nullable=False)
    dimension_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "dimension.id",
            ondelete="RESTRICT",
            name="fk_dimension_default_dimension_id_dimension",
        ),
        nullable=False,
    )
    value_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "dimension_value.id",
            ondelete="RESTRICT",
            name="fk_dimension_default_value_id_dimension_value",
        ),
        nullable=False,
    )

    dimension: Mapped[Dimension] = relationship(lazy="joined")
    value: Mapped[DimensionValue] = relationship(lazy="joined")

    __table_args__ = (
        UniqueConstraint(
            "owner_type", "owner_id", "dimension_id", name="uq_dimension_default_owner_dimension"
        ),
        CheckConstraint(f"owner_type IN ({_OWNER_SQL})", name="owner_type_allowed"),
        Index("ix_dimension_default_owner", "owner_type", "owner_id"),
        Index("ix_dimension_default_dimension_id", "dimension_id"),
        Index("ix_dimension_default_row_value_id", "value_id"),
    )


def read_dimension_map(line: Any) -> dict[str, str]:
    """Read a line's dimension map as ``{dimension_id: value_id}`` (string ids).

    Accepts the canonical list form (``[{dimension_id, value_id}, ...]``)
    and the mapping form (``{dimension_id: value_id}``); anything else —
    including an unset column on a not-yet-mapped instance — reads as empty.
    Duplicate dimensions in a list collapse to the last entry here; the
    validation service is the authority that rejects duplicates (DIM-02).
    """

    raw = getattr(line, "dimensions", None)
    result: dict[str, str] = {}
    if isinstance(raw, Mapping):
        for key, value in raw.items():
            if key is not None and value is not None:
                result[str(key)] = str(value)
        return result
    if isinstance(raw, (list, tuple)):
        for entry in raw:
            if isinstance(entry, Mapping):
                dimension_id = entry.get("dimension_id")
                value_id = entry.get("value_id")
            else:
                dimension_id = getattr(entry, "dimension_id", None)
                value_id = getattr(entry, "value_id", None)
            if dimension_id is not None and value_id is not None:
                result[str(dimension_id)] = str(value_id)
    return result


def dimension_map_key(mapping: Mapping[Any, Any] | None) -> tuple[tuple[str, str], ...]:
    """Hashable canonical key for one ``{dimension_id: value_id}`` map.

    Subledger journal builders group lines by (accounts, map): two source
    lines merge into one journal line only when their maps are identical,
    so a required dimension captured on the source line is never averaged
    away across lines carrying different values (DIM-05).
    """

    if not mapping:
        return ()
    return tuple(
        sorted(
            (str(dimension_id), str(value_id))
            for dimension_id, value_id in mapping.items()
            if dimension_id is not None and value_id is not None
        )
    )


def common_dimension_map(
    maps: Iterable[Mapping[Any, Any] | None],
) -> dict[str, str]:
    """The one map shared by every source line, or ``{}`` when they disagree.

    Header-level amounts with no source line of their own (document
    charges) may only borrow a dimension map when every document line
    carries the same one; otherwise they rely on the dimension-default
    fill at posting (a still-missing applicable dimension is not captured).
    """

    distinct: dict[tuple[tuple[str, str], ...], dict[str, str]] = {}
    for mapping in maps:
        key = dimension_map_key(mapping)
        if key not in distinct:
            distinct[key] = {dimension_id: value_id for dimension_id, value_id in key}
        if len(distinct) > 1:
            return {}
    if not distinct:
        return {}
    return dict(next(iter(distinct.values())))


def write_dimension_map(line: Any, mapping: Mapping[Any, Any]) -> None:
    """Store ``mapping`` on ``line`` in the canonical list form (sorted by dimension)."""

    entries = [
        {"dimension_id": str(dimension_id), "value_id": str(value_id)}
        for dimension_id, value_id in sorted(mapping.items(), key=lambda item: str(item[0]))
        if dimension_id is not None and value_id is not None
    ]
    line.dimensions = entries


def copy_dimension_map(source: Any, target: Any) -> None:
    """Copy ``source``'s dimension map onto ``target`` as an independent snapshot (DIM-05)."""

    raw = getattr(source, "dimensions", None)
    target_map = read_dimension_map(source)
    if isinstance(raw, Mapping) and not isinstance(raw, dict):
        raw = dict(raw)
    if target_map:
        write_dimension_map(target, target_map)
    else:
        target.dimensions = copy.deepcopy(raw) if isinstance(raw, (list, tuple)) else None


class DimensionedLineMixin:
    """Shared dimension-map column for typed document lines (DIM-05, ADR-0019).

    Not a mapped table: each owning document feature (09/10/11/15/16/17/20)
    declares its concrete line table inheriting this mixin. The map is a
    validated JSONB snapshot in canonical list form; posted journals copy
    it into the relational ``journal_line_dimension`` table. Mirrors the
    ``DocumentChargeMixin`` precedent (feature 06C): concrete tables that
    declare their own ``__table_args__`` lose nothing, as the mixin carries
    no constraints of its own.
    """

    dimensions: Mapped[dict[str, object] | list[object] | None] = mapped_column(
        JSONB, nullable=True
    )

    def dimension_map(self) -> dict[str, str]:
        """This line's map as ``{dimension_id: value_id}`` (string ids)."""
        return read_dimension_map(self)

    def validate_dimension_map(
        self, service: DimensionValidationService, *, line_label: str
    ) -> dict[str, str]:
        """Validate this line's map against the active registry (DIM-05)."""
        pairs = service.validate_map(self.dimensions, line_label=line_label)
        return {str(dimension.id): str(value.id) for dimension, value in pairs}

    def copy_map_to(self, target: Any) -> None:
        """Snapshot this line's map onto a downstream line (DIM-05)."""
        copy_dimension_map(self, target)

    def copy_map_from(self, source: Any) -> None:
        """Take an independent copy of ``source``'s map onto this line (DIM-05)."""
        copy_dimension_map(source, self)


__all__ = [
    "DIMENSION_CODE_MAX_LENGTH",
    "DIMENSION_NAME_MAX_LENGTH",
    "DIMENSION_OWNER_TYPES",
    "DIMENSION_REQUIRED_FOR",
    "DIMENSION_SOURCES",
    "PL_ACCOUNT_TYPES",
    "Dimension",
    "DimensionDefault",
    "DimensionValue",
    "DimensionedLineMixin",
    "JournalLineDimension",
    "common_dimension_map",
    "copy_dimension_map",
    "dimension_map_key",
    "read_dimension_map",
    "write_dimension_map",
]
