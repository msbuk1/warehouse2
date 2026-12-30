"""Snapshot derivations for the offline golden gate (feature 48, slice 2d part 2a).

The shipped golden set names a derivation per ``data_assertions`` entry. Each
function here derives the *expected* value from the restored snapshot in the
same session that grades the turn, so expected values follow the seed instead
of of the calendar (decision 16).

The derivations mirror the read paths the three assistant tools use —
``run_report_query`` compiles a ``BuilderDefinition``, ``search_all`` broadens
word by word until something matches — but they only ``SELECT``: grading a run
never writes, audits or changes the snapshot it grades.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.domains.assistant.golden import (
    GoldenError,
    load_seeded_actor,
    register_snapshot_assertion,
)
from app.domains.assistant.lookup import _collect, _target_types
from app.domains.assistant.registry import ASSISTANT_VIEWS, location_scope_values
from app.domains.reporting.querywriter import (
    BuilderDefinition,
    BuilderFilter,
    compile_builder,
    introspect_views,
)

#: Every item in the shipped set runs as a seeded actor fixture; an assertion
#: may name a different login with ``"actor"`` instead of inheriting admin.
DEFAULT_ACTOR = "admin"

_PSGLACEHOLDER = re.compile(r"%\((\w+)\)s")


def _actor_login(arguments: Mapping[str, Any]) -> str:
    return str(arguments.get("actor") or DEFAULT_ACTOR)


def _row_cap(limit: int | None, settings: Settings) -> int:
    """The same cap ``run_report_query`` applies to a compiled query."""
    wanted = limit if limit is not None else settings.query_default_limit
    return max(1, min(wanted, settings.query_max_limit))


def report_row_count(session: Session, arguments: Mapping[str, Any]) -> int:
    """Rows the expected ``run_report_query`` call returns for this builder.

    ``arguments`` is the builder the model is expected to send: ``view`` plus
    any of ``fields``, ``filters``, ``group_by``, ``aggregates``, ``sort`` and
    ``limit``. The actor's injected location scope is applied the way the tool
    applies it, so a scoped actor's expected count never widens.
    """
    settings = get_settings()
    payload = {key: value for key, value in arguments.items() if key != "actor"}
    try:
        definition = BuilderDefinition.model_validate(payload)
    except Exception as exc:
        raise GoldenError(f"report_row_count: invalid builder arguments: {exc}") from exc

    entry = ASSISTANT_VIEWS.get(definition.view)
    if entry is None:
        raise GoldenError(
            f"report_row_count: {definition.view!r} is not a view the assistant may query."
        )

    if entry.location_column is not None:
        actor = load_seeded_actor(session, settings, _actor_login(arguments))
        scope = location_scope_values(actor, entry)
        if scope is not None:
            if not scope:
                # The tool refuses with an error envelope and no rows.
                return 0
            definition = definition.model_copy(
                update={
                    "filters": [
                        *definition.filters,
                        BuilderFilter(
                            field=entry.location_column,
                            operator="in_list",
                            values=sorted(scope),
                        ),
                    ]
                }
            )

    compiled = compile_builder(
        definition,
        introspect_views(session),
        effective_limit=_row_cap(definition.limit, settings),
    )
    # compile_builder emits psycopg ``%(name)s`` placeholders for the
    # reporting connection; the grading session is a SQLAlchemy session, so
    # the same statement is bound with its ``:name`` form.
    sql = _PSGLACEHOLDER.sub(r":\1", compiled.sql)
    rows = session.execute(text(sql), dict(compiled.params)).fetchall()
    return len(rows)


def search_results(session: Session, arguments: Mapping[str, Any]) -> list[dict[str, Any]]:
    """The ``search_all`` results the expected lookup returns for this query.

    ``arguments`` accepts ``query`` (required), optional ``types``, optional
    ``limit`` and optional ``actor``. The broaden-one-word-at-a-time loop is
    the tool's own, so a query that only matches after broadening derives the
    same rows the tool would return.
    """
    settings = get_settings()
    payload = {key: value for key, value in arguments.items() if key != "actor"}
    query = payload.pop("query", None)
    if not isinstance(query, str) or not query.strip():
        raise GoldenError("search_results: 'query' must be a non-empty string.")
    types = payload.pop("types", None)
    limit = payload.pop("limit", None)
    if payload:
        raise GoldenError("search_results: unknown argument(s) " + ", ".join(sorted(payload)) + ".")
    if limit is not None and not isinstance(limit, int):
        raise GoldenError("search_results: 'limit' must be an integer.")

    actor = load_seeded_actor(session, settings, _actor_login(arguments))
    targets = _target_types(actor, list(types) if types else None)
    cap = _row_cap(limit, settings)
    words = query.split()
    matches: list[dict[str, Any]] = []
    used_words = len(words)
    while used_words >= 1:
        matches, _counts = _collect(targets, " ".join(words[:used_words]), cap, actor, session)
        if matches:
            break
        used_words -= 1
    return matches[:cap]


def search_match_count(session: Session, arguments: Mapping[str, Any]) -> int:
    """Number of records the expected ``search_all`` call returns."""
    return len(search_results(session, arguments))


def register_golden_assertions() -> None:
    """Register every derivation the shipped golden set names (idempotent)."""
    register_snapshot_assertion("report_row_count", report_row_count)
    register_snapshot_assertion("search_results", search_results)
    register_snapshot_assertion("search_match_count", search_match_count)
