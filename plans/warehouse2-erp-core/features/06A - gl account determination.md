# Feature 06A — GL Account Determination

**Depends on:** 01, 03, 04, 05, 06
**Goal:** Resolve every posting's nominal account through one central, auditable rule table, while showing the effective account on the master record and the document.

**Rules:** GLD-01…GLD-12; X-06, X-20, X-21, X-28, R2R-01, R2R-02
**Gates:** none. ADR-0010 records the policy.

## Requirements

- **Account roles.** Every posting uses a fixed role: `INVENTORY`, `COGS`, `SALES_REVENUE`,
  `SALES_RETURNS`, `PURCHASE_EXPENSE`, `PURCHASE_RETURNS`, `GRNI`,
  `PURCHASE_PRICE_VARIANCE`, `STOCK_ADJUSTMENT_EXPENSE`, `AR_CONTROL`, `AP_CONTROL`,
  `VAT_OUTPUT`, `VAT_INPUT`, `VAT_CLEARING`, `YEAR_END_CLEARING`, `BANK_CHARGES`,
  `INTEREST`, `WRITE_OFF`, `FREIGHT_IN` and `FREIGHT_OUT`. Each role defines the allowed
  account types and whether it is a control account.
- **Rule table.** `AccountDeterminationRule` stores transaction type, account role, optional
  dimensions (warehouse, product category, product, supplier group, supplier, customer group,
  customer, country, charge definition), account, priority, effective dates, active flag, notes
  and audit fields. Only dimensions allowed for the role may be set. A rule that would create an
  ambiguous match is rejected at save time. Feature 06C adds the nullable `charge_definition_id`
  dimension in its own migration; this feature keeps the dimension registry open.
- **Visible account.** Every master record shows a **Posting accounts** panel with one row per
  applicable role. Each row shows the effective account as `code — name` and the source:
  `set here`, inherited from category, inherited from warehouse, inherited from group, or
  company default. Editing the account writes a record-level rule. Blank means inherit. No
  opaque posting-group codes are shown to users.
- **Resolution order.** The most specific active, in-date rule wins; priority resolves ties.
  Product rules beat category rules, which beat warehouse rules, which beat the company
  default. Customer/supplier rules apply only to the roles that allow them. The service
  returns the account, the matching rule and a trace of the rules considered.
- **Stock roles.** Inventory, COGS, stock adjustment and purchase variance resolve from
  product → product category → warehouse → company default. The receipt, shipment, adjustment
  and invoice use cases call the resolution service; they never hard-code a nominal code.
- **AR and AP control.** The AR control account sits with the customer (customer group or
  company default when blank). The AP control account sits with the supplier (supplier group
  or company default when blank). The invoice snapshots the control account it posted to, and
  aging/reconciliation group by control account.
- **VAT.** Each VAT code carries an output VAT account and an input VAT account. The VAT rate
  remains effective-dated on the code; the accounts are on the code. VAT clearing and
  year-end clearing are company-level settings, not selectable on a product or partner.
- **GRNI.** GRNI is one company-level transient control account. It is not selectable on a
  product, category or warehouse. Receipt posts to it; the purchase invoice clears it.
- **Non-stock.** A `SERVICE` or `CHARGE` product uses `PURCHASE_EXPENSE` on purchase and
  `SALES_REVENUE` on sale. It never asks for inventory or COGS. Non-stock lines can share an
  order with stock lines; they skip allocation, GRN, shipment and COGS.
- **Charge accounts.** Charge definitions use `PURCHASE_EXPENSE` or `FREIGHT_IN` on the purchase
  side and `SALES_REVENUE` on the sales side. The `charge_definition` dimension lets each charge
  resolve its own account. The charge definition shows the effective account and source, and the
  posting snapshots the resolved account and rule trace. Purchase charges never resolve to
  Inventory; sales charges never resolve to COGS.
- **Validation.** The account picker filters by role, allowed account type and control flag.
  Header or inactive accounts are rejected. A posting with no matching rule or company default
  is blocked with a clear error; there is no silent fallback.
- **Snapshot and audit.** The journal line stores the resolved account. The source document
  or journal stores the rule ID and rule trace. Rule changes and record-level overrides are
  audited and effective-dated; posted journals keep the account they used.
- **Permissions.** `accounting:determination:view`, `accounting:determination:edit` and
  `accounting:determination:simulate`. Master-data editors may view the panel; only the
  accounting permission may change the account.
- **UI.** Master-data "Posting accounts" panels, including charge definitions; an
  account-determination rule list/form for accountants with conflict warnings; a company accounts
  settings page for GRNI, VAT clearing, year-end clearing and role defaults; and a "simulate
  posting" screen showing the resolved account, rule trace and proposed debit/credit lines.
- **Company settings.** The company settings page also holds `payment_run_sun`,
  `originating_sort_code` and `originating_account_number` (X-35; consumed by feature 24).
- **Country dimension.** The rule table's `country` dimension sources from the partner's
  `country_code` (X-33).

## Technical Implementation Steps

1. Add `GLD-01…GLD-12` to the canonical model and record the non-stock exceptions to R2R-10 and
   P2P-05. Reference ADR-0010.
2. Add models: `AccountRole` (or a typed enum with a validation table), `AccountDeterminationRule`
   and the rule-trace fields on the journal/source. Add nullable dimension FKs for the dimensions
   this feature owns, effective dates, priority and audit. Feature 06C adds `charge_definition_id`
   in its migration. Add partial unique indexes for record-level rules per
   `(transaction_type, role, scope)` so a record cannot have two competing overrides.
3. Add one Alembic revision; keep it reversible. Do not add nominal-code columns to product,
   category, warehouse, supplier or customer; the rule table is the source of truth and the
   record screen reads the effective rule.
4. Implement `AccountDeterminationService.resolve(context)` as the only account-selection
   path: validate dimensions for the role, filter active/effective rules, order by
   specificity/priority, reject ambiguity, load the company default, and return the account,
   rule and trace. The service must raise a domain error when nothing resolves.
5. Build the master-data posting-account panels for product, category, warehouse, supplier,
   customer, VAT code and charge definition. The panel shows the effective account and source;
   editing writes a record-level rule through the service. The account picker filters by
   role/type/control.
6. Build the rule maintenance screen and the "simulate posting" screen. The simulation shows
   the account, rule trace and proposed debits/credits without writing.
7. Add company accounts settings for GRNI, VAT clearing, year-end clearing and the default
   account per role.
8. Wire the posting use cases (features 07, 10, 11, 12, 16, 17 and 20) to resolve accounts
   through this service. Store the account and rule trace with the journal. No posting code
   may contain a nominal code literal.
9. Add permission scopes and audit. Rule changes, overrides and simulations are audited.
10. Add tests:
    - `test_GLD_01_posting_uses_account_determination_service`
    - `test_GLD_02_role_account_type_is_enforced`
    - `test_GLD_03_master_record_shows_effective_account_and_source`
    - `test_GLD_04_product_beats_category_beats_warehouse_beats_default`
    - `test_GLD_04_ambiguous_rule_is_rejected`
    - `test_GLD_03_charge_definition_shows_effective_account`
    - `test_GLD_04_charge_definition_rule_beats_company_default`
    - `test_GLD_05_ar_control_is_snapshotted_on_invoice`
    - `test_GLD_05_aging_groups_by_control_account`
    - `test_GLD_06_vat_accounts_come_from_vat_code`
    - `test_GLD_06_vat_applies_to_direction_is_checked`
    - `test_GLD_07_grni_is_company_level_only`
    - `test_GLD_08_non_stock_line_uses_expense_and_skips_cogs`
    - `test_GLD_09_rule_change_does_not_change_posted_journal`
    - `test_GLD_10_rule_change_and_override_are_audited`
    - `test_GLD_11_invalid_account_is_rejected`
    - `test_GLD_12_missing_account_blocks_posting`
11. Add property tests for resolution precedence and coverage of every role, and a browser
    check of the master-data panel, rule form and simulation screen.

## Acceptance Criteria

- [x] Every posting role is typed and has a validated set of allowed account types and a
      control flag.
- [x] A record shows the effective account and source; editing it writes a record-level rule.
- [x] Resolution is deterministic: product → category → warehouse → company default for stock
      roles; customer/supplier rules apply only where allowed.
- [x] Ambiguous rules are rejected, and the rule trace is stored with the posting.
- [x] AR/AP control accounts sit with the customer/supplier; the invoice snapshots the control
      account and aging groups by it. (Service-level snapshot/grouping proven; invoice aggregate lands in feature 17.)
- [x] VAT output/input accounts come from the VAT code; VAT clearing and year-end clearing are
      company-level.
- [x] GRNI is one company-level account and cannot be set on a product, category or warehouse.
- [x] Non-stock lines use expense/revenue roles and never inventory/COGS; mixed lines work. (Service-level resolution proven; line flows land in features 09/15/16.)
- [x] Invalid or inactive accounts are rejected; a missing account blocks the posting.
- [x] Rule changes are effective-dated and audited; posted journals keep their accounts.
- [x] The master-data panel, rule form and simulation screen match `DESIGN.md`.
- [x] Quality gates pass for backend and frontend, including the migration round trip.
