"""Safe field detail for INVALID_ARGUMENTS (issue 181, AST-03/AST-22).

Database-free: only the dispatcher, ``BuilderDefinition`` validation and
``build_tool_envelope`` run. Async scenarios use ``asyncio.run`` because
the project has no pytest-asyncio (pattern from test_tool_gating.py).
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

from pydantic import BaseModel

from app.domains.assistant.engine import build_tool_envelope
from app.domains.assistant.errors import ERROR_MESSAGES, AssistantErrorCode
from app.domains.assistant.query import _QUERY_TOOL_DESCRIPTION
from app.domains.assistant.tools import (
    ToolCallInput,
    ToolCallResult,
    ToolDefinition,
    ToolDispatcher,
)
from app.domains.reporting.querywriter import BuilderDefinition

_CANARY = "CANARY-SUPPLIED-VALUE-181"
_TOOL = "run_report_query"
_EXAMPLE = (
    '{"view":"reporting_products","fields":[],"group_by":["type_code","type_name"],'
    '"aggregates":[{"field":"*","function":"count"}],'
    '"sort":[{"key":"type_code","direction":"asc"}],"limit":50}'
)


def _dispatcher(received: list[BaseModel]) -> ToolDispatcher:
    async def handler(arguments: BaseModel) -> dict[str, Any]:
        received.append(arguments)
        return {"ok": True}

    return ToolDispatcher(
        {
            _TOOL: ToolDefinition(
                name=_TOOL,
                description="test-only",
                arguments_model=BuilderDefinition,
                handler=handler,
            )
        }
    )


def _dispatch(arguments: str, received: list[BaseModel] | None = None) -> ToolCallResult:
    received = received if received is not None else []
    return asyncio.run(
        _dispatcher(received).dispatch(
            [ToolCallInput(index=0, id="call-1", name=_TOOL, arguments=arguments)]
        )
    )[0]


# (a) dispatcher returns field+expected for malformed sort variants


def test_AST_22_dispatcher_returns_field_detail_for_sort_field_instead_of_key() -> None:
    result = _dispatch(
        '{"view":"reporting_products","sort":[{"field":"type_code","direction":"asc"}]}'
    )
    assert result.outcome == "invalid_arguments"
    assert result.error_code is AssistantErrorCode.INVALID_ARGUMENTS
    assert result.executed is False
    assert result.validation_field == "sort.0.key"
    assert result.validation_expected
    assert "key" in result.validation_expected


def test_AST_22_dispatcher_returns_field_detail_for_bad_sort_direction() -> None:
    result = _dispatch(
        '{"view":"reporting_products","sort":[{"key":"type_code","direction":"sideways"}]}'
    )
    assert result.validation_field == "sort.0.direction"
    assert result.validation_expected
    assert "asc" in result.validation_expected
    assert "desc" in result.validation_expected


def test_AST_22_dispatcher_returns_field_detail_for_sort_not_a_list() -> None:
    result = _dispatch('{"view":"reporting_products","sort":"type_code"}')
    assert result.validation_field == "sort"
    assert result.validation_expected
    assert "list" in result.validation_expected


def test_AST_03_dispatcher_returns_field_detail_for_malformed_json() -> None:
    result = _dispatch('{"view": ')
    assert result.validation_field == "arguments"
    assert result.validation_expected


# (b) envelope carries field/expected, existing message/next_step intact


def test_AST_22_envelope_carries_field_and_expected() -> None:
    result = _dispatch(
        '{"view":"reporting_products","sort":[{"key":"type_code","direction":"sideways"}]}'
    )
    envelope = json.loads(
        build_tool_envelope(
            _TOOL,
            result.result,
            result.error_code,
            validation_field=result.validation_field,
            validation_expected=result.validation_expected,
        )
    )
    assert envelope["retrieval_status"] == "FAILED"
    error = envelope["error"]
    assert error["code"] == "INVALID_ARGUMENTS"
    assert error["message"] == ERROR_MESSAGES[AssistantErrorCode.INVALID_ARGUMENTS]
    assert error["retryable"] is False
    assert error["next_step"] == "Correct the arguments and call again once."
    assert error["field"] == "sort.0.direction"
    assert error["expected"] == result.validation_expected
    assert error["field"] and error["expected"]


def test_AST_03_envelope_without_detail_keeps_existing_shape() -> None:
    envelope = json.loads(build_tool_envelope(_TOOL, None, AssistantErrorCode.INVALID_ARGUMENTS))
    assert envelope["error"] == {
        "code": "INVALID_ARGUMENTS",
        "message": ERROR_MESSAGES[AssistantErrorCode.INVALID_ARGUMENTS],
        "retryable": False,
        "next_step": "Correct the arguments and call again once.",
    }


# (c) canary supplied value absent from detail/envelope


def test_AST_03_canary_supplied_value_absent_from_detail_and_envelope() -> None:
    result = _dispatch(
        '{"view":"reporting_products","sort":[{"key":"type_code","direction":"' + _CANARY + '"}]}'
    )
    assert result.validation_field == "sort.0.direction"
    detail_text = f"{result.validation_field} {result.validation_expected}"
    assert _CANARY not in detail_text
    envelope = build_tool_envelope(
        _TOOL,
        result.result,
        result.error_code,
        validation_field=result.validation_field,
        validation_expected=result.validation_expected,
    )
    assert _CANARY not in envelope

    # Canary as an invalid sort key value (wrong JSON type carries it in input).
    result2 = _dispatch('{"view":"reporting_products","limit":"' + _CANARY + '"}')
    assert result2.validation_field == "limit"
    assert _CANARY not in f"{result2.validation_field} {result2.validation_expected}"
    envelope2 = build_tool_envelope(
        _TOOL,
        result2.result,
        result2.error_code,
        validation_field=result2.validation_field,
        validation_expected=result2.validation_expected,
    )
    assert _CANARY not in envelope2


# (d) corrected retry succeeds; worked example is valid


def test_AST_22_corrected_retry_succeeds_after_field_detail() -> None:
    received: list[BaseModel] = []
    bad = _dispatch(
        '{"view":"reporting_products","sort":[{"field":"type_code","direction":"asc"}]}',
        received,
    )
    assert bad.outcome == "invalid_arguments"
    assert received == []
    good = _dispatch(_EXAMPLE, received)
    assert good.outcome == "executed"
    assert good.executed is True
    assert good.error_code is None
    assert good.validation_field is None
    assert good.validation_expected is None
    assert len(received) == 1
    parsed = BuilderDefinition.model_validate_json(_EXAMPLE, strict=True, extra="forbid")
    assert parsed.group_by == ["type_code", "type_name"]
    assert parsed.sort[0].key == "type_code"


def test_AST_06_worked_example_present_in_tool_description() -> None:
    assert '"group_by":["type_code","type_name"]' in _QUERY_TOOL_DESCRIPTION
    assert '"key":"type_code"' in _QUERY_TOOL_DESCRIPTION
    # The example itself must validate against the strict builder shape.
    start = _QUERY_TOOL_DESCRIPTION.index('{"view":"reporting_products"')
    end = _QUERY_TOOL_DESCRIPTION.index("}", _QUERY_TOOL_DESCRIPTION.index('"limit":50')) + 1
    example = _QUERY_TOOL_DESCRIPTION[start:end]
    parsed = BuilderDefinition.model_validate_json(example, strict=True, extra="forbid")
    assert parsed.view == "reporting_products"
    assert parsed.aggregates[0].field == "*"
    assert parsed.aggregates[0].function == "count"
