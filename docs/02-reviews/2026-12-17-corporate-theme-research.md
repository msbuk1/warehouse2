# Corporate & traditional theme research — Warehouse 2

**Date:** 2026-12-17
**Purpose:** Research a "corporate and traditional" colour theme for Warehouse 2 ERP, grounded in
primary enterprise/government design-system sources, and audit the current Gruvbox theme and
dashboard/chart colour usage.
**Status:** Proposal / research findings only — no application code changed.
**Inputs read:** `DESIGN.md`, `CONTEXT.md` conventions, `frontend/src/styles/globals.css`
(Gruvbox blocks lines 255–329, button/KPI/chart rules), `frontend/src/lib/theme.ts`,
`backend/app/domains/identity/{models,schemas,service}.py`, Alembic `20261206_0003`.

## Method and verification limits

- Followed the `research` skill: primary sources only (official design-system docs, official
  source files), every claim tied to a source ([S1]–[S16]).
- **Fetch note:** IBM Carbon colour-token and data-visualisation pages, SAP Fiori Quartz Light
  colours, Microsoft Fluent 2 colour, USWDS system colour tokens, GOV.UK colour, and the raw
  Gruvbox `colors/gruvbox.vim` file were fetched in full. Salesforce Lightning Design System
  pages and the Oracle Redwood brand-guidelines PDF returned empty/unparsed bodies on direct
  fetch; their content below is taken from search-indexed excerpts of those official URLs
  (marked *(indexed excerpt)*; Oracle hex values are OCR-read from the PDF and may contain OCR
  typos such as `FIEFED`/`FIB13F` — treated as indicative only). Material 3 returned no content
  and is **not** relied on. Where public tokens did not meet Warehouse 2's stricter 3-surface
  contrast rule, that is stated explicitly and the derived adjustment is named.
- **Contrast measurement:** exact WCAG 2.x relative-luminance contrast ratios (sRGB linearisation,
  `(L1+0.05)/(L2+0.05)`) computed with a local Python script [S16]. All ratios are rounded to
  2 dp. **Column order in every contrast table below is `screen / screen-deep / screen-soft`**
  (note: `DESIGN.md`'s existing accent matrix lists `screen / screen-soft / screen-deep`).
- **Thresholds applied (from `DESIGN.md` "Themes" rules and Accessibility):**
  text tokens `ink`, `ink-bright`, `ink-dim`, `ink-faint` and all accent text tokens
  (`destructive`, `warning`, `success`, `info`, `priority-*`, and `primary` where
  `.kpi.is-primary .kpi-value` renders it as text, `globals.css:1437–1439`) ≥ **4.5:1** on
  `screen`, `screen-deep` and `screen-soft`; borders/outlines `line-strong` and `ring` ≥ **3:1**;
  `primary`/`primary-foreground` pair ≥ **4.5:1**; `reverse-ink` on `reverse-bg` ≥ **4.5:1**;
  chart colours target ≥ **3:1** against surfaces (WCAG 1.4.11 graphical objects).
- **Colour-blind check (indicative only):** pairwise CIE76 ΔE in CIELAB on sRGB colours and on
  publications-listed Machado et al. (2009) severity-1.0 protanopia/deuteranopia/tritanopia
  simulations. It is a screening aid, not a certification; charts must still carry labels and
  legends as `DESIGN.md` requires.

---

## 1. Primary-source survey — what makes an enterprise palette read "corporate and traditional"

| System | Primary / interactive | Surfaces, ink, borders | Semantic / state colours | Corporate/traditional signal | Source |
|---|---|---|---|---|---|
| **IBM Carbon** | Blue 60 `#0f62fe` (`$background-brand`, `$border-interactive`, `$button-primary`, `$link-primary`, `$focus`); Blue 70 `#0043ce` (link hover/secondary); Blue 80 `#002d9c` (pressed); hover `#0050e6` | White `#ffffff`, Gray 10 `#f4f4f4`, Gray 20 `#e0e0e0`, Gray 30 `#c6c6c6`, Gray 50 `#8d8d8d` (`$border-strong`, "3:1 AA non-text contrast"), Gray 60 `#6f6f6f` (`$text-helper`), Gray 70 `#525252` (`$text-secondary`), Gray 90 `#262626`, Gray 100 `#161616` (`$text-primary`); dark backgrounds listed as `#262626` / `#161616` | Red 60 `#da1e28` (error/danger), Green 50 `#24a148` (success), Yellow 30 `#f1c21b` (warning/caution), Blue 70 `#0043ce` (info); dark-mode inverse support values Red 50 `#fa4d56`, Green 40 `#42be65`, Blue 50 `#4589ff`, Yellow 30 `#f1c21b` | One saturated blue reserved for interactive/brand; large cool-grey neutral field; explicit 3:1 border tokens; semantic colours strictly for state | [S1][S2] |
| **SAP Fiori (Quartz Light)** | Shell/Home header **Slate `#354a5f`**; brand/links Blue `#0a6ed1`; highlight/selected/icons **Darken Primary 2 10% `#0854a0`** | Background base `#edeff0`, content `#f7f7f7`, card/container `#ffffff`, column header `#f2f2f2`; text/titles `#32363a`, subtitles/labels `#6a6d70`, borders/controls `#89919a`, header borders `#d9d9d9`, list/table borders `#e5e5e5` | Negative `#bb0000`, Critical `#e9730c`, Positive `#107e3e`, Neutral `#6a6d70`, Information `#0a6ed1`; tinted semantic backgrounds (`#ffebeb`, `#fef7f1`, `#f1fdf6`, `#f5faff`) | Slate chrome + restrained blue; guidance says background colours are "subtle, calm, reduced, and minimalistic"; semantic thresholds: 4.5:1 text/icons, 3.0:1 graphical objects | [S3] |
| **Microsoft Fluent 2** | Three palettes: neutral (surfaces/text), shared (cross-M365 recognition), brand (Communication Blue etc.) | Neutral black/white/grays ground surfaces, text and layout | Shared semantic colours: red danger, yellow caution, green positive; "use semantic colours for important messages, don't use them for decoration"; colour never the only cue | Neutrals establish hierarchy; brand/shared colours used "sparingly"; components darken from rest → hover → selected; no decorative colour | [S4] |
| **Salesforce SLDS 2** | `brand` button is "a blue button, used to draw attention to the primary action on a page"; `brand-outline` uses brand colour on label/border only; theming via global styling hooks (e.g. `--slds-g-color-surface-container-1`, `--slds-g-color-border-1`, default token example `#ecebea`) | Semantic surface/border hooks (`--slds-g-color-surface-*`, `--slds-g-color-border-*`); example token value `#066afe` in styling API docs | Button variants: `base`, `neutral`, `brand`, `brand-outline`, `destructive`, `destructive-text`, `success`, `inverse` *(indexed excerpts)* | Conventional blue primary action; neutral secondary buttons; destructive colour kept to label/border in quiet variant; tokenised themes | [S5][S6] |
| **Oracle Redwood** | Corporate palette: **Oracle Red `#C74634`**, Brand Yellow `#F1B13F`; product palettes per area (ERP/EPM/SCM: Teal 170 `#1E3133`, Teal 140 `#315357`, Teal 100 `#4F7D7B`, Pine 90 `#5C926D`, Sienna 60 `#DEB068`) | Corporate neutrals: Neutral 30 `#F1EFED`, Slate 150 `#3C4545`, Slate 100 `#697778`, Slate 50 `#C2D4D4` *(indexed OCR excerpt)* | Oracle Red used for brand/accent; Yellow/Teal/Pine/Sienna secondary | Warm neutral + deep slate/teal or red; each product family gets a restrained dark/mid/light ramp for contrast and light/dark usage | [S7] |
| **USWDS** | Default primary `blue-60v #005ea2`, vivid `blue-warm-60v #0050d8`, accent-cool-darker `blue-cool-60v #07648d`; setting guidance says use primary grades 40–60 | Full graded system tokens (5–90, plus vivid) across 20+ hue families including `gray-cool`, `gray`, `gray-warm`, e.g. `gray-cool-10 #dfe1e2`, `gray-cool-80 #2d2e2f`, `gray-warm-10 #e6e6e2`, `gray-warm-90 #171716`, `blue-warm-70v #1a4480`, `blue-warm-80v #162e51` | `red-cool-60v #b21d38`, `gold-60v #7a591a`, `green-cool-60v #216e1f`, `cyan-60v #00687d`, `violet-60 #665190`, `blue-warm-60 #345d96`, etc. | Systematic numbered grade scales (light→dark, regular vs vivid) make contrast-safe variants predictable in both light and dark | [S8][S9][S10] |
| **GOV.UK Design System** | Brand/link `#1d70b8`, link `#1a65a6`, link hover `#0f385c` | Text `#0b0c0c`, secondary `#484949`, border `#cecece`, **input border `#0b0c0c`**, top/bottom border `#cecece`, body `#ffffff`, template/surface `#f4f8fb` | Error `#ca3535`, success `#0f7a52`; focus `#ffdd00` with `#0b0c0c` text | Near-black input borders and near-black text; blue reserved for links/brand; high-contrast focus colour; WCAG 2.2 AA baseline | [S11] |

### Synthesis — traits shared by corporate/traditional systems

1. **Deep, restrained blue or slate is the primary.** SAP's shell slate `#354a5f` with darkened
   brand blue `#0854a0` [S3], Carbon's Blue 70/80 `#0043ce`/`#002d9c` [S1], USWDS grade-60–80
   blues [S8], GOV.UK's darkened hover blue `#0f385c` [S11]. None relies on neon or saturated
   multi-hue fills for chrome.
2. **Conservative neutral surfaces.** Cool gray/white paper (Carbon `#f4f4f4`/`#e0e0e0`/`#ffffff` [S1];
   SAP `#edeff0`/`#f7f7f7` [S3]) or warm stone/neutral (Redwood `#F1EFED` with slate/teal [S7]).
3. **Ink is dark slate/near-black, not a saturated hue.** Carbon `#161616`/`#525252` [S1], SAP
   `#32363a`/`#6a6d70` [S3], GOV.UK `#0b0c0c` [S11].
4. **Semantic colours are conventional and role-bound.** Red = negative/destructive, amber/yellow
   = warning, green = positive, cyan/blue = info [S1][S3][S4]. They accompany labels/markers,
   never replace them [S4].
5. **Borders and controls are explicit and high-contrast.** GOV.UK uses near-black input borders
   [S11]; Carbon defines dedicated `$border-strong` at 3:1 AA and `$border-interactive` in Blue 60
   [S1]; SAP checks graphical objects at 3.0:1 [S3].
6. **No gradients, no playful effects.** Quartz Light is explicitly "subtle, calm, reduced, and
   minimalistic" [S3]; Carbon's data-viz guidance discourages multiple gradients and orders its
   categorical colours to maximise differentiation between neighbours [S2].
7. **Data visualisation is curated, not rainbow.** Carbon publishes a categorical sequence chosen
   for accessibility/visual harmony and tells you to apply it in order [S2]. That maps directly to
   Warehouse 2's `chart-1…chart-5` slots.

---

## 2. Candidate theme directions for Warehouse 2

All three keys are lowercase letters only (≤20 chars): `meridian`, `ledger`, `cobalt`. All keep the
square geometry, mono type, reverse-video interaction, `--glow: none` and `--scanline: transparent`
(optional-theme rules in `DESIGN.md`), and add five measured chart hues for dashboards.

| Key | Display label | One-line character | Primary (light / dark) | Primary-source grounding | Chart CVD min ΔE (L / D) |
|---|---|---|---|---|---|
| **`meridian`** ★ recommended | `MERIDIAN` | Corporate navy and slate on cool paper — international bank / SAP-Fiori feel | `#0854a0` / `#78a9ff` | SAP Fiori Quartz Light slate+blue (shell `#354a5f`, brand `#0a6ed1`, darken-10 `#0854a0`, negative `#bb0000`) [S3]; IBM Carbon tokens [S1][S2]; USWDS grades [S8] | 16.1 / 15.0 |
| **`ledger`** ☆ runner-up | `LEDGER` | Traditional private-bank ledger: deep petrol teal on warm stone paper, oxblood/ochre accents | `#14505c` / `#5fb3ae` | Oracle Redwood corporate neutral `#F1EFED` + ERP Teal/Pine/Sienna ramp (`#1E3133`, `#315357`, `#4F7D7B`, `#5C926D`, `#DEB068`) and Oracle Red `#C74634` [S7]; USWDS warm grays/gold [S8] | 16.4 / 13.2 |
| **`cobalt`** | `COBALT` | Strict IBM Carbon / US federal cobalt on white and cool gray — most austere option | `#0043ce` / `#78a9ff` | IBM Carbon tokens (Gray 10/20/30/50/60/70/90/100, Blue 60/70, Red/Green/Yellow/Cyan/Purple/Magenta support tokens) [S1][S2]; USWDS `cyan-60v`, `gold-60v`, `gray-60`, `red-cool-60v`, `violet-60`, blue-warm-60 [S8] | 22.2 / 21.2 |

### 2.1 `meridian` — recommended

**Character:** cool slate/cool-paper enterprise theme with a deep SAP blue primary, slate-navy
reverse video (light), soft periwinkle-blue dark-mode primary on slate-navy surfaces (Carbon Blue
40 `#78a9ff`), and carbon-state accents. Source adjustments (all measured):
SAP brand blue `#0a6ed1` is 4.41/3.94/4.82 on the light surfaces, so it serves as `--ring`
(≥3:1 outline) while the official "Darken Primary 2 10%" `#0854a0` serves as primary fill/text
(7.54 pair with white). SAP border `#89919a` measures only 2.79/2.49/3.05 → darkened to `#64798d`
(3.94/3.52/4.30). SAP Negative `#bb0000` passes as-is. SAP Critical `#e9730c` measures
2.65/2.37/2.90 (fail) → text-safe USWDS `gold-60v #7a591a`; SAP Positive `#107e3e` is
4.50/4.03/4.92 (fails `screen-deep`) → USWDS `green-cool-60v #216e1f`; info uses USWDS
`cyan-60v #00687d`.

| Token | Light | Dark | Token | Light | Dark |
|---|---|---|---|---|---|
| `screen` | `#edf0f3` | `#141c24` | `primary` | `#0854a0` | `#78a9ff` |
| `screen-deep` | `#dfe4e9` | `#0d141b` | `primary-foreground` | `#ffffff` | `#0b1622` |
| `screen-soft` | `#f8fafb` | `#1d2833` | `destructive` | `#bb0000` | `#ff8389` |
| `ink` | `#1b2938` | `#e3ebf2` | `warning` | `#7a591a` | `#f1c21b` |
| `ink-bright` | `#0a1622` | `#ffffff` | `success` | `#216e1f` | `#42be65` |
| `ink-dim` | `#41566a` | `#b2c1cf` | `info` | `#00687d` | `#3ddbd9` |
| `ink-faint` | `#50647a` | `#94a7b9` | `priority-high` | `#bb0000` | `#ff8389` |
| `line` | `#c3ced8` | `#33414f` | `priority-medium` | `#7a591a` | `#f1c21b` |
| `line-strong` | `#64798d` | `#7f93a6` | `priority-low` | `#216e1f` | `#42be65` |
| `reverse-bg` | `#143a63` | `#e3ebf2` | `ring` | `#0a6ed1` | `#78a9ff` |
| `reverse-ink` | `#ffffff` | `#0d141b` | `glow` | `none` | `none` |
| `chart-1` | `#0854a0` | `#78a9ff` | `scanline` | `transparent` | `transparent` |
| `chart-2` | `#007d79` | `#f1c21b` | `backdrop` | `rgba(11,27,43,0.45)` | `rgba(2,8,14,0.68)` |
| `chart-3` | `#a15c00` | `#3ddbd9` | | | |
| `chart-4` | `#b21d38` | `#ff7eb6` | | | |
| `chart-5` | `#6929c4` | `#a56eff` | | | |

Chart sources: light `#0854a0` SAP; `#007d79` Carbon Teal 60; `#a15c00` SAP Accent 1 `#d08014`
(2.71/2.42/2.96 on these surfaces) darkened; `#b21d38` USWDS red-cool-60v; `#6929c4` Carbon
Purple 70. Dark: all five are official Carbon tokens — Blue 40 `#78a9ff`, Yellow 30 `#f1c21b`,
Teal 30 `#3ddbd9`, Magenta 40 `#ff7eb6`, Purple 50 `#a56eff` [S1][S2].

**Measured contrast — `meridian`** (`screen / screen-deep / screen-soft`):

| Token / pair | Light | Dark |
|---|---|---|
| `ink` | 12.92 / 11.55 / 14.12 | 14.27 / 15.39 / 12.42 |
| `ink-bright` | 15.95 / 14.26 / 17.43 | 17.19 / 18.53 / 14.96 |
| `ink-dim` | 6.64 / 5.94 / 7.26 | 9.35 / 10.08 / 8.14 |
| `ink-faint` | 5.33 / 4.76 / 5.82 | 6.95 / 7.49 / 6.05 |
| `destructive` / `priority-high` | 5.90 / 5.27 / 6.44 | 7.25 / 7.82 / 6.31 |
| `warning` / `priority-medium` | 5.61 / 5.02 / 6.13 | 10.21 / 11.01 / 8.89 |
| `success` / `priority-low` | 5.54 / 4.95 / 6.05 | 7.19 / 7.75 / 6.26 |
| `info` | 5.60 / 5.01 / 6.12 | 10.10 / 10.89 / 8.79 |
| `primary` (text, incl. primary fill vs surface) | 6.59 / 5.89 / 7.20 | 7.30 / 7.87 / 6.35 |
| `line-strong` | 3.94 / 3.52 / 4.30 | 5.43 / 5.85 / 4.72 |
| `ring` | 4.41 / 3.94 / 4.82 | 7.30 / 7.87 / 6.35 |
| primary pair (`primary`/`primary-foreground`) | **7.54** | **7.74** |
| `reverse-ink` on `reverse-bg` | 11.57 | 15.39 |
| `primary-foreground` on `destructive` (danger hover) | 6.75 | 7.69 |

| Chart | Light contrast (screen/deep/soft) | Dark contrast (screen/deep/soft) |
|---|---|---|
| `chart-1` | 6.59 / 5.89 / 7.20 | 7.30 / 7.87 / 6.35 |
| `chart-2` | 4.36 / 3.90 / 4.77 | 10.21 / 11.01 / 8.89 |
| `chart-3` | 4.54 / 4.06 / 4.96 | 10.10 / 10.89 / 8.79 |
| `chart-4` | 5.87 / 5.25 / 6.42 | 7.30 / 7.87 / 6.35 |
| `chart-5` | 6.76 / 6.04 / 7.39 | 5.14 / 5.54 / 4.47 |

Chart distinctness (min pairwise ΔE76): light normal 46.9, deuteranopia 19.8, protanopia 22.6,
tritanopia 16.1; dark normal 48.2, deuteranopia 15.0, protanopia 23.3, tritanopia 19.8.
**Result: every DESIGN.md threshold passes with margin; no warnings.**

### 2.2 `ledger` — runner-up (warmer, traditional/private-bank)

**Character:** warm stone/ivory paper surfaces, deep petrol-teal primary (light) / lightened
petrol-teal (dark), oxblood destructive, brass warning, pine success, steel-blue info. Anchored
to Oracle Redwood's corporate neutral `#F1EFED` and ERP/EPM/SCM teal/pine/sienna ramp [S7], with
USWDS grades [S8]. Source adjustments: Oracle Red `#C74634` measures 4.17/3.65/4.51 as text and
4.82 with white → darkened to oxblood `#8f241e` (7.44/6.51/8.05 text; 9.01 pair with white).
Redwood Teal 100 `#4F7D7B` is 3.99/3.49/4.31 as text → primary is deeper `#14505c` (derived from
Redwood ERP Teal 140 `#315357`/Teal 170 `#1E3133`); dark primary `#5fb3ae` lightened from the
same teal ramp. `#7a591a` (USWDS gold-60v), `#345d96` (USWDS blue-warm-60), `#2c6a45`
(pine-derived), `#8f241e` (oxblood-derived).

| Token | Light | Dark | Token | Light | Dark |
|---|---|---|---|---|---|
| `screen` | `#f2eee6` | `#1f1c18` | `primary` | `#14505c` | `#5fb3ae` |
| `screen-deep` | `#e7dfd2` | `#16130f` | `primary-foreground` | `#ffffff` | `#10201f` |
| `screen-soft` | `#faf7f1` | `#2a2620` | `destructive` | `#8f241e` | `#f08a7a` |
| `ink` | `#26221d` | `#ece4d8` | `warning` | `#7a591a` | `#e2b45a` |
| `ink-bright` | `#12100d` | `#fbf6ee` | `success` | `#2c6a45` | `#86c08a` |
| `ink-dim` | `#5a4f45` | `#c2b5a5` | `info` | `#345d96` | `#8ab4e8` |
| `ink-faint` | `#6b5e53` | `#a69989` | `priority-high` | `#8f241e` | `#f08a7a` |
| `line` | `#d6cabb` | `#403932` | `priority-medium` | `#7a591a` | `#e2b45a` |
| `line-strong` | `#7a6958` | `#8a7c6c` | `priority-low` | `#2c6a45` | `#86c08a` |
| `reverse-bg` | `#174a54` | `#ece4d8` | `ring` | `#14505c` | `#5fb3ae` |
| `reverse-ink` | `#fbf6ee` | `#1f1c18` | `glow` | `none` | `none` |
| `chart-1` | `#14505c` | `#5fb3ae` | `scanline` | `transparent` | `transparent` |
| `chart-2` | `#a15c00` | `#e2b45a` | `backdrop` | `rgba(31,26,21,0.45)` | `rgba(0,0,0,0.68)` |
| `chart-3` | `#007d79` | `#eb6f92` | | | |
| `chart-4` | `#b21d38` | `#a56eff` | | | |
| `chart-5` | `#6929c4` | `#8ab4e8` | | | |

Chart sources: light `#14505c` primary; `#a15c00` ochre (SAP Accent 1 darkened); `#007d79`
Carbon Teal 60; `#b21d38` USWDS red-cool-60v; `#6929c4` Carbon Purple 70. Dark: `#5fb3ae`
teal; `#e2b45a` adapted from Redwood Sienna 60 `#DEB068`; `#eb6f92` adapted from Carbon Magenta
40 `#ff7eb6`; `#a56eff` Carbon Purple 50; `#8ab4e8` USWDS blue-warm-40v `#5994f6` lightened /
warm blue.

**Measured contrast — `ledger`** (`screen / screen-deep / screen-soft`):

| Token / pair | Light | Dark |
|---|---|---|
| `ink` | 13.66 / 11.95 / 14.78 | 13.46 / 14.69 / 11.93 |
| `ink-bright` | 16.41 / 14.37 / 17.76 | 15.77 / 17.21 / 13.98 |
| `ink-dim` | 6.88 / 6.02 / 7.44 | 8.44 / 9.21 / 7.48 |
| `ink-faint` | 5.42 / 4.74 / 5.86 | 6.09 / 6.65 / 5.40 |
| `destructive` / `priority-high` | 7.44 / 6.51 / 8.05 | 6.97 / 7.60 / 6.17 |
| `warning` / `priority-medium` | 5.55 / 4.86 / 6.00 | 8.82 / 9.62 / 7.81 |
| `success` / `priority-low` | 5.58 / 4.88 / 6.03 | 8.02 / 8.75 / 7.10 |
| `info` | 5.76 / 5.04 / 6.23 | 7.90 / 8.62 / 7.00 |
| `primary` (text / fill vs surface) | 7.78 / 6.81 / 8.42 | 6.91 / 7.53 / 6.12 |
| `line-strong` | 4.55 / 3.98 / 4.92 | 4.19 / 4.57 / 3.71 |
| `ring` | 7.78 / 6.81 / 8.42 | 6.91 / 7.53 / 6.12 |
| primary pair | **9.01** | **6.85** |
| `reverse-ink` on `reverse-bg` | 9.10 | 13.46 |
| `primary-foreground` on `destructive` | 8.61 | 6.91 |

| Chart | Light contrast (screen/deep/soft) | Dark contrast (screen/deep/soft) |
|---|---|---|
| `chart-1` | 7.78 / 6.81 / 8.42 | 6.91 / 7.53 / 6.12 |
| `chart-2` | 4.49 / 3.93 / 4.85 | 8.82 / 9.62 / 7.81 |
| `chart-3` | 4.31 / 3.77 / 4.67 | 5.84 / 6.37 / 5.17 |
| `chart-4` | 5.81 / 5.08 / 6.28 | 5.07 / 5.53 / 4.49 |
| `chart-5` | 6.68 / 5.85 / 7.23 | 7.90 / 8.62 / 7.00 |

Chart distinctness (min ΔE76): light normal 23.1, deut 16.4, prot 18.9, trit 18.5; dark normal
36.2, deut 17.5, prot 13.7, trit 13.2. **All thresholds pass; no warnings.** Warm paper is the
strongest "traditional" differentiator from Classic/Nord/Meridian.

### 2.3 `cobalt` — Carbon/USWDS strict alternate

**Character:** austere IBM Carbon-style white/cool-gray paper with deep cobalt primary; dark mode
is Carbon Gray 100/90/80 chrome with Blue 40 primary and Carbon support colours. Source
adjustments: Carbon Blue 60 `#0f62fe` measures 4.55/3.79/5.00 as light-mode text (fails 4.5 on
`screen-deep`) → Carbon Blue 70 `#0043ce` is primary/text (7.09/5.90/7.79), while Blue 60
`#0f62fe` remains `--ring` (≥3:1 outline at 4.55/3.79/5.00). Carbon `$border-strong` Gray 50
`#8d8d8d` measures 3.02/2.51/3.32 → darkened to Gray 60 `#6f6f6f` (4.57/3.81/5.02). Carbon Gray
60 `#6f6f6f` as faint text is 3.81 on `screen-deep` → USWDS gray-60 `#5c5c5c` (6.08/5.07/6.69).
Carbon Red 60 `#da1e28` and Green 60 `#198038` fail 4.5 on `screen-deep` (3.79 / 3.80) → used
their darker Red 70 `#a2191f` / Green 70 `#0e6027` [S1]; info uses USWDS cyan-60v `#00687d`,
warning USWDS gold-60v `#7a591a`.

| Token | Light | Dark | Token | Light | Dark |
|---|---|---|---|---|---|
| `screen` | `#f4f4f4` | `#161616` | `primary` | `#0043ce` | `#78a9ff` |
| `screen-deep` | `#e0e0e0` | `#0b0b0b` | `primary-foreground` | `#ffffff` | `#0b0b0b` |
| `screen-soft` | `#ffffff` | `#262626` | `destructive` | `#a2191f` | `#ff8389` |
| `ink` | `#161616` | `#f4f4f4` | `warning` | `#7a591a` | `#f1c21b` |
| `ink-bright` | `#000000` | `#ffffff` | `success` | `#0e6027` | `#42be65` |
| `ink-dim` | `#525252` | `#c6c6c6` | `info` | `#00687d` | `#33b1ff` |
| `ink-faint` | `#5c5c5c` | `#a8a8a8` | `priority-high` | `#a2191f` | `#ff8389` |
| `line` | `#c6c6c6` | `#393939` | `priority-medium` | `#7a591a` | `#f1c21b` |
| `line-strong` | `#6f6f6f` | `#8d8d8d` | `priority-low` | `#0e6027` | `#42be65` |
| `reverse-bg` | `#161616` | `#f4f4f4` | `ring` | `#0f62fe` | `#78a9ff` |
| `reverse-ink` | `#ffffff` | `#161616` | `glow` | `none` | `none` |
| `chart-1` | `#0043ce` | `#a6c8ff` | `scanline` | `transparent` | `transparent` |
| `chart-2` | `#007d79` | `#24a148` | `backdrop` | `rgba(0,0,0,0.42)` | `rgba(0,0,0,0.70)` |
| `chart-3` | `#a15c00` | `#f1c21b` | | | |
| `chart-4` | `#b21d38` | `#ff7eb6` | | | |
| `chart-5` | `#665190` | `#a56eff` | | | |

Chart sources: light `#0043ce` Carbon Blue 70; `#007d79` Carbon Teal 60; `#a15c00` amber (SAP
Accent 1 darkened); `#b21d38` USWDS red-cool-60v; `#665190` USWDS violet-60. Dark: `#a6c8ff`
Carbon Blue 30, `#24a148` Carbon Green 50, `#f1c21b` Carbon Yellow 30, `#ff7eb6` Carbon Magenta
40, `#a56eff` Carbon Purple 50 — all official Carbon tokens [S1].

**Measured contrast — `cobalt`** (`screen / screen-deep / screen-soft`):

| Token / pair | Light | Dark |
|---|---|---|
| `ink` | 16.45 / 13.71 / 18.10 | 16.45 / 17.90 / 13.76 |
| `ink-bright` | 19.09 / 15.91 / 21.00 | 18.10 / 19.68 / 15.13 |
| `ink-dim` | 7.10 / 5.92 / 7.81 | 10.59 / 11.52 / 8.86 |
| `ink-faint` | 6.08 / 5.07 / 6.69 | 7.61 / 8.28 / 6.36 |
| `destructive` / `priority-high` | 7.08 / 5.90 / 7.79 | 7.63 / 8.30 / 6.38 |
| `warning` / `priority-medium` | 5.84 / 4.86 / 6.42 | 10.75 / 11.69 / 8.99 |
| `success` / `priority-low` | 7.02 / 5.85 / 7.72 | 7.57 / 8.23 / 6.33 |
| `info` | 5.83 / 4.86 / 6.41 | 7.65 / 8.32 / 6.39 |
| `primary` (text / fill vs surface) | 7.09 / 5.90 / 7.79 | 7.68 / 8.36 / 6.43 |
| `line-strong` | 4.57 / 3.81 / 5.02 | 5.45 / 5.93 / 4.56 |
| `ring` | 4.55 / 3.79 / 5.00 | 7.68 / 8.36 / 6.43 |
| primary pair | **7.79** | **8.36** |
| `reverse-ink` on `reverse-bg` | 18.10 | 16.45 |
| `primary-foreground` on `destructive` | 7.79 | 8.30 |

| Chart | Light contrast (screen/deep/soft) | Dark contrast (screen/deep/soft) |
|---|---|---|
| `chart-1` | 7.09 / 5.90 / 7.79 | 10.62 / 11.55 / 8.88 |
| `chart-2` | 4.54 / 3.78 / 4.99 | 5.40 / 5.87 / 4.52 |
| `chart-3` | 4.72 / 3.93 / 5.19 | 10.75 / 11.69 / 8.99 |
| `chart-4` | 6.11 / 5.09 / 6.72 | 7.68 / 8.35 / 6.42 |
| `chart-5` | 6.07 / 5.06 / 6.68 | 5.41 / 5.88 / 4.52 |

Chart distinctness (min ΔE76): light normal 46.8, deut 23.4, prot 22.6, trit 22.2; dark normal
59.4, deut 32.2, prot 21.2, trit 29.9 — the strongest colour-blind separation of the three.
**All thresholds pass; no warnings.** Colour-blind ΔE76 is indicative only; red/amber can
converge under protanopia in some displays, and this chosen set keeps the minimum protanopia
ΔE at 22.6.

---

## 3. Gruvbox and dashboard colour audit

Current blocks read from `frontend/src/styles/globals.css:255–329`; official palette checked
against `morhetz/gruvbox` `colors/gruvbox.vim` [S12][S13].

### 3.1 Official palette values (source file)

- Dark backgrounds: `dark0_hard #1d2021`, `dark0 #282828`, `dark0_soft #32302f`, `dark1 #3c3836`,
  `dark2 #504945`, `dark3 #665c54`, `dark4 #7c6f64`, `gray #928374`.
- Light backgrounds/ink: `light0_hard #f9f5d7`, `light0 #fbf1c7`, `light0_soft #f2e5bc`,
  `light1 #ebdbb2`, `light2 #d5c4a1`, `light3 #bdae93`, `light4 #a89984`.
- Bright accents: red `#fb4934`, green `#b8bb26`, yellow `#fabd2f`, blue `#83a598`,
  purple `#d3869b`, aqua `#8ec07c`, orange `#fe8019`.
- Neutral accents: red `#cc241d`, green `#98971a`, yellow `#d79921`, blue `#458588`,
  purple `#b16286`, aqua `#689d6a`, orange `#d65d0e`.
- Faded accents: red `#9d0006`, green `#79740e`, yellow `#b57614`, blue `#076678`,
  purple `#8f3f71`, aqua `#427b58`, orange `#af3a03`.

### 3.2 Failures and weak pairs in the current Gruvbox theme

| Finding (measured, `screen / screen-deep / screen-soft`) | Light | Dark | Why it matters |
|---|---|---|---|
| **`line-strong` fails 3:1 on every surface** | `#a89984` = 2.45 / 2.21 / 2.52 | `#665c54` = 2.26 / 2.52 / 2.02 | Every default/secondary/icon button border (`border: 1px solid var(--line-strong)`), panel border, KPI border, table header rule and `.chart-axis-line` uses `line-strong`. This is the concrete cause of "contrast between graphics and action buttons is low" — not the solid primary button. |
| **`chart-5` (= `line-strong`) fails 3:1** | 2.45 / 2.21 / 2.52 | 2.26 / 2.52 / 2.02 | Fifth chart series in `.chart-bar-5` is below the 3:1 graphical-object floor. |
| **`ink-faint` below 4.5 on one surface** and not an official hex | `#73665c` = 4.89 / **4.42** / 5.04 | `#a3947f` = 4.98 / 5.54 / **4.44** | Meta/disabled/placeholder text: DESIGN.md says `ink-faint` is the floor (4.5 on screen, "may sit slightly below on recessed surfaces" — light fails on `screen-deep`, dark fails on `screen-soft`). Both values are interpolated, not in `gruvbox.vim`. |
| **Dashboards/charts are monochrome and some series are near-identical** | `chart-1..5` = `#282828`, `#3c3836`, `#665c54`, `#73665c`, `#a89984`; min pairwise ΔE76 **4.7** (`chart-3` vs `chart-4`) | `chart-1..5` = `#fbf1c7`, `#ebdbb2`, `#bdae93`, `#a3947f`, `#665c54`; min ΔE76 **7.6** (`chart-1` vs `chart-2`) | All five chart slots alias ink levels (`globals.css:271–275, 309–313`), so multi-series charts are grey-on-sepia and adjacent series are barely distinguishable; `chart-4` (#a3947f) is 4.44 on `screen-soft` in dark. |
| `warning` / `success` light and `destructive` dark are derived, not official | warning `#7a4f00`, success `#666100` (official faded_yellow `#b57614` / faded_green `#79740e`; not used) | destructive `#ff6f61` (official bright_red `#fb4934` / neutral_red `#cc241d`; not used) | Not a failure, but breaks the "official palette" claim. Note official `faded_yellow #b57614` would be 3.33/3.00/3.43 (fails 4.5 as text) and `bright_red #fb4934` is 4.29/4.77/3.82 (fails 4.5 on `screen-soft`); the derived lightened/darkened variants are needed for accent-text AA. |

**What already passes in Gruvbox (context for the complaint):** all accent text tokens clear
4.5 on all three surfaces — light: destructive 7.60/6.86/7.83, warning 6.28/5.67/6.47, success
5.65/5.10/5.82, info 5.82/5.25/6.00, ring 5.40/4.87/5.56; dark: destructive 5.40/6.01/4.81,
warning 8.69/9.67/7.74, success 7.14/7.94/6.36, info 5.48/6.09/4.88, ring 5.48/6.09/4.88.
Primary is also strong: light `#af3a03`/white pair 6.12, fill vs surfaces 5.40/4.87/5.56;
dark `#fe8019`/`#1d2021` pair 6.49, fill vs surfaces 5.84/6.49/5.20. So the fix is **borders,
axis lines, faint meta text and charts**, not the primary CTA. (Also note documentation drift:
`DESIGN.md:167–168` lists Gruvbox light warning 5.04/5.19/4.55 and success 5.09/5.24/4.60, which
do not match the current CSS hex `#7a4f00`/`#666100` measured here; refresh the matrix when
implementing.)

### 3.3 Recommended Gruvbox refinements — staying inside the official palette

Principle: move `line-strong` toward ink (brighten it in dark mode, darken it in light mode),
replace interpolated `ink-faint` with the next official grade, and give `chart-1..5` five
official, surface-legible hues. All proposed hexes below are from `gruvbox.vim` [S12]; no new
colours are invented.

| Token | Current light | Proposed light | Measured light (`screen/deep/soft`) | Current dark | Proposed dark | Measured dark (`screen/deep/soft`) |
|---|---|---|---|---|---|---|
| `ink-dim` | `#665c54` (dark3) | `#504945` (dark2) | 7.78 / 7.02 / 8.01 | `#bdae93` (light3) | unchanged | 6.77 / 7.53 / 6.03 |
| `ink-faint` | `#73665c` (derived) | `#665c54` (dark3) | 5.74 / 5.18 / 5.92 | `#a3947f` (derived) | `#a89984` (light4) | 5.30 / 5.90 / 4.72 |
| `line-strong` | `#a89984` (light4) | `#7c6f64` (dark4) | 4.29 / 3.87 / 4.42 | `#665c54` (dark3) | `#928374` (gray) | 4.02 / 4.47 / 3.58 |
| `chart-1` | ink-bright | `#076678` (faded_blue) | 5.82 / 5.25 / 6.00 | ink-bright | `#83a598` (bright_blue) | 5.48 / 6.09 / 4.88 |
| `chart-2` | ink | `#9d0006` (faded_red) | 7.60 / 6.86 / 7.83 | ink | `#fabd2f` (bright_yellow) | 8.69 / 9.67 / 7.74 |
| `chart-3` | ink-dim | `#427b58` (faded_aqua) | 4.40 / 3.97 / 4.53 | ink-dim | `#fe8019` (bright_orange) | 5.84 / 6.49 / 5.20 |
| `chart-4` | ink-faint | `#8f3f71` (faded_purple) | 5.94 / 5.36 / 6.12 | ink-faint | `#8ec07c` (bright_aqua) | 7.01 / 7.79 / 6.24 |
| `chart-5` | line-strong | `#b57614` (faded_yellow) | 3.33 / 3.00 / 3.43 | line-strong | `#fb4934` (bright_red) | 4.29 / 4.77 / 3.82 |

- Light `chart-5` `faded_yellow #b57614` is exactly 3.00 on `screen-deep`; on `screen` (3.33)
  and `screen-soft` (3.43) it clears the 3:1 graphical-object floor. Chart pairwise ΔE76:
  normal min 32.9, deut 10.7, prot 8.8, trit 8.1.
- Dark chart set: normal min 31.1, deut 11.5, prot 21.4, trit 9.0 (blue/aqua under tritanopia);
  `chart-1` `#8ec07c` alternative or keeping `#458588` neutral_blue raises tritanopia separation
  to 24.7 at a 3.10 minimum surface ratio — trade-off to confirm.
- Keep `primary` fills as-is (they pass), keep `ring` as-is (`#af3a03` light, `#83a598` dark),
  and keep the text-safe derived `warning`/`success` (light) and `destructive` (dark) because
  the official faded/bright counterparts fail 4.5 accent-text on at least one surface.
- Optional: the same distinct-chart treatment can be applied to Classic/Nord/Solarized later
  (all currently alias ink levels in `globals.css`, so only Gruvbox is explicitly in scope here).

### 3.4 Dashboard colour principles (for implementation)

1. Define five measured `--chart-1…--chart-5` hues per optional theme; keep AS/400's ink ramp
   untouched (non-negotiable #1).
2. Order hues for maximum neighbour separation (following Carbon's categorical-palette guidance
   [S2]) and alternate warm/cool; verify ≥3:1 on `screen` and `screen-soft` (and ideally
   `screen-deep`).
3. Never encode identity by colour alone: keep legends, uppercase labels, data labels and
   tabular values; add patterns/markers or direct labels where a chart has >3 series.
4. Colour stays in dashboards/KPI/chart tokens, not decoration: no gradients, no rounded
   corners, no 3D, no coloured chrome outside the existing semantic slots (`DESIGN.md`
   Non-negotiables #1/#6, Dashboard section).
5. Keep KPI strip accents (`primary`, `info`, `warning`, `success`) distinct — all three
   candidates already pass 4.5:1 on `screen-soft` for all four KPI hues.

---

## 4. Recommendation for the coordinator to present

**Recommended: `meridian` (display label `MERIDIAN`) — light + dark.**
- Clearly corporate/traditional: SAP Fiori Quartz-derived slate/navy blue with cool slate paper
  in light mode and slate-navy charcoal with Carbon Blue 40 in dark mode; no neon, no gradients,
  no second "brand" hue competing with the primary.
- **Contrast confidence: high.** Every DESIGN.md floor passes in both modes: text tokens
  ≥4.76:1 (lowest `ink-faint` light on `screen-deep` 4.76); accent text ≥4.95:1 (lowest
  `success` light on `screen-deep` 4.95); border/outline ≥3.52:1 (`line-strong` light on
  `screen-deep`), ring ≥3.94:1; primary pair 7.54:1 light / 7.74:1 dark; primary fill vs
  surfaces ≥5.89:1 light / ≥6.35:1 dark (strong action-button visibility vs the Gruvbox
  weakness); charts 3.90–11.01:1 against all three surfaces; chart colour-blind min ΔE76
  16.1 light / 15.0 dark.
- **Cash values:** primary `#0854a0` light / `#78a9ff` dark on `#edf0f3` / `#141c24` surfaces;
  ink `#1b2938` / `#e3ebf2`; line-strong `#64798d` / `#7f93a6`; charts light
  `#0854a0 #007d79 #a15c00 #b21d38 #6929c4`, dark `#78a9ff #f1c21b #3ddbd9 #ff7eb6 #a56eff`.

**Runner-up: `ledger` (display label `LEDGER`) — light + dark.**
- Best match if the user hears "traditional" as warm/heritage rather than cool/navy: warm stone
  paper, petrol-teal primary, oxblood/brass/pine accents, inspired by Oracle Redwood's corporate
  neutral + ERP teal/pine/sienna ramp.
- All thresholds pass with margin (lowest accent text 4.74 `ink-faint` light on deep; accents
  ≥4.86; line-strong ≥3.71; primary pair 9.01 light / 6.85 dark; charts ≥3.77 all surfaces;
  CVD min ΔE76 16.4 light / 13.2 dark). Slightly less "corporate blue" than Meridian, and its
  light-mode chart-1/chart-3 are two teal steps (still CVD-ΔE ≥16.4).

**Alternate / strict option: `cobalt`** — if the user wants maximal Carbon/USWDS austerity
(white panels, black text, cobalt `#0043ce` / Carbon Blue 40 dark) and best colour-blind
separation (min ΔE76 ≥21.2). All thresholds pass.

### Open questions for the user (one decision each)

1. **Theme choice:** `meridian` (recommended navy/slate), `ledger` (warm paper + petrol teal), or
   `cobalt` (strict Carbon white/cobalt) — and should the key be `meridian` (or literally
   `corporate`)? One theme or two?
2. **Gruvbox fixes:** approve the official-palette-only Gruvbox refinements in §3.3 (border
   `line-strong` `#7c6f64` light / `#928374` dark; `ink-faint` `#665c54` / `#a89984`;
   distinct official chart hues) as a separate small change?
3. **Docs & scope:** approve updating `DESIGN.md` Themes/Chart-ramp text and its stale Gruvbox
   measured matrix, and (optional) giving Classic/Nord/Solarized measured chart hues so all
   optional themes have colourful dashboards?
4. **Implementation touchpoints (for the follow-up coding task, not edited here):** new theme
   key must be added in `frontend/src/lib/theme.ts`, `frontend/src/styles/globals.css` (theme
   block + print selector list around lines 5124–5133),
   `backend/app/domains/identity/models.py:34`, `schemas.py:12`, `service.py:555`, an Alembic
   migration for the `user.theme` check constraint (`20261206_0003`), and the generated OpenAPI
   client (`frontend/src/lib/api/schema.d.ts`).

---

## Sources

- [S1] IBM Carbon Design System — Color tokens (foundations): https://carbondesignsystem.com/building-blocks/foundations/color/tokens/ (fetched 2026-12-17).
- [S2] IBM Carbon Design System — Color overview + Data-visualization color palettes: https://www.carbondesignsystem.com/building-blocks/foundations/color/overview , https://carbondesignsystem.com/building-blocks/data-visualization/color-palettes (fetched 2026-12-17).
- [S3] SAP Fiori Design Guidelines — Quartz Light Colors: https://www.sap.com/design-system/fiori-design-web/v1-136/foundations/visual/colors/quartz-light-colors (fetched 2026-12-17).
- [S4] Microsoft Fluent 2 — Color: https://fluent2.microsoft.design/color (fetched 2026-12-17).
- [S5] Salesforce Lightning Design System 2 — Styling API, Global Styling Hooks, Button, and SLDS styling hooks (LWC guide): https://www.lightningdesignsystem.com/2e1ef8501/p/7708aa-styling-api , https://www.lightningdesignsystem.com/2e1ef8501/p/777f5a-global-styling-hooks , https://www.lightningdesignsystem.com/2e1ef8501/p/7733f8-button , https://developer.salesforce.com/docs/platform/lwc/guide/create-components-css-custom-properties.html (indexed excerpts; direct page fetch returned empty body).
- [S6] Salesforce Lightning Design System — Color and Color Modes pages: https://www.lightningdesignsystem.com/2e1ef8501/p/655b28-color , https://www.lightningdesignsystem.com/2e1ef8501/p/5826e4-color-modes (search-indexed only).
- [S7] Oracle Redwood Brand Style Guide (official PDF): https://www.oracle.com/a/ocom/docs/oracle-brand-guidelines.pdf (search-indexed OCR excerpt; hex values treated as indicative due to OCR).
- [S8] U.S. Web Design System — System color tokens: https://designsystem.digital.gov/design-tokens/color/system-tokens/ (fetched 2026-12-17).
- [S9] USWDS — Theme color tokens: https://designsystem.digital.gov/design-tokens/color/theme-tokens/ (search-indexed excerpt: default primary `blue-60v #005ea2`).
- [S10] USWDS — Settings: https://designsystem.digital.gov/documentation/settings/ (search-indexed excerpt: primary family `blue`, primary `blue-60v`, accent-cool-darker `blue-cool-60v`).
- [S11] GOV.UK Design System — Colour: https://design-system.service.gov.uk/styles/colour/ (fetched 2026-12-17).
- [S12] morhetz/gruvbox — official palette source `colors/gruvbox.vim`: https://raw.githubusercontent.com/morhetz/gruvbox/master/colors/gruvbox.vim (fetched 2026-12-17).
- [S13] morhetz/gruvbox — repository README: https://github.com/morhetz/gruvbox (fetched 2026-12-17).
- [S14] Material Design 3 — Color roles (attempted): https://m3.material.io/styles/color/roles (returned no content; not relied on).
- [S15] Warehouse 2 `DESIGN.md` (Non-negotiables, Themes, Dashboard, Accessibility) and `frontend/src/styles/globals.css` lines 255–329 (Gruvbox blocks), 1120–1225 (buttons), 1387–1457 (KPI), 4200–4290 (charts).
- [S16] W3C WCAG 2.2 — Contrast Minimum / relative luminance formula: https://www.w3.org/TR/WCAG22/#contrast-minimum ; Machado, Oliveira & Fernandes (2009), *A Physiologically-based Model for Simulation of Color Vision Deficiency*, IEEE TVCG 15(6):1291–1298 (simulation matrices used for indicative CVD ΔE screening).

---

## Addendum (2026-12-17) — MERIDIAN warm-paper palette applied

**Status:** applied on `main` (not committed). This addendum supersedes the MERIDIAN hexes shipped from §2.1;
§2.1 stays as the original research record. Touched only `frontend/src/styles/globals.css`,
`frontend/e2e/theme.spec.ts`, `frontend/e2e/shell.spec.ts`, `DESIGN.md` and this addendum.

**Requested palette:** `--bg:#F4F1EA; --surface:#FFFFFF; --chrome:#14202B; --ink:#14202B;
--muted:#5C6670; --border:#D8D2C4; --accent:#E85D1F; --blue:#2E5E8C; --green:#1F7A5C;
--amber:#B7791F; --red:#C0392B;`

All ratios below use the same WCAG 2.x relative-luminance formula and **column order
`screen / screen-deep / screen-soft`** as the rest of this document (`DESIGN.md`'s accent matrix
lists `screen / screen-soft / screen-deep`).

### A.1 Mapping from the requested palette

| Requested input | Role in MERIDIAN | Applied light | Applied dark | Notes |
|---|---|---|---|---|
| `--bg` `#F4F1EA` | `--screen` | `#f4f1ea` | `#121b24` (derived) | Warm paper in light; deep navy paper derived for dark |
| `--surface` `#FFFFFF` | `--screen-soft` | `#ffffff` | `#1b2734` (derived) | Raised panels; `--screen-deep` derived as `#ece7dc` light / `#0b1219` dark |
| `--chrome` `#14202B` | `--reverse-bg`, `--chrome-bg` | `#14202b` | `#0e1720` (chrome) / `#f4f1ea` (`reverse-bg`) | Dark chrome `#0e1720` sits between dark `screen` and `screen-deep` |
| `--ink` `#14202B` | `--ink`, `--primary-foreground` | `#14202b` | `#f2eee5` (derived ink) / `#0b1219` (`primary-foreground`) | Warm off-white ink ramp derived for dark |
| `--muted` `#5C6670` | `--ink-faint` | `#5c6670` | `#9fabb6` (derived) | Light `ink-dim #4f5a64` is a darker intermediate step |
| `--border` `#D8D2C4` | `--line` | `#d8d2c4` | `#35424f` (derived) | Hairline dividers only; control borders use derived `line-strong` |
| `--accent` `#E85D1F` | `--primary` fill, chrome hover | `#e85d1f` | `#ff8a50` (derived lighter) | Text-safe `primary-text` and chart-5 are derived variants |
| `--blue` `#2E5E8C` | `--info`, `--ring`, `--chart-1` | `#2e5e8c` | `#78a9da` (info/ring) / `#6fa3d6` (chart-1) | Light passes text 4.5 and outline 3 as-is |
| `--green` `#1F7A5C` | `--success`, `--priority-low`, `--chart-2` | chart-2 `#1f7a5c`; success `#1b6e53` | `#5bc49a` success / `#4fbb93` chart-2 | Source green fails 4.5 as light text on `screen-deep` |
| `--amber` `#B7791F` | `--warning`, `--priority-medium`, `--chart-3` | warning `#8f5a13`; chart-3 `#a86d1a` | `#e3b25c` warning / `#dfa94e` chart-3 | Source amber fails 4.5 as text and 3 on `screen-deep` as a chart |
| `--red` `#C0392B` | `--destructive`, `--priority-high`, `--chart-4` | chart-4 `#c0392b`; destructive `#b53327` | `#f0796c` destructive / `#ee7468` chart-4 | Source red fails 4.5 as text on `screen-deep`; passes 3 as a chart |

### A.2 Applied MERIDIAN tokens (light + derived matching dark)

| Token | Light | Dark | Token | Light | Dark |
|---|---|---|---|---|---|
| `screen` | `#f4f1ea` | `#121b24` | `primary` | `#e85d1f` | `#ff8a50` |
| `screen-deep` | `#ece7dc` | `#0b1219` | `primary-foreground` | `#14202b` | `#0b1219` |
| `screen-soft` | `#ffffff` | `#1b2734` | `primary-text` | `#ad4510` | `#ff8a50` |
| `ink` | `#14202b` | `#f2eee5` | `destructive` | `#b53327` | `#f0796c` |
| `ink-bright` | `#0a141d` | `#ffffff` | `warning` | `#8f5a13` | `#e3b25c` |
| `ink-dim` | `#4f5a64` | `#c2cad2` | `success` | `#1b6e53` | `#5bc49a` |
| `ink-faint` | `#5c6670` | `#9fabb6` | `info` | `#2e5e8c` | `#78a9da` |
| `line` | `#d8d2c4` | `#35424f` | `priority-high` | `#b53327` | `#f0796c` |
| `line-strong` | `#7c7669` | `#8193a2` | `priority-medium` | `#8f5a13` | `#e3b25c` |
| `reverse-bg` | `#14202b` | `#f4f1ea` | `priority-low` | `#1b6e53` | `#5bc49a` |
| `reverse-ink` | `#ffffff` | `#14202b` | `ring` | `#2e5e8c` | `#78a9da` |
| `chart-1` | `#2e5e8c` | `#6fa3d6` | `chart-4` | `#c0392b` | `#ee7468` |
| `chart-2` | `#1f7a5c` | `#4fbb93` | `chart-5` | `#d45719` | `#ff8f5c` |
| `chart-3` | `#a86d1a` | `#dfa94e` | `glow` / `scanline` | `none` / `transparent` | `none` / `transparent` |
| `backdrop` | `rgba(11, 18, 25, 0.45)` | `rgba(4, 8, 12, 0.68)` | | | |

**Chrome tokens** (scoped overrides on `[data-theme="meridian"] .topbar, .sidebar, .statusbar`; all
other themes are untouched):

| Token | Light | Dark | Token | Light | Dark |
|---|---|---|---|---|---|
| `chrome-bg` | `#14202b` | `#0e1720` | `chrome-line` | `#33414f` | `#33414f` |
| `chrome-ink` | `#f4f1ea` | `#f4f1ea` | `chrome-line-strong` | `#6b7a88` | `#6b7a88` |
| `chrome-ink-dim` | `#c2ccd6` | `#c2ccd6` | `chrome-hover-bg` | `#e85d1f` | `#ff8a50` |
| `chrome-ink-faint` | `#9eabb8` | `#9eabb8` | `chrome-hover-ink` | `#14202b` | `#0b1219` |

Local overrides map `--ink → chrome-ink`, `--ink-bright → #ffffff`, `--ink-dim → chrome-ink-dim`,
`--ink-faint → chrome-ink-faint`, `--line → chrome-line`, `--line-strong → chrome-line-strong`,
`--reverse-bg → chrome-hover-bg`, `--reverse-ink → chrome-hover-ink`, with
`background: var(--chrome-bg)` and a matching `scrollbar-color`.

### A.3 Derived variants, rationale and special overrides

- **Primary fill vs primary text.** The requested accent `#e85d1f` is exact as the vivid primary fill
  (pair with navy `#14202b` foreground = **4.73:1**). As *text* it measures only 3.09 / 2.83 / 3.49 on
  the light surfaces, so text roles such as `.kpi.is-primary .kpi-value` use a new
  `--primary-text` token: `#ad4510` light (5.12 / 4.68 / 5.78), `#ff8a50` dark (7.45 / 8.08 / 6.49).
  The global rule is `color: var(--primary-text, var(--primary))` so other themes keep their existing
  fallback. Dark primary fill `#ff8a50` with `#0b1219` foreground = **8.08:1**.
- **Text-safe state accents.** The requested source accents fail 4.5:1 as text on at least one light
  surface: red `#c0392b` 4.82 / 4.41 / 5.44; amber `#b7791f` 3.23 / 2.95 / 3.64; green `#1f7a5c`
  4.66 / 4.26 / 5.25. Derived variants: destructive/priority-high `#b53327` (5.37 / 4.91 / 6.06),
  warning/priority-medium `#8f5a13` (5.11 / 4.68 / 5.77), success/priority-low `#1b6e53`
  (5.47 / 5.01 / 6.17). Blue `#2e5e8c` passes unchanged as info/ring (6.01 / 5.50 / 6.78).
- **Dark accents.** All dark accent text tokens are derived lighter so every accent clears 4.5:1 on
  all three dark surfaces (lowest dark accent = destructive on `screen-soft` 5.52:1).
- **Borders and ring.** User border `#d8d2c4` is the hairline `line`; `line-strong #7c7669` (light)
  and `#8193a2` (dark) clear ≥3:1 on every surface. `ring` is the exact user blue `#2e5e8c` light
  and derived `#78a9da` dark.
- **Charts.** Light keeps user blue `#2e5e8c`, green `#1f7a5c` and red `#c0392b` exact; amber and
  accent are darkened so all five clear ≥3:1 on `screen-deep` too (raw amber is 2.95 and raw accent
  2.83 there): chart-3 `#a86d1a` 3.82 / 3.50 / 4.31, chart-5 `#d45719` 3.60 / 3.29 / 4.06. Dark
  charts are the lighter derived set (`#6fa3d6 #4fbb93 #dfa94e #ee7468 #ff8f5c`), all ≥5.29:1.
- **Danger hover override.** `.btn-danger:hover` and `.row-remove:hover` globally use
  `color: var(--primary-foreground)` over `background: var(--destructive)`. With light
  `primary-foreground #14202b` on dark red `#b53327` that would fail, so Meridian light scopes
  `color: #ffffff` on both rules (white on `#b53327` = **6.06:1**). Dark `#0b1219` on `#f0796c`
  = **6.87:1** passes unchanged.
- **Chrome treatment.** Light chrome background is the user `#14202b`; dark chrome background is
  `#0e1720` because `#14202b` sits almost on top of dark `screen #121b24`. `chrome-line-strong
  #6b7a88` is the control-border value that clears 3:1 on both chrome backgrounds; `chrome-line
  #33414f` is hairline/divider only (1.58 / 1.73). Light hover fill `#e85d1f` uses hover ink
  `#14202b` (4.73:1); dark hover fill `#ff8a50` uses hover ink `#0b1219` (8.08:1).
  Because the theme and session dialogs are DOM children of `.topbar` and native `<dialog>` still
  inherits custom properties from its DOM parent, `[data-theme="meridian"] .topbar dialog` resets the
  chrome overrides back to the Meridian paper/ink tokens in both modes. On dark chrome the bright
  `#ff8a50` hover fill would leave pale `#f4f1ea` hover borders at only 2.07:1, so dark-mode hover
  borders on `.theme-trigger`, `.menu-toggle`, the sidebar close button and active/hover nav links
  switch to `#0b1219` (8.08:1); light `#f4f1ea` on `#e85d1f` is 3.09:1 and stays as-is. The print
  token block also pins `--primary-text: #000000` to keep print output monochrome.

### A.4 Measured contrast — applied MERIDIAN (`screen / screen-deep / screen-soft`)

| Token / pair | Light | Dark |
|---|---|---|
| `ink` | 14.64 / 13.40 / 16.52 | 15.01 / 16.27 / 13.08 |
| `ink-bright` | 16.46 / 15.06 / 18.57 | 17.38 / 18.84 / 15.15 |
| `ink-dim` | 6.25 / 5.72 / 7.05 | 10.49 / 11.37 / 9.14 |
| `ink-faint` | 5.19 / 4.74 / 5.85 | 7.43 / 8.05 / 6.47 |
| `destructive` / `priority-high` | 5.37 / 4.91 / 6.06 | 6.34 / 6.87 / 5.52 |
| `warning` / `priority-medium` | 5.11 / 4.68 / 5.77 | 8.93 / 9.68 / 7.78 |
| `success` / `priority-low` | 5.47 / 5.01 / 6.17 | 8.12 / 8.80 / 7.07 |
| `info` | 6.01 / 5.50 / 6.78 | 7.03 / 7.61 / 6.12 |
| `primary-text` | 5.12 / 4.68 / 5.78 | 7.45 / 8.08 / 6.49 |
| `primary` fill vs surface (not text) | 3.09 / 2.83 / 3.49 | 7.45 / 8.08 / 6.49 |
| `line-strong` | 4.00 / 3.66 / 4.51 | 5.49 / 5.95 / 4.78 |
| `ring` | 6.01 / 5.50 / 6.78 | 7.03 / 7.61 / 6.12 |
| primary pair (`primary`/`primary-foreground`) | **4.73** | **8.08** |
| `reverse-ink` on `reverse-bg` | 16.52 | 14.64 |
| danger hover (`#ffffff` / `#0b1219` on `destructive`) | 6.06 | 6.87 |

**Chrome measured pairs (on `chrome-bg`):**

| Pair | Light (`#14202b`) | Dark (`#0e1720`) |
|---|---|---|
| `chrome-ink` `#f4f1ea` | 14.64 | 16.02 |
| `chrome-ink-dim` `#c2ccd6` | 10.15 | 11.10 |
| `chrome-ink-faint` `#9eabb8` | 7.06 | 7.72 |
| brand / cursor `#ffffff` | 16.52 | 18.07 |
| `chrome-line-strong` `#6b7a88` (control borders) | 3.75 | 4.10 |
| `chrome-line` `#33414f` (hairline only) | 1.58 | 1.73 |
| `chrome-hover-ink` on `chrome-hover-bg` | 4.73 (`#14202b` on `#e85d1f`) | 8.08 (`#0b1219` on `#ff8a50`) |
| hover control border on `chrome-hover-bg` | 3.09 (`#f4f1ea` on `#e85d1f`) | 8.08 (`#0b1219` on `#ff8a50`) |

**Charts:**

| Chart | Light contrast (screen/deep/soft) | Dark contrast (screen/deep/soft) |
|---|---|---|
| `chart-1` | 6.01 / 5.50 / 6.78 | 6.53 / 7.07 / 5.69 |
| `chart-2` | 4.66 / 4.26 / 5.25 | 7.34 / 7.95 / 6.39 |
| `chart-3` | 3.82 / 3.50 / 4.31 | 8.21 / 8.90 / 7.16 |
| `chart-4` | 4.82 / 4.41 / 5.44 | 6.07 / 6.58 / 5.29 |
| `chart-5` | 3.60 / 3.29 / 4.06 | 7.73 / 8.37 / 6.73 |

Pairwise normal-vision CIE76 ΔE76 (light / dark): 1–2 51.81 / 56.51; 1–3 84.78 / 86.06;
1–4 88.04 / 77.83; 1–5 99.50 / 87.16; 2–3 66.62 / 66.42; 2–4 91.92 / 88.61; 2–5 93.49 / 85.77;
3–4 38.60 / 44.17; 3–5 29.97 / 28.79; 4–5 19.79 / 19.72. **Minimum pairwise ΔE76: 19.79 light
(chart-4 vs chart-5), 19.72 dark (chart-4 vs chart-5).**

**Result: every DESIGN.md threshold passes** — lowest text 4.74:1 (`ink-faint` light on
`screen-deep`), accent text ≥4.68:1, `line-strong` ≥3.66:1, ring ≥5.50:1, primary pair 4.73/8.08,
charts ≥3.29:1, chart pairwise ΔE76 ≥19.72, chrome ink ≥7.06:1, chrome control border ≥3.75:1.

### A.5 Verification notes and deviations

- Re-verified with a standalone WCAG script; Playwright coverage lives in
  `frontend/e2e/theme.spec.ts` (exact light/dark token assertions including `--primary-text` and the
  chrome tokens, chart fill, computed chrome backgrounds, dialog surface reset, primary button pair)
  and `frontend/e2e/shell.spec.ts` (MERIDIAN light/dark screen/ink/primary samples).
- One number in the hand-off differs from the measured value: light `info`/`ring` `#2e5e8c` on
  `screen-deep` `#ece7dc` is **5.50:1**, not 5.40:1; the token was kept unchanged and the measured
  value is used here and in `DESIGN.md`.
- Light `info` in `DESIGN.md`'s info sentence now reads in the matrix order (`screen / screen-soft /
  screen-deep`): 6.01 / 6.78 / 5.50 light and 7.03 / 6.12 / 7.61 dark.
- Dark chrome background chosen as `#0e1720` (not `#14202b`); `chrome-line-strong #6b7a88` chosen
  for ≥3:1; dialog token reset, dark hover-border override and chrome scrollbar colour were added
  beyond the minimum brief to keep dialogs and hover states legible.
- No backend, OpenAPI or other theme files were touched.

---

## Addendum (2026-12-17) — single-theme decision

**Status:** applied on `main` (not committed). This addendum supersedes the six-theme setup
described in the earlier sections of this document.

- **Decision:** the user removed all palettes except MERIDIAN because the earlier themes
  (AS/400, Classic, Nord, Gruvbox, Solarized) were too muted and too similar to each other,
  with insufficient contrast. **MERIDIAN is the sole shipped theme**, with light and dark
  modes; dark is the default mode and `meridian` is the sole/default theme key (cookie
  fallback `meridian`). The theme dialog offers one MERIDIAN palette plus a light/dark mode
  choice; the earlier theme CSS and logic were deleted.
- **History:** all earlier sections of this research file and the previous addendum (§A.1–A.5)
  are historical and kept for the research record only; where they describe, compare or make
  recommendations about other themes, they are superseded by this decision. The MERIDIAN
  tokens and measured contrast in §A.1–A.5 remain the current reference.
- **Backend:** `app_user.theme` accepts only NULL or `meridian`; migration `20261217_0050`
  maps existing non-null theme preferences to `meridian` and restricts the check constraint
  accordingly. The API `Theme` schema literal is `meridian` only.
