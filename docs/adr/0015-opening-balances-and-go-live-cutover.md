# ADR 0015: Opening Balances and Go-Live Cutover

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` R2R-60…R2R-65; `plans/warehouse2-erp-core/features/00 - opening balances and go-live cutover.md`, `06 - ledger core.md`, `07 - stock engine.md`, `11 - purchase invoices and three-way match.md`, `17 - sales invoices receipts credit notes and returns.md`, `21 - reporting and dashboard.md`

## Context

Every move to a new ledger has to load the position it takes over: the trial balance, the open customer and supplier items, and the stock on hand. Opening balances loaded badly cost the first month in corrections, and no later feature fixes them.

The general-ledger side is one balanced journal. The AR and AP control accounts are different in kind: their balance is the sum of open invoices and credits. Loading the control balance as a journal line while also loading the invoices as records leaves two numbers that can drift from day one. The agreed model is that the invoices themselves post the control entries, so the control account is derived from the open items by construction.

The existing trial balance holds AR and AP control at **gross**, VAT included, because invoice posting debits the control with the gross amount. That VAT was declared on the old system's final return, so it must not be posted or returned again. Ageing still needs the original invoice and due dates, which may sit in periods the new system does not have.

## Decision

- **One cutover path.** Opening balances are loaded through a privileged, audited path that is separate from normal postings. It is open until the cutover is signed off; after sign-off it is locked, and reopening requires a privileged permission and a reason.
- **Opening trial balance.** The trial balance imports as one balanced journal with an `OPENING` flag and the cutover accounting date (the first day of the first live period). It excludes the AR control, AP control and inventory control accounts, which are posted from their detail uploads. A trial balance whose debits do not equal its credits is rejected outright.
- **Opening AR and AP items.** Each item carries customer/supplier, the old document reference, document date, due date, net, VAT and gross outstanding, and an `OPENING` flag. Only the **gross outstanding** posts: `Dr AR / Cr Opening Balance` for receivables, `Dr Opening Balance / Cr AP` for payables. No VAT is posted. The net and VAT columns exist to value the item and to prove the VAT control balance; they are not journal lines.
- **No double VAT.** Opening items are excluded from every VAT return and from the AR/AP period cutoffs. Their document date is retained for ageing and statements only; it is not a tax point in the new system. A part-paid item is loaded at its outstanding amount against its original due date.
- **Opening stock.** Each line carries product, warehouse, lot/serial where tracked, quantity and unit cost. It posts an `IN` stock movement sourced from the opening batch (`Dr Inventory / Cr Opening Balance`) and establishes the opening WAC. It is not a receipt and does not run the receipt workflow.
- **Reconciliation gate.** Cutover cannot be signed off unless: the trial balance balances; the AR detail total equals the AR control line removed from it; the AP detail total equals the AP control line removed from it; the stock detail value equals the inventory control line removed from it; and the Opening Balance account is zero after all detail postings. Differences are reported per account and block sign-off. The VAT cross-check is reported but does not block.
- **Period guard.** The first live accounting period cannot be closed before cutover is signed off.
- **File format.** CSV is the contract for every import (trial balance, AR, AP, stock, journals). Excel users save as CSV. Rows are validated with per-row errors; nothing posts until the batch is valid and posted as a whole.
- **Journals.** CSV journal import is a general capability, not just a cutover tool. Account, debit, credit, description and optional dimension; the file must balance and validate against the chart and an open period; a successful import creates one posted journal, never drafts.

## Consequences

- New slice **00 — opening balances and go-live cutover** owns the cutover state, the imports, the reconciliations and the sign-off. It is numbered for priority, not build order: it is built after the slices it writes through.
- Feature 01 provides the CSV reader, the `ImportBatch` record and the shared import contract. Features 00, 06 and 23 use them and do not add their own parser.
- Features 11 and 17 carry `is_opening` and the opening batch link on invoices, exclude flagged items from VAT returns and cutoffs, and allow them to be paid and allocated normally afterwards.
- Feature 21 excludes opening items from VAT reporting and provides the opening summary and reconciliation reports.
- The Opening Balance account is a company-level system account, resolved through 06A; it is not selectable on ordinary journals.
- Opening imports are idempotent per batch. A batch can be discarded before sign-off; after sign-off the path is closed.
- New rules R2R-60…R2R-65 are added to the canonical model.
- Tests are named for the rules, for example `test_R2R_62_opening_ar_posts_gross_without_vat` and `test_R2R_63_ar_detail_must_equal_control`.

## Alternatives considered

- **One summary journal per control account, invoices as records only** — rejected: the control account can drift from the open items, and nothing proves they agree.
- **No posting from invoices; the trial balance carries the control balances** — rejected: nothing enforces agreement, so the first aged-debt report is already wrong.
- **Net-only AR/AP upload** — rejected: the control accounts are gross; every customer and supplier balance would be short by its VAT and receipts would not allocate.
- **Gross upload that posts VAT** — rejected: double counts VAT already declared on the old system's final return.
- **Opening items as ordinary invoices with a VAT code** — rejected: they would enter VAT returns and period cutoffs when they must not.
- **Native XLSX parsing** — rejected: adds a dependency for no benefit over save-as CSV.
