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
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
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


__all__ = [
    "ReportExport",
]
