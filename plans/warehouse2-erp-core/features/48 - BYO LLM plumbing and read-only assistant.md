# Feature 48 — BYO LLM plumbing and read-only AI assistant

**Status:** PROPOSAL 2026-12-29. Specification only; no code, and no build
decision taken yet. Feature number 48 is the next free number (42 agreements
and 43 rebates are reserved, 44 is MTD VAT submission, 45 is the
customisable dashboard, 46 is allocation clarity, 47 is fulfilment method).

**Maintainer decision (2026-12-29):** one feature, two slices — the BYO LLM
provider plumbing and a read-only chat assistant. Community plugins, draft
writes, the confirmation gate and the approvals inbox are out of scope and
follow later.

**Release:** v2 candidate (the assistant is deferred in v1); confirm when
the feature is scheduled.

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
exists in this repo. The detailed design already exists in
[`assistant-redesign-spec.md`](../../../docs/03-integrations/chatbot/assistant-redesign-spec.md)
(v6, 2026-12-22); the chatbot has stayed deferred because it had not been
split into buildable slices. This feature takes the first two slices.

**Source design:** [`docs/03-integrations/chatbot/assistant-redesign-spec.md`](../../../docs/03-integrations/chatbot/assistant-redesign-spec.md).
That document remains the detailed design for provider behaviour, the
agent loop, tools, SSE events, security and testing. Where this feature and
the design disagree on what is built first, this feature wins.

**Recorded decisions carried forward (2026-12-21):** provider config is
env-only for the MVP (D2, UI override later); conversations are retained
per user, last 50 (D5); default documented models are DeepSeek V4.1 Flash
or Muse Ember 1.1 via OpenCode/OpenRouter, with Qwen3.5 9B the local floor
(D6).

**Candidate rules (provisional IDs — confirm against canonical model):**

- **AST-01:** The assistant is off unless configured. Unconfigured or
  disabled endpoints return `NOT_CONFIGURED`; the panel is hidden and no
  data leaves the system until an owner configures a provider endpoint.
- **AST-02:** The provider is any OpenAI-compatible `/chat/completions`
  endpoint, cloud or local. The API key is a `SecretStr`, never returned or
  logged; a key is required for non-loopback endpoints and optional for
  loopback/private endpoints.
- **AST-03:** Provider calls are resilient: retry 429/5xx and
  timeout/connect errors before any text is yielded, honour `Retry-After`
  capped at 10s; a mid-stream failure never replays already streamed text;
  malformed tool arguments are fed back to the model as a structured error.
- **AST-04:** The assistant is read-only: it cannot create, change, post,
  approve or delete any document, journal, master record or setting.
- **AST-05:** Tools obey the actor's permissions and location scope.
  Queries run only over approved reporting views through the guarded
  read-only reporting role with row caps, timeout and audited attempts; no
  raw prompts, tool arguments or provider bodies are logged.
- **AST-06:** Conversations are server-held and owner-scoped. The client
  sends only the new message, conversation id and page reference; the
  server appends tool results. Retention keeps the last 50 per user;
  deleting a conversation hard-deletes its messages and keeps audit events.
- **AST-07:** Page context is validated server-side; an entity the actor
  cannot see is omitted from the prompt entirely.
- **AST-08:** A turn streams over SSE with heartbeats. Stop or client
  disconnect cancels the provider generation; errors are plain language
  and never expose raw headers, keys or stack traces.

## What exists today

- **No assistant code** exists in this repo: no backend domain, no tables,
  no endpoints, no frontend feature. `docs/03-integrations/README.md` keeps
  the chatbot design deferred.
- **Feature 22 (Query Writer)** supplies the read-only reporting database
  role, approved `reporting_*` views, row caps, statement timeout, audit
  and the `reports:query:*` permission family. Feature 40 adds the field
  catalogue and the record inspector's data-access patterns.
- **Feature 03** supplies session cookies, MFA, re-authentication,
  deny-by-default permissions (`identity/policy.py`) and audit.
- **Feature 02** supplies the app shell, generated client and the panel
  patterns used by attachments and the record inspector.
- The old Flask assistant (`app/chat/...` in `msbuk1/warehouse`) is
  reference only; it is not ported wholesale.

## Requirements

### Slice 1 — BYO LLM provider plumbing

- **Configuration:** env-first and off by default, using the existing
  `WAREHOUSE2_` settings style: `ASSISTANT_ENABLED`, `ASSISTANT_BASE_URL`,
  `ASSISTANT_API_KEY` (`SecretStr`), `ASSISTANT_MODEL`,
  `ASSISTANT_MAX_TOOL_ITERATIONS`, `ASSISTANT_REQUEST_TIMEOUT_SECONDS`,
  `ASSISTANT_RATE_LIMIT_PER_MINUTE`, `ASSISTANT_DAILY_TOKEN_BUDGET`.
  Validators require a base URL and model when enabled, require a key for
  non-loopback/non-private endpoints, allow keyless local endpoints, and
  bound timeouts/iterations.
- **Provider client:** one OpenAI-compatible streaming client
  (`POST {base_url}/chat/completions` with tools and `tool_choice: auto`)
  using `httpx` added to the backend runtime dependencies. Retry policy,
  mid-stream failure rule, malformed tool-argument repair, no-argument
  tool calls, `[DONE]`-less streams, blank-answer detection and length
  truncation diagnosis follow the design spec (§4, §5). API keys never
  appear in logs or responses.
- **Endpoints:** `GET /api/v1/assistant/capabilities` (`assistant:use`)
  returns `{configured, cloud_model, model}`; `GET /api/v1/assistant/admin/provider`
  (`assistant:admin`) returns the active env config with the key masked;
  `POST /api/v1/assistant/admin/test-connection` (`assistant:admin`) checks
  reachability, auth and tool calling against the configured endpoint.
  Unconfigured returns `NOT_CONFIGURED` in the house error shape.
- **Permissions and seed:** add `assistant:use` and `assistant:admin` to
  the permission catalogue and role seed; `assistant:admin` is sensitive
  (MFA-gated) if it can inspect or change provider settings. No migration
  is needed for slice 1 unless a settings row is added later (D2 keeps
  provider config env-only for the MVP).
- **Settings screen:** existing Settings area shows the provider source
  (env), masked key, model and a Test connection button for
  administrators; the DB override form is explicitly out of scope.
- **Docs:** setup instructions for OpenRouter and OpenCode first, plus
  the documented model floor (cloud recommendations; local Qwen3.5 9B
  minimum, MoE tier noted) in the local docs. No model weights ship.

### Slice 2 — Read-only chat assistant

- **Data model:** `assistant_conversation` and `assistant_message` tables
  only (owner, title, model snapshot, role, content, tool call/result
  pairs, turn id, stats, recovery; UUID PKs, timestamps, owner-scoped).
  No pending-action or plugin tables. One reversible Alembic migration.
- **Engine:** hand-written streaming loop (no acorn/LiteLLM), tool-call
  assembly, loop detection and forced summary turn, recovery ladder,
  link sanitising, heartbeat, threadpool tool execution, cancellation
  registry, step trace and stats (TTFT, tok/s, LLM calls) per design §3–§5.
  Strict JSON argument validation; tool errors returned to the model with
  the envelope flags.
- **Read-only tools (~5):** one guarded `run_report_query` over approved
  reporting views with per-view/column permissions, row caps, timeout and
  audit; `search_all` with auto-broaden; `get_record` for a known entity;
  plus lookup/describe helpers as defined in design §5. No write tools,
  no draft PO/SO, no confirmation gate.
- **API (SSE):** `POST /api/v1/assistant/chat` (`assistant:use`) returns
  `text/event-stream` with the event catalogue in design §8.1 (without
  confirmation/plugin events); `POST /api/v1/assistant/chat/{turn_id}/cancel`;
  `GET/DELETE /api/v1/assistant/conversations` and
  `GET /api/v1/assistant/conversations/{id}` owner-scoped, last 50 per
  user; `GET /api/v1/assistant/capabilities`; admin provider/test endpoints
  from slice 1. Sessions, CSRF/cookie rules, rate limiting and daily
  budget; all attempts audited without raw prompts/tool args.
- **Frontend:** slide-out assistant panel in the app shell, shown only
  when configured and the user has `assistant:use`; message list,
  fetch/ReadableStream SSE client with heartbeats, Stop button, recovery
  badges, per-page suggestion chips, validated page context, conversation
  list/resume/delete, markdown export. Types from generated
  `schema.d.ts`; SSE event types hand-typed in the feature. Plain wording
  follows feature 38.
- **README / setup:** enable with a recommended cheap cloud model or a
  local OpenAI-compatible endpoint; document privacy (data leaves the box
  only when a cloud endpoint is configured), off-by-default behaviour,
  model floor and troubleshooting.
- **Tests:** recorded-stream provider fixtures (no live model in CI) for
  the P-01.. cases in design §9.4; rule-ID tests AST-01..AST-08; backend
  tests for permissions, audit, history windowing, page-context
  validation, cancellation and rate limits; Playwright panel/SSE/refresh
  tests with mocked endpoints.

## Out of scope (follow in later features)

- Write tools, draft documents, pending actions, confirmation UI and the
  approvals inbox (design §6).
- Community plugin host, manifests, execution sandbox, install/approve UI,
  plugin registry and example/migrated RPA plugins (design §7).
- Admin DB override of provider config, per-user budgets, usage screens
  beyond a basic status, MCP exposure, voice, document Q&A, vector search,
  autonomous posting and multi-company.
- Replacing the query report writer (feature 22); the assistant complements
  it and reuses its approved views and reporting role.

## Acceptance criteria

- [ ] With `ASSISTANT_ENABLED=false` (default) the panel is absent and both
  `/assistant/capabilities` and chat endpoints report `NOT_CONFIGURED`;
  no outbound provider call is made.
- [ ] A configured OpenAI-compatible endpoint (cloud with key, or a local
  keyless endpoint) answers a read-only question over recorded fixture data;
  the key never appears in responses, logs or audit.
- [ ] Provider resilience tests pass for retry, mid-stream drop, malformed
  tool arguments, blank answer and length truncation.
- [ ] The assistant refuses writes by construction: no write tool exists
  and every tool query respects the actor's permissions, location scope,
  row cap, timeout and audit.
- [ ] Conversations are server-held, owner-scoped, limited to 50 per user,
  pair-aware windowed, deletable, and page context for an invisible entity
  is omitted.
- [ ] SSE emits heartbeats; Stop and disconnect cancel generation; the
  panel works at desktop and mobile widths and passes feature 38 wording
  checks.
- [ ] Migration upgrades from empty and from the previous revision and
  downgrades cleanly; backend and frontend quality gates pass.
