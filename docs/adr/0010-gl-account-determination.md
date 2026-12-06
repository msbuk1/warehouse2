# ADR 0010: GL Account Determination

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` R2R-01, R2R-02, X-06, X-20, X-21; `docs/adr/0004-build-general-ledger-in-house.md`; `plans/warehouse2-erp-core/features/06A - gl account determination.md`

## Context

The canonical model says the system accounts are configuration, but it does not define how a posting chooses its nominal account. The legacy application had a chart of accounts and manual journals, but no default-account mapping for receipts, invoices, shipments, adjustments or payments. The product owner wants the account visible on the master record, while keeping the mapping controlled and auditable.

One record needs several accounts. A product posts to inventory, COGS, revenue, purchase variance and stock adjustment at different times. A customer or supplier needs a control account. A VAT code needs output and input accounts. A single account field on a record cannot cover this.

## Decision

Adopt a central account-determination rule table in R2R, with the effective account shown on the master record.

### Account roles

Every posting uses a fixed role: `INVENTORY`, `COGS`, `SALES_REVENUE`, `SALES_RETURNS`, `PURCHASE_EXPENSE`, `PURCHASE_RETURNS`, `GRNI`, `PURCHASE_PRICE_VARIANCE`, `STOCK_ADJUSTMENT_EXPENSE`, `AR_CONTROL`, `AP_CONTROL`, `VAT_OUTPUT`, `VAT_INPUT`, `VAT_CLEARING`, `YEAR_END_CLEARING`, `BANK_CHARGES`, `INTEREST`, `WRITE_OFF`, `FREIGHT_IN` and `FREIGHT_OUT`. Each role defines the allowed account types and whether it is a control account.

### Rule table

`AccountDeterminationRule` stores transaction type, account role, optional dimensions, account, priority, effective dates, active flag, notes and audit fields. The dimensions are warehouse, product category, product, supplier group, supplier, customer group, customer and country. Only dimensions allowed for the role may be set. The most specific matching active rule wins; priority resolves ties. A rule that would create an ambiguous match is rejected at save time.

### Visible on the record

Every master record shows a **Posting accounts** panel with one row per applicable role: the effective account as `code — name`, and its source (`set here`, inherited from category, inherited from warehouse, company default). Editing the account writes a record-level rule. Blank means inherit. There are no opaque posting-group codes in the user interface.

### Hierarchy

- Stock roles: product → product category → warehouse → company default.
- Sales revenue: product → product category → customer → warehouse → company default.
- Purchase variance: product → product category → supplier → warehouse → company default.
- AR control: customer → customer group → company default.
- AP control: supplier → supplier group → company default.
- VAT output and input: linked to the VAT code.
- GRNI, VAT clearing and year-end clearing: company-level only.

The role decides which dimensions apply. A warehouse cannot override an item group for AR control, and a supplier cannot override an item for COGS.

### Control accounts and snapshots

AR control sits with the customer; AP control sits with the supplier. The invoice stores the control account and the VAT account it posted to. Aging and reconciliation group by control account. GRNI is a single company-level transient account and is not selectable on a product, category or warehouse. VAT clearing and year-end clearing are company-level.

### Non-stock transactions

Non-stock products are `SERVICE` or `CHARGE`. Their lines can appear on the same sales and purchase orders as stock lines. They skip allocation, GRN, shipment and COGS. A non-stock purchase line posts to `PURCHASE_EXPENSE`; a non-stock sales line posts to `SALES_REVENUE`. The order closes when every line is either shipped or service-completed and invoiced. This is an exception to R2R-10 and P2P-05 for non-stock lines.

### Controls

Rules are effective-dated and audited. Posted journals keep the account they used. The resolved account and rule trace are stored with the posting. Account pickers filter by role, account type and control flag. A posting with no matching rule or company default is blocked with a clear error; there is no silent fallback. Permissions are `accounting:determination:view`, `accounting:determination:edit` and `accounting:determination:simulate`.

New rules `GLD-01…GLD-12` are added to the canonical model.

## Consequences

- Chart-of-accounts changes do not require editing every item or partner.
- Accountants can add rules by item group, warehouse, customer group, country and effective date, while users still see the account on the record.
- AR/AP reconciliation must group by control account, not assume one company-wide balance.
- Posting use cases must call the determination service; hard-coded nominal codes are prohibited.
- The model's R2R section, the posting rules and the non-stock exceptions must be updated before implementation.

## Alternatives considered

- **Nominal codes on every master record only** — simple, but cannot handle multiple roles, inheritance or future exceptions cleanly.
- **Opaque posting groups only** — scalable, but the user cannot see the account on the record.
- **Company-level AR/AP control only** — simpler reconciliation, but it does not meet the requirement.
- **No account determination service; each posting chooses its own account** — rejected: it breaks the one-rule, one-owner principle and makes audit impossible.
