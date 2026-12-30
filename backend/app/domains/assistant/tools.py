"""Tool-call gate: strict validation, pairing and dispatch (feature 48).

Implements the gate required by AST-03, AST-04 and maintainer decision 9
of feature 48 (see ``llm-provider-sse`` step 5 and ``llm-agent-security``
step 5):

- The engine classifies a finished response BEFORE dispatch. Refusals,
  content-filter finishes and explicit schema-discard outcomes call
  :meth:`ToolDispatcher.dispatch` with ``discard=`` set: no handler runs
  and every original call ID receives a synthetic non-executed result, so
  no sibling call from a discarded response executes.
- Assembled argument text is validated against the owning tool's Pydantic
  model with strict typing and forbidden extras. Empty or absent argument
  text means ``{}`` and is valid exactly when the tool schema requires
  nothing. Malformed JSON or a schema failure pairs an
  ``INVALID_ARGUMENTS`` result for bounded model repair; it is never an
  HTTP retry.
- Validation precedes fingerprinting. The fingerprint is a stable hash of
  :func:`canonical_fingerprint`: the tool name plus the validated
  arguments rendered as canonical JSON. The first call per fingerprint
  executes exactly once per batch, concurrently with the other unique
  calls; every duplicate receives a synthetic repeated result carrying
  the original execution's payload so history pairing never breaks.
- A handler that raises pairs ``TOOL_ERROR`` with ``executed=True`` (it
  did run). The exception text never leaves this module: the dispatcher
  emits no log record at all, so nothing content-bearing can reach
  operational logs. Result payloads are CONTENT and must never be logged
  or audited (``redaction.allowlisted``).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ConfigDict, ValidationError

from app.domains.assistant.errors import AssistantErrorCode


@dataclass(frozen=True)
class ToolCallInput:
    """One assembled tool call from a finished provider response.

    ``index`` is the provider's assembly index; ``id`` and ``name`` may be
    absent (``None`` or empty) and ``arguments`` is the raw assembled JSON
    text exactly as received: it may be empty or malformed.
    """

    index: int
    id: str | None
    name: str | None
    arguments: str


@dataclass(frozen=True)
class ToolCallResult:
    """The paired result for exactly one original call ID.

    ``call_id`` is the original call's id, synthesised as ``call-{index}``
    when the provider omitted one. ``result`` is the handler return value
    and is CONTENT: never log or audit it. ``order`` is the call's
    0-based position in the dispatched batch.
    """

    call_id: str
    tool_name: str
    fingerprint: str | None
    executed: bool
    outcome: str
    error_code: AssistantErrorCode | None
    result: Any
    order: int
    validation_field: str | None = None
    validation_expected: str | None = None


@dataclass(frozen=True)
class ToolDefinition:
    """A registered tool: strict argument schema plus async handler."""

    name: str
    description: str
    arguments_model: type[BaseModel]
    handler: Callable[[BaseModel], Awaitable[Any]]

    def json_schema(self) -> dict[str, Any]:
        """Render the OpenAI-compatible tool schema for this definition."""

        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.arguments_model.model_json_schema(),
            },
        }


def validate_arguments(arguments_model: type[BaseModel], arguments: str) -> BaseModel:
    """Validate assembled argument JSON against the tool's strict schema.

    Empty or absent argument text means ``{}`` and is valid exactly when
    the schema requires nothing. Malformed JSON and schema failures both
    raise :class:`pydantic.ValidationError` (a ``ValueError``); the
    dispatcher pairs them as ``INVALID_ARGUMENTS`` for bounded model
    repair, never as a retry.
    """

    return arguments_model.model_validate_json(arguments or "{}", strict=True, extra="forbid")


def canonical_fingerprint(tool_name: str, validated: BaseModel) -> str:
    """Render tool name plus validated arguments as canonical JSON text.

    The rendering sorts keys and drops whitespace, so semantically
    identical arguments with different formatting or property order map
    to one text. :meth:`ToolDispatcher.dispatch` hashes this text to the
    stable per-call fingerprint.
    """

    arguments_json = json.dumps(
        validated.model_dump(mode="json"), sort_keys=True, separators=(",", ":")
    )
    return f"{tool_name}\x1f{arguments_json}"


_TYPE_EXPECTED: dict[str, str] = {
    "missing": "is required",
    "string_type": "a string",
    "int_type": "an integer",
    "int_parsing": "an integer",
    "float_type": "a number",
    "decimal_type": "a number",
    "bool_type": "a boolean",
    "list_type": "a list",
    "dict_type": "an object",
    "model_type": "an object",
    "extra_forbidden": "not a recognised field; remove it",
    "json_invalid": "valid JSON matching the tool schema",
    "json_type": "valid JSON matching the tool schema",
}


def validation_detail(exc: ValidationError) -> tuple[str, str]:
    """Derive safe field detail from a validation failure (AST-03, AST-22).

    Only the field path (``loc`` joined with ``.``) and an expected shape
    drawn from schema vocabulary are returned. Supplied values are never
    used: Pydantic's ``input`` is excluded via ``include_input=False`` and
    its ``msg``/``ctx`` are ignored except the literal ``expected`` list,
    which names schema constants (for example ``'asc' or 'desc'``).
    """

    try:
        errors = exc.errors(include_input=False)
    except TypeError:  # pragma: no cover - older pydantic fallback
        errors = exc.errors()
    if not errors:
        return "arguments", "valid JSON matching the tool schema"
    first = errors[0]
    loc = tuple(first.get("loc") or ())
    field = ".".join(str(part) for part in loc) if loc else "arguments"
    error_type = str(first.get("type") or "")
    if error_type == "literal_error":
        ctx = first.get("ctx") or {}
        expected_raw = ctx.get("expected")
        if isinstance(expected_raw, str) and expected_raw:
            return field, f"one of {expected_raw}"
        return field, "one of the allowed values for this field"
    # Sort entries use ``key``, not ``field`` (BuilderSort): name the shape
    # so a ``field``/missing-``key`` failure is repairable in one retry.
    if "sort" in loc and (field.endswith(".key") or field.endswith(".field")):
        return field, (
            "sort entries use 'key' (a column name string) with "
            "'direction' as 'asc' or 'desc', for example "
            '{"key": "type_code", "direction": "asc"}'
        )
    expected = _TYPE_EXPECTED.get(error_type, "a value matching the schema for this field")
    return field, expected


@dataclass(frozen=True)
class _Execution:
    """A validated first occurrence of a fingerprint, pending execution."""

    position: int
    call_id: str
    tool_name: str
    definition: ToolDefinition
    validated: BaseModel
    fingerprint: str


@dataclass(frozen=True)
class _Duplicate:
    """A validated repeat of a fingerprint executed elsewhere in the batch."""

    position: int
    call_id: str
    fingerprint: str


class ToolDispatcher:
    """Gate, validate, deduplicate and dispatch one batch of tool calls."""

    def __init__(self, registry: Mapping[str, ToolDefinition]) -> None:
        self._registry = dict(registry)

    async def dispatch(
        self,
        calls: Sequence[ToolCallInput],
        *,
        discard: AssistantErrorCode | None = None,
    ) -> list[ToolCallResult]:
        """Return exactly one paired result per input call, in batch order.

        With ``discard`` set the whole response is classified as
        non-executable (schema discard, refusal or content filter): zero
        handlers run and every call gets a synthetic non-executed result.
        Without it, each call is independently unknown-tool checked,
        strictly validated and fingerprinted; the first call of each
        distinct fingerprint executes exactly once, concurrently with the
        other unique calls, and every later call of that fingerprint
        receives the synthetic repeated result of its original execution.
        """

        if discard is not None:
            return [
                ToolCallResult(
                    call_id=_call_id(call),
                    tool_name=call.name or "",
                    fingerprint=None,
                    executed=False,
                    outcome="not_executed",
                    error_code=discard,
                    result=None,
                    order=position,
                )
                for position, call in enumerate(calls)
            ]

        slots: list[ToolCallResult | None] = [None] * len(calls)
        executors: list[_Execution] = []
        duplicates: list[_Duplicate] = []
        position_by_fingerprint: dict[str, int] = {}

        for position, call in enumerate(calls):
            call_id = _call_id(call)
            tool_name = call.name or ""
            definition = self._registry.get(tool_name)
            if definition is None:
                slots[position] = ToolCallResult(
                    call_id=call_id,
                    tool_name=tool_name,
                    fingerprint=None,
                    executed=False,
                    outcome="unknown_tool",
                    error_code=AssistantErrorCode.UNKNOWN_TOOL,
                    result=None,
                    order=position,
                )
                continue
            try:
                # Pydantic wraps malformed JSON and schema failures alike
                # in ValidationError, a ValueError subclass.
                validated = validate_arguments(definition.arguments_model, call.arguments)
            except ValidationError as exc:
                detail_field, detail_expected = validation_detail(exc)
                slots[position] = ToolCallResult(
                    call_id=call_id,
                    tool_name=tool_name,
                    fingerprint=None,
                    executed=False,
                    outcome="invalid_arguments",
                    error_code=AssistantErrorCode.INVALID_ARGUMENTS,
                    result=None,
                    order=position,
                    validation_field=detail_field,
                    validation_expected=detail_expected,
                )
                continue
            except ValueError:
                slots[position] = ToolCallResult(
                    call_id=call_id,
                    tool_name=tool_name,
                    fingerprint=None,
                    executed=False,
                    outcome="invalid_arguments",
                    error_code=AssistantErrorCode.INVALID_ARGUMENTS,
                    result=None,
                    order=position,
                )
                continue
            fingerprint = hashlib.sha256(
                canonical_fingerprint(definition.name, validated).encode("utf-8")
            ).hexdigest()
            if fingerprint in position_by_fingerprint:
                duplicates.append(
                    _Duplicate(position=position, call_id=call_id, fingerprint=fingerprint)
                )
                continue
            position_by_fingerprint[fingerprint] = position
            executors.append(
                _Execution(
                    position=position,
                    call_id=call_id,
                    tool_name=tool_name,
                    definition=definition,
                    validated=validated,
                    fingerprint=fingerprint,
                )
            )

        executed = await asyncio.gather(*(self._run(execution) for execution in executors))
        executed_by_fingerprint: dict[str, ToolCallResult] = {}
        for execution, result in zip(executors, executed, strict=True):
            slots[execution.position] = result
            executed_by_fingerprint[execution.fingerprint] = result

        for duplicate in duplicates:
            source = executed_by_fingerprint[duplicate.fingerprint]
            slots[duplicate.position] = ToolCallResult(
                call_id=duplicate.call_id,
                tool_name=source.tool_name,
                fingerprint=source.fingerprint,
                executed=False,
                outcome="duplicate",
                # The synthetic repeated result mirrors the original
                # execution, including its error code, so pairing never
                # shows a success for a call whose original failed.
                error_code=source.error_code,
                result=source.result,
                order=duplicate.position,
            )

        return [slot for slot in slots if slot is not None]

    async def _run(self, execution: _Execution) -> ToolCallResult:
        """Execute one unique call and pair its outcome.

        A handler failure is a ``TOOL_ERROR`` result, never a propagating
        exception: the exception text is content-adjacent and must not
        reach the caller or any log (AST-03). Cancellation still
        propagates (``CancelledError`` is a ``BaseException``).
        """

        try:
            payload = await execution.definition.handler(execution.validated)
        except Exception:
            outcome = "failed"
            error_code: AssistantErrorCode | None = AssistantErrorCode.TOOL_ERROR
            result: Any = None
        else:
            outcome = "executed"
            error_code = None
            result = payload
        return ToolCallResult(
            call_id=execution.call_id,
            tool_name=execution.tool_name,
            fingerprint=execution.fingerprint,
            executed=True,
            outcome=outcome,
            error_code=error_code,
            result=result,
            order=execution.position,
        )


def _call_id(call: ToolCallInput) -> str:
    """Return the original call id, synthesising one when omitted."""

    return call.id or f"call-{call.index}"


PROBE_TOOL_NAME = "warehouse2_connection_probe"


class ProbeArguments(BaseModel):
    """Strict one-property schema for the Test connection probe tool."""

    model_config = ConfigDict(extra="forbid")

    note: str


async def _probe_handler(_arguments: BaseModel) -> dict[str, bool]:
    """Return a tiny constant; the probe performs no warehouse work."""

    return {"ok": True}


def probe_tool_definition() -> ToolDefinition:
    """The Test connection probe tool (not a product tool).

    It proves tool calling end to end: a one-property strict schema (so
    argument validation is proven too), a handler that performs no
    warehouse work, and a description telling the model to call it
    exactly once. The product tools (``run_report_query``, ``search_all``,
    ``get_record``) belong to slice 2 and are deliberately absent.
    """

    return ToolDefinition(
        name=PROBE_TOOL_NAME,
        description=(
            "Call this tool exactly once to confirm tool calling works. "
            'It performs no warehouse work: pass any short note in "note"; '
            'the response is always {"ok": true}.'
        ),
        arguments_model=ProbeArguments,
        handler=_probe_handler,
    )


__all__ = [
    "PROBE_TOOL_NAME",
    "ProbeArguments",
    "ToolCallInput",
    "ToolCallResult",
    "ToolDefinition",
    "ToolDispatcher",
    "canonical_fingerprint",
    "probe_tool_definition",
    "validate_arguments",
    "validation_detail",
]
