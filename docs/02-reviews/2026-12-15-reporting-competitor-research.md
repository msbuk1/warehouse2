# Competitor research — reporting and dashboards (Feature 21 grounding)

**Date:** 2026-12-15
**Purpose:** Ground Warehouse 2 Feature 21 (reporting + dashboard) in how comparable SME
inventory/ERP products package reporting, from primary sources only.
**Subject spec:** `plans/warehouse2-erp-core/features/21 - reporting and dashboard.md`
(UK SME inventory ERP: GBP, single company, inventory + purchasing + sales + in-house GL).

## Method and verification limits

- Research followed the `research` skill: official vendor help centres/docs/product pages only.
  No secondary blog roundups were needed — every product below had reachable official docs.
- **Fetch note (honest limit):** Xero Central and Brightpearl Help Centre pages returned empty/CSS-error
  bodies on direct fetch in this environment; their content below was verified from the official
  help-centre pages surfaced and quoted by search indexing of those same URLs. Sage (UK KB),
  Unleashed Help Centre and Cin7 Core Help Centre pages were fetched in full.
- Anything found **only on a vendor marketing page** is labelled *(marketing page)*.
- Where public docs are silent, the file says "not verified in public docs" rather than inventing.
- Sage: **Sage Business Cloud Accounting** ("Sage Accounting") is the primary product used.
  One dashboard-widget source is Sage 50 Accounts and is labelled as such where used.

---

## 1. Xero

### 1.1 Financial report catalogue

- **Profit and Loss (Income Statement):** income/expense accounts for a period; cash or accrual basis;
  common preset formats — Budget Variance, Current and previous 3 months, Current financial year by
  month, actual-and-budget by month, Month-to-date comparison (vs previous 3 months), Year-to-date
  comparison (vs previous two years), and a "Compare [tracking category]" format.
  https://central.xero.com/0/article/Profit-and-Loss-New-NZ
  https://central.xero.com/0/article/Profit-and-Loss-New-US
- **Balance Sheet:** assets/liabilities/equity as at a chosen date; "Compare with" past periods in
  days/months/quarters/years; presets Monthly/Quarterly/Yearly comparison (current vs previous two).
  https://central.xero.com/0/article/Balance-Sheet-New
- **Trial Balance:** debit/credit columns, year-to-date by default; a separate "Trial Balance by Date
  Range" report exists in the reports list.
  https://central.xero.com/0/article/Trial-Balance-report-new-version
  https://central.xero.com/0/article/Trial-Balance-by-Date-Range-report
- **Statement of Cash Flows (Direct Method)** and **Business Cash Flow Summary** and **Cash Summary**
  reports all exist; the Business Cash Flow Summary only includes cash-based transactions, sorted into
  four sections by account type.
  https://central.xero.com/0/article/Statement-of-Cash-Flows-New
  https://central.xero.com/0/article/Business-Cashflow-Summary
  https://central.xero.com/0/article/Cash-Summary
- **Budget Variance report** exists as its own report (actual vs budget, favourable/unfavourable
  arrows, switchable budget, incl. tracking-category budgets).
  https://central.xero.com/0/article/Budget-Variance-report
- **Reconciliation Reports pack:** a bundle of Trial Balance, Aged Receivables Summary, Aged Payables
  Summary, Bank Reconciliation Summary (one per bank account), Fixed Asset Reconciliation, General
  Ledger Exceptions and Journal report — reports can be added/removed/reordered and each keeps its own
  dates/options; the pack itself can be saved as a custom report.
  https://central.xero.com/0/article/Reconciliation-Reports-UK
- **No year-end roll-up journal:** Xero states there is no formal year-end close/roll-up; reports are
  real-time from the financial-year start. https://central.xero.com/0/article/Do-a-year-end-in-Xero-US

### 1.2 Comparatives, dimensions, drill-through

- P&L and Balance Sheet both support comparison periods and tracking-category **Filter**; reports can
  also carry a tracking **column** (per tracking category/option) via layout editing, and there is a
  dedicated **Tracking Summary** report.
  https://central.xero.com/0/article/Balance-Sheet-New
  https://central.xero.com/0/article/Add-columns-to-financial-reports
  https://central.xero.com/0/article/Tracking-Summary-Report
- **Drill-through is core:** on the Balance Sheet, clicking a balance drills to the Account
  Transactions report; clicking Current Year Earnings drills to the P&L.
  https://central.xero.com/0/article/Balance-Sheet-New
- Account Summary report shows actual vs budget with Variance and Variance % columns when a budget is
  selected. https://central.xero.com/0/article/Account-Summary-report

### 1.3 Aged receivables / payables

- **Accounts Receivable Aging Summary:** amounts owed per customer and how long outstanding, **as of
  the report date** (a since-paid invoice still shows outstanding on an earlier as-of date);
  configurable number/timeframe of aging periods (displayed by period number or date range);
  age by **Due Date or Invoice Date**; optional credit-limit/available-credit columns; grouping by
  Available Credit, Contact Group, Credit Limit, Total or tracking category.
  Clicking a contact → Receivable Invoice Summary; clicking an amount → Accounts Receivable Aging
  **Detail** report (individual invoices/credit notes/overpayments). Sister reports listed:
  Customer Invoice Activity, Customer Days to Pay Summary.
  https://central.xero.com/0/article/Aged-Receivables-Summary-report-New-US
- Aged Payables Summary/Detail exist symmetrically (listed in the multicurrency report options).
  https://central.xero.com/0/article/About-multicurrency
- Xero asserts aged AR/AP balances match the general ledger at all times.
  https://central.xero.com/0/article/Do-a-year-end-in-Xero-US

### 1.4 VAT (UK)

- **MTD VAT return:** Xero connects to HMRC, pulls HMRC period dates, checks transactions then
  submits; flat-rate variant exists; **bridging-software mode** also exists — import VAT box amounts
  from a spreadsheet/other software and file from Xero.
  https://central.xero.com/0/article/The-VAT-Return
  https://central.xero.com/0/article/The-Flat-Rate-VAT-Return
  https://central.xero.com/0/article/Use-Xero-as-a-bridging-solution-to-file-MTD-VAT-returns
- Non-MTD return has "Transactions by VAT box" and "Transactions by tax rate" tabs listing individual
  transaction lines — i.e. box figures drill to lines. https://central.xero.com/0/article/Prepare-a-new-non-MTD-VAT-return
- Box amounts can be adjusted (all except Box 3 total VAT due and Box 5 VAT to pay HMRC), with
  adjustments shown in History and Transactions by VAT box.
  https://central.xero.com/0/article/Adjust-the-amounts-on-a-VAT-return

### 1.5 Inventory (light-touch)

- Tracked items carry Quantity, **Average cost** and Total value (= qty × average cost) into the
  inventory asset account; COGS transfer on sale. If an item is on backorder with negative quantity,
  total value is **zero** (floors at zero, does not go negative).
  https://central.xero.com/0/article/Track-your-inventory-US
- Reports: **Inventory Item List** (quantities available and value on hand) and **Inventory Item
  Details** (quantities on hand and changes to value); balance adjustments incl. revaluation.
  https://central.xero.com/0/article/Inventory-Item-List-report-New
  https://central.xero.com/0/article/Inventory-Item-Details-report-New
  https://central.xero.com/0/article/Inventory-balance-adjustments

### 1.6 Sales/purchase analysis

- **Receivable Invoice Summary / Detail** and **Payable Invoice Summary / Detail** reports (by
  contact, filterable incl. excluding deleted/voided, groupable by status).
  https://central.xero.com/0/article/Receivable-Invoice-Summary-report-New
  https://central.xero.com/0/article/About-multicurrency
- **Executive Summary** report: sales/performance/position sections (e.g. number of invoices issued,
  average invoice value), with Balance Sheet amounts drilling to the Balance Sheet.
  https://central.xero.com/0/article/Executive-Summary

### 1.7 Dashboard

- **Homepage widgets** (curation standard): per-bank-account widgets (each bank account its own
  widget; show/hide via widget library, limit 50), **Bills to pay** (graph of awaiting-payment and
  overdue; click a bar for the bills making up that slice; small-widget chart can be hidden),
  **Invoices owed to you** (owed amounts and due dates), **Net profit or loss** (income vs expenses
  graph, drill-down, period selectable this/last month/quarter/financial year), **Cash in and out**
  (six months cash in/out/difference, hover for numbers).
  https://central.xero.com/0/article/Your-Xero-dashboard-US
- Widget sizes can be adjusted (added July 2026 for Invoices/Bills/Net profit/Tasks widgets).
  https://central.xero.com/0/article/Xero-product-releases-US
- **Customise:** add-widget library toggles per bank account; drag widgets to position; on mobile,
  choose bank balances shown and which accounts feed the Overall cash balance total.
  https://central.xero.com/0/article/Customise-your-Xero-dashboard
- **Short-term cash flow projection:** user selects which bank accounts (non-zero balance) are
  included; breakdown levels selectable.
  https://central.xero.com/0/article/Short-term-cash-flow
- **Analytics (powered by Syft)** is a separate interactive-dashboard layer: customisable widget
  dashboards with defined formulas (e.g. Cash in excludes bank transfers), AI-insight summaries, and
  its own cash-flow forecasting. This is the "add-on BI" tier, distinct from the free homepage.
  https://central.xero.com/0/article/Dashboards-with-Analytics-powered-by-Syft
  https://central.xero.com/0/article/About-Cards-in-Analytics-powered-by-Syft-US
  https://central.xero.com/0/article/About-Analytics-powered-by-Syft

### 1.8 Delivery

- **Export/print:** PDF, Microsoft Excel or Google Sheets.
  https://central.xero.com/0/article/Export-or-print-a-report
- **Publish:** run a report → save as **Draft** → **Publish** creates a finalised permanent record;
  layouts can be saved as reusable **Custom reports**; report styles can brand published reports.
  https://central.xero.com/0/article/Save-or-publish-a-report
  https://central.xero.com/0/article/Create-reusable-custom-report-layouts
  https://central.xero.com/0/article/Set-up-report-publishing-styles
- **Scheduled/emailed reports:** not verified in the Xero public help searched — the publish/draft
  snapshot pattern is the documented alternative. (Analytics add-on may differ; not verified.)

---

## 2. Sage Business Cloud Accounting ("Sage Accounting")

### 2.1 Financial report catalogue (official catalogue page)

The current report catalogue groups: **Customisable** reports (Profit and Loss, Balance Sheet, Trial
Balance, Nominal Activity); **Essential** reports (P&L, Balance Sheet, Trial Balance, Aged Debtors,
Aged Creditors); **Detailed Advanced** (Sales Day Book, Purchase Day Book, Trial Balance, Nominal
Activity, Audit Trail, Chart of Accounts); **Cash** reports (Cash Flow Statement, Receipts and
Payments Day Book, Unreconciled Bank Transactions, Unallocated Receipts or Payments, Cashbook);
**VAT reports** (VAT Return). Regular reports can be added to **Favourites**.
https://gb-kb.sage.com/portal/app/portlets/results/viewsolution.jsp?solutionid=222001000101114

### 2.2 P&L / Trial Balance / drill-through

- **P&L (standard):** accruals basis (paid and outstanding invoices), Sales − Direct Expenses =
  Gross Profit (with Gross Profit Margin %), − Overheads = Net Profit (with Net Profit Margin %),
  YTD tracking, optional category-percentage totals; explicitly excludes draft/pro-forma invoices,
  tax, payments/receipts, grants, loans, drawings, investments.
  https://gb-kb.sage.com/portal/app/portlets/results/view2.jsp?k2dockey=222001000101136
- **Trial Balance:** as-of date OR period (this/last year, financial year, month, quarter, custom);
  optional opening & closing balances; optional **Summarise profit and loss values**; hide-zero
  option; export PDF/CSV. **Drill down:** select an underlined total to open the Nominal Activity
  report for the same period/account. If a manual P&L journal and summarised P&L are combined into
  one amount, drill-down is disabled (documented quirk).
  https://gb-kb.sage.com/portal/app/portlets/results/view2.jsp?k2dockey=222001000100451
- **Category Activity** is the drill target from Balance Sheet, P&L and Trial Balance.
  https://gb-kb.sage.com/portal/app/portlets/results/view2.jsp?k2dockey=222001000100445
- **Budget vs actual:** a distinct "Profit and loss – actual vs budget" report under Financial
  budget reports, with default or customised views.
  https://gb-kb.sage.com/portal/app/portlets/results/viewsolution.jsp?solutionid=231102115557680
- **Analysis types (dimensions):** on Standard/Plus tiers, customisable analysis types (e.g. project,
  department) tag transactions and drive multi-dimensional reporting across P&L, Balance Sheet, Trial
  Balance and Nominal Activity; customised views can be saved. *(Tier gating and the four-report scope
  are from Sage's product page — marketing page.)*
  https://www.sage.com/en-gb/sage-business-cloud/sage-accounting/features/reporting/
- **Year end:** no year-end journal needed — Trial Balance includes previous year's P&L; change the
  financial year-end date and set a lockdown date. https://help.sbc.sage.com/en-gb/accounting/reporting/extra-financial-year-end.html

### 2.3 Aged debtors/creditors

- **Aged Debtors:** outstanding/unallocated sales transactions based on the **report date**
  (as-of semantics explicitly documented: paid 15 June still shows outstanding on a 10 June report);
  sort by name or outstanding amount; filter by analysis type; **Detailed** toggle shows the
  transactions behind each balance; export CSV/PDF. Separate Outstanding Net / Outstanding VAT /
  Total columns (for VAT cash accounting visibility).
  https://gb-kb.sage.com/portal/app/portlets/results/view2.jsp?k2dockey=222001000101127
- **Bucket structures are configurable in settings, by days OR calendar month.** By days:
  Current, <30 (overdue 1–30), <60 (31–60), <90 (61–90), <120 (91–120), Older (>120).
  By month: Current, 1 month, 2 months, 3 months, Older.
  https://gb-kb.sage.com/portal/app/portlets/results/view2.jsp?k2dockey=240702104930183

### 2.4 VAT (UK, MTD submission built in)

- Create VAT Return from Reports; period auto-selected when connected to HMRC; **drafts saved and
  submitted later**; transactions included in a return are marked so they can't be edited/deleted by
  mistake; pre-period stragglers handled Now/Later/Never; print, detailed report, or **Submit online
  to HMRC**. Once submitted, no changes — adjustments go in the next return.
  https://gb-kb.sage.com/portal/app/portlets/results/view2.jsp?k2dockey=222001000101356
- Setup requires authenticating Sage Accounting to HMRC in financial settings.
  https://gb-kb.sage.com/portal/app/portlets/results/view2.jsp?k2dockey=222001000101363

### 2.5 Cash flow

- Cash Flow Statement report exists (catalogue above); a Cash Flow Forecast predicts future balances
  from expected transactions — its graph displays bank-account balance, inflow and outflow; the
  forecast integration is via Futrli for predictions from history/due invoices. *(Futrli detail from
  KB search result.)*
  https://gb-kb.sage.com/portal/app/portlets/results/viewsolution.jsp?solutionid=222001000100896
  The product page also claims a visual Cash Flow Statement **and Forecast** in core pricing tiers.
  *(marketing page)* https://www.sage.com/en-gb/sage-business-cloud/sage-accounting/features/reporting/

### 2.6 Dashboard

- Sage Accounting home is organised as summary dashboards: **Sales** tab (sales this month, amounts
  outstanding, oldest overdue invoices, quote/estimate pipeline, best customers, biggest debtors, VAT
  due on sales) and **Purchases** tab (spend this month, amounts owed, overdue purchases, spend by
  category, biggest suppliers/creditors, reclaimable VAT), plus cash flow (statement + forecast).
  https://gb-kb.sage.com/portal/app/portlets/results/viewsolution.jsp?solutionid=222001000100896
- **Sage 50 Accounts** (different product, clearer published widget list): configurable business
  dashboard widgets incl. Business liquidity (selectable nominal records per category: cash, debtors,
  stock, creditors, liabilities), **Debtor days** ((Receivables/Sales)×365), disputed customer/supplier
  totals with "Show transactions", Invoice summary (monthly), Money in money out (**select bank
  account and period**, drill down), Nominal balance (selectable codes, drill), Overdue/Unpaid
  customer & supplier invoices (drill), P&L (current vs prior year, totals or monthly), Top 5
  customers/suppliers (by balance or turnover, drill), Trade debtors/creditors aged breakdown
  (drill), Unallocated receipts/payments (drill), VAT liability (sales vs purchase VAT control).
  https://gb-kb.sage.com/portal/app/portlets/results/view2.jsp?k2dockey=211007115946480
- Sage Accounting dashboard widget customisation (add/remove) was **not verified** in the public KB
  searched; the Sales/Purchases/Cash-flow tabs are the documented default surface.

### 2.7 Inventory, delivery

- No stock valuation/on-hand report appears in the fetched Sage Accounting report catalogue
  (essential/detailed/cash/VAT lists above). Sage Accounting is not positioned as an inventory
  reporting product in these docs — **not verified as absent from the product, absent from the
  published catalogue**.
- Delivery: export PDF/CSV (Trial Balance, Aged Debtors documented); dashboards/reports can be
  shared and reports exported to Excel/CSV/PDF per product page *(marketing page)*; **Favourites**
  for regular reports (catalogue page above). Scheduled/email delivery: not verified in public KB
  searched.

---

## 3. Brightpearl

### 3.1 Financial catalogue

- **Income statement / P&L:** sales revenue, cost of sales, other income/expenses, gross and net
  profit; **can display multiple periods on one report** (defaults to four one-month periods).
  https://help.brightpearl.com/hc/en-us/articles/211128906-Income-statement-profit-and-loss
  https://help.brightpearl.com/s/article/211238046
- **Balance sheet:** assets/liabilities/capital as of the run date; profit/loss line under Equity
  until year close. https://help.brightpearl.com/s/article/211128886
- **Trial balance:** must balance (total debits = total credits); imbalanced journals diagnosable via
  Accounting > Data check. https://help.brightpearl.com/s/article/211128926
  https://help.brightpearl.com/s/article/212649663
- Brightpearl states all reports can be exported to Excel; more reports cover AR/AP, bank, tax and
  payments. https://help.brightpearl.com/hc/en-us/articles/4409181766161-Overview-of-Brightpearl-accounting

### 3.2 Aged receivables/payables

- **Accounts receivable (aged debtors):** customers, amounts owed, age of debt; filtered "as of
  invoice date" (report date, defaults today). https://help.brightpearl.com/s/article/212645483
- **Accounts payable (aged creditors):** vendors owed money and age of debt.
  https://help.brightpearl.com/s/article/210358206

### 3.3 VAT (UK)

- VAT return populated from journal entries (nominal code + tax code + journal type determine boxes);
  **submitted to HMRC via MTD** through the Brightpearl HMRC app; can be unreconciled; has a dedicated
  troubleshooting guide (incl. return vs MTD submission figure differences).
  https://help.brightpearl.com/hc/en-us/articles/360030959131-The-VAT-return
  https://help.brightpearl.com/hc/en-us/articles/360025319851-HMRC-integration-for-Making-Tax-Digital-MTD-
  https://help.brightpearl.com/hc/en-us/articles/4410955553297-Populating-the-boxes-on-the-VAT-return
  https://help.brightpearl.com/hc/en-us/articles/4701806557213-Troubleshooting-the-VAT-return

### 3.4 Inventory reports

- **Inventory summary:** total quantity and value of in-stock items across all warehouses; optional
  "Display inventory in transit" (needed to reconcile to the balance-sheet inventory code).
  https://help.brightpearl.com/s/article/211131326
- **Inventory detail:** current levels by product **and batch**, unit/landed/total cost, locations;
  filter-first report; in-transit toggle. https://help.brightpearl.com/s/article/212647923
- **Inventory audit trail:** every inventory movement (in/out: shipped, received, written on/off);
  corrections traceable to the accounting journal via Reports > General Ledger.
  https://help.brightpearl.com/hc/en-us/articles/212647903-Inventory-audit-trail
  https://help.brightpearl.com/s/article/360027968291
- **Low inventory report:** products below minimum stock/reorder thresholds, with POs creatable from
  the report. https://help.brightpearl.com/s/article/212647943
- **Stock taking:** supported (stock-take via inventory detail/product list, CSV import/update) —
  the public article describes process rather than a variance report; a dedicated
  stocktake-variance report was **not verified**.
  https://help.brightpearl.com/s/article/211131246

### 3.5 Sales/purchase analysis

- **Sales detail report:** line-by-line sales (Reports > Sales detail); **sales analysis reports**
  group sales by attributes (product, product group/type, brand, customer, lead source, channel) for
  revenue/costs/profitability; **purchase detail report** splits POs into order rows.
  Report results are expected to tally to the income statement when filtered alike.
  https://help.brightpearl.com/hc/en-us/articles/360027775791-Sales-detail-report
  https://help.brightpearl.com/hc/en-us/articles/212648683-Sales-analysis-reports
  https://help.brightpearl.com/hc/en-us/articles/4408955823121-Overview-of-sales-reporting
  https://help.brightpearl.com/s/article/212649023
- **Projects/analysis codes:** orders, sales and purchase reports filterable by project/reporting
  groups. https://help.brightpearl.com/hc/en-us/articles/212645803-Analysis-codes-and-reporting-using-projects

### 3.6 Dashboard / analytics

- **Dashboards:** customisable; widgets visualise orders, products, contacts, accounting and more;
  widgets can be individually filtered (pages or dashboards-level filters); named dashboards can be
  created/edited/shared. **Retail Analytics** is a separate dashboard area for key retail metrics and
  benchmarking/cohort analysis.
  https://help.brightpearl.com/hc/en-us/articles/360029205891-Dashboards-overview
  https://help.brightpearl.com/hc/en-us/articles/6007842639005-Creating-and-editing-dashboards
  https://help.brightpearl.com/hc/en-us/articles/360029206611
  https://help.brightpearl.com/s/article/6464872295453

### 3.7 Delivery

- Excel export documented for reports generally. **Favourites/preset views:** reports support
  filters and preset views (documented in the reports/data-lists help).
  https://help.brightpearl.com/hc/en-us/articles/360027461652-Reports-data-lists-filters-and-preset-views
- Scheduled/emailed report delivery: **not verified** in public Brightpearl help searched (only
  scheduled *automation rules* on orders were found). Treat as absent/unverified, not confirmed.

---

## 4. Unleashed

**Key structural fact:** Unleashed is inventory/operations-first. Its own reports are operational
"enquiries" (purchases, inventory, production, sales). The GL lives in the integrated accounting
system — natively **Xero**: Unleashed syncs completed transactions to Xero (draft Bill on PO
receipt/completion increasing Stock on Hand value, Invoice on sales-invoice completion, stock
journals on counts/adjustments), syncs the Xero chart of accounts and outstanding balances/credit
limits/payments back. So P&L/Balance Sheet/Trial Balance/aged/VAT in an Unleashed+Xero stack are
**Xero's** reports (Section 1).
https://help-unleashed.theaccessgroup.com/en/articles/11582212-xero-integration-setup
https://help-unleashed.theaccessgroup.com/en/articles/11582214-xero-after-the-integration-setup
https://help-unleashed.theaccessgroup.com/en/articles/11582210-xero-integration-introduction

### 4.1 Operational report catalogue (official reports collection)

- **Purchases:** Purchase Enquiry, Costing Analysis, Reorder Report, stock turns.
- **Inventory:** Product Enquiry, Stock On Hand Enquiry, Batch/Serial Numbers Enquiries,
  Transaction Enquiry, Product Allocations, Quick Stock Count, Stock Movement Enquiry, Price List Enquiry.
- **Production:** Production Enquiry.
- **Sales:** Margin, Unit Sales, Quote, Sales, Backorder, Shipment, Invoice, Credit Enquiries +
  customisable sales reports; plus **Data Exporter** custom templates for Sales/Purchase Orders
  (designed for sharing with 3PLs).
https://help-unleashed.theaccessgroup.com/en/collections/13440888-reports

### 4.2 Inventory valuation and positions

- **Stock On Hand Enquiry:** quantities/availability/costs **as of any past date** ("Date To";
  snapshot of qty on hand, available, Avg Cost, Total Cost) across products/warehouses;
  **Average Landed Cost (ALC)**, Total Cost = Qty × Avg Cost; columns include On Purchase
  (placed/costed POs), Allocated, Available = On Hand − Allocated, Sale Days. Caveat documented:
  On Purchase and Allocated always show *current* values even for a historical Date To. Export
  PDF/CSV/XLSX; columns groupable/draggable; personal + shared grid layouts savable.
  https://help-unleashed.theaccessgroup.com/en/articles/11582309-stock-on-hand-enquiry
- **Dead/dormant logic:** "Sale Days" (days since last completed sale) doubles as the no-movement
  indicator; BI Vision adds stock-age ranked by value segmented by receipt date.
  (Same article, FAQ.)

### 4.3 Sales/purchase analysis

- **Margin Enquiry:** revenue/profit/margin per product on completed sales orders/credits;
  tax-exclusive, ALC at dispatch, filters by warehouse/group/brand/customer/sales person etc.;
  most columns are **clickable drill-through links** to records; groupable (e.g. by salesperson for
  commissions); export PDF/CSV/XLSX; documented limit: no built-in margin report for *backordered*
  items — export and calculate manually.
  https://help-unleashed.theaccessgroup.com/en/articles/11582318-margin-enquiry

### 4.4 Dashboard / BI

- Two dashboards: **BI Dashboard** (default; interactive, ~4-hour refresh; predefined layouts —
  Company Overview, Production Status, Purchasing Management, Sales Progress, Unleashed Default;
  default KPIs incl. Sales Revenue, Stock on hand value, Created PO value, Gross Profit/%, Average
  Days to Sell) and **Classic Dashboard** (static, uncustomisable, sales by Completed Date excl.
  credit notes; profitability by product group, activity by customer type, stock turns, average days
  to sell = 365/stock turn, revenue-vs-margin graph, open-transaction alerts that link to filtered
  reports). The two dashboards are explicitly **not expected to agree** (different date bases).
  https://help-unleashed.theaccessgroup.com/en/articles/11582427-unleashed-dashboard
- **BI Foundation** (all accounts) vs **BI Vision** (upgrade): Vision adds custom date ranges,
  drill-down measures, cross-widget filters, targets, and **email notifications of a BI snapshot**.
  BI is Core/Pro subscriptions only; per-context role permissions gate visibility.
  https://help-unleashed.theaccessgroup.com/en/articles/11582425-business-intelligence-bi-introduction
- **Custom Dashboards:** multiple shareable layouts from KPI widgets; filters are **per-widget**
  (unlike page-level filtering in Foundation/Default).
  https://help-unleashed.theaccessgroup.com/en/articles/11582426-bi-custom-dashboards
- BI KPI definitions are published with formulas and the enquiry that verifies each KPI (e.g. Stock
  on hand value = Σ(SOH × average landed cost); Annual stock turns = COGS/average stock value).
  https://help-unleashed.theaccessgroup.com/en/articles/11582432-bi-foundation-kpis-with-explanations-and-calculations

### 4.5 Limits documented by the vendor

- Classic and BI dashboards can disagree; BI lags up to ~4 hours
  ("best time to look at BI is early morning").
- No in-house GL reports — financial statements depend on the accounting integration.
  (Sections above.)

---

## 5. Cin7 Core

**Key structural fact:** Cin7 Core ships its own financial reports *and* integrates/purchase-syncs
with external accounting (Xero/QuickBooks). Its UK-specific VAT-box/MTD story was **not verified**:
the "VAT Filing" help article found is for **UAE (FTA)** VAT (monthly/quarterly, generated files,
CSV audit file, mark-as-filed) — there is no evidence in the public docs searched that Cin7 Core
produces UK VAT return boxes or submits to HMRC. UK users would rely on the integrated accounting
package for that.
https://help.core.cin7.com/hc/en-us/articles/9034616589071-VAT-Filing

### 5.1 Financial reports (official financial-reports section)

Account Summary, **Balance Sheet by Periods**, Financial Payment Details, Financial Transactions,
Fixed Asset Overview, General Ledger, **Profit & Loss By Product**, **Profit and Loss (Income
Statement)**, Transactions VS Stock On Hand Difference, **Trial Balance**, Xero Synchronization.
https://help.core.cin7.com/hc/en-us/sections/10207284462095-Financial-reports

- **P&L:** Income − Cost of Sales − Operating Expenses = Net Profit, for a reporting period;
  **Compare To** previous year/quarter/month up to **12 comparison periods**; export Excel/PDF/RTF;
  publishable snapshot. https://help.core.cin7.com/hc/en-us/articles/9034616213647-The-Profit-and-Loss-Report-or-the-Income-Statement
- **Balance Sheet by Periods:** closing balance per account at balance-date months; same
  compare-to/compare-periods (up to 12); publishable.
  https://help.core.cin7.com/hc/en-us/articles/9034464227727-Balance-Sheet-by-periods
- **Trial Balance:** opening balance, period debits/credits, closing balance per account; doc warns
  TB (financial transactions) can legitimately differ from inventory-movement reports (GRNI/GINR,
  manual journals) and ships a **Transactions vs Stock On Hand Difference** report to explain gaps.
  https://help.core.cin7.com/hc/en-us/articles/9034616232847-Trial-Balance
- **Publish:** financial reports can be Saved/Published as immutable snapshots with cell footnotes;
  Draft vs Published vs Archived tabs. (No line→transaction drill-through is documented for these
  reports; the publish/footnote pattern is the documented review mechanism.)
  https://help.core.cin7.com/hc/en-us/articles/9982508359439-Introduction-to-Reports

### 5.2 Aged receivables/payables — notable absence

- **No aged-bucket AR/AP report appears** in the financial-reports list or sales/purchase report
  sections searched. The documented equivalents are **Customer Sales Statements** (Activity statement
  with brought-forward balance, or Outstanding statement listing unpaid invoices as of a date),
  Customer Payment Summary/Details (invoiced/paid/still due), and sale/purchase **oversviews**.
  https://help.core.cin7.com/hc/en-us/articles/9034481092111-Customer-Sales-Statement-Reports-Outstanding-Balances
  https://help.core.cin7.com/hc/en-us/articles/9034464766991-Customer-Payment-Summary-Report
- This is a genuine catalogue gap vs Xero/Sage/Brightpearl (see comparison table).

### 5.3 Inventory reports

- **Product Availability / Products Stock Level:** available, on-hand, allocated, on-order
  quantities, stock value, unit cost, reorder/minimum quantities, next delivery date — per product,
  location, batch/serial, expiry. https://help.core.cin7.com/hc/en-us/articles/9034486897167-Inventory-Reports
- **Inventory Movement Details** (transaction-level: reference, date, qty/cost in & out) and
  **Inventory Movement Summary** (stock value as of a specific date, unit/average cost) — the
  as-of valuation pair.
  https://help.core.cin7.com/hc/en-us/articles/9034436430095-Inventory-Movement-Details-Report
  https://help.core.cin7.com/hc/en-us/articles/9034436435855-Inventory-Movement-Summary-Report
- **Inventory Aging:** days-in-stock buckets **0–30 days up to over 180 days**, as of current date.
- **Products Reordering / Low on Stock**, **Lot Expiry**, price list, lot recall, warehouse details.
  (Inventory Reports article above.)
- No stocktake-variance report verified in the inventory-reports article searched.

### 5.4 Sales/purchase analysis (rich standard catalogue)

60+ reports; documented sales set includes Sales by Product (Summary/Details), Sales by Customer,
Sale Overview, Sales Profit Summary, **Profit & Loss By Product**, pending/backorder reports;
purchase set includes Purchase Cost Analysis, Purchase Invoice Details, pending POs, product prices
by supplier. https://help.core.cin7.com/hc/en-us/articles/9982508359439-Introduction-to-Reports
https://help.core.cin7.com/hc/en-us/articles/10015373914255-Sales-By-Customer-Report

### 5.5 Dashboard

- **Manageable widget dashboard:** sections can be shown/hidden via Manage Dashboard, moved by
  drag-and-drop, minimised/expanded, layout reset to default; per-section role permissions gate
  visibility; date-range selector with **compare to previous period/year** (% change) on KPI and
  Purchases/Bills sections.
- **KPI section:** Revenue/Net (ties to P&L Income/Net Profit), Pending Orders value, Due/Overdue
  bills, Inflow/Outflow; chart types switchable; "View Report" shows the same data as a table.
- **Operational sections** (Bills & Orders statuses: Draft PO/Bill, Awaiting Delivery/Payment,
  Overdue; Purchases; Sales; Customer overview — top customers/sales-rep performance; Product
  overview — best/worst sellers, revenue by brand/region; Reorder/backorder list) — rows click
  through to the underlying task/product; column visibility configurable per section.
- Documented limits: **dashboard data cannot be exported**; no custom fields/widgets can be added
  (API required); several sections ignore the dashboard date filter.
  https://help.core.cin7.com/hc/en-us/articles/9034604706191-Using-the-Dashboard

### 5.6 Delivery

- **Export:** Excel (with/without totals), PDF or RTF for most reports.
- **Favourites:** star any report to pin at top. **Customisation:** drag/drop columns, add/remove
  fields, filters, advanced prefilter, **Save Layout As** — but explicitly *not* fully custom
  reports ("not currently possible to generate fully custom reports").
- **Scheduled reports (paid Automation module):** daily/weekly/monthly (or quarterly/yearly/custom),
  chosen layout+period, format PDF/RPT/Excel, sent to mailing lists; not all reports schedulable.
  https://help.core.cin7.com/hc/en-us/articles/9034548240655-Report-Scheduling
- Report permissions split read-only vs full (reset layout/add columns) by category
  (Financials, Inventory, Purchase, Sale, Production…). (Introduction to Reports, above.)

---

## 6. FreeAgent (UK spot-check for VAT/dashboard expectations)

- VAT return is prepared from invoices/bills/bank transactions/expenses, shown as a summary with a
  **Full Report breakdown** (reference detail not sent to HMRC), boxes 1 & 4 adjustable via journals
  (categories 818/819), boxes 6–9 adjustable on the return screen, and **filed to HMRC via MTD**;
  export/print of the return supported.
  https://support.freeagent.com/hc/en-gb/articles/115001220170-Review-a-VAT-return-and-calculation
  https://support.freeagent.com/hc/en-gb/articles/4715312674962-Adjust-boxes-1-and-4-of-your-VAT-return
  https://support.freeagent.com/hc/en-gb/articles/360005465299-Adjust-boxes-6-to-9-of-your-VAT-return
  https://support.freeagent.com/hc/en-gb/articles/115001220190-File-a-VAT-return
  https://support.freeagent.com/hc/en-gb/articles/360016940619-Export-or-print-your-VAT-return-in-FreeAgent

---

## 7. Comparison table (product × capability)

Legend: ● core documented · ◐ partial/add-on/tier-gated · — not in published catalogue · ? not verified.
Citations are the URLs in the product sections above (§1–§6).

| Capability | Xero | Sage Acctg | Brightpearl | Unleashed | Cin7 Core |
|---|---|---|---|---|---|
| P&L (accrual core) | ● | ● | ● | ◐ via Xero sync | ● |
| Balance Sheet (as-of) | ● | ● | ● | ◐ via Xero sync | ● by periods |
| Trial Balance | ● | ● | ● | ◐ via Xero sync | ● |
| Cash flow statement/summary | ● (3 variants) | ● statement; ◐ forecast | ? bank reports exist | — own; via Xero | — (inflow/outflow KPI only) |
| Comparative periods (prior m/q/y, multi) | ● presets + compare-with | ◐ periods/as-of; P&L y/y on Sage 50 dash | ● multi-period P&L | ◐ BI comparisons | ● up to 12 periods |
| Budget vs actual | ● Budget Variance + P&L format | ● actual-vs-budget report | ? not verified | — not verified | ? not verified |
| Dimension/category reporting | ● tracking filter+columns | ◐ analysis types, Standard/Plus *(mktg)* | ◐ projects/analysis codes | ◐ product group/brand/sales group filters | ◐ job # filter; locations |
| Report-line drill-through to transactions | ● BS→Account Txns; P&L→P&L | ● TB/P&L/BS→Nominal/Category Activity | ◐ GL trace documented | ● enquiry cells clickable | ? publish/footnotes documented, drill not |
| Aged receivables (summary+detail, as-of) | ● configurable periods, due/invoice date | ● detailed toggle; configurable buckets | ● as-of date | — via Xero | — statements instead |
| Aged payables (summary+detail, as-of) | ● | ● | ● | — via Xero | — not verified in catalogue |
| UK VAT boxes prepared | ● | ● | ● | — via Xero | — UAE VAT verified only; UK ? |
| MTD submission to HMRC | ● (+ bridging mode) | ● | ● | — via Xero | ? not verified |
| Stock on hand + valuation (as-of) | ◐ qty×avg cost list/details | — not in catalogue | ● summary/detail w/ landed cost | ● SOH enquiry, ALC, as-of | ● availability/stock level |
| Inventory movement/audit report | ◐ item details (value changes) | — | ● audit trail (every movement) | ● Transaction/Stock Movement | ● Movement Details/Summary |
| Dead stock / stock age | — not verified | — | ? low-stock only verified | ● Sale Days; BI Vision stock age | ● Inventory Aging buckets |
| Stocktake/variance reporting | ◐ adjustments | — | ◐ stock-taking process | ● Quick Stock Count printable | ? not verified |
| Sales analysis (by customer/product/margin) | ◐ invoice summaries by contact | ◐ day books; dash top customers (Sage 50) | ● detail + analysis by attributes | ● Margin Enquiry by product/person | ● by product/customer, P&L by product |
| Purchase analysis | ◐ payable summaries | ◐ day book; top suppliers (Sage 50) | ● purchase detail | ● Purchase/Costing enquiries | ● cost analysis, prices by supplier |
| Supplier performance scorecard | — not verified | — | — not verified | — not verified | — not verified (generic purchase reports only) |
| Dashboard: cash/bank position | ● per-account widgets | ◐ Sales/Purch. tabs; Sage 50 money-in-out | ◐ widgets (accounting) | — BI has no bank widgets verified | ◐ inflow/outflow KPI |
| Dashboard: aged/overdue + bills to pay | ● invoices-owed & bills-to-pay widgets | ◐ oldest overdue in Sales tab; Sage 50 trade debtors/creditors widgets | ◐ accounting widgets | ◐ open-transaction alerts | ● due/overdue, bills & orders |
| Dashboard customisation | ● widget library, bank toggle, drag, sizes | ? Acctg ?; Sage 50 widget select | ● add widgets, per-widget filters | ● BI custom (per-widget filters); Classic none | ● show/hide/move/reset; no custom widgets |
| Dashboard drill-through | ● widget→details/graph slices | ● Sage 50 widgets drill | ◐ widgets visualise records | ● panel items → filtered reports | ● rows → tasks/products |
| Scheduled/emailed reports | ? not verified (publish instead) | ? not verified | ? not verified | ◐ BI Vision email notifications | ● paid Automation module |
| Favourites / saved layouts / custom reports | ● drafts, publish, custom layouts | ● Favourites; saved custom views | ● preset views | ● personal+shared grid layouts; Data Exporter templates | ● favourites + Save Layout As; no fully custom |
| Export formats | PDF/Excel/Sheets | PDF/CSV (+Excel per mktg) | Excel | PDF/CSV/XLSX enquiries | Excel/PDF/RTF |
| Published immutable snapshot | ● publish permanent record | ? not verified | ? not verified | — | ● publish + footnotes |

---

## 8. De-facto standard v1 report catalogue for a UK SME inventory ERP

Ordered by universality across the five products (only operations-first products counted for
inventory rows; Xero/Sage counted for financial rows). "Core" = ships in the standard product, not
an add-on/tier (tier-gated items flagged).

1. **Profit & Loss (accrual)** — period, with prior-period comparison. Every GL-bearing product. (§1–3, §5)
2. **Balance Sheet as-at a date** — with comparison periods. Every GL-bearing product. (§1–3, §5)
3. **Trial Balance** — debits/credits balance check, as-of or period. Every GL-bearing product.
4. **Aged receivables** — as-of-date, summary + detail pair. Xero, Sage, Brightpearl; Cin7 is the
   exception (statements instead); Unleashed delegates to Xero.
5. **Aged payables** — as-of-date, summary + detail pair. Same sources as (4).
6. **VAT return preparation for UK boxes** — prepared from transactions, reviewed against detail,
   then (in all three UK-native products) **submitted via MTD**. Xero, Sage, Brightpearl, FreeAgent.
   Export-only (no submission) is *not* what any UK-native competitor ships.
7. **Stock on hand with valuation, as-of a date** — every inventory product (Brightpearl, Unleashed,
   Cin7; Xero light version). Method varies: average cost (Xero, Unleashed ALC), landed cost by
   batch (Brightpearl), unit/average cost (Cin7).
8. **Bank position / cash reporting** — Xero per-account cash widgets + Cash Summary/Statement of
   Cash Flows; Sage Cash Flow Statement + cashbook reports; Cin7 inflow/outflow KPI (weakest).
9. **Inventory movement / audit-trail report** — every inventory product: Brightpearl audit trail,
   Unleashed Transaction Enquiry, Cin7 Movement Details. Xero is weakest here (item value changes).
10. **Sales analysis** — by product/customer at minimum; margin/profit by product in all three
    inventory products (Brightpearl analysis, Unleashed Margin, Cin7 P&L-by-Product/Sales-by-Product).
11. **Purchase analysis/detail** — purchase detail/cost analysis in all three inventory products.
12. **Report-line drill-through to underlying transactions** on financial reports (Xero, Sage;
    Unleashed enquiries clickable). The review mechanism accountants expect.
13. **Favourites / saved layouts; export to PDF + spreadsheet of every report.**

Tier/add-on, *not* core-universal: scheduled email delivery (Cin7 paid module; Unleashed BI Vision
upgrade; unverified/absent at Xero/Sage/Brightpearl), budget-vs-actual as a *report* (Xero core,
Sage present — but depends on a budgeting feature), multi-dimensional analysis types (Sage
Standard/Plus *(marketing)*; Xero tracking is core), BI/dashboard builders (Xero Analytics/Syft,
Unleashed BI Vision, Brightpearl Retail Analytics), custom report writers (nobody ships a general
query builder in core — Cin7 explicitly cannot; Unleashed Data Exporter is template-based for
SO/PO documents).

---

## 9. Patterns worth adopting — and notable absences/limits

### Patterns worth adopting

1. **As-of semantics, stated everywhere.** Xero and Sage both document that an as-of aged report
   reconstructs the past (later-paid invoices still outstanding then). Unleashed SOH does the same
   for stock. This is the single most repeated correct behaviour.
2. **Summary + Detail pairs for aged AR/AP** (Xero), or a Detailed toggle (Sage) — one click from
   bucket total to the invoices/payments behind it.
3. **Preset comparative formats**, not just raw date pickers: Xero's named P&L formats (Budget
   Variance, MTD comparison, YTD comparison), Cin7's "compare to previous … up to 12 periods",
   Brightpearl's default four-period P&L. Users run presets; raw ranges are the fallback.
4. **Publish/snapshot for period-end**: Xero Publish (permanent record) and Cin7 Publish+footnotes
   both solve "the accountant signed off these numbers" — live reports alone churn under late
   postings. Xero's **Reconciliation pack** (TB + aged summaries + per-bank reconciliation +
   exceptions + journal, one date, saveable as custom) is the same idea bundled.
5. **Dashboard = bank accounts + what's owed to us + what we owe + profit + stock.**
   Xero's homepage (per-bank widgets, Invoices owed, Bills to pay, Net profit/loss, Cash in/out),
   Sage 50's widget menu (money in/out per selected bank account, trade debtors/creditors aged
   breakdowns, debtor days, VAT liability, top-5 lists), Cin7's KPI strip (revenue/net, pending
   orders, due/overdue bills, inflow/outflow) and Unleashed Classic (stock turns, average days to
   sell, open-transaction alerts) converge on the same short list. Every one of these drills or
   links onward to records.
6. **Bank-account selection is a first-class dashboard control** (Xero widget toggles + overall-cash
   account picker; Sage 50 money-in/out account picker; Xero short-term cash flow account picker).
7. **Favourites/saved layouts everywhere**, with personal-vs-shared layouts (Unleashed) and
   read-only-vs-full report permissions (Cin7; Xero user roles for reports).
8. **Published KPI definitions with formulas** (Unleashed BI KPI page; Xero Analytics card formulas)
   — trust comes from showing the calculation and the verifying report.
9. **VAT detail behind boxes**: transactions-by-box listings (Xero), draft-then-submit with
   included-transaction locking (Sage), full-report breakdown (FreeAgent) — reviewers never trust a
   box total they can't explode.

### Notable absences / limits competitors ship anyway

- **Nobody ships a general-purpose query/report writer in core.** Cin7 says so outright; Unleashed's
  Data Exporter only templates SO/PO documents; Xero/Sage offer layout customisation of fixed
  reports. (Warehouse 2 correctly puts the query writer in its own Feature 22.)
- **Scheduled email is paid-tier or absent**: Cin7 gates it behind the Automation module; Unleashed
  behind BI Vision; not verified at Xero/Sage/Brightpearl. Do not assume it's table stakes.
- **Cin7 has no aged-bucket report** in its published catalogue — statements and payment summaries
  instead (§5.2). A real catalogue hole in an otherwise rich report set; also no verified UK
  VAT-box/MTD capability in public docs.
- **Unleashed ships no GL reports at all** — an Unleashed-only customer has no P&L; the Xero
  integration *is* the finance reporting story. Its two dashboards also disagree with each other by
  design, and BI lags hours. Warehouse 2's single-GL design avoids both problems — worth keeping.
- **Sage combines summarised P&L + manual journals into one figure and drill-through silently
  disables itself** (documented quirk, §2.2) — a cautionary tale for presentation-layer netting.
- **Xero floors negative stock value at zero** rather than showing negatives (§1.5) — hides
  backorder exposure.
- **Cin7 dashboard data cannot be exported** and several sections ignore the date filter; Unleashed
  Classic dashboard cannot be customised at all. Dashboard export was not documented for Xero
  homepage widgets either (reports export; widgets don't).

---

## 10. Our draft spec (Feature 21) vs competitors

Spec references are to `plans/warehouse2-erp-core/features/21 - reporting and dashboard.md`.
Warehouse 2 context used: single company, GBP, in-house GL (features 06/06A/06D dimensions,
07 stock engine with global WAC, 12/17 payments, 13 banking, 18 forecasting/position, 20 counts,
22 query writer and 26 budgets are separate later features).

### 10.1 In our spec that NO competitor was found to ship (potential overbuild / deliberate divergence — verify each is a wanted differentiator)

1. **Post-closing trial balance as a first-class separate report, with explicit include/exclude
   choice in the UI and a `CLOSING` marker on journal/report lists.** No competitor does this:
   Xero and Sage both *avoid* year-end roll-up journals entirely (§1.1, §2.2). It follows from our
   feature-06 close design, so it may be necessary internally — but expect accountants trained on
   Xero/Sage to find the concept alien. Cheapest keep: keep the report, make the standard TB the
   hero and the post-closing variant clearly secondary.
2. **Generic "filter and group by ANY accounting dimension on EVERY financial report, totals must
   reconcile to the undimensioned report" (DIM-07).** Competitors offer one or two named
   dimensions — Xero tracking categories, Sage analysis types (tier-gated, four reports only
   *(marketing)*), Brightpearl projects — never an open registry on all reports with a
   reconciliation guarantee. This is broader than the market; the design cost lands in every
   report service. Worth confirming the reconciliation requirement is really needed on *operational*
   reports too, or scoping DIM-07 to the GL reports.
3. **Auditing every financial report run** (actor + parameters + timestamp), async `202` export jobs
   with status endpoint, and permission-filtered export columns. No competitor documents per-run
   report audit or async export jobs; exports are immediate downloads and access is role-based
   (Xero roles, Cin7 read-only/full). Defensible for an ERP with our audit posture, but it is
   bespoke machinery — the audit-every-run rule is the part competitors would call overhead.
4. **Negative inventory valuation shown and "called out separately"** (on-hand × WAC including
   negatives when permitted). Xero floors at zero (§1.5); the inventory products don't document
   negative-value presentation. Our treatment is more truthful; just note it will diverge from
   accountant expectations formed on Xero.
5. **Supplier performance as a named derived report** (on-time delivery, fill rate, price variance,
   rejection/return rate, read-only). No competitor ships a supplier scorecard in core — Cin7/
   Brightpearl/Unleashed stop at purchase detail/cost analysis (§7). It's cheap (derived read-only)
   and useful, but it is a differentiator, not a parity item; don't let it displace backlog items
   in §10.2.
6. **Fixed aged buckets with no configurability and no invoice-date ageing option.** Sage/Xero both
   make buckets configurable (and Xero offers due-date *or* invoice-date ageing). Our fixed
   Current/1–30/31–60/61–90/91–120/120+ happens to match Sage's by-days preset exactly
   (§2.3) — so the *buckets* are market-standard; the *rigidity* is the divergence. Fine for v1 if
   acknowledged.

### 10.2 Standard at competitors but missing/under-specified in our spec (potential gaps)

1. **Balance Sheet — absent from Feature 21.** The spec lists trial balance and P&L only. Every
   GL-bearing competitor ships an as-of Balance Sheet with comparatives (§8 items 1–2). This is
   the largest single gap: TB+P&L without a balance sheet leaves position reporting half-done.
   (Feature 06 close exists; the report doesn't.)
2. **Cash flow statement / cash summary — absent.** Xero ships three variants; Sage ships a Cash
   Flow Statement report (§8 item 8). Feature 13 gives us reconciled bank data to build one from.
   At minimum a cash summary (in/out by account over a period) matches the dashboard's "cash
   position" promise.
3. **Comparative periods on P&L (and any future balance sheet) — absent.** Spec supports period +
   as-of only. Xero presets, Cin7 compare-to (≤12 periods), Brightpearl multi-period P&L are the
   market norm (§9.3). Cheap to add given as-of exists.
4. **Drill-through from report line to underlying transactions — absent.** Spec reports are
   paginated result grids; nothing says clicking a P&L/TB line or aged bucket lands on the journals
   or invoices behind it. Xero (BS→Account Transactions), Sage (TB→Nominal Activity), Unleashed
   (clickable enquiry cells) all do this (§9.2). Without it, every review conversation leaves the
   report. Highest-value addition after the balance sheet.
5. **Sales analysis / margin reporting — absent.** Competitors all ship sales-by-product/customer
   and (inventory products) margin-by-product (Unleashed Margin Enquiry, Cin7 P&L-by-Product,
   Brightpearl sales analysis). Spec operational reports cover fulfilment/backorders but no
   revenue-or-margin analysis at all. For an *inventory* ERP this is core, not garnish.
6. **Inventory movement report — absent from Feature 21's list.** Stock position is specified;
   the movement/audit view (every competitor inventory product ships one — §8 item 9) is not,
   even though the feature-07 stock log exists to feed it.
7. **Stocktake/count variance reporting — not listed.** Feature 20 posts count adjustments, but
   Feature 21 has no counts-vs-expected variance report (Unleashed prints count lists and flows
   adjustments to the GL; Brightpearl supports stock taking). Small addition, closes the loop.
8. **Published/snapshot reports (period-end sign-off) — absent.** Spec has async CSV exports but no
   immutable published snapshot + footnotes (Xero Publish, Cin7 Publish) and no period-end pack
   (Xero Reconciliation pack). CSV downloads can be re-run differently tomorrow; accountants want
   the frozen artefact.
9. **PDF (and spreadsheet) export — spec is CSV-only.** Every competitor exports PDF + spreadsheet
   (Xero also Google Sheets; Cin7 RTF). Accountant-facing artefacts (P&L, TB, VAT) are PDF-first
   in practice; CSV is the analysis format. "CSV-only" will be felt immediately.
10. **Dashboard curation is unspecified.** Spec says "KPI strip and charts" without naming KPIs or
    customisation. The convergent competitor default is: per-bank-account cash widgets (account
    selectable), invoices owed / aged debtors, bills to pay / aged creditors, profit (net/gross +
    margin), stock on hand value, open PO value, reorder/low-stock alerts — with show/hide
    widgets and drill-through on tiles (§9.5–9.6). Also missing: any KPI *definitions* published
    like Unleashed/Xero-Analytics do.
11. **Favourites/saved report setups — absent.** Every competitor has favourites or saved layouts
    (Xero custom reports, Sage Favourites, Cin7 favourites+layouts, Unleashed shared grid layouts,
    Brightpearl preset views). Feature 22's query writer is not a substitute for "re-run last
    month's aged debtors with Thursday's parameters one click away."
12. **VAT: deliberate divergence to note, not just a gap.** Spec exports boxes 1–9 figures as CSV
    for accountant/bridging and stores no HMRC credentials (ADR-0021). All UK-native competitors
    (Xero incl. bridging mode, Sage, Brightpearl, FreeAgent) additionally *submit via MTD*, lock
    included transactions, and show box-detail breakdowns (§9.9, §1.4, §2.4). Our export carrying
    "the figures behind them" aligns with the breakdown expectation — good — but UK SMEs raised on
    those products will expect one-click MTD submission as table stakes. This is a recorded v1
    decision; flagging so the roadmap conversation is explicit, not accidental.
13. **Aged summary/detail pairing and credit-limit context.** Spec defines one aged AR and one aged
    AP report (grouped by control account — stricter than competitors, keep it). Xero's
    summary→detail click path and credit-limit/available-credit columns, and Sage's Detailed
    toggle, are the expected UX; our spec's pagination has to carry the detail level alone.
14. **Ratio/efficiency KPIs**: debtor days (Sage 50), stock turns & average days to sell
    (Unleashed), top-5 customers/suppliers (Sage 50), days-to-pay (Xero sister report). Spec has
    supplier performance but no debtor/stock efficiency measures anywhere, dashboard included.
15. **Inventory aging / days-in-stock beyond the optional dormant report.** Cin7 buckets
    0–30→>180 days; Unleashed uses Sale Days + BI stock age. Our spec's dormant report is
    *optional* ("optionally"); competitors treat stock age as a standard column/report. Consider
    promoting it from optional.
16. **Scheduled/emailed delivery — absent, but competitors mostly gate or omit it** (§9 limits).
    Listed for completeness: adding it later costs little if export jobs (already specified) can
    be scheduled; specifying it now is *not* required for parity.

### 10.3 Where our spec is already stricter/better than competitors (keep)

- Aged AR/AP grouped by snapshotted control account with totals reconciling to the trial balance —
  Sage publishes troubleshooting guides for exactly the mismatches our design precludes (§2.3
  related articles; §1.3 Xero asserts the same invariant we enforce by construction).
- Reports read posted records only, reversals handled explicitly — competitors vary (Xero invoice
  summaries include voided by default unless filtered; Cin7 TB docs warn about GRNI/manual-journal
  divergence). Our rule is cleaner; the Transactions-vs-SOH difference report idea (Cin7) is worth
  stealing *if* our GRNI-style gaps can drift.
- VAT credit-notes-in-issue-period and opening-items-excluded rules are stated precisely; FreeAgent/
  Xero equivalents are implicit in box listings. Good.
- One calculation service feeding screen + export (VAT) matches Sage/Xero behaviour.

---

## 11. Suggested v1 catalogue adjustments (for the Feature 21 owner to accept/reject)

1. Add **Balance Sheet (as-of, with comparatives)** and **Cash Summary / Statement of Cash Flows**
   to the financial catalogue; add **comparative periods** to P&L.
2. Add **drill-through** (report line → account transactions / invoice & payment detail) as a
   stated requirement, incl. aged summary→detail.
3. Add **sales analysis: revenue & margin by product and by customer** (margin = sell − WAC cost,
   mirroring Unleashed/Cin7), **inventory movement report**, and **stock-count variance report**.
4. Add **published snapshot** (immutable, footnotable) for period-end reports and a
   **period-end pack** (TB + BS + aged summaries + bank rec summary) as a saved bundle.
5. Extend exports to **PDF + CSV** (XLSX optional); keep async jobs.
6. Specify the **dashboard KPI list + widget show/hide + per-bank-account selection + tile
   drill-through**, and publish each KPI's formula in-product.
7. Add **favourites/saved parameter sets**; promote dormant-stock to a standard stock-age view.
8. Keep deliberate divergences explicit: no HMRC MTD submission in v1 (ADR-0021), post-closing TB
   secondary, DIM-07 scoped to financial reports if cost bites.

*End of research file. All factual claims above cite official vendor URLs inline; marketing-only
claims are labelled. Unverified items are marked "?" / "not verified" rather than asserted.*
