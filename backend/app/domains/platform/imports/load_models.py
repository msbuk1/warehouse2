"""Data-load session tables for the shared import engine (feature 23, DL-01).

A ``LoadSession`` is the owner-scoped parent of one or more
``LoadSessionFile`` rows; a single-file load and a migration set share the
model. ``ImportMappingProfile`` and ``ImportCodeAlias`` hold the shared
company-wide cleansing configuration, and ``ImportBatchChange`` is the
per-field committed evidence behind a batch diff/reversal. Temporary raw
uploads live on the session file and clear on commit or discard; the
committed evidence lives permanently on ``ImportBatch``.

Stage 2 (DL-07) adds the persisted transactional results:
``ImportDocumentResult`` (one row per document group in a batch) and
``ImportRowResult`` (one row per source row) are the retry-safety and
reversal evidence for sales orders, purchase orders and stock adjustments,
and ``ImportOrderSource`` records each imported order's normalised source
reference so a different file cannot reuse it.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class LoadSession(Base):
    """Owner-scoped parent of one or more session files (DL-01)."""

    __tablename__ = "load_session"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    owner: Mapped[str] = mapped_column(String(100), nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="DRAFT", server_default="DRAFT"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        CheckConstraint(
            "status IN ('DRAFT', 'COMMITTED', 'PARTIAL', 'DISCARDED', 'EXPIRED')",
            name="status_allowed",
        ),
        Index("ix_load_session_owner", "owner"),
    )


class LoadSessionFile(Base):
    """One upload inside a load session, with its pinned load spec (DL-01)."""

    __tablename__ = "load_session_file"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    session_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("load_session.id", ondelete="CASCADE"),
        nullable=False,
    )
    definition_key: Mapped[str] = mapped_column(String(100), nullable=False)
    mode: Mapped[str] = mapped_column(String(10), nullable=False)
    position: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    raw_content: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    source_checksum: Mapped[str] = mapped_column(String(64), nullable=False)
    load_spec_checksum: Mapped[str] = mapped_column(
        String(64), nullable=False, default="", server_default=text("''")
    )
    load_spec: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    mapping_profile_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("import_mapping_profile.id"),
        nullable=True,
    )
    mapping: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True, default=dict, server_default=text("'{}'::jsonb")
    )
    recipes: Mapped[list[Any] | None] = mapped_column(
        JSONB, nullable=True, default=list, server_default=text("'[]'::jsonb")
    )
    resolved_aliases: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True, default=dict, server_default=text("'{}'::jsonb")
    )
    column_profile: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    cleanliness: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    issues: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    execution_plan: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    plan_checksum: Mapped[str | None] = mapped_column(String(64), nullable=True)
    revision: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="UPLOADED", server_default="UPLOADED"
    )
    import_batch_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("import_batch.id"),
        nullable=True,
    )
    job_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("job.id"),
        nullable=True,
    )
    valid_row_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    error_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    warning_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    skip_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    last_touched_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        CheckConstraint("mode IN ('CREATE', 'UPDATE', 'UPSERT')", name="mode_allowed"),
        CheckConstraint(
            "status IN ('UPLOADED', 'PROFILED', 'VALIDATING', 'VALIDATED', "
            "'FAILED', 'COMMITTED', 'SKIPPED', 'DISCARDED')",
            name="status_allowed",
        ),
        CheckConstraint("source_checksum ~ '^[0-9a-f]{64}$'", name="source_checksum_sha256"),
        CheckConstraint("position >= 0", name="position_non_negative"),
        CheckConstraint("revision >= 1", name="revision_positive"),
        CheckConstraint("valid_row_count >= 0", name="valid_row_count_non_negative"),
        CheckConstraint("error_count >= 0", name="error_count_non_negative"),
        CheckConstraint("warning_count >= 0", name="warning_count_non_negative"),
        CheckConstraint("skip_count >= 0", name="skip_count_non_negative"),
        Index("ix_load_session_file_session_id", "session_id"),
        Index("ix_load_session_file_mapping_profile_id", "mapping_profile_id"),
        # import_batch_id is a plain FK, not unique: a replaying session file
        # legitimately points at the same ImportBatch as the original file.
        Index("ix_load_session_file_import_batch_id", "import_batch_id"),
        Index("ix_load_session_file_job_id", "job_id"),
    )


class ImportMappingProfile(Base):
    """Shared company-wide column mapping and recipes for one entity (DL-03)."""

    __tablename__ = "import_mapping_profile"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    definition_key: Mapped[str] = mapped_column(String(100), nullable=False)
    source_system: Mapped[str] = mapped_column(String(100), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    mapping: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    recipes: Mapped[list[Any]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        UniqueConstraint(
            "definition_key",
            "source_system",
            "name",
            name="uq_import_mapping_profile_definition_key_source_system_name",
        ),
        Index("ix_import_mapping_profile_definition_key", "definition_key"),
    )


class ImportCodeAlias(Base):
    """One spelling-to-canonical code alias for a domain, or ``global`` (DL-03)."""

    __tablename__ = "import_code_alias"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    domain: Mapped[str] = mapped_column(String(100), nullable=False)
    alias: Mapped[str] = mapped_column(String(200), nullable=False)
    canonical: Mapped[str] = mapped_column(String(200), nullable=False)
    created_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        UniqueConstraint("domain", "alias", name="uq_import_code_alias_domain_alias"),
    )


class ImportBatchChange(Base):
    """One field-level before/after change committed by a batch (DL-06)."""

    __tablename__ = "import_batch_change"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    batch_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("import_batch.id"),
        nullable=False,
    )
    definition_key: Mapped[str] = mapped_column(String(100), nullable=False)
    natural_key: Mapped[str] = mapped_column(Text, nullable=False)
    field: Mapped[str] = mapped_column(String(100), nullable=False)
    before_value: Mapped[Any] = mapped_column(JSONB, nullable=True)
    after_value: Mapped[Any] = mapped_column(JSONB, nullable=True)
    source_row: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (Index("ix_import_batch_change_batch_id", "batch_id"),)


class ImportDocumentResult(Base):
    """Persisted outcome of one document group in a transactional batch (DL-07)."""

    __tablename__ = "import_document_result"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    batch_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("import_batch.id"),
        nullable=False,
    )
    definition_key: Mapped[str] = mapped_column(String(100), nullable=False)
    document_group_key: Mapped[str] = mapped_column(String(255), nullable=False)
    document_type: Mapped[str | None] = mapped_column(String(50), nullable=True)
    document_id: Mapped[uuid.UUID | None] = mapped_column(PgUUID(as_uuid=True), nullable=True)
    document_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    outcome: Mapped[str] = mapped_column(String(20), nullable=False)
    issues: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    reversal_outcome: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        UniqueConstraint(
            "batch_id",
            "document_group_key",
            name="uq_import_document_result_batch_group",
        ),
        CheckConstraint(
            "outcome IN ('COMMITTED', 'SKIPPED', 'FAILED', 'REVERSED', 'REVERSAL_REFUSED')",
            name="outcome_allowed",
        ),
        Index("ix_import_document_result_batch_id", "batch_id"),
        Index("ix_import_document_result_document_id", "document_id"),
    )


class ImportRowResult(Base):
    """Persisted outcome of one source row in a transactional batch (DL-07)."""

    __tablename__ = "import_row_result"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    batch_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("import_batch.id"),
        nullable=False,
    )
    document_result_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("import_document_result.id"),
        nullable=True,
    )
    document_group_key: Mapped[str | None] = mapped_column(String(255), nullable=True)
    source_row: Mapped[int] = mapped_column(Integer, nullable=False)
    outcome: Mapped[str] = mapped_column(String(20), nullable=False)
    issues: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        UniqueConstraint(
            "batch_id",
            "source_row",
            name="uq_import_row_result_batch_row",
        ),
        CheckConstraint(
            "outcome IN ('COMMITTED', 'SKIPPED', 'FAILED', 'REVERSED', 'REVERSAL_REFUSED')",
            name="outcome_allowed",
        ),
        Index("ix_import_row_result_batch_id", "batch_id"),
        Index("ix_import_row_result_document_result_id", "document_result_id"),
    )


class ImportOrderSource(Base):
    """Normalised import source reference claimed by one imported order (DL-07)."""

    __tablename__ = "import_order_source"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    order_definition_key: Mapped[str] = mapped_column(String(100), nullable=False)
    normalised_source_reference: Mapped[str] = mapped_column(String(255), nullable=False)
    sales_order_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order.id"),
        nullable=True,
    )
    purchase_order_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("purchase_order.id"),
        nullable=True,
    )
    import_batch_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("import_batch.id"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (
        UniqueConstraint(
            "order_definition_key",
            "normalised_source_reference",
            name="uq_import_order_source_definition_reference",
        ),
        CheckConstraint(
            "(sales_order_id IS NOT NULL) <> (purchase_order_id IS NOT NULL)",
            name="one_order",
        ),
        Index("ix_import_order_source_import_batch_id", "import_batch_id"),
    )


__all__ = [
    "ImportBatchChange",
    "ImportCodeAlias",
    "ImportDocumentResult",
    "ImportMappingProfile",
    "ImportOrderSource",
    "ImportRowResult",
    "LoadSession",
    "LoadSessionFile",
]
