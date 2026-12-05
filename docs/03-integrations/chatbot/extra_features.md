# Extra Feature Suggestions

## Sales & Purchase Tools

### 1. `get_customer_purchase_history(customer_id)`
Your `get_customer_orders` only shows current orders. A customer's historical purchases (past 6-12 months) would let the LLM answer "what do they usually buy?" and suggest reorder items.

### 2. `get_sales_trends(product_id, period='30d')`
Track which products sell most, seasonality, average monthly velocity. Useful when the user is building a PO — the LLM could say "this customer buys ~50 units/month of this item."

### 3. `get_customer_margin_report(customer_id)`
Revenue vs. cost (using moving_average_cost) per customer. Warehouse managers often need to know "are we making money on this account?"

### 4. `get_supplier_performance(supplier_id)`
On-time delivery rate, average lead time vs. quoted lead time, quality issues (returns/adjustments). Useful when deciding which supplier to use for a PO.

### 5. `get_purchase_spend_by_supplier(period='monthly')`
Aggregated spend data — "who are our biggest suppliers and how much did we spend with them this quarter?"

---

## Context-Aware Features

### 6. Context Injection: "You are viewing X"
Instead of the LLM guessing, pass the *current page context* into the system prompt. For example:

```
CURRENT CONTEXT:
- Page: Sales Order #SO-20260615-001
- Customer: Acme Corp (ID: 42)
- Status: DRAFT
- User is editing line items
```

The system prompt could include the current document's customer, status, and line items. Then the LLM can answer:
- "What are this customer's usual items?" → uses purchase history
- "Suggest 3 reorder items for this customer"
- "This customer has 2 open orders — want to see them?"

### 7. Smart Prompt Suggestions
On the frontend, based on the current page context, surface 2-3 clickable suggestions:

| Page | Suggested Prompts |
|------|-------------------|
| Customer detail | "Show their open orders", "What have they bought recently?", "Show their credit balance" |
| Product detail | "Show stock across warehouses", "Who are the suppliers?", "Show recent price history" |
| Sales Order | "What does this customer usually order?", "Check stock availability", "Suggest reorder items" |
| Low stock page | "Create draft POs for these items", "Show which suppliers carry these" |

### 8. `get_customer_recommended_items(customer_id)`
Uses collaborative filtering-lite: "customers who bought X also bought Y", or "this customer's top 5 most-purchased products". When the user is on a customer page, this is gold.

### 9. `get_order_fulfillment_status(order_id)`
A quick "can we ship this?" check — compares ordered quantities against available stock across warehouses. The LLM could proactively flag unfulfillable lines.

---

## Inventory & Operations

### 10. `get_stock_in_transit(supplier_id)`
For POs that have been approved/ordered but not yet received. Shows expected delivery dates.

### 11. `get_warehouse_capacity_report()`
Warehouse utilization — which warehouses are near capacity? Useful for planning new stock.

### 12. `get_product_alternatives(product_id)`
If a product is out of stock, suggest similar products (same category, similar price range, same suppliers).

### 13. `get_batch_expiry_report()`
If you use `product_batches` — show items nearing expiry. Critical for perishable goods.

---

## Generic/Platform

### 14. `get_quick_stats()`
A dashboard summary: total open orders, low stock count, backorder count, daily revenue. The LLM could surface this on idle days.

### 15. `search_all(query)`
A universal search across products, customers, suppliers, and orders. When the user gives a short ambiguous query like "USB cable" or "Acme", it tries all tables.

### 16. `get_user_activity(user_id, days=7)`
Audit trail — "what has this user done in the chatbot this week?" Useful for debugging and accountability.

---

## Priority Recommendations

| Priority | Feature | Why |
|----------|---------|-----|
| **1** | `get_customer_purchase_history` | Directly enables the "what do they usually buy?" use case |
| **2** | Context injection into system prompt | The single biggest UX improvement — makes the bot feel "aware" |
| **3** | Smart prompt suggestions (frontend) | Reduces friction — users click instead of typing |
| **4** | `get_sales_trends` | Enables proactive suggestions and reorder recommendations |
| **5** | `get_supplier_performance` | Makes the PO tool genuinely smarter |
