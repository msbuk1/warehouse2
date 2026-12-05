# Code Review Findings

## Issues Found

### 1. Security: `current_user` used in tool functions
In `tools.py`, `create_draft_po` uses `current_user.id` and `current_user.name` directly. These are Flask request-context globals and will fail outside a request context (e.g., background tasks, CLI scripts, or tests).

### 2. Bug: `get_stock_levels` missing `is_active` filter
`search_products`, `search_customers`, and `search_suppliers` all filter `is_active == True`, but `get_stock_levels` does not. This means stock queries can return results for discontinued/archived products.

### 3. N+1 queries in `get_product_info`
Inside the loop over `p.configs` and `p.balances`, individual `Warehouse.query.get()`, `StockLocation.query.get()`, and `Category.query.get()` calls fire separate DB queries. For a product with 5+ warehouse configs, that's 5+ extra queries.

### 4. N+1 in `get_low_stock_items`
Same pattern — `Product.query.get()` and `Warehouse.query.get()` inside a loop over configs.

### 5. Loop detection is fragile
The loop detection in `engine.py` checks for 3+ identical consecutive tool names or alternating pairs (ABAB). But legitimate multi-step tool chains (e.g., `search_products` → `search_suppliers` → `search_customers`) won't trigger it, while a real infinite loop of the *same* tool called twice in a row would only be caught if it's 3+ times. A tool called twice consecutively won't be flagged.

### 6. No input validation on tool parameters
`create_draft_po` checks `quantity <= 0` but doesn't validate types or ranges (e.g., negative numbers, extremely large quantities). Other tools have no validation at all.

### 7. `pending.py` is in-memory only
The comment acknowledges this, but it's worth flagging: if the Flask app restarts or runs with multiple workers, pending confirmations are lost.

### 8. Truncation loses context silently
In `_build_messages`, tool results are truncated to 1000 chars without any marker that truncation occurred. The LLM might make incorrect assumptions from partial data.

---

## Feature Suggestions

### High Priority
1. **Tool result caching** — `search_products` and `search_suppliers` are called frequently. A simple LRU cache (e.g., `functools.lru_cache` or per-request cache) would reduce DB load.

2. **Better loop detection** — Track `(tool_name, args_fingerprint)` pairs across iterations, not just consecutive names. If the same tool is called with the same args twice, that's a stronger loop signal.

3. **Structured error handling in tools** — Tools that query the DB should catch exceptions and return structured error dicts instead of crashing the stream.

### Medium Priority
4. **Write tool undo/rollback** — Allow the user to cancel a pending write before confirmation, or undo a recently created draft.

5. **Conversation export** — Let users export their chat history (useful for warehouse audit trails).

6. **Multi-warehouse awareness** — If the user has a default warehouse, use it as the default for stock queries and PO creation.

7. **Streaming tool results** — For large result sets (e.g., `get_sales_orders` with 20 results), stream partial results instead of waiting for the full tool result.

### Nice-to-Have
8. **Tool result pagination** — Add `offset`/`page` params to list tools so the LLM can fetch more than 20 results.

9. **Smart tool composition** — A `get_inventory_report` tool that combines stock levels, low-stock items, and backorders into a single summary.

10. **Rate limiting** — Protect against accidental tool call loops causing API cost spikes.
