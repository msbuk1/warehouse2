"""Query report writer core (feature 22, QRY-01...QRY-09; ADR-0009).

Two surfaces share one read-only execution path:

- a visual builder that compiles one approved view per query into
  parameterised SQL (values are always bound parameters, QRY-02), and
- a raw ``SELECT``/``WITH`` mode guarded by a hand-rolled scanner that
  rejects extra statements, comments, writes, DDL and any relation outside
  the approved views (QRY-03, QRY-08).

Execution always uses a fresh connection under the dedicated read-only
reporting database role (QRY-04) — never the application role — with a
per-session statement timeout and a hard row cap detected by fetching one
extra row. Every attempt, including blocked and timed-out ones, is recorded
in run history and audited on the application session (QRY-05); result rows
are never stored.
"""

from __future__ import annotations

import re
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Literal

import psycopg
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.domains.platform.audit import AuditService, json_safe
from app.domains.reporting.models import QueryRun
from app.domains.reporting.record_types import RECORD_TYPES

APPROVED_VIEWS: tuple[str, ...] = (
    "reporting_journal_lines",
    "reporting_account_daily_balances",
    "reporting_sales_invoice_lines",
    "reporting_purchase_invoice_lines",
    "reporting_allocations",
    "reporting_stock_balances",
    "reporting_stock_movements",
    "reporting_sales_order_lines",
    "reporting_purchase_order_lines",
    "reporting_goods_receipt_lines",
    "reporting_shipment_lines",
    # Hand-written master-data and budget views (issue 199).
    "reporting_budgets",
    "reporting_supplier_items",
    "reporting_price_lists",
    # Generated from the field catalogue (feature 40, INS-07).
    *(record.view_name for record in RECORD_TYPES.values() if record.view_name),
)

MAX_RAW_SQL_LENGTH = 20_000
AUDIT_STATEMENT_CHARS = 4_000
CUSTOM_QUERY_REPORT_KEY = "custom_query"

_FORBIDDEN_WORDS = frozenset(
    {
        "INSERT",
        "UPDATE",
        "DELETE",
        "MERGE",
        "CREATE",
        "ALTER",
        "DROP",
        "TRUNCATE",
        "GRANT",
        "REVOKE",
        "COPY",
        "CALL",
        "DO",
        "BEGIN",
        "COMMIT",
        "ROLLBACK",
        "SAVEPOINT",
        "SET",
        "VACUUM",
        "ANALYZE",
        "EXPLAIN",
        "INTO",
    }
)

_DANGEROUS_FUNCTIONS = frozenset(
    {
        "PG_READ_FILE",
        "PG_READ_BINARY_FILE",
        "PG_LS_DIR",
        "PG_LS_WALDIR",
        "PG_LOGDIR_LS",
        "PG_STAT_FILE",
        "LO_IMPORT",
        "LO_EXPORT",
        "PG_CANCEL_BACKEND",
        "PG_TERMINATE_BACKEND",
    }
)

_NUMERIC_TYPES = frozenset(
    {"smallint", "integer", "bigint", "numeric", "real", "double precision", "money"}
)
_DATE_TYPES = frozenset({"date", "timestamp without time zone", "timestamp with time zone"})
_IDENT_RE = re.compile(r"^[a-z_][a-z0-9_]*$")
_PARAM_RE = re.compile(r":([A-Za-z_][A-Za-z0-9_]*)")


class QueryBlockedError(RuntimeError):
    """The statement was rejected before execution (audited, QRY-03/QRY-05)."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class QueryTimeoutError(RuntimeError):
    """The reporting statement timeout fired (audited, QRY-04/QRY-05)."""

    def __init__(self, message: str = "Query timed out.") -> None:
        super().__init__(message)
        self.code = "TIMEOUT"
        self.message = message


class QueryExecutionError(RuntimeError):
    """Execution failed on the reporting connection (audited, QRY-05)."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class ViewColumn:
    name: str
    category: str  # numeric | date | bool | jsonb | text
    data_type: str
    is_key: bool  # opaque UUID key or *_ids map the visual builder hides by default


def _is_key_column(name: str, data_type: str) -> bool:
    """Whether a view column is a GUID key or an id-map (QRY-09).

    Since migration ``20261231_0082`` (issue 198) no approved view exposes a
    UUID column or an ``*_ids`` map — rows are keyed by natural codes — so
    this marks nothing in the current views and the builder's default field
    set excludes nothing. It stays as the guard for any future view that
    reintroduces an opaque key.
    """

    return data_type.lower() == "uuid" or name.endswith("_ids")


def introspect_views(session: Session) -> dict[str, list[ViewColumn]]:
    """Return column metadata for the approved views from the app session."""

    rows = session.execute(
        text(
            """
            SELECT table_name, column_name, data_type
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = ANY(:views)
            ORDER BY table_name, ordinal_position
            """
        ),
        {"views": list(APPROVED_VIEWS)},
    ).fetchall()
    views: dict[str, list[ViewColumn]] = {name: [] for name in APPROVED_VIEWS}
    for table_name, column_name, data_type in rows:
        if table_name not in views:
            continue
        views[table_name].append(
            ViewColumn(
                name=str(column_name),
                category=_category(str(data_type)),
                data_type=str(data_type),
                is_key=_is_key_column(str(column_name), str(data_type)),
            )
        )
    return views


def _category(data_type: str) -> str:
    lowered = data_type.lower()
    if lowered in _NUMERIC_TYPES:
        return "numeric"
    if lowered in _DATE_TYPES:
        return "date"
    if lowered == "boolean":
        return "bool"
    if lowered in {"json", "jsonb"}:
        return "jsonb"
    return "text"


# ---------------------------------------------------------------------------
# Scanner
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _Token:
    kind: str  # WORD | IDENT | STRING | PARAM | SYMBOL
    value: str


def _scan(sql: str) -> list[_Token]:
    """Tokenise SQL outside string literals, quoted identifiers and comments.

    Comments raise immediately (QRY-03): they are the classic way to hide a
    second statement. Dollar-quoted and single-quoted strings become STRING
    tokens so keywords inside literals never trigger the checks.
    """

    tokens: list[_Token] = []
    i, n = 0, len(sql)
    while i < n:
        ch = sql[i]
        if ch.isspace():
            i += 1
            continue
        if sql.startswith("--", i) or sql.startswith("/*", i):
            raise QueryBlockedError("COMMENT_NOT_ALLOWED", "SQL comments are not allowed.")
        if ch == "'":
            escape = (
                i > 0
                and sql[i - 1] in ("E", "e")
                and (i < 2 or not (sql[i - 2].isalnum() or sql[i - 2] == "_"))
            )
            j = i + 1
            while j < n:
                if escape and sql[j] == "\\":
                    j += 2
                    continue
                if sql[j] == "'":
                    if j + 1 < n and sql[j + 1] == "'":
                        j += 2
                        continue
                    break
                j += 1
            tokens.append(_Token("STRING", sql[i : j + 1]))
            i = j + 1
            continue
        if ch == "$":
            match = re.match(r"\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$", sql[i:])
            if match:
                tag = match.group(0)
                end = sql.find(tag, i + len(tag))
                if end == -1:
                    raise QueryBlockedError(
                        "UNTERMINATED_STRING", "Unterminated dollar-quoted string."
                    )
                tokens.append(_Token("STRING", sql[i : end + len(tag)]))
                i = end + len(tag)
                continue
            tokens.append(_Token("SYMBOL", ch))
            i += 1
            continue
        if ch == '"':
            j = i + 1
            chars: list[str] = []
            while j < n:
                if sql[j] == '"':
                    if j + 1 < n and sql[j + 1] == '"':
                        chars.append('"')
                        j += 2
                        continue
                    break
                chars.append(sql[j])
                j += 1
            tokens.append(_Token("IDENT", "".join(chars).lower()))
            i = j + 1
            continue
        if ch == ":" and sql.startswith("::", i):
            tokens.append(_Token("SYMBOL", "::"))
            i += 2
            continue
        if ch == ":":
            match = _PARAM_RE.match(sql, i)
            if match:
                tokens.append(_Token("PARAM", match.group(1)))
                i = match.end()
                continue
            tokens.append(_Token("SYMBOL", ch))
            i += 1
            continue
        if ch.isalpha() or ch == "_":
            j = i
            while j < n and (sql[j].isalnum() or sql[j] in ("_", "$")):
                j += 1
            tokens.append(_Token("WORD", sql[i:j].upper()))
            i = j
            continue
        tokens.append(_Token("SYMBOL", ch))
        i += 1
    return tokens


def _cte_names(tokens: list[_Token]) -> set[str]:
    names: set[str] = set()
    if not tokens or tokens[0].value != "WITH":
        return names
    i = 1
    if i < len(tokens) and tokens[i].value == "RECURSIVE":
        i += 1
    depth = 0
    expect_name = True
    while i < len(tokens):
        tok = tokens[i]
        if tok.kind == "SYMBOL" and tok.value == "(":
            depth += 1
        elif tok.kind == "SYMBOL" and tok.value == ")":
            depth -= 1
            if depth == 0 and expect_name is False:
                expect_name = True
                i += 1
                continue
        elif depth == 0 and expect_name and tok.kind in ("WORD", "IDENT"):
            names.add(tok.value.lower())
            expect_name = False
        elif depth == 0 and tok.kind == "SYMBOL" and tok.value == ",":
            expect_name = True
        i += 1
    return names


def _find_relations(tokens: list[_Token], cte_names: set[str]) -> None:
    """Raise if any FROM/JOIN relation is outside the approved views (QRY-08)."""

    def parse_relation(start: int) -> int:
        """Validate the relation at ``start``; return the next token index."""

        i = start
        while i < len(tokens) and tokens[i].kind == "WORD" and tokens[i].value == "LATERAL":
            i += 1
        if i >= len(tokens) or tokens[i].kind not in ("WORD", "IDENT"):
            return i  # subquery/function: inner FROMs are scanned separately
        first = tokens[i].value.lower()
        schema: str | None = None
        table = first
        i += 1
        if (
            i + 1 < len(tokens)
            and tokens[i].kind == "SYMBOL"
            and tokens[i].value == "."
            and tokens[i + 1].kind in ("WORD", "IDENT")
        ):
            schema = first
            table = tokens[i + 1].value.lower()
            i += 2
        allowed = table in APPROVED_VIEWS and schema in (None, "public")
        if schema is None and table in cte_names:
            allowed = True
        if not allowed:
            shown = f"{schema}.{table}" if schema else table
            raise QueryBlockedError(
                "UNAPPROVED_RELATION",
                f"Relation '{shown}' is not an approved reporting view.",
            )
        # Skip an optional alias so comma-joins can be followed. A following
        # clause keyword (JOIN, WHERE, ...) is never an alias.
        clause_words = {
            "JOIN",
            "LEFT",
            "RIGHT",
            "INNER",
            "OUTER",
            "FULL",
            "CROSS",
            "ON",
            "WHERE",
            "GROUP",
            "ORDER",
            "LIMIT",
            "OFFSET",
            "UNION",
            "INTERSECT",
            "EXCEPT",
        }
        if i < len(tokens) and tokens[i].kind == "WORD" and tokens[i].value == "AS":
            i += 2
        elif i < len(tokens) and (
            tokens[i].kind == "IDENT"
            or (tokens[i].kind == "WORD" and tokens[i].value not in clause_words)
        ):
            i += 1
        while (
            i + 1 < len(tokens)
            and tokens[i].kind == "SYMBOL"
            and tokens[i].value == ","
            and tokens[i + 1].kind in ("WORD", "IDENT")
        ):
            i = parse_relation(i + 1)
        return i

    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if tok.kind == "WORD" and tok.value in ("FROM", "JOIN"):
            i = parse_relation(i + 1)
            continue
        i += 1


@dataclass(frozen=True)
class RawValidation:
    statement: str
    placeholders: list[str]


def validate_raw_sql(sql: str) -> RawValidation:
    """Validate one raw statement (QRY-03/QRY-08) and list its placeholders."""

    if len(sql) > MAX_RAW_SQL_LENGTH:
        raise QueryBlockedError("TOO_LONG", "Query text is too long.")
    tokens = _scan(sql)
    semicolons = [
        idx for idx, tok in enumerate(tokens) if tok.kind == "SYMBOL" and tok.value == ";"
    ]
    if semicolons and not (len(semicolons) == 1 and semicolons[0] == len(tokens) - 1):
        raise QueryBlockedError("MULTIPLE_STATEMENTS", "Only one SQL statement is allowed.")
    if semicolons:
        tokens = tokens[:-1]
    words = [tok for tok in tokens if tok.kind == "WORD"]
    if not words or words[0].value not in ("SELECT", "WITH"):
        raise QueryBlockedError("NOT_A_SELECT", "Raw queries must start with SELECT or WITH.")
    for tok in words:
        if tok.value in _FORBIDDEN_WORDS:
            raise QueryBlockedError(
                "FORBIDDEN_KEYWORD", f"Keyword {tok.value} is not allowed in a query."
            )
    for idx, tok in enumerate(tokens[:-1]):
        if tok.kind != "WORD":
            continue
        nxt = tokens[idx + 1]
        if (
            nxt.kind == "SYMBOL"
            and nxt.value == "("
            and (tok.value in _DANGEROUS_FUNCTIONS or tok.value.startswith("DBLINK"))
        ):
            raise QueryBlockedError(
                "FORBIDDEN_FUNCTION", f"Function {tok.value.lower()} is not allowed."
            )
    _find_relations(tokens, _cte_names(tokens))
    placeholders: list[str] = []
    for tok in tokens:
        if tok.kind == "PARAM" and tok.value not in placeholders:
            placeholders.append(tok.value)
    statement = sql.strip()
    if statement.endswith(";"):
        statement = statement[:-1].rstrip()
    return RawValidation(statement=statement, placeholders=placeholders)


def translate_placeholders(sql: str) -> str:
    """Public alias for cross-module use (export worker)."""

    return _translate_placeholders(sql)


def _translate_placeholders(sql: str) -> str:
    """Rewrite ``:name`` placeholders to psycopg ``%(name)s`` outside literals."""

    out: list[str] = []
    i, n = 0, len(sql)
    while i < n:
        ch = sql[i]
        if sql.startswith("--", i) or sql.startswith("/*", i):
            out.append(sql[i:])
            break
        if ch in ("'", '"'):
            quote = ch
            j = i + 1
            while j < n:
                if sql[j] == quote:
                    if j + 1 < n and sql[j + 1] == quote:
                        j += 2
                        continue
                    break
                j += 1
            out.append(sql[i : j + 1])
            i = j + 1
            continue
        if ch == "$":
            match = re.match(r"\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$", sql[i:])
            if match:
                tag = match.group(0)
                end = sql.find(tag, i + len(tag))
                if end == -1:
                    out.append(sql[i:])
                    break
                out.append(sql[i : end + len(tag)])
                i = end + len(tag)
                continue
        if ch == ":" and not sql.startswith("::", i):
            match = _PARAM_RE.match(sql, i)
            if match:
                out.append(f"%({match.group(1)})s")
                i = match.end()
                continue
        out.append(ch)
        i += 1
    return "".join(out)


# ---------------------------------------------------------------------------
# Visual builder (QRY-02)
# ---------------------------------------------------------------------------

Operator = Literal[
    "eq", "ne", "lt", "lte", "gt", "gte", "contains", "is_null", "is_not_null", "in_list"
]
AggregateFunction = Literal["sum", "count", "avg", "min", "max"]

_OPERATOR_SQL = {
    "eq": "=",
    "ne": "<>",
    "lt": "<",
    "lte": "<=",
    "gt": ">",
    "gte": ">=",
}


class BuilderFilter(BaseModel):
    field: str
    operator: Operator
    value: Any = None
    values: list[Any] | None = None
    # Feature 48 slice 2: an optional validated column-to-column comparison
    # (``{"field": "available", "operator": "lt", "column_ref": "reorder_point"}``).
    # It is mutually exclusive with the literal ``value``/``values`` and is
    # only accepted for the comparison operators in ``_OPERATOR_SQL``.
    column_ref: str | None = None


class BuilderAggregate(BaseModel):
    field: str
    function: AggregateFunction


class BuilderSort(BaseModel):
    key: str
    direction: Literal["asc", "desc"] = "asc"


class BuilderDefinition(BaseModel):
    view: str
    fields: list[str] = Field(default_factory=list)
    filters: list[BuilderFilter] = Field(default_factory=list)
    group_by: list[str] = Field(default_factory=list)
    aggregates: list[BuilderAggregate] = Field(default_factory=list)
    sort: list[BuilderSort] = Field(default_factory=list)
    limit: int | None = None


@dataclass(frozen=True)
class CompiledQuery:
    sql: str
    params: dict[str, Any]
    columns: list[str]


def _quote(identifier: str) -> str:
    if not _IDENT_RE.match(identifier):
        raise QueryBlockedError("INVALID_IDENTIFIER", f"Invalid identifier '{identifier}'.")
    return f'"{identifier}"'


def _like_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def compile_builder(
    definition: BuilderDefinition,
    views: dict[str, list[ViewColumn]],
    *,
    effective_limit: int,
    visible_columns: frozenset[str] | None = None,
) -> CompiledQuery:
    """Compile a builder definition to parameterised SQL (QRY-02).

    ``visible_columns`` is the optional per-actor visibility set added by
    feature 48 slice 2 for the assistant path: when given, every identifier
    the definition names (fields, group-by, aggregates, sort keys, filter
    fields and ``column_ref`` columns) must be a member, or compilation is
    blocked. Query Writer passes nothing, so its behaviour is unchanged.
    """

    view = definition.view.lower()
    if view not in APPROVED_VIEWS or view not in views:
        raise QueryBlockedError("UNAPPROVED_RELATION", f"View '{definition.view}' is not approved.")
    columns = {col.name: col for col in views[view]}

    def column(name: str) -> ViewColumn:
        col = columns.get(name)
        if col is None:
            raise QueryBlockedError("UNKNOWN_FIELD", f"Field '{name}' does not exist on {view}.")
        if visible_columns is not None and name not in visible_columns:
            raise QueryBlockedError("HIDDEN_FIELD", f"Field '{name}' is not visible to this actor.")
        return col

    for group in definition.group_by:
        if column(group).category == "jsonb":
            raise QueryBlockedError(
                "JSONB_NOT_GROUPABLE", f"Field '{group}' is JSONB and cannot be grouped."
            )
    if len(set(definition.group_by)) != len(definition.group_by):
        raise QueryBlockedError("DUPLICATE_FIELD", "Duplicate group-by field.")

    outputs: list[str] = []
    select_parts: list[str] = []
    if definition.group_by:
        for name in definition.fields:
            column(name)
            if name not in definition.group_by:
                raise QueryBlockedError(
                    "UNGROUPED_FIELD",
                    f"Field '{name}' must be grouped or aggregated.",
                )
    elif definition.aggregates and definition.fields:
        raise QueryBlockedError(
            "UNGROUPED_FIELD", "Plain fields need a group-by when aggregates are used."
        )
    plain = definition.group_by or definition.fields
    for name in plain:
        column(name)
        outputs.append(name)
        select_parts.append(_quote(name))
    for agg in definition.aggregates:
        col = column(agg.field) if agg.field != "*" else None
        if agg.field == "*" and agg.function != "count":
            raise QueryBlockedError("INVALID_AGGREGATE", "Only count(*) is supported.")
        if col is not None and col.category == "jsonb":
            raise QueryBlockedError("JSONB_NOT_AGGREGATABLE", f"Field '{agg.field}' is JSONB.")
        if agg.function in ("sum", "avg") and (col is None or col.category != "numeric"):
            raise QueryBlockedError(
                "NON_NUMERIC_AGGREGATE",
                f"{agg.function} needs a numeric field; '{agg.field}' is not numeric.",
            )
        alias = f"{agg.function}_{agg.field if agg.field != '*' else 'all'}"
        if alias in outputs:
            raise QueryBlockedError("DUPLICATE_FIELD", f"Duplicate output '{alias}'.")
        expr = "count(*)" if agg.field == "*" else f"{agg.function}({_quote(agg.field)})"
        outputs.append(alias)
        select_parts.append(f"{expr} AS {_quote(alias)}")
    if not select_parts:
        raise QueryBlockedError("NO_FIELDS", "Select at least one field or aggregate.")

    params: dict[str, Any] = {}
    counter = 0

    def bind(value: Any) -> str:
        nonlocal counter
        name = f"p{counter}"
        counter += 1
        params[name] = value
        return f"%({name})s"

    clauses: list[str] = []
    for flt in definition.filters:
        col = column(flt.field)
        if flt.column_ref is not None:
            # Feature 48 slice 2: a validated column-to-column comparison.
            if flt.value is not None or flt.values is not None:
                raise QueryBlockedError(
                    "COLUMN_REF_EXCLUSIVE",
                    "A column_ref comparison cannot also carry a literal value or values.",
                )
            if flt.operator not in _OPERATOR_SQL:
                raise QueryBlockedError(
                    "COLUMN_REF_OPERATOR",
                    "A column_ref comparison needs a comparison operator "
                    "(eq, ne, lt, lte, gt, gte).",
                )
            other = column(flt.column_ref)
            if other.category != col.category or col.category == "jsonb":
                raise QueryBlockedError(
                    "INCOMPATIBLE_COLUMN_REF",
                    f"Fields '{flt.field}' and '{flt.column_ref}' are not comparable types.",
                )
            clauses.append(
                f"{_quote(flt.field)} {_OPERATOR_SQL[flt.operator]} {_quote(flt.column_ref)}"
            )
            continue
        if col.category == "jsonb" and flt.operator not in ("is_null", "is_not_null"):
            raise QueryBlockedError("JSONB_NOT_FILTERABLE", f"Field '{flt.field}' is JSONB.")
        field_sql = _quote(flt.field)
        if flt.operator == "is_null":
            clauses.append(f"{field_sql} IS NULL")
        elif flt.operator == "is_not_null":
            clauses.append(f"{field_sql} IS NOT NULL")
        elif flt.operator == "contains":
            if col.category != "text":
                raise QueryBlockedError(
                    "CONTAINS_NEEDS_TEXT", "Contains filtering needs a text field."
                )
            clauses.append(
                f"{field_sql} ILIKE {bind('%' + _like_escape(str(flt.value)) + '%')} ESCAPE '\\'"
            )
        elif flt.operator == "in_list":
            values = flt.values or []
            if not values:
                raise QueryBlockedError("EMPTY_IN_LIST", "In-list filter needs values.")
            marks = ", ".join(bind(v) for v in values)
            clauses.append(f"{field_sql} IN ({marks})")
        else:
            clauses.append(f"{field_sql} {_OPERATOR_SQL[flt.operator]} {bind(flt.value)}")

    sql = f"SELECT {', '.join(select_parts)} FROM {_quote(view)}"
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    if definition.group_by:
        sql += " GROUP BY " + ", ".join(_quote(name) for name in definition.group_by)
    if definition.sort:
        parts: list[str] = []
        for item in definition.sort:
            if item.key not in outputs:
                raise QueryBlockedError(
                    "UNKNOWN_SORT", f"Sort key '{item.key}' is not an output column."
                )
            parts.append(f"{_quote(item.key)} {item.direction.upper()}")
        sql += " ORDER BY " + ", ".join(parts)
    sql += f" LIMIT {bind(effective_limit + 1)}"
    return CompiledQuery(sql=sql, params=params, columns=outputs)


# ---------------------------------------------------------------------------
# Execution service (QRY-04, QRY-05)
# ---------------------------------------------------------------------------


@dataclass
class QueryRunResult:
    run: QueryRun
    columns: list[str]
    rows: list[dict[str, Any]]
    truncated: bool


def _adapt_param(value: Any) -> Any:
    if isinstance(value, float):
        return Decimal(str(value))
    if isinstance(value, list):
        return [_adapt_param(item) for item in value]
    return value


def run_on_reporting_connection(
    dsn: str,
    sql: str,
    params: dict[str, Any],
    *,
    cap: int,
    timeout_ms: int,
) -> tuple[list[str], list[dict[str, Any]], bool]:
    """Run one statement on a fresh read-only reporting connection (QRY-04).

    Shared by :class:`QueryWriterService` and the feature-48 assistant
    executor: a fresh connection under the reporting role, a per-statement
    timeout, a refusal when the role is not read-only, and a row cap
    detected by fetching ``cap + 1`` rows. Returns ``(columns, rows,
    truncated)``. This function records nothing: the caller owns run
    history and audit, so the assistant path can reuse the connection
    safeguards without creating a ``QueryRun`` (AST-06).
    """
    # psycopg takes a plain postgresql:// DSN (no SQLAlchemy +psycopg suffix).
    plain_dsn = dsn.replace("postgresql+psycopg://", "postgresql://", 1)
    try:
        with psycopg.connect(plain_dsn) as connection, connection.cursor() as cursor:
            cursor.execute(f"SET statement_timeout = {int(timeout_ms)}")
            cursor.execute("SELECT current_setting('default_transaction_read_only')")
            row = cursor.fetchone()
            if not row or str(row[0]).lower() != "on":
                raise QueryExecutionError(
                    "NOT_READ_ONLY",
                    "Reporting connection is not read-only; refusing to run.",
                )
            cursor.execute(sql, params)
            columns = [d.name for d in cursor.description or []]
            fetched = cursor.fetchmany(cap + 1)
    except psycopg.errors.QueryCanceled as exc:
        raise QueryTimeoutError("Query timed out.") from exc
    except QueryExecutionError:
        raise
    except psycopg.Error as exc:
        sqlstate = getattr(exc, "sqlstate", None)
        if sqlstate == "57014":
            raise QueryTimeoutError("Query timed out.") from exc
        code = "PERMISSION_DENIED" if sqlstate == "42501" else "EXECUTION_ERROR"
        message = str(exc).splitlines()[0][:300] if str(exc) else type(exc).__name__
        raise QueryExecutionError(code, message) from exc
    truncated = len(fetched) > cap
    rows = [dict(zip(columns, fetched[i], strict=True)) for i in range(min(len(fetched), cap))]
    return columns, rows, truncated


class QueryWriterService:
    """Run builder/raw queries and record every attempt (QRY-05).

    This service owns its commit: execution happens on the reporting
    connection outside the application transaction, so the run record and
    audit event must commit on every path, including failures.
    """

    def __init__(
        self,
        session: Session,
        settings: Settings,
        *,
        reporting_dsn: str | None = None,
    ) -> None:
        self._session = session
        self._settings = settings
        self._dsn_override = reporting_dsn

    def is_configured(self) -> bool:
        """Whether a reporting-role DSN resolves for this service (QRY-04)."""

        return self._dsn() is not None

    def stream_result_batches(
        self,
        sql: str,
        params: dict[str, Any],
        *,
        max_rows: int,
        timeout_ms: int,
    ) -> Iterator[tuple[list[str], list[dict[str, Any]]]]:
        """Stream export results in batches over a fresh reporting connection.

        Yields ``(columns, rows)`` per batch (the first yield always carries
        the column list, even for zero rows). Raises ``RuntimeError`` past
        ``max_rows`` so the export worker fails the job like registry
        exports. ``timeout_ms`` replaces the interactive statement timeout
        for the whole export statement.
        """

        dsn = self._dsn()
        if not dsn:
            raise QueryExecutionError("NOT_CONFIGURED", "The query writer is not configured.")
        plain_dsn = dsn.replace("postgresql+psycopg://", "postgresql://", 1)
        adapted = {k: _adapt_param(v) for k, v in params.items()}
        connection = psycopg.connect(plain_dsn)
        try:
            cursor = connection.cursor()
            cursor.execute(f"SET statement_timeout = {int(timeout_ms)}")
            cursor.execute("SELECT current_setting('default_transaction_read_only')")
            row = cursor.fetchone()
            if not row or str(row[0]).lower() != "on":
                raise QueryExecutionError(
                    "NOT_READ_ONLY", "Reporting connection is not read-only; refusing to run."
                )
            cursor.execute(sql, adapted)
            columns = [d.name for d in cursor.description or []]
            total = 0
            while True:
                fetched = cursor.fetchmany(1000)
                if not fetched:
                    if total == 0:
                        yield columns, []
                    break
                total += len(fetched)
                if total > max_rows:
                    raise RuntimeError("row limit exceeded")
                yield columns, [dict(zip(columns, r, strict=True)) for r in fetched]
            cursor.close()
        except psycopg.errors.QueryCanceled as exc:
            raise QueryTimeoutError("Query timed out.") from exc
        except (QueryExecutionError, QueryTimeoutError, RuntimeError):
            raise
        except psycopg.Error as exc:
            sqlstate = getattr(exc, "sqlstate", None)
            if sqlstate == "57014":
                raise QueryTimeoutError("Query timed out.") from exc
            code = "PERMISSION_DENIED" if sqlstate == "42501" else "EXECUTION_ERROR"
            message = str(exc).splitlines()[0][:300] if str(exc) else type(exc).__name__
            raise QueryExecutionError(code, message) from exc
        finally:
            connection.close()

    def _dsn(self) -> str | None:
        if self._dsn_override:
            return self._dsn_override
        if self._settings.environment == "test":
            return self._settings.test_reporting_database_dsn or (
                self._settings.reporting_database_dsn
            )
        return self._settings.reporting_database_dsn

    def _effective_limit(self, requested: int | None) -> int:
        wanted = requested if requested is not None else self._settings.query_default_limit
        return max(1, min(wanted, self._settings.query_max_limit))

    def run_raw(
        self,
        *,
        actor_user_id: uuid.UUID,
        actor_label: str,
        sql: str,
        params: dict[str, Any] | None = None,
        saved_query_id: uuid.UUID | None = None,
        limit: int | None = None,
    ) -> QueryRunResult:
        bound = params or {}
        try:
            validation = validate_raw_sql(sql)
        except QueryBlockedError as exc:
            self._record(
                actor_user_id=actor_user_id,
                actor_label=actor_label,
                saved_query_id=saved_query_id,
                mode="RAW",
                statement=sql,
                params=bound,
                duration_ms=0,
                row_count=0,
                truncated=False,
                outcome="BLOCKED",
                error_code=exc.code,
                error_message=exc.message,
            )
            raise
        missing = [name for name in validation.placeholders if name not in bound]
        if missing:
            blocked = QueryBlockedError(
                "MISSING_PARAMETER", f"Missing value for parameter :{missing[0]}."
            )
            self._record(
                actor_user_id=actor_user_id,
                actor_label=actor_label,
                saved_query_id=saved_query_id,
                mode="RAW",
                statement=validation.statement,
                params=bound,
                duration_ms=0,
                row_count=0,
                truncated=False,
                outcome="BLOCKED",
                error_code=blocked.code,
                error_message=blocked.message,
            )
            raise blocked
        cap = self._effective_limit(limit)
        return self._execute(
            actor_user_id=actor_user_id,
            actor_label=actor_label,
            saved_query_id=saved_query_id,
            mode="RAW",
            statement=validation.statement,
            display_params=bound,
            sql=_translate_placeholders(validation.statement),
            params={k: _adapt_param(v) for k, v in bound.items()},
            cap=cap,
            builder_limit=None,
        )

    def run_builder(
        self,
        *,
        actor_user_id: uuid.UUID,
        actor_label: str,
        definition: BuilderDefinition | dict[str, Any],
        saved_query_id: uuid.UUID | None = None,
    ) -> QueryRunResult:
        if isinstance(definition, dict):
            definition = BuilderDefinition.model_validate(definition)
        views = introspect_views(self._session)
        cap = self._effective_limit(definition.limit)
        started = time.perf_counter()
        try:
            compiled = compile_builder(definition, views, effective_limit=cap)
        except QueryBlockedError as exc:
            self._record(
                actor_user_id=actor_user_id,
                actor_label=actor_label,
                saved_query_id=saved_query_id,
                mode="BUILDER",
                statement=definition.model_dump_json(),
                params={},
                duration_ms=int((time.perf_counter() - started) * 1000),
                row_count=0,
                truncated=False,
                outcome="BLOCKED",
                error_code=exc.code,
                error_message=exc.message,
            )
            raise
        return self._execute(
            actor_user_id=actor_user_id,
            actor_label=actor_label,
            saved_query_id=saved_query_id,
            mode="BUILDER",
            statement=compiled.sql,
            display_params=dict(compiled.params),
            sql=compiled.sql,
            params={k: _adapt_param(v) for k, v in compiled.params.items()},
            cap=cap,
            builder_limit=cap,
            started=started,
        )

    def _execute(
        self,
        *,
        actor_user_id: uuid.UUID,
        actor_label: str,
        saved_query_id: uuid.UUID | None,
        mode: str,
        statement: str,
        display_params: dict[str, Any],
        sql: str,
        params: dict[str, Any],
        cap: int,
        builder_limit: int | None,
        started: float | None = None,
    ) -> QueryRunResult:
        began = started if started is not None else time.perf_counter()
        dsn = self._dsn()
        if not dsn:
            exc = QueryBlockedError("NOT_CONFIGURED", "The query writer is not configured.")
            self._record(
                actor_user_id=actor_user_id,
                actor_label=actor_label,
                saved_query_id=saved_query_id,
                mode=mode,
                statement=statement,
                params=display_params,
                duration_ms=0,
                row_count=0,
                truncated=False,
                outcome="BLOCKED",
                error_code=exc.code,
                error_message=exc.message,
            )
            raise exc
        try:
            columns, rows, truncated = self._run_on_reporting_connection(dsn, sql, params, cap)
        except QueryTimeoutError as exc:
            self._record(
                actor_user_id=actor_user_id,
                actor_label=actor_label,
                saved_query_id=saved_query_id,
                mode=mode,
                statement=statement,
                params=display_params,
                duration_ms=int((time.perf_counter() - began) * 1000),
                row_count=0,
                truncated=False,
                outcome="TIMEOUT",
                error_code=exc.code,
                error_message=exc.message,
            )
            raise
        except QueryExecutionError as exc:
            self._record(
                actor_user_id=actor_user_id,
                actor_label=actor_label,
                saved_query_id=saved_query_id,
                mode=mode,
                statement=statement,
                params=display_params,
                duration_ms=int((time.perf_counter() - began) * 1000),
                row_count=0,
                truncated=False,
                outcome="ERROR",
                error_code=exc.code,
                error_message=exc.message,
            )
            raise
        duration = int((time.perf_counter() - began) * 1000)
        run = self._record(
            actor_user_id=actor_user_id,
            actor_label=actor_label,
            saved_query_id=saved_query_id,
            mode=mode,
            statement=statement,
            params=display_params,
            duration_ms=duration,
            row_count=len(rows),
            truncated=truncated,
            outcome="SUCCEEDED",
            error_code=None,
            error_message=None,
        )
        return QueryRunResult(run=run, columns=columns, rows=rows, truncated=truncated)

    def _run_on_reporting_connection(
        self, dsn: str, sql: str, params: dict[str, Any], cap: int
    ) -> tuple[list[str], list[dict[str, Any]], bool]:
        return run_on_reporting_connection(
            dsn, sql, params, cap=cap, timeout_ms=self._settings.query_timeout_ms
        )

    def _record(
        self,
        *,
        actor_user_id: uuid.UUID,
        actor_label: str,
        saved_query_id: uuid.UUID | None,
        mode: str,
        statement: str,
        params: dict[str, Any],
        duration_ms: int,
        row_count: int,
        truncated: bool,
        outcome: str,
        error_code: str | None,
        error_message: str | None,
    ) -> QueryRun:
        safe_params = json_safe(params)
        shown = statement[:AUDIT_STATEMENT_CHARS]
        run = QueryRun(
            actor_user_id=actor_user_id,
            saved_query_id=saved_query_id,
            mode=mode,
            statement_text=statement,
            params=safe_params,
            duration_ms=duration_ms,
            row_count=row_count,
            truncated=truncated,
            outcome=outcome,
            error_code=error_code,
            error_message=error_message,
        )
        self._session.add(run)
        self._session.flush()
        action = {
            "SUCCEEDED": "query.run_succeeded",
            "BLOCKED": "query.run_blocked",
            "TIMEOUT": "query.run_timeout",
            "ERROR": "query.run_error",
        }[outcome]
        AuditService(self._session).record(
            actor=actor_label,
            action=action,
            entity_type="query_run",
            entity_id=str(run.id),
            after={
                "statement": shown,
                "params": safe_params,
                "duration_ms": duration_ms,
                "row_count": row_count,
                "truncated": truncated,
                "outcome": outcome,
                "error_code": error_code,
            },
        )
        self._session.commit()
        return run


def view_schema(
    views: dict[str, list[ViewColumn]],
) -> dict[str, list[dict[str, Any]]]:
    """JSON-ready schema of the approved views for the later API/UI chunks."""

    return {
        name: [
            {
                "name": col.name,
                "category": col.category,
                "data_type": col.data_type,
                "is_key": col.is_key,
            }
            for col in cols
        ]
        for name, cols in views.items()
    }
