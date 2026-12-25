# Feature 34 — Light Quality (Receipt Inspection)

**Status:** PROPOSED. Drafted 2026-12-25; recommendations accepted by
product owner. See ADR-0049.

**Depends on:** 07 (stock engine), 08 (lots/serials), 10 (GRN), 12
(supplier returns), 17 (RMA/credit notes), 27 (attachments), 33
(production receipts). 33 proposed; rest built.

**Goal:** Stop bad stock reaching the shelf: quarantine status,
checklist inspection on purchase/production/RMA receipts, disposition
with audit, supplier quality history. Not a QMS.

**Candidate rules (provisional IDs — confirm against canonical model):**
- **QA-01:** Quarantine is a stock status: valued at WAC, not
  allocatable or pickable, visible in availability as unavailable.
- **QA-02:** Inspection required when product flag set, supplier on
  watch (first N deliveries), production first-off/batch rule, or RMA
  receipt (default on).
- **QA-03:** Inspection plan per product: checklist items pass/fail or
  measured with tolerance; sampling 100%, first-off, or fixed sample;
  optional CoC/CoA attachment required before release.
- **QA-04:** Disposition: release, reject, or release-with-concession
  (reason mandatory, permission-gated). Partial lot release allowed.
  Every disposition audit-logged with inspector and results.
- **QA-05:** Rejected purchase goods route to supplier return/debit
  (feature 12); rejected production to scrap/rework (feature 33);
  rejected RMA to scrap or return-to-customer per credit decision.

## Requirements

- **Receipt flow:** GRN/production receipt/RMA lands in quarantine when
  QA-02 triggers; inspection record auto-created, lot/serial linked.
- **Inspection UI:** checklist capture, measured values vs tolerance,
  photo/CoC attachment, sample progress, disposition actions.
- **Release:** stock status flips to available in place (no location
  move required; optional putaway location on release).
- **Reporting:** supplier pass/fail rate by product, production
  first-pass yield, quarantine ageing (stock stuck in inspection),
  concession log.
- **Master data:** product inspect-on-receipt flag + plan; supplier
  watch counter with auto-relax after N clean deliveries.

## Out of scope

SPC/control charts, calibration, CAPA, audit management, ISO 2859 AQL
tables, laboratory integration.

## Build order

1. Quarantine status + availability filter.
2. Plans + inspection records + disposition on purchase receipts.
3. Production first-off + RMA default quarantine.
4. Supplier watch + quality reporting.
