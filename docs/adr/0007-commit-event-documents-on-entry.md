# ADR 0007: Commit Event Documents on Entry

- **Status:** Accepted
- **Date:** 2026-12-05
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §§2.2, 3.4–3.9, 5.5–5.7, 6.5, `docs/adr/0006-shared-order-status-codes.md`, `docs/adr/0008-keep-planned-pos-separate.md`

## Context

The canonical model gave receipts, stock documents and journals a `DRAFT → POSTED` lifecycle, and required approval for over-receipts and out-of-tolerance purchase invoices. That treated business facts like commitments. A GRN, a stock movement, a stock adjustment, a journal or an invoice records something that has already happened; holding it in a draft state delays the stock or ledger effect and adds a second workflow to maintain.

## Decision

Commit event documents on entry:

| Document | Entry command | Status after entry | Correction |
|---|---|---|---|
| Goods receipt / GRN | post | `POSTED` | return or reversal |
| Stock IN / OUT / MOVE / ADJUST | post | `POSTED` | reversal |
| Journal entry | post | `POSTED` | linked reversal |
| Sales invoice | issue | `ISSUED` | credit note or void |
| Purchase invoice | record | `RECORDED` | debit note or void |
| Payment / receipt | post | `POSTED` | reversal |

- There is no `DRAFT`, `PENDING_APPROVAL` or approval gate for these documents. Creation validates and commits in one command.
- Validation still applies: balanced journal, open period, non-header accounts, stock availability, valid location/lot, invoice quantity not above received, and the three-way match result.
- Corrections never edit the original. The original stays visible; reports exclude reversed source records and include the posted reversal.
- Approval remains only for commitments, planned POs and stock counts: purchase/sales order confirmation (`20 → 30`), planned PO release, and stock count approval. Credit-limit clearance still gates sales order acknowledgment.
- Closing an order short (`40 → 90`) cancels the remaining lines. It requires a reason, is audited and has no approval gate.
- Over-receipts and price variances are recorded and flagged, not blocked. AP may place a payment hold; that is a payment policy, not an invoice state.
- Stock count sessions keep their multi-step workflow (`DRAFT → COUNTING → SUBMITTED → APPROVED → POSTED`); a count is a process, not a single event.

## Consequences

- Event-document state machines collapse to `POSTED → REVERSED` or `ISSUED/RECORDED → PARTIALLY_PAID → PAID → VOID`.
- Approval thresholds in DEC-30 apply only to order confirmation, planned PO release and stock counts.
- Close-short is controlled by an audited reason, not an approval record.
- The audit trail is the control: post and reverse are separate permissions, and every reversal is linked.
- Accounts payable must use payment holds or credit notes to manage invoice variances; the invoice itself is recorded.
- Period close no longer checks for draft journals; journals cannot be unposted.
- Reports must treat a reversed source as excluded and its reversal as posted.
- The existing prototype has no event-document screens, so no UI change is required now.

## Alternatives considered

- **Keep `DRAFT` on event documents** — rejected: it delays stock and ledger effects and duplicates the order workflow.
- **Approve high-value event documents** — rejected: the product owner chose reversal as the correction and control path; approval remains only for commitments, planned POs and counts.
- **Save a `PENDING_APPROVAL` record for exceptions** — rejected: it reintroduces a second state, and reversing a posted document is the agreed correction path.
