# Feature 35 — Quotations and Option Configuration

**Status:** PROPOSED. Drafted 2026-12-25; level-1 configuration accepted
by product owner. See ADR-0049 for the structure engine this builds on.

**Depends on:** 14/31 (pricing), 15 (sales orders), 28 (document
designer), 33 (product structure/kitting/production). 33 proposed;
rest built.

**Goal:** Quote fast, configure from options, convert cleanly. Serves
custom distribution generally — PC builders are the reference case:
base unit + choose-one/optional component groups, live price/margin/
availability, configured build into production with serial traceability.

**Candidate rules (provisional IDs — confirm against canonical model):**
- **QTE-01:** Quote lifecycle draft → sent → accepted / expired /
  converted; validity date mandatory; revisions supersede, never edit
  a sent quote.
- **QTE-02:** Conversion creates a sales order carrying lines, prices
  and structure snapshots, linked back for conversion reporting.
  Conversion after validity expiry reprices and flags deltas.
- **QTE-03:** Margin visible at quote time (WAC / structure roll-up);
  discount and margin-floor approval thresholds via identity approvals.
- **CFG-01:** Configuration is selection from structure alternative
  groups: choose-one, optional yes/no, quantity-choice. No rules
  engine, no pricing formulas.
- **CFG-02:** Pairwise exclusions between options ("incompatible
  with") are data, checked at selection. No transitive inference.
- **CFG-03:** Configured line snapshots its selected structure onto
  quote/order/production order; master structure never mutated by a
  configuration. Edited-per-quote structures (level 2) use the same
  snapshot.
- **CFG-04:** Saved configurations per customer, requotable and
  repriced at current component costs.
- **CFG-05:** Option availability shown at selection (stock, due date);
  configured availability = max build over selected components.

## Requirements

- **Quote document:** customer, currency (feature 32), lines (product,
  kit, configured, free-text), validity, terms, designer template
  output (feature 28), email via SMTP slice when built.
- **Configuration UI:** group-by-group selection, live price/margin/
  availability, exclusion warnings, base + delta price presentation.
- **Conversion:** quote → order; configured lines → production order
  on release (feature 33); serial capture on flagged components flows
  to finished unit record for warranty traceability.
- **Follow-up:** sent-not-answered and expiring lists; conversion rate
  by customer/product/salesperson.
- **Pricing:** option price deltas from price lists (feature 31);
  tax-inclusive lists supported for RRP builds.

## Out of scope

True product configurator: compatibility rules engine, pricing
formulas, guided selling, CAD/drawing generation. Customers needing
one integrate via API/plugins and feed lines into a quote.
Positioning: "Configure from options and edit per quote; bring your
own rules engine via the API."

## Build order

1. Quote document + lifecycle + conversion + follow-up lists.
2. Option groups on structures + configuration UI + exclusions.
3. Saved configurations + repricing.
4. Production-order handoff + serial traceability check.
