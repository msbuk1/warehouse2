# Context: Inventory Management System

## User for testing
user:warehouse pwd:secret123

## Glossary

### Product
The canonical definition of an item tracked by the system. It is identified globally by a unique SKU.

### SKU (Stock Keeping Unit)
A unique, immutable string identifier that serves as the primary reference for a Product across all warehouses. In this system, SKUs are generated using the pattern: `[Category Prefix]-[Sequential Number]-[Version]`.

### Product Version
A numeric suffix (e.g., -00, -01) appended to an SKU to distinguish between iterations of a product. -00 represents the base item. New versions result in new unique SKUs to ensure accurate stock tracking of different iterations.

### Version Transition Policy
A setting on a product that defines how new versions are handled:
- **Hard Cut-over**: New versions are treated as entirely separate SKUs. Old stock remains sellable until exhausted.
- **Soft Migrate**: New versions trigger a prompt or process to migrate existing stock from the previous version to the new one.

### Auto-Inactive Trigger
A boolean flag that, when enabled, automatically sets a product to `is_active = false` the moment its global on-hand balance reaches zero.


### Category Prefix
A short, unique alphanumeric code associated with a Category, used as the starting component of all SKUs within that category. Once a product is created, its SKU remains immutable, regardless of any subsequent changes to the Category Prefix.



### Barcode
A physical identifier (e.g., UPC, EAN) used for scanning. A single Product may be associated with multiple barcodes.

### On-Hand Balance
The total quantity of a specific Product physically present across one or more locations.

### Warehouse
A physical building or facility that contains one or more Stock Locations.

### Stock Location
A specific coordinate or area within a Warehouse (defined by Zone, Rack, and Shelf) where inventory is stored. It may have physical constraints such as weight and volume limits. Stock locations are not exclusive to a single product; multiple different products may be stored within the same location (Mixed Bins).


### Virtual Location
A non-physical Stock Location used for tracking stock in states such as "Damaged", "In-Transit", or "QC Hold".

### Product Warehouse Configuration
The record that activates a Product within a specific Warehouse. It defines localized constraints such as reorder levels and Minimum Order Quantities (MOQ).

### Sellable Balance
The sum of on-hand balances for a product across all healthy physical locations within a warehouse, excluding virtual locations like "Damaged" or "QC".

### Allocated Balance
The quantity of a product that has been reserved for a Sales Order but not yet physically picked and shipped.

### Available Balance
The Sellable Balance minus the Allocated Balance. This represents the actual quantity available for new commitments and is the trigger for reorder alerts.


### Moving Average Cost (WAC)
The weighted average cost of a Product, recalculated each time new stock is received. It represents the current financial value of a single unit of a product.

### Transaction Engine
The atomic mechanism that ensures every change in inventory quantity is accompanied by an immutable entry in the Stock Log.

### Financial Adjustment
A transaction used to correct the financial valuation (WAC) of a product without altering physical quantities.

### Short-Picking
The process of recording a lower physical quantity than expected during fulfillment. This triggers an automatic "Soft Adjustment" in the Transaction Engine to synchronize the On-Hand Balance with physical reality.

### Partial Fulfillment
A state of a Sales Order where only a subset of the requested items were successfully picked and packed, often as a result of short-picking.

### PO-Flexible Receiving
The process of receiving goods against a Purchase Order that allows for over-receipt (receiving more than ordered) or the arrival of unexpected items not listed on the PO.

### Receiving Discrepancy
A flag triggered during PO-Flexible Receiving when the quantity or variety of items received does not match the Purchase Order, requiring manager intervention to reconcile.

### Lineage Tracking
The ability to trace the complete journey of a specific Batch or Serial Number from inception (Supplier/PO) through internal movements (Warehouse/Location) to its final destination (Customer/SO).

### Manual Entry
The primary method of system interaction, where all inventory transactions are entered by users via a connected interface. This removes the requirement for offline synchronization and complex conflict resolution.

### Admin
The deep module (`app/admin/`) governing Roles, Permissions, Users, Payment Methods, SystemConfig, and VatCode administration — the maintenance surface for the RBAC Matrix and platform settings. Governed resources are registered through a single interface; `settings` and `vat` collaborate with it but keep bespoke routes.

### User Role
A named set of permissions assigned to a user (e.g., "Picker", "Manager"). A user is assigned exactly one primary role, which determines their access levels across the system.

### Permission Slug
A granular, unique identifier (e.g., `stock:in`, `product:create`) that represents a specific action or function within the application.

### RBAC Matrix
The administrative mapping that defines which Permission Slugs are associated with which User Role. This mapping is maintained by System Administrators.

### SYSALL
A specialized a-priori permission (God Mode) granted exclusively to System Administrators. This permission bypasses all granular slug checks, ensuring global access to all system functions and preventing administrative lock-out.

### Critical Permission
A specific subset of Permission Slugs that require an additional security challenge (e.g., password re-entry or PIN) before execution, mitigating the risk of unauthorized actions on shared terminals.

### Session Timeout
The predefined period of inactivity after which a user's authenticated session is automatically invalidated to maintain security.

### User Deactivation
The process of marking a user as inactive (`is_active = false`). This prevents the user from authenticating while preserving their identity in the historical audit trail (StockLog).

---

## Pricing & Discounts

### Price Resolution Chain
The order of precedence when determining the selling price for a product on a Sales Order line. Resolution stops at the first level that provides a match for the customer and product:

1. **Line override** — user manually set `unit_price` or `discount_pct` on the line itself
2. **Customer-specific price** — a negotiated deal in the `customer_prices` table; ignores all price lists
3. **Order header price list** — selected manually on the SO header, replacing the group's default
4. **Customer group price list** — the group's configured default price list
5. **Product master** — `retail_price` as the ultimate fallback
_Avoid_: hardcoded prices, magic numbers

### Price List
A named collection of prices grouped under a commercial offer with a validity window. Defined at the header level with `valid_from` / `valid_to` dates. Only considered during resolution if `today` falls within the window and `is_active` is true.
_Avoid_: promo, deal, contract (use specific terms)

### Price List Line
A single tier within a Price List for a specific product. Contains a `min_qty` threshold and a `price`. Multiple lines for the same product represent **quantity breaks** (tiered pricing). Resolution picks the highest `min_qty` where order line `quantity >= min_qty`.
_Avoid_: discount tier, bracket

### Customer Price
A negotiated price for a specific customer-product pair, with optional date validity. Sits outside any Price List — it's a direct commercial agreement. Also supports quantity breaks via `min_qty`.
_Avoid_: special deal, contract price

### Price List Override (Order Header)
When a user selects a Price List on the SO header, it replaces the customer's group-level default Price List for resolution. If changed on an existing order, the system **asks** (yes/no confirmation) whether to reprice existing lines.

### Customer Group
A classification of customers for pricing purposes. Each group references exactly one Price List as its default. A `group_id` FK on the Customer model.
_Avoid_: tier, class, segment

### Order Line Discount
A percentage (0–100) applied on top of the resolved unit price. Stored as `discount_pct` on `SalesOrderLine`. Computed as `line_total = qty * unit_price * (1 - discount/100)`. A per-line override; there is no header-level discount.
_Avoid_: header discount, global discount, promo code

### Discount Resolution
Auto-apply of `discount_pct` to an SO line when the product is added. Checks all three levels at once and picks the **highest** percentage:

1. Collect all active/valid discounts matching the product's own `id`, `type_id`, or `category_id`
2. Pick the **highest `discount_pct`** across all matches — level doesn't matter, the best % wins
3. Apply to the line (user can manually override)
4. No match = 0%

## Pricing Status
- Resolved 2026-09-07: `recalc_totals()` now sums stored line totals (discount applied) via the one rule in `app/sales_ordering.py`. See ADR 0003.

## Pending Models (not yet implemented)
- `price_lists`: id, name, valid_from, valid_to, is_active
- `price_list_lines`: id, price_list_id, product_id, min_qty, price
- `customer_prices`: id, customer_id, product_id, min_qty, price, valid_from, valid_to
- `customer_groups`: id, name, price_list_id
- Customer model: add FK `group_id → customer_groups.id`

## Pricing Rules

- **Line override wins everything.** Once a user manually sets `unit_price` or `discount_pct`, no auto-reprice touches that line.
- **Customer price beats any Price List.** Negotiated deals are outside the list hierarchy.
- **Order header Price List replaces the group default** for the lifetime of that order.
- **Changing the Price List on an existing order** prompts: "Reprice existing lines?" (yes/no). Yes = re-run resolution for un-overridden lines. No = new lines only.
- **Quantity breaks resolution**: highest `min_qty` <= order line quantity.
- **Dates matter**: Price lists and customer prices with `valid_from` / `valid_to` are only considered if today is within range. If a pricing record has no dates, it's always valid.

## Pending Bug
`SalesOrder.recalc_totals()` (models.py:1127-1132) computes `total_value` without applying `discount_pct`. Line totals via `calc_line_total()` are correct. These will diverge when any line has a discount.












### Confirm (Sales Order)
The act of saying a Sales Order is OK. Moves the order from DRAFT to CONFIRMED, requires a due date, and kicks off the allocation routine. Confirmation is never blocked by allocation results. See ADR 0003.

### Line Allocation States
Every Sales Order line is unallocated, partially allocated, or fully allocated, read from `quantity_ordered` vs `quantity_allocated`. Allocation is lenient: it takes what stock exists and leaves the rest; shortfall is a report, never an error.

### Internal Leadtime
The configured time to pick, pack and despatch a Sales Order (`sales.internal_leadtime_days` in SystemConfig, default 2). Creating an order without an explicit due date defaults the due date to today plus this value. The selling-side twin of the product-level `lead_time_days` used by Planned Purchase Orders.
