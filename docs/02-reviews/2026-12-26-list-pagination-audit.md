# List screens: deep scroll and pagination audit

Date: 2026-12-26. Asked for by the maintainer after seeing deep scroll on
price lists and customer prices. Rule written into `DESIGN.md`
(Non-negotiables, item 7, and Page patterns, "Lists and pagination").

## Headline

The main list screens are fine. The deep scroll lives in editors and
detail screens that render every row they hold, and in pickers that
silently stop at 100 records.

## What already paginates properly

54 list and report screens page on the server, 20 rows at a time, with a
total count and prev/next controls. This includes products, customers,
suppliers, sales and purchase orders, sales and purchase invoices,
payments, receipts, shipments, goods receipts, journals, stock balances,
stock log, lots, price lists, customer prices, discounts, bank accounts,
reconciliation, counts, statements, audit, users and the reporting
screens. The API supports this everywhere it is used: `page` and
`page_size` (1 to 100, default 50) in `backend/app/api/deps.py`, and list
responses carry `pagination.total`.

Note the distinction Matt saw: the price list *list* and customer price
*list* page correctly. Opening one price list does not — see below.

## Worst offenders

| Screen | Behaviour today | Risk at scale |
|---|---|---|
| Price list editor (`pricing/price-list-form-page.tsx`, `price-list-tree-editor.tsx`) | Loads the whole price list and renders every product row in every date range, each with quantity breaks. No paging, no search within the list, no collapse by default. | A distributor price list holds thousands of products. The page becomes a very long scroll of live inputs: slow to open, slow to type in, easy to lose your place. This is the screen Matt named. |
| Customer price editor (same tree editor) | Same as above, per customer. | Same, multiplied by key accounts with large agreed ranges. |
| Document line editors (sales order, purchase order, invoices, returns, counts, journals) | Every line renders as editable inputs in one scroll. | Fine at 20 lines; painful at 200+. Large orders are normal in distribution. Needs paging or virtualised rows while keeping edit state. |
| Pickers and dropdowns (`pageSize: 100`, 227 call sites) | Fetch the first 100 records and stop. No warning when there are more. | Silent truncation: the 101st customer, product or price list simply cannot be picked. Worse than slow — it looks like the record does not exist. |
| Allocation worklist (`fulfilment/allocation-worklist-page.tsx`) | Fetches up to 100 acknowledged orders, renders all, no paging controls. | Busy warehouse hits the silent 100 cap; orders beyond it never show for allocation. |
| Chart of accounts (`ledger/account-list-page.tsx`) | Fetches all accounts (`listAllAccounts`), renders all. | Bounded by chart size, usually hundreds. Slow scroll, no search paging. Low risk, still breaks the rule. |
| Approvals, roles, dimensions, recurring journals, credit policies, periods, document templates, aged debtors | Render everything returned, no paging. | Mostly small, bounded sets today. Approvals and aged debtors grow with trading volume and will need paging first. |
| Query writer results | Pages, but check result cap messaging when a query matches more than the page. | Low. |

## Fix order (suggested)

1. Price list and customer price editors: search within the list,
   collapse ranges, page or virtualise product rows. Editing state must
   survive paging.
2. Pickers: server-side search as you type; never a silent 100 cap. If a
   cap remains anywhere, say "showing first 100, search to narrow".
3. Allocation worklist: proper server paging like the other lists.
4. Document line editors: virtualise or page lines beyond 50.
5. Remaining unbounded lists as their data grows; approvals and aged
   debtors first.

## Rule

See `DESIGN.md`. In short: no screen renders an unbounded list. Lists
page on the server with a total count; search and filters run on the
server; anything that can pass 50 rows pages or virtualises; pickers
search the server and never truncate silently. Feature 38 rewrites
`DESIGN.md` for the new look and must carry this rule over unchanged in
substance.
