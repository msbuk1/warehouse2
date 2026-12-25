# Feature 36 — Fixed Assets

**Status:** PROPOSED. Drafted 2026-12-25; recommendations accepted by
product owner.

**Depends on:** 06/06A (ledger, determination), 06D (dimensions),
11 (AP invoices), 13 (banking). All built.

**Goal:** Asset register with monthly depreciation, disposals and the
statutory additions/disposals schedule. Book depreciation only —
capital allowances stay in the tax computation.

**Candidate rules (provisional IDs — confirm against canonical model):**
- **FA-01:** Categories carry default life/method/residual; assets
  inherit, overridable per asset. Parent/child component link; each
  component depreciates on its own schedule.
- **FA-02:** Methods: straight line and reducing balance. Monthly
  depreciation run (preview → post → supersede, never edit), journals
  per category via determination roles, dimension follows asset.
- **FA-03:** Full-month convention from in-service month by default;
  pro-rata by days configurable.
- **FA-04:** Acquisition from AP invoice (capitalise prompt on
  fixed-asset GL codes) or opening asset with brought-forward
  accumulated depreciation at cutover.
- **FA-05:** Disposal sale/scrap/part-exchange generates journal with
  profit/loss on disposal; asset closed, history retained.
- **FA-06:** HP/finance-lease assets register with simple liability
  link; no IFRS 16 machinery (FRS 102 s.20 small-entity basis).
- **FA-07:** Period close guard: assets in service with no
  depreciation run covering the period warn/block (ADR-0011 pattern).

## Requirements

- **Register:** description, category, location, serial, supplier +
  invoice link, in-service date, cost, residual, life, method,
  dimension, verification status/date.
- **Run:** monthly depreciation with preview report (asset, opening
  NBV, charge, closing NBV), post as one journal per category,
  reversal/supersede handling, forecast next 12 months.
- **Lifecycle:** additions, component additions, transfers between
  locations/dimensions, disposals, physical verification list by
  location with mark-verified.
- **Reporting:** NBV by category, additions/disposals schedule for
  statutory accounts note, register export for accountant tax
  computation (capital allowances done there, not here).
- **Data load:** opening register import via feature 23 CSV engine —
  template with category, description, in-service date, cost,
  accumulated depreciation brought forward, life/method/residual,
  location, serial. Validation: NBV = cost − accumulated ≥ residual;
  categories auto-created from template mapping or must pre-exist
  (configurable); totals reconcile to opening TB fixed-asset and
  accumulated-depreciation balances before commit (feature 00 cutover
  tie-out). Dry-run preview with row-level errors; import is
  idempotent on external asset reference.

## Out of scope

Asset revaluation, units-of-production depreciation, capital
allowances/AIA computation, IFRS 16 lease accounting, impairment
workflow (manual journal + note).
