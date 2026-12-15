# ADR 0047: Selected Bank Account Is the Bank GL Source, With Party Defaults

- **Status:** Accepted
- **Date:** 2026-12-15
- **Deciders:** Product owner
- **Amends:** R2R-30 (fallback order), R2R-35 (dedupe keys),
  R2R-37 (expense/income) in `docs/00-domain/ERP_DOMAIN_MODEL.md` (amended
  in place)
- **Related:** R2R-29…37, R2R-66…70 (payment runs); ADR-0010 (GL account
  determination); ADR-0017 (payment runs)

## Context

Feature 12 resolved every payment's bank leg through the generic `BANK`
determination role, seeded to the single system account 1100, because no
company bank accounts existed yet. Feature 13 introduces company bank
accounts, each linked to its own GL account, and R2R-30 requires the
payment GL account to come from the selected bank account. The `BANK`
role carries an empty determination dimension set and the rule table has
no bank-account scope column, so scoping by bank account through 06A
would mean adding a ninth determination dimension (rule-table column,
resolution context, scoring, schemas) to express what the `BankAccount`
row already states directly.

## Decision

- **The selected bank account is a sanctioned determination source for
  the `BANK` role** — a narrow, documented exception to ADR-0010's single
  resolution path, limited to payment/receipt posting and the bank leg
  of charge postings. The bank account's GL account is validated with
  the same checks determination applies (active, non-header, `ASSET`,
  non-control) via the public `validate_account_for_role` wrapper. No
  ninth dimension is added.
- **Resolution order:** explicit bank account on the payment → party
  default company bank account (`Supplier`/`Customer.default_bank_account_id`,
  applied server-side when omitted) → generic `BANK` determination.
  The resolved GL account is snapshotted on the payment
  (`bank_gl_account_id`); the bank account is stored when one resolved.
  An inactive resolved bank account or an unusable GL account blocks
  posting loudly — there is no silent determination fallback.
- **Company bank numbers are encrypted at rest** (`enc:v1:` + field
  cipher, mirroring partner bank details), masked (••••last-4) on all
  reads by default. Full values require the dedicated
  `accounting:bank:reveal` scope — MFA-sensitive and withheld from
  break-glass — and every reveal is audited. `accounting:bank:view`
  alone (also granted to OPERATIONS for the payment picker) only ever
  sees masked values.
- **Reconciled state stays derived** (R2R-36): `is_reconciled` and
  matched-at/by come from finalised `ReconciliationMatch` rows, exposed
  on banking surfaces only in v1; `journal_line` gains no columns.
  A session's closing balance is derived from its matched lines
  (charge-posted lines count, excluded lines do not); opening balances
  live on the bank account until the go-live cutover (feature 00).
- **Charges and interest** post from the reconciliation screen by kind:
  `CHARGE` → `BANK_CHARGES` and `INTEREST_PAID` → `INTEREST` (expense,
  seeded account 5170), `INTEREST_RECEIVED` → new `BANK_INTEREST_INCOME`
  role (revenue, seeded account 4110). R2R-37 is amended from
  "expense account" to "expense or income account" accordingly. A line
  is always posted or explicitly excluded with a reason — never ignored.

## Consequences

- Determination rules remain bank-account-agnostic; admins cannot
  override a bank account's GL through the rule table (the link on the
  bank account is the single source, and `gl_account_id` is immutable).
- Feature 24 payment runs pass their bank account explicitly through
  the same path (R2R-70); no further plumbing is needed there.
- Payments posted before feature 13 keep a null `bank_account_id` and
  their 1100 GL snapshot; they reconcile through the seeded default
  bank account's GL account like any other line on 1100.
