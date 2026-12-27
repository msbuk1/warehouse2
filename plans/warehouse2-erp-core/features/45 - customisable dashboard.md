# Feature 45 — Customisable Dashboard

**Status:** PROPOSAL 2026-12-27. Research and brief only; no code, and no
build decision taken yet. Feature number 45 allocated by Matt on 2026-12-27
(42 agreements and 43 rebates are reserved, 44 is MTD VAT submission).

**Maintainer requirement (2026-12-27):** a user-customisable dashboard based
on a saved shared query report. Each widget is configurable for its base query
plus the type of tile — KPI, graph, list and so on. Where a list item is a
key — a customer, supplier, item or document number — the widget allows a
hyperlink through to that record. Hidden-by-permission widgets must reflow so
no blank space is left.

**Depends on:** 21 (reporting and dashboard), 22 (query report writer), 38
(modern interface), 40 (record inspector field catalogue). The dashboard
reflow fix recorded on 2026-12-27 is slice 1 and can land independently.

**Goal:** let each user build a working dashboard from saved shared queries,
so the home screen shows the numbers and lists that matter to their role and
clicks through to the underlying records.

## Brief

Matt, 27 December 2026: "record a feature for user customisable dashboard, based on a saved shared query report."

## Idea

Each user can build their own dashboard from widgets, where a widget is based on a saved shared query report from the Query Writer. The saved query is the data source; the widget presents it as a number, a small table or a chart. Sharing a query report shares the widget definition, so a manager can publish a standard dashboard for a team and each user can still arrange their own.

## Shape

- Widget types: single figure, table, bar/line chart, all driven by the saved query result shape.
- Layout per user: add, remove, reorder, resize; layout saved per user, with a shared default layout an administrator can publish.
- Permissions follow the query: a widget only shows if the user holds the reporting permission and the query is shared with them; hidden widgets reflow so no blank space is left (fix recorded 27 December 2026).
- Refresh on view, with the query run through the read-only reporting login like every Query Writer run.
- Builds on feature 40 field catalogue and saved queries; no new data access path.

## Sequencing

After the dashboard reflow fix and Jan's wording pass.

## Widget configuration (Matt, 27 December 2026)

Each widget is configurable for its base query plus the type of tile: KPI, graph, list and so on. Where a list item is a key — a customer, supplier, item or document number — the widget allows a hyperlink through to that record, so the dashboard is a working surface rather than a picture.

## Peer research and recommendation

## What peers do

### SAP Business One cockpit
- Fiori-style cockpit: user adds/moves/deletes widgets from a Widget Gallery; types are dashboards (charts), KPI, business-object count (number returned by a query), workbench, common functions, recent updates.
- KPIs can be based on analytic views, calculation views, and system/user queries — the closest ERP precedent for "saved query as widget source". KPI tile: large value, colour vs target, trend arrow, date range.
- Clicking a KPI/dashboard widget launches an advanced dashboard (supplementary cockpit) with related charts — drill is to more analytics, not directly to a master-data record. Query-Manager authorisation gates designing; gallery only shows widgets the user is authorised for.
- Lesson: gallery + authorisation-filtered catalogue works; drill-to-analytics is weaker than Matt's drill-to-record.

### Dynamics 365 Business Central Role Center
- Cues: numeric tiles (integer/decimal only) in groups on a role-tailored home page; favourable/unfavourable styling by threshold expression; wide layout for money values.
- Click a cue → pre-filtered list of underlying records (FlowField drill-down is automatic). This is the best ERP drill model: tile → list → record.
- Weakness: cues are developer-defined in AL; no-code tile building is a paid add-on market (e.g. BeyondCues). Layout is role-defined, personalisation limited.
- Lesson: copy cue semantics (count/sum, threshold colour, click to filtered list); beat it by letting users build tiles from saved queries without code.

### Odoo
- Every list flips to pivot/graph; save as favourite, optionally share with all users / named users. Insert pivot/list into a spreadsheet dashboard (Enterprise) where it stays live and refreshes; My Dashboard (Community) stacks personal views, no KPI tiles, no sharing.
- Shared dashboard must recompute per viewer with viewer's record rules — the key permission lesson: one definition, numbers scoped to who is looking.
- Lesson: saved-view-as-widget is proven; paywalling dashboard building is exactly the gap Warehouse² can exploit.

### Xero
- Homepage widgets: show/hide/resize/drag, layout unique per user, widget library. Analytics dashboards: graph widgets with period comparison, 2–4 columns, share via live link (view-only, fixed or rolling refresh), scheduled export.
- Widgets are vendor-defined; no user query as source. Drill is into summary detail, not arbitrary records.
- Lesson: per-user layout editing UX (Edit homepage mode, drag, resize presets) is the bar for usability; content model is too closed to copy.

### Metabase
- Dashboard = cards, each card is a saved question (query builder or SQL) plus visualisation. Collections/folders carry permissions; sharing a dashboard shares definitions, data permissions still apply per user.
- Click behaviour per card and per column: drill-through menu (filter by value, see records, break out), custom destination (dashboard/question/URL with clicked value substituted), or cross-filter the dashboard. ID cells link to record detail.
- Drill-through requires query-building permission on underlying data — permission-aware interactivity.
- Lesson: this is the reference model. Card = saved query + viz + click behaviour; column-level click config is how key hyperlinks should work.

### Grafana
- Panel = query + visualisation on a grid; dashboard JSON stores definitions, never data; every panel re-queries on load/refresh interval. Variables parameterise queries dashboard-wide. Data links pass clicked values into URLs/other dashboards. Folders carry permissions, dashboards inherit.
- Lesson: definition-not-data, grid coordinates, refresh interval with minimum, folder/collection permissions. Overkill for ERP users in raw form; borrow mechanics, not complexity.

## Recommendation for Warehouse²

Build it as **Metabase's card model with Business Central's drill semantics**, inside the existing Query Writer security contract. No new data path: widgets run saved queries through the read-only reporting login over the 11+ reporting views, so feature 40 sensitivity and location scoping hold automatically.

### Widget definition
A widget is a saved shared query + tile configuration, stored once, referenced by dashboards:
- **Tile types v1:** KPI (single value, optional target + favourable/unfavourable threshold colour, trend vs previous period if query returns two values), graph (bar/line, category + measure columns chosen), list (top-N rows, chosen columns), count (row count, B1-style). Pivot later if asked.
- **Column roles:** query result columns are tagged by the widget author: measure, category/date, or **key** (customer / supplier / item / document type + number). Key columns render as hyperlinks to the record screen — this is Matt's requirement and Metabase's per-column click behaviour, made declarative instead of URL-templating.
- **Click behaviour:** KPI/count tile click → the saved query opened in Query Writer (or filtered list where the query maps to one entity); list key click → record; graph point click → Query Writer filtered by that category value. No arbitrary URL destinations in v1 (injection/phishing surface, no ERP need).

### Sharing and permissions
- Saved query sharing is the gate: private / shared with roles / shared with all reporting users. A widget only appears if the viewer can run its query; numbers always computed as the viewer (Odoo lesson), never as the author.
- Dashboard layout is per user (Xero model) with an administrator-published default layout per role (BC Role Center model). Users add from a gallery of widgets they are permitted to see (B1 model), drag to reorder, resize by preset spans on a 12-column grid.
- Hidden widgets reflow: grid auto-placement, lone panel spans, KPI strip sizes to tile count — fixes the blank-space finding recorded 27 Dec.

### Refresh
- On view + manual refresh button + optional auto-refresh (1/5/15 min, floor enforced) per dashboard. Show "as at HH:MM" per dashboard. Queries are read-only view scans; cap rows (list top 50, graph 200 points) and reuse Query Writer timeout.

### Slices
1. **Reflow fix** on current dashboard (CSS only) — immediate, independent.
2. **Widget definition + KPI/list tiles** on personal dashboard, gallery from shared saved queries, key-column hyperlinks. Needs saved-query sharing if not already present.
3. **Graph tile + click-to-Query-Writer filtering + role default layouts.**
4. Later: pivot tile, dashboard variables (date range / location pickers parameterising all widgets, Grafana-style), scheduled snapshot email.

### Explicitly not building
Arbitrary URL click destinations, public/anonymous dashboard links, widget data cached as author, spreadsheet-style freeform canvas (Odoo Enterprise model — powerful, wrong complexity for SME distributors), per-widget custom SQL outside Query Writer.

## Open questions for the maintainer

1. Does saved-query sharing already exist in the Query Writer, or is sharing
   part of slice 2?
2. Which tile types are in v1 beyond KPI, graph, list and count?
3. Are role default layouts administrator-published only, or can a manager
   publish for their team?
