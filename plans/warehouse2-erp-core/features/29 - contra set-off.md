# Feature 29 — Contra Set-Off (Deferred to V2)

**Status:** DEFERRED. Written up 2026-12-15 at the product owner's request;
**not** part of the v1 plan (features 00–28). Build after v1 go-live, or
earlier only if dual-role trading (a business that is both customer and
supplier) becomes operationally significant.

**Depends on:** 05 (supplier/customer masters), 11/12 (AP open balances),
17 (AR balances). All built.

**Goal:** Offset receivables and payables between paired supplier/customer
records with no bank movement — e.g. a customer who is also a supplier:
settle all or part of a sales invoice against all or part of a purchase
invoice (or vice versa) in one document.

**Candidate rules (provisional IDs — confirm against the canonical model
before building):**
- **R2R-88 (proposed):** A contra settlement nets a receivable against a
  payable between paired supplier/customer records without a bank leg. It
  posts Dr AP / Cr AR at gross invoice amounts; no VAT adjustment arises
  (both invoices declared their VAT at issue).
- **R2R-89 (proposed):** Contra allocations reduce open balances on both
  invoices exactly like payment allocations; invoice PAID/PARTIALLY_PAID
  derivation includes contra allocations.
- **R2R-90 (proposed):** A contra can only be raised for a linked
  supplier↔customer pair, in an open period, with a mandatory reason; it
  posts on entry and is corrected by reversal only.

## Requirements (draft — decisions marked PROPOSED still need sign-off)

- **Pairing (PROPOSED: explicit link).** `Supplier.customer_id` — a unique,
  nullable FK "also a customer" (picker on partner forms; customer form
  shows the back-link read-only). Contra is allowed only for linked pairs.
  *Alternative considered:* free pairing at contra time (any supplier +
  any customer, reason + audit only). Deferred with the feature; decide at
  build time. Recommendation stands: explicit link, because accidentally
  offsetting two unrelated same-name parties is a worse failure mode than
  the one-off master-data cleanup.
- **Contra document.** Header: paired supplier + customer, contra date,
  reason (mandatory). Lines: explicit sales-invoice ↔ purchase-invoice
  pairs, each with an amount > 0 allocated, bounded at posting time by
  `min(sales open balance, purchase open balance)` under row locks.
  Partial amounts allowed on either side; multiple pairs per document
  allowed (PROPOSED batch document, not pairwise singles).
- **Journal.** One journal per contra: Dr AP control accounts (per purchase
  invoice snapshot) / Cr AR control accounts (per sales invoice snapshot),
  grouped by (AP control, AR control, dimension maps filtered per line by
  applicability, ADR-0046). No bank leg. Document date = accounting date =
  contra date; the period must be open. Whether an AP-cutoff late flag
  applies (mirroring purchase-invoice late handling) is PROPOSED yes for
  symmetry.
- **Balances and status.** New `ContraAllocation` rows count in both open
  balance derivations (sales `balances.py` and the AP open balance in the
  payments aggregate) exactly like payment allocations. Fully contra-settled
  invoices derive PAID; partially show the remaining open balance. (Whether
  PAID is the right label vs a distinct settled-by-contra marker: PROPOSED
  PAID — one settled state, provenance visible via allocations.)
- **Immutability.** Posts on entry (event document, ADR-0007). Corrections
  by reversal: linked reversal journal, allocations removed, invoices
  reopen. No edits, no deletes. Idempotent posting per contra document.
- **Reporting interactions.** Aged AR/AP reconciliation components gain
  contra (totals still tie to TB control accounts). Payment runs (24)
  exclude contra-settled invoices automatically via open balances.
  Customer statements (25) should show contra settlements as settlement
  lines against both documents.
- **UI:** Finance → Contra list + entry form: pair picker (linked pairs
  only), sales/purchase invoice pickers showing live open balances on both
  sides, allocation lines with amounts, journal preview, reverse action.
  Show supplier and customer on the header only.

## Technical Implementation Steps (draft)

1. Partner link: `supplier.customer_id` UNIQUE nullable FK→customer
   (RESTRICT), exposed on supplier/customer schemas + forms (counterpart
   picker, cannot self-pair, pairing must be symmetric-safe: a customer
   linked from at most one supplier).
2. New aggregate in the payments domain (PROPOSED standalone tables rather
   than extending the dual-party-incompatible `Payment` check constraints):
   `ContraSettlement` (number, supplier, customer, contra_date, reason,
   journal_entry_id, reversal fields mirroring payments) and
   `ContraAllocation` (contra FK, sales_invoice_id, purchase_invoice_id,
   amount). One Alembic revision; reversible.
3. `ContraService.post/reverse` as the only write path: lock both invoices
   (sorted), recompute open balances, validate pair allocations, post the
   grouped journal via `JournalPostingService` (`allow_control=True`),
   audit + outbox. Balances derivations updated to subtract ACTIVE contra
   allocations on both sides.
4. Permissions (PROPOSED): `accounting:contra:view/create/reverse`,
   granted to FINANCE (and ADMINISTRATOR automatically). Catalogue bump.
5. Frontend screens on the transactional-document pattern (Finance →
   Contra), generated client regenerated.
6. Tests (rule-named, IDs provisional):
   - `test_R2R_88_contra_offsets_sales_against_purchase_invoice`
   - `test_R2R_88_contra_partial_amount_leaves_remainder_open`
   - `test_R2R_89_contra_allocations_reduce_both_open_balances`
   - `test_R2R_90_contra_requires_linked_pair_and_reason`
   - `test_R2R_90_contra_amount_bounded_by_open_balances`
   - `test_R2R_90_contra_reversal_reopens_both_invoices`
   - batch contra with multiple pairs + grouped journal controls test

## Acceptance Criteria (draft)

- [ ] A linked dual-role pair can be offset in one document, fully or
      partially, with no bank movement and no VAT adjustment.
- [ ] Both invoices' open balances and statuses reflect contra allocations;
      aged totals still reconcile to TB control accounts.
- [ ] Unlinked pairs and over-allocation are rejected; posting is
      idempotent and reversible; every contra is audited.
- [ ] UI matches `DESIGN.md`; quality gates pass incl. migration round trip.

## Open decisions for build time

- Pairing: explicit link (recommended) vs free pairing with reason.
- Batch document (multiple pairs) vs one pair per contra.
- Contra date behaviour vs AR/AP cutoffs (late flag? hard reject in closed
  AR period is already implied by the open-period journal rule).
- Permission scope names/grants; whether reversal needs the `reverse`
  scope separately from `create`.
- Statement (25) presentation of contra settlements.

## Implementation note (2026-12-15)

Requested by the product owner during v1 sequencing ("offset a sales
invoice against all or part of a supplier invoice or vice versa") and
explicitly deferred to v2 in the same conversation. Nothing in v1 changes
to accommodate it beyond the open-balance derivations being allocation-based
(already true), so the later build is additive.
