"""Cleansing recipes (DL-03).

Each recipe takes rows plus issues out: ``(rows, issues)``. A changed cell
produces one ``RECIPE_CHANGED`` note carrying before/after, except alias
translation which produces ``ALIAS_RESOLVED``. Source row numbers survive
every operation, including dedupe, which reports every removed source row.
Recipes never choose a silent winner: dedupe runs only when explicitly
requested, and duplicate-target validation afterwards still applies.

Recipe JSON shape (stored in a mapping profile, ordered)::

    {"op": "trim", "fields": ["name"]}
    {"op": "case", "mode": "upper"|"lower"|"title", "fields": [...]}
    {"op": "find_replace", "find": "old", "replace": "new", "fields": [...]}
    {"op": "number_normalise", "fields": [...]}
    {"op": "date_normalise", "fields": [...]}
    {"op": "dedupe", "fields": ["code"]}          # key fields; default all
    {"op": "alias", "domain": "country", "fields": [...]}

``fields`` omitted means every field present in the row. US spelling
(``normalize``) and hyphenated op names are accepted and normalised.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from app.domains.platform.imports.loads.aliases import AliasResolver
from app.domains.platform.imports.loads.issues import LoadIssue, LoadIssueKind


@dataclass
class LoadRow:
    """One mapped row carrying its source-file row number (DL-02)."""

    source_row: int
    values: dict[str, Any] = field(default_factory=dict)


def _normalise_op(raw: str) -> str:
    op = raw.strip().lower().replace("-", "_").replace("normalize", "normalise")
    aliases = {
        "findreplace": "find_replace",
        "alias_translate": "alias",
        "alias_translation": "alias",
        "deduplicate": "dedupe",
        "number": "number_normalise",
        "date": "date_normalise",
    }
    return aliases.get(op, op)


def _fields_for(recipe: Mapping[str, Any], rows: list[LoadRow]) -> list[str]:
    requested = recipe.get("fields") or recipe.get("columns")
    if requested:
        return [str(name) for name in requested]
    ordered: list[str] = []
    for row in rows:
        for name in row.values:
            if name not in ordered:
                ordered.append(name)
    return ordered


def _changed(
    row: LoadRow,
    field_name: str,
    before: Any,
    after: Any,
    *,
    target_entity: str,
    kind: LoadIssueKind = LoadIssueKind.RECIPE_CHANGED,
    stage: str = "recipes",
) -> LoadIssue:
    return LoadIssue(
        kind=kind,
        source_row=row.source_row,
        field=field_name,
        before=before,
        after=after,
        message=f"Recipe changed {field_name} from {before!r} to {after!r}.",
        target_entity=target_entity,
        stage=stage,
    )


def _apply_trim(
    rows: list[LoadRow], recipe: Mapping[str, Any], *, target_entity: str
) -> tuple[list[LoadRow], list[LoadIssue]]:
    issues: list[LoadIssue] = []
    for row in rows:
        for name in _fields_for(recipe, rows):
            value = row.values.get(name)
            if isinstance(value, str) and value != value.strip():
                row.values[name] = value.strip()
                issues.append(
                    _changed(row, name, value, value.strip(), target_entity=target_entity)
                )
    return rows, issues


def _apply_case(
    rows: list[LoadRow], recipe: Mapping[str, Any], *, target_entity: str
) -> tuple[list[LoadRow], list[LoadIssue]]:
    mode = str(recipe.get("mode") or recipe.get("case") or "upper").lower()
    if mode not in {"upper", "lower", "title"}:
        raise ValueError(f"Unknown case recipe mode {mode!r}.")
    transform = {"upper": str.upper, "lower": str.lower, "title": str.title}[mode]
    issues: list[LoadIssue] = []
    for row in rows:
        for name in _fields_for(recipe, rows):
            value = row.values.get(name)
            if isinstance(value, str):
                changed = transform(value)
                if changed != value:
                    row.values[name] = changed
                    issues.append(_changed(row, name, value, changed, target_entity=target_entity))
    return rows, issues


def _apply_find_replace(
    rows: list[LoadRow], recipe: Mapping[str, Any], *, target_entity: str
) -> tuple[list[LoadRow], list[LoadIssue]]:
    find = str(recipe.get("find") or "")
    replace = str(recipe.get("replace") or "")
    if find == "":
        return rows, []
    issues: list[LoadIssue] = []
    for row in rows:
        for name in _fields_for(recipe, rows):
            value = row.values.get(name)
            if isinstance(value, str) and find in value:
                changed = value.replace(find, replace)
                if changed != value:
                    row.values[name] = changed
                    issues.append(_changed(row, name, value, changed, target_entity=target_entity))
    return rows, issues


_CURRENCY_AND_SPACE = re.compile(r"[£$€\s\u00a0]")


def normalise_number_text(value: str) -> str | None:
    """Normalise one numeric cell, or return ``None`` when unparseable.

    Handles currency symbols, thousands separators, European decimal
    commas (``1.234,56``) and bracket negatives (``(1.234,56)`` -> ``-1234.56``).
    """

    candidate = _CURRENCY_AND_SPACE.sub("", value.strip())
    if not candidate:
        return None
    negative = False
    if candidate.startswith("(") and candidate.endswith(")"):
        negative = True
        candidate = candidate[1:-1]
    if "," in candidate and "." in candidate:
        if candidate.rfind(",") > candidate.rfind("."):
            candidate = candidate.replace(".", "").replace(",", ".")
        else:
            candidate = candidate.replace(",", "")
    elif "," in candidate:
        candidate = candidate.replace(",", ".")
    try:
        number = Decimal(candidate)
    except InvalidOperation:
        return None
    if not number.is_finite():
        return None
    if negative:
        number = -abs(number)
    return str(number)


def _apply_number_normalise(
    rows: list[LoadRow], recipe: Mapping[str, Any], *, target_entity: str
) -> tuple[list[LoadRow], list[LoadIssue]]:
    issues: list[LoadIssue] = []
    for row in rows:
        for name in _fields_for(recipe, rows):
            value = row.values.get(name)
            text = value if isinstance(value, str) else None
            if text is None or text.strip() == "":
                continue
            changed = normalise_number_text(text)
            if changed is not None and changed != text:
                row.values[name] = changed
                issues.append(_changed(row, name, text, changed, target_entity=target_entity))
    return rows, issues


_DATE_FORMATS = (
    "%Y-%m-%d",
    "%d/%m/%Y",
    "%d-%m-%Y",
    "%d.%m.%Y",
    "%Y/%m/%d",
    "%d/%m/%y",
    "%d %b %Y",
    "%d %B %Y",
    "%b %d, %Y",
    "%B %d, %Y",
)


def normalise_date_text(value: str) -> str | None:
    """Normalise one date cell to ISO ``YYYY-MM-DD``, or ``None``."""

    candidate = value.strip()
    for fmt in _DATE_FORMATS:
        try:
            parsed = datetime.strptime(candidate, fmt)
        except ValueError:
            continue
        return parsed.date().isoformat()
    return None


def _apply_date_normalise(
    rows: list[LoadRow], recipe: Mapping[str, Any], *, target_entity: str
) -> tuple[list[LoadRow], list[LoadIssue]]:
    issues: list[LoadIssue] = []
    for row in rows:
        for name in _fields_for(recipe, rows):
            value = row.values.get(name)
            if isinstance(value, str) and value.strip():
                changed = normalise_date_text(value)
                if changed is not None and changed != value:
                    row.values[name] = changed
                    issues.append(_changed(row, name, value, changed, target_entity=target_entity))
    return rows, issues


def _apply_dedupe(
    rows: list[LoadRow], recipe: Mapping[str, Any], *, target_entity: str
) -> tuple[list[LoadRow], list[LoadIssue]]:
    key_fields = _fields_for(recipe, rows)
    if not key_fields:
        return rows, []
    seen: set[tuple[Any, ...]] = set()
    kept: list[LoadRow] = []
    issues: list[LoadIssue] = []
    for row in rows:
        key = tuple(row.values.get(name) for name in key_fields)
        marker = tuple(str(part) if part is not None else None for part in key)
        if marker in seen:
            issues.append(
                LoadIssue(
                    kind=LoadIssueKind.ROW_DEDUPLICATED,
                    source_row=row.source_row,
                    field=",".join(key_fields),
                    before={name: row.values.get(name) for name in key_fields},
                    message=(
                        f"Explicit dedupe recipe removed duplicate source row {row.source_row}."
                    ),
                    target_entity=target_entity,
                    stage="recipes",
                )
            )
            continue
        seen.add(marker)
        kept.append(row)
    return kept, issues


def _apply_alias(
    rows: list[LoadRow],
    recipe: Mapping[str, Any],
    *,
    target_entity: str,
    resolver: AliasResolver,
) -> tuple[list[LoadRow], list[LoadIssue]]:
    domain = str(recipe.get("domain") or target_entity or "global")
    issues: list[LoadIssue] = []
    for row in rows:
        for name in _fields_for(recipe, rows):
            value = row.values.get(name)
            canonical, issue = resolver.resolve(
                value,
                domain=domain,
                field=name,
                source_row=row.source_row,
                target_entity=target_entity,
            )
            if issue is not None:
                row.values[name] = canonical
                issues.append(issue)
    return rows, issues


def apply_recipe(
    rows: Iterable[LoadRow],
    recipe: Mapping[str, Any],
    *,
    target_entity: str = "",
    resolver: AliasResolver | None = None,
) -> tuple[list[LoadRow], list[LoadIssue]]:
    """Apply one recipe dict, returning surviving rows plus issues."""

    working = [LoadRow(source_row=row.source_row, values=dict(row.values)) for row in rows]
    op = _normalise_op(str(recipe.get("op") or ""))
    if op == "trim":
        return _apply_trim(working, recipe, target_entity=target_entity)
    if op == "case":
        return _apply_case(working, recipe, target_entity=target_entity)
    if op == "find_replace":
        return _apply_find_replace(working, recipe, target_entity=target_entity)
    if op == "number_normalise":
        return _apply_number_normalise(working, recipe, target_entity=target_entity)
    if op == "date_normalise":
        return _apply_date_normalise(working, recipe, target_entity=target_entity)
    if op == "dedupe":
        return _apply_dedupe(working, recipe, target_entity=target_entity)
    if op == "alias":
        return _apply_alias(
            working,
            recipe,
            target_entity=target_entity,
            resolver=resolver or AliasResolver(),
        )
    raise ValueError(f"Unknown recipe operation {recipe.get('op')!r}.")


def apply_recipes(
    rows: Iterable[LoadRow],
    recipes: Iterable[Mapping[str, Any]],
    *,
    target_entity: str = "",
    resolver: AliasResolver | None = None,
) -> tuple[list[LoadRow], list[LoadIssue]]:
    """Apply ordered recipes, accumulating one issue per changed cell."""

    current = list(rows)
    all_issues: list[LoadIssue] = []
    for recipe in recipes:
        current, issues = apply_recipe(
            current, recipe, target_entity=target_entity, resolver=resolver
        )
        all_issues.extend(issues)
    return current, all_issues
