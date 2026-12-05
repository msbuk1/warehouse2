# AI Chatbot — Sprint Plan

## Sprint 0: Skeleton

**Goal:** Chat endpoint that streams LLM responses with schema context. No tools yet.

### Tasks

| # | Task | Files | Test |
|---|------|-------|------|
| 0.1 | Create `app/chat/` package with `__init__.py` | `app/chat/__init__.py` | Package imports cleanly |
| 0.2 | Create `ChatEngine` class with provider loading from SystemConfig | `app/chat/engine.py` | Instantiates with config |
| 0.3 | Create LLM provider abstraction (OpenRouter via openai-python client) | `app/chat/provider.py` | Can call API, get response |
| 0.4 | Build schema summary generator (condensed model definitions) | `app/chat/schema.py` | Returns string with table/column info |
| 0.5 | Create `/api/chat` POST endpoint with SSE streaming | `app/routes/chat_routes.py` | POST message → receive stream |
| 0.6 | Register chat blueprint in `app/__init__.py` | `app/__init__.py` | Endpoint accessible |
| 0.7 | Add `chatbot:use` permission to RBAC seed | `app/models.py` | Permission exists after seed |
| 0.8 | Add chatbot config defaults to SystemConfig seed | `app/models.py` | Config keys exist after seed |
| 0.9 | Manual test: ask "What tables exist?" → LLM answers from schema | — | Verified in browser/curl |

**Definition of Done:** Can send a message to `/api/chat` and receive a streamed factual response about the database schema. No tools, no write operations.

---

## Sprint 1: First Read Tool

**Goal:** LLM can search for products by name/SKU/barcode.

### Tasks

| # | Task | Files | Test |
|---|------|-------|------|
| 1.1 | Create `app/chat/tools.py` with tool registry | `app/chat/tools.py` | Tools dict is importable |
| 1.2 | Implement `search_products` tool (fuzzy match on sku, name, barcode via Product + ProductBarcode) | `app/chat/tools.py` | Returns matching products |
| 1.3 | Wire tool calling loop into ChatEngine (detect tool call → execute → feed back → continue) | `app/chat/engine.py` | Multi-turn tool loop works |
| 1.4 | Add tool definitions to system prompt (JSON schema for each tool) | `app/chat/schema.py` | LLM sees tool signatures |
| 1.5 | Manual test: "Find USB cables" → search_products called → results formatted | — | Verified |

**Definition of Done:** "Find USB cables" triggers `search_products`, returns matching products, LLM formats a readable response.

---

## Sprint 2: All Read Tools

**Goal:** LLM can answer analytical queries across all warehouse data.

### Tasks

| # | Task | Files | Test |
|---|------|-------|------|
| 2.1 | Implement `search_customers` tool | `app/chat/tools.py` | Fuzzy customer search |
| 2.2 | Implement `search_suppliers` tool | `app/chat/tools.py` | Fuzzy supplier search |
| 2.3 | Implement `get_stock_levels` tool (aggregate InventoryBalance) | `app/chat/tools.py` | Stock levels by location |
| 2.4 | Implement `get_product_info` tool (product + ProductWarehouse) | `app/chat/tools.py` | Full product detail |
| 2.5 | Implement `get_customer_orders` tool (SalesOrder + lines, date range) | `app/chat/tools.py` | Customer order history |
| 2.6 | Implement `get_supplier_pos` tool (PlannedPurchaseOrder, date range) | `app/chat/tools.py` | Supplier PO history |
| 2.7 | Implement `get_transaction_history` tool (StockLog, newest first) | `app/chat/tools.py` | Transaction log |
| 2.8 | Implement `get_backorder_summary` tool (unfulfilled SO lines) | `app/chat/tools.py` | Backorder report |
| 2.9 | Add all tool definitions to system prompt | `app/chat/schema.py` | All tools visible to LLM |
| 2.10 | Multi-step test: "What has customer X ordered?" → search_customer → get_customer_orders → summarize | — | Verified |
| 2.11 | Multi-step test: "Show stock levels for product Y" → search_products → get_stock_levels → summarize | — | Verified |

**Definition of Done:** LLM can resolve entities, chain tools, and answer multi-step analytical queries.

---

## Sprint 3: Write Tool with Confirmation

**Goal:** LLM can create draft POs after explicit user confirmation.

### Tasks

| # | Task | Files | Test |
|---|------|-------|------|
| 3.1 | Implement `create_draft_po` tool (creates PlannedPurchaseOrder + lines, status=DRAFT) | `app/chat/tools.py` | Draft PO created |
| 3.2 | Add confirmation protocol to ChatEngine (detect write intent → pause → ask user → wait for confirmation → execute) | `app/chat/engine.py` | Confirmation flow works |
| 3.3 | Add `required_by` auto-calculation (today + product.lead_time_days) | `app/chat/tools.py` | Dates calculated correctly |
| 3.4 | Manual test: "Create a PO for 100 USB cables from Supplier Y" → search → confirm → create | — | Verified |
| 3.5 | Negative test: LLM cannot post, approve, or transition documents | — | Verified blocked |

**Definition of Done:** LLM can create draft POs with user confirmation. Cannot perform any other state transitions.

---

## Sprint 4: UI Panel

**Goal:** Slide-out chat panel in the Warehouse UI.

### Tasks

| # | Task | Files | Test |
|---|------|-------|------|
| 4.1 | Add chat toggle icon (💬) next to profile icon in top navbar | `templates/layout.html` (or base) | Icon visible |
| 4.2 | Create slide-out panel HTML/CSS (right side, 400px width, slide animation) | `templates/chat/panel.html` | Panel slides in/out |
| 4.3 | Implement `chat.js` — SSE client, message rendering, typing indicator | `static/js/chat.js` | Messages stream in |
| 4.4 | Wire send button + Enter key to POST `/api/chat` | `static/js/chat.js` | Messages send |
| 4.5 | Display tool execution status ("Searching products...") | `static/js/chat.js` | Tool status visible |
| 4.6 | Handle errors ("AI service unavailable", "No results found") | `static/js/chat.js` | Errors display gracefully |
| 4.7 | Full end-to-end test: open panel → ask question → see streamed response | — | Verified |

**Definition of Done:** User can open chat panel, ask questions, see streamed responses with tool execution status.

---

## Sprint 5: Settings Page

**Goal:** Admin can configure LLM provider, model, and API key.

### Tasks

| # | Task | Files | Test |
|---|------|-------|------|
| 5.1 | Add chatbot settings section to admin settings page | `templates/admin/settings.html` | Settings visible |
| 5.2 | Provider dropdown (OpenRouter / Ollama / Custom) | `templates/admin/settings.html` | Dropdown works |
| 5.3 | API URL field, API key field (masked), model field | `templates/admin/settings.html` | Fields save |
| 5.4 | "Test Connection" button — sends ping to configured provider | `static/js/settings.js` | Test succeeds/fails |
| 5.5 | Encrypt API key at rest (Fernet encryption in SystemConfig) | `app/models.py` | Key encrypted in DB |
| 5.6 | Only users with `admin:settings` permission can access | `routes/admin_routes.py` | Permission enforced |

**Definition of Done:** Admin can configure, save, and test LLM provider connection. API key stored encrypted.
