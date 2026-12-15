# Feature 20 — Stock Counts

**Depends on:** 03, 06A, 07
**Goal:** Count stock in a controlled session, approve the variance, and post one adjustment document per location.

**Rules:** P2I-22…P2I-24; R2R-46
**Gates:** none. DEC-13 (submit → approve → post, no direct adjustment) is recorded in ADR-0037; DEC-30 is recorded in ADR-0029.

## Requirements

- **Session, not an adjustment.** A stock count is a session with a count scope, a snapshot of
  system quantities, entered counted quantities, a variance approval and a posting step. The stock
  engine is only touched at posting.
- **Status.** `DRAFT → COUNTING → SUBMITTED → APPROVED → POSTED`, plus `CANCELLED`. The count scope
  is defined in `DRAFT`; counting starts in `COUNTING`.
- **Snapshot.** Starting the count snapshots expected quantities per product/location (and lot or
  serial where tracked). The snapshot is immutable.
- **Count lines.** Each line records counted quantity, a note, the counter and the count timestamp.
  Blank lines are uncounted, not zero. A counted line cannot be silently overwritten by another
  user; reassignment is audited.
- **Separation of duties.** The counter and the approver should be different users. Approval
  requires `inventory:count:approve`; counting requires `inventory:count:execute`.
- **Expected at posting.** At posting, expected quantity = snapshot quantity + posted movements
  since the snapshot. Variance = counted quantity − expected quantity. The posting uses this
  recomputed expected quantity, not the stale snapshot.
- **Approval.** Approval is a separate record from feature 03 and applies to the submitted
  variances. Variances cannot be posted without approval.
- **Posting.** Posting creates one Stock ADJUST document per location/warehouse, linked to the
  count session, through the stock engine. It posts on entry; there is no draft adjustment.
  Posting is idempotent: a session cannot post twice.
- **Valuation.** Variance is valued at WAC: **Dr/Cr Inventory** and the opposite entry to Stock
  Adjustment Expense, resolved through feature 06A. No nominal code is hard-coded. A reason code
  and audit are recorded.
- **Immutability.** A posted count is immutable. Corrections use a new count or a stock adjustment
  reversal, never edits to the posted session.
- **Cancellation.** Cancelling is allowed before posting; after posting, use a reversal. Cancel
  records actor, time and reason.
- **UI:** count-session list, scope setup, count sheet by location/lot with snapshot and counted
  quantities, variance review with value, approval panel, posting result linking the adjustment
  documents.

## Technical Implementation Steps

1. Add models: `StockCountSession` (number, warehouse, scope, status, snapshot timestamp, approval
   link, posting links, audit) and `StockCountLine` (product, location, lot/serial nullable,
   snapshot quantity, counted quantity nullable, note, counter, counted at). Add status checks, a
   unique number and a unique line key per session/product/location/lot.
2. Add one Alembic revision; keep it reversible. No direct balance columns on the count; it reads
   the stock engine.
3. Implement `StockCountService`: create scope, start counting (snapshot), save counts, submit for
   approval, approve, cancel. Enforce status transitions and separation of duties.
4. Implement `post()`: lock the session, verify `APPROVED`, recompute expected from snapshot plus
   posted movements since the snapshot, compute variance, create one ADJUST per location/warehouse
   with reason, call the stock engine, resolve Inventory and Stock Adjustment Expense through
   feature 06A, post the journals, link the documents, mark `POSTED`, audit and emit the event in
   one transaction. Repeated posting returns the original result.
5. Reject edits to lines and scope after submission except through the documented approval flow.
   Posted sessions are immutable.
6. Add permission scopes `inventory:count:view/create/execute/approve/cancel` and audit every
   transition.
7. Build the frontend count sheet for keyboard-heavy entry: product/location/lot columns, snapshot,
   counted, variance and value; keep the count sheet printable by location.
8. Add tests:
   - `test_P2I_22_stock_count_is_a_session_not_an_adjustment`
   - `test_P2I_22_snapshot_is_immutable`
   - `test_P2I_23_status_flow_is_enforced`
   - `test_P2I_23_counter_and_approver_must_differ`
   - `test_P2I_23_blank_line_is_not_zero`
   - `test_P2I_24_posting_creates_one_adjust_per_location`
   - `test_P2I_24_variance_uses_recomputed_expected_at_posting`
   - `test_P2I_24_variance_cannot_post_without_approval`
   - `test_P2I_24_posted_count_is_immutable`
   - `test_P2I_24_posting_is_idempotent`
   - `test_R2R_46_variance_posts_at_wac_through_account_determination`
   - `test_GLD_12_missing_adjustment_account_blocks_posting`
9. Add a concurrency test where stock moves between snapshot and posting, and a browser check of
   the count sheet, approval and posting screens.

## Acceptance Criteria

- [x] A count is a session with an immutable snapshot, counted quantities and a variance approval.
- [x] The status flow is `DRAFT → COUNTING → SUBMITTED → APPROVED → POSTED` plus `CANCELLED`.
- [x] The counter and approver are different users; blank lines are not treated as zero.
- [x] Posting recomputes expected from the snapshot plus movements since the snapshot.
- [x] One ADJUST document per location/warehouse is created and linked to the session.
- [x] Variance posts at WAC to Inventory and Stock Adjustment Expense through feature 06A.
- [x] Posting requires approval and is idempotent; posted counts are immutable.
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration
      round trip.

## Implementation note (2026-12-15)

Built in two chunks (backend → frontend) with two corrections to the draft
formula, agreed at plan review: expected quantities are bounded at each
line's `counted_at` (not at posting), so movements after a line was counted
are preserved rather than duplicated or resurrected — with a
snapshot-boundary cross-check that blocks posting ("cancel and recount") when
the log math does not tie to locked balances; and a lazy-synced approval by a
counter or the creator syncs back to `COUNTING` instead of stranding the
session. Posting sits under `inventory:count:execute` (approval is the
control); one ADJUST document per warehouse (P2I-24 clarified in the model).
Blind counting is server-enforced through a single presenter. The
`STOCK_ADJUSTMENT_EXPENSE` role is seeded (account 5190) by the migration.
Migration `20261215_0041` after merge renumbering; permission catalogue
`2026-12-13.11`.
