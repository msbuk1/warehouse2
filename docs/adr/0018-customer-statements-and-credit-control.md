# ADR 0018: Customer Statements and Credit Control

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` R2R-71…R2R-75, O2C-02; `plans/warehouse2-erp-core/features/17 - sales invoices receipts credit notes and returns.md`, `21 - reporting and dashboard.md`, `25 - customer statements and credit control.md`

## Context

Feature 21 produces an aged receivables report, but nothing sends a statement or chases an overdue invoice. Chasing is a daily job for a credit controller: send statements, follow up the oldest debt, record who was contacted, stop chasing a disputed invoice or a promised payment, and put an account on hold when it stops paying.

A statement is a customer-facing document, so it must be built from posted records only and must reconcile to the ledger. A reminder is not a financial document, but it changes state: it records contact, can suspend chasing, and can place a hold that blocks new orders.

## Decision

- **New slice 25 — customer statements and credit control**, depending on features 17 and 21. It reads posted AR documents and writes only its own records plus the customer hold through the feature-05 customer command.
- **Statement run.** A run produces one statement per selected customer for a date range: opening balance, posted invoices, credit notes, receipts and adjustments in the period, closing balance, and ageing as at the statement date. Only posted records appear; voided documents are excluded. Re-issuing a statement creates a new version and never deletes the previous one.
- **Statement delivery.** Statements are rendered as PDFs, stored against the customer account, and either emailed through the configured SMTP adapter or downloaded for printing. A run over many customers is a job.
- **Reminder policies.** Ordered steps by days overdue, each with a message template and an active flag. A daily run creates suggestions for customers with invoices past due; **nothing is sent until a user releases the suggestion**. This matches recurring journals: the scheduler proposes, the user acts.
- **Reminder content.** A reminder covers only invoices that are past due, unpaid, not disputed, and belong to a customer who is not on credit hold or under an active promise to pay. An invoice never appears twice in the same step; the next step needs the configured interval.
- **Credit hold, dispute and promise.** A customer can be placed on credit hold with a reason (it blocks new acknowledgments per O2C-02 and reminder sends); an invoice can be marked in dispute (it stays on statements and in ageing but is not chased); a promise to pay records a date and amount and suppresses reminders until that date. A broken promise resumes them. Each action is permissioned, reason-required and audited.
- **History.** Every statement and reminder records the customer, documents, step, contact, delivery outcome and actor. Failures are reported and retried; history is never deleted.
- **Out of scope for v1:** late-payment interest, fees, legal escalation, customer portal, SMS, and automatic sending without review.

## Consequences

- New rules R2R-71…R2R-75 are added to the canonical model.
- New slice 25 owns statement runs, reminder policies and suggestions, disputes, promises, holds and the customer account history.
- Feature 05 exposes the credit-hold command; slice 25 calls it and never writes the customer table.
- Feature 17 exposes the posted invoice, credit-note and receipt read models used to build statements and ageing; no second AR query is written.
- Feature 21's aged debt report stays read-only; statements reuse its ageing definition.
- SMTP settings are added to the environment variables (`WAREHOUSE2_SMTP_*`).
- Tests are named for the rules, for example `test_R2R_71_statement_uses_posted_documents_only` and `test_R2R_73_reminder_skips_disputed_invoices`.

## Alternatives considered

- **Automatic sending from the daily scheduler** — rejected for v1: no email leaves the system without a user action, consistent with recurring journals.
- **Statements as a screen-only report** — rejected: a statement is a document the customer receives; it must be stored and re-issuable.
- **Build statements from the aged debt report only** — rejected: ageing is a snapshot, not an opening balance and movement history.
- **A reminder per invoice rather than per customer** — rejected: it produces several letters a day to the same customer and hides the total owed.
- **Track credit control in a spreadsheet** — rejected: it is the manual step this slice removes.
