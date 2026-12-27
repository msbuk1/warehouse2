"""SMTP document emailing tables: singleton settings and the email outbox.

``CompanyEmailSetting`` is the single SMTP configuration row (id = 1),
mirroring ``company_accounting_setting``. The password is stored only as a
field-cipher token (``enc:v1:...``, X-16); the database check refuses
plaintext.

``EmailOutbox`` is one queued document send: the rendered subject/body and
the PDF attachment metadata are frozen at queue time, ``next_attempt_at``
drives the worker claim query, and the partial unique index stops the same
document being queued twice while a row is ``QUEUED`` (a ``FAILED`` row may
be requeued).
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin

TLS_MODES = ("NONE", "STARTTLS", "TLS")
_tls_mode_sql = ", ".join(f"'{value}'" for value in TLS_MODES)

DOCUMENT_TYPES = ("SALES_INVOICE", "STATEMENT", "SALES_ACKNOWLEDGEMENT")
_document_type_sql = ", ".join(f"'{value}'" for value in DOCUMENT_TYPES)

OUTBOX_STATUSES = ("QUEUED", "SENT", "FAILED")
_outbox_status_sql = ", ".join(f"'{value}'" for value in OUTBOX_STATUSES)


class CompanyEmailSetting(Base, TimestampMixin):
    """The single company SMTP settings row (id = 1)."""

    __tablename__ = "company_email_setting"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    host: Mapped[str] = mapped_column(String(255), nullable=False)
    port: Mapped[int] = mapped_column(
        Integer, nullable=False, default=587, server_default=text("587")
    )
    tls_mode: Mapped[str] = mapped_column(
        String(10), nullable=False, default="STARTTLS", server_default=text("'STARTTLS'")
    )
    username: Mapped[str | None] = mapped_column(String(255), nullable=True)
    password_encrypted: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    from_address: Mapped[str] = mapped_column(String(255), nullable=False)
    from_name: Mapped[str] = mapped_column(
        String(200), nullable=False, default="", server_default=text("''")
    )
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )

    __table_args__ = (
        CheckConstraint("id = 1", name="singleton_row"),
        CheckConstraint("port BETWEEN 1 AND 65535", name="port_range"),
        CheckConstraint(f"tls_mode IN ({_tls_mode_sql})", name="tls_mode_allowed"),
        CheckConstraint(
            "password_encrypted IS NULL OR password_encrypted LIKE 'enc:v1:%'",
            name="password_encrypted",
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
    )


class EmailOutbox(Base, TimestampMixin):
    """One queued document email with its PDF metadata frozen at queue time."""

    __tablename__ = "email_outbox"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    document_type: Mapped[str] = mapped_column(String(30), nullable=False)
    document_id: Mapped[uuid.UUID] = mapped_column(PgUUID(as_uuid=True), nullable=False)
    partner_id: Mapped[uuid.UUID] = mapped_column(PgUUID(as_uuid=True), nullable=False)
    to_address: Mapped[str] = mapped_column(String(255), nullable=False)
    subject: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    attachment_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    attachment_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    attachment_byte_size: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(
        String(10), nullable=False, default="QUEUED", server_default=text("'QUEUED'")
    )
    attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    job_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("job.id", ondelete="RESTRICT"),
        nullable=False,
    )
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    __table_args__ = (
        CheckConstraint(f"document_type IN ({_document_type_sql})", name="document_type_allowed"),
        CheckConstraint(f"status IN ({_outbox_status_sql})", name="status_allowed"),
        CheckConstraint("attempts >= 0", name="attempts_non_negative"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_email_outbox_status_next_attempt", "status", "next_attempt_at"),
        Index("ix_email_outbox_document", "document_type", "document_id"),
        Index(
            "uq_email_outbox_queued_document",
            "document_type",
            "document_id",
            unique=True,
            postgresql_where=text("status = 'QUEUED'"),
        ),
        Index("ix_email_outbox_job_id", "job_id"),
    )


__all__ = [
    "DOCUMENT_TYPES",
    "OUTBOX_STATUSES",
    "TLS_MODES",
    "CompanyEmailSetting",
    "EmailOutbox",
]
