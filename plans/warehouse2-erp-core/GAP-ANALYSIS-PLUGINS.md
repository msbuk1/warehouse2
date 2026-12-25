# Warehouse² Gap Analysis and Open-Source Plugin Systems

Written 2026-12-25. What we may have missed, and what to plug in rather
than build. Companion to the parity matrix (2026-12-23) and contributor
menu (2026-12-25).

## The big one: compliance deadlines

- **MTD VAT submission** — already known gap (ADR-0021, CSV only).
  Every VAT-registered business must file via HMRC API; £400/return
  penalty otherwise. This is the single largest adoption blocker.
- **Peppol e-invoicing from 1 April 2029** — HMRC/DBT roadmap
  published 28 Oct 2026: VAT invoices between VAT-registered businesses
  must be structured e-invoices over Peppol via certified Access
  Points. Final technical requirements Oct 2027–Apr 2028. Public
  sector/NHS already require Peppol receiving. Action now: invoice
  data model must carry EN 16931 fields (buyer reference, VAT IDs,
  line-level tax categories); build send/receive via an Access Point
  partner, never run our own. Design for it in feature 32/35 data
  shapes; build in 2028.
- **Digital links rule** — MTD requires digital links between systems;
  copy-paste is non-compliant. Our API/export design already satisfies
  this; say so in marketing.

## Functional gaps not yet specced

1. **Fixed assets** — register, depreciation (SL/RB), disposals.
   Accountants ask; B1/Xero/Sage all have it. Small, self-contained,
   contributor-sized. Tier A candidate.
2. **Recurring invoices / subscriptions** — ADR-0012 deferred.
   Distributors with service contracts, rental, consumables rounds.
3. **Service contracts & warranties** — entitlement checks on RMA,
   contract billing. Pairs with recurring invoices.
4. **Landed costs** — ADR-0014 deferred; importers live on this.
   Freight/duty apportionment into WAC. Multi-currency (32) makes it
   more urgent, not less.
5. **Cash-flow forecasting** — deferred from 21; aged AR/AP + open
   orders + payment runs already hold the data. Cheap win.
6. **Customer/supplier portal** — order status, invoice copies,
   statement download, pay-by-link. Reduces "where's my order" calls;
   B2B table stakes by 2027.
7. **EDI** — EDIFACT orders/invoices for retail/wholesale customers.
   Plugin-shaped: mapping templates like payment formats.
8. **Marketplace/channel connectors** — Amazon/eBay/Shopify order
   import, stock sync. Plugin-shaped; community will build if the
   plugin host (assistant spec) generalises to integration plugins.
9. **Carrier integration** — label generation, tracking numbers,
   proof of delivery (DPD/Parcelforce/Royal Mail APIs). Plugin-shaped.
10. **Document OCR / purchase invoice capture** — decided 2026-12-25:
    LLM vision extraction via BYO model connection, not traditional
    OCR/templates; draft-only with validation and bank-detail fraud
    guard. Spec: docs/03-integrations/chatbot/invoice-capture-plugin-spec.md.
    Tesseract only as attachment search indexing sidecar.
11. **Multi-company** — still out; revisit only with demand. Note
    VAT groups complicate MTD.
12. **Payroll** — stay out. Journal import from payroll provider is
    the correct boundary (BrightPay/Xero Payroll export).
13. **CIS (construction)** — deductions, monthly return. Only if
    construction-adjacent distributors appear; plugin candidate.
14. **Intrastat / EC sales** — post-Brexit niche; customs data on
    export invoices (commodity codes, country of origin) is the part
    to capture in master data now.

## Non-functional gaps

- **Backup/restore/upgrade story** — self-hosted trust depends on it:
  one-command backup, tested restore, migration-safe upgrades,
  release notes with breaking-change flags.
- **Audit & security**: SSO (OIDC), 2FA exists; session policy,
  password policy, security.txt, dependency scanning in CI.
- **Accessibility** — WCAG target stated; UX audit flagged thin aria.
- **Localisation framework** — even if English-only v1, externalise
  strings before the codebase doubles.
- **Demo data & onboarding** — seeded realistic distributor dataset,
  first-run wizard; the Oracle demo instance is the shop window.
- **Licence decision** — still open (MIT/Apache vs AGPL). Blocks
  contributor recruitment more than any feature. Decide before
  publicising the contributor menu.

## Open-source systems to plug in, not build

Strategy: Warehouse² is the transactional core; compose the rest.
Each integration is a connector with a documented sync contract
(customers, products, prices, orders, invoices), not a fork.

### CRM
- **Twenty** — modern TypeScript/React/Postgres, GraphQL API, ~61k
  stars, AGPL core with enterprise carve-outs. Best fit for a
  technical team; heaviest footprint. Recommended default.
- **EspoCRM** — mature, light PHP, entity manager, portals/campaigns
  in core; reports/workflows/quoting in paid packs. Pragmatic SMB pick.
- **SuiteCRM** — deepest modules (quotes/contracts/campaigns),
  Salesforce-style, oldest UI, heaviest admin.
- **Krayin** — MIT, Laravel; permissive licence if embedding matters.
- Sync contract: accounts/contacts bidirectional, quotes/opportunities
  → Warehouse² quote (35), order/invoice status back to CRM timeline.
  Salesforce connector spec (2026-12-23) is the template.

### E-commerce / B2B portal
- **Medusa** — MIT, TypeScript, modular; cheapest managed on-ramp.
- **Saleor** — BSD, Python/Django, GraphQL, mature B2B; Python team
  comfort; cloud expensive, self-host free.
- **Vendure** — GPLv3, TypeScript, strong B2B/multi-channel.
- Or build the thin customer portal ourselves (item 6) and let
  commerce engines handle true storefronts. Recommendation: portal
  ourselves, connector for Medusa first (licence + stack).

### Workflow / integration glue
- **n8n** — fair-code workflow automation; the community's integration
  layer for everything long-tail (Slack alerts, sheet syncs, EDI
  drops). Document webhook events + API keys; ship example flows.
- **Webhook event catalogue** is our job: order.created,
  invoice.posted, stock.low, payment.received — versioned payloads.

### Documents, BI, comms
- **Metabase** (AGPL) over reporting views for ad-hoc BI; we ship
  curated dashboards, Metabase serves the analysts.
- **Paperless-ngx** for document archive/OCR alongside attachments
  (27); or keep attachments and skip.
- **Listmonk** for email campaigns instead of building marketing.
- **Chatwoot** for shared inbox/support if service desk demand shows.

## Recommended next specs (in order)

1. MTD VAT submission feature (unblocks adoption; HMRC sandbox exists).
2. Fixed assets (contributor-sized, accountant-pleasing).
3. Landed costs (importers; pairs with multi-currency).
4. Customer portal + webhook event catalogue (plugin foundation).
5. CRM connector spec (Twenty first) reusing Salesforce wedge design.
6. Peppol readiness note in data model; build deferred to 2028.
