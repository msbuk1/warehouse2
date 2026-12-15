# Feature 13 — Bank Accounts and Reconciliation

**Depends on:** 06, 12
**Goal:** Maintain company bank accounts, import statements idempotently, match statement lines to payments/journals and finalise reconciliation.

**Rules:** R2R-35…R2R-37
**Gates:** none

## Requirements

- **Bank accounts.** A company bank account links to a GL account, has a name, account number/sort code (masked unless permissioned), currency GBP and an active flag. The payment GL account comes from the selected bank account.
- **Statement import.** Import is idempotent. A statement line is deduplicated by bank account + date + amount + reference (or a stable bank ID). Re-importing the same file does not duplicate lines. Support CSV in v1; record the import source and timestamp.
- **Matching.** Match a bank line to a payment or journal line by exact amount/date, then fuzzy amount ±0.01 and date ±3 days, then manual. Show suggested matches and allow a manual match/unmatch. A matched line cannot be matched twice.
- **Reconciliation.** Finalising locks the matched lines and updates the reconciled balance. Unfinalised reconciliation can be adjusted; finalised reconciliation is immutable. Reconciled state is derived from finalised `ReconciliationMatch` rows and exposed read-only (`is_reconciled`, matched at/by); `journal_line` gains no reconciled columns (R2R-36 as amended, R2R-06 immutability).
- **Charges and interest.** Bank charges, interest and fees are reconciled as excluded or posted to the appropriate expense/income account; they are never silently ignored. The charge account is resolved by feature 06A.
- **UI:** bank-account list/form, statement import, reconciliation workbench with exact/fuzzy suggestions, matched/unmatched filters and finalise action. Use the data-table pattern.

## Technical Implementation Steps

1. Create `backend/app/domains/finance/banking/` with models, schemas, services and routes.
2. Add models: `BankAccount`, `BankTransaction`, `Reconciliation`, `ReconciliationMatch`. Add unique dedupe keys, amount/date checks and status fields.
3. Add one Alembic revision; keep it reversible.
4. Implement `BankStatementService.import()` with a stable dedupe key and `ReconciliationService.match()`/`finalise()` as the only write paths. Matching writes audit and outbox; finalise locks the lines and updates the reconciled balance.
5. Add endpoints: `GET/POST /api/v1/bank-accounts`, `POST /api/v1/bank-statements/import`, `GET /api/v1/bank-transactions`, `POST /api/v1/reconciliations`, `POST /api/v1/reconciliations/{id}/match`, `POST /api/v1/reconciliations/{id}/finalise`.
6. Add permission scopes: `accounting:bank:view/edit`, `accounting:reconciliation:view/run/finalise`.
7. Add tests: `test_R2R_35_statement_import_is_idempotent`, `test_R2R_36_exact_then_fuzzy_then_manual_matching`, `test_R2R_36_finalised_reconciliation_is_locked`, `test_R2R_37_bank_charge_is_posted_or_excluded`, plus a manual-match and unmatch test.
8. Add the frontend screens and wire the generated client.

## Acceptance Criteria

- [x] Importing the same statement twice does not duplicate lines.
- [x] Matching tries exact, then fuzzy, then manual, and a line cannot be matched twice.
- [x] Finalising locks matched lines and updates the reconciled balance; a finalised reconciliation cannot be edited.
- [x] Bank charges, interest and fees are posted or explicitly excluded, never ignored.
- [x] Bank-account numbers are masked unless the user has the banking permission.
- [x] The reconciliation workbench shows matched/unmatched state and the suggested matches.
- [x] Every endpoint declares a permission scope; writes are idempotent and audited.
- [x] Quality gates pass, including the migration round trip.

## Implementation note (2026-12-15)

Built in three chunks (foundation → reconciliation core → frontend). Bank GL
sourcing (selected bank account with party defaults and generic fallback),
encrypted/masked account numbers with the audited reveal scope, and the seeded
charge/interest-income roles are recorded in ADR-0047; R2R-30, R2R-35 and
R2R-37 are amended in place there. Migration `20261215_0038`; permission
catalogue `2026-12-13.8` at build, `2026-12-13.9` after merging feature 18.
