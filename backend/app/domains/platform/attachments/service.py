"""Attachment use cases: upload, supersede, download, search, cleanup."""

from __future__ import annotations

import hashlib
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, BinaryIO

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import (
    ConflictError,
    NotFoundError,
    PermissionDeniedError,
    UnprocessableError,
)
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.platform.attachments.models import Attachment
from app.domains.platform.attachments.registry import (
    ATTACHMENT_UPLOAD_PERMISSION,
    ATTACHMENT_VIEW_PERMISSION,
    RECORD_TYPES,
    RecordTypeDefinition,
    get_record_type,
)
from app.domains.platform.attachments.storage import (
    AttachmentStorage,
    sanitise_filename,
    validate_file_type,
)
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_sort
from app.domains.platform.models import Job

ATTACHMENT_CLEANUP_JOB_TYPE = "attachment.cleanup"


@dataclass(frozen=True)
class UploadResult:
    """An upload outcome: the row, and whether this call created it."""

    attachment: Attachment
    created: bool


@dataclass(frozen=True)
class CleanupResult:
    """What one cleanup pass did."""

    orphans_removed: int
    missing_files: int


def _report_export_live() -> Any:
    """SQL condition: a report export that has not expired yet."""
    from app.domains.reporting.models import ReportExport

    return or_(
        ReportExport.expires_at.is_(None),
        ReportExport.expires_at > datetime.now(UTC),
    )


def _contains(column: Any, value: str) -> Any:
    escaped = value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return column.ilike(f"%{escaped}%", escape="\\")


class AttachmentService:
    """Owns every attachment write path (X-31, X-32)."""

    def __init__(
        self,
        session: Session,
        storage: AttachmentStorage,
        *,
        max_bytes: int,
        max_per_record: int,
    ) -> None:
        self._session = session
        self._storage = storage
        self._max_bytes = max_bytes
        self._max_per_record = max_per_record

    # -- permissions and registry ------------------------------------------

    @staticmethod
    def _require(actor: ActorContext, scope: str) -> None:
        if not actor.has_permission(scope):
            raise PermissionDeniedError(
                "You do not have permission to perform this action.",
                details={"required_scope": scope},
            )

    def _require_view(self, actor: ActorContext, definition: RecordTypeDefinition) -> None:
        self._require(actor, ATTACHMENT_VIEW_PERMISSION)
        self._require(actor, definition.view_permission)

    def _require_upload(self, actor: ActorContext, definition: RecordTypeDefinition) -> None:
        self._require(actor, ATTACHMENT_UPLOAD_PERMISSION)
        self._require(actor, definition.edit_permission)

    def _check_existence(self, definition: RecordTypeDefinition, record_id: uuid.UUID) -> None:
        # No checker is wired while the record tables do not exist (see the
        # registry TODO); record ids are accepted unchecked in v1.
        checker = definition.existence_checker
        if checker is not None and not checker(self._session, record_id):
            raise NotFoundError(f"{definition.label} record not found.")

    def _active_count(self, record_type: str, record_id: uuid.UUID) -> int:
        return self._session.execute(
            select(func.count())
            .select_from(Attachment)
            .where(
                Attachment.record_type == record_type,
                Attachment.record_id == record_id,
                Attachment.status == "ACTIVE",
            )
        ).scalar_one()

    def _find_active(
        self, record_type: str, record_id: uuid.UUID, sha256: str
    ) -> Attachment | None:
        return self._session.execute(
            select(Attachment).where(
                Attachment.record_type == record_type,
                Attachment.record_id == record_id,
                Attachment.sha256 == sha256,
                Attachment.status == "ACTIVE",
            )
        ).scalar_one_or_none()

    # -- reads --------------------------------------------------------------

    def get(self, attachment_id: uuid.UUID) -> Attachment:
        attachment = self._session.get(Attachment, attachment_id)
        if attachment is None:
            raise NotFoundError("Attachment not found.")
        return attachment

    def get_for_view(self, actor: ActorContext, attachment_id: uuid.UUID) -> Attachment:
        attachment = self.get(attachment_id)
        self._require_view(actor, get_record_type(attachment.record_type))
        return attachment

    def content(self, actor: ActorContext, attachment_id: uuid.UUID) -> tuple[Attachment, bytes]:
        """Return verified bytes; corrupt storage is an error, never bytes."""

        attachment = self.get_for_view(actor, attachment_id)
        try:
            data = self._storage.read(attachment.sha256)
        except FileNotFoundError as exc:
            raise NotFoundError("Attachment content is missing on disk.") from exc
        if (
            len(data) != attachment.byte_size
            or hashlib.sha256(data).hexdigest() != attachment.sha256
        ):
            raise ConflictError(
                "Attachment content failed integrity verification.",
                details={"attachment_id": str(attachment.id)},
            )
        return attachment, data

    # -- writes -------------------------------------------------------------

    def upload(
        self,
        *,
        actor: ActorContext,
        record_type: str,
        record_id: uuid.UUID,
        filename: str | None,
        content_type: str | None,
        stream: BinaryIO,
        request_id: str | None = None,
        generated: bool = False,
    ) -> UploadResult:
        """Store a file and link it to a record (X-31, X-32).

        The same hash already ACTIVE on the same record returns the existing
        row with ``created=False``; on another record it creates a new link
        row reusing the stored file.

        ``generated=True`` is the internal bypass used by feature 28 for
        server-generated PDFs: the caller has already performed its own
        permission check (purchase-order view), so the manual-upload
        permission pair and the per-record manual cap are skipped —
        generated snapshots must never be blocked by the 20-attachment
        manual-upload limit. Type/size/existence validation still applies.
        """

        definition = get_record_type(record_type)
        if not generated:
            self._require_upload(actor, definition)
        self._check_existence(definition, record_id)
        safe_name = sanitise_filename(filename)
        mime_type = validate_file_type(safe_name, content_type)
        if not generated and self._active_count(record_type, record_id) >= self._max_per_record:
            raise UnprocessableError(
                f"Record already has the maximum of {self._max_per_record} attachments."
            )

        stored = self._storage.store_stream(stream, max_bytes=self._max_bytes)

        existing = self._find_active(record_type, record_id, stored.sha256)
        if existing is not None:
            return UploadResult(attachment=existing, created=False)

        attachment = Attachment(
            sha256=stored.sha256,
            original_filename=safe_name,
            mime_type=mime_type,
            byte_size=stored.byte_size,
            record_type=record_type,
            record_id=record_id,
            status="ACTIVE",
            uploader_id=actor.user_id,
        )
        try:
            with self._session.begin_nested():
                self._session.add(attachment)
                self._session.flush()
                AuditService(self._session).record(
                    actor=actor.login,
                    action="attachment.uploaded",
                    entity_type="ATTACHMENT",
                    entity_id=str(attachment.id),
                    source_document_type=record_type.upper(),
                    source_document_id=str(record_id),
                    after={
                        "id": str(attachment.id),
                        "sha256": stored.sha256,
                        "original_filename": safe_name,
                        "mime_type": mime_type,
                        "byte_size": stored.byte_size,
                        "record_type": record_type,
                        "record_id": str(record_id),
                        "status": "ACTIVE",
                    },
                    request_id=request_id,
                )
        except IntegrityError:
            # A concurrent upload won the partial unique key; return its row.
            # The file stays stored (dedup), so no content is lost.
            existing = self._find_active(record_type, record_id, stored.sha256)
            if existing is None:
                raise ConflictError(
                    "This record already has an active attachment with the same content."
                ) from None
            return UploadResult(attachment=existing, created=False)
        return UploadResult(attachment=attachment, created=True)

    def supersede(
        self,
        *,
        actor: ActorContext,
        attachment_id: uuid.UUID,
        filename: str | None,
        content_type: str | None,
        stream: BinaryIO,
        reason: str,
        request_id: str | None = None,
    ) -> UploadResult:
        """Replace an attachment with a reason; the old row stays (X-32)."""

        old = self.get(attachment_id)
        definition = get_record_type(old.record_type)
        self._require_upload(actor, definition)
        cleaned_reason = reason.strip()
        if not cleaned_reason:
            raise UnprocessableError("A supersede reason is required.")
        if old.status != "ACTIVE":
            raise ConflictError("Only an ACTIVE attachment can be superseded.")
        self._check_existence(definition, old.record_id)
        safe_name = sanitise_filename(filename)
        mime_type = validate_file_type(safe_name, content_type)

        stored = self._storage.store_stream(stream, max_bytes=self._max_bytes)

        replacement = Attachment(
            sha256=stored.sha256,
            original_filename=safe_name,
            mime_type=mime_type,
            byte_size=stored.byte_size,
            record_type=old.record_type,
            record_id=old.record_id,
            status="ACTIVE",
            supersedes_id=old.id,
            supersede_reason=cleaned_reason,
            uploader_id=actor.user_id,
        )
        try:
            with self._session.begin_nested():
                old.status = "SUPERSEDED"
                self._session.flush()
                self._session.add(replacement)
                self._session.flush()
                AuditService(self._session).record(
                    actor=actor.login,
                    action="attachment.superseded",
                    entity_type="ATTACHMENT",
                    entity_id=str(replacement.id),
                    source_document_type=old.record_type.upper(),
                    source_document_id=str(old.record_id),
                    before={"id": str(old.id), "status": "ACTIVE"},
                    after={
                        "id": str(replacement.id),
                        "sha256": stored.sha256,
                        "original_filename": safe_name,
                        "mime_type": mime_type,
                        "byte_size": stored.byte_size,
                        "record_type": old.record_type,
                        "record_id": str(old.record_id),
                        "status": "ACTIVE",
                        "supersedes_id": str(old.id),
                    },
                    reason=cleaned_reason,
                    request_id=request_id,
                )
        except IntegrityError as exc:
            raise ConflictError(
                "This record already has an active attachment with the same content."
            ) from exc
        return UploadResult(attachment=replacement, created=True)

    # -- listing ------------------------------------------------------------

    def _list(
        self,
        filters: list[Any],
        *,
        offset: int,
        limit: int,
        sort: str | None,
    ) -> tuple[list[Attachment], int]:
        total = self._session.execute(
            select(func.count())
            .select_from(Attachment)
            .join(AppUser, AppUser.id == Attachment.uploader_id)
            .where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _sort_columns(),
            default=[Attachment.created_at.desc(), Attachment.id.asc()],
        )
        if sort and sort.strip():
            ordering = [*ordering, Attachment.id.asc()]
        rows = (
            self._session.execute(
                select(Attachment)
                .join(AppUser, AppUser.id == Attachment.uploader_id)
                .where(*filters)
                .order_by(*ordering)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), total

    def search(
        self,
        actor: ActorContext,
        *,
        filename: str | None = None,
        record_type: str | None = None,
        uploader: str | None = None,
        created_from: datetime | None = None,
        created_to: datetime | None = None,
        created_to_exclusive: bool = False,
        status: str | None = None,
        offset: int = 0,
        limit: int = 50,
        sort: str | None = None,
    ) -> tuple[list[Attachment], int]:
        """Metadata search filtered to record types the actor may view."""

        self._require(actor, ATTACHMENT_VIEW_PERMISSION)
        viewable = [
            definition.record_type
            for definition in RECORD_TYPES.values()
            if actor.has_permission(definition.view_permission)
        ]
        filters: list[Any] = [Attachment.record_type.in_(viewable)]
        if record_type is not None:
            definition = get_record_type(record_type)
            if definition.record_type not in viewable:
                return [], 0
            filters.append(Attachment.record_type == record_type)
        if filename:
            filters.append(_contains(func.lower(Attachment.original_filename), filename))
        if uploader:
            filters.append(_contains(func.lower(AppUser.login), uploader))
        if created_from is not None:
            filters.append(Attachment.created_at >= created_from)
        if created_to is not None:
            if created_to_exclusive:
                filters.append(Attachment.created_at < created_to)
            else:
                filters.append(Attachment.created_at <= created_to)
        if status is not None:
            filters.append(Attachment.status == status)
        return self._list(filters, offset=offset, limit=limit, sort=sort)

    def list_for_record(
        self,
        actor: ActorContext,
        *,
        record_type: str,
        record_id: uuid.UUID,
        offset: int = 0,
        limit: int = 50,
        sort: str | None = None,
    ) -> tuple[list[Attachment], int]:
        """Every attachment on one record, all statuses."""

        definition = get_record_type(record_type)
        self._require_view(actor, definition)
        self._check_existence(definition, record_id)
        return self._list(
            [
                Attachment.record_type == record_type,
                Attachment.record_id == record_id,
            ],
            offset=offset,
            limit=limit,
            sort=sort,
        )

    # -- cleanup ------------------------------------------------------------

    def cleanup(self) -> CleanupResult:
        """Delete orphan files and count referenced-but-missing files.

        A file with any attachment row (any status) is never removed; rows
        are never deleted, only reported.
        """

        referenced = set(
            self._session.execute(select(Attachment.sha256).distinct()).scalars().all()
        )
        # Feature 28 logos share this storage but keep their own metadata
        # table; a logo file must never be cleaned up as an orphan.
        from app.domains.documents.models import DocumentLogo

        referenced.update(
            self._session.execute(select(DocumentLogo.sha256).distinct()).scalars().all()
        )
        # Report exports (feature 21) share this storage with no attachment
        # row; a not-yet-expired export's file must never be cleaned up.
        from app.domains.reporting.models import ReportExport

        export_hashes = (
            self._session.execute(
                select(ReportExport.sha256)
                .distinct()
                .where(
                    ReportExport.sha256.is_not(None),
                    _report_export_live(),
                )
            )
            .scalars()
            .all()
        )
        referenced.update({sha256 for sha256 in export_hashes if sha256 is not None})
        # Statements and reminders (feature 25) share this storage with no
        # attachment row and never expire: any stored statement/reminder
        # file must never be cleaned up as an orphan.
        from app.domains.finance.creditcontrol.models import Reminder, Statement

        statement_hashes = (
            self._session.execute(select(Statement.sha256).where(Statement.sha256.is_not(None)))
            .scalars()
            .all()
        )
        referenced.update({sha256 for sha256 in statement_hashes if sha256 is not None})
        reminder_hashes = (
            self._session.execute(select(Reminder.sha256).where(Reminder.sha256.is_not(None)))
            .scalars()
            .all()
        )
        referenced.update({sha256 for sha256 in reminder_hashes if sha256 is not None})
        on_disk = set(self._storage.iter_hashes())
        removed = 0
        for sha256 in sorted(on_disk - referenced):
            if self._storage.delete_orphan(sha256):
                removed += 1
        return CleanupResult(orphans_removed=removed, missing_files=len(referenced - on_disk))

    def cleanup_status(self) -> tuple[datetime | None, int | None, int]:
        """Latest succeeded cleanup job as ``(last_run_at, orphans, missing)``."""

        job = self._session.execute(
            select(Job)
            .where(Job.job_type == ATTACHMENT_CLEANUP_JOB_TYPE, Job.status == "SUCCEEDED")
            .order_by(Job.finished_at.desc(), Job.id.desc())
            .limit(1)
        ).scalar_one_or_none()
        if job is None:
            return None, None, 0
        result = job.result or {}
        orphans_raw = result.get("orphans_removed")
        missing_raw = result.get("missing_files")
        return (
            job.finished_at,
            orphans_raw if isinstance(orphans_raw, int) else None,
            missing_raw if isinstance(missing_raw, int) else 0,
        )


def _sort_columns() -> dict[str, Any]:
    return {
        "created_at": Attachment.created_at,
        "updated_at": Attachment.updated_at,
        "filename": Attachment.original_filename,
        "original_filename": Attachment.original_filename,
        "byte_size": Attachment.byte_size,
        "record_type": Attachment.record_type,
        "status": Attachment.status,
        "mime_type": Attachment.mime_type,
        "uploader": AppUser.login,
    }
