# Feature 24 — Payment Runs

**Depends on:** 12, 13
**Goal:** Turn due supplier invoices into a reviewed, confirmed payment batch with a bank file and remittances, without a second payment write path.

**Rules:** R2R-66…R2R-70
**Gates:** DEC-16 (unapplied payment/credit model, already blocks 12). DEC-32 is recorded: BACS Standard 18.

## Requirements

- **One run, one bank account, one run date.** A run belongs to a single active bank account and proposes payments as at its run date. It stores its number, bank account, run date, status (`PROPOSED`, `CONFIRMED`, `CANCELLED`), totals, file name and checksum, actor and timestamps.
- **Proposal.** Select open purchase invoices with a due date on or before the run date for active suppliers. Exclude fully paid, voided and already allocated invoices. Report as exceptions, never silently drop: inactive suppliers, suppliers with missing bank details, invoices excluded by the user, and supplier credits that remain unapplied.
- **Netting.** Per supplier, proposed = sum of selected invoice balances − unapplied supplier credits − debit notes, rounded to 2 dp and never negative. A net credit stays a supplier credit and is carried forward, not paid. The proposal shows every component so the user can see the arithmetic.
- **Review and adjust.** Before confirmation the user can exclude a supplier or an invoice, or reduce a line for a partial payment. Every adjustment requires a reason and is audited. A run never edits an invoice, a credit or a payment.
- **Confirmation.** Confirming posts one payment per supplier through the feature-12 payment service, allocated to the selected invoices, and lets feature 12 update invoice status and supplier credits. Confirmation is idempotent per run: a retry returns the same result, and a confirmed run cannot be edited or confirmed again.
- **Reversal.** Corrections use the payment reversal path in feature 12. Reversing a payment reopens its invoices. A run is never "unconfirmed"; it is cancelled only before confirmation.
- **No approval.** Payments commit on entry (ADR-0007); the confirmation is the control, consistent with recurring journals (ADR-0012).
- **Output.** A confirmed run produces one **BACS Standard 18** file for its bank account and one remittance advice per supplier. The file uses fixed-width records with CRLF line endings: 80-character label/header/trailer records and 106-character payment data records, plus the contra entry for the originating account. Amounts are in pence; payee name and payment reference are limited to 18 characters; the company's Service User Number is a company setting. Control totals (record count, amount and hash) are recalculated and must match the detail before the file can be downloaded. The file, its checksum and the remittances are stored with the run and audited.
- **Payment method and settings.** Run payments are stamped with payment method BACS (R2R-84); the SUN is read from company settings (X-35, feature 06A) and the originating sort code and account number come from the selected run bank account (the bank account wins over settings).
- **Bank reconciliation.** Payments appear as unreconciled bank transactions in feature 13. The run does not mark anything reconciled.
- **Permissions.** `accounting:payment:view/run/pay/cancel` plus the payment reversal permission where applicable. Confirmation requires re-authentication.
- **UI:** run setup (bank account, run date, optional supplier filter), proposal review with supplier totals, invoice and credit detail, exceptions panel and adjustment action, confirmation, output downloads, run history. Use the transactional-document and data-table patterns in `DESIGN.md`.
- **Out of scope:** customer collections and direct debits, advances and prepayments, foreign currency, settlement discounts, and automatic posting without review.

## Technical Implementation Steps

1. Create `backend/app/domains/finance/paymentruns/` with models, schemas, services, file writers and routes. Do not create a second payment model.
2. Add models: `PaymentRun` (number, bank account, run date, status, totals, file name and checksum, actor, timestamps) and `PaymentRunLine` (supplier, source invoice/credit, included flag, proposed amount, adjusted amount, exclusion reason, resulting payment). Add unique run number, checks for non-negative amounts and one confirmed run per idempotency key.
3. Add one Alembic revision; keep it reversible. Store money as `NUMERIC(18,4)` and reject floats.
4. Implement `PaymentRunService`:
   - `propose(bank_account, run_date, filters)`: select invoices and credits, compute supplier and run totals, snapshot the selection and exceptions.
   - `adjust(line, included, amount, reason)`: validate against the source balance, require a reason, audit.
   - `confirm(run)`: lock the source invoices and credits, call the feature-12 payment service once per supplier with its allocations in one transaction, link the resulting payments, set `CONFIRMED`, emit the event and generate the file and remittances synchronously in the same transaction. Idempotent on retry.
   - `cancel(run)`: only while `PROPOSED`.
5. Implement the `PaymentFileWriter` interface and the BACS Standard 18 writer: fixed-width 80-character records with CRLF, amounts in pence, 18-character payee name and reference, SUN and originating account from company settings, and control totals recalculated and matched before download. Generate remittances from the same snapshot.
6. Add endpoints: `GET/POST /api/v1/payment-runs`, `GET /api/v1/payment-runs/{id}`, `PATCH /api/v1/payment-runs/{id}/lines/{lineId}`, `POST /api/v1/payment-runs/{id}/confirm`, `POST /api/v1/payment-runs/{id}/cancel`, `GET /api/v1/payment-runs/{id}/file`, `GET /api/v1/payment-runs/{id}/remittances/{supplierId}`. Use `Idempotency-Key` on create, adjust and confirm.
7. Add permission scopes and re-authentication on confirm. Add the frontend screens and wire the generated client.
8. Add tests:
   - `test_R2R_66_run_selects_invoices_due_on_or_before_run_date`
   - `test_R2R_66_run_excludes_inactive_suppliers`
   - `test_R2R_66_run_reports_missing_bank_details`
   - `test_R2R_66_run_confirmation_is_the_control`
   - `test_R2R_67_run_nets_credits_and_debit_notes`
   - `test_R2R_67_run_never_proposes_negative_payment`
   - `test_R2R_67_run_reduction_requires_reason`
   - `test_R2R_68_confirm_posts_one_payment_per_supplier`
   - `test_R2R_68_confirm_is_idempotent`
   - `test_R2R_68_confirmed_run_cannot_be_edited`
   - `test_R2R_69_run_produces_file_and_remittances`
   - `test_R2R_69_bacs_has_80_char_labels_and_106_char_data_records`
   - `test_R2R_69_bacs_amounts_are_in_pence`
   - `test_R2R_69_bacs_payee_name_and_reference_are_18_characters`
   - `test_R2R_69_file_checksum_is_stored`
   - `test_R2R_70_payment_uses_run_bank_account`
   - `test_R2R_70_payments_appear_unreconciled_in_bank_rec`
   - `test_R2R_70_missing_bank_details_blocks_supplier`
9. Add property tests for netting totals and rounding, a concurrency test for two confirmations of the same run, and a browser check of the review and exceptions screens.

## Acceptance Criteria

- [x] A run proposes exactly the invoices due on or before its run date for active suppliers, and lists every exclusion with a reason.
- [x] Supplier totals net off credits and debit notes, round to 2 dp and never go negative.
- [x] Adjustments require a reason and are audited; the run never edits an invoice or a payment.
- [x] Confirmation posts one payment per supplier through feature 12, allocates to the selected invoices and is idempotent.
- [x] A confirmed run cannot be edited or confirmed again; reversal uses the payment reversal path.
- [x] A confirmed run produces one BACS Standard 18 file and one remittance per supplier, with the checksum stored.
- [x] The BACS file has 80-character label records and 106-character data records, amounts in pence, 18-character payee name and reference, and control totals that match the detail.
- [x] Payments appear as unreconciled bank transactions; the run does not reconcile them.
- [x] Missing bank details block a supplier and are reported, never silently paid elsewhere.
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration round trip.
