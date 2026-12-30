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

from sqlalchemy import inspect, select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError
from app.domains.identity.context import ActorContext
from app.domains.platform.audit import AuditService, json_safe
from app.domains.platform.imports.batch_service import ensure_import_definitions_registered
from app.domains.platform.imports.definition import (
    DEFAULT_IMPORT_REGISTRY,
    DocumentReversalRefused,
    ImportContext,
    ImportDefinition,
    ImportDefinitionError,
    ImportDefinitionRegistry,
    ImportMode,
    ImportRow,
)
from app.domains.platform.imports.load_models import ImportBatchChange, ImportDocumentResult
from app.domains.platform.imports.loads.issues import LoadIssue, LoadIssueKind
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


def _document_results(session: Session, batch: ImportBatch) -> list[Any]:
    """Persisted document results for a batch, in stable order (DL-07)."""

    bind = session.get_bind()
    if bind is not None and not inspect(bind).has_table("import_document_result"):
        return []  # schema track not migrated yet; master batches unaffected
    return list(
        session.execute(
            select(ImportDocumentResult)
            .where(ImportDocumentResult.batch_id == batch.id)
            .order_by(
                ImportDocumentResult.document_group_key,
                ImportDocumentResult.id,
            )
        )
        .scalars()
        .all()
    )


def _reverse_transactional_documents(
    session: Session,
    batch: ImportBatch,
    definition: ImportDefinition,
    document_results: list[Any],
    *,
    actor: str = "api",
    actor_context: ActorContext | None = None,
    request_id: str | None = None,
) -> dict[str, Any]:
    """Reverse a transactional batch per persisted document (DL-07).

    Each COMMITTED document is reversed through the definition's
    ``reverse_document`` compensating command in its own savepoint.
    Documents already REVERSED (or already REVERSAL_REFUSED) are never
    re-run, so retries are safe; a refused document does not stop the
    others. Every outcome is persisted on the document result, audited,
    and appended to the batch summary reversal record.
    """

    def _checker(scope: str) -> bool:
        return actor_context.has_permission(scope) if actor_context is not None else False

    try:
        effective_mode = ImportMode(batch.mode)
    except ValueError:  # pragma: no cover - mode is CHECK-constrained
        effective_mode = ImportMode.CREATE

    entries: list[dict[str, Any]] = []
    reversed_documents = 0
    refused_documents = 0
    for doc_result in document_results:
        entry: dict[str, Any] = {
            "group_key": doc_result.document_group_key,
            "document_result_id": str(doc_result.id),
            "document_type": doc_result.document_type,
            "document_id": (
                str(doc_result.document_id) if doc_result.document_id is not None else None
            ),
            "document_number": doc_result.document_number,
            "outcome": doc_result.outcome,
            "detail": doc_result.reversal_outcome,
        }
        if doc_result.outcome in {"REVERSED", "REVERSAL_REFUSED"}:
            # Retry safety: a completed (or refused) compensation is final.
            entries.append(entry)
            if doc_result.outcome == "REVERSED":
                reversed_documents += 1
            else:
                refused_documents += 1
            continue
        if doc_result.outcome != "COMMITTED":
            entries.append(entry)
            continue

        context = ImportContext(
            session=session,
            actor=actor,
            mode=effective_mode,
            definition=definition,
            permission_checker=_checker,
            batch_id=batch.id,
            request_id=request_id,
        )
        before_outcome = doc_result.outcome
        savepoint = session.begin_nested()
        try:
            detail = definition.reverse_document_for(session, doc_result, context)
        except DocumentReversalRefused as exc:
            savepoint.rollback()
            refusal = LoadIssue(
                kind=LoadIssueKind.REVERSAL_REFUSED,
                source_row=None,
                field="",
                message=exc.message,
                target_entity=definition.key,
                stage="reversal",
            )
            existing_issues = (
                [dict(issue) for issue in (doc_result.issues or []) if isinstance(issue, dict)]
                if isinstance(doc_result.issues, list)
                else []
            )
            doc_result.outcome = "REVERSAL_REFUSED"
            doc_result.issues = [*existing_issues, refusal.as_dict()]
            session.flush()
            refused_documents += 1
            entry["outcome"] = "REVERSAL_REFUSED"
            entry["detail"] = None
            entries.append(entry)
            AuditService(session).record(
                actor=actor,
                action="import.document.reversal_refused",
                entity_type="IMPORT_DOCUMENT_RESULT",
                entity_id=str(doc_result.id),
                source_document_type="IMPORT_BATCH",
                source_document_id=str(batch.id),
                before={"status": before_outcome},
                after={
                    "status": "REVERSAL_REFUSED",
                    "document_group_key": doc_result.document_group_key,
                    "message": exc.message,
                },
                request_id=request_id,
            )
        except Exception as exc:
            savepoint.rollback()
            doc_result.reversal_outcome = {"error": str(exc)}
            session.flush()
            entry["outcome"] = doc_result.outcome
            entry["detail"] = doc_result.reversal_outcome
            entries.append(entry)
            AuditService(session).record(
                actor=actor,
                action="import.document.reversal_failed",
                entity_type="IMPORT_DOCUMENT_RESULT",
                entity_id=str(doc_result.id),
                source_document_type="IMPORT_BATCH",
                source_document_id=str(batch.id),
                before={"status": before_outcome},
                after={
                    "status": doc_result.outcome,
                    "document_group_key": doc_result.document_group_key,
                    "error": str(exc),
                },
                request_id=request_id,
            )
        else:
            savepoint.commit()
            doc_result.outcome = "REVERSED"
            doc_result.reversal_outcome = json_safe(detail)
            session.flush()
            reversed_documents += 1
            entry["outcome"] = "REVERSED"
            entry["detail"] = doc_result.reversal_outcome
            entries.append(entry)
            AuditService(session).record(
                actor=actor,
                action="import.document.reversed",
                entity_type="IMPORT_DOCUMENT_RESULT",
                entity_id=str(doc_result.id),
                source_document_type="IMPORT_BATCH",
                source_document_id=str(batch.id),
                before={"status": before_outcome},
                after={
                    "status": "REVERSED",
                    "document_group_key": doc_result.document_group_key,
                    "document_type": doc_result.document_type,
                    "document_number": doc_result.document_number,
                },
                request_id=request_id,
            )

    reversed_at = datetime.now(UTC)
    summary = dict(batch.summary or {})
    summary["reversal"] = {
        "reversed_at": reversed_at.isoformat(),
        "actor": actor,
        "documents": entries,
        "reversed_documents": reversed_documents,
        "refused_documents": refused_documents,
    }
    batch.summary = summary
    session.flush()
    OutboxService(session).add(
        event_type="import.batch.reversed",
        aggregate_type="IMPORT_BATCH",
        aggregate_id=str(batch.id),
        payload={
            "batch_id": str(batch.id),
            "definition_key": batch.definition_key,
            "reversed_documents": reversed_documents,
            "refused_documents": refused_documents,
        },
    )
    return {
        "reversed": reversed_documents > 0,
        "batch_id": str(batch.id),
        "documents": entries,
        "reversed_documents": reversed_documents,
        "refused_documents": refused_documents,
        "reversed_at": reversed_at.isoformat(),
    }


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
    # Transactional batches reverse per persisted document (DL-07); the
    # action permission is the definition's create/posting permission.
    action_permission = definition.edit_permission
    if definition.is_transactional:
        action_permission = definition.create_permission or definition.edit_permission
    if (
        actor_context is not None
        and action_permission
        and not actor_context.has_permission(action_permission)
    ):
        from app.core.errors import PermissionDeniedError

        raise PermissionDeniedError(
            "You do not have permission to perform this action.",
            details={"required_scope": action_permission},
        )

    document_results = _document_results(session, batch)
    if document_results:
        return _reverse_transactional_documents(
            session,
            batch,
            definition,
            document_results,
            actor=actor,
            actor_context=actor_context,
            request_id=request_id,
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
                handler = definition.handler
                if handler is None:  # transactional batches branch away earlier
                    raise ImportDefinitionError(
                        f"Import definition {definition.key!r} has no row handler."
                    )
                handler(row, context)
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
