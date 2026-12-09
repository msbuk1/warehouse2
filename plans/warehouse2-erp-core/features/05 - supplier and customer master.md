# Feature 05 — Supplier and Customer Master

**Depends on:** 01, 02, 03
**Goal:** Provide the supplier and customer master data, including payment terms, credit limits and permissioned bank details, that purchasing and sales depend on.

**Rules:** P2P-01, O2C-02, X-16, X-20, R2R-28
**Gates:** none

## Requirements

- **Supplier.** Unique code, name, active flag, payment terms (days), tax status/VAT registration, currency (GBP in v1), optional bank details, contact details and default lead-time context. A supplier must be active to receive a purchase order. Bank details are encrypted at rest; reads require `partners:banking:view`, changes require `partners:banking:edit`, and both are audited.
- **Customer.** Unique code, name, active flag, payment terms, credit limit, currency (GBP), VAT registration/tax status, customer group, hold flag and contact details. A customer group carries one default price list in v1 (feature 14). Inactive or blocked customers cannot receive new orders; a hold blocks new acknowledgments and optionally shipments without changing historical documents.
- **Payment terms.** Named terms with days, used by purchase and sales documents. Effective dating is supported.
- **Lifecycle.** Deactivate, never hard-delete, once referenced. Codes are immutable after use. Bank details are never returned in plain text to a user without the view permission; mask them in list responses.
- **Validation.** Credit limit ≥ 0; payment terms > 0; a customer group must exist before it is referenced; a record is active or inactive and, once referenced, has no hard-deleted state.
- **UI:** supplier list/form and customer list/form using the master-data pattern from `DESIGN.md`. Show bank details masked with a reveal action gated by permission. Show the customer credit limit and hold state on the customer header. Feature 06A adds the AR/AP posting-account panel.
- **Amendment (post-build).** Supplier + Customer: structured postal address block (`address_line1`/`address_line2`, `city`, `county`, `postcode`, ISO alpha-2 `country_code`) with a form section (X-33).
- **Amendment (post-build).** Supplier + Customer: `vat_code_id` FK default (nullable; code only — R2R-85) with form picker.
- **Amendment (post-build).** New encrypted 1:1 `CustomerBankDetails` table mirroring `SupplierBankDetails` (same `partners:banking:view/edit`, masked reads, audited reveal — R2R-28 as amended); dormant master data until a refund path exists (feature 17 open question).
- **Amendment (post-build).** New `PaymentMethod` master (code/name/active; seed BACS, CHEQUE, CARD, TRANSFER — bank-settled only in v1, CASH deferred per R2R-84) with a screen patterned on PaymentTerm.
- **Amendment (post-build).** `tax_status` remains informational text; VAT behaviour comes from the default VAT code (R2R-85), not `tax_status`.

## Technical Implementation Steps

1. Create `backend/app/domains/partners/` with models, schemas, services and routes.
2. Add models: `Supplier`, `Customer`, `CustomerGroup`, `PaymentTerm`, and the supplier/customer bank-detail fields or a separate encrypted table. Add unique code constraints and checks.
3. Add application-level encryption for bank details using `WAREHOUSE2_FIELD_ENCRYPTION_KEY` and a vetted library; do not store plaintext. Mask on read; decrypt only for the permissioned view/edit path.
4. Add one Alembic revision; keep it reversible. Do not seed real bank details.
5. Add endpoints: `GET/POST/PATCH /api/v1/suppliers`, `/customers`, `/customer-groups`, `/payment-terms`; include `ETag` and `Idempotency-Key`. Add a permissioned bank-detail view endpoint.
6. Add permission scopes: `partners:supplier:view/edit`, `partners:customer:view/edit`, `partners:banking:view/edit`.
7. Add frontend routes and forms; mask bank details and gate the reveal action.
8. Add tests: `test_P2P_01_inactive_supplier_cannot_receive_po`, `test_O2C_02_blocked_customer_cannot_receive_order`, `test_R2R_28_bank_details_masked_without_permission`, encryption round-trip, unique codes, deactivation and audit.
9. Amendment (post-build): migration adds the structured address block and nullable `vat_code_id` default to Supplier and Customer, with form section/picker; `tax_status` unchanged (informational only).
10. Amendment (post-build): new encrypted 1:1 `CustomerBankDetails` mirroring `SupplierBankDetails` (masked reads, audited reveal); dormant until a refund path exists (feature 17).
11. Amendment (post-build): new `PaymentMethod` master and screen patterned on PaymentTerm; seed BACS, CHEQUE, CARD, TRANSFER (no CASH in v1).

## Acceptance Criteria

- [ ] An inactive supplier cannot be selected for a purchase order. (Master-data predicate `SupplierService.is_orderable` tested; purchase-order enforcement lands in feature 09.)
- [ ] An inactive or blocked customer cannot receive a new order; a hold blocks new acknowledgments. (Master-data predicate `CustomerService.is_orderable` tested; order enforcement lands in feature 15.)
- [x] Bank details are encrypted at rest and masked in every response without `partners:banking:view`.
- [x] Bank-detail reads and writes are audited.
- [x] Supplier/customer codes are unique and immutable after use; deactivation replaces deletion.
- [x] Customer credit limit and hold state are visible on the customer screen.
- [x] The forms match `DESIGN.md`, including the permissioned reveal treatment.
- [x] Quality gates pass for backend and frontend, including the migration round trip.
- [x] Amendment (post-build): supplier/customer forms capture the structured address block and nullable default VAT code; `tax_status` stays informational.
- [x] Amendment (post-build): customer bank details are encrypted, masked without permission and audited on reveal; dormant until a refund path exists.
- [x] Amendment (post-build): PaymentMethod screen lists the four seeded bank-settled methods and no CASH method.
