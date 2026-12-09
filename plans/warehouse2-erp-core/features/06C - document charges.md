# Feature 06C — Document Charges

**Depends on:** 04, 06A
**Goal:** Provide reusable charge definitions and one calculation service for flat, weight and volume charges on sales and purchase documents.

**Rules:** X-28; P2I-35; P2P-25, O2C-37
**Gates:** none. ADR-0014 records the policy.

## Requirements

- **Charge definition.** Master data with a unique code, description, side (`SALES` or `PURCHASE`), basis (`FLAT`, `WEIGHT` or `VOLUME`), `applies_per` (`ORDER`, or `SHIPMENT` for sales and `RECEIPT` for purchases), rate, default VAT code, account role, effective dates and active flag. Codes are immutable after use; records are deactivated, not deleted. A side only allows its own fulfilment value.
- **Basis quantity.** `FLAT` uses 1. `WEIGHT` and `VOLUME` use the sum over stock lines of `quantity × product unit weight/volume`. Non-stock lines are excluded. The product must have the relevant value greater than zero, or the charge is rejected. When order lines are in sales UoM, the basis quantity uses stock-converted quantities (O2C-38, X-28).
- **Calculation.** Amount = rate × basis quantity, rounded to 2 dp with `ROUND_HALF_UP`. The calculation is a single service used by orders, fulfilment documents and invoices; no caller re-implements it.
- **Applies per.** An `ORDER` charge is copied once to the first invoice and cannot be billed again. A `SHIPMENT` or `RECEIPT` charge is recalculated on the actual fulfilled quantity for each fulfilment document and copied to the matching invoice. Short-picks and partial receipts reduce the basis.
- **Document charge.** Stored on the SO or PO header with a line number. It snapshots the definition code/name, basis, `applies_per`, rate, basis quantity, amount, VAT code/rate, account role and resolved account. The definition snapshot is immutable after the document is invoiced. An override stores the reason, actor and timestamp and stops automatic recalculation until explicitly reset.
- **Accounts.** The charge definition carries an account role: `PURCHASE_EXPENSE` or `FREIGHT_IN` for purchases, `SALES_REVENUE` for sales. Feature 06A resolves the effective account using the charge definition as a rule dimension and shows it on the definition as `code — name`. The journal stores the account and rule trace.
- **Tax.** Each charge has its own VAT code and rate snapshot. Charge net, VAT and gross are included in document totals and in the VAT return.
- **Purchase accounting.** A purchase charge posts to the resolved expense account. It never debits Inventory, changes WAC or enters inventory valuation. Landed-cost allocation and freight-forwarder amortisation are out of scope.
- **Sales accounting.** A sales charge posts to the resolved income account. It never moves stock or posts COGS.
- **Lineage.** An invoice charge stores the source order charge, and a fulfilment charge stores the shipment or receipt that recalculated it, per X-27. The document chain shows the link.
- **Validation.** Rate ≥ 0; side/basis/applies_per combinations valid; VAT code active; account role allowed for the side; the charge definition is active and effective on the document date.
- **Permissions.** `charges:definition:view/edit` for setup; `charges:override` for amount overrides. Document edit permissions still apply to adding or removing a charge.
- **UI:** charge definition list and form with the effective-account panel; a shared charges panel for entered orders showing definition, basis quantity, rate, amount, VAT and total, with add, remove and override. Use the master-data and entered-order patterns in `DESIGN.md`.
- **Out of scope:** landed cost, inventory capitalisation, freight-forwarder amortisation, duty/customs allocation.

## Technical Implementation Steps

1. Create `backend/app/domains/charges/` with models, schemas, services and routes.
2. Add models: `ChargeDefinition` with the enums for side, basis and `applies_per`; effective dates; VAT code; account role; audit. Add checks for rate ≥ 0 and valid side/basis/applies_per combinations. Add the nullable `charge_definition_id` FK to `account_determination_rule` and register the dimension for the charge roles. Provide a shared `DocumentChargeMixin` (not a table) for the document features: definition snapshot, basis, rate, basis quantity, amount, VAT snapshot, account role, resolved account, override fields and source charge.
3. Add one Alembic revision; keep it reversible. Do not create a polymorphic document-charge table. The revision adds `charge_definition_id` to `account_determination_rule` with a reversible FK.
4. Implement `ChargeCalculationService.calculate(definition, lines, fulfilled_quantities=None)`: select stock lines, sum quantity × unit weight/volume, apply the rate, round to 2 dp and return the basis quantity and amount. Raise a domain error when a weight/volume charge has no product value.
5. Implement `ChargeDefinitionService`: create/update/deactivate, effective-date validation and the effective-account panel through feature 06A with the `charge_definition` dimension. Add the account role allowlist per side.
6. Add endpoints: `GET/POST/PATCH /api/v1/charge-definitions`, `GET /api/v1/charge-definitions/{id}/effective-account`. Document charge endpoints live in features 09, 11, 15 and 17.
7. Add the shared frontend charge definition screens and the reusable charges panel component. Document features mount the panel on their entered forms.
8. Wire the document features: 09 adds `PurchaseOrderCharge`, 10 adds `GoodsReceiptCharge`, 15 adds `SalesOrderCharge`, 16 adds `ShipmentCharge`, 11 adds `PurchaseInvoiceCharge`, 17 adds `SalesInvoiceCharge`. Each stores a typed source link and calls the calculation service; posting resolves the account through feature 06A.
9. Add tests:
   - `test_X_28_flat_charge_uses_rate`
   - `test_X_28_weight_charge_uses_quantity_times_unit_weight`
   - `test_X_28_volume_charge_uses_quantity_times_unit_volume`
   - `test_X_28_non_stock_lines_are_excluded_from_basis`
   - `test_X_28_order_charge_is_billed_once`
   - `test_X_28_fulfilment_charge_recalculates_on_fulfilled_quantity`
   - `test_X_28_charge_carries_own_vat`
   - `test_X_28_charge_override_requires_reason`
   - `test_X_28_charge_definition_shows_effective_account`
   - `test_X_28_charge_definition_is_deactivated_not_deleted`
   - `test_P2P_25_purchase_charge_posts_to_expense_not_inventory`
   - `test_O2C_37_sales_charge_posts_to_income_not_cogs`
   - `test_P2I_35_weight_charge_requires_product_weight`
   - `test_P2I_35_volume_charge_requires_product_volume`
10. Add property tests for the three bases and rounding, plus a browser check of the definition form and the shared charges panel.

## Acceptance Criteria

- [x] Charge definitions are unique, deactivated rather than deleted, and valid for their side, basis and `applies_per`.
- [x] Flat, weight and volume charges calculate correctly; non-stock lines are excluded.
- [x] Order-level charges are billed once; fulfilment-level charges recalculate on the actual fulfilled quantity. (Service-level behaviours proven; document aggregates land in features 09–17.)
- [x] Every charge carries its own VAT snapshot and rolls into document totals. (Snapshot carries code+rate; document totals land with features 09/15.)
- [x] The effective charge account is visible on the definition and resolved through 06A; the journal snapshots it.
- [x] Purchase charges post to expense and never change inventory or WAC. (Resolution-level proof; posting lands in features 10/11.)
- [x] Sales charges post to income and never move stock or post COGS. (Resolution-level proof; posting lands in features 16/17.)
- [x] Overrides require a reason and are audited.
- [x] Invoice charges link to their source order charge, and fulfilment charges link to the shipment or receipt. (Snapshot link fields shipped in the mixin; concreting tables land in features 09–17 per X-27.)
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration round trip.
