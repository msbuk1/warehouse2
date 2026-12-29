# AI Chatbot — Design Document

## Overview

An AI-powered chatbot integrated into the Warehouse Flask UI as a slide-out panel. The chatbot uses an LLM (configurable provider) with structured tool access to answer natural language queries about warehouse data and perform limited write operations (draft-only).

## Design Decisions

### DD-001: LLM Provider — Pluggable, Cloud-First

**Status:** Accepted

The chatbot supports multiple LLM providers configured via `SystemConfig`:
- `openrouter` (default) — access to Claude, GPT-4o, etc.
- `ollama` — local models
- `custom` — any OpenAI-compatible API

Configuration stored in `SystemConfig`:
| Key | Type | Default |
|-----|------|---------|
| `chatbot.enabled` | bool | `false` |
| `chatbot.provider` | string | `openrouter` |
| `chatbot.api_url` | string | `https://openrouter.ai/api/v1/chat/completions` |
| `chatbot.api_key` | string | `""` |
| `chatbot.model` | string | `anthropic/claude-sonnet-4` |
| `chatbot.max_tokens` | int | `2000` |
| `chatbot.temperature` | float | `0.1` |
| `chatbot.max_tool_iterations` | int | `5` |

### DD-002: Tool-Based Architecture (Not Raw SQL)

**Status:** Accepted

The LLM interacts with warehouse data through structured Python tools, NOT raw SQL generation. Each tool maps to a specific query pattern against the existing models.

**Read tools (22 total):**

| Tool | Description |
|------|-------------|
| `search_products` | Fuzzy match on sku, name, barcode (cached) |
| `search_customers` | Fuzzy match on code, name (cached) |
| `search_suppliers` | Fuzzy match on code, name (cached) |
| `get_stock_levels` | Aggregate InventoryBalance across locations |
| `get_product_info` | Full product + warehouse config + stock (N+1 optimized) |
| `get_customer_orders` | SalesOrder + lines for customer, filterable by status |
| `get_supplier_pos` | PlannedPurchaseOrder for supplier, filterable by status |
| `get_transaction_history` | StockLog entries, filterable by product, type, date range |
| `get_backorder_summary` | Unfulfilled sales order lines |
| `get_sales_orders` | SalesOrders filterable by status, customer, date range |
| `get_order_by_number` | Direct lookup by order number (e.g. SO-20260612-002) |
| `get_low_stock_items` | Products below reorder level, sorted by shortfall (N+1 optimized) |
| `get_customer_purchase_history` | What a customer bought over N months — summary + detail |
| `get_sales_trends` | Sales velocity per product (daily/monthly), order count |
| `get_supplier_performance` | On-time delivery rate, avg lead time, receipt completion |
| `get_order_fulfillment_status` | Per-line stock availability — can we ship this order? |
| `search_all` | Universal search across products, customers, suppliers, orders |
| `get_quick_stats` | Dashboard summary — open orders, low stock, backorders, txns |
| `get_customer_recommended_items` | "Customers who bought X also bought Y" collaborative filtering |
| `get_purchase_spend_by_supplier` | Aggregated spend by supplier — total, PO count, avg value |
| `get_customer_margin_report` | Revenue vs. cost per customer — margin %, product breakdown |

**Write tools (draft-only, always confirm):**

| Tool | Description |
|------|-------------|
| `create_draft_po` | Creates PlannedPurchaseOrder with status=DRAFT |

### DD-003: Write Operations — Draft Only, Always Confirm

**Status:** Accepted

The chatbot can ONLY create draft documents (status=DRAFT). It cannot post, approve, cancel, or transition any document. Before calling a write tool, the LLM must summarize the action and receive explicit user confirmation.

### DD-004: Streaming via SSE

**Status:** Accepted

Chat responses use Server-Sent Events (SSE) for streaming. Client sends a regular POST to `/api/chat`, receives a text/event-stream response with chunks. 90-second activity-based timeout via AbortController.

### DD-005: Conversation History — Client-Side with Session Persistence

**Status:** Accepted

Message history is stored in browser `sessionStorage` (persists across page loads within the same tab). Rolling window of last 30 messages sent to the LLM for context. Panel re-renders messages from sessionStorage on open.

### DD-006: Permission Model

**Status:** Accepted

New RBAC permission: `chatbot:use`. Only users with this permission can access the chat endpoint. Admin role gets it by default.

### DD-007: Rate Limiting

**Status:** Accepted

Per-user provider calls per minute, including internal retries: 15 per minute per user, enforced by the server-side `assistant_usage_counter` (PostgreSQL, atomic across workers). Returns HTTP 429 `RATE_LIMITED` when exceeded.

### DD-008: Page Context Injection

**Status:** Accepted

The chat panel auto-detects the current page from `request.endpoint` and passes page/entity context (page name, entity type, ID, name, status) to the system prompt. This lets the LLM answer context-aware questions without requiring the user to specify entity IDs.

### DD-009: Smart Suggestions

**Status:** Accepted

Page-specific suggestion buttons are shown when the chat panel opens. A JS mapping of endpoint names to suggestion prompts reduces the "blank page" problem. Clicking a suggestion sends the message immediately.

### DD-010: Conversation Export

**Status:** Accepted

Download button in the chat panel header serializes `chatHistory` from sessionStorage to a Markdown file and triggers browser download. No server endpoint needed — entirely client-side.

## Architecture

```
Browser (Warehouse UI)
  └─ Slide-out Panel (right)
       ├─ Smart Suggestions (page-specific)
       ├─ Export Button (download .md)
       └─ POST /api/chat ──► Flask ChatEngine
                                  │
                    ┌─────────────┼─────────────┐
                    ▼             ▼             ▼
              LLM Provider   Tool Router    Context
              (pluggable)    (structured)   (schema+history+page)
                    │             │
                    │    ┌────────┴────────┐
                    │    │ 21 Read Tools   │
                    │    │ 1 Write Tool    │
                    │    └─────────────────┘
                    ▼
              Ollama / OpenRouter / Custom
```

## File Structure

```
app/
  chat/
    __init__.py          — Package init
    engine.py            — Core streaming + tool loop + confirmation protocol
    tools.py             — All tool definitions (22 tools)
    provider.py          — LLM provider abstraction (httpx streaming)
    schema.py            — Schema summary builder
    pending.py           — In-memory pending write storage (30-min TTL)
  routes/
    chat_routes.py       — /api/chat endpoint (rate-limited, context-aware)
  templates/
    includes/
      chat_panel.html    — Slide-out panel with suggestions + export
  static/
    js/
      chat.js            — Chat UI (SSE client, sessionStorage, suggestions, export)
docs/
  chatbot/
    DESIGN.md            — This document
    IMPLEMENTATION_PLAN.md — Full sprint plan with all tasks
    chat_findings.md     — Code review findings
    extra_features.md    — Feature suggestions
```

## API Endpoint

```
POST /api/chat
  Body: {
    message: string,
    history: [{role, content, tool_calls?}],
    confirm: bool,
    context: {page, entity_type, entity_id, entity_name, entity_status}
  }
  Auth: login_required + chatbot:use permission
  Rate limit: 15 req/60s per user
  Response: text/event-stream
    Events: {type: "text", content: "..."}
            {type: "tool_start", name: "...", tool_call_id: "..."}
            {type: "tool_result", name: "...", summary: "..."}
            {type: "tool_error", name: "...", summary: "..."}
            {type: "confirmation_required", pending_writes: [...]}
            {type: "error", message: "..."}
            {type: "done"}
```

## System Prompt (Rules Summary)

```
RULES:
1. NEVER fabricate data. Only use provided tools.
2. Resolve entities via search tools first. Order numbers → get_order_by_number directly.
3. Multiple matches → list and ask. No matches → suggest alternatives.
4. Write operations require confirmation. One search_products call to get ID, then proceed.
5. ONLY create draft documents. No posting/approving.
6. Don't repeat tool calls already made.

TOOL SELECTION GUIDE:
- Short/ambiguous query → search_all
- Overview/summary → get_quick_stats
- Stock by product name → get_stock_levels(product_name=...) direct
- Purchase history → get_customer_purchase_history
- Sales trends/velocity → get_sales_trends
- Supplier reliability → get_supplier_performance
- Order fulfillment → get_order_fulfillment_status
- Customer recommendations → get_customer_recommended_items
- Supplier spend → get_purchase_spend_by_supplier
- Customer profitability → get_customer_margin_report

Format: Tables. Products as "SKU — Name". Keep responses concise.

CURRENT CONTEXT:
- User: {user_name} (role: {role})
- Current date: {today}
- Page: {page}                    ← auto-detected
- Current {entity_type}: {name}   ← when on form pages
- Status: {status}                ← when on form pages

DATABASE SCHEMA SUMMARY:
{schema_summary}
```

## Performance Optimizations

- **N+1 elimination:** `get_product_info` and `get_low_stock_items` use `joinedload` to fetch associations in single queries
- **Tool caching:** `@lru_cache(maxsize=128)` on `search_products`, `search_customers`, `search_suppliers`
- **Fingerprint-based loop detection:** Tracks `(tool_name, frozenset(args.items()))` tuples across iterations; catches same-tool-same-args duplicates, 3-consecutive, and ABAB patterns
- **User context injection:** Engine injects `user_id`/`user_name` into write tool args at call time — no Flask request-context globals in tools
- **Pending write TTL:** 30-minute expiry on pending writes in `pending.py`

## Open Questions

1. **Multi-worker deployment:** `pending.py` is in-memory. For multi-worker (gunicorn -w N), migrate to a database table or Redis.
2. **Schema auto-generation:** `schema.py` is hand-maintained. Could auto-generate from SQLAlchemy `inspect(db.engine)`.
3. **Multi-language:** Support for non-English queries? (Defer)
