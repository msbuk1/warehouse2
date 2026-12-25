# Feature 37 — Recurring Invoices and Orders

**Status:** PROPOSED. Drafted 2026-12-25; recommendations accepted by
product owner.

**Depends on:** 14/31 (pricing), 15 (sales orders), 17 (sales
invoices), 32 (currency price lists). SMTP sending separate.

**Goal:** Schedules that generate draft invoices/orders from a
template document on a calendar pattern, with dynamic or fixed
pricing.

**Candidate rules (provisional IDs — confirm against canonical model):**
- **RI-01:** A schedule holds a template document, created as a
  template or cloned from an existing invoice/order ("make this
  recurring"). One mechanism, two entry points. Template edits affect
  future generations only.
- **RI-02:** Pricing per schedule: dynamic (default; product+qty,
  price resolved at generation from feature 31 hierarchy incl.
  currency lists) or fixed (agreed price verbatim). Price-movement
  warning when generated total moves > configured % vs last
  generation. VAT resolved at generation, never frozen.
- **RI-03:** Frequency every N days / N weeks / N calendar months.
  Monthly anchor: day of month (incl. last day) or nth weekday
  (first Monday, last Friday). Weekly anchor: weekday.
- **RI-04:** Generation creates a draft invoice or draft sales order
  (selectable). Draft-and-confirm default; auto-post opt-in per
  schedule. Generation lead time X days before invoice date.
- **RI-05:** Catch-up policy configurable (generate missed with
  original dates flagged, or skip); default generate. Failed
  generation (credit hold, missing price) goes to exception list;
  schedule never advances silently past a failure.
- **RI-06:** Start date, optional end date or occurrence count;
  next-run date computed and displayed; pause/resume/end lifecycle.

## Requirements

- **Template:** customer, currency, lines (product/service, qty,
  fixed price if fixed mode), description placeholders
  {period_start} {period_end} {month_name} {year} substituted at
  generation. Pro-rata first/last period option for monthly
  schedules.
- **Schedule list:** next run, last generated document, status,
  next-generation value preview at current prices vs last value.
- **Generation run:** background job on due dates; idempotent per
  schedule+period; generated documents link back to schedule and
  period.
- **Exceptions:** failures and price-movement warnings in one list
  with retry/skip actions.

## Out of scope

Direct Debit collection (GoCardless-type integration separate),
usage/metered billing, subscription proration engines beyond
first/last period pro-rata, recurring purchase invoices (journal
templates 06B cover recurring journals).
