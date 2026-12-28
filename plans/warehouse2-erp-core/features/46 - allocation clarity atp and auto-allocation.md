# Feature 46 — Allocation Clarity, ATP and Auto-Allocation

**Status:** PROPOSAL 2026-12-28. Research and specification only; no code, and
no build decision taken yet. Feature number 46 is the next free number
(42 agreements and 43 rebates are reserved, 44 is MTD VAT submission, 45 is
the customisable dashboard). Raised from issue #67, logged 2026-12-28 from
Matt's sandbox testing.

**Maintainer requirement (2026-12-28):** sales order allocation "looks
clunky, lots of information, no clear indication of what's allocated, short",
with an option to look at incoming purchase orders and reschedule the
delivery date to coincide with an incoming PO — "sort of like an ATP check".
Matt then added allocation rules and a scheduled job to auto-allocate, and
asked what happens when there is not enough stock in one warehouse: whether a
transfer from another warehouse is suggested, or the warehouse on the sales
order line changed.

**Depends on:** 15 (sales orders), 16 (allocation, picking, packing and
shipping), 09 (purchase orders), 07 (stock engine), 38 (modern interface,
for the screen work). Production orders join the ATP timeline when feature
33 lands; they are not a dependency.

**Goal:** a user opening a sales order can see at a glance what is allocated
and what is short, can see when incoming supply will cover a shortfall and
act on that date, can re-source a short line from another warehouse, and can
rely on allocation running to explicit rules on a schedule instead of only
when someone remembers to press the button.

## What is there today (main a3052bf, checked 2026-12-28)

The per-order allocation screen already shows, per line: line, SKU, ordered,
allocated, fulfilled, outstanding, allocation state and shortfall, with
on-hand / allocated / available stock figures in the SKU cell as sub-text.
Below sit the allocation reservation rows and shipments. The data is present;
the reading of it is the problem:

1. "Allocated" means two different things on the same row. The Allocated
   column is this line's reservation; the "Allocated" in the SKU sub-text is
   total allocated stock for the product and warehouse across all orders.
   Same word, different numbers, side by side.
2. There is no order-level verdict. Nothing at the top says "2 of 5 lines
   fully allocated, 1 short by 40"; the user must scan every row.
3. Allocation state is plain sub-text, not a pill, and shortfall has no
   colour emphasis, so short lines do not stand out.
4. No product name (SKU only) and no required date on the screen at all,
   even though required date drives backorder priority.
5. A derived-state bug: a fully fulfilled line reads as "unallocated" when
   outstanding reaches zero.
6. Three stacked tables of similar density; the reservation-row detail
   competes with the line summary the user actually came for.

Backend facts that make ATP feasible without new schema:

- Purchase order lines already carry expected date, quantity, quantity
  received and closed, so open incoming per product and warehouse with dates
  is a query, not a migration. `on_order_qty` exists on the stock position.
- Backorders already auto-allocate on receipt by required date, then order
  date (O2C-32), so there is an existing, defensible queue order for who
  gets incoming stock first.
- Required date is header-only on the sales order; there are no line-level
  promised dates and no handling or transit lead-time fields.
- Feature 16 already asks for an "allocation worklist with shortfall
  reasons"; the reasons were never built.

## Peer patterns

- **SAP Business One:** automatic availability check on the sales order
  (available = in stock − committed + ordered); a pop-up offers switch
  warehouse, alternative item, reduce quantity, or open the
  Available-to-Promise report — a chronological inflow/outflow list per item
  and warehouse with a running available column. The ATP report is the
  pattern worth copying: dated supply and demand rows, running balance.
- **Business Central:** Order Promising from the sales order. ATP is
  unreserved stock plus planned purchases, production and transfers; it
  calculates the earliest shipment or delivery date and writes it to the
  line when accepted. Dates are layered: requested, promised, planned.
- **Odoo:** Forecasted report per product — dated table of incoming
  (confirmed purchase and manufacturing orders) and outgoing, running
  forecasted quantity, negative in red; demand can be assigned to a specific
  incoming receipt from that screen.
- **Access Dimensions:** auto-allocate methods — order date oldest,
  required-by date, customer priority (1–99 on the customer), urgent orders,
  back-to-back — run over a selected batch, highest priority first.
- **NetSuite:** order priority per line, commit on entry or via a scheduled
  Commit Orders run; reallocation can take stock from non-firm
  lower-priority lines; firm allocations are protected.

Common thread: nobody shows a raw purchase order list and leaves the
arithmetic to the user. They simulate the queue — other demand ahead of you
consumes incoming supply first — and present a date you can accept.

## Slice 1 — allocation clarity (frontend, no backend)

- Order verdict strip at the top: "Fully allocated 3 · Partly 1 · Short 1
  (short 40 units)", plus the order's required date.
- Stock sub-text renamed to "On hand n · Reserved (all orders) n ·
  Available n", or moved behind a stock popover; product name shown beside
  the SKU.
- Allocation state as a coloured pill; shortfall in red; a thin
  allocated/outstanding progress bar per line.
- The fulfilled-line state bug fixed: a fully fulfilled line reads as
  fulfilled, never unallocated.
- Reservation rows and shipments collapsed into sections below the line
  table, or tabs, so the line summary leads.
- The allocation worklist gains a shortfall indicator per order, so short
  orders are visible without opening each one. This also delivers the
  shortfall-reason visibility feature 16 asked for, at indicator level.

## Slice 2 — ATP panel, read-only (backend query and panel)

For each short line, an "Incoming supply" expansion showing the
chronological queue for that product and warehouse: available now, open
purchase order lines (expected date, outstanding quantity, supplier,
purchase order number), demand ahead of this order by required date, a
running balance, and the **cover date** — the date cumulative supply first
covers this line's shortfall, or "no incoming supply covers this shortfall".

- Undated purchase order lines are shown separately as undated and never
  silently counted towards the cover date.
- This is a simulation, not a reservation. It is labelled "expected, based
  on current queue" so it cannot be mistaken for a promise already made.
  Allocation stays against on-hand stock only, as today.
- The queue order is the existing backorder order: required date, then
  order date (O2C-32), shared with slice 5 so the simulation and the real
  allocation can never disagree about who is ahead.

## Slice 3 — reschedule to the cover date (action)

- A "Move required date to <cover date + buffer>" button on the order, with
  a confirm dialog showing old → new date and which lines drive it.
- The buffer is a company setting in days (goods-in to pickable); no transit
  calculation in v1. Default is decision 2 below.
- Changing the date writes an audit event and prompts to re-send the
  acknowledgement. It never changes silently or automatically.
- "Ship allocated lines now" is offered alongside, since split delivery is
  the usual alternative to moving the whole order.

## Slice 4 — short in one warehouse, stock in another

Today, lines carry a warehouse in the data model and shipments already split
one per warehouse (O2C-25), so multi-warehouse fulfilment is structurally
supported. But the sales order form only exposes the header warehouse; every
line silently follows it. Changing the header warehouse on an acknowledged
or allocated order does not release existing allocations or re-run
allocation unless lines are also replaced, so allocations can be left
pointing at the old warehouse while lines claim the new one. Inter-warehouse
moves exist in the stock engine but are instant, manual and unlinked to the
order; there is no transfer order, no in-transit tracking and no lead time
per warehouse pair. Nothing on the allocation screen shows other
warehouses' stock.

**Guard first, regardless of the rest of this feature:** changing the header
warehouse on an order with active allocations must release and re-allocate,
or be refused. Allocations must never be left pointing at a warehouse the
lines no longer claim.

Then, on a short line, the ATP panel gains an "Elsewhere" section listing
other warehouses with available stock (and their incoming purchase orders),
with two actions per warehouse. The system suggests; it never moves stock
or re-sources a line silently.

1. **Ship this line from <warehouse>** — sets the line warehouse (exposing
   the existing field), releases any partial allocation in the old
   warehouse, re-runs allocation for the line, and writes an audit event.
   Cheapest: no stock movement, and the shipment splits by warehouse as it
   already does. Right when the other warehouse can dispatch direct.
2. **Transfer to <order warehouse>** — creates a draft inter-warehouse move
   for the short quantity from a chosen source location, linked to the
   sales order line (source type and id already exist on stock documents);
   on posting, receipt-side auto-allocation picks it up. Right when the
   order must ship complete from one place. V1 is instant-move only; a
   proper transfer order with in-transit tracking and lead times is a
   separate feature if multi-site customers need it.

Default suggestion order: ship-from if that warehouse covers the full
shortfall, else transfer, else the incoming purchase order cover date.

## Slice 5 — allocation rules made explicit

Rules in force today are hard-coded in feature 16: allocation fires at
acknowledgement (after credit and hold gates), on manual re-run per order,
in bulk actions, on order edit increases, and automatically on goods receipt
for backorders. Queue order on receipt is required date (nulls last), then
order date, then created, then line number. First acknowledgement wins
on-hand stock regardless of required date, so an order required in three
months acknowledged today hoards stock that an order required tomorrow then
finds short; there is no time fence. Partial allocation always; no
ship-complete, no minimum fill, no customer or order priority. Available is
sellable on-hand minus allocated; safety stock is stored (feature 18) but
allocation does not protect it. Allocations never expire, and a credit hold
placed after acknowledgement does not stop further allocation on receipt.

- **One shared queue-priority function** used by receipt auto-allocation,
  the ATP simulation (slice 2) and any batch run (slice 6): required date,
  then order date, as today. An optional customer priority number slots
  ahead of order date only if Matt wants it (decision 5). No fair-share and
  no margin ranking: wrong complexity for small distributors.
- **Time fence option:** a company setting, "allocate no earlier than N
  days before required date", default off (0) to preserve current
  behaviour. This is what makes a scheduled run meaningful: orders enter
  the allocation window as their date approaches instead of hoarding at
  acknowledgement.
- **Never steal:** no run, scheduled or manual, reallocates stock away from
  another order. NetSuite-style reallocation is a later, explicit, audited
  action if ever wanted. Manual release remains the override.

## Slice 6 — scheduled auto-allocation

There is no scheduler in the product today. A background worker polls a job
queue (imports, email, exports, recurring journals tick, exchange rates),
but nothing enqueues timed ticks on a schedule, so recurring journals and
the rate feed have tick handlers with no cron driving them yet. This slice
settles the general scheduled-jobs question once.

- Scheduled auto-allocation is a **worker tick, not external cron**: an
  `allocation.tick` job type following the recurring-journals pattern,
  enqueued by an in-worker scheduler check (last-run timestamp in settings,
  interval configurable), so a self-hosted install needs no host cron and
  the sandbox works.
- The tick finds acknowledged orders with short lines inside the time
  fence, allocates in queue order, and records a run summary (orders
  touched, units allocated, still short) visible in the worklist.
- Idempotent and safe to run at any time. A manual "Run allocation now"
  button reuses the same path.
- The same tick mechanism then drives recurring journals and the
  exchange-rate feed, closing that gap once.

## Rules (proposed, for rule-ID tests at build)

- **ATP-01** The order verdict counts fully allocated, partly allocated and
  short lines, and the total short units, from the same figures the line
  table shows.
- **ATP-02** A fully fulfilled line's allocation state is fulfilled, never
  unallocated.
- **ATP-03** The cover date is the first date on which cumulative dated
  incoming supply, less demand ahead in queue order, covers the line's
  shortfall; if no such date exists the panel says so.
- **ATP-04** Undated purchase order lines never count towards the cover
  date and are shown separately as undated.
- **ATP-05** The ATP simulation reserves nothing; allocation remains
  against on-hand stock only.
- **ATP-06** Moving the required date to the cover date plus buffer
  requires explicit confirmation, writes an audit event, and prompts to
  re-send the acknowledgement; it never happens automatically.
- **ATP-07** Changing the header warehouse on an order with active
  allocations releases and re-allocates, or is refused; allocations never
  point at a warehouse the lines no longer claim.
- **ATP-08** Ship-from-elsewhere sets the line warehouse, releases any
  partial allocation in the old warehouse, re-runs allocation for the line
  and writes an audit event; no stock moves.
- **ATP-09** Transfer-in creates a draft move for the short quantity linked
  to the sales order line; posting it makes the stock available to
  receipt-side auto-allocation. Nothing moves without a user posting it.
- **ATP-10** Receipt auto-allocation, the ATP simulation and the scheduled
  tick all use the one shared queue-priority function.
- **ATP-11** With the time fence set to N days, no allocation is made for
  an order whose required date is more than N days away; with the fence off
  (0), behaviour is as today.
- **ATP-12** The scheduled tick only takes available stock; it never
  reallocates from another order, and running it twice in a row allocates
  nothing the second time.
- **ATP-13** Every tick run records a summary — orders touched, units
  allocated, still short — visible in the allocation worklist.

## Sequencing

Small slices, one concern at a time, in this order: 1 clarity (frontend
only, immediate value, no decisions needed), 4's header-warehouse guard
(small, and a correctness fix in its own right), 2 ATP panel read-only,
3 reschedule action, 4's elsewhere actions, 5 explicit rules and time
fence, 6 scheduled tick. Slices 5 and 6 are worth doing together if the
time fence is wanted, since the fence is what makes the tick meaningful;
the tick alone still helps by catching stock freed by releases and
cancellations.

## Explicitly not building (v1)

Capable-to-promise / what-if purchasing, alternative item suggestions,
reserving incoming stock, line-level promised dates (unless decision 1 says
otherwise), transfer orders with in-transit tracking and warehouse-pair
lead times, fair-share or margin-ranked allocation, and reallocation that
takes stock from other orders.

## Open decisions for Matt

1. Header required date only (v1, no schema), or line-level promised dates
   now? Recommendation: header first; line dates only if split promises
   prove necessary.
2. Buffer days between purchase order expected date and promised date: 0,
   1, or configurable per warehouse? Recommendation: one company setting,
   default 1.
3. Which purchase order statuses count as incoming — confirmed only, or
   also sent/approved? Recommendation: confirmed and above; planned
   purchase orders shown greyed and excluded from the cover date.
4. Queue fairness: the ATP simulation follows the existing backorder order
   (required date, then order date). Any customer-priority override?
   Recommendation: none in v1.
5. Customer priority number in the shared queue rule (slice 5), yes or no?
   Recommendation: no in v1; the field can be added later without changing
   the function shape.
6. Time fence default: off, preserving today's allocate-at-acknowledgement
   behaviour, or a default window (for example 14 days)?
   Recommendation: off by default, company setting to turn on.
7. Tick interval default: hourly, or something else? Recommendation:
   hourly, configurable.
8. Does the tick skip customers on credit hold, as acknowledgement does?
   Recommendation: yes, consistent with the existing gates.
