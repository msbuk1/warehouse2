# Feature 25 — Customer Statements and Credit Control

**Depends on:** 17, 21
**Goal:** Send customers a statement that reconciles to the ledger, and chase overdue invoices through reviewed reminders, disputes, promises and credit holds.

**Rules:** R2R-71…R2R-75, R2R-83; O2C-02
**Gates:** none. ADR-0018 records the policy.

## Requirements

- **Statement run.** Select customers (all with a balance or activity, a customer group, or a list) and a date range. One statement per customer. Opening balance is the closing balance at the day before the range; the run adds posted invoices, credit notes, receipts and adjustments in the range to reach the closing balance. Only posted records appear; voided documents are excluded.
- **Statement content.** Company and customer header (showing the customer postal address, X-33), statement period, opening balance, transaction lines (date, type, reference, due date, debit, credit, running balance), closing balance, ageing buckets (current, 1–30, 31–60, 61–90, 90+ days), and an optional remittance slip. Write-offs appear as their own transaction line so the closing balance is explained (R2R-83). Ageing is as at the statement end date and uses the same definition as feature 21.
- **Statement storage.** Each statement is rendered to PDF and stored against the customer account with its period, totals and version. Re-issuing the same period creates a new version; the previous version is retained and never overwritten.
- **Statement delivery.** Email the stored PDF through the configured SMTP adapter, or download it for printing. A run over many customers runs as a job and reports per-customer success or failure; failures are retried.
- **Reminder policies.** Ordered steps with `days_overdue`, a message template, an active flag and an interval before the next step. Steps cannot overlap or run out of order; a policy can be deactivated but not deleted once used.
- **Suggestions.** A daily run creates suggestions for customers with invoices past due under an active policy. Nothing is sent until a user reviews and releases the suggestion. Releasing renders the letters and sends them; cancelling records a reason.
- **Reminder content.** Only invoices that are past due, unpaid, not disputed, and belong to a customer who is not on credit hold or under an active promise to pay. An invoice never appears twice at the same step; the next step requires the configured interval. A customer receives one reminder covering all eligible invoices, not one per invoice.
- **Credit hold.** Place or lift a customer credit hold with a reason. A hold blocks new acknowledgments (O2C-02) and reminder sends; it never changes historical documents. Uses the feature-05 customer command.
- **Dispute.** Mark an invoice in dispute with a reason; a disputed invoice stays on statements and in ageing but is excluded from reminders until the dispute is closed.
- **Promise to pay.** Record a date, amount and note against a customer. Reminders are suppressed until the promised date; if the date passes unpaid, the promise is broken and reminders resume. A promise can be cancelled with a reason.
- **Templates.** Message templates with a code, subject, body and merge fields (`{{customer_name}}`, `{{closing_balance}}`, `{{overdue_amount}}`, `{{oldest_due_date}}`, `{{statement_period}}`). Edited in the UI; used by reminder steps and the statement covering email.
- **History.** The customer account screen shows every statement, reminder, promise, dispute and hold with actor, timestamp and delivery outcome. History is append-only.
- **Permissions.** `sales:statements:view/run/send`, `sales:creditcontrol:view/manage`, `sales:creditcontrol:hold`, `sales:reminder:suggest/release`. Sending and holds require audit.
- **UI:** statement run setup and preview, statement list, reminder policy setup, suggestions review with eligible and excluded invoices, customer account history, dispute and promise actions, credit-hold action. Use the data-table and transactional-document patterns in `DESIGN.md`.
- **Out of scope:** late-payment interest, fees, legal escalation, customer portal, SMS, and automatic sending without review.

## Technical Implementation Steps

1. Create `backend/app/domains/finance/creditcontrol/` with models, schemas, services, renderers and routes.
2. Add models: `StatementRun`, `Statement` (customer, period, opening, closing, ageing snapshot, PDF path, version, issued at, delivery status), `ReminderPolicy`, `ReminderPolicyStep`, `Reminder` (customer, step, status `SUGGESTED`/`QUEUED`/`SENT`/`FAILED`/`CANCELLED`, totals, sent at, failure reason), `ReminderInvoice`, `PromiseToPay`, `InvoiceDispute`, `MessageTemplate`. Add checks for ordered steps, positive days and non-negative amounts.
3. Add one Alembic revision; keep it reversible. Do not add columns to `Customer`; the hold uses the existing field and the feature-05 command.
4. Implement `StatementService.build(customer, date_from, date_to)`: read posted invoices, credit notes, receipts and adjustments from feature 17, compute the opening and closing balances and the ageing snapshot, render the PDF and store it. Re-issue creates a new version.
5. Implement `ReminderService.suggest(run_date)`: apply active policies, select eligible invoices, group by customer, exclude paid, disputed, held and promised accounts, create `SUGGESTED` reminders with the eligible and excluded invoices. `release()` renders, queues delivery, records the outcome and advances the step. `cancel()` requires a reason.
6. Implement `CreditControlService` for holds, disputes and promises, calling the feature-05 customer command for the hold. Record actor, reason and timestamps.
7. Add a `PdfRenderer` interface with a Windows-friendly implementation (ReportLab) and an SMTP mail adapter using settings; do not couple the services to either. Record delivery failures and retry through the job.
8. Add endpoints: `POST/GET /api/v1/statement-runs`, `GET /api/v1/statements`, `GET /api/v1/statements/{id}/pdf`, `POST /api/v1/statements/{id}/send`, `GET/POST/PATCH /api/v1/reminder-policies`, `GET /api/v1/reminders/suggestions`, `POST /api/v1/reminders/{id}/release`, `POST /api/v1/reminders/{id}/cancel`, `POST /api/v1/invoices/{id}/disputes`, `POST /api/v1/disputes/{id}/close`, `POST /api/v1/customers/{id}/promises`, `POST /api/v1/promises/{id}/break`, `POST /api/v1/customers/{id}/credit-hold`, `DELETE /api/v1/customers/{id}/credit-hold`, `GET /api/v1/customers/{id}/account-history`, `GET/POST/PATCH /api/v1/message-templates`. Use `Idempotency-Key` on sends and state changes.
9. Add the frontend screens and wire the generated client.
10. Add tests:
    - `test_R2R_71_statement_uses_posted_documents_only`
    - `test_R2R_71_statement_opening_plus_movements_equals_closing`
    - `test_R2R_71_statement_ageing_buckets_are_correct`
    - `test_R2R_71_statement_reissue_creates_new_version`
    - `test_R2R_72_reminder_policy_steps_are_ordered`
    - `test_R2R_72_reminder_run_creates_suggestions_only`
    - `test_R2R_72_release_sends_and_records_outcome`
    - `test_R2R_73_reminder_skips_paid_invoices`
    - `test_R2R_73_reminder_skips_disputed_invoices`
    - `test_R2R_73_reminder_skips_customer_on_credit_hold`
    - `test_R2R_73_same_invoice_not_reminded_twice_at_same_step`
    - `test_R2R_73_one_reminder_per_customer_covers_all_eligible_invoices`
    - `test_R2R_74_credit_hold_blocks_acknowledgment`
    - `test_R2R_74_promise_to_pay_suppresses_reminders`
    - `test_R2R_74_broken_promise_resumes_reminders`
    - `test_R2R_74_dispute_removes_invoice_from_reminders_but_not_statements`
    - `test_R2R_75_delivery_failure_is_reported_and_retried`
    - `test_R2R_75_every_statement_and_reminder_is_stored_against_customer`
11. Add property tests for statement totals and ageing, a concurrency test for two releases of the same suggestion, and a browser check of the run, review and history screens.

## Acceptance Criteria

- [x] A statement reconciles: opening plus posted movements equals closing, and ageing agrees with feature 21.
- [x] Only posted documents appear; voided documents and drafts never do.
- [x] Re-issuing a statement creates a new version and retains the old one.
- [x] A reminder is only ever a suggestion until a user releases it.
- [x] Paid, disputed, held and promised accounts are excluded from reminders; an invoice is never reminded twice at the same step.
- [x] One reminder per customer covers all eligible invoices, not one per invoice.
- [x] A credit hold blocks new acknowledgments and reminder sends, and is audited.
- [x] A promise suppresses reminders until its date; a broken promise resumes them.
- [x] Every statement and reminder is stored against the customer with its delivery outcome; failures are retried.
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration round trip.

## Implementation note (2026-12-15)

Built in five chunks with two product-owner decisions beyond the spec:
statements use dated reconstruction (net-owed closing, current-status
reversal handling) and delivery is download/print only in v1 — SMTP email is
deferred to v2 (no mail infrastructure exists yet), so reminder statuses are
`SUGGESTED → ISSUED/CANCELLED` and there is no send endpoint. Credit hold
reuses the existing reasoned hold command (the customer form's reason-less
checkbox was removed; create/update of `credit_hold` rejected). Ageing uses
feature 21's six buckets. Migration `20261215_0044` after merge renumbering;
permission catalogue `2026-12-13.14`.
