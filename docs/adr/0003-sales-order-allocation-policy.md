# ADR 0003: Sales Order Allocation Policy

- **Status:** Accepted
- **Date:** 2026-09-07
- **Deciders:** Warehouse allocation design session (architecture review follow-up)
- **Related:** ADR-0001 (Transaction Engine), `app/sales_ordering.py`, `app/routes/sales_routes.py`, `app/routes/approvals_routes.py`, spec `docs/specs/0001-warehouse-rpa-assistant.md`

## Context

Sales Order allocation (reserving on-hand stock for order lines) was implemented three times: the UI confirm endpoint, the manual allocate endpoint, and a shadow copy in the approvals path. The copies had drifted — confirm committed with warnings on shortfall while approvals rolled the whole order back. Separately, the header total ignored line discounts, and each construction site (create, update, copy, approvals) re-typed its own line-building loop.

## Decision

1. **One module.** `app/sales_ordering.py` owns constructing Sales Orders (line totals, header totals, default due date) and one allocation routine. Routes and the approvals path are thin callers. Allocation is reservation, not a Stock Log move, so it sits outside the Transaction Engine (ADR-0001) but is the single path for it.

2. **Confirm says the order is OK — and kicks off allocation.** Confirm requires a due date; an order without one cannot leave DRAFT. Confirmation runs the allocation routine; allocation results never block confirmation.

3. **Allocation is lenient.** It takes what stock exists and leaves the rest. A line is unallocated, partially allocated, or fully allocated, and `quantity_ordered` vs `quantity_allocated` is the only statement of that state. Shortfall is a report returned to the caller, never an error and never a rollback.

4. **Allocation triggers.** Confirm, the manual allocate endpoint, and Sales Order line edits (which top allocation back up after a change). A receipt-time trigger (new stock serves confirmed-but-underallocated orders, earliest due date first) is planned as a follow-up step using the same routine.

5. **One line-total rule.** `line_total = qty × unit_price × (1 − discount_pct/100)`, stored on the line at save time; the header total is the sum of stored line totals. The rule has one implementation (module `_line_total`, exposed through `SalesOrderLine.calc_line_total`), fixing the `recalc_totals` discount bug.

6. **Default due date.** Creating an order without an explicit due date defaults it to today plus `sales.internal_leadtime_days` (SystemConfig, default 2) — the selling-side twin of the product-level `lead_time_days` used by Planned Purchase Orders.

## Consequences

- Approval cards for ingested customer POs no longer fail on stock shortfall; the Sales Order is real and lines may be partially allocated.
- Existing UI behaviour (confirm with warnings) is preserved; the approvals rollback behaviour is gone deliberately.
- The re-allocate endpoint's missing `sales_order_line_id` on split allocations is fixed by the collapse.
- Copy, create, update and approval construction share one implementation; future pricing levels land in one place.

## Alternatives considered

- Strict allocation everywhere (refuse to confirm without full coverage) — rejected: partial fulfilment and short-picking are normal in this domain; stock may arrive after confirmation.
- Allocation as a model method on `SalesOrder` — rejected: engine logic does not belong in the persistence model; the repo's convention is top-level deep modules (`app/stock_processor.py`).
