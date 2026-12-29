# Warehouse² User Manual

Welcome. Warehouse² helps a small distribution business run its day-to-day
trading in one place: customers and suppliers, products and stock, sales
orders through to delivery and invoicing, purchase orders through to goods
receipt and payment, and the ledger and reports behind it all.

This manual is organised around the things you work with, not around how the
system is built. Each chapter explains what an object is, what you can do
with it, and the business rules that affect you — for example why an order
cannot be acknowledged over a customer's credit limit, or why a purchase
invoice cannot be recorded before goods arrive.

## Contents

1. [Getting started](01-getting-started.md) — signing in, finding your way
   around, and the ideas that recur everywhere.
2. [Customers, suppliers and products](02-core-objects.md) — the master
   records everything else builds on.
3. [Warehouses and stock](03-warehouses-and-stock.md) — locations, balances,
   movements, counts and valuation.
4. [Selling: orders to delivery](04-sales-flow.md) — pricing, credit,
   acknowledgement, allocation, picking and dispatch.
5. [Buying: orders to goods receipt](05-purchasing-flow.md) — purchase
   orders, supplier items, receiving and discrepancies.
6. [Invoices, payments and the bank](06-invoices-and-payments.md) — sales
   and purchase invoices, receipts, payments, statements and reconciliation.
7. [The ledger and reporting](07-ledger-and-reporting.md) — chart of
   accounts, journals, periods, VAT and reports.
8. [System and administration](08-system-and-admin.md) — users, permissions,
   approvals, document layouts and custom labels.

## How to read this manual

- The manual describes the system as it is today. Everything here is
  available now; features that are planned but not built are simply not
  described yet, and arrive in the manual when they ship.
- Amounts, dates and quantities in examples are illustrative.

Warehouse² is under active development. If a screen differs from this manual,
the screen is right and the manual needs an update — please tell your
administrator.

## For maintainers

Status: **Reference** in the `docs/README.md` authority order. The manual
restates the canonical model for end users; it never overrides it and is
never a second source of truth.

- **Scope:** completed features only — the features marked Done in
  `plans/warehouse2-erp-core/REQUIREMENTS.md`. Planned or in-progress
  features stay out until their feature PR lands.
- **Structure:** chapters group related objects. Every object section is
  concept → tasks → rules, in plain English.
- **Traceability:** each object section ends with a source-only footer
  listing the rule IDs it covers, for example
  `<!-- rules: O2C-11, O2C-18 -->`. Readers never see rule IDs.
- **Accuracy:** every feature PR updates the manual sections its change
  affects. This is an acceptance line in the feature template (issue #149).
- **Exclusions:** no competitor names or comparisons (from
  `docs/02-reviews/` research), no machine or local filesystem paths, no
  credentials, no internal route or screen names.
- **Publishing:** repo Markdown first; a wiki may mirror it later.
