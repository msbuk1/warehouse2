# Warehousing App — ROP + Batch Sizing Implementation Plan

## 📋 Overview

Extend your existing warehousing app to automatically calculate optimal purchase order quantities based on Reorder Point (ROP) breaches, supplier MOQs, packaging multiples, and safety stock buffers. The system will generate **Planned Purchase Orders** that operators can review, approve, or auto-approve before sending to suppliers.

---

## 🗄️ Phase 1: Database Schema Changes

### New Tables

| Table                     | Purpose                                                            | Key Fields                                                                   |
| ------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `supplier_product_moq`    | Store MOQ and packaging rules per supplier/product                 | `product_id`, `supplier_id`, `min_order_quantity`, `packaging_multiple`      |
| `planned_purchase_orders` | Draft POs awaiting approval                                        | `product_id`, `warehouse_id`, `quantity_ordered`, `status`, `estimated_cost` |
| `planned_po_lines`        | Multi-product PO line items (optional, if you want multi-line POs) | `planned_po_id`, `product_id`, `quantity`, `unit_cost`                       |

### SQL Migration Script

```sql
-- Supplier × Product MOQ rules
CREATE TABLE supplier_product_moq (
    id SERIAL PRIMARY KEY,
    product_id INTEGER REFERENCES products(id),
    supplier_id VARCHAR(50) NOT NULL,           -- e.g., 'ElectroWorld Ltd'
    min_order_quantity INTEGER NOT NULL,        -- e.g., 25 units
    packaging_multiple INTEGER,                 -- e.g., 5 (order in multiples of 5)

    UNIQUE(product_id, supplier_id)
);

-- Planned Purchase Orders
CREATE TABLE planned_purchase_orders (
    id SERIAL PRIMARY KEY,
    product_id INTEGER REFERENCES products(id),
    warehouse_id VARCHAR(100) NOT NULL,          -- e.g., 'W01 - Main Warehouse'

    quantity_ordered INTEGER NOT NULL,
    expected_arrival_date DATE,
    estimated_cost DECIMAL(12,4),

    status VARCHAR(30) DEFAULT 'DRAFT' 
        CHECK(status IN ('DRAFT', 'APPROVED', 'SENT_TO_SUPPLIER', 'CANCELLED', 'COMPLETED')),

    proposed_by INTEGER REFERENCES users(id),
    created_at TIMESTAMP DEFAULT NOW(),
    approved_at TIMESTAMP,
    approved_by INTEGER REFERENCES users(id),

    notes TEXT
);

-- Indexes for performance
CREATE INDEX idx_planned_purchase_orders_status ON planned_purchase_orders(status);
CREATE INDEX idx_planned_purchase_orders_product_warehouse 
  ON planned_purchase_orders(product_id, warehouse_id);
```

### Seed Existing MOQ/Order Multiple Data

```sql
INSERT INTO supplier_product_moq (product_id, supplier_id, min_order_quantity, packaging_multiple) 
VALUES 
    (1, 'ElectroWorld Ltd', 25, 5),   -- Angle Grinder 4.5"
    (2, 'ElectroWorld Ltd', 30, 6);   -- Add more products as needed
```

---

## 🐍 Phase 2: Python Service Layer

### File: `services/batch_sizing.py`

| Function                      | Purpose                                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `calculate_order_quantity()`  | Core logic that evaluates ROP breach severity, MOQ, packaging multiples, and safety stock to recommend an order quantity     |
| `_calculate_strategies()`     | Evaluates 3 strategies: (1) Min-to-ROP + Safety Stock, (2) MOQ-only for critical situations, (3) Packaging multiple rounding |
| `_select_best_strategy()`     | Chooses the best strategy based on gap severity                                                                              |
| `create_planned_po()`         | Creates a Draft Planned PO record with estimated cost from product's Avg Cost field                                          |
| `propose_order_for_product()` | Full workflow: checks ROP → calculates quantity → creates planned PO → returns proposal JSON                                 |

### Key Logic Details

```python
# Strategy 1: Minimum to reach ROP + Safety Stock (rounded up)
min_quantity = max(gap_to_rop + safety_stock, 0)

# Strategy 2: MOQ only (for critical stock situations)
moq_only = moq

# Strategy 3: Packaging multiple of minimum quantity
packaging_qty = math.ceil(min_quantity / packaging_multiple) * packaging_multiple
```

---

## 🌐 Phase 3: Flask API Endpoints

### File: `app/api/v1/procurement.py`

| Endpoint                       | Method | Purpose                                                            |
| ------------------------------ | ------ | ------------------------------------------------------------------ |
| `/products/<id>/propose-order` | POST   | Generate a proposed order with batch sizing for a specific product |
| `/planned-po/<id>/approve`     | POST   | Approve a planned PO and transition to `SENT_TO_SUPPLIER` status   |
| `/planned-po/<id>/cancel`      | POST   | Cancel a Draft PO before sending                                   |
| `/planned-po/<id>/complete`    | POST   | Mark PO as completed when goods arrive; triggers inventory update  |
| `/planned-po`                  | GET    | List all planned POs with optional filters (status, product_id)    |
| `/products/<id>/rop/check`     | GET    | Quick check if a product is below ROP and needs ordering           |

### Example API Request/Response

```bash
# Propose an order for Angle Grinder 4.5"
curl -X POST http://localhost:5000/api/v1/procurement/products/1/propose-order \
  -H "Content-Type: application/json" \
  -d '{"warehouse_id": "W01 - Main Warehouse"}'

# Response:
{
  "status": "ORDER_PROPOSED",
  "product_id": 1,
  "warehouse_id": "W01 - Main Warehouse",
  "current_stock": 8,
  "reorder_point": 15,
  "gap_to_rop": 7,
  "recommended_quantity": 30,
  "strategy_used": "PACKAGING_MULTIPLE",
  "planned_po_id": 42,
  "estimated_cost": 840.00
}
```

---

## ⚙️ Phase 4: Background Automation (Celery)

### File: `app/tasks/auto_propose_orders.py`

| Task                    | Purpose                                                                                              | Schedule                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `auto_propose_orders()` | Scans all products below ROP in the main warehouse, calculates quantities, creates Draft Planned POs | Daily at 6 AM via APScheduler cron job |

### Auto-Approve Rules (Optional)

The task can auto-approve proposals when:

- Gap to ROP > 50% of ROP value (critical stock situation)
- Product is in a "fast-moving" category (configurable)
- Operator has enabled "auto-approve low-stock alerts" setting

---

## 🖥️ Phase 5: UI/UX Integration

### Where to Add the "Propose Order" Button

| Location                     | Action                                                                          | Trigger Condition                               |
| ---------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------- |
| **Product List View**        | Show a "📦 Propose Order" button next to items below ROP                        | `quantity_available < reorder_point`            |
| **Product Detail/Edit Page** | Add a "Generate Purchase Proposal" section in the Stock Control tab             | Always available, but disabled if stock > ROP   |
| **Dashboard / Alerts Panel** | Show a summary: "X products need ordering today. 3 proposals pending approval." | Aggregated from `planned_purchase_orders` table |

### Proposed Order Modal/Dialog Fields

```
┌─────────────────────────────────────────────────┐
│  Purchase Proposal for Angle Grinder 4.5"       │
├─────────────────────────────────────────────────┤
│  Current Stock:          8 EA                    │
│  Reorder Point:         15 EA                   │
│  Gap to ROP:            +7 EA (needs ordering)  │
│                                                   │
│  Recommended Quantity:  30 EA                    │
│  Strategy Used:        Packaging Multiple       │
│  Expected Arrival:     Dec 28, 2024              │
│  Estimated Cost:       £840.00                   │
│                                                   │
│  [👍 Approve & Send to Supplier]                 │
│  [✏️ Edit Quantity]                              │
│  [❌ Cancel Proposal]                            │
└─────────────────────────────────────────────────┘
```

---

## 🔄 Phase 6: PO Completion Workflow

When a supplier delivers goods and the operator marks the Planned PO as **COMPLETED**:

1. Create a `StockTransaction` with type = `'IN'`
2. Reference = PO number (from your ERP integration or manual entry)
3. Update inventory quantity for that product/warehouse
4. Optionally trigger a ROP recalculation if demand patterns have changed

```python
# app/tasks/update_inventory_from_po.py
def update_inventory_from_po(po_id: int):
    po = PlannedPurchaseOrder.query.get(po_id)

    # Create StockTransaction
    transaction = StockTransaction(
        inventory_id=inv.id,
        type='IN',
        quantity=po.quantity_ordered,
        reference_type='PO',
        reference_value=f"PO-{po.id}",
        notes="Goods received from supplier"
    )

    # Update inventory
    inv.quantity_on_hand += po.quantity_ordered

    db.session.commit()
```

---

## 📊 Phase 7: Reporting & Analytics (Future)

| Report                        | Purpose                                          | Data Source                                            |
| ----------------------------- | ------------------------------------------------ | ------------------------------------------------------ |
| **PO Approval Queue**         | Show pending approvals by operator               | `planned_purchase_orders` where status = 'DRAFT'       |
| **MOQ Compliance Audit**      | Flag orders that violate MOQ rules               | Cross-reference `supplier_product_moq` with actual POs |
| **Stockout Prevention Score** | Measure how often ROP breaches lead to stockouts | Correlate ROP breach timestamps with subsequent sales  |

---

## 🚀 Quick Start Checklist

```bash
# 1. Run database migration
psql stock_control < schema_migration.sql

# 2. Seed MOQ data for existing products
INSERT INTO supplier_product_moq ... (see above)

# 3. Test the API endpoint manually
curl -X POST http://localhost:5000/api/v1/procurement/products/1/propose-order \
  -H "Content-Type: application/json" \
  -d '{"warehouse_id": "W01 - Main Warehouse"}'

# 4. Set up APScheduler cron job (in your Flask app)
from apscheduler.schedulers.background import BackgroundScheduler

def schedule_auto_proposals():
    scheduler = BackgroundScheduler()
    scheduler.add_job(
        func=lambda: auto_propose_orders.delay(),
        trigger='cron',
        hour=6,  # Run at 6 AM daily
        id='daily_po_proposals'
    )
    scheduler.start()

# 5. Start Celery worker for background tasks
celery -A app.tasks.celery:app worker --loglevel=info
```

---

## 🎯 Success Metrics (How to Know It's Working)

| Metric                       | Target                                          | Measurement                                                                          |
| ---------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| **ROP Breach Response Time** | < 24 hours from breach to PO proposal           | Timestamp gap between `stock_transactions` OUT and `planned_purchase_orders` created |
| **MOQ Compliance Rate**      | > 95% of orders respect MOQ                     | Count of Planned POs where `quantity_ordered % packaging_multiple == 0`              |
| **Auto-Approval Adoption**   | > 70% of critical stock proposals auto-approved | Ratio of auto-approved vs. manually approved POs                                     |
| **Stockout Incidents**       | < 2 per month                                   | Count of sales transactions for items that hit zero inventory                        |

---

## 📝 Notes & Assumptions

1. **Lead Time**: Currently hardcoded to the product's `Lead Time Days` field (6 days in your example). Future enhancement: pull from supplier-specific lead time tables.
2. **Safety Stock**: Your current Safety Stock is 0. The calculator will use this value, but you may want to set a default per category or warehouse.
3. **Unit Cost**: Uses the product's `Avg Cost (£)` field for estimated cost calculations. Future enhancement: pull from supplier-specific pricing tables.
4. **Warehouse Scope**: Currently scoped to "W01 - Main Warehouse". Extend to multi-warehouse by passing `warehouse_id` in API requests and Celery task parameters.

---


