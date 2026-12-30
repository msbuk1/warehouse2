"""Master-data reversal from the approved plan (DL-06).

Eligibility comes from the approved execution plan, not the selected mode:
any create operation makes the whole batch ineligible (HTTP 409,
``BATCH_NOT_REVERSIBLE``). For an eligible update-only batch every target
field is locked and compared against the value the batch wrote; any later
edit refuses the whole reversal with a conflict report and nothing is
written. Before-values are replayed through the owning handler in
``apply_values`` mode (see :class:`ImportContext`) inside one transaction.
The reversal outcome is appended to the batch summary evidence and audited;
created rows are never deleted or deactivated to simulate reversal.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError
from app.domains.identity.context import ActorContext
from app.domains.platform.audit import AuditService, json_safe
from app.domains.platform.imports.batch_service import ensure_import_definitions_registered
from app.domains.platform.imports.definition import (
    DEFAULT_IMPORT_REGISTRY,
    ImportContext,
    ImportDefinitionError,
    ImportDefinitionRegistry,
    ImportMode,
    ImportRow,
)
from app.domains.platform.imports.load_models import ImportBatchChange
from app.domains.platform.imports.loads.plans import canonical_json
from app.domains.platform.models import ImportBatch
from app.domains.platform.outbox import OutboxService


class BatchNotReversibleError(ConflictError):
    """The approved plan contains creates; reversal is refused (DL-06)."""

    code = "BATCH_NOT_REVERSIBLE"
    default_message = "This batch cannot be reversed because it created records."


def _values_match(left: Any, right: Any) -> bool:
    if left == right:
        return True
    if isinstance(left, bool) or isinstance(right, bool):
        return False
    if left is None or right is None:
        return False
    try:
        return Decimal(str(left)) == Decimal(str(right))
    except (InvalidOperation, ValueError):
        return bool(json_safe(left) == json_safe(right))


def _approved_plan(batch: ImportBatch) -> dict[str, Any] | None:
    plan = getattr(batch, "approved_plan", None)
    if isinstance(plan, dict):
        return plan
    summary_plan = (batch.summary or {}).get("approved_plan")
    return summary_plan if isinstance(summary_plan, dict) else None


def _change_values(session: Session, batch: ImportBatch) -> dict[tuple[str, str], dict[str, Any]]:
    """Map ``(natural_key_json, field)`` to before/after from change rows."""

    grouped: dict[tuple[str, str], dict[str, Any]] = {}
    if ImportBatchChange is None:
        return grouped
    rows = (
        session.execute(select(ImportBatchChange).where(ImportBatchChange.batch_id == batch.id))
        .scalars()
        .all()
    )
    for row in rows:
        grouped[(str(row.natural_key), str(row.field))] = {
            "before": row.before_value,
            "after": row.after_value,
            "source_row": row.source_row,
        }
    return grouped


def reverse_batch(
    session: Session,
    batch: ImportBatch,
    *,
    registry: ImportDefinitionRegistry | None = None,
    actor: str = "api",
    actor_context: ActorContext | None = None,
    request_id: str | None = None,
) -> dict[str, Any]:
    """Reverse an eligible update-only master batch atomically (DL-06)."""

    if registry is None or registry is DEFAULT_IMPORT_REGISTRY:
        ensure_import_definitions_registered()
    resolved_registry = registry or DEFAULT_IMPORT_REGISTRY
    definition = resolved_registry.get(batch.definition_key)
    if definition is None:
        raise ImportDefinitionError(f"Unknown import definition {batch.definition_key!r}.")
    if (
        actor_context is not None
        and definition.view_permission
        and not actor_context.has_permission(definition.view_permission)
    ):
        from app.core.errors import PermissionDeniedError

        raise PermissionDeniedError(
            "You do not have permission to perform this action.",
            details={"required_scope": definition.view_permission},
        )
    if (
        actor_context is not None
        and definition.edit_permission
        and not actor_context.has_permission(definition.edit_permission)
    ):
        from app.core.errors import PermissionDeniedError

        raise PermissionDeniedError(
            "You do not have permission to perform this action.",
            details={"required_scope": definition.edit_permission},
        )

    plan = _approved_plan(batch)
    if plan is None:
        raise BatchNotReversibleError(
            "This batch has no approved execution plan to reverse from.",
            details={"error_code": "BATCH_NOT_REVERSIBLE", "batch_id": str(batch.id)},
        )
    operations = [op for op in (plan.get("operations") or []) if isinstance(op, Mapping)]
    creates = [op for op in operations if op.get("operation") == "create"]
    if creates:
        raise BatchNotReversibleError(
            "This batch created records and cannot be reversed.",
            details={
                "error_code": "BATCH_NOT_REVERSIBLE",
                "batch_id": str(batch.id),
                "created_rows": [
                    {
                        "source_row": op.get("source_row"),
                        "natural_key": op.get("natural_key"),
                    }
                    for op in creates
                ],
            },
        )
    updates = [op for op in operations if op.get("operation") == "update"]
    if not updates:
        return {"reversed": False, "reason": "no_change", "batch_id": str(batch.id)}
    if not definition.is_plannable:
        raise BatchNotReversibleError(
            "This definition does not support plan-based reversal.",
            details={"error_code": "BATCH_NOT_REVERSIBLE", "batch_id": str(batch.id)},
        )

    changes = _change_values(session, batch)
    # Prefer the plan's before/after; fall back to change rows per field.
    targets: list[dict[str, Any]] = []
    for operation in updates:
        natural_key = list(operation.get("natural_key") or [])
        key_json = canonical_json(natural_key)
        before_values: dict[str, Any] = {}
        after_values: dict[str, Any] = {}
        plan_before = dict(operation.get("before") or {})
        plan_after = dict(operation.get("after") or {})
        fields = set(plan_before) | set(plan_after)
        for row_key, _values in changes.items():
            if row_key[0] == key_json:
                fields.add(row_key[1])
        for field_name in fields:
            change = changes.get((key_json, field_name))
            before_values[field_name] = (
                change["before"] if change is not None else plan_before.get(field_name)
            )
            after_values[field_name] = (
                change["after"] if change is not None else plan_after.get(field_name)
            )
        targets.append(
            {
                "source_row": int(operation.get("source_row") or 0),
                "natural_key": natural_key,
                "before": before_values,
                "after": after_values,
            }
        )
    targets.sort(key=lambda t: canonical_json(t["natural_key"]))

    conflicts: list[dict[str, Any]] = []
    currents: dict[str, dict[str, Any]] = {}
    for target in targets:
        synthetic = {
            column: value
            for column, value in zip(
                definition.effective_key_columns, target["natural_key"], strict=False
            )
        }
        current = definition.find_existing_values(session, synthetic) or {}
        current = dict(current)
        current.pop("__version__", None)
        currents[canonical_json(target["natural_key"])] = current
        for field_name, expected_after in target["after"].items():
            actual = current.get(field_name)
            if not _values_match(actual, expected_after):
                conflicts.append(
                    {
                        "natural_key": target["natural_key"],
                        "field": field_name,
                        "expected": json_safe(expected_after),
                        "current": json_safe(actual),
                        "source_row": target["source_row"],
                    }
                )
    if conflicts:
        raise ConflictError(
            "Records changed since the load; reversal refused and nothing was reverted.",
            details={"error_code": "REVERSAL_CONFLICT", "conflicts": conflicts},
        )

    def _checker(scope: str) -> bool:
        return actor_context.has_permission(scope) if actor_context is not None else False

    outer = session.begin_nested()
    failures: list[str] = []
    try:
        columns_by_name = {column.name: column for column in definition.columns}
        for target in targets:
            # Before-values arrive JSON-safe (decimals/dates as strings);
            # re-apply the column parsers so handlers receive typed values
            # wherever the definition declares a parser.
            before_values = {}
            for field_name, raw_value in dict(target["before"]).items():
                column = columns_by_name.get(field_name)
                if column is not None and column.parser is not None and isinstance(raw_value, str):
                    try:
                        before_values[field_name] = column.parser(raw_value)
                    except (ValueError, TypeError):
                        before_values[field_name] = raw_value
                else:
                    before_values[field_name] = raw_value
            key_values = {
                column: value
                for column, value in zip(
                    definition.effective_key_columns, target["natural_key"], strict=False
                )
            }
            merged_values = {**key_values, **before_values}
            row = ImportRow(
                row_number=target["source_row"],
                values={k: "" if v is None else str(v) for k, v in merged_values.items()},
                parsed=dict(merged_values),
            )
            context = ImportContext(
                session=session,
                actor=actor,
                mode=ImportMode.UPDATE,
                definition=definition,
                present_fields=frozenset(before_values),
                apply_values=dict(before_values),
                permission_checker=_checker,
            )
            row_savepoint = session.begin_nested()
            try:
                definition.handler(row, context)
            except Exception as exc:
                row_savepoint.rollback()
                failures.append(f"Row {target['source_row']}: {exc}")
            else:
                row_savepoint.commit()
        if failures:
            outer.rollback()
            raise ConflictError(
                "Reversal failed and was rolled back.",
                details={"error_code": "REVERSAL_CONFLICT", "failures": failures},
            )
        outer.commit()
    except ConflictError:
        raise
    except Exception:
        outer.rollback()
        raise

    reversed_at = datetime.now(UTC)
    summary = dict(batch.summary or {})
    summary["reversal"] = {
        "reversed_at": reversed_at.isoformat(),
        "actor": actor,
        "reversed_rows": len(targets),
        "fields": [
            {
                "source_row": target["source_row"],
                "natural_key": target["natural_key"],
                "field": field_name,
                "before": json_safe(target["after"].get(field_name)),
                "after": json_safe(target["before"].get(field_name)),
            }
            for target in targets
            for field_name in target["before"]
        ],
    }
    batch.summary = dict(summary)
    session.flush()
    AuditService(session).record(
        actor=actor,
        action="import.batch.reversed",
        entity_type="IMPORT_BATCH",
        entity_id=str(batch.id),
        source_document_type="IMPORT_BATCH",
        source_document_id=str(batch.id),
        before={"status": batch.status},
        after={"status": batch.status, "reversed_rows": len(targets)},
        request_id=request_id,
    )
    OutboxService(session).add(
        event_type="import.batch.reversed",
        aggregate_type="IMPORT_BATCH",
        aggregate_id=str(batch.id),
        payload={
            "batch_id": str(batch.id),
            "definition_key": batch.definition_key,
            "reversed_rows": len(targets),
        },
    )
    return {
        "reversed": True,
        "batch_id": str(batch.id),
        "reversed_rows": len(targets),
        "reversed_at": reversed_at.isoformat(),
    }
