---
name: llm-observability-cost
description: Use when implementing or reviewing LLM metrics, OpenTelemetry GenAI naming, token accounting, interrupted-stream usage estimates, rate limits, token budgets, atomic provider-call reservations, idempotent usage accounting, or redacted operational logs for the feature 48 assistant. Covers assistant_message.stats, TTFT, tokens per second, tool latency, provider status, assistant_usage_counter, RATE_LIMITED and BUDGET_EXHAUSTED.
---

# LLM observability and cost

Apply this skill to feature 48. The [feature specification](<../../../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>), [AST rules](../../../docs/00-domain/ERP_DOMAIN_MODEL.md#27-read-only-ai-assistant) and [ADR-0055](../../../docs/adr/0055-read-only-assistant-and-provider-boundary.md) govern conflicts. Research and the older redesign spec provide detail only where they do not conflict.

Read [metrics and accounting](references/metrics-and-accounting.md) before choosing names, changing usage storage, reviewing log redaction or writing tests. It contains the field allowlists, accounting invariants and test matrix.

Keep the current scope. Do not add an OpenTelemetry SDK or exporter, a telemetry service, a cost dashboard, another budget kind or an assistant product feature. OpenTelemetry GenAI conventions are at Development status, so align names loosely without making storage or runtime behaviour depend on them.

## Workflow

### 1. Map every obligation and provider call

Read AST-11 and AST-12 with AST-03, AST-06, AST-08 and AST-10. Cover retry, redaction, transcript separation and cancellation behaviour together.

List every outbound provider call site:

- the initial chat completion;
- each transient-failure retry;
- each recovery call;
- the forced-summary call;
- every Test connection completion.

Trace each site through reservation, provider execution, usage capture, reconciliation and operational logging. This step is complete only when no call site can bypass that path.

### 2. Measure each turn

Use a monotonic clock for durations. Follow the reference definitions when recording `assistant_message.stats` and the terminal structured log:

- `ttft_ms`, or null when no meaningful stream delta arrives;
- `tokens_per_sec`, or null when there is no measurable generation interval;
- `llm_calls`, counting every actual outbound call, including retries and recovery;
- `prompt_tokens` and `completion_tokens`, summed across calls from reconciled input and output usage;
- content-free tool latency entries;
- normalised recovery events and provider status;
- an estimate marker when any usage came from local estimation rather than the provider.

Aggregate across the whole turn, not just the successful attempt. Record per-call details in structured logs. Keep stats numeric, boolean or allowlisted metadata. Persist the same snapshot used by terminal SSE replay.

### 3. Redact by construction

Pass operational records through an allowlist serializer. Drop unknown fields instead of logging an entire context, exception or provider object.

Allow identifiers, configured model and provider names, call kind, attempt number, normalised outcome and provider status, numeric timings and counts, token usage source, registered tool names and recovery kinds. Use the exact allowlists in the reference.

Prompts, answers, assistant context, tool arguments and results, SQL and parameters, provider request or response bodies, raw headers, API keys, endpoint URLs and raw exception text stay out of stats, structured logs, audit, usage counters and idempotency responses. Full transcript content belongs only in the owner-scoped transcript fields allowed by AST-08.

### 4. Reserve before every call

Put all call sites through one reservation coordinator. Before network I/O, atomically reserve:

- one unit of the actor's per-minute rate capacity;
- estimated input plus output tokens against the actor's daily budget;
- the same estimated tokens against the company daily budget.

Use a short PostgreSQL transaction with deterministic lock ordering. Commit the reservation before calling the provider, then release database locks while streaming. Process-local state may cache measurements but cannot authorise capacity.

If any enabled limit is exhausted, roll back every part of that reservation and make no provider call. Return `RATE_LIMITED` for the per-minute breach or `BUDGET_EXHAUSTED` for either daily token breach. Keep the configured defaults and zero-means-unlimited behaviour from AST-11.

### 5. Reconcile every exit

Capture input and output usage from normal and usage-only stream chunks. On success, failure, refusal, malformed output, cancellation or interruption, reconcile the reservation exactly once with actual provider usage or a conservative local estimate.

Replace the estimated token reservation with reconciled usage rather than adding a second charge. Keep the per-minute unit consumed after an attempted provider call. Record actual usage truthfully even when it exceeds the estimate or remaining budget, then let later reservations enforce the cap.

Make reconciliation safe to repeat. Recovery after a worker crash must settle an orphaned reservation conservatively without resetting a window, discarding possible usage or applying it twice.

### 6. Keep chat replay outside accounting

Reuse the actor ownership, global key uniqueness and request fingerprinting in [platform idempotency](../../../backend/app/domains/platform/idempotency.py). Use an assistant-specific wrapper to claim the actor, key, fingerprint and `turn_id` before provider work. Map an unfinished identical claim to `409 TURN_IN_PROGRESS` with its `turn_id`.

The platform response body may contain only turn and outcome metadata. It must not contain the answer or tool content. A completed, failed or cancelled replay reads any final answer from the owner-scoped `assistant_message`, emits the specified replay and original terminal events, and returns the original stats. It makes no tool call, provider call, reservation or usage charge and does not resend token or tool history.

Reject a changed request fingerprint before work. Other assistant writes keep the house X-10 mechanism.

### 7. Test and review

Use recorded SSE fixtures and a mocked provider. Use real PostgreSQL sessions for reservation races. Name accounting tests for AST-11 and replay tests for AST-12, with related AST rule IDs where applicable.

Complete the [test matrix](references/metrics-and-accounting.md#test-matrix), including concurrent workers, exact limits, restarts, crashes around provider I/O, missing stream usage, every call kind and both error codes. Add canary strings to prompts, tool results and provider bodies, then prove they are absent from every operational sink.

Run `backend/scripts/test_affected.py` for touched areas plus invariant tests. For schema work, test migration from empty and the previous revision, and downgrade only against the dedicated test database. Finish only when every call site and accounting invariant has evidence.
