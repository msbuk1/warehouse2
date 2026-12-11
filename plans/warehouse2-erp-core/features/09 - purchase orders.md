# Feature 09 — Purchase Orders

**Depends on:** 03, 04, 05, 06C, 06D
**Goal:** Let buyers create, edit and confirm purchase orders with snapshotted lines, a shared status code and transactional on-order tracking.

**Rules:** P2P-02…P2P-08, X-25, X-26, X-28 (approval note only — see below)
**Gates:** none (DEC-30 recorded in ADR-0029)

> **User decisions (override the older wording where they conflict).** No approval
> check anywhere in this slice: confirm never calls the approval service, and
> approval applies only if an approval matrix is introduced later (X-26 note in
> the canonical model). `10 Planned` is editable work-in-progress and may be
> incomplete; `enter` (10 → 20) applies full validation. `20 Entered` and
> `30 Confirmed` are both editable (30 stays 30; re-sending the confirmation
> after an edit is the user's responsibility); the order locks from 40 onward.
> There is no `25` status and no DELETE endpoint.
> Print: the confirmation PRINT path is superseded by feature 28 (document designer) when its frontend lands.

## Requirements

- **Create.** `POST /api/v1/purchase-orders` accepts `initial_status` 10 or 20
  (default 20). At 20 the order is strict: active supplier, active warehouse,
  at least one line, positive quantity within UoM precision, `unit_cost >= 0`
  (required on every supplied line), active product, resolvable VAT on the
  order date, a per-line expected date, valid dimensions and valid charges.
  At 10 the order may be incomplete: supplier/warehouse are nullable, zero
  lines are allowed and `order_date` defaults to today. Any line supplied at
  10 must still be structurally valid (existing active product, qty > 0,
  unit cost, UoM precision, resolvable VAT, valid dimensions); only the
  expected date may be omitted. The number is generated at creation
  (`PO-YYYYMMDD-NNN`) and never reused. Client-supplied totals are rejected
  (422); totals are always server-recomputed.
- **Enter.** `POST /{id}/enter` moves 10 → 20 after re-running the full strict
  validation. It is the only way out of Planned besides cancel.
- **Plan (demote).** `POST /{id}/plan` moves 20 → 10 (permission: edit, same as
  enter; any other status is a 409 naming the current status). Demotion runs
  no completeness validation and writes audit + a `PurchaseOrderPlanned`
  outbox event. An existing Entered order is demoted with this command before
  incomplete work is saved via PATCH at 10; re-entering re-validates strictly.
- **Editing.** `PATCH /{id}` (If-Match required, 409 when missing/stale) is
  allowed in 10 (incomplete OK), 20 and 30 (strict). It cannot change status
  (no status field exists in the patch schema). In 30 the status stays 30 and
  on-order quantities are adjusted by the per-(product, warehouse) delta.
  From 40/50/90/99 PATCH returns 409. Lines closed short are frozen: a PATCH
  that changes or omits one returns 409. Strict validation failures in 20/30
  say the order must be demoted to Planned (10) via `POST /{id}/plan` before
  incomplete work can be saved by PATCH at 10.
- **Dimensions.** Each line carries the accounting-dimension map from feature
  06D, resolved product → category → supplier → warehouse (customer tiers are
  no-ops here) and stored as the canonical map. A client may send an explicit
  map; values differing from the resolved default need
  `accounting:dimension:override` (403 without) but **no reason** — the PO
  edit audit records before/after. Required-dimension enforcement does not
  apply at PO entry.
- **Line VAT.** Resolved per line: explicit `vat_code_id` → product default →
  supplier default. An explicit or product-default code that is missing,
  inactive or wrong-side (not PURCHASE/BOTH) rejects the line with 422 — no
  fall-through. No code anywhere is 422, as is a missing rate on the order
  date. The rate is snapshotted on the line.
- **Status.** `10 Planned → 20 Entered → 30 Confirmed → 40 Partially Received
  → 50 Received → 90 Closed`; `99 Cancelled` from 10/20/30. Transitions by
  receipt (40/50) belong to feature 10 — deferred. Invoice matching and
  payment are not PO statuses.
- **Confirmation.** `POST /{id}/confirm` moves 20 → 30 only. It re-validates
  strictly (against the stored snapshots), requires a `product_warehouse`
  link row to already exist for every stock line (422 naming product and
  warehouse otherwise — never auto-created), then adds the ordered quantities
  to `on_order_qty` under sorted row locks, records `confirmed_by/at` (login
  plus the user FK) and writes audit + the `PurchaseOrderConfirmed` outbox
  event in the same transaction. There is **no approval check and no email
  sending**; the supplier needs no email address. Real email is feature 25.
- **On-order projection.** `product_warehouse.on_order_qty` (NUMERIC(18,4),
  default 0, >= 0) is maintained transactionally by this service only and is
  never writable through the warehouse API. Confirm adds, cancel-from-30 and
  close-short subtract the open remainder (ordered − received − closed),
  editing a confirmed order applies deltas, and service/charge-type lines
  never touch it. Manual correction belongs to feature 18.
- **Cancel.** `POST /{id}/cancel {reason}` (reason required, trimmed) is
  allowed from 10/20/30 and only while total received is zero (422
  otherwise). From 30 it subtracts open on-order remainders. Sets 99 with
  `cancelled_by/at` + reason; audit + `PurchaseOrderCancelled` outbox.
- **Close short.** `POST /{id}/lines/{line_id}/close-short {reason}` and
  `POST /{id}/close-short {reason}` are allowed from 30/40. The line command
  closes the whole open remainder of one line (no partial), stores
  `quantity_closed` plus `closed_by/at`/`close_reason` on the line, reduces
  on-order, and moves the PO to 90 when every line is fully received or
  closed. The order command closes every open line and sets 90. Both audit
  and emit `PurchaseOrderLineClosedShort` /
  `PurchaseOrderClosedShort` outbox events.
- **Charges.** Any PURCHASE-side definition (`ORDER` or `RECEIPT`
  applies-per) may be attached; at most one row per definition per PO.
  Charges snapshot at ordered quantity over stock lines only (flat = 1;
  weight/volume bases use the line's snapshotted product weight/volume) and
  roll into the totals with their own VAT. The client sends
  `{charge_definition_id, override_amount?, override_reason?, is_overridden?}`;
  an override needs a reason and the `charges:override` permission and locks
  recalculation. On PATCH, non-overridden charges recalculate in the same
  transaction. An unresolved charge account snapshots null and does not
  block confirm (it blocks only at invoice posting, feature 11).
- **Snapshots.** Lines freeze product SKU/description, UoM, product type,
  gross weight / unit volume, VAT code/rate and rounded net/VAT/gross at
  entry; they refresh only when the line itself is (re)submitted. The header
  freezes supplier code/name/address columns and warehouse code/name,
  refreshed when the supplier or warehouse changes. `payment_term_id`
  defaults from the supplier at entry, stays editable and may be blank.
- **Totals.** `line_net_total = Σ rounded discounted line nets`, VAT is the
  sum of rounded line and charge VAT, and `grand_total` adds charge nets.
  Discount is a per-line percent (0–100, default 0) applied before rounding.
- **List & summary.** `GET /api/v1/purchase-orders` filters by status,
  supplier, warehouse, search (number/reference/supplier snapshot name) and
  order-date range, sorted through the shared listing helpers. The response
  keeps the `{data, pagination}` envelope and adds a `summary` object
  computed over **all** purchase orders (not just the filtered page):
  open count (30/40/50), distinct open warehouses, value on order
  (Σ grand total of open orders), late count (open orders whose earliest
  expected date is past), and this-month received figures — both zero in
  this slice (receipt dates arrive with feature 10). List and detail carry
  `received_pct` (Σ received line net / Σ ordered line net × 100).
- **Export.** `POST /api/v1/purchase-orders/export`
  (permission: view) returns CSV (`purchase-orders.csv`): PO number,
  supplier code/name, warehouse, order date, earliest expected date, status,
  payment term, the four total components, grand total and received %. With
  `ids` it exports those orders (unknown ids are ignored); without, the
  current filtered set honours the filter fields in the body.
- **Permissions.** `purchasing:order:view` (list/detail/export),
  `:create`, `:edit` (PATCH, enter and plan), `:confirm`, `:cancel`, `:close`.
  The OPERATIONS bundle gains view/edit/cancel/close plus
  `accounting:dimension:override` and `charges:override`. Every write needs
  an Idempotency-Key; replaying confirm never doubles on-order or the outbox
  event. Detail GET returns an ETag; PATCH requires If-Match.
- **UI:** full prototype purchase-order list (server KPI summary,
  received % and CSV export) and one PO form used for new, Planned,
  Entered and Confirmed orders (confirmed stays editable), with a
  read-only view from part-received onward. Close-short has backend
  endpoints only in this slice; its screen controls arrive with
  receiving (feature 10). Implemented in the same slice
  (`frontend/src/features/purchasing/`, routes under
  `routes/_app/purchasing/`).

## Deferred (explicitly not in 09)

- Receipts and the 40/50 transitions → feature 10.
- Normal 50 → 90 close and the real invoice-before-receipt test (P2P-05) →
  feature 11. No fake interface test is shipped.
- Planned-PO release and material requirements → feature 19 (release creates
  a PO at 20; `on_order` changes at confirm per P2I-14, not at release).
- Real confirmation email → feature 25.
- Manual on-order correction → feature 18.
- Approval gating at confirm → only if an approval matrix is introduced
  later (X-26 note); the approval-threshold tests from the earlier draft of
  this spec are dropped.

## Technical Implementation Steps

1. Create `backend/app/domains/purchasing/orders/` with models, schemas,
   services and routes; register the `PURCHASE_ORDER`/`PO` number prefix.
2. Add models `PurchaseOrder` (DocumentMixin), `PurchaseOrderLine`
   (DimensionedLineMixin) and `PurchaseOrderCharge` (DocumentChargeMixin);
   add `product_warehouse.on_order_qty`.
3. One reversible Alembic revision (`20261209_0027_purchase_orders`).
4. Implement `PurchaseOrderService` as the only write path: create, update
   (10/20/30), enter, plan, confirm, cancel, close-short (line and order),
   list with summary, export. Row-lock the header on every command; lock
   `product_warehouse` rows in product-id order.
5. Add endpoints under `/api/v1/purchase-orders`: `GET`, `GET /{id}`,
   `POST`, `PATCH /{id}`, `POST /{id}/enter`, `POST /{id}/plan`,
   `POST /{id}/confirm`, `POST /{id}/cancel`, `POST /{id}/close-short`,
   `POST /{id}/lines/{line_id}/close-short`, `POST /export` (declared before
   `/{id}`). No DELETE.
6. Add `purchasing:order:cancel` and `purchasing:order:close` to the identity
   catalogue (seed-synced; no data migration) and extend the OPERATIONS
   bundle.
7. Wire the attachments existence checker for `purchase_order`.
8. Add tests named for every rule (P2P-02/03/04/06/07/08, R2R-85/87, X-28,
   P2I-14, close-short, cancel guards, dimensions, ETag/idempotency,
   permissions, list/summary/export, attachments).
9. Add the frontend routes and screens; wire the generated client and the
   record picker.

## Acceptance Criteria

- [x] A PO at 20 cannot be saved without an active supplier, an active
      warehouse, at least one line, positive quantity, a unit cost and a
      valid UoM/VAT code with an expected date; a PO at 10 may be incomplete.
- [x] The PO number is generated once (`PO-YYYYMMDD-NNN`) and never reused.
- [x] 10 (incomplete OK), 20 and 30 are editable; 30 keeps its status; from
      40 onward PATCH returns 409; there is no 25 status and no DELETE.
- [x] An Entered order can be demoted to Planned (`POST /{id}/plan`, 20 → 10
      only) so incomplete work saves via PATCH at 10; re-entering
      re-validates strictly.
- [x] Confirm is 20 → 30 only, needs no approval and no supplier email,
      records the actor and adds on-order quantities exactly once.
- [x] Cancel needs a reason and zero received; close-short closes whole
      remainders with a reason and lands the PO at 90.
- [x] Line and header snapshots survive master-data edits.
- [x] Charges calculate from stock lines at ordered quantity, carry VAT and
      roll into the total; overrides need a reason and lock recalculation.
- [x] Totals are recomputed from lines (with discount); client totals are
      rejected with 422.
- [x] The list summary, received % and CSV export behave as specified.
- [x] Every endpoint declares a permission scope; writes are idempotent,
      PATCH is ETagged, and every change is audited.
- [x] Quality gates pass for backend and frontend, including the migration
      round trip.
