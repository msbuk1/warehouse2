# Warehouse 2 — Layout Prototype

Static HTML, CSS and JavaScript for reviewing layout only. No backend, build step, npm, framework or external JavaScript. The screens open directly from the file system.

## Open it

Double-click `prototype/index.html`, or open this file in a browser:

```
C:\Users\msbuk\Documents\warehouse2\prototype\index.html
```

- Geist Mono is requested from Google Fonts. If the machine is offline the page falls back to IBM Plex Mono, Cascadia Mono, SFMono, Consolas or the system mono font.
- Classic / AS/400 is switched in the topbar. The choice is stored in `localStorage` under `warehouse2.prototype.theme` when the browser allows it on `file://`; if storage is blocked, the theme still changes for the current page.
- JavaScript is required because the shared shell is injected on each page. A `<noscript>` message is shown without it.

## Files

| File | Purpose |
|---|---|
| `index.html` | Prototype map, screen links and review questions |
| `dashboard.html` | Operations overview with KPI strip, open PO worklist, charts and reorder watch |
| `products.html` | Product master list, filters, selection and pagination |
| `product-form.html` | Product editor for `FG-001-01 / Industrial Bearing 6204` |
| `purchase-orders.html` | Purchase order worklist, KPI strip and status filters |
| `purchase-order.html` | Purchase order document `PO-20261205-001` and print view |
| `purchase-order-edit.html` | Entered PO `PO-20261206-001` with editable lines, validation, totals and lookup dialogs |
| `reports.html` | Stock valuation report runner with parameters, totals, export and print |
| `styles.css` | Tokens, shell, components, tables, responsive and print styles |
| `app.js` | Shared shell injection, theme, drawer, filters, selection, pagination, order editing, picker, toasts and print |
| `README.md` | This file |

## Screen map

```
WAREHOUSE 2 / PROTOTYPE
|
+- OVERVIEW
|  `- dashboard.html ........... [ DASHBOARD ]
|
+- MASTER DATA
|  +- products.html ............ [ LIST ]
|  `- product-form.html ........ [ FORM ]
|
+- PURCHASING
|  +- purchase-orders.html ..... [ LIST ]
|  +- purchase-order.html ...... [ DOCUMENT ]
|  `- purchase-order-edit.html . [ DOCUMENT · ENTERED ]
|
`- FINANCE
   `- reports.html ............. [ REPORT RUNNER ]
```

## What to try

- **Dashboard** — open `dashboard.html` for the KPI strip, open PO worklist, stock value and goods receipt charts, and reorder watch.
- **Theme** — switch between Classic and AS/400. Classic uses the light hex tokens; AS/400 uses the oklch phosphor tokens, glow and scanlines.
- **Product filters** — search by SKU, name or category; change category, type and status; use `[ RESET ]`; search for a term that does not exist to see `NO MATCHES`.
- **Selection** — check rows to update the bulk bar and the live selection count. Select-all applies to the visible page.
- **Pagination** — products are 10 per page and purchase orders 8 per page.
- **Global search** — the topbar search opens Products with a `?q=` filter.
- **Product form** — the barcode deliberately shows an invalid state. `SAVE DRAFT` simulates a save; `SAVE & CLOSE` simulates save then returns to Products.
- **Purchase order** — the line totals, VAT and received value are static. `PRINT` calls `window.print()`, `COPY` copies the PO number, and the other actions show prototype toasts.
- **Order entry** — open `purchase-order-edit.html`. Changing quantity, unit cost or discount updates the line total, subtotal, VAT, grand total, counts and document checks immediately. The last line deliberately has quantity `0`; `[ CONFIRM ]` stays disabled until it is corrected. `[ SAVE ]` keeps the changes locally. `[ ADD LINE ]` clones a blank row and focuses its SKU button; removing a row with values asks for confirmation.
- **Entered state** — only one blank line can exist at a time, and the `[ UNSAVED ]` marker clears on save or confirm.
- **Lookup dialog** — open the supplier picker with `[ ... ]`, or the product picker from any SKU cell. Type to filter live, use ArrowUp/ArrowDown and Enter, or click a row. Products already on the document carry `[ ADDED ]` but remain selectable. The dialog closes with Escape, `[ X ]` or a selection and returns focus to the trigger.
- **Reports** — open `reports.html`; change parameters, review the 12-row stock valuation that totals £185,058.80, and simulate CSV export and print.
- **Responsive** — below 980px the sidebar becomes a drawer. The drawer closes with Escape, the backdrop or `[ X ]`; focus returns to the menu button.
- **Sidebar accordion** — Overview is a direct link. Every other group is a single-open accordion: all groups start closed, only one can be open, the parent row toggles `[ + ]` / `[ - ]`, and the group containing the current page keeps a 6×6 active dot beside its label even when closed. The open group is not remembered across page loads. The sidebar remains the only scroll container.
- **Print** — use `[ PRINT ]` on the purchase order or the report results panel. The print stylesheet hides the shell, navigation, rail, notes and actions and prints the header, lines and totals.

## What to review

1. Does the shell scale to more modules without becoming noise?
2. Is the density right for data entry and list scanning?
3. Do Classic and AS/400 both hold up, including state and focus?
4. Does the document fit 1440×900 without horizontal scrolling?
5. What is missing for a real ERP: workflows, permissions, audit, document states?

## Decisions and gaps

**Static by design.** There is no persistence, API or business logic. Save, copy, receive, cancel, import, export, new PO, new product, deactivate, add note and view supplier are local or simulated.

**Navigation is mostly stubbed.** Seven review screens are implemented and linked from the sidebar: Dashboard, Products, Product form, Purchase orders, Purchase order, Purchase order entry and Reports. Sidebar items without a link are deliberately inert. Sidebar groups other than Overview are a single-open accordion; the group containing the current page shows a square active dot whether open or closed. Every product row opens the single `FG-001-01` form and every PO row opens the single `PO-20261205-001` document.

**No overflow menus in v1.** Row actions stay inline in the table and the document rail, with bulk actions in the selection bar. There is no per-row context menu or `...` overflow menu anywhere in the prototype.

**Counts.** The Products subtitle reports 12 sample records and 1 inactive. The PO subtitle reports 10 sample records; the KPI strip shows 7 open POs (10 records minus 2 received and 1 cancelled), £37,842.05 unreceived value, no late orders on the worklist as at 2026-12-05, and £12,760.20 received this month. The dashboard reports 07 open POs, £185,058.80 stock value, 03 lines due this week and £12,760.20 received this month; the stock valuation report returns 12 rows and totals £185,058.80.

**PO status accents.** The proposed mapping applies the semantic accent layer on top of the existing markers: ENTERED is muted, CONFIRMED is default, PART. RECEIVED is warning, RECEIVED is success with line-through, CLOSED is muted, and CANCELLED is destructive. AS/400 collapses those accents to ink levels; the bracketed labels, status dots and line-through remain.

**The invalid barcode is a layout sample.** `501234567890` is intentionally 12 digits. The form does not block saving; validation is not wired to the prototype buttons.

**The invalid entered line is deliberate.** `RM-022-01` starts with quantity `0` so the validation, document checks and disabled `CONFIRM` state can be reviewed. Correcting the quantity enables `CONFIRM`; nothing is sent anywhere.

**Some rail content had to be invented.** Supplier contact details, `SUP-0007`, attachment names, requisition and audit entries are plausible filler to review density. All PO line values and totals in the document use the supplied figures.

**Theme scope.** AS/400 is the default, matching `DESIGN.md`. Classic is the light theme only; its dark token set is not exposed in this prototype. Classic is blue-tinted: reverse video and progress fills are blue, and KPI values use blue, teal, amber and green. The `info` token is now documented in `DESIGN.md`. Scanlines and glow exist only on AS/400.

**Responsive choices.** The sidebar drawer starts at 980px; form and document rails stack at 1100px; the form grid becomes one column at 620px. The entered header grid steps from four columns to two at 980px and one at 620px. The record picker fills the viewport at 760px and hides its secondary result columns. The topbar user label is hidden on narrow screens. The status filter packs tightly on phones and scrolls inside its own border if needed. The dashboard grid goes single-column at 1100px, and the report head wraps on narrow screens.

**Document actions.** The five actions are laid out as `BACK / PRINT / COPY` then `RECEIVE / CANCEL` so the document and its action rail fit 1440×900. On mobile the rail follows the document and the line table scrolls horizontally.

**Print.** The print stylesheet is A4 portrait. It is intended for the PO document and `reports.html`, which prints the report parameter summary and table; the dashboard is not designed as a print artefact. The font used by the browser's print output depends on the local font availability.

**No external dependencies.** Only the Google Fonts stylesheet is remote. No icons, image files or JavaScript libraries are loaded. There is no favicon.
