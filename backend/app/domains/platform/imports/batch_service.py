"""Atomic CSV import batches (X-29, X-30).

The service reads and validates the whole file, then invokes each row's entity
command inside nested transactions. Any failure rolls the whole batch back and
marks the batch failed. A dry run executes the same commands inside a savepoint
and always rolls it back, so nothing is stored. A file over the synchronous row
limit is stored as a ``QUEUED`` batch with its content and processed later by
the worker through :meth:`ImportBatchService.process_queued`.
"""

from __future__ import annotations

import hashlib
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.domains.platform.audit import AuditService
from app.domains.platform.imports.definition import (
    DEFAULT_IMPORT_REGISTRY,
    ImportContext,
    ImportDefinition,
    ImportDefinitionError,
    ImportDefinitionRegistry,
    ImportMode,
    ImportRow,
)
from app.domains.platform.imports.errors import (
    ImportCommandError,
    ImportRowError,
    ImportValidationError,
)
from app.domains.platform.imports.reader import CsvDocument, CsvReader, CsvRow
from app.domains.platform.models import ImportBatch
from app.domains.platform.outbox import OutboxService


class ImportBatchInProgress(RuntimeError):
    """The same batch is already being processed."""


@dataclass
class ImportOutcome:
    """Result of validating or committing one import file."""

    batch: ImportBatch | None
    success: bool
    row_count: int
    error_count: int
    errors: list[ImportRowError]
    dry_run: bool = False
    replay: bool = False


_MASTER_DEFINITIONS_REGISTERED = False


def ensure_import_definitions_registered() -> None:
    """Register feature 23 master definitions when that package exists.

    The definitions package lands with the next slice; when present it must
    expose ``register_import_definitions(registry)`` (aliases
    ``register_definitions``/``register`` are also honoured). Called lazily
    from :func:`get_import_registry` so importing this module stays cheap
    and dependency-free overrides in tests are unaffected.
    """

    global _MASTER_DEFINITIONS_REGISTERED
    if _MASTER_DEFINITIONS_REGISTERED:
        return
    _MASTER_DEFINITIONS_REGISTERED = True
    import importlib.util

    spec = importlib.util.find_spec("app.domains.platform.imports.definitions")
    if spec is None:
        return
    module = importlib.import_module("app.domains.platform.imports.definitions")
    for name in ("register_import_definitions", "register_definitions", "register"):
        register = getattr(module, name, None)
        if callable(register):
            register(DEFAULT_IMPORT_REGISTRY)
            return


def get_import_registry() -> ImportDefinitionRegistry:
    """FastAPI dependency returning the shared definition registry."""

    ensure_import_definitions_registered()
    return DEFAULT_IMPORT_REGISTRY


def _batch_has_column(name: str) -> bool:
    return name in ImportBatch.__table__.columns


def _set_batch_field(batch: ImportBatch, name: str, value: object) -> None:
    """Set a feature-23 batch column when the schema slice has landed."""

    if _batch_has_column(name):
        setattr(batch, name, value)


def register_import_definition(definition: ImportDefinition) -> None:
    """Register a definition with the process-wide registry."""

    DEFAULT_IMPORT_REGISTRY.register(definition)


class ImportBatchService:
    """Validate, dry-run, commit or queue one CSV file as an audited batch."""

    def __init__(
        self,
        session: Session,
        *,
        registry: ImportDefinitionRegistry | None = None,
        actor: str = "api",
        request_id: str | None = None,
        max_rows: int | None = 20_000,
        load_spec_checksum: str = "",
    ) -> None:
        self._session = session
        if registry is None or registry is DEFAULT_IMPORT_REGISTRY:
            ensure_import_definitions_registered()
        self._registry = registry or DEFAULT_IMPORT_REGISTRY
        self._actor = actor
        self._request_id = request_id
        self._max_rows = max_rows
        # Two-checksum batch identity (X-29): legacy journal/cutover callers
        # keep the fixed empty value; feature 23 sessions pass the pinned
        # load-spec checksum so a changed mapping/recipe/alias never replays.
        self._load_spec_checksum = load_spec_checksum

    def execute(
        self,
        *,
        definition_key: str,
        mode: ImportMode,
        file_name: str,
        content: bytes,
        dry_run: bool = False,
        load_spec_checksum: str | None = None,
        load_spec: dict[str, object] | None = None,
        approved_plan: dict[str, object] | None = None,
        approved_plan_checksum: str | None = None,
    ) -> ImportOutcome:
        definition = self._registry.get(definition_key)
        if definition is None:
            raise ImportDefinitionError(f"Unknown import definition {definition_key!r}.")
        if definition.is_transactional:
            raise ImportDefinitionError(
                f"Transactional import definition {definition_key!r} must use load sessions."
            )

        effective_spec_checksum = (
            self._load_spec_checksum if load_spec_checksum is None else load_spec_checksum
        )
        checksum = hashlib.sha256(content).hexdigest()
        if not dry_run:
            existing = self._find_batch(
                definition_key,
                mode,
                checksum,
                dry_run=False,
                load_spec_checksum=effective_spec_checksum,
            )
            if existing is not None:
                return self._replay(existing)

        document = CsvReader(max_rows=self._max_rows).read(content)

        if dry_run:
            return self._dry_run(definition, mode, document)

        batch = self._create_batch(
            definition,
            mode,
            file_name,
            checksum,
            load_spec_checksum=effective_spec_checksum,
            load_spec=load_spec,
            approved_plan=approved_plan,
            approved_plan_checksum=approved_plan_checksum,
        )
        return self._validate_and_commit(definition, mode, batch, document)

    def find_replay(
        self,
        *,
        definition_key: str,
        mode: ImportMode,
        content: bytes,
        dry_run: bool = False,
        load_spec_checksum: str | None = None,
    ) -> ImportOutcome | None:
        """Return the stored outcome for the same definition/mode/checksum/dry run.

        Dry runs and real imports keep separate rows, so a queued dry run does
        not block the real import of the same file. A ``VALIDATED`` dry-run
        batch is a successful replay.

        Raises :class:`ImportBatchInProgress` when a queued or validating batch
        already owns the key.
        """

        definition = self._registry.get(definition_key)
        if definition is None:
            raise ImportDefinitionError(f"Unknown import definition {definition_key!r}.")
        if definition.is_transactional:
            raise ImportDefinitionError(
                f"Transactional import definition {definition_key!r} must use load sessions."
            )
        existing = self._find_batch(
            definition_key,
            mode,
            hashlib.sha256(content).hexdigest(),
            dry_run=dry_run,
            load_spec_checksum=(
                self._load_spec_checksum if load_spec_checksum is None else load_spec_checksum
            ),
        )
        if existing is None:
            return None
        return self._replay(existing)

    def is_over_sync_limit(self, content: bytes) -> bool:
        """Return true when the file exceeds the synchronous row limit."""

        if self._max_rows is None:
            return False
        document = CsvReader(max_rows=self._max_rows).read(content)
        return any("row limit" in error.message for error in document.errors)

    def enqueue(
        self,
        *,
        definition_key: str,
        mode: ImportMode,
        file_name: str,
        content: bytes,
        job_id: uuid.UUID,
        dry_run: bool = False,
        load_spec_checksum: str | None = None,
    ) -> ImportBatch:
        """Store a file as a queued batch for the worker to process."""

        definition = self._registry.get(definition_key)
        if definition is None:
            raise ImportDefinitionError(f"Unknown import definition {definition_key!r}.")
        if definition.is_transactional:
            raise ImportDefinitionError(
                f"Transactional import definition {definition_key!r} must use load sessions."
            )
        checksum = hashlib.sha256(content).hexdigest()
        batch = ImportBatch(
            definition_key=definition_key,
            mode=mode.value,
            file_name=file_name[:255] or "upload.csv",
            checksum=checksum,
            dry_run=dry_run,
            content=content,
            job_id=job_id,
            status="QUEUED",
            actor=self._actor,
        )
        _set_batch_field(
            batch,
            "load_spec_checksum",
            self._load_spec_checksum if load_spec_checksum is None else load_spec_checksum,
        )
        _set_batch_field(batch, "definition_version", definition.version)
        try:
            with self._session.begin_nested():
                self._session.add(batch)
                self._session.flush()
        except IntegrityError:
            raise ImportBatchInProgress(
                "The same import file is already queued or being processed."
            ) from None
        return batch

    def process_queued(self, batch: ImportBatch) -> ImportOutcome:
        """Validate and execute a queued batch; used by the worker."""

        if batch.status != "QUEUED":
            raise ImportBatchInProgress("Only a queued import batch can be processed.")
        definition = self._registry.get(batch.definition_key)
        if definition is None:
            raise ImportDefinitionError(f"Unknown import definition {batch.definition_key!r}.")
        if definition.is_transactional:
            raise ImportDefinitionError(
                f"Transactional import definition {batch.definition_key!r} must use load sessions."
            )

        mode = ImportMode(batch.mode)
        document = CsvReader(max_rows=None).read(batch.content or b"")
        batch.status = "VALIDATING"
        self._session.flush()
        try:
            if batch.dry_run:
                return self._validate_queued_dry_run(definition, batch, document)
            return self._validate_and_commit(definition, mode, batch, document)
        finally:
            batch.content = None
            self._session.flush()

    def _find_batch(
        self,
        definition_key: str,
        mode: ImportMode,
        checksum: str,
        *,
        dry_run: bool,
        load_spec_checksum: str = "",
    ) -> ImportBatch | None:
        conditions = [
            ImportBatch.definition_key == definition_key,
            ImportBatch.mode == mode.value,
            ImportBatch.checksum == checksum,
            ImportBatch.dry_run.is_(dry_run),
        ]
        if _batch_has_column("load_spec_checksum"):
            conditions.append(
                ImportBatch.__table__.columns["load_spec_checksum"] == load_spec_checksum
            )
        return self._session.execute(select(ImportBatch).where(*conditions)).scalar_one_or_none()

    def _replay(self, batch: ImportBatch) -> ImportOutcome:
        if batch.status in {"QUEUED", "VALIDATING"}:
            raise ImportBatchInProgress("The same import file is already being processed.")
        errors = [ImportRowError(**error) for error in batch.errors]
        return ImportOutcome(
            batch=batch,
            success=batch.status in {"COMMITTED", "VALIDATED"},
            row_count=batch.row_count,
            error_count=batch.error_count,
            errors=errors,
            dry_run=batch.dry_run,
            replay=True,
        )

    def _create_batch(
        self,
        definition: ImportDefinition,
        mode: ImportMode,
        file_name: str,
        checksum: str,
        *,
        load_spec_checksum: str = "",
        load_spec: dict[str, object] | None = None,
        approved_plan: dict[str, object] | None = None,
        approved_plan_checksum: str | None = None,
    ) -> ImportBatch:
        batch = ImportBatch(
            definition_key=definition.key,
            mode=mode.value,
            file_name=file_name[:255] or "upload.csv",
            checksum=checksum,
            status="VALIDATING",
            actor=self._actor,
        )
        _set_batch_field(batch, "load_spec_checksum", load_spec_checksum)
        _set_batch_field(batch, "definition_version", definition.version)
        if load_spec is not None:
            _set_batch_field(batch, "load_spec", load_spec)
        if approved_plan is not None:
            _set_batch_field(batch, "approved_plan", approved_plan)
        if approved_plan_checksum is not None:
            _set_batch_field(batch, "approved_plan_checksum", approved_plan_checksum)
        try:
            with self._session.begin_nested():
                self._session.add(batch)
                self._session.flush()
        except IntegrityError:
            existing = self._find_batch(
                definition.key,
                mode,
                checksum,
                dry_run=False,
                load_spec_checksum=load_spec_checksum,
            )
            if existing is None:
                raise ImportBatchInProgress(
                    "The same import file is already being processed."
                ) from None
            if existing.status in {"QUEUED", "VALIDATING"}:
                raise ImportBatchInProgress(
                    "The same import file is already being processed."
                ) from None
            return existing
        return batch

    def _dry_run(
        self,
        definition: ImportDefinition,
        mode: ImportMode,
        document: CsvDocument,
    ) -> ImportOutcome:
        rows, errors = self._validate_document(definition, document)
        if errors:
            return ImportOutcome(
                batch=None,
                success=False,
                row_count=len(document.rows),
                error_count=len(errors),
                errors=errors,
                dry_run=True,
            )

        savepoint = self._session.begin_nested()
        try:
            self._run_handlers(definition, mode, rows)
        except ImportValidationError as exc:
            errors = exc.errors
        finally:
            savepoint.rollback()

        return ImportOutcome(
            batch=None,
            success=not errors,
            row_count=len(rows),
            error_count=len(errors),
            errors=errors,
            dry_run=True,
        )

    def _validate_queued_dry_run(
        self,
        definition: ImportDefinition,
        batch: ImportBatch,
        document: CsvDocument,
    ) -> ImportOutcome:
        """Validate a queued dry run, roll everything back and record the report."""

        rows, errors = self._validate_document(definition, document)
        if not errors:
            savepoint = self._session.begin_nested()
            try:
                self._run_handlers(definition, ImportMode(batch.mode), rows)
            except ImportValidationError as exc:
                errors = exc.errors
            finally:
                savepoint.rollback()

        batch.status = "FAILED" if errors else "VALIDATED"
        batch.row_count = len(document.rows)
        batch.valid_row_count = len(rows)
        batch.error_count = len(errors)
        batch.errors = [error.as_dict() for error in errors]
        batch.finished_at = datetime.now(UTC)
        batch.summary = {"dry_run": True, "imported_rows": 0}
        AuditService(self._session).record(
            actor=self._actor,
            action="import.batch.failed" if errors else "import.batch.validated",
            entity_type="IMPORT_BATCH",
            entity_id=str(batch.id),
            source_document_type="IMPORT_BATCH",
            source_document_id=str(batch.id),
            before={"status": "VALIDATING"},
            after={
                "status": batch.status,
                "error_count": len(errors),
                "dry_run": True,
            },
            reason="Dry run validation failed." if errors else None,
            request_id=self._request_id,
        )
        # A dry run changes no domain rows, so it deliberately writes no outbox
        # event; the audit record above is the required completion record.
        self._session.flush()
        return ImportOutcome(
            batch=batch,
            success=not errors,
            row_count=len(document.rows),
            error_count=len(errors),
            errors=errors,
            dry_run=True,
        )

    def _validate_and_commit(
        self,
        definition: ImportDefinition,
        mode: ImportMode,
        batch: ImportBatch,
        document: CsvDocument,
    ) -> ImportOutcome:
        if batch.status != "VALIDATING":
            # A concurrent request already completed the same checksum.
            return self._replay(batch)

        rows, errors = self._validate_document(definition, document)
        if errors:
            self._finish_failed(batch, errors, len(document.rows), len(rows))
            return ImportOutcome(
                batch=batch,
                success=False,
                row_count=len(document.rows),
                error_count=len(errors),
                errors=errors,
            )

        try:
            self._run_handlers(definition, mode, rows)
        except ImportValidationError as exc:
            self._finish_failed(batch, exc.errors, len(document.rows), len(rows))
            return ImportOutcome(
                batch=batch,
                success=False,
                row_count=len(document.rows),
                error_count=len(exc.errors),
                errors=exc.errors,
            )

        self._finish_committed(batch, rows)
        return ImportOutcome(
            batch=batch,
            success=True,
            row_count=len(rows),
            error_count=0,
            errors=[],
        )

    def _validate_document(
        self,
        definition: ImportDefinition,
        document: CsvDocument,
    ) -> tuple[list[ImportRow], list[ImportRowError]]:
        errors: list[ImportRowError] = list(document.errors)
        if errors:
            return [], errors

        for header in definition.missing_columns(document.headers):
            errors.append(
                ImportRowError(
                    row=1,
                    column=header,
                    message="Required column is missing from the header row.",
                )
            )
        for header in definition.unknown_columns(document.headers):
            errors.append(
                ImportRowError(
                    row=1,
                    column=header,
                    message="Column is not defined for this import.",
                )
            )
        if errors:
            return [], errors

        valid_rows: list[ImportRow] = []
        for csv_row in document.rows:
            parsed, row_errors = definition.validate_row(self._to_import_row(csv_row))
            if row_errors:
                errors.extend(row_errors)
            else:
                valid_rows.append(parsed)
        return valid_rows, errors

    @staticmethod
    def _to_import_row(csv_row: CsvRow) -> ImportRow:
        return ImportRow(row_number=csv_row.row_number, values=csv_row.values, parsed={})

    def _run_handlers(
        self,
        definition: ImportDefinition,
        mode: ImportMode,
        rows: list[ImportRow],
    ) -> None:
        context = ImportContext(
            session=self._session,
            actor=self._actor,
            mode=mode,
            definition=definition,
        )
        errors: list[ImportRowError] = []
        handler = definition.handler
        if handler is None:
            raise ImportDefinitionError(f"Import definition {definition.key!r} has no row handler.")
        outer = self._session.begin_nested()
        for row in rows:
            row_savepoint = self._session.begin_nested()
            try:
                handler(row, context)
            except ImportCommandError as exc:
                row_savepoint.rollback()
                errors.append(
                    ImportRowError(
                        row=row.row_number,
                        column=exc.column,
                        message=exc.message,
                    )
                )
            except Exception as exc:
                row_savepoint.rollback()
                errors.append(
                    ImportRowError(
                        row=row.row_number,
                        column="",
                        message=f"Import command failed: {exc}",
                    )
                )
            else:
                row_savepoint.commit()
        if errors:
            outer.rollback()
            raise ImportValidationError(errors)
        outer.commit()

    def _finish_failed(
        self,
        batch: ImportBatch,
        errors: list[ImportRowError],
        row_count: int,
        valid_row_count: int,
    ) -> None:
        batch.status = "FAILED"
        batch.row_count = row_count
        batch.valid_row_count = valid_row_count
        batch.error_count = len(errors)
        batch.errors = [error.as_dict() for error in errors]
        batch.finished_at = datetime.now(UTC)
        AuditService(self._session).record(
            actor=self._actor,
            action="import.batch.failed",
            entity_type="IMPORT_BATCH",
            entity_id=str(batch.id),
            source_document_type="IMPORT_BATCH",
            source_document_id=str(batch.id),
            before={"status": "VALIDATING"},
            after={"status": "FAILED", "error_count": len(errors)},
            request_id=self._request_id,
        )
        OutboxService(self._session).add(
            event_type="import.batch.failed",
            aggregate_type="IMPORT_BATCH",
            aggregate_id=str(batch.id),
            payload={
                "batch_id": str(batch.id),
                "definition_key": batch.definition_key,
                "checksum": batch.checksum,
                "error_count": len(errors),
            },
        )
        self._session.flush()

    def _finish_committed(self, batch: ImportBatch, rows: list[ImportRow]) -> None:
        batch.status = "COMMITTED"
        batch.row_count = len(rows)
        batch.valid_row_count = len(rows)
        batch.error_count = 0
        batch.errors = []
        batch.finished_at = datetime.now(UTC)
        batch.summary = {"imported_rows": len(rows)}
        AuditService(self._session).record(
            actor=self._actor,
            action="import.batch.committed",
            entity_type="IMPORT_BATCH",
            entity_id=str(batch.id),
            source_document_type="IMPORT_BATCH",
            source_document_id=str(batch.id),
            before={"status": "VALIDATING"},
            after={"status": "COMMITTED", "imported_rows": len(rows)},
            request_id=self._request_id,
        )
        OutboxService(self._session).add(
            event_type="import.batch.committed",
            aggregate_type="IMPORT_BATCH",
            aggregate_id=str(batch.id),
            payload={
                "batch_id": str(batch.id),
                "definition_key": batch.definition_key,
                "checksum": batch.checksum,
                "row_count": len(rows),
            },
        )
        self._session.flush()
