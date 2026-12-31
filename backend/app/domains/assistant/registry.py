"""Assistant view and record registry (feature 48 slice 2; AST-06, decisions 5 and 22).

The registry is the server-side map that decision 5 and ADR-0055 §3 require:
every approved reporting view carries the **existing** domain view permission
that already governs it, financial columns are marked as additionally
requiring ``assistant:finance:view``, and views that carry a location
dimension name the column the server injects the actor's location scope
through. Nothing here invents a permission: the hand-written
``reporting_*`` views reuse existing domain view scopes (feature 21's
financial/operational report scopes, and since issue 199 the budget,
supplier-item and price-list scopes that already govern those records),
and the generated record views reuse the record type's own
``view_permission`` (feature 40 / INS-05).

The same map covers the record types ``search_all`` and ``get_record`` look
up (decision 22, slice 2b1): :data:`ASSISTANT_RECORDS` is built from feature
40's ``RECORD_TYPES``, so each record type keeps its own ``view_permission``,
and its financial fields are the finance columns of the view that already
marks them — the record's generated view, or for a document (which has none,
ADR-0052) its hand-written line view.

Two independent controls implement AST-06:

* :func:`per_actor_schema` renders the schema summary the model is offered;
  views and columns the actor may not see are **absent**, not merely
  refused.
* :func:`visible_columns` / :func:`require_view` are consulted again by the
  executor before anything is compiled or run, so a hidden view or column
  requested directly (hallucinated or injected) is refused in code.
* :func:`require_record_type` and :func:`visible_record_fields` do the same
  for the entity lookup tools: a record type the actor may not view is
  refused, and a financial field is dropped unless the actor also holds
  ``assistant:finance:view``.

Company-wide views (``location_column is None``) expose no location
dimension at all, so there is no predicate to inject; they stay governed by
their domain view scope, which is the broader scope the redesign spec asks
for. No record type holds location data either (feature 40, question 2:
``location_scope`` is used only in identity and stock counts), so
:data:`ASSISTANT_RECORDS` records ``location_column = None`` for every one of
them and both lookup tools apply a scope predicate only if that changes. The
mapping below is the reviewable record of those decisions.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from app.domains.identity.context import ActorContext
from app.domains.identity.policy import ASSISTANT_USE_PERMISSION
from app.domains.reporting.field_catalogue import FieldSpec, RecordTypeSpec
from app.domains.reporting.inspector import FieldAccess, field_access
from app.domains.reporting.querywriter import ViewColumn
from app.domains.reporting.record_types import RECORD_TYPES

__all__ = [
    "ASSISTANT_RECORDS",
    "ASSISTANT_VIEWS",
    "FINANCE_PERMISSION",
    "AssistantQueryRefused",
    "AssistantRecord",
    "AssistantView",
    "location_scope_values",
    "per_actor_schema",
    "record_in_location_scope",
    "require_record_type",
    "require_view",
    "visible_columns",
    "visible_record_fields",
    "visible_record_types",
    "visible_views",
]

FINANCE_PERMISSION = "assistant:finance:view"


class AssistantQueryRefused(Exception):
    """A registry or visibility refusal, carrying only a code and a message.

    The executor turns this into the structured ``{error: {code, message}}``
    envelope the model can recover from and audits it; the message is written
    by us and never embeds request content.
    """

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class AssistantView:
    """One approved view as the assistant may expose it."""

    view: str
    permission: str
    #: Column the server injects the actor's ``location_scope`` into, or
    #: ``None`` when the view has no location dimension (company-wide).
    location_column: str | None = None
    #: Columns whose values are cost, price or margin and therefore also
    #: require ``assistant:finance:view`` (decision 5).
    finance_columns: frozenset[str] = field(default_factory=frozenset)

    @property
    def company_wide(self) -> bool:
        return self.location_column is None


ASSISTANT_VIEWS: dict[str, AssistantView] = {
    # Feature 21 financial reports (reports:financial:view).
    "reporting_journal_lines": AssistantView(
        view="reporting_journal_lines", permission="reports:financial:view"
    ),
    "reporting_account_daily_balances": AssistantView(
        view="reporting_account_daily_balances", permission="reports:financial:view"
    ),
    "reporting_sales_invoice_lines": AssistantView(
        view="reporting_sales_invoice_lines", permission="reports:financial:view"
    ),
    "reporting_purchase_invoice_lines": AssistantView(
        view="reporting_purchase_invoice_lines",
        permission="reports:financial:view",
        finance_columns=frozenset({"unit_cost", "expected_unit_cost", "price_variance_amount"}),
    ),
    "reporting_allocations": AssistantView(
        view="reporting_allocations", permission="reports:financial:view"
    ),
    # Feature 21 operational reports (reports:operational:view).
    "reporting_stock_balances": AssistantView(
        view="reporting_stock_balances",
        permission="reports:operational:view",
        location_column="location_code",
        finance_columns=frozenset({"wac"}),
    ),
    "reporting_stock_movements": AssistantView(
        view="reporting_stock_movements",
        permission="reports:operational:view",
        location_column="location_code",
        finance_columns=frozenset({"unit_cost"}),
    ),
    "reporting_sales_order_lines": AssistantView(
        view="reporting_sales_order_lines",
        permission="reports:operational:view",
        finance_columns=frozenset({"unit_price"}),
    ),
    "reporting_purchase_order_lines": AssistantView(
        view="reporting_purchase_order_lines",
        permission="reports:operational:view",
        finance_columns=frozenset({"unit_cost"}),
    ),
    "reporting_goods_receipt_lines": AssistantView(
        view="reporting_goods_receipt_lines",
        permission="reports:operational:view",
        location_column="location_code",
        finance_columns=frozenset({"unit_cost"}),
    ),
    "reporting_shipment_lines": AssistantView(
        view="reporting_shipment_lines",
        permission="reports:operational:view",
        finance_columns=frozenset({"cogs_unit_cost"}),
    ),
    # Budget, supplier-item and price-list views (issue 199): the scopes
    # that already govern budgets, products and customer pricing.
    "reporting_budgets": AssistantView(
        view="reporting_budgets",
        permission="reports:financial:view",
        finance_columns=frozenset({"amount"}),
    ),
    "reporting_supplier_items": AssistantView(
        view="reporting_supplier_items",
        permission="catalog:product:view",
        finance_columns=frozenset({"unit_cost"}),
    ),
    "reporting_price_lists": AssistantView(
        view="reporting_price_lists",
        permission="sales:pricing:view",
        finance_columns=frozenset({"unit_price"}),
    ),
    # Generated record views (feature 40): the record's own view permission.
    "reporting_customers": AssistantView(
        view="reporting_customers", permission="partners:customer:view"
    ),
    "reporting_suppliers": AssistantView(
        view="reporting_suppliers", permission="partners:supplier:view"
    ),
    "reporting_products": AssistantView(
        view="reporting_products",
        permission="catalog:product:view",
        finance_columns=frozenset({"retail_price", "wac"}),
    ),
}


def require_view(actor: ActorContext, view: str) -> AssistantView:
    """Return the registry entry for ``view`` or refuse (AST-06).

    Every assistant tool call runs for an actor that holds
    ``assistant:use``, so that is checked first. An unregistered view, a
    view the actor's domain scope does not cover, and a view requested
    without assistant access are all refused with the same
    ``PERMISSION_DENIED`` code, so the model learns nothing about which
    views exist behind the permission wall.
    """

    if not actor.has_permission(ASSISTANT_USE_PERMISSION):
        raise AssistantQueryRefused(
            "PERMISSION_DENIED",
            "You do not have access to the assistant.",
        )
    entry = ASSISTANT_VIEWS.get(view.lower())
    if entry is None or not actor.has_permission(entry.permission):
        raise AssistantQueryRefused(
            "PERMISSION_DENIED",
            f"You may not query '{view}'. Pick a view from the schema you were given.",
        )
    return entry


def visible_columns(
    actor: ActorContext,
    entry: AssistantView,
    columns: list[ViewColumn],
) -> frozenset[str]:
    """The column names of ``entry`` this actor may see (AST-06).

    A financial column is visible only when the actor also holds
    ``assistant:finance:view``; everything else follows the view permission
    already checked by :func:`require_view`.
    """

    finance_ok = actor.has_permission(FINANCE_PERMISSION)
    return frozenset(
        col.name for col in columns if finance_ok or col.name not in entry.finance_columns
    )


def visible_views(
    actor: ActorContext,
    introspected: dict[str, list[ViewColumn]],
) -> dict[str, list[ViewColumn]]:
    """The per-actor schema: hidden views and columns are absent (AST-06)."""

    visible: dict[str, list[ViewColumn]] = {}
    for view, columns in introspected.items():
        entry = ASSISTANT_VIEWS.get(view)
        if entry is None or not actor.has_permission(entry.permission):
            continue
        allowed = visible_columns(actor, entry, columns)
        kept = [col for col in columns if col.name in allowed]
        if kept:
            visible[view] = kept
    return visible


def per_actor_schema(
    actor: ActorContext,
    introspected: dict[str, list[ViewColumn]],
) -> dict[str, list[dict[str, Any]]]:
    """JSON-ready view/column summary the model is offered (decision 22).

    Views and columns the actor may not see never appear, so the schema the
    model sees is the schema it is held to at execution time.
    """

    return {
        view: [
            {"name": col.name, "category": col.category, "data_type": col.data_type}
            for col in columns
        ]
        for view, columns in visible_views(actor, introspected).items()
    }


def location_scope_values(
    actor: ActorContext, entry: AssistantView, session: Any = None
) -> list[str] | None:
    """The actor's location scope for ``entry``, or ``None`` when unrestricted.

    ``None`` means no predicate is injected (unrestricted actor, or a view
    with no location dimension). An empty scope is an empty list: the actor
    is restricted to no locations at all, and the executor refuses rather
    than running a company-wide query.

    The views now key locations by ``location_code`` (issue 198), while the
    stored scope holds location UUIDs (the same values stock counts and
    identity check with ``allows_location``). When a ``session`` is given,
    UUID scope values are translated to the location's code; a UUID that
    names no location is dropped, so an unresolvable scope fails closed
    (an empty list) instead of widening. Scope values that are not UUIDs
    are already codes and pass through unchanged. Without a session the
    raw scope is returned, for callers that only shape a schema.
    """

    if entry.company_wide or actor.location_scope is None:
        return None
    values = sorted(actor.location_scope)
    if session is None:
        return values
    return _translate_location_scope(session, values)


def _translate_location_scope(session: Any, values: list[str]) -> list[str]:
    """Map location UUID scope values to codes; drop unknown UUIDs."""

    import uuid

    from sqlalchemy import select

    from app.domains.warehouse.models import Location

    uuids: list[uuid.UUID] = []
    codes: list[str] = []
    for value in values:
        try:
            uuids.append(uuid.UUID(value))
        except ValueError:
            codes.append(value)
    if uuids:
        rows = session.execute(
            select(Location.id, Location.code).where(Location.id.in_(uuids))
        ).all()
        by_id = {str(row_id): code for row_id, code in rows}
        translated = [by_id[str(item)] for item in uuids if str(item) in by_id]
        # Location codes are unique per warehouse, not globally, so a code
        # that also names a location outside the scope would widen the
        # predicate. Drop those codes: the scope fails closed (AST-06).
        if translated:
            holders = session.execute(
                select(Location.id, Location.code).where(Location.code.in_(translated))
            ).all()
            scoped_ids = {str(item) for item in uuids}
            ambiguous = {code for row_id, code in holders if str(row_id) not in scoped_ids}
            codes.extend(code for code in translated if code not in ambiguous)
    return sorted(codes)


# ---------------------------------------------------------------------------
# Record types: what search_all and get_record may look up (decision 22)
# ---------------------------------------------------------------------------

#: How each record type identifies and names itself in a search result:
#: ``(code field, name field)``. These are identity fields only — a
#: financial column is never projected into a search result.
_RECORD_IDENTITY: dict[str, tuple[str, str]] = {
    "customer": ("code", "name"),
    "supplier": ("code", "name"),
    "product": ("sku", "description"),
    "sales_order": ("document_number", "customer_name"),
    "purchase_order": ("document_number", "supplier_name"),
    "sales_invoice": ("document_number", "customer_name"),
}

#: A document has no generated view (ADR-0052), so its financial fields are
#: the ones its hand-written line view marks under decision 5.
_DOCUMENT_LINE_VIEWS: dict[str, str] = {
    "sales_order": "reporting_sales_order_lines",
    "purchase_order": "reporting_purchase_order_lines",
    "sales_invoice": "reporting_sales_invoice_lines",
}


@dataclass(frozen=True)
class AssistantRecord:
    """One record type as the assistant may look it up (INS-03, decision 22).

    ``permission`` is the record type's own ``view_permission`` from feature
    40 — nothing here invents a scope. ``location_column`` names the column
    the actor's location scope is checked against, or ``None`` when the
    record type holds no location data.
    """

    key: str
    label: str
    permission: str
    #: Column that identifies the record in search results and by code.
    code_field: str
    #: Column that names the record for the model.
    name_field: str
    #: Fields that are cost, price or margin and therefore also require
    #: ``assistant:finance:view`` (decision 5).
    finance_fields: frozenset[str] = field(default_factory=frozenset)
    #: Column the server checks the actor's ``location_scope`` against, or
    #: ``None`` when the record type has no location dimension.
    location_column: str | None = None

    @property
    def company_wide(self) -> bool:
        return self.location_column is None


def _finance_fields_for(record: RecordTypeSpec) -> frozenset[str]:
    """The finance columns 2a already marks for this record type (decision 5)."""

    view = record.view_name or _DOCUMENT_LINE_VIEWS.get(record.key)
    if view is None:  # pragma: no cover - every declared record type maps
        return frozenset()
    entry = ASSISTANT_VIEWS.get(view)
    if entry is None:  # pragma: no cover - the registry covers every view
        return frozenset()
    return entry.finance_columns


ASSISTANT_RECORDS: dict[str, AssistantRecord] = {
    key: AssistantRecord(
        key=record.key,
        label=record.label,
        permission=record.view_permission,
        code_field=_RECORD_IDENTITY[key][0],
        name_field=_RECORD_IDENTITY[key][1],
        finance_fields=_finance_fields_for(record),
    )
    for key, record in RECORD_TYPES.items()
    if key in _RECORD_IDENTITY
}


def require_record_type(actor: ActorContext, key: str) -> AssistantRecord:
    """Return the record type ``key`` for this actor, or refuse (AST-06).

    Every assistant tool call runs for an actor that holds
    ``assistant:use``, so that is checked first. An unknown record type and
    a record type the actor's view scope does not cover are refused with the
    same ``PERMISSION_DENIED`` code and message shape as
    :func:`require_view`, so the model learns nothing about which record
    types exist behind the permission wall.
    """

    if not actor.has_permission(ASSISTANT_USE_PERMISSION):
        raise AssistantQueryRefused(
            "PERMISSION_DENIED",
            "You do not have access to the assistant.",
        )
    record = ASSISTANT_RECORDS.get(key.strip().lower())
    if record is None or not actor.has_permission(record.permission):
        raise AssistantQueryRefused(
            "PERMISSION_DENIED",
            f"You may not look up '{key}'. Use only the record types you were given.",
        )
    return record


def visible_record_types(actor: ActorContext) -> list[AssistantRecord]:
    """The record types this actor may look up, in declaration order (AST-06)."""

    return [
        record for record in ASSISTANT_RECORDS.values() if actor.has_permission(record.permission)
    ]


def visible_record_fields(
    actor: ActorContext,
    record: AssistantRecord,
    specs: list[FieldSpec],
) -> list[FieldSpec]:
    """The declared fields of ``record`` this actor may see (INS-05, decision 5).

    A field is dropped when the catalogue hides it, when it is Restricted
    behind a permission the actor lacks, or when it is one of the record's
    financial fields and the actor does not hold ``assistant:finance:view``.
    """

    finance_ok = actor.has_permission(FINANCE_PERMISSION)
    return [
        spec
        for spec in specs
        if field_access(actor, spec) is FieldAccess.VISIBLE
        and (finance_ok or spec.key not in record.finance_fields)
    ]


def record_in_location_scope(
    actor: ActorContext,
    record: AssistantRecord,
    location_value: Any,
) -> bool:
    """Whether one record's location value is inside the actor's scope (AST-06).

    A record type with no location dimension (``location_column is None``) is
    company-wide: there is no value to check and the record stays governed by
    its view permission, exactly like a company-wide view. A location-scoped
    record whose location value is missing fails closed.
    """

    if record.company_wide or actor.location_scope is None:
        return True
    if location_value is None:
        return False
    return actor.allows_location(str(location_value))
