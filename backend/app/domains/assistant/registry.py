"""Assistant view registry (feature 48 slice 2; AST-06, maintainer decision 5).

The registry is the server-side map that decision 5 and ADR-0055 §3 require:
every approved reporting view carries the **existing** domain view permission
that already governs it, financial columns are marked as additionally
requiring ``assistant:finance:view``, and views that carry a location
dimension name the column the server injects the actor's location scope
through. Nothing here invents a permission: the eleven hand-written
``reporting_*`` views reuse feature 21's financial/operational report
scopes, and the generated record views reuse the record type's own
``view_permission`` (feature 40 / INS-05).

Two independent controls implement AST-06:

* :func:`per_actor_schema` renders the schema summary the model is offered;
  views and columns the actor may not see are **absent**, not merely
  refused.
* :func:`visible_columns` / :func:`require_view` are consulted again by the
  executor before anything is compiled or run, so a hidden view or column
  requested directly (hallucinated or injected) is refused in code.

Company-wide views (``location_column is None``) expose no location
dimension at all, so there is no predicate to inject; they stay governed by
their domain view scope, which is the broader scope the redesign spec asks
for. The mapping below is the reviewable record of that decision.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from app.domains.identity.context import ActorContext
from app.domains.identity.policy import ASSISTANT_USE_PERMISSION
from app.domains.reporting.querywriter import ViewColumn

__all__ = [
    "ASSISTANT_VIEWS",
    "FINANCE_PERMISSION",
    "AssistantQueryRefused",
    "AssistantView",
    "location_scope_values",
    "per_actor_schema",
    "require_view",
    "visible_columns",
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
        location_column="location_id",
        finance_columns=frozenset({"wac"}),
    ),
    "reporting_stock_movements": AssistantView(
        view="reporting_stock_movements",
        permission="reports:operational:view",
        location_column="location_id",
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
        location_column="location_id",
        finance_columns=frozenset({"unit_cost"}),
    ),
    "reporting_shipment_lines": AssistantView(
        view="reporting_shipment_lines",
        permission="reports:operational:view",
        finance_columns=frozenset({"cogs_unit_cost"}),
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


def location_scope_values(actor: ActorContext, entry: AssistantView) -> list[str] | None:
    """The actor's location scope for ``entry``, or ``None`` when unrestricted.

    ``None`` means no predicate is injected (unrestricted actor, or a view
    with no location dimension). An empty scope is an empty list: the actor
    is restricted to no locations at all, and the executor refuses rather
    than running a company-wide query.
    """

    if entry.company_wide or actor.location_scope is None:
        return None
    return sorted(actor.location_scope)
