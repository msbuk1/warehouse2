# Business light and dark theme research for Warehouse 2

**Date:** 2026-12-20  
**Purpose:** Assess business-app light and dark palettes with readable colour, firm text and clear controls. The brief rules out muted accents and low-contrast charts.  
**Status:** Research only. No application code, styles or design rules changed.  
**Skills used:** `research` and `unslop`.  
**Inputs read:** [`DESIGN.md`](../../DESIGN.md), [`CONTEXT.md`](../../CONTEXT.md), the canonical domain model and the [2026-12-17 corporate theme review](2026-12-17-corporate-theme-research.md).

## Method and verification limits

- The survey uses five primary design-system sources: IBM Carbon, SAP Fiori, Microsoft Fluent, USWDS and Atlassian. WCAG 2.2 supplies the conformance thresholds. No blogs or secondary palette write-ups are used.
- Exact swatches come from the official documentation or official token source. Warehouse 2 tokens are project adaptations. Their presence here does not mean the source system endorses the complete candidate palette.
- A local Python script calculated every contrast ratio from the sRGB hex values. It uses the WCAG relative-luminance formula and `(L1 + 0.05) / (L2 + 0.05)` [S12]. Values are rounded to two decimals for display. Pass or fail was decided before rounding, as WCAG instructs [S12][S14].
- Every surface column is ordered `screen / screen-deep / screen-soft`. Primary, reverse and danger pairs use the stated foreground on the stated fill. Chrome measurements use `chrome-bg`, except the hover rows.
- Chart separation uses CIE76 Delta E in CIELAB. The colour-vision check applies the published Machado severity-1.0 protanomaly, deuteranomaly and tritanomaly matrices to linear sRGB, followed by CIE76 Delta E [S16]. Severity 1.0 represents dichromacy for the protan and deutan models. The tritan result is a model approximation, not a clinical test for tritanopia.
- For this review, a chart set had to reach 40 normal-vision Delta E and 20 in each colour-vision simulation for its closest pair. These are project screening targets, not WCAG thresholds. Labels, legends, direct values and patterns remain necessary [S11][S15].
- Backdrop alpha values have no single contrast ratio without the content beneath them, so they are not assigned one. `line` and `chrome-line` are hairline dividers only. They are not control borders and are not held to the project's 3:1 strong-border rule.

## 1. What the source systems do

### IBM Carbon

Carbon makes neutral grey the main field and blue the main action colour. Other colours have specific jobs [S1]. Its four base backgrounds are White `#ffffff`, Gray 10 `#f4f4f4`, Gray 90 `#262626` and Gray 100 `#161616`. Light layers alternate White and Gray 10. Dark layers become one step lighter at each level [S1].

Carbon's core tokens assign Gray 100 `#161616` to light primary text, Gray 70 `#525252` to secondary text and Gray 60 `#6f6f6f` to helper text. Gray 100 dark mode assigns Gray 10 `#f4f4f4`, Gray 30 `#c6c6c6` and Gray 40 `#a8a8a8` to those roles [S2][S3]. Blue 60 `#0f62fe` is the standard button and interactive colour. Blue 70 `#0043ce` is the light link-hover and secondary-link colour. Gray 100 uses Blue 40 `#78a9ff` for primary links [S2].

The light support tokens are Red 60 `#da1e28`, Green 50 `#24a148`, Yellow 30 `#f1c21b` and Blue 70 `#0043ce`. Gray 100 switches to Red 50 `#fa4d56`, Green 40 `#42be65`, Yellow 30 and Blue 50 `#4589ff` [S2]. Carbon separates subtle borders from strong borders. Gray 50 `#8d8d8d` is the documented strong border for its paired field, while Gray 100 `#161616` is the light high-contrast border [S2]. That documented pairing does not prove Gray 50 will clear 3:1 on every Warehouse 2 surface, so local measurement still decides the token.

Carbon's categorical chart sequence starts Purple 70 `#6929c4`, Cyan 50 `#1192e8`, Teal 70 `#005d5d`, Magenta 70 `#9f1853` and Red 50 `#fa4d56`. Carbon says to apply that sequence to separate neighbouring series [S4]. Its status guidance pairs colour with labels, shapes or symbols rather than using colour alone [S5].

### SAP Fiori

SAP publishes separate reference palettes for Quartz Light and Evening Horizon. It tells implementers to map those values through theme control parameters rather than hard-code reference colours into controls [S6][S7].

| Role | Quartz Light | Evening Horizon | Source |
|---|---|---|---|
| Page and container surfaces | Home base `#edeff0`, content `#f7f7f7`, column headers `#f2f2f2`, cards `#ffffff` | App base `#12171c`, cards `#1d232a`, table group headers `#171b21` | [S6][S7] |
| Text levels | Text `#32363a`, subtitles `#6a6d70`, placeholders `#74777a` | Text `#f5f6f7`, subtitles and placeholders `#8396a8` | [S6][S7] |
| Borders | Controls `#89919a`, containers `#d9d9d9`, lists `#e5e5e5` | Primary border reference `#a9b4be`, derived controls `#758ca4`, containers and tables `#2e3742` | [S6][S7] |
| Brand and selection | Shell `#354a5f`, brand `#0a6ed1`, selected and icons `#0854a0` | Brand `#4db1ff`, list selection `#1d2d3e` | [S6][S7] |
| Negative, critical, positive, information text | `#bb0000`, `#e9730c`, `#107e3e`, `#0a6ed1` | `#fa6161`, `#ffdf72`, `#97dd40`, `#4db1ff` | [S6][S7] |

Evening Horizon is for low-light work and does not replace SAP's high-contrast themes [S7]. Its light foreground accents sit on dark neutral surfaces. This supports separate dark variants rather than a direct inversion of the light palette.

### Microsoft Fluent 2

Fluent divides colour into neutral, shared and brand palettes. Neutrals carry surfaces, text and layout. Shared colours carry reusable component and status meaning. Brand colour is for recognition and selected actions, not large surfaces [S8]. Fluent also says to pair semantic colour with other indicators and to change shared-colour brightness and saturation in dark mode [S8].

The official web token source gives these exact light and dark pairs [S9]:

| Token | Light | Dark |
|---|---|---|
| `colorNeutralBackground1` | `#ffffff` | `#292929` |
| `colorNeutralCardBackground` | `#fafafa` | `#333333` |
| `colorNeutralForeground1` | `#242424` | `#ffffff` |
| `colorNeutralForeground2` | `#424242` | `#d6d6d6` |
| `colorNeutralStrokeAccessible` | `#616161` | `#adadad` |
| `colorBrandBackground` | `#0f6cbd` | `#115ea3` |
| `colorBrandForeground1` | `#0f6cbd` | `#479ef5` |

Fluent status tokens change shade or tint between modes. For example, danger foreground uses a cranberry shade in light mode and a cranberry tint in dark mode. Success and warning follow the same role-based pattern [S9].

### USWDS

USWDS publishes a full graded palette with regular and vivid families [S10]. This is useful when a hue is right but its current grade fails on one surface. The review uses these exact source swatches in candidate charts and warnings:

- `yellow-50v #947100`, `green-70v #2f4a0b`, `cyan-50v #0081a1` and `violet-warm-70v #711e6c` for COBALT light charts.
- `orange-50v #c05600`, `blue-warm-50v #2672de` and `violet-warm-50 #b04abd` for PETROL light charts.
- `gold-60v #7a591a` was measured as a possible warning colour. It passes, but Carbon Yellow 70 `#684e00` gives more margin on the recessed surface, so the candidates use the Carbon value [S3][S10].

### Atlassian

Atlassian separates chart colours from text and border tokens. It uses brand colour for a single-series chart, categorical colours only for separate categories, and no more than five or six colours in one chart [S11]. Its chart guidance says chart colours meet 3:1 on Atlassian elevation surfaces, but adjacent colours may not meet 3:1 against each other. It therefore calls for a border or gap between adjacent marks [S11].

Atlassian also says not to place text on chart fills, to use shapes, line textures, patterns or direct labels, and to supply tabular or textual alternatives. Dark-mode chart tokens have different values from light-mode tokens [S11].

### What Warehouse 2 should take from the evidence

1. Keep surfaces neutral and use borders for structure. Carbon alternates White and Gray 10 in light mode and lightens raised dark layers [S1]. Fluent also uses lighter neutrals to mark the main surface [S8].
2. Use near-black body ink on light surfaces and near-white body ink on dark surfaces. Carbon, SAP and Fluent all separate primary and secondary text roles [S2][S6][S7][S9].
3. Give hairlines and control borders different tokens. Carbon and Fluent have separate subtle and accessible border roles [S2][S9].
4. Keep action colour out of large neutral fields. Carbon uses one main blue action family, and Fluent warns against large brand-colour surfaces [S1][S8].
5. Keep status colours attached to meaning and pair them with labels or symbols [S5][S8][S15].
6. Use separate chart tokens, limit the number of series hues and provide non-colour identification [S4][S11].
7. Use different dark values for accents and raised surfaces. Carbon, SAP, Fluent and Atlassian all remap roles for dark mode rather than reuse the light values [S1][S7][S9][S11].

## 2. Contrast rules for this project

### WCAG floors and the stricter project budget

| Rule | Requirement | Source |
|---|---|---|
| WCAG 2.2 1.4.3, AA | Normal text and images of text need at least 4.5:1. Large text needs at least 3:1. Large means about 24 CSS px regular or 18.5 CSS px bold. | [S12] |
| WCAG 2.2 1.4.6, AAA | Normal text needs at least 7:1 and large text at least 4.5:1. | [S13] |
| WCAG 2.2 1.4.11, AA | Visual information needed to identify controls and states needs at least 3:1 against adjacent colours. Meaningful graphical objects also need 3:1. | [S14] |
| WCAG 2.2 1.4.1, A | Colour cannot be the only visual way to convey information, an action or a distinction. | [S15] |

WCAG does not demand a universal contrast ratio between every pair of chart lines. It does require the parts needed to understand the graphic to reach 3:1 against adjacent colours. It also describes boundaries for adjacent pie slices and accepts equivalent labels and values as another way to convey the information [S14]. Atlassian still recommends a gap or border between adjacent chart colours [S11].

Warehouse 2 uses the following stricter budget for these candidates.

| Role | Project target |
|---|---|
| Body text, `ink` and `ink-bright` | At least 12:1 on all three surfaces |
| Secondary and meta text, `ink-dim` and `ink-faint` | At least 4.5:1, with 7:1 preferred where the palette allows it |
| Accent text, including `primary-text`, status and priority tokens | At least 4.5:1 on all three surfaces |
| Primary fill and `primary-foreground` | At least 4.5:1 |
| Reverse-video pair and danger-hover pair | At least 4.5:1 |
| `line-strong`, `ring` and chrome control borders | At least 3:1 on every intended adjacent surface |
| Chart marks | At least 3:1 on every surface |
| Chart closest pair | Project screening target of 40 normal Delta E and 20 in each colour-vision simulation |

### How to avoid washed-out results

1. Use dark ink on light surfaces and off-white ink on dark surfaces. Do not create secondary text by lowering opacity. Choose an opaque swatch and measure it.
2. Do not use pale accent colours for text. A pale fill can work as a badge background, but its label needs a separate dark text token.
3. Split action fill from action text. `--primary` controls the button fill. `--primary-text` controls links and primary KPI values. MERIDIAN already needs this split because its light orange fill is not text-safe on the recessed surface [S17].
4. Use darker variants in light mode and lighter variants in dark mode. Do not reuse one accent hex in both modes without measuring both.
5. Test the darkest light surface and the lightest dark surface. White-only and black-only checks miss failures on `screen-deep` and `screen-soft`.
6. Keep `line` for decorative hairlines. Use `line-strong` for inputs, panels, buttons and other meaningful boundaries. Use `ring` for the dashed focus outline.
7. Give every status a label, bracket, weight change, symbol or pattern. Colour supports the state. It does not carry it alone [S5][S15].
8. Keep chart text next to marks rather than on saturated fills. Use direct labels or legends, values, patterns or line styles, and a data table where the screen allows it [S11].

### Source values rejected during measurement

| Test | Measured result | Decision |
|---|---|---|
| Carbon Blue 60 `#0f62fe` on COBALT light surfaces | 4.55 / 3.79 / 5.00 | Suitable for `ring`, not for the project's accent-text rule on `screen-deep`. Primary text uses Blue 70 `#0043ce` at 7.09 / 5.90 / 7.79. |
| Carbon Yellow 60 `#8e6a00` on COBALT light surfaces | 4.53 / 3.78 / 4.99 | Failed 4.5:1 on `screen-deep`. Replaced with Yellow 70 `#684e00` at 7.13 / 5.94 / 7.84. |
| Carbon Gray 50 `#8d8d8d` on COBALT light surfaces | 3.02 / 2.51 / 3.32 | Failed the 3:1 strong-border rule on `screen-deep`. Replaced with Gray 60 `#6f6f6f` at 4.57 / 3.81 / 5.02. |
| COBALT light Blue 70 and Purple 70 chart pair | 20.90 normal Delta E, 7.24 protan, 10.75 deutan, 11.33 tritan | Rejected as too similar. The final set clears 40 normal and 20 in every simulation. |
| MERIDIAN light primary fill `#e85d1f` on its surfaces | 3.09 / 2.83 / 3.49 | The orange fill falls below 3:1 on `screen-deep`. Both candidates raise the minimum primary-fill ratio to 5.90:1. Current values from [S17], measured here with the same script. |

## 3. Candidate palettes

| Candidate | Direction | Light primary | Dark primary | Decision |
|---|---|---|---|---|
| COBALT | Carbon neutral grey, cobalt action and chrome, saturated categorical charts | `#0043ce` | `#78a9ff` | Recommended replacement for MERIDIAN |
| PETROL | Carbon warm grey, deep petrol action and chrome, warmer light chart accents | `#005d5d` | `#3ddbd9` | Alternative if warm paper must remain |

COBALT is the clearer break from MERIDIAN's orange and navy. PETROL keeps a warm surface and swaps orange for teal. Both keep text and status colours readable on every surface.

Both candidates use black `screen-deep` for recessed wells. This is a Warehouse 2 role decision, not Carbon's raised-layer model. Carbon lightens each raised dark layer [S1]. The candidates follow that direction for `screen-soft`, while `screen-deep` remains a deliberate high-contrast recess for table headers and inputs.

### 3.1 COBALT tokens

Most neutral, action and status values come from Carbon's official swatches [S2][S3]. Light chart colours 2 to 5 come from USWDS [S10]. The chart sets are custom measured selections, not Carbon's published categorical sequence.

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

Chart source mapping:

| Mode | `chart-1` | `chart-2` | `chart-3` | `chart-4` | `chart-5` |
|---|---|---|---|---|---|
| Light | Carbon Blue 70 | USWDS `yellow-50v` | USWDS `green-70v` | USWDS `cyan-50v` | USWDS `violet-warm-70v` |
| Dark | Carbon Blue 30 | Carbon Green 40 | Carbon Yellow 30 | Carbon Magenta 40 | Carbon Purple 40 |

### 3.2 COBALT measured contrast

Text and accents, with surfaces in `screen / screen-deep / screen-soft` order:

| Token | Light | Dark |
|---|---|---|
| `ink` | 16.45 / 13.71 / 18.10 | 16.45 / 19.09 / 13.76 |
| `ink-bright` | 19.09 / 15.91 / 21.00 | 18.10 / 21.00 / 15.13 |
| `ink-dim` | 10.50 / 8.75 / 11.55 | 10.59 / 12.29 / 8.86 |
| `ink-faint` | 7.10 / 5.92 / 7.81 | 7.61 / 8.83 / 6.36 |
| `primary` on surfaces | 7.09 / 5.90 / 7.79 | 7.68 / 8.92 / 6.43 |
| `primary-text` | 7.09 / 5.90 / 7.79 | 7.68 / 8.92 / 6.43 |
| `destructive` and `priority-high` | 7.08 / 5.90 / 7.79 | 7.63 / 8.86 / 6.38 |
| `warning` and `priority-medium` | 7.13 / 5.94 / 7.84 | 10.75 / 12.47 / 8.99 |
| `success` and `priority-low` | 7.02 / 5.85 / 7.72 | 7.57 / 8.78 / 6.33 |
| `info` | 7.06 / 5.88 / 7.77 | 7.65 / 8.87 / 6.39 |
| `line-strong` | 4.57 / 3.81 / 5.02 | 5.45 / 6.33 / 4.56 |
| `ring` | 4.55 / 3.79 / 5.00 | 7.68 / 8.92 / 6.43 |

| Pair | Light | Dark |
|---|---|---|
| `primary-foreground` on `primary` | 7.79 | 7.71 |
| `reverse-ink` on `reverse-bg` | 18.10 | 16.45 |
| `primary-foreground` on `destructive` for danger hover | 7.79 | 7.66 |

Chrome measurements:

| Pair | Light | Dark |
|---|---|---|
| `chrome-ink` on `chrome-bg` | 13.71 | 16.51 |
| `chrome-ink-dim` on `chrome-bg` | 8.83 | 10.63 |
| `chrome-ink-faint` on `chrome-bg` | 6.34 | 7.64 |
| `chrome-line-strong` on `chrome-bg` | 4.54 | 5.47 |
| `chrome-hover-bg` on `chrome-bg` | 6.41 | 7.71 |
| `chrome-hover-ink` on `chrome-hover-bg` | 7.71 | 7.71 |
| Hover border using `chrome-hover-ink` on `chrome-hover-bg` | 7.71 | 7.71 |
| `chrome-line` on `chrome-bg`, hairline only | 1.93 | 2.32 |
| `chrome-line-strong` on `chrome-hover-bg`, not used | 1.41 fail | 1.41 fail |

The hover implementation must switch control borders to `chrome-hover-ink`. Leaving `chrome-line-strong` on the hover fill fails 3:1.

Chart contrast:

| Chart | Light, `screen / deep / soft` | Dark, `screen / deep / soft` |
|---|---|---|
| `chart-1` | 7.09 / 5.90 / 7.79 | 10.62 / 12.33 / 8.88 |
| `chart-2` | 4.13 / 3.44 / 4.54 | 7.57 / 8.78 / 6.33 |
| `chart-3` | 9.07 / 7.56 / 9.98 | 10.75 / 12.47 / 8.99 |
| `chart-4` | 4.10 / 3.42 / 4.51 | 7.68 / 8.91 / 6.42 |
| `chart-5` | 9.07 / 7.56 / 9.98 | 7.70 / 8.93 / 6.44 |

Closest chart pair by CIE76 Delta E:

| Vision model | Light minimum and pair | Dark minimum and pair |
|---|---|---|
| Normal | 41.59, `chart-2` and `chart-3` | 40.03, `chart-1` and `chart-5` |
| Protanopia model | 20.37, `chart-4` and `chart-5` | 22.45, `chart-2` and `chart-3` |
| Deuteranopia model | 20.88, `chart-3` and `chart-5` | 26.57, `chart-1` and `chart-5` |
| Tritanomaly model | 20.37, `chart-2` and `chart-5` | 23.37, `chart-3` and `chart-4` |

**COBALT result:** all intended token pairs pass. The lowest body-text ratio is 13.71:1. The lowest secondary-text ratio is 5.92:1. The lowest accent-text ratio is 5.85:1. The lowest chart ratio is 3.42:1. The lowest chart separation is 20.37 in the colour-vision screens.

### 3.3 PETROL tokens

The warm neutral ramp and teal action colours come from Carbon [S3]. The light chart set mixes Carbon and USWDS swatches to avoid the teal, green and magenta collisions found during screening [S3][S10].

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

Chart source mapping:

| Mode | `chart-1` | `chart-2` | `chart-3` | `chart-4` | `chart-5` |
|---|---|---|---|---|---|
| Light | Carbon Teal 70 | Carbon Purple 60 | USWDS `orange-50v` | USWDS `blue-warm-50v` | USWDS `violet-warm-50` |
| Dark | Carbon Teal 30 | Carbon Blue 30 | Carbon Yellow 30 | Carbon Magenta 40 | Carbon Purple 40 |

### 3.4 PETROL measured contrast

Text and accents, with surfaces in `screen / screen-deep / screen-soft` order:

| Token | Light | Dark |
|---|---|---|
| `ink` | 16.62 / 14.01 / 18.32 | 16.62 / 19.06 / 13.83 |
| `ink-bright` | 19.06 / 16.06 / 21.00 | 18.32 / 21.00 / 15.24 |
| `ink-dim` | 10.50 / 8.85 / 11.57 | 10.72 / 12.29 / 8.92 |
| `ink-faint` | 7.08 / 5.97 / 7.80 | 7.80 / 8.94 / 6.49 |
| `primary` on surfaces | 7.00 / 5.90 / 7.71 | 10.76 / 12.33 / 8.95 |
| `primary-text` | 7.00 / 5.90 / 7.71 | 10.76 / 12.33 / 8.95 |
| `destructive` and `priority-high` | 7.07 / 5.96 / 7.79 | 7.73 / 8.86 / 6.43 |
| `warning` and `priority-medium` | 7.12 / 6.00 / 7.84 | 10.88 / 12.47 / 9.05 |
| `success` and `priority-low` | 7.00 / 5.90 / 7.72 | 7.66 / 8.78 / 6.38 |
| `info` | 7.05 / 5.94 / 7.77 | 7.74 / 8.87 / 6.44 |
| `line-strong` | 4.57 / 3.85 / 5.03 | 5.44 / 6.23 / 4.53 |
| `ring` | 4.53 / 3.82 / 4.99 | 10.76 / 12.33 / 8.95 |

| Pair | Light | Dark |
|---|---|---|
| `primary-foreground` on `primary` | 7.71 | 10.50 |
| `reverse-ink` on `reverse-bg` | 15.10 | 16.62 |
| `primary-foreground` on `destructive` for danger hover | 7.79 | 7.54 |

Chrome measurements:

| Pair | Light | Dark |
|---|---|---|
| `chrome-ink` on `chrome-bg` | 13.70 | 16.22 |
| `chrome-ink-dim` on `chrome-bg` | 8.84 | 10.47 |
| `chrome-ink-faint` on `chrome-bg` | 6.43 | 7.61 |
| `chrome-line-strong` on `chrome-bg` | 4.48 | 5.31 |
| `chrome-hover-bg` on `chrome-bg` | 8.87 | 10.50 |
| `chrome-hover-ink` on `chrome-hover-bg` | 10.50 | 10.50 |
| Hover border using `chrome-hover-ink` on `chrome-hover-bg` | 10.50 | 10.50 |
| `chrome-line` on `chrome-bg`, hairline only | 1.30 | 1.54 |
| `chrome-line-strong` on `chrome-hover-bg`, not used | 1.98 fail | 1.98 fail |

As with COBALT, hover borders must switch to `chrome-hover-ink`.

Chart contrast:

| Chart | Light, `screen / deep / soft` | Dark, `screen / deep / soft` |
|---|---|---|
| `chart-1` | 7.00 / 5.90 / 7.71 | 10.76 / 12.33 / 8.95 |
| `chart-2` | 4.54 / 3.83 / 5.00 | 10.75 / 12.33 / 8.95 |
| `chart-3` | 4.17 / 3.51 / 4.59 | 10.88 / 12.47 / 9.05 |
| `chart-4` | 4.19 / 3.53 / 4.62 | 7.77 / 8.91 / 6.47 |
| `chart-5` | 4.18 / 3.52 / 4.60 | 7.79 / 8.93 / 6.48 |

Closest chart pair by CIE76 Delta E:

| Vision model | Light minimum and pair | Dark minimum and pair |
|---|---|---|
| Normal | 41.37, `chart-2` and `chart-5` | 40.03, `chart-2` and `chart-5` |
| Protanopia model | 23.24, `chart-1` and `chart-3` | 34.24, `chart-1` and `chart-4` |
| Deuteranopia model | 29.68, `chart-2` and `chart-4` | 26.57, `chart-2` and `chart-5` |
| Tritanomaly model | 22.27, `chart-1` and `chart-4` | 22.24, `chart-1` and `chart-2` |

**PETROL result:** all intended token pairs pass. The lowest body-text ratio is 13.83:1. The lowest secondary-text ratio is 5.97:1. The lowest accent-text ratio is 5.90:1. The lowest chart ratio is 3.51:1. The lowest chart separation is 22.24 in the colour-vision screens.

## 4. Comparison with current MERIDIAN

Current MERIDIAN values come from `DESIGN.md` [S17]. All candidate and MERIDIAN chart simulations in this section use the same script and matrices.

| Measure | MERIDIAN light / dark | COBALT light / dark | PETROL light / dark |
|---|---|---|---|
| Lowest body text | 13.40 / 13.08 | 13.71 / 13.76 | 14.01 / 13.83 |
| Lowest secondary or meta text | 4.74 / 6.47 | 5.92 / 6.36 | 5.97 / 6.49 |
| Lowest accent text | 4.68 / 5.52 | 5.85 / 6.33 | 5.90 / 6.38 |
| Primary fill and foreground pair | 4.73 / 8.08 | 7.79 / 7.71 | 7.71 / 10.50 |
| Lowest primary fill against all surfaces | 2.83 light only | 5.90 / 6.43 | 5.90 / 8.95 |
| Lowest chart contrast | 3.29 / 5.29 | 3.42 / 6.33 | 3.51 / 6.42 |
| Normal chart minimum Delta E | 19.79 / 19.72 | 41.59 / 40.03 | 41.37 / 40.03 |
| Worst colour-vision chart minimum Delta E | 6.77 / 2.76 | 20.37 / 22.45 | 22.27 / 22.24 |

MERIDIAN chart separation in detail:

| Vision model | Light minimum and pair | Dark minimum and pair |
|---|---|---|
| Normal | 19.79, red `chart-4` and orange `chart-5` | 19.72, red `chart-4` and orange `chart-5` |
| Protanopia model | 2.79, amber `chart-3` and orange `chart-5` | 12.96, amber `chart-3` and orange `chart-5` |
| Deuteranopia model | 6.77, amber `chart-3` and orange `chart-5` | 2.76, amber `chart-3` and orange `chart-5` |
| Tritanomaly model | 10.95, blue `chart-1` and green `chart-2` | 7.36, red `chart-4` and orange `chart-5` |

### What improves

- COBALT raises the light primary pair from 4.73:1 to 7.79:1. PETROL raises it to 7.71:1 and reaches 10.50:1 in dark mode.
- Both candidates remove the light primary-fill weakness on `screen-deep`. Their minimum primary-fill ratio is 5.90:1 rather than MERIDIAN's 2.83:1.
- Light secondary and accent text have more margin. The lowest light secondary ratio rises from 4.74:1 to at least 5.92:1. The lowest light accent ratio rises from 4.68:1 to at least 5.85:1.
- Chart marks have higher minimum contrast in both modes. More importantly, the closest chart hues no longer sit in one amber, red and orange cluster.
- The worst colour-vision chart minimum rises from 6.77 to at least 20.37 in light mode and from 2.76 to at least 22.24 in dark mode. This is the largest practical improvement in the review.
- Both candidates preserve explicit strong borders, text-safe status colours and separate light and dark accent variants.

### What is lost

- COBALT removes the warm paper and orange identity. Its neutral grey is cooler and more conventional. Its dark primary pair is 7.71:1, slightly below MERIDIAN's 8.08:1, though still above the 7:1 AAA normal-text threshold [S13].
- PETROL keeps a warm surface, but it is greyer and less cream than MERIDIAN. Orange remains only as one light chart hue, not as the action colour.
- PETROL's light chart set contains two purple-family hues. Their closest normal pair measures 41.37 Delta E and every simulated pair clears 22.27, so they are not near-duplicates under the project rule. Even so, COBALT's hue spread is simpler to explain and scan.
- Changing the sole palette means updating user-visible identity and retesting every component. That is implementation work, not a reason to retain weak chart hues.

### Replace MERIDIAN or add another theme

**Replace MERIDIAN with COBALT. Do not add a second business theme.**

The user removed the old themes because they looked too similar. Adding COBALT and PETROL beside MERIDIAN would recreate that choice without fixing the current orange-chart collision. One theme with two measured modes keeps the product decision clear and limits the test matrix. COBALT is the recommendation because it gives a conventional business-blue action colour, stronger light primary contrast and a clear chart improvement.

Choose PETROL as the replacement instead only if retaining a warm neutral page is a firm requirement. It passes the same contrast budget and has slightly higher colour-vision chart separation, but its action hue and light chart set are less conventional for a finance and stock ERP.

Before implementation, show both modes on a real dashboard, a dense document table, a form and the workflow pills. The numbers approve the palette candidates. They do not approve component spacing, font rendering or chart mark shapes.

## 5. Implementation constraints for the later decision

- Keep the existing semantic variable names and copy the token values directly. Do not introduce per-component hex values.
- Keep `--primary` and `--primary-text` separate even though they match in these candidates. The distinction is still needed for future palettes and documents the intended role.
- Use `--chrome-hover-ink` for both text and control borders on `--chrome-hover-bg`. The rejected measurements in the chrome tables show why.
- Keep `line` and `chrome-line` away from control boundaries. Use `line-strong` and `chrome-line-strong` in the resting state.
- Do not place text directly on chart fills. Use labels, legends, values and patterns. Adjacent slices need a gap or an inverse border [S11].
- Preserve the current status markers, weight changes and bracketed labels. The new colours do not replace those cues [S15].
- Keep the report unchanged after implementation. Record the adopted values and any later adjustment in the design document and a new review, following the repository's review rule.

## Sources

All online sources were retrieved on 2026-12-20.

- **[S1] IBM Carbon, Colour overview.** Describes neutral dominance, blue actions, White and Gray 10 light themes, Gray 90 and Gray 100 dark themes, and the different light and dark layer models. https://www.carbondesignsystem.com/building-blocks/foundations/color/overview
- **[S2] IBM Carbon, Colour tokens.** Lists core background, layer, text, border, link, support, focus and button roles with values. https://www.carbondesignsystem.com/building-blocks/foundations/color/tokens
- **[S3] IBM Carbon, official colour token source.** The DTCG file identifies itself as the source of truth for `@carbon/colors` and gives the exact Gray, Warm Gray, Blue, Cyan, Teal, Green, Yellow, Red, Magenta and Purple hex values used here. https://raw.githubusercontent.com/carbon-design-system/carbon/main/packages/colors/tokens/colors.tokens.json
- **[S4] IBM Carbon, data-visualisation colour palettes.** Gives the categorical sequence and says to apply it to distinguish neighbouring categories. https://carbondesignsystem.com/building-blocks/data-visualization/color-palettes
- **[S5] IBM Carbon, status indicators.** Defines status colours and requires colour to be paired with text or other visual cues. https://www.carbondesignsystem.com/building-blocks/core/patterns/status-indicators
- **[S6] SAP Fiori, Quartz Light colours.** Lists the light surfaces, text, borders, brand, selection, accents and semantic foreground values. https://www.sap.com/design-system/fiori-design-web/v1-136/foundations/visual/colors/quartz-light-colors
- **[S7] SAP Fiori, Evening Horizon colours.** Lists the dark surfaces, text, borders, brand and semantic values, and says the theme is for low-light use rather than a replacement for high-contrast themes. https://www.sap.com/design-system/fiori-design-web/v1-136/foundations/visual/colors/evening-horizon
- **[S8] Microsoft Fluent 2, Colour.** Defines neutral, shared and brand palettes, semantic-colour use, dark-mode shifts and non-colour indicators. https://fluent2.microsoft.design/color
- **[S9] Microsoft Fluent, official web token source.** Gives the exact light and dark alias values and the global grey and brand ramps used in the evidence table. https://raw.githubusercontent.com/microsoft/fluentui/master/packages/tokens/src/alias/lightColor.ts , https://raw.githubusercontent.com/microsoft/fluentui/master/packages/tokens/src/alias/darkColor.ts , https://raw.githubusercontent.com/microsoft/fluentui/master/packages/tokens/src/global/colors.ts , https://raw.githubusercontent.com/microsoft/fluentui/master/packages/tokens/src/global/brandColors.ts
- **[S10] USWDS, system colour tokens.** Publishes the regular and vivid ramps and the exact USWDS hex values used in the candidate charts. https://designsystem.digital.gov/design-tokens/color/system-tokens/
- **[S11] Atlassian, data-visualisation colour.** Covers chart roles, five or six colours as the practical limit, 3:1 chart contrast, separators, labels, alternative formats and separate dark tokens. https://atlassian.design/foundations/color/data-visualization-color
- **[S12] W3C, WCAG 2.2 contrast minimum.** Normative 4.5:1 normal-text and 3:1 large-text thresholds, plus the relative-luminance formula and unrounded pass rule. https://www.w3.org/TR/WCAG22/#contrast-minimum and https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html
- **[S13] W3C, WCAG 2.2 contrast enhanced.** Normative 7:1 normal-text and 4.5:1 large-text AAA thresholds. https://www.w3.org/TR/WCAG22/#contrast-enhanced and https://www.w3.org/WAI/WCAG22/Understanding/contrast-enhanced.html
- **[S14] W3C, WCAG 2.2 non-text contrast.** Normative 3:1 requirement for control identification, states and meaningful graphical objects, with chart-specific guidance. https://www.w3.org/TR/WCAG22/#non-text-contrast and https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html
- **[S15] W3C, WCAG 2.2 use of colour.** Prohibits colour as the only visual means of conveying information or distinguishing elements. https://www.w3.org/TR/WCAG22/#use-of-color and https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html
- **[S16] Machado, Oliveira and Fernandes, colour-vision simulation.** Original paper page and severity matrices used for the indicative protan, deutan and tritan chart screens. https://www.inf.ufrgs.br/~oliveira/pubs_files/CVD_Simulation/CVD_Simulation.html and https://doi.org/10.1109/TVCG.2009.113
- **[S17] Warehouse 2 design record and earlier review.** Supplies current MERIDIAN tokens and measured values. [`DESIGN.md`](../../DESIGN.md) and [`2026-12-17-corporate-theme-research.md`](2026-12-17-corporate-theme-research.md), read 2026-12-20.
