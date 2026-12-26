# Design System

A measured business terminal interface with two palettes. COBALT uses neutral grey surfaces with cobalt blue actions and chrome. PETROL uses warm grey surfaces with petrol teal actions and chrome. Both have light and dark modes. COBALT is the default theme and dark is the default mode. Square edges, reverse-video selection, mono type and a single blinking cursor apply to both. Every component and page **must** follow the rules below. When in doubt, do less: fewer sizes, fewer effects.

---

## Non-negotiables

1. **Semantic colour only.** COBALT and PETROL use measured accent sets for primary actions, state and charts. Never use gradients, decorative colour or colour-only state. Every state also carries a marker, label or weight (see Colours and Themes).
2. **Square edges.** `border-radius: 0` on every element, including dots, scrollbars, and dialogs.
3. **Reverse video is the only hover/focus treatment.** No soft tints, no lift, no opacity fades on text.
4. **Borders define structure; shadows never do.** `glow` is `none` and `scanline` is `transparent` in both modes. Both themes are flat.
5. **Mono type for all UI text**, with uppercase + tracking on chrome labels.
6. **Motion is limited to the cursor blink and a 140ms toast fade.**
7. **No screen renders an unbounded list.** Every list pages on the server, shows the total count, and runs search and filters on the server. Anything that can grow past 50 rows pages or virtualises — list screens, document lines, price list rows, worklists, pickers. Pickers search the server as you type and never stop silently at a fixed number of records. Deep scroll is a defect, not a layout choice. (Audit: `docs/02-reviews/2026-12-26-list-pagination-audit.md`. Feature 38 rewrites this file for the new look and must carry this rule over unchanged in substance.)

---

## Stack

- **Framework:** React + TypeScript + Vite (SPA)
- **Routing / data:** TanStack Router and TanStack Query
- **Forms / validation:** React Hook Form + Zod
- **Styling:** Tailwind CSS v4 (CSS-first config via `@theme inline` in `globals.css`, with no `tailwind.config.ts`), with the `@tailwindcss/vite` plugin
- **Components:** shadcn/ui, re-skinned to this system (no default rounded/shadowed look survives)
- **Icons:** Lucide React, monochrome only, `stroke-width` 1.75–2, never filled
- **Fonts:** Geist Mono only (`--font-geist-mono`). Geist Sans is not used for UI.
- **Theming:** `data-theme="cobalt"` or `data-theme="petrol"`, plus the `dark` class on `<html>` in dark mode. Initialise both attributes before first paint from the `theme` and `theme-mode` cookies. COBALT and dark mode are the defaults. No theme library.
- **API client:** generated from the OpenAPI contract
- **Utilities:** `cn()` from `@/lib/utils` (clsx + tailwind-merge)

---

## Colours

COBALT is the default palette and PETROL is the alternative. Surfaces are named by depth, not elevation. Tokens live in `globals.css`. The adopted values and measurements come from sections 3.1 to 3.4 and section 5 of `docs/02-reviews/2026-12-20-business-theme-research.md`. The implementation record is `docs/02-reviews/2026-12-20-business-themes-implementation.md`.

### COBALT ink and surface tokens

| Token | Light | Dark | Usage |
|---|---|---|---|
| `screen` | `#f4f4f4` | `#161616` | Page background |
| `screen-deep` | `#e0e0e0` | `#000000` | Recessed table heads, panel headers and footers, inputs and wells |
| `screen-soft` | `#ffffff` | `#262626` | Panels, form sections, untinted KPI cells, columns and hover background |
| `ink` | `#161616` | `#f4f4f4` | Body text and default borders on solids |
| `ink-bright` | `#000000` | `#ffffff` | Headings, emphasis and active content |
| `ink-dim` | `#393939` | `#c6c6c6` | Labels, meta, placeholders and secondary text |
| `ink-faint` | `#525252` | `#a8a8a8` | Footer, disabled and out-of-range items. Never body copy. |
| `line` | `#c6c6c6` | `#393939` | Hairline dividers and dashed separators |
| `line-strong` | `#6f6f6f` | `#8d8d8d` | Panel and control borders |
| `reverse-bg` | `#161616` | `#f4f4f4` | Solid fill for hover and selection |
| `reverse-ink` | `#ffffff` | `#161616` | Text on solid fill |

### COBALT accent, chart and effect tokens

| Token | Light | Dark | Usage |
|---|---|---|---|
| `primary` | `#0043ce` | `#78a9ff` | Solid primary fill |
| `primary-foreground` | `#ffffff` | `#001141` | Text and icons on `primary` |
| `primary-text` | `#0043ce` | `#78a9ff` | Primary text roles |
| `destructive` / `priority-high` | `#a2191f` | `#ff8389` | Error, cancel, danger and high priority |
| `warning` / `priority-medium` | `#684e00` | `#f1c21b` | Overdue, attention and medium priority |
| `success` / `priority-low` | `#0e6027` | `#42be65` | Done, posted, paid and low priority |
| `info` | `#00539a` | `#33b1ff` | Metric accent for KPI tiles and charts, never a state marker |
| `ring` | `#0f62fe` | `#78a9ff` | Focus and control accent, rendered as a dashed outline |
| `chart-1` | `#0019e8` | `#a6c8ff` | Chart series 1 (blue) |
| `chart-2` | `#00593e` | `#00b248` | Chart series 2 (green) |
| `chart-3` | `#ac6911` | `#ffc400` | Chart series 3 (amber) |
| `chart-4` | `#e6177e` | `#ff4fa3` | Chart series 4 (pink) |
| `chart-5` | `#8311a6` | `#a56eff` | Chart series 5 (purple) |
| `tint-primary` | `#0043ce` | `#78a9ff` | Primary KPI tile fill |
| `tint-info` | `#00539a` | `#33b1ff` | Info KPI tile fill |
| `tint-warning` | `#8f3400` | `#f1c21b` | Warn KPI tile fill |
| `tint-success` | `#0e6027` | `#42be65` | Success KPI tile fill |
| `tint-ink` | `#ffffff` | `#000000` | All text on tinted KPI tiles |
| `glow` | `none` | `none` | No emitted glow |
| `scanline` | `transparent` | `transparent` | No scanline overlay |
| `backdrop` | `rgba(0, 0, 0, 0.55)` | `rgba(0, 0, 0, 0.72)` | Modal dialog backdrop |

### COBALT chrome tokens

The top bar and status bar (`.topbar`, `.statusbar`) use scoped dark cobalt chrome in both modes. The sidebar uses the normal `screen-deep` surface and ink tokens. Dialogs reset to the surface and ink tokens.

| Token | Light | Dark |
|---|---|---|
| `chrome-bg` | `#001d6c` | `#001141` |
| `chrome-ink` | `#f4f4f4` | `#f4f4f4` |
| `chrome-ink-dim` | `#c6c6c6` | `#c6c6c6` |
| `chrome-ink-faint` | `#a8a8a8` | `#a8a8a8` |
| `chrome-line` (hairline only) | `#525252` | `#525252` |
| `chrome-line-strong` (resting control borders) | `#8d8d8d` | `#8d8d8d` |
| `chrome-hover-bg` | `#78a9ff` | `#78a9ff` |
| `chrome-hover-ink` | `#001141` | `#001141` |

### PETROL ink and surface tokens

| Token | Light | Dark | Usage |
|---|---|---|---|
| `screen` | `#f7f3f2` | `#171414` | Page background |
| `screen-deep` | `#e5e0df` | `#000000` | Recessed table heads, panel headers and footers, inputs and wells |
| `screen-soft` | `#ffffff` | `#272525` | Panels, form sections, untinted KPI cells, columns and hover background |
| `ink` | `#171414` | `#f7f3f2` | Body text and default borders on solids |
| `ink-bright` | `#000000` | `#ffffff` | Headings, emphasis and active content |
| `ink-dim` | `#3c3838` | `#cac5c4` | Labels, meta, placeholders and secondary text |
| `ink-faint` | `#565151` | `#ada8a8` | Footer, disabled and out-of-range items. Never body copy. |
| `line` | `#cac5c4` | `#3c3838` | Hairline dividers and dashed separators |
| `line-strong` | `#726e6e` | `#8f8b8b` | Panel and control borders |
| `reverse-bg` | `#022b30` | `#f7f3f2` | Solid fill for hover and selection |
| `reverse-ink` | `#ffffff` | `#171414` | Text on solid fill |

### PETROL accent, chart and effect tokens

| Token | Light | Dark | Usage |
|---|---|---|---|
| `primary` | `#005d5d` | `#3ddbd9` | Solid primary fill |
| `primary-foreground` | `#ffffff` | `#081a1c` | Text and icons on `primary` |
| `primary-text` | `#005d5d` | `#3ddbd9` | Primary text roles |
| `destructive` / `priority-high` | `#a2191f` | `#ff8389` | Error, cancel, danger and high priority |
| `warning` / `priority-medium` | `#684e00` | `#f1c21b` | Overdue, attention and medium priority |
| `success` / `priority-low` | `#0e6027` | `#42be65` | Done, posted, paid and low priority |
| `info` | `#00539a` | `#33b1ff` | Metric accent for KPI tiles and charts, never a state marker |
| `ring` | `#007d79` | `#3ddbd9` | Focus and control accent, rendered as a dashed outline |
| `chart-1` | `#0081b9` | `#3ddbd9` | Chart series 1 (blue) |
| `chart-2` | `#00593e` | `#00a651` | Chart series 2 (green) |
| `chart-3` | `#ac6911` | `#ffc400` | Chart series 3 (amber) |
| `chart-4` | `#e8257a` | `#ff5c9e` | Chart series 4 (pink) |
| `chart-5` | `#8416d9` | `#a56eff` | Chart series 5 (purple) |
| `tint-primary` | `#005d5d` | `#3ddbd9` | Primary KPI tile fill |
| `tint-info` | `#00539a` | `#33b1ff` | Info KPI tile fill |
| `tint-warning` | `#8f3400` | `#f1c21b` | Warn KPI tile fill |
| `tint-success` | `#0e6027` | `#42be65` | Success KPI tile fill |
| `tint-ink` | `#ffffff` | `#000000` | All text on tinted KPI tiles |
| `glow` | `none` | `none` | No emitted glow |
| `scanline` | `transparent` | `transparent` | No scanline overlay |
| `backdrop` | `rgba(8, 26, 28, 0.58)` | `rgba(0, 0, 0, 0.72)` | Modal dialog backdrop |

### PETROL chrome tokens

The top bar and status bar use scoped dark petrol chrome in both modes. The sidebar uses the normal `screen-deep` surface and ink tokens. Dialogs reset to the surface and ink tokens.

| Token | Light | Dark |
|---|---|---|
| `chrome-bg` | `#022b30` | `#081a1c` |
| `chrome-ink` | `#f7f3f2` | `#f7f3f2` |
| `chrome-ink-dim` | `#cac5c4` | `#cac5c4` |
| `chrome-ink-faint` | `#ada8a8` | `#ada8a8` |
| `chrome-line` (hairline only) | `#3c3838` | `#3c3838` |
| `chrome-line-strong` (resting control borders) | `#8f8b8b` | `#8f8b8b` |
| `chrome-hover-bg` | `#3ddbd9` | `#3ddbd9` |
| `chrome-hover-ink` | `#081a1c` | `#081a1c` |

### Contrast budget

All surface measurements use `screen / screen-deep / screen-soft` order. Values are contrast ratios.

| Token | COBALT light | COBALT dark | PETROL light | PETROL dark |
|---|---|---|---|---|
| `ink` | 16.45 / 13.71 / 18.10 | 16.45 / 19.09 / 13.76 | 16.62 / 14.01 / 18.32 | 16.62 / 19.06 / 13.83 |
| `ink-bright` | 19.09 / 15.91 / 21.00 | 18.10 / 21.00 / 15.13 | 19.06 / 16.06 / 21.00 | 18.32 / 21.00 / 15.24 |
| `ink-dim` | 10.50 / 8.75 / 11.55 | 10.59 / 12.29 / 8.86 | 10.50 / 8.85 / 11.57 | 10.72 / 12.29 / 8.92 |
| `ink-faint` | 7.10 / 5.92 / 7.81 | 7.61 / 8.83 / 6.36 | 7.08 / 5.97 / 7.80 | 7.80 / 8.94 / 6.49 |
| `primary` fill against surfaces, not text | 7.09 / 5.90 / 7.79 | 7.68 / 8.92 / 6.43 | 7.00 / 5.90 / 7.71 | 10.76 / 12.33 / 8.95 |
| `primary-text` | 7.09 / 5.90 / 7.79 | 7.68 / 8.92 / 6.43 | 7.00 / 5.90 / 7.71 | 10.76 / 12.33 / 8.95 |
| `destructive` and `priority-high` | 7.08 / 5.90 / 7.79 | 7.63 / 8.86 / 6.38 | 7.07 / 5.96 / 7.79 | 7.73 / 8.86 / 6.43 |
| `warning` and `priority-medium` | 7.13 / 5.94 / 7.84 | 10.75 / 12.47 / 8.99 | 7.12 / 6.00 / 7.84 | 10.88 / 12.47 / 9.05 |
| `success` and `priority-low` | 7.02 / 5.85 / 7.72 | 7.57 / 8.78 / 6.33 | 7.00 / 5.90 / 7.72 | 7.66 / 8.78 / 6.38 |
| `info` | 7.06 / 5.88 / 7.77 | 7.65 / 8.87 / 6.39 | 7.05 / 5.94 / 7.77 | 7.74 / 8.87 / 6.44 |
| `line-strong` | 4.57 / 3.81 / 5.02 | 5.45 / 6.33 / 4.56 | 4.57 / 3.85 / 5.03 | 5.44 / 6.23 / 4.53 |
| `ring` | 4.55 / 3.79 / 5.00 | 7.68 / 8.92 / 6.43 | 4.53 / 3.82 / 4.99 | 10.76 / 12.33 / 8.95 |

| Pair | COBALT light | COBALT dark | PETROL light | PETROL dark |
|---|---|---|---|---|
| `primary-foreground` on `primary` | 7.79 | 7.71 | 7.71 | 10.50 |
| `reverse-ink` on `reverse-bg` | 18.10 | 16.45 | 15.10 | 16.62 |
| `primary-foreground` on `destructive` for danger hover | 7.79 | 7.66 | 7.79 | 7.54 |

Chrome measurements use each theme's `chrome-bg`, except the hover rows.

| Pair | COBALT light | COBALT dark | PETROL light | PETROL dark |
|---|---|---|---|---|
| `chrome-ink` on `chrome-bg` | 13.71 | 16.51 | 13.70 | 16.22 |
| `chrome-ink-dim` on `chrome-bg` | 8.83 | 10.63 | 8.84 | 10.47 |
| `chrome-ink-faint` on `chrome-bg` | 6.34 | 7.64 | 6.43 | 7.61 |
| `chrome-line-strong` on `chrome-bg` | 4.54 | 5.47 | 4.48 | 5.31 |
| `chrome-hover-bg` on `chrome-bg` | 6.41 | 7.71 | 8.87 | 10.50 |
| `chrome-hover-ink` on `chrome-hover-bg` | 7.71 | 7.71 | 10.50 | 10.50 |
| Hover border using `chrome-hover-ink` on `chrome-hover-bg` | 7.71 | 7.71 | 10.50 | 10.50 |
| `chrome-line` on `chrome-bg`, hairline only | 1.93 | 2.32 | 1.30 | 1.54 |
| `chrome-line-strong` on `chrome-hover-bg`, not used | 1.41 fail | 1.41 fail | 1.98 fail | 1.98 fail |

`ink-faint` is for meta only, never prose. Use `chrome-hover-ink` for both text and control borders on `chrome-hover-bg`. Leaving `chrome-line-strong` on the hover fill fails the 3:1 control-border floor in both themes.

### Semantic mapping (shadcn / Tailwind)

| Token | Maps to | Notes |
|---|---|---|
| `background` | `screen` | |
| `foreground` | `ink` | |
| `card` / `card-foreground` | `screen-soft` / `ink` | |
| `popover` / `popover-foreground` | `screen-deep` / `ink` | |
| `primary` | `primary` var | Solid fill with no glow |
| `primary-foreground` | `primary-foreground` var | |
| `secondary` | `screen-deep` | Transparent-looking, still bordered |
| `secondary-foreground` | `ink` | |
| `muted` / `muted-foreground` | `screen-deep` / `ink-dim` | |
| `accent` / `accent-foreground` | `screen-soft` / `ink-bright` | Hover background only |
| `destructive` | `destructive` var | Theme-specific measured red |
| `warning` | `warning` var | Overdue and priority-medium |
| `success` | `success` var | Done and priority-low |
| `info` | `info` var | Metric accent for KPI tiles and charts, never a state marker |
| `tint-primary` / `tint-info` / `tint-warning` / `tint-success` | Matching CSS vars | Tinted KPI tile fills only; `tint-ink` is their text colour |
| `priority-high` / `priority-medium` / `priority-low` | Matching vars | Weight ramp always accompanies colour |
| `border` | `line` | |
| `input` | `line-strong` | |
| `ring` | `ring` var | Rendered as a dashed outline, never a ring |

### State and colour

Both themes carry state with **semantic accent colour plus an ink level and a text marker**. Markers stay even when accent colour is present:

- **Error / invalid:** dashed `ink-bright` border and outline, message prefixed `[!] `.
- **Success / done:** `success` accent with 1px line-through text and a `status-dot` at full brightness.
- **Warning / due today / overdue:** `warning` accent at weight 700, uppercase.
- **Cancelled / failed:** `destructive` accent.
- **Disabled:** `ink-faint` on `screen`, border `line`.

Never communicate state by colour or brightness alone. Always pair it with a marker, label or position. Accent colour is added on top of the marker, never instead of it.

### Chart ramp

Each theme uses the five measured chart hues per mode listed in its token table. Their contrast on `screen / screen-deep / screen-soft` is:

| Chart | COBALT light | COBALT dark | PETROL light | PETROL dark |
|---|---|---|---|---|
| `chart-1` | 8.29 / 6.90 / 9.11 | 10.62 / 12.33 / 8.88 | 3.94 / 3.32 / 4.34 | 10.76 / 12.33 / 8.95 |
| `chart-2` | 7.64 / 6.37 / 8.41 | 6.43 / 7.46 / 5.38 | 7.63 / 6.43 / 8.41 | 5.73 / 6.57 / 4.77 |
| `chart-3` | 3.99 / 3.33 / 4.39 | 11.33 / 13.15 / 9.48 | 3.98 / 3.36 / 4.39 | 11.47 / 13.15 / 9.54 |
| `chart-4` | 3.99 / 3.32 / 4.39 | 5.95 / 6.90 / 4.97 | 3.83 / 3.23 / 4.22 | 6.35 / 7.28 / 5.28 |
| `chart-5` | 7.36 / 6.13 / 8.09 | 5.41 / 6.27 / 4.52 | 6.15 / 5.18 / 6.78 | 5.47 / 6.27 / 4.55 |

Closest chart pairs by CIE76 Delta E, measured with the research screening method (Machado severity-1.0 matrices on linear sRGB, as in the business theme research):

| Vision model | COBALT light | COBALT dark | PETROL light | PETROL dark |
|---|---|---|---|---|
| Normal | 44.81, `chart-1` and `chart-5` | 61.18, `chart-4` and `chart-5` | 54.65, `chart-1` and `chart-2` | 51.40, `chart-1` and `chart-2` |
| Protanopia model | 21.84, `chart-2` and `chart-3` | 30.62, `chart-2` and `chart-3` | 20.12, `chart-2` and `chart-4` | 40.07, `chart-2` and `chart-3` |
| Deuteranopia model | 20.80, `chart-2` and `chart-4` | 33.97, `chart-2` and `chart-4` | 20.61, `chart-3` and `chart-4` | 22.85, `chart-2` and `chart-4` |
| Tritanomaly model | 26.91, `chart-1` and `chart-2` | 32.68, `chart-1` and `chart-2` | 22.72, `chart-1` and `chart-2` | 31.92, `chart-3` and `chart-4` |

All chart marks clear 3:1 on every surface (lowest: 3.32 COBALT light, 4.52 COBALT dark, 3.23 PETROL light, 4.55 PETROL dark). Every closest pair clears 40 in normal vision and 20 in each colour-vision simulation. Charts still carry legends, labels and tabular values. Colour is never the only cue. Do not place text directly on chart fills. Adjacent slices need a gap or an inverse border. No gradients, rounded corners or colour-only series identity.

### KPI tint tiles

Toned KPI cells are solid tint blocks. Every text element in the cell — index, label, value and meta — uses `tint-ink`, so one ratio covers all four elements per tile. White ink sits on the deep light-mode tints; black ink sits on the bright dark-mode tints.

| Tile | COBALT light | COBALT dark | PETROL light | PETROL dark |
|---|---|---|---|---|
| `tint-primary` with `tint-ink` | 7.79 | 8.92 | 7.71 | 12.33 |
| `tint-info` with `tint-ink` | 7.77 | 8.87 | 7.77 | 8.87 |
| `tint-warning` with `tint-ink` | 7.90 | 12.47 | 7.90 | 12.47 |
| `tint-success` with `tint-ink` | 7.72 | 8.78 | 7.72 | 8.78 |

Lowest text-on-tint ratio: 7.71 in all four theme/mode blocks combined (PETROL light primary). Every tint also clears 6:1 against `screen`, so the tiles read as colour blocks, not pastel washes. Untoned `.kpi` cells keep the `screen-soft` surface and normal ink colours. In print the tints force to white with black ink.

### Themes

**COBALT and PETROL are the two shipped themes.** Each has light and dark modes, with dark as the default mode. COBALT is the default theme, `cobalt` is the default and fallback key, and `petrol` selects the alternative. The `[data-theme="cobalt"]` and `[data-theme="petrol"]` blocks in `globals.css`, with their `.dark` variants, carry the full base token set, accent layer and chrome tokens.

**Accent layer.** Components consume semantic tokens, never palette hex values. Keep `primary` and `primary-text` separate even where their values match. The `priority-*` tokens alias the three state hues. `info` is a metric accent, not a state role. The `tint-*` tokens tint KPI tiles only: deep fills with white ink in light mode, bright fills with black ink in dark mode. The sidebar is not chrome: it uses the normal `screen-deep` surface in both modes, while the top bar and status bar keep the dark chrome tokens.

**COBALT design summary.** Neutral grey surfaces support a cobalt primary. The light primary pair is `#ffffff` on `#0043ce` at 7.79:1. The dark pair is `#001141` on `#78a9ff` at 7.71:1. The app frame stays dark cobalt in both modes.

**PETROL design summary.** Warm grey surfaces support a petrol primary. The light primary pair is `#ffffff` on `#005d5d` at 7.71:1. The dark pair is `#081a1c` on `#3ddbd9` at 10.50:1. The app frame stays dark petrol in both modes.

**Rules that survive in both themes:**

- Every state marker stays: `[!]`, line-through, uppercase, weight ramps, status dots and brackets. Colour is added on top of the marker, never instead of it.
- Focus-visible keeps the dashed outline treatment. The hue is `ring`.
- Reverse video remains the hover and focus treatment. `glow` is `none` and `scanline` is `transparent` in both modes.
- Accent text must measure at least 4.5:1 on `screen`, `screen-soft` and `screen-deep`. Borders and outlines must measure at least 3:1. Primary fill and foreground pairs must measure at least 4.5:1.
- Keep `line` and `chrome-line` away from control boundaries. Use `line-strong` and `chrome-line-strong` in the resting state.

**Storage.** `app_user.theme` and `app_user.theme_mode` are nullable user-preference columns. The backend accepts only `NULL`, `cobalt` or `petrol` for `theme`. Every read path falls back from NULL to `cobalt` and `dark`. Migration `20261220_0051` maps existing non-null theme preferences to `cobalt` and restricts the check constraint to `NULL`, `cobalt` or `petrol`. The SPA mirrors the preferences in the `theme` and `theme-mode` cookies. The inline bootstrap script reads the cookies before first paint. A missing or invalid `theme` falls back to `cobalt`, and a missing or invalid `theme-mode` falls back to `dark`. Sign-in hydrates the cookies from the user record, and sign-out leaves them in place. The palette picker offers COBALT and PETROL plus a light/dark mode choice.

**History.** COBALT and PETROL replaced MERIDIAN on 2026-12-20 after the user approved both themes. Later on 2026-12-20 the chart ramps were boosted to saturated primary hues, KPI tiles were tinted, and the sidebar reverted from dark chrome to the normal `screen-deep` surface. The earlier AS/400, Classic, Nord, Gruvbox and Solarized palettes were removed on 2026-12-17. Earlier tokens and rationale remain in `docs/02-reviews/2026-12-17-corporate-theme-research.md` and `docs/02-reviews/2026-12-20-business-theme-research.md` for history.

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
sidebar:   232px column, sticky under topbar, screen-deep, border-right line-strong
main:      minmax(0, 1fr), padding 12px 20px 20px
statusbar: 37px, chrome-bg, border-top line
```

The top bar and status bar use the selected theme's dark chrome tokens in both modes; the sidebar uses the normal `screen-deep` surface and ink tokens, so its hover and active rows use standard reverse video. Dialogs reset to the surface and ink tokens. Order is `topbar → shell(sidebar + main) → statusbar`. The sidebar is a grid column, not a floating panel; it scrolls independently (`height: calc(100vh - 58px - 37px)`) while the topbar and status bar stay put. `html { scroll-padding-top: 76px }` so anchors clear the sticky topbar.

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
- `screen-soft` — panels, form sections, untinted KPI cells, workflow strip, rail cards, hover fill
- **Chrome** — top bar and status bar use the selected theme's dark chrome tokens in both modes. The sidebar uses `screen-deep` with the normal ink tokens. Dialogs render on the surface and ink tokens.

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

- **KPI strip** above the panel: four tinted tiles. Each tone (`primary`, `info`, `warn`, `success`) fills its cell with the matching `tint-*` token, and every text element in the cell — index `01–04`, label `9.5px/700`, value `20px/700`, meta `9.5px` uppercase — sits in `tint-ink` (white on the deep light-mode tints, black on the bright dark-mode tints; lowest measured text-on-tint ratio 7.71:1). The four tiles use four distinct measured hues; the labels and values still carry the meaning, never colour alone. Untoned `.kpi` cells keep `screen-soft`.
- Status column uses the status pill (see Components).
- A two-line cell is allowed for supplier/document reference; every other cell stays single-line.
- Row density is identical to master data; do not enlarge rows for documents.

### Lists and pagination

Plain-English rule, written to survive the feature 38 rewrite of this file:

- List screens page on the server. Default page size 20, never more than 100 rows rendered at once. The table foot always shows the range and the total ("Showing 1–20 of 342").
- Search, filters and sorting run on the server, not on the rows already loaded. Changing a filter returns to page 1.
- The same applies inside documents and editors: order lines, invoice lines, price list products, count lines and journal lines page or virtualise once they can pass 50 rows. Editing state, selection and totals must survive moving between pages; totals always cover the whole document, never just the visible page.
- Worklists (allocation, approvals, suggestions) are lists and follow the same rule. A worklist must never hide work beyond a silent cap.
- Pickers and dropdowns search the server as you type. Fetching "the first 100" and stopping is forbidden: if a result is capped, the screen says so and tells the user to search to narrow it.
- Reports page like lists. Exporting everything is a separate, explicit action, never the default render.
- Small fixed sets that cannot grow (statuses, VAT codes, themes) may render in full. If a set can grow with trading, it pages.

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

- `[ ADD LINE ]` appends one blank row and moves focus to its SKU cell. Picking a product does not add a row — the table shows exactly the entered lines, with no auto-appended blank row. With no lines it shows the empty state.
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
- Charts use the saturated `chart-1…chart-5` ramp only — no gradients, no rounded corners, no 3D. Axes and gridlines use `line`; labels `9.5px` uppercase; legends uppercase. The KPI strip above is the dashboard's other colour block (four tinted tiles); panels, worklists and axes stay ink and line only.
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

- `@page A4 portrait`, margin `12mm`; force the selected theme's light surface tokens, black ink, monochrome output, no glow and no scanlines.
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
| `glow` | `none` (light and dark) | Reserved for "emitting" states. Neither theme emits light. |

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

Children inside a reversed surface must switch to `reverse-ink` explicitly (title, notes, pills, badges, dots). Notes may drop to `0.82` opacity inside reverse video; nothing else may. In the top-bar and status-bar chrome, hover uses `chrome-hover-bg` with `chrome-hover-ink` for both text and control borders. Sidebar hover and active rows use standard reverse video on `screen-deep`.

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

Both themes render flat. `--scanline` is `transparent` and `--glow` is `none` in both modes, so there is no CRT scanline overlay and no glow. Surfaces stay clean on screen and in print.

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

Both themes resolve `is-warning`, `is-success` and `is-danger` to their semantic accents while the dot, weight, line-through and brackets still carry the state. Status text always keeps its brackets.

### Priority pill

Bracketed `[ HIGH ]`, `11px`, uppercase. Weight and ink are the primary carrier: high = `ink-bright/700`, medium = `ink/600`, low = `ink-dim/400`. Both themes tint the text with the `priority-*` accent, never the background.

### Dialog

Native `<dialog>` in the top layer. Card: square, `screen-soft`, `1px line-strong`, no glow, `min(560px, calc(100vw - 28px))`, max height `min(88vh, 800px)`.

- Head and foot on `screen-deep` with `line-strong` rules.
- Eyebrow: reverse-video tag — solid `ink`, `reverse-ink` text, `10.5px/700`, uppercase.
- Title `20px/700` `ink-bright`; subtitle `10.5px` `ink-dim`.
- Backdrop: COBALT uses `rgba(0, 0, 0, 0.55)` light and `rgba(0, 0, 0, 0.72)` dark. PETROL uses `rgba(8, 26, 28, 0.58)` light and `rgba(0, 0, 0, 0.72)` dark.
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

6×6 square. Brightness encodes emphasis: `ink-faint` (pending/inactive) → `ink-dim` (done/reference) → `ink` (open) → `ink-bright` (current/attention). Inside reverse video it becomes `reverse-ink`. Each theme's status pill tints the dot with its semantic accent, but the brightness step and marker text remain.

---

## Accessibility

- Body text ≥ `4.5:1`. `ink-faint` is for meta only. On `screen / screen-deep / screen-soft`, its ratios are 7.10 / 5.92 / 7.81 for COBALT light, 7.61 / 8.83 / 6.36 for COBALT dark, 7.08 / 5.97 / 7.80 for PETROL light and 7.80 / 8.94 / 6.49 for PETROL dark.
- Focus is always visible, always dashed, and always switches to `reverse-ink` on solid fills.
- Every state signal has a non-colour carrier: `[!]`, label text, weight, or position.
- Hit targets: 24px minimum, 30–32px default.
- Keep the skip link, `sr-only` utility, `[hidden] { display: none !important }`, and generous `scroll-padding`.
- Honest semantics: native `<button>`, `<dialog>`, `aria-pressed` for toggles, `aria-invalid` for fields.
- Reduced motion removes the blink. Neither theme uses scanlines.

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

- Dark mode and COBALT are the defaults. A small inline script in `index.html` reads the `theme` and `theme-mode` cookies, falls back to `cobalt` and `dark` when missing or invalid, and sets `<html data-theme="cobalt" class="dark">` before first paint. Runtime changes select `cobalt` or `petrol`, update the same attributes and rewrite the cookies. The palette picker offers COBALT and PETROL plus a light/dark mode choice. No theme library.
- Neither theme has a CRT scanline overlay or glow (`--scanline: transparent`, `--glow: none`). Never add per-panel textures.
- `tabular-nums` belongs on `body`, not on individual numbers.
- If a shadcn component's default radius, shadow, or sans font leaks through, override it at the token level rather than patching one instance.
