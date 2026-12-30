# Feature 26 — Budgets and Budget-vs-Actual

**Depends on:** 06, 06D, 21
**Goal:** Enter a versioned budget by account, period and dimension, and compare it with posted actuals without touching a spreadsheet.

**Rules:** R2R-76…R2R-80
**Gates:** none. ADR-0020 records the policy.
**Status:** COMPLETE (2026-12-30). Claimed and amended in issue 156 (approved 2026-12-29).

| Slice | Content | Status |
| --- | --- | --- |
| 1 | Server: tables, versions, rows, spreading, copying, activation, permissions | Built |
| 2 | Screens: budget list, entry grid, spread and copy dialogs | Built |
| 3 | Budget-vs-actual report | Built |
| 4 | CSV import | Built |

## Requirements

- **Budget header.** A budget belongs to one fiscal year and has a name, version number, status (`DRAFT`, `ACTIVE`, `ARCHIVED`), notes, creator and timestamps. Exactly one budget per fiscal year is `ACTIVE`.
- **Draft and active.** A `DRAFT` budget is editable. An `ACTIVE` budget is read-only; changing it requires copying to a new draft version and activating that. Activating archives the previous active budget; nothing is deleted. There is no approval step.
- **Lines.** Account, period, optional dimension values and amount. The key is unique per account, period and dimension combination. Amounts are `Decimal`, 2 dp, entered and shown in the account's normal balance, so budgeted income is typed as a positive figure; the server stores them debit-positive. Only income and expense accounts can be budgeted. Header accounts and control accounts cannot carry budget lines. A blank period is not budgeted; zero is a budget of nothing.
- **Spreading.** An annual amount can be spread evenly across the 12 periods of the fiscal year. The rounding residual goes to the final period so the total is exact. It can also be spread by a percentage for each period, for seasonal trade: the 12 percentages total 100 and the residual goes to the final period that has a percentage, so a 0% period stays at zero. A single amount can also be repeated across selected periods.
- **Copy and uplift.** Copy a budget from the prior year or another version, keeping the account, period and dimension structure, with an optional percentage uplift applied and re-rounded per line.
- **Entry grid.** Accounts down the page, 12 periods across, with totals per account and per period. Show the account code and name together. Support spread, repeat, clear, copy and paste of a value range.
- **Import.** CSV into a chosen draft, read by the shared import engine's CSV reader: `account_code`, `period` (1 to 12), `dimension` (`DEPT=OPS;PROJ=X1`, as in a journal import) and `amount`. A line sets one amount, a blank amount clears it, and amounts not in the file stay. Whole-file validation, per-row errors, dry run and atomic commit. A budget downloads in the same format; an empty one lists every usable account. A budget import is not master data and does not use the X-30 dependency order.
- **Actuals.** Posted journals for the period, excluding closing entries. Voided and reversed documents follow the ledger, not the source document.
- **Budget version.** The report uses the fiscal year's active budget unless the reader chooses another version.
- **Whole periods.** The report runs from one accounting period to another; it does not split a period by date.
- **Variance.** Variance = actual − budget. The report labels it favourable or adverse using the account's normal balance, shows the percentage when the budget is non-zero and leaves it blank otherwise. Show period and year-to-date columns for budget, actual, variance and variance %.
- **Reconciliation.** Budget-vs-actual reconciles to the P&L for the same period and dimension filter. An account with actuals but no budget line appears with actual and a blank budget. The budget never posts and never affects an account balance or the trial balance.
- **Dimensions.** Lines carry values from 06D. The variance report filters and groups by any dimension, with an unassigned bucket, matching DIM-07.
- **Permissions.** `accounting:budget:view`, `accounting:budget:edit`, `accounting:budget:activate`. Activation and version creation are audited.
- **UI:** budget list with fiscal year, version and status; budget entry grid; spread and copy dialogs; import screen; budget-vs-actual report with period/YTD toggle and dimension filters. Use the data-table and journal-entry patterns in `DESIGN.md`.
- **Out of scope:** customer, supplier or item budgets; rolling forecasts; driver-based budgets; approval workflow; per-department security.

## Technical Implementation Steps

1. Create `backend/app/domains/finance/budgets/` with models, schemas, services, import definition and routes.
2. Add models: `Budget` (fiscal year, name, version, status, notes, actor, timestamps) and `BudgetLine` (budget, account, period, amount, dimension map validated by 06D). Add a unique key per budget + account + period + dimension set, checks for 2 dp amounts and a partial unique index for one `ACTIVE` budget per fiscal year.
3. Add one Alembic revision; keep it reversible.
4. Implement `BudgetService`: create draft, update lines, spread, repeat, copy with uplift, activate (archive the previous active), and archive. Reject edits to an active budget.
5. Implement `BudgetVarianceService.variance(budget, period_from, period_to, dimensions)`: read the P&L actuals from feature 21's read model, join the chosen version's lines (the active budget by default), compute period and YTD budget, actual, variance and variance %, and classify favourable/adverse by account normal balance.
6. Add the budget import on feature 01's CSV reader and row errors, as the journal and statement imports do: template, account lookup, period validation, dimension validation, dry run and atomic commit. It is not a registered definition, because those have no target budget and replay a file by its checksum.
7. Add endpoints: `GET/POST /api/v1/budgets`, `GET/PATCH /api/v1/budgets/{id}`, `POST /api/v1/budgets/{id}/spread`, `POST /api/v1/budgets/{id}/copy`, `POST /api/v1/budgets/{id}/activate`, `POST /api/v1/budgets/{id}/archive`, `GET /api/v1/budgets/{id}/amounts.csv`, `POST /api/v1/budgets/{id}/import/check`, `POST /api/v1/budgets/{id}/import`, `GET /api/v1/reports/financial/budget-vs-actual`. Use `ETag` and `Idempotency-Key`.
8. Add the frontend screens and wire the generated client; keep the grid keyboard-first and show the resolved dimension values.
9. Add tests:
   - `test_R2R_76_one_active_budget_per_fiscal_year`
   - `test_R2R_76_activating_archives_the_previous_budget`
   - `test_R2R_76_active_budget_is_read_only`
   - `test_R2R_77_budget_line_key_is_unique`
   - `test_R2R_77_control_and_header_accounts_cannot_be_budgeted`
   - `test_R2R_78_spread_residual_lands_in_final_period`
   - `test_R2R_78_pattern_spread_leaves_zero_percent_periods_at_zero`
   - `test_R2R_78_copy_with_uplift_re_rounds_each_line`
   - `test_R2R_79_variance_is_actual_minus_budget`
   - `test_R2R_79_variance_is_favourable_for_revenue_over_budget`
   - `test_R2R_79_variance_percentage_blank_when_budget_is_zero`
   - `test_R2R_80_budget_never_posts_to_the_ledger`
   - `test_R2R_80_variance_reconciles_to_the_pnl`
   - `test_R2R_80_account_without_budget_shows_actual`
10. Add property tests for spread totals and variance signs, a concurrency test for two activations of the same fiscal year, and a browser check of the entry grid and variance report.

## Acceptance Criteria

- [x] A fiscal year has exactly one active budget; activating a new version archives the old one.
- [x] Active budgets are read-only; changes create a new draft version.
- [x] Budget lines are unique per account, period and dimension; control and header accounts are rejected.
- [x] Spreading an annual amount totals exactly, with the residual in the final period, evenly or by percentages.
- [x] Copy with uplift keeps the structure and re-rounds each line.
- [x] Variance is actual minus budget, labelled favourable or adverse by account type, with a blank percentage when budget is zero.
- [x] Variance reconciles to the P&L for the same period and dimension filter.
- [x] Budgets never post to the ledger or change an account balance.
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration round trip.
