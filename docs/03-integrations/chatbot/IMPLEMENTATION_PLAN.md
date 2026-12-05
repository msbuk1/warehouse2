# Chatbot Improvement & Optimization Plan

This plan addresses performance, stability, and UX enhancements for the Warehouse chatbot based on internal code review findings.

## Phase 1: Robustness & Performance (Foundational)
*   **Goal:** Eliminate N+1 queries, stabilize tool execution, and ensure data integrity.
*   **Tasks:**
    *   [x] **Fix N+1 Queries:** Refactor `get_product_info` and `get_low_stock_items` using SQLAlchemy `joinedload` / `selectinload`.
    *   [x] **Tool Caching:** Implement `@lru_cache` on `search_*` tools to reduce redundant DB calls.
    *   [x] **Robust Loop Detection:** Replace current consecutive-name heuristic with a fingerprinting mechanism tracking `(tool_name, frozenset(args.items()))` pairs.
    *   [x] **Fix Security Context:** Replace direct `current_user` usage in `tools.py` with an explicit `user_id` parameter passed through the chat engine.

## Phase 2: UX Integration (Context & Discovery)
*   **Goal:** Make the chat feel like part of the warehouse UI rather than a separate tool.
*   **Tasks:**
    *   [x] **Context Injection:** Update `app/routes/chat_routes.py` and `app/chat/engine.py` to inject `CURRENT_CONTEXT` (page, document ID, entity status) into the system prompt.
    *   [x] **Smart Suggestions:** Update `app/templates/includes/chat_panel.html` to inject a `suggestions` array based on the current `url_for` endpoint (e.g., if on `/products/detail`, show stock-related prompts).
    *   [x] **Frontend Click-Handlers:** Update `static/js/chat.js` to handle suggestion-button clicks by inserting the text into the input field or sending it immediately.

## Phase 3: Operations & Reliability
*   **Goal:** Audit-ready, production-stable chatbot.
*   **Tasks:**
    *   [x] **Structured Error Handling:** Engine-level `try/except` in `_execute_tool_calls()` catches all tool exceptions and returns `tool_error` SSE events with the error message.
    *   [x] **Conversation Export:** Download button in chat panel header serializes `chatHistory` to a Markdown file and triggers browser download.
    *   [x] **Pending Write TTL/Persistence (Future-proofing):** `pending.py` stores `created_at` timestamp, checks `_TTL_SECONDS` (30 min) on retrieval, auto-expires stale entries.

## Success Criteria
1.  **Performance:** No N+1 queries in logs during standard tool usage.
2.  **Robustness:** No "tool loops" detected for valid multi-step sequences.
3.  **UX:** Bot correctly identifies and acts on current page context without asking for redundant IDs.

## Sprint 4: Extra Tools
### New Tools Added
| Tool | Description |
|------|-------------|
| `get_customer_purchase_history` | What a customer bought over N months — product summary + recent line detail |
| `get_sales_trends` | Sales velocity per product (daily/monthly), order count, date range. Filter by product or see top sellers |

### System Prompt Updates
- Rule 7b: Directs LLM to use `get_customer_purchase_history` for "what does this customer usually buy?"
- Rule 7c: Directs LLM to use `get_sales_trends` for velocity/trends questions
- Rule 7d: Directs LLM to use `get_supplier_performance` for supplier reliability questions
- Rule 7e: Directs LLM to use `get_order_fulfillment_status` for "can we ship this?" questions
- Rule 7f: Directs LLM to use `search_all` for ambiguous queries

## Sprint 5: P2 Tools
### New Tools Added
| Tool | Description |
|------|-------------|
| `get_supplier_performance` | On-time delivery rate, avg lead time, receipt completion rate for a supplier |
| `get_order_fulfillment_status` | Per-line stock availability check — can we ship this order? |
| `search_all` | Universal search across products, customers, suppliers, orders |

### Tool Count: 18 (up from 15)

## Sprint 6: P3 Tools
### New Tools Added
| Tool | Description |
|------|-------------|
| `get_quick_stats` | Dashboard summary — open orders, low stock, backorders, recent txns, entity counts |
| `get_customer_recommended_items` | "Customers who bought X also bought Y" collaborative filtering |
| `get_purchase_spend_by_supplier` | Aggregated spend by supplier — total, PO count, avg order value |
| `get_customer_margin_report` | Revenue vs. cost per customer — gross margin, margin %, product breakdown |

### System Prompt Updates
- Rule 7g: Overview/summary → `get_quick_stats`
- Rule 7h: Customer recommendations → `get_customer_recommended_items`
- Rule 7i: Supplier spend → `get_purchase_spend_by_supplier`
- Rule 7j: Customer profitability → `get_customer_margin_report`

### Tool Count: 22 (up from 18)

## Polish & Extras
### JS Cleanup
- Removed `var $panel = $('#chatPanel')` redeclaration inside `sendMessage()` — now uses the module-level `$panel`.

### Entity-Level Context on Form Pages
- Sales order form (`/sales/orders/new?draft=ID`): Passes `current_entity_name` (order number), `current_entity_type`, `current_entity_id`, `current_entity_status` when editing.
- Purchase order form (`/purchase/orders/new?draft=ID`): Same pattern for purchase orders.
- All entity context flows through the existing `data-entity-*` → `page_context` pipeline automatically.
- Extensible via `{% block chat_entity_context %}` in base.html — any page can set entity context variables.
