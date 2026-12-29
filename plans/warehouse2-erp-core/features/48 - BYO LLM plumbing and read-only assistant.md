# Feature 48 — BYO LLM plumbing and read-only AI assistant

**Status:** PROPOSAL 2026-12-29, design grilled and decisions recorded below.
Specification only; no code yet. Feature number 48 is the next free number
(42 agreements and 43 rebates are reserved, 44 is MTD VAT submission, 45 is
the customisable dashboard, 46 is allocation clarity, 47 is fulfilment
method).

**Release:** v1. The maintainer decided the initial provider plumbing and
chat loop ship in v1, in two slices (see Delivery).

**Depends on:** 01 (platform), 02 (frontend shell and generated client),
03 (identity and permissions), 21 (reporting views), 22 (query writer,
approved views and the read-only reporting role), 38 (modern interface and
wording). Feature 40's field catalogue is reused for per-actor schema
visible fields where useful.

**Goal:** let the owner connect a model they choose and pay for — a cloud
OpenAI-compatible endpoint or a local model — and give signed-in users a
read-only assistant that answers questions over the live ledger and
reports, with no bundled subscription and no write access.

**Why:** the old Flask app had a working assistant, but none of its code
exists in this repo. The detailed design exists in
[`assistant-redesign-spec.md`](../../../docs/03-integrations/chatbot/assistant-redesign-spec.md)
(v6, 2026-12-22), and the primary-source research is in
[`llm-agent-best-practices.md`](../../../docs/03-integrations/chatbot/llm-agent-best-practices.md)
(2026-12-29). The chatbot stayed deferred because it had not been split into
buildable slices. This feature takes provider plumbing and the read-only
assistant; plugins, draft writes and approvals follow later.

**Source design:** `docs/03-integrations/chatbot/assistant-redesign-spec.md`
remains the detailed design for provider behaviour, the agent loop, tools,
SSE events, security and testing. Where this feature and the design disagree
on what is built first, this feature wins.

## Maintainer decisions (grilled 2026-12-29)

1. **v1, two slices:** both the provider plumbing and the read-only assistant
   (conversations, SSE loop, tools, panel) ship in v1. Community plugins,
   draft writes, the confirmation gate and the approvals inbox are out of
   scope.
2. **Provider protocol:** one OpenAI-compatible Chat Completions client
   (`POST {base_url}/chat/completions`, tools, streaming) for cloud and
   local. No native Anthropic API, OpenAI Responses API or provider-specific
   adapters. Model floor and OpenRouter/OpenCode/local setup are documented;
   no model weights ship.
3. **Access:** `assistant:use` is seeded to `ADMINISTRATOR` only;
   administrators grant it to other roles through the role screen.
   `assistant:admin` is MFA-sensitive.
4. **Provider settings:** env-only for v1 (`WAREHOUSE2_ASSISTANT_*`);
   Settings shows active source, masked key, model and Test connection. No
   encrypted DB override form yet.
5. **Query contract:** the model never writes SQL. `run_report_query` compiles
   a structured view/columns/filters/order/limit request through the Query
   Writer builder over approved `reporting_*` views; `search_all` and
   `get_record` are the other core tools (about 5 tools in total).
   Per-view/per-column permissions and injected location scope are enforced
   server-side. **New slice 2 work:** Query Writer currently has neither a
   per-view/column permission registry nor location-scope injection, and it
   records `statement_text`/filter params on runs — the assistant needs its
   own guarded registry and redacted audit wrapper (view, columns, filter
   hash, row count, duration; no SQL text or params).
6. **Provider URL safety:** public/non-loopback endpoints require HTTPS; HTTP
   is allowed only for loopback/private networks; no redirects; bounded
   response sizes; provider URL never comes from the client/user.
7. **Provider capabilities:** `tool_choice` is treated as a per-provider
   capability (`WAREHOUSE2_ASSISTANT_TOOL_CHOICE`, e.g. `none|auto|unsupported`).
   Ollama's OpenAI-compatible endpoint lists `tool_choice` as unsupported:
   forced-summary turns omit `tools` and `tool_choice` and instruct the model
   to answer without tools; Test connection proves the chosen path.
8. **Untrusted content boundary:** fixed instruction-hierarchy system prompt;
   tool results, database text and replayed history are untrusted data
   (wrapped in a data envelope the model is told never to follow as
   instructions); renderer blocks raw HTML and remote Markdown images;
   invisible Unicode is stripped; injection tests use poisoned fixture text.
9. **Provider failure taxonomy:** provider refusals, content-filter finish
   reasons and tool calls discarded after schema-validation failure are
   explicit non-retryable outcomes; no tool from a refused or discarded turn
   executes. Parallel/duplicate tool calls execute once per fingerprint but
   every original tool-call ID gets a matching `tool` result (synthetic
   repeat for duplicates) so history pairing never breaks.
10. **Retry policy:** retry only transients (429/500/502/503 and
    connect/timeout) before any text or tool event yields; skip
    400/401/403/404/422; honour `Retry-After` as seconds or HTTP-date; jittered
    exponential backoff capped at 10s; stay within the turn deadline; never
    replay after streamed output.
11. **Costs and limits:** per-user `ASSISTANT_RATE_LIMIT_PER_MINUTE` (default
    15) and per-user daily token budget (`0` = unlimited by default, optional
    company-wide cap). Counters are atomic and checked before each provider
    call; usage comes from stream usage when present, otherwise a
    conservative local estimate. Over-limit returns `BUDGET_EXHAUSTED` /
    `RATE_LIMITED`.
12. **Conversation privacy and retention:** full prompts/answers/tool results
    live only in owner-scoped conversation tables (never in audit/application
    logs; audit records metadata only). Retain the last 50 conversations per
    user **and** expire by age: `WAREHOUSE2_ASSISTANT_CONVERSATION_RETENTION_DAYS`
    default 90 (`0` disables). Deleting hard-deletes messages; audit metadata
    remains. Cloud egress docs include a UK data-protection checklist
    (Article 28 processor terms, transfer screening, DPIA screening, erasure);
    Settings labels the endpoint local/private vs cloud.
13. **Per-user assistant context:** users have an editable saved context
    field (`assistant_context`, max 1,000 characters, blank default) on their
    profile. It is sent as a labelled user-preference block after the fixed
    system policy; it can shape tone/focus/defaults but never grants
    permissions or changes data scope. Role, permissions, location scope,
    page context and history stay server-derived and separate.
14. **Panel scope for v1:** conversation list/resume/delete, validated page
    context, Stop, recovery badges, streaming messages and plain wording.
    Per-page suggestion chips and Markdown export follow later.
15. **Observability:** per-turn stats (TTFT, tok/s, LLM calls, token usage,
    tool latencies, recovery events, provider status) in
    `assistant_message.stats` and existing structured logs, loosely aligned
    with OTel GenAI naming. No OTel SDK/exporter or stable-convention
    dependency yet; never export prompts, tool results or provider bodies.
16. **Evals:** recorded SSE fixtures remain the deterministic CI gate (no
    live model in CI); add an offline golden-set runner with ~20–30 questions
    over the seeded demo data covering view selection, filters, permissions,
    refusal/no-data and answer accuracy, runnable on demand against a
    configured model. Not a shipped compare feature.
17. **Additional skills:** create and load `llm-agent-security`,
    `llm-provider-sse`, `llm-evals`, `llm-observability-cost` and
    `ai-data-protection-uk` when this feature is built (listed in AGENTS.md).

**Candidate rules (provisional IDs — confirm against canonical model):**

- **AST-01:** The assistant is off unless configured. Disabled/unconfigured
  endpoints return `NOT_CONFIGURED`; the panel is hidden and no data leaves
  the system until an owner configures a provider endpoint.
- **AST-02:** The provider is any OpenAI-compatible `/chat/completions`
  endpoint (cloud or local). Keys are `SecretStr`, never returned or logged;
  non-loopback requires a key and HTTPS; HTTP is loopback/private only; no
  redirects; bounded responses.
- **AST-03:** Provider calls retry only transients before yielding, respect
  `Retry-After` (seconds or date) with jitter capped at 10s and the turn
  deadline, never replay streamed text, repair malformed tool arguments via a
  returned error, and honour `tool_choice` capability. Refusals, content
  filters and schema-discarded calls are non-retryable and execute no tools.
- **AST-04:** Every original tool-call ID has a paired `tool` result; duplicate
  fingerprints execute once and receive a synthetic repeated result.
- **AST-05:** The assistant is read-only: no create, change, post, approve or
  delete of any document, journal, master record or setting.
- **AST-06:** Tools obey actor permissions and location scope. Queries never
  contain model-written SQL; `run_report_query` compiles structured requests
  through the Query Writer builder over approved views with per-view/column
  permission registry, injected location predicates, row caps and timeout.
  Every attempt is audited with metadata/hashes only — no raw SQL, params,
  prompts, tool results or provider bodies in logs/audit.
- **AST-07:** Tool results, database text and replayed history are untrusted
  data under a fixed instruction hierarchy; raw HTML and remote images never
  render; invisible Unicode is stripped.
- **AST-08:** Conversations are server-held, owner-scoped, retain last 50 per
  user and expire by age (default 90 days); the client sends only the new
  message, conversation id and page reference; the server appends tool
  results; delete hard-deletes messages and keeps audit metadata.
- **AST-09:** Page context is validated server-side; an entity the actor
  cannot see is omitted. Per-user `assistant_context` is a labelled
  preference block only, length-capped, and never grants permissions or
  widens scope.
- **AST-10:** A turn streams over SSE with heartbeats. Stop or client
  disconnect cancels provider generation; errors are plain language and never
  expose raw headers, keys or stack traces.

## What exists today

- **No assistant code** exists in this repo: no backend domain, no tables,
  no endpoints, no frontend feature. `docs/03-integrations/README.md` keeps
  the chatbot design deferred.
- **Feature 22 (Query Writer)** supplies the read-only reporting database
  role, approved `reporting_*` views, row caps, statement timeout, audit and
  the `reports:query:*` permission family. It has **no per-view/column
  permission registry or location-scope injection** yet; slice 2 adds a
  guarded assistant wrapper without changing Query Writer screens.
- **Feature 40** adds the field catalogue and record inspector data-access
  patterns; **feature 03** supplies sessions, MFA, re-authentication,
  deny-by-default permissions and audit; **feature 02** supplies the shell
  and generated client.
- The old Flask assistant (`app/chat/...` in `msbuk1/warehouse`) is
  reference only; it is not ported wholesale.

## Delivery

### Slice 1 — BYO LLM provider plumbing

- **Configuration:** env-first and off by default, `WAREHOUSE2_` style:
  `ASSISTANT_ENABLED`, `ASSISTANT_BASE_URL`, `ASSISTANT_API_KEY` (`SecretStr`),
  `ASSISTANT_MODEL`, `ASSISTANT_TOOL_CHOICE`, `ASSISTANT_MAX_TOOL_ITERATIONS`,
  `ASSISTANT_REQUEST_TIMEOUT_SECONDS`, `ASSISTANT_RATE_LIMIT_PER_MINUTE`,
  `ASSISTANT_DAILY_TOKEN_BUDGET`, `ASSISTANT_CONVERSATION_RETENTION_DAYS`.
  Validators require URL/model when enabled, enforce HTTPS/key rules for
  non-loopback, allow keyless loopback/private endpoints, bound timeouts and
  iterations.
- **Provider client:** one OpenAI-compatible streaming client with tool
  calling using `httpx` added to backend runtime dependencies. Retry/jitter/
  `Retry-After`, mid-stream failure rule, malformed tool-argument repair,
  no-argument tool calls, `[DONE]`-less streams, blank-answer detection,
  length-truncation diagnosis, refusal/content-filter outcomes and
  `tool_choice` capability fallback follow the design spec (§4, §5) and the
  decisions above. Keys never appear in logs or responses.
- **Endpoints:** `GET /api/v1/assistant/capabilities` (`assistant:use`)
  returns `{configured, cloud_model, model, tool_choice}`; admin
  `GET /api/v1/assistant/admin/provider` (`assistant:admin`, MFA-sensitive)
  returns active env config with masked key/source; `POST
  /api/v1/assistant/admin/test-connection` checks reachability, auth, tool
  calling and the forced-summary path. Unconfigured returns
  `NOT_CONFIGURED` in the house error shape.
- **Permissions and seed:** add `assistant:use` and `assistant:admin` to the
  permission catalogue and role seed; only `ADMINISTRATOR` gets
  `assistant:use` initially. No provider DB table or override endpoint.
- **Settings screen:** existing Settings area shows source (env), masked key,
  model, local/private vs cloud label and Test connection button for
  administrators.
- **Docs:** OpenRouter and OpenCode setup first, local OpenAI-compatible
  setup, documented cloud recommendations and local model floor (Qwen3.5 9B
  minimum), and the UK data-protection checklist.

### Slice 2 — Read-only chat assistant

- **Data model:** `assistant_conversation` and `assistant_message` tables
  only (owner, title, model snapshot, role, content, tool call/result pairs,
  turn id, stats, recovery; UUID PKs, timestamps, owner-scoped); plus a
  nullable `app_user.assistant_context` (`String(1000)` or text capped). One
  reversible Alembic migration. No pending-action or plugin tables.
- **Engine:** hand-written streaming loop (no acorn/LiteLLM), tool-call
  assembly with paired results (dedupe by fingerprint, synthetic duplicate
  results), loop detection + forced summary turn (capability-aware), recovery
  ladder, link sanitising, heartbeat, threadpool tool execution, cancellation
  registry, stats and step trace; strict JSON argument validation and the
  failure taxonomy (including refusals/content filters). Untrusted-content
  boundary applied to tool results, DB text and replayed history.
- **Read-only tools (~5):** guarded `run_report_query` over approved views
  with a new per-view/column permission registry, injected location
  predicates, row caps, timeout and redacted audit; `search_all` with
  auto-broaden; `get_record`; lookup/describe helpers from design §5. No write
  tools, draft PO/SO or confirmation gate.
- **API (SSE):** `POST /api/v1/assistant/chat` (`assistant:use`) returns
  `text/event-stream` with the event catalogue (without confirmation/plugin
  events); `POST /api/v1/assistant/chat/{turn_id}/cancel`;
  `GET/DELETE /api/v1/assistant/conversations` and
  `GET /api/v1/assistant/conversations/{id}` owner-scoped. Worker purges
  expired conversations (90-day default) and old conversations beyond 50.
  Rate limits and atomic daily budgets per user/company; audit metadata only.
- **User context:** profile page field for `assistant_context` (1,000 chars),
  saved through the user preferences path, returned to the user, and sent as
  a labelled user-preference block after the fixed system policy. Never used
  for permissions or scope; `GET /api/v1/auth/session` or profile exposes it
  as ordinary user preference data.
- **Frontend:** slide-out assistant panel in the app shell, shown only when
  configured and the user has `assistant:use`; message list, fetch/
  ReadableStream SSE client with heartbeats, Stop, recovery badges,
  validated page context, conversation list/resume/delete, plain wording.
  Per-page suggestions and Markdown export are follow-ups. Types from
  generated `schema.d.ts`; SSE event types hand-typed in the feature.
- **Tests:** recorded-stream provider fixtures (no live model in CI) for the
  P-01.. cases in design §9.4; rule-ID AST-01..AST-10 tests; permission,
  location-scope, audit-redaction, history-windowing, page-context,
  cancellation, rate/budget and untrusted-content tests; Playwright panel/
  SSE/stop/history tests with mocked endpoints; an offline golden-set runner
  (~20–30 questions over seeded demo data) documented and runnable on
  demand, not part of CI.

## Out of scope (follow in later features)

- Write tools, draft documents, pending actions, confirmation UI and the
  approvals inbox (design §6).
- Community plugin host, manifests, execution sandbox, install/approve UI,
  plugin registry and example/migrated RPA plugins (design §7).
- Admin DB override of provider config, per-page suggestion chips and
  Markdown export, per-user budgets beyond the daily token budget, MCP
  exposure, OTel exporter, voice, document Q&A, vector search, autonomous
  posting and multi-company.
- Replacing feature 22's query report writer; the assistant complements it
  and reuses its approved views and reporting role.

## Acceptance criteria

- [ ] With `ASSISTANT_ENABLED=false` (default) the panel is absent and the
  capabilities/chat endpoints report `NOT_CONFIGURED`; no outbound provider
  call is made. Chat/admin endpoints require `assistant:use`/`assistant:admin`;
  non-admin roles lack `assistant:use` until granted.
- [ ] A configured OpenAI-compatible endpoint (cloud with key over HTTPS, or
  local keyless over HTTP loopback/private) answers a read-only question over
  recorded fixture data; keys never appear in responses, logs or audit;
  non-https public URLs, redirects and client-supplied URLs are rejected.
- [ ] Provider tests pass for retry/jitter/`Retry-After` (seconds/date),
  stream drop without replay, malformed tool arguments, blank answer,
  length truncation, refusal/content filter, `tool_choice` fallback and
  parallel/duplicate tool-call pairing.
- [ ] Untrusted-content tests prove injected text in tool results/DB data is
  treated as data, raw HTML/remote images do not render and invisible
  Unicode is stripped.
- [ ] No write tool exists; every tool query respects actor permissions,
  per-view/column registry, location scope, row caps, timeout and redacted
  audit with no SQL text/params/prompts/results in logs.
- [ ] Conversations are server-held, owner-scoped, last 50 plus 90-day
  expiry, pair-aware windowed, deletable; page context for an invisible
  entity is omitted; `assistant_context` is length-capped and never widens
  scope.
- [ ] SSE emits heartbeats; Stop and disconnect cancel generation; rate/token
  budgets are atomic and estimates cover missing usage; panel works at
  desktop and mobile widths and passes feature 38 wording checks.
- [ ] Offline golden-set runner passes against the seeded demo dataset on a
  documented cloud model and at least the documented local floor.
- [ ] Migration upgrades from empty and from the previous revision and
  downgrades cleanly; backend and frontend quality gates pass.
