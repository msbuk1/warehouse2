"""Attachment metadata table (X-31, X-32).

File bytes never live in PostgreSQL: they are content-addressed on disk by
SHA-256 (see ``storage``) and this table is the index. Rows are append-only:
a wrong or outdated file is superseded, never deleted. The
``(record_type, record_id)`` pair is validated against the registry in the
service and by the check constraint here; there is deliberately no foreign
key to the record because the twelve record tables are owned by later
features (see ``registry``).
"""

from __future__ import annotations

import uuid

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKey,
    Index,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.identity.models import AppUser
from app.domains.platform.attachments.registry import RECORD_TYPE_NAMES
from app.models.base import Base, TimestampMixin

_RECORD_TYPE_SQL = ", ".join(f"'{name}'" for name in RECORD_TYPE_NAMES)


class Attachment(Base, TimestampMixin):
    """One link from an allowlisted record to a content-addressed file."""

    __tablename__ = "attachment"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(255), nullable=False)
    byte_size: Mapped[int] = mapped_column(BigInteger, nullable=False)
    record_type: Mapped[str] = mapped_column(String(40), nullable=False)
    record_id: Mapped[uuid.UUID] = mapped_column(PgUUID(as_uuid=True), nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="ACTIVE", server_default=text("'ACTIVE'")
    )
    supersedes_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "attachment.id", ondelete="RESTRICT", name="fk_attachment_supersedes_id_attachment"
        ),
        nullable=True,
    )
    supersede_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    uploader_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="RESTRICT", name="fk_attachment_uploader_id_app_user"),
        nullable=False,
    )

    uploader_user: Mapped[AppUser] = relationship(lazy="selectin")

    @property
    def uploader(self) -> str:
        """Return the uploader's login for API responses."""

        return self.uploader_user.login if self.uploader_user is not None else ""

    __table_args__ = (
        CheckConstraint("sha256 ~ '^[0-9a-f]{64}$'", name="sha256_sha256"),
        CheckConstraint("byte_size > 0", name="byte_size_positive"),
        CheckConstraint(f"record_type IN ({_RECORD_TYPE_SQL})", name="record_type_allowed"),
        CheckConstraint("status IN ('ACTIVE', 'SUPERSEDED')", name="status_allowed"),
        CheckConstraint(
            "length(btrim(original_filename)) BETWEEN 1 AND 255",
            name="original_filename_present",
        ),
        CheckConstraint("length(btrim(mime_type)) > 0", name="mime_type_present"),
        CheckConstraint(
            "supersede_reason IS NULL OR length(btrim(supersede_reason)) > 0",
            name="supersede_reason_present",
        ),
        Index("ix_attachment_record_type_record_id", "record_type", "record_id"),
        Index("ix_attachment_uploader_id", "uploader_id"),
        Index("ix_attachment_sha256", "sha256"),
        Index(
            "uq_attachment_record_hash_active",
            "record_type",
            "record_id",
            "sha256",
            unique=True,
            postgresql_where=text("status = 'ACTIVE'"),
        ),
        Index(
            "ix_attachment_original_filename_lower_trgm",
            text("lower(original_filename)"),
            postgresql_using="gin",
            postgresql_ops={"lower(original_filename)": "gin_trgm_ops"},
        ),
    )
