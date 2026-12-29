---
name: llm-provider-sse
description: Use when implementing or reviewing OpenAI-compatible Chat Completions, streaming tool calls, SSE, httpx provider clients, retries or cancellation, FastAPI heartbeats, fetch/ReadableStream clients, or recorded provider fixtures.
---

# OpenAI-compatible provider streaming and SSE

## Start with the contract

- Read [feature 48](<../../../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>) before coding. Slice 1 covers configuration, provider plumbing and Test connection. Slice 2 adds chat, tools, SSE replay and the panel.
- Treat [AST-01 to AST-13](../../../docs/00-domain/ERP_DOMAIN_MODEL.md#27-read-only-ai-assistant) as the rule copy and [ADR-0055](../../../docs/adr/0055-read-only-assistant-and-provider-boundary.md) as the architecture. Use their IDs in tests.
- Use [source design sections 4, 5, 8 and 9](../../../docs/03-integrations/chatbot/assistant-redesign-spec.md) only where they do not conflict with feature 48. The [research note](../../../docs/03-integrations/chatbot/llm-agent-best-practices.md) supplies evidence, not extra requirements.
- Open the [recorded fixture matrix](references/fixture-matrix.md) when planning tests or reviewing a change.

## Implementation workflow

### 1. Validate and own the configuration

- Keep provider settings environment-only and disabled by default. When enabled, require the base URL and model. Bound provider timeouts, the whole-turn timeout and tool iterations.
- Accept only HTTP or HTTPS URLs. Public and other non-private endpoints require HTTPS and a key. Loopback and private-network endpoints may be keyless over HTTP. Test each class separately.
- Construct only `POST {base_url}/chat/completions` from server configuration. Never accept a provider URL from a request, page context or tool argument. Disable redirects and bound response sizes.
- Keep the key in `SecretStr`; return only the specified masked admin view. Keep keys, provider bodies and raw headers out of responses, logs, audit and stats.

Done when disabled or invalid configuration makes no network call and returns `NOT_CONFIGURED` through the house error path.

### 2. Build one provider client

- Add only the feature's `httpx` runtime dependency. Implement one OpenAI-compatible adapter around one injected, application-lifespan `httpx.AsyncClient`; close that client at shutdown, not after each turn. Add no vendor SDK or provider-specific adapter.
- Open each request with `client.stream` and a response context. Configure explicit timeouts and close the response on success, error and cancellation. Keep the shared client open.
- Give each turn a monotonic deadline. A per-call timeout or retry must not restart that deadline. Reserve rate and token capacity before every provider attempt, including retries, recovery, forced summaries and Test connection, then reconcile actual or conservatively estimated usage.

Done when request inspection proves the exact path, streaming JSON and auth header, with no secret leakage and no extra provider implementation.

### 3. Normalise the recorded stream

- Decode bytes incrementally and parse SSE frames, including frames split across reads. Join multiline `data:` fields, ignore comments, bound buffered frames and recognise `data: [DONE]`. Clean EOF without `[DONE]` also finalises the attempt.
- Keep per-attempt state for text, finish reason, refusal, usage and tool calls. Discard reasoning deltas. Accumulate `choices[].delta.tool_calls[]` by `index`, retain each call ID and function name, and concatenate argument fragments in arrival order. Do not use array position as the key.
- Forward text deltas, but never execute a tool before `[DONE]` or clean EOF has finished the stream. A final usage chunk may have empty `choices`; it is neither a blank answer nor a tool turn. Missing usage is valid and uses the estimation path.
- Mark output as yielded only when text or a tool event goes downstream. Usage, reasoning and heartbeats do not close the pre-yield retry window.

Done when interleaved fragments assemble by index, clean EOF finalises the same calls as `[DONE]`, and usage-only and missing-usage fixtures pass.

### 4. Retry only before output

- Retry only 429, 500, 502, 503 and `httpx` connection or timeout failures. Allow at most three attempts, and only before the first downstream text or tool event. Return typed outcomes without retrying 400, 401, 403, 404 or 422.
- Inject the monotonic clock, wall clock, random source and sleeper. Use jittered exponential backoff capped at 10 seconds. Parse `Retry-After` as seconds or an HTTP date and treat it as a minimum wait. If that wait would cross the turn deadline, stop instead of sleeping or retrying.
- After downstream output, a dropped stream produces `PROVIDER_STREAM_DROPPED`; already shown text remains exactly once. Never replay the provider request or duplicate partial text. Before output, a fresh attempt starts with clean assembly state and its own usage reservation.

Done when fixtures assert exact provider call counts, jittered waits, HTTP-date handling, deadline cut-off and zero post-output retries.

### 5. Gate, validate and pair tool calls

- Classify the finished response before dispatch. Provider refusals, content-filter finishes and explicit schema-discard outcomes are non-retryable. Execute no call from that response, and pair every emitted call ID with a synthetic non-executed result.
- Treat whitespace-only text with no calls as a blank-answer recovery, never `message_complete`. On `finish_reason == "length"`, diagnose `OUTPUT_TRUNCATED` in plain language and never execute an incomplete call.
- Validate assembled arguments with the owning tool's Pydantic model, for example `model_validate_json(arguments or "{}", strict=True, extra="forbid")`. Provider schema flags are only hints; Pydantic is the schema gate. Empty or absent arguments mean `{}` and are valid for a declared no-argument schema, not a reason to skip dispatch.
- Return malformed JSON or argument validation failure as a paired `INVALID_ARGUMENTS` result for bounded model repair, not an HTTP retry. If the engine classifies the whole response as schema-discarded, apply the no-tools rule to every sibling call.
- Fingerprint `(tool name, canonical validated arguments)`. Execute the first call once per fingerprint in a batch, including when unique calls run concurrently. Pair results in original call order; each duplicate ID gets a synthetic repeated result. Keep every included assistant call and its tool results together in the next request.
- Honour `WAREHOUSE2_ASSISTANT_TOOL_CHOICE`. Use `auto` only when supported and omit the field for `unsupported`. For every forced summary, especially Ollama, omit both `tools` and `tool_choice`, and instruct the model to answer without tools.

Done when every original call ID has exactly one paired result, handler counts match unique fingerprints, and request snapshots prove the capability and summary paths.

### 6. Stream and cancel chat through FastAPI

- Claim the actor-scoped idempotency key, request fingerprint and `turn_id` before provider work. An in-progress duplicate returns `409 TURN_IN_PROGRESS`. A finished replay emits `replay` plus the original terminal event without another provider call, tool call, reservation or charge.
- Use FastAPI's async `EventSourceResponse` where the pinned version provides it, otherwise its existing `StreamingResponse`; add no SSE package. Emit the feature's named events as JSON over `text/event-stream`.
- Race provider and tool waits against cancellation, the turn deadline and a 15-second heartbeat. Heartbeats use `event: heartbeat` with `data: {}` and do not count as provider output.
- Connect Stop and client disconnect to the same server-side cancellation registry. Check cancellation per provider chunk and before each attempt or tool. In `finally`, cancel child tasks and close the active provider response. Run synchronous tools in the threadpool rather than blocking the event loop.

Done when Stop, disconnect, deadline and stream-drop tests prove server generation stops, the provider response closes and each terminal event occurs once.

### 7. Reconcile the browser stream

- Use `fetch` with an `AbortController`, not `EventSource`. Read `response.body` with `ReadableStream`, decode with `TextDecoder` in streaming mode, buffer partial frames, parse multiline SSE data and flush the final frame at EOF.
- Hand-type the feature's SSE events alongside generated API types. Ignore unknown events and heartbeats without rendering them. A close without `message_complete`, `error` or `cancelled` is a connection failure.
- Reduce state by `turn_id` and `message_id`. On `replay`, reconcile the provisional turn with the original answer, outcome and stats, then apply the original terminal event once. Never append a second answer or expect token and tool history in a replay.
- A user retry reuses the original `Idempotency-Key`; a changed payload with that key is rejected. Stop calls the cancel endpoint as well as aborting the local reader.

Done when fragmented-frame, unknown-event, replay and duplicate-render tests pass with mocked endpoints.

### 8. Test and review against evidence

- Implement the applicable rows in the [fixture matrix](references/fixture-matrix.md). Replay recorded bytes through `httpx` test transports with controlled clocks and sleeps. CI uses no live model; offline model evaluation is a separate feature-48 gate.
- For each review row, compare provider calls, tool executions, emitted events, request bodies, reservations, persisted outcome and browser rendering. Inspect logs for keys, prompts, arguments, results and provider bodies.
- Name provider cases after the design's `P-` IDs and canonical cases after their `AST-` IDs. Run the affected tests and quality gates required by `AGENTS.md`; use existing project commands only.

Done when every applicable matrix row has a deterministic assertion and the diff has no untested retry, finish, cancellation or replay branch.
