# ADR 0008: Keep Planned POs Separate from Purchase Orders

- **Status:** Accepted
- **Date:** 2026-12-05
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §§5.4, 6.4, 11, `docs/adr/0006-shared-order-status-codes.md`

## Context

The model had two records that both looked like a “planned purchase order”: the P2I replenishment proposal (`DRAFT → APPROVED → ORDERED`) and a purchase order in `10 Planned`. The boundary was left open in model §11 item 17 and blocked the planning-to-purchasing conversion.

A P2I proposal carries planning inputs (on hand, allocated, on order, reorder point, safety stock, MOQ, order multiple, lead time) and is grouped by supplier and warehouse. A purchase order is a commitment with supplier terms, prices, delivery dates and a confirmation to send. Treating them as one record would either duplicate planning fields on the PO or force the planning workflow into purchasing.

## Decision

Keep the two records separate:

- A **planned PO** is a P2I replenishment proposal. Its status is `DRAFT → APPROVED → ORDERED`, plus `CANCELLED`; approval is a separate record. It has a header and lines only.
- Releasing an approved planned PO creates a **new purchase order at `20 Entered`** in the same transaction, snapshots the proposed lines, and records the link on both records. The planned PO moves to `ORDERED`.
- A purchase order in `10 Planned` is an order created before entry (manual, imported or ingested). It is not a planned PO, has no planning approval and cannot be released.
- Release is idempotent: retrying the command returns the existing purchase order and never creates a second one.
- There is no conversion from a purchase order to a planned PO, or from a released planned PO back to `DRAFT`. Cancelling a released planned PO means cancelling the purchase order.

The planned-order boundary is therefore settled; model §11 item 17 is removed.

## Consequences

- P2I and P2P each own one aggregate. The release use case is the only write path between them.
- Planning proposals and purchase commitments can be reported separately. A proposal is not a purchase commitment; `on_order` follows the PO rules (P2I-07, P2I-14).
- Planned POs keep `DRAFT`; purchase orders do not. `DRAFT` also remains for stock count sessions (ADR-0007).
- The release command requires the planned PO to be `APPROVED`, the supplier and warehouse to be active, and at least one valid line.
- Tests must cover: release creates exactly one PO at `20 Entered`; retry does not duplicate; an unapproved planned PO cannot be released; a PO in `10 Planned` cannot be released.

## Alternatives considered

- **One record: a planned PO is a purchase order in `10 Planned`** — rejected: planning inputs, grouping and approval belong to P2I, while PO terms and confirmation belong to P2P. One record would blur ownership and permissions.
- **Release into `10 Planned` instead of `20 Entered`** — rejected: release already validates the proposal and creates a usable order; stopping at `10 Planned` adds a second manual entry step with no new decision.
- **No planned PO record; generate POs directly from reorder suggestions** — rejected: planners need to review, combine, adjust and approve proposals before they become commitments.
