# Open-source ERP research — functional fit to Warehouse 2

**Date:** 2026-12-30
**Purpose:** Compare established open-source ERPs against Warehouse 2's own domain
model — not against generic ERP feature lists — and record where each candidate
matches, misses, or has something worth borrowing.
**Subject spec:** [`../00-domain/ERP_DOMAIN_MODEL.md`](../00-domain/ERP_DOMAIN_MODEL.md)
(canonical) and [`../../CONTEXT.md`](../../CONTEXT.md) (current build status).
**Status:** Reference. This review has no authority over the canonical model or
any ADR; where it disagrees with them, they win.

## Method and verification limits

- Primary sources only: official product documentation, official repositories
  and licence texts. Secondary sources are flagged where used.
- Research was split across three clusters (ERPNext/Odoo; Dolibarr/Tryton/
  iDempiere; Apache OFBiz/Axelor/metasfresh), then spot-checked by the
  coordinator against official docs (stock settings and valuation pages,
  bill-control and UK-localisation pages, licence files).
- "Not evidenced" means no official documentation was found in the searches
  performed. It is a searched absence, not proof that no code, add-on, or
  newer page exists. Module catalogues and edition boundaries change; re-check
  before relying on any gap claim.
- Licence summaries are readings of licence texts, not legal advice. Reusing
  GPL/AGPL code in Warehouse 2 would raise copyleft questions; the "borrow"
  notes in this review are design ideas, not code reuse.
- No skill in the project's `AGENTS.md` skill list matches ERP landscape
  research (the backend/frontend/testing skills do not apply to a read-only
  comparison), so none was loaded for this work. The planning-mode rules in
  `AGENTS.md` were followed instead: focus and deliverable were confirmed with
  the user before research started.

## Verdict

**No open-source ERP examined is a drop-in functional fit for Warehouse 2 as
specified, and none should be adopted as the base.** The blockers are not
missing day-to-day features — every candidate covers orders, stock, invoicing
and payments in some form — but Warehouse 2's specific Record-to-Report and
document rules, which no candidate implements as-is:

- an in-house GBP general ledger with one central, visible account-determination
  table (product → category → warehouse → company) and a simulate screen
  (ADR-0004, ADR-0010);
- a VAT return export in boxes 1–9 with credit notes taken in the issue period,
  and deliberately **no** HMRC submission in v1 (ADR-0021);
- BACS Standard 18 payment files from payment runs (feature 24);
- a stored, line-level three-way match with tolerance, GRNI clearing and
  price-purchase-variance posting, where financial variance is flagged, not
  blocked (feature 11);
- one global weighted-average cost blended at goods receipt (DEC-02), with
  document charges on a flat/weight/volume basis that are expensed on the
  purchase side — landed cost is explicitly out of v1 scope (ADR-0014);
- planned purchase orders as a separate aggregate that releases into a PO at
  `20 Entered` (ADR-0008), and append-only event documents whose lines carry
  immutable source-line references (ADR-0007, ADR-0013).

On overall functional closeness, **ERPNext and Odoo Community are the nearest
neighbours**, with opposite strengths: ERPNext has the more complete free GL,
bank reconciliation, planned-request document and immutable-ledger pattern in
one edition; Odoo Community has the only UK chart/VAT tax structure of the set
but, on current evidence, gates the MTD tax report, BACS files and
bank-matching screen behind Enterprise. **Tryton** is the closest
architecturally (Python/PostgreSQL, modular stock moves, analytic rules,
explicit credit-limit modules) but has no official UK localisation. The rest
are process references to borrow from, not bases: Dolibarr (lightweight SME
surface, Great Britain chart, but three-way match and bank reconciliation are
add-ons), Axelor (best analytic-accounting story, AGPL open-core, French
accounting framing), metasfresh (strong distribution/credit process, German
DATEV framing, release cadence unclear from public tags), Apache OFBiz
(cleanest licence, oldest codebase and highest security-maintenance burden),
and iDempiere (most formal costing/posting schema, Java/OSGi, DIY localisation).

Warehouse 2's design already converges with the best patterns found — the
remaining value of this research is validation, a small borrow list (§6), and
confirmation that the known gaps (sales margin, cash-flow statement, SMTP,
contra set-off) are deferrals Warehouse 2 chose, not oversights.

## The Warehouse 2 yardstick

From the canonical model. Single-company, single-currency **GBP** in v1, no FX
(X-01); money as `Decimal`/`NUMERIC(18,4)` (X-02); one write path per aggregate
(X-12); shared order status codes with approval as a separate record (X-25,
X-26); every generated line references its source line (X-27); header charges
with flat/weight/volume basis snapshotted per document (X-28).

| Domain | Warehouse 2 specifics a candidate must match |
|---|---|
| **P2I** | Forecast per product+warehouse+period; reorder point including safety stock, never added twice (DEC-08); planned POs separate from POs with idempotent release (ADR-0008); append-only stock log, one posting service, global WAC at receipt, negative stock only by per product/warehouse policy; lots unique per product with per-location balances, serials never reused, FEFO/FIFO per product, expired/QC-held lots blocked without audited override; blind stock counts with segregation of duties |
| **P2P** | PO lifecycle Planned (incomplete draft) → Entered → Confirmed; GRN posts stock + GRNI + PO progress in one transaction; over-receipt tolerance configurable; purchase invoice with stored line/overall three-way match, duplicate-reference rejection, cumulative invoiced quantity capped at received, PPV to its own account, GRNI cleared — inventory never debited twice |
| **O2C** | One strict price-list resolution service (general hierarchy + one customer-specific structure, quantity breaks, scoped discounts); credit exposure checked at acknowledgement from a single calculation, over-limit blocks unless warn-only or permissioned override with reason; allocation reservations without stock-log rows; picking/packing/shipping with partial picks; COGS at shipment (DEC-03); RMA pairing a stock IN with a linked credit note |
| **R2R** | In-house GL: posted-and-reversible journals, fiscal calendar with AR/AP cutoffs and late flags, year-end close through clearing; central account determination with visible accounts and simulation; generic accounting dimensions captured on journal and document lines; VAT return boxes 1–9 as CSV only; AR/AP subledgers with payment allocations and held party credit; bank reconciliation with immutable finalised sessions; BACS payment runs |
| **Cross-cutting** | Permission-based authorisation with segregation of duties and re-authentication; append-only audit; transactional outbox; one shared CSV import engine with whole-file validation and checksum idempotency; permissioned read-only reporting role and Query Writer; document designer with stored PDF snapshots |

**Current build state matters for fit.** Features 01–22, 24–25, 27, 28, 30,
38, 40 and 41 are implemented; feature 23 (data load) and feature 26 (budgets,
slice 1 server built) are in progress; feature 48 slice 2 (read-only assistant)
is in progress; go-live (00) is last. Known follow-ups: GRN-reversal
un-allocation, sales margin reporting and the cash-flow statement (deferred
from feature 21), SMTP delivery (deferred from feature 25), and contra set-off
(feature 29, deferred to v2). Adopting another ERP now would discard most of
that built surface to re-decide rules that are already recorded in ADRs.

## Summary comparison

Cells are short forms; the per-product sections and §5 give the evidence and
caveats. "—" means not evidenced in official docs searched, not proven absent.

| Product | Licence | Stack | Health signal | Closest to Warehouse 2 in | Main mismatches |
|---|---|---|---|---|---|
| ERPNext | GPL-3.0, single edition; Frappe framework MIT | Python/JS, MariaDB | Very active; v15 supported to end-2027, v16 to end-2029 (planned) | P2P GRNI pattern, planned requests, immutable ledger, bank rec, dimensions | No UK VAT boxes/MTD/BACS in core; costing per item (FIFO default), not one global WAC; PPV handling configuration-dependent |
| Odoo Community | LGPL-3.0; Enterprise proprietary on top | Python, PostgreSQL | Very active; ~3 years standard support per version | UK chart + VAT100-ready taxes, landed-cost splits by weight/volume, 3-way "Should Be Paid" | MTD report, BACS and bank-matching screen appear Enterprise-gated; no separate planned-PO document; credit-limit blocking not evidenced in core |
| Tryton | GPL-3.0 (server repo; per-module "or later" unverified) | Python, PostgreSQL stated secondarily | Current: 8.2.0 Oct 2026, 8.0 series patched Dec 2026 | Modular stock moves, analytic rules, credit-limit modules, order points | No official UK module; negative stock allowed by design; FIFO costing is an optional module; no warehouse step in determination |
| Dolibarr | GPL-3.0-or-later | PHP, MariaDB/MySQL/PostgreSQL | Active: 24.0.4 Nov 2026 | Great Britain chart, shipment quantities, simple SME surface | Three-way match, landed charges, statement reconciliation, FEFO-with-blocks are third-party add-ons; determination is scattered bindings |
| Axelor Open Suite | AGPL-3.0 Community; paid Pro/Enterprise tiers | Java/JPA, Hibernate | Active: 9.1.15 Dec 2026 | Analytic distribution, per-move WAC formula, allocation vs reservation, cut-off accruals | French-standard accounting framing; SEPA/EBICS not BACS; open-core split not enumerated per module |
| metasfresh | GPL-2.0 (backend licence file; frontend reported GPL-3.0 secondarily) | Java/Spring Boot, PostgreSQL (secondary) | Commits continue; latest tagged GitHub release is 5.175 (2023) — cadence discrepancy flagged | Credit status taxonomy, handling-unit/serial receiving, distribution planning | German DATEV/SEPA framing; product planning auto-creates POs (blurs planned/actual); dimensions limited |
| Apache OFBiz | Apache-2.0, no edition split found | Java framework, Gradle | Patched but slow: 24.09 feature-frozen since Sep 2024; high CVE churn | ATP vs on-hand, tax-authority→GL pattern, breadth in one codebase | Oldest codebase; UK VAT/BACS/MTD not evidenced; credit-limit enforcement not found; security-maintenance burden |
| iDempiere (brief) | GPL-2.0 | Java/OSGi, PostgreSQL/Oracle | Annual LTS: v13 Mar 2026 | Accounting-schema bundle (costing + calendar + currency), formal posting model | Localisation is DIY; no UK VAT/BACS evidence in a quick pass |

## Per-product findings

### ERPNext (Frappe)

- **Licence/health.** GPLv3 only for the application; the Frappe Framework
  underneath is MIT; docs CC-BY-SA-3.0; name/logo are trademarks. There is no
  Community/Enterprise code split — Frappe charges for hosting/support, not
  features. ([licence text](https://raw.githubusercontent.com/frappe/erpnext/develop/license.txt),
  [repo](https://github.com/frappe/erpnext),
  [supported versions](https://frappe.io/support-versions))
- **P2I — strong, different costing default.** Valuation is FIFO (default),
  Moving Average, LIFO or Standard Cost, set per item/company/stock settings
  and locked once transactions exist. Moving Average is Warehouse 2's WAC in
  spirit, but it is a per-item choice, not one company-wide policy. Serial/
  batch tracking is a per-item toggle that cannot be enabled after stock
  transactions; outward picking can follow FIFO, LIFO or **Expiry** (FEFO);
  counts are Stock Reconciliation documents; projected quantity drives
  reordering. ([FIFO/Moving Average](https://docs.frappe.io/erpnext/fifo-and-moving-average),
  [Stock Settings](https://docs.frappe.io/erpnext/stock-settings),
  [Batch](https://docs.frappe.io/erpnext/batch.html))
- **P2P — closest GRNI analogue.** Material Request (no stock/GL effect) →
  Purchase Order → Purchase Receipt, which debits Stock In Hand and credits
  **Stock Received But Not Billed**, cleared by the Purchase Invoice into
  payables. Three-way matching is a setting ("Is Purchase Receipt required
  for Purchase Invoice creation? Yes… Use Yes for three-way matching").
  Caveat: a rate difference between receipt and invoice can sit in the
  accrual account, be capitalised via landed cost, or — for Standard Cost
  items only — hit a Purchase Price Variance account, so Warehouse 2's
  always-to-PPV posting is not the default behaviour.
  ([Buying Settings](https://docs.frappe.io/erpnext/buying-settings),
  [SRBNB](https://docs.frappe.io/erpnext/stock-received-but-not-billed),
  [variance entries](https://docs.frappe.io/erpnext/why-does-a-purchase-receipt-or-invoice-post-cogs-or-rate-variance-entries))
- **O2C — strong.** Quotation → Sales Order → Delivery Note → Sales Invoice,
  with Price Lists and Pricing Rules, stock reservation on submission, Pick
  List → Delivery Note fulfilment, and return documents linked to the
  original. Credit limits are per customer/company with a bypass option, so
  the check point is configurable. There is no separate RMA-authorisation
  stage in core docs — Warehouse 2's paired return/credit-note completion is
  stricter. ([Sales Order](https://docs.frappe.io/erpnext/sales-order),
  [Pick List](https://docs.frappe.io/erpnext/pick-list),
  [Sales Return](https://docs.frappe.io/erpnext/sales-return))
- **R2R — complete GL core, no UK specifics.** With perpetual inventory,
  stock transactions post GL entries; the stock account resolves
  Warehouse → parent Warehouse → Company default. Determination is layered
  defaults (company, customer/supplier, item/group), there are built-in
  Cost Center/Project dimensions plus user-defined ones that can be mandatory
  for P&L or Balance Sheet, and Bank/Payment Reconciliation are core tools.
  No UK VAT-return boxes, MTD submission or BACS generation was found in core
  docs — ERPNext's own docs describe regional features coming from country
  config or a localisation app, and its VAT reports found are for other
  jurisdictions. ([Perpetual Inventory](https://docs.frappe.io/erpnext/perpetual-inventory),
  [Accounting Dimensions](https://docs.frappe.io/erpnext/accounting-dimensions),
  [Bank Reconciliation](https://docs.frappe.io/erpnext/bank-reconciliation),
  [Accounting Introduction](https://docs.frappe.io/erpnext/accounting-introduction))
- **Charges/planned/append-only.** Charges support Actual / On Net Total /
  On Previous Row, and shipping rules can charge by net total or net weight,
  but the core Landed Cost Voucher distributes only by quantity, amount or
  manually — **not weight or volume**. Material Request is an exact match
  for Warehouse 2's separate planned-PO aggregate. Cancellation keeps the
  original entries and adds reversals (closest immutable-ledger pattern of
  the set), but some submitted fields can be edited with a background repost
  and backdated entries trigger reposting, so history is traceable rather
  than truly immutable. ([Landed Cost Voucher](https://docs.frappe.io/erpnext/stock-transactions-landed-cost-voucher),
  [Material Request](https://docs.frappe.io/erpnext/material-request),
  [Immutable Ledger](https://docs.frappe.io/erpnext/immutable-ledger-in-erpnext))
- **Borrow:** SRBNB as a named GRNI purpose account (Warehouse 2 already has
  the equivalent); the Warehouse→parent→Company account fallback chain; tax
  rows carrying a "Valuation / Total" category flag so freight capitalises
  while tax does not (Warehouse 2 deliberately expenses purchase charges
  instead — a conscious ADR-0014 difference); mandatory-for-BS/P&L dimension
  configuration (already covered by Warehouse 2's required-dimension rules).

### Odoo Community

- **Licence/edition split is the load-bearing caveat.** Community is LGPLv3;
  Enterprise is proprietary (subscription) and its source is not in the public
  repo. The Community `account` module is named "Invoicing" and describes
  itself as simplified; Odoo's own developer how-to says the tax report is
  only accessible with Enterprise `account_accountant` installed and that
  `l10n_XX_reports` modules belong in the enterprise repository. Consistently,
  `l10n_uk_reports` and `l10n_uk_bacs` are absent from the public Community
  repo while `l10n_uk` is present. BACS/MTD gating is therefore
  **inferred** from the how-to plus repo absence, not from a per-feature
  vendor list — flagged as such. ([LICENSE](https://raw.githubusercontent.com/odoo/odoo/18.0/LICENSE),
  [licences page](https://www.odoo.com/documentation/19.0/legal/licenses.html),
  [accounting localisation how-to](https://www.odoo.com/documentation/19.0/developer/howtos/accounting_localization.html))
- **P2I — strong, category-level costing.** Costing method (Standard Price,
  FIFO, Average Cost) is set per product category, combined with perpetual
  vs periodic valuation — AVCO is Warehouse 2's WAC, but at category grain,
  and valuation accounts live on the category rather than Warehouse 2's
  product → category → warehouse → company chain. FEFO picks by removal
  date (expiry minus configured lead days), a useful distinction from FIFO.
  ([Inventory valuation](https://www.odoo.com/documentation/saas-19.4/applications/finance/accounting/get_started/inventory_valuation.html),
  [FEFO](https://www.odoo.com/documentation/saas-19.2/zh_CN/applications/inventory_and_mrp/inventory/shipping_receiving/removal_strategies/fefo.html))
- **P2P — clean three-way gate.** Three-way matching works only with bill
  control set to *Received quantities*; vendor bills then show a "Should Be
  Paid" amount comparing PO, receipt and bill. With perpetual valuation,
  receipts post to a stock interim account and price differences can post to
  a Price Difference Account on the product category — Warehouse 2's GRNI +
  PPV pattern, though capitalising a difference into stock afterwards may
  need a landed-cost adjustment (secondary guidance).
  ([Bill control policies](https://www.odoo.com/documentation/16.0/applications/inventory_and_mrp/purchase/manage_deals/control_bills.html))
- **O2C — mixed in Community.** Pricelists support fixed price and
  formula/discount rules with margin floors/ceilings. Returns are reverse
  transfers before invoicing and credit notes after; no core
  RMA-authorisation workflow was evidenced. Credit-limit fields exist on
  partners, but warn/block-on-confirm enforcement was not evidenced in core
  docs (store modules exist). ([Pricelists](https://www.odoo.com/documentation/19.0/applications/sales/sales/products_prices/pricing.html),
  [Returns](https://www.odoo.com/documentation/saas-15.3/applications/sales/sales/products_prices/returns.html))
- **R2R — UK structure present, filing gated.** `l10n_uk` in Community
  provides a CT600-ready chart and VAT100-ready tax structure, and official
  UK docs describe `l10n_uk_reports` sending the tax report via the MTD-VAT
  API to HMRC and `l10n_uk_bacs` generating Bacs files — both absent from
  Community (see licence note). Bank reconciliation models are in Community
  but the matching screen/statement import come from Enterprise
  `account_accountant` (secondary branch checks). Determination is
  product/category accounts plus **fiscal positions** that remap taxes and
  income/expense accounts per context — a genuinely different style from
  ERPNext's defaults cascade and from Warehouse 2's central table. Analytic
  plans support percentage distribution per document line.
  ([UK localisation](https://www.odoo.com/documentation/19.0/applications/finance/fiscal_localizations/united_kingdom.html),
  [Fiscal positions](https://www.odoo.com/documentation/saas-18.3/zh_CN/applications/finance/accounting/taxes/fiscal_positions.html))
- **Charges/planned/append-only.** Best charges match of the set: landed
  costs split by Equal, By Quantity, By Current Cost, **By Weight or By
  Volume** (Warehouse 2 charges already cover flat/weight/volume, but expense
  purchase charges rather than capitalising them). There is no separate
  planned-PO document — reordering rules create POs directly, grouped by
  procurement group. Posted documents can in supported configurations return
  to draft, so append-only lineage is weaker than Warehouse 2's.
  ([Landed costs](https://www.odoo.com/documentation/saas-17.1/applications/inventory_and_mrp/inventory/product_management/inventory_valuation/integrating_landed_costs.html),
  [Replenishment](https://www.odoo.com/documentation/master/applications/inventory_and_mrp/inventory/warehouses_storage/replenishment.html))
- **Borrow:** landed-cost split methods including weight/volume; fiscal-position
  tax+account remapping as a contrast case for 06A; "Should Be Paid" gating
  under received-quantity bill control; FEFO-by-removal-date.

### Tryton

- **Licence/health.** Server repo carries GPLv3 text (per-module "or later"
  unverified); current releases (8.2.0 Oct 2026; 8.0 series patched Dec 2026)
  under a foundation model; Python modules, PostgreSQL support stated in
  secondary/forum evidence. ([LICENSE](https://foss.heptapod.net/tryton/tryton/-/blob/fd45274f2455dcc89c4d0799c5c7a722f07b2719/trytond/LICENSE),
  [releases](https://docs.tryton.org/latest/server/releases.html))
- **P2I.** Hierarchical locations, shipments, picking lists, lot module with
  traceability and expiry-date module (`stock_lot_sled`) exist. Two design
  defaults oppose Warehouse 2: negative stock is **allowed by design**
  (assignment normally prevents it), and costing is per product — Fixed or
  Average in core, FIFO only via the optional `product_cost_fifo` module,
  per-warehouse costing via another optional module. Automatic FEFO
  selection, QC-held blocking and serial-never-reused were not evidenced.
  ([Stock usage](https://docs.tryton.org/latest/modules-stock/usage/index.html),
  [product cost FIFO](https://docs.tryton.org/latest/modules-product-cost-fifo/index.html))
- **P2P.** Purchase → supplier shipment (deliberately not auto-created) →
  optional auto-generated draft supplier invoice checked for discrepancies,
  with shipment/invoice exception wizards. That exception surfacing is close
  to Warehouse 2's discrepancy handling, but a stored line-level match with
  tolerance and a named GRNI/PPV journal was not evidenced; under Anglo-Saxon
  valuation an invoice difference goes to an expense account instead.
  ([Purchase design](https://docs.tryton.org/7.2/modules-purchase/design.html),
  [Anglo-Saxon design](https://docs.tryton.org/latest/modules-account-stock-anglo-saxon/design.html))
- **O2C.** Sale → assign → pick → dispatch → invoice, negative-total credit
  notes, and a Return Sale wizard creating both credit note and return
  shipment. Credit control is a real strength: `sale_credit_limit` includes
  confirmed-but-uninvoiced sales in exposure and checks at confirmation —
  worth comparing with Warehouse 2's single exposure calculation. Pricing is
  split across price-list, blanket-agreement and promotion modules rather
  than one strict resolution service.
  ([sale_credit_limit](https://docs.tryton.org/latest/modules-sale-credit-limit/design.html),
  [Sale returns](https://docs.tryton.org/7.0/modules-sale/usage/returns.html))
- **R2R.** Double-entry accounting with fiscal years, period close, tax
  rules, aged balances and reconciliation; determination via product
  accounting categories plus configuration defaults, with **no warehouse
  step** evidenced in the chain. Analytic axes with rules (`analytic_account`)
  are strong. No official UK module was found; bank support is SEPA/CAMT,
  not BACS. ([Account](https://docs.tryton.org/latest/modules-account/index.html),
  [analytic account](https://docs.tryton.org/latest/modules-analytic-account/index.html))
- **Borrow:** Anglo-Saxon vs Continental valuation as an explicit fiscal-year
  choice; order-point types generated from forecast demand (`stock_supply`,
  `stock_forecast`) — close to features 18/19; credit exposure including
  uninvoiced confirmed sales; carrier price-by-weight shipment-cost lines.

### Dolibarr

- **Licence/health.** GPL-3.0-or-later, PHP on MariaDB/MySQL/PostgreSQL;
  actively releasing (24.0.4, Nov 2026); roughly 100 built-in modules claimed
  by the project (vendor count, not independently verified).
  ([README](https://raw.githubusercontent.com/Dolibarr/dolibarr/develop/README.md),
  [release 24.0.4](https://github.com/Dolibarr/dolibarr/releases/tag/24.0.4))
- **P2I.** Warehouses, movements, inventories, per-product lot/serial, and a
  removal strategy of FIFO/LIFO/FEFO (a picking rule, not FIFO costing);
  valuation is weighted average price or standard. Stock-decrease timing is
  configurable (order/shipment/invoice) — unlike Warehouse 2's
  commit-on-entry documents. Expired/QC blocking was not evidenced in core.
  ([Module Stocks](https://wiki.dolibarr.org/index.php/Module_Stocks_En))
- **P2P.** POs, receptions from a PO, supplier invoices from a validated PO —
  but no core three-way match, GRNI or PPV evidence; matching and landed
  charges into average price are third-party modules.
  ([Module Reception](https://wiki.dolibarr.org/index.php/Module_Reception),
  [ProcureMatch Pro](https://wiki.dolibarr.org/index.php/Module_ProcureMatch_Pro))
- **O2C.** Quotes/orders/shipments/invoices/credit notes are core and
  shipments track dispatched vs remaining quantities. Credit-limit blocking
  at order validation was not evidenced in official docs; pick/pack scanning
  and returns appear mainly in third-party modules.
  ([Module Shipments](https://wiki.dolibarr.org/index.php/Module_Shipments))
- **R2R.** Optional double-entry accounting with ready charts including
  **Great Britain**, VAT-rate-to-account binding screens, and default/product
  account bindings — determination as scattered defaults, not Warehouse 2's
  single simulated rule table. Generic dimensions, a UK VAT return, BACS
  generation and core statement reconciliation were not evidenced (SEPA
  support exists, which is not BACS). ([Double Entry Accounting](https://wiki.dolibarr.org/index.php/Module_Double_Entry_Accounting),
  [Module SEPA](https://wiki.dolibarr.org/index.php/Module_SEPA))
- **Borrow:** the simple per-warehouse removal-strategy setting; replenishment
  netting open customer and purchase orders; the Great Britain chart seed as
  a naming/format reference for seeded system accounts.

### Axelor Open Suite

- **Licence/health.** Community code is AGPLv3 (network users of a modified
  version are entitled to the source — fine for purely internal use,
  constraining for a hosted service). The open-core split is real: Axelor
  markets Community as "essential modules, free", with paid Pro/Enterprise
  tiers adding modules, updates, support and more; which Warehouse 2-relevant
  modules sit behind the split is **not enumerated** on the pricing page
  (flagged unverified). Releases are current (9.1.15, Dec 2026).
  ([LICENSE](https://raw.githubusercontent.com/axelor/axelor-open-suite/master/LICENSE),
  [apps/pricing](https://axelor.com/all-the-apps/))
- **P2I.** Stock moves, traceability, inventories and MRP; FIFO/LIFO/WAC
  valuation is claimed by the vendor and the weighted-average recalculation
  formula per stock move is documented — the best-evidenced WAC mechanics of
  the Java set. Allocation (available stock) vs reservation (insufficient
  stock) are distinguished explicitly. ([stock moves](https://docs.axelor.com/aos/en/aos/stock/moves/),
  [allocations](https://docs.axelor.com/aos/en/aos/stock/allocations/))
- **P2P.** Suppliers, quotations, orders, tenders and internal purchase
  requests convertible onward. A cut-off batch generates/reverses accruals
  for unbilled stock moves — GRNI-like, but framed as French FNP. Three-way
  match/PPV as Warehouse 2 defines them were not verified.
  ([purchase request](https://docs.axelor.com/aos/en/aos/purchases/purchase_request/),
  [cut-off batch](https://docs.axelor.com/aos/en/7.2/accounting/cut_off/batch_FNP/))
- **O2C.** Pricing scales and price lists, credit notes, and an "accepted
  credit" amount on the customer file — weaker credit-control evidence than
  metasfresh or Tryton. A full RMA workflow was not verified.
  ([sales configuration](https://docs.axelor.com/aos/en/aos/sales/configuration/))
- **R2R.** Moves, payments, reconciliation, bank, closure and reports, with
  analytic accounting/distribution models on accounts, products and lines —
  the strongest dimensions story overall, comparable in spirit to Warehouse
  2's dimension registry. Bank support is SEPA/EBICS, not BACS; accounting is
  described by the vendor as compliant with French standards; no UK VAT
  boxes/MTD evidence was found. ([analytic](https://docs.axelor.com/aos/en/6.5/accounting/analytic/),
  [accounting software page](https://axelor.com/accounting-management-software/))
- **Borrow:** analytic distribution models; allocation-vs-reservation split;
  per-move WAP recalculation; the cut-off accrual batch idea (Warehouse 2's
  GRNI already covers the posting, but the batch-review pattern is a useful
  reporting check).

### metasfresh

- **Licence/health.** Repo `LICENSE.md` is GPLv2 text; a mixed
  GPL-2.0-backend / GPL-3.0-frontend split is reported secondarily and was
  not verified per module. The paid offer is hosted SaaS/support rather than
  a feature-gated edition. **Cadence discrepancy:** the README claims a
  stable release every Friday, but the latest tagged GitHub release found is
  5.175 (June 2023) while commits reportedly continue — verify the real
  release channel before any reliance. Single-vendor, DACH-focused.
  ([LICENSE.md](https://raw.githubusercontent.com/metasfresh/metasfresh/master/LICENSE.md),
  [README](https://raw.githubusercontent.com/metasfresh/metasfresh/master/README.md))
- **P2I.** Warehousing (receipts, movements, shipment planning), traceability
  and serial numbers, product batches/attributes, and product planning that
  monitors stock and auto-creates POs/manufacturing orders. WAC costing was
  not verified in primary docs. ([Functional Modules](https://docs.metasfresh.org/webui_collection/EN/FunctionalModules.html),
  [Product planning](https://docs.metasfresh.org/webui_collection/EN/Product_planning.html))
- **P2P.** Purchasing covers goods receipts, disposition and procurement
  planning. A three-way-match claim with cost-centre assignment is secondary
  only; GRNI/PPV not verified. Auto-creating POs from product planning blurs
  Warehouse 2's planned-vs-actual separation (ADR-0008).
- **O2C — strongest of the Java set here.** Explicit credit limit plus
  Credit Watch/Hold/OK/Stop statuses blocking orders and shipments, product
  pricing with VAT categories, customer returns procedure, quotations/
  orders/shipments. ([Credit status](https://docs.metasfresh.org/webui_collection/EN/Credit_status_types.html),
  [Customer returns](https://docs.metasfresh.org/webui_collection/EN/Customer_returns.html))
- **R2R.** Automatic FACT accounting schema, debtor/creditor invoicing,
  credit notes and reversals, DATEV export, bank-statement import formats and
  manual payment allocation. Dimensions exist but are limited (an open
  enhancement issue). No BACS/MTD/VAT-boxes evidence — the localisation is
  German, which is the wrong shape for GBP/BACS regardless of feature depth.
  ([Functional Modules](https://docs.metasfresh.org/webui_collection/EN/FunctionalModules.html),
  [DATEV export](https://docs.metasfresh.org/webui_collection/EN/DATEV_accounting_export_minimum_requirements.html))
- **Borrow:** the credit-status taxonomy (Warehouse 2's statement/credit
  control in feature 25 is the equivalent area); handling-unit/serial
  receiving; flat shipping charge as a document line; the accounting-schema
  determination idea as a contrast to 06A.

### Apache OFBiz

- **Licence/health.** Apache-2.0 for the whole framework, no edition split
  found on official pages (a searched absence). Apache top-level project
  since 2006. The current 24.09 line has been feature-frozen since September
  2024 receiving bug fixes, after a ~6-year gap from 18.12; actively patched
  but with high CVE churn. Longevity risk is low (foundation governance);
  freshness and security-maintenance burden is high.
  ([FAQ](https://ofbiz.apache.org/faqs.html), [download](https://ofbiz.apache.org/download.html))
- **P2I.** On-hand vs available-to-promise, lots/serials/expiry,
  multi-warehouse, reorder/MRP proposals, bins, receiving, put-away,
  pick/pack/ship and stock counts. Weighted-average valuation is claimed in
  manufacturing/MRP material; mechanics were not verified in primary docs.
  ([Inventory](https://ofbiz.apache.org/inventory-management.html),
  [Warehouse](https://ofbiz.apache.org/warehouse-management.html))
- **P2P.** PO receiving and purchase-invoice handling follow "one invoice per
  shipment" with variance handling described; receipts post to GL. An
  explicit GRNI accrual + PPV posting was not verified.
  ([Accounting](https://ofbiz.apache.org/accounting.html))
- **O2C.** Quotes→orders, price rules/discounts, stock reservation on order
  creation, picklists/packing, returns/refunds. Credit-limit enforcement was
  not found in official pages checked.
  ([Order Management](https://ofbiz.apache.org/order-management.html))
- **R2R.** GL/AR/AP with automatic postings from receipts, shipments,
  invoices, payments and counts; financial-account reconciliation; tax
  authorities per geography mapped to GL accounts. No BACS, MTD or VAT-100
  boxes found; dimensions/analytics not verified. Historical VAT line-splitting
  defects are on record (current state unverified).
  ([Accounting](https://ofbiz.apache.org/accounting.html))
- **Borrow:** ATP vs on-hand duality (Warehouse 2's inventory-position
  calculation in feature 18 is the equivalent); tax-authority→GL-account
  determination pattern; MRP proposal → requisition → PO chain. Treat its
  CVE/maintenance profile as the cautionary tale for framework-age risk.

### iDempiere (brief)

GPLv2, Java/OSGi on PostgreSQL/Oracle, annual LTS (v13 Mar 2026). Its
Accounting Schema bundles costing method, currency and fiscal calendar, with
costing defaulted at schema level and overridable per product category
subject to a material-movement conflict check, and postings generated
against GL/default accounts — formally the tidiest costing/posting model in
this set, and a useful contrast document for 06A. But localisation is DIY
(country chart and tax rates are supplied by the adopter; the example chart
is US), and no UK VAT return, BACS, or Warehouse 2-style three-way/GRNI
evidence was found in this quick pass.
([Accounting Schema](https://wiki.idempiere.org/en/Template:Accounting_Schema_(Window_ID-125_V1.0.0),
[localisation](https://docs.idempiere.org/docs/translation-localization/roll-out-a-language))

## Cross-candidate findings

1. **UK Record-to-Report is a universal gap — this is the deciding factor.**
   No candidate was verified with all of: VAT return boxes 1–9, MTD
   submission, and BACS Standard 18 generation in its free edition. Odoo is
   closest (Community `l10n_uk` chart/taxes; MTD reports and BACS appear
   Enterprise-gated — inferred, see Odoo section). Everyone else offers
   SEPA, CAMT, DATEV or EBICS machinery — real engineering aimed at the
   wrong localisation. Warehouse 2 must build its UK R2R specifics
   regardless of base; adopting a candidate does not remove that work, it
   only adds migration work before it.
2. **Costing defaults differ in kind, not just degree.** Warehouse 2 fixes
   one global WAC blended at receipt (DEC-02). ERPNext makes valuation a
   per-item choice with FIFO default; Odoo sets method per product category;
   Tryton is per product with FIFO as an optional module; Dolibarr uses
   weighted average price with configurable stock-decrease timing. Each
   candidate's Moving Average/AVCO/Average is close in spirit, but adopting
   one means re-deciding DEC-02 and revaluing history, not just flipping a
   setting.
3. **Three-way match and GRNI/PPV exist only in partial analogue.** ERPNext
   (SRBNB + receipt-required setting) and Odoo (received-quantity bill
   control + Price Difference Account) are genuine analogues. Axelor's
   cut-off batch and OFBiz's shipment invoicing are adjacent mechanisms.
   Dolibarr matching is a third-party module; Tryton and metasfresh postings
   were not verified to Warehouse 2's stored line-level tolerance + PPV
   journal shape. Warehouse 2's rule — variance flagged, not blocked, with
   invoiced quantity capped at received — is stricter than any default found.
4. **Planned POs: one exact match, several blurs.** ERPNext Material Request
   is Warehouse 2's separate planned aggregate in all but name. Tryton order
   points generate purchase *requests*. Odoo reordering rules and metasfresh
   product planning create POs directly, and Dolibarr's replenishment wizard
   prepares POs — all blur the planned/actual line ADR-0008 draws.
5. **Append-only lineage is Warehouse 2's alone.** No candidate was verified
   to enforce commit-on-entry documents with immutable line-level source
   stamps. ERPNext's immutable ledger (cancel = reversal rows) is closest;
   Odoo and Tryton documents can return to draft in supported configurations;
   Dolibarr documents are editable until validated. Adopting any candidate
   means giving up X-27/ADR-0013 or rebuilding it.
6. **Account determination styles are all different from 06A.** Warehouse 2's
   single visible rule table (product → category → warehouse → company,
   company clearing accounts, simulation screen) has no equivalent found:
   ERPNext uses layered defaults with a warehouse chain for stock accounts;
   Odoo uses category accounts plus fiscal-position remapping; Tryton uses
   product accounting categories with no warehouse step evidenced; Dolibarr
   scatters defaults and bindings; iDempiere bundles determination into the
   accounting schema. Axelor's analytic distribution is the closest analogue
   for Warehouse 2's *dimensions* (feature 06D), which is separate from
   determination.
7. **Document charges by weight/volume: Odoo already matches the basis.**
   Odoo landed-cost splits include By Weight and By Volume natively; ERPNext
   shipping rules handle net weight but its landed voucher does not split by
   weight/volume in core; Tryton has carrier price-by-weight; metasfresh has
   flat shipping as a charge line. The treatments still differ: Warehouse 2
   snapshots flat/weight/volume charges and *expenses* purchase charges
   (ADR-0014, no landed cost in v1), while Odoo capitalises landed costs into
   valuation. Same basis, opposite posting policy.
8. **Credit control is where competitors are genuinely instructive.**
   Tryton's exposure includes confirmed-but-uninvoiced sales;
   metasfresh has an explicit credit-status taxonomy; ERPNext makes the
   check point configurable with a bypass. Warehouse 2 already has a single
   exposure calculation checked at acknowledgement with hold/override
   (features 15/17/25); the one item worth a design check is Tryton's
   inclusion rule (see Implications). Odoo core credit-limit *enforcement* (as opposed
   to the field) was not evidenced.
9. **Every candidate overshoots Warehouse 2's v1 scope.** Manufacturing,
   multi-company, multi-currency, HR, CRM and e-commerce are core selling
   points elsewhere and explicit non-goals here (X-01 single GBP company;
   no manufacturing domain in the canonical model). "More features" is
   therefore not evidence of closer fit — much of the extra surface would be
   dead weight or new risk.
10. **Licence risk runs opposite to code age.** Cleanest paper licence:
    OFBiz (Apache-2.0, no split found) — but the oldest, slowest-moving
    codebase. Single-edition copyleft with no gate: ERPNext, Dolibarr,
    Tryton (GPLv3 family). LGPL-plus-proprietary layering with drift risk:
    Odoo. Network-copyleft plus an unenumerated open-core split: Axelor
    (AGPLv3). GPLv2 with an opaque release channel: metasfresh; GPLv2 with
    DIY localisation: iDempiere. For Warehouse 2's purposes — using ideas,
    not code — licence mainly matters as a constraint on *code* reuse and as
    a longevity signal (who can gate the parts you depend on).

## Implications for Warehouse 2

**Recommendation: continue the greenfield build; adopt nothing; borrow
selectively.** This follows from the functional-fit brief the user chose.
The stack decision (Python/FastAPI/PostgreSQL/React) is already recorded and
not reopened here, and with features 01–22 and most follow-on slices built,
the remaining work (23 data load, 26 budgets, 48 assistant slice 2, go-live)
is smaller than any migration to a candidate whose UK R2R core would still
have to be built.

Specific, bounded follow-ups this research supports — each needs its own
rule/ADR process before building; none is authorised by this review:

| Idea | Source | Warehouse 2 relevance |
|---|---|---|
| Check whether credit exposure should include confirmed-but-uninvoiced sales | Tryton `sale_credit_limit` | Compare against the single exposure calculation behind features 15/17; if it does not already count acknowledged-uninvoiced exposure, raise it as a DEC candidate — do not assume a bug |
| FEFO by removal date (expiry minus lead days), distinct from FIFO arrival order | Odoo removal strategies | Feature 08 is FEFO/FIFO per product (DEC-04); a removal-date variant is a possible later refinement for expiry-tracked lots, not a v1 gap |
| "Should Be Paid" style gating of vendor bills under received-quantity control | Odoo bill control | Warehouse 2 already stores the match per line and flags variance; a summary payable-hold indicator on the invoice screen is a presentation idea only |
| Analytic percentage distribution on document lines | Odoo analytic; Axelor distribution models | Feature 06D dimensions are flat values captured on lines; percentage distribution is a possible v2 extension if a real allocation case appears |
| ATP vs on-hand as separate displayed quantities | OFBiz; ERPNext projected quantity | Already equivalent: feature 18 inventory position is sellable − allocations + on-order. No action |
| Cut-off accrual batch review for received-not-invoiced stock | Axelor | GRNI already exists (06A/feature 10); an aged-GRNI review report could aid period-end — candidate for feature 21 reporting follow-ups |
| Sales margin visibility | Odoo pricelist margin floors; ERPNext item margin reports (secondary) | Already a known deferral ("sales margin reporting deferred from 21"); this research confirms it is a reporting addition, not a structural gap |

Two honest non-findings: nothing found changes Warehouse 2's known follow-up
list (GRN-reversal un-allocation, cash-flow statement, SMTP, contra set-off);
and no candidate was found whose reporting, import engine, or document
designer exceeds what features 01/21/22/28 already implement in the specific
forms Warehouse 2 requires (whole-file-validated CSV with checksum replay,
read-only reporting role, structured templates with stored PDF snapshots).

## Unverified items (explicit)

- Odoo Enterprise gating of MTD tax reports, BACS files and the
  bank-matching screen: inferred from Odoo's developer how-to, absence of
  `l10n_uk_reports`/`l10n_uk_bacs` in the public Community repo, and
  consistent secondary branch checks — not from a per-feature vendor
  statement. Whether Odoo's ~3-year standard support entitles a self-hosted
  Community deployment was not verified.
- ERPNext "no BACS / no UK VAT return in core": negative result from
  searching official docs; third-party apps exist and their maintenance was
  not verified. Exact credit-limit behaviour (hard block vs warn, at which
  documents) likewise not pinned down in primary docs.
- Tryton per-module licence ("or later"), PostgreSQL support (secondary
  evidence), automatic FEFO selection and QC blocking: not verified.
- Dolibarr add-on quality/counts are vendor figures; third-party module
  pages (matching, FEFO picking, bank import) move quickly — re-check core
  release notes before relying on any gap.
- Axelor: which modules are Community vs Pro/Enterprise is not enumerated on
  public pricing pages; metasfresh: per-module licence split and real
  release channel (tagged releases stop at 5.175 in 2023 while commits
  continue) unverified; OFBiz: current VAT handling and weight-band charges
  rest on dated/wiki evidence; iDempiere findings are a quick pass only.
- Star/fork counts, where quoted by sub-agents, are late-December 2026
  snapshots; push/release dates are from GitHub/project APIs directly.
