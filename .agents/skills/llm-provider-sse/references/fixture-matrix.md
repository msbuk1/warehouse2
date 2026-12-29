# Recorded provider fixture matrix

Use this matrix with [feature 48](<../../../../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>), [AST-01 to AST-13](../../../../docs/00-domain/ERP_DOMAIN_MODEL.md#27-read-only-ai-assistant) and [source design section 9.4](../../../../docs/03-integrations/chatbot/assistant-redesign-spec.md#94-testing-strategy-enumerated). Feature 48 wins any conflict. `P-` IDs below retain the source design's names; suffixes add variants without creating new canonical rule IDs.

These fixtures test transport and orchestration, not model quality. CI replays recorded bytes and uses no live model. The separate offline golden evaluation does not replace these cases.

## Build the fixtures

- Record raw provider SSE bytes, including headers and terminal markers. Replay them through `httpx.MockTransport` or an `httpx.AsyncByteStream` test double. Use a close-tracking byte stream for drops and cancellation.
- Split reads at awkward boundaries, including inside a UTF-8 character, JSON token, `data:` line and blank-line frame delimiter. Include CRLF and LF variants where the parser claims support for both.
- Control the monotonic clock, UTC wall clock, random values and sleep. Assert scheduled waits without real delays. Freeze the HTTP-date test around a known timestamp.
- Capture every request's JSON and relevant headers. Assert call counts, exact `tools` and `tool_choice` presence or absence, and that no client-supplied URL reaches the client.
- Use test-only read tool handlers with call counters and an await barrier for concurrency. Do not add production helper or write tools for fixtures.
- For every row, assert downstream events, terminal outcome, tool-handler count, call/result pairing and usage reconciliation where applicable. Also assert that logs contain no key, prompt, raw arguments, tool result or provider body.

## Provider conformance

| Case | Recorded behaviour and setup | Required assertions |
|---|---|---|
| P-01 clean stream and call | Stream text, then a tool ID, name and several argument fragments at index 0, a finish chunk, usage and `[DONE]`. | Text arrives in order. Arguments equal the joined fragments. The handler starts only after stream finish. Usage and stats are recorded once. |
| P-01 interleaved indexes | Interleave fragments for indexes 0 and 1; use fragments whose concatenation would differ if grouped by arrival position. | Two calls assemble by `index`, retain their own IDs and names, and produce results in original call order. No cross-call argument text appears. |
| P-02 `[DONE]`-less EOF | Repeat P-01 with clean EOF immediately after the finish or usage chunk. | EOF finalises the same call and terminal outcome as P-01. There is no hanging read, extra attempt or missing result. |
| P-03 malformed JSON | End a complete tool call with invalid argument JSON, then record one valid repair response. | The malformed handler never runs. Its original ID receives `INVALID_ARGUMENTS`; the bounded repair path uses the error. There is no HTTP retry of the malformed response. |
| P-03 schema failure | Supply valid JSON with a wrong type and an extra property. | Strict Pydantic validation rejects it before the handler. The result is paired for bounded repair. Provider-side strictness is not needed for rejection. |
| P-03 schema discard | Return an explicit schema-discard outcome with one valid and one invalid call in the same assistant response. | The outcome is non-retryable. Neither handler runs. Both original IDs receive synthetic non-executed results and no second provider attempt occurs for transport recovery. |
| P-04 no-argument call | Omit `function.arguments` in one fixture and send `""` in another, using a test schema with no properties. | Both calls dispatch once with `{}`. A separate required-argument model rejects `{}` instead of silently treating the call as no-argument. |
| P-05 `Retry-After` seconds | Return 429 with a known seconds value before any output, then a clean stream. Inject jitter. | The wait honours the header minimum, uses the bounded jittered backoff calculation and stays inside the deadline. A second request has independent assembly state and reservation. |
| P-05 `Retry-After` HTTP date | Return 429 with a future HTTP date. Add past-date and malformed-header variants. | The future date computes the correct delay from the wall clock. Past or malformed values fall back to bounded jittered backoff. No naive timezone arithmetic occurs. |
| P-05 deadline | Make the required header or backoff wait extend beyond the turn deadline. | No sleep or new provider attempt occurs past the deadline. The typed timeout outcome and reconciliation happen once. |
| P-05 backoff cap | Use repeated 429 responses and random values at both ends of the injected range. | Exponential waits include jitter and never exceed the 10-second backoff cap. Total attempts never exceed three. |
| P-06 transient recovery | Parameterise 500, 502, 503, connection failure and timeout before output, followed by success. | Each transient retries only within the attempt cap and deadline. The successful response is parsed once and every attempt has reservation/reconciliation evidence. |
| P-06 non-transient status | Parameterise 400, 401, 403, 404 and 422 with bodies containing decoy secret-like text. | Exactly one provider call occurs. The typed error is correct and the body or response headers never reach logs or the user. |
| P-07 drop after text | Send partial text, yield it downstream, then abort the recorded byte stream. | Exactly one provider call occurs. `PROVIDER_STREAM_DROPPED` is terminal, the partial text appears once and there is no replay or duplicated prefix. |
| P-07 drop before output | Drop before any text or tool event, then succeed. Include a variant after a downstream tool event. | The first variant retries safely. The tool-event variant never retries. Usage, reasoning and heartbeat frames alone do not close the retry window. |
| P-08 blank answer | Return no calls and empty or whitespace-only content, followed by the permitted recovery response. | The empty response never emits `message_complete`. Recovery is bounded and visible through the specified recovery metadata. |
| P-08 usage-only chunk | Return a chunk with `choices: []` and usage before clean EOF, with no answer text. | The usage chunk is consumed but does not itself decide blankness or success. Final blank-answer handling still runs. |
| P-09 length truncation | Finish with `length` during prose, then repeat with unfinished tool arguments. | The outcome is `OUTPUT_TRUNCATED` with plain-language guidance. The partial call never executes and no fake closing JSON is added. |
| P-10 reasoning deltas | Mix `reasoning_content` and `reasoning` fields with visible content. | Only visible content renders or persists. Reasoning text is absent from messages, audit and logs; token counts may remain. |
| P-11 usage present | Send a final usage-only chunk with prompt and completion totals. | Empty `choices` is accepted. Actual usage reconciles the reservation once and stats remain available. |
| P-11 usage missing | Omit usage on clean EOF, then omit it on a dropped stream. | Neither case fails parsing. Stats still record call counts and timings. Conservative estimation reconciles completion and failure once each. |
| P-12 cancel mid-stream | Hold the provider byte stream open, emit one text delta, then trigger cancellation. | The active response closes, no later chunk or tool executes, no retry starts and the terminal cancellation behaviour matches the route contract. |
| P-13 endpoint classes | Exercise configuration only, with loopback, private and public URLs and key/scheme combinations. See the configuration rows below. | Configuration accepts only the AST-02 combinations. Invalid or disabled cases make zero provider calls. |

## Configuration and request snapshots

| Case | Setup | Required assertions |
|---|---|---|
| CFG-01 disabled | Disable the assistant with otherwise valid settings. | Capabilities, Test connection and chat follow `NOT_CONFIGURED`; provider call count is zero and the panel remains hidden. |
| CFG-02 incomplete enabled config | Enable with missing URL or model. | Startup or configuration validation follows the feature's chosen fail-fast path; no request can reach the provider. |
| CFG-03 public HTTPS | Use `https://api.example.com/v1` with and without a key. | The keyed configuration is valid. The keyless configuration is rejected. Redirects remain disabled and the key is masked. |
| CFG-04 public HTTP or non-private host | Use public HTTP with a key and a non-private host without a key. | Both are rejected before network activity. A client-provided HTTPS URL cannot override this result. |
| CFG-05 loopback and private HTTP | Use keyless `http://127.0.0.1:11434/v1`, `http://localhost:11434/v1` and representative RFC1918 addresses. | Each is configurable without a key. The request path is exactly the configured base plus `/chat/completions`. |
| CFG-06 bad scheme and bounds | Try unsupported URL schemes, redirects, oversized responses and out-of-range timeout or iteration values. | Validation rejects unsupported settings. The client follows no redirect and enforces the configured byte and time bounds. |
| CAP-01 `tool_choice: auto` | Inspect a normal tool-capable request with capability `auto`. | `tools` is present and `tool_choice` is exactly `auto`; streaming is enabled. |
| CAP-02 unsupported choice | Configure `unsupported`, as required for Ollama, and inspect normal and forced-summary requests. | The normal request contains `tools` but omits `tool_choice`. The summary contains neither `tools` nor `tool_choice` and carries the no-tools instruction. |
| CAP-03 Test connection | Replay reachability/auth failure, successful tool calling and successful forced summary. | The result distinguishes the required checks without exposing the key. Every provider attempt reserves and reconciles usage. The summary path never sends `tool_choice: none`. |

## Finish gates, duplicates and forced summaries

| Case | Recorded behaviour and setup | Required assertions |
|---|---|---|
| GATE-01 refusal | Stream refusal deltas and tool fragments in the same response. | No handler runs and no transport retry occurs. The typed refusal outcome is terminal and every call ID has a synthetic non-executed result. |
| GATE-02 content filter | Finish with the provider's content-filter finish reason after partial text and a complete call. | Partial shown text is not replayed. The call never executes and the outcome is non-retryable. |
| GATE-03 discarded response | Return several otherwise valid calls with an explicit schema-discard outcome. | No sibling call executes. All IDs are paired without raw arguments entering logs. |
| DUP-01 batch duplicates | Return IDs `call-1`, `call-2` and `call-3`, where the first two have the same canonical fingerprint and the third differs. | The first fingerprint executes once and the distinct call executes once. Three results return in original order; `call-2` receives a synthetic repeated result. |
| DUP-02 concurrent duplicates | Hold the first unique handler at a barrier while duplicate and distinct calls are dispatched concurrently. | Both duplicates await the same execution outcome. The handler count remains one for that fingerprint, with no race-created second call. Every ID is still paired. |
| DUP-03 argument canonicalisation | Repeat a call with semantically identical JSON objects but different whitespace and property order; add a call with a meaningful value change. | Canonical fingerprints suppress only the true duplicate. The changed arguments execute separately. Validation precedes fingerprinting. |
| L-01 duplicate batch continuation | Follow DUP-01 with a final answer stream. | The next provider request contains the assistant calls and every paired result, including the synthetic duplicate. No orphan tool message occurs. |
| L-02/L-03 loop summary | Record three consecutive identical fingerprints, then an ABAB sequence in separate runs. | Each detected loop leads to one forced summary request with both tool fields omitted. There is no unbounded tool iteration. |
| L-07 iteration cap | Reach the configured tool-iteration cap with valid calls. | The engine takes the forced-summary path rather than presenting a raw loop error. Iteration count never exceeds the configured bound. |
| L-08 failed summary | Make the forced-summary call fail after earlier visible output. | The existing text remains once, the error is typed and no additional replay or tool execution occurs. |

## FastAPI SSE and cancellation

| Case | Recorded behaviour and setup | Required assertions |
|---|---|---|
| SSE-01 heartbeat | Hold a provider read and a tool wait beyond the heartbeat interval using controlled time. | `heartbeat` with `{}` arrives at the specified interval until work resumes. It renders no answer text and does not close the provider retry window. |
| SSE-02 Stop | Start a turn, then call its cancel endpoint while the provider stream is open. | Stop reaches the same cancellation registry as disconnect, closes the provider response and prevents further tools or retries. |
| SSE-03 disconnect | Disconnect the client during provider output and during retry sleep. | Server generation is cancelled in both cases. The sleeping attempt never starts another request and cleanup runs once. |
| SSE-04 deadline | Expire the turn during a provider read, tool wait and backoff. | No new work starts after expiry. The route emits the permitted terminal outcome when writable and reconciles usage once. |
| SSE-05 terminal framing | Complete, fail and cancel separate turns. | Each stream has exactly one of `message_complete`, `error` or `cancelled`; heartbeats stop afterwards. Events use named SSE fields and JSON data. |
| SSE-06 drop persistence | Drop after visible text and persist the failed outcome, then replay the same chat key. | The original partial content is not streamed again as new tokens. Replay returns the stored original outcome without another provider call. |

## Chat idempotency and usage integration

| Case | Concurrent or replay setup | Required assertions |
|---|---|---|
| IDEM-01 concurrent identical submissions | Submit the same actor, key and request concurrently while the first provider stream is held open. | One atomic claim and `turn_id` own the work. The duplicate receives `409 TURN_IN_PROGRESS`; only one provider/tool sequence and one set of reservations exist. |
| IDEM-02 changed payload | Reuse the same actor and key with a different request fingerprint. | Rejection happens before provider work, tools, reservation or transcript changes. The original turn remains replayable. |
| IDEM-03 completed replay | Finish normally, then repeat the identical request. | SSE contains `replay` with original IDs, final answer, outcome and stats, followed by the original `message_complete`. No token/tool history, provider call, tool call, reservation or second charge occurs. |
| IDEM-04 failed and cancelled replays | Complete one turn in each terminal state and replay both. | Each returns `replay` followed by its original `error` or `cancelled`. Provider and tool counts do not change. |
| IDEM-05 dropped-stream replay | Fail after partial output, then repeat the request after the original stream has closed. | No second provider call occurs. The replay represents the original failed outcome and the browser does not duplicate the partial answer. |
| IDEM-06 missing-usage replay | Finish the original without provider usage, then replay it. | The original performs one conservative estimate and reconciliation. Replay adds no estimate, reservation, usage charge or stats change. |
| IDEM-07 actor scope | Use the same key under a different actor and request the first actor's conversation. | No transcript or outcome crosses owners. The second actor cannot see the first actor's replay or messages. |
| IDEM-08 stored metadata | Inspect platform idempotency state after success and failure. | It contains only the specified turn metadata and request binding, never prompt, answer, tool arguments, tool results or provider bodies. |

## Browser parsing and reconciliation

Run these with mocked endpoints in the feature's frontend tests and Playwright coverage. No live provider is involved.

| Case | Browser stream setup | Required assertions |
|---|---|---|
| FE-01 fragmented SSE | Split cookies/headers from body handling is outside the parser; split the body across multibyte characters, fields and frame delimiters. Include multiline data. | The incremental decoder preserves text, parses complete frames only and flushes the final frame at EOF. No partial JSON reaches the reducer. |
| FE-02 unknown events and heartbeat | Mix a future event and heartbeats with `turn_started`, `token` and `message_complete`. | Unknown events and heartbeats cause no message or error. Known events render once with their hand-typed payloads. |
| FE-03 close without terminal | End after `turn_started` and one `token`. | The panel shows connection failure rather than success. It does not invent a new idempotency key or silently submit a different request. |
| FE-04 completed replay | Return `replay` and `message_complete` for a turn already present provisionally. | The reducer reconciles by turn/message ID. One answer and one terminal state remain; token/tool history is not expected or duplicated. |
| FE-05 failed and cancelled replay | Replay each outcome after the provisional stream has closed. | The existing turn adopts the original outcome without another rendered answer or duplicate terminal notification. |
| FE-06 in-progress replay | Return house JSON `409 TURN_IN_PROGRESS` with a `turn_id` instead of an SSE body. | The client handles JSON rather than trying to parse it as SSE, reconciles the turn ID and starts no second stream. |
| FE-07 Stop | Click Stop while `fetch` is reading. | The cancel endpoint is called, the local reader aborts and late chunks cannot append text or execute another UI terminal transition. |

## Review completion

A provider or chat change is ready only when each affected row names its fixture and assertions. Check request counts and request JSON alongside rendered behaviour. A green happy-path stream does not cover retry safety, no-tools outcomes, pairing, cancellation or replay. Run only the affected project test suites and existing quality gates, then record which matrix rows passed.
