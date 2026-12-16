"""Reporting tables (feature 21, X-23).

``ReportExport`` records one asynchronous export job's output snapshot: the
report key and parameters it was requested with, the permission-filtered
column list frozen at request time (exports contain only the columns the
user is permitted to see), and the finished file's checksum and size. The
job row (``job``) carries lifecycle status; this row is created with the
job and completed by the export worker (later chunks). Nothing here is
written by report queries themselves — reports stay read-only (X-23).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin


class ReportExport(Base, TimestampMixin):
    """One asynchronous report export tied to its platform job (X-23)."""

    __tablename__ = "report_export"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    job_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("job.id", ondelete="RESTRICT"),
        nullable=False,
    )
    report_key: Mapped[str] = mapped_column(Text, nullable=False)
    params: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    # Permission-filtered output columns, snapshotted at request time so a
    # later permission change cannot widen an in-flight export.
    columns: Mapped[list[Any]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    requested_by: Mapped[str | None] = mapped_column(Text, nullable=True)
    requested_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    sha256: Mapped[str | None] = mapped_column(Text, nullable=True)
    byte_size: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        UniqueConstraint("job_id", name="uq_report_export_job_id"),
        CheckConstraint("length(btrim(report_key)) BETWEEN 1 AND 100", name="report_key_present"),
        CheckConstraint("jsonb_typeof(params) = 'object'", name="params_object"),
        CheckConstraint("jsonb_typeof(columns) = 'array'", name="columns_array"),
        CheckConstraint(
            "requested_by IS NULL OR length(btrim(requested_by)) BETWEEN 1 AND 100",
            name="requested_by_present",
        ),
        CheckConstraint("sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'", name="sha256_format"),
        CheckConstraint("byte_size IS NULL OR byte_size >= 0", name="byte_size_non_negative"),
        Index("ix_report_export_expires_at", "expires_at"),
        Index("ix_report_export_requested_by", "requested_by"),
        Index("ix_report_export_requested_by_user_id", "requested_by_user_id"),
    )


class SavedQuery(Base, TimestampMixin):
    """A query-writer definition owned by one user (feature 22, QRY-06).

    Owner-private unless ``shared`` is set by a ``reports:query:manage``
    holder. Builder definitions live in ``definition`` (JSONB); raw SQL
    lives in ``sql_text``. Result rows are never stored here or on runs.
    """

    __tablename__ = "saved_query"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    owner_user_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="RESTRICT"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    mode: Mapped[str] = mapped_column(Text, nullable=False)
    definition: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB(none_as_null=True), nullable=True
    )
    sql_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    shared: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    __table_args__ = (
        CheckConstraint("mode IN ('BUILDER', 'RAW')", name="mode_allowed"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
        CheckConstraint(
            "(mode = 'BUILDER' AND definition IS NOT NULL AND sql_text IS NULL) "
            "OR (mode = 'RAW' AND sql_text IS NOT NULL AND definition IS NULL)",
            name="payload_matches_mode",
        ),
        Index("ix_saved_query_owner_user_id", "owner_user_id"),
        Index("ix_saved_query_shared", "shared"),
    )


class QueryRun(Base, TimestampMixin):
    """One audited query-writer run (feature 22, QRY-05). Immutable history."""

    __tablename__ = "query_run"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    actor_user_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="RESTRICT"),
        nullable=False,
    )
    saved_query_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("saved_query.id", ondelete="SET NULL"),
        nullable=True,
    )
    mode: Mapped[str] = mapped_column(Text, nullable=False)
    statement_text: Mapped[str] = mapped_column(Text, nullable=False)
    params: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    duration_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    row_count: Mapped[int] = mapped_column(Integer, nullable=False)
    truncated: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    outcome: Mapped[str] = mapped_column(Text, nullable=False)
    error_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        CheckConstraint("mode IN ('BUILDER', 'RAW')", name="mode_allowed"),
        CheckConstraint(
            "outcome IN ('SUCCEEDED', 'BLOCKED', 'TIMEOUT', 'ERROR')",
            name="outcome_allowed",
        ),
        CheckConstraint("duration_ms >= 0", name="duration_non_negative"),
        CheckConstraint("row_count >= 0", name="row_count_non_negative"),
        CheckConstraint("jsonb_typeof(params) = 'object'", name="params_object"),
        Index("ix_query_run_actor_user_id", "actor_user_id"),
        Index("ix_query_run_saved_query_id", "saved_query_id"),
        Index("ix_query_run_created_at", "created_at"),
        Index("ix_query_run_outcome", "outcome"),
    )


__all__ = [
    "QueryRun",
    "ReportExport",
    "SavedQuery",
]
