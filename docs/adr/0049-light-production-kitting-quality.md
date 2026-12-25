# ADR 0049: Light Production, Sales Kitting and Light Quality

- **Status:** Proposed (drafted 2026-12-25, recommendations accepted by
  product owner)
- **Date:** 2026-12-25
- **Deciders:** Product owner
- **Related:** ADR-0014 (no landed cost v1), ADR-0028 (global WAC),
  features 07 (stock engine), 08 (lots/serials), 16 (allocation/picking),
  18/19 (reorder/planned orders), 27 (attachments), 33 (product
  structure, kitting, light production), 34 (light quality)

## Context

Market research (2026-12-25) shows a consistent three-tier split.
Tier 1 assembly/kitting (BOM, assembly/disassembly, auto-assembly kits,
multi-level, actual rolled-up costing) is base functionality in Cin7
Core, Unleashed and Sage 50. Tier 2 production with operations, work
centres, capacity and scheduling is a paid add-on in every product
(Cin7 Advanced Manufacturing, BEAS for B1, Cim50/Sicon for Sage).
Tier 3 standard costing with variance settlement is full-ERP territory.
Warehouse² targets distributors who assemble, not manufacturers.

## Decision

- **One product structure engine** serves sales kitting and light
  production: multi-level, versioned with effective dates, phantom
  lines, scrap %, alternative groups, where-used, cycle detection,
  mass component replace.
- **Sales kitting:** explode at pick, components decrement (kit not
  stocked unless pre-built via production order), availability = max
  build over components, trial kitting, kit pricing as kit price or
  sum-of-components selectable per kit.
- **Light production:** production order with structure version
  snapshot, backflush issue default with manual issue option, parent
  received at actual rolled-up cost (component WAC consumed + cost
  lines). Disassembly is the reverse document.
- **Cost lines, not routings:** labour/overhead as simple cost elements
  on the structure (hours × rate, flat per unit, % of material),
  captured actual on the production order. No operations sequence,
  work centres, capacity, scheduling or shop-floor capture.
- **Actual costing only.** No standard cost or variance settlement;
  expected-vs-actual comparison on the production order instead. WAC
  (ADR-0028) absorbs cost movement.
- **Light quality** for purchase receipts, production receipts and
  customer returns: quarantine stock status, per-product inspection
  plans (checklist, pass/fail or measured with tolerance, 100% /
  first-off / fixed sample), disposition release / reject /
  release-with-concession, CoC/CoA attachment gate, supplier quality
  history and first-pass yield reporting. RMA receipts quarantine by
  default; new-supplier watch auto-inspects first N deliveries.
  No SPC, calibration, CAPA or audit management — not a QMS.

## Consequences

- Component demand explosion feeds reorder planning (feature 18) for
  free; lot/serial traceability (feature 08) extends through
  consumption into produced lots.
- Quarantine stock is valued normally but not allocatable; allocation
  and availability logic gains a status filter.
- Positioning boundary stated plainly: customers needing routings,
  capacity or standard costing are manufacturers; BEAS/Cim50-class
  tools serve them. Deliberate, like ROP-not-MRP.

## Alternatives considered

- **Single-level structures only** — rejected; sub-assemblies are
  routine in distribution kitting.
- **Full routing/work-centre model** — rejected; Tier-2 add-on
  territory, wrong segment.
- **Standard costing** — rejected; second valuation engine beside WAC.
- **Quality as notes only** — rejected; without quarantine status,
  inspection cannot stop bad stock being picked.
