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
