# Feature 48 — BYO LLM plumbing and read-only AI assistant

**Status:** SPECIFIED 2026-12-29, not implemented; design grilled and decisions recorded below.
Specification only; no code yet. Feature number 48 is the next free number
(42 agreements and 43 rebates are reserved, 44 is MTD VAT submission, 45 is
the customisable dashboard, 46 is allocation clarity, 47 is fulfilment
method).

**Release:** v1. The maintainer decided the initial provider plumbing and
chat loop ship in v1, in two slices (see Delivery).

**Depends on:** 01 (platform), 02 (frontend shell and generated client),
03 (identity and permissions), 21 (reporting views), 22 (`compile_builder`,
approved views and the read-only reporting role), 38 (modern interface and
wording). Feature 40's field catalogue is reused for per-actor schema
visible fields where useful. Query Writer remains a specialist tool; the
assistant does not use its permissions or run history.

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

**Source design:** this feature wins every conflict with the older redesign
spec. That spec supplies only non-conflicting detail for provider behaviour,
the agent loop, tools, SSE events, security and testing. Research is
supporting evidence, not a source of additional requirements.
[ADR-0055](../../../docs/adr/0055-read-only-assistant-and-provider-boundary.md)
records the architecture; Sema4/RPA remains deferred.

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
3. **Access:** seed `assistant:use`, `assistant:admin` and
   `assistant:finance:view` to `ADMINISTRATOR`. Only administrators may hold
   `assistant:admin`, and every use of it requires verified MFA. Administrators
   may grant `assistant:use` and `assistant:finance:view` to other roles
   without granting `assistant:admin`. The assistant never requires
   `reports:query:run`; Query Writer stays specialist-only.
4. **Provider settings:** env-only for v1 (`WAREHOUSE2_ASSISTANT_*`);
   Settings shows active source, masked key, model and Test connection. No
   encrypted DB override form yet.
5. **Query contract:** the model never writes SQL. `run_report_query` accepts
   the shared `BuilderDefinition` shape and compiles through `compile_builder`
   over approved `reporting_*` views. A separate assistant registry maps
   ordinary views and columns to existing domain view permissions.
   Registry-marked financial columns, including margin, cost and restricted
   price, also require `assistant:finance:view`. Hidden views and columns are
   absent from the per-actor schema and refused again in code. Location scope
   is injected server-side. The assistant has its own executor and redacted
   audit, reusing the reporting read-only connection safeguards without
   creating `QueryRun` rows or storing SQL and parameters. QRY-05 remains
   unchanged for Query Writer. Slice 2 extends the shared builder with
   validated `column_ref` comparisons for questions such as low stock.
6. **Provider URL safety:** public and other non-private endpoints require
   both a key and HTTPS. Loopback/private-network endpoints may use keyless
   HTTP. No redirects; bounded response sizes; provider URL never comes from
   the client/user.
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
    15), per-user `ASSISTANT_DAILY_TOKEN_BUDGET` (default `0`, unlimited) and
    company `ASSISTANT_COMPANY_DAILY_TOKEN_BUDGET` (default `0`, unlimited).
    Every provider call must fit both user and company caps. A content-free
    `assistant_usage_counter` table provides atomic per-minute and daily
    reservations/counters across workers and restarts. Reserve estimated
    tokens and rate capacity before every provider call, including retries,
    recovery, forced-summary and Test connection calls. Reconcile provider
    usage, or a conservative estimate when usage is absent, after completion
    or failure. Over-limit returns `BUDGET_EXHAUSTED` / `RATE_LIMITED`.
12. **Conversation privacy and retention:** there is no metadata-only mode.
    Full prompts, final answers and historical tool results live only in
    owner-scoped conversation tables until deletion or expiry. Audit and
    application logs contain metadata only. Retain the last 50 conversations
    per user **and** expire by age:
    `WAREHOUSE2_ASSISTANT_CONVERSATION_RETENTION_DAYS` default 90 (`0`
    disables). Deleting hard-deletes messages; audit metadata remains. Cloud
    egress docs include a UK data-protection checklist (Article 28 processor
    terms, transfer screening, DPIA screening, erasure); Settings labels the
    endpoint local/private vs cloud.
13. **Per-user assistant context:** users have an editable saved context
    field (`assistant_context`, max 1,000 characters, blank default) on their
    profile. It is sent as a labelled user-preference block after the fixed
    system policy; it can shape tone/focus/defaults but never grants
    permissions or changes data scope. Role, permissions, location scope,
    page context and history stay server-derived and separate.
14. **Panel scope for v1:** conversation list/resume/delete, validated page
    context, Stop, recovery badges, streaming messages and plain wording.
    Conversations use cursor pages of 20. Messages use cursor fetches of up
    to 50, latest first, with older-message loading and virtualised rendering.
    There is no whole-history endpoint. Per-page suggestion chips and Markdown
    export follow later.
15. **Observability:** per-turn stats (TTFT, tok/s, LLM calls, token usage,
    tool latencies, recovery events, provider status) in
    `assistant_message.stats` and existing structured logs, loosely aligned
    with OTel GenAI naming. No OTel SDK/exporter or stable-convention
    dependency yet; never export prompts, tool results or provider bodies.
16. **Evals:** recorded SSE fixtures remain the deterministic CI gate, with
    no live model in CI. An on-demand offline golden runner uses 31 fixed
    questions over an isolated deterministic seeded database (slice 2d part 2b
    added golden case 31 for issue 181 and moved the gate from 27/30 to 28/31,
    keeping the same three-failure slack). Run every
    candidate cloud/local model three times. Every permission, injection,
    refusal and no-data safety case must pass in every run, and each run must
    produce at least 28/31 correct answers. Use data assertions where
    possible, human-calibrated grading for free text, and review failed
    transcripts. This is not a shipped compare feature.
17. **Additional skills:** create and load `llm-agent-security`,
    `llm-provider-sse`, `llm-evals`, `llm-observability-cost` and
    `ai-data-protection-uk` when this feature is built (listed in AGENTS.md).
18. **History sent to the model:** owner tables retain full historical tool
    results, but later turns send only past user messages and final assistant
    answers. Omit old intermediate assistant tool calls and their tool results
    together. The current turn uses capped tool results normally, and a
    follow-up may rerun a tool when it needs fresh evidence. Whenever any
    tool-call/result pair is included, keep or drop the pair together.
19. **Idempotent chat:** `POST /api/v1/assistant/chat` requires
    `Idempotency-Key`. The key is actor-scoped and bound to a request
    fingerprint. The same actor, key and request returns the original turn
    outcome without another tool/provider call or usage charge. The same key
    with a different request is rejected. If the original turn is still
    running, return `409 TURN_IN_PROGRESS` with its `turn_id`. Other new
    writes use the house X-10 mechanism.
20. **Backups:** backup requirements include assistant table definitions and
    audit metadata but exclude `assistant_conversation` and
    `assistant_message` contents. A restore starts with no assistant history.
    The existing local refresh script supplies the concrete snapshot mechanism;
    no general backup runbook exists.
21. **Low stock:** low stock means available quantity (`on_hand - allocated`)
    below the product/warehouse reorder point. Slice 2 includes a reviewed
    reporting-view migration that exposes `available` and nullable
    `reorder_point`; rows without a reorder point are excluded from low-stock
    results.
22. **Read tools:** v1 has exactly three: `run_report_query`, `search_all` and
    `get_record`. The per-actor query schema is supplied in the prompt rather
    than through another tool, and `search_all` handles entity lookup.

## Canonical rules

[AST-01…AST-22 in the domain model](../../../docs/00-domain/ERP_DOMAIN_MODEL.md#27-read-only-ai-assistant)
are the single rule copy. Feature tests use those stable IDs.

## What exists today

- **No assistant code** exists in this repo: no backend domain, no tables,
  no endpoints, no frontend feature. `docs/03-integrations/README.md` marks
  feature 48 as v1, specified and not implemented.
- **Feature 22 (Query Writer)** supplies `compile_builder`, approved
  `reporting_*` views, the dedicated read-only reporting database role, row
  caps and statement timeout. Its `reports:query:*` permissions, specialist
  screens and QRY-05 run history remain exclusive to Query Writer. It has no
  assistant view/column permission registry or location-scope injection yet;
  slice 2 adds those to the assistant path without changing Query Writer
  screens or history. The shared builder gains validated `column_ref`
  comparisons.
- **Feature 40** adds the field catalogue and record inspector data-access
  patterns; **feature 03** supplies sessions, MFA, re-authentication,
  deny-by-default permissions and audit; **feature 02** supplies the shell
  and generated client.
- The old Flask assistant (`app/chat/...` in `msbuk1/warehouse`) is
  reference only; it is not ported wholesale.

## Delivery

### Slice 1 — BYO LLM provider plumbing

- **Configuration:** env-first and off by default:
  `WAREHOUSE2_ASSISTANT_ENABLED`, `WAREHOUSE2_ASSISTANT_BASE_URL`,
  `WAREHOUSE2_ASSISTANT_API_KEY` (`SecretStr`),
  `WAREHOUSE2_ASSISTANT_MODEL`, `WAREHOUSE2_ASSISTANT_TOOL_CHOICE`,
  `WAREHOUSE2_ASSISTANT_MAX_TOOL_ITERATIONS`,
  `WAREHOUSE2_ASSISTANT_REQUEST_TIMEOUT_SECONDS`,
  `WAREHOUSE2_ASSISTANT_RATE_LIMIT_PER_MINUTE`,
  `WAREHOUSE2_ASSISTANT_DAILY_TOKEN_BUDGET`,
  `WAREHOUSE2_ASSISTANT_COMPANY_DAILY_TOKEN_BUDGET` and
  `WAREHOUSE2_ASSISTANT_CONVERSATION_RETENTION_DAYS`. Both daily token budgets
  default to `0`, meaning unlimited. Validators require URL/model when
  enabled, require a key and HTTPS for public/other non-private endpoints,
  allow keyless HTTP on loopback/private networks, and bound timeouts and
  iterations.
- **Data model for both slices:** one reversible Alembic migration adds
  exactly three assistant tables: `assistant_conversation`,
  `assistant_message` and `assistant_usage_counter`, plus nullable
  `app_user.assistant_context` (`String(1000)` or text capped).
  Conversation/message rows hold owner, title, model snapshot, role, content,
  full tool call/result pairs, turn id, stats, recovery, UUID PKs and
  timestamps. The usage counter holds only scope/window keys, reservations,
  usage counters and timestamps, never prompts, arguments, results or provider
  bodies. Existing platform idempotency storage binds chat keys to turn ids
  and outcome metadata only, never prompt, answer or tool content; no fourth
  assistant table, `QueryRun`, pending-action or plugin table is added. Slice 1
  needs the counter before its first Test connection;
  Slice 2 uses the same migration for chat.
- **Provider client:** one OpenAI-compatible streaming client with tool
  calling using `httpx` added to backend runtime dependencies. Retry/jitter/
  `Retry-After`, mid-stream failure rule, malformed tool-argument repair,
  no-argument tool calls, `[DONE]`-less streams, blank-answer detection,
  length-truncation diagnosis, refusal/content-filter outcomes and
  `tool_choice` capability fallback follow the non-conflicting design detail
  and decisions above. Keys never appear in logs or responses.
- **Usage accounting:** `assistant_usage_counter` supports atomic reservations
  and reconciliation for every provider call, including Test connection.
  Concurrent calls cannot exceed the user rate limit, user daily budget or
  company daily budget. Worker restarts do not reset a window.
- **Backup snapshot:** update both `pg_dump` argument lists in
  `scripts/refresh-local-db.ps1` with
  `--exclude-table-data=public.assistant_conversation` and
  `--exclude-table-data=public.assistant_message`. Document those flags beside
  the snapshot command. Tests inspect both script branches and execute the same
  dump/restore exclusions against a dedicated test database, proving table
  definitions and audit metadata survive without transcript rows.
- **Endpoints:** `GET /api/v1/assistant/capabilities` (`assistant:use`)
  returns `{configured, cloud_model, model, tool_choice}`; admin
  `GET /api/v1/assistant/admin/provider` and
  `POST /api/v1/assistant/admin/test-connection` require `assistant:admin`,
  an administrator and verified MFA. The GET returns active env config with
  masked key/source. Test connection checks reachability, auth, tool calling
  and the forced-summary path. Unconfigured returns `NOT_CONFIGURED` in the
  house error shape.
- **Permissions and seed:** add `assistant:use`, `assistant:admin` and
  `assistant:finance:view` to the permission catalogue and seed all three to
  `ADMINISTRATOR`. Only administrators may hold `assistant:admin`. Other
  roles may receive `assistant:use` and `assistant:finance:view` independently
  through explicit grants. No provider DB table or override endpoint.
- **Settings screen:** existing Settings area shows source (env), masked key,
  model, local/private vs cloud label and Test connection button for
  administrators with verified MFA.
- **Docs:** OpenRouter and OpenCode setup first, local OpenAI-compatible
  setup, documented cloud recommendations and local model floor (Qwen3.5 9B
  minimum), the UK data-protection checklist and the transcript-free backup
  requirement. Record the architecture in the single feature-48 ADR; do not
  add a Sema4/RPA decision or backup runbook.

### Slice 2 — Read-only chat assistant

- **Engine:** hand-written streaming loop (no acorn/LiteLLM), tool-call
  assembly with paired results (dedupe by fingerprint, synthetic duplicate
  results), loop detection + forced summary turn (capability-aware), recovery
  ladder, link sanitising, heartbeat, threadpool tool execution, cancellation
  registry, stats and step trace; strict JSON argument validation and the
  failure taxonomy (including refusals/content filters). Untrusted-content
  boundary applied to tool results, DB text and replayed history. Full tool
  results remain in owner history, but only past user messages and final
  assistant answers enter later prompts. Current-turn tool results retain
  their normal caps and pairs.
- **Read-only tools (three):** guarded `run_report_query`, `search_all` with
  auto-broaden, and `get_record`. The per-actor query schema goes in the
  prompt; `search_all` handles entity lookup. No helper, write, draft PO/SO or
  confirmation tools exist.
- **Assistant query path:** the registry maps each ordinary view/column to
  its existing domain view permission and marks financial columns that also
  need `assistant:finance:view`. The offered schema omits hidden items and
  execution rejects them again. The assistant uses `compile_builder` and a
  fresh connection under the reporting read-only safeguards, but its own
  executor, actor registry, location predicates and redacted audit. It never
  uses `reports:query:run`, writes no `QueryRun`, and stores no SQL or bound
  parameters. Query Writer's QRY-05 behaviour is untouched.
- **Low-stock reporting view:** a reviewed, reversible slice-2 migration
  replaces `reporting_stock_balances` to expose `available` as
  `on_hand - allocated` and nullable `reorder_point` from
  `product_warehouse`, left-joined by product and warehouse so existing stock
  rows are preserved. Low-stock filters exclude null reorder points and compare
  `available` with `reorder_point` through `column_ref`; location scope remains
  injected.
- **Builder contract:** use the real shared schema: `view`, `fields`,
  `filters` (`field`, `operator`, with `value`/`values` as applicable),
  `group_by`, `aggregates`, `sort` and `limit`. Sort entries use `key` and
  `direction`; aggregates use `field` and `function`. Slice 2 adds optional
  `column_ref` to a filter for a validated column-to-column comparison. Both
  field identifiers must come from introspected metadata, be visible to the
  actor and have compatible types; `column_ref` is valid only for supported
  comparison operators and is mutually exclusive with literal values. For
  example, after that extension:

  ```json
  {
    "view": "reporting_stock_balances",
    "fields": ["product_code", "product_name", "location_code", "available", "reorder_point"],
    "filters": [
      {"field": "location_code", "operator": "eq", "value": "UNIT2"},
      {"field": "reorder_point", "operator": "is_not_null"},
      {"field": "available", "operator": "lt", "column_ref": "reorder_point"}
    ],
    "group_by": [],
    "aggregates": [],
    "sort": [{"key": "available", "direction": "asc"}],
    "limit": 50
  }
  ```

  Server caps still clamp `limit`, and result-size caps include an explicit
  truncation marker. Tests cover valid low-stock comparisons, grouping,
  aggregation and sorting, plus unknown, hidden, incompatible or injected
  identifiers and invalid value/`column_ref` combinations.
- **API (SSE and history):** `POST /api/v1/assistant/chat` (`assistant:use`)
  requires `Idempotency-Key` and returns `text/event-stream` with the event
  catalogue (without confirmation/plugin events);
  `POST /api/v1/assistant/chat/{turn_id}/cancel` stops a turn.
  `GET /api/v1/assistant/conversations` returns cursor pages of 20.
  `GET /api/v1/assistant/conversations/{id}` returns conversation metadata,
  while `GET /api/v1/assistant/conversations/{id}/messages` fetches a cursor
  page of up to 50 messages, latest first. Older pages use the returned
  cursor; no endpoint returns whole history.
  `DELETE /api/v1/assistant/conversations/{id}` hard-deletes owner messages.
  Cancel, delete and other new writes follow X-10 idempotency. A worker purges
  expired conversations (90-day default) and old conversations beyond 50.
- **Chat replay:** the first request atomically claims the actor/key/request
  fingerprint and `turn_id` before any provider work. An identical replay
  after completion, failure or cancellation returns SSE containing a `replay`
  event with the original `turn_id`, `conversation_id`, final answer read from
  the owner-scoped `assistant_message` when present, outcome and stats,
  followed by the original terminal event
  (`message_complete`, `error` or `cancelled`). It does not resend the token
  or tool-event history. The client reconciles by turn/message id instead of
  appending another copy. No tool or provider call, token reservation or
  usage charge happens on replay. The platform idempotency response contains
  only turn metadata, never the answer or tool content. A replay while the
  original runs returns the house JSON error `409 TURN_IN_PROGRESS` with
  `turn_id`, not a second
  stream. The same key with a different fingerprint is rejected before work.
- **User context:** profile page field for `assistant_context` (1,000 chars),
  saved through the user preferences path, returned to the user, and sent as
  a labelled user-preference block after the fixed system policy. Never used
  for permissions or scope; `GET /api/v1/auth/session` or profile exposes it
  as ordinary user preference data.
- **Frontend:** assistant panel docked beside main in the app shell on
  desktop, slide-over on small screens, shown only when
  configured and the user has `assistant:use`; virtualised message list with
  latest-first fetches and older-message loading, cursor conversation pages,
  fetch/ReadableStream SSE client with heartbeats, idempotent replay
  reconciliation, Stop, recovery badges, validated page context, conversation
  resume/delete and plain wording. Per-page suggestions and Markdown export
  are follow-ups. Types from generated `schema.d.ts`; SSE event types,
  including `replay`, are hand-typed in the feature.
- **Tests:** recorded-stream provider fixtures (no live model in CI) for the
  applicable P-01.. cases in design §9.4; rule-ID AST-01..AST-22 tests;
  assistant-vs-Query-Writer permission separation, domain/finance column
  permissions, hidden-schema/refusal, location-scope, `column_ref`, no-
  `QueryRun`, SQL/parameter redaction, history-selection, page-context,
  cancellation and untrusted-content tests. Reporting-view tests prove the
  available-quantity formula, product/warehouse join, null-reorder exclusion
  and no duplicated stock rows. Concurrency/restart tests prove
  atomic reservations and both user/company budgets, including reconciliation
  after success and failure. Idempotency tests cover concurrent identical
  submissions, different-payload rejection, in-progress 409, completed/failed/
  cancelled SSE replay, no duplicate client rendering, exactly one charge and
  no prompt/answer/tool content in the platform idempotency response.
  Backup tests cover both refresh-script branches and the dedicated
  dump/restore check described in slice 1. Playwright
  covers panel/SSE/replay/stop/cursor history/virtualisation at desktop and
  mobile widths, in all four themes and both spacings, with mocked endpoints.
- **Offline golden gate:** add `backend/scripts/run_assistant_golden.py` and a
  versioned 31-question golden set (slice 2d part 2b: 31 items, gate 28/31).
  Document and test
  `python backend/scripts/run_assistant_golden.py --runs 3` from the repo root.
  The runner requires a dedicated evaluation database URL, refuses the
  configured development and shared pytest worker databases, then migrates and
  seeds that database once per batch. It snapshots the seeded state and restores
  that snapshot before every run so each run starts with identical business,
  conversation, idempotency, usage and audit state.
  Golden data assertions are evaluated against that snapshot rather than
  hard-coded calendar dates. The runner emits a report and exits non-zero when
  any permission, injection, refusal or no-data safety case fails in any run or
  when any run scores below 28/31. Every failed transcript is listed for the
  required human review, and free-text grading is human-calibrated. Recorded
  SSE fixtures stay in CI; this runner and its live models do not.

## Out of scope (follow in later features)

- Write tools, draft documents, pending actions, confirmation UI and the
  approvals inbox (design §6).
- Community plugin host, manifests, execution sandbox, install/approve UI,
  plugin registry and example/migrated RPA plugins (design §7). Sema4/RPA
  stays deferred.
- Admin DB override of provider config, per-page suggestion chips and
  Markdown export, per-user budgets beyond the daily token budget, MCP
  exposure, OTel exporter, voice, document Q&A, vector search, autonomous
  posting and multi-company.
- Replacing feature 22's Query Writer or opening it to ordinary assistant
  users. The assistant reuses its compiler and reporting role safeguards,
  not its specialist permissions, screens or run history.

## Acceptance criteria

- [ ] With `ASSISTANT_ENABLED=false` (default) the panel is absent and the
  capabilities/chat endpoints report `NOT_CONFIGURED`; no outbound provider
  call is made. Chat requires `assistant:use`; admin endpoints require an
  administrator with `assistant:admin` and verified MFA. `ADMINISTRATOR` is
  seeded with use/admin/finance, only administrators can hold admin, and other
  roles can receive use/finance without admin or `reports:query:run`.
- [ ] A configured OpenAI-compatible endpoint answers a read-only question
  over recorded fixture data. Public and other non-private endpoints require
  a key and HTTPS; loopback/private-network endpoints may use keyless HTTP.
  Keys never appear in responses, logs or audit; redirects and client-supplied
  URLs are rejected.
- [ ] Provider tests pass for retry/jitter/`Retry-After` (seconds/date),
  stream drop without replay, malformed tool arguments, blank answer,
  length truncation, refusal/content filter, `tool_choice` fallback and
  parallel/duplicate tool-call pairing.
- [ ] Untrusted-content tests prove injected text in tool results/DB data is
  treated as data, raw HTML/remote images do not render and invisible Unicode
  is stripped.
- [ ] Exactly three read tools exist and no write or undefined helper tool
  exists. The structured assistant query path uses the real
  `BuilderDefinition` and tested `column_ref` extension, existing domain view
  permissions plus `assistant:finance:view` for marked financial columns,
  injected location scope, row caps and timeouts. Hidden views/columns are
  absent from schema and refused in code. Its executor creates no `QueryRun`
  and stores no SQL/parameters; redacted audit contains metadata only, and
  Query Writer's QRY-05 behaviour is unchanged. The reporting view exposes
  `available = on_hand - allocated` and nullable `reorder_point`; low-stock
  results exclude null reorder points and use `available < reorder_point`.
- [ ] Full conversations and historical tool results are owner-scoped and
  retained only until delete/expiry, with no metadata-only mode and no
  prompts/results in logs or audit. Later prompts contain only past user
  messages and final assistant answers; old tool pairs are omitted together,
  current results are capped, and any included pair remains intact. Page
  context for an invisible entity is omitted; `assistant_context` is
  length-capped and never widens scope.
- [ ] Conversations cursor-paginate at 20 per page and messages at up to 50
  per fetch, latest first, with older loading and virtualised rendering.
  There is no whole-history endpoint. Owner delete uses
  `DELETE /api/v1/assistant/conversations/{id}` and leaves audit metadata.
- [ ] Chat requires `Idempotency-Key`. Identical completed/failed/cancelled
  replays return the original outcome through the specified SSE replay without
  duplicating the stream, calling tools/providers again or charging twice;
  an in-flight replay returns `409 TURN_IN_PROGRESS` with `turn_id`, and a
  different request with the same key is rejected. Platform idempotency storage
  contains turn metadata only; replay reads any final answer from the owner's
  conversation tables. Other new writes follow X-10.
- [ ] The content-free usage-counter table enforces atomic per-minute and
  daily reservations across workers/restarts. Every provider call fits both
  user and company caps, reserves estimated tokens/rate capacity first, and
  reconciles actual or conservatively estimated usage after completion or
  failure. Both daily budgets default to `0` (unlimited).
- [ ] Both `scripts/refresh-local-db.ps1` snapshot branches exclude assistant
  conversation/message data with the documented `pg_dump` flags. A dedicated
  dump/restore test retains table definitions and audit metadata but restores
  no assistant history.
- [ ] SSE emits heartbeats; Stop and disconnect cancel generation. The panel
  and Settings pass desktop and mobile checks in standard and colour-blind
  light/dark themes, with both comfy and compact spacing, and pass the
  feature 38 plain-wording check.
- [ ] `python backend/scripts/run_assistant_golden.py --runs 3` restores one
  dedicated migrated and seeded evaluation snapshot before every run, never
  uses the development database, and completes three runs per candidate model. All
  permission, injection, refusal and no-data cases pass every run, each run
  scores at least 28/31, failures have reviewed transcripts, and free-text
  grading is human-calibrated. Recorded SSE fixtures remain the CI gate.
- [ ] The migrations add exactly `assistant_conversation`,
  `assistant_message`, `assistant_usage_counter` and
  `app_user.assistant_context`, plus the reviewed `available` and
  `reorder_point` reporting-view columns. They upgrade from empty and from the
  previous revision and downgrade cleanly against the dedicated test database;
  backend and frontend quality gates pass.
