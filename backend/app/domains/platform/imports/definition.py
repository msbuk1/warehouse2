"""Import definitions, typed parsing and the definition registry (X-29, X-30).

A domain slice registers an :class:`ImportDefinition` with the columns it
accepts and the command that creates or updates one entity. The import engine
owns parsing, whole-file validation, the dry run, the atomic commit and the
batch record; it never writes domain tables itself.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal, InvalidOperation
from enum import StrEnum
from typing import Any

from sqlalchemy.orm import Session

from app.domains.platform.imports.errors import ImportCommandError, ImportRowError

RowHandler = Callable[["ImportRow", "ImportContext"], None]
ColumnParser = Callable[[str], object]

_DECIMAL_PATTERN = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$")
_DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_DEFINITION_KEY_PATTERN = re.compile(r"^[a-z][a-z0-9_.-]{0,99}$")


class ImportDefinitionError(ValueError):
    """An import definition or registry is invalid."""


class ImportMode(StrEnum):
    """Create is the default; update matches on the immutable code."""

    CREATE = "CREATE"
    UPDATE = "UPDATE"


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


@dataclass
class ImportContext:
    """The caller and transaction passed to an entity command."""

    session: Session
    actor: str
    mode: ImportMode
    definition: ImportDefinition


@dataclass(frozen=True)
class ImportDefinition:
    """Columns, validation and the command used for one import entity."""

    key: str
    label: str
    columns: tuple[ImportColumn, ...]
    handler: RowHandler
    dependencies: tuple[str, ...] = field(default_factory=tuple)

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

    @property
    def column_names(self) -> tuple[str, ...]:
        return tuple(column.name for column in self.columns)

    def validate_row(self, row: ImportRow) -> tuple[ImportRow, list[ImportRowError]]:
        """Validate and parse one row, returning all field errors."""

        errors: list[ImportRowError] = []
        parsed: dict[str, object] = {}
        for column in self.columns:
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
