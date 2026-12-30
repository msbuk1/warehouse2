# Design System

Warehouse 2 is a modern business application: light panels on a quiet background, a dark blue sidebar, plain sentence-case wording and one accent colour. Each user chooses a theme and a spacing. Every component and page **must** follow the rules below.

## Non-negotiables

1. **Use the tokens.** Colours, sizes and spacing come from `frontend/src/styles/globals.css`. Never write a palette hex value or a fixed font size in a component.
2. **Every screen works in all four themes and both spacings.** Check light, dark, colour blind, comfy and compact before a page is finished.
3. **Colour is never the only signal.** Every status has an icon and a word as well as a colour.
4. **Plain wording.** Sentence case everywhere. No capitals for emphasis, no brackets around labels, no text drawings used as icons.
5. **Readable text.** Text has a contrast of at least 4.5:1, and control borders and focus outlines at least 3:1. `e2e/theme.spec.ts` measures the text pairs in every theme.
6. **One primary button per page or dialog.**
7. **No screen renders an unbounded list.** Every list pages on the server, shows the total count, and runs search and filters on the server. Anything that can grow past 50 rows pages or virtualises — list screens, document lines, price list rows, worklists, pickers. Pickers search the server as you type and never stop silently at a fixed number of records. Deep scroll is a defect, not a layout choice. (Audit: `docs/02-reviews/2026-12-26-list-pagination-audit.md`.)

## Stack

- React, TypeScript and Vite. TanStack Router and Query. React Hook Form with Zod.
- Tailwind CSS v4 set up in CSS (`@theme inline` in `globals.css`). There is no `tailwind.config.ts`.
- **Icons:** Lucide React, outline only, `stroke-width` 1.75, 16–18px. An icon-only button always has an `aria-label`.
- **Fonts:** Inter (`--font-ui`) for the interface. Geist Mono only for code, SQL and permission codes. Both are bundled, so nothing loads from another site.
- **API client:** generated from the OpenAPI contract.

## Themes and spacing

There are four ready-made themes and two spacings. They are personal settings. Users choose the theme on their **User profile** page, which also has **Reset to default**, and the spacing under **Layout** in the user menu.

| Choice | `<html>` | Cookie | User column | Values | Default |
|---|---|---|---|---|---|
| Theme | `data-theme` | `theme` | `theme` | `standard`, `colour-blind` | `standard` |
| Light or dark | `class="dark"` | `theme-mode` | `theme_mode` | `light`, `dark` | `light` |
| Spacing | `data-density` | `density` | `density` | `comfy`, `compact` | `comfy` |

- The script in `index.html` reads the cookies before the first paint, so the page never flashes the wrong theme. A missing or unknown value uses the default.
- A theme change is applied at once, written to the cookies and saved with `PATCH /api/v1/auth/preferences`. If saving fails, the choice stays on that device and a message says so.
- A layout change is saved first, then the page reloads. If the page may hold unsaved work, it asks before reloading. If saving fails, nothing changes and a message says so.
- Signing in applies the saved choice. A user with no saved choice gets the defaults. Signing out leaves the cookies in place.
- Migration `20261227_0058` moved the earlier COBALT and PETROL choices to `standard`.

### Surfaces, text and actions

The colour-blind themes use the same values as light and dark for everything in this table.

| Token | Light | Dark | Use |
|---|---|---|---|
| `screen` | `#f3f5f9` | `#0f131b` | Page background |
| `screen-soft` | `#ffffff` | `#181d27` | Panels, dialogs, top bar |
| `screen-deep` | `#e9edf4` | `#242b38` | Read-only fields, empty states, group heads |
| `hover` | `#f4f6fa` | `#1e2430` | Row hover |
| `field` | `#ffffff` | `#0f131b` | Editable fields |
| `ink` | `#141a26` | `#eef1f7` | Body text and headings |
| `ink-dim` | `#4b5568` | `#aeb8ca` | Labels, notes and secondary text |
| `line` | `#dce1ea` | `#2d3545` | Dividers and panel edges |
| `line-strong` | `#7d8799` | `#76829a` | Control borders |
| `primary` | `#0f4fd6` | `#8ab2ff` | Primary button, selected control |
| `primary-foreground` | `#ffffff` | `#0b1020` | Text on `primary` |
| `primary-text` | `#0f4fd6` | `#8ab2ff` | Links |
| `reverse-bg` | `#e4ecfc` | `#26334d` | Selected row, active tab, picker highlight |
| `ring` | `#0f4fd6` | `#8ab2ff` | Focus outline |
| `nav-bg` | `#0b1f5c` | `#0a163d` | Sidebar |
| `nav-ink` | `#cdd7f3` | `#c0cdf0` | Sidebar text |
| `nav-active` | `#ffffff` | `#8ab2ff` | Current page in the sidebar |
| `nav-active-ink` | `#0b1f5c` | `#0a163d` | Text on `nav-active` |

### Status colours

Text colour on background colour. The colour-blind themes use blue, amber and plum, never green against red.

| Status | Light | Dark | Light, colour blind | Dark, colour blind |
|---|---|---|---|---|
| **Info**: neutral, open | `#0f4fd6` on `#e4ecfc` | `#8ab2ff` on `#26334d` | `#0f4fd6` on `#e4ecfc` | `#8ab2ff` on `#26334d` |
| **Success**: done, posted, paid | `#0b6b3a` on `#e2f4ea` | `#63d297` on `#123524` | `#ffffff` on `#00408f` | `#0b1020` on `#a9d4ff` |
| **Warning**: needs attention, overdue | `#7a4b00` on `#fdf0d3` | `#f3c04b` on `#3b2d0b` | `#141a26` on `#ffc24a` | `#0b1020` on `#ffb000` |
| **Danger**: cancelled, failed, error | `#b3202a` on `#fde8e8` | `#ff9a9a` on `#451d20` | `#ffffff` on `#7d1145` | `#ffffff` on `#c23c89` |

### Chart colours

These are the COBALT chart sets measured in `docs/02-reviews/2026-12-20-business-theme-research.md`, where the closest pair in each set clears the project targets of 40 Delta E in normal vision and 20 in each colour-vision simulation. The colour-blind themes use the same sets. A replacement set must meet the same targets.

| Token | Light | Dark |
|---|---|---|
| `chart-1` | `#0043ce` | `#a6c8ff` |
| `chart-2` | `#947100` | `#42be65` |
| `chart-3` | `#2f4a0b` | `#f1c21b` |
| `chart-4` | `#0081a1` | `#ff7eb6` |
| `chart-5` | `#711e6c` | `#be95ff` |

Charts always have a legend or direct labels, and the values are available as text or a table. No gradients and no 3D. Do not put text on top of a chart colour.

### Sizes and spacing

| Token | Comfy | Compact | Use |
|---|---|---|---|
| `text-title` | 26px | 20px | Page title |
| `text-xl` | 18px | 16px | Dialog title |
| `text-lg` | 15px | 13.5px | Panel title |
| `text-md` | 14px | 13px | Body, fields, table cells |
| `text-sm` | 13px | 12px | Labels, table heads, buttons |
| `text-xs` | 12.5px | 12px | Hints and small notes |
| `control` | 38px | 32px | Field and button height |
| `control-sm` | 34px | 28px | Small button, field in a line table |
| `nav-row` | 36px | 29px | Sidebar row height |
| `cell-y` | 11px | 5px | Table cell padding, top and bottom |
| `space-4` | 16px | 11px | Panel padding and gaps between panels |

Touch screens use 44px controls and sidebar rows (40px for small controls) in both spacings.

## Typography

- Weights: 400 for body text, 500 or 600 for labels and buttons, 600 or 700 for headings.
- Numbers use `tabular-nums`, set on `body`. Amounts and quantities are right-aligned.
- No italics or underline for emphasis. Use weight.

## Wording

- Sentence case for labels, buttons, headings, statuses and messages: "New purchase order", "Partially received".
- On-screen text is a label with a fixed key (ADR-0054): `t("sales.new-order", "New order")` from `@/lib/labels`. Use `tn` when the wording depends on a number, and `tx` when part of the sentence is formatted.
- Write a whole sentence as one label with `{placeholders}`. Do not join pieces, because word order differs between languages.
- Never compare a label in code, and never save one. Compare the code or key behind it.
- Allow for text about 40% longer than English: let labels wrap and avoid fixed widths.
- After adding or changing a label, run `npm run labels` in `frontend`. `npm run lint` fails if you forget.
- Keep real codes and abbreviations as they are: SKU, VAT, GRN, `PO-20261210-011`.
- Status codes from the API arrive in capitals. Show them with `sentenceCase()` from `@/lib/wording`. `StatusPill` does this itself.
- Feature 38, slice 4 changed every screen built before the new look to plain wording, one area at a time. New screens follow these rules; `node scripts/plain-wording.mjs --check` in `frontend` lists any old wording that is left.
- Error messages say what is wrong and what to do. No "Oops", no exclamation marks, no emoji.

## Layout

### App frame

- **Sidebar:** 236px, full height, dark blue in every theme. It scrolls on its own. On desktop it can collapse to a 68px icon rail; the choice is remembered on the device.
- **Top bar:** 58px, sticky, `screen-soft`. The help icon and the user menu are on the right.
- **Main:** breadcrumb, page header, then panels. It uses the full width.
- **Status bar:** one quiet line at the end of the page with connection, currency, time, user and version.
- **Record inspector:** only for reporting users who switch it on (feature 40). A 30px tab (40px on a touch screen) sits on the right-hand edge at every width, and the page keeps that much room free so the tab never covers a control. On desktop with the assistant panel docked open, the closed tab sits against that panel's left edge instead of covering it; with the inspector panel itself open, tab and panel shift left of the assistant too and stack over main. It opens a side panel over the page.
- **Assistant panel:** a 480px column docked beside main on desktop (above 980px), so opening it shrinks the page instead of covering it. At 980px and below it slides over the page. It does not print.

### User menu

A round profile icon at every width. It opens a menu with the user's name and role, **User profile**, **Layout** (Comfy or Compact, with a tick on the current one) and **Sign out**. The arrow keys move through it, `Escape` or a click outside closes it, and focus returns to the icon. Put new personal settings on the User profile page, not in the top bar.

### Help icon

A question mark just to the left of the user menu. It opens the company's help site in a new tab, as does `F1`. An administrator sets the address under **System > Settings**; while it is blank there is no icon and `F1` is left to the browser (UI-08).

### Sidebar

A single-open accordion. All groups start closed; the group that holds the current page has a dot. Opening a group closes the other one. Each parent has an icon, `aria-expanded` and `aria-controls`. At 980px and below it is a drawer: focus is trapped, `Escape` closes it, focus returns to the menu button and `main` is `inert` while it is open. On desktop the sidebar can collapse to a 68px icon rail: each item shows its icon instead of its label (the label stays as the accessible name and hover title), the current page's dot stays on the group icon, and the brand becomes a home icon link. Opening the assistant panel at narrow desktop widths (980px to 1280px) collapses the rail for as long as the panel is open, unless the user toggles the sidebar themselves.

### Shape

- Panels have a `--radius-card` (12px) corner and a 1px `line` border. Controls have a `--radius-control` (8px) corner. Status pills are fully round.
- Shadows are only for things that float: the user menu, dialogs and messages.
- Dividers are solid 1px lines, never dashed.

### Widths

| Width | What changes |
|---|---|
| ≤1100px | The User profile page uses one column; the side panel of a form or document moves below the content |
| ≤980px | The sidebar becomes a drawer; key figures and document details use 2 columns |
| ≤760px | Dialogs use the full width; filters stack |
| ≤620px | Forms and document details use one column |
| ≤430px | Page and filter buttons stack |

The page itself never scrolls sideways. A wide table scrolls inside its panel.

## Page patterns

Every module reuses these. Do not invent a new layout for a module.

### Page header

Breadcrumb, title, one-line subtitle, and actions on the right with the primary action clearly marked. A document shows its status pill before the actions.

### List

One panel holds the whole list, top to bottom:

1. **Filters:** search first, then the selects, with **Apply** and **Reset** on the right. Labels sit above the controls. Filters apply only on **Apply**.
2. **Bulk actions**, where the list has them: the number selected, then the actions. They are disabled while nothing is selected.
3. **Table:** see Data table. No more than two actions in a row; the rest live on the record.
4. **Foot:** the range shown and the page buttons.

A document list may have key figures above the panel. A two-line cell is allowed for a supplier or document reference.

### Lists and pagination

- List screens page on the server. Default page size 20, never more than 100 rows rendered at once. The table foot always shows the range and the total ("Showing 1–20 of 342").
- Search, filters and sorting run on the server, not on the rows already loaded. Changing a filter returns to page 1.
- The same applies inside documents and editors: order lines, invoice lines, price list products, count lines and journal lines page or virtualise once they can pass 50 rows. Editing state, selection and totals must survive moving between pages; totals always cover the whole document, never just the visible page.
- Worklists (allocation, approvals, suggestions) are lists and follow the same rule. A worklist must never hide work beyond a silent cap.
- Pickers and dropdowns search the server as you type. Fetching "the first 100" and stopping is forbidden: if a result is capped, the screen says so and tells the user to search to narrow it.
- Reports page like lists. Exporting everything is a separate, explicit action, never the default render.
- Small fixed sets that cannot grow (statuses, VAT codes, themes) may render in full. If a set can grow with trading, it pages.

### Form

- Sections are panels, stacked beside a 300px side panel with status, history and destructive actions.
- Two columns of fields. The label sits above the control, the hint and error below it. Required fields have a mark.
- A record from another table is chosen with the record picker, never typed.
- **Save** is in the page header.

### Document

- The title is the document number. The subtitle gives type, party, site and currency.
- **Progress strip** under the header, one step per status. Purchase order: Planned, Entered, Confirmed, Partially received, Received, Closed. Sales order: Planned, Entered, Acknowledged, Allocated, Shipped, Invoiced, Closed. Confirmed and Acknowledged mean that *our* confirmation has been sent. Show the word, not the numeric code.
- Receipts, stock movements, adjustments, journals, invoices and payments have no progress strip. They post when they are entered and cannot be edited; a mistake is corrected with a reversal, credit note or return. Only planning proposals and stock counts have a draft.
- **Lines** are a table that scrolls inside its panel, with totals below on the right.
- **Side panel:** checks, party, related documents, history. An empty section says so in words.

### Editing order lines

| Column | Behaviour |
|---|---|
| SKU | **Browse** opens the record picker |
| Description, UOM | From the product, read-only |
| Quantity | More than 0 |
| Unit cost or price | 0 or more |
| Discount % | 0 to 100 |
| Line total | Calculated, never typed |

- **Add line** adds one empty row and moves to its SKU. Picking a product does not add a row.
- Totals update as the user types, using `Decimal` or whole pence, never binary floating point.
- **Save** is always available. **Confirm** stays disabled until there are no errors, the required fields are set and any approval is given. The checks panel shows what is missing.
- There is no autosave. Unsaved changes are shown, and leaving the page warns. Removing a filled line asks first.
- `Enter` moves down the column and does not submit. `Escape` closes only the record picker.

### Journal entry

A document with account, description, debit and credit columns. Each line has a debit or a credit, not both. Total debit, total credit and the difference are always visible, and **Post** stays disabled until the journal balances. There is no draft. A posted journal is read-only and is corrected with a reversing journal.

### Dashboard

Four key figures, then panels in 2 columns (1 at 1100px and below). Charts are 180–240px tall. Every panel has a heading and a proper empty state.

### Reports

Parameters above, results below, with **Run** as the primary action and **Export CSV** and **Print** on the results. Show the period and the time the report ran. A report is a table or a chart, not both by default.

### Actions

- An action that changes a document's state asks for confirmation. A destructive one uses the danger button.
- There are no overflow or right-click menus. The user menu is the only menu.
- Keyboard order follows the page order.

### Print

A4 portrait with 12mm margins, black on white. The sidebar, top bar, actions, filters and side panel are hidden. The foot of the page repeats the document number, time and user.

## Components

- **Button:** `default` has a border; `primary` is solid; `danger` has a red border and turns solid on hover; `text` looks like a link; `small` is for tables.
- **Fields:** `field` background when editable, `screen-deep` when read-only. An error has a `destructive` border and a message under the field, linked with `aria-describedby`.
- **Status pill:** icon, word and a soft background. Use the tone, not a colour:

  | Tone | Use |
  |---|---|
  | `default` | Open, confirmed, active |
  | `muted` | Draft, entered, inactive, archived |
  | `warning` | Partly done, overdue, needs attention |
  | `success` | Done, posted, paid |
  | `danger` | Cancelled, failed |

- **Data table:** heads in `ink-dim`, 1px dividers, `hover` on the row under the pointer, `reverse-bg` on selected rows. Text is left-aligned, numbers right-aligned.
- **Dialog:** the native `<dialog>`, at most `min(560px, 100vw - 28px)` wide, with a title, a body and a foot. The primary action is on the right.
- **Query popup:** the one larger dialog, at most `min(1240px, 100vw - 28px)` wide: views on the left, the SQL editor and results on the right. It closes with Close or `Escape`, and keeps what was written. At 760px and below the views sit above the editor.
- **Record picker:** search has focus when it opens and filters as the user types. Up and Down move, `Enter` selects, `Escape` closes, and focus returns to the field.
- **Switch:** a native `<button role="switch">` for a personal setting that is saved at once. The knob's position shows the state, not only the colour. If saving fails, it does not move and a message says so.
- **Side panel:** at most 480px wide with a left border and no shadow, over the page without blocking it, so the page keeps its edits and scroll position. The assistant panel is the exception on desktop: it docks beside main as a layout column instead (see App frame). The head and foot stay and the body scrolls. Focus moves to its heading; `Escape`, Close or the tab closes it, and focus returns to the tab. A switch under its heading changes between views of the same record, such as **Fields** and **Related records**. It does not print.
- **Message (toast):** bottom centre, one at a time. It appears in 140ms.
- **Empty state:** says what is missing and what to do next. No illustrations.
- **Focus:** a 2px `ring` outline that is always visible. Never `outline: none` without a replacement.
- **Movement:** only the message and the sidebar arrow. `prefers-reduced-motion` turns them off.

Layers, lowest first: sticky top bar 30, record inspector tab and panel 35, drawer backdrop 40, drawer 50, message 80, skip link 100. Dialogs use the browser's top layer.

## Accessibility

- Use native elements: `<button>`, `<dialog>`, `<label>`. Use `aria-pressed` for toggles and `aria-invalid` for fields with errors.
- Keep the skip link, the `sr-only` labels and `[hidden] { display: none !important }`.
- Controls are at least 28px tall with a mouse and 40px on a touch screen.

## History

The earlier COBALT and PETROL terminal look, with square corners, capitals and bracketed buttons, was replaced on 2026-12-27 (ADR 0050). Its measurements are in `docs/02-reviews/2026-12-20-business-theme-research.md`.
