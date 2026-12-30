# ADR 0020: Budgets and Budget-vs-Actual

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` R2R-76…R2R-80; `plans/warehouse2-erp-core/features/06 - ledger core.md`, `06D - accounting dimensions.md`, `21 - reporting and dashboard.md`, `26 - budgets and budget-vs-actual.md`

## Context

The ledger reports history only. There is no way to compare a period's actual result with a plan inside the system.

Market evidence says formal budgeting is a minority activity among small firms — around half have a documented budget, and the smallest are the least likely to have one. Every SME accounting package nevertheless ships a GL budget, usually by account with one or two analysis dimensions (Xero tracking categories, QuickBooks classes, Sage departments and cost centres). None of them budgets by customer, supplier or item; that activity lives in sales forecasting and purchasing planning.

The product owner has chosen to build the standard GL-plus-dimension budget. The slice is small because the dimensions, the ledger, the CSV import engine and the reporting views already exist, and it gives owners budget-vs-actual without a spreadsheet. The risk of low use is accepted.

## Decision

- **New slice 26 — budgets and budget-vs-actual**, depending on features 06, 06D and 21.
- **A budget belongs to a fiscal year** and has a name and a version. Exactly one budget per fiscal year is `ACTIVE`; activating another archives the previous one. Archived budgets are retained.
- **Draft and active.** A `DRAFT` budget is editable. An `ACTIVE` budget is read-only; changing it means copying it to a new draft version and activating that. This keeps reporting stable and leaves an audit trail of revisions. There is no approval step — a budget is a plan, not a commitment.
- **Lines.** A budget line is account, period, optional dimension values and an amount. The key is unique per account, period and dimension combination. Amounts are `Decimal`, 2 dp, entered debit-positive and displayed according to the account's normal balance.
- **Spreading and copying.** An annual amount can be spread evenly across the 12 periods, with the rounding residual in the final period so the total is exact. A budget can be copied from the prior year or another version with an optional percentage uplift.
- **Import.** Budgets import through the shared CSV engine (ADR-0016) with a per-entity template, dry run, row errors and atomic commit. A budget import is not master data and does not change the X-30 order.
- **Actuals and variance.** Actuals are posted journals for the period, excluding closing entries. Variance = actual − budget. The report labels it favourable or adverse using the account's normal balance and shows the percentage when the budget is non-zero; otherwise the percentage is blank.
- **No ledger effect.** A budget never posts, never changes an account balance and never appears in the trial balance. Budget-vs-actual reconciles to the P&L for the same period and dimension filter. An account with actuals but no budget line shows actual with a blank budget.
- **Reporting.** Variance is available by period and year to date, by account, and grouped or filtered by any dimension from 06D.
- **Out of scope for v1:** customer, supplier or item budgets; rolling forecasts; driver-based budgets; budget approval workflow; per-department security.

## Amendment, 2026-12-29

Agreed in issue 156 when the feature was claimed. Where these differ from the decision above, these apply.

- **Entry sign.** Amounts are entered as well as displayed in the account's normal balance, so income is typed as a positive figure. Storage stays debit-positive, matching the ledger, and one place in the budget service converts.
- **Spreading by percentages.** An annual amount can also be spread by a percentage for each period. The residual goes to the final period that has a percentage.
- **Choice of version.** Budget-vs-actual can compare any version; the active budget is the default.
- **Accounts.** Only income and expense accounts can be budgeted.
- **Periods.** Budget-vs-actual covers whole accounting periods.

## Consequences

- New rules R2R-76…R2R-80 are added to the canonical model.
- New slice 26 owns `Budget` and `BudgetLine`, the entry grid, spreading and copying, the import template and the variance read model.
- Feature 06 and 06D are used unchanged: budgets read accounts and dimensions, and never write journals.
- Feature 21 stays the general reporting slice; slice 26 owns the budget-vs-actual view and reuses the P&L read model.
- Budget imports reuse feature 01's CSV engine and follow the same whole-file validation and audit.
- Tests are named for the rules, for example `test_R2R_78_spread_residual_lands_in_final_period` and `test_R2R_79_variance_is_favourable_for_revenue_over_budget`.

## Alternatives considered

- **Defer budgeting to v1.1** — rejected by the product owner: the standard feature is cheap once dimensions exist, and owners expect it.
- **Customer, supplier or item budgets** — deferred: no SME accounting package offers them, the demand is unproven, and product/warehouse planning already belongs to feature 18.
- **Free-text spreadsheet import only** — rejected: it gives no reconciliation, no versioning and no audit.
- **Allow several active budgets per year** — rejected: variance reporting needs one unambiguous plan.
- **Let an active budget be edited in place** — rejected: prior reports would silently change.
- **Post budget figures as ledger entries** — rejected: budgets are not transactions and would corrupt the accounts.
