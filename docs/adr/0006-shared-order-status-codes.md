# ADR 0006: Shared Order Status Codes and Confirmation Semantics

- **Status:** Accepted
- **Date:** 2026-12-05
- **Deciders:** Product owner
- **Related:** `CONTEXT.md`, `docs/00-domain/ERP_DOMAIN_MODEL.md` §§2.2, 4.10, 5.7, `docs/01-requirements/README.md`

## Context

Purchase orders and sales orders used different state names, both started with `DRAFT`, and approval was being mixed into the status sequence. The model also had a separate `25 Released` step between entry and confirmation. This made the same operational milestone look different in each direction and left no clear place for approval or for the supplier's optional acknowledgment.

## Decision

Purchase orders and sales orders share stable numeric status codes with gaps:

| Code | Purchase order | Sales order / delivery |
|---|---|---|
| 10 | Planned | Planned |
| 20 | Entered | Entered |
| 30 | Confirmed | Acknowledged |
| 40 | Partially Received | Allocated |
| 50 | Received | Reserved for packing |
| 60 | — | Shipped |
| 70 | — | Invoiced |
| 90 | Closed | Closed |
| 99 | Cancelled | Cancelled |

- `30` means **our confirmation has been sent to the counterparty**: the PO confirmation to the supplier, and the order acknowledgment to the customer. It is not the counterparty's reply.
- Supplier acknowledgment and the agreed date are a separate optional flag/date on the PO. Customer commitment is inherent in the order at entry.
- There is no `25 Released`. Printing or emailing is part of the `20 → 30` confirmation command.
- Approval is a separate record — pending, approved or rejected, with actor, timestamp, threshold and reason — not a status and not a boolean. Where policy requires it, approval gates `20 Entered → 30 Confirmed/Acknowledged` (X-26).
- Invoice matching and payment are not PO statuses. They remain states of the purchase invoice and are shown on the PO as calculated progress.
- `90 Closed` is operational close. It does not mean paid. Payment remains a financial state on the invoice.
- `50` on the sales side is reserved for a future packing step. Until then, the sales flow moves from `40 Allocated` to `60 Shipped`.
- Codes are stable identifiers and are never renumbered; labels and allowed transitions are defined per document type. The UI shows the label, not the number.

## Consequences

- The PO and sales-order state tables in the canonical model replace the previous `DRAFT`/`CONFIRMED`/`PARTIALLY_FULFILLED`/`SHIPPED` sequences.
- Approval needs its own storage, permissions and threshold policy; it is auditable independently of status.
- Receipts are allowed from `30 Confirmed` or `40 Partially Received`. Invoices are recorded only from `40 Partially Received` or `50 Received`.
- Sales invoices are issued only from `60 Shipped`; the sales order can be `70 Invoiced` before payment, and `90 Closed` before payment.
- The field can be stored as a small integer with a per-document CHECK constraint. The API exposes both the code and a stable label.
- The record boundary between a P2I planned PO and a purchase order in `10 Planned` remains open (model §11 item 17) and blocks the planning-to-purchasing conversion. **Superseded by ADR-0008.**
- Existing prototypes and design docs must use `Entered`, `Confirmed`, `Partially Received`, `Received`, `Acknowledged`, `Allocated`, `Shipped`, `Invoiced`, `Closed` and `Cancelled`; `DRAFT` remains only for receipts, invoices, journals and planning proposals. **Superseded by ADR-0007.**

## Alternatives considered

- **Keep `DRAFT` on every document** — rejected: it conflates editability with approval and gives every document the same start, even when planning or confirmation is the real first step.
- **Keep `25 Released` before `30 Confirmed`** — rejected: release and confirmation are the same outbound event; a separate status adds a step without changing what can happen next.
- **Use confirmation as a status for the PO only** — rejected: the sales order has the same outbound milestone (sending the acknowledgment), so the shared code is more consistent.
- **One end-to-end PO status including invoice matched and paid** — rejected: one PO can have multiple invoices, partial matches and partial payments; those are invoice states, not order states.
- **Approval as a status or boolean** — rejected: a status cannot carry actor, threshold, reason or rejection; a boolean loses history and cannot support multiple approval levels.

## Amendments

- **2026-12-05 — planned-order boundary settled.** ADR-0008 keeps planned POs separate from purchase orders. The consequence above that leaves the boundary open is superseded.
- **2026-12-05 — event documents commit on entry.** ADR-0007 removes `DRAFT` from receipts, invoices, journals and payments. The consequence above is superseded: `DRAFT` remains only for planned POs and stock count sessions.
