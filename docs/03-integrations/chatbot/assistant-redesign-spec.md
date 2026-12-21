# Warehouse² AI Assistant — Redesign Spec (BYO Expert + Community Plugins)

Status: decisions D1-D7 recorded 2026-12-21, ready for phased build · Date: 2026-12-21 · Grounded in repo `msbuk1/warehouse2` @ `c9479f5` (2026-12-20)

## 1. Purpose and positioning

"Bring your own expert": an assistant inside Warehouse² that answers questions
over the live ledger and drafts actions, powered by a model the **owner**
chooses and pays for (or runs free locally) — cheap OpenAI-compatible cloud
APIs (DeepSeek, MiMo, GLM, OpenRouter) or a local Ollama box. No bundled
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
- **ADR-0002 (Sema4.ai Action Server)**: recommend superseding. It adds a
  second runtime + RCC/conda packaging to solve isolation/observability that
  this spec gets from the existing worker, job queue, audit service and a
  small plugin host (§7). MCP/OpenAPI tool exposure can be added later
  without Sema4. Needs a new ADR either way (working rule 2).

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

### 3.1 New runtime dependency

`httpx>=0.28,<1` promoted to runtime deps (already the dev HTTP client
family; async streaming client for provider + plugin host calls). No vendor
LLM SDK — the OpenAI-compatible wire format is the abstraction. Manifest
parsing: use stdlib `tomllib` (plugin.toml) to avoid a YAML dependency, or
JSON manifest. **Decision D1 (§11).**

## 4. Provider layer (BYO expert)

One client speaking `POST {base_url}/chat/completions` with `tools`,
`tool_choice: auto`, streaming. That covers OpenRouter, DeepSeek, MiMo, GLM,
OpenAI, and Ollama (`http://localhost:11434/v1`, key optional) — Ollama's
OpenAI-compatible endpoint supports tool calling for capable models.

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
pattern as the query writer), UI hides the panel.

Admin UI may *override* model/base URL/key at runtime for non-technical
owners: stored in a settings table, key encrypted with the existing
`FieldCipher` (Fernet, `core/field_crypto.py`), never returned by any API
(masked `••••1234`), change requires `assistant:admin` + re-authentication
(`require_reauthentication`, as identity administration does). Env wins over
DB if both set; UI shows which source is active. **Decision D2** — env-only
for MVP is simpler and safer; DB override is the SME-friendly option.

Cost guardrails: per-request iteration cap, max output tokens, per-user rate
limit (DB-backed or in-process token bucket keyed by user — single-process
API assumption documented), optional daily token budget using provider
`usage` in responses, surfaced in admin UI. Cheap-model reality: tool
calling quality varies; ship a tested-models list in docs (2–3 cheap cloud +
1–2 local) rather than promising any model works.

Data-egress honesty: admin settings screen states plainly where prompts go
(endpoint host), and the panel shows a small "cloud model" / "local model"
indicator. Local Ollama = nothing leaves the box; say so, it's a selling
point.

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
| `create_draft_purchase_order` ✎ | planning planned POs / purchasing | `purchasing:order:create` |
| `create_draft_sales_order` ✎ | sales/orders (status 10 Planned) | `sales:order:create` |

✎ = write tool → pending-action confirmation (§6), draft status only.

Analytical questions: rather than raw SQL (DD-002 stands), offer a
`run_report_query` tool that compiles through the **existing query-writer
builder** over the 11 approved `reporting_*` views, executed under the
read-only reporting role with its caps/timeout/audit. The model picks a view
+ filters from a schema summary; it never writes SQL. This reuses feature
22's safety story wholesale. Raw-SQL mode is **not** exposed to the model.

Tool results: compact JSON, Decimal-as-string (house rule), hard size cap
with explicit `truncated: true` marker (chat_findings #8), structured
errors (`{error: {code, message}}`) the model can recover from. Loop
detection by `(tool, args-fingerprint)` — same call twice = stop and
explain (chat_findings #5). Glossary: adapt
`docs/03-integrations/chatbot/WAREHOUSE_GLOSSARY.md` into the system prompt,
updated to current vocabulary (status codes 10–99, WAC, FEFO/FIFO).

## 6. Confirmation gate (pending actions)

Carries DD-003 forward, fixing its known flaw (in-memory `pending.py`):

- Write tool call → validate args (Pydantic), check permission, create
  `pending_action` row: actor, conversation, tool name, args JSON,
  human-readable summary (rendered server-side from args, not by the model),
  status `PENDING`, `expires_at` = now + 30 min (configurable), idempotency
  key.
- SSE event `confirmation_required` with the summary; UI renders an
  approve/reject card. The model is told the action is awaiting confirmation
  and must not claim it happened.
- `POST /assistant/pending/{id}/confirm` (same actor only, `assistant:use`
  + the tool's own permission re-checked) executes via the domain use-case,
  marks `EXECUTED` with resulting entity id; reject → `REJECTED`; expiry
  swept lazily + by worker. Double-confirm is idempotent (same key).
- Draft-only is structural: write tools map only to create-draft use cases.
  Posting/approving stays in the normal UI with its existing approval
  thresholds/segregation (ADR-0029) untouched.
- Every step audited via `AuditService` (`assistant.pending_created /
  confirmed / rejected / expired`, privileged=false; plugin-originated
  actions record plugin id in reason/entity fields).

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
- History: server-side conversations (per user, list/resume/delete) —
  supersedes sessionStorage-only; panel keeps last conversation open across
  navigation. Retention configurable; delete is hard delete of messages
  (audit events remain).
- Admin screens under existing identity/settings area: provider settings
  (masked key, test-connection button → provider `/models` or 1-token
  completion), plugin list/install/approve/enable/disable, usage/budget.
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
  owners can set metadata-only).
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
| 0 | ADR superseding ADR-0002 + canonical-model rules (`AST-01…`), glossary refresh | 1–2d |
| 1 MVP | Provider client + config + capabilities; engine loop; ~12 read tools; SSE chat endpoint; panel UI with suggestions/page context; conversations; audit; rate limit | 8–12d |
| 2 Writes | Pending actions + confirmation UI; draft PO + draft sales order tools; `run_report_query` tool over query-writer builder | 4–6d |
| 3 Plugins | Manifest/loader/host (subprocess JSON protocol), install/approve UI, callback API + tokens, secrets, example plugins ×3, author guide + template | 10–15d |
| 4 Registry | Index repo + browse/install-by-hash UI, upgrade diffs, signing (optional) | 5–8d |
| Later | Async plugin jobs via worker, MCP exposure of tools, document Q&A, voice, per-user budgets | — |

Demo-instance note: assistant ships **disabled**; demo can enable with a
cheap model + tight budget, or local-only messaging. Plugin root and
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
- **D6** Default/example model to document and test against (cheap cloud):
  DeepSeek vs GLM vs MiMo — pick one primary for the tested-models list.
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
