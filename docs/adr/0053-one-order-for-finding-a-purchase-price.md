# ADR 0053: One Order for Finding a Purchase Price

- **Status:** Proposed
- **Date:** 2026-12-28
- **Deciders:** Product owner
- **Related:** features 41 and 42, rules SIT-03, SIT-04, O2C-07 and P2P-07,
  issue 18

## Context

The browser filled in a purchase order line's cost from the supplier item. The
server had no price lookup, so any other caller had to send a cost, and releasing
a planned purchase order with no estimate made a line at £0.00. Nothing recorded
where a price came from.

## Decision

**One service, `PurchasePricingService`, finds every purchase price.** The
purchase order screen, the API and planned purchase orders all use it. The first
step with a price wins:

| Step | Source | Applies when |
|---|---|---|
| 1 | Typed | The buyer entered a price |
| 2 | Agreement | Reserved for feature 42 |
| 3 | Supplier item | An active supplier item has an agreed price |
| 4 | Supplier price list | Reserved |
| 5 | Last purchase | A confirmed order with this supplier has the product at more than £0.00, and is not cancelled |

- **Prices are never compared.** A lower price at a later step does not win.
- **Zero is a price when it is agreed or typed.** A blank is not.
- **Only prices in the order's own currency count.** Nothing is converted.
- **An order is never its own last purchase.**
- **Each line stores its source.** NULL means it was saved before sources were
  recorded.
- **A line keeps its price until its supplier, product or currency changes.** Then
  it is found again, unless it was typed or has no recorded source.
- **No price is an error.** The order or release is refused with the line number.
- **Release uses the approved price.** A planned line's price is looked up at
  release only if it has none.

## Consequences

- Callers can leave `unit_cost` out. One who sends it has typed it, even when it
  matches the agreed price.
- A change to an agreed price does not reach saved orders. Sending
  `unit_cost: null` finds the price again.
- Planned lines saved before this change have estimates with no source. They
  become Typed on release.
- Features 42 and the supplier price list each add a step and a source value,
  which needs a migration to widen the check.

## Alternatives considered

- **Use the lowest price found.** It would ignore what was agreed with the
  supplier, and the price would change with unrelated orders.
- **Keep the lookup in the browser.** Imports, integrations and planned orders
  would still need their own.
- **Fall back to average cost.** It mixes suppliers and receipts, so it is not
  what this supplier charges.
