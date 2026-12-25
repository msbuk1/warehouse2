# Warehouse² — contributor work menu (V2 / deferred scope)

Source: `msbuk1/warehouse2` main @ 97f2dae, `plans/warehouse2-erp-core/REQUIREMENTS.md`,
feature files 00–31, `CONTEXT.md` follow-ups. Checked 2026-12-25.

V1 state: features 01–22, 24–25, 27, 28, 30 implemented; 31 backend done,
frontend pending. Everything below is unbuilt, deferred, or explicitly out of
V1 scope — i.e. the candidate pool for contributors.

## Tier A — spec exists, isolated, safe to hand out

These have a feature file or a bounded follow-up note, touch disjoint write
scopes, and don't put the ledger/stock core at risk.

1. **Feature 23 — Bulk master data import** (not started)
   Templates, dry run, per-row errors, create/update, import centre; master
   data only. Depends on 01, 04, 05, 06C, 14 — all done. Biggest single
   unblocker for adoption/migration; also the natural home for bank-statement
   format parsers (camt.053/OFX/MT940) later.
2. **Feature 26 — Budgets and budget-vs-actual** (not started)
   Versioned budgets by account/period/dimension; spread, copy, import,
   variance. Depends on 06, 06D, 21 — all done. Self-contained reporting
   feature, low blast radius.
3. **Feature 31 frontend — pricing bulk-maintenance screens**
   Backend complete (migration 20261217_0048); only the React screens are
   pending. Pure frontend contribution, API already exists.
4. **SMTP document emailing** (deferred from 25)
   Statements/reminders/invoices currently download/print only. Bounded:
   mail service + templates + send audit. No domain logic changes.
5. **Sales-acknowledgement PDF assembler** (follow-up from 28)
   Wire real data into the existing document designer; sample template only
   today. Small, well-defined, good first PR.
6. **Sales margin reporting + cash-flow statement** (deferred from 21)
   Read-only reporting over existing views. Safe for a contributor who
   shouldn't touch write paths.

## Tier B — spec exists but needs maintainer review on the money path

7. **Feature 29 — Contra set-off** (explicitly deferred to V2, full spec)
   Netting customer/supplier balances where a party is both. Touches AR/AP
   allocation — review carefully, but the spec is written.
8. **Feature 00 — Opening balances and go-live cutover** (not started)
   Trial balance/AR/AP/stock CSV imports, reconciliations, sign-off.
   "Built last despite its number" — depends on almost everything. High
   value for real migrations, high review burden.

## Tier C — out of V1 scope, no spec yet (needs design first)

From REQUIREMENTS.md "Out of scope for this plan" plus ADR deferrals.
Each needs a feature file + ADR before code:

- Multi-currency / FX (currency fields reserved, ADR-0045; GBP-only v1)
- Multi-company and consolidation
- Fixed assets; payroll; corporation-tax computation
- Landed-cost allocation / freight capitalisation (ADR-0014)
- Direct MTD VAT submission to HMRC (ADR-0021; v1 exports for bridging)
- Recurring sales invoices (ADR-0012; recurring journals already in 06B)
- E-commerce / EDI / portals / marketplaces
- Mobile apps, offline mode, warehouse automation
- Period-close checklist workflow (deliberately excluded — accounting
  judgement, not system state; revisit only with a strong case)
- Query builder write access, scheduled/emailed reports, dashlets
- RPA ingestion (ADR-0002 deferred; consumes the API later)

Plus from the 2026-12-23 parity work (not yet in repo scope):
quotations, bank feeds (Open Banking), payment-format mapper,
WYSIWYG document designer, AI assistant + community plugins
(spec committed: docs/03-integrations/chatbot/assistant-redesign-spec.md).

## Suggested contributor routing

- **First PR / frontend dev:** 31 screens, sales-ack assembler, margin report.
- **Backend dev, unsupervised:** 23 import, 26 budgets, SMTP.
- **Trusted contributor + review:** 29 contra, 00 cutover.
- **Design-first (maintainer-led):** everything in Tier C — write the
  feature file and ADR, then hand out implementation.

Rule from the plan itself: implement one feature at a time, keep write
scopes disjoint when running in parallel, sign off gates as ADRs before
starting.
