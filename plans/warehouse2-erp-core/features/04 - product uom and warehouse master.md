# Feature 04 — Product, UoM and Warehouse Master

**Depends on:** 01, 02, 03
**Goal:** Provide the product, unit-of-measure and warehouse/location master data that stock, buying, selling and planning all reference.

**Rules:** P2I-26, P2I-35, X-04, X-20, X-21
**Gates:** DEC-19 (decimal quantities with UoM precision)

## Requirements

- **UoM.** Unique code, description and precision (`EA` = 0, `KG` = 3, and any others the business needs). Optional conversion factor to a base UoM. Precision is validated by the shared quantity primitive; a quantity with more decimal places than the UoM allows is rejected.
- **Product.** Unique SKU, description, base UoM, product type/category (used by discount resolution), retail price, cached WAC, lead time days, unit weight (kg), unit volume (m³), lot policy (`FEFO`/`FIFO`), serial flag, active flag. Weight and volume are per stocking UoM and must be non-negative; a product used by a weight or volume charge needs the relevant value greater than zero. A product that is referenced cannot be deleted; deactivate it. SKU is immutable after use.
- **Warehouse.** Unique code, name, active flag. **Location.** Unique code within the warehouse or globally as agreed, zone/rack/shelf ordering fields, capacity fields (optional), and a virtual flag for damaged, QC hold and in-transit locations. Sellable stock excludes virtual locations.
- **Product/warehouse link.** Create the row that later holds reorder point, safety stock, MOQ, order multiple and planning method. Feature 18 fills the planning values; this feature creates the key and uniqueness `(product_id, warehouse_id)`.
- **Lifecycle.** Deactivate, never hard-delete, once referenced. Codes are immutable after use; display names may change. Effective-dated fields are read against the document date.
- **Validation.** Positive lead time; retail price ≥ 0; weight and volume ≥ 0; lot policy only on lot-tracked products; lot and serial tracking are configured per product and do not silently enable both; virtual locations are excluded from sellable queries.
- **UI:** product list (reuse `prototype/products.html`), product form (reuse `prototype/product-form.html`), UoM list, warehouse list, location list. Use the master-data form pattern from `DESIGN.md`. Feature 06A adds the posting-account panel to these screens.
- **Amendment (post-build).** Product: `sales_uom_id` + `sales_uom_conversion` (> 0 validation; conversion snapshot semantics per O2C-38).
- **Amendment (post-build).** Product: `vat_code_id` FK to ledger VatCode (nullable; code only, never a rate — R2R-85).
- **Amendment (post-build).** Product: `expiry_tracked` bool (requires `lot_tracked`; P2I-29).
- **Amendment (post-build).** New `product_barcode` table (`product_id`, unique `barcode`, nullable `uom_id`, `is_primary`) with endpoint/lookup and product-form sub-list (P2I-37).
- **Amendment (post-build).** New `item_supplier` table (`product_id`, `supplier_id`, optional `lead_time_days`/`unit_cost`/`moq`/`order_multiple`, `is_default`; unique per pair, ≤ 1 default) with product-form sub-grid; `default_supplier_id` derived from the default row (P2I-36).
- **Amendment (post-build).** Warehouse: `address` text field (X-33).
- **Amendment (post-build).** Location: `location_type` ∈ {STANDARD, BULK, PICKING, STAGING, DAMAGED, QC_HOLD, IN_TRANSIT} (P2I-40); `is_virtual` becomes derived from type (virtual types excluded from sellable stock).
- **Amendment (post-build).** ProductWarehouse: `allow_negative_stock` bool default false (P2I-38; DEC-22 gate for feature 07 unchanged) and `default_location_id` FK validated same-warehouse (P2I-39). Planning values (reorder/safety/MOQ/multiple/`planning_method` per P2I-03) land on this row via feature 18.

## Technical Implementation Steps

1. Create `backend/app/domains/catalog/` (products, UoMs) and `backend/app/domains/warehouse/` (warehouses, locations), or a single `masterdata` package with clear submodules. Keep one write path per aggregate.
2. Add models: `Uom`, `Product`, `Warehouse`, `Location`, `ProductWarehouse`. Add unique constraints and checks for precision, price, lead time, weight and volume.
3. Add one Alembic revision with the tables, indexes and constraints; keep it reversible.
4. Add endpoints: `GET/POST/PATCH /api/v1/uoms`, `/products`, `/warehouses`, `/locations`; include `ETag` on editable records and `Idempotency-Key` on writes.
5. Add permission scopes: `catalog:product:view/edit`, `catalog:uom:view/edit`, `warehouse:location:view/edit`.
6. Add frontend routes and forms using the generated client; wire the record picker for UoM, warehouse and location.
7. Add tests: `test_X_04_quantity_rejects_excess_precision`, `test_P2I_26_location_code_is_immutable_after_use`, `test_P2I_35_product_weight_and_volume_are_non_negative`, `test_X_20_referenced_product_is_deactivated_not_deleted`, virtual-location sellable filtering, and unique-code tests.
8. Amendment (post-build): migration adds Product `sales_uom_id`/`sales_uom_conversion` (> 0), `vat_code_id`, `expiry_tracked`; Warehouse `address`; ProductWarehouse `allow_negative_stock` (default false) and `default_location_id`; add the product/warehouse form fields and pickers.
9. Amendment (post-build): new `product_barcode` and `item_supplier` tables (FK to suppliers, feature 05) with endpoints/lookup and product-form sub-list/sub-grid; derive `default_supplier_id` from the default `item_supplier` row.
10. Amendment (post-build): migration adds `Location.location_type`; derive `is_virtual` from type. Backfill: existing derived-virtual rows map to IN_TRANSIT (true kind unknowable) — flag with a comment for coordinator review; sellable derivation restated on type. Planning values land on the ProductWarehouse row via feature 18.

## Acceptance Criteria

- [x] A quantity that exceeds the UoM precision is rejected by the API and the service.
- [x] Product, warehouse and location codes are unique and immutable after use.
- [x] A referenced product, warehouse or location can be deactivated but not deleted.
- [x] Products store non-negative unit weight and volume; the values are available to the charge calculation.
- [x] Virtual locations are identified and excluded from sellable-stock queries.
- [x] The product/warehouse link is unique and ready for the planning fields.
- [x] The product list and form match `DESIGN.md`; the product form uses the record picker for UoM and warehouse, not free text.
- [x] Every endpoint declares a permission scope; writes are idempotent and audited.
- [x] Quality gates pass for backend and frontend, including the migration round trip.
- [x] Amendment (post-build): product form captures sales UoM/conversion (> 0), VAT code picker (code only) and expiry flag (requires lot tracking).
- [x] Amendment (post-build): barcode lookup resolves to product/UoM; `item_supplier` is unique per pair with ≤ 1 default and drives `default_supplier_id`.
- [x] Amendment (post-build): warehouse form captures `address`; location type drives virtual/sellable derivation, with legacy virtual rows backfilled to IN_TRANSIT (coordinator-approved approximation; dev rows were RECV/DISP/STAGING zones).
- [x] Amendment (post-build): ProductWarehouse captures `allow_negative_stock` and a same-warehouse `default_location_id`; planning values are owned by this row via feature 18.
