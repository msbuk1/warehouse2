# Warehouse² AI Assistant — Redesign Spec (BYO Expert + Community Plugins)

> **Status and precedence, 2026-12-29.** [Feature 48](<../../../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>) is the v1 build contract. It is specified but not implemented and wins every conflict with this document. This v6 document supplies only non-conflicting detail. Its phase plan is not the active build contract. Sema4/RPA remains deferred. Feature 48 requires one assistant ADR and canonical AST rules, not a new Sema4 decision.

Status: decisions D1-D7 recorded 2026-12-21; amended 2026-12-22 (v6: core tools collapsed to ~5 around one guarded query tool; local-model floor documented — see Appendix A) and 2026-12-21 after comparison against the working assistant in the old repo (`msbuk1/warehouse`), reuse analysis of `msbuk1/model_bench`, Matt's model-floor decision (no compare feature, no small models), and a detail expansion (diagrams, pseudocode, data model, API/SSE/error/config references, enumerated tests, research citations §2.3) — see Appendix A · Date: 2026-12-22 (v6) · Grounded in repo `msbuk1/warehouse2` @ `c9479f5` (2026-12-20)

## 1. Purpose and positioning

"Bring your own expert": an assistant inside Warehouse² that answers questions
over the live ledger and drafts actions, powered by a model the **owner**
chooses and pays for — a capable, cheap OpenAI-compatible model such as
DeepSeek V4.1 Flash or Muse Ember 1.1 via OpenCode/OpenRouter (§4 model
floor). Local models are supported for privacy/offline use at or above the
documented local floor (§4: Qwen3.5 9B minimum, MoE tier recommended);
small local models below that floor are explicitly not recommended. No bundled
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
| Reporting | Feature 21 reports + feature 22 query writer **built**: `domains/reporting/querywriter.py` — visual builder + guarded raw SELECT over approved `reporting_*` views, executed under a dedicated read-only DB role (`WAREHOUSE2_REPORTING_DATABASE_URL`), row caps, statement timeout, every attempt audited, results never stored. Permissions `reports:query:view/run/save/manage`. Frontend: `frontend/src/features/query-writer/` with CodeMirror SQL editor. |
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
- Tool catalogue *knowledge* (what questions users ask — the old 30 read
  tools + `create_draft_po`) as the requirements list, **not** as the tool
  shape: v6 collapses enquiry into one guarded query tool (§5).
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


### 2.3 External research evidence (added 2026-12-21)

Design choices below are not just house preference; each maps to published
evidence. Citations are to the sources as reported; figures are as
published by their authors.

| Finding | Evidence | Where it lands in this spec |
|---|---|---|
| **Silent tool failures cause fabrication.** Across 1,024 unusable payloads, `status:error` produced 0.0% dishonesty vs 45.3% for `status:ok` carrying corrupted/stale/empty data; a mandatory `retrieval_status: OK/FAILED` flag cut dishonesty from 14.10% to 0.87%. None of 9 audited frameworks defined post-failure behaviour. | Synthesis of primary sources, aithosllc.com/blog/why-ai-agent-tool-calling-and-retry-loops-fail (2026) | §5.1 status-flag envelope on **every** tool result; §9.3 error taxonomy; conformance cases F-01…F-04 |
| **Plausible-but-wrong payloads slip past self-checks.** Agents flagged 91.3% of explicit errors but only 58.8% of plausible wrong values; reasoning variants noticed *fewer* faults. | Same synthesis | Server-side validation/enrichment (§6), never rely on model self-check; structured errors fed back (§4) |
| **Novelty/progress monitors stop loops cheaply.** Halted 48/48 held-out scripted loops, 87–99.8% fewer tokens. | Same synthesis (harness livelock study) | §5.3 novelty monitor alongside fingerprint/ABAB |
| **Context compression causes loops.** DeLoop (Google, Oct 2026, arXiv:2610.19376): Qwen3-8B loop rate 29.0% full history → 57.3% under summarisation at 4k tokens, 64.7% at 2k; looping runs fail far more often (59.5% vs 33.4%). Loop defined as same canonicalised call + byte-identical observation repeated. | Chen & Singh, *DeLoop: Repeated Actions as Self-Supervision for Long-Horizon Agents* | §8 pair-aware windowing, no aggressive summarisation, last-50 retention (D5), explicit truncation markers; fingerprint definition in §5.3 |
| **Every feedback path needs an explicit bound.** Static analysis of 6,549 agent repos found 68 confirmed infinite agentic loops across 47 projects (91.9% precision); unbounded paths amplify one request into cost exhaustion and repeated side effects. | Hou et al., *When Agents Do Not Stop*, arXiv:2607.01641 (2026) | §5.4 bounds table: iterations, recovery budget, retries, plugin timeout, pending TTL, rate limit — every loop in the system enumerated with its bound |
| **Bounded, failure-aware recovery beats blind retry.** Self-healing orchestrator (monitor–detect–diagnose–recover–verify): 98.8% success vs 94.5% retry-only, 93.8% full replanning on 100 fault-injected tasks; verifier-guided recovery took silent failures to 0.0%. Largest gap at a single recovery attempt. | Babu & Agrawal, *Self-Healing Agentic Orchestrators* (2026) | §5.2 recovery ladder with per-turn recovery budget + verification step (§5.2.1) |
| **Tool design discipline.** Few focused tools beat many overlapping; short responses; error messages that say what to do next; tool descriptions are read every request, so load/subset deliberately. | Anthropic, *Writing effective tools for agents* (Sep 2025); harness-engineering literature 2025–26 | §5 core-tool collapse (~5 tools), subsetting of plugin tools, actionable structured errors |
| **MCP is the de facto tool-interop standard.** Major providers ship open harnesses; MCP is the common tool protocol. | Harness-engineering surveys (2026) | §7.3 MCP as a plugin transport option alongside subprocess JSON and HTTP/openapi |
| **Harness, not prompt, is the reliability layer.** Agent = model + harness; permissioning, context management, recovery and observability live in runtime code. | Anthropic/OpenAI harness-engineering posts (2025–26) | Whole spec: hand-written loop (§3.2), permission intersection (§7.4), step trace/audit (§3, §9) |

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
  tools/           core tool registry (~5 tools, §5) + query-view registry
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


### 3.0 System architecture diagram

```mermaid
flowchart LR
    subgraph Browser["Browser (React 19)"]
        Panel["Assistant panel<br/>SSE client, confirmation cards,<br/>suggestion chips, Stop button"]
        Admin["Admin screens<br/>provider, plugins, usage,<br/>approvals inbox"]
    end
    subgraph API["FastAPI app (single process)"]
        Routes["assistant/routes.py<br/>chat SSE, conversations,<br/>pending, plugin admin"]
        Engine["engine.py<br/>agent loop, loop detection,<br/>recovery ladder, budgets,<br/>cancellation registry"]
        Tools["tools/ core registry (~5)<br/>query/search/get-record/drafts"]
        Provider["provider.py<br/>OpenAI-compatible<br/>streaming httpx client"]
        Host["plugins/host<br/>discovery guard, spawn,<br/>timeout, protocol"]
        Callback["plugin callback API<br/>scoped token auth"]
    end
    subgraph External["External / out of process"]
        LLM["BYO model endpoint<br/>OpenRouter / OpenCode /<br/>DeepSeek / Ollama"]
        Sub["Plugin subprocess<br/>scrubbed env, JSON stdio"]
        HttpP["HTTP plugin service<br/>openapi to tools"]
        McpP["MCP plugin server<br/>stdio or HTTP"]
    end
    subgraph Data["PostgreSQL + worker"]
        DB[("conversation, message,<br/>pending_action,<br/>plugin_install, audit")]
        Worker["python -m app.worker<br/>expiry sweep, plugin venv<br/>install jobs, retention purge"]
        Domains["Domain use-cases<br/>sales, purchasing, planning,<br/>inventory, reporting views"]
    end
    Panel -->|"POST /assistant/chat (SSE)"| Routes
    Admin --> Routes
    Routes --> Engine
    Engine --> Provider --> LLM
    Engine --> Tools --> Domains
    Engine --> Host
    Host --> Sub
    Host --> HttpP
    Host --> McpP
    Sub -->|"callback: core read tools<br/>(query/search/get-record)"| Callback
    Callback --> Tools
    Engine --> DB
    Routes --> DB
    Worker --> DB
    Worker -.->|"venv install"| Host
```

Trust boundaries, explicitly:

1. **Browser ↔ API**: session cookie + CSRF posture of the host app;
   client supplies only message, conversation id, page reference (§8).
2. **Engine ↔ provider**: prompts leave the box only to the configured
   endpoint; key in header only, never in prompt/log (§9).
3. **Host ↔ plugin**: process boundary; plugin gets declared secrets +
   scoped token + callback URL, no DB credentials, no host env (§7.3).
4. **Plugin ↔ callback API**: token scoped to approved scopes ∩ calling
   user (§7.4); read tools only in v1.
5. **Engine ↔ domains**: tools call the same use-cases as the UI (X-12);
   writes only via pending-action confirmation (§6).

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

**Model floor (Matt, 2026-12-21; local floor added 2026-12-22).** Small
models should not be used: a model that needs salvage machinery to answer
is the wrong model for a distributor's assistant. Recommended: **DeepSeek
V4.1 Flash** or **Muse Ember 1.1** via OpenCode/OpenRouter — cheap, fast,
reliable at tool calling. Setup docs cover OpenRouter and OpenCode first
(D6). The recovery ladder (§5) stays as belt-and-braces for occasional
non-compliance from a capable model, not as life support for a weak one.
Docs ship a short **documented-models list** (the recommended models,
with per-model profiles below) rather than promising any model works.

**Local models (privacy/offline option, not the recommendation).** A cheap
cloud model remains the recommended route; local is for owners who want
nothing to leave the box or have no connectivity. The v6 core-tool
collapse (§5 — one query tool instead of ~25 enquiry tools) is what makes
a 9B-class local model viable at all: fewer tools to choose between,
selection accuracy up. Documented local floor, from the 2026-12-22
review:

| Tier | Model | Why / evidence | Footprint |
|---|---|---|---|
| **Minimum** | **Qwen3.5 9B** | Consensus 8–16GB tool-calling pick; BFCLv4 66.1 (close to its 27B sibling's 68.5), tau2-bench 79.1, native tool support in Ollama, Apache 2.0 | ~6.6GB at Q4 |
| Alternative | Gemma 4 12B | Better instruction following (IFEval ~97 vs ~92), slightly weaker tool benchmarks (BFCLv4 ~62), less thinking-token burn in hands-on tests | ~8GB at Q4 |
| **Recommended local (MoE)** | **LFM2.5-24B-A2B** | 24B total / ~2.45B active, hybrid conv+attention, trained inside agent harnesses; publisher benchmarks BFCLv4 65.0, ToolSandbox 80.7, IFEval 96.75, AutomationBench 27.7; very low tool-selection latency (~385ms avg in a 67-tool test) because few parameters fire per token | ~16.7GB at 4-bit (24GB card) |
| Recommended local (MoE) | Qwen 35B-A3B class (Qwen3.6/Qwen4-35B-A3B) | Stronger general reasoning/coding than LFM2.5-24B-A2B (SWE-Bench Verified 66 vs 51, GPQA 84 vs 74 in publisher comparisons); Apache 2.0 | ~19GB at Q4 (24GB card) |
| Noted | LFM2.5-8B-A1B | MoE speed (8B total / 1B active) at dense-9B footprint; less benchmark evidence than the minimum above | ~6.2GB at 4-bit |
| **Not recommended** | gpt-oss-20b | Aug 2025, no successor; newer/smaller models benchmark better at tool calling. Do not document | ~14GB |
| Not a design target | Anything under 9B dense-equivalent | 1–2B-class local models remain explicitly not recommended. Publisher claims for sub-3B agent models (e.g. LFM3-1.7B BFCLv4 71.4, LFM2.5-2.6B ToolSandbox 77.8) are noted as **unverified** — harness-targeted training is real, but general capability and multi-step reliability over a distributor's data are not established; revisit only with independent evidence | — |

MoE vs dense rationale: this workload is latency-sensitive, bursty,
multi-step tool chains. An MoE (24B-A2B / 35B-A3B) gives near-full-size
reasoning quality at ~2–3B-active speed, so each loop iteration is fast
and multi-step tool selection is materially better than a 9B dense; the
cost is memory — all parameters must be resident (~17–19GB at Q4, a 24GB
card). Dense 9B wins on footprint and simplicity (runs on almost
anything, predictable) but every token pays full 9B compute for 9B-quality
decisions. Hence: dense Qwen3.5 9B is the minimum that works anywhere;
MoE is the recommended local tier where hardware allows.

Caveats that must ship in the docs: LFM benchmarks are largely Liquid
AI's own; LFM models carry a **custom licence, not Apache 2.0** — check
terms before any redistribution (relevant to community members bundling
models; Warehouse² itself ships no weights). Single-turn tool calls at
the 9B floor will be solid; multi-step chains are where it wobbles versus
the recommended cloud models — the recovery ladder and confirmation gate
cover much of that, and read-only enquiry is low-risk. Per-model profiles
(below) cover the documented local models too (sampling, thinking-mode
quirks, context caps).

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
  must execute (plugin tools may be no-arg; core tools all take args);
  schemas may declare `properties: {}`. The old provider dropped these, so no-arg tools could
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


#### 4.1 Configuration reference

All settings follow house style (`WAREHOUSE2_` prefix, pydantic-settings,
`SecretStr` for secrets). Env-only for MVP (D2); Phase 3 admin override
covers only the rows marked †, env still wins.

| Env var | Type / default | † | Meaning / validation |
|---|---|---|---|
| `WAREHOUSE2_ASSISTANT_ENABLED` | bool, `false` | | Master kill switch; also disables plugin execution |
| `WAREHOUSE2_ASSISTANT_BASE_URL` | URL, unset | † | OpenAI-compatible base, e.g. `https://openrouter.ai/api/v1`; scheme must be http/https |
| `WAREHOUSE2_ASSISTANT_API_KEY` | SecretStr, unset | † | Required if base URL is not loopback/private; never returned by API |
| `WAREHOUSE2_ASSISTANT_MODEL` | str, unset | † | Required when enabled; matched against documented-models profiles |
| `WAREHOUSE2_ASSISTANT_MAX_TOOL_ITERATIONS` | int, `8` | | Loop bound (§5.4); range 1–20 |
| `WAREHOUSE2_ASSISTANT_REQUEST_TIMEOUT_SECONDS` | int, `120` | | Whole-turn wall clock; range 10–600 |
| `WAREHOUSE2_ASSISTANT_PROVIDER_TIMEOUT_SECONDS` | int, `60` | | Per provider call (connect+stream idle) |
| `WAREHOUSE2_ASSISTANT_RATE_LIMIT_PER_MINUTE` | int, `15` | | Per user, chat turns |
| `WAREHOUSE2_ASSISTANT_DAILY_TOKEN_BUDGET` | int, `0` | | 0 = unlimited; summed from provider `usage` |
| `WAREHOUSE2_ASSISTANT_MAX_OUTPUT_TOKENS` | int, `2048` | | Per provider call; truncation diagnosed (§4) |
| `WAREHOUSE2_ASSISTANT_PENDING_TTL_MINUTES` | int, `30` | | Confirmation expiry (§6) |
| `WAREHOUSE2_ASSISTANT_CONVERSATION_RETENTION` | int, `50` | | Conversations kept per user (D5); worker purges beyond |
| `WAREHOUSE2_ASSISTANT_PLUGIN_ROOT` | path, `data/plugins` | | Mirrors `attachment_root` |
| `WAREHOUSE2_ASSISTANT_PLUGIN_TIMEOUT_SECONDS` | int, `30` | | Per plugin invocation wall clock |
| `WAREHOUSE2_ASSISTANT_PLUGIN_OUTPUT_CAP_BYTES` | int, `262144` | | Plugin stdout/result cap |
| `WAREHOUSE2_ASSISTANT_TOOL_RESULT_CAP_BYTES` | int, `32768` | | Per tool result into prompt, explicit truncation marker |
| `WAREHOUSE2_ASSISTANT_RECOVERY_BUDGET` | int, `2` | | Recovery actions per turn (§5.2.1); range 0–4 |
| `WAREHOUSE2_ASSISTANT_HISTORY_TURN_WINDOW` | int, `20` | | Complete turns in prompt window, pair-aware (§8) |

`is_configured` = enabled AND base_url AND model AND (api_key OR
loopback/private base_url). Anything else → `NOT_CONFIGURED` everywhere,
panel hidden.

#### 4.2 Provider call pseudocode (retry, cancel, typed errors)

```python
async def stream_completion(req, cancel_token) -> AsyncIterator[ProviderEvent]:
    attempt = 0
    yielded_anything = False
    while True:
        attempt += 1
        try:
            async with httpx.AsyncClient(timeout=provider_timeout) as client:
                async with client.stream("POST", f"{base}/chat/completions",
                        json=req, headers=auth_header()) as resp:
                    if resp.status_code in (429, 500, 502, 503) and attempt <= 3 \
                            and not yielded_anything:
                        await sleep(min(retry_after(resp), 10) * 2 ** (attempt - 1))
                        continue
                    resp.raise_for_status()          # typed ProviderHTTPError
                    async for line in resp.aiter_lines():
                        if cancel_token.cancelled:
                            raise TurnCancelled()    # aborts generation/billing
                        if line == "data: [DONE]":
                            break
                        chunk = parse_sse_data(line) # may be reasoning delta: discard (§9)
                        for event in normalise(chunk):   # text | tool_fragment | usage
                            yielded_anything = True
                            yield event
                    return                            # clean EOF without [DONE] is OK
        except (httpx.TimeoutException, httpx.ConnectError) as e:
            if attempt <= 3 and not yielded_anything:
                await sleep(backoff(attempt)); continue
            raise ProviderUnavailable(plain_language(e))   # named local-endpoint errors
        except httpx.HTTPStatusError as e:
            raise classify(e)   # 401/403 -> ProviderAuthError, 404 model -> ProviderModelError,
                                # 400 -> ProviderRequestError; never regex over text
    # mid-stream drop after yielded_anything: caller surfaces SSE error,
    # already-shown text stands; NEVER replay (old-code bug)
```

Rules: retries only before first yield; `Retry-After` honoured, capped
10s; cancellation checked per chunk and closes the HTTP stream;
`usage`, TTFT (first chunk time) and finish reason recorded per call.

Cost guardrails: per-request iteration cap, max output tokens, per-user rate
limit (DB-backed or in-process token bucket keyed by user — single-process
API assumption documented), optional daily token budget using provider
`usage` in responses, surfaced in admin UI. Tool-calling quality varies below the floor; the documented-models list
above is the supported set, not a promise that any model works.

Data-egress honesty: admin settings screen states plainly where prompts go
(endpoint host), and the panel shows a small "cloud model" / "local model"
indicator. Local model at/above the documented floor = nothing leaves the
box; say so, it's a selling point.

## 5. Core tools — collapsed to ~5 (v6, 2026-12-22)

Tools are Python handlers in-process, each declaring: name, description,
JSON-schema parameters (generated from a Pydantic model), required
permission scope(s), read/write class. The engine only offers tools the
actor's permissions allow, and re-checks at execution (defence in depth;
also honours `ActorContext.location_scope`).

**The collapse.** The old working assistant carried **30 read tools + 1
write**; v5 of this spec remapped that to ~25 built-ins. That is the
wrong shape. Almost every enquiry question — stock levels, low stock,
open orders, backorders, slow-moving, transaction history, margin,
reorder suggestions, quick stats — is a different *query* over data the
reporting layer already exposes, not a different tool. Every extra tool
is prompt bloat and another way for a cheap (or 9B local, §4) model to
pick wrong; tool-design evidence (§2.3) says few focused tools beat many
overlapping ones. So core is **five tools**; everything else is a plugin
(§7):

| # | Tool | Class | Backed by | Permission |
|---|---|---|---|---|
| 1 | `run_report_query` | read | Query-writer builder over the approved `reporting_*` views, read-only reporting DB role | Existing domain view scopes for ordinary views; `assistant:finance:view` for finance columns. `reports:query:run` is not required |
| 2 | `search_all` | read | catalog/partners/sales search, entity resolution | intersection — only entity types the actor may view |
| 3 | `get_record` | read | Domain services, one entity by type + id/code | per-entity view scope |
| 4 | `create_draft_purchase_order` ✎ | write | planning planned POs / purchasing | `purchasing:order:create` |
| 5 | `create_draft_sales_order` ✎ | write | sales/orders (status 10 Planned) | `sales:order:create` |

✎ = write tool → pending-action confirmation (§6), draft status only,
**never SQL**. The old catalogue survives as a requirements checklist:
each of its 30 read tools must be expressible as a `run_report_query`
over some view (or a `search_all`/`get_record` call) before Phase 1
ships; any that is not is either a missing reporting view (add one,
through the normal reporting process) or a plugin candidate — not a new
core tool. Worked mapping (illustrative; view names as built):

| Old enquiry | Now |
|---|---|
| `get_stock_levels`, `get_low_stock_items`, `get_inventory_health` | query stock view, filter location / below-reorder flag |
| `get_sales_orders`, `get_customer_orders`, `get_backorder_summary`, `get_order_fulfilment_status` | query sales-orders view, filter customer/status |
| `get_purchase_orders`, `get_supplier_performance`, `get_purchase_spend_by_supplier` | query purchasing view, aggregate by supplier |
| `get_customer_margin_report`, `get_sales_trends`, `get_customer_purchase_history` | query margin/sales view (finance-gated columns) |
| `get_slow_moving_inventory`, `get_transaction_history`, `get_customer_recommended_items` | query movements/sales-history view |
| `get_reorder_suggestions`, `get_planned_pos` | query planning view (feature 18 outputs exposed as a view) |
| `get_quick_stats` | query dashboard view, or aggregate query |
| `search_products/customers/suppliers` | `search_all` (entity-type filter) |
| `get_product_info`, `get_order_by_number` | `get_record` |

### 5.0 The query tool in detail

`run_report_query` compiles through the **existing query-writer builder**
(feature 22) over the approved `reporting_*` views, executed under the
dedicated read-only reporting role (`WAREHOUSE2_REPORTING_DATABASE_URL`)
with its row caps, statement timeout and audit. The model picks a view,
fields, filters, sort and limit from a schema summary; **it never
writes SQL** (DD-002 stands; raw-SQL mode is not exposed to the model).
This reuses feature 22's safety story wholesale. Argument shape:

```json
{
  "view": "reporting_stock_balances",
  "fields": ["product_code", "product_name", "location_code", "available", "reorder_point"],
  "filters": [{"field": "location_code", "operator": "eq", "value": "UNIT2"},
              {"field": "reorder_point", "operator": "is_not_null"},
              {"field": "available", "operator": "lt", "column_ref": "reorder_point"}],
  "sort": [{"key": "available", "direction": "asc"}],
  "limit": 50
}
```

Feature 48 slice 2 adds `available` (`on_hand - allocated`) and nullable
`reorder_point` to this view through a reviewed migration. The assistant validates both
`available` and `reorder_point` from the selected view's metadata before compiling the
`column_ref` comparison. Rows without a reorder point are excluded from low-stock results.

Rules:

- **View/column-level permission enforcement** is the hard part the
  collapse creates, and it is server-side, never prompt-side. Each view
  and each sensitive column (margin, cost, price — the D3 finance set)
  carries required scope(s) in a query-view registry alongside the
  builder. The schema summary offered to the model is generated per
  actor: views/columns the actor may not see are **absent**, not merely
  refused. A request naming a hidden view/column (hallucinated or
  injected) returns a `FAILED` envelope, `PERMISSION_DENIED`, and is
  audited. The assistant does not require `reports:query:run`. Ordinary views use existing
  domain view scopes, while finance columns require `assistant:finance:view`.
- **Location scope**: where a view has a location dimension, the server
  injects the actor's `location_scope` predicate into the compiled query;
  the model cannot widen it. Views with no location dimension are
  company-wide and require a correspondingly broader scope in the
  registry — verify every approved view against this at implementation
  and record the outcome in the registry, not in prose.
- **Result shaping**: server-side caps clamp any model-supplied `limit`;
  results are size-capped with the §5.1 envelope (`truncated: true`,
  row count, `warnings`) regardless of what the model asks for. The tool
  description steers the model to aggregate (`group_by`/sum via builder)
  rather than pull rows and add them up itself — arithmetic over capped
  rows is a fabrication source.
- **Schema summary budget**: the per-actor view/column summary is the
  one schema the model sees (§9 prompt budget); it replaces ~25 tool
  descriptions, so net prompt size falls. Keep column descriptions
  terse; business vocabulary lives in the glossary.
- Every attempt is audited (actor, view, columns, filter hash, row count,
  duration). Query Writer history, SQL/parameter audit and logs never store
  result rows; the owner-scoped conversation tables may retain the full tool
  envelope under AST-08.

`search_all` is entity resolution, kept separate because "the blue
widgets from Acme" must resolve names to IDs before a query can filter
on them: fuzzy match across products/customers/suppliers/orders (only
types the actor may view), **auto-broaden** (ported: progressively drop
words until something matches, mark `broadened: true`), forgiving
exact-code lookup (case-insensitive SKU/customer/supplier codes,
canonicalised in the result). `get_record` fetches one entity's detail
by type + id/code through the domain service — the tight, model-friendly
summary a raw query row is not (line items, status, linked documents);
per-entity view scope re-checked, location scope honoured. It remains one of
the three read tools in feature 48.

**Search/cache behaviour**: hot read tools (`search_all`, `get_record`,
and identical `run_report_query` calls) may cache results for ~30s
(ported), keyed by tool + args fingerprint + actor + location scope —
never across actors, never for write tools or pending actions, and never
serving a result the actor's current permissions wouldn't allow (cache
key includes a permissions fingerprint; permission change invalidates).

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
with core collapsed to ~5, subsetting now applies mainly to **plugin**
tools. The permitted core read tools are always offered (three tools is
not prompt bloat, and a missing core tool is the expensive failure);
plugin tools are subset by page context and message intent, with a
**false-negative-safe default** — ambiguous messages get all permitted
plugin read tools. Write tools (core or plugin) are offered only on
explicit change intent (§6 review-only gate). Plugin subsetting may
defer to Phase 3 (§10).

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

**Link sanitising** (ported): models invent absolute URLs. Strip domains
from markdown links in streamed text, keep only relative links to known
app routes, and validate entity links against real routes/ids before
rendering them as links; anything else renders as plain text.


### 5.1 Tool result envelope — explicit status flags (research-backed)

Every tool result fed to the model — built-in, plugin, callback,
`run_report_query` — is wrapped in one envelope. This is the single
cheapest reliability measure in §2.3: models fabricate over silent
failures and (mostly) don't over explicit ones.

```json
{
  "retrieval_status": "OK",
  "tool": "run_report_query",
  "data": { "...": "..." },
  "truncated": false,
  "broadened": false,
  "cached": false,
  "warnings": []
}
```

```json
{
  "retrieval_status": "FAILED",
  "tool": "check_supplier_price",
  "error": {
    "code": "PLUGIN_TIMEOUT",
    "message": "Supplier portal did not respond within 30s.",
    "retryable": true,
    "next_step": "Tell the user the price could not be checked; do not estimate it."
  }
}
```

Rules:

- `retrieval_status` is mandatory and exactly `OK` or `FAILED`; partial
  data is `OK` with `warnings` + `truncated`/`broadened` flags, never a
  silent subset presented as complete.
- Empty result ≠ failure: `OK` with empty `data` and a `warnings` note
  ("no products matched") so the model can say so instead of inventing.
- Errors carry `code` (taxonomy §9.3), plain-language `message`,
  `retryable`, and `next_step` — what the model should do, per tool-design
  guidance (§2.3). Unknown tool, permission denied, handler exception,
  malformed args, plugin crash/timeout all become `FAILED` envelopes fed
  back to the model; the turn does not die.
- System prompt states the contract: *"If retrieval_status is FAILED,
  say what failed and stop that line of enquiry. Never estimate,
  interpolate or present remembered values as retrieved data."*
- Envelope is constructed server-side; plugins return bare
  `{result}`/`{error}` and the host wraps (§7.3) — a plugin cannot forge
  `OK` over its own failure, and plugin output claiming success with
  empty/garbage payload is validated against the tool's result schema
  where declared, else `FAILED`/`PLUGIN_BAD_RESULT`.

### 5.2 Recovery ladder, budget and verification

#### 5.2.1 Per-turn recovery budget (research-backed)

Recovery is a bounded runtime control problem (§2.3), not open-ended
retrying. Each turn has a **recovery budget** (default 2,
`WAREHOUSE2_ASSISTANT_RECOVERY_BUDGET`). Every recovery action spends
from it: hinted retry, malformed-args self-repair round, salvage
re-ask. Salvage that reuses existing text is free. Budget exhausted →
forced summary turn → error event. The budget, spend and outcome are in
the step trace and audit, so a model chronically exhausting it is
visible evidence it is below the floor (§4).

**Verification step**: before a recovered/salvaged answer is presented,
the engine checks it does not claim tool use that didn't happen
(tool names mentioned vs step trace), does not present figures absent
from tool results in this turn where a data tool ran, and carries the
recovery badge (§8). Verification failure spends budget and falls to
the summary turn. This is the verifier-guided step that took silent
failures to zero in the cited work; ours is deliberately cheap
(deterministic checks, no second LLM judge in v1).

### 5.3 Novelty/progress monitor (research-backed)

Alongside fingerprint dedupe and ABAB detection: track the set of
`(tool, args-fingerprint, result-hash)` seen this turn. A call whose
result hash is byte-identical to an earlier result in the same turn
added no information (DeLoop's loop definition, §2.3) — count it as a
**no-progress step**. Two consecutive no-progress steps, or three in a
turn, trigger the same path as a detected loop: stop tool execution,
forced summary turn. Legitimate repeats are protected: a repeat after a
write/pending state change, or with different args, produces a
different result hash or fingerprint and is not counted; TTL-cache hits
(§5) return `cached: true` and are excluded from no-progress counting
only when the model was told the data is cached.

### 5.4 Every feedback path is bounded

Per the infinite-agentic-loops research (§2.3), enumerate every loop:

| Feedback path | Bound | On bound hit |
|---|---|---|
| Tool-calling iterations | `MAX_TOOL_ITERATIONS` (8) | Forced summary turn |
| Recovery actions | `RECOVERY_BUDGET` (2) | Forced summary → error |
| Provider retries | 3, pre-yield only | Typed provider error |
| Malformed-args self-repair | Counts as iteration + budget | Summary turn |
| Loop/no-progress detection | 3-repeat / ABAB / §5.3 | Summary turn |
| Plugin invocation | 30s wall clock, output cap | `FAILED` envelope |
| Plugin discovery | Short timeout, never raises | Plugin omitted, unhealthy |
| Pending confirmation | TTL 30 min, per-action | `EXPIRED`, fed back |
| Confirmation-resumed loop | Same iteration cap, fresh budget | Summary turn |
| Chat rate / token budget | 15/min, daily budget | 429 / budget error event |
| Whole turn | `REQUEST_TIMEOUT_SECONDS` | Cancel + error event |
| Approvals-inbox retry | Manual, per card, audited | Stays `FAILED` with reason |

No other recursion exists: plugins cannot invoke the assistant, callback
tools cannot call plugin tools, confirmation cannot auto-confirm.

### 5.5 Agent loop pseudocode

```python
async def run_turn(actor, conversation, user_message, page_context, cancel):
    tools = offer_tools(actor, page_context, user_message)   # permission ∩ subsetting (§5)
    messages = assemble_prompt(actor, conversation, page_context)  # pair-aware window (§8)
    messages.append(user(user_message))
    state = TurnState(iterations=0, recovery_spent=0, seen=set(),
                      fingerprints=[], no_progress=0, llm_calls=0)
    while state.iterations < MAX_TOOL_ITERATIONS:
        if cancel.cancelled: yield cancelled_event(); return
        state.iterations += 1
        text, tool_calls, finish = "", [], None
        async for ev in stream_completion(request(messages, tools), cancel):
            if ev is TextDelta:
                text += ev.text
                yield sse("token", sanitise_links_incremental(ev.text))
            elif ev is ToolFragment:
                accumulate(tool_calls, ev)        # by index/id, args concatenated
            elif ev is Usage:
                state.record_usage(ev)
            finish = ev.finish_reason or finish
        state.llm_calls += 1
        if not tool_calls:
            if is_blank(text):                    # reasoning ate budget (§4)
                if recover(state, "blank_answer"):   # salvage -> hinted retry (§5.2)
                    messages.append(hint("Your last reply was empty. Answer directly."))
                    continue
                break_to_summary()
            yield sse("message_complete", verify(text, state))   # §5.2.1 checks + badge
            persist_turn(...); return
        messages.append(assistant_tool_calls(tool_calls))
        batch = dedupe_batch(tool_calls)          # first occurrences win (§5)
        for call in batch:
            result = await dispatch(actor, call, state)   # §5.6; reads run, writes pend
            messages.append(tool_result(call.id, envelope(result)))
            yield sse(event_for(result))          # tool_result | confirmation_required
            if is_no_progress(call, result, state): state.no_progress += 1
        if loop_detected(state) or state.no_progress >= 2:
            break_to_summary()
    # iteration cap, loop, or budget exhausted:
    yield from forced_summary(messages, state)    # tool_choice: none, honest summary
    persist_turn(...)
```

`forced_summary` is one provider call with tools disabled; if it fails,
the user gets a typed error event with what was already shown intact.
Confirmation-resumed turns call this same `run_turn` with the outcome
appended as a tool result (§6) — one loop implementation, no drift.

### 5.6 Tool dispatch pseudocode

```python
async def dispatch(actor, call, state) -> ToolResult:
    tool = registry.get(call.name)                # built-in or plugin_id.tool_name
    if tool is None:
        return failed(call, "UNKNOWN_TOOL", next_step="Use only listed tools.")
    if not actor.has_all(tool.required_scopes):   # re-check at execution (§7.4)
        return failed(call, "PERMISSION_DENIED",
                      next_step="Tell the user they lack access; do not retry.")
    try:
        args = tool.args_model.model_validate_json(call.arguments or "{}")
    except ValidationError as e:                  # incl. malformed JSON (§4)
        state.spend_recovery()
        return failed(call, "INVALID_ARGUMENTS", detail=e.errors(),
                      next_step="Correct the arguments and call again once.")
    if tool.write:
        if not explicit_change_intent(state):     # review-only gate (§6)
            return failed(call, "REVIEW_ONLY",
                          next_step="Propose the draft and ask the user first.")
        pending = create_pending(actor, tool, args)   # enriched summary, TTL, audit
        return pending_result(pending)            # "awaiting confirmation", never executed
    try:
        data = await run_in_threadpool(tool.handler, actor, args)  # sync SQLAlchemy
        return ok(call, cap_and_flag(data))       # size cap + truncated marker
    except DomainError as e:
        return failed(call, e.code, message=e.plain_language, retryable=False)
    except Exception:
        log_tool_failure(tool.name, args_hash(args), actor)   # no raw args (§9)
        return failed(call, "TOOL_ERROR", retryable=True,
                      next_step="Apologise and offer to try another way.")
```

Plugin tools dispatch through the host (§7.3) at the `handler` step;
everything else — permission, envelope, audit, caps — is identical.

### 5.7 Turn sequence diagram

```mermaid
sequenceDiagram
    actor User
    participant Panel as React panel
    participant API as assistant routes
    participant Engine as engine.run_turn
    participant LLM as Provider (BYO model)
    participant Tools as Tool registry / plugin host
    participant DB as PostgreSQL
    User->>Panel: "What's below reorder point at Unit 2?"
    Panel->>API: POST /assistant/chat {conversation_id, message, page}
    API->>API: auth, assistant:use, rate limit, validate page entity
    API->>Engine: run_turn(actor, conversation, message)
    Engine->>DB: load history (pair-aware window), persist user message
    loop iterations (max 8, recovery budget 2)
        Engine->>LLM: chat/completions (tools, stream)
        LLM-->>Engine: token deltas
        Engine-->>Panel: SSE token events
        LLM-->>Engine: tool call fragments
        Engine->>Tools: dispatch (permission re-check, envelope)
        Tools-->>Engine: retrieval_status OK/FAILED + data
        Engine-->>Panel: SSE tool_result
        Engine->>Engine: fingerprint / ABAB / novelty check
    end
    LLM-->>Engine: final text (no tool calls)
    Engine->>Engine: verification checks (§5.2.1)
    Engine->>DB: persist turn, audit, usage/stats
    Engine-->>Panel: SSE message_complete + stats
    Note over Panel,DB: Write tools pend instead of executing;<br/>confirm resumes this same loop (§6)
```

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


### 6.2 Pending-action state machine

```mermaid
stateDiagram-v2
    [*] --> PENDING: write tool call validated<br/>(summary enriched, TTL set, audited)
    PENDING --> SUPERSEDED: same entity re-staged<br/>(replaced_previous on new card)
    PENDING --> EXECUTED: confirm (actor/approver,<br/>permission re-checked, idempotent)
    PENDING --> REJECTED: reject press
    PENDING --> EXPIRED: TTL passes (lazy + worker sweep)
    PENDING --> FAILED: execution error<br/>(inbox surface: reason + manual retry)
    FAILED --> PENDING: manual retry (inbox only, audited)
    EXECUTED --> [*]
    REJECTED --> [*]
    EXPIRED --> [*]
    SUPERSEDED --> [*]
    note right of EXECUTED
        Outcome appended to conversation;
        engine resumes loop and narrates (§6)
    end note
```

Invariants: terminal states never transition (except inbox `FAILED →
PENDING` manual retry); double-confirm returns the original result
(idempotency key = pending id); expiry and rejection are fed back to
the model exactly like execution; no state is reachable by typed chat
text — only the card press or inbox action.

```python
async def confirm_pending(actor, pending_id):
    pending = load_for_update(pending_id)          # row lock
    if pending.status == EXECUTED: return pending.result      # idempotent
    assert pending.status == PENDING and not pending.expired()
    assert actor.has_all(pending.tool.required_scopes)        # re-check (§7.4)
    assert pending.surface == "inbox" or pending.actor_id == actor.id
    try:
        entity = execute_domain_use_case(pending)  # draft only, X-12 write path
        pending.mark(EXECUTED, entity_id=entity.id)
    except DomainError as e:
        pending.mark(FAILED, reason=e.plain_language)
    audit("assistant.pending_confirmed", pending, actor)
    # resume conversation so the model knows and can chain (§6)
    append_tool_outcome(pending.conversation, pending)
    return stream(run_turn(actor, pending.conversation, resumed=True))
```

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
  (internal, token auth) to invoke the **core read tools**
  (`search_all`, `run_report_query`, `get_record`) it declared scopes
  for — e.g. resolve SKU → product before checking a portal. Query-tool
  callbacks get the same per-view/column enforcement (§5.0) under the
  intersected scopes; a plugin cannot query a view/column the calling
  user could not. Token is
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
   gate). Demonstrates plugin write path. (Core covers the raw suggestions
   via `run_report_query` over the planning view, §5; this plugin earns
   its place only through the lead-time/minimum-order logic — otherwise
   it becomes the template plugin instead.)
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


### 7.8 Plugin lifecycle diagram

```mermaid
flowchart TD
    A["Admin uploads zip / drops folder"] --> B["Manifest validation<br/>schema, slug, api_version,<br/>tool-name collisions, scopes exist"]
    B -->|invalid| B1["Refused with reasons<br/>(admin-visible)"]
    B -->|valid| C["Approval screen<br/>declared scopes, network hosts,<br/>secret names, write classification<br/>shown verbatim"]
    C -->|reject| C1["Nothing installed"]
    C -->|approve| D["plugin_install row<br/>manifest snapshot + hash,<br/>approved scopes, token (hashed)"]
    D --> E["Worker job: venv from<br/>requirements.txt if present"]
    E --> F["Register namespaced permissions<br/>plugin:&lt;id&gt;:&lt;action&gt; (D3)<br/>admin assigns to roles"]
    F --> G["Enabled: discovery guard probes<br/>manifest / openapi / MCP list-tools"]
    G -->|unhealthy| G1["Omitted from offered tools,<br/>marked unhealthy, chat proceeds"]
    G -->|healthy| H["Tools offered as plugin_id.tool_name<br/>permission-intersected per actor"]
    H --> I["Invocation (§7.9)<br/>subprocess / HTTP / MCP"]
    I --> J{"Upgrade?"}
    J -->|new scopes/network/secrets| C
    J -->|no new declarations| D
    H --> K["Disable: immediate, tools withdrawn"]
    K --> L["Uninstall: files + token + secrets removed,<br/>permissions deregistered, audit kept"]
```

### 7.9 Invocation protocol and permission intersection

```mermaid
flowchart LR
    A["Actor permissions<br/>(roles + grants)"] --> X{"∩"}
    B["Plugin approved scopes<br/>(install approval)"] --> X
    C["Tool required scopes<br/>(manifest)"] --> X
    X --> D["Effective scopes for this call"]
    D --> E["Offer tool to model?<br/>only if required ⊆ effective"]
    D --> F["Callback token claims<br/>effective scopes, actor id,<br/>plugin id, expiry 5 min"]
    F --> G["Core read tools via callback<br/>re-checked per call"]
```

A plugin can never exceed the intersection: not the approving admin's
rights, not its declared scopes alone, and never the triggering user's.
Location scope from `ActorContext` applies to callback tools exactly as
to built-ins.

Subprocess protocol (JSON lines over stdin/stdout, one invocation per
process in MVP):

```json
// host -> plugin (stdin, one line)
{"protocol": 1, "tool": "check_supplier_price",
 "arguments": {"sku": "WDG-100", "supplier_code": "ACME"},
 "actor": {"login": "matt", "permissions": ["catalog:product:view"]},
 "context": {"conversation_id": "…", "page": {"route": "products", "id": "…"}},
 "callback": {"url": "http://127.0.0.1:8000/api/v1/assistant/plugin-api",
              "token": "<per-invocation, 5-min expiry>"}}
// plugin -> host (stdout, one line; stderr = logs, capped, no secrets)
{"result": {"price_gbp": "12.40", "in_stock": true, "checked_at": "…"}}
// or
{"error": {"code": "PORTAL_LOGIN_FAILED", "message": "…", "retryable": false}}
```

Host pseudocode:

```python
async def invoke_plugin(install, tool, args, actor):
    env = scrubbed_env(install.declared_secrets)     # + token + callback URL only
    proc = spawn(install.entrypoint, cwd=install.dir, env=env)
    try:
        out = await communicate(proc, request_json, timeout=PLUGIN_TIMEOUT)
    except Timeout:
        kill_process_group(proc)
        return failed("PLUGIN_TIMEOUT", retryable=True)
    if len(out) > OUTPUT_CAP: return failed("PLUGIN_OUTPUT_TOO_LARGE")
    parsed = parse_single_json_line(out)             # garbage -> PLUGIN_BAD_RESULT
    return wrap_envelope(parsed)                     # host owns retrieval_status (§5.1)
```

HTTP plugins: host calls the declared operation with the per-install
token; response validated/capped, then wrapped identically. **MCP
plugins** (§2.3): a plugin may instead declare an MCP server (stdio
command or HTTP URL); host performs MCP `initialize` + `tools/list`
under the discovery guard, maps tools to `plugin_id.tool_name` with the
same manifest declarations (scopes, write classification — MCP tools
are write-gated by default like HTTP actions), and invokes via
`tools/call`. MCP is a transport, not a trust change: same approval,
intersection, envelope, audit. Phase 3 if demand; manifest reserves
`transport = "subprocess" | "http" | "mcp"` from day one so the
contract doesn't break later.

### 7.10 Annotated manifest (full example)

```toml
[plugin]
id = "supplier-price-check"     # slug: [a-z0-9-], unique, immutable after install
name = "Supplier Price Check"   # display name in admin + tool provenance
version = "1.2.0"               # semver; upgrades diff declarations (§7.2)
author = "Jane Distributor"     # shown on approval screen
description = "Checks live prices on supplier portals."
api_version = 1                 # integer contract version (§7.5); core supports current + previous
transport = "subprocess"        # subprocess | http | mcp (§7.9)
entrypoint = "python main.py"   # subprocess only; run in plugin dir + venv
# openapi = "openapi.json"      # http only: bundled doc or declared URL
# mcp_command = "python mcp_server.py"   # mcp only

[[tools]]
name = "check_supplier_price"   # offered to model as supplier-price-check.check_supplier_price
description = "Look up current price and availability for a SKU at a supplier. Use when the user asks what a supplier charges now; not for historical PO costs."
write = false                   # true -> pending-action gate (§6); HTTP/MCP default true
surface = "chat"                # chat | inbox (§6.1); write tools only
[tools.parameters]              # JSON Schema, validated + size-capped at install
type = "object"
required = ["sku", "supplier_code"]
additionalProperties = false
[tools.parameters.properties.sku]
type = "string"
description = "Our product code, e.g. WDG-100"
[tools.parameters.properties.supplier_code]
type = "string"
description = "Supplier code as in Warehouse²"
[tools.result]                  # optional result schema; host validates (§5.1)
type = "object"
required = ["price_gbp", "in_stock"]

[permissions]
scopes = ["catalog:product:view", "partners:supplier:view"]
# ^ must exist in catalogue; also the ceiling for callback calls (§7.4)
network = ["*.example-supplier.co.uk"]  # declared egress; approval surface (MVP)
secrets = ["SUPPLIER_PORTAL_PASSWORD"]  # names only; admin enters values, encrypted
```

Validation at install: unknown scope, duplicate tool name within the
plugin, oversized schema, non-semver version, `api_version` outside
supported range, or a write tool without `surface` → refused with
reasons. Tool descriptions are length-capped and shown on the approval
screen — a description is prompt surface, so the admin reads what the
model will read (prompt-injection via manifest is an install-time
review item, §9).

### 7.11 Example plugin walkthrough (supplier-price-check)

1. Author writes `main.py`: reads one JSON line, calls callback
   `search_all` to resolve the SKU (scoped token), logs into the
   supplier portal with `SUPPLIER_PORTAL_PASSWORD` from env, scrapes
   price/availability, prints one JSON result line.
2. Admin uploads zip → approval screen shows scopes, network host,
   secret name, tool description → approves → enters portal password
   (FieldCipher-encrypted) → worker builds venv → health probe passes.
3. Admin assigns `plugin:supplier-price-check:use` to the Buyers role.
4. Buyer asks "what does Acme charge for WDG-100 now?" → tool offered
   (buyer has scopes) → model calls it → host spawns subprocess with
   scrubbed env → result wrapped `retrieval_status: OK` → model answers
   with price + checked-at time. Portal down → `FAILED` envelope with
   `next_step`, model says it couldn't check and does not estimate.
5. Upgrade to 1.3.0 adding `network = ["api.acme.co.uk"]` → permission
   diff re-approval required before the new version enables.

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
- **History windowing** (amended by feature 48): later prompts contain only
  past user messages and final assistant answers. Old intermediate assistant
  tool calls and their tool results are omitted together. The current turn
  keeps every included tool-call/result pair intact and caps tool results with
  explicit truncation markers. Dropping older turns also inserts an explicit
  truncation marker; a follow-up may rerun a tool for fresh evidence.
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

### 8.1 SSE event catalogue

`POST /assistant/chat` and confirm-resume return `text/event-stream`.
Every event: `event: <name>` + `data: <json>`. Heartbeat every 15s
during provider/tool/plugin waits.

| Event | Payload | Meaning |
|---|---|---|
| `turn_started` | `{turn_id, conversation_id, model, cloud: bool}` | Stream open; UI shows model indicator |
| `token` | `{text}` | Sanitised text delta, append |
| `tool_call` | `{tool, label}` | Model invoked a tool; UI shows activity chip (no args) |
| `tool_result` | `{tool, retrieval_status, summary}` | Tool finished; summary is server-rendered, not raw data |
| `confirmation_required` | `{pending_id, tool, summary, diff?, rationale, expires_at, replaced_previous}` | Render approve/reject card (§6) |
| `recovery` | `{kind: salvage\|hinted_retry\|summary_turn, detail}` | Recovery happened; badge the answer (§8) |
| `heartbeat` | `{}` | Keep-alive; ignore |
| `message_complete` | `{message_id, stats: {ttft_ms, tokens_per_sec, llm_calls, prompt_tokens, completion_tokens}}` | Turn done |
| `error` | `{code, message, retryable}` | Typed failure (§9.3); shown text stands |
| `cancelled` | `{}` | Stop/disconnect honoured server-side |

Client rules: unknown events ignored (forward compatibility); stream
close without `message_complete`/`error`/`cancelled` = connection
failure UI state with retry of the *message*, never auto-resubmit of a
write.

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
  scope honoured by core tools and injected into compiled queries (§5.0).
  For the query tool, enforcement is per-view/per-column server-side, and
  the offered schema summary omits what the actor may not see.
- **Secrets**: provider key + plugin secrets FieldCipher-encrypted at rest,
  never in prompts/logs/API responses; plugin env scrubbed; token hashed;
  key rotation = re-enter in admin UI.
- **Audit**: every chat turn (actor, model, tool calls with args hash,
  pending actions, confirmations, plugin invocations, provider errors,
  token usage) via `AuditService` + conversation/message tables. Feature 48
  always stores full transcripts in owner-scoped tables until deletion or
  expiry; there is no metadata-only conversation mode. **No raw tool args in
  logs** — application
  logs/stderr carry tool name, args hash, actor, duration and status only
  (the old engine printed full args to stderr; that is PII in log files).
  The same applies to provider request/response bodies and plugin output.
- **Prompt-size budget**: glossary + business rules + history window +
  tool results is a large prompt every turn, and cheap models have smaller
  windows. Measure and budget system-prompt size; do not inject a full
  auto-generated DB schema summary (the old engine did — it bloats every
  turn and invites SQL-ish reasoning; the query tool's bounded,
  per-actor view-schema summary (§5.0) is the one schema the model sees,
  and the ~5 core tool descriptions replace the old ~25). Keep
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


### 9.1 Data model

New tables in `domains/assistant/models.py`, Alembic migration, UUID PKs
and timestamp mixin per house style. Money/quantities never stored here
except inside args/summary JSON as strings.

**`assistant_conversation`**
| Field | Type | Notes |
|---|---|---|
| `id` | UUID PK | |
| `user_id` | FK user | Owner; all access owner-scoped |
| `title` | str(120) | Derived from first user message, editable |
| `created_at` / `updated_at` | timestamptz | Retention: last 50 per user (D5) |
| `model_snapshot` | str | Model in use at creation, for provenance |

**`assistant_message`**
| Field | Type | Notes |
|---|---|---|
| `id` | UUID PK | |
| `conversation_id` | FK, cascade delete | Hard delete with conversation (§8) |
| `role` | enum `user/assistant/tool/system` | Tool pairs kept together (§8) |
| `content` | text | Assistant/user text; tool content = envelope JSON |
| `tool_calls` | JSONB null | Assistant tool-call array as sent |
| `tool_call_id` | str null | Pairs tool result to its call |
| `turn_id` | UUID | Groups one user turn incl. resumed segments |
| `stats` | JSONB null | TTFT, tok/s, llm_calls, usage (§4) |
| `recovery` | JSONB null | Recovery events for badge/trace |
| `created_at` | timestamptz | Ordering key with `id` tiebreak |

**`assistant_pending_action`**
| Field | Type | Notes |
|---|---|---|
| `id` | UUID PK | Also the idempotency key |
| `conversation_id` / `message_id` | FK null | Null for inbox-originated |
| `actor_id` | FK user | Originator |
| `approver_id` | FK user null | Who confirmed/rejected (may differ, §6.1) |
| `tool_name` | str | Built-in or `plugin_id.tool_name` |
| `plugin_install_id` | FK null | Provenance for plugin writes |
| `args` | JSONB | Validated args; Decimal as string |
| `summary` | text | Server-rendered, enriched, diff where applicable |
| `rationale` | text null | Model's stated why (§5) |
| `surface` | enum `chat/inbox` | §6 vs §6.1 |
| `status` | enum | `PENDING/EXECUTED/REJECTED/EXPIRED/SUPERSEDED/FAILED` (§6.2) |
| `entity_type` / `entity_id` | str/UUID null | Created draft on execution |
| `failure_reason` | text null | Plain language, inbox retry surface |
| `superseded_by_id` | FK self null | Supersede chain (§6) |
| `expires_at` | timestamptz | TTL; lazy + worker sweep |
| `created_at` / `decided_at` | timestamptz | |

**`assistant_plugin_install`**
| Field | Type | Notes |
|---|---|---|
| `id` | UUID PK | |
| `plugin_id` | str unique | Manifest slug, immutable |
| `version` | str | Semver installed |
| `manifest` | JSONB | Snapshot as approved |
| `manifest_hash` | str | Hash of package; registry verification (§7.6) |
| `approved_scopes` / `approved_network` | JSONB | As approved, diffed on upgrade |
| `enabled` / `health` / `health_detail` | bool/enum/text | Discovery guard state (§7.3) |
| `token_hash` | str | Per-install token, hashed at rest |
| `installed_by` / `installed_at` | FK/timestamptz | |

**`assistant_plugin_secret`** — `plugin_install_id`, `name`,
`value_encrypted` (FieldCipher), unique per install+name; values never
returned by API.

**Audit**: reuse platform `AuditService` (no parallel table) with
actions `assistant.turn`, `assistant.tool_call`,
`assistant.pending_created/confirmed/rejected/expired/superseded`,
`assistant.plugin_installed/approved/enabled/disabled/uninstalled/
invoked`, `assistant.provider_config_changed`,
`assistant.test_connection`. Args recorded as hash + tool name, never
raw (§9). Step trace (§3) is derived from message/stats/recovery rows
plus audit, not a separate store.

### 9.2 API endpoints

All under `/api/v1`, session cookie, deny-by-default permissions.

| Method & path | Permission | Request → Response |
|---|---|---|
| `GET /assistant/capabilities` | `assistant:use` | → `{configured, cloud_model, model, plugins_enabled}` |
| `POST /assistant/chat` | `assistant:use` | `Idempotency-Key` + `{conversation_id?, message, page?}` → SSE (§8.1) |
| `POST /assistant/chat/{turn_id}/cancel` | `assistant:use` | → `{cancelled: true}` |
| `GET /assistant/conversations` | `assistant:use` | → cursor page of 20 owned conversations with `next_cursor` |
| `GET /assistant/conversations/{id}` | `assistant:use` | → owned conversation metadata only |
| `GET /assistant/conversations/{id}/messages` | `assistant:use` | → latest-first cursor page of up to 50 messages |
| `DELETE /assistant/conversations/{id}` | `assistant:use` | → 204; audit remains |
| `POST /assistant/pending/{id}/confirm` | `assistant:use` + tool scope | → SSE resumed turn (§6) |
| `POST /assistant/pending/{id}/reject` | `assistant:use` + tool scope | → SSE resumed turn |
| `GET /assistant/inbox` | tool scopes (filtered) | → pending inbox cards visible to actor |
| `POST /assistant/inbox/{id}/approve` / `/reject` / `/retry` | tool scope | → `{status, entity_id?}` |
| `GET /assistant/admin/provider` | `assistant:admin` | → config view, key masked, source env/db |
| `PUT /assistant/admin/provider` | `assistant:admin` + re-auth | Phase 3 override (D2) |
| `POST /assistant/admin/test-connection` | `assistant:admin` | → `{reachable, auth_ok, tool_calling, detail}` |
| `GET /assistant/admin/plugins` | `assistant:plugins:view` | → installs + health |
| `POST /assistant/admin/plugins/install` | `assistant:plugins:manage` + re-auth | multipart zip → manifest + approval payload |
| `POST /assistant/admin/plugins/{id}/approve` | manage + re-auth | `{secrets: {name: value}}` → install enabled |
| `POST /assistant/admin/plugins/{id}/enable` / `/disable` | manage | → install state |
| `DELETE /assistant/admin/plugins/{id}` | manage + re-auth | → 204; audit kept |
| `POST /assistant/plugin-api/tools/{name}` | per-invocation token | `{arguments}` → envelope (§5.1); read tools only |

Errors use the house error shape with codes from §9.3; `NOT_CONFIGURED`
mirrors the query-writer pattern.

### 9.3 Error taxonomy

| Code | Layer | Retryable | User-facing message (plain language) |
|---|---|---|---|
| `NOT_CONFIGURED` | config | no | "The assistant isn't set up yet. An admin can configure it in Settings." |
| `PROVIDER_UNREACHABLE` | provider | yes | "Can't reach the model service. Check it's running / your connection." |
| `PROVIDER_AUTH` | provider | no | "The model service rejected the API key." (admin detail in audit) |
| `PROVIDER_MODEL_NOT_FOUND` | provider | no | "That model isn't available on the configured service." |
| `PROVIDER_RATE_LIMITED` | provider | yes | "The model service is busy; try again in a moment." |
| `PROVIDER_STREAM_DROPPED` | provider | yes | "The reply was cut off. What's shown above is what arrived." |
| `OUTPUT_TRUNCATED` | provider | yes | "The reply hit the length limit mid-answer; ask for a smaller answer." |
| `BLANK_ANSWER` | engine | yes | Recovered silently-flagged (§5.2); only shown if recovery fails |
| `LOOP_DETECTED` | engine | no | Summary turn explains; no raw error shown |
| `RECOVERY_EXHAUSTED` | engine | yes | "I couldn't complete that reliably. Try rephrasing." |
| `TURN_TIMEOUT` / `TURN_CANCELLED` | engine | yes/no | "That took too long and was stopped." / silent |
| `RATE_LIMITED` / `BUDGET_EXHAUSTED` | engine | yes | "Too many requests just now." / "Daily AI budget reached." |
| `UNKNOWN_TOOL` / `INVALID_ARGUMENTS` | dispatch | model-repair | Fed to model (§5.6); user sees only if unrecovered |
| `PERMISSION_DENIED` | dispatch | no | Model told to say access is lacking |
| `REVIEW_ONLY` | dispatch | no | Model proposes and asks first (§6) |
| `TOOL_ERROR` | tool | yes | "That lookup failed; I can try another way." |
| `PLUGIN_TIMEOUT` / `PLUGIN_CRASHED` / `PLUGIN_BAD_RESULT` / `PLUGIN_OUTPUT_TOO_LARGE` / `PLUGIN_UNHEALTHY` | plugin | varies | "The {plugin} add-on didn't respond / returned something unusable." |
| `PENDING_EXPIRED` / `PENDING_SUPERSEDED` | confirmation | no | Card state + fed back to model |
| `CONFIRM_FORBIDDEN` | confirmation | no | "Only {originator/approver role} can approve this." |

Every code: audit event with actor/tool/args-hash; no raw args, prompts
or provider bodies in logs (§9).

### 9.4 Testing strategy (enumerated)

House rule: every `AST-` rule ID gets a test. Recorded-stream fixtures
(fake provider replaying SSE) drive engine tests; no live model in CI.

**Provider conformance (P)**: P-01 clean stream + tool call; P-02
`[DONE]`-less EOF; P-03 malformed tool-args JSON → self-repair round;
P-04 no-arg tool fires; P-05 429 + `Retry-After` honoured, capped;
P-06 503 pre-yield retry succeeds; P-07 mid-stream drop after text →
no replay, error event, text stands; P-08 blank answer → recovery;
P-09 length truncation → plain-language diagnosis; P-10 reasoning
deltas discarded, not stored; P-11 usage absent → stats still recorded;
P-12 cancel mid-stream closes provider connection; P-13 keyless
loopback config works, keyless remote refused.

**Loop detection (L)**: L-01 batch duplicates deduped, turn continues;
L-02 three identical consecutive → summary turn; L-03 ABAB → summary;
L-04 legitimate repeat after state change not flagged; L-05 identical
result hash twice → no-progress path (§5.3); L-06 cached result not
counted as no-progress; L-07 iteration cap → summary, not error;
L-08 summary call itself fails → typed error, shown text intact.

**Recovery (R)**: R-01 salvage plain-text before retry (llm_calls
asserted); R-02 one hinted retry then stop; R-03 double-encoded JSON
unwrapped + flagged; R-04 budget exhaustion → summary; R-05 recovered
answer claiming unused tool → verification blocks, badge/summary path;
R-06 every recovery audited + badge present.

**Status envelope / fault injection (F)**: F-01 tool raises →
`FAILED` envelope, model informed, turn survives; F-02 empty result →
`OK` + warning, no fabrication prompt path; F-03 plugin timeout/crash/
garbage/oversized → respective codes; F-04 plugin returns success-shaped
empty payload → schema validation → `PLUGIN_BAD_RESULT`; F-05 unknown
tool + permission-denied tool → envelopes, no execution; F-06 oversized
`limit` clamped, result capped with `truncated: true`; F-07 invented
links sanitised; F-08 prompt-injection text in tool result does not
create pending action without confirmation.

**Query tool (Q)**: Q-01 every old-catalogue enquiry expressible as
query/search/get-record (checklist test, §5); Q-02 hidden view/column
absent from offered schema summary; Q-03 request naming hidden
margin column → `FAILED`/`PERMISSION_DENIED`, audited, no data; Q-04
location-scope predicate injected, model filter cannot widen it; Q-05
oversized `limit` clamped, `truncated: true`, row count present; Q-06
raw-SQL-shaped arguments rejected by builder validation; Q-07 plugin
callback query under intersected scopes cannot exceed calling user;
Q-08 aggregate query preferred-path returns totals, not capped rows.

**Confirmation (C)**: C-01 mixed batch reads run, writes pend; C-02
multiple pendings independent; C-03 confirm executes draft only,
idempotent double-confirm; C-04 reject/expiry fed back, model narrates;
C-05 confirm resumes and chains second confirmation; C-06 supersede
same entity, distinct entities unaffected; C-07 review-only question
stages nothing; C-08 typed "yes" confirms nothing; C-09 inbox approver
≠ originator, both audited; C-10 permission revoked between pend and
confirm → `CONFIRM_FORBIDDEN`.

**Plugins (PL)**: PL-01 manifest validation refusals (unknown scope,
bad api_version, oversized schema); PL-02 approval diff on upgrade with
new network host requires re-approval; PL-03 intersection: plugin
cannot exceed actor, callback re-checks; PL-04 scrubbed env (no DB
creds, only declared secrets); PL-05 discovery failure → omitted,
chat works; PL-06 HTTP action write-gated by default; PL-07 MCP
tools/list mapping + write-gating (when transport lands); PL-08
disable immediate, uninstall keeps audit, permissions deregistered;
PL-09 namespaced permissions registered/assignable (D3).

**History/security (H)**: H-01 pair-aware windowing never orphans tool
messages; H-02 truncation markers present; H-03 client-fabricated
history ignored; H-04 page entity not visible to actor omitted;
H-05 read-only turn mutates nothing (integrity assertion); H-06 no raw
args/prompts in logs (log capture assertion); H-07 retention purge
keeps last 50, audit survives; H-08 kill switch disables chat + plugins.

## 10. Phased plan and rough sizing

Sizes are focused-dev days, assuming existing patterns are followed and
tests per house rule (every rule ID gets a test — assistant rules get an
`AST-` prefix in the canonical model first, per working rule 1).

| Phase | Scope | Size |
|---|---|---|
| 0 | ADR on ADR-0002/Sema4 position (D7) + canonical-model rules (`AST-01…`), glossary refresh, old-loop port checklist from Appendix A. **Superseded:** feature 48 requires one assistant ADR and canonical AST rules. No new Sema4 decision is required, and Sema4/RPA remains deferred. | 1–2d |
| 1 MVP | Provider client with resilience (§4: retry, mid-stream, malformed-args self-repair, no-arg, `[DONE]`-less, blank-answer detection, length-truncation diagnosis, per-model profiles, TTFT/tok-s/LLM-call stats) + config + capabilities + test-connection; engine loop with fingerprint dedupe/ABAB, forced summary turn, recovery ladder (§5), link sanitising, heartbeat, threadpool tool execution, stop/cancel registry, step trace; core read tools (§5: `run_report_query` with per-view/column permission registry + per-actor schema summary, `search_all` with auto-broaden, `get_record`) + TTL cache; SSE chat endpoint; panel UI with Stop button, recovery badge, per-page suggestions/validated page context; server-side conversations with pair-aware windowing; audit (no raw args in logs); rate limit; conformance harness (§9). Plugin-tool subsetting may defer to Phase 3 | 10–14d (unchanged by the v6 tool collapse, explicitly: ~20 fewer handlers to build/test is offset by the query-view permission registry, per-actor schema summary and location-predicate injection, and by `run_report_query` moving from Phase 2 into Phase 1 as the main read path; recovery/stats/cancel still add ~1–2d but de-risk provider conformance already budgeted) |
| 2 Writes | Pending actions (mixed batches, multiple pendings, enriched + diff-style summaries, supersede semantics, review-only intent gate, write-tool rationale, confirm-resumes-conversation) + confirmation UI; approvals-inbox surface on the same machinery (§6.1); draft PO + draft sales order tools | 5–7d (unchanged; additions ride on planned pending machinery) |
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
  access gets its own registered scope(s) the same way — under v6 these
  gate margin/cost columns and finance views in the query tool (§5.0)
  rather than standalone margin tools.
- **D4** Plugin isolation level: subprocess-as-service-user (MVP, honest
  warning) vs container-per-plugin (stronger; conflicts with no-Docker dev
  rule, fine in deployment pack). Recommend subprocess MVP, container
  option in phase 4.
- **D5** Conversation retention: **DECIDED 2026-12-29 by feature 48** — store
  full transcripts until deletion or expiry, with per-user delete and no
  metadata-only mode.
- **D6** Default/example models to document: **DECIDED 2026-12-21 —
  DeepSeek V4.1 Flash or Muse Ember 1.1 via OpenCode/OpenRouter**;
  setup docs for OpenRouter and OpenCode first; small models not
  recommended (§4 floor). Local floor documented 2026-12-22 (§4):
  Qwen3.5 9B minimum, Gemma 4 12B alternative, LFM2.5-24B-A2B / Qwen
  35B-A3B MoE tier recommended where hardware allows; cloud remains the
  recommendation.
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

## Appendix A — Amendment log (2026-12-21, v6 added 2026-12-22)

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

Fourth amendment (same date), detail expansion at Matt's request ("as
detailed as possible with what we know, diagrams pseudo code logic if
needed"). No decision changed; D1–D7, model floor, no-compare and phase
estimates preserved. Added: external research evidence table (§2.3 —
status-flag dishonesty findings, DeLoop context-compression loops,
infinite-agentic-loops bounds, self-healing recovery budgets, tool-design
discipline, MCP); system architecture diagram + trust boundaries (§3.0);
configuration reference and provider pseudocode (§4.1–4.2); tool-result
status-flag envelope (§5.1), recovery budget + verification (§5.2.1),
novelty monitor (§5.3), bounds table (§5.4), agent-loop and dispatch
pseudocode (§5.5–5.6), turn sequence diagram (§5.7); pending-action
state machine + confirm pseudocode (§6.2); plugin lifecycle and
permission-intersection diagrams, invocation protocol, MCP transport,
annotated manifest, example walkthrough (§7.8–7.11); SSE event
catalogue (§8.1); data model, API endpoints, error taxonomy and
enumerated testing strategy (§9.1–9.4).

Fifth amendment (2026-12-22, **v6**), Matt's decision: **collapse core
tools to ~5; document the local-model floor.** Core built-ins go from
~25 (v5; old repo had 30 read + 1 write) to five: `run_report_query`
(one guarded query tool over approved reporting views via the existing
query-writer builder — model picks view/columns/filters, never writes
SQL), `search_all` (entity resolution), `get_record` (single-entity
detail), and the two draft-only write tools behind the confirmation
gate. Everything else is a plugin. New obligations the collapse creates
are specified in §5.0: per-view/per-column permission enforcement
server-side (margin/cost columns under the D3 finance scope), per-actor
schema summary that omits hidden views/columns, location-scope predicate
injection, result shaping/aggregation steering, and an old-catalogue
expressibility checklist as a Phase 1 gate (Q-01). Tool subsetting now
applies mainly to plugin tools; core reads are always offered. Callback
API exposes the three core read tools with identical enforcement.
`run_report_query` moves from Phase 2 to Phase 1 (it is now the main
read path); **phase estimates are unchanged** — fewer handlers offset by
the permission registry/schema-summary work, stated explicitly in §10.
Local-model floor (§4): Qwen3.5 9B documented minimum (BFCLv4 66.1,
~6.6GB Q4, Apache 2.0), Gemma 4 12B alternative, MoE tier recommended
where hardware allows (LFM2.5-24B-A2B — publisher benchmarks, custom
licence caveat — and/or Qwen 35B-A3B class), LFM2.5-8B-A1B noted,
gpt-oss-20b explicitly not recommended (Aug 2025, superseded), sub-9B
still not a design target (LFM3-1.7B publisher claims unverified).
Cloud cheap model (DeepSeek V4.1 Flash / Muse Ember 1.1) remains the
recommendation; local is the privacy/offline option. D1–D7 unchanged in
substance; D3/D6 wording updated to match.
