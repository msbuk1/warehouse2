# Feature 47 — Fulfilment Method

**Status:** PROPOSAL 2026-12-28. Research and specification only; no code,
and no build decision taken yet. Feature number 47 is the next free number
(42 agreements and 43 rebates are reserved, 44 is MTD VAT submission, 45 is
the customisable dashboard, 46 is allocation clarity, ATP and
auto-allocation). Raised from issue #70, logged 2026-12-28.

**Maintainer requirement (2026-12-28):** "some orders for non stock or
services would ideally go straight to invoice no pick pack despatch. Some,
manual in allocation some auto. How do we manage these order routes".
Setting those choices at order entry "might become bothersome", so they
should default from the customer, grouped as one named thing. Matt's
decision: **Fulfilment Method** — "needs to be it's own object in
settings" — assigned to the customer, inherited by the order, and holding
allocation mode, ship-complete, straight-to-invoice for non-stock lines,
invoice timing, despatch method and default warehouse. Matt's further
decision (2026-12-28): **"It becomes a required field on the order
header"** — every sales order carries a Fulfilment Method; there is no
blank or implicit route.

**Depends on:** 15 (sales orders), 16 (allocation, picking, packing and
shipping), 04 (product, UoM and warehouse master), 38 (modern interface,
for the settings and order screens). Composes with 46 (allocation rules,
time fence and scheduled auto-allocation) and 39 (customer delivery
addresses); neither is a hard dependency.

**Goal:** how an order flows — allocate automatically or by hand, part-ship
or ship complete, service lines straight to invoice or held, invoice on
despatch or on acknowledgement, by which despatch method and from which
warehouse — is decided once, in a named Fulfilment Method in settings,
assigned to customers who behave the same way, and inherited by each order
so order entry stays clean. The order shows which method it is on and can
override it when the exception arises; it never asks the user to re-make
six small decisions per order.

## What is there today (main a3052bf, checked 2026-12-28)

The backend route already exists but is invisible:

- Product type codes `SERVICE` and `CHARGE` are non-stock, held as a
  hard-coded set repeated in sales orders, purchasing orders, charges and
  the frontend constants. Any other type code is treated as stocked. There
  is no explicit stocked flag on the product or product type, so behaviour
  hangs off two magic codes.
- Non-stock sales lines are never allocated, picked, packed or shipped,
  post revenue with no COGS or inventory, and are invoiceable from
  Acknowledged with no shipment line (R2R-10 exception, ADR-0010). Mixed
  stock and non-stock orders share one invoice, and invoicing a non-stock
  line in full is its completion, so a pure service order can close once
  invoiced. There is no service-completion command in v1: acknowledgement
  is the trigger, so a service not yet performed is still invoiceable in
  full.
- Header status follows stock lines only; non-stock lines never drive it.
  A pure service order therefore sits at Acknowledged looking identical to
  a stock order waiting for allocation, and it appears in the allocation
  worklist even though there is nothing to allocate.
- Allocation for stock lines is always automatic at acknowledgement, plus
  manual re-run per order, bulk allocate, edit increases, and
  auto-allocation on goods receipt for backorders (O2C-32). There is no
  per-order, per-customer or company switch to hold an order for manual
  allocation; "manual" today only means re-running or releasing after the
  automatic pass has already taken stock.
- Invoice creation is manual, from order or shipment, and bulk invoice
  creation is shipment-based, so service-only orders are not in that flow
  and nothing auto-invoices them on acknowledgement.
- Despatch method and warehouse are set per order (warehouse at header
  level, with every line following it) with no customer-level grouping, so
  the same choices are re-made, or re-checked, on every order.

The gaps are: (1) no named, reusable grouping of these decisions, so order
entry carries them all; (2) no visible route concept — the user cannot see
how an order will flow; (3) no manual-allocation hold; (4) pure non-stock
orders pollute allocation queues and have no straight-to-invoice path or
ready-to-invoice queue; (5) no service-completion gate before invoicing;
(6) route behaviour keyed to magic type codes rather than an explicit
flag.

## Peer patterns

- **SAP Business One**: document type Item vs Service at header level, plus
  non-inventory items inside item documents; the A/R invoice can be created
  directly. Header-level service documents are simple but cannot mix;
  Warehouse² already mixes, which is better. B1 also groups customer
  defaults (payment terms, price list, shipping type) on the business
  partner, inherited by documents — the inheritance pattern, though not
  grouped into one named object.
- **Business Central**: item Type = Inventory / Non-Inventory / Service on
  the item card; non-inventory and service skip warehousing, planning and
  reservation. Shipment method and location default from the customer card
  to the order. Lesson: type on the item, defaults inherited from the
  customer, quantities on the line.
- **Odoo**: product type Goods/Service (services create no delivery) plus a
  per-product invoicing policy — invoice ordered quantities or delivered
  quantities; one order can mix both. Delivery methods are their own
  settings objects, assignable as defaults. Lesson: separate "does it move
  stock" from "when is it invoiceable", and named method objects in
  settings are a proven shape.
- **NetSuite**: fulfilment preferences (ship complete, allocation timing)
  sit on the customer record and default onto orders, overridable per
  order. Lesson: the customer carries the policy, the order carries the
  exception.

Common thread: the route is derived from line type, not chosen per order
from a list of workflows, and the timing choices default from the customer.
What none of them quite do is group the whole set into one named,
shareable object; that grouping is Matt's addition, and it is what keeps
order entry clean when many customers behave the same way.

## The Fulfilment Method object

A Fulfilment Method is a settings object, maintained like other master
data (code, name, active flag), holding:

| Setting | Values | Meaning |
|---|---|---|
| Allocation mode | Automatic / Manual | Automatic orders allocate at acknowledgement, on goods receipt and in the feature 46 scheduled tick. Manual orders are skipped by all three and wait in the allocation worklist until a user allocates them or flips the order to Automatic. |
| Ship complete | Yes / No | Yes: no shipment until every stock line can ship in full. No: part-shipments allowed as stock allows. |
| Non-stock invoicing | Straight to invoice / With goods | Straight to invoice: service and charge lines are invoiceable from acknowledgement, ahead of any despatch. With goods: they invoice with the first (or only) shipment invoice, as today. |
| Invoice timing | On despatch / On acknowledgement | When stock lines become invoiceable, and whether a draft invoice is auto-created for a pure non-stock order on acknowledgement (draft only, never posted automatically). |
| Despatch method | Reference to despatch/carrier method | Default carrier or collection method stamped on the order and shipment. |
| Default warehouse | Reference to warehouse, optional | Warehouse the order starts from; blank means the company default. Lines still follow the header warehouse, and feature 46's ship-from-elsewhere remains the per-line exception. |

Deliberately not in the object: payment terms, price list and credit
settings (already customer-level, different concern), delivery address
(feature 39 owns it), and anything per-line. A method describes how orders
flow, nothing else.

Seeded methods so a fresh install works without setup: **Standard**
(automatic allocation, part-ship, non-stock with goods, invoice on
despatch — today's behaviour exactly), **Service** (straight to invoice,
invoice on acknowledgement), and **Manual allocation** (as Standard but
allocation held for a person). Company setting picks the default method
for customers with none assigned; out of the box that is Standard, so
existing behaviour is unchanged until someone opts in.

## Inheritance and override

- A customer optionally carries a Fulfilment Method. Customers who behave
  the same share one method; editing the method changes future orders for
  all of them, which is the point.
- **Fulfilment Method is a required field on the sales order header.**
  A new sales order inherits the customer's method, or the company default
  when the customer has none, so the field arrives populated; it can be
  changed to another active method but never cleared. The order cannot be
  saved — through the screen, the API, an import or a converted quotation —
  without one, and validation says so plainly. The order stores the method
  reference **and a snapshot of its settings** at entry, so editing a
  method never silently re-routes orders already in flight. The snapshot
  is what allocation, despatch and invoicing read. Existing orders are
  backfilled with the company default (Standard out of the box) when the
  field lands, so no order is left without a route.
- Order entry shows the inherited method by name on the header, with its
  settings summarised in one line. Changing it is one required picker, not
  six fields; the
  individual settings are not editable on the order in v1 — to vary one,
  pick (or create) a method that says so. This is the discipline that
  keeps order entry clean.
- The method can be changed while the order is Entered or Acknowledged,
  with an audit event. Changing it after allocation has taken stock does
  not release allocations by itself; flipping Manual to Automatic triggers
  an allocation attempt, and flipping to Manual simply stops future
  automatic passes. Ship-complete and invoice-timing changes apply from
  the next shipment or invoice, never retrospectively.
- Quotations carry the method the same way, so a converted order keeps the
  route that was quoted. (Quotations are feature 35; if this lands first,
  the field joins when 35 builds.)

## Slice 1 — method object, customer default, order inheritance

Settings CRUD for Fulfilment Method (permission-gated, audited), seeded
Standard/Service/Manual methods, company default-method setting, method
picker on the customer form, required method field on the sales order
header with inheritance, snapshot and save validation on sales order
create, backfill of existing orders to the company default, method name
and one-line summary on the order screen, change with
audit while Entered/Acknowledged. Behaviour still reads the snapshot only
where slices below say so; this slice is the object and the plumbing, with
Standard reproducing today's behaviour so nothing changes for existing
users.

## Slice 2 — route visibility and worklist hygiene

Explicit stocked flag on product type replacing the magic `SERVICE` /
`CHARGE` set (snapshot on order lines as today), line route pills (Stock /
Service / Charge) and an order verdict in the feature 46 verdict-strip
pattern: "Service only — straight to invoice", "Mixed — 3 stock lines to
allocate, 2 service lines invoiceable now", "Manual allocation — awaiting
allocation". Pure non-stock orders leave the allocation worklist and join a
Ready-to-invoice view; mixed orders show service lines as invoiceable-now
rather than as unallocated rows. Mostly display; no behaviour change.

## Slice 3 — manual allocation hold

Allocation mode from the order snapshot honoured everywhere allocation
runs automatically: acknowledgement, goods-receipt auto-allocation
(O2C-32) and the feature 46 scheduled tick all skip Manual orders. Manual
orders appear in the allocation worklist flagged "Manual — awaiting
allocation" until allocated by hand (existing action) or flipped to
Automatic. Composes with feature 46's time fence: Automatic plus fence
allocates when due; Manual allocates when a person says so. No other modes.

## Slice 4 — straight to invoice and invoice timing

Create-invoice-from-order action covering invoiceable lines (non-stock
remainder under Straight to invoice, plus any dispatched stock), reusing
the existing remaining-quantity logic that already appends non-stock lines
to shipment invoices; bulk version over the Ready-to-invoice list. Where
the method says invoice on acknowledgement, a pure non-stock order gets a
draft invoice auto-created on acknowledgement — draft only, posting stays
a human decision, because VAT tax point and revenue recognition should not
happen by accident. Ship-complete from the snapshot gates shipment
creation: with Yes, a shipment cannot be created until every stock line
can ship in full, and the allocation screen says what it is waiting for.

## Slice 5 — despatch method and default warehouse wiring

Despatch method and default warehouse from the snapshot stamped on order
and shipment creation, shown on the order and printed documents where
despatch method already appears. If despatch method master data does not
yet exist as its own object, this slice creates the minimal version
(code, name, active) rather than a free-text field, so methods reference
something real. Default warehouse only seeds the header warehouse at
entry; feature 46's header-warehouse guard and ship-from-elsewhere rules
continue to govern changes after allocation.

## Slice 6 — service completion gate (only if wanted)

Per product type or per line: invoiceable on acknowledgement (today) vs
invoiceable when marked complete, with a simple mark-complete action
(quantity, date, who). This is the Odoo invoicing-policy split. Deferred
until a real service workflow needs it; the method's non-stock invoicing
setting is where it would surface, so nothing in slices 1–5 blocks it.

## Rules (proposed, for rule-ID tests at build)

- **FFM-01** A new order inherits the customer's Fulfilment Method, or the
  company default when the customer has none, and snapshots its settings;
  later edits to the method do not change orders already entered.
- **FFM-02** The seeded Standard method reproduces pre-feature behaviour
  exactly: automatic allocation, part-shipment, non-stock invoiced with
  goods, invoice on despatch.
- **FFM-03** A Manual-allocation order is skipped by acknowledgement
  allocation, goods-receipt auto-allocation and the scheduled tick, and
  remains visible in the allocation worklist flagged as manual.
- **FFM-04** Flipping an order from Manual to Automatic attempts allocation
  immediately; flipping to Manual releases nothing and stops future
  automatic passes.
- **FFM-05** A pure non-stock order never appears in the allocation
  worklist; it appears in Ready to invoice once acknowledged.
- **FFM-06** Under Straight to invoice, non-stock lines are invoiceable
  from acknowledgement with no shipment; under With goods they invoice
  only with a shipment invoice.
- **FFM-07** Auto-created invoices are always drafts; nothing in this
  feature posts an invoice automatically.
- **FFM-08** With ship complete, no shipment can be created until every
  stock line can ship in full; the refusal names the short lines.
- **FFM-09** Changing an order's method is allowed while Entered or
  Acknowledged, writes an audit event, and applies prospectively only —
  existing allocations, shipments and invoices are untouched.
- **FFM-10** A method in use by customers or orders cannot be deleted,
  only deactivated; deactivated methods cannot be newly assigned but
  existing snapshots keep working.
- **FFM-11** Despatch method and default warehouse from the snapshot seed
  the order at entry; changing the method afterwards does not move stock
  or re-source lines (feature 46 rules govern that).
- **FFM-12** Non-stock behaviour keys off the explicit stocked flag on
  product type, not the `SERVICE` / `CHARGE` codes; existing data
  migrates to the same behaviour.
- **FFM-13** Fulfilment Method is required on the sales order header: an
  order cannot be created or saved without one by any route (screen, API,
  import, quotation conversion), the field cannot be cleared once set, and
  existing orders are backfilled to the company default when the field
  lands.

## Sequencing

Small slices, one concern at a time: 1 object and inheritance (no
behaviour change, Standard equals today), 2 route visibility and worklist
hygiene (immediate clarity, joins feature 46 slice 1's verdict strip), 3
manual hold (small, and the feature 46 tick should honour it from the
start), 4 straight to invoice, invoice timing and ship-complete, 5
despatch method and warehouse wiring, 6 service completion only if wanted.
Slices 2 and 3 are the visible wins; slice 1 is the foundation Matt asked
for and should not be shortcut into per-order fields.

## Explicitly not building (v1)

Configurable workflow routes or a workflow designer; per-order editing of
individual method settings; per-line fulfilment methods; drop-ship /
back-to-back purchasing for non-stock physical goods (needs purchase order
linkage, a different route and a later feature); automatic invoice
posting; carrier integration or label printing behind despatch method;
customer-group methods (assign per customer; bulk-assign tooling only if
real data demands it).

## Open decisions for Matt

1. Allocation mode default: Automatic for everyone (today's behaviour),
   Manual as opt-in via method? Recommendation: yes.
2. Auto-create draft invoice for pure non-stock orders where the method
   says invoice on acknowledgement? Recommendation: yes, draft only.
3. Service completion gate now, or invoice-on-acknowledgement for all
   services in v1? Recommendation: v1 acknowledgement only; slice 6 when
   a real service workflow needs it.
4. Should CHARGE lines behave exactly as SERVICE for routing?
   Recommendation: yes, as today, both non-stock under the stocked flag.
5. Seeded methods: Standard, Service and Manual allocation as proposed,
   or fewer? Recommendation: the three; they cover the cases Matt raised
   and show the shape without setup.
6. Despatch method as its own master object now (slice 5), or free text
   until carrier work arrives? Recommendation: minimal object now, so
   methods reference something real and reporting can group by it.
7. Drop-ship / back-to-back in scope later, not here? Recommendation:
   later; it needs PO linkage, not just skipping steps.
