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

## Technical Implementation Steps

1. Create `backend/app/domains/catalog/` (products, UoMs) and `backend/app/domains/warehouse/` (warehouses, locations), or a single `masterdata` package with clear submodules. Keep one write path per aggregate.
2. Add models: `Uom`, `Product`, `Warehouse`, `Location`, `ProductWarehouse`. Add unique constraints and checks for precision, price, lead time, weight and volume.
3. Add one Alembic revision with the tables, indexes and constraints; keep it reversible.
4. Add endpoints: `GET/POST/PATCH /api/v1/uoms`, `/products`, `/warehouses`, `/locations`; include `ETag` on editable records and `Idempotency-Key` on writes.
5. Add permission scopes: `catalog:product:view/edit`, `catalog:uom:view/edit`, `warehouse:location:view/edit`.
6. Add frontend routes and forms using the generated client; wire the record picker for UoM, warehouse and location.
7. Add tests: `test_X_04_quantity_rejects_excess_precision`, `test_P2I_26_location_code_is_immutable_after_use`, `test_P2I_35_product_weight_and_volume_are_non_negative`, `test_X_20_referenced_product_is_deactivated_not_deleted`, virtual-location sellable filtering, and unique-code tests.

## Acceptance Criteria

- [ ] A quantity that exceeds the UoM precision is rejected by the API and the service.
- [ ] Product, warehouse and location codes are unique and immutable after use.
- [ ] A referenced product, warehouse or location can be deactivated but not deleted.
- [ ] Products store non-negative unit weight and volume; the values are available to the charge calculation.
- [ ] Virtual locations are identified and excluded from sellable-stock queries.
- [ ] The product/warehouse link is unique and ready for the planning fields.
- [ ] The product list and form match `DESIGN.md`; the product form uses the record picker for UoM and warehouse, not free text.
- [ ] Every endpoint declares a permission scope; writes are idempotent and audited.
- [ ] Quality gates pass for backend and frontend, including the migration round trip.
