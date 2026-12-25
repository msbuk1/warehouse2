# Feature 33 — Product Structure, Sales Kitting, Light Production

**Status:** PROPOSED. Drafted 2026-12-25; recommendations accepted by
product owner. See ADR-0049.

**Depends on:** 04 (product/UoM/warehouse), 07 (stock engine), 08
(lots/serials), 09/10 (PO/GRN), 14/31 (pricing), 15/16 (sales orders,
allocation/picking), 18/19 (reorder/planned orders). All built.

**Goal:** One versioned product-structure engine powering sales kitting
(explode at pick) and light production (build to stock at actual
rolled-up cost), with labour/overhead cost lines instead of routings.

**Candidate rules (provisional IDs — confirm against canonical model):**
- **BOM-01:** Structures are multi-level, versioned, effective-dated;
  orders snapshot the version they used. Cycle detection on save.
- **BOM-02:** Lines carry qty-per, UoM, scrap %, phantom flag,
  alternative group. Phantom lines explode through, never stock.
- **BOM-03:** Explosion service is the single consumer API: availability
  (max build), picking, production requirements, cost roll-up, ROP
  demand explosion.
- **KIT-01:** Kit lines on sales orders explode to components at
  allocation/picking; components decrement, kit itself does not stock
  unless pre-built. Pricing per kit: kit price or sum-of-components.
- **KIT-02:** Kit availability = min over components of
  available/qty-per; shortage flagged at order entry; alternatives
  substitutable at pick with audit.
- **PRD-01:** Production order snapshots structure version; component
  requirements reserved; backflush on completion default, manual issue
  optional; partial completion allowed.
- **PRD-02:** Parent received at actual cost: component WAC consumed +
  cost lines actual. Expected-vs-actual report on the order; scrap/
  yield variance to determination account.
- **PRD-03:** Cost lines on structure: hours × rate, flat per unit, or
  % of material. No routings, work centres, capacity or scheduling.
- **PRD-04:** Disassembly reverses a build into components at current
  WAC proportions; lot/serial traceability preserved both ways.

## Requirements

- **Structure maintenance:** header (parent, version, effective dates,
  status draft/active/obsolete), lines as BOM-02, copy structure,
  where-used enquiry, mass component replace with effective date,
  cost roll-up preview (component WAC + cost lines).
- **Kitting:** kit flag + pricing mode on product; order entry shows
  max-build availability; pick list explodes with component locations;
  kit returns receipt components (whole or broken); pre-built kits via
  production order stocked as normal product.
- **Production:** order lifecycle planned → released → in progress →
  completed/closed; reservation of components; issue (backflush/manual)
  with lot/serial capture; receipt of parent with lot/serial; rework
  via disassembly + rebuild; production order list with shortage flags.
- **Planning:** feature 18 explodes parent demand to components;
  planned production orders alongside planned POs (feature 19).
- **Reporting:** structure cost roll-up, kit margin, production
  expected-vs-actual, component consumption history, where-used.

## Out of scope

Routings/operations, work centres, capacity, scheduling, shop-floor
capture, standard costing/variance settlement, MRP (ROP engine instead),
subcontract operations (revisit if demand shows).

## Build order

1. Structure model + maintenance + explosion service + where-used.
2. Sales kitting (availability, explode at pick, returns).
3. Production orders (backflush, actual cost, disassembly).
4. Cost lines + expected-vs-actual reporting.
5. ROP demand explosion integration.
