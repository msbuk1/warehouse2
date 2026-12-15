# Feature 19 — Planned POs and Release

**Depends on:** 09, 18
**Goal:** Hold replenishment proposals as a separate aggregate and release an approved proposal into exactly one purchase order.

**Rules:** P2I-12…P2I-14, P2P-06; X-27
**Gates:** none (DEC-30 recorded in ADR-0029).

## Requirements

- **Separate aggregate.** A planned PO is a P2I replenishment proposal, not a purchase order.
  It is a distinct record from `PurchaseOrder` (ADR-0008).
- **Header and lines only.** A planned PO has header fields (supplier, warehouse, dates, notes) and
  lines (product, quantity, required date, price estimate). There are no duplicated header-level
  product or quantity fields. Multi-product planned POs share one supplier and warehouse. The
  planned-PO supplier is prefilled from the product's default supplier (`item_supplier.is_default`, P2I-36).
- **Status.** `DRAFT → APPROVED → ORDERED`, plus `CANCELLED`. Approval is a separate record from
  feature 03 and is required for release. Only `APPROVED` proposals can be released.
- **Release.** Releasing creates a purchase order at `20 Entered` in the **same transaction**,
  snapshots the planned lines onto the PO, records the header link on both records and stores the
  source planned-PO line on each PO line, then moves the planned PO to `ORDERED`. The PO is normal
  and editable from `20`.
- **Idempotent.** Repeated release commands for the same planned PO return the already-created PO
  and never create a second order.
- **No reverse conversion.** A released planned PO cannot be reopened; cancelling the PO does not
  return the proposal to `APPROVED`. Corrections happen on the PO.
- **PO at `10 Planned` is not a planned PO.** A purchase order created before entry (status
  `10 Planned`) cannot be released through this feature; release applies only to approved planned
  POs.
- **On order.** `on_order` is updated transactionally when POs are confirmed, received, cancelled or
  closed. It is never manually editable except through an audited correction. Release creates the
  PO at `20 Entered` and does **not** change `on_order` — the quantity is added when the PO is
  confirmed, per P2I-14.
- **UI:** planned-PO list and form, approval panel, release confirmation showing the resulting PO,
  and a link between the proposal and the PO. Show the supplier and warehouse on the header only.

## Technical Implementation Steps

1. Add models: `PlannedPurchaseOrder` (number, supplier, warehouse, status, requested dates, notes,
   approval link, released-PO link, audit) and `PlannedPurchaseOrderLine` (product, quantity,
   required date, estimated unit cost, line notes). Add status and quantity checks and a unique
   number. Do not reuse `PurchaseOrder` tables or statuses.
2. Add one Alembic revision; keep it reversible. Add a unique constraint linking a planned PO to at
   most one PO.
3. Implement `PlannedPurchaseOrderService`: create/update in `DRAFT`, submit for approval, approve
   through feature 03, cancel before release. Editing after approval invalidates the approval or is
   blocked; choose one and enforce it consistently.
4. Implement `release(planned_po_id)` as a single transactional command: lock the proposal, verify
   `APPROVED`, create the PO at `20 Entered`, copy header and line snapshots with each PO line
   storing its source planned-PO line, link both headers, set `ORDERED`, audit and emit the event.
   Release does not touch `on_order` (it changes at confirm, per P2I-14). On retry, return the
   existing PO.
5. Do not add a conversion back from PO to planned PO. Cancellation of the PO leaves the proposal
   `ORDERED` and does not reopen it.
6. Add permission scopes such as `planning:plannedpo:view/create/edit/approve/release/cancel`.
   Approval permission is distinct from create/edit.
7. Build the frontend screens on the transactional-document and list patterns in `DESIGN.md`.
   Release shows a preview of the PO number and lines before committing.
8. Add tests:
   - `test_P2I_12_planned_po_is_separate_from_purchase_order`
   - `test_P2I_12_planned_po_status_flow`
   - `test_P2I_12_release_requires_approval`
   - `test_P2I_12_release_creates_one_po_at_20_entered`
   - `test_P2I_12_release_links_both_records`
   - `test_P2I_12_release_is_idempotent`
   - `test_P2I_13_planned_po_has_header_and_lines_only`
   - `test_P2I_13_multi_product_planned_po_shares_supplier_and_warehouse`
   - `test_P2I_14_on_order_not_changed_by_release`
   - `test_P2I_14_on_order_is_not_manually_editable`
   - `test_P2P_06_po_in_10_planned_cannot_be_released`
   - `test_X_27_released_po_line_references_planned_po_line`
   - `test_P2P_06_cancelled_po_does_not_reopen_planned_po`
9. Add a concurrency test that releases the same proposal twice and a browser check of the proposal,
   approval and release screens.

## Acceptance Criteria

- [x] Planned POs are a separate aggregate with header and lines only.
- [x] The status flow is `DRAFT → APPROVED → ORDERED` plus `CANCELLED`; approval is a separate
      record.
- [x] Release creates exactly one PO at `20 Entered` in the same transaction, snapshots the lines
      and links both records.
- [x] Repeated release is idempotent and never creates a second PO.
- [x] A PO in `10 Planned` cannot be released through this feature.
- [x] `on_order` is unchanged by release (it changes at confirm) and is not manually editable.
- [x] Released proposals cannot be reopened; cancelling the PO does not reverse the conversion.
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration
      round trip.

## Implementation note (2026-12-15)

Built in three chunks (aggregate + approval → convert + release → frontend).
Bulk-select conversion on the suggestions worklist creates grouped DRAFTs and
marks suggestions `CONVERTED`; the real `PlannedPoSuppressor` (DRAFT/APPROVED
planned POs) replaced the feature-18 stub. Approval syncs back to the planned
PO from both the screen buttons and lazy reads (the feature-03 services
commit internally; wrappers adopt/re-lock around that). Release stamps
PO-line `source_*` through the PO write path, preserved across later PO edits
(X-27), and links both headers. Migration `20261215_0040`; permission
catalogue `2026-12-13.10` at build, `.11` after merging feature 20.
