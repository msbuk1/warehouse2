# Metrics and accounting

Use this reference with the workflow in `SKILL.md`. The [feature 48 specification](<../../../../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>), [AST rules](../../../../docs/00-domain/ERP_DOMAIN_MODEL.md#27-read-only-ai-assistant) and [ADR-0055](../../../../docs/adr/0055-read-only-assistant-and-provider-boundary.md) are authoritative. The external sources at the end explain the design but do not add requirements.

## Turn stats

Keep `assistant_message.stats` content-free. The established names `prompt_tokens` and `completion_tokens` mean input and output tokens. Do not add duplicate totals under a second pair of names.

| Stats field | Type | Definition |
|---|---|---|
| `ttft_ms` | non-negative integer or null | Time from immediately before the turn's first provider call to the first meaningful text or tool delta from any attempt. Include retry waits. Ignore HTTP headers, heartbeats, empty chunks and usage-only chunks. Use null if no meaningful delta arrives. |
| `tokens_per_sec` | non-negative number or null | Reconciled output tokens divided by active generation seconds across provider calls. Measure each call between its first and last meaningful delta, sum the intervals, and exclude retry backoff and tool execution. Use null when the denominator is zero. |
| `llm_calls` | non-negative integer | Number of actual outbound provider calls in the turn. Count initial, retry, recovery and forced-summary calls. A denied reservation is not a call. |
| `prompt_tokens` | non-negative integer | Sum of reconciled input usage across all provider calls in the turn. |
| `completion_tokens` | non-negative integer | Sum of reconciled output usage across all provider calls in the turn. |
| `usage_estimated` | boolean | True when any included call used a local estimate because provider usage was unavailable. |
| `tool_latencies_ms` | array of metadata objects | One `{tool, duration_ms, outcome}` entry per execution. `tool` is a registered tool name and `outcome` is normalised. Include no arguments, results or tool-call content. |
| `recovery_events` | array of strings | Normalised recovery kind for each event. Keep human-readable detail free of provider or tool content. |
| `provider_status` | string or null | Normalised status of the final attempted provider call. Use null when no provider call was attempted. Per-attempt statuses belong in structured logs. |

Use integer token arithmetic. A rate may be a JSON number, but token counts and reservations are never floating-point values. A failed or cancelled turn still has measurements where work occurred. Replay returns the stored terminal stats without recalculating usage.

## Metric names and types

These names provide a small project telemetry contract. Current outputs are stats and structured logs. Metric types state how values aggregate if the existing application emits metrics. They do not require an OpenTelemetry SDK, exporter or new dependency.

The two `gen_ai.client` names follow the OpenTelemetry GenAI conventions. The `assistant` names cover project turn and tool measurements that those conventions do not define for this application.

| Metric name | Type | Unit | Records | Allowed attribute sets |
|---|---|---|---|---|
| `gen_ai.client.operation.duration` | histogram | `s` | One provider call, including a failed or cancelled attempt | provider, call |
| `gen_ai.client.token.usage` | histogram | `token` | Reconciled input or output usage for one provider call | provider, call, usage |
| `assistant.turn.time_to_first_token` | histogram | `s` | One chat turn with a non-null TTFT | provider, outcome |
| `assistant.turn.output_tokens_per_second` | histogram | `token/s` | One chat turn with a non-null rate | provider, outcome |
| `assistant.turn.llm_calls` | cumulative counter | `call` | Add one for each actual outbound provider call | provider, call |
| `assistant.tool.duration` | histogram | `s` | One tool execution | tool |
| `assistant.turn.recovery_events` | cumulative counter | `event` | Add one for each recovery event | provider, recovery |

### Allowed metric attributes

Attribute sets keep the metric table short. Use only the named attributes from each set. Omit unavailable optional values rather than inventing them.

| Set or attribute | Allowed values and meaning |
|---|---|
| provider | `gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model`, and optional `gen_ai.response.model` |
| call | `assistant.call_kind`, `assistant.outcome`, `assistant.provider.status` |
| usage | `gen_ai.token.type`, `assistant.usage.source` |
| tool | `assistant.tool.name`, `assistant.outcome` |
| recovery | `assistant.recovery.kind`, `assistant.outcome` |
| outcome | `assistant.outcome`, and optional final `assistant.provider.status` |
| `gen_ai.operation.name` | `chat` for the OpenAI-compatible Chat Completions operation, including Test connection |
| `gen_ai.provider.name` | `openai_compatible` unless the server already has a reliable low-cardinality provider label. Never derive it from a URL or model name. |
| `gen_ai.request.model` | The server-configured model snapshot sent to the provider |
| `gen_ai.response.model` | The returned model identifier when supplied and validated as metadata |
| `assistant.call_kind` | `initial`, `retry`, `recovery`, `summary`, or `test_connection` |
| `assistant.outcome` | `success`, `failure`, or `cancelled` |
| `assistant.provider.status` | `ok`, `http_<status>`, `timeout`, `connection_error`, `refusal`, `content_filter`, `malformed_response`, or `cancelled`. Keep only the numeric status or normalised category, never status text. |
| `gen_ai.token.type` | `input` or `output` |
| `assistant.usage.source` | `provider` or `estimate` |
| `assistant.tool.name` | `run_report_query`, `search_all`, or `get_record` |
| `assistant.recovery.kind` | A bounded internal recovery code, using `salvage`, `hinted_retry`, or `summary_turn` where those existing kinds apply |

Metric attributes exclude actor and company IDs, turn, conversation and message IDs, idempotency keys, request fingerprints, endpoint URLs, tool-call IDs and error messages. They also exclude every form of prompt, answer, tool or provider content. Put correlation IDs in structured logs only when needed.

## Structured log allowlist

Use one event name and only the fields relevant to that event. A serializer must reject or drop every unlisted key before the record reaches the logger.

Common metadata:

- `event`, UTC `timestamp`, and the existing request `request_id`;
- `actor_id`, `turn_id`, `conversation_id`, and `message_id` when applicable;
- all provider and call attributes listed above;
- `attempt`, `error_code`, and `retryable` as bounded metadata;
- `duration_ms`, `ttft_ms`, `tokens_per_sec`, and `llm_calls` as numeric measurements;
- `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens` for per-call reconciled usage;
- `prompt_tokens`, `completion_tokens`, and `usage_estimated` for terminal turn stats;
- `assistant.tool.name`, `tool_duration_ms`, `assistant.recovery.kind`, and normalised tool outcome.

`error_code` may carry house codes such as `RATE_LIMITED`, `BUDGET_EXHAUSTED`, `TURN_IN_PROGRESS` and `NOT_CONFIGURED`. Do not copy a provider error string into it.

The allowlist excludes request and response bodies, raw HTTP headers, API keys, endpoint URLs, prompts, answers, assistant context, tool arguments and results, SQL, bound parameters, raw exception messages and stack traces. Normalised status and internal error codes replace them. Apply the same boundary to audit metadata, stats, usage counters and idempotency responses.

## Stream usage accounting

1. Build the reservation estimate from the complete outbound request, including fixed instructions, history, tool definitions and current tool results. Include a conservative output allowance, normally the configured output cap.
2. Commit the reservation before network I/O. Keep no database transaction or row lock open while waiting for provider chunks.
3. Read provider usage from every stream chunk, including a final usage-only chunk with no choices. Chat Completions usage maps prompt tokens to input and completion tokens to output.
4. Treat provider usage as optional. A clean EOF without `[DONE]`, cancellation, interruption or provider failure can leave no final usage chunk.
5. When usage is absent, estimate input from the outbound request and output from all received answer and tool-call fragments. If local tokenisation cannot measure them reliably, use a documented upper bound rounded up. Missing usage is never a zero-usage result.
6. Mark each call `provider` or `estimate`. Sum only reconciled per-call usage into turn stats and daily counters.
7. Reconcile once from a terminal path that covers success and every failure exit. Actual usage replaces the reservation estimate. Repeating finalisation changes nothing.

A local estimate need not reproduce a provider's private tokenizer. It must be deterministic, conservative and tested. Do not persist the text used to calculate it.

## Accounting invariants

Feature 48 specifies scope and window keys, reservation and usage counters, and timestamps for `assistant_usage_counter`. It does not prescribe an exact row layout. Do not invent additional content fields, another assistant table, a billing ledger or new budget behaviour. Use typed SQLAlchemy models, a reversible Alembic migration and timezone-aware UTC timestamps when implementing the specified storage.

- Every provider call reserves first, including retries, recovery, forced summary and Test connection. Feature 48 supersedes older per-turn-only limiter language.
- One short transaction checks and reserves the actor minute, actor day and company day together. Either all required reservations commit or none does.
- PostgreSQL is the authority across workers and restarts. Use row locks or equivalent atomic conditional updates with deterministic scope ordering. An in-memory check is not sufficient.
- The default actor rate is 15 provider calls per minute. Actor and company daily token budgets default to `0`, meaning unlimited. Where AST-11 configures a limit as `0`, that limit does not reject calls.
- Each attempted outbound call consumes one actor rate unit, including a failed or cancelled attempt. Reconciliation settles token usage and does not refund that unit.
- Daily token consumption is input plus output across every call. The company counter includes all users and Test connection calls.
- A denied reservation makes no provider call and leaves no partial reservation. A minute breach returns `RATE_LIMITED`; either daily token breach returns `BUDGET_EXHAUSTED`.
- Persist UTC window keys consistently. Restarting a worker does not start a new minute or day.
- Actual usage replaces estimated reserved tokens exactly once. Repeated reconciliation, terminal events and idempotent replay add nothing.
- If actual usage exceeds the estimate or remaining budget, store the actual amount. Do not clamp it to the cap. Subsequent reservations must enforce the exhausted budget.
- Crash recovery settles an orphaned reservation conservatively and exactly once. It neither assumes zero usage nor leaves capacity pending forever.
- Turn usage equals the sum of its reconciled per-call usage. It does not double count retry attempts or omit a failed attempt.
- Usage storage contains only the specified keys, counters, reservations and timestamps. It contains no prompts, answers, tool data or provider bodies.
- Chat idempotency claims the actor, key, request fingerprint and turn before work. Concurrent identical claims allow one execution.
- An identical in-progress replay returns `409 TURN_IN_PROGRESS` with `turn_id`. A changed fingerprint is rejected before work.
- Completed, failed and cancelled replays perform no tool call, provider call, reservation or new charge. They return original turn metadata and stats, with any final answer read from the owner-scoped transcript.
- Platform idempotency `response_body` contains turn and outcome metadata only. Its generic response-storage capability does not permit transcript content for chat.

## Test matrix

Use recorded streams and a provider mock for functional tests. Use separate real PostgreSQL sessions and a synchronised start for concurrency tests. Name tests for the governing rule, for example `test_AST_11_concurrent_calls_cannot_exceed_company_budget` and `test_AST_12_replay_makes_no_reservation`.

| Area | Scenario | Required assertion |
|---|---|---|
| TTFT | Delayed first meaningful delta, with heartbeat and usage-only chunks first | TTFT uses the correct start and delta, includes retry wait, and is null when no meaningful delta arrives |
| Rates and aggregation | Several calls, tool executions, zero-length generation and recovery | Stats aggregate all calls, avoid division by zero, and contain only allowlisted tool and recovery metadata |
| Stream usage | Normal stream and final usage-only chunk | Input and output are both captured once and mapped to prompt and completion stats |
| Missing usage | Interrupted text stream, interrupted tool arguments, clean EOF without `[DONE]`, and provider failure | Each exit reconciles a conservative estimate, marks its source, and never records zero by default |
| Actual reconciliation | Actual below and above reservation, followed by repeated finalisation | Actual replaces estimate once, stored usage remains truthful, and repeat work adds no delta |
| Call-site coverage | Initial, retry, recovery, forced summary and Test connection | Each call reserves before mocked HTTP and reconciles afterwards |
| Denied call | Actor minute, actor day and company day exhausted independently | Correct error code, no HTTP request, and no partial counter change |
| Actor minute race | Many workers start at the exact remaining capacity | Successful calls never exceed the limit; losers receive `RATE_LIMITED` |
| Actor daily race | Parallel calls compete for the last actor token allowance | Reservations never exceed the cap; input tokens count towards exhaustion |
| Company daily race | Different actors compete for the last company allowance | Combined reservations never exceed the company cap |
| Unlimited configuration | Daily budgets set to `0`, and any other AST-11 zero-unlimited limit | Calls are not rejected by that limit and actual accounting still works |
| Window boundaries | Minute and day rollover, followed by worker restart | UTC windows change only at their boundaries and restart does not reset them |
| Crash before HTTP | Stop a worker after committed reservation but before provider I/O | Recovery applies the documented orphan rule once and leaves no permanent pending reservation |
| Crash after HTTP | Stop a worker after provider output but before reconciliation | Restart reconciles actual or conservative estimated usage once without resetting windows |
| Failed attempts | Failure, refusal and cancellation after reservation | Rate remains consumed, tokens reconcile, and stats and provider status remain accurate |
| Idempotent concurrency | Concurrent identical chat submissions | One turn executes; the other receives the specified in-progress or replay outcome |
| Idempotent conflict | Same actor and key with a changed request, and same key from another actor | Rejection occurs before provider work and no usage changes |
| Replay | Completed, failed and cancelled turns | Original SSE outcome and stats return with no tool history, provider call, reservation, second charge or duplicate client rendering |
| Storage privacy | Inspect idempotency and usage rows after content-rich turns | Only permitted metadata and counters exist; any replay answer comes from the owner transcript |
| Redaction | Put unique canaries in prompts, tool arguments and results, and provider bodies and headers | Canaries are absent from captured logs, audit, stats, counters, metric attributes and idempotency responses |
| Migration | Upgrade from empty and previous revision, then downgrade on the dedicated test database | Only the specified assistant storage changes and the migration round trip succeeds |

## Primary background sources

These sources inform naming and controls. The feature specification remains the product contract.

- [OpenTelemetry GenAI semantic conventions](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/README.md), recorded by the research note as Development status, v0.1.0, 21 November 2026. Background for GenAI names and the reason not to bind storage to them.
- [OpenTelemetry handling sensitive data](https://opentelemetry.io/docs/security/handling-sensitive-data). Background for allowlisting and excluding bodies, credentials and personal data.
- [OpenAI function calling](https://platform.openai.com/docs/guides/function-calling). Background for streamed tool calls and optional final usage through `stream_options.include_usage`.
- [OWASP Top 10 for LLM Applications 2026](https://genai.owasp.org/top-10-for-llm-applications-2026/), especially LLM06 Unbounded Consumption. Background for hard limits and conservative accounting.
- [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html). Background for operational log redaction.
- [PostgreSQL explicit locking](https://www.postgresql.org/docs/current/explicit-locking.html). Background for short transactions and row-level coordination across workers.
