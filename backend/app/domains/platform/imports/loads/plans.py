"""Canonical load-spec snapshots and execution plans (X-29, DL-01, DL-06).

Both snapshots are deterministic JSON: map keys sorted, recipe order
preserved, decimals as strings, dates in ISO form (via ``json_safe``).
Checksums are SHA-256 hex of that canonical text. The load spec excludes
session ID, actor, filename, validation results and database state; the
execution plan excludes generated numbers and timestamps.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from typing import Any

from app.domains.platform.audit import json_safe
from app.domains.platform.imports.definition import ImportDefinition

EXCLUDED_PLAN_FIELDS = frozenset({"id", "created_at", "updated_at"})


def canonical_json(value: Any) -> str:
    """Render a value as canonical JSON (sorted keys, JSON-safe leaves)."""

    return json.dumps(
        json_safe(value),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )


def sha256_hex(payload: str | bytes) -> str:
    raw = payload.encode("utf-8") if isinstance(payload, str) else payload
    return hashlib.sha256(raw).hexdigest()


def build_load_spec(
    *,
    definition: ImportDefinition,
    mapping: Mapping[str, Any] | None,
    recipes: Sequence[Any] | None,
    resolved_aliases: Mapping[str, Any] | None,
    options: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Build the pinned load-spec snapshot for one file (X-29)."""

    return {
        "definition_key": definition.key,
        "definition_version": definition.version,
        "mapping": dict(mapping or {}),
        "recipes": list(recipes or []),
        "resolved_aliases": dict(resolved_aliases or {}),
        "options": dict(options or {}),
    }


def load_spec_checksum(spec: Mapping[str, Any]) -> str:
    return sha256_hex(canonical_json(dict(spec)))


def _plan_values(values: Mapping[str, Any] | None) -> dict[str, Any]:
    cleaned: dict[str, Any] = {}
    for key, value in dict(values or {}).items():
        name = str(key)
        if name in EXCLUDED_PLAN_FIELDS or name.startswith("generated_"):
            continue
        cleaned[name] = json_safe(value)
    return cleaned


def plan_operation(
    *,
    source_row: int,
    operation: str,
    natural_key: Sequence[Any],
    values: Mapping[str, Any] | None = None,
    before: Mapping[str, Any] | None = None,
    after: Mapping[str, Any] | None = None,
    references: Mapping[str, Any] | None = None,
    expected_version: Any = None,
) -> dict[str, Any]:
    """Build one canonical plan operation (create/update/skip)."""

    operation_row: dict[str, Any] = {
        "source_row": source_row,
        "operation": operation,
        "natural_key": [json_safe(part) for part in natural_key],
        "values": _plan_values(values),
        "before": _plan_values(before),
        "after": _plan_values(after),
        "references": _plan_values(references),
    }
    if expected_version is not None:
        operation_row["expected_version"] = json_safe(expected_version)
    return operation_row


def build_execution_plan(
    *,
    definition_key: str,
    mode: str,
    operations: Sequence[Mapping[str, Any]],
    documents: Sequence[Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    """Build the canonical execution plan for one validated file.

    Transactional plans (DL-07) keep the stage 1 envelope and add a
    ``documents`` list: one ``{"group_key", "source_rows", "operations"}``
    entry per document group in first-source-row order, where
    ``operations`` are the definition's ``plan_document`` dicts. Master
    plans are unchanged (no ``documents`` key).
    """

    plan: dict[str, Any] = {
        "definition_key": definition_key,
        "mode": mode,
        "operations": [dict(operation) for operation in operations],
    }
    if documents is not None:
        plan["documents"] = [dict(document) for document in documents]
    return plan


def plan_checksum(plan: Mapping[str, Any]) -> str:
    return sha256_hex(canonical_json(dict(plan)))


def operation_counts(plan: Mapping[str, Any] | None) -> dict[str, int]:
    """Count create/update/skip operations in a plan."""

    counts = {"create": 0, "update": 0, "skip": 0}
    if not plan:
        return counts
    for operation in plan.get("operations") or []:
        name = str(operation.get("operation", ""))
        if name in counts:
            counts[name] += 1
    return counts
