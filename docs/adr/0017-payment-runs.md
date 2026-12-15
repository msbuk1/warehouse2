# ADR 0017: Payment Runs

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` R2R-66…R2R-70, DEC-32; `plans/warehouse2-erp-core/features/12 - supplier payments returns and performance.md`, `13 - bank accounts and reconciliation.md`, `24 - payment runs.md`

## Context

Feature 12 posts a supplier payment and allocates it to invoices one at a time. Suppliers are not paid that way: a bookkeeper selects the invoices that are due, nets off credits and debit notes, produces a bank file, sends remittances and marks the batch as paid. Doing that by hand is slow, easy to get wrong and is the hand-keying step that makes bank reconciliation harder than it needs to be.

The payment aggregate in feature 12 is already the single write path for money out and money in. A run must reuse it: a second payment table or a bulk update would duplicate posting, allocation, status and reversal behaviour.

## Decision

- **New slice 24 — payment runs**, depending on features 12 and 13. It owns the run, its proposal and its output; feature 12 keeps the payment aggregate and the posting path. No second write path is added.
- **One run, one bank account, one run date.** A run belongs to a single bank account and proposes payments as at its run date.
- **Proposal.** The run selects open purchase invoices whose due date is on or before the run date, for active suppliers. Suppliers without bank details, invoices the user excludes and anything not payable are reported as exceptions, not silently dropped.
- **Netting.** The proposed amount per supplier is the sum of the selected invoice balances less unapplied supplier credits and debit notes, rounded to 2 dp and never negative. A net credit remains a credit and is carried forward, not paid.
- **Review.** Before confirmation the user can exclude a supplier or invoice, or reduce a line to make a partial payment. Adjustments require a reason and are audited. A run never edits an invoice.
- **Confirmation.** Confirming posts one payment per supplier through the feature-12 payment service, allocated to the selected invoices, and updates invoice status. It is idempotent per run; a confirmed run cannot be edited or confirmed again, and corrections use the normal payment reversal path.
- **No approval.** Payments commit on entry (ADR-0007). The user's confirmation is the control, matching recurring journals (ADR-0012).
- **Output.** A confirmed run produces one payment file for its bank account and one remittance advice per supplier. The file, its checksum and the remittance records are stored with the run and audited. The file is **BACS Standard 18** (DEC-32). The writer sits behind one interface so a bank-specific CSV template can be added later without touching the run service.
- **Bank reconciliation.** Payments created by a run appear as unreconciled bank transactions in feature 13. The run never marks anything reconciled.
- **Scope.** Supplier payments only in v1. Customer collections, direct debits, advances, foreign currency and settlement discounts are out of scope.

## Consequences

- New rules R2R-66…R2R-70 are added to the canonical model.
- DEC-32 records BACS Standard 18 as the v1 output format. The writer interface keeps a bank-specific CSV template possible later.
- Feature 12 exposes `PaymentService.post()` unchanged; slice 24 calls it once per supplier. Feature 24 must not write `Payment`, `PaymentAllocation` or invoice status directly.
- Feature 13 links each payment to a statement line during reconciliation.
- Feature 21 adds the run history and exception report.
- A run stores its selection snapshot, adjustments, exclusion reasons, totals, file name and checksum, actor and timestamps.
- Tests are named for the rules, for example `test_R2R_68_confirm_is_idempotent` and `test_R2R_67_run_never_proposes_negative_payment`.

## Alternatives considered

- **Keep one-at-a-time payments only** — rejected: that is the manual step the run exists to remove.
- **Post the batch automatically from the proposal** — rejected: the user must see and control who gets paid.
- **A separate payment table for runs** — rejected: it duplicates posting, allocation and reversal, and drifts from feature 12.
- **An approval gate before confirmation** — rejected: it contradicts ADR-0007; confirmation is the control.
- **Write the bank-specific format into the core** — rejected: the format varies by bank; the BACS writer sits behind an interface so a template can be added later.

## Addendum (2026-12-15)

- **Additive stamping is compatible with the "unchanged" intent above.** `PaymentService.post()` gains optional source stamps (`source_type`/`source_document_type`/`source_document_id`) defaulting to the manual-entry behaviour (`MANUAL_ENTRY`/`SUPPLIER`/<supplier id>), so existing callers and behaviour are unchanged while a confirmed run can stamp its payments `PAYMENT_RUN` with the run as source.
- **Debit-note allocation source added.** `payment_allocation` gains a `DEBIT_NOTE` source (a `debit_note_id` alongside `party_credit_id`): a debit note settles its linked invoice either inside a posted payment or stand-alone via `apply_debit_note()` (used for zero-net suppliers), bounded by the note's remaining total; aged AP then explains only the unapplied remainder of each note.
