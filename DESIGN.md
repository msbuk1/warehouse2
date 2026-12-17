# Design System

A warm-paper corporate terminal interface in light mode and deep navy in dark mode, with permanent navy chrome and an orange primary: square edges, reverse-video selection, mono type, and a single blinking cursor. **MERIDIAN** is the only shipped theme; dark mode is the default. Every component and page **must** follow the rules below. When in doubt, do less: fewer sizes, fewer effects.

---

## Non-negotiables

1. **Semantic colour only.** MERIDIAN uses its measured accent set for primary actions, state and charts — never gradients, never decorative colour, never colour-only state. Every state also carries a marker, label or weight (see Colours and Themes).
2. **Square edges.** `border-radius: 0` on every element, including dots, scrollbars, and dialogs.
3. **Reverse video is the only hover/focus treatment.** No soft tints, no lift, no opacity fades on text.
4. **Borders define structure; shadows never do.** `glow` is `none` and `scanline` is `transparent` in both modes; MERIDIAN is flat.
5. **Mono type for all UI text**, with uppercase + tracking on chrome labels.
6. **Motion is limited to the cursor blink and a 140ms toast fade.**

---

## Stack

- **Framework:** React + TypeScript + Vite (SPA)
- **Routing / data:** TanStack Router and TanStack Query
- **Forms / validation:** React Hook Form + Zod
- **Styling:** Tailwind CSS v4 (CSS-first config via `@theme inline` in `globals.css` — no `tailwind.config.ts`), with the `@tailwindcss/vite` plugin
- **Components:** shadcn/ui, re-skinned to this system (no default rounded/shadowed look survives)
- **Icons:** Lucide React, monochrome only, `stroke-width` 1.75–2, never filled
- **Fonts:** Geist Mono only (`--font-geist-mono`). Geist Sans is not used for UI.
- **Theming:** `data-theme="meridian"` + `dark` class on `<html>`, initialised before first paint from the `theme` / `theme-mode` cookies; **MERIDIAN is the only theme and dark is the default mode**; no theme library
- **API client:** generated from the OpenAPI contract
- **Utilities:** `cn()` from `@/lib/utils` (clsx + tailwind-merge)

---

## Colours

MERIDIAN is the sole palette: warm cream paper in light mode and deep navy paper in dark mode, with permanent dark navy app chrome and an orange primary. Surfaces are named by depth, not elevation. Tokens live in `globals.css`; derivation and measurements are in `docs/02-reviews/2026-12-17-corporate-theme-research.md` (2026-12-17 addendum).

### Ink & surface tokens

| Token | Light | Dark | Usage |
|---|---|---|---|
| `screen` | `#f4f1ea` | `#121b24` | Page background |
| `screen-deep` | `#ece7dc` | `#0b1219` | Recessed: table head, panel headers/footers, inputs, wells |
| `screen-soft` | `#ffffff` | `#1b2734` | Raised: panels, form sections, KPI cells, columns, hover background |
| `ink` | `#14202b` | `#f2eee5` | Body text, default borders on solids |
| `ink-bright` | `#0a141d` | `#ffffff` | Headings, emphasis, active |
| `ink-dim` | `#4f5a64` | `#c2cad2` | Labels, meta, placeholders, secondary text |
| `ink-faint` | `#5c6670` | `#9fabb6` | Footer, disabled, out-of-range items — **never body copy** |
| `line` | `#d8d2c4` | `#35424f` | Hairline dividers, dashed separators |
| `line-strong` | `#7c7669` | `#8193a2` | Panel and control borders |
| `reverse-bg` | `#14202b` | `#f4f1ea` | Solid fill for hover/selection |
| `reverse-ink` | `#ffffff` | `#14202b` | Text on solid fill |

**Light is warm paper, not green phosphor.** Light `screen` is cream `#f4f1ea` with white `screen-soft` panels; dark mode is deep navy paper with warm off-white ink.

### Accent, chart and effect tokens

| Token | Light | Dark | Usage |
|---|---|---|---|
| `primary` | `#e85d1f` | `#ff8a50` | Solid primary fill (not for text on light) |
| `primary-foreground` | `#14202b` | `#0b1219` | Text/icon on `primary` fill |
| `primary-text` | `#ad4510` | `#ff8a50` | Orange text roles, e.g. primary KPI value |
| `destructive` / `priority-high` | `#b53327` | `#f0796c` | Error/cancel/danger state, priority-high |
| `warning` / `priority-medium` | `#8f5a13` | `#e3b25c` | Overdue/attention, priority-medium |
| `success` / `priority-low` | `#1b6e53` | `#5bc49a` | Done/posted/paid, priority-low |
| `info` | `#2e5e8c` | `#78a9da` | Metric accent for KPI values and charts; never a state marker |
| `ring` | `#2e5e8c` | `#78a9da` | Focus/control accent, rendered as a dashed outline |
| `chart-1` | `#2e5e8c` | `#6fa3d6` | Chart series 1 |
| `chart-2` | `#1f7a5c` | `#4fbb93` | Chart series 2 |
| `chart-3` | `#a86d1a` | `#dfa94e` | Chart series 3 |
| `chart-4` | `#c0392b` | `#ee7468` | Chart series 4 |
| `chart-5` | `#d45719` | `#ff8f5c` | Chart series 5 |
| `glow` | `none` | `none` | No emitted glow in MERIDIAN |
| `scanline` | `transparent` | `transparent` | No scanline overlay in MERIDIAN |
| `backdrop` | `rgba(11, 18, 25, 0.45)` | `rgba(4, 8, 12, 0.68)` | Modal dialog backdrop |

### Chrome tokens

The app frame (`.topbar`, `.sidebar`, `.statusbar`) stays dark navy in both modes via scoped chrome tokens; dialogs reset to the paper/ink tokens.

| Token | Light | Dark |
|---|---|---|
| `chrome-bg` | `#14202b` | `#0e1720` |
| `chrome-ink` | `#f4f1ea` | `#f4f1ea` |
| `chrome-ink-dim` | `#c2ccd6` | `#c2ccd6` |
| `chrome-ink-faint` | `#9eabb8` | `#9eabb8` |
| `chrome-line` (hairline only) | `#33414f` | `#33414f` |
| `chrome-line-strong` (control borders) | `#6b7a88` | `#6b7a88` |
| `chrome-hover-bg` | `#e85d1f` | `#ff8a50` |
| `chrome-hover-ink` | `#14202b` | `#0b1219` |

### Contrast budget

Measured MERIDIAN contrast (`screen / screen-deep / screen-soft`):

| Pair | Light | Dark |
|---|---|---|
| `ink` | 14.64 / 13.40 / 16.52 | 15.01 / 16.27 / 13.08 |
| `ink-bright` | 16.46 / 15.06 / 18.57 | 17.38 / 18.84 / 15.15 |
| `ink-dim` | 6.25 / 5.72 / 7.05 | 10.49 / 11.37 / 9.14 |
| `ink-faint` | 5.19 / 4.74 / 5.85 | 7.43 / 8.05 / 6.47 |
| `line-strong` | 4.00 / 3.66 / 4.51 | 5.49 / 5.95 / 4.78 |
| `ring` | 6.01 / 5.50 / 6.78 | 7.03 / 7.61 / 6.12 |
| `primary-text` | 5.12 / 4.68 / 5.78 | 7.45 / 8.08 / 6.49 |
| `primary` fill vs surface (not text) | 3.09 / 2.83 / 3.49 | 7.45 / 8.08 / 6.49 |
| `reverse-ink` on `reverse-bg` | 16.52 | 14.64 |

- `ink-faint` is the floor: meta only, never prose (lowest text ratio 4.74:1, light on `screen-deep`).
- **Accent text** on `screen / screen-deep / screen-soft`: `destructive` 5.37 / 4.91 / 6.06 light, 6.34 / 6.87 / 5.52 dark; `warning` 5.11 / 4.68 / 5.77 light, 8.93 / 9.68 / 7.78 dark; `success` 5.47 / 5.01 / 6.17 light, 8.12 / 8.80 / 7.07 dark; `info` 6.01 / 5.50 / 6.78 light, 7.03 / 7.61 / 6.12 dark.
- **Primary pair** (`primary` / `primary-foreground`): 4.73:1 light, 8.08:1 dark.
- **Danger hover** text on `destructive`: 6.06:1 light (white override), 6.87:1 dark.
- **Chrome** (on `chrome-bg`, light / dark): `chrome-ink` 14.64 / 16.02, `chrome-ink-dim` 10.15 / 11.10, `chrome-ink-faint` 7.06 / 7.72, brand/cursor `#ffffff` 16.52 / 18.07, `chrome-line-strong` 3.75 / 4.10, `chrome-line` hairline only 1.58 / 1.73, hover ink on hover fill 4.73 / 8.08, hover control border 3.09 / 8.08.

### Semantic mapping (shadcn / Tailwind)

| Token | Maps to | Notes |
|---|---|---|
| `background` | `screen` | |
| `foreground` | `ink` | |
| `card` / `card-foreground` | `screen-soft` / `ink` | |
| `popover` / `popover-foreground` | `screen-deep` / `ink` | |
| `primary` | `primary` var | Solid fill; no glow (`--glow: none`) |
| `primary-foreground` | `primary-foreground` var | |
| `secondary` | `screen-deep` | Transparent-looking, still bordered |
| `secondary-foreground` | `ink` | |
| `muted` / `muted-foreground` | `screen-deep` / `ink-dim` | |
| `accent` / `accent-foreground` | `screen-soft` / `ink-bright` | Hover background only |
| `destructive` | `destructive` var | Text-safe derived red: `#b53327` light / `#f0796c` dark |
| `warning` | `warning` var | Overdue / priority-medium |
| `success` | `success` var | Done / priority-low |
| `info` | `info` var | Metric accent for KPI values and charts; never a state marker |
| `priority-high` / `priority-medium` / `priority-low` | matching vars | Weight ramp always accompanies colour |
| `border` | `line` | |
| `input` | `line-strong` | |
| `ring` | `ring` var | Rendered as a dashed outline, never a ring |

### State and colour

MERIDIAN carries state with **semantic accent colour plus an ink level and a text marker**. Markers stay even when accent colour is present:

- **Error / invalid:** dashed `ink-bright` border and outline, message prefixed `[!] `.
- **Success / done:** `success` accent with 1px line-through text and a `status-dot` at full brightness.
- **Warning / due today / overdue:** `warning` accent at weight 700, uppercase.
- **Cancelled / failed:** `destructive` accent.
- **Disabled:** `ink-faint` on `screen`, border `line`.

Never communicate state by colour or brightness alone — always pair it with a marker, label, or position. Accent colour is added on top of the marker, never instead of it.

### Chart ramp

MERIDIAN uses five measured chart hues per mode:

| Token | Light | Dark |
|---|---|---|
| `chart-1` | `#2e5e8c` | `#6fa3d6` |
| `chart-2` | `#1f7a5c` | `#4fbb93` |
| `chart-3` | `#a86d1a` | `#dfa94e` |
| `chart-4` | `#c0392b` | `#ee7468` |
| `chart-5` | `#d45719` | `#ff8f5c` |

Contrast on `screen / screen-deep / screen-soft`: light `chart-1` 6.01 / 5.50 / 6.78, `chart-2` 4.66 / 4.26 / 5.25, `chart-3` 3.82 / 3.50 / 4.31, `chart-4` 4.82 / 4.41 / 5.44, `chart-5` 3.60 / 3.29 / 4.06; dark `chart-1` 6.53 / 7.07 / 5.69, `chart-2` 7.34 / 7.95 / 6.39, `chart-3` 8.21 / 8.90 / 7.16, `chart-4` 6.07 / 6.58 / 5.29, `chart-5` 7.73 / 8.37 / 6.73. All five clear ≥3:1 on every surface; minimum pairwise CIE76 ΔE76 is 19.79 light (chart-4 vs chart-5) and 19.72 dark (chart-4 vs chart-5). Charts still carry legends/labels and tabular values; no gradients, rounded corners or colour-only series identity.

### Themes

**MERIDIAN is the single shipped theme**, with light and dark modes; **dark is the default mode** and `meridian` is the only theme key. Token tables are in Colours above; `[data-theme="meridian"]` / `[data-theme="meridian"].dark` blocks in `globals.css` carry the full base token set, the accent layer and the chrome tokens. Full derivation and measurements: `docs/02-reviews/2026-12-17-corporate-theme-research.md` (2026-12-17 addendum).

**Accent layer.** Components consume semantic tokens — `primary`, `primary-foreground`, `primary-text`, `destructive`, `warning`, `success`, `info`, `priority-high/medium/low`, `ring` — never palette hex. MERIDIAN maps them to one measured, contrast-safe variant per source colour: light `destructive #b53327`, `warning #8f5a13`, `success #1b6e53`, `info #2e5e8c`, `ring #2e5e8c`, `primary-text #ad4510`; dark `destructive #f0796c`, `warning #e3b25c`, `success #5bc49a`, `info #78a9da`, `ring #78a9da`, `primary-text #ff8a50`. The `priority-*` tokens alias the three state hues.

**MERIDIAN design summary.** Warm cream paper in light mode, deep navy paper in dark mode, and an orange primary (`#e85d1f` fill with navy `#14202b` foreground, 4.73:1; dark `#ff8a50` with `#0b1219`, 8.08:1). Because light `primary-foreground` is navy, `--primary-text` carries orange text roles such as the primary KPI value, and light mode overrides destructive hover text to white (6.06:1; dark `#0b1219` on `#f0796c` is 6.87:1). The app frame (`.topbar`, `.sidebar`, `.statusbar`) stays dark navy in both modes via the chrome tokens; dialogs reset to the paper/ink tokens.

**Measured accent matrix** (text on `screen / screen-deep / screen-soft`; primary shows its fill/foreground pair):

| Theme | destructive | warning | success / priority-low | info | primary-text | primary fill |
|---|---|---|---|---|---|---|
| MERIDIAN light | 5.37 / 4.91 / 6.06 | 5.11 / 4.68 / 5.77 | 5.47 / 5.01 / 6.17 | 6.01 / 5.50 / 6.78 | 5.12 / 4.68 / 5.78 | 4.73 |
| MERIDIAN dark | 6.34 / 6.87 / 5.52 | 8.93 / 9.68 / 7.78 | 8.12 / 8.80 / 7.07 | 7.03 / 7.61 / 6.12 | 7.45 / 8.08 / 6.49 | 8.08 |

Both modes clear every contrast floor: lowest text 4.74:1 (`ink-faint` light on `screen-deep`), accent text ≥4.68:1, `primary-text` ≥4.68:1, `line-strong` ≥3.66:1 (4.00 / 3.66 / 4.51 light; 5.49 / 5.95 / 4.78 dark), ring ≥5.50:1 light / ≥6.12:1 dark, primary pair 4.73:1 light / 8.08:1 dark, charts 3.29–8.90:1 with pairwise ΔE76 ≥19.79 light / 19.72 dark, chrome ink ≥7.06:1 with chrome `line-strong` 3.75:1 light / 4.10:1 dark, danger-hover text 6.06:1 light / 6.87:1 dark. `ink-faint` clears 4.5:1 on all three surfaces in both modes (5.19 / 4.74 / 5.85 light; 7.43 / 8.05 / 6.47 dark) — still meta only, never prose. `info` is a metric accent, not a state role.

**Rules that survive (MERIDIAN):**

- Every state marker stays: `[!]`, line-through, uppercase, weight ramps, status dots, brackets. Colour is added on top of the marker, never instead of it.
- Focus-visible keeps the dashed outline treatment; the hue is `ring`.
- Reverse video remains the hover/focus treatment; `glow` is `none` and `scanline` is `transparent` in both modes.
- Accent text must measure ≥4.5:1 on `screen`, `screen-soft` and `screen-deep`; borders/outlines ≥3:1; primary fill/foreground pairs ≥4.5:1. One derived variant per source colour is shared across roles.

**Storage.** `app_user.theme` and `app_user.theme_mode` are nullable user-preference columns. The backend accepts only `NULL` or `meridian` for `theme`; every read path NULL-falls-back to `meridian` / `dark`. Migration `20261217_0050` maps existing non-null theme preferences to `meridian` and restricts the check constraint to `NULL` or `meridian`. The SPA mirrors the preferences in cookies `theme` / `theme-mode`; the inline bootstrap script reads the cookies before first paint (missing or invalid `theme` falls back to `meridian`, missing `theme-mode` falls back to `dark`); sign-in hydrates the cookie from the user record; sign-out leaves it in place. The theme dialog offers the single MERIDIAN palette plus a light/dark mode choice.

**History.** The earlier AS/400, Classic, Nord, Gruvbox and Solarized palettes were removed on 2026-12-17 (all preferences migrated to MERIDIAN by migration `20261217_0050`). Their tokens and research remain documented in `docs/02-reviews/2026-12-17-corporate-theme-research.md` for history only.

---

## Typography

### Family

| Token | Font | Usage |
|---|---|---|
| `--font-geist-mono` | Geist Mono | All UI text |
| fallback stack | IBM Plex Mono → Cascadia Mono → SFMono → Consolas → monospace | When Geist Mono is unavailable |

Body: `14px / 1.5`, `font-variant-numeric: tabular-nums`, antialiased, `text-rendering: optimizeLegibility`. Headings use `text-wrap: balance`; notes use `text-wrap: pretty`.

### Type scale

The scale is deliberately narrow. Do not introduce intermediate sizes.

| Size | Usage |
|---|---|
| 20px | Wordmark, page title, dialog title (700, tracking `0.01–0.06em`) |
| 14px | Body base |
| 13px | Card title, rail name, record name, list primary text (600) |
| 12.5px | Form inputs, dialog list titles (600) |
| 12px | Search input, empty-state copy |
| 11px | Notes, notes-clamp text, pills, toast |
| 10.5px | Buttons, chips, labels, column titles, meta (600–700) |
| 10px | Small buttons, tagline, "more" links, column empty copy |
| 9.5px | Field hints, mobile weekday headers |

### Weights

Only three: `400` (body, low-emphasis meta), `600` (labels, buttons, card titles), `700` (headings, selection, priority-high, column titles).

### Case & tracking

| Context | Case | Tracking |
|---|---|---|
| Chrome labels, buttons, chips, column titles, tagline | UPPERCASE | `0.08em` |
| Tagline, eyebrow, weekday headers | UPPERCASE | `0.10–0.14em` |
| Form labels, dialog eyebrow | UPPERCASE | `0.10em` |
| Body, notes, record names | as written | `0`–`0.005em` |
| Numeric meta (counts, stats) | as written | `0.03–0.05em` |

Never use sentence-case labels for controls. Never use italic or underline for emphasis — use `ink-bright`, weight, or a bracketed marker.

---

## Layout & density

### App shell

```
max-width: 1500px, centred
topbar:    58px, sticky, chrome-bg, border-bottom line-strong
sidebar:   232px column, sticky under topbar, chrome-bg, border-right line-strong
main:      minmax(0, 1fr), padding 12px 20px 20px
statusbar: 37px, chrome-bg, border-top line
```

The frame uses the permanent dark navy chrome tokens in both modes; dialogs reset to the paper/ink tokens. Order is `topbar → shell(sidebar + main) → statusbar`. The sidebar is a grid column, not a floating panel; it scrolls independently (`height: calc(100vh - 58px - 37px)`) while the topbar and status bar stay put. `html { scroll-padding-top: 76px }` so anchors clear the sticky topbar.

**Topbar.** Wordmark plus tagline on the left, then right-aligned actions: theme switch and user block. At ≤1180px the user block hides; at ≤980px the hamburger appears and the sidebar becomes a drawer. Global search, `[ NEW PO ]`, and notifications are not in the topbar yet — they return when their slices land.

**Main.** Starts with breadcrumbs (`9.5px/600`, uppercase, `/` separators, current page `ink-bright`), then the page header, then the content panels.

**Status bar.** `SYS ONLINE` with dot, module, currency, timestamp, user, build tag, separated by `·`, `9.5px/600` uppercase `ink-faint`. It is the only place for system meta below the fold.

### Accordion navigation

The sidebar is a single-open accordion. All groups are closed on first paint, including when the current page belongs to a group; the group is marked with a 6px `ink` dot on the parent row instead of being force-opened. Opening a group closes the one that was open. Every parent exposes `aria-expanded` and `aria-controls`.

| Part | Contract |
|---|---|
| Parent button | full width, `min-height 24px`, padding `4px 14px`, left border `2px` transparent; `10.5px/600` uppercase; `[ + ]` collapsed / `[ - ]` open at the right edge |
| Parent hover/focus | reverse video; left border `ink`; marker and dot switch to `reverse-ink` |
| Parent containing the active page | 6px `ink` dot after the label |
| Link | `min-height 24px`, padding `4px 14px`, `10.5px/600`; trailing `[ n ]` count |
| Active link | solid reverse video, weight 700, left border `ink`, count in `reverse-ink` |
| Stub (not built) | `ink-dim`, no hover, no pointer |
| Separators | `1px dashed line` between groups, none after the last |

Keyboard uses the native elements: `Enter`/`Space` toggles a group, `Tab` walks the open panel. The mobile drawer reuses the same markup: focus is trapped, `Escape` closes it, focus returns to the hamburger, and `main` is `inert` while open.

Drawer (≤980px): fixed, `min(84vw, 300px)` wide, `z-index 50`, backdrop `40`, body scroll locked, `translateX(-100%)` closed.

### Surfaces

Three surface levels, each with a fixed role, plus the permanent app-frame chrome:

- `screen` — page background
- `screen-deep` — table head, panel headers/footers, inputs, recessed wells
- `screen-soft` — panels, form sections, KPI cells, workflow strip, rail cards, hover fill
- **Chrome** — topbar, sidebar and status bar use the navy chrome tokens in both modes; dialogs render on the paper/ink tokens.

Panels are `1px solid line-strong` on `screen-soft`, with `screen-deep` header strips. No panel is ever raised with a shadow.

### Spacing

| Context | Value |
|---|---|
| Control gaps, button groups | `4–8px` |
| Topbar | padding `10px 20px` |
| Sidebar row | padding `4px 14px`, `min-height 24px` |
| Panel header / footer | padding `5px 10px`, `min-height 28–29px` |
| Panel body | `10px` |
| Table cells | `6px 7px`; document lines `5px 7px` |
| Form field cell | `6px 10px`, dashed internal rules |
| Section gaps | `8–10px` |
| Page gutters | `20px`, `14px` at ≤980px, `10px` at ≤430px, `8px` at ≤360px |

Density is the point: if a layout feels airy, it is wrong.

### Page grids

- Shell: `232px minmax(0, 1fr)`, no gap; the sidebar border is the separator.
- Editor and document: `minmax(0, 1fr) 300px`, gap `10px`; the rail is sticky below the topbar above 1100px, then stacks under the content as a 2-column card grid (first and last full width), then one column at ≤760px.
- Master-data form: 2-column field grid; full-width fields span both; single column at ≤620px.
- Document header: 4-column meta grid (`2` at ≤980px, `1` at ≤620px), dashed cell rules only.
- KPI strip: 4 cells, gap `8px`; 2 at ≤980px.
- Dialog: `min(560px, calc(100vw - 28px))`, max height `min(88vh, 800px)`.

### Breakpoints

| Width | Behaviour |
|---|---|
| ≤1180px | Topbar user block hides |
| ≤1100px | Editor/document rail drops below the content and becomes a 2-column card grid |
| ≤980px | Sidebar becomes the drawer and the hamburger appears; KPI strip and document meta grid go to 2 columns; page gutters `14px` |
| ≤760px | Topbar becomes static; rail and document summary go single column; dialogs and toast go full width; filter bar stacks |
| ≤620px | Topbar becomes a grid with no search row (brand and hamburger on row 1, actions on row 2); form grid, document meta grid and workflow steps go single column; filter fields go full row |
| ≤430px | Page gutters `10px`; page and filter actions stack; theme switch stays inline |
| ≤360px | Minimum paddings (`8px`), status bar tightens |

---

## Page patterns

These are the screen archetypes every module reuses. Copy the prototype composition; do not invent a new layout per module.

### Page header

- Breadcrumb above the title: `9.5px/600`, uppercase, `/` separators, ancestors `ink-dim`, current `ink-bright`.
- Title `20px/700` `ink-bright`, uppercase, tracking `0.04em`; subtitle `10.5px/600` `ink-dim`.
- Actions right-aligned, gap `5px`: primary action first (`[ NEW PRODUCT ]`, `[ NEW PO ]`), then secondary (`[ IMPORT ]`, `[ EXPORT ]`).
- Document screens put a `doc-status-line` in the actions slot: bordered, dot + `[ STATUS ]`, `10px/700`.
- At ≤760px the action row wraps below the title and fills the width.

### Master-data list

One bordered panel owns the whole list. Inside, top to bottom:

1. **Filter bar** — `screen-deep`, `7px 10px`, bottom `1px line`; search flexible (`min-width 170px`), selects `30px` tall, `[ APPLY ] [ RESET ]` pushed right. Labels sit above controls at `9.5px/600` uppercase.
2. **Bulk bar** — `screen-soft`, `min-height 31px`, bottom `1px dashed line`; `SELECTED [ n ]` left, bulk actions right. Nothing selected shows `[ 0 ]` and disabled actions.
3. **Data table** — header `screen-deep` `9.5px/700` uppercase, rows `12px`, numeric cells right-aligned tabular. Row actions are right-aligned, maximum two inline (`[ EDIT ]` plus one).
4. **Table foot** — `SHOWING 01–10 OF 12` left; `[ < PREV ] PAGE 01 / 02 [ NEXT > ]` right; controls `24px` tall, `9.5px`.

Selection uses the same checkbox in header and rows. Filtering, selection and pagination are independent; filters apply only on `[ APPLY ]`.

### Master-data form

- Section panels (`form-section`) stack in a `1fr 300px` layout with the audit/actions rail.
- Each section: `screen-deep` header with ordinal (`01`, `02` …), title `10.5px/700` uppercase, optional right meta; the body is a 2-column field grid with dashed internal rules.
- Field: label `9.5px/600` uppercase `ink-dim` sits in a fixed `176px` column beside the control, hint `9.5px` `ink-faint` under the control in its column, control at `26px` in form sections, error `9.5px/700` `ink-bright` prefixed `[!]`; stacked label-above-control at ≤620px.
- Full-width fields span both columns and drop the right rule.
- Primary `[ SAVE ]` sits in the page actions; the rail repeats destructive actions.
- At ≤620px the grid is single column and every field keeps only a bottom dashed rule.

### Transactional list

Same skeleton as master data, plus:

- **KPI strip** above the panel: four cells with `primary-text`, `info`, `warning`, `success` value accents; index `01–04` in `ink-faint`, label `9.5px/700`, value `20px/700`, meta `9.5px` uppercase. The four cells use four distinct measured hues; the labels still carry the meaning.
- Status column uses the status pill (see Components).
- A two-line cell is allowed for supplier/document reference; every other cell stays single-line.
- Row density is identical to master data; do not enlarge rows for documents.

### Transactional document

- Header: the title is the document number; subtitle is `TYPE · PARTY · SITE · CURRENCY`; status sits in the actions slot.
- **Workflow strip** directly under the header: full-width bordered `ol`, one step per state in order; step `6px 10px`, `flex: 1 1 130px`, dashed right divider; label `10px/700` uppercase with a ` ->` suffix except the last; meta line `9.5px` `ink-faint`. Done = `ink-dim` + line-through; current = reverse-video label; pending = `ink-faint`. Steps stack one per row at ≤620px.
- Workflow labels follow the canonical order statuses: PO `Planned → Entered → Confirmed → Partially Received → Received → Closed`; sales order `Planned → Entered → Acknowledged → Allocated → Shipped → Invoiced → Closed` (packing at `50` is reserved). `Confirmed`/`Acknowledged` means our confirmation has been sent, not the counterparty’s reply. Show the label, not the numeric code.
- Event documents — GRNs, stock movements, stock adjustments, journals, invoices and payments — do not use this workflow. They post/issue/record on entry and are immutable; corrections use reversal, credit note or return. `DRAFT` remains only for planning proposals and stock count sessions.
- **Header panel** with a 4-column meta grid; cell label `9.5px/600` uppercase, value `12px` `ink-bright`; dashed rules, no vertical gaps.
- **Lines panel**: document table `11px`, `min-width 760px` in a horizontal scroller; description may wrap, all other cells nowrap; ordered/received/unit cost/discount/line total are right-aligned tabular.
- **Summary row** inside the lines panel: counts and received value left, totals right; `dt` `9.5px` uppercase `ink-dim`, `dd` right-aligned tabular, grand total separated by `1px line-strong` at `13px/700`. Stacks at ≤760px.
- **Notes panel**: text `11px/1.5` max `72ch`, attachments as `[ ATTACHED ]` rows, composer with textarea and `[ ADD NOTE ]`.
- **Rail** (right, 300px): supplier, related documents, audit trail, actions. Missing related documents use `[ NONE ]` / `[ NOT MATCHED ]`, never blanks. Audit entries are reverse-chronological with timestamp, text and actor.
- Rail actions: back/print/copy in a 3-up row; workflow actions (receive, cancel) full width below. The destructive action is `danger-quiet`.

### Entered orders

An editable order: same header, workflow strip, lines panel and rail as Transactional document above. Only the differences are listed here.

- Status is `[ ENTERED ]` in the actions slot; the current workflow step is reverse video, later steps stay pending. `Entered` is code `20`; it is the editable order state.
- Header values become inputs/selects. Foreign keys are a read-only value plus a `[ ... ]` browse button that opens the record picker (see Components); they are never free text.
- Lines are an editable table at document density:

| Column | Behaviour |
|---|---|
| SKU | `[ ... ]` opens the record picker |
| Description | auto-filled from the product, read-only |
| Quantity, unit cost, discount % | numeric inputs, right-aligned tabular |
| UOM | read-only, from the product |
| Line total | derived, never editable |
| Remove | `[ X ]` at the row end |

- `[ ADD LINE ]` appends one blank row and moves focus to its SKU cell; the table never shows more than one blank row. With no lines it shows the empty state.
- Line total, subtotal, VAT and grand total recompute on every input event. Money uses integer minor units or `Decimal`; never binary floats.
- Editable rows do not reverse on hover; the focused input is the interaction state. Reverse video still applies to read-only row selection and confirmed documents.
- Validation follows the Input invalid treatment (dashed `ink-bright`, `[!]` under the field) plus an `[!]` marker on the row; `destructive` is reserved for destructive states and actions.

| Field | Rule |
|---|---|
| Product | required |
| Quantity | `> 0` |
| Unit cost | `≥ 0` |
| Discount % | `0–100` |

- `[ SAVE ]` is always enabled, even with incomplete data. `[ CONFIRM ]` stays disabled until there are zero errors, the required header fields are set and approval is granted where required; the checks rail shows the error count.
- Confirming is the `20 → 30` command: it sends the confirmation to the supplier (PO `Confirmed`) or customer (SO `Acknowledged`) and records actor/time. Approval is a separate record and is not a status.
- Explicit save only — no autosave. Unsaved edits show `[ UNSAVED ]` next to the title and leaving the screen warns. Removing a non-empty line asks for confirmation; the last line may be removed, leaving the empty state.
- Keyboard: native Tab order. `Enter` moves down the same column instead of submitting; `Escape` closes the record picker only.

### Journal entry

A transactional document variant for the general ledger: same header, lines panel, summary and rail.

- Header: journal number, date, period, reference, description in the standard meta grid.
- Lines table: account, description, debit, credit. Exactly one of debit/credit per line — both blank or both filled is invalid. Amounts are two decimals, right-aligned tabular.
- Footer: total debit, total credit and the difference. Balanced shows `[ BALANCED ]` in the success treatment; unbalanced shows `OUT OF BALANCE [ n ]` in the warning treatment, and `[ POST ]` stays disabled.
- Rail checks before posting: period open, balanced, at least two lines, all accounts postable.
- There is no draft state: `[ POST ]` is the entry command. A posted journal is read-only; corrections are a reversing journal, never an edit.
- `[ POST ]` posts the whole journal in one command, honouring the one-aggregate, one-write-path rule.

### Dashboard

- KPI strip across the top: four cells with the same contract as Transactional list.
- Below, a panel grid: one primary worklist panel plus chart panels. 2 columns at desktop, 1 column at ≤1100px, gap `8–10px`; charts `180–240px` tall.
- Charts use the `chart-1…chart-5` ramp only — no gradients, no rounded corners, no 3D. Axes and gridlines use `line`; labels `9.5px` uppercase; legends uppercase. `info` may accent one series; nothing else is coloured.
- Every panel has a `screen-deep` header strip with a right-aligned meta label; empty panels use the standard empty state.
- No chart library is mandated; SVG or canvas is fine if it keeps these tokens.

### Reports

- Parameter panel above the results: date range, filters, `[ RUN ]` primary and `[ RESET ]`.
- Results panel header: report title, period, generated timestamp and `[ n ] ROWS`; actions `[ EXPORT CSV ]` and `[ PRINT ]`.
- Results use the data table (see Components), with a totals row at the foot where applicable. Pagination is for screen use only.
- A report is either tabular or charted, not both by default; use charts only when the report is defined as a chart report.
- Print: parameters collapse to one header line (title, period, filters), the parameter panel and action buttons hide, and the footer follows Print above. Empty results print `NO DATA FOR PERIOD`.

### Action model

- Row actions are inline in the table, maximum two. There is no overflow menu and no right-click menu in v1.
- Collection actions sit in the bulk bar and only enable when at least one row is selected.
- Document actions sit in the page header (status) and the rail (workflow, print, copy).
- State-changing actions require a confirmation dialog. A destructive confirmation uses the solid reverse fill, not coloured text on white.
- Keyboard order follows DOM order: page actions → filters → table → bulk → pagination → rail.
- Foreign-key fields are chosen with the record picker (see Components), never typed as free text.

### Print

- `@page A4 portrait`, margin `12mm`; force light tokens (MERIDIAN paper surfaces, black ink, monochrome output, no glow, no scanlines).
- Hide: topbar, sidebar/drawer, status bar, toast, breadcrumbs, page actions, workflow, rail, notes, filter bar, bulk bar, table foot, row actions.
- Document layout becomes block; tables lose min-width and horizontal scroll; type drops to `9.5pt` (`8pt` in tables).
- A `print-only` footer repeats document number, timestamp and user.
- Panels avoid breaking inside; totals and summary rows stay with their table.

---

## Radius, borders, elevation

- `--radius: 0` and every derived radius is 0. The Tailwind radius scale must not round anything.
- Dots, scrollbar thumbs, avatars, and badges are square.
- Borders: `1px` everywhere. `2px` only for drop indicators. Never `3px+`.
- Dashed borders mean "internal separator" (list rows, field groups) or "provisional control" (danger-quiet, empty state).
- Scrollbars: 7px wide, square thumb in `line-strong` on `screen-deep`.

### Shadows

| Token | Value | Usage |
|---|---|---|
| `glow` | `none` (light and dark) | Reserved for "emitting" states; MERIDIAN emits nothing |

No `shadow-xs/sm/md/lg`. Nothing is lifted and nothing glows; structure comes from borders only.

---

## Motion

| Name | Effect | Timing |
|---|---|---|
| `cursor-blink` | Opacity 1 ↔ 0 | `1.06s steps(1, end) infinite` |
| toast | Opacity + `translateY(12px → 0)` | `140ms linear` |

That is the entire motion budget. No page transitions, no hover transitions on colour, no `animate-in` sets, no scale or fade-up entrances.

`prefers-reduced-motion: reduce` → animation and transition durations to `0.01ms`, blink disabled with the cursor held visible.

---

## Interaction states

### Reverse video

The one interaction pattern. Rest state is outlined and transparent; hover/focus inverts to solid.

| State | Fill | Text | Border |
|---|---|---|---|
| Rest | `transparent` | `ink` | `line-strong` |
| Hover | `reverse-bg` | `reverse-ink` | `ink` |
| Focus-visible | `reverse-bg` | `reverse-ink` | `ink` + dashed `reverse-ink` outline |
| Pressed (`aria-pressed="true"`) | `reverse-bg` | `reverse-ink`, weight 700 | `ink` |
| Active | — | — | `translateY(1px)` |
| Disabled | `transparent` | `ink-faint` | `line` |

Children inside a reversed surface must switch to `reverse-ink` explicitly (title, notes, pills, badges, dots). Notes may drop to `0.82` opacity inside reverse video; nothing else may. In the app-frame chrome, hover uses `chrome-hover-bg` (orange) with `chrome-hover-ink`.

### Focus

```
outline: 1px dashed currentColor;
outline-offset: 2px;   /* 1px on inputs, -2px inside dense rows */
```

Never a filled ring, never `outline: none`. Focus-visible keeps the dashed outline with the `ring` hue; on a solid (reversed) surface the outline switches to `reverse-ink`.

### Drag & drop

- Idle: `cursor: grab`; active: `cursor: grabbing`.
- Dragged item: `opacity: 0.35`.
- Drop target panel: `outline: 1–2px solid ink-bright; outline-offset: -2px` (no glow).
- Insertion point: a 2px `ink-bright` rule above or below the row.

---

## Ornaments & copy

ASCII is the icon set for chrome. Use it consistently:

| Pattern | Where |
|---|---|
| `[ label ]` | Text buttons, toast actions, counters, priority pills |
| `01`–`04` | Section ordinals and KPI indexes |
| `===>` | Search field lead-in |
| `[!]` | Error messages, invalid fields |
| `[ + ]` / `[ - ]` | Accordion parent, right edge |
| `[ n ]` | Nav counts, notification count |
| `▮` (block) | Blinking cursor after the wordmark |

Rules:
- Uppercase, terse, machine-like copy in chrome: `NEW PRODUCT`, `NO MATCHES`, `[ 3 ]`.
- No emoji, no exclamation marks, no "Oops", no exclamation-styled error copy.
- Numbers always tabular; counts always bracketed.
- Lucide icons are allowed only for genuine iconography (close, next/prev, theme), sized 14–16px, monochrome.

---

## Screen treatment

MERIDIAN renders flat: `--scanline` is `transparent` and `--glow` is `none` in both modes, so there is no CRT scanline overlay and no glow. Surfaces stay clean on screen and in print.

Z-order is fixed and must not be reused:

| Layer | z-index |
|---|---|
| Skip link | 100 |
| Toast | 80 |
| Drawer sidebar | 50 |
| Drawer backdrop | 40 |
| Sticky topbar | 30 |
| Dialogs | top layer (native `<dialog>`) |

---

## Components

### Button

Base: `inline-flex`, `min-height 30px`, padding `5px 11px`, gap `6px`, `1px solid line-strong`, square, transparent, `11px/600`, tracking `0.08em`, uppercase.

| Variant | Rest | Hover |
|---|---|---|
| `default` | transparent, `ink` text | solid `ink`, `reverse-ink` text |
| `primary` | solid `primary`, `primary-foreground` text, weight 700, no glow | transparent, `ink-bright` text, `ring` border |
| `secondary` | identical to default | identical to default |
| `danger-quiet` | dashed `line-strong`, `ink-dim` text | solid `ink`, `reverse-ink`; confirmation state is the same solid fill |
| `text` | no border, `ink-bright`, bracketed `[ ]` | solid `ink`, `reverse-ink` |
| `small` | `min-height 26px`, `10px` | — |

### Icon button

32×32 (24×24 small), square, `1px line-strong`, `ink-dim` glyph, hover solid `ink` + `reverse-ink`.

### Segmented control (view switch / chips)

Outer `1px line-strong` on `screen-deep`; segments divided by `1px line`; each segment `min-height 28–30px`, `10.5px/600`, uppercase. Selected segment is solid `ink` with `reverse-ink` text.

### Input / Textarea / Select

- Background `screen-deep`, text `ink`, square, `1px line-strong`.
- Sizes: input/select `32px` tall, textarea `min-height 76px`, search `30px`.
- 12.5px text (search 12px); caret `ink-bright`; placeholder `ink-dim` at full opacity.
- Hover: border `ink-dim`. Focus: border `ink-bright`, `1px dashed ink-bright` outline at offset 1.
- Invalid: dashed `ink-bright` outline + `[!]` message; `destructive` is reserved for destructive states and actions.
- Select: custom 5px square chevron (two 1.5px borders, rotated 45°), not the native arrow.
- Labels: `10.5px/600`, uppercase, `0.10em`, `ink-dim`; required mark `ink-bright`; in form sections the label sits beside the control in a `176px` column, hint `9.5px` `ink-faint` under the control (stacked at ≤620px); form-section controls `26px`.

### Panel / Card

`screen-soft` fill, `1px line-strong`, square, no shadow. Optional header strip on `screen-deep` with a bottom `line-strong` border. Interactive cards use the reverse-video contract, not a lift.

### Data table

`border-collapse: collapse`, `12px/1.35`. Header cells: `screen-deep`, `9.5px/700`, uppercase, tracking `0.08em`, padding `6px 7px`, bottom `1px line-strong`. Body cells: padding `6px 7px`, bottom `1px dashed line`, nowrap by default; the last row has no divider. Numeric cells are right-aligned with `tabular-nums`; the selection column is `28px`; actions are right-aligned. Row hover/focus = reverse video. Document tables override to `11px` and `5px 7px`.

### Status pill

Inline dot + bracketed text, `9.5px/600`, uppercase, nowrap, gap `5px`. State never relies on hue alone. Order labels come from the canonical model; show the label, not the numeric code. `Confirmed` (PO) and `Acknowledged` (SO) share code `30`.

| State | Class | Rendering |
|---|---|---|
| DRAFT / ENTERED / inactive | `is-muted` | `ink-dim` dot and text |
| CONFIRMED / ACKNOWLEDGED / open | default | `ink` dot and text |
| PARTIALLY RECEIVED / due / attention | `is-warning` | `warning` dot and text |
| RECEIVED / posted / paid | `is-success status-done` | `success` dot and text, line-through |
| CLOSED / archived | `is-muted` | `ink-dim` dot and text |
| CANCELLED / failed | `is-danger` | `destructive` dot and text |

MERIDIAN resolves `is-warning`, `is-success` and `is-danger` to their semantic accents while the dot, weight, line-through and brackets still carry the state; status text always keeps its brackets.

### Priority pill

Bracketed `[ HIGH ]`, `11px`, uppercase. Weight and ink are the primary carrier: high = `ink-bright/700`, medium = `ink/600`, low = `ink-dim/400`. MERIDIAN tints the text with the `priority-*` accent, never the background.

### Dialog

Native `<dialog>` in the top layer. Card: square, `screen-soft`, `1px line-strong`, no glow, `min(560px, calc(100vw - 28px))`, max height `min(88vh, 800px)`.

- Head and foot on `screen-deep` with `line-strong` rules.
- Eyebrow: reverse-video tag — solid `ink`, `reverse-ink` text, `10.5px/700`, uppercase.
- Title `20px/700` `ink-bright`; subtitle `10.5px` `ink-dim`.
- Backdrop: `rgba(4, 8, 12, 0.68)` dark, `rgba(11, 18, 25, 0.45)` light.
- Fields separated by `1px dashed line`, no gap-only grouping.

### Record picker

Native `<dialog>` in the top layer (see Dialog). Card: square, `screen-soft`, `1px line-strong`, no glow, `min(720px, calc(100vw - 28px))`, max height `min(88vh, 800px)`.

- Head on `screen-deep`: title `SELECT PRODUCT` / `SELECT SUPPLIER` (`20px/700` `ink-bright`), result count `[ n ]`, `[ X ]` close.
- Search field directly under the head: `===>` lead-in, autofocus. Results filter live on input; no Apply button.
- Results are a dense data table (see Data table):

| Picker | Columns |
|---|---|
| Product | SKU, product, category, UOM, WAC, on hand |
| Supplier | code, name, terms, location |

Header `screen-deep` `9.5px/700` uppercase; rows `12px`; bottom `1px dashed line`. Hover and the selected row use reverse video.

- Keyboard: `Up`/`Down` move the selected row, `Enter` selects, `Escape` closes, double-click selects. `aria-selected` marks the active row. Focus returns to the field or button that opened the picker.
- Single-select only in v1. Products already on the document are marked `[ ADDED ]` but remain selectable. An empty result shows `NO MATCHES`.
- At ≤760px the dialog fills the viewport width and secondary columns drop.

### Toast

Reverse-video bar, fixed bottom centre, `11px`, square, `1px` solid `ink`, no glow, optional `[ ACTION ]` and `×`. Slides up 12px in 140ms linear. On ≤760px it spans the viewport width.

### Empty state

`1px dashed line-strong`, `screen-deep`, `10–11px` `ink-dim`, uppercase. No illustrations, no icons larger than 16px.

### Status dot

6×6 square. Brightness encodes emphasis: `ink-faint` (pending/inactive) → `ink-dim` (done/reference) → `ink` (open) → `ink-bright` (current/attention). Inside reverse video it becomes `reverse-ink`. MERIDIAN's status pill tints the dot with its semantic accent, but the brightness step and marker text remain.

---

## Accessibility

- Body text ≥ `4.5:1`; `ink-faint` is for meta only (5.19 / 4.74 / 5.85 light; 7.43 / 8.05 / 6.47 dark on `screen / screen-deep / screen-soft`).
- Focus is always visible, always dashed, and always switches to `reverse-ink` on solid fills.
- Every state signal has a non-colour carrier: `[!]`, label text, weight, or position.
- Hit targets: 24px minimum, 30–32px default.
- Keep the skip link, `sr-only` utility, `[hidden] { display: none !important }`, and generous `scroll-padding`.
- Honest semantics: native `<button>`, `<dialog>`, `aria-pressed` for toggles, `aria-invalid` for fields.
- Reduced motion removes the blink; scanlines do not exist in MERIDIAN.

---

## Branding

- **Wordmark:** `ink-bright`, `20px/700`, tracking `0.06em`, optionally followed by a blinking block cursor (`0.52em × 0.95em`, `ink-bright`).
- **Mark:** 34×34 square, solid `ink` fill, `reverse-ink` glyph. No radius, no gradient, no tile, no glow.
- **Tagline:** `10px/600`, uppercase, tracking `0.14em`, `ink-dim`, hidden ≤980px.
- Gradient text and rounded logo containers are not permitted.

---

## Implementation notes

- In `globals.css`, declare the ink scale as raw custom properties on `:root` and `.dark`, then bridge them in `@theme inline`:

```css
@theme inline {
  --color-background: var(--screen);
  --color-foreground: var(--ink);
  --color-card: var(--screen-soft);
  --color-border: var(--line);
  --color-input: var(--line-strong);
  --color-ring: var(--ring);
  --radius: 0px;
}
```

- Dark + MERIDIAN are the defaults: a small inline script in `index.html` reads the `theme` / `theme-mode` cookies, falls back to `meridian` / `dark` when missing or invalid, and sets `<html data-theme="meridian" class="dark?">` before first paint. Runtime theme changes update the same attributes and rewrite the cookie (the theme dialog offers the single MERIDIAN palette plus a light/dark mode choice). No theme library.
- No CRT scanline overlay or glow in MERIDIAN (`--scanline: transparent`, `--glow: none`); never add per-panel textures.
- `tabular-nums` belongs on `body`, not on individual numbers.
- If a shadcn component's default radius, shadow, or sans font leaks through, override it at the token level rather than patching one instance.
