"""Import definitions, typed parsing and the definition registry (X-29, X-30).

A domain slice registers an :class:`ImportDefinition` with the columns it
accepts and the command that creates or updates one entity. The import engine
owns parsing, whole-file validation, the dry run, the atomic commit and the
batch record; it never writes domain tables itself.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal, InvalidOperation
from enum import StrEnum
from typing import TYPE_CHECKING, Any, Protocol

from sqlalchemy.orm import Session

from app.domains.platform.imports.errors import ImportCommandError, ImportRowError

if TYPE_CHECKING:  # pragma: no cover - typing only
    from app.domains.platform.imports.loads.issues import LoadIssue

RowHandler = Callable[["ImportRow", "ImportContext"], None]
ColumnParser = Callable[[str], object]
# Feature 23 (DL-06) definition hooks. A "plannable" definition implements
# ``find_existing`` (and usually ``key_of``); the load engine then validates,
# plans and reverses through natural keys instead of blindly calling the
# handler for every row. See :class:`ImportDefinition` for the full contract.
KeyOf = Callable[[dict[str, Any]], tuple[Any, ...]]
FindExisting = Callable[[Session, dict[str, Any]], "dict[str, Any] | None"]
ParentReferencesOf = Callable[[dict[str, Any]], "tuple[tuple[str, tuple[Any, ...]], ...]"]
# Feature 23 file-level hook (DL-06, price lists): whole-file rules that
# per-row hooks cannot express (grouping, base/break completeness, range
# overlaps). ``validate_file`` receives the typed rows surviving per-row
# validation plus the file mode ("CREATE"/"UPDATE"/"UPSERT") and returns
# file issues; the load engine converts them to ``LoadIssue`` records during
# validation and at commit plan-rebuild. ``order_operations`` may reorder
# the built plan operations (for example base price before its breaks,
# regardless of source row order) before the plan checksum is computed, so
# validation and commit rebuilds stay deterministic.
ValidateFile = Callable[[Session, Sequence["ImportRow"], str], Sequence["ImportFileIssue"]]
OrderOperations = Callable[[list[dict[str, Any]], Mapping[int, "ImportRow"]], list[dict[str, Any]]]
# Feature 23 stage 2 (DL-07) transactional hooks. A TRANSACTIONAL definition
# groups rows into documents instead of creating one master record per row.
# See :class:`ImportDefinition` for the full contract. ``context`` passed to
# ``execute_document``/``reverse_document`` is an :class:`ImportContext` whose
# ``mode`` is the file mode and whose ``session`` is the engine transaction.
GroupKeyOf = Callable[[Session, "ImportRow"], "str | None"]
ValidateDocument = Callable[
    [Session, Sequence["ImportRow"]], Sequence["LoadIssue | ImportFileIssue"]
]
PlanDocument = Callable[[Session, Sequence["ImportRow"]], Sequence[Mapping[str, Any]]]
ExecuteDocument = Callable[
    [Session, Sequence["ImportRow"], "ImportContext"],
    "tuple[str, uuid.UUID | None, str | None]",
]
ReverseDocument = Callable[[Session, "DocumentResultLike", "ImportContext"], Mapping[str, Any]]
OrderSourceFields = Callable[
    [str, "uuid.UUID | None"], "tuple[uuid.UUID | None, uuid.UUID | None] | None"
]


class DocumentResultLike(Protocol):
    """The persisted document-result attributes hooks may rely on (DL-07).

    The engine reverses from ``import_document_result`` rows; definitions
    receive one such row and must only read these attributes:

    - ``id``: document-result UUID.
    - ``batch_id``: owning import batch UUID.
    - ``definition_key``: the transactional definition key.
    - ``document_group_key``: normalised group key (order source reference,
      or warehouse + normalised reason for stock adjustments).
    - ``document_type`` / ``document_id`` / ``document_number``: identity
      returned by ``execute_document`` at commit.
    - ``outcome``: last persisted outcome (``COMMITTED`` when first reversed).
    - ``issues``: JSON-safe issue dicts recorded for the document.
    - ``reversal_outcome``: JSON-safe detail of a completed reversal, else
      ``None``.
    """

    id: uuid.UUID
    batch_id: uuid.UUID
    definition_key: str
    document_group_key: str
    document_type: str | None
    document_id: uuid.UUID | None
    document_number: str | None
    outcome: str
    issues: Any
    reversal_outcome: Any


class DocumentReversalRefused(Exception):
    """A persisted document has progressed; its reversal is refused (DL-07).

    Raise from ``reverse_document`` when the document's normal compensating
    command no longer applies (for example a Planned order that was received,
    allocated or invoiced, or a posted stock adjustment that has since moved
    stock). The engine records ``REVERSAL_REFUSED`` for that document, keeps
    the other documents' reversals, and never forces the compensation.
    """

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


_DECIMAL_PATTERN = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$")
_DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_DEFINITION_KEY_PATTERN = re.compile(r"^[a-z][a-z0-9_.-]{0,99}$")


class ImportDefinitionError(ValueError):
    """An import definition or registry is invalid."""


class ImportMode(StrEnum):
    """Create is the default; update matches on the immutable code.

    ``UPSERT`` (feature 23, DL-06) creates when the natural key is absent and
    updates when it exists; the per-row operation is decided by the engine
    from the definition's ``find_existing`` hook and recorded in the plan.
    """

    CREATE = "CREATE"
    UPDATE = "UPDATE"
    UPSERT = "UPSERT"


def parse_decimal_string(value: str) -> Decimal:
    """Parse a decimal string without currency symbols or thousands separators."""

    candidate = value.strip()
    if not _DECIMAL_PATTERN.fullmatch(candidate):
        raise ValueError("must be a plain decimal number without symbols or separators")
    try:
        decimal_value = Decimal(candidate)
    except InvalidOperation as exc:
        raise ValueError("must be a decimal number") from exc
    if not decimal_value.is_finite():
        raise ValueError("must be a finite decimal number")
    return decimal_value


def parse_iso_date(value: str) -> date:
    """Parse a date in strict ``YYYY-MM-DD`` form."""

    candidate = value.strip()
    if not _DATE_PATTERN.fullmatch(candidate):
        raise ValueError("must be a date in YYYY-MM-DD form")
    try:
        return date.fromisoformat(candidate)
    except ValueError as exc:
        raise ValueError("must be a valid date in YYYY-MM-DD form") from exc


@dataclass(frozen=True)
class ImportColumn:
    """One expected CSV column and its parser."""

    name: str
    required: bool = True
    parser: ColumnParser | None = None
    choices: tuple[str, ...] | None = None
    description: str = ""


@dataclass(frozen=True)
class ImportRow:
    """One CSV row after structural parsing and typed field validation."""

    row_number: int
    values: dict[str, str]
    parsed: dict[str, object]


@dataclass(frozen=True)
class ImportFileIssue:
    """One whole-file finding from a definition's ``validate_file`` hook.

    ``kind`` is a ``LoadIssueKind`` value (for example
    ``"BASE_PRICE_REQUIRED"``); the load engine maps it to a ``LoadIssue``
    so severity stays decided in exactly one place.
    """

    kind: str
    source_row: int | None = None
    field: str = ""
    message: str = ""
    before: Any = None


@dataclass
class ImportContext:
    """The caller and transaction passed to an entity command.

    Load-engine contract for row handlers (feature 23, DL-01/DL-06):

    - ``mode`` is the *per-row* effective mode. For a plannable definition
      the engine decides create/update/skip per row and calls the handler
      only for create and update rows, with ``mode`` set to that operation.
      For legacy (non-plannable) definitions ``mode`` is the file mode.
    - ``present_fields`` is the set of definition columns actually present
      in the source file after mapping (``None`` for legacy whole-file
      imports, meaning every column was present). Update handlers must
      apply only present fields: an omitted column means "unchanged" and a
      present blank nullable column means "clear" (its parsed value is
      ``None``). ``row.parsed`` may also contain before-values for omitted
      fields so handlers can read them, but they must not write them back.
    - ``apply_values`` is the reversal hook (DL-06): when it is not ``None``
      the handler must ignore ``row.parsed`` as an instruction set and apply
      exactly these values (field name -> value to write, JSON-safe: decimals
      and dates as strings) through the owning update command, matching the
      row by its natural key. ``row.parsed``/``row.values`` still carry the
      natural-key fields so the handler can identify the target; ``mode`` is
      ``UPDATE`` and ``present_fields`` is the set of fields being restored.
    - ``permission_checker`` answers ``has_permission(scope)`` for the real
      actor (fail-closed ``False`` when unavailable); handlers that need a
      finer permission than the engine checks (for example the supplier-item
      agreed-price permission) must pass its result to the owning command,
      never a hard-coded ``True``.
    - ``batch_id`` / ``request_id`` (DL-07): the import batch being committed
      or reversed and the correlation id, when known. Transactional document
      handlers may use them as source references (for example a stock
      posting ``source_id``); ``request_id`` is correlation only, never an
      idempotency key.
    """

    session: Session
    actor: str
    mode: ImportMode
    definition: ImportDefinition
    present_fields: frozenset[str] | None = None
    apply_values: dict[str, Any] | None = None
    permission_checker: Callable[[str], bool] | None = None
    batch_id: uuid.UUID | None = None
    request_id: str | None = None


@dataclass(frozen=True)
class ImportDefinition:
    """Columns, validation and the command used for one import entity.

    Feature 23 hook contract for plannable (mass-change capable) definitions.
    The definitions agent implementing master-data templates must supply:

    - ``version``: bump when column meaning or handler behaviour changes; it
      is part of the load-spec checksum, so a bump stops replaying old batches.
    - ``natural_key_columns``: column names forming the immutable match key
      (for example ``("supplier_code", "product_sku")``). Omit only when a
      custom ``key_of`` computes the key from several parsed values.
    - ``key_of(parsed) -> tuple``: optional custom natural key. Receives the
      typed parsed row dict and returns hashable key components in a stable
      order (blank optional components as ``None``).
    - ``find_existing(session, parsed) -> dict | None``: return the current
      stored values of the mutable fields for the row's natural key, or
      ``None`` when no such record exists. Keys are column names; values are
      typed Python values comparable to ``parsed``. Include a ``"__version__"``
      entry when the owning command supports optimistic versions; the engine
      lifts it into the plan as ``expected_version`` and excludes it from
      diffs. The engine calls this in stable natural-key order at commit, so
      implementations used for updates should lock the target row
      (``SELECT ... FOR UPDATE``) to make the plan comparison atomic. A
      definition without ``find_existing`` is not plannable: load sessions
      fall back to calling ``handler`` per row in file mode (CREATE/UPDATE
      only; UPSERT validation fails with ``MODE_NOT_ALLOWED``).
    - ``mutable_fields``: fields an update may change. Empty means "every
      column except the natural-key columns". Key fields are never diffed.
    - ``parent_references_of(parsed) -> tuple[(definition_key, key_tuple), ...]``:
      optional parent records a row depends on, used for migration-set
      parent-missing skips (DL-05). The parent definition should itself be
      plannable so the engine can test existence in the database.
    - ``view_permission`` / ``create_permission`` / ``edit_permission``: the
      owning entity's normal permissions (DL-01). ``None`` means only
      ``imports:run`` is required (legacy journal/cutover style definitions);
      master-data definitions must declare them.
    - ``create_only``: reject UPDATE/UPSERT at validation (product barcodes).
    - ``sample_row``: example values for the downloadable template CSV.
    - ``handler(row, context)``: call the owning create/update command for
      one row; never write domain tables directly. See :class:`ImportContext`
      for ``present_fields`` (subset updates), ``apply_values`` (reversal)
      and ``permission_checker`` semantics the handler must honour.
    - ``validate_file(session, rows, mode)`` / ``order_operations(ops, rows)``:
      optional whole-file validation and plan-operation ordering for
      definitions whose rules span rows (price lists, DL-06). The load
      engine consults both during validation and at commit plan-rebuild;
      the legacy batch service does not, so such handlers must still behave
      row-by-row in file order.

    Transactional contract (DL-07, stage 2). Set ``kind="TRANSACTIONAL"``
    and ``document_group_column`` to the source column the engine reports in
    API/errors (the grouping itself is computed by ``group_key_of``). A
    transactional definition must supply ``group_key_of``,
    ``validate_document``, ``plan_document`` and ``execute_document``
    (``__post_init__`` rejects a transactional definition missing any of
    them); ``handler`` may then be ``None`` and is never called. The legacy
    ``POST /imports`` path rejects transactional definitions ("must use
    load sessions").

    - ``group_key_of(session, row) -> str | None``: normalised document
      group key for one typed row (``row.parsed`` holds typed values; for a
      row that failed typed validation the parsed dict holds the fields that
      did parse). ``None`` means the row cannot be grouped (for example a
      blank order source reference); the engine reports a row-scoped
      ``MISSING_REQUIRED`` issue and persists a row result with no document.
      Order group keys are the trimmed, case-sensitive source reference
      unless recipes normalise it; stock group keys are warehouse ID +
      normalised reason. Groups commit in order of their first source row.
    - ``validate_document(session, rows) -> sequence``: document-scoped
      validation for one group's typed-valid rows in source-row order.
      Return ``LoadIssue`` items (preferred) or ``ImportFileIssue`` items
      (the engine converts kind->severity in one place); every issue must
      carry its ``source_row``. Error-severity issues skip only this
      document at commit (partial mode) and never block file validation
      completing; file-scoped errors (for example ``HEADER_MISMATCH`` on a
      repeated header column is document-scoped per group, while mapping
      and template errors are file-scoped) still fail the file.
    - ``plan_document(session, rows) -> list[dict]``: JSON-safe planned
      operations for the execution plan preview (resolved references,
      target keys, before/after preview values per row where meaningful).
      The engine stores them under the plan's ``documents`` entry per group
      and rebuilds/compares them at commit; a changed document is skipped
      (partial mode) or rejects the file (all-or-nothing). Exclude
      generated document numbers and timestamps.
    - ``execute_document(session, rows, context) -> (type, id, number)``:
      perform the whole document write through the owning services (never
      direct table writes) and return ``(document_type, document_id,
      document_number)``. Called inside the engine's per-document
      savepoint (partial mode) or one outer transaction (all-or-nothing);
      raising rolls that document back. ``context.mode`` is the file mode.
    - ``reverse_document(session, document_result, context) -> dict``:
      run the document's normal compensating command for one persisted
      COMMITTED document result and return JSON-safe outcome detail stored
      as ``reversal_outcome``. Raise :class:`DocumentReversalRefused` when
      the document has progressed; the engine records ``REVERSAL_REFUSED``
      and continues with the other documents. Never called twice for a
      document whose reversal already completed.
    - ``order_source_fields(document_type, document_id) -> (sales_id,
      purchase_id) | None``: order definitions only. The engine inserts
      one ``ImportOrderSource`` row (definition key, normalised group key,
      the returned sales/purchase id, batch id) in the same transaction as
      ``execute_document``. Return ``None`` (the default) for non-order
      definitions such as stock adjustments.
    - Permissions: declare the posting/create permission in
      ``create_permission`` (order create permission; stock posting
      permission) and the entity permission in ``view_permission``. The
      engine rechecks ``create_permission`` at transactional commit.
    """

    key: str
    label: str
    columns: tuple[ImportColumn, ...]
    handler: RowHandler | None = None
    dependencies: tuple[str, ...] = field(default_factory=tuple)
    version: str = "1"
    natural_key_columns: tuple[str, ...] = ()
    view_permission: str | None = None
    create_permission: str | None = None
    edit_permission: str | None = None
    create_only: bool = False
    sample_row: dict[str, str] | None = None
    mutable_fields: tuple[str, ...] = ()
    key_of: KeyOf | None = None
    find_existing: FindExisting | None = None
    parent_references_of: ParentReferencesOf | None = None
    validate_file: ValidateFile | None = None
    order_operations: OrderOperations | None = None
    kind: str = "MASTER"
    document_group_column: str | None = None
    group_key_of: GroupKeyOf | None = None
    validate_document: ValidateDocument | None = None
    plan_document: PlanDocument | None = None
    execute_document: ExecuteDocument | None = None
    reverse_document: ReverseDocument | None = None
    order_source_fields: OrderSourceFields | None = None

    def __post_init__(self) -> None:
        if not _DEFINITION_KEY_PATTERN.fullmatch(self.key):
            raise ImportDefinitionError(
                "Import definition keys must be lower-case letters, digits, '_', '.' or '-'."
            )
        if not self.columns:
            raise ImportDefinitionError("An import definition needs at least one column.")
        names = [column.name for column in self.columns]
        if len(names) != len(set(names)):
            raise ImportDefinitionError("Import column names must be unique.")
        if any(not name.strip() for name in names):
            raise ImportDefinitionError("Import column names must not be blank.")
        if not self.version.strip():
            raise ImportDefinitionError("An import definition needs a non-blank version.")
        for key_column in self.natural_key_columns:
            if key_column not in names:
                raise ImportDefinitionError(
                    f"Natural key column {key_column!r} is not a column of {self.key!r}."
                )
        for mutable in self.mutable_fields:
            if mutable not in names:
                raise ImportDefinitionError(
                    f"Mutable field {mutable!r} is not a column of {self.key!r}."
                )
        if self.kind not in ("MASTER", "TRANSACTIONAL"):
            raise ImportDefinitionError(
                f"Import definition kind {self.kind!r} must be MASTER or TRANSACTIONAL."
            )
        if self.document_group_column is not None and self.document_group_column not in names:
            raise ImportDefinitionError(
                f"Document group column {self.document_group_column!r} is not a "
                f"column of {self.key!r}."
            )
        if self.kind == "MASTER":
            if self.handler is None:
                raise ImportDefinitionError(
                    f"Master import definition {self.key!r} needs a row handler."
                )
        else:
            missing_hooks = [
                name
                for name, hook in (
                    ("group_key_of", self.group_key_of),
                    ("validate_document", self.validate_document),
                    ("plan_document", self.plan_document),
                    ("execute_document", self.execute_document),
                )
                if hook is None
            ]
            if missing_hooks:
                raise ImportDefinitionError(
                    f"Transactional import definition {self.key!r} must define "
                    f"document hooks: {', '.join(missing_hooks)}."
                )

    @property
    def column_names(self) -> tuple[str, ...]:
        return tuple(column.name for column in self.columns)

    @property
    def effective_key_columns(self) -> tuple[str, ...]:
        """Key columns used when no custom ``key_of`` hook is supplied."""

        if self.natural_key_columns:
            return self.natural_key_columns
        if "code" in self.column_names:
            return ("code",)
        return (self.column_names[0],)

    @property
    def is_plannable(self) -> bool:
        """Whether the definition supports plans, diffs and reversal checks."""

        return self.find_existing is not None

    @property
    def is_transactional(self) -> bool:
        """Whether this definition loads documents instead of master rows."""

        return self.kind == "TRANSACTIONAL"

    def group_key_for(self, session: Session, row: ImportRow) -> str | None:
        """Normalised document group key for one row (DL-07), or ``None``."""

        if self.group_key_of is None:
            return None
        return self.group_key_of(session, row)

    def validate_document_rows(
        self, session: Session, rows: Sequence[ImportRow]
    ) -> Sequence[LoadIssue | ImportFileIssue]:
        """Document-scoped issues for one group (DL-07); empty if unhooked."""

        if self.validate_document is None:
            return ()
        return self.validate_document(session, list(rows))

    def plan_document_rows(
        self, session: Session, rows: Sequence[ImportRow]
    ) -> list[dict[str, Any]]:
        """JSON-safe planned operations for one group (DL-07)."""

        if self.plan_document is None:
            return []
        return [dict(operation) for operation in self.plan_document(session, list(rows))]

    def execute_document_rows(
        self, session: Session, rows: Sequence[ImportRow], context: ImportContext
    ) -> tuple[str, uuid.UUID | None, str | None]:
        """Execute one whole document through the owning services (DL-07)."""

        if self.execute_document is None:
            raise ImportDefinitionError(
                f"Transactional import definition {self.key!r} has no execute_document hook."
            )
        return self.execute_document(session, list(rows), context)

    def reverse_document_for(
        self, session: Session, document_result: DocumentResultLike, context: ImportContext
    ) -> dict[str, Any]:
        """Run one document's compensating command (DL-07)."""

        if self.reverse_document is None:
            raise DocumentReversalRefused(
                f"Import definition {self.key!r} provides no reverse_document hook."
            )
        return dict(self.reverse_document(session, document_result, context))

    def order_source_ids(
        self, document_type: str, document_id: uuid.UUID | None
    ) -> tuple[uuid.UUID | None, uuid.UUID | None] | None:
        """Sales/purchase ids for the order-source row (DL-07), if any."""

        if self.order_source_fields is None:
            return None
        return self.order_source_fields(document_type, document_id)

    @property
    def mutable_field_names(self) -> tuple[str, ...]:
        """Fields an update may change (key fields are never mutable)."""

        if self.mutable_fields:
            return self.mutable_fields
        key_columns = set(self.effective_key_columns)
        return tuple(name for name in self.column_names if name not in key_columns)

    def natural_key_of(self, parsed: Mapping[str, Any]) -> tuple[Any, ...]:
        """Return the natural key tuple for one parsed row."""

        if self.key_of is not None:
            return tuple(self.key_of(dict(parsed)))
        return tuple(parsed.get(name) for name in self.effective_key_columns)

    def find_existing_values(
        self, session: Session, parsed: Mapping[str, Any]
    ) -> dict[str, Any] | None:
        """Return current mutable values for the row's key, or ``None``."""

        if self.find_existing is None:
            return None
        return self.find_existing(session, dict(parsed))

    def parent_references(
        self, parsed: Mapping[str, Any]
    ) -> tuple[tuple[str, tuple[Any, ...]], ...]:
        """Return ``(parent definition key, parent natural key)`` pairs."""

        if self.parent_references_of is None:
            return ()
        return tuple(
            (str(definition_key), tuple(key))
            for definition_key, key in self.parent_references_of(dict(parsed))
        )

    def validate_row(
        self,
        row: ImportRow,
        *,
        present_fields: Collection[str] | None = None,
    ) -> tuple[ImportRow, list[ImportRowError]]:
        """Validate and parse one row, returning all field errors.

        With ``present_fields`` (load-session subset files, DL-06) columns
        absent from the source file are skipped entirely: they are neither
        required nor parsed. A present blank nullable column parses to
        ``None`` (clear the value); a present blank required column errors.
        """

        errors: list[ImportRowError] = []
        parsed: dict[str, object] = {}
        present = None if present_fields is None else set(present_fields)
        for column in self.columns:
            if present is not None and column.name not in present:
                continue
            raw = row.values.get(column.name, "")
            if raw == "":
                if column.required:
                    errors.append(
                        ImportRowError(
                            row=row.row_number,
                            column=column.name,
                            message="is required",
                        )
                    )
                else:
                    parsed[column.name] = None
                continue

            value: object = raw
            if column.parser is not None:
                try:
                    value = column.parser(raw)
                except (ValueError, TypeError) as exc:
                    errors.append(
                        ImportRowError(
                            row=row.row_number,
                            column=column.name,
                            message=str(exc),
                            value=raw,
                        )
                    )
                    continue
            if column.choices is not None and str(value) not in column.choices:
                allowed = ", ".join(column.choices)
                errors.append(
                    ImportRowError(
                        row=row.row_number,
                        column=column.name,
                        message=f"must be one of: {allowed}",
                        value=raw,
                    )
                )
                continue
            parsed[column.name] = value

        return ImportRow(row_number=row.row_number, values=row.values, parsed=parsed), errors

    def unknown_columns(self, headers: Sequence[str]) -> list[str]:
        return [header for header in headers if header not in set(self.column_names)]

    def missing_columns(self, headers: Sequence[str]) -> list[str]:
        present = set(headers)
        return [name for name in self.column_names if name not in present]


class ImportDefinitionRegistry:
    """Registry of importable entities, ordered by declared dependencies."""

    def __init__(self, definitions: Iterable[ImportDefinition] = ()) -> None:
        self._definitions: dict[str, ImportDefinition] = {}
        for definition in definitions:
            self.register(definition)

    def register(self, definition: ImportDefinition) -> None:
        if definition.key in self._definitions:
            raise ImportDefinitionError(
                f"Import definition {definition.key!r} is already registered."
            )
        self._definitions[definition.key] = definition

    def get(self, key: str) -> ImportDefinition | None:
        return self._definitions.get(key)

    def require(self, key: str) -> ImportDefinition:
        definition = self.get(key)
        if definition is None:
            raise ImportDefinitionError(f"Unknown import definition {key!r}.")
        return definition

    def all(self) -> tuple[ImportDefinition, ...]:
        return tuple(self._definitions.values())

    def order(self) -> tuple[ImportDefinition, ...]:
        """Return definitions in dependency order (X-30).

        Unknown dependencies and cycles are rejected; imports must never run a
        child entity before its parent master data.
        """

        ordered: list[ImportDefinition] = []
        state: dict[str, str] = {}

        def visit(definition: ImportDefinition) -> None:
            status = state.get(definition.key)
            if status == "done":
                return
            if status == "visiting":
                raise ImportDefinitionError(
                    f"Import dependency cycle involving {definition.key!r}."
                )
            state[definition.key] = "visiting"
            for dependency in definition.dependencies:
                parent = self.get(dependency)
                if parent is None:
                    raise ImportDefinitionError(
                        f"{definition.key!r} depends on unregistered {dependency!r}."
                    )
                visit(parent)
            state[definition.key] = "done"
            ordered.append(definition)

        for definition in self._definitions.values():
            visit(definition)
        return tuple(ordered)


# Feature 23 registers master-data definitions here. Feature 00 and 06 reuse
# the same engine and registry.
DEFAULT_IMPORT_REGISTRY = ImportDefinitionRegistry()


def no_change(_row: ImportRow, _context: ImportContext) -> None:
    """Placeholder handler used by definitions that are validate-only."""


def command_error(message: str, column: str = "") -> ImportCommandError:
    """Create an entity-command failure for one row."""

    return ImportCommandError(message, column=column)


def parsed_value(row: ImportRow, column: str) -> Any:
    """Return a parsed value or raise a typed command error."""

    try:
        return row.parsed[column]
    except KeyError as exc:
        raise ImportCommandError(f"Column {column!r} was not parsed.", column=column) from exc
