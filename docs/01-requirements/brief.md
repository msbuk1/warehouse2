Here is the complete, comprehensive functional specification and structural blueprint for your Flask stock control application. You can copy and paste this directly into a requirements.md file in your project directory.

---

```markdown
# Functional Requirements Specification: Stock Control Application

This document outlines the core functional requirements, data architecture, security models, and business logic rules for a multi-location stock control (inventory management) application built on top of the Flask framework.

---

## 1. System Overview & Core Objectives

The goal of this application is to track physical inventory accurately across multiple commercial spaces while ensuring high data integrity, robust auditing, financial tracking via Moving Average Cost (WAC), and granular user access controls.

The system enforces a strict division between static data modification (**CRUD Operations**) and inventory quantity adjustments (**The Immutable Transaction Engine**).

---

## 2. User Roles & Permissions (RBAC)

The system utilizes Role-Based Access Control mapped to granular action permission slugs. Staff assignments map to one of four profiles:

### 2.1 Roles Matrix

| Feature / Domain | Granular Permission Slug | Picker | Manager | Accountant | Admin |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Transactions** | `stock:in`, `stock:out`, `stock:move` | ✓ | ✓ | | ✓ |
| **Stock Adjustments**| `stock:adjust` *(Manual counts/Overrides)* | | ✓ | | ✓ |
| **Products (Basic)** | `product:read` | ✓ | ✓ | ✓ | ✓ |
| **Products (Admin)** | `product:create`, `product:update` | | ✓ | ✓ | ✓ |
| **Financials** | `pricing:view`, `pricing:update` | | | ✓ | ✓ |
| **Infrastructure** | `warehouse:create`, `location:create` | | ✓ | | ✓ |
| **User Mgmt** | `users:manage` | | | | ✓ |

### 2.2 Operational Scopes
*   **Warehouse Picker:** Focuses entirely on localized execution. Moving stock safely with zero administrative dashboard clutter.
*   **Warehouse Manager:** Focuses on floor accuracy. Controls warehouse spatial layout, item creation, and audit resolution.
*   **Accountant / Purchaser:** Focuses on financials. Monitors stock valuations and handles purchase pricing margins without physical logging capability.
*   **System Administrator:** Total platform configuration and user management.

---

## 3. Data Architecture & Relational Schema

To support historical audits and multi-warehouse localized controls, the relational database structure requires strict normalization. Hard-deletes are banned; structural data implements soft-deleting via `is_active` boolean flags.


```

```
              [Categories]
                   |
             [ProductTypes]
                   |

```

[Warehouses] ---- [Products] ---- [ProductWarehouse]
|                                      |
[StockLocations]                            |
|                                      |
+------------ [InventoryBalances] -----+
|
[StockLog]

```

### 3.1 Entity Layout

#### Classification & Setup
*   **`Categories`**: `id` (PK), `name`, `description`, `is_active`
*   **`ProductTypes`**: `id` (PK), `name`, `requires_refrigeration`, `is_active`
*   **`Warehouses`**: `id` (PK), `code` (VARCHAR 20), `name`, `address`, `is_active`
*   **`StockLocations` (Bins/Shelves)**: `id` (PK), `warehouse_id` (FK), `zone_rack_shelf` (e.g., "A-03-2"), `is_active`

#### Core Inventory
*   **`Products`**: `id` (PK), `sku` (Unique String), `barcode` (UPC/EAN for scanners), `name`, `category_id` (FK), `type_id` (FK), `moving_average_cost` (Decimal, Read-only), `retail_price` (Decimal), `is_active`
*   **`ProductWarehouse`**: `id` (PK), `product_id` (FK), `warehouse_id` (FK), `reorder_level` (Integer), `moq` (Integer), `order_multiple`, `planning_method`, `safety_stock_qty`, `default_location_id`, `allow_negative_stock`, `on_order_qty`, `committed_qty`
*   **`InventoryBalances`**: `id` (PK), `product_id` (FK), `location_id` (FK), `quantity_on_hand` (Integer), `quantity_allocated` (Integer)
*   **`StockLog`**: `id` (PK), `doc_number` (Varchar 50, Indexed), `line_number` (Integer), `reference` (Varchar 100), `product_id` (FK), `source_location_id` (FK, Nullable), `dest_location_id` (FK, Nullable), `quantity` (Integer), `type` (ENUM: 'IN', 'OUT', 'MOVE', 'ADJUST'), `purchase_price` (Decimal, Nullable), `resulting_avg_cost` (Decimal), `timestamp`, `user_id`, `notes`
*   **`DocumentSequence`**: `id` (PK), `doc_type` (Varchar 10), `doc_date` (Date), `counter` (Integer) — UniqueConstraint on type+date

---

## 4. The Transaction Engine (Inventory Controls)

Inventory counts must never be adjusted directly via a standard SQL UPDATE command on a record. Instead, they require structural transaction blocks where state updates are executed alongside immutable historical logs.

### 4.1 Stock IN (Receiving)
*   **Trigger:** Supplier shipment receipt, customer return.
*   **Required Data:** `product_id`, `quantity`, `destination_location_id`, `purchase_price`.
*   **Logic Execution:** 
    1. Look up existing `InventoryBalances` for target product + destination location.
    2. Increment balance (or create record if initializing).
    3. Calculate the new **Moving Average Cost** (see Section 5).
    4. Write transaction log containing `purchase_price` and the new calculated `resulting_avg_cost`.

### 4.2 Stock OUT (Shipping / Sales)
*   **Trigger:** Sales order fulfillment, scrap/waste reporting.
*   **Required Data:** `product_id`, `quantity`, `source_location_id`.
*   **Logic Execution:**
    1. Validate inventory rules (see Section 6).
    2. Decrement target location balance.
    3. Write log entry mapping `dest_location_id = NULL`.

### 4.3 Stock MOVE (Internal Transfer)
*   **Trigger:** Re-slotting warehouse aisles, sending stock to different facilities.
*   **Required Data:** `product_id`, `quantity`, `source_location_id`, `destination_location_id`.
*   **Logic Execution:**
    1. Validate inventory availability rules at the source.
    2. Decrement source location balance.
    3. Increment destination location balance.
    4. Write a unified transaction log locking both locations to trace chain of custody.

### 4.4 Stock ADJUST (Stocktakes / Cycle Counts)
*   **Trigger:** Discrepancy resolution discovered during manual shelf counts.
*   **Required Data:** `product_id`, `location_id`, `actual_physical_quantity`.
*   **Logic Execution:**
    1. Calculate variance: $\text{Variance} = \text{Actual Physical Quantity} - \text{Current On-Hand Quantity}$.
    2. Force-overwrite `InventoryBalances.quantity_on_hand` to match physical reality.
    3. Record an `ADJUST` log mapping the calculated variance and reason notes.

---

## 5. Valuation Method: Moving Average Cost (WAC)

Stock valuation is saved as a cached, read-only field directly on the `Products` record for real-time dashboard display performance. It recalculates **exclusively** during **Stock IN** operations.

### 5.1 Financial Formula

Every time new inventory arrives, the system processes this mathematical function to weigh old stock value against incoming value:

$$\text{New Average Cost} = \frac{(\text{Current Qty} \times \text{Current Avg Cost}) + (\text{Incoming Qty} \times \text{New Purchase Price})}{\text{Current Qty} + \text{Incoming Qty}}$$

*   *Note:* Stock OUT actions or internal MOVES preserve the currently calculated Moving Average Cost, simply reducing the global asset value pool without changing individual unit weight costs.

---

## 6. Business Logic Guardrails & Real-World Validation

To match physical operations without losing systemic tracking capability, the backend applies safety checks evaluating the threshold rules defined inside `ProductWarehouse`.

### 6.1 Two-Tiered Negative Stock Architecture
1.  **The Location-Level Threshold (Permissive):** If physical errors cause stock to temporarily exist on a shelf where the app records `0`, the engine **allows** the location balance to drop into a negative range (e.g., `-2`). This guarantees operations at checkout counters or picking paths stay moving.
2.  **The Warehouse-Level Threshold (Strict):** While specific shelves can go negative, the sum of all inventory locations *inside that warehouse building* cannot drop below zero for a single transaction. The transaction engine will instantly throw a hard abort error if an extraction request exceeds the true building total:

$$\text{Allow Transaction Trigger Only If: } \sum(\text{All Locations in Target Warehouse}) \ge \text{Requested Outbound Qty}$$

### 6.2 Automated Low-Stock Reordering Triggers
A Background service or analytical dashboard view continually evaluates:

$$\\text{If: } \\sum(\\text{Location On-Hand Balances inside Warehouse X}) \\le \\text{ProductWarehouse.reorder_level}$$

*   **Result State:** Flag item as `CRITICAL: LOW STOCK` for that facility.
*   **Action Directive:** Instruct purchasing staff to generate replenishment requests scaling to the assigned localized `Minimum Order Quantity (MOQ)`.

```

---

This markdown file serves as a blueprint for your database migrations, your route designs, and your validation tests as you begin building out the application structure!