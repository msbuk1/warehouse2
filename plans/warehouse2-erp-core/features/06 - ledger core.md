# Feature 06 — Ledger Core: Chart of Accounts, Periods, Journals and VAT Setup

**Depends on:** 01, 03
**Goal:** Provide the double-entry ledger engine that every financial posting uses: chart of accounts, open/closed periods, posted-and-reversible journals, and effective-dated VAT codes and rates.

**Rules:** R2R-01…R2R-09, R2R-38, R2R-40, R2R-45
**Gates:** none (DEC-28 affects invoice tax point in feature 17, not the ledger setup)

## Requirements

- **Chart of accounts.** Seed the system accounts at go-live: Cash at Bank 1100, Accounts Receivable 1200, Inventory 1300, Accounts Payable 2100, GRNI 2150, VAT Output 2200, VAT Input 2300, Sales Revenue 4100, COGS 5100 and PPV 5150. Mapping is configuration, not hard-coded IDs. Account codes are unique and immutable after use. Header accounts cannot be posted to; control accounts are posted only by their subledger; inactive accounts cannot receive postings.
- **Journals.** At least two lines; exactly one of debit/credit is greater than zero per line; zero lines are rejected; amounts are positive; total debits equal total credits to 2 dp. Journals post at entry and are immutable. A correction is a linked reversal; the original becomes `REVERSED` and cannot be reversed twice. There is no draft or approval state.
- **Idempotency.** Auto-generated journals are idempotent per source event and carry a foreign key to the source document. Re-posting the same event never duplicates the journal.
- **Periods.** Monthly. Posting to a closed period is rejected. Closing requires all journals posted; closing and reopening are audited. Reopening is admin-only and reason-required.
- **VAT setup.** VAT codes are static categories (standard, reduced, zero, exempt, outside scope); VAT rates are effective-dated children. Every document line later snapshots `vat_code`, `vat_rate_pct`, `net`, `vat` and `gross`. VAT is rounded per line to 2 dp; invoice totals are the sum of line VAT. Feature 06A adds the output/input VAT accounts to the VAT code.
- **Permissions.** Manual journal create, post and reverse are separate permissions (`accounting:journal:create`, `accounting:journal:post`, `accounting:journal:reverse`).
- **UI:** chart-of-accounts tree/list and account form; journal entry (use the journal-entry variant in `DESIGN.md`), journal list and reversal action; period list with close/reopen; VAT code and rate maintenance.

## Technical Implementation Steps

1. Create `backend/app/domains/finance/ledger/` with models, schemas, services and routes.
2. Add models: `Account`, `JournalEntry`, `JournalLine`, `AccountingPeriod`, `VatCode`, `VatRate`. Add checks for debit/credit exclusivity, positive amounts, unique account code and unique period. Add the source-document foreign key and idempotency key.
3. Add one Alembic revision; seed the system accounts and VAT codes through a versioned seed script or data migration, not hard-coded logic. Keep the downgrade reversible.
4. Implement `JournalPostingService.post()` as the only write path: validate period, balance, accounts and source idempotency, then write the journal, lines, audit and outbox in one transaction. Implement `reverse()` as a linked reversal.
5. Add endpoints: `GET/POST /api/v1/accounts`, `GET/POST /api/v1/journals`, `POST /api/v1/journals/{id}/reverse`, `GET /api/v1/periods`, `POST /api/v1/periods/{id}/close`, `POST /api/v1/periods/{id}/reopen`, `GET/POST /api/v1/vat-codes`, `/vat-rates`.
6. Add tests: `test_R2R_04_journal_must_balance`, `test_R2R_05_zero_or_two_sided_line_is_rejected`, `test_R2R_06_posted_journal_is_immutable_and_reversal_is_linked`, `test_R2R_07_same_source_event_does_not_duplicate_journal`, `test_R2R_08_posting_to_closed_period_is_rejected`, `test_R2R_38_vat_rate_is_effective_dated`, `test_R2R_45_closing_requires_all_journals_posted`.
7. Add the frontend routes and screens; use the generated client.

## Acceptance Criteria

- [ ] The system accounts exist, cannot be deleted or re-typed, and header/control rules are enforced.
- [ ] A journal with fewer than two lines, a zero line or an unbalanced total is rejected.
- [ ] A posted journal cannot be edited; reversal creates a linked entry and cannot run twice.
- [ ] Re-posting the same source event is idempotent.
- [ ] Posting to a closed period is rejected; close requires all journals posted; reopen is admin-only, reason-required and audited.
- [ ] VAT rates are effective-dated and lines snapshot the rate used.
- [ ] Journal-entry UI shows balanced/unbalanced state and disables `[ POST ]` when invalid.
- [ ] Every endpoint declares a permission scope; journal writes are audited and idempotent.
- [ ] Quality gates pass, including the migration round trip.
