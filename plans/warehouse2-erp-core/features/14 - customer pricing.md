# Feature 14 — Customer Pricing

**Depends on:** 04, 05
**Goal:** Resolve the correct selling price and discount from customer prices, price lists and discounts through one domain service used by every order-entry path.

**Rules:** O2C-07…O2C-15
**Gates:** none (DEC-07 recorded in ADR-0026)

## Requirements

- **Price lists.** `PriceList` has a name, active flag, validity and lines with product, quantity break (`min_qty`), unit price and optional validity. A customer group has one default price list in v1; an order header may override it. Multiple lists per group are deferred.
- **Customer prices.** Negotiated price per customer/product with quantity breaks and validity. A customer price beats any price list.
- **Discounts.** Product-, type- and category-level percentage discounts with validity. The resolution collects active discounts and applies the **highest** percentage; discounts do not stack.
- **Resolution order.** Strict: (1) line override, (2) customer price, (3) order-header price list, (4) customer group default price list, (5) product retail price. First match wins. Quantity breaks use the line with the highest `min_qty` ≤ the ordered quantity; ties resolve by the most specific scope, then latest validity start. The pricing/resolution quantity basis is the sales-UoM quantity (O2C-38).
- **Validity.** Price lists, customer prices and discounts are active only when `active = true` and the document date falls within `valid_from`/`valid_to`; null dates are unbounded. Interpret against the document date, not today.
- **Overrides.** A manual line price or discount is sticky; auto-reprice never changes it. Overrides are audited. Changing the header price list prompts “reprice existing lines?” and reprices only lines without a manual override.
- **One service.** Pricing and discount resolution is a single domain service used by order entry, copy, import and any future RPA path. No caller re-implements it.
- **UI:** price-list list/form, customer-price list/form, discount list/form, and a price preview on the sales-order line that shows the resolved source and quantity break.

## Technical Implementation Steps

1. Create `backend/app/domains/sales/pricing/` with models, schemas, services and routes.
2. Add models: `PriceList`, `PriceListLine`, `CustomerPrice`, `Discount`. Add validity, quantity-break and percentage checks; unique keys for the natural scopes.
3. Add one Alembic revision; keep it reversible.
4. Implement `PricingService.resolve(product, customer, quantity, header_price_list, document_date)` and `resolve_discount(product, document_date)` as pure domain services. Return the price, discount, source and matched break for audit and UI.
5. Add endpoints: `GET/POST/PATCH /api/v1/price-lists`, `/customer-prices`, `/discounts`; `POST /api/v1/pricing/preview`.
6. Add permission scopes: `sales:pricing:view/edit`.
7. Add tests: `test_O2C_07_resolution_order_is_strict`, `test_O2C_07_line_override_wins`, `test_O2C_08_customer_price_beats_price_list`, `test_O2C_09_quantity_break_uses_highest_min_qty`, `test_O2C_10_expired_price_is_ignored`, `test_O2C_11_header_list_change_reprices_only_non_overrides`, `test_O2C_12_manual_override_is_sticky_and_audited`, `test_O2C_13_highest_discount_wins_no_stacking`, `test_O2C_14_line_total_rounds_to_2dp`, `test_O2C_15_pricing_has_one_entry_point`. Add property tests for resolution and totals.
8. Add the frontend screens and wire the generated client.

## Acceptance Criteria

- [x] The resolution order is exactly line override, customer price, header list, group default, retail price.
- [x] Quantity breaks choose the highest `min_qty` ≤ ordered quantity; ties resolve by scope then latest validity.
- [x] Only active, in-date records apply; dates are read against the document date.
- [x] Manual line overrides are sticky, audited and never changed by auto-reprice.
- [x] The highest discount applies; discounts do not stack.
- [x] Line total is rounded to 2 dp and the header total is the sum of line totals. (Header aggregation lands with feature 15; line-total rounding proven here.)
- [x] Every caller uses the same pricing service; no second resolution path exists.
- [x] The price preview shows the resolved source and break.
- [x] Quality gates pass, including the migration round trip.

## Implementation note (2026-12-17)

Feature 31 supersedes the flat `PriceList`/`PriceListLine` and standalone
`CustomerPrice` tables with one `price_list -> price_list_range ->
price_list_product -> price_list_break` hierarchy (customer-scoped root when
`customer_id` is set). The single `PricingService` resolution chain keeps the
rule order: line override, customer-specific structure, header general list,
group default general list, then product RRP. See feature 31 for the hierarchy
contract, migration `20261217_0048`, and tests.
