# Context: Warehouse 2

Warehouse 2 is a greenfield ERP for multi-location stock control, purchasing, sales and the
financial consequences of those operations. It is a rebuild, not a refactor: the original
Flask application at `C:\Users\msbuk\Documents\warehouse` is reference material only.
Do not port its code or copy its documentation as authority.

## Current status

Features 01–22, 24–28, 30, 38, 40 and 41 are implemented. Feature 48 is in progress (slice 1 provider plumbing built; slice 2 read-only assistant in progress). Feature 23 is in progress (design agreed 2026-12-30; not built); 00 go-live is not started and built last. Status per feature is tracked in
[`plans/warehouse2-erp-core/REQUIREMENTS.md`](plans/warehouse2-erp-core/REQUIREMENTS.md).

- **Done:**
  - **01 Platform foundation** — money/quantity primitives, document numbering, idempotency,
    ETags, audit, outbox, jobs and the shared CSV import engine
    (`backend/app/domains/platform/`).
  - **02 Frontend shell and generated client** — React SPA shell, four themes (light, dark and
    a colour-blind version of each) with comfy and compact spacing (ADR-0050), navigation
    and the typed client generated from the OpenAPI contract (`frontend/`).
  - **03 Identity, permissions and approvals** — users, roles and explicit grants, sessions,
    MFA, re-authentication, break-glass and approval records; role create/update/permission
    saves require `identity:roles:manage` and an authenticated non-break-glass session but
    no fresh re-authentication, while user admin, grants, MFA reset and other
    privileged actions keep re-authentication; approval decisions likewise need no
    fresh re-authentication (issue 153), though a below-threshold approval request
    made under the threshold override still does; display preferences accept theme
    `standard` or `colour-blind`, mode `light` or `dark`, and density `comfy` or `compact`, or NULL;
    migration `20261227_0058` maps COBALT and PETROL to `standard`. The earlier MERIDIAN,
    AS/400, Classic, Nord, Gruvbox and Solarized themes remain removed
    (`backend/app/domains/identity/`; screens under `frontend/src/features/auth/` and
    `frontend/src/features/identity/`).
  - **04 Product, UoM and warehouse master** — products with category/type masters, units of
    measure, warehouses and locations (`backend/app/domains/catalog/` and
    `backend/app/domains/warehouse/`; screens under `frontend/src/features/master-data/`).
  - **27 Attachments and document files** — one content-addressed, permissioned file store
    (`backend/app/domains/platform/attachments/`), shared panel and Files search screen
    (`frontend/src/features/attachments/`). Record-existence checks are wired per type as
    each owning feature lands.
  - **05 Supplier and customer master** — suppliers/customers/groups/payment terms
    (`backend/app/domains/partners/`), encrypted permissioned bank details, master-data
    screens for all four.
  - **06 Ledger core** — chart of accounts with seeded system accounts, posted-and-reversible
    journals, fiscal calendar with AR/AP cutoffs and year-end close, VAT setup, CSV journal
    import (`backend/app/domains/finance/ledger/`; screens under `frontend/src/features/ledger/`).
  - **06A GL account determination** — central rule table resolving every posting role to an
    account (product → category → warehouse → company default), visible posting-account
    panels on master records, rule maintenance + simulate screens, company clearing-account
    settings (`backend/app/domains/finance/ledger/determination.py`).
  - **06B Journal templates and recurring journals** — reusable template lines, monthly/
    quarterly/annual schedules producing reviewable suggestions, scheduled automatic
    reversals with exception handling on the workbench.
  - **06C Document charges** — charge definitions (flat/weight/volume, ORDER vs
    fulfilment applies-per), one calculation service, document-charge snapshot mixin, and
    the `charge_definition` determination dimension
    (`backend/app/domains/charges/`; screens under `frontend/src/features/charges/`).
  - **06D Accounting dimensions** — generic dimension/value registry, resolution order with
    sources, master defaults, journal-line capture with required-dimension enforcement
    (`backend/app/domains/finance/dimensions/`; Finance → Dimensions).
  - **07 Stock engine** — balances and append-only stock log, one posting service for
    IN/OUT/MOVE/ADJUST/transfers under row locks, global WAC blended at receipt, negative
    stock only via the product/warehouse policy (warehouse total never negative),
    reserve/release allocation primitive, adjustment journals via account determination;
    stock-document responses resolve dimension maps to codes/names and source lineage to
    `source_document_number`
    (`backend/app/domains/inventory/stock/`; screens under `frontend/src/features/inventory/`).
  - **08 Lots, serials and traceability** — lot master unique per product with
    per-location lot balances (ADR-0032), serial rows never reused, FEFO/FIFO
    consumption per product policy, expired/QC-held lots blocked from issue
    without an audited supervisor override, every movement updating both
    balances together (ADR-0033), traceability (receipt documents → movements)
    and reconciliation reporting; stock movement screens carry conditional
    lot/serial/expiry fields for tracked products
    (`backend/app/domains/inventory/lots/`; screens under
    `frontend/src/features/inventory/`).
  - **14 Customer pricing** — unified price-list hierarchy (general lists and one
    customer-specific structure per customer) with effective ranges, product base
    prices and quantity breaks, scoped discounts, customer-group default general list,
    one strict resolution service and preview
    (`backend/app/domains/sales/pricing/`; screens under `frontend/src/features/pricing/`;
    migration `20261217_0048`, feature 31 frontend follow-up pending).
  - **09 Purchase orders** — PO header/lines/charges with snapshotted lines (discount %,
    per-line expected dates, VAT, dimensions) and server-computed totals; Planned (10) is an
    editable work-in-progress that may be incomplete, Entered (20) and Confirmed (30) are
    strictly validated and fully editable (confirmed keeps status 30); confirm to the supplier
    needs no approval and sends no email (record + print only); cancel needs a reason;
    line- and order-level close-short is built in the backend (screens arrive with receiving);
    `on_order_qty` is added at confirm and requires an existing product/warehouse link;
    list screen carries server KPI tiles, received % and CSV export; attachments checker wired
    (`backend/app/domains/purchasing/orders/`; screens under
    `frontend/src/features/purchasing/`).
  - **10 Goods receipt and discrepancies** — GRN posting against confirmed/
    partially received POs in one transaction (GRN + stock IN through the
    stock engine incl. lots/serials + GRNI journal via 06A + PO received
    counters/status 30→40→50 via the PO write path + audit/outbox);
    over-receipt within configurable tolerance (company settings, default 0)
    posts normally, outside posts with a `ReceivingDiscrepancy`; receipt cost
    from the PO line unless a recorded cost raises a price discrepancy;
    receipt-level charges recalculated and stored unposted; reversal reverses
    stock, GRNI and PO progress. Screens: GRN entry from a PO, receipts
    list/detail with reverse, discrepancy list, PO receiving progress
    (`backend/app/domains/purchasing/receiving/`; screens under
    `frontend/src/features/purchasing/`).
  - **11 Purchase invoices and three-way match** — supplier invoice recording
    against received POs in one transaction (duplicate per-supplier reference
    rejected, voided references reissuable; cumulative invoiced qty tracked on
    PO lines via the PO write path and capped at received for stock lines;
    three-way match stored per line/overall with price variance flagged not
    blocked against a configurable tolerance, default 0; journal Dr GRNI /
    Dr VAT Input / Dr-Cr PPV / Cr AP for stock lines with Inventory never
    debited again, Dr Purchase Expense for non-stock lines invoiced from
    Confirmed; document date preserved as tax point with accounting date and
    late flag from the fiscal calendar AP cutoff; order-level charges copied
    once and receipt-level charges copied from goods receipts, overrides need
    a reason and post to expense; void reverses the journal and invoiced
    progress). Screens: invoice entry from a PO with GRN-line picker and
    match/variance hints, list/detail with match panel and dates/late flag,
    PO invoicing progress (`backend/app/domains/purchasing/invoices/`;
    screens under `frontend/src/features/purchasing/`). Known gap: no seeded
    PURCHASE_EXPENSE/FREIGHT_IN determination defaults yet (admin-configured).
  - **15 Sales orders, credit and acknowledgment** — sales orders built in a
    parallel worktree and merged (migration chained after 11): planned/entered
    lifecycle mirroring POs, active-customer/warehouse/line/price/VAT
    validation, frozen line snapshots incl. sales-UoM conversion, server
    totals with shared header charges, accounting dimensions with
    override-reason, required-date default from `sales_leadtime_days` (new
    setting, default 5); acknowledgment in one transaction checking the single
    credit-exposure calculation behind a port (stub invoice/credit side until
    17; over-limit blocks unless warn-only or permissioned override with
    reason) and customer hold, triggering allocation for stock lines only
    through a port (real allocation since feature 16; shortfalls never block). Screens: list with
    KPIs, form/acknowledged view with credit panel, hold indicator and
    hold/unhold, line fulfilment states, shared charges panel
    (`backend/app/domains/sales/orders/`; screens under
    `frontend/src/features/sales/`). The acknowledgement PDF is generated by
    the documents module (feature 28) from a button on the order screen.
  - **12 Supplier payments, purchase returns and performance** —
    built in parallel with 16 and merged first: the shared `Payment`/
    `PaymentAllocation`/`PartyCredit` aggregate (feature 17 reuses it for AR
    receipts; `PAYMENT`/`SUPPLIER` now, `RECEIPT`/`CUSTOMER` reserved) as the
    only payment write path — allocations bounded by payment amount and open
    invoice balance, excess only as explicit prepayment held as supplier
    credit, credit settling invoices only when allocated to them (DEC-16/17),
    invoice PAID/PARTIALLY_PAID derived from allocations, reversal reopens
    invoices and cascades credits; bank GL resolved through a new 06A `BANK`
    role (seeded to the system bank account until feature 13 scopes it per
    bank account); purchase returns issue stock through the stock engine with
    a linked debit note (Dr AP, Cr Inventory at receipt cost, VAT Input, PPV
    difference per R2R-48) under the AP cutoff with late flag; supplier
    performance derived read-only (fill/on-time/price-variance/return rates).
    Invoice void is now guarded against live payment allocations. Screens:
    payment entry/allocation workbench, payments list/detail with reverse,
    supplier credits with apply flow, purchase-return entry/list/detail with
    debit-note view, derived performance panel on the supplier screen
    (`backend/app/domains/finance/payments/` and
    `backend/app/domains/purchasing/returns/`; screens under
    `frontend/src/features/purchasing/`).
  - **16 Allocation, picking, packing and shipping** — built in a parallel
    worktree and merged (migration chained after 12): allocation as the real
    adapter behind feature 15's port (reservations only, no stock-log rows;
    default location first, then zone/rack/shelf split; FEFO/FIFO lots and
    specific serials; expired/QC lots never allocated — the feature-08
    sellability limit is fixed here; sales-UoM conversion; derived line
    allocation state; cancel releases allocations); shipments per warehouse
    with partial/short picks (actual qty + reason, unfulfilled allocation
    released), packages with weights/dimensions, dispatch posting Stock OUT
    plus one COGS journal per shipment at WAC through 06A (shipment-level
    charges recalculated and stored with no GL), invoiceable only when
    dispatched, order 40→60 only when every stock line is dispatched;
    backorders auto-allocate on goods receipt by required date then order
    date; real package-label PDF assembler wired. Known limit: reversing a
    GRN does not yet un-allocate auto-allocations made by that receipt.
    Screens: allocation worklist/detail with shortfall quantities, shipment
    list/detail with pick list, pack station, dispatch form, COGS journal and
    package-label download (`backend/app/domains/sales/fulfilment/`; screens
    under `frontend/src/features/fulfilment/`).
  - **17 Sales invoices, receipts, credit notes and returns** — the sell-side
    money loop: sales invoices issued from dispatched shipments (and
    acknowledged non-stock lines) in one transaction (AR date must be
    document date, prior-period rejected; quantity_invoiced tracked in sales
    and stock units preventing over-invoice; order charge copied once and
    shipment charges copied from feature 16, both to charge income; Dr AR /
    Cr Revenue / Cr VAT Output with the customer AR control account
    snapshotted; COGS never re-posted); balance/status derived in one place
    from receipt allocations, credit-note applications and write-offs;
    customer receipts reuse feature 12's shared payment aggregate
    (`RECEIPT`/`CUSTOMER`, Dr Bank / Cr AR grouped by control account,
    excess held as customer credit); credit notes on the same aggregate
    apply to the original invoice first, excess to unapplied customer
    credit; write-offs post Dr Write-Off Expense / Cr AR (new seeded
    WRITE_OFF account 5620) with a reconciling allocation and mandatory
    reason, no VAT relief; RMA returns pair a Stock IN (restock at the
    COGS cost snapshotted at dispatch, quarantine, or scrap) with a linked
    credit note, completing only when both parts are recorded (non-stocked
    RMA lines complete on credit alone); the real `CreditExposurePort`
    adapter now feeds feature 15's single credit calculation; AR aging
    groups open balances by snapshotted control account. Customer credit can
    also be applied across open customer invoices oldest-first (document date
    then invoice number) via
    `POST /api/v1/party-credits/{id}/apply-oldest-first` (DEC-17). Screens:
    invoice-from-shipment/SO entry, invoice/credit-note detail with
    journal and AR account, customer receipts workbench, customer credits,
    RMA flow, write-off dialog, AR aging (`backend/app/domains/sales/invoices/`;
    screens under `frontend/src/features/sales-invoicing/`).
  - **13 Bank accounts and reconciliation** — company bank accounts linked to
    GL accounts (numbers encrypted at rest, masked, audited reveal), party
    default company bank accounts feeding the payment/receipt picker with
    generic-`BANK` fallback (R2R-30, ADR-0047), idempotent fixed-template
    statement CSV import with line-level dedupe (R2R-35), and per-bank +
    as-at-date reconciliation sessions matching journal lines exact → fuzzy
    (±0.01/±3 days) → manual with derived reconciled state and immutable
    finalised sessions (R2R-36); charges/interest post from the rec screen by
    kind to the seeded 5720/4160 roles or are excluded with a reason (R2R-37)
    (`backend/app/domains/finance/banking/`; screens under
    `frontend/src/features/banking/`).
  - **18 Forecasting and reorder suggestions** — one live forecast row per
    product + warehouse + calendar period (manual entry/import,
    source-labelled, audited edits), reorder policy columns on
    `product_warehouse` (manual reorder point or calculated from forecast
    demand, safety ≤ reorder point enforced, mode switches audited,
    unavailable derivations flagged never substituted), one inventory-position
    calculation (`sellable − ACTIVE allocations + stored on-order`, with
    committed/backordered derived), on-demand persistent suggestions with
    `OPEN`/`SUPPRESSED` reasons (planned-PO check behind a port for feature
    19) recording every input, and forecast accuracy vs dispatched shipments
    (`backend/app/domains/planning/`; screens under
    `frontend/src/features/planning/`).
  - **19 Planned purchase orders and release** — separate P2I aggregate
    (`DRAFT → APPROVED → ORDERED`, approval as a separate feature-03 record
    with screen buttons plus lazy sync, auto-approve below threshold), bulk
    conversion of feature-18 suggestions into grouped DRAFTs (`CONVERTED`
    plus source links), the real planned-PO suppression wired into suggestion
    generation, and idempotent transactional release creating exactly one PO
    at `20 Entered` with line-level source stamps preserved through later PO
    edits; `on_order` still moves only at confirm
    (`backend/app/domains/planning/`; screens under
    `frontend/src/features/planning/`).
  - **20 Stock counts** — single-warehouse count sessions
    (`DRAFT → COUNTING → SUBMITTED → APPROVED → POSTED`) with immutable
    snapshots, blind counting for counters (snapshot hidden until submit or
    approvers), gross-variance approval with counter-level segregation of
    duties, expected quantities recomputed per line as of `counted_at` so
    interim movements survive posting, and one WAC-valued ADJUST document per
    warehouse through the stock engine to the seeded Inventory / Stock
    Adjustment Expense accounts (5190)
    (`backend/app/domains/inventory/counts/`; screens under
    `frontend/src/features/counts/`).
  - **21 Reporting and dashboard** — read-only posted-records reporting:
    trial balance (incl. post-closing variant), P&L and balance sheet with
    prior-year comparatives and DIM-07 dimension grouping (closing entries
    excluded by default), aged AR/AP by due-date buckets reconciling to the
    control accounts, current-dated inventory valuation with the negative
    subtotal called out, VAT return (boxes 1–9, credit notes in the issue
    period, opening items excluded, CSV export only — no HMRC submission),
    stock position, PO/SO status, supplier performance list, sales/purchase
    analysis (revenue; margin deferred), dormant stock, a real-data KPI
    dashboard, and audited asynchronous CSV export jobs with 7-day expiry;
    published `reporting_*` SQL views (`docs/reporting-views.md`) are
    feature 22's input (`backend/app/domains/reporting/`; screens under
    `frontend/src/features/reporting/`). Migration `20261217_0047` added four
    document process cubes (sales order, purchase order, goods receipt and
    shipment lines, each LINE ∪ CHARGE).
  - **22 Query report writer** — a specialist read-only tool for the seeded
    Reporting role (unassigned, MFA-required, exactly
    `reports:query:view/run/save/manage`; administrators and break-glass
    excluded from seed sync). Visual builder (one approved view per query:
    fields, group-by + aggregates, filters, sort, bound values) and raw
    `SELECT`/`WITH` mode (hand-rolled single-statement checker, no comments,
    approved views only) both execute on a fresh connection under the
    dedicated `warehouse2_reporting` database role (`default_transaction_read_only`,
    statement timeout, 1,000 default / 5,000 max rows, 30 s; gracefully
    disabled when `WAREHOUSE2_REPORTING_DATABASE_URL` is unset). Every
    attempt including blocked/timeout is history + audited without rows;
    owner-private saved queries with manage-gated sharing; CSV export
    re-runs in the feature-21 worker job; runs in
    `backend/app/domains/reporting/querywriter*.py`, screens under
    `frontend/src/features/query-writer/`, role SQL in
    `docs/reporting-role.sql`. Reporting views were enriched with
    business-readable codes/names in migration `20261217_0046` (QRY-09); the
    query schema marks key columns (`is_key`) so the visual builder hides IDs
    by default. Migration `20261217_0047` added four document cubes (sales
    order, purchase order, goods receipt, shipment lines) to the approved
    view list; three generated master-data views followed (feature 40, 14 total).
  - **24 Payment runs** — one bank account + run date per run; proposals net
    invoice balances − debit notes − held supplier credits (debit notes and
    credits consumed as allocations at confirm, so invoices settle fully),
    every exclusion reported with a reason, reasoned adjustments, and
    synchronous confirmation (re-authentication) posting one stamped payment
    per supplier through the feature-12 aggregate, generating the validated
    BACS Standard 18 file (80-char labels / 106-char payment+contra records)
    and per-supplier remittance PDFs in the same transaction
    (`backend/app/domains/finance/paymentruns/`; screens under
    `frontend/src/features/payment-runs/`).
  - **25 Customer statements and credit control** — dated-reconstruction
    statements (opening + posted movements = closing, re-issues versioned,
    stored PDFs, worker-rendered async runs), one-active global reminder
    policy with worker-generated suggestions that only send on reviewed
    release (download/print delivery in v1 — SMTP deferred), invoice
    disputes, promises to pay, and the existing reasoned credit-hold command
    as the only hold path (`backend/app/domains/finance/creditcontrol/`;
    screens under `frontend/src/features/credit-control/`).
  - **28 Document designer** — company-level profile (name, address, VAT number, contact,
    PNG/JPG logo) in Settings, plus structured block templates per document type (page
    header/footer, document header/footer, pre-grid, grid, post-grid) with per-element
    font/size/alignment and per-field formats; drag-to-reorder canvas with sample and
    real-record preview; browser print page and server ReportLab PDF from the same blocks;
    PO PDFs stored on the order; putaway labels printable from the location screen;
    templates may carry a supplier/customer party default over the doctype default;
    the package label renders real shipment/package data (wired at feature 16)
    and the sales order acknowledgement renders the real order, with each PDF
    stored on it
    (`backend/app/domains/documents/`; screens under `frontend/src/features/documents/`).
  - **40 Record inspector and field catalogue** — customers, suppliers, products,
    sales orders, purchase orders and sales invoices declare every stored field
    once, with its label, kind, sensitivity and permission (`field_catalogue.py`
    beside each model, listed in `backend/app/domains/reporting/record_types.py`).
    **Adding a column to one of these models means declaring it there**, or the
    tests fail (INS-05, ADR-0051). `reporting_customers`, `reporting_suppliers`
    and `reporting_products` are generated from it: an Open field also needs a
    migration written by `python -m app.domains.reporting.view_builder` (INS-07).
    Documents have no generated view (ADR-0052); their hand-written line views carry
    part of the header.
    `reporting_sales_invoice_lines` also links each row to its order and shipment.
    `GET /api/v1/inspector/{record_type}/{record_id}` returns a record's fields
    and the counts of its related records, which `/related/{relation}` lists in
    pages; both come from the same declaration (INS-01, INS-03 to INS-05).
    `inspector_enabled` in the display preferences is each user's own switch, off
    by default (INS-02). The User profile page shows the switch to reporting
    users, and `frontend/src/features/inspector/` holds the edge tab and panel,
    loaded only while it is on. `inspector.tsx` reads the record from the route's
    parameters. Its Query popup shares `use-query-run.ts` and the results with
    Query Writer, so both run and export the same way (INS-06). Views are offered
    by the name of their ID column (`query-views.ts`).
  - **30 Bulk sales-chain actions** — multi-select bulk actions on the sales order
    list, allocation worklist and shipment list: acknowledge, allocate and create
    shipments for sales orders; dispatch with shared carrier/tracking/date and
    create one invoice per dispatched shipment (shared document date, remaining
    invoiceable quantities including non-stock lines) for shipments. Each selected
    document runs through the owning named command in its own savepoint with
    per-document results (partial success, X-36), idempotency and per-row audit;
    no bulk credit override, credit notes/receipts out of scope
    (`backend/app/domains/sales/bulk*.py`; plan
    `plans/warehouse2-erp-core/features/30 - bulk sales-chain actions.md`).
  - **41 Supplier items, delivery terms and goods-in instructions** — supplier item
    master (supplier, product, part number, agreed price in GBP with its own edit
    permission, lead time, MOQ/multiple, own Incoterms override), seeded Incoterms
    master, goods-in instructions on the warehouse, purchase price hierarchy with
    recorded price source, and copying/printing supplier part number, delivery terms
    and goods-in text on purchase orders (slices 1–6 built; migrations `0068`,
    `0070`–`0073`; backend `backend/app/domains/catalog/` supplier item,
    `backend/app/domains/partners/incoterms.py`, `backend/app/domains/warehouse/`
    goods-in fields; screens under `frontend/src/features/supplier-items/` and
    `frontend/src/features/partners/delivery-terms-page.tsx`).
  - **38 Modern interface, themes and custom labels — all three stages built**
    — four themes (standard and colour-blind, light and dark), comfy/compact spacing,
    plain wording on every screen with `frontend/scripts/plain-wording.mjs --check`,
    user menu and User profile page. Stage 2: `label_language`
    and `label_text` hold a company's own on-screen text by language and key, with
    `app_user.language` and the `labels:manage` permission; the server resolves company
    text, shipped translations and English. Every screen
    uses labels, and administrators reword or translate them at `/system/labels`
    (`backend/app/domains/labels/`, `frontend/src/lib/labels.ts`; ADR-0054).
    XLIFF 1.2 files go out to translators from the same screen and come back checked.
    Labels can be filtered by screen, area and type (issue 184); `npm run labels` keeps
    `backend/app/domains/labels/screens.json` in step with the code.
  - Alembic head is `20261230_0080` (latest: 0080 import document results, 0079 data-load sessions, 0078 budgets, 0077 company settings, 0076 low-stock reporting view, 0075 assistant provider plumbing, 0074 custom labels; 0068–0073 supplier
    items, invoice order links, delivery terms/goods-in, purchase price source and
    printed supplier details; earlier examples: 0064 inspector setting, 0058 replaces
    COBALT and PETROL with `standard` and `colour-blind`, 0053 adds `app_user.density`,
    0048 unified the price-list hierarchy for feature 31, 0047 added the reporting
    document cubes), permission catalogue `2026-12-30.23`; the read-only reporting login
    `warehouse2_reporting` exists on the dev database (grants applied per
    `docs/reporting-role.sql` plus SELECT on the four 0047 views; DSN in
    `WAREHOUSE2_REPORTING_DATABASE_URL`).
- **Next:** remaining before go-live: 23 (data load tool; design agreed
  2026-12-30, not built) and 48 slice 2 (read-only AI assistant;
  slice 1 provider plumbing is built); 00 go-live remains last. Feature 48 design was grilled and decided on
  2026-12-29 (`plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md`;
  research in `docs/03-integrations/chatbot/llm-agent-best-practices.md`). All decision
  gates (DEC-01…DEC-33) are now recorded (ADR-0032…0045 closed the remaining ones,
  ADR-0047 covers bank GL sourcing); build order is set by feature dependencies alone.
  Follow-ups remain: GRN-reversal un-allocation (feature 16 limit), sales margin
  reporting and the cash-flow statement (deferred from 21), SMTP email delivery
  (deferred from 25), and contra set-off (feature 29, deferred to v2).
- **Canonical requirements:** [`docs/00-domain/ERP_DOMAIN_MODEL.md`](docs/00-domain/ERP_DOMAIN_MODEL.md).
- **Entry point:** [`docs/README.md`](docs/README.md).
- **Backend:** [`backend/`](backend/) — FastAPI app with the platform, identity, catalog and
  warehouse domains above.
- **Reviews and rationale:** [`docs/02-reviews/`](docs/02-reviews/).
- **Architecture decisions:** [`docs/adr/`](docs/adr/) — GL built in-house (ADR-0004); new database from the canonical model, existing `warehouse` DB reference only (ADR-0005); shared order status codes and confirmation semantics (ADR-0006); event documents commit on entry (ADR-0007); planned POs stay separate from purchase orders (ADR-0008); permissioned read-only query builder for the reporting role (ADR-0009); central GL account determination with visible accounts (ADR-0010); fiscal calendar and AR/AP/cash cutoffs (ADR-0011); journal templates and recurring journals with scheduled reversal (ADR-0012); document lineage with line-level source references and a derived chain view (ADR-0013); document charges with flat/weight/volume basis and no landed cost in v1 (ADR-0014); opening balances through one cutover path with control-account reconciliation (ADR-0015); bulk data load through one shared CSV engine with load sessions, whole-file validation, mass change and audited transactional batches (ADR-0016, amended 2026-12-30); payment runs that propose, review and confirm supplier payments through the shared payment aggregate (ADR-0017); customer statements and credit control with reviewed reminders, disputes, promises and holds (ADR-0018); a generic accounting-dimension registry captured on journal and document lines (ADR-0019); versioned budgets by account, period and dimension with budget-vs-actual (ADR-0020); VAT return export for the accountant or bridging software, with no direct HMRC submission in v1 (ADR-0021); sales invoice write-offs as a journal from AR to the company write-off account, reconciled to the invoice by an allocation (ADR-0022); attachment files in one content-addressed store linked to allowlisted documents (ADR-0023); product master legacy parity, with category/type masters and three-decimal weights (ADR-0024); decimal quantities governed by UoM precision and the multiple-role segregation-of-duties model (ADR-0025); one default price list per customer group with an order-header override (ADR-0026); negative stock disallowed by default with a per product/warehouse override on Stock OUT only (ADR-0027); a single global product WAC in v1 (ADR-0028); approval thresholds as per-document-type configuration seeded at zero (ADR-0029); credit limits blocking confirmation by default with a permissioned override (ADR-0030); VAT default priority of product before partner (ADR-0031); a lot number unique per product, with one lot able to split across locations on per-location lot balances (ADR-0032); inventory and lot balances always decremented together (ADR-0033); over-receipts accepted and flagged as discrepancies outside a configurable tolerance (ADR-0034); safety stock held once, inside the reorder point (ADR-0035); forecasts unique per product + warehouse + period (ADR-0036); stock counts posting adjustments only after approval (ADR-0037); sales invoicing per shipment with invoiced quantity tracked per line (ADR-0038); orders closing operationally once shipped and invoiced, payment tracked separately (ADR-0039); overpayments held as unapplied party credit (ADR-0040); payments and credits settling invoices only when reconciled to them, credit held on account until then (ADR-0041); returns flagged per line as stocked (with disposition) or non-stocked RMA credit-only on evidence (ADR-0042); purchase price variance posted to PPV rather than capitalised into stock (ADR-0043); invoice date as the VAT tax point in v1 (ADR-0044); GBP only in v1 with currency fields reserved (ADR-0045); dimension `required_for` is applicability scope and never blocks posting (ADR-0046, supersedes DIM-03); the selected bank account is the payment GL source with party defaults and generic fallback, encrypted masked account numbers with audited reveal, and seeded charge/interest-income roles (ADR-0047). All DEC-01…DEC-33 decisions are now recorded — no decision gates remain open.
- **Superseded material:** [`docs/99-archive/`](docs/99-archive/) — provenance only.

Do not scaffold a domain slice until its rules and any dependent `DECISION` items are agreed.

## Decided technology

| Layer | Choice |
|---|---|
| Language | Python 3.12+ |
| Web framework | FastAPI (Flask is being replaced; Django is explicitly not used) |
| Validation / settings | Pydantic v2 |
| ORM / migrations | SQLAlchemy 2.0 typed, sync sessions; Alembic |
| Database driver | psycopg 3 |
| Database | PostgreSQL 17+ native on the development machine; new database from the canonical model; existing `warehouse` DB is reference only (ADR-0005); **no Docker in development** |
| General ledger | Built in-house within R2R (ADR-0004) |
| Frontend | React + TypeScript + Vite SPA |
| Routing / data | TanStack Router and TanStack Query |
| Forms / validation | React Hook Form + Zod |
| Tables | AG Grid or TanStack Table (decide per screen) |
| Styling / components | Tailwind CSS + shadcn/ui |
| API client | Generated from the OpenAPI contract (Orval or openapi-typescript) |
| API style | API-first, `/api/v1`, command endpoints, idempotency keys, ETags, `202 + /jobs` for long work, transactional outbox |

The full rationale is in
[`docs/02-reviews/2026-12-05-technology-decision.md`](docs/02-reviews/2026-12-05-technology-decision.md)
and [`docs/02-reviews/2026-12-05-api-first-approach.md`](docs/02-reviews/2026-12-05-api-first-approach.md).

## v1 scope

Single company, GBP only, no FX. Inventory, purchasing, sales and their financial
consequences. No payroll, fixed assets, manufacturing/MRP, multi-company, e-commerce or
offline mode. The detailed boundary is in
[`docs/01-requirements/README.md`](docs/01-requirements/README.md).

The general ledger is built in-house within R2R (ADR-0004). The new database is built from
the canonical model; the existing `warehouse` database is reference only (ADR-0005).

## Vocabulary and non-negotiables

Use the model's terms; do not invent synonyms.

- **Record to Report (R2R)** is the financial domain. “Report to Report” was a misnomer
  (DEC-01).
- **WAC is calculated at goods receipt** at PO cost. The purchase invoice clears GRNI and
  posts price variance; it does not re-blend WAC (DEC-02).
- **COGS posts at shipment**, revenue at invoice issue (DEC-03).
- **FEFO** for expiry-tracked lots, **FIFO** otherwise, configurable per product
  (DEC-04).
- **Sellable stock excludes virtual locations** such as damaged, QC hold and in-transit
  (DEC-21).
- **No implicit god mode.** Privileged access is explicit, time-bound and audited
  (DEC-26, DEC-27).
- **One aggregate, one write path.** Routes and integrations call use cases; nothing writes
  tables directly (X-12).
- **Order status codes** are shared by purchase and sales orders: `10 Planned`, `20 Entered`,
  `30 Confirmed`/`Acknowledged`, `40–70` document-specific fulfilment, `90 Closed`,
  `99 Cancelled`. `30` means we sent the confirmation; approval is a separate record and
  gates it (X-25, X-26).
- **Every rule ID gets a test.** For example
  `test_O2C_18_credit_limit_blocks_confirmation`.

## Working rules

1. Change the canonical model before changing behaviour. If a rule is missing, add it with an
   ID and a tag.
2. Record architectural decisions as ADRs in [`docs/adr/`](docs/adr/). Do not leave a
   decision only in chat or a review.
3. Reviews are immutable. When a recommendation is adopted, reference it from the model or an
   ADR.
4. Supersede documents; do not delete them. Move them to `docs/99-archive/` and update its
   index.
5. Decimal for money and quantities; no floats across the API boundary.
6. Deny by default; every endpoint declares its permission scope.
