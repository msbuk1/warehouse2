"""Guarded ``run_report_query`` tool and executor (feature 48 slice 2).

Implements AST-05 and AST-06 for the first of the three read tools. The
model never writes SQL: the tool arguments are the shared
:class:`~app.domains.reporting.querywriter.BuilderDefinition` shape, so the
dispatcher validates them strictly (``extra="forbid"``) and the query is
compiled by the same ``compile_builder`` the Query Writer uses.

What this module adds on top of the compiler:

* the assistant registry (:mod:`app.domains.assistant.registry`) is applied
  twice — the per-actor schema the model is offered is generated from it,
  and :func:`execute_run_report_query` refuses any view or column the actor
  may not see before anything is compiled or run;
* the actor's ``location_scope`` is injected server-side as an extra
  ``IN`` predicate the model cannot remove or widen;
* execution happens on a fresh connection under the reporting read-only
  safeguards (read-only role, statement timeout, row cap with an explicit
  truncation marker) through
  :func:`~app.domains.reporting.querywriter.run_on_reporting_connection`;
* every attempt is audited with metadata only — actor, view, columns, a
  filter hash, row count, duration and outcome. No ``QueryRun`` row is
  written, ``reports:query:run`` is never consulted, and neither SQL text
  nor bound parameters are stored anywhere (AST-06, ADR-0055 §2).

The chat loop that calls this tool is slice 2b; this slice ships the tool
definition and its executor with tests.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from typing import Any

from pydantic import BaseModel
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.core.config import Settings
from app.domains.assistant.redaction import allowlisted
from app.domains.assistant.registry import (
    AssistantQueryRefused,
    AssistantView,
    location_scope_values,
    require_view,
    visible_columns,
)
from app.domains.assistant.tools import ToolDefinition
from app.domains.identity.context import ActorContext
from app.domains.platform.audit import AuditService, json_safe
from app.domains.reporting.querywriter import (
    BuilderDefinition,
    BuilderFilter,
    QueryBlockedError,
    QueryExecutionError,
    QueryTimeoutError,
    ViewColumn,
    _adapt_param,
    compile_builder,
    introspect_views,
    run_on_reporting_connection,
)

logger = logging.getLogger(__name__)

RUN_REPORT_QUERY_TOOL = "run_report_query"

#: Serialised result budget for one tool result; past it rows are dropped
#: and ``truncated`` is set, so the model always sees an explicit marker.
MAX_RESULT_CHARS = 40_000

_QUERY_TOOL_DESCRIPTION = (
    "Run one read-only report query over an approved reporting view. "
    "You never write SQL: pass view, fields, filters, group_by, aggregates, "
    "sort and limit exactly as the schema summary in this conversation "
    "describes them, and only views and columns from that summary exist for "
    "you. Filters support value comparisons, is_null/is_not_null, in_list, "
    "contains, and a column-to-column comparison with column_ref (for "
    "example available lt reorder_point with column_ref set to "
    "reorder_point); a column_ref filter carries no value. Prefer group_by "
    "and aggregates over listing rows and adding them up yourself. For low "
    "stock, filter reorder_point is_not_null and available lt reorder_point. "
    "Your location scope is applied for you. Results are capped: when "
    "truncated is true, narrow the query or aggregate instead of paging. "
    'Sort entries use "key" (a column name), not "field". '
    "Worked example — count products per product type: "
    '{"view":"reporting_products","fields":[],"group_by":["type_code","type_name"],'
    '"aggregates":[{"field":"*","function":"count"}],'
    '"sort":[{"key":"type_code","direction":"asc"}],"limit":50}.'
)


def run_report_query_tool(
    *,
    actor: ActorContext,
    session: Session,
    settings: Settings,
    request_id: str | None = None,
) -> ToolDefinition:
    """Build the ``run_report_query`` tool bound to one actor and session.

    The handler runs the executor in the threadpool: it performs blocking
    database work on both the application session (metadata, audit) and the
    reporting connection (the query itself).
    """

    async def handler(arguments: BaseModel) -> dict[str, Any]:
        if not isinstance(arguments, BuilderDefinition):  # pragma: no cover - dispatcher guard
            raise TypeError("run_report_query expects a BuilderDefinition")
        return await run_in_threadpool(
            execute_run_report_query,
            arguments,
            actor=actor,
            session=session,
            settings=settings,
            request_id=request_id,
        )

    return ToolDefinition(
        name=RUN_REPORT_QUERY_TOOL,
        description=_QUERY_TOOL_DESCRIPTION,
        arguments_model=BuilderDefinition,
        handler=handler,
    )


def execute_run_report_query(
    definition: BuilderDefinition,
    *,
    actor: ActorContext,
    session: Session,
    settings: Settings,
    request_id: str | None = None,
) -> dict[str, Any]:
    """Authorise, compile and run one assistant report query (AST-06).

    Returns a result envelope (``view``, ``columns``, ``rows``,
    ``row_count``, ``truncated``) or a structured ``{"error": {code,
    message}}`` the model can recover from. Every path audits one metadata
    only event and writes no ``QueryRun``.
    """
    started = time.perf_counter()
    entry: AssistantView | None = None
    requested_columns: list[str] = []
    location_scoped = False
    try:
        entry = require_view(actor, definition.view)
        introspected = introspect_views(session)
        view_columns = introspected.get(entry.view)
        if not view_columns:
            raise AssistantQueryRefused(
                "PERMISSION_DENIED",
                f"You may not query '{definition.view}'. "
                "Pick a view from the schema you were given.",
            )
        allowed = visible_columns(actor, entry, view_columns)
        _require_visible_columns(definition, view_columns, allowed)
        scope = location_scope_values(actor, entry, session)
        if scope is not None and not scope:
            raise AssistantQueryRefused(
                "PERMISSION_DENIED",
                "You have no locations in scope, so this view returns nothing for you.",
            )
        effective = definition
        if scope is not None and entry.location_column is not None:
            effective = definition.model_copy(deep=True)
            effective.filters = [
                *definition.filters,
                _location_filter(entry.location_column, scope),
            ]
            location_scoped = True
        requested_columns = list(definition.fields) or [
            col.name for col in view_columns if not col.is_key
        ]
        cap = _effective_limit(definition, settings)
        compiled = compile_builder(
            effective,
            introspected,
            effective_limit=cap,
            visible_columns=allowed,
        )
        dsn = _reporting_dsn(settings)
        if not dsn:
            raise AssistantQueryRefused(
                "NOT_CONFIGURED",
                "Report queries are not configured on this server.",
            )
        db_columns, rows, row_truncated = run_on_reporting_connection(
            dsn,
            compiled.sql,
            {key: _adapt_param(value) for key, value in compiled.params.items()},
            cap=cap,
            timeout_ms=settings.query_timeout_ms,
        )
    except AssistantQueryRefused as exc:
        _audit(
            session=session,
            actor=actor,
            request_id=request_id,
            entry=entry,
            definition=definition,
            requested_columns=requested_columns,
            location_scoped=location_scoped,
            row_count=0,
            truncated=False,
            outcome="BLOCKED",
            error_code=exc.code,
            started=started,
        )
        return _error(exc.code, exc.message)
    except QueryBlockedError as exc:
        _audit(
            session=session,
            actor=actor,
            request_id=request_id,
            entry=entry,
            definition=definition,
            requested_columns=requested_columns,
            location_scoped=location_scoped,
            row_count=0,
            truncated=False,
            outcome="BLOCKED",
            error_code=exc.code,
            started=started,
        )
        return _error(exc.code, exc.message)
    except QueryTimeoutError:
        _audit(
            session=session,
            actor=actor,
            request_id=request_id,
            entry=entry,
            definition=definition,
            requested_columns=requested_columns,
            location_scoped=location_scoped,
            row_count=0,
            truncated=False,
            outcome="TIMEOUT",
            error_code="TIMEOUT",
            started=started,
        )
        return _error("TIMEOUT", "That query took too long and was stopped.")
    except QueryExecutionError as exc:
        _audit(
            session=session,
            actor=actor,
            request_id=request_id,
            entry=entry,
            definition=definition,
            requested_columns=requested_columns,
            location_scoped=location_scoped,
            row_count=0,
            truncated=False,
            outcome="ERROR",
            error_code=exc.code,
            started=started,
        )
        # The database's own message is not shown to the model: it is raw
        # database text (AST-10 asks for plain language, never internals).
        return _error(exc.code, "That query could not be run on this server.")

    if entry is None:  # pragma: no cover - every refusal path returns above
        return _error("PERMISSION_DENIED", "That view is not available.")

    payload_rows = json_safe(rows)
    truncated = row_truncated
    serialised = json.dumps(payload_rows, separators=(",", ":"))
    while len(serialised) > MAX_RESULT_CHARS and payload_rows:
        payload_rows.pop()
        truncated = True
        serialised = json.dumps(payload_rows, separators=(",", ":"))

    result: dict[str, Any] = {
        "view": entry.view,
        "columns": db_columns,
        "rows": payload_rows,
        "row_count": len(payload_rows),
        "truncated": truncated,
    }
    if truncated:
        result["warning"] = (
            "The result was capped. Narrow the filters, raise the grouping or "
            "use aggregates instead of pulling more rows."
        )
    _audit(
        session=session,
        actor=actor,
        request_id=request_id,
        entry=entry,
        definition=definition,
        requested_columns=requested_columns,
        location_scoped=location_scoped,
        row_count=len(payload_rows),
        truncated=truncated,
        outcome="SUCCEEDED",
        error_code=None,
        started=started,
    )
    return result


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _location_filter(column: str, scope: list[str]) -> BuilderFilter:
    """The injected server-side location predicate (AST-06)."""

    return BuilderFilter(field=column, operator="in_list", values=list(scope))


def _require_visible_columns(
    definition: BuilderDefinition,
    view_columns: list[ViewColumn],
    allowed: frozenset[str],
) -> None:
    """Refuse a hidden column anywhere in the request, in code (AST-06).

    Names that are not columns of this view at all are left to
    ``compile_builder``, which answers ``UNKNOWN_FIELD``.
    """

    present = {col.name for col in view_columns}
    names: list[str] = [*definition.fields, *definition.group_by]
    names.extend(agg.field for agg in definition.aggregates if agg.field != "*")
    for flt in definition.filters:
        names.append(flt.field)
        if flt.column_ref is not None:
            names.append(flt.column_ref)
    names.extend(sort.key for sort in definition.sort)
    for name in names:
        if name in present and name not in allowed:
            raise AssistantQueryRefused(
                "PERMISSION_DENIED",
                f"You may not use the column '{name}'. Use only the columns in your schema.",
            )


def _effective_limit(definition: BuilderDefinition, settings: Settings) -> int:
    wanted = definition.limit if definition.limit is not None else settings.query_default_limit
    return max(1, min(wanted, settings.query_max_limit))


def _reporting_dsn(settings: Settings) -> str | None:
    """The reporting-role DSN, mirroring the Query Writer service (QRY-04)."""

    if settings.environment == "test":
        return settings.test_reporting_database_dsn or settings.reporting_database_dsn
    return settings.reporting_database_dsn


def _error(code: str, message: str) -> dict[str, Any]:
    return {"error": {"code": code, "message": message}}


def _filter_hash(definition: BuilderDefinition) -> str:
    """Stable hash of the request's filters, group-by and sort (AST-06).

    Only the hash is audited: the filter values themselves are request
    content and never leave this function.
    """

    canonical = json.dumps(
        {
            "filters": [flt.model_dump(mode="json") for flt in definition.filters],
            "group_by": definition.group_by,
            "sort": [sort.model_dump(mode="json") for sort in definition.sort],
        },
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _audit(
    *,
    session: Session,
    actor: ActorContext,
    request_id: str | None,
    entry: AssistantView | None,
    definition: BuilderDefinition,
    requested_columns: list[str],
    location_scoped: bool,
    row_count: int,
    truncated: bool,
    outcome: str,
    error_code: str | None,
    started: float,
) -> None:
    """Record one metadata-only audit event for the attempt (AST-06).

    The payload is built here from enumerated, structurally content-free
    fields and filtered again against that enumeration: no SQL text, no
    bound parameters, no result rows and no request content can reach it.
    """

    metadata: dict[str, object] = {
        "event": "assistant.report_query",
        "assistant.tool.name": RUN_REPORT_QUERY_TOOL,
        "assistant.outcome": outcome.lower(),
        "error_code": error_code,
        "duration_ms": int((time.perf_counter() - started) * 1000),
        "view": entry.view if entry is not None else definition.view,
        "columns": requested_columns,
        "filter_hash": _filter_hash(definition),
        "group_by": list(definition.group_by),
        "row_count": row_count,
        "truncated": truncated,
        "location_scoped": location_scoped,
        "limit": definition.limit,
    }
    view_label = entry.view if entry is not None else definition.view
    safe = {key: value for key, value in metadata.items() if key in _AUDIT_FIELDS}
    logger.info("assistant.report_query", extra=allowlisted(metadata))
    AuditService(session).record(
        actor=actor.login,
        action="assistant.report_query",
        entity_type="assistant",
        entity_id=view_label,
        after=safe,
        request_id=request_id,
    )
    session.flush()


#: The only keys the audit event may carry. Everything else is dropped by
#: construction, so prompts, SQL and parameters cannot be added later by
#: accident.
_AUDIT_FIELDS: frozenset[str] = frozenset(
    {
        "event",
        "assistant.tool.name",
        "assistant.outcome",
        "error_code",
        "duration_ms",
        "view",
        "columns",
        "filter_hash",
        "group_by",
        "row_count",
        "truncated",
        "location_scoped",
        "limit",
    }
)


__all__ = [
    "MAX_RESULT_CHARS",
    "RUN_REPORT_QUERY_TOOL",
    "execute_run_report_query",
    "run_report_query_tool",
]
