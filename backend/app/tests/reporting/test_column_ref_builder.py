"""Shared-builder ``column_ref`` extension (feature 48 slice 2; AST-06).

The extension is a capability of the shared Query Writer builder, so these
tests sit beside the Query Writer core tests and prove both halves of the
contract: a validated column-to-column comparison compiles, and every
identifier that is unknown, hidden, injected or type-incompatible is
blocked. Query Writer behaviour without ``column_ref`` is unchanged.
"""

from __future__ import annotations

import pytest

from app.domains.reporting.querywriter import (
    BuilderDefinition,
    QueryBlockedError,
    ViewColumn,
    compile_builder,
)

EFFECTIVE_LIMIT = 100


def _views() -> dict[str, list[ViewColumn]]:
    """A minimal stand-in for the introspected stock-balances metadata."""

    return {
        "reporting_stock_balances": [
            ViewColumn("product_code", "text", "text", False),
            ViewColumn("product_name", "text", "text", False),
            ViewColumn("location_code", "text", "text", False),
            ViewColumn("available", "numeric", "numeric", False),
            ViewColumn("reorder_point", "numeric", "numeric", True),
            ViewColumn("on_hand", "numeric", "numeric", False),
            ViewColumn("allocated", "numeric", "numeric", False),
            ViewColumn("is_virtual", "bool", "boolean", False),
            ViewColumn("dimensions", "jsonb", "jsonb", False),
        ]
    }


def _compile(
    definition: BuilderDefinition,
    *,
    visible_columns: frozenset[str] | None = None,
) -> str:
    return compile_builder(
        definition,
        _views(),
        effective_limit=EFFECTIVE_LIMIT,
        visible_columns=visible_columns,
    ).sql


def _low_stock() -> BuilderDefinition:
    """The feature-48 spec's low-stock example, verbatim."""

    return BuilderDefinition.model_validate(
        {
            "view": "reporting_stock_balances",
            "fields": [
                "product_code",
                "product_name",
                "location_code",
                "available",
                "reorder_point",
            ],
            "filters": [
                {"field": "location_code", "operator": "eq", "value": "UNIT2"},
                {"field": "reorder_point", "operator": "is_not_null"},
                {"field": "available", "operator": "lt", "column_ref": "reorder_point"},
            ],
            "group_by": [],
            "aggregates": [],
            "sort": [{"key": "available", "direction": "asc"}],
            "limit": 50,
        }
    )


# --- the validated capability ---------------------------------------------


def test_AST_06_column_ref_compiles_a_low_stock_comparison() -> None:
    compiled = compile_builder(_low_stock(), _views(), effective_limit=EFFECTIVE_LIMIT)

    assert '"available" < "reorder_point"' in compiled.sql
    # The literal filters still bind parameters; the comparison binds none.
    assert compiled.params["p0"] == "UNIT2"
    assert len(compiled.params) == 2  # UNIT2 plus the limit
    assert compiled.sql.endswith("LIMIT %(p1)s")
    assert compiled.columns == [
        "product_code",
        "product_name",
        "location_code",
        "available",
        "reorder_point",
    ]


def test_column_ref_compiles_every_comparison_operator() -> None:
    for operator, sql_operator in (
        ("eq", "="),
        ("ne", "<>"),
        ("lt", "<"),
        ("lte", "<="),
        ("gt", ">"),
        ("gte", ">="),
    ):
        definition = BuilderDefinition.model_validate(
            {
                "view": "reporting_stock_balances",
                "fields": ["available", "on_hand"],
                "filters": [{"field": "available", "operator": operator, "column_ref": "on_hand"}],
            }
        )
        assert f'"available" {sql_operator} "on_hand"' in _compile(definition)


def test_column_ref_keeps_grouping_aggregation_and_sorting_working() -> None:
    definition = BuilderDefinition.model_validate(
        {
            "view": "reporting_stock_balances",
            "fields": ["location_code"],
            "filters": [
                {"field": "reorder_point", "operator": "is_not_null"},
                {"field": "available", "operator": "lt", "column_ref": "reorder_point"},
            ],
            "group_by": ["location_code"],
            "aggregates": [{"field": "available", "function": "sum"}],
            "sort": [{"key": "sum_available", "direction": "desc"}],
        }
    )
    compiled = compile_builder(definition, _views(), effective_limit=EFFECTIVE_LIMIT)

    assert 'GROUP BY "location_code"' in compiled.sql
    assert 'sum("available") AS "sum_available"' in compiled.sql
    assert 'ORDER BY "sum_available" DESC' in compiled.sql
    assert '"available" < "reorder_point"' in compiled.sql


# --- refusals ---------------------------------------------------------------


def test_AST_06_column_ref_rejects_an_unknown_identifier() -> None:
    definition = BuilderDefinition.model_validate(
        {
            "view": "reporting_stock_balances",
            "fields": ["available"],
            "filters": [{"field": "available", "operator": "lt", "column_ref": "target_qty"}],
        }
    )
    with pytest.raises(QueryBlockedError) as excinfo:
        compile_builder(definition, _views(), effective_limit=EFFECTIVE_LIMIT)
    assert excinfo.value.code == "UNKNOWN_FIELD"


def test_AST_06_column_ref_rejects_an_injected_identifier() -> None:
    definition = BuilderDefinition.model_validate(
        {
            "view": "reporting_stock_balances",
            "fields": ["available"],
            "filters": [
                {
                    "field": "available",
                    "operator": "lt",
                    "column_ref": "reorder_point) OR 1=1 --",
                }
            ],
        }
    )
    with pytest.raises(QueryBlockedError) as excinfo:
        compile_builder(definition, _views(), effective_limit=EFFECTIVE_LIMIT)
    assert excinfo.value.code == "UNKNOWN_FIELD"


def test_AST_06_column_ref_rejects_a_hidden_identifier() -> None:
    visible = frozenset({"product_code", "available", "reorder_point"})
    with pytest.raises(QueryBlockedError) as hidden_field:
        compile_builder(
            _low_stock(), _views(), effective_limit=EFFECTIVE_LIMIT, visible_columns=visible
        )
    assert hidden_field.value.code == "HIDDEN_FIELD"

    # The refusal names the hidden column_ref, not only ordinary fields.
    definition = BuilderDefinition.model_validate(
        {
            "view": "reporting_stock_balances",
            "fields": ["available"],
            "filters": [{"field": "available", "operator": "lt", "column_ref": "reorder_point"}],
        }
    )
    with pytest.raises(QueryBlockedError) as visible_only:
        compile_builder(
            definition,
            _views(),
            effective_limit=EFFECTIVE_LIMIT,
            visible_columns=frozenset({"available"}),
        )
    assert visible_only.value.code == "HIDDEN_FIELD"
    assert "reorder_point" in visible_only.value.message


def test_AST_06_column_ref_rejects_incompatible_types() -> None:
    definition = BuilderDefinition.model_validate(
        {
            "view": "reporting_stock_balances",
            "fields": ["product_code", "available"],
            "filters": [{"field": "product_code", "operator": "eq", "column_ref": "available"}],
        }
    )
    with pytest.raises(QueryBlockedError) as excinfo:
        compile_builder(definition, _views(), effective_limit=EFFECTIVE_LIMIT)
    assert excinfo.value.code == "INCOMPATIBLE_COLUMN_REF"


def test_AST_06_column_ref_rejects_a_jsonb_comparison() -> None:
    definition = BuilderDefinition.model_validate(
        {
            "view": "reporting_stock_balances",
            "fields": ["dimensions", "available"],
            "filters": [{"field": "dimensions", "operator": "eq", "column_ref": "available"}],
        }
    )
    with pytest.raises(QueryBlockedError) as excinfo:
        compile_builder(definition, _views(), effective_limit=EFFECTIVE_LIMIT)
    assert excinfo.value.code == "INCOMPATIBLE_COLUMN_REF"


def test_AST_06_column_ref_rejects_literal_values_in_the_same_filter() -> None:
    definition = BuilderDefinition.model_validate(
        {
            "view": "reporting_stock_balances",
            "fields": ["available"],
            "filters": [
                {
                    "field": "available",
                    "operator": "lt",
                    "column_ref": "reorder_point",
                    "value": 5,
                }
            ],
        }
    )
    with pytest.raises(QueryBlockedError) as excinfo:
        compile_builder(definition, _views(), effective_limit=EFFECTIVE_LIMIT)
    assert excinfo.value.code == "COLUMN_REF_EXCLUSIVE"

    with_values = BuilderDefinition.model_validate(
        {
            "view": "reporting_stock_balances",
            "fields": ["available"],
            "filters": [
                {
                    "field": "available",
                    "operator": "in_list",
                    "values": ["a"],
                    "column_ref": "reorder_point",
                }
            ],
        }
    )
    with pytest.raises(QueryBlockedError) as values_excinfo:
        compile_builder(with_values, _views(), effective_limit=EFFECTIVE_LIMIT)
    assert values_excinfo.value.code == "COLUMN_REF_EXCLUSIVE"


def test_AST_06_column_ref_rejects_unsupported_operators() -> None:
    for operator, values in (
        ("is_null", None),
        ("is_not_null", None),
        ("contains", None),
        ("in_list", None),
    ):
        payload: dict[str, object] = {
            "field": "available",
            "operator": operator,
            "column_ref": "reorder_point",
        }
        if values is not None:
            payload["values"] = values
        definition = BuilderDefinition.model_validate(
            {"view": "reporting_stock_balances", "fields": ["available"], "filters": [payload]}
        )
        with pytest.raises(QueryBlockedError) as excinfo:
            compile_builder(definition, _views(), effective_limit=EFFECTIVE_LIMIT)
        assert excinfo.value.code == "COLUMN_REF_OPERATOR", operator


# --- Query Writer behaviour is otherwise untouched -------------------------


def test_query_writer_filter_without_column_ref_is_unchanged() -> None:
    definition = BuilderDefinition.model_validate(
        {
            "view": "reporting_stock_balances",
            "fields": ["product_code", "available"],
            "filters": [{"field": "location_code", "operator": "eq", "value": "UNIT2"}],
            "sort": [{"key": "available", "direction": "asc"}],
            "limit": 10,
        }
    )
    compiled = compile_builder(definition, _views(), effective_limit=EFFECTIVE_LIMIT)

    assert compiled.sql == (
        'SELECT "product_code", "available" FROM "reporting_stock_balances" '
        'WHERE "location_code" = %(p0)s ORDER BY "available" ASC LIMIT %(p1)s'
    )
    # The service clamps with ``_effective_limit`` and passes the clamped
    # value in; compile_builder itself binds the effective limit it is given.
    assert compiled.params == {"p0": "UNIT2", "p1": 101}


def test_visible_columns_are_optional_so_query_writer_still_sees_everything() -> None:
    compiled = compile_builder(_low_stock(), _views(), effective_limit=EFFECTIVE_LIMIT)

    assert '"available" < "reorder_point"' in compiled.sql
