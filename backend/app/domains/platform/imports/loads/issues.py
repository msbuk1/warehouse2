"""One issue model for every load finding (DL-02).

Every finding from profiling, mapping, recipes, validation and entity
commands is a :class:`LoadIssue` with a kind, a source row, a field and
before/after values. Severity comes from the kind in exactly one place
(:data:`KIND_SEVERITY`); consumers never infer it.
"""

from __future__ import annotations

import csv
import io
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from app.domains.platform.audit import json_safe
from app.domains.platform.imports.errors import ImportRowError


class LoadIssueKind(StrEnum):
    """The closed set of load finding kinds (DL-02)."""

    MISSING_REQUIRED = "MISSING_REQUIRED"
    INVALID_VALUE = "INVALID_VALUE"
    UNKNOWN_REFERENCE = "UNKNOWN_REFERENCE"
    DUPLICATE_KEY = "DUPLICATE_KEY"
    DUPLICATE_ROW = "DUPLICATE_ROW"
    CREATE_CONFLICT = "CREATE_CONFLICT"
    UPDATE_NOT_FOUND = "UPDATE_NOT_FOUND"
    MODE_NOT_ALLOWED = "MODE_NOT_ALLOWED"
    PARENT_MISSING_SKIPPED = "PARENT_MISSING_SKIPPED"
    BASE_PRICE_REQUIRED = "BASE_PRICE_REQUIRED"
    PRICE_LEAF_EXISTS = "PRICE_LEAF_EXISTS"
    DUPLICATE_ADJUSTMENT_TARGET = "DUPLICATE_ADJUSTMENT_TARGET"
    DUPLICATE_SERIAL = "DUPLICATE_SERIAL"
    UNKNOWN_ZERO_COUNT_TARGET = "UNKNOWN_ZERO_COUNT_TARGET"
    HEADER_MISMATCH = "HEADER_MISMATCH"
    ORDER_SOURCE_EXISTS = "ORDER_SOURCE_EXISTS"
    REVERSAL_REFUSED = "REVERSAL_REFUSED"
    LIMIT_EXCEEDED = "LIMIT_EXCEEDED"
    PLAN_MISMATCH = "PLAN_MISMATCH"
    RECIPE_CHANGED = "RECIPE_CHANGED"
    ALIAS_RESOLVED = "ALIAS_RESOLVED"
    # An explicit dedupe recipe reports each removed row with this info kind
    # (DL-03) so the removal note never blocks the surviving rows.
    ROW_DEDUPLICATED = "ROW_DEDUPLICATED"


KIND_SEVERITY: dict[LoadIssueKind, str] = {
    LoadIssueKind.MISSING_REQUIRED: "error",
    LoadIssueKind.INVALID_VALUE: "error",
    LoadIssueKind.UNKNOWN_REFERENCE: "error",
    LoadIssueKind.DUPLICATE_KEY: "error",
    LoadIssueKind.DUPLICATE_ROW: "error",
    LoadIssueKind.CREATE_CONFLICT: "error",
    LoadIssueKind.UPDATE_NOT_FOUND: "error",
    LoadIssueKind.MODE_NOT_ALLOWED: "error",
    LoadIssueKind.PARENT_MISSING_SKIPPED: "warning",
    LoadIssueKind.BASE_PRICE_REQUIRED: "error",
    LoadIssueKind.PRICE_LEAF_EXISTS: "error",
    LoadIssueKind.DUPLICATE_ADJUSTMENT_TARGET: "error",
    LoadIssueKind.DUPLICATE_SERIAL: "error",
    LoadIssueKind.UNKNOWN_ZERO_COUNT_TARGET: "error",
    LoadIssueKind.HEADER_MISMATCH: "error",
    LoadIssueKind.ORDER_SOURCE_EXISTS: "error",
    LoadIssueKind.REVERSAL_REFUSED: "error",
    LoadIssueKind.LIMIT_EXCEEDED: "error",
    LoadIssueKind.PLAN_MISMATCH: "error",
    LoadIssueKind.RECIPE_CHANGED: "info",
    LoadIssueKind.ALIAS_RESOLVED: "info",
    LoadIssueKind.ROW_DEDUPLICATED: "info",
}


def severity_for_kind(kind: LoadIssueKind | str) -> str:
    """Return the severity for a kind; the only place severity is decided."""

    return KIND_SEVERITY[LoadIssueKind(str(kind))]


@dataclass(frozen=True)
class LoadIssue:
    """One finding tied to a row of the user's file (DL-02)."""

    kind: LoadIssueKind
    source_row: int | None
    field: str
    message: str = ""
    before: Any = None
    after: Any = None
    target_entity: str = ""
    stage: str = ""

    @property
    def severity(self) -> str:
        return severity_for_kind(self.kind)

    def as_dict(self) -> dict[str, Any]:
        return {
            "kind": str(self.kind),
            "severity": self.severity,
            "stage": self.stage,
            "source_row": self.source_row,
            "field": self.field,
            "before": json_safe(self.before),
            "after": json_safe(self.after),
            "message": self.message,
            "target_entity": self.target_entity,
        }

    def as_row_error(self) -> ImportRowError:
        """Legacy batch error shape (row/column/message/value) for errors.csv."""

        value = self.before if isinstance(self.before, str) else None
        return ImportRowError(
            row=self.source_row or 1,
            column=self.field,
            message=self.message or str(self.kind),
            value=value,
        )


def issue_from_row_error(
    error: ImportRowError,
    *,
    target_entity: str = "",
    stage: str = "validation",
) -> LoadIssue:
    """Convert a legacy row error into a load issue.

    Limit messages keep their own kind so the issue cap and parser limits
    stay distinguishable from ordinary field errors.
    """

    if "limit" in error.message.lower():
        kind = LoadIssueKind.LIMIT_EXCEEDED
    elif "is required" in error.message or "missing" in error.message.lower():
        kind = LoadIssueKind.MISSING_REQUIRED
    else:
        kind = LoadIssueKind.INVALID_VALUE
    return LoadIssue(
        kind=kind,
        source_row=error.row,
        field=error.column,
        message=error.message,
        before=error.value,
        target_entity=target_entity,
        stage=stage,
    )


_FORMULA_PREFIXES = ("=", "+", "-", "@")


def spreadsheet_safe(value: Any) -> Any:
    """Neutralise one spreadsheet formula cell (DL-02).

    Leading spaces, tabs and line breaks are skipped when finding the first
    meaningful character; if it is ``=``, ``+``, ``-`` or ``@`` the original
    value is prefixed with an apostrophe. Nothing else is altered and
    genuine numeric values stay numeric.
    """

    if not isinstance(value, str):
        return value
    meaningful = value.lstrip(" \t\r\n")
    if meaningful[:1] in _FORMULA_PREFIXES:
        return "'" + value
    return value


ISSUE_CSV_FIELDS = (
    "source_row",
    "kind",
    "severity",
    "stage",
    "field",
    "before",
    "after",
    "message",
    "target_entity",
)


def _issue_cell(issue: Mapping[str, Any], field: str) -> Any:
    raw = issue.get(field)
    if field in {"before", "after"}:
        raw = json_safe(raw)
        if isinstance(raw, (dict, list)):
            rendered = io.StringIO(newline="")
            writer = csv.writer(rendered)
            writer.writerow([raw])
            raw = rendered.getvalue().strip()
    return spreadsheet_safe(raw if raw is not None else "")


def iter_issue_csv(issues: Iterable[Mapping[str, Any] | LoadIssue]) -> Iterator[str]:
    """Yield spreadsheet-safe CSV text for committed or session issues."""

    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(ISSUE_CSV_FIELDS)
    yield buffer.getvalue()
    for issue in issues:
        payload = issue.as_dict() if isinstance(issue, LoadIssue) else dict(issue)
        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer, lineterminator="\n")
        writer.writerow([_issue_cell(payload, field) for field in ISSUE_CSV_FIELDS])
        yield buffer.getvalue()
