"""Platform tables and the shared document mixin.

These tables are infrastructure for every domain slice: number sequences,
idempotency records, audit events, outbox messages, jobs and import batches.
The canonical ``document_chain`` view is deliberately not mapped here; it is a
derived read model created by the migration and queried by
``DocumentChainService``.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, declared_attr, mapped_column

from app.domains.platform.money import RATE_PRECISION, RATE_SCALE
from app.models.base import Base, TimestampMixin


class DocumentSequence(Base):
    """Row-locked per-type, per-day counter used for document numbers (X-09)."""

    __tablename__ = "document_sequence"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    document_type: Mapped[str] = mapped_column(String(40), nullable=False)
    sequence_date: Mapped[date] = mapped_column(Date, nullable=False)
    last_number: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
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
            "document_type",
            "sequence_date",
            name="uq_document_sequence_document_type_sequence_date",
        ),
        CheckConstraint("last_number >= 0", name="last_number_non_negative"),
        CheckConstraint(
            "length(btrim(document_type)) BETWEEN 1 AND 40",
            name="document_type_present",
        ),
    )


class IdempotencyKey(Base):
    """Stored result of a write, keyed by ``Idempotency-Key`` (X-10)."""

    __tablename__ = "idempotency_key"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    key: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    # Rows written before actor scoping have no owner and can never be replayed;
    # a client must use a new key. New rows always store the authenticated user.
    # SET NULL keeps the key record if a user is ever removed, but the row then
    # has no owner and cannot be replayed either.
    actor_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    request_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    method: Mapped[str] = mapped_column(String(10), nullable=False)
    path: Mapped[str] = mapped_column(String(255), nullable=False)
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    response_body: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    response_headers: Mapped[dict[str, str] | None] = mapped_column(JSONB, nullable=True)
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
        CheckConstraint("length(btrim(key)) > 0", name="key_present"),
        CheckConstraint(
            "length(request_fingerprint) = 64",
            name="fingerprint_length",
        ),
        CheckConstraint(
            "status_code IS NULL OR (status_code BETWEEN 100 AND 599)",
            name="status_code_range",
        ),
        Index("ix_idempotency_key_actor_id", "actor_id"),
    )


class AuditEvent(Base):
    """Append-only audit record; rows are never updated or deleted (X-19)."""

    __tablename__ = "audit_event"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    actor: Mapped[str] = mapped_column(String(100), nullable=False)
    action: Mapped[str] = mapped_column(String(100), nullable=False)
    entity_type: Mapped[str] = mapped_column(String(100), nullable=False)
    entity_id: Mapped[str] = mapped_column(String(64), nullable=False)
    source_document_type: Mapped[str | None] = mapped_column(String(40), nullable=True)
    source_document_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    before_values: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    after_values: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    request_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    privileged: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    __table_args__ = (
        CheckConstraint("length(btrim(actor)) > 0", name="actor_present"),
        CheckConstraint("length(btrim(action)) > 0", name="action_present"),
        Index("ix_audit_event_entity", "entity_type", "entity_id"),
        Index("ix_audit_event_occurred_at", "occurred_at"),
    )


class OutboxMessage(Base):
    """Transactional outbox row written in the domain transaction (X-22)."""

    __tablename__ = "outbox_message"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    event_type: Mapped[str] = mapped_column(String(100), nullable=False)
    aggregate_type: Mapped[str] = mapped_column(String(100), nullable=False)
    aggregate_id: Mapped[str] = mapped_column(String(64), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="PENDING", server_default="PENDING"
    )
    attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    deduplication_key: Mapped[str | None] = mapped_column(String(128), nullable=True, unique=True)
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
            "status IN ('PENDING', 'PUBLISHED', 'FAILED')",
            name="status_allowed",
        ),
        CheckConstraint("attempts >= 0", name="attempts_non_negative"),
        Index("ix_outbox_message_status_available_at", "status", "available_at"),
    )


class Job(Base):
    """Long-running work record returned by ``202 + /jobs/{id}`` (X-23)."""

    __tablename__ = "job"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    job_type: Mapped[str] = mapped_column(String(100), nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="QUEUED", server_default="QUEUED"
    )
    progress: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Rotated on every claim so a worker that lost the lease cannot finalize.
    claim_token: Mapped[uuid.UUID | None] = mapped_column(PgUUID(as_uuid=True), nullable=True)
    requested_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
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
            "status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED')",
            name="status_allowed",
        ),
        CheckConstraint("progress BETWEEN 0 AND 100", name="progress_range"),
        Index("ix_job_status", "status"),
    )


class ImportBatch(Base):
    """One CSV file, its checksum, row counts and outcome (X-29, X-30).

    A batch over the synchronous row limit is stored with status ``QUEUED``
    together with its raw content and a linked :class:`Job`; the worker parses
    and executes it. The content is cleared once the worker has processed the
    batch so the payload is not retained unnecessarily.
    """

    __tablename__ = "import_batch"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    definition_key: Mapped[str] = mapped_column(String(100), nullable=False)
    mode: Mapped[str] = mapped_column(String(10), nullable=False)
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    checksum: Mapped[str] = mapped_column(String(64), nullable=False)
    # Replay identity is (definition_key, mode, checksum, load_spec_checksum,
    # dry_run) (X-29). Legacy journal/cutover callers keep the fixed empty
    # load-spec value, so their replay behaviour is unchanged.
    load_spec_checksum: Mapped[str] = mapped_column(
        String(64), nullable=False, default="", server_default=text("''")
    )
    definition_version: Mapped[str | None] = mapped_column(String(50), nullable=True)
    load_spec: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    approved_plan: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    approved_plan_checksum: Mapped[str | None] = mapped_column(String(64), nullable=True)
    dry_run: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    content: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    job_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("job.id", name="fk_import_batch_job_id_job"),
        nullable=True,
    )
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="VALIDATING", server_default="VALIDATING"
    )
    row_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    valid_row_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    error_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    errors: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    summary: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    actor: Mapped[str] = mapped_column(String(100), nullable=False)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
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
            "mode",
            "checksum",
            "load_spec_checksum",
            "dry_run",
            name="uq_import_batch_definition_key_mode_checksum_load_spec_dry_run",
        ),
        CheckConstraint("mode IN ('CREATE', 'UPDATE', 'UPSERT')", name="mode_allowed"),
        CheckConstraint(
            "status IN ('QUEUED', 'VALIDATING', 'VALIDATED', 'COMMITTED', 'FAILED')",
            name="status_allowed",
        ),
        CheckConstraint("row_count >= 0", name="row_count_non_negative"),
        CheckConstraint("valid_row_count >= 0", name="valid_row_count_non_negative"),
        CheckConstraint("error_count >= 0", name="error_count_non_negative"),
        CheckConstraint("checksum ~ '^[0-9a-f]{64}$'", name="checksum_sha256"),
        Index("ix_import_batch_definition_status", "definition_key", "status"),
        UniqueConstraint("job_id", name="uq_import_batch_job_id"),
    )


class DocumentRateMixin:
    """Rate columns for headers that replicate ``currency_code`` themselves.

    ``sales_invoice``, ``sales_return``, ``purchase_invoice``,
    ``purchase_return`` and ``debit_note`` copy the header currency instead of
    inheriting ``DocumentMixin`` (32B D-B1), so they take the three rate
    columns through this mixin and add ``document_rate_checks()`` to their own
    ``__table_args__``.
    """

    exchange_rate: Mapped[Decimal | None] = mapped_column(
        Numeric(RATE_PRECISION, RATE_SCALE), nullable=True
    )
    rate_source: Mapped[str | None] = mapped_column(String(10), nullable=True)
    forward_contract_ref: Mapped[str | None] = mapped_column(String(50), nullable=True)


def document_rate_checks() -> tuple[CheckConstraint, ...]:
    """Shared checks for the three rate columns (32B D-B3, section 4.1).

    ``exchange_rate`` is NULL only for base-currency documents and positive
    otherwise; ``rate_source`` is one of FX-04's three sources or NULL (base
    currency); ``forward_contract_ref`` appears only with ``FORWARD``.
    """
    return (
        CheckConstraint(
            "exchange_rate IS NULL OR exchange_rate > 0", name="exchange_rate_positive"
        ),
        CheckConstraint(
            "rate_source IS NULL OR rate_source IN ('FEED', 'MANUAL', 'FORWARD')",
            name="rate_source_allowed",
        ),
        CheckConstraint(
            "forward_contract_ref IS NULL OR rate_source = 'FORWARD'",
            name="forward_ref_consistent",
        ),
    )


class DocumentMixin(TimestampMixin):
    """Shared columns for business document headers.

    Concrete document tables inherit this mixin and add their own status sets,
    line tables and typed lineage links. The mixin supplies the immutable
    identity of the document, its optimistic version (ETag), its currency, its
    source link and the audit fields required by X-06, X-07, X-11 and X-19.

    A concrete model that declares its own ``__table_args__`` must compose the
    shared constraints instead of replacing them::

        __table_args__ = document_table_args(
            CheckConstraint("status IN (20, 30, 90)", name="status_allowed"),
            table_name="sales_order",
        )

    Passing ``table_name`` keeps the generated constraint names unique per
    table. Tax rates are deliberately not stored here: X-06 is satisfied by a
    document-level currency plus the per-line VAT snapshots the document
    slices design; a single header tax rate would pre-empt that design.
    """

    document_type: Mapped[str] = mapped_column(String(40), nullable=False)
    document_number: Mapped[str] = mapped_column(String(40), nullable=False)
    status: Mapped[int] = mapped_column(Integer, nullable=False)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    currency_code: Mapped[str] = mapped_column(
        String(3),
        nullable=False,
        default="GBP",
        server_default=text("'GBP'"),
    )
    # Feature 32 slice 2 (FX-02/FX-04): FC per GBP at full rate precision,
    # its source, and the optional forward-contract reference. NULL rate and
    # source mean "base currency, no conversion" (32B D-B3, section 4.1).
    exchange_rate: Mapped[Decimal | None] = mapped_column(
        Numeric(RATE_PRECISION, RATE_SCALE), nullable=True
    )
    rate_source: Mapped[str | None] = mapped_column(String(10), nullable=True)
    forward_contract_ref: Mapped[str | None] = mapped_column(String(50), nullable=True)
    source_document_type: Mapped[str | None] = mapped_column(String(40), nullable=True)
    source_document_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)
    posted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    @declared_attr.directive
    def __table_args__(cls) -> tuple[Any, ...]:
        table_name = getattr(cls, "__tablename__", None)
        if not isinstance(table_name, str):
            table_name = "document"
        return document_table_args(table_name=table_name)

    @property
    def etag(self) -> str:
        """Return the HTTP entity tag for this document version."""

        return f'"{self.version}"'


def document_table_args(*extra: Any, table_name: str | None = None) -> tuple[Any, ...]:
    """Return the shared document constraints followed by ``extra``.

    Concrete documents must use this helper in their ``__table_args__`` so the
    document-number uniqueness and the status/version/currency checks survive.
    A bare ``__table_args__`` on the concrete class would override (and lose)
    the mixin's constraints.
    """

    resolved = table_name or "document"
    return (
        UniqueConstraint(
            "document_type",
            "document_number",
            name=f"uq_{resolved}_document_type_document_number",
        ),
        CheckConstraint("status > 0", name="status_positive"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        *document_rate_checks(),
        *extra,
    )
