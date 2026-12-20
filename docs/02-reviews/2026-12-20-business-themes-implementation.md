# COBALT and PETROL theme implementation

**Date:** 2026-12-20  
**Status:** Implemented with two business themes. COBALT is the default and PETROL is the alternative. Both support light and dark modes, with dark mode as the default.  
**Skills used for this record:** `web-design-guidelines` and `unslop`.  
**Value source:** [Business light and dark theme research](2026-12-20-business-theme-research.md), sections 3.1 to 3.4 and section 5.

## Decision

On 2026-12-20, the user first approved COBALT, then explicitly requested PETROL as well. The later decision overrides the research recommendation to ship only one theme. COBALT and PETROL replaced MERIDIAN on that date.

The theme keys are `cobalt` and `petrol`. COBALT is the default and cookie fallback. The palette picker offers both themes and a light/dark mode choice.

## Adopted tokens

These values are copied from the research without adjustment. Components keep the existing semantic variable names. `--primary` and `--primary-text` remain separate roles even where their values match.

### COBALT

| CSS variable | Light | Dark |
|---|---|---|
| `--screen` | `#f4f4f4` | `#161616` |
| `--screen-deep` | `#e0e0e0` | `#000000` |
| `--screen-soft` | `#ffffff` | `#262626` |
| `--ink` | `#161616` | `#f4f4f4` |
| `--ink-bright` | `#000000` | `#ffffff` |
| `--ink-dim` | `#393939` | `#c6c6c6` |
| `--ink-faint` | `#525252` | `#a8a8a8` |
| `--line` | `#c6c6c6` | `#393939` |
| `--line-strong` | `#6f6f6f` | `#8d8d8d` |
| `--reverse-bg` | `#161616` | `#f4f4f4` |
| `--reverse-ink` | `#ffffff` | `#161616` |
| `--primary` | `#0043ce` | `#78a9ff` |
| `--primary-foreground` | `#ffffff` | `#001141` |
| `--primary-text` | `#0043ce` | `#78a9ff` |
| `--destructive` | `#a2191f` | `#ff8389` |
| `--warning` | `#684e00` | `#f1c21b` |
| `--success` | `#0e6027` | `#42be65` |
| `--info` | `#00539a` | `#33b1ff` |
| `--priority-high` | `#a2191f` | `#ff8389` |
| `--priority-medium` | `#684e00` | `#f1c21b` |
| `--priority-low` | `#0e6027` | `#42be65` |
| `--ring` | `#0f62fe` | `#78a9ff` |
| `--chart-1` | `#0043ce` | `#a6c8ff` |
| `--chart-2` | `#947100` | `#42be65` |
| `--chart-3` | `#2f4a0b` | `#f1c21b` |
| `--chart-4` | `#0081a1` | `#ff7eb6` |
| `--chart-5` | `#711e6c` | `#be95ff` |
| `--backdrop` | `rgba(0, 0, 0, 0.55)` | `rgba(0, 0, 0, 0.72)` |
| `--chrome-bg` | `#001d6c` | `#001141` |
| `--chrome-ink` | `#f4f4f4` | `#f4f4f4` |
| `--chrome-ink-dim` | `#c6c6c6` | `#c6c6c6` |
| `--chrome-ink-faint` | `#a8a8a8` | `#a8a8a8` |
| `--chrome-line` | `#525252` | `#525252` |
| `--chrome-line-strong` | `#8d8d8d` | `#8d8d8d` |
| `--chrome-hover-bg` | `#78a9ff` | `#78a9ff` |
| `--chrome-hover-ink` | `#001141` | `#001141` |

### PETROL

| CSS variable | Light | Dark |
|---|---|---|
| `--screen` | `#f7f3f2` | `#171414` |
| `--screen-deep` | `#e5e0df` | `#000000` |
| `--screen-soft` | `#ffffff` | `#272525` |
| `--ink` | `#171414` | `#f7f3f2` |
| `--ink-bright` | `#000000` | `#ffffff` |
| `--ink-dim` | `#3c3838` | `#cac5c4` |
| `--ink-faint` | `#565151` | `#ada8a8` |
| `--line` | `#cac5c4` | `#3c3838` |
| `--line-strong` | `#726e6e` | `#8f8b8b` |
| `--reverse-bg` | `#022b30` | `#f7f3f2` |
| `--reverse-ink` | `#ffffff` | `#171414` |
| `--primary` | `#005d5d` | `#3ddbd9` |
| `--primary-foreground` | `#ffffff` | `#081a1c` |
| `--primary-text` | `#005d5d` | `#3ddbd9` |
| `--destructive` | `#a2191f` | `#ff8389` |
| `--warning` | `#684e00` | `#f1c21b` |
| `--success` | `#0e6027` | `#42be65` |
| `--info` | `#00539a` | `#33b1ff` |
| `--priority-high` | `#a2191f` | `#ff8389` |
| `--priority-medium` | `#684e00` | `#f1c21b` |
| `--priority-low` | `#0e6027` | `#42be65` |
| `--ring` | `#007d79` | `#3ddbd9` |
| `--chart-1` | `#005d5d` | `#3ddbd9` |
| `--chart-2` | `#8a3ffc` | `#a6c8ff` |
| `--chart-3` | `#c05600` | `#f1c21b` |
| `--chart-4` | `#2672de` | `#ff7eb6` |
| `--chart-5` | `#b04abd` | `#be95ff` |
| `--backdrop` | `rgba(8, 26, 28, 0.58)` | `rgba(0, 0, 0, 0.72)` |
| `--chrome-bg` | `#022b30` | `#081a1c` |
| `--chrome-ink` | `#f7f3f2` | `#f7f3f2` |
| `--chrome-ink-dim` | `#cac5c4` | `#cac5c4` |
| `--chrome-ink-faint` | `#ada8a8` | `#ada8a8` |
| `--chrome-line` | `#3c3838` | `#3c3838` |
| `--chrome-line-strong` | `#8f8b8b` | `#8f8b8b` |
| `--chrome-hover-bg` | `#3ddbd9` | `#3ddbd9` |
| `--chrome-hover-ink` | `#081a1c` | `#081a1c` |

## Measured contrast

The research measured every surface in `screen / screen-deep / screen-soft` order. This table gives the minimum result across the intended surfaces or pairs. Ratios are shown to two decimals.

| Measure | COBALT light | COBALT dark | PETROL light | PETROL dark |
|---|---|---|---|---|
| Lowest body text ratio | 13.71 | 13.76 | 14.01 | 13.83 |
| Lowest secondary or meta text ratio | 5.92 | 6.36 | 5.97 | 6.49 |
| Lowest accent text ratio | 5.85 | 6.33 | 5.90 | 6.38 |
| Primary fill and foreground pair | 7.79 | 7.71 | 7.71 | 10.50 |
| Lowest chart mark ratio | 3.42 | 6.33 | 3.51 | 6.42 |
| Lowest chart colour-vision Delta E | 20.37 | 22.45 | 22.27 | 22.24 |

PETROL's lowest body-text ratio across both modes is 13.83:1 in dark mode. All intended token pairs in both themes pass the research contrast budget. Chrome hover uses `--chrome-hover-ink` for both text and control borders on `--chrome-hover-bg`.

## Changes made

- **Frontend CSS.** Added the COBALT and PETROL token blocks for light and dark modes. Kept semantic colour mapping, flat surfaces, status markers and separate chart ramps. Applied each theme's backdrop and chrome values.
- **Frontend behaviour.** Made COBALT and dark mode the defaults. Added both palettes to the picker, retained light/dark mode selection and kept `cobalt` as the fallback for missing or invalid cookies and NULL user preferences.
- **Chrome hover.** Applied `--chrome-hover-ink` to hover text and control borders. The resting `--chrome-line-strong` colour does not pass on either hover fill.
- **Backend preferences.** Limited non-null theme values to `cobalt` and `petrol`, including the API schema and generated client contract.
- **Migration.** Added `20261220_0051` to map existing non-null preferences to `cobalt` and restrict `app_user.theme` to NULL, `cobalt` or `petrol`.
- **Tests.** Updated theme preference and migration coverage for both keys, NULL fallback, mode handling, schema literals and migration behaviour. Updated browser theme coverage for the two palettes and their modes.

## Record keeping

The earlier [business theme research](2026-12-20-business-theme-research.md) remains unchanged after implementation, as section 5 requires. The [2026-12-17 corporate theme research](2026-12-17-corporate-theme-research.md) also remains unchanged. This file records the adopted values and implementation separately.

The contrast figures in this record come from the research measurements. This documentation update did not run code tests.

## Addendum, 2026-12-20: chart boost, tinted KPI tiles, sidebar revert and hover fix

**Date:** 2026-12-20
**Status:** Implemented in `globals.css`, `DESIGN.md` and the theme and shell browser tests. No backend, order page or order test files were changed by this work.

### What the user asked for

The user chose "Boost charts and KPI accents" with "Tinted KPI tiles". Nothing in `DESIGN.md` banned primary colours. The muted look came from contrast-driven darkened light-mode values — COBALT chart-2 `#947100` (mustard) and chart-3 `#2f4a0b` (olive), PETROL light chart-3 `#c05600` — and from text-safe KPI value colours on plain cells.

While this work was running, the user also chose "Sidebar only, both modes": the sidebar loses its dark chrome block in light and dark for both themes, because the block was too much solid colour. The top bar and status bar keep their dark chrome.

A third folded-in fix: hovering a sales order line made the SKU, Type and Fulfilment text vanish. The row kept its paper background while descendant hover rules turned those spans to reverse ink (white on light paper, near-black on dark paper). The coordinator diagnosed the selector clash and this addendum records the fix.

### New chart values

Candidates were computed with a Python script before any CSS was edited, and measured on `screen`, `screen-deep` and `screen-soft` for every theme and mode. The colour-vision screen is the same method as the business theme research: Machado severity-1.0 matrices on linear sRGB, then CIE76 Delta E. Each new set also passes the textbook-correct linear application of the same matrices, so the result does not depend on that detail.

COBALT chart tokens, old value then new value:

| Token | Light old | Light new | Dark old | Dark new |
|---|---|---|---|---|
| `--chart-1` | `#0043ce` | `#0019e8` | `#a6c8ff` | `#a6c8ff` (kept) |
| `--chart-2` | `#947100` | `#00593e` | `#42be65` | `#00b248` |
| `--chart-3` | `#2f4a0b` | `#ac6911` | `#f1c21b` | `#ffc400` |
| `--chart-4` | `#0081a1` | `#e6177e` | `#ff7eb6` | `#ff4fa3` |
| `--chart-5` | `#711e6c` | `#8311a6` | `#be95ff` | `#a56eff` |

PETROL chart tokens, old value then new value:

| Token | Light old | Light new | Dark old | Dark new |
|---|---|---|---|---|
| `--chart-1` | `#005d5d` | `#0081b9` | `#3ddbd9` | `#3ddbd9` (kept) |
| `--chart-2` | `#8a3ffc` | `#00593e` | `#a6c8ff` | `#00a651` |
| `--chart-3` | `#c05600` | `#ac6911` | `#f1c21b` | `#ffc400` |
| `--chart-4` | `#2672de` | `#e8257a` | `#ff7eb6` | `#ff5c9e` |
| `--chart-5` | `#b04abd` | `#8416d9` | `#be95ff` | `#a56eff` |

Each set now reads in one family order: blue, green, amber, pink, purple. COBALT dark chart-1 keeps `#a6c8ff` because the set passes with it at full margin. COBALT light chart-1 moves from `#0043ce` to the stronger blue `#0019e8` because searches that held `#0043ce` fixed could not pass the green–amber and blue–green colour-vision pairs at the same time as the other screens; the blue family stays saturated either way.

### New KPI tint tokens

Toned KPI cells are now solid colour blocks. Light mode uses deep fills with white text. Dark mode uses bright fills with black text. Every text element in a toned cell — index, label, value and meta — uses `tint-ink`, overriding the old per-tone value colours. Untoned `.kpi` cells (for example the account balance strip) keep `screen-soft` and their normal ink colours, so nothing else breaks. In print, the tints force to white with black ink to keep the monochrome print contract.

| Token | COBALT light | COBALT dark | PETROL light | PETROL dark |
|---|---|---|---|---|
| `--tint-primary` | `#0043ce` | `#78a9ff` | `#005d5d` | `#3ddbd9` |
| `--tint-info` | `#00539a` | `#33b1ff` | `#00539a` | `#33b1ff` |
| `--tint-warning` | `#8f3400` | `#f1c21b` | `#8f3400` | `#f1c21b` |
| `--tint-success` | `#0e6027` | `#42be65` | `#0e6027` | `#42be65` |
| `--tint-ink` | `#ffffff` | `#000000` | `#ffffff` | `#000000` |

Light-mode `tint-warning` is a new burnt orange instead of the olive warning token `#684e00`, so the warn tile reads as a vivid orange block while white text still clears 7:1. The other light tints reuse the deep semantic values; the dark tints reuse the bright semantic values.

### Measured minima

All ratios were measured from the token values in `globals.css` after the edit.

| Measure | COBALT light | COBALT dark | PETROL light | PETROL dark |
|---|---|---|---|---|
| Lowest chart contrast on screen, screen-deep or screen-soft | 3.32 | 4.52 | 3.23 | 4.55 |
| Closest pair, normal vision Delta E | 44.81 | 61.18 | 54.65 | 51.40 |
| Worst colour-vision Delta E (research screen) | 20.80 | 30.62 | 20.12 | 22.85 |
| Lowest text-on-tint ratio, any tone or element | 7.72 | 8.78 | 7.71 | 8.78 |

Every chart token clears 3:1 on all three surfaces. Every closest pair clears 40 in normal vision and 20 in each colour-vision simulation. Every text element on every tint clears 7:1. Colour is still never the only cue: chart legends, labels and values stay, and KPI labels and values stay.

### Sidebar revert

`.sidebar` left the chrome scope in `globals.css`. The sidebar now uses the normal `screen-deep` surface with the theme ink, line and reverse tokens in both modes and both themes. Sidebar hover, focus and active rows use standard reverse video again, and the sidebar rules that forced `chrome-hover-ink` borders on hover fills were removed. The top bar keeps its chrome hover border rules, including the top bar user block. Dialogs still live in the top bar subtree and still reset to paper and ink tokens.

Sidebar text stays readable on `screen-deep`: the lowest sidebar text ratio is `ink-faint` on `screen-deep` at 5.92 in COBALT light, then 5.97 PETROL light, 8.83 COBALT dark and 8.94 PETROL dark. All are above 4.5:1, and body and label ink sit far above that.

### Doc-edit table hover fix

The descendant hover rules for links, buttons (except `.line-sku` and `.row-remove`), status pills and text, dots, bars and bar fills, checkboxes, `.sku` and `.cell-sub` are now scoped to `.data-table:not(.doc-edit-table)`. Editable document tables keep their transparent row hover, so their SKU, Type and Fulfilment spans keep resting colours on hover. Paired `.is-selected` selectors are unchanged, because selected rows do take the reverse fill. The print-media row hover rule got the same scoping. `.doc-edit-table` row hover itself, `.line-sku:hover` and all resting colours are unchanged.

### Tests

- `frontend/e2e/theme.spec.ts`: token maps now cover the new chart values and all five tint tokens in all four blocks. Chart-1 fill expectations follow the new blues. The frame check now expects chrome on `.topbar` and `.statusbar` and `screen-deep` on `.sidebar` (COBALT light `rgb(224, 224, 224)`, COBALT dark `rgb(0, 0, 0)`, PETROL light `rgb(229, 224, 223)`, PETROL dark `rgb(0, 0, 0)`). Each theme and mode also asserts all four KPI tint backgrounds and label and value colours.
- `frontend/e2e/shell.spec.ts`: the four-KPI-hues check now reads tint background colours instead of value colours. The documented-theme check also asserts the sidebar background is `screen-deep` in every theme and mode.
- A temporary Playwright probe (run, then deleted) verified the hover fix on injected `.data-table` and `.data-table.doc-edit-table` rows in all four theme and mode combinations at three viewports: on edit tables, `.sku` and `.cell-sub` computed colours on hover equalled resting colours (COBALT light `rgb(0, 0, 0)` and `rgb(57, 57, 57)`; COBALT dark `rgb(255, 255, 255)` and `rgb(198, 198, 198)`; PETROL light `rgb(0, 0, 0)` and `rgb(60, 56, 56)`; PETROL dark `rgb(255, 255, 255)` and `rgb(202, 197, 196)`), while plain tables still reverse on hover.
- Dashboard screenshots in all four combinations were taken to a temp folder outside the repo and inspected: charts and KPI tiles are vivid, sidebar text and the active area stay readable on `screen-deep`, and the top bar keeps its dark chrome. Screenshots were not committed.
- Gates: `npm run lint` passed clean, `npm run typecheck` passed clean, `npm run build` passed, and `npx playwright test e2e/theme.spec.ts e2e/shell.spec.ts` across the three configured viewports passed 70 tests with 2 skipped (the drawer test skips on desktop viewports by design).
- The business theme research report was not edited. No commit or push was made, and the running dev servers were left alone.
