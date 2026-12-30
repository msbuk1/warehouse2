"""Load sessions, validation, commit, discard and expiry (DL-01, DL-05, DL-06).

A :class:`LoadSession` is owner-scoped with independent file children. Each
file pins its mapping, ordered recipes and resolved aliases; any edit bumps
the file revision and invalidates validation. Validation never writes
business rows (dry run writes only session/job workflow state). Commit
rebuilds the execution plan per file in dependency order, compares
checksums, locks targets through the definition's ``find_existing`` hook in
stable natural-key order, rechecks permissions, then calls owning row
handlers through the same savepoint discipline as the legacy batch service.
Raw uploads clear on commit and discard; committed batches keep the
permanent evidence (checksums, load spec, approved plan, issues, changes).
"""

from __future__ import annotations

import contextlib
import hashlib
import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.errors import ConflictError, PermissionDeniedError, UnprocessableError
from app.domains.identity.context import ActorContext
from app.domains.platform.audit import AuditService, json_safe
from app.domains.platform.imports.batch_service import (
    ImportBatchInProgress,
    ensure_import_definitions_registered,
)
from app.domains.platform.imports.definition import (
    DEFAULT_IMPORT_REGISTRY,
    ImportContext,
    ImportDefinition,
    ImportDefinitionError,
    ImportDefinitionRegistry,
    ImportFileIssue,
    ImportMode,
    ImportRow,
)
from app.domains.platform.imports.errors import ImportCommandError
from app.domains.platform.imports.load_models import (
    ImportBatchChange,
    ImportCodeAlias,
    ImportDocumentResult,
    ImportMappingProfile,
    ImportOrderSource,
    ImportRowResult,
    LoadSession,
    LoadSessionFile,
)
from app.domains.platform.imports.loads.aliases import AliasResolver, is_placeholder
from app.domains.platform.imports.loads.cleanliness import compute_cleanliness
from app.domains.platform.imports.loads.issues import (
    LoadIssue,
    LoadIssueKind,
    issue_from_row_error,
    severity_for_kind,
)
from app.domains.platform.imports.loads.plans import (
    build_execution_plan,
    build_load_spec,
    canonical_json,
    plan_operation,
)
from app.domains.platform.imports.loads.plans import (
    load_spec_checksum as compute_load_spec_checksum,
)
from app.domains.platform.imports.loads.plans import (
    plan_checksum as compute_plan_checksum,
)
from app.domains.platform.imports.loads.profiling import profile_document
from app.domains.platform.imports.loads.recipes import LoadRow, apply_recipes
from app.domains.platform.imports.reader import CsvReader
from app.domains.platform.models import ImportBatch, Job
from app.domains.platform.outbox import OutboxService

SESSION_EXPIRY_DAYS = 7
COMMITTED_FILE_STATUSES = frozenset({"COMMITTED"})
FINAL_FILE_STATUSES = frozenset({"COMMITTED", "DISCARDED"})


class LoadSessionNotFound(LookupError):
    """No owner-scoped load session or file with that id."""


class LoadLimitExceeded(ValueError):
    """An upload, quota or file-count limit was exceeded (DL-01)."""


def _default_settings() -> Settings:
    try:
        return get_settings()
    except Exception:  # pragma: no cover - DB-free unit contexts
        return Settings(
            database_url="postgresql+psycopg://test:test@localhost:5432/warehouse2_test"
        )


def _set_batch_field(batch: ImportBatch, name: str, value: object) -> None:
    if name in ImportBatch.__table__.columns:
        setattr(batch, name, value)


def _values_equal(left: Any, right: Any) -> bool:
    if left == right:
        return True
    if isinstance(left, bool) or isinstance(right, bool):
        return False
    if left is None or right is None:
        return False
    try:
        from decimal import Decimal

        return Decimal(str(left)) == Decimal(str(right))
    except Exception:
        return bool(json_safe(left) == json_safe(right))


@dataclass
class _ValidationRun:
    issues: list[LoadIssue]
    cleanliness: dict[str, Any]
    column_profile: dict[str, Any]
    effective_mapping: dict[str, str]
    resolved_aliases: dict[str, Any]
    plan: dict[str, Any] | None
    plan_checksum: str | None
    parsed_by_source_row: dict[int, ImportRow]
    existing_by_source_row: dict[int, dict[str, Any] | None]
    present_fields: frozenset[str]
    valid_row_count: int
    document_row_count: int
    # Transactional (DL-07) extras; empty for master runs.
    is_transactional: bool = False
    file_scoped_error_count: int = 0
    document_issues: dict[str, list[LoadIssue]] = field(default_factory=dict)
    document_rows: dict[str, list[ImportRow]] = field(default_factory=dict)
    document_source_rows: dict[str, list[int]] = field(default_factory=dict)
    ungrouped_source_rows: list[int] = field(default_factory=list)


@dataclass
class CommitResult:
    """Outcome of a session commit (per-file atomic batches, DL-05)."""

    session: Any
    batches: list[ImportBatch] = field(default_factory=list)
    failed_file_id: uuid.UUID | None = None
    blocked_file_ids: list[uuid.UUID] = field(default_factory=list)
    issues: list[dict[str, Any]] = field(default_factory=list)


class LoadSessionService:
    """Owner-scoped load-session lifecycle and validation pipeline."""

    def __init__(
        self,
        session: Session,
        *,
        registry: ImportDefinitionRegistry | None = None,
        actor: str = "api",
        actor_context: ActorContext | None = None,
        request_id: str | None = None,
        settings: Settings | None = None,
    ) -> None:
        self._session = session
        if registry is None or registry is DEFAULT_IMPORT_REGISTRY:
            ensure_import_definitions_registered()
        self._registry = registry or DEFAULT_IMPORT_REGISTRY
        self._actor = actor
        self._actor_context = actor_context
        self._request_id = request_id
        self._settings = settings or _default_settings()

    # -- permissions -----------------------------------------------------

    def _has_permission(self, scope: str) -> bool:
        if self._actor_context is not None:
            return self._actor_context.has_permission(scope)
        return False

    def _permission_checker(self) -> Any:
        return self._has_permission

    def _require_permission(self, permission: str | None) -> None:
        if permission and not self._has_permission(permission):
            raise PermissionDeniedError(
                "You do not have permission to perform this action.",
                details={"required_scope": permission},
            )

    # -- session/file access ----------------------------------------------

    def create_session(self) -> Any:
        load_session = LoadSession(owner=self._actor, status="DRAFT")
        self._session.add(load_session)
        self._session.flush()
        return load_session

    def get_session(self, session_id: uuid.UUID, *, lock: bool = False) -> Any:
        statement = select(LoadSession).where(
            LoadSession.id == session_id,
            LoadSession.owner == self._actor,
        )
        if lock:
            statement = statement.with_for_update()
        load_session = self._session.execute(statement).scalar_one_or_none()
        if load_session is None:
            raise LoadSessionNotFound("Load session not found.")
        return load_session

    def list_sessions(self) -> list[Any]:
        return list(
            self._session.execute(
                select(LoadSession)
                .where(LoadSession.owner == self._actor)
                .order_by(LoadSession.updated_at.desc(), LoadSession.id)
            )
            .scalars()
            .all()
        )

    def list_files(self, session_id: uuid.UUID) -> list[Any]:
        self.get_session(session_id)
        return self._files_of(session_id)

    def _files_of(self, session_id: uuid.UUID) -> list[Any]:
        return list(
            self._session.execute(
                select(LoadSessionFile)
                .where(LoadSessionFile.session_id == session_id)
                .order_by(LoadSessionFile.position, LoadSessionFile.id)
            )
            .scalars()
            .all()
        )

    def get_file(self, session_id: uuid.UUID, file_id: uuid.UUID) -> Any:
        self.get_session(session_id)
        load_file = self._session.execute(
            select(LoadSessionFile).where(
                LoadSessionFile.id == file_id,
                LoadSessionFile.session_id == session_id,
            )
        ).scalar_one_or_none()
        if load_file is None:
            raise LoadSessionNotFound("Load session file not found.")
        return load_file

    def _touch(self, load_file: Any) -> None:
        now = datetime.now(UTC)
        load_file.last_touched_at = now
        load_session = self._session.get(LoadSession, load_file.session_id)
        if load_session is not None:
            load_session.updated_at = now

    # -- upload ------------------------------------------------------------

    def _live_bytes(self, *, owner_only: bool) -> int:
        conditions = [
            LoadSessionFile.raw_content.is_not(None),
            LoadSessionFile.status.not_in(FINAL_FILE_STATUSES),
        ]
        statement = (
            select(func.coalesce(func.sum(func.length(LoadSessionFile.raw_content)), 0))
            .join(LoadSession, LoadSession.id == LoadSessionFile.session_id)
            .where(*conditions)
        )
        if owner_only:
            statement = statement.where(LoadSession.owner == self._actor)
        return int(self._session.execute(statement).scalar_one() or 0)

    def add_file(
        self,
        session_id: uuid.UUID,
        *,
        definition_key: str,
        mode: ImportMode,
        file_name: str,
        chunks: Iterable[bytes],
        all_or_nothing: bool = False,
    ) -> Any:
        definition = self._registry.get(definition_key)
        if definition is None:
            raise ImportDefinitionError(f"Unknown import definition {definition_key!r}.")
        load_session = self.get_session(session_id)
        self._require_permission(definition.view_permission)
        existing = [f for f in self._files_of(session_id) if f.status != "DISCARDED"]
        if len(existing) >= self._settings.import_max_files_per_session:
            raise LoadLimitExceeded(
                f"A load session holds at most {self._settings.import_max_files_per_session} files."
            )

        content = bytearray()
        for chunk in chunks:
            if not chunk:
                continue
            content.extend(chunk)
            if len(content) > self._settings.import_max_upload_bytes:
                raise LoadLimitExceeded(
                    f"Upload exceeds the {self._settings.import_max_upload_bytes} byte limit."
                )
        raw = bytes(content)
        if self._live_bytes(owner_only=True) + len(raw) > (
            self._settings.import_max_live_bytes_per_user
        ):
            raise LoadLimitExceeded("Live upload quota per user would be exceeded.")
        if self._live_bytes(owner_only=False) + len(raw) > (
            self._settings.import_max_live_bytes_per_company
        ):
            raise LoadLimitExceeded("Live upload quota per company would be exceeded.")

        # DL-07: transactional files default to partial commits; the
        # all_or_nothing option is part of the pinned load spec. MASTER
        # files ignore the flag and keep the stage 1 default (True).
        options = {
            "mode": mode.value,
            "all_or_nothing": all_or_nothing if definition.is_transactional else True,
        }
        spec = build_load_spec(
            definition=definition,
            mapping={},
            recipes=[],
            resolved_aliases={},
            options=options,
        )
        load_file = LoadSessionFile(
            session_id=load_session.id,
            definition_key=definition_key,
            mode=mode.value,
            position=(max((f.position for f in existing), default=-1) + 1),
            file_name=file_name[:255] or "upload.csv",
            raw_content=raw,
            source_checksum=hashlib.sha256(raw).hexdigest(),
            load_spec_checksum=compute_load_spec_checksum(spec),
            load_spec=spec,
            mapping={},
            recipes=[],
            resolved_aliases={},
            column_profile={},
            cleanliness={},
            issues=[],
            execution_plan=None,
            plan_checksum=None,
            revision=1,
            status="UPLOADED",
            valid_row_count=0,
            error_count=0,
            warning_count=0,
            skip_count=0,
            import_batch_id=None,
            job_id=None,
            last_touched_at=datetime.now(UTC),
        )
        self._session.add(load_file)
        self._session.flush()
        return load_file

    # -- profile / mapping pinning -----------------------------------------

    def _read_document(self, load_file: Any) -> Any:
        return CsvReader(
            max_rows=self._settings.import_max_rows_per_file,
            max_columns=self._settings.import_max_columns_per_file,
            max_cells=self._settings.import_max_cells_per_file,
            max_cell_chars=self._settings.import_max_cell_chars,
        ).read(load_file.raw_content or b"")

    def profile_file(self, session_id: uuid.UUID, file_id: uuid.UUID) -> dict[str, Any]:
        load_file = self.get_file(session_id, file_id)
        definition = self._registry.require(load_file.definition_key)
        self._require_permission(definition.view_permission)
        if load_file.raw_content is None:
            raise UnprocessableError("The uploaded file content is no longer available.")
        profile = profile_document(self._read_document(load_file))
        load_file.column_profile = profile
        if load_file.status == "UPLOADED":
            load_file.status = "PROFILED"
        self._touch(load_file)
        self._session.flush()
        return profile

    def _options_of(self, load_file: Any) -> dict[str, Any]:
        spec = load_file.load_spec or {}
        options = dict(spec.get("options") or {})
        options.setdefault("mode", load_file.mode)
        if "all_or_nothing" not in options:
            registered = self._registry.get(str(load_file.definition_key))
            options["all_or_nothing"] = not (registered is not None and registered.is_transactional)
        return options

    def _repin_load_spec(self, load_file: Any, definition: ImportDefinition) -> None:
        spec = build_load_spec(
            definition=definition,
            mapping=dict(load_file.mapping or {}),
            recipes=list(load_file.recipes or []),
            resolved_aliases=dict(load_file.resolved_aliases or {}),
            options=self._options_of(load_file),
        )
        load_file.load_spec = spec
        load_file.load_spec_checksum = compute_load_spec_checksum(spec)

    def _invalidate(self, load_file: Any) -> None:
        load_file.revision = int(load_file.revision or 1) + 1
        load_file.status = "PROFILED" if load_file.column_profile else "UPLOADED"
        load_file.execution_plan = None
        load_file.plan_checksum = None
        load_file.issues = []
        load_file.valid_row_count = 0
        load_file.error_count = 0
        load_file.warning_count = 0
        load_file.skip_count = 0

    def set_mapping(
        self,
        session_id: uuid.UUID,
        file_id: uuid.UUID,
        *,
        mapping: Mapping[str, Any] | None = None,
        recipes: Sequence[Any] | None = None,
        options: Mapping[str, Any] | None = None,
        resolved_aliases: Mapping[str, Any] | None = None,
        profile_id: uuid.UUID | None = None,
    ) -> Any:
        load_file = self.get_file(session_id, file_id)
        definition = self._registry.require(load_file.definition_key)
        self._require_permission(definition.view_permission)
        if load_file.status == "COMMITTED":
            raise ConflictError("A committed load file cannot be edited.")
        if profile_id is not None:
            profile = self._session.get(ImportMappingProfile, profile_id)
            if profile is None:
                raise LoadSessionNotFound("Mapping profile not found.")
            if profile.definition_key != load_file.definition_key:
                raise UnprocessableError(
                    "The mapping profile belongs to a different import definition."
                )
            load_file.mapping_profile_id = profile.id
            load_file.mapping = dict(profile.mapping or {})
            load_file.recipes = list(profile.recipes or [])
        else:
            if mapping is not None:
                load_file.mapping = {str(k): v for k, v in dict(mapping).items()}
            if recipes is not None:
                load_file.recipes = [dict(r) if isinstance(r, Mapping) else r for r in recipes]
        if options is not None:
            merged = self._options_of(load_file)
            merged.update(dict(options))
            load_file.load_spec = {
                **(load_file.load_spec or {}),
                "options": merged,
            }
        load_file.resolved_aliases = dict(resolved_aliases) if resolved_aliases is not None else {}
        self._invalidate(load_file)
        self._repin_load_spec(load_file, definition)
        load_file.cleanliness = self._cleanliness_only(load_file, definition)
        self._touch(load_file)
        self._session.flush()
        return load_file

    def _build_resolver(self, load_file: Any | None = None) -> AliasResolver:
        rows = self._session.execute(
            select(ImportCodeAlias.domain, ImportCodeAlias.alias, ImportCodeAlias.canonical)
        ).all()
        db_aliases = [(str(d), str(a), str(c)) for d, a, c in rows]
        if load_file is not None:
            for key, canonical in dict(load_file.resolved_aliases or {}).items():
                if ":" in str(key):
                    domain, alias = str(key).split(":", 1)
                    db_aliases.append((domain, alias, str(canonical)))
        return AliasResolver(db_aliases)

    def _map_rows(
        self, load_file: Any, definition: ImportDefinition, document: Any
    ) -> tuple[dict[str, str], list[LoadRow], list[LoadIssue]]:
        issues: list[LoadIssue] = []
        pinned = {str(k): str(v) for k, v in dict(load_file.mapping or {}).items()}
        headers = list(document.headers)
        effective: dict[str, str] = {}
        if pinned:
            for source, target in pinned.items():
                if source not in headers:
                    issues.append(
                        LoadIssue(
                            kind=LoadIssueKind.INVALID_VALUE,
                            source_row=1,
                            field=source,
                            message=f"Mapped source column {source!r} is not in the file.",
                            target_entity=definition.key,
                            stage="mapping",
                        )
                    )
                    continue
                effective[source] = target
        else:
            effective = {h: h for h in headers if h in definition.column_names}
        for target in sorted(set(effective.values())):
            if target not in definition.column_names:
                issues.append(
                    LoadIssue(
                        kind=LoadIssueKind.INVALID_VALUE,
                        source_row=1,
                        field=target,
                        message=f"Mapped column {target!r} is not defined for this import.",
                        target_entity=definition.key,
                        stage="mapping",
                    )
                )
        mapped: list[LoadRow] = []
        known = set(definition.column_names)
        for csv_row in document.rows:
            values = {
                target: csv_row.values[source]
                for source, target in effective.items()
                if target in known and source in csv_row.values
            }
            mapped.append(LoadRow(source_row=csv_row.row_number, values=values))
        return effective, mapped, issues

    def _cleanliness_only(self, load_file: Any, definition: ImportDefinition) -> dict[str, Any]:
        if load_file.raw_content is None:
            return {}
        try:
            document = self._read_document(load_file)
            _, mapped, _ = self._map_rows(load_file, definition, document)
            resolver = self._build_resolver(load_file)
            present = frozenset(
                target
                for target in dict(load_file.mapping or {}).values()
                if str(target) in definition.column_names
            ) or frozenset(definition.column_names)
            return compute_cleanliness(
                mapped,
                definition=definition,
                present_fields=present,
                alias_checker=lambda value, field: resolver.is_alias_spelling(
                    value, domain=definition.key, field=field
                ),
            )
        except Exception:
            return {}

    # -- validation pipeline -------------------------------------------------

    def _parent_exists(
        self,
        parent_definition_key: str,
        parent_key: tuple[Any, ...],
        planned_keys: Mapping[str, set[str]],
    ) -> bool:
        if canonical_json(list(parent_key)) in planned_keys.get(parent_definition_key, set()):
            return True
        parent = self._registry.get(parent_definition_key)
        if parent is None or not parent.is_plannable:
            return parent is not None
        synthetic = {
            column: value
            for column, value in zip(parent.effective_key_columns, parent_key, strict=False)
        }
        try:
            return parent.find_existing_values(self._session, synthetic) is not None
        except Exception:
            return False

    def _missing_parent_outcome(
        self,
        *,
        definition: ImportDefinition,
        issues: list[LoadIssue],
        operations: list[dict[str, Any]],
        source_row: int,
        key: tuple[Any, ...],
        references: Mapping[str, Any],
        missing_parent: tuple[str, tuple[Any, ...]],
        in_migration_set: bool,
    ) -> bool:
        """Record skip/error for a missing parent; True when skipped (DL-05)."""

        parent_def, parent_value = missing_parent
        rendered_parent = [json_safe(p) for p in parent_value]
        if in_migration_set:
            issues.append(
                LoadIssue(
                    kind=LoadIssueKind.PARENT_MISSING_SKIPPED,
                    source_row=source_row,
                    field=parent_def,
                    before=rendered_parent,
                    message=f"Parent {parent_def} {rendered_parent!r} is missing; row skipped.",
                    target_entity=definition.key,
                    stage="validation",
                )
            )
            operations.append(
                plan_operation(
                    source_row=source_row,
                    operation="skip",
                    natural_key=key,
                    references=references,
                )
            )
            return True
        issues.append(
            LoadIssue(
                kind=LoadIssueKind.UNKNOWN_REFERENCE,
                source_row=source_row,
                field=parent_def,
                before=rendered_parent,
                message=f"Parent {parent_def} {rendered_parent!r} does not exist.",
                target_entity=definition.key,
                stage="validation",
            )
        )
        return False

    def _transactional_validation(
        self,
        *,
        load_file: Any,
        definition: ImportDefinition,
        mode: ImportMode,
        issues: list[LoadIssue],
        cleanliness: dict[str, Any],
        column_profile: dict[str, Any],
        effective_mapping: dict[str, str],
        resolver: AliasResolver,
        used_aliases: dict[tuple[str, str], str],
        present_fields: frozenset[str],
        candidate_by_source_row: dict[int, ImportRow],
        parsed_by_source_row: dict[int, ImportRow],
        document_row_count: int,
    ) -> _ValidationRun:
        """Group rows into documents and plan each one (DL-07).

        Document-scoped errors (typed row errors, ``group_key_of`` blanks
        and ``validate_document``/``validate_file`` findings tied to a
        grouped row) never block validation completing: the file status is
        ``VALIDATED`` unless a file-scoped error exists, and the execution
        plan is still built so commit can skip only the bad documents.
        """

        group_rows: dict[str, list[int]] = {}
        group_of_row: dict[int, str] = {}
        ungrouped: list[int] = []
        group_field = definition.document_group_column or ""
        for source_row in sorted(candidate_by_source_row):
            candidate = candidate_by_source_row[source_row]
            try:
                group_key = definition.group_key_for(self._session, candidate)
            except Exception as exc:
                issues.append(
                    LoadIssue(
                        kind=LoadIssueKind.INVALID_VALUE,
                        source_row=source_row,
                        field=group_field,
                        message=str(exc),
                        target_entity=definition.key,
                        stage="validation",
                    )
                )
                ungrouped.append(source_row)
                continue
            if group_key is None or not str(group_key).strip():
                issues.append(
                    LoadIssue(
                        kind=LoadIssueKind.MISSING_REQUIRED,
                        source_row=source_row,
                        field=group_field,
                        message="Document group reference is blank; row cannot be grouped.",
                        target_entity=definition.key,
                        stage="validation",
                    )
                )
                ungrouped.append(source_row)
                continue
            key = str(group_key)
            group_rows.setdefault(key, []).append(source_row)
            group_of_row[source_row] = key

        ordered_groups = sorted(group_rows, key=lambda g: min(group_rows[g]))

        def _normalise(raw_issue: Any, *, fallback_row: int | None) -> LoadIssue:
            if isinstance(raw_issue, LoadIssue):
                return raw_issue
            if isinstance(raw_issue, ImportFileIssue):
                return LoadIssue(
                    kind=LoadIssueKind(str(raw_issue.kind)),
                    source_row=raw_issue.source_row
                    if raw_issue.source_row is not None
                    else fallback_row,
                    field=raw_issue.field,
                    message=raw_issue.message,
                    before=raw_issue.before,
                    target_entity=definition.key,
                    stage="validation",
                )
            if isinstance(raw_issue, Mapping):
                return LoadIssue(
                    kind=LoadIssueKind(str(raw_issue.get("kind", "INVALID_VALUE"))),
                    source_row=raw_issue.get("source_row", fallback_row),
                    field=str(raw_issue.get("field", "")),
                    message=str(raw_issue.get("message", "")),
                    before=raw_issue.get("before"),
                    target_entity=definition.key,
                    stage=str(raw_issue.get("stage", "validation")),
                )
            return LoadIssue(
                kind=LoadIssueKind.INVALID_VALUE,
                source_row=fallback_row,
                field="",
                message=str(raw_issue),
                target_entity=definition.key,
                stage="validation",
            )

        document_rows: dict[str, list[ImportRow]] = {}
        documents_plan: list[dict[str, Any]] = []
        for group_key in ordered_groups:
            rows = [
                parsed_by_source_row[source_row]
                for source_row in sorted(group_rows[group_key])
                if source_row in parsed_by_source_row
            ]
            document_rows[group_key] = rows
            first_row = min(group_rows[group_key])
            try:
                for raw_issue in definition.validate_document_rows(self._session, rows):
                    issues.append(_normalise(raw_issue, fallback_row=first_row))
            except Exception as exc:
                issues.append(
                    LoadIssue(
                        kind=LoadIssueKind.INVALID_VALUE,
                        source_row=first_row,
                        field="",
                        message=str(exc),
                        target_entity=definition.key,
                        stage="validation",
                    )
                )
            operations: list[dict[str, Any]] = []
            if rows:
                try:
                    operations = [
                        json_safe(dict(operation))
                        for operation in definition.plan_document_rows(self._session, rows)
                    ]
                except Exception as exc:
                    issues.append(
                        LoadIssue(
                            kind=LoadIssueKind.INVALID_VALUE,
                            source_row=first_row,
                            field="",
                            message=str(exc),
                            target_entity=definition.key,
                            stage="validation",
                        )
                    )
            documents_plan.append(
                {
                    "group_key": group_key,
                    "source_rows": sorted(group_rows[group_key]),
                    "operations": operations,
                }
            )

        if definition.validate_file is not None:
            try:
                file_rows = [parsed_by_source_row[k] for k in sorted(parsed_by_source_row)]
                for raw_issue in definition.validate_file(self._session, file_rows, mode.value):
                    issues.append(_normalise(raw_issue, fallback_row=None))
            except Exception as exc:
                issues.append(
                    LoadIssue(
                        kind=LoadIssueKind.INVALID_VALUE,
                        source_row=None,
                        field="",
                        message=str(exc),
                        target_entity=definition.key,
                        stage="validation",
                    )
                )

        document_issues: dict[str, list[LoadIssue]] = {g: [] for g in ordered_groups}
        for issue in issues:
            if issue.source_row is not None and issue.source_row in group_of_row:
                document_issues[group_of_row[issue.source_row]].append(issue)

        grouped_or_ungrouped = set(group_of_row) | set(ungrouped)
        file_scoped_errors = [
            issue
            for issue in issues
            if issue.severity == "error" and issue.source_row not in grouped_or_ungrouped
        ]
        plan: dict[str, Any] | None = None
        checksum: str | None = None
        if not file_scoped_errors:
            plan = build_execution_plan(
                definition_key=definition.key,
                mode=mode.value,
                operations=[],
                documents=documents_plan,
            )
            checksum = compute_plan_checksum(plan)
        return _ValidationRun(
            issues=issues,
            cleanliness=cleanliness,
            column_profile=column_profile,
            effective_mapping=effective_mapping,
            resolved_aliases=resolver.snapshot(used_aliases),
            plan=plan,
            plan_checksum=checksum,
            parsed_by_source_row=parsed_by_source_row,
            existing_by_source_row={},
            present_fields=present_fields,
            valid_row_count=len(parsed_by_source_row),
            document_row_count=document_row_count,
            is_transactional=True,
            file_scoped_error_count=len(file_scoped_errors),
            document_issues=document_issues,
            document_rows=document_rows,
            document_source_rows={g: sorted(group_rows[g]) for g in ordered_groups},
            ungrouped_source_rows=sorted(ungrouped),
        )

    def _run_validation(
        self,
        load_file: Any,
        definition: ImportDefinition,
        *,
        planned_keys: Mapping[str, set[str]],
        in_migration_set: bool,
    ) -> _ValidationRun:
        mode = ImportMode(load_file.mode)
        issues: list[LoadIssue] = []
        if definition.create_only and mode is not ImportMode.CREATE:
            issues.append(
                LoadIssue(
                    kind=LoadIssueKind.MODE_NOT_ALLOWED,
                    source_row=None,
                    field="",
                    message=(
                        f"{definition.label} is create-only; {mode.value} mode is not allowed."
                    ),
                    target_entity=definition.key,
                    stage="validation",
                )
            )
        if load_file.raw_content is None:
            issues.append(
                LoadIssue(
                    kind=LoadIssueKind.INVALID_VALUE,
                    source_row=1,
                    field="",
                    message="The uploaded file content is no longer available.",
                    target_entity=definition.key,
                    stage="validation",
                )
            )
            return _ValidationRun(
                issues=issues,
                cleanliness={},
                column_profile=dict(load_file.column_profile or {}),
                effective_mapping={},
                resolved_aliases=dict(load_file.resolved_aliases or {}),
                plan=None,
                plan_checksum=None,
                parsed_by_source_row={},
                existing_by_source_row={},
                present_fields=frozenset(),
                valid_row_count=0,
                document_row_count=0,
            )

        document = self._read_document(load_file)
        column_profile = profile_document(document) if document.headers else {}
        issues.extend(
            issue_from_row_error(error, target_entity=definition.key, stage="parse")
            for error in document.errors
        )
        effective_mapping, mapped_rows, mapping_issues = self._map_rows(
            load_file, definition, document
        )
        issues.extend(mapping_issues)
        present_fields = frozenset(
            target for target in effective_mapping.values() if target in definition.column_names
        )

        if mode is ImportMode.CREATE:
            for column in definition.column_names:
                if column not in present_fields:
                    issues.append(
                        LoadIssue(
                            kind=LoadIssueKind.MISSING_REQUIRED,
                            source_row=1,
                            field=column,
                            message="Create files need the full template column.",
                            target_entity=definition.key,
                            stage="mapping",
                        )
                    )
        else:
            for column in definition.effective_key_columns:
                if column not in present_fields:
                    issues.append(
                        LoadIssue(
                            kind=LoadIssueKind.MISSING_REQUIRED,
                            source_row=1,
                            field=column,
                            message="Update and upsert files need the natural key column.",
                            target_entity=definition.key,
                            stage="mapping",
                        )
                    )

        resolver = self._build_resolver(load_file)
        cleanliness = compute_cleanliness(
            mapped_rows,
            definition=definition,
            present_fields=present_fields,
            alias_checker=lambda value, field: resolver.is_alias_spelling(
                value, domain=definition.key, field=field
            ),
        )

        try:
            rows, recipe_issues = apply_recipes(
                mapped_rows,
                list(load_file.recipes or []),
                target_entity=definition.key,
                resolver=resolver,
            )
            issues.extend(recipe_issues)
        except ValueError as exc:
            issues.append(
                LoadIssue(
                    kind=LoadIssueKind.INVALID_VALUE,
                    source_row=None,
                    field="",
                    message=str(exc),
                    target_entity=definition.key,
                    stage="recipes",
                )
            )
            rows = mapped_rows

        # Alias resolution (after recipes; recipe alias ops double-report
        # nothing because canonical values resolve to themselves).
        used_aliases: dict[tuple[str, str], str] = {}
        for row in rows:
            for field_name in list(row.values):
                value = row.values[field_name]
                if isinstance(value, str) and is_placeholder(value):
                    row.values[field_name] = ""
                    continue
                canonical = resolver.canonical_for(
                    value if isinstance(value, str) else "",
                    domain=definition.key,
                    field=field_name,
                )
                if canonical is not None and isinstance(value, str) and canonical != value.strip():
                    scope = definition.key
                    if resolver.canonical_for(value, domain=definition.key) != canonical:
                        scope = (
                            "global"
                            if resolver.canonical_for(value, domain="global") == canonical
                            else field_name
                        )
                    used_aliases[(scope, value.strip().upper())] = canonical
                    _, alias_issue = resolver.resolve(
                        value,
                        domain=definition.key,
                        field=field_name,
                        source_row=row.source_row,
                        target_entity=definition.key,
                    )
                    if alias_issue is not None:
                        issues.append(alias_issue)
                    row.values[field_name] = canonical

        # Typed validation per definition (subset aware, DL-06).
        parsed_by_source_row: dict[int, ImportRow] = {}
        # Best-effort parsed rows including typed-invalid ones (DL-07):
        # document grouping needs a row even when a field failed to parse.
        candidate_by_source_row: dict[int, ImportRow] = {}
        invalid_source_rows: set[int] = set()
        for row in rows:
            string_values = {
                str(k): (v if isinstance(v, str) else "" if v is None else str(v))
                for k, v in row.values.items()
            }
            parsed_row, row_errors = definition.validate_row(
                ImportRow(row_number=row.source_row, values=string_values, parsed={}),
                present_fields=present_fields,
            )
            candidate_by_source_row[row.source_row] = parsed_row
            if row_errors:
                invalid_source_rows.add(row.source_row)
                issues.extend(
                    issue_from_row_error(error, target_entity=definition.key)
                    for error in row_errors
                )
            else:
                parsed_by_source_row[row.source_row] = parsed_row

        # Transactional loads (DL-07) group rows into documents instead of
        # master natural-key operations; see _transactional_validation.
        if definition.is_transactional:
            return self._transactional_validation(
                load_file=load_file,
                definition=definition,
                mode=mode,
                issues=issues,
                cleanliness=cleanliness,
                column_profile=column_profile,
                effective_mapping=effective_mapping,
                resolver=resolver,
                used_aliases=used_aliases,
                present_fields=present_fields,
                candidate_by_source_row=candidate_by_source_row,
                parsed_by_source_row=parsed_by_source_row,
                document_row_count=len(document.rows),
            )

        # Duplicate natural keys after cleansing (DL-06): every row sharing
        # a surviving key is reported.
        key_groups: dict[str, list[int]] = {}
        key_by_source_row: dict[int, tuple[Any, ...]] = {}
        for source_row, parsed_row in parsed_by_source_row.items():
            try:
                key = definition.natural_key_of(parsed_row.parsed)
            except Exception as exc:
                issues.append(
                    LoadIssue(
                        kind=LoadIssueKind.INVALID_VALUE,
                        source_row=source_row,
                        field="",
                        message=str(exc),
                        target_entity=definition.key,
                        stage="validation",
                    )
                )
                invalid_source_rows.add(source_row)
                continue
            key_by_source_row[source_row] = key
            key_groups.setdefault(canonical_json(list(key)), []).append(source_row)
        for group in key_groups.values():
            if len(group) > 1:
                for source_row in group:
                    invalid_source_rows.add(source_row)
                    issues.append(
                        LoadIssue(
                            kind=LoadIssueKind.DUPLICATE_KEY,
                            source_row=source_row,
                            field=",".join(definition.effective_key_columns),
                            before=[json_safe(p) for p in key_by_source_row[source_row]],
                            message="Duplicate natural key in this file.",
                            target_entity=definition.key,
                            stage="validation",
                        )
                    )
        for source_row in invalid_source_rows:
            parsed_by_source_row.pop(source_row, None)

        # Plan operations.
        operations: list[dict[str, Any]] = []
        existing_by_source_row: dict[int, dict[str, Any] | None] = {}
        for source_row in sorted(parsed_by_source_row):
            parsed_row = parsed_by_source_row[source_row]
            key = key_by_source_row.get(source_row, definition.natural_key_of(parsed_row.parsed))
            existing: dict[str, Any] | None = None
            if definition.is_plannable:
                try:
                    existing = definition.find_existing_values(self._session, parsed_row.parsed)
                except Exception as exc:
                    issues.append(
                        LoadIssue(
                            kind=LoadIssueKind.INVALID_VALUE,
                            source_row=source_row,
                            field="",
                            message=str(exc),
                            target_entity=definition.key,
                            stage="validation",
                        )
                    )
                    continue
            existing_by_source_row[source_row] = existing
            expected_version = None
            existing_values: dict[str, Any] = {}
            if existing is not None:
                existing_values = dict(existing)
                expected_version = existing_values.pop("__version__", None)

            missing_parent: tuple[str, tuple[Any, ...]] | None = None
            parent_refs = definition.parent_references(parsed_row.parsed)
            for parent_key_def, parent_key in parent_refs:
                if not self._parent_exists(parent_key_def, parent_key, planned_keys):
                    missing_parent = (parent_key_def, parent_key)
                    break
            references: dict[str, Any] = {}
            for parent_key_def, parent_key in parent_refs:
                references.setdefault(parent_key_def, []).append([json_safe(p) for p in parent_key])

            if not definition.is_plannable:
                if mode is ImportMode.UPSERT:
                    issues.append(
                        LoadIssue(
                            kind=LoadIssueKind.MODE_NOT_ALLOWED,
                            source_row=source_row,
                            field="",
                            message="UPSERT needs a plannable definition (find_existing).",
                            target_entity=definition.key,
                            stage="validation",
                        )
                    )
                    continue
                operations.append(
                    plan_operation(
                        source_row=source_row,
                        operation="create" if mode is ImportMode.CREATE else "update",
                        natural_key=key,
                        values=dict(parsed_row.parsed),
                        references=references,
                    )
                )
                continue

            if mode is ImportMode.CREATE:
                if missing_parent is not None:
                    self._missing_parent_outcome(
                        definition=definition,
                        issues=issues,
                        operations=operations,
                        source_row=source_row,
                        key=key,
                        references=references,
                        missing_parent=missing_parent,
                        in_migration_set=in_migration_set,
                    )
                elif existing is not None:
                    issues.append(
                        LoadIssue(
                            kind=LoadIssueKind.CREATE_CONFLICT,
                            source_row=source_row,
                            field=",".join(definition.effective_key_columns),
                            before=[json_safe(p) for p in key],
                            message="A record with this natural key already exists.",
                            target_entity=definition.key,
                            stage="validation",
                        )
                    )
                else:
                    operations.append(
                        plan_operation(
                            source_row=source_row,
                            operation="create",
                            natural_key=key,
                            values=dict(parsed_row.parsed),
                            references=references,
                        )
                    )
            elif mode is ImportMode.UPDATE:
                if existing is None:
                    if missing_parent is not None and self._missing_parent_outcome(
                        definition=definition,
                        issues=issues,
                        operations=operations,
                        source_row=source_row,
                        key=key,
                        references=references,
                        missing_parent=missing_parent,
                        in_migration_set=in_migration_set,
                    ):
                        continue
                    if missing_parent is None:
                        issues.append(
                            LoadIssue(
                                kind=LoadIssueKind.UPDATE_NOT_FOUND,
                                source_row=source_row,
                                field=",".join(definition.effective_key_columns),
                                before=[json_safe(p) for p in key],
                                message="No record with this natural key exists to update.",
                                target_entity=definition.key,
                                stage="validation",
                            )
                        )
                else:
                    operations.append(
                        self._update_operation(
                            definition=definition,
                            source_row=source_row,
                            key=key,
                            parsed=parsed_row.parsed,
                            existing_values=existing_values,
                            expected_version=expected_version,
                            references=references,
                            present_fields=present_fields,
                        )
                    )
            else:  # UPSERT
                if existing is None:
                    if missing_parent is not None:
                        self._missing_parent_outcome(
                            definition=definition,
                            issues=issues,
                            operations=operations,
                            source_row=source_row,
                            key=key,
                            references=references,
                            missing_parent=missing_parent,
                            in_migration_set=in_migration_set,
                        )
                    else:
                        operations.append(
                            plan_operation(
                                source_row=source_row,
                                operation="create",
                                natural_key=key,
                                values=dict(parsed_row.parsed),
                                references=references,
                            )
                        )
                else:
                    operations.append(
                        self._update_operation(
                            definition=definition,
                            source_row=source_row,
                            key=key,
                            parsed=parsed_row.parsed,
                            existing_values=existing_values,
                            expected_version=expected_version,
                            references=references,
                            present_fields=present_fields,
                        )
                    )

        # Whole-file definition hook (DL-06, price lists): rules spanning
        # rows that per-row hooks cannot express. Consulted here so both
        # validation and commit plan-rebuilds see the same findings.
        if definition.validate_file is not None:
            try:
                file_rows = [parsed_by_source_row[k] for k in sorted(parsed_by_source_row)]
                for file_issue in definition.validate_file(self._session, file_rows, mode.value):
                    issues.append(
                        LoadIssue(
                            kind=LoadIssueKind(str(file_issue.kind)),
                            source_row=file_issue.source_row,
                            field=file_issue.field,
                            message=file_issue.message,
                            before=file_issue.before,
                            target_entity=definition.key,
                            stage="validation",
                        )
                    )
            except Exception as exc:
                issues.append(
                    LoadIssue(
                        kind=LoadIssueKind.INVALID_VALUE,
                        source_row=None,
                        field="",
                        message=str(exc),
                        target_entity=definition.key,
                        stage="validation",
                    )
                )
        if definition.order_operations is not None:
            try:
                operations = definition.order_operations(list(operations), parsed_by_source_row)
            except Exception as exc:
                issues.append(
                    LoadIssue(
                        kind=LoadIssueKind.INVALID_VALUE,
                        source_row=None,
                        field="",
                        message=str(exc),
                        target_entity=definition.key,
                        stage="validation",
                    )
                )

        has_errors = any(severity_for_kind(i.kind) == "error" for i in issues)
        plan: dict[str, Any] | None = None
        checksum: str | None = None
        if not has_errors:
            plan = build_execution_plan(
                definition_key=definition.key,
                mode=mode.value,
                operations=operations,
            )
            checksum = compute_plan_checksum(plan)
        return _ValidationRun(
            issues=issues,
            cleanliness=cleanliness,
            column_profile=column_profile,
            effective_mapping=effective_mapping,
            resolved_aliases=resolver.snapshot(used_aliases),
            plan=plan,
            plan_checksum=checksum,
            parsed_by_source_row=parsed_by_source_row,
            existing_by_source_row=existing_by_source_row,
            present_fields=present_fields,
            valid_row_count=len(parsed_by_source_row),
            document_row_count=len(document.rows),
        )

    def _update_operation(
        self,
        *,
        definition: ImportDefinition,
        source_row: int,
        key: tuple[Any, ...],
        parsed: Mapping[str, Any],
        existing_values: dict[str, Any],
        expected_version: Any,
        references: Mapping[str, Any],
        present_fields: frozenset[str],
    ) -> dict[str, Any]:
        before: dict[str, Any] = {}
        after: dict[str, Any] = {}
        for name in definition.mutable_field_names:
            if name not in present_fields:
                continue
            after_value = parsed.get(name)
            before_value = existing_values.get(name)
            if not _values_equal(before_value, after_value):
                before[name] = before_value
                after[name] = after_value
        if not after:
            return plan_operation(
                source_row=source_row,
                operation="skip",
                natural_key=key,
                values={},
                before={},
                after={},
                references=references,
                expected_version=expected_version,
            )
        return plan_operation(
            source_row=source_row,
            operation="update",
            natural_key=key,
            values=dict(after),
            before=before,
            after=after,
            references=references,
            expected_version=expected_version,
        )

    def _persist_validation(self, load_file: Any, run: _ValidationRun) -> None:
        issues = run.issues
        cap = self._settings.import_max_issues_per_file
        if len(issues) > cap:
            overflow = LoadIssue(
                kind=LoadIssueKind.LIMIT_EXCEEDED,
                source_row=None,
                field="",
                message=(
                    f"Issue limit of {cap} exceeded ({len(issues)} findings); "
                    "validation failed without truncating silently."
                ),
                target_entity=load_file.definition_key,
                stage="validation",
            )
            issues = [*issues[: max(0, cap - 1)], overflow]
            run.plan = None
            run.plan_checksum = None
        load_file.column_profile = run.column_profile
        load_file.cleanliness = run.cleanliness
        load_file.mapping = run.effective_mapping
        load_file.resolved_aliases = run.resolved_aliases
        spec = build_load_spec(
            definition=self._registry.require(load_file.definition_key),
            mapping=run.effective_mapping,
            recipes=list(load_file.recipes or []),
            resolved_aliases=run.resolved_aliases,
            options=self._options_of(load_file),
        )
        load_file.load_spec = spec
        load_file.load_spec_checksum = compute_load_spec_checksum(spec)
        load_file.issues = [issue.as_dict() for issue in issues]
        load_file.execution_plan = run.plan
        load_file.plan_checksum = run.plan_checksum
        load_file.valid_row_count = run.valid_row_count
        load_file.error_count = sum(1 for i in issues if severity_for_kind(i.kind) == "error")
        load_file.warning_count = sum(1 for i in issues if severity_for_kind(i.kind) == "warning")
        load_file.skip_count = sum(
            1
            for run_op in (run.plan or {}).get("operations") or []
            if run_op.get("operation") == "skip"
        )
        if run.is_transactional:
            # DL-07: document-scoped errors skip only their document at
            # commit; only file-scoped errors fail validation.
            load_file.status = "FAILED" if run.file_scoped_error_count else "VALIDATED"
        else:
            load_file.status = "FAILED" if load_file.error_count else "VALIDATED"
        self._touch(load_file)
        self._session.flush()

    def collect_planned_keys(self, session_id: uuid.UUID) -> dict[str, set[str]]:
        """Natural keys planned by earlier validated/committed files."""

        self.get_session(session_id)
        return self._planned_keys(session_id)

    def _planned_keys(self, session_id: uuid.UUID) -> dict[str, set[str]]:
        planned: dict[str, set[str]] = {}
        for other in self._files_of(session_id):
            if other.status not in {"VALIDATED", "COMMITTED"}:
                continue
            plan = other.execution_plan or {}
            for operation in plan.get("operations") or []:
                if operation.get("operation") == "create":
                    planned.setdefault(other.definition_key, set()).add(
                        canonical_json(list(operation.get("natural_key") or []))
                    )
        return planned

    def validate_file(
        self,
        session_id: uuid.UUID,
        file_id: uuid.UUID,
        *,
        planned_keys: Mapping[str, set[str]] | None = None,
        in_migration_set: bool | None = None,
    ) -> Any:
        load_file = self.get_file(session_id, file_id)
        definition = self._registry.require(load_file.definition_key)
        self._require_permission(definition.view_permission)
        if planned_keys is None:
            planned_keys = self.collect_planned_keys(session_id)
        if in_migration_set is None:
            in_migration_set = (
                len([f for f in self._files_of(session_id) if f.status != "DISCARDED"]) > 1
            )
        run = self._run_validation(
            load_file,
            definition,
            planned_keys=planned_keys,
            in_migration_set=in_migration_set,
        )
        self._persist_validation(load_file, run)
        return load_file

    def needs_async_validation(self, load_file: Any) -> bool:
        if load_file.raw_content is None:
            return False
        limit = self._settings.import_sync_row_limit
        document = CsvReader(max_rows=limit + 1).read(load_file.raw_content)
        return len(document.rows) > limit or any(
            "row limit" in error.message for error in document.errors
        )

    def count_rows(self, load_file: Any) -> int:
        if load_file.raw_content is None:
            return 0
        document = CsvReader(max_rows=self._settings.import_max_rows_per_file + 1).read(
            load_file.raw_content
        )
        return len(document.rows)

    # -- commit ---------------------------------------------------------------

    def _ordered_files(self, session_id: uuid.UUID) -> list[Any]:
        order = {d.key: index for index, d in enumerate(self._registry.order())}
        files = self._files_of(session_id)
        return sorted(
            files,
            key=lambda f: (order.get(f.definition_key, len(order)), f.position, str(f.id)),
        )

    def _link_replayed_batch(self, load_file: Any, batch: ImportBatch) -> None:
        """Link a replayed batch to this file (X-29).

        ``load_session_file.import_batch_id`` is a plain, non-unique foreign
        key (migration ``20261230_0079``), so every replaying file links to
        the original batch and several session files may hold the same link;
        the batch identity itself is the replay record.
        """

        load_file.import_batch_id = batch.id

    def _find_existing_batch(self, load_file: Any) -> ImportBatch | None:
        conditions = [
            ImportBatch.definition_key == load_file.definition_key,
            ImportBatch.mode == load_file.mode,
            ImportBatch.checksum == load_file.source_checksum,
            ImportBatch.dry_run.is_(False),
        ]
        if "load_spec_checksum" in ImportBatch.__table__.columns:
            conditions.append(
                ImportBatch.__table__.columns["load_spec_checksum"] == load_file.load_spec_checksum
            )
        return self._session.execute(select(ImportBatch).where(*conditions)).scalar_one_or_none()

    def _fail_file(
        self,
        load_file: Any,
        issues: list[LoadIssue],
        *,
        run: _ValidationRun | None = None,
    ) -> None:
        combined = [
            LoadIssue(
                kind=LoadIssueKind(str(payload.get("kind", "INVALID_VALUE"))),
                source_row=payload.get("source_row"),
                field=str(payload.get("field", "")),
                message=str(payload.get("message", "")),
                before=payload.get("before"),
                after=payload.get("after"),
                target_entity=str(payload.get("target_entity", "")),
                stage=str(payload.get("stage", "")),
            )
            for payload in (load_file.issues or [])
        ]
        combined.extend(issues)
        cap = self._settings.import_max_issues_per_file
        if len(combined) > cap:
            combined = combined[:cap]
        load_file.issues = [issue.as_dict() for issue in combined]
        load_file.error_count = sum(1 for i in combined if severity_for_kind(i.kind) == "error")
        load_file.warning_count = sum(1 for i in combined if severity_for_kind(i.kind) == "warning")
        load_file.status = "FAILED"
        load_file.execution_plan = None
        load_file.plan_checksum = None
        if run is not None:
            load_file.cleanliness = run.cleanliness
        self._touch(load_file)
        self._session.flush()

    # -- transactional commit (DL-07) ---------------------------------------

    def _persist_tx_document(
        self,
        batch: ImportBatch,
        definition: ImportDefinition,
        *,
        group_key: str,
        source_rows: list[int],
        outcome: str,
        issues: list[LoadIssue],
        document_type: str | None = None,
        document_id: uuid.UUID | None = None,
        document_number: str | None = None,
    ) -> Any:
        doc_result = ImportDocumentResult(
            batch_id=batch.id,
            definition_key=definition.key,
            document_group_key=group_key,
            document_type=document_type,
            document_id=document_id,
            document_number=document_number,
            outcome=outcome,
            issues=[issue.as_dict() for issue in issues],
        )
        self._session.add(doc_result)
        self._session.flush()
        for source_row in source_rows:
            self._session.add(
                ImportRowResult(
                    batch_id=batch.id,
                    document_result_id=doc_result.id,
                    document_group_key=group_key,
                    source_row=source_row,
                    outcome=outcome,
                    issues=[issue.as_dict() for issue in issues if issue.source_row == source_row],
                )
            )
        self._session.flush()
        return doc_result

    def _execute_tx_document(
        self,
        batch: ImportBatch,
        definition: ImportDefinition,
        *,
        group_key: str,
        valid_rows: list[ImportRow],
        source_rows: list[int],
        doc_issues: list[LoadIssue],
        context: ImportContext,
    ) -> Any:
        """Execute one document and persist its results (DL-07).

        Runs inside the caller's savepoint: the domain write, document and
        row results and any order-source row commit or roll back together.
        """

        document_type, document_id, document_number = definition.execute_document_rows(
            self._session, valid_rows, context
        )
        non_error_issues = [issue for issue in doc_issues if issue.severity != "error"]
        doc_result = self._persist_tx_document(
            batch,
            definition,
            group_key=group_key,
            source_rows=source_rows,
            outcome="COMMITTED",
            issues=non_error_issues,
            document_type=document_type,
            document_id=document_id,
            document_number=document_number,
        )
        order_ids = definition.order_source_ids(document_type, document_id)
        if order_ids is not None:
            sales_order_id, purchase_order_id = order_ids
            self._session.add(
                ImportOrderSource(
                    order_definition_key=definition.key,
                    normalised_source_reference=group_key,
                    sales_order_id=sales_order_id,
                    purchase_order_id=purchase_order_id,
                    import_batch_id=batch.id,
                )
            )
            self._session.flush()
        return doc_result

    def _tx_context(
        self,
        load_file: Any,
        definition: ImportDefinition,
        run: _ValidationRun,
        batch: ImportBatch,
    ) -> ImportContext:
        try:
            effective_mode = ImportMode(load_file.mode)
        except ValueError:  # pragma: no cover - mode is CHECK-constrained
            effective_mode = ImportMode.CREATE
        return ImportContext(
            session=self._session,
            actor=self._actor,
            mode=effective_mode,
            definition=definition,
            present_fields=run.present_fields,
            permission_checker=self._permission_checker(),
            batch_id=batch.id,
            request_id=self._request_id,
        )

    def _finish_tx_batch(
        self,
        load_file: Any,
        definition: ImportDefinition,
        batch: ImportBatch,
        *,
        run: _ValidationRun,
        all_or_nothing: bool,
    ) -> None:
        """Mark a transactional batch COMMITTED from persisted results."""

        self._session.flush()
        doc_results = list(
            self._session.execute(
                select(ImportDocumentResult)
                .where(ImportDocumentResult.batch_id == batch.id)
                .order_by(ImportDocumentResult.document_group_key, ImportDocumentResult.id)
            )
            .scalars()
            .all()
        )
        row_results = list(
            self._session.execute(
                select(ImportRowResult)
                .where(ImportRowResult.batch_id == batch.id)
                .order_by(ImportRowResult.source_row)
            )
            .scalars()
            .all()
        )
        rows_by_document: dict[Any, list[Any]] = {}
        for row_result in row_results:
            rows_by_document.setdefault(row_result.document_result_id, []).append(row_result)
        documents_summary: list[dict[str, Any]] = []
        for doc_result in doc_results:
            documents_summary.append(
                {
                    "group_key": doc_result.document_group_key,
                    "outcome": doc_result.outcome,
                    "document_type": doc_result.document_type,
                    "document_id": (
                        str(doc_result.document_id) if doc_result.document_id is not None else None
                    ),
                    "document_number": doc_result.document_number,
                    "source_rows": sorted(
                        row.source_row for row in rows_by_document.get(doc_result.id, [])
                    ),
                    "issues": list(doc_result.issues or []),
                    "reversal_outcome": doc_result.reversal_outcome,
                }
            )
        documents_summary.sort(key=lambda entry: min(entry["source_rows"], default=0))
        committed_documents = sum(1 for doc in doc_results if doc.outcome == "COMMITTED")
        skipped_documents = sum(1 for doc in doc_results if doc.outcome == "SKIPPED")
        failed_documents = sum(1 for doc in doc_results if doc.outcome == "FAILED")
        committed_rows = sum(1 for row in row_results if row.outcome == "COMMITTED")
        skipped_rows = sum(1 for row in row_results if row.outcome == "SKIPPED")
        failed_rows = sum(1 for row in row_results if row.outcome == "FAILED")
        all_issues: list[dict[str, Any]] = []
        for doc in doc_results:
            all_issues.extend(dict(issue) for issue in (doc.issues or []))
        error_count = sum(1 for issue in all_issues if issue.get("severity") == "error")
        batch.status = "COMMITTED"
        batch.row_count = len(row_results)
        batch.valid_row_count = committed_rows
        batch.error_count = error_count
        batch.errors = []
        batch.summary = {
            "documents": documents_summary,
            "documents_committed": committed_documents,
            "documents_skipped": skipped_documents,
            "documents_failed": failed_documents,
            "rows_committed": committed_rows,
            "rows_skipped": skipped_rows,
            "rows_failed": failed_rows,
            "imported_rows": committed_rows,
            "all_or_nothing": all_or_nothing,
            "warning_count": load_file.warning_count,
            "issues": all_issues,
            "cleanliness": load_file.cleanliness,
        }
        batch.finished_at = datetime.now(UTC)
        AuditService(self._session).record(
            actor=self._actor,
            action="import.batch.committed",
            entity_type="IMPORT_BATCH",
            entity_id=str(batch.id),
            source_document_type="IMPORT_BATCH",
            source_document_id=str(batch.id),
            before={"status": "VALIDATING"},
            after={
                "status": "COMMITTED",
                "documents_committed": committed_documents,
                "documents_skipped": skipped_documents,
                "documents_failed": failed_documents,
                "imported_rows": committed_rows,
            },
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
                "load_spec_checksum": load_file.load_spec_checksum,
                "row_count": committed_rows,
            },
        )
        load_file.import_batch_id = batch.id
        load_file.status = "COMMITTED"
        load_file.raw_content = None
        self._touch(load_file)
        self._session.flush()

    def _commit_transactional_file(
        self,
        load_file: Any,
        definition: ImportDefinition,
        *,
        run: _ValidationRun,
        stored_plan: dict[str, Any] | None,
        stored_checksum: str | None,
    ) -> tuple[str, ImportBatch | None]:
        """Commit one transactional file document by document (DL-07).

        Returns ``("committed", batch)`` or ``("failed", None)``. Partial
        mode (the default) skips invalid or plan-changed documents and
        commits the rest under one COMMITTED batch whose summary is rebuilt
        from the persisted document/row results. All-or-nothing mode
        rejects the whole file before any write when any document is
        invalid or changed, and otherwise runs every document in one outer
        transaction.
        """

        all_or_nothing = bool(self._options_of(load_file).get("all_or_nothing", False))

        # Permission recheck: transactional definitions declare their
        # create/posting permission in create_permission (DL-07).
        required_permission = definition.create_permission
        if required_permission is None and load_file.mode != "CREATE":
            required_permission = definition.edit_permission
        if required_permission and not self._has_permission(required_permission):
            self._fail_file(
                load_file,
                [
                    LoadIssue(
                        kind=LoadIssueKind.INVALID_VALUE,
                        source_row=None,
                        field="",
                        message=f"Missing permission for commit: {required_permission}.",
                        target_entity=definition.key,
                        stage="commit",
                    )
                ],
                run=run,
            )
            return "failed", None

        current_source = hashlib.sha256(load_file.raw_content or b"").hexdigest()
        if current_source != load_file.source_checksum:
            self._fail_file(
                load_file,
                [
                    LoadIssue(
                        kind=LoadIssueKind.PLAN_MISMATCH,
                        source_row=None,
                        field="",
                        message="Source checksum changed since validation.",
                        target_entity=definition.key,
                        stage="commit",
                    )
                ],
                run=run,
            )
            return "failed", None

        approved_plan: dict[str, Any] = (
            stored_plan
            if stored_plan is not None and stored_checksum is not None
            else (run.plan or {})
        )
        approved_documents: dict[str, dict[str, Any]] = {
            str(doc.get("group_key")): dict(doc)
            for doc in (approved_plan.get("documents") or [])
            if isinstance(doc, Mapping)
        }
        current_documents: dict[str, dict[str, Any]] = {
            str(doc.get("group_key")): dict(doc)
            for doc in ((run.plan or {}).get("documents") or [])
            if isinstance(doc, Mapping)
        }
        mismatched_groups: set[str] = set()
        for group_key, approved_doc in approved_documents.items():
            current_doc = current_documents.get(group_key)
            if current_doc is None or canonical_json(
                list(approved_doc.get("operations") or [])
            ) != canonical_json(list(current_doc.get("operations") or [])):
                mismatched_groups.add(group_key)

        ungrouped_issues = [
            issue
            for issue in run.issues
            if issue.source_row in run.ungrouped_source_rows and issue.severity == "error"
        ]

        if all_or_nothing:
            rejection_issues: list[LoadIssue] = []
            for group_key in run.document_source_rows:
                rejection_issues.extend(
                    issue
                    for issue in run.document_issues.get(group_key, [])
                    if issue.severity == "error"
                )
                if group_key in mismatched_groups:
                    group_rows = run.document_source_rows[group_key]
                    rejection_issues.append(
                        LoadIssue(
                            kind=LoadIssueKind.PLAN_MISMATCH,
                            source_row=group_rows[0] if group_rows else None,
                            field=definition.document_group_column or "",
                            message=(
                                "Execution plan changed since validation; "
                                "all-or-nothing commit rejected."
                            ),
                            target_entity=definition.key,
                            stage="commit",
                        )
                    )
            rejection_issues.extend(ungrouped_issues)
            if rejection_issues:
                self._fail_file(load_file, rejection_issues, run=run)
                return "failed", None

        batch = ImportBatch(
            definition_key=definition.key,
            mode=load_file.mode,
            file_name=load_file.file_name,
            checksum=load_file.source_checksum,
            dry_run=False,
            status="VALIDATING",
            actor=self._actor,
        )
        _set_batch_field(batch, "load_spec_checksum", load_file.load_spec_checksum)
        _set_batch_field(batch, "definition_version", definition.version)
        _set_batch_field(batch, "load_spec", load_file.load_spec)
        _set_batch_field(batch, "approved_plan", approved_plan)
        _set_batch_field(
            batch,
            "approved_plan_checksum",
            stored_checksum if stored_checksum is not None else run.plan_checksum,
        )
        try:
            with self._session.begin_nested():
                self._session.add(batch)
                self._session.flush()
        except IntegrityError:
            existing_after_race = self._find_existing_batch(load_file)
            if existing_after_race is not None and existing_after_race.status == "COMMITTED":
                self._link_replayed_batch(load_file, existing_after_race)
                load_file.status = "COMMITTED"
                load_file.raw_content = None
                self._touch(load_file)
                self._session.flush()
                return "committed", existing_after_race
            raise ImportBatchInProgress(
                "The same import file is already being processed."
            ) from None

        context = self._tx_context(load_file, definition, run, batch)

        if all_or_nothing:
            outer = self._session.begin_nested()
            failure: LoadIssue | None = None
            try:
                for group_key, source_rows in run.document_source_rows.items():
                    self._execute_tx_document(
                        batch,
                        definition,
                        group_key=group_key,
                        valid_rows=run.document_rows.get(group_key, []),
                        source_rows=source_rows,
                        doc_issues=run.document_issues.get(group_key, []),
                        context=context,
                    )
            except IntegrityError:
                outer.rollback()
                failure = LoadIssue(
                    kind=LoadIssueKind.ORDER_SOURCE_EXISTS,
                    source_row=None,
                    field=definition.document_group_column or "",
                    message="An order source reference already exists.",
                    target_entity=definition.key,
                    stage="commit",
                )
            except Exception as exc:
                outer.rollback()
                failure = LoadIssue(
                    kind=LoadIssueKind.INVALID_VALUE,
                    source_row=None,
                    field="",
                    message=f"Import command failed: {exc}",
                    target_entity=definition.key,
                    stage="commit",
                )
            else:
                outer.commit()
            if failure is not None:
                batch.status = "FAILED"
                batch.row_count = run.document_row_count
                batch.valid_row_count = 0
                batch.error_count = 1
                batch.errors = [failure.as_row_error().as_dict()]
                batch.summary = {"issues": [failure.as_dict()]}
                batch.finished_at = datetime.now(UTC)
                AuditService(self._session).record(
                    actor=self._actor,
                    action="import.batch.failed",
                    entity_type="IMPORT_BATCH",
                    entity_id=str(batch.id),
                    source_document_type="IMPORT_BATCH",
                    source_document_id=str(batch.id),
                    before={"status": "VALIDATING"},
                    after={"status": "FAILED", "error_count": 1},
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
                        "load_spec_checksum": load_file.load_spec_checksum,
                        "error_count": 1,
                    },
                )
                self._session.flush()
                self._fail_file(load_file, [failure], run=run)
                return "failed", None
            self._finish_tx_batch(load_file, definition, batch, run=run, all_or_nothing=True)
            return "committed", batch

        # Partial mode: each document commits or skips independently.
        for group_key, source_rows in run.document_source_rows.items():
            doc_issues = list(run.document_issues.get(group_key, []))
            error_issues = [issue for issue in doc_issues if issue.severity == "error"]
            if error_issues:
                self._persist_tx_document(
                    batch,
                    definition,
                    group_key=group_key,
                    source_rows=source_rows,
                    outcome="SKIPPED",
                    issues=doc_issues,
                )
                continue
            if group_key in mismatched_groups:
                mismatch_issue = LoadIssue(
                    kind=LoadIssueKind.PLAN_MISMATCH,
                    source_row=source_rows[0] if source_rows else None,
                    field=definition.document_group_column or "",
                    message=("Execution plan changed since validation; document skipped."),
                    target_entity=definition.key,
                    stage="commit",
                )
                self._persist_tx_document(
                    batch,
                    definition,
                    group_key=group_key,
                    source_rows=source_rows,
                    outcome="SKIPPED",
                    issues=[*doc_issues, mismatch_issue],
                )
                continue
            existing_result = self._session.execute(
                select(ImportDocumentResult).where(
                    ImportDocumentResult.batch_id == batch.id,
                    ImportDocumentResult.document_group_key == group_key,
                )
            ).scalar_one_or_none()
            if existing_result is not None and existing_result.outcome == "COMMITTED":
                continue  # retry safety: a persisted commit is never re-run
            savepoint = self._session.begin_nested()
            try:
                self._execute_tx_document(
                    batch,
                    definition,
                    group_key=group_key,
                    valid_rows=run.document_rows.get(group_key, []),
                    source_rows=source_rows,
                    doc_issues=doc_issues,
                    context=context,
                )
            except IntegrityError:
                savepoint.rollback()
                conflict_issue = LoadIssue(
                    kind=LoadIssueKind.ORDER_SOURCE_EXISTS,
                    source_row=source_rows[0] if source_rows else None,
                    field=definition.document_group_column or "",
                    message="An order source reference already exists.",
                    target_entity=definition.key,
                    stage="commit",
                )
                self._persist_tx_document(
                    batch,
                    definition,
                    group_key=group_key,
                    source_rows=source_rows,
                    outcome="SKIPPED",
                    issues=[*doc_issues, conflict_issue],
                )
            except Exception as exc:
                savepoint.rollback()
                failure_issue = LoadIssue(
                    kind=LoadIssueKind.INVALID_VALUE,
                    source_row=source_rows[0] if source_rows else None,
                    field=exc.column if isinstance(exc, ImportCommandError) else "",
                    message=exc.message
                    if isinstance(exc, ImportCommandError)
                    else f"Import command failed: {exc}",
                    target_entity=definition.key,
                    stage="commit",
                )
                self._persist_tx_document(
                    batch,
                    definition,
                    group_key=group_key,
                    source_rows=source_rows,
                    outcome="SKIPPED",
                    issues=[*doc_issues, failure_issue],
                )
            else:
                savepoint.commit()

        for source_row in run.ungrouped_source_rows:
            self._session.add(
                ImportRowResult(
                    batch_id=batch.id,
                    document_result_id=None,
                    document_group_key=None,
                    source_row=source_row,
                    outcome="SKIPPED",
                    issues=[
                        issue.as_dict() for issue in run.issues if issue.source_row == source_row
                    ],
                )
            )
            self._session.flush()

        self._finish_tx_batch(load_file, definition, batch, run=run, all_or_nothing=False)
        return "committed", batch

    def commit_session(self, session_id: uuid.UUID) -> CommitResult:
        load_session = self.get_session(session_id, lock=True)
        files = self._ordered_files(session_id)
        # Session-level reads need every file's view permission up front.
        for load_file in files:
            if load_file.status == "DISCARDED":
                continue
            definition = self._registry.get(load_file.definition_key)
            if definition is not None:
                self._require_permission(definition.view_permission)

        result = CommitResult(session=load_session)
        planned_keys: dict[str, set[str]] = {}
        in_migration = len([f for f in files if f.status != "DISCARDED"]) > 1
        failed_index: int | None = None

        for index, load_file in enumerate(files):
            if load_file.status == "DISCARDED":
                continue
            refresh = self._session.get(LoadSessionFile, load_file.id)
            assert refresh is not None
            load_file = refresh
            if load_file.status == "COMMITTED":
                if load_file.import_batch_id is not None:
                    batch = self._session.get(ImportBatch, load_file.import_batch_id)
                    if batch is not None:
                        result.batches.append(batch)
                for operation in (load_file.execution_plan or {}).get("operations") or []:
                    if operation.get("operation") == "create":
                        planned_keys.setdefault(load_file.definition_key, set()).add(
                            canonical_json(list(operation.get("natural_key") or []))
                        )
                continue
            if failed_index is not None:  # pragma: no cover - loop breaks instead
                result.blocked_file_ids.append(load_file.id)
                continue

            definition = self._registry.get(load_file.definition_key)
            if definition is None:
                result.failed_file_id = load_file.id
                result.blocked_file_ids = [
                    f.id for f in files[index + 1 :] if f.status != "DISCARDED"
                ]
                failed_index = index
                break

            # The plan approved at validation time is the commit baseline;
            # a rebuild that differs from it rejects the whole batch (DL-06).
            stored_plan = load_file.execution_plan
            stored_checksum = load_file.plan_checksum
            run = self._run_validation(
                load_file,
                definition,
                planned_keys=planned_keys,
                in_migration_set=in_migration,
            )
            self._persist_validation(load_file, run)
            # Replay by two-checksum identity comes before existence checks
            # derived from the original batch's own writes (X-29): the same
            # file and load spec replay the original committed batch and
            # write nothing a second time. The load-spec checksum persisted
            # by the validation run above is the identity being compared.
            replay = self._find_existing_batch(load_file)
            if replay is not None:
                if replay.status in {"QUEUED", "VALIDATING"}:
                    raise ImportBatchInProgress("The same import file is already being processed.")
                if replay.status == "COMMITTED":
                    self._link_replayed_batch(load_file, replay)
                    load_file.status = "COMMITTED"
                    load_file.raw_content = None
                    self._touch(load_file)
                    self._session.flush()
                    result.batches.append(replay)
                    replay_plan = run.plan or getattr(replay, "approved_plan", None) or {}
                    for operation in replay_plan.get("operations") or []:
                        if operation.get("operation") == "create":
                            planned_keys.setdefault(load_file.definition_key, set()).add(
                                canonical_json(list(operation.get("natural_key") or []))
                            )
                    continue
            if load_file.status != "VALIDATED" or run.plan is None:
                result.failed_file_id = load_file.id
                result.issues = list(load_file.issues or [])
                result.blocked_file_ids = [
                    f.id for f in files[index + 1 :] if f.status != "DISCARDED"
                ]
                failed_index = index
                break

            # Transactional files (DL-07) commit per document; see
            # _commit_transactional_file. Replay above already linked any
            # identical committed batch, so its documents never re-execute.
            if definition.is_transactional:
                outcome, batch = self._commit_transactional_file(
                    load_file,
                    definition,
                    run=run,
                    stored_plan=stored_plan,
                    stored_checksum=stored_checksum,
                )
                if outcome == "committed" and batch is not None:
                    result.batches.append(batch)
                    continue
                result.failed_file_id = load_file.id
                result.issues = list(load_file.issues or [])
                result.blocked_file_ids = [
                    f.id for f in files[index + 1 :] if f.status != "DISCARDED"
                ]
                failed_index = index
                break

            # Action permissions from the approved operations (DL-01).
            required: set[str] = set()
            for operation in run.plan.get("operations") or []:
                if operation.get("operation") == "create" and definition.create_permission:
                    required.add(definition.create_permission)
                elif operation.get("operation") == "update" and definition.edit_permission:
                    required.add(definition.edit_permission)
            missing_permissions = [p for p in sorted(required) if not self._has_permission(p)]
            if missing_permissions:
                self._fail_file(
                    load_file,
                    [
                        LoadIssue(
                            kind=LoadIssueKind.INVALID_VALUE,
                            source_row=None,
                            field="",
                            message=(
                                "Missing permission(s) for commit: "
                                + ", ".join(missing_permissions)
                                + "."
                            ),
                            target_entity=definition.key,
                            stage="commit",
                        )
                    ],
                    run=run,
                )
                result.failed_file_id = load_file.id
                result.issues = list(load_file.issues or [])
                result.blocked_file_ids = [
                    f.id for f in files[index + 1 :] if f.status != "DISCARDED"
                ]
                failed_index = index
                break

            # Current-source / load-spec checksum recheck (DL-01).
            current_source = hashlib.sha256(load_file.raw_content or b"").hexdigest()
            if current_source != load_file.source_checksum:
                self._fail_file(
                    load_file,
                    [
                        LoadIssue(
                            kind=LoadIssueKind.PLAN_MISMATCH,
                            source_row=None,
                            field="",
                            message="Source checksum changed since validation.",
                            target_entity=definition.key,
                            stage="commit",
                        )
                    ],
                    run=run,
                )
                result.failed_file_id = load_file.id
                result.blocked_file_ids = [
                    f.id for f in files[index + 1 :] if f.status != "DISCARDED"
                ]
                failed_index = index
                break

            approved_plan: dict[str, Any] | None
            approved_checksum: str | None
            if stored_checksum is not None and stored_plan is not None:
                approved_plan = stored_plan
                approved_checksum = stored_checksum
            else:
                approved_plan = run.plan
                approved_checksum = run.plan_checksum
            rebuilt = self._run_validation(
                load_file,
                definition,
                planned_keys=planned_keys,
                in_migration_set=in_migration,
            )
            if rebuilt.plan_checksum != approved_checksum:
                self._persist_validation(load_file, rebuilt)
                self._fail_file(
                    load_file,
                    [
                        LoadIssue(
                            kind=LoadIssueKind.PLAN_MISMATCH,
                            source_row=None,
                            field="",
                            message=(
                                "Execution plan changed since validation; "
                                "the whole batch is rejected."
                            ),
                            target_entity=definition.key,
                            stage="commit",
                        )
                    ],
                    run=rebuilt,
                )
                result.failed_file_id = load_file.id
                result.issues = list(load_file.issues or [])
                result.blocked_file_ids = [
                    f.id for f in files[index + 1 :] if f.status != "DISCARDED"
                ]
                failed_index = index
                break
            run = rebuilt
            self._persist_validation(load_file, run)
            assert approved_plan is not None

            # Lock update targets in stable natural-key order via the hook.
            if definition.is_plannable:
                update_ops = [
                    op
                    for op in (approved_plan.get("operations") or [])
                    if op.get("operation") == "update"
                ]
                for operation in sorted(
                    update_ops, key=lambda op: canonical_json(list(op.get("natural_key") or []))
                ):
                    synthetic = {
                        column: value
                        for column, value in zip(
                            definition.effective_key_columns,
                            list(operation.get("natural_key") or []),
                            strict=False,
                        )
                    }
                    with contextlib.suppress(Exception):
                        definition.find_existing_values(self._session, synthetic)

            batch = ImportBatch(
                definition_key=definition.key,
                mode=load_file.mode,
                file_name=load_file.file_name,
                checksum=load_file.source_checksum,
                dry_run=False,
                status="VALIDATING",
                actor=self._actor,
            )
            _set_batch_field(batch, "load_spec_checksum", load_file.load_spec_checksum)
            _set_batch_field(batch, "definition_version", definition.version)
            _set_batch_field(batch, "load_spec", load_file.load_spec)
            _set_batch_field(batch, "approved_plan", approved_plan)
            _set_batch_field(batch, "approved_plan_checksum", approved_checksum)
            try:
                with self._session.begin_nested():
                    self._session.add(batch)
                    self._session.flush()
            except IntegrityError:
                existing_after_race = self._find_existing_batch(load_file)
                if existing_after_race is not None and existing_after_race.status == "COMMITTED":
                    self._link_replayed_batch(load_file, existing_after_race)
                    load_file.status = "COMMITTED"
                    load_file.raw_content = None
                    self._touch(load_file)
                    self._session.flush()
                    result.batches.append(existing_after_race)
                    continue
                raise ImportBatchInProgress(
                    "The same import file is already being processed."
                ) from None

            handler_issues: list[LoadIssue] = []
            executed = 0
            outer = self._session.begin_nested()
            try:
                for operation in approved_plan.get("operations") or []:
                    op_name = str(operation.get("operation"))
                    if op_name == "skip":
                        continue
                    source_row = int(operation.get("source_row") or 0)
                    parsed_row = run.parsed_by_source_row.get(source_row)
                    if parsed_row is None:
                        handler_issues.append(
                            LoadIssue(
                                kind=LoadIssueKind.INVALID_VALUE,
                                source_row=source_row,
                                field="",
                                message="Planned row is missing its parsed values.",
                                target_entity=definition.key,
                                stage="commit",
                            )
                        )
                        continue
                    if op_name == "update":
                        existing_values = dict(run.existing_by_source_row.get(source_row) or {})
                        existing_values.pop("__version__", None)
                        merged = {**existing_values, **parsed_row.parsed}
                        handler_row = ImportRow(
                            row_number=source_row,
                            values=dict(parsed_row.values),
                            parsed=dict(merged),
                        )
                        effective_mode = ImportMode.UPDATE
                    else:
                        handler_row = parsed_row
                        effective_mode = ImportMode.CREATE
                    context = ImportContext(
                        session=self._session,
                        actor=self._actor,
                        mode=effective_mode,
                        definition=definition,
                        present_fields=run.present_fields,
                        permission_checker=self._permission_checker(),
                    )
                    row_savepoint = self._session.begin_nested()
                    try:
                        handler = definition.handler
                        if handler is None:  # transactional files branch away earlier
                            raise ImportDefinitionError(
                                f"Import definition {definition.key!r} has no row handler."
                            )
                        handler(handler_row, context)
                    except ImportCommandError as exc:
                        row_savepoint.rollback()
                        handler_issues.append(
                            LoadIssue(
                                kind=LoadIssueKind.INVALID_VALUE,
                                source_row=source_row,
                                field=exc.column,
                                message=exc.message,
                                target_entity=definition.key,
                                stage="commit",
                            )
                        )
                    except Exception as exc:
                        row_savepoint.rollback()
                        handler_issues.append(
                            LoadIssue(
                                kind=LoadIssueKind.INVALID_VALUE,
                                source_row=source_row,
                                field="",
                                message=f"Import command failed: {exc}",
                                target_entity=definition.key,
                                stage="commit",
                            )
                        )
                    else:
                        row_savepoint.commit()
                        executed += 1
                if handler_issues:
                    outer.rollback()
                else:
                    outer.commit()
            except Exception:
                outer.rollback()
                raise

            if handler_issues:
                batch.status = "FAILED"
                batch.row_count = run.document_row_count
                batch.valid_row_count = run.valid_row_count
                batch.error_count = len(handler_issues)
                batch.errors = [issue.as_row_error().as_dict() for issue in handler_issues]
                batch.summary = {
                    "issues": [issue.as_dict() for issue in [*run.issues, *handler_issues]],
                }
                batch.finished_at = datetime.now(UTC)
                AuditService(self._session).record(
                    actor=self._actor,
                    action="import.batch.failed",
                    entity_type="IMPORT_BATCH",
                    entity_id=str(batch.id),
                    source_document_type="IMPORT_BATCH",
                    source_document_id=str(batch.id),
                    before={"status": "VALIDATING"},
                    after={"status": "FAILED", "error_count": len(handler_issues)},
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
                        "load_spec_checksum": load_file.load_spec_checksum,
                        "error_count": len(handler_issues),
                    },
                )
                self._session.flush()
                self._fail_file(load_file, handler_issues, run=run)
                result.failed_file_id = load_file.id
                result.issues = list(load_file.issues or [])
                result.blocked_file_ids = [
                    f.id for f in files[index + 1 :] if f.status != "DISCARDED"
                ]
                failed_index = index
                break

            created = sum(
                1 for op in approved_plan.get("operations") or [] if op.get("operation") == "create"
            )
            updated = sum(
                1 for op in approved_plan.get("operations") or [] if op.get("operation") == "update"
            )
            skipped = sum(
                1 for op in approved_plan.get("operations") or [] if op.get("operation") == "skip"
            )
            change_notes = [
                {
                    "source_row": op.get("source_row"),
                    "natural_key": op.get("natural_key"),
                    "field": field_name,
                    "before": (op.get("before") or {}).get(field_name),
                    "after": (op.get("after") or {}).get(field_name),
                }
                for op in approved_plan.get("operations") or []
                if op.get("operation") == "update"
                for field_name in (op.get("before") or {})
            ]
            batch.status = "COMMITTED"
            batch.row_count = len(approved_plan.get("operations") or [])
            batch.valid_row_count = run.valid_row_count
            batch.error_count = 0
            batch.errors = []
            batch.summary = {
                "imported_rows": executed,
                "created_rows": created,
                "updated_rows": updated,
                "skipped_rows": skipped,
                "warning_count": load_file.warning_count,
                "issues": list(load_file.issues or []),
                "change_notes": change_notes,
                "cleanliness": load_file.cleanliness,
            }
            batch.finished_at = datetime.now(UTC)
            if ImportBatchChange is not None:
                for operation in approved_plan.get("operations") or []:
                    if operation.get("operation") == "create":
                        for field_name, after_value in (operation.get("values") or {}).items():
                            self._session.add(
                                ImportBatchChange(
                                    batch_id=batch.id,
                                    definition_key=definition.key,
                                    natural_key=canonical_json(
                                        list(operation.get("natural_key") or [])
                                    ),
                                    field=str(field_name),
                                    before_value=None,
                                    after_value=after_value,
                                    source_row=int(operation.get("source_row") or 0),
                                )
                            )
                    elif operation.get("operation") == "update":
                        for field_name, before_value in (operation.get("before") or {}).items():
                            self._session.add(
                                ImportBatchChange(
                                    batch_id=batch.id,
                                    definition_key=definition.key,
                                    natural_key=canonical_json(
                                        list(operation.get("natural_key") or [])
                                    ),
                                    field=str(field_name),
                                    before_value=before_value,
                                    after_value=(operation.get("after") or {}).get(field_name),
                                    source_row=int(operation.get("source_row") or 0),
                                )
                            )
            AuditService(self._session).record(
                actor=self._actor,
                action="import.batch.committed",
                entity_type="IMPORT_BATCH",
                entity_id=str(batch.id),
                source_document_type="IMPORT_BATCH",
                source_document_id=str(batch.id),
                before={"status": "VALIDATING"},
                after={
                    "status": "COMMITTED",
                    "imported_rows": executed,
                    "created_rows": created,
                    "updated_rows": updated,
                },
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
                    "load_spec_checksum": load_file.load_spec_checksum,
                    "row_count": executed,
                },
            )
            load_file.import_batch_id = batch.id
            load_file.status = "COMMITTED"
            load_file.raw_content = None
            self._touch(load_file)
            self._session.flush()
            result.batches.append(batch)
            for operation in approved_plan.get("operations") or []:
                if operation.get("operation") == "create":
                    planned_keys.setdefault(load_file.definition_key, set()).add(
                        canonical_json(list(operation.get("natural_key") or []))
                    )

        remaining = [f for f in self._files_of(session_id) if f.status != "DISCARDED"]
        committed = [f for f in remaining if f.status == "COMMITTED"]
        if remaining and len(committed) == len(remaining):
            load_session.status = "COMMITTED"
        elif committed:
            load_session.status = "PARTIAL"
        self._session.flush()
        return result

    # -- discard / expiry -------------------------------------------------------

    def discard_file(self, session_id: uuid.UUID, file_id: uuid.UUID) -> Any:
        load_file = self.get_file(session_id, file_id)
        if load_file.status == "COMMITTED":
            raise ConflictError("A committed load file cannot be discarded.")
        load_file.raw_content = None
        load_file.status = "DISCARDED"
        self._touch(load_file)
        self._session.flush()
        return load_file

    def discard_session(self, session_id: uuid.UUID) -> Any:
        load_session = self.get_session(session_id)
        files = self._files_of(session_id)
        for load_file in files:
            if load_file.status == "COMMITTED":
                continue
            load_file.raw_content = None
            load_file.status = "DISCARDED"
            load_file.last_touched_at = datetime.now(UTC)
        committed = [f for f in files if f.status == "COMMITTED"]
        load_session.status = "PARTIAL" if committed else "DISCARDED"
        load_session.updated_at = datetime.now(UTC)
        self._session.flush()
        return load_session

    def purge_expired(self, *, now: datetime | None = None) -> int:
        """Delete uncommitted files untouched for seven days (DL-01)."""

        cutoff = (now or datetime.now(UTC)) - timedelta(days=SESSION_EXPIRY_DAYS)
        purged = 0
        files = list(
            self._session.execute(
                select(LoadSessionFile).where(
                    LoadSessionFile.status.not_in(FINAL_FILE_STATUSES),
                    LoadSessionFile.last_touched_at.is_not(None),
                    LoadSessionFile.last_touched_at < cutoff,
                )
            )
            .scalars()
            .all()
        )
        touched_sessions: set[uuid.UUID] = set()
        for load_file in files:
            touched_sessions.add(load_file.session_id)
            self._session.delete(load_file)
            purged += 1
        self._session.flush()
        for session_id in touched_sessions:
            remaining = self._files_of(session_id)
            load_session = self._session.get(LoadSession, session_id)
            if load_session is None:
                continue
            if not remaining and load_session.status != "COMMITTED":
                load_session.status = "EXPIRED"
            elif any(f.status == "COMMITTED" for f in remaining):
                load_session.status = "PARTIAL"
            load_session.updated_at = now or datetime.now(UTC)
        self._session.flush()
        return purged

    # -- worker validation --------------------------------------------------------

    def process_validation_job(self, job: Job) -> dict[str, Any]:
        """Validate the file linked to ``job``; stale revisions are discarded."""

        if job.status == "CANCELLED":
            return {"discarded": True, "reason": "cancelled"}
        load_file = self._session.execute(
            select(LoadSessionFile).where(LoadSessionFile.job_id == job.id)
        ).scalar_one_or_none()
        if load_file is None:
            return {"discarded": True, "reason": "file not found"}
        expected_revision = int(load_file.revision or 1)
        definition = self._registry.require(load_file.definition_key)
        session_id = load_file.session_id
        planned_keys = self._planned_keys(session_id)
        in_migration = len([f for f in self._files_of(session_id) if f.status != "DISCARDED"]) > 1
        load_file.status = "VALIDATING"
        self._session.flush()
        run = self._run_validation(
            load_file,
            definition,
            planned_keys=planned_keys,
            in_migration_set=in_migration,
        )
        if int(load_file.revision or 1) != expected_revision:
            return {"discarded": True, "reason": "stale revision"}
        self._persist_validation(load_file, run)
        return {
            "discarded": False,
            "file_id": str(load_file.id),
            "status": load_file.status,
            "error_count": load_file.error_count,
            "warning_count": load_file.warning_count,
        }

    # -- mapping profiles and aliases ---------------------------------------------

    def list_mapping_profiles(self, definition_key: str | None = None) -> list[Any]:
        statement = select(ImportMappingProfile).order_by(
            ImportMappingProfile.definition_key,
            ImportMappingProfile.source_system,
            ImportMappingProfile.name,
        )
        if definition_key:
            statement = statement.where(ImportMappingProfile.definition_key == definition_key)
        return list(self._session.execute(statement).scalars().all())

    def create_mapping_profile(
        self,
        *,
        definition_key: str,
        source_system: str,
        name: str,
        mapping: Mapping[str, Any],
        recipes: Sequence[Any],
    ) -> Any:
        profile = ImportMappingProfile(
            definition_key=definition_key,
            source_system=source_system,
            name=name,
            mapping=dict(mapping),
            recipes=[dict(r) if isinstance(r, Mapping) else r for r in recipes],
            created_by=self._actor,
            updated_by=self._actor,
        )
        self._session.add(profile)
        self._session.flush()
        AuditService(self._session).record(
            actor=self._actor,
            action="import.mapping_profile.created",
            entity_type="IMPORT_MAPPING_PROFILE",
            entity_id=str(profile.id),
            source_document_type="IMPORT_MAPPING_PROFILE",
            source_document_id=str(profile.id),
            after={
                "definition_key": definition_key,
                "source_system": source_system,
                "name": name,
                "mapping": dict(mapping),
                "recipes": list(recipes),
            },
            request_id=self._request_id,
        )
        return profile

    def update_mapping_profile(
        self,
        profile_id: uuid.UUID,
        *,
        mapping: Mapping[str, Any] | None = None,
        recipes: Sequence[Any] | None = None,
        name: str | None = None,
        source_system: str | None = None,
    ) -> Any:
        profile = self._session.get(ImportMappingProfile, profile_id)
        if profile is None:
            raise LoadSessionNotFound("Mapping profile not found.")
        before = {
            "source_system": profile.source_system,
            "name": profile.name,
            "mapping": profile.mapping,
            "recipes": profile.recipes,
        }
        if mapping is not None:
            profile.mapping = {str(k): v for k, v in dict(mapping).items()}
        if recipes is not None:
            profile.recipes = [dict(r) if isinstance(r, Mapping) else r for r in recipes]
        if name is not None:
            profile.name = name
        if source_system is not None:
            profile.source_system = source_system
        profile.updated_by = self._actor
        self._session.flush()
        AuditService(self._session).record(
            actor=self._actor,
            action="import.mapping_profile.updated",
            entity_type="IMPORT_MAPPING_PROFILE",
            entity_id=str(profile.id),
            source_document_type="IMPORT_MAPPING_PROFILE",
            source_document_id=str(profile.id),
            before=before,
            after={
                "source_system": profile.source_system,
                "name": profile.name,
                "mapping": profile.mapping,
                "recipes": profile.recipes,
            },
            request_id=self._request_id,
        )
        return profile

    def list_aliases(self, domain: str | None = None) -> list[dict[str, Any]]:
        from app.domains.platform.imports.loads.aliases import BUILTIN_ALIASES

        merged: dict[tuple[str, str], dict[str, Any]] = {}
        for (alias_domain, alias), canonical in BUILTIN_ALIASES.items():
            if domain and alias_domain != domain:
                continue
            merged[(alias_domain.lower(), alias.upper())] = {
                "id": None,
                "domain": alias_domain,
                "alias": alias,
                "canonical": canonical,
                "source": "builtin",
            }
        statement = select(ImportCodeAlias).order_by(ImportCodeAlias.domain, ImportCodeAlias.alias)
        if domain:
            statement = statement.where(ImportCodeAlias.domain == domain)
        for row in self._session.execute(statement).scalars().all():
            merged[(str(row.domain).lower(), str(row.alias).upper())] = {
                "id": str(row.id),
                "domain": row.domain,
                "alias": row.alias,
                "canonical": row.canonical,
                "source": "company",
            }
        return [merged[key] for key in sorted(merged)]

    def upsert_alias(self, *, domain: str, alias: str, canonical: str) -> Any:
        existing = self._session.execute(
            select(ImportCodeAlias).where(
                ImportCodeAlias.domain == domain,
                ImportCodeAlias.alias == alias,
            )
        ).scalar_one_or_none()
        if existing is None:
            row = ImportCodeAlias(
                domain=domain,
                alias=alias,
                canonical=canonical,
                created_by=self._actor,
            )
            self._session.add(row)
            self._session.flush()
            action = "import.alias.created"
            before: dict[str, Any] | None = None
        else:
            row = existing
            before = {"domain": domain, "alias": alias, "canonical": row.canonical}
            row.canonical = canonical
            self._session.flush()
            action = "import.alias.updated"
        AuditService(self._session).record(
            actor=self._actor,
            action=action,
            entity_type="IMPORT_CODE_ALIAS",
            entity_id=str(row.id),
            source_document_type="IMPORT_CODE_ALIAS",
            source_document_id=str(row.id),
            before=before,
            after={"domain": domain, "alias": alias, "canonical": canonical},
            request_id=self._request_id,
        )
        return row


def purge_expired_load_sessions(
    session: Session,
    *,
    registry: ImportDefinitionRegistry | None = None,
    now: datetime | None = None,
) -> int:
    """Worker helper: purge expired uncommitted load files."""

    service = LoadSessionService(session, registry=registry, actor="system")
    return service.purge_expired(now=now)


def process_import_validate_job(
    session: Session,
    job: Job,
    *,
    registry: ImportDefinitionRegistry | None = None,
    settings: Settings | None = None,
) -> dict[str, Any]:
    """Worker helper for ``import.validate`` jobs (DL-01)."""

    service = LoadSessionService(session, registry=registry, actor="system", settings=settings)
    return service.process_validation_job(job)
