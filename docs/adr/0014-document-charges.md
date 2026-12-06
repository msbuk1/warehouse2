# ADR 0014: Document Charges

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` X-28, P2I-35, P2P-25, O2C-37; `plans/warehouse2-erp-core/features/04 - product uom and warehouse master.md`, `06A - gl account determination.md`, `06C - document charges.md`, `09 - purchase orders.md`, `10 - goods receipt and discrepancies.md`, `11 - purchase invoices and three-way match.md`, `15 - sales orders credit and acknowledgment.md`, `16 - allocation picking packing and shipping.md`, `17 - sales invoices receipts credit notes and returns.md`

## Context

Sales and purchase orders need additional charges such as freight, packaging and insurance. A charge can be a flat amount or calculated from the weight or volume of the goods. The product owner wants the same mechanism on both sides, with the effective cost or income account visible on the charge definition.

Purchase charges could be capitalised into product cost and amortised with freight-forwarder costs. That is a landed-goods module and is explicitly out of scope for v1.

## Decision

- A **charge definition** is master data: code, description, side (`SALES` or `PURCHASE`), basis (`FLAT`, `WEIGHT` or `VOLUME`), `applies_per` (`ORDER` or the side's fulfilment document: `SHIPMENT` for sales, `RECEIPT` for purchases), rate, default VAT code, account role, effective dates and active flag. Codes are immutable after use and records are deactivated, not deleted.
- A **document charge** is stored on the sales order or purchase order header. It snapshots the definition, basis, rate, calculated basis quantity, amount, VAT code/rate and account role. It can be overridden with a reason and audit. The resulting invoice copies the charge and records the source charge.
- **Weight and volume** come from the product master: unit weight in kilograms and unit volume in cubic metres per stocking UoM. Basis quantity is the sum over stock lines of `quantity × unit weight/volume`; non-stock lines are excluded; a flat charge uses a basis quantity of 1.
- **`applies_per`:** an `ORDER` charge is billed once, on the first invoice. A `SHIPMENT` or `RECEIPT` charge is recalculated on the actual fulfilled quantity for each fulfilment document. Weight and volume charges normally use fulfilment; flat charges normally use order.
- **Accounts:** the charge definition carries an account role (`PURCHASE_EXPENSE` or `FREIGHT_IN` for purchases; `SALES_REVENUE` for sales). Feature 06A resolves the effective account using the charge definition as a rule dimension and shows it on the definition as `code — name`. The journal snapshots the resolved account and rule trace.
- **Accounting:** a purchase charge is expensed to the resolved charge account; it does not change inventory WAC or valuation. A sales charge is an income line; it does not move stock and does not create COGS.
- **VAT:** each charge carries its own VAT code and rate snapshot; charges are included in document totals and VAT returns.
- **Out of scope for v1:** landed-cost allocation, capitalising freight into inventory, freight-forwarder cost amortisation, duty and customs allocation.

## Consequences

- Feature 04 adds unit weight and volume to the product master and validates them.
- Feature 06A adds the `charge_definition` dimension and exposes the effective account on charge definitions. Feature 06C adds the nullable dimension column in its migration.
- New slice 06C owns the charge definition and the single calculation service. Features 09, 11, 15 and 17 own their document charge tables and call that service.
- Purchase invoices post charge expense and input VAT; they never debit inventory for the charge.
- Sales invoices post charge income and output VAT; they never post COGS for the charge.
- The related-documents chain includes invoice charges linked to their source order charges.

## Alternatives considered

- **Capitalise purchase charges into stock cost** — deferred: it requires landed-cost allocation, revaluation and COGS adjustments, i.e. a landed-goods module.
- **Use ordinary product lines for charges** — rejected: charge basis, `applies_per`, tax defaults and account determination do not belong on inventory products.
- **Store a raw GL code on each order charge** — rejected: it bypasses the central rule table and the visible effective-account pattern.
- **Always calculate once per order** — rejected: weight and volume charges must follow the actual shipped or received quantity.
