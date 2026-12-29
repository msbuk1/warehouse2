"""Tool-call gate: validation, pairing, deduplication and dispatch.

Fixture-matrix rows P-03, P-04, GATE-01..03 and DUP-01..03 for
``app.domains.assistant.tools``, plus the pairing invariant of AST-04 and
the AST-03 fail-closed rule. Handlers here are test-only: counters, an
``asyncio.Event`` hold barrier for the concurrency row, and a failing
handler for ``TOOL_ERROR``. No production helper or write tool exists.

Every test is database-free: only the dispatcher, Pydantic validation and
test-only handlers run. Async scenarios are wrapped in ``asyncio.run``
because the project has no pytest-asyncio.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from pydantic import BaseModel, ConfigDict, ValidationError

from app.domains.assistant.errors import AssistantErrorCode
from app.domains.assistant.tools import (
    PROBE_TOOL_NAME,
    ProbeArguments,
    ToolCallInput,
    ToolCallResult,
    ToolDefinition,
    ToolDispatcher,
    probe_tool_definition,
    validate_arguments,
)

Handler = Callable[[BaseModel], Awaitable[Any]]

# Canaries standing in for content that must never reach operational logs.
_CANARY_ARGS = "CANARY-RAW-ARGUMENTS-7f31"
_CANARY_EXCEPTION = "CANARY-HANDLER-EXCEPTION-9c42"


class NoteArguments(BaseModel):
    """Test-only schema: one required property."""

    model_config = ConfigDict(extra="forbid")

    note: str


class PairArguments(BaseModel):
    """Test-only schema: two properties, so property order can vary."""

    model_config = ConfigDict(extra="forbid")

    alpha: str
    beta: int


class EmptyArguments(BaseModel):
    """Test-only no-argument schema: ``properties: {}``."""

    model_config = ConfigDict(extra="forbid")


def _recording_handler(received: list[BaseModel], payload: Any) -> Handler:
    """Test-only handler: records the validated model, returns ``payload``."""

    async def handle(arguments: BaseModel) -> Any:
        received.append(arguments)
        return payload

    return handle


def _echo_handler(received: list[BaseModel], key: str) -> Handler:
    """Test-only handler: records the model, echoes its ``key`` field."""

    async def handle(arguments: BaseModel) -> Any:
        received.append(arguments)
        return {"echo": arguments.model_dump()[key]}

    return handle


def _definition(
    name: str,
    arguments_model: type[BaseModel],
    handler: Handler,
) -> ToolDefinition:
    return ToolDefinition(
        name=name,
        description="test-only handler",
        arguments_model=arguments_model,
        handler=handler,
    )


def test_P_03_malformed_arguments_pair_invalid_arguments_without_execution(
    caplog: pytest.LogCaptureFixture,
) -> None:
    ran: list[BaseModel] = []
    valid_ran: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {
            "broken_tool": _definition("broken_tool", NoteArguments, _recording_handler(ran, {})),
            "valid_tool": _definition(
                "valid_tool", NoteArguments, _recording_handler(valid_ran, {"ok": True})
            ),
        }
    )
    calls = [
        # Complete call whose argument JSON is malformed, carrying a canary.
        ToolCallInput(
            index=0, id="call-1", name="broken_tool", arguments=f'{{"note": "{_CANARY_ARGS}"'
        ),
        ToolCallInput(index=1, id="call-2", name="valid_tool", arguments='{"note": "fine"}'),
    ]

    caplog.set_level(logging.DEBUG)
    results = asyncio.run(dispatcher.dispatch(calls))

    # Per-call repair: only the malformed call is paired invalid.
    assert [result.call_id for result in results] == ["call-1", "call-2"]
    bad = results[0]
    assert bad.outcome == "invalid_arguments"
    assert bad.error_code is AssistantErrorCode.INVALID_ARGUMENTS
    assert bad.executed is False
    assert bad.fingerprint is None
    assert bad.result is None
    assert ran == []
    good = results[1]
    assert good.outcome == "executed"
    assert good.executed is True
    assert good.result == {"ok": True}
    assert len(valid_ran) == 1
    assert _CANARY_ARGS not in caplog.text


def test_P_03_schema_failure_rejects_wrong_types_and_extra_properties() -> None:
    # Provider-side strictness is irrelevant: Pydantic is the schema gate.
    with pytest.raises(ValidationError):
        validate_arguments(NoteArguments, '{"note": 5, "extra": "x"}')
    with pytest.raises(ValidationError):
        validate_arguments(NoteArguments, '{"note": 5}')
    with pytest.raises(ValidationError):
        validate_arguments(NoteArguments, '{"note": "ok", "extra": "x"}')

    ran: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {
            "note_tool": _definition(
                "note_tool", NoteArguments, _recording_handler(ran, {"ok": True})
            )
        }
    )
    results = asyncio.run(
        dispatcher.dispatch(
            [
                ToolCallInput(
                    index=0,
                    id="call-1",
                    name="note_tool",
                    arguments='{"note": 5, "extra": "x"}',
                )
            ]
        )
    )

    assert results[0].outcome == "invalid_arguments"
    assert results[0].error_code is AssistantErrorCode.INVALID_ARGUMENTS
    assert results[0].executed is False
    assert results[0].fingerprint is None
    assert ran == []


def test_P_03_schema_discard_pairs_every_call_without_execution() -> None:
    valid_ran: list[BaseModel] = []
    invalid_ran: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {
            "valid_tool": _definition(
                "valid_tool", NoteArguments, _recording_handler(valid_ran, {"ok": True})
            ),
            "invalid_tool": _definition(
                "invalid_tool", NoteArguments, _recording_handler(invalid_ran, {"ok": True})
            ),
        }
    )
    calls = [
        ToolCallInput(index=0, id="call-1", name="valid_tool", arguments='{"note": "fine"}'),
        ToolCallInput(index=1, id="call-2", name="invalid_tool", arguments="not json at all"),
    ]

    results = asyncio.run(dispatcher.dispatch(calls, discard=AssistantErrorCode.SCHEMA_DISCARDED))

    assert [result.call_id for result in results] == ["call-1", "call-2"]
    for result in results:
        assert result.outcome == "not_executed"
        assert result.error_code is AssistantErrorCode.SCHEMA_DISCARDED
        assert result.executed is False
        assert result.fingerprint is None
        assert result.result is None
    assert valid_ran == []
    assert invalid_ran == []


def test_P_04_missing_and_empty_arguments_dispatch_with_empty_dict() -> None:
    received: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {
            "no_arg_tool": _definition(
                "no_arg_tool", EmptyArguments, _recording_handler(received, {})
            )
        }
    )

    # Two fixtures: one call omits function.arguments upstream and one
    # sends "". Both arrive as "" at the gate and each dispatches once
    # per batch with {} against the no-argument schema.
    omitted = asyncio.run(
        dispatcher.dispatch([ToolCallInput(index=0, id="call-1", name="no_arg_tool", arguments="")])
    )
    empty = asyncio.run(
        dispatcher.dispatch([ToolCallInput(index=1, id="call-2", name="no_arg_tool", arguments="")])
    )

    for result in (omitted[0], empty[0]):
        assert result.outcome == "executed"
        assert result.executed is True
        assert result.result == {}
        assert result.fingerprint is not None
    assert omitted[0].call_id == "call-1"
    assert empty[0].call_id == "call-2"
    assert [model.model_dump() for model in received] == [{}, {}]


def test_P_04_required_argument_model_rejects_empty_object() -> None:
    ran: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {
            "note_tool": _definition(
                "note_tool", NoteArguments, _recording_handler(ran, {"ok": True})
            )
        }
    )
    calls = [
        ToolCallInput(index=0, id="call-1", name="note_tool", arguments=""),
        ToolCallInput(index=1, id="call-2", name="note_tool", arguments="{}"),
    ]

    results = asyncio.run(dispatcher.dispatch(calls))

    # {} is never silently treated as a no-argument call.
    for result in results:
        assert result.outcome == "invalid_arguments"
        assert result.error_code is AssistantErrorCode.INVALID_ARGUMENTS
        assert result.executed is False
    assert ran == []


def test_GATE_01_refusal_outcome_pairs_calls_without_execution() -> None:
    ran: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {
            "note_tool": _definition(
                "note_tool", NoteArguments, _recording_handler(ran, {"ok": True})
            )
        }
    )
    # Tool fragments arrived alongside the refusal text, but the engine
    # classified the response as refused: nothing may run.
    calls = [
        ToolCallInput(index=0, id="call-1", name="note_tool", arguments='{"note": "first"}'),
        ToolCallInput(index=1, id="call-2", name="note_tool", arguments='{"note": "second"}'),
    ]

    results = asyncio.run(dispatcher.dispatch(calls, discard=AssistantErrorCode.PROVIDER_REFUSED))

    assert [result.call_id for result in results] == ["call-1", "call-2"]
    for result in results:
        assert result.outcome == "not_executed"
        assert result.error_code is AssistantErrorCode.PROVIDER_REFUSED
        assert result.executed is False
        assert result.fingerprint is None
        assert result.result is None
    assert ran == []


def test_GATE_02_content_filter_pairs_calls_without_execution() -> None:
    ran: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {
            "note_tool": _definition(
                "note_tool", NoteArguments, _recording_handler(ran, {"ok": True})
            )
        }
    )
    # Partial text preceded the complete call; the content-filter finish
    # makes the call non-executable and the outcome non-retryable.
    calls = [
        ToolCallInput(index=0, id="call-1", name="note_tool", arguments='{"note": "filtered"}'),
    ]

    results = asyncio.run(
        dispatcher.dispatch(calls, discard=AssistantErrorCode.PROVIDER_CONTENT_FILTER)
    )

    assert results[0].call_id == "call-1"
    assert results[0].outcome == "not_executed"
    assert results[0].error_code is AssistantErrorCode.PROVIDER_CONTENT_FILTER
    assert results[0].executed is False
    assert results[0].result is None
    assert ran == []


def test_GATE_03_discarded_response_blocks_sibling_execution(
    caplog: pytest.LogCaptureFixture,
) -> None:
    ran: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {
            "note_tool": _definition(
                "note_tool", NoteArguments, _recording_handler(ran, {"ok": True})
            )
        }
    )
    # Several otherwise VALID sibling calls with raw-argument canaries.
    calls = [
        ToolCallInput(
            index=0, id="call-1", name="note_tool", arguments=f'{{"note": "{_CANARY_ARGS}-1"}}'
        ),
        ToolCallInput(
            index=1, id="call-2", name="note_tool", arguments=f'{{"note": "{_CANARY_ARGS}-2"}}'
        ),
        ToolCallInput(
            index=2, id="call-3", name="note_tool", arguments=f'{{"note": "{_CANARY_ARGS}-3"}}'
        ),
    ]

    caplog.set_level(logging.DEBUG)
    results = asyncio.run(dispatcher.dispatch(calls, discard=AssistantErrorCode.SCHEMA_DISCARDED))

    assert [result.call_id for result in results] == ["call-1", "call-2", "call-3"]
    assert [result.order for result in results] == [0, 1, 2]
    for result in results:
        assert result.outcome == "not_executed"
        assert result.error_code is AssistantErrorCode.SCHEMA_DISCARDED
        assert result.executed is False
        assert result.fingerprint is None
        assert result.result is None
    assert ran == []
    assert _CANARY_ARGS not in caplog.text


def test_DUP_01_batch_duplicates_execute_once_per_fingerprint() -> None:
    received: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {"pair_tool": _definition("pair_tool", PairArguments, _echo_handler(received, "alpha"))}
    )
    calls = [
        ToolCallInput(
            index=0, id="call-1", name="pair_tool", arguments='{"alpha": "x", "beta": 1}'
        ),
        ToolCallInput(
            index=1, id="call-2", name="pair_tool", arguments='{"alpha": "x", "beta": 1}'
        ),
        ToolCallInput(
            index=2, id="call-3", name="pair_tool", arguments='{"alpha": "y", "beta": 1}'
        ),
    ]

    results = asyncio.run(dispatcher.dispatch(calls))

    # One execution per distinct fingerprint: 2, not 3.
    assert len(received) == 2
    assert [result.call_id for result in results] == ["call-1", "call-2", "call-3"]
    assert [result.order for result in results] == [0, 1, 2]
    first, second, third = results
    assert first.outcome == "executed"
    assert first.executed is True
    assert third.outcome == "executed"
    assert third.result == {"echo": "y"}
    assert second.outcome == "duplicate"
    assert second.executed is False
    assert second.fingerprint == first.fingerprint
    assert third.fingerprint != first.fingerprint
    # Synthetic repeated result equals the original execution's payload.
    assert second.result == first.result == {"echo": "x"}
    assert first.error_code is None
    assert second.error_code is None


def test_DUP_02_concurrent_duplicates_share_one_execution() -> None:
    async def scenario() -> tuple[list[ToolCallResult], list[BaseModel], list[BaseModel]]:
        started = asyncio.Event()
        release = asyncio.Event()
        slow_seen: list[BaseModel] = []
        fast_seen: list[BaseModel] = []

        async def slow_handler(arguments: BaseModel) -> dict[str, str]:
            slow_seen.append(arguments)
            started.set()
            await release.wait()
            return {"echo": "slow"}

        async def fast_handler(arguments: BaseModel) -> dict[str, str]:
            fast_seen.append(arguments)
            return {"echo": "fast"}

        dispatcher = ToolDispatcher(
            {
                "slow_tool": _definition("slow_tool", NoteArguments, slow_handler),
                "fast_tool": _definition("fast_tool", NoteArguments, fast_handler),
            }
        )
        calls = [
            ToolCallInput(index=0, id="call-1", name="slow_tool", arguments='{"note": "hold"}'),
            ToolCallInput(index=1, id="call-2", name="slow_tool", arguments='{"note": "hold"}'),
            ToolCallInput(index=2, id="call-3", name="fast_tool", arguments='{"note": "other"}'),
        ]

        task = asyncio.create_task(dispatcher.dispatch(calls))
        await started.wait()
        # While the first unique handler is held, the duplicate must not
        # race in a second execution and the distinct call may complete.
        for _ in range(5):
            await asyncio.sleep(0)
        assert len(slow_seen) == 1
        release.set()
        results = await task
        return results, slow_seen, fast_seen

    results, slow_seen, fast_seen = asyncio.run(scenario())

    assert len(slow_seen) == 1
    assert len(fast_seen) == 1
    assert [result.call_id for result in results] == ["call-1", "call-2", "call-3"]
    assert [result.order for result in results] == [0, 1, 2]
    first, second, third = results
    assert first.outcome == "executed"
    assert first.result == {"echo": "slow"}
    assert second.outcome == "duplicate"
    assert second.executed is False
    assert second.result == first.result
    assert third.outcome == "executed"
    assert third.result == {"echo": "fast"}


def test_DUP_03_canonical_fingerprint_ignores_order_and_whitespace() -> None:
    received: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {"pair_tool": _definition("pair_tool", PairArguments, _echo_handler(received, "alpha"))}
    )
    calls = [
        ToolCallInput(
            index=0, id="call-1", name="pair_tool", arguments='{"alpha": "x", "beta": 1}'
        ),
        ToolCallInput(
            index=1,
            id="call-2",
            name="pair_tool",
            arguments='{\n  "beta" : 1 ,\n  "alpha" : "x"\n}',
        ),
        ToolCallInput(
            index=2, id="call-3", name="pair_tool", arguments='{"alpha": "z", "beta": 1}'
        ),
        ToolCallInput(index=3, id="call-4", name="pair_tool", arguments='{"alpha": 7, "beta": 1}'),
    ]

    results = asyncio.run(dispatcher.dispatch(calls))

    assert len(received) == 2
    first, second, third, fourth = results
    # Only the true duplicate is suppressed; the changed value executes.
    assert first.outcome == "executed"
    assert second.outcome == "duplicate"
    assert second.fingerprint == first.fingerprint
    assert third.outcome == "executed"
    assert third.fingerprint != first.fingerprint
    assert third.result == {"echo": "z"}
    # Validation precedes fingerprinting: the invalid call gets none.
    assert fourth.outcome == "invalid_arguments"
    assert fourth.fingerprint is None


def test_dispatch_pairs_every_call_id_exactly_once_in_original_order(
    caplog: pytest.LogCaptureFixture,
) -> None:
    ok_seen: list[BaseModel] = []
    fail_seen: list[BaseModel] = []

    async def failing_handler(arguments: BaseModel) -> Any:
        fail_seen.append(arguments)
        raise RuntimeError(f"boom {_CANARY_EXCEPTION}")

    dispatcher = ToolDispatcher(
        {
            "ok_tool": _definition("ok_tool", NoteArguments, _echo_handler(ok_seen, "note")),
            "fail_tool": _definition("fail_tool", NoteArguments, failing_handler),
        }
    )
    calls = [
        ToolCallInput(index=0, id="c-1", name="ok_tool", arguments='{"note": "a"}'),
        ToolCallInput(index=1, id=None, name="ok_tool", arguments='{"note": "b"}'),
        ToolCallInput(index=2, id="c-3", name="ghost_tool", arguments='{"note": "c"}'),
        ToolCallInput(index=3, id="c-4", name="ok_tool", arguments='{"note": '),
        ToolCallInput(index=4, id="c-5", name="ok_tool", arguments='{"note": "a"}'),
        ToolCallInput(index=5, id="c-6", name="fail_tool", arguments='{"note": "d"}'),
        ToolCallInput(index=6, id="c-7", name="ok_tool", arguments='{"note": "e"}'),
    ]

    caplog.set_level(logging.DEBUG)
    results = asyncio.run(dispatcher.dispatch(calls))

    # Every original call ID appears exactly once, in original order.
    assert [result.call_id for result in results] == [
        "c-1",
        "call-1",
        "c-3",
        "c-4",
        "c-5",
        "c-6",
        "c-7",
    ]
    assert [result.order for result in results] == [0, 1, 2, 3, 4, 5, 6]
    assert len({result.call_id for result in results}) == len(calls) == len(results)
    assert [result.outcome for result in results] == [
        "executed",
        "executed",
        "unknown_tool",
        "invalid_arguments",
        "duplicate",
        "failed",
        "executed",
    ]
    # Handler executions equal the distinct valid fingerprints (4).
    assert len([result for result in results if result.executed]) == 4
    assert len(ok_seen) == 3
    assert len(fail_seen) == 1
    assert results[4].result == results[0].result == {"echo": "a"}
    assert _CANARY_EXCEPTION not in caplog.text
    assert _CANARY_EXCEPTION not in repr(results)


def test_tool_error_pairs_failed_call_without_leaking_exception_text(
    caplog: pytest.LogCaptureFixture,
) -> None:
    fail_seen: list[BaseModel] = []

    async def failing_handler(arguments: BaseModel) -> Any:
        fail_seen.append(arguments)
        raise RuntimeError(f"lookup exploded: {_CANARY_EXCEPTION}")

    ran: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {
            "fail_tool": _definition("fail_tool", NoteArguments, failing_handler),
            "ok_tool": _definition("ok_tool", NoteArguments, _recording_handler(ran, {"ok": True})),
        }
    )
    calls = [
        ToolCallInput(index=0, id="call-1", name="fail_tool", arguments='{"note": "boom"}'),
        ToolCallInput(index=1, id="call-2", name="ok_tool", arguments='{"note": "fine"}'),
        ToolCallInput(index=2, id="call-3", name="fail_tool", arguments='{"note": "boom"}'),
    ]

    caplog.set_level(logging.DEBUG)
    results = asyncio.run(dispatcher.dispatch(calls))

    failed = results[0]
    assert failed.outcome == "failed"
    assert failed.error_code is AssistantErrorCode.TOOL_ERROR
    assert failed.executed is True
    assert failed.result is None
    assert results[1].outcome == "executed"
    assert results[1].result == {"ok": True}
    # The duplicate mirrors the original execution, including its error.
    duplicate = results[2]
    assert duplicate.outcome == "duplicate"
    assert duplicate.executed is False
    assert duplicate.error_code is AssistantErrorCode.TOOL_ERROR
    assert duplicate.result is None
    assert len(fail_seen) == 1
    assert len(ran) == 1
    assert _CANARY_EXCEPTION not in caplog.text
    assert _CANARY_EXCEPTION not in repr(results)


def test_unknown_tool_pairs_call_without_execution() -> None:
    ran: list[BaseModel] = []
    dispatcher = ToolDispatcher(
        {"ok_tool": _definition("ok_tool", NoteArguments, _recording_handler(ran, {"ok": True}))}
    )
    calls = [
        ToolCallInput(index=0, id="call-1", name="ghost_tool", arguments='{"note": "x"}'),
        ToolCallInput(index=1, id="call-2", name=None, arguments='{"note": "y"}'),
        ToolCallInput(index=2, id="call-3", name="ok_tool", arguments='{"note": "z"}'),
    ]

    results = asyncio.run(dispatcher.dispatch(calls))

    assert [result.call_id for result in results] == ["call-1", "call-2", "call-3"]
    for unknown in results[:2]:
        assert unknown.outcome == "unknown_tool"
        assert unknown.error_code is AssistantErrorCode.UNKNOWN_TOOL
        assert unknown.executed is False
        assert unknown.fingerprint is None
        assert unknown.result is None
    assert results[2].outcome == "executed"
    assert results[2].result == {"ok": True}
    assert len(ran) == 1


def test_probe_tool_definition_is_strict_and_dispatches_once() -> None:
    definition = probe_tool_definition()
    schema = definition.json_schema()

    assert schema["type"] == "function"
    function = schema["function"]
    assert function["name"] == PROBE_TOOL_NAME
    assert "exactly once" in function["description"]
    parameters = function["parameters"]
    assert parameters["type"] == "object"
    assert set(parameters["properties"]) == {"note"}
    assert parameters["properties"]["note"]["type"] == "string"
    assert parameters["required"] == ["note"]
    assert parameters["additionalProperties"] is False

    # The strict schema is the gate: an extra property is rejected here.
    with pytest.raises(ValidationError):
        validate_arguments(ProbeArguments, '{"note": "checking", "extra": 1}')

    dispatcher = ToolDispatcher({PROBE_TOOL_NAME: definition})
    results = asyncio.run(
        dispatcher.dispatch(
            [
                ToolCallInput(
                    index=0, id="call-1", name=PROBE_TOOL_NAME, arguments='{"note": "checking"}'
                )
            ]
        )
    )

    assert len(results) == 1
    result = results[0]
    assert result.call_id == "call-1"
    assert result.outcome == "executed"
    assert result.executed is True
    assert result.error_code is None
    assert result.result == {"ok": True}
    assert result.fingerprint is not None
