# Warehouse App — Glossary & Taxonomy

Reference document for the chatbot. Defines document types, status flows,
terminology, and tool mappings.

---

## Document Types

### Sales Order (SO)
- **What:** An order from a customer to buy products.
- **Owner:** Customer-facing. Created by sales staff.
- **Key fields:** order_number (e.g. SO-20260612-002), customer, order_date, required_date, status, total_value.
- **Lines:** SalesOrderLine — product, quantity_ordered, quantity_fulfilled, unit_price.
- **Tools:** `get_sales_orders`, `get_customer_orders`, `get_order_by_number`

### Purchase Order (PO)
- **What:** A formal order sent to a supplier to buy products. Real, committed document.
- **Owner:** Procurement. Created by releasing planned POs.
- **Key fields:** po_number (e.g. PO-20260618-003), supplier, warehouse, order_date, expected_date, status, total_amount.
- **Lines:** PurchaseOrderLine — product, quantity, quantity_received, unit_cost.
- **Tools:** `get_purchase_orders`, `get_purchase_order_by_number`

### Planned Purchase Order (Planned PO)
- **What:** A proposal/recommendation to order a product. Planning document, not a real PO.
- **Owner:** System-generated or chatbot-created. Must be released to become a real PO.
- **Key fields:** id (auto-increment), product, supplier, quantity_recommended, status.
- **Lines:** PlannedPurchaseOrderLine — product, quantity, unit_cost.
- **Tools:** `get_planned_pos`, `get_supplier_pos`, `create_draft_po` (write)

### Stock Transaction (StockLog)
- **What:** A record of stock movement — goods received, shipped, moved, or adjusted.
- **Owner:** Warehouse operations.
- **Key fields:** doc_number, product, log_type, quantity (negative for OUT), warehouse, timestamp.
- **Tools:** `get_transaction_history`

---

## Status Flows

### Sales Order
```
DRAFT → CONFIRMED → PARTIALLY_FULFILLED → SHIPPED → CLOSED
                                                        ↓
                                                   CANCELLED
```
- **DRAFT:** Being built, lines can be edited.
- **CONFIRMED:** Committed to fulfil. Stock allocated.
- **PARTIALLY_FULFILLED:** Some lines shipped, some outstanding.
- **SHIPPED:** All goods dispatched.
- **CLOSED:** Order complete and archived.
- **CANCELLED:** Abandoned at any point.

### Purchase Order (real PO)
```
DRAFT → CONFIRMED → PARTIALLY_RECEIVED → RECEIVED
                                              ↓
                                         CANCELLED
```
- **DRAFT:** Being prepared.
- **CONFIRMED:** Sent to supplier.
- **PARTIALLY_RECEIVED:** Some goods received, some outstanding.
- **RECEIVED:** All goods received and inspected.
- **CANCELLED:** Abandoned.

### Planned Purchase Order
```
DRAFT → APPROVED → ORDERED → RECEIVED
```
- **DRAFT:** Proposal created, not yet reviewed.
- **APPROVED:** Reviewed and authorised for ordering.
- **ORDERED:** Released into a real PO.
- **RECEIVED:** Goods received against this plan.

---

## Terminology

| User says | Means | Filter |
|-----------|-------|--------|
| "open orders" (SO) | Active customer orders | DRAFT, CONFIRMED, PARTIALLY_FULFILLED |
| "completed orders" (SO) | Finished customer orders | SHIPPED, CLOSED |
| "all orders" (SO) | Every order regardless of status | No filter |
| "open POs" | Active purchase orders | DRAFT, CONFIRMED, PARTIALLY_RECEIVED |
| "received POs" | Completed purchase orders | RECEIVED |
| "planned POs" / "PO proposals" | Planning documents | PlannedPurchaseOrder table |
| "backorders" | Unfulfilled SO lines | SO lines where quantity_ordered > quantity_fulfilled |
| "low stock" | Below reorder level | Available stock < reorder_level |
| "slow-moving" | Low sales velocity relative to stock | <1 sale/month or zero sales in 90 days |
| "dead stock" | No sales in 90 days with stock on hand | Zero velocity, positive stock |
| "overstocked" | More than 6 months of demand in stock | Stock > monthly_velocity × 6 |

**Important:** When the user mentions a word that could be a category ("electronics", "hardware") or type ("refrigerated", "beverages"), use `get_products_by_category` or `get_products_by_type` — do NOT search for a product with that name. Categories: Electronics, Hardware, Office Supplies, Cleaning, Packaging, Safety Equipment, Beverages.

---

## Stock Calculations

- **Available stock** = quantity_on_hand − quantity_allocated
- **Allocation** = stock committed to specific SO lines (not yet shipped)
- **Safety stock** = minimum buffer to prevent stockouts (configured per product/warehouse)
- **Reorder level** = threshold that triggers replenishment (safety_stock + lead_time_demand)
- **Turnover rate** = total_out_qty / avg_stock over period
- **Days of stock** = current_stock / (total_out / days)
- **Years of stock** = on_hand / (daily_velocity × 365)

---

## Tool Mapping

| Question pattern | Tool to use |
|-----------------|-------------|
| "search for X" / ambiguous query | `search_all` |
| "show me stock for X" | `get_stock_levels(product_name=...)` |
| "what do we have for X?" | `get_product_info(product_id=...)` |
| "electronics products" / "hardware items" | `get_products_by_category(category_name=...)` |
| "refrigerated items" / "beverages" | `get_products_by_type(type_name=...)` |
| "show categories" | `search_categories()` |
| "how many orders with customer X" | `get_customer_orders(customer_id=...)` — no status filter |
| "list open sales orders" | `get_sales_orders(status='CONFIRMED')` or `get_sales_orders()` for all |
| "SO-20260612-002" (order number) | `get_order_by_number(order_number=...)` |
| "show POs" / "purchase orders" | `get_purchase_orders()` — real POs |
| "PO-20260618-003" (PO number) | `get_purchase_order_by_number(po_number=...)` |
| "planned POs" / "PO proposals" | `get_planned_pos()` |
| "what's low stock?" | `get_low_stock_items()` |
| "slow-moving inventory" | `get_slow_moving_inventory()` |
| "inventory health check" | `get_inventory_health()` |
| "what's happening?" / overview | `get_quick_stats()` |
| "what does this customer buy?" | `get_customer_purchase_history(customer_id=...)` |
| "how fast does X sell?" | `get_sales_trends(product_name=...)` |
| "is supplier X reliable?" | `get_supplier_performance(supplier_id=...)` |
| "can we ship this order?" | `get_order_fulfillment_status(order_id=...)` |
| "what should I suggest to X?" | `get_customer_recommended_items(customer_id=...)` |
| "who are our biggest suppliers?" | `get_purchase_spend_by_supplier()` |
| "are we making money on X?" | `get_customer_margin_report(customer_id=...)` |
| "show approved POs" | `get_purchase_orders(status='CONFIRMED')` |
| "create a PO for X" | `create_draft_po(product_id=..., quantity=...)` — requires confirmation |

---

## Key Rules

1. **NEVER fabricate data.** Only use provided tools.
2. **Resolve entities first.** Name → search tool → ID → action tool.
3. **Multiple matches → ask.** No matches → suggest alternatives.
4. **Write tools require confirmation.** Show summary, wait for user OK.
5. **Only draft documents.** Cannot post, approve, or transition.
6. **Don't repeat tool calls.** Use results already obtained.
7. **Always respond.** Empty results → tell the user explicitly.
8. **Never fabricate tool results.** If a tool returned data, USE that data. Do not say "no items found" when the tool returned items. Do not say "I couldn't find" when the tool returned results.
9. **Plan before executing.** For complex queries, outline what you'll check.
10. **Classify by urgency.** 🔴 Critical, 🟠 Warning, 🟡 Caution, ✅ OK.
11. **Analyse root causes.** For "why" questions, check stock + velocity + POs + lead times.
12. **Proactive suggestions.** If stock >> demand, suggest reviewing open POs.
13. **Link to pages.** When listing entities, include markdown links using RELATIVE paths only — never use https:// or full domains. Products MUST use the numeric ID: `[SKU — Name](/products/86)`. Orders: `[SO-20260612-002](/sales/orders)`. POs: `[PO-20260618-003](/purchase/orders)`. Customers: `[Name](/master/customers)`.

**CRITICAL: URLs must start with / only. WRONG: https://example.com/products/5. RIGHT: /products/5**

---

## Page URLs

| Entity | URL pattern |
|--------|-------------|
| Product detail | `/products/<id>` |
| Products list | `/products` |
| Product categories | `/products/categories` |
| Product types | `/products/types` |
| Sales orders list | `/sales/orders` |
| Purchase orders list | `/purchase/orders` |
| Customers | `/master/customers` |
| Inventory analytics | `/analytics` |
