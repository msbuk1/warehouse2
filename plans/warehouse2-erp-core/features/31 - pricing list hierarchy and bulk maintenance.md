# Feature 31 — Pricing List Hierarchy and Bulk Maintenance

**Depends on:** 04, 05, 14
**Goal:** Unify general price lists and customer-specific prices into one effective-dated price-list hierarchy with bulk product/range maintenance, while keeping one resolution service and clean general-list selection for orders and customer groups.

**Rules:** O2C-07, O2C-08, O2C-09, O2C-10, O2C-15; X-19, X-20
**Gates:** Migration `20261217_0048` evolves feature 14's schema; backend complete, frontend bulk-maintenance screens pending.

## Requirements

- **One hierarchy.** `price_list` (optional `customer_id`) -> `price_list_range`
  (`valid_from`/`valid_to`, non-overlapping within the list, null = unbounded)
  -> `price_list_product` (`product_id`, base `unit_price` for `min_qty = 1`)
  -> `price_list_break` (optional `min_qty > 1`, `unit_price`).
- **General vs customer lists.** General lists have `customer_id = NULL` with a
  unique `name`; they are the only lists selectable as an order-header override
  or customer-group default. A customer-specific structure has `customer_id` set,
  is unique per customer, may be named or auto-named `"{customer.code} customer prices"`,
  and is never selectable on an order header or group default.
- **Resolution.** Strict chain: line override, active customer structure whose
  range covers the document date and contains the product/break, active header
  general list, active group default general list, product RRP. Base price acts
  as `min_qty = 1`; breaks choose the highest `min_qty <= quantity`; quantities
  below 1 match nothing and fall through. Missing products/ranges fall through
  without error. Discount resolution is unchanged.
- **Effective dates.** Dates live only on ranges; each list's ranges must not
  overlap (inclusive bounds, null unbounded). Creating/updating with overlapping
  ranges, duplicate product in a range, duplicate break, `min_qty <= 1`, invalid
  dates or negative prices is rejected.
- **API.** Unified `/api/v1/price-lists` CRUD with nested ranges/products/breaks:
  `GET` supports `search`, `is_active`, `sort`, `filter`, `kind`
  (`GENERAL` default, `CUSTOMER`, `ALL`) and `customer_id`; `POST`, `GET/{id}`,
  `PATCH/{id}` (ETag/If-Match, ranges replaced wholesale when supplied,
  `customer_id` immutable), `POST/{id}/deactivate`. `GET/PATCH` return ETags and
  version increments on update/deactivate; create/update/deactivate are audited
  with hierarchy snapshots. The old `/customer-prices` endpoints and flat line
  models/schemas are removed.
- **Preview.** `POST /api/v1/pricing/preview` keeps source values
  (`LINE_OVERRIDE`, `CUSTOMER_PRICE`, `HEADER_PRICE_LIST`,
  `GROUP_DEFAULT_PRICE_LIST`, `RETAIL_PRICE`) and `matched_min_qty`, and returns
  unified `price_list_id` and `price_list_name` instead of `customer_price_id`.
  Customer structures supplied as `header_price_list_id` are rejected with
  reason `customer_price_list_not_selectable`.
- **Bulk maintenance (frontend follow-up).** Frontend bulk add of products uses
  product master RRP as initial base price; backend only validates and stores
  submitted prices, never mutating product RRP.
- **Migration.** Existing flat `price_list_line` rows group into ranges by
  effective dates (line dates, or header dates when both line dates are null;
  lists with no lines keep no ranges); `min_qty = 1` becomes base and higher
  quantities become breaks, promoting the lowest quantity row to base when no
  `min_qty = 1` row exists. `customer_price` rows become one customer-scoped
  root per customer grouped by validity dates. Downgrade restores flat tables
  with a deterministic lossy mapping.

## API contract

- `POST /api/v1/price-lists` body:
  `{"name": "Trade" | null, "customer_id": null | uuid, "is_active": true, "ranges": [{"valid_from": null|date, "valid_to": null|date, "products": [{"product_id": uuid, "unit_price": "9.5000", "breaks": [{"min_qty": "10", "unit_price": "9.0000"}]}]}]}`
- `PATCH /api/v1/price-lists/{id}` body: `name?`, `is_active?`, `ranges?`
  (`customer_id` rejected); stale `If-Match` returns 409.
- `PriceListOut`: `id`, `name`, `customer_id`, `customer_code`,
  `customer_name`, `is_active`, `ranges[]` (`id`, `valid_from`, `valid_to`,
  `products[]` with `id`, `product_id`, `product_code`, `product_name`,
  `product_rrp`, `unit_price`, `breaks[]` with `id`, `min_qty`, `unit_price`),
  `version`, `created_by`, `updated_by`, `created_at`, `updated_at`.
- `GET /api/v1/price-lists`: `kind=GENERAL|CUSTOMER|ALL` (default `GENERAL`),
  optional `customer_id`, plus existing list params.
- `POST /api/v1/pricing/preview` response adds `price_list_id`,
  `price_list_name`; removes `customer_price_id`.

## Database

- `price_list`: adds nullable `customer_id` FK (`RESTRICT`) indexed; drops
  `valid_from`/`valid_to`; replaces table-wide unique name with partial unique
  indexes on general names and on customer structures.
- New `price_list_range`, `price_list_product`, `price_list_break` with UUID
  PKs, owned-child `ON DELETE CASCADE` FKs, checks for range validity, prices
  and `min_qty > 1`, and unique constraints per range/product and per
  product/min_qty.
- Migration `backend/alembic/versions/20261217_0048_pricing_list_hierarchy.py`
  (down_revision `20261217_0047`), reversible including data mapping.

## Tests

- `backend/app/tests/pricing/test_pricing.py`: O2C-07..15 rule tests plus
  hierarchy CRUD/ETag, overlapping ranges, duplicate product/break,
  `min_qty <= 1`, one customer structure per customer, general-name uniqueness,
  `kind` filtering, customer structure override/fallthrough, effective range
  selection, product/break fallback, RRP untouched, customer structure not
  selectable as header/group default.
- `backend/app/tests/pricing/test_pricing_migration.py`:
  `test_20261217_0048_pricing_hierarchy_migration_and_round_trip` seeds legacy
  rows on the downgraded schema, upgrades to head, asserts the hierarchy, then
  downgrades and re-upgrades on the dedicated test database.
- `backend/app/tests/sales/test_sales_orders.py`: header price-list repricing
  payload updated and customer structure rejected as a header list.

## Acceptance Criteria

- [x] Unified hierarchy models, migration and reversible data mapping.
- [x] Nested `/price-lists` API with `kind` filtering, ETags, audit and validation.
- [x] Customer-specific structures override general lists and are never header/group defaults.
- [x] One resolution service and preview expose unified `price_list_id`/`price_list_name`.
- [x] Backend quality gates (ruff, mypy, pytest chunks) and OpenAPI/client regeneration pass.
- [ ] Frontend pricing screens updated for hierarchy and bulk maintenance (pending follow-up agent).
