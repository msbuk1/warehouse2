"""``search_all`` and ``get_record``: safe entity lookup (feature 48 slice 2b1).

Implements AST-05 and AST-06 for the other two of v1's three read tools
(maintainer decision 22). Both run for the authenticated actor with
``assistant:use`` and reuse what feature 40 already declares instead of a
second search or a second record reader:

* the record types, their own ``view_permission`` (INS-03) and their
  financial fields come from
  :data:`~app.domains.assistant.registry.ASSISTANT_RECORDS`, so nothing here
  invents a permission;
* ``search_all`` calls each record type's own list service through its
  existing ``search`` argument and projects only the record's identity
  fields (code and name), so no financial column can leave the tool;
* ``get_record`` reads one record through
  :class:`~app.domains.reporting.inspector.InspectorService`, so INS-05
  field visibility applies unchanged, and then drops the registry's
  financial fields unless the actor holds ``assistant:finance:view``
  (decision 5);
* the actor's location scope is applied wherever a record type declares a
  location dimension. None does today — feature 40's question 2 records that
  ``location_scope`` is used only in identity and stock counts — which the
  registry states explicitly as ``location_column = None`` and
  :func:`~app.domains.assistant.registry.record_in_location_scope` enforces
  when that changes.

Guardrails match slice 2a: strict argument validation happens at the
dispatcher (``extra="forbid"``, strict types, so a malformed call never
reaches a handler), nothing writes, no ``QueryRun`` row is created, and each
attempt produces one metadata-only audit event carrying actor, tool, record
type, outcome and duration — never the search text, the identifier, bound
parameters or record contents. The only request-derived value in the audit
is a SHA-256 of the search text, the same one-way marker slice 2a records as
``filter_hash``.

No provider call happens anywhere in this module: the chat engine that will
call these tools is slice 2b2, and every test here runs on fixtures.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
import uuid
from collections.abc import Callable
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.core.config import Settings
from app.core.errors import NotFoundError, PermissionDeniedError
from app.domains.assistant.query import MAX_RESULT_CHARS
from app.domains.assistant.redaction import allowlisted
from app.domains.assistant.registry import (
    ASSISTANT_RECORDS,
    AssistantQueryRefused,
    AssistantRecord,
    record_in_location_scope,
    require_record_type,
    visible_record_fields,
    visible_record_types,
)
from app.domains.assistant.tools import ToolDefinition
from app.domains.catalog.service import ProductService
from app.domains.identity.context import ActorContext
from app.domains.partners.service import CustomerService, SupplierService
from app.domains.platform.audit import AuditService, json_safe
from app.domains.purchasing.orders.services import PurchaseOrderService
from app.domains.reporting.field_catalogue import RecordTypeSpec
from app.domains.reporting.inspector import FieldValue, InspectorService
from app.domains.reporting.record_types import RECORD_TYPES
from app.domains.sales.invoices.services import SalesInvoiceService
from app.domains.sales.orders.services import SalesOrderService

logger = logging.getLogger(__name__)

SEARCH_ALL_TOOL = "search_all"
GET_RECORD_TOOL = "get_record"

#: Longest search text accepted from the model; it also bounds how many
#: auto-broaden attempts can run, since each attempt drops one word.
SEARCH_QUERY_MAX_CHARS = 100

#: Rows of a document's ``lines`` relation returned by ``get_record``.
GET_RECORD_MAX_LINES = 20

_SEARCH_TOOL_DESCRIPTION = (
    "Find records by name, code or number across the record types you may "
    "view: customers, suppliers, products, sales orders, purchase orders and "
    "sales invoices. Pass the words you know, for example 'acme widgets' or "
    "'SKU-1001'; each word is matched anywhere in a record's code or name, "
    "case-insensitively. Optionally pass types to search only those record "
    "types. Results carry record_type, id, code and name — pass the id to "
    "get_record to read one in full. If nothing matches, words are dropped "
    "from the end of your query until something does and broadened is true. "
    "Results are capped: when truncated is true, use fewer words or pass "
    "types instead of asking for more rows."
)

_GET_RECORD_TOOL_DESCRIPTION = (
    "Read one record in full by record type plus exactly one of id or code "
    "(the SKU, customer or supplier code, or document number). Only record "
    "types you may view exist for you, and only fields you may see are "
    "returned: financial fields need your finance permission, so they are "
    "absent without it. related counts and the first lines page are included "
    "where the record has them. A record that does not exist and a record you "
    "may not see answer the same way."
)


# ---------------------------------------------------------------------------
# Argument schemas (strict; the dispatcher validates with extra="forbid")
# ---------------------------------------------------------------------------


class SearchAllArguments(BaseModel):
    """Strict arguments for ``search_all``."""

    model_config = ConfigDict(extra="forbid")

    query: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True,
            min_length=1,
            max_length=SEARCH_QUERY_MAX_CHARS,
        ),
    ]
    types: list[str] | None = Field(default=None, max_length=len(ASSISTANT_RECORDS))
    limit: int | None = Field(default=None, ge=1)


class GetRecordArguments(BaseModel):
    """Strict arguments for ``get_record``: a type plus one identifier."""

    model_config = ConfigDict(extra="forbid")

    record_type: str = Field(min_length=1, max_length=64)
    id: str | None = Field(default=None, max_length=64)
    code: str | None = Field(default=None, min_length=1, max_length=100)

    @model_validator(mode="after")
    def _exactly_one_identifier(self) -> GetRecordArguments:
        if (self.id is None) == (self.code is None):
            raise ValueError("pass exactly one of id or code")
        return self


# ---------------------------------------------------------------------------
# The existing per-record-type list services (no second search implementation)
# ---------------------------------------------------------------------------

#: ``record type -> (session, search text, limit) -> rows``. Each adapter
#: calls the domain service the list screen already uses, so search behaviour
#: (which columns match, ordering, active filters) stays the single one.
ListRows = Callable[[Session, str, int], list[Any]]


def _list_customers(session: Session, text: str, limit: int) -> list[Any]:
    return CustomerService(session).list(offset=0, limit=limit, search=text)[0]


def _list_suppliers(session: Session, text: str, limit: int) -> list[Any]:
    return SupplierService(session).list(offset=0, limit=limit, search=text)[0]


def _list_products(session: Session, text: str, limit: int) -> list[Any]:
    return ProductService(session).list(offset=0, limit=limit, search=text)[0]


def _list_sales_orders(session: Session, text: str, limit: int) -> list[Any]:
    return SalesOrderService(session).list_orders(offset=0, limit=limit, search=text)[0]


def _list_purchase_orders(session: Session, text: str, limit: int) -> list[Any]:
    return PurchaseOrderService(session).list_orders(offset=0, limit=limit, search=text)[0]


def _list_sales_invoices(session: Session, text: str, limit: int) -> list[Any]:
    return SalesInvoiceService(session).list_invoices(offset=0, limit=limit, search=text)[0]


_LISTERS: dict[str, ListRows] = {
    "customer": _list_customers,
    "supplier": _list_suppliers,
    "product": _list_products,
    "sales_order": _list_sales_orders,
    "purchase_order": _list_purchase_orders,
    "sales_invoice": _list_sales_invoices,
}


# ---------------------------------------------------------------------------
# Tool definitions (AST-05: read only, no helper, no write)
# ---------------------------------------------------------------------------


def search_all_tool(
    *,
    actor: ActorContext,
    session: Session,
    settings: Settings,
    request_id: str | None = None,
) -> ToolDefinition:
    """Build the ``search_all`` tool bound to one actor and session.

    The handler runs the executor in the threadpool: it performs blocking
    database reads on the application session.
    """

    async def handler(arguments: BaseModel) -> dict[str, Any]:
        if not isinstance(arguments, SearchAllArguments):  # pragma: no cover - dispatcher guard
            raise TypeError("search_all expects SearchAllArguments")
        return await run_in_threadpool(
            execute_search_all,
            arguments,
            actor=actor,
            session=session,
            settings=settings,
            request_id=request_id,
        )

    return ToolDefinition(
        name=SEARCH_ALL_TOOL,
        description=_SEARCH_TOOL_DESCRIPTION,
        arguments_model=SearchAllArguments,
        handler=handler,
    )


def get_record_tool(
    *,
    actor: ActorContext,
    session: Session,
    settings: Settings,
    request_id: str | None = None,
) -> ToolDefinition:
    """Build the ``get_record`` tool bound to one actor and session."""

    async def handler(arguments: BaseModel) -> dict[str, Any]:
        if not isinstance(arguments, GetRecordArguments):  # pragma: no cover - dispatcher guard
            raise TypeError("get_record expects GetRecordArguments")
        return await run_in_threadpool(
            execute_get_record,
            arguments,
            actor=actor,
            session=session,
            settings=settings,
            request_id=request_id,
        )

    return ToolDefinition(
        name=GET_RECORD_TOOL,
        description=_GET_RECORD_TOOL_DESCRIPTION,
        arguments_model=GetRecordArguments,
        handler=handler,
    )


# ---------------------------------------------------------------------------
# search_all
# ---------------------------------------------------------------------------


def execute_search_all(
    arguments: SearchAllArguments,
    *,
    actor: ActorContext,
    session: Session,
    settings: Settings,
    request_id: str | None = None,
) -> dict[str, Any]:
    """Resolve words to records across the record types this actor may view.

    Returns a result envelope (``results``, ``count``, ``record_types``,
    ``broadened``, ``truncated``) or a structured ``{"error": {code,
    message}}`` the model can recover from. Every path audits one
    metadata-only event and writes no ``QueryRun``.
    """
    started = time.perf_counter()
    types: list[AssistantRecord] = []
    try:
        types = _target_types(actor, arguments.types)
        cap = _effective_limit(arguments.limit, settings)
        words = arguments.query.split()
        matches: list[dict[str, Any]] = []
        counts: dict[str, int] = {}
        used_words = len(words)
        while used_words >= 1:
            matches, counts = _collect(types, " ".join(words[:used_words]), cap, actor, session)
            if matches:
                break
            used_words -= 1
        broadened = bool(matches) and used_words < len(words)
        truncated = len(matches) > cap or any(count >= cap for count in counts.values())
        results = matches[:cap]
        serialised = json.dumps(results, separators=(",", ":"))
        while len(serialised) > MAX_RESULT_CHARS and results:
            results.pop()
            truncated = True
            serialised = json.dumps(results, separators=(",", ":"))
    except AssistantQueryRefused as exc:
        _audit(
            session=session,
            actor=actor,
            request_id=request_id,
            action="assistant.search_all",
            entity_id=",".join(arguments.types) if arguments.types else "all",
            outcome="blocked",
            error_code=exc.code,
            started=started,
            metadata={
                "assistant.tool.name": SEARCH_ALL_TOOL,
                "record_types": list(arguments.types) if arguments.types else [],
                "match_count": 0,
                "broadened": False,
                "truncated": False,
                "search_hash": _search_hash(arguments.query),
                "location_scoped": False,
            },
            allowed=_SEARCH_AUDIT_FIELDS,
        )
        return _error(exc.code, exc.message)
    except Exception:
        # The exception text is content-adjacent and never reaches this
        # module's caller or a log record (AST-03); the attempt is still
        # audited with metadata only.
        _audit(
            session=session,
            actor=actor,
            request_id=request_id,
            action="assistant.search_all",
            entity_id=",".join(arguments.types) if arguments.types else "all",
            outcome="error",
            error_code="TOOL_ERROR",
            started=started,
            metadata={
                "assistant.tool.name": SEARCH_ALL_TOOL,
                "record_types": [record.key for record in types],
                "match_count": 0,
                "broadened": False,
                "truncated": False,
                "search_hash": _search_hash(arguments.query),
                "location_scoped": False,
            },
            allowed=_SEARCH_AUDIT_FIELDS,
        )
        return _error("TOOL_ERROR", "That lookup could not be run on this server.")

    payload: dict[str, Any] = {
        "results": results,
        "count": len(results),
        "record_types": [record.key for record in types],
        "broadened": broadened,
        "truncated": truncated,
        "location_scoped": any(not record.company_wide for record in types),
    }
    if not results:
        payload["warning"] = (
            "No records matched. Try fewer or different words, or check the record type."
        )
    elif truncated:
        payload["warning"] = (
            "The result was capped. Use fewer words or pass types to narrow the search."
        )
    _audit(
        session=session,
        actor=actor,
        request_id=request_id,
        action="assistant.search_all",
        entity_id=",".join(record.key for record in types),
        outcome="succeeded",
        error_code=None,
        started=started,
        metadata={
            "assistant.tool.name": SEARCH_ALL_TOOL,
            "record_types": [record.key for record in types],
            "match_count": len(results),
            "broadened": broadened,
            "truncated": truncated,
            "limit": cap,
            "search_hash": _search_hash(arguments.query),
            "location_scoped": payload["location_scoped"],
        },
        allowed=_SEARCH_AUDIT_FIELDS,
    )
    return payload


def _target_types(actor: ActorContext, requested: list[str] | None) -> list[AssistantRecord]:
    """The record types to search: an explicit list, or every viewable type.

    An explicit list is validated one entry at a time, so a type the actor
    may not view (or an unknown name) is refused rather than silently
    dropped — the model must not learn that a hidden type exists, and must
    not believe a search covered a type it did not.
    """
    if not requested:
        types = visible_record_types(actor)
        if not types:
            raise AssistantQueryRefused(
                "PERMISSION_DENIED",
                "You have no record types you may look up.",
            )
        return types
    chosen: list[AssistantRecord] = []
    seen: set[str] = set()
    for key in requested:
        record = require_record_type(actor, key)
        if record.key not in seen:
            seen.add(record.key)
            chosen.append(record)
    return chosen


def _collect(
    types: list[AssistantRecord],
    text: str,
    cap: int,
    actor: ActorContext,
    session: Session,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """One broadening attempt: identity rows per type plus per-type counts."""

    matches: list[dict[str, Any]] = []
    counts: dict[str, int] = {}
    for record in types:
        lister = _LISTERS.get(record.key)
        if lister is None:  # pragma: no cover - every record type has a lister
            counts[record.key] = 0
            continue
        kept = [
            row
            for row in lister(session, text, cap)
            if record.location_column is None
            or record_in_location_scope(actor, record, getattr(row, record.location_column, None))
        ]
        counts[record.key] = len(kept)
        for row in kept:
            matches.append(_identity(record, row))
    return matches, counts


def _identity(record: AssistantRecord, row: Any) -> dict[str, Any]:
    """The identity projection of one row: type, id, code and name only."""

    return {
        "record_type": record.key,
        "id": str(row.id),
        "code": json_safe(getattr(row, record.code_field, None)),
        "name": json_safe(getattr(row, record.name_field, None)),
    }


# ---------------------------------------------------------------------------
# get_record
# ---------------------------------------------------------------------------


class _RecordNotFound(Exception):
    """A record that is missing, of another type, or outside the scope.

    All three produce the same code and message, so the answer never reveals
    whether a record the actor may not see exists.
    """

    code = "NOT_FOUND"
    message = "That record was not found."


def execute_get_record(
    arguments: GetRecordArguments,
    *,
    actor: ActorContext,
    session: Session,
    settings: Settings,
    request_id: str | None = None,
) -> dict[str, Any]:
    """Read one record's visible fields, or refuse (AST-06, INS-05).

    The record type's own view permission is re-checked in code, the field
    list comes from the feature-40 catalogue filtered by INS-05 sensitivity
    and the registry's finance columns, and a record outside the actor's
    scope answers exactly like one that does not exist.
    """
    started = time.perf_counter()
    record: AssistantRecord | None = None
    try:
        record = require_record_type(actor, arguments.record_type)
        cap = _effective_limit(None, settings)
        record_id = _resolve_identifier(record, arguments, session, cap)
        if record_id is None:
            raise _RecordNotFound()
        spec = RECORD_TYPES[record.key]
        inspector = InspectorService(session, actor)
        values = inspector.values(spec, record_id)
        if record.location_column is not None and not record_in_location_scope(
            actor, record, _location_value(values, record.location_column)
        ):
            raise _RecordNotFound()
        visible = visible_record_fields(actor, record, list(spec.fields))
        fields = {
            field.key: json_safe(values[field.key].value)
            for field in visible
            if field.key in values
        }
        links: dict[str, Any] = {}
        for spec_field in visible:
            entry = values.get(spec_field.key)
            if entry is None or entry.link is None:
                continue
            links[spec_field.key] = {
                "table": entry.link.table,
                "code": entry.link.code,
                "name": entry.link.name,
                "can_open": entry.link.can_open,
            }
        related = [
            {"key": relation.key, "label": relation.label, "count": count}
            for relation, count in inspector.counts(spec, record_id)
        ]
        lines = _lines_page(actor, record, spec, inspector, record_id, settings)
    except AssistantQueryRefused as exc:
        _audit_record(
            session=session,
            actor=actor,
            request_id=request_id,
            record_type=arguments.record_type,
            identifier_kind=_identifier_kind(arguments),
            outcome="blocked",
            error_code=exc.code,
            started=started,
            metadata={"field_count": 0, "related_count": 0, "lines_count": 0, "truncated": False},
        )
        return _error(exc.code, exc.message)
    except (NotFoundError, _RecordNotFound):
        # The inspector's own "not found" is converted here, so its wording
        # (which names the record type and label) never reaches the model and
        # every not-found answer is byte-identical.
        _audit_record(
            session=session,
            actor=actor,
            request_id=request_id,
            record_type=record.key if record is not None else arguments.record_type,
            identifier_kind=_identifier_kind(arguments),
            outcome="not_found",
            error_code=_RecordNotFound.code,
            started=started,
            metadata={"field_count": 0, "related_count": 0, "lines_count": 0, "truncated": False},
        )
        return _error(_RecordNotFound.code, _RecordNotFound.message)
    except PermissionDeniedError:
        # Defence in depth: every relation permission is checked before the
        # inspector is asked for it, so this cannot normally fire.
        _audit_record(
            session=session,
            actor=actor,
            request_id=request_id,
            record_type=record.key if record is not None else arguments.record_type,
            identifier_kind=_identifier_kind(arguments),
            outcome="blocked",
            error_code="PERMISSION_DENIED",
            started=started,
            metadata={"field_count": 0, "related_count": 0, "lines_count": 0, "truncated": False},
        )
        return _error("PERMISSION_DENIED", "You may not look up that record.")
    except Exception:
        # Same rule as search_all: the exception text never leaves this
        # module, and the attempt is still audited with metadata only.
        _audit_record(
            session=session,
            actor=actor,
            request_id=request_id,
            record_type=record.key if record is not None else arguments.record_type,
            identifier_kind=_identifier_kind(arguments),
            outcome="error",
            error_code="TOOL_ERROR",
            started=started,
            metadata={"field_count": 0, "related_count": 0, "lines_count": 0, "truncated": False},
        )
        return _error("TOOL_ERROR", "That lookup could not be run on this server.")

    payload: dict[str, Any] = {
        "record_type": record.key,
        "label": record.label,
        "id": str(record_id),
        "fields": fields,
        "links": links,
        "related": related,
        "location_scoped": not record.company_wide,
    }
    if lines is not None:
        payload["lines"] = lines
    _audit_record(
        session=session,
        actor=actor,
        request_id=request_id,
        record_type=record.key,
        identifier_kind=_identifier_kind(arguments),
        outcome="succeeded",
        error_code=None,
        started=started,
        metadata={
            "field_count": len(fields),
            "related_count": len(related),
            "lines_count": len(lines["rows"]) if lines is not None else 0,
            "truncated": bool(lines and lines["truncated"]),
            "location_scoped": not record.company_wide,
        },
    )
    return payload


def _resolve_identifier(
    record: AssistantRecord,
    arguments: GetRecordArguments,
    session: Session,
    cap: int,
) -> uuid.UUID | None:
    """Turn the supplied id or code into a record id, or ``None`` if absent.

    A code is resolved through the same list service ``search_all`` uses, so
    a case-insensitive exact match on the record's own code field wins
    (forgiving exact-code lookup); anything else, including a malformed id,
    is simply not found.
    """
    if arguments.id is not None:
        try:
            return uuid.UUID(arguments.id.strip())
        except ValueError:
            return None
    code = (arguments.code or "").strip()
    if not code:
        return None
    lister = _LISTERS.get(record.key)
    if lister is None:  # pragma: no cover - every record type has a lister
        return None
    wanted = code.lower()
    for row in lister(session, code, cap):
        value = getattr(row, record.code_field, None)
        if value is not None and str(value).strip().lower() == wanted:
            candidate = getattr(row, "id", None)
            return uuid.UUID(str(candidate)) if candidate is not None else None
    return None


def _location_value(values: dict[str, FieldValue], column: str) -> Any:
    """The record's location value, or ``None`` when it is not visible."""

    entry = values.get(column)
    return None if entry is None else entry.value


def _lines_page(
    actor: ActorContext,
    record: AssistantRecord,
    spec: RecordTypeSpec,
    inspector: InspectorService,
    record_id: uuid.UUID,
    settings: Settings,
) -> dict[str, Any] | None:
    """The record's ``lines`` relation, permission- and finance-filtered."""

    relation = next((item for item in spec.relations if item.key == "lines"), None)
    if relation is None or not actor.has_permission(relation.view_permission):
        return None
    page_size = max(1, min(GET_RECORD_MAX_LINES, settings.query_max_limit))
    page = inspector.related(spec, record_id, "lines", page=1, page_size=page_size)
    visible = visible_record_fields(actor, record, list(page.relation.fields))
    columns = [field.key for field in visible]
    rows: list[dict[str, Any]] = []
    for row_id, values in page.rows:
        row: dict[str, Any] = {"id": str(row_id)}
        row.update({key: json_safe(values[key].value) for key in columns if key in values})
        rows.append(row)
    return {
        "columns": columns,
        "rows": rows,
        "truncated": page.total > len(page.rows),
    }


def _identifier_kind(arguments: GetRecordArguments) -> str:
    return "id" if arguments.id is not None else "code"


# ---------------------------------------------------------------------------
# Shared helpers
# ---------------------------------------------------------------------------


def _effective_limit(limit: int | None, settings: Settings) -> int:
    wanted = limit if limit is not None else settings.query_default_limit
    return max(1, min(wanted, settings.query_max_limit))


def _search_hash(query: str) -> str:
    """Stable hash of the search text (AST-06).

    Only the hash is audited: the text itself is request content and never
    leaves this function, exactly like slice 2a's ``filter_hash``.
    """
    return hashlib.sha256(query.encode("utf-8")).hexdigest()


def _error(code: str, message: str) -> dict[str, Any]:
    return {"error": {"code": code, "message": message}}


def _audit(
    *,
    session: Session,
    actor: ActorContext,
    request_id: str | None,
    action: str,
    entity_id: str,
    outcome: str,
    error_code: str | None,
    started: float,
    metadata: dict[str, object],
    allowed: frozenset[str],
) -> None:
    """Record one metadata-only audit event for a search attempt (AST-06)."""

    payload: dict[str, object] = dict(metadata)
    payload.update(
        {
            "event": action,
            "assistant.outcome": outcome,
            "error_code": error_code,
            "duration_ms": int((time.perf_counter() - started) * 1000),
        }
    )
    safe = {key: value for key, value in payload.items() if key in allowed}
    logger.info(action, extra=allowlisted(payload))
    AuditService(session).record(
        actor=actor.login,
        action=action,
        entity_type="assistant",
        entity_id=entity_id,
        after=safe,
        request_id=request_id,
    )
    session.flush()


def _audit_record(
    *,
    session: Session,
    actor: ActorContext,
    request_id: str | None,
    record_type: str,
    identifier_kind: str,
    outcome: str,
    error_code: str | None,
    started: float,
    metadata: dict[str, object],
) -> None:
    """Record one metadata-only audit event for a ``get_record`` attempt.

    The record type, the kind of identifier supplied and the outcome are
    metadata; the identifier value, the field values and the record's
    contents never reach the payload.
    """
    payload: dict[str, object] = {
        "assistant.tool.name": GET_RECORD_TOOL,
        "record_type": record_type,
        "identifier_kind": identifier_kind,
        **metadata,
    }
    _audit(
        session=session,
        actor=actor,
        request_id=request_id,
        action="assistant.get_record",
        entity_id=record_type,
        outcome=outcome,
        error_code=error_code,
        started=started,
        metadata=payload,
        allowed=_RECORD_AUDIT_FIELDS,
    )


#: The only keys each audit event may carry. Everything else is dropped by
#: construction, so the search text, identifiers, field values, result rows
#: and SQL cannot be added later by accident.
_SEARCH_AUDIT_FIELDS: frozenset[str] = frozenset(
    {
        "event",
        "assistant.tool.name",
        "assistant.outcome",
        "error_code",
        "duration_ms",
        "record_types",
        "match_count",
        "broadened",
        "truncated",
        "limit",
        "search_hash",
        "location_scoped",
    }
)

_RECORD_AUDIT_FIELDS: frozenset[str] = frozenset(
    {
        "event",
        "assistant.tool.name",
        "assistant.outcome",
        "error_code",
        "duration_ms",
        "record_type",
        "identifier_kind",
        "field_count",
        "related_count",
        "lines_count",
        "truncated",
        "location_scoped",
    }
)

__all__ = [
    "GET_RECORD_MAX_LINES",
    "GET_RECORD_TOOL",
    "SEARCH_ALL_TOOL",
    "SEARCH_QUERY_MAX_CHARS",
    "GetRecordArguments",
    "SearchAllArguments",
    "execute_get_record",
    "execute_search_all",
    "get_record_tool",
    "search_all_tool",
]
