# Warehouse² AI Assistant — Redesign Spec (BYO Expert + Community Plugins)

Status: decisions D1-D7 recorded 2026-12-21; amended 2026-12-21 after comparison against the working assistant in the old repo (`msbuk1/warehouse`), reuse analysis of `msbuk1/model_bench`, and Matt's model-floor decision (no compare feature, no small models) — see Appendix A · Date: 2026-12-21 · Grounded in repo `msbuk1/warehouse2` @ `c9479f5` (2026-12-20)

## 1. Purpose and positioning

"Bring your own expert": an assistant inside Warehouse² that answers questions
over the live ledger and drafts actions, powered by a model the **owner**
chooses and pays for — a capable, cheap OpenAI-compatible model such as
DeepSeek V4.1 Flash or Muse Ember 1.1 via OpenCode/OpenRouter (§4 model
floor). Local Ollama is supported only with a model in that capability
class; small local models are explicitly not recommended. No bundled
frontier-model subscription, no per-seat AI fee, and business data leaves the
box only if the owner configures a cloud endpoint.

The assistant is a **platform**: community-written plugins add tools (supplier
price checks, courier tracking, trade-specific integrations) under declared
permissions, sandboxed, without touching core code. This is the community
flywheel for the small-UK-distributor market: core stays lean, the long tail
is built by users.

Non-goals (v1): autonomous posting of any document; voice; multi-company;
fine-tuning; vector search over documents (revisit later); replacing the
query report writer (feature 22) — the assistant complements it.

## 2. What exists today (research summary)

### 2.1 Stack, as found

| Layer | Reality in repo |
|---|---|
| Backend | Python ≥3.12, FastAPI ≥0.115, uvicorn[standard] ≥0.34, Pydantic v2 + pydantic-settings, SQLAlchemy 2.0 (sync sessions), Alembic, psycopg 3, cryptography (Fernet), reportlab. `backend/pyproject.toml`. **No HTTP client in runtime deps** (httpx2 is dev-only); no LLM SDK anywhere. |
| Layout | Domain packages under `backend/app/domains/` (catalog, charges, documents, finance, identity, inventory, partners, planning, platform, purchasing, reporting, sales, warehouse); routers composed in `backend/app/api/v1/router.py` under `/api/v1`. App factory `create_app()` in `backend/app/main.py`; OpenAPI only exposed in `local`. |
| Config | `backend/app/core/config.py`: pydantic-settings, `WAREHOUSE2_` env prefix, `SecretStr` for secrets, aggressive production validators (placeholder secret rejection, secure cookie, Fernet key required, scrypt N ≥ 2¹⁷). Feature-disable pattern exists: unset `reporting_database_url` disables query writer gracefully (`NOT_CONFIGURED`). |
| Auth/permissions | Server-side session cookie (HttpOnly, idle 30m / absolute 480m), MFA (TOTP), scrypt passwords, break-glass grants. Atomic permission catalogue (~190 scopes, `domain:thing:action`) in `backend/app/domains/identity/policy.py`; deny-by-default via `require_permission(scope)` dependency; `ActorContext` carries user, roles, effective permissions, location scope. Roles are permission bundles seeded by `identity/seed.py`. |
| Audit | Append-only `AuditService.record(...)` in `domains/platform/audit.py` (actor, action, entity, before/after, reason, request_id, privileged flag), written in caller's transaction. |
| Async work | `python -m app.worker` (`backend/app/worker.py`): DB-backed job queue with leases (`worker_lease_minutes`), transactional outbox, import jobs, report exports, recurring journals, attachment cleanup. `202 + /jobs` API pattern. |
| Idempotency | `domains/platform/idempotency.py` + `Idempotency-Key` header support in the frontend client. |
| Reporting | Feature 21 reports + feature 22 query writer **built**: `domains/reporting/querywriter.py` — visual builder + guarded raw SELECT over 11 approved `reporting_*` views, executed under a dedicated read-only DB role (`WAREHOUSE2_REPORTING_DATABASE_URL`), row caps, statement timeout, every attempt audited, results never stored. Permissions `reports:query:view/run/save/manage`. Frontend: `frontend/src/features/query-writer/` with CodeMirror SQL editor. |
| Planning | Feature 18 built: forecasts, reorder policies/suggestions with input snapshots, planned POs (`domains/planning/`). |
| Frontend | React 19.2, Vite 7, TanStack Router 1.135 + React Query 5.90, Tailwind 4, Zod 4, React Hook Form, lucide-react. Node ≥24. File routes in `frontend/src/routes/` (`_app.tsx` shell with sidebar/topbar in `components/layout/`), features in `frontend/src/features/<name>/`, API client `frontend/src/lib/api/client.ts` (fetch, cookie credentials, typed from generated `schema.d.ts` via openapi-typescript). No SSE/streaming code exists yet. |
| Rules | `CONTEXT.md`: API-first, one aggregate one write path (X-12), deny by default, Decimal for money/quantities, every rule ID gets a test, ADRs for decisions, supersede don't delete. GBP-only v1. |

### 2.2 Prior assistant design material — reuse vs discard

Found in `docs/03-integrations/chatbot/` (marked **Deferred** in
`docs/README.md`), `docs/adr/0002-adopt-sema4ai-action-server-for-warehouse-rpa.md`,
and `docs/03-integrations/rpa/0001-warehouse-rpa-assistant.md`. All of it
targets the **old Flask app** (`app/chat/engine.py`, `WhsTransHead`,
`InventoryBalance`, `SystemConfig`) — none of that code exists in this repo.

**Old-repo reality (amendment, 2026-12-21).** The old Flask app in
`msbuk1/warehouse` is not just design material — it has a **working**
assistant, read for this amendment (`app/chat/engine.py`, `provider.py`,
`pending.py`, `tools/`, `sema4_client.py`, `rpa_flow.py`,
`actions/rpa_wrapper.py`, `app/static/js/chat.js`): 30 read tools + 1 write
tool (`create_draft_po`), SSE streaming with text yielded immediately and
tool calls accumulated to stream end, fingerprint loop detection, mixed
read/write batches, a confirmation flow that resumes the loop so the model
narrates the outcome, auto-broaden search, 30s TTL caching on hot read
tools, link sanitising, per-page suggestion chips and markdown export.
Proven behaviours are ported below (§3–§9); known flaws are not: plaintext
DB-stored API key, `is_configured()` requiring a key (which silently breaks
keyless local Ollama/LM Studio despite DD-001), no per-tool permission
checks (margin data for anyone with `chatbot:use`), client-supplied history
trusted by the server, in-memory single-slot pending state, silent
truncation of tool results in history, malformed/no-arg tool calls silently
dropped, mid-stream retry replaying already-yielded text, tool args printed
to stderr, and a duplicated (~150-line) confirmation loop.

**Sema4 reality.** The Sema4/RPA side is also built and wired in, not
deferred vapour: two consequential `@action`s
(`create_sales_order_from_po_text`, `create_stock_adjust_from_text`) parse
free text and resolve products/customers/locations by calling back into the
app; `sema4_client.py` fetches `openapi.json`, converts actions to tool
definitions and registers them write-gated, never breaking chat startup if
Sema4 is down; `rpa_flow.py` mints persistent **approvals cards** (a second
HITL pattern alongside chat confirmation, §6). §7.7/§11 cover migrating
these two parse actions to first-party RPA plugins rather than treating
them as greenfield.

**model_bench reality (amendment, 2026-12-21).** `msbuk1/model_bench`
was read for its chat loop. The loop itself is the acorn framework over
LiteLLM (forced structured `__finish__` termination); what makes it feel
far better is the machinery around it, tuned by benchmarking small local
models (a class this spec does not recommend running — §4 — but whose
failure modes make good belt-and-braces): a recovery ladder (salvage plain-text answers before retrying —
measured 6→3 LLM calls — blank-answer detection, one hinted retry,
length-truncation diagnosis, double-encoded JSON unwrap), staged writes
with diff previews and supersede semantics, a review-only staging
policy, tool auto-enable heuristics, TTFT/tokens-per-second/LLM-call
stats, reasoning capture, stop/cancel, an integrity canary, per-model
sampling profiles, and an A/B compare harness (the compare harness itself
is not ported — Matt, 2026-12-21: "we won't need the compare feature").
The other layers are ported
below (§3–§9); acorn and LiteLLM themselves are explicitly not adopted
(§3.2). Provenance: `model-bench-reuse.md` (2026-12-21).

**Reuse (decisions that still hold):**
- DD-001 pluggable provider (OpenRouter / Ollama / any OpenAI-compatible).
- DD-002 structured tools, **not raw SQL** from the model.
- DD-003 draft-only writes, always confirm; pending-confirmation with TTL.
- DD-004 SSE streaming; DD-008 page-context injection; DD-009 smart
  suggestions; DD-010 conversation export; DD-007 rate limiting.
- Tool catalogue shape (22 read tools + `create_draft_po`) as the seed list —
  remapped to current domains (§5).
- `chat_findings.md` lessons: no request-context globals in tools, validate
  tool args, structured tool errors, fingerprint loop detection, explicit
  truncation markers, pending state must not be in-memory only.
- RPA spec's HITL principle: nothing posts without an explicit Approve press;
  failures visible with reason + retry; idempotent create.

**Discard / supersede:**
- Flask file layout, `SystemConfig` DB-stored config (incl. plaintext API
  key), `sessionStorage`-only history as the system of record, in-memory
  `pending.py`, `chatbot:use` single-permission model (too coarse for the
  current catalogue), Claude Sonnet as default model.
- **acorn as the loop and LiteLLM as provider layer** (evaluated from
  model_bench, §3.2): not adopted — forced-`__finish__` termination
  fights streamed-prose UX and imports the failure mode the salvage
  layers exist to fix; permission/pending/plugin hooks would mean
  fighting the framework; LiteLLM's dependency tree and callback seams
  are unnecessary when every target endpoint speaks OpenAI-compatible
  and our own httpx client gets usage/reasoning natively. Also not
  taken from model_bench: client-supplied transcript history (loses tool
  pairs), global mutable pending/log state, regex error classification
  as the primary mechanism (typed provider errors instead), undeclared
  direct dependencies, and ungated immediate writes.
- **ADR-0002 (Sema4.ai Action Server) as core runtime**: not adopted (see
  D7, §11 — kept under research; RPA as a plugin type, not core). It adds a
  second runtime + RCC/conda packaging to solve isolation/observability that
  this spec gets from the existing worker, job queue, audit service and a
  small plugin host (§7). What is kept from the old integration is the
  pattern: openapi.json → tool definitions, write-gating external actions
  by default, and a never-break-chat discovery guard (§7.3). The two working
  parse actions migrate as first-party RPA plugins (§7.7). Needs a new ADR
  either way (working rule 2).

## 3. Architecture overview

New domain package `backend/app/domains/assistant/`, following existing
domain conventions (routes / schemas / service / models, tests in
`backend/app/tests/assistant/`):

```
backend/app/domains/assistant/
  routes.py        POST /assistant/chat (SSE), conversations, confirmations,
                   plugin admin, provider settings (admin)
  schemas.py       Pydantic request/response + SSE event models
  engine.py        tool-calling loop, loop detection, budgets
  provider.py      OpenAI-compatible streaming client (httpx)
  tools/           built-in tool registry + handlers (per domain)
  plugins/         manifest schema, loader, host client, permission checks
  models.py        conversation, message, pending_action, plugin_install,
                   assistant_audit (or reuse platform audit)
  prompts.py       system prompt assembly (glossary, page context)
```

Flow: React panel → `POST /api/v1/assistant/chat` (session cookie,
`assistant:use`) → engine streams from provider, executes tool calls
server-side under the **actor's** permissions, streams SSE events back.
Write tools never execute directly: they create a `pending_action` row; the
user confirms in the UI; confirmation executes through the normal domain
use-case (X-12: one write path) with idempotency key = pending_action id.

Plugins run **out of process** (§7) and call back into a scoped internal API
with a per-install token; they never touch the DB.

**Engine responsibilities** (ported from the old loop where proven):
stream text tokens to the client immediately while accumulating tool-call
fragments to stream end; execute tool batches with the mixed-batch,
loop-detection and forced-summary semantics of §5/§6; run synchronous tool
handlers (sync SQLAlchemy) in a threadpool so the async SSE stream never
blocks; emit periodic SSE **heartbeat** events during long provider/tool/
plugin calls so proxies don't kill idle streams (the old code had none and
relied on `X-Accel-Buffering: no` — send both); sanitise links in model
text (§5); enforce iteration/token/time budgets; and use **one** loop
implementation for both fresh turns and confirmation-resumed turns (§6) —
the old code duplicated the loop for confirmations, and the copies drifted.
The engine also owns the **recovery ladder** and **cancellation**
(ported from model_bench, §4/§5): salvage-before-retry, blank-answer
detection, at most one hinted retry, all flagged in audit/UI and never
silent; a cancellation registry keyed by turn id so Stop (or client
disconnect) propagates through the provider client and actually aborts
generation — and billing — server-side. Per-turn **step trace** (tool
calls, latencies, recovery events, redacted args) is recorded for the
admin/debug trace view (§8).

### 3.1 New runtime dependency

`httpx>=0.28,<1` promoted to runtime deps (already the dev HTTP client
family; async streaming client for provider + plugin host calls). No vendor
LLM SDK — the OpenAI-compatible wire format is the abstraction. Manifest
parsing: use stdlib `tomllib` (plugin.toml) to avoid a YAML dependency, or
JSON manifest. **Decision D1 (§11).**

### 3.2 Framework decision: hand-written loop, no acorn/LiteLLM

Recorded to pre-empt re-litigation (ADR fodder, Phase 0). acorn (MIT,
async, Pydantic I/O) demonstrably runs small models through tool loops,
but small models are below this spec's capability floor (§4) anyway, and: its forced structured `__finish__` termination makes plain-text
answers a failure mode requiring salvage apparatus, whereas this spec
terminates on "no tool calls" and treats streamed prose as success; it
owns the loop where we need hooks it doesn't expose (per-tool
permission intersection, mixed read/write batches, pending-action
creation mid-loop, confirm-resumes-conversation, runtime plugin tool
discovery, fingerprint loop detection, forced summary turn, per-step
audit) — model_bench already reaches into acorn privates and
monkeypatches LiteLLM; and a young framework (0.8 was a breaking
async-first change) plus LiteLLM is heavy surface for self-hosting
owners. LiteLLM likewise: one OpenAI-compatible httpx client is
deliberately narrower. Revisit only if a must-have provider doesn't
speak OpenAI-compatible. Adopting acorn would not shorten Phase 1.

## 4. Provider layer (BYO expert)

One client speaking `POST {base_url}/chat/completions` with `tools`,
`tool_choice: auto`, streaming. That covers OpenRouter, DeepSeek, MiMo, GLM,
OpenAI, and Ollama (`http://localhost:11434/v1`, key optional) — Ollama's
OpenAI-compatible endpoint supports tool calling for capable models.

**Model floor (Matt, 2026-12-21).** Small models should not be used: a
model that needs salvage machinery to answer is the wrong model for a
distributor's assistant. Recommended: **DeepSeek V4.1 Flash** or **Muse
Ember 1.1** via OpenCode/OpenRouter — cheap, fast, reliable at tool
calling. Setup docs cover OpenRouter and OpenCode first (D6). Local
Ollama only with a model in the same capability class; 1–2B-class local
models are explicitly not recommended and not a design target. The
recovery ladder (§5) stays as belt-and-braces for occasional
non-compliance from a capable model, not as life support for a weak one.
Docs ship a short **documented-models list** (the recommended models,
with per-model profiles below) rather than promising any model works.

Config follows the house style — env-first, feature off by default:

```
WAREHOUSE2_ASSISTANT_ENABLED=false
WAREHOUSE2_ASSISTANT_BASE_URL=https://openrouter.ai/api/v1
WAREHOUSE2_ASSISTANT_API_KEY=            # SecretStr
WAREHOUSE2_ASSISTANT_MODEL=deepseek/deepseek-chat   # example only
WAREHOUSE2_ASSISTANT_MAX_TOOL_ITERATIONS=8
WAREHOUSE2_ASSISTANT_REQUEST_TIMEOUT_SECONDS=120
WAREHOUSE2_ASSISTANT_RATE_LIMIT_PER_MINUTE=15
WAREHOUSE2_ASSISTANT_DAILY_TOKEN_BUDGET=0   # 0 = unlimited; per-user later
```

Validators mirror `config.py` habits: if enabled and base URL is not
loopback/private, API key required; model required; timeouts bounded.
Disabled or unconfigured → endpoints return `NOT_CONFIGURED` (same graceful
pattern as the query writer), UI hides the panel. Keyless local endpoints
must actually work: `is_configured` must not require a key for
loopback/private base URLs (the old code required one, silently breaking
the claimed Ollama/local support).

Admin UI may *override* model/base URL/key at runtime for non-technical
owners: stored in a settings table, key encrypted with the existing
`FieldCipher` (Fernet, `core/field_crypto.py`), never returned by any API
(masked `••••1234`), change requires `assistant:admin` + re-authentication
(`require_reauthentication`, as identity administration does). Env wins over
DB if both set; UI shows which source is active. **Decision D2** — env-only
for MVP is simpler and safer; DB override is the SME-friendly option.

**Provider resilience** (cheap models and cheap endpoints are messy; the
client is defensive by design, porting the old retry policy and fixing its
failure modes):

- **Retry policy**: up to 3 attempts on 429/500/502/503 and on
  timeout/connect errors, exponential backoff honouring `Retry-After`
  (capped at 10s).
- **Mid-stream failure**: retry only if nothing has been yielded to the
  client yet. Once text/tool events have streamed, a dropped stream is
  surfaced as an SSE error event with what was already shown left intact —
  never replay from scratch (the old code duplicated already-yielded text).
- **Malformed tool-args JSON**: never silently drop the call (old
  behaviour). Feed a structured tool error back to the model naming the
  tool and the parse failure, so it can self-repair on the next iteration;
  count it against the iteration budget so a model that cannot emit valid
  JSON terminates via the forced summary turn (§5).
- **No-arg tools**: a tool call with empty/absent `arguments` is valid and
  must execute (e.g. `get_quick_stats`); schemas may declare
  `properties: {}`. The old provider dropped these, so no-arg tools could
  never fire.
- **`[DONE]`-less streams**: some OpenAI-compatible servers end the stream
  without a `[DONE]` sentinel; treat clean EOF as stream end and finalise
  accumulated tool calls the same way.
- **Usage capture**: record provider `usage` (prompt/completion tokens)
  when present, for the daily budget and audit (§9); absence is not an
  error. Also record **TTFT, tokens/sec and LLM-call count per turn**
  (ported from model_bench stats), aggregated across retries/steps:
  `llm_calls > 1` is the visible cost of recovery — a model needing it
  often is below the floor (§4). Our own client gets these natively (first-chunk
  time, usage in stream) — no callback seam needed.
- **Blank answers are failures** (ported): a schema-valid but empty
  reply (reasoning ate the token budget) is treated as a failed turn
  entering the recovery ladder (§5), never presented as success.
- **Length-truncation diagnosis** (ported): if completion tokens hit
  the max-output cap, rewrite the error in plain language ("cut off
  mid-tool-call; raise max tokens or ask for smaller output"). Our own
  output cap makes this more likely, not less — name it.
- **Local-endpoint errors named plainly**: "model not loaded" and
  connection-refused on loopback endpoints get specific, actionable
  messages. The product does not manage the owner's model server (no
  LM Studio load/unload integration); test-connection below is the
  diagnostic surface.
- **Per-model sampling/quirks profiles** (ported): the documented-models
  list carries temperature/top_p/max_tokens/thinking quirks per model
  (e.g. `reasoning_effort: "none"` as the only accepted disable value
  on some servers), applied automatically when the configured model
  matches. BYO-expert owners won't tune these themselves.
- **Test-connection**: keep the old system's test-connection affordance
  from MVP — an admin-only check against the configured endpoint
  (`/models` or a 1-token completion) reporting reachability, auth and
  tool-calling support, without exposing the key. This is a read-only
  diagnostic over the env config; it does not change D2 (env-only config
  for MVP, UI override in phase 3).

Cost guardrails: per-request iteration cap, max output tokens, per-user rate
limit (DB-backed or in-process token bucket keyed by user — single-process
API assumption documented), optional daily token budget using provider
`usage` in responses, surfaced in admin UI. Tool-calling quality varies below the floor; the documented-models list
above is the supported set, not a promise that any model works.

Data-egress honesty: admin settings screen states plainly where prompts go
(endpoint host), and the panel shows a small "cloud model" / "local model"
indicator. Local Ollama (capable model, per floor) = nothing leaves the
box; say so, it's a selling point.

## 5. Built-in tools

Tools are Python handlers in-process, each declaring: name, description,
JSON-schema parameters (generated from a Pydantic model), required
permission scope(s), read/write class. The engine only offers tools the
actor's permissions allow, and re-checks at execution (defence in depth;
also honours `ActorContext.location_scope`).

Seed set remapped from the old DD-002 catalogue onto current domains
(read-only unless marked):

| Tool | Backed by | Permission |
|---|---|---|
| `search_products/customers/suppliers` | catalog/partners services | `catalog:product:view` / `partners:*:view` |
| `get_stock_levels`, `get_low_stock_items` | inventory + warehouse | `inventory:view` |
| `get_product_info` | catalog + inventory + pricing | `catalog:product:view` |
| `get_sales_orders`, `get_order_by_number`, `get_customer_orders` | sales/orders | `sales:order:view` |
| `get_order_fulfilment_status` | sales/fulfilment allocation | `sales:allocation:view` |
| `get_backorder_summary` | sales + inventory | `sales:view` |
| `get_purchase_orders`, `get_supplier_performance` | purchasing | `purchasing:view` |
| `get_customer_purchase_history`, `get_sales_trends` | reporting views | `reports:query:run` (see below) |
| `get_customer_margin_report`, `get_purchase_spend_by_supplier` | reporting views | finance/reporting scope — **D3** |
| `get_reorder_suggestions` | planning (feature 18) | planning view scope |
| `get_quick_stats` | reporting/dashboard | `dashboard:view` |
| `get_inventory_health` | inventory + warehouse | `inventory:view` |
| `get_slow_moving_inventory` | inventory + sales history | `inventory:view` |
| `get_customer_recommended_items` | sales history + catalog | `sales:view` |
| `get_planned_pos` | planning (feature 18) | planning view scope |
| `get_transaction_history` | inventory movements | `inventory:view` |
| `search_all` | catalog/partners/sales search | intersection — only entity types the actor may view |
| `create_draft_purchase_order` ✎ | planning planned POs / purchasing | `purchasing:order:create` |
| `create_draft_sales_order` ✎ | sales/orders (status 10 Planned) | `sales:order:create` |

✎ = write tool → pending-action confirmation (§6), draft status only.
The last six read tools are restored from the old working catalogue
(amendment): they were proven useful in the old assistant and the original
seed list dropped them. Tool descriptions carry usage guidance, as the old
ones did ("use `search_products` first if the user gives a name") — cheap
models need it. Server-side caps clamp any model-supplied `limit`; results
are size-capped regardless of what the model asks for.

**Search behaviour**: `search_*` and `search_all` use **auto-broaden**
(ported): if an over-specific query matches nothing, progressively drop
words until something matches, and mark the result as broadened so the
model can tell the user. **TTL cache**: hot read tools may cache results
for ~30s (ported), keyed by tool + args fingerprint + actor + location
scope — never across actors, never for write tools or pending actions, and
never serving a result the actor's current permissions wouldn't allow.

Analytical questions: rather than raw SQL (DD-002 stands), offer a
`run_report_query` tool that compiles through the **existing query-writer
builder** over the 11 approved `reporting_*` views, executed under the
read-only reporting role with its caps/timeout/audit. The model picks a view
+ filters from a schema summary; it never writes SQL. This reuses feature
22's safety story wholesale. Raw-SQL mode is **not** exposed to the model.

Tool results: compact JSON, Decimal-as-string (house rule), hard size cap
with explicit `truncated: true` marker (chat_findings #8), structured
errors (`{error: {code, message}}`) the model can recover from — including
unknown-tool and handler-exception cases, fed back to the model rather
than failing the turn.

**Loop detection** (ported fingerprint logic, replacing stop-on-repeat):
fingerprint each call as `(tool, args-fingerprint)`. Within a batch,
dedupe to first occurrences and continue — batch duplicates from cheap
models are normal, and a repeated call after state has changed can be
legitimate. Three identical calls consecutively, or ABAB alternation
between two fingerprints, is a loop. On a true loop, or when the iteration
cap is reached, do not dead-end with an error (old behaviour): make one
**forced summary turn** — a final provider call with tools disabled
(`tool_choice: none`) instructing the model to summarise what it found,
state plainly what it could not complete, and ask for direction. Only if
that call itself fails does the user get an error event.

**Recovery ladder** (ported from model_bench, ordering matters):
when a turn fails to finish cleanly — blank answer (§4), plain-text
answer where a tool/structured result was expected, double-encoded
JSON (`{"response": "..."}` as the field value, unwrapped and
flagged), or iteration cap — **salvage before retrying**: reuse the
model's last usable plain-text answer first (measured saving in
model_bench: 6→3 LLM calls per turn on a non-compliant model), then at
most **one hinted retry** with a concrete corrective hint appended,
then last-resort salvage. Every recovery is flagged in the response,
audit and UI badge — never silent. Error classification uses typed
provider errors from our own client, not regex over exception text
(model_bench's bench-grade approach, not ported). This sits alongside
malformed-args self-repair (§4) and the forced summary turn above:
salvage what exists, hint once, summarise honestly, error last.

**Tool subsetting by intent** (adapted from model_bench auto-enable):
offering all permitted tools every turn (~25 + plugins) is prompt
bloat and wrong-tool risk even on capable cheap models. Subset by page context and
message intent, with a **false-negative-safe default** — ambiguous
messages get all permitted read tools; missing a needed tool is the
expensive failure. Write tools are offered only on explicit change
intent (§6 review-only gate). Subsetting may defer to Phase 3 (§10).

**Honesty guard** (ported): when a capability is unavailable — plugin
disabled/unhealthy, permission missing, tools subsetted away — the
system prompt carries a concrete good/bad example against claiming the
action was done or the tool was used. Concrete examples over abstract
prohibitions, throughout prompt design; likewise "never claim to have
used a tool you did not call", minimal structured-output schemas
(cheap models fail complex JSON), and history-before-question ordering
in prompt assembly (recency bias: models re-emit previous answers when
the new message comes first).

**Write-tool rationale** (adapted): write tools declare a required
`rationale` argument — the model commits to why — rendered on the
confirmation card (§6) alongside the server-rendered summary.

**Forgiving code lookup** (adapted): exact-code lookups (SKU, customer,
supplier codes) resolve case-insensitively and canonicalise in the
result, extending auto-broaden's forgiveness — models mangle case.

**Link sanitising** (ported): models invent absolute URLs. Strip domains
from markdown links in streamed text, keep only relative links to known
app routes, and validate entity links against real routes/ids before
rendering them as links; anything else renders as plain text.

Glossary: adapt `docs/03-integrations/chatbot/WAREHOUSE_GLOSSARY.md` into
the system prompt, updated to current vocabulary (status codes 10–99, WAC,
FEFO/FIFO) — and fail loudly in tests if the glossary file is missing,
rather than silently prompting without it (the old engine swallowed
`FileNotFound` and loaded an empty glossary).

## 6. Confirmation gate (pending actions)

Carries DD-003 forward, fixing its known flaw (in-memory `pending.py`):

- Write tool call → validate args (Pydantic), check permission, create
  `pending_action` row: actor, conversation, tool name, args JSON,
  human-readable summary (rendered server-side from args, not by the model),
  status `PENDING`, `expires_at` = now + 30 min (configurable), idempotency
  key. Summaries are **enriched server-side** (ported): product, supplier,
  customer and warehouse codes are resolved to names, with quantities and
  totals, so the card shows what will actually happen — never a raw args
  dict (the old card showed enriched args but still as a dict).
- **Mixed read/write batches** (ported, old issue36): when one model turn
  contains both, the reads execute immediately and their results go back
  to the model and the UI; the writes pend. Reads are never discarded
  because a write rode along. Pending writes still get a tool-result
  message ("awaiting confirmation") so the assistant/tool message pair in
  history is always complete (§8).
- **Multiple pendings**: a user/conversation may hold several pending
  actions at once (several writes in one batch, or across turns).
  Confirmation is per-action; a new write batch does not invalidate or
  overwrite earlier pendings (the old single-slot in-memory store silently
  replaced them). Each expires on its own TTL.
- SSE event `confirmation_required` with the summary; UI renders an
  approve/reject card. The model is told the action is awaiting confirmation
  and must not claim it happened.
- `POST /assistant/pending/{id}/confirm` (same actor only, `assistant:use`
  + the tool's own permission re-checked) executes via the domain use-case,
  marks `EXECUTED` with resulting entity id; reject → `REJECTED`; expiry
  swept lazily + by worker. Double-confirm is idempotent (same key).
  Confirmation is the explicit approve press on the card; typed "yes" in
  chat (old behaviour) does not confirm anything.
- **Confirm resumes the conversation** (ported UX, fixed engineering):
  the outcome is appended to the conversation as a tool/system result and
  the engine re-enters the same loop (§3) as a resumed SSE stream, so the
  model narrates what was created and can chain next steps — including a
  further confirmation round. Rejection and expiry are fed back the same
  way. The assistant must never be left not knowing the outcome, and must
  not claim success before the confirm result exists.
- **Diff-style summaries and supersede semantics** (ported from
  model_bench staged writes): where a draft modifies existing state,
  the card shows before/after values, not just the new state. If the
  model stages the same entity draft again while one is pending, the
  new pending **supersedes** the old (old marked `SUPERSEDED`, audited,
  `replaced_previous` surfaced on the card) rather than silently
  accumulating duplicates — distinct entities still pend independently
  (multiple pendings above).
- **Review-only intent gate** (adapted): analysis questions ("review
  our margins", "what should we reorder?") must not stage drafts until
  the user agrees. Enforced by tool-offering (write tools only on
  explicit change intent, §5) plus a pending-creation check; the model
  is instructed to propose and ask first. The policy is spec-level;
  model_bench's regex intent detection is not ported as-is.
- Draft-only is structural: write tools map only to create-draft use cases.
  Posting/approving stays in the normal UI with its existing approval
  thresholds/segregation (ADR-0029) untouched.
- Every step audited via `AuditService` (`assistant.pending_created /
  confirmed / rejected / expired`, privileged=false; plugin-originated
  actions record plugin id in reason/entity fields).

### 6.1 Approvals inbox — second HITL pattern

In-chat confirmation is for the person chatting, now. The old system had a
second, complementary pattern (amendment): a persistent **approvals card**
in an inbox, for document-ingestion flows where the person who pastes the
input is not necessarily the person who approves — clerk pastes a supplier
PO, manager approves the draft sales order later. It is the same
`pending_action` machinery with a `surface` of `inbox` instead of `chat`:
card carries summary (enriched as above), source (plugin/tool, originating
actor), severity, status (`PENDING`/`EXECUTED`/`REJECTED`/`EXPIRED`/
`FAILED` with reason + retry), idempotency key, and visibility scoped by
the tool's permission so only users who could perform the action can
approve it — the approver need not be the originator, and both identities
are audited. Draft-only still holds: approval creates the draft; posting
stays in the normal UI. Plugin write tools (§7) may declare which surface
they use; ingestion/RPA plugins (§7.7) default to the inbox.

## 7. Community plugins (hard requirement)

### 7.1 Package and manifest

A plugin is a folder (or `.zip` of one) installed into
`WAREHOUSE2_ASSISTANT_PLUGIN_ROOT` (default `data/plugins`, mirroring
`attachment_root`):

```
supplier-price-check/
  plugin.toml          # manifest
  main.py              # entry point (or any executable)
  README.md
  requirements.txt     # optional, installed into plugin venv at install
```

```toml
[plugin]
id = "supplier-price-check"        # slug, unique, immutable
name = "Supplier Price Check"
version = "1.2.0"                  # semver
author = "Jane Distributor"
description = "Checks live prices on supplier portals."
api_version = "1"                  # plugin API contract (§7.5)
entrypoint = "python main.py"

[[tools]]
name = "check_supplier_price"
description = "Look up current price/availability for a SKU at a supplier."
write = false
[tools.parameters]                  # JSON Schema, as offered to the model
type = "object"
required = ["sku", "supplier_code"]
[tools.parameters.properties.sku]
type = "string"

[permissions]
scopes = ["catalog:product:view", "partners:supplier:view"]
network = ["*.example-supplier.co.uk"]   # declared egress hosts, or []
secrets = ["SUPPLIER_PORTAL_PASSWORD"]   # names only; values set by admin
```

### 7.2 Install and approval

- Admin uploads zip or drops folder, then **installs** in UI
  (`assistant:plugins:manage` + re-authentication): manifest validated
  (schema, slug, api_version compat, tool-name collisions with core/other
  plugins → namespaced as `plugin_id.tool_name` to the model), declared
  permissions/secrets/network shown verbatim for approval.
- On approval: `plugin_install` row (manifest snapshot + hash, approved
  scopes, enabled flag, installed_by/at), per-install API token generated
  (stored hashed), plugin venv created if `requirements.txt` present
  (worker job, `202 + /jobs` pattern), secrets entered by admin and stored
  FieldCipher-encrypted.
- Disable/uninstall is one click and immediate; uninstall keeps audit
  history. Upgrades re-show permission diffs; **new scopes/network/secrets
  require re-approval**, otherwise auto-apply.

### 7.3 Execution sandbox

Out-of-process, always — including first-party plugins, so the contract is
honest:

- Plugin host spawns the entrypoint per invocation (MVP) with: scrubbed
  environment (only declared secrets + token + callback URL), cwd = plugin
  dir, CPU/wall-clock timeout (default 30s), output size cap, no DB
  credentials anywhere in env.
- Protocol: JSON over stdin/stdout (MVP; simplest, language-agnostic).
  Host sends `{tool, arguments, actor: {login, permissions}, context}`;
  plugin returns `{result: ...}` or `{error: {...}}`. Long-running/async
  plugin jobs via worker are a phase-2 extension.
- **HTTP plugins via openapi→tools** (ported pattern): a plugin may instead
  be an HTTP service declaring an OpenAPI document (bundled `openapi.json`
  or a declared URL). The host converts operations to tool definitions —
  as the old `sema4_client.py` did — namespaced `plugin_id.tool_name`,
  with parameter schemas validated and capped before being offered to the
  model. External actions are **write-gated by default**: an operation is
  treated as a write (pending-action gate, §6) unless the manifest marks
  it read-only and the admin approves that classification at install.
  Invocation goes through the same permission intersection and audit as
  subprocess plugins; the service gets the per-install token, never DB
  credentials.
- **Never-break-chat discovery guard** (ported): plugin discovery —
  manifest load, venv check, openapi fetch — runs with a short timeout and
  never raises into chat startup. A plugin that fails discovery is
  omitted from the offered tools, marked unhealthy in plugin admin with
  the reason, and chat proceeds without it. A plugin that dies at call
  time returns a structured tool error the model can recover from.
- Callback API: plugin may call `POST /api/v1/assistant/plugin-api/tools/{name}`
  (internal, token auth) to invoke **core read tools** it declared scopes
  for — e.g. resolve SKU → product before checking a portal. Token is
  scoped to the install's approved scopes **intersected with the calling
  user's permissions**; a plugin can never see more than the user who
  triggered it. Write tools are not callable via callback in v1; a plugin
  write tool goes through the same pending-action gate as core writes, with
  execution calling the plugin's `execute` handler only after user confirm.
- Network egress: declared hosts are documentation + approval surface in
  MVP; hard enforcement (proxy/firewall) is phase 3 — spec must not claim
  sandboxing it doesn't do. Process isolation + no credentials + scoped
  callback is the real boundary; a malicious plugin still runs code as the
  service user, so install approval UI says so plainly and registry
  signing/review (§7.6) is the mitigation path. Container-per-plugin is
  **Decision D4** (note: dev env is no-Docker per CONTEXT.md; deployment
  pack uses Docker — plugin host must work in both).

### 7.4 Permission model

New scopes in `identity/policy.py` catalogue (seeded like the rest):
`assistant:use`, `assistant:admin` (provider settings),
`assistant:plugins:view`, `assistant:plugins:manage`. Tool-level access
reuses existing domain scopes — no parallel permission universe. Plugin
declared scopes must exist in the catalogue; unknown scope = install
refused. Break-glass actors: assistant usable, plugin/provider admin barred
(same pattern as `require_identity_administration`).

### 7.5 Versioned contract

`api_version` integer in manifest; core supports current + previous.
Breaking changes bump it; loader refuses incompatible plugins with a clear
admin-visible reason. Tool JSON-schema, stdin/stdout protocol, callback API
and manifest schema are the contract — documented in
`docs/03-integrations/assistant/plugin-author-guide.md` with a template
plugin in-repo (`examples/plugins/hello-stock/`).

### 7.6 Registry (later phase)

Phase 3: community index = a public GitHub repo (`warehouse2-plugins`)
with `index.json` (id, repo, versions, manifest hash, author); admin UI
browses/searches it and installs by fetching the release zip, verifying
hash, then the same approval flow. Optional signing (minisign) and a
"reviewed" badge once volume justifies it. No in-app payments; plugins are
free/open by community norm.

### 7.7 First-party example plugins (ship with the feature)

1. **supplier-price-check** — given SKU + supplier, fetches price/availability
   from a supplier portal/API (declared network + secret), compares with
   last PO cost via callback tool. Demonstrates network + secrets.
2. **delivery-tracking** — given shipment/order number, queries courier APIs
   (DPD/Royal Mail style) for status; read-only, no secrets for public
   tracking endpoints. Demonstrates pure external read.
3. **reorder-advisor** — wraps planning suggestions with supplier lead-time
   and minimum-order logic, proposes a draft PO (write tool → confirmation
   gate). Demonstrates plugin write path. (If core `get_reorder_suggestions`
   covers it, this becomes the template plugin instead.)
4. **RPA parse plugins (migrated from the old Sema4 actions)** —
   `create_sales_order_from_po_text` and `create_stock_adjust_from_text`
   are working code in the old repo, not greenfield: they parse free text
   (pasted PO, stock-adjust note), resolve products/customers/locations
   via the callback API, and propose a draft. They migrate as first-party
   RPA plugins in the subprocess host (RPA Framework libraries where UI
   automation of an external system is genuinely needed, per D7), with
   two upgrades on the old design: the `DRAFT_READY: {json}` /
   `VALIDATION_FAILED: reason` string protocol becomes a validated
   structured result, and the proposal lands as an approvals-inbox card
   (§6.1) by default, as the old `rpa_flow.py` did. No Sema4 Action Server
   runtime is required; an owner who already runs one can expose it as an
   HTTP plugin via the openapi→tools route above.

## 8. Frontend

- Slide-out panel from the app shell (`components/layout/app-shell.tsx` /
  topbar button, lucide icon), available on all `_app` routes when
  `assistant:use` and feature configured; hidden otherwise (capability
  endpoint `GET /assistant/capabilities`).
- `frontend/src/features/assistant/`: panel, message list, SSE client
  (fetch + ReadableStream — EventSource can't POST or send the cookie
  flow cleanly; parse `text/event-stream` manually), confirmation cards,
  suggestion chips, export-to-markdown (DD-010).
- Page context: TanStack Router route + params (entity type/id where the
  route declares it) sent with each message (DD-008, modernised).
  **Validated server-side**: the entity is loaded and checked against the
  actor's permissions and location scope, and name/status in the prompt
  are derived from the loaded record, never trusted from the client; an
  entity the actor cannot see is omitted from context entirely.
- History: server-side conversations (per user, list/resume/delete) —
  supersedes sessionStorage-only; panel keeps last conversation open across
  navigation. Retention configurable; delete is hard delete of messages
  (audit events remain). **Server-held history is a security property**,
  not just a convenience: the client sends only the new message, the
  conversation id and the page reference — it cannot supply or fabricate
  prior turns or tool results (the old server trusted client-sent history,
  including invented tool results). Only the server appends tool messages.
- **History windowing** (amendment): the prompt window is built from
  complete turns, **pair-aware** — an assistant `tool_calls` message and
  its `tool` results are kept or dropped together, never orphaned or
  split (several providers 400 on orphaned tool messages; the old code
  truncated naively to the last 30). Dropping older turns inserts an
  explicit truncation marker so the model knows context is missing rather
  than silently losing it; tool results truncated for the prompt carry
  the same explicit marker with original size (chat_findings #8, still
  open in the old code) — never silent truncation.
- **Stop button** (ported): cancels the turn server-side via the
  cancellation registry (§3) — generation actually stops at the
  provider, not just in the UI; client disconnect cancels the same
  way. Essential on slow local models.
- **Recovery visibility** (ported): salvaged/recovered answers carry a
  badge; admin/debug shows the per-turn step trace (redacted args,
  tool latencies, recovery events) and a stats line (TTFT, tok/s,
  LLM-call count) — admin surface, not end-user UI clutter.
- Confirmation cards support several pendings at once (§6), and the
  approvals inbox (§6.1) has its own list/detail UI for approvers;
  suggestion chips are per-page (ported), export-to-markdown kept
  (DD-010). SSE client handles heartbeat events (§3) and resumed streams
  after confirmation (§6).
- Admin screens under existing identity/settings area: provider settings
  (masked key, test-connection button → provider `/models` or 1-token
  completion — available from MVP against the env config, §4), plugin
  list/install/approve/enable/disable with per-plugin health from the
  discovery guard (§7.3), usage/budget.
- Types from generated `schema.d.ts` as usual (`npm run gen:client`);
  SSE event types hand-typed in the feature (OpenAPI can't express them).

## 9. Security

- **Prompt injection**: tool results and plugin output are data, never
  instructions — system prompt says so, results are fenced/structured JSON,
  and the structural defences matter more than the prompt: draft-only
  writes, human confirmation with server-rendered summary, permission
  intersection, no raw SQL, no secrets in context. A poisoned supplier
  portal page can at worst propose a draft PO the user reads before
  approving. Document/customer text fields (notes, names) treated the same.
- **Permission scoping**: tools offered ∩ actor permissions ∩ (plugin
  approved scopes); re-checked at execution and at confirmation; location
  scope honoured by core tools.
- **Secrets**: provider key + plugin secrets FieldCipher-encrypted at rest,
  never in prompts/logs/API responses; plugin env scrubbed; token hashed;
  key rotation = re-enter in admin UI.
- **Audit**: every chat turn (actor, model, tool calls with args hash,
  pending actions, confirmations, plugin invocations, provider errors,
  token usage) via `AuditService` + conversation/message tables. Message
  content retention is an admin setting (default: store; privacy-conscious
  owners can set metadata-only). **No raw tool args in logs** — application
  logs/stderr carry tool name, args hash, actor, duration and status only
  (the old engine printed full args to stderr; that is PII in log files).
  The same applies to provider request/response bodies and plugin output.
- **Prompt-size budget**: glossary + business rules + history window +
  tool results is a large prompt every turn, and cheap models have smaller
  windows. Measure and budget system-prompt size; do not inject a full
  auto-generated DB schema summary (the old engine did — it bloats every
  turn and invites SQL-ish reasoning; tools already describe the data, and
  `run_report_query` gets its own bounded view-schema summary, §5). Keep
  the business-rules section of the old schema summary. When the budget is
  exceeded, degrade by the pair-aware windowing/truncation markers of §8,
  never by silently dropping tool definitions or the confirmation rules.
- **Reasoning content policy**: providers return reasoning deltas
  under varying field names (`reasoning_content` vs `reasoning`);
  with our own client this is stream parsing, no monkeypatching.
  Default: **discard** — not displayed, not stored, not audited beyond
  token counts. Displaying/storing thinking is a later explicit
  decision (privacy + audit weight), not an accident of capture.
- **Read-turn integrity assertion** (adapted from model_bench canary):
  tests assert a read-only turn mutates nothing — no pending_action,
  no entity change outside the confirmation path; optionally a runtime
  audit check. Turns must never write.
- **Conformance test harness**: tool calling is messier than
  the happy path (the old code needed URL sanitising, loop dedupe,
  auto-broaden and history tool-context fixes in production). Ship
  recorded-stream fixtures and tests for malformed tool-args JSON,
  no-arg calls, `[DONE]`-less streams, mid-stream drops after partial
  text, 429 with `Retry-After`, duplicate/ABAB tool batches, mixed
  read/write batches, invented links, oversized `limit`/results, and
  orphaned-history windowing. (No compare/eval runner and no
  tested-models admission gate — Matt, 2026-12-21; the documented-models
  list in §4 is maintained by hand.)
- **Abuse/cost**: rate limit, iteration cap, timeouts, output caps, daily
  budget, kill switch (`WAREHOUSE2_ASSISTANT_ENABLED=false` or admin
  toggle) that also disables plugin execution.
- **SSRF**: provider base URL and plugin callback are admin-controlled;
  validate URL scheme, warn on private-network endpoints in admin UI
  (Ollama legitimately lives there — warn, don't block).

## 10. Phased plan and rough sizing

Sizes are focused-dev days, assuming existing patterns are followed and
tests per house rule (every rule ID gets a test — assistant rules get an
`AST-` prefix in the canonical model first, per working rule 1).

| Phase | Scope | Size |
|---|---|---|
| 0 | ADR on ADR-0002/Sema4 position (D7) + canonical-model rules (`AST-01…`), glossary refresh, old-loop port checklist from Appendix A | 1–2d |
| 1 MVP | Provider client with resilience (§4: retry, mid-stream, malformed-args self-repair, no-arg, `[DONE]`-less, blank-answer detection, length-truncation diagnosis, per-model profiles, TTFT/tok-s/LLM-call stats) + config + capabilities + test-connection; engine loop with fingerprint dedupe/ABAB, forced summary turn, recovery ladder (§5), link sanitising, heartbeat, threadpool tool execution, stop/cancel registry, step trace; restored read catalogue (§5) with auto-broaden + TTL cache; SSE chat endpoint; panel UI with Stop button, recovery badge, per-page suggestions/validated page context; server-side conversations with pair-aware windowing; audit (no raw args in logs); rate limit; conformance harness (§9). Tool subsetting may defer to Phase 3 | 10–14d (plan upper half: recovery/stats/cancel add ~1–2d but de-risk provider conformance already budgeted) |
| 2 Writes | Pending actions (mixed batches, multiple pendings, enriched + diff-style summaries, supersede semantics, review-only intent gate, write-tool rationale, confirm-resumes-conversation) + confirmation UI; approvals-inbox surface on the same machinery (§6.1); draft PO + draft sales order tools; `run_report_query` tool over query-writer builder | 5–7d (unchanged; additions ride on planned pending machinery) |
| 3 Plugins | Manifest/loader/host (subprocess JSON protocol + HTTP openapi→tools plugins, never-break-chat discovery guard), install/approve UI, callback API + tokens, secrets, example plugins ×3, migrated RPA parse plugins ×2 (§7.7), approvals-inbox UI, author guide + template, provider UI override (D2) | 12–18d |
| 4 Registry | Index repo + browse/install-by-hash UI, upgrade diffs, signing (optional) | 5–8d |
| Later | Async plugin jobs via worker, MCP exposure of tools, optional Sema4 Action Server adapter via HTTP plugin route, document Q&A, voice, per-user budgets | — |

Demo-instance note: assistant ships **disabled**; demo can enable with a
a recommended cheap model + tight budget, or local-only messaging. Plugin root and
provider key must be excluded from demo nightly-reset templates/secrets.

## 11. Open decisions for Matt

- **D1** Manifest format: **DECIDED 2026-12-21 — TOML** (Matt agreed
  with recommendation).
- **D2** Provider config: **DECIDED 2026-12-21 — env-only for MVP**,
  UI override in phase 3 alongside plugin admin (Matt agreed).
- **D3** Margin/finance tools: **DECIDED 2026-12-21 — permissions are
  registrable.** Catalogue is code-defined (`policy.py`) and seeded into
  the `permission` table; roles are user-created bundles. Plugins register
  namespaced permissions (`plugin:<name>:<action>`) at install, admin
  assigns them to roles like any other scope. Assistant margin/finance
  tools get their own registered scope(s) the same way.
- **D4** Plugin isolation level: subprocess-as-service-user (MVP, honest
  warning) vs container-per-plugin (stronger; conflicts with no-Docker dev
  rule, fine in deployment pack). Recommend subprocess MVP, container
  option in phase 4.
- **D5** Conversation retention default: store full transcripts vs
  metadata-only. Recommend store, admin-configurable, per-user delete.
- **D6** Default/example models to document: **DECIDED 2026-12-21 —
  DeepSeek V4.1 Flash or Muse Ember 1.1 via OpenCode/OpenRouter**;
  setup docs for OpenRouter and OpenCode first; small models not
  recommended (§4 floor).
- **D7** Supersede ADR-0002 (Sema4.ai) formally, or keep RPA as a separate
  future track? Recommend supersede; plugin host covers the use cases.

### Decisions recorded 2026-12-21 (Matt)
- D4: subprocess isolation.
- D5: retain last 50 conversations/sessions per user.
- D6: document setup instructions for OpenRouter and OpenCode to start.
- D7: Sema4.ai kept under research — does it make RPA easier?
  Findings: Sema4.ai = ex-Robocorp; Action Server exposes Python
  `@action` functions via OpenAPI/MCP; RPA Framework (open source)
  covers browser/Windows/Excel/Outlook/PDF automation; Control Room is
  the enterprise governance layer. For Warehouse², the plugin host
  covers API-level tools; Sema4/RPA Framework value is UI automation of
  external systems without APIs (supplier portals, legacy desktop apps)
  as a plugin type, not as core runtime. Recommendation: don't adopt as
  core; allow an "RPA plugin" pattern later using RPA Framework
  libraries inside the subprocess plugin host.

**D7 migration note (amendment, 2026-12-21).** The old-repo comparison
found the Sema4 side is working, integrated code — two consequential parse
actions, openapi→tools auto-registration, approvals cards — not just an
ADR. D7 therefore carries a migration obligation, not a greenfield
decision: `create_sales_order_from_po_text` and
`create_stock_adjust_from_text` become first-party RPA plugins (§7.7),
their string result protocol becomes structured/validated, their
approvals-card flow becomes the §6.1 inbox, and the openapi→tools +
never-break-chat patterns are kept in the plugin host (§7.3) whether or
not an Action Server is ever run again.

## Appendix A — Amendment log (2026-12-21)

Amended after `agent-loop-comparison.md` (2026-12-21), a comparison of the
working assistant in the old repo (`msbuk1/warehouse`: `app/chat/engine.py`,
`provider.py`, `pending.py`, `tools/`, `sema4_client.py`, `rpa_flow.py`,
`actions/rpa_wrapper.py`, `chat.js`, `chat_findings.md`) against this spec.
Decisions D1–D7 are unchanged in substance. Amendments, by comparison §5
priority:

1. Loop detection: fingerprint dedupe/3-repeat/ABAB + forced summary turn
   replaces stop-on-repeat (§5).
2. Mixed read/write batches, multiple pendings, confirm-resumes-
   conversation (§6).
3. Provider resilience: retry policy, mid-stream failure rule, malformed-
   args self-repair, no-arg tools, `[DONE]`-less streams, test-connection
   kept from MVP (§4).
4. Restored tool catalogue, auto-broaden search, TTL cache, link
   sanitising (§5).
5. Pair-aware history windowing, truncation markers, validated page
   context, server-history security property (§8).
6. Approvals inbox as second HITL pattern (§6.1); openapi→tools for HTTP
   plugins and never-break-chat discovery guard (§7.3).
7. Prompt-size budget, no raw tool args in logs, conformance test harness
   (§9); SSE heartbeat + threadpool tool execution (§3).
8. D7 migration note for the two working Sema4 parse actions (§7.7, §11).

Also folded in: old-repo/Sema4 reality (§2.2), enriched confirmation
summaries (§6), phase adjustments (§10).

Second amendment (same date) after `model-bench-reuse.md`, a reuse
analysis of `msbuk1/model_bench` (acorn + LiteLLM loop; Matt's recovery
layers around it). Decisions D1–D7 unchanged. Folded in: recovery
ladder, blank-answer detection, double-encoded JSON unwrap, hinted
retry — all flagged, never silent (§3, §5); length-truncation
plain-language diagnosis, per-model sampling/quirks profiles, named
local-endpoint errors, TTFT/tok-s/LLM-call stats (§4); tool subsetting
by intent, honesty guard, write-tool rationale, forgiving code lookup
(§5); diff-style summaries, supersede semantics, review-only intent
gate (§6); Stop/cancel, step trace, recovery badge (§3, §8);
reasoning-content discard policy, read-turn integrity assertion (§9);
Phase 1 upper-half planning (§10). Explicitly not taken, with
reasons (§2.2, §3.2): acorn as loop, LiteLLM as provider layer,
transcript history, global mutable state, regex error classification,
undeclared deps, ungated writes, LM Studio admin integration.

Third amendment (same date), Matt's decision: **no compare feature, no
small models.** Removed the dev-only eval/compare runner, the
tested-models admission gate and its 2–3d phase row (§9, §10).
Replaced tested-models framing with a documented-models list and a
minimum capability floor (§4): recommended DeepSeek V4.1 Flash or Muse
Ember 1.1 via OpenCode/OpenRouter, setup docs for OpenRouter and
OpenCode first (D6); 1–2B-class local models explicitly not
recommended; local Ollama only with a model in the recommended
capability class. Recovery ladder retained as belt-and-braces, not
life support for weak models; wording implying tuning for tiny models
adjusted (§2.2, §3.2, §5). D1–D7 otherwise unchanged.
