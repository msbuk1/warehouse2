# Design System

A monochrome green-phosphor terminal interface: one hue, square edges, reverse-video selection, mono type, and a single blinking cursor. Every component and page **must** follow the rules below. When in doubt, do less: fewer colours, fewer sizes, fewer effects.

---

## Non-negotiables

1. **One hue — for the default theme.** AS/400 uses no second accent colour anywhere — not for errors, not for charts, not for avatars. The optional themes (Classic, Nord, Gruvbox, Solarized) use their official or derived accent sets for state only: no gradients, no decorative colour, no colour-only state (see Themes).
2. **Square edges.** `border-radius: 0` on every element, including dots, scrollbars, and dialogs.
3. **Reverse video is the only hover/focus treatment.** No soft tints, no lift, no opacity fades on text.
4. **Borders define structure; shadows never do.** One `glow` token exists, reserved for "emitting" states.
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
- **Theming:** `data-theme` + `dark` class on `<html>`, initialised before first paint from the `theme` / `theme-mode` cookies; **dark + AS/400 are the defaults**; no theme library
- **API client:** generated from the OpenAPI contract
- **Utilities:** `cn()` from `@/lib/utils` (clsx + tailwind-merge)

---

## Colors

The default AS/400 values are `oklch`. Its palette is a single green hue (~150°) sampled at four ink levels plus two border strengths. Surfaces are named by depth, not elevation. Optional themes are listed under Themes below.

### Ink & surface tokens

| Token | Dark | Light | Usage |
|---|---|---|---|
| `screen` | `oklch(0.131 0.024 153.1)` | `oklch(0.926 0.129 149.7)` | Page background |
| `screen-deep` | `oklch(0.093 0.024 152.7)` | `oklch(0.855 0.134 149.8)` | Recessed: topbar, panel headers/footers, inputs |
| `screen-soft` | `oklch(0.181 0.033 154.4)` | `oklch(0.940 0.100 150.8)` | Raised: panels, columns, hover background |
| `ink` | `oklch(0.903 0.176 150.1)` | `oklch(0.228 0.060 151.7)` | Body text, default borders on solids |
| `ink-bright` | `oklch(0.953 0.076 153.4)` | `oklch(0 0 0)` | Headings, emphasis, focus, active |
| `ink-dim` | `oklch(0.713 0.172 149.1)` | `oklch(0.383 0.088 151.6)` | Labels, meta, placeholders, secondary text |
| `ink-faint` | `oklch(0.562 0.133 150.2)` | `oklch(0.472 0.095 151.2)` | Footer, disabled, out-of-range items — **never body copy** |
| `line` | `oklch(0.320 0.071 152.1)` | `oklch(0.630 0.097 151.3)` | Hairline dividers, dashed separators |
| `line-strong` | `oklch(0.609 0.150 149.9)` | `oklch(0.420 0.094 151.0)` | Panel and control borders |
| `reverse-bg` | `ink` | `ink` | Solid fill for hover/selection |
| `reverse-ink` | `oklch(0.155 0.031 156.7)` | `oklch(0.940 0.100 150.8)` | Text on solid fill |

**Light is not white.** Light mode is inverted green paper (`screen`), with near-black ink. White surfaces do not exist in this system.

### Contrast budget

| Pair | Dark | Light |
|---|---|---|
| `ink` on `screen` | 15.9:1 | 14.0:1 |
| `ink-bright` on `screen` | 17.9:1 | 17.6:1 |
| `ink-dim` on `screen` | 8.4:1 | 8.0:1 |
| `ink-faint` on `screen` | 4.6:1 | 5.4:1 |
| `reverse-ink` on `ink` | 15.4:1 | 14.5:1 |

`ink-faint` is the floor: meta only, never prose.

These figures describe the AS/400 default. Optional themes carry their own measured accent contrast matrix under Themes.

### Semantic mapping (shadcn / Tailwind)

| Token | Maps to | Notes |
|---|---|---|
| `background` | `screen` | |
| `foreground` | `ink` | |
| `card` / `card-foreground` | `screen-soft` / `ink` | |
| `popover` / `popover-foreground` | `screen-deep` / `ink` | |
| `primary` | `primary` var (`ink` on AS/400) | Solid fill; `glow` only when `--glow` is not `none` |
| `primary-foreground` | `primary-foreground` var (`reverse-ink` on AS/400) | |
| `secondary` | `screen-deep` | Transparent-looking, still bordered |
| `secondary-foreground` | `ink` | |
| `muted` / `muted-foreground` | `screen-deep` / `ink-dim` | |
| `accent` / `accent-foreground` | `screen-soft` / `ink-bright` | Hover background only |
| `destructive` | `destructive` var (`ink-bright` on AS/400) | **No red on AS/400**; optional themes use their palette red |
| `warning` | `warning` var (`ink-bright` on AS/400) | Overdue / priority-medium |
| `success` | `success` var (`ink-dim` on AS/400) | Done / priority-low |
| `priority-high` / `priority-medium` / `priority-low` | matching vars | Weight ramp always accompanies colour |
| `border` | `line` | |
| `input` | `line-strong` | |
| `ring` | `ring` var (`ink-bright` on AS/400) | Rendered as a dashed outline, never a ring |

### State without a second hue (AS/400)

On AS/400 there is no success/error/warning colour set. State is carried by **ink level plus a text marker**:

- **Error:** dashed `ink-bright` border, message prefixed `[!] `.
- **Success / done:** `ink-dim` text with 1px line-through, and a `status-dot` at full brightness.
- **Warning / due today / overdue:** `ink-bright` at weight 700, uppercase.
- **Disabled:** `ink-faint` on `screen`, border `line`.

Never communicate state by brightness alone — always pair it with a marker, label, or position. This holds in every theme: optional themes add accent colour on top of the marker, never instead of it.

### Chart ramp

Charts reuse the ink scale instead of five unrelated hues:

| Token | Dark | Light |
|---|---|---|
| `chart-1` | `ink-bright` | `ink-bright` |
| `chart-2` | `ink` | `ink` |
| `chart-3` | `ink-dim` | `ink-dim` |
| `chart-4` | `ink-faint` | `ink-faint` |
| `chart-5` | `line-strong` | `line-strong` |

### Themes

Five palettes ship, each with light + dark modes: **AS/400** (default), **Classic**, **Nord**, **Gruvbox**, **Solarized**. `as400` needs no CSS block — it is the `:root` / `.dark` defaults. The other palettes are `[data-theme="…"]` / `[data-theme="…"].dark` token blocks in `globals.css`; each block defines the complete base token set plus the accent layer.

**Accent layer.** Components consume semantic tokens — `primary`, `primary-foreground`, `destructive`, `warning`, `success`, `priority-high/medium/low`, `ring` — never palette hex. On AS/400 every accent resolves to an ink level (mono rules above). On the optional themes the same tokens map to the palette's official or derived accent colours, contrast-adjusted where needed.

**Classic** is the traditional enterprise palette: neutral grey surfaces, a Bootstrap-style blue primary, and conventional red/amber/green state colours. It keeps the system's square geometry, mono type and reverse-video interaction; it is not a second design language. Its tokens are defined here because it is derived for this project, not copied from an upstream palette.

**Classic base tokens**

| Token | Light | Dark |
|---|---|---|
| `screen` | `#f4f6f9` | `#212529` |
| `screen-deep` | `#e9ecef` | `#16191c` |
| `screen-soft` | `#fdfdfd` | `#2b3035` |
| `ink` | `#212529` | `#e9ecef` |
| `ink-bright` | `#000000` | `#ffffff` |
| `ink-dim` | `#495057` | `#adb5bd` |
| `ink-faint` | `#5a6268` | `#8a929a` |
| `line` | `#dee2e6` | `#343a40` |
| `line-strong` | `#7a828a` | `#7a828a` |
| `reverse-bg` | `#212529` | `#e9ecef` |
| `reverse-ink` | `#fdfdfd` | `#212529` |

**Classic accent layer**

| Token | Light | Dark |
|---|---|---|
| `primary` (fill) / `primary-foreground` | `#0056b3` / `#ffffff` | `#0b5ed7` / `#ffffff` |
| `destructive` / `priority-high` | `#b02a37` | `#ff6b6b` |
| `warning` / `priority-medium` | `#856404` | `#f1c40f` |
| `success` / `priority-low` | `#157347` | `#51cf66` |
| `ring` | `#0056b3` | `#66b2ff` |

**Rules that survive every theme:**

- Every state marker stays: `[!]`, line-through, uppercase, weight ramps, status dots. Colour is added on top of the marker, never instead of it.
- Focus-visible keeps the dashed outline treatment; only the hue becomes `ring`.
- Reverse video remains the hover/focus treatment; scanlines and `glow` are AS/400-only.
- Accent text must measure ≥4.5:1 on `screen`, `screen-soft` and `screen-deep`; borders/outlines ≥3:1; primary fill/foreground pairs ≥4.5:1. One derived variant per (theme, source colour) is shared across roles.

**Storage.** `user.theme` and `user.themeMode` (nullable user-preference columns; every read path NULL-falls-back to `as400` / `dark`). The SPA mirrors them in cookies `theme` / `theme-mode`; the inline bootstrap script reads the cookies before first paint; sign-in hydrates the cookie from the user record; sign-out leaves it in place.

**Measured accent matrix** (text on screen / screen-soft / screen-deep; primary shows its fill/foreground pair):

| Theme | destructive | warning | success | priority-low | primary fill |
|---|---|---|---|---|---|
| Classic light | 6.00 / 6.39 / 5.48 | 5.08 / 5.40 / 4.63 | 5.43 / 5.77 / 4.95 | 5.43 / 5.77 / 4.95 | 7.04 |
| Classic dark | 5.56 / 4.80 / 6.36 | 9.29 / 8.02 / 10.62 | 7.69 / 6.64 / 8.80 | 7.69 / 6.64 / 8.80 | 5.84 |
| Nord light | 5.06 / 5.34 / 4.56 | 5.09 / 5.38 / 4.59 | 5.06 / 5.35 / 4.56 | 5.06 / 5.35 / 4.56 | 4.55 |
| Nord dark | 5.32 / 4.56 / 6.60 | 6.44 / 5.52 / 8.00 | 5.32 / 4.56 / 6.60 | 5.32 / 4.56 / 6.60 | 6.24 |
| Gruvbox light | 7.60 / 7.83 / 6.86 | 5.04 / 5.19 / 4.55 | 5.09 / 5.24 / 4.60 | 5.04 / 5.20 / 4.55 | 6.00 |
| Gruvbox dark | 5.79 / 4.55 / 6.44 | 8.69 / 6.84 / 9.67 | 7.14 / 5.62 / 7.94 | 7.01 / 5.51 / 7.79 | 6.09 |
| Solarized light | 5.18 / 5.32 / 4.56 | 5.19 / 5.33 / 4.57 | 5.22 / 5.36 / 4.60 | 5.22 / 5.36 / 4.60 | 4.58 |
| Solarized dark | 5.28 / 4.57 / 6.08 | 5.28 / 4.57 / 6.09 | 5.27 / 4.56 / 6.07 | 5.27 / 4.56 / 6.07 | 4.55 |

Ring outlines clear 3:1 everywhere; the tightest pair is Nord light at 3.88:1 on `screen-deep`. `ink-faint` stays meta-only: it clears 4.5:1 on the page background in every theme, but may sit slightly below on recessed surfaces in some themes — never use it for prose.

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
| 20px | Wordmark, dialog title, calendar title (700, tracking `0.01–0.06em`) |
| 14px | Body base |
| 13px | Card title, list primary text (600) |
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
| Body, notes, task titles | as written | `0`–`0.005em` |
| Numeric meta (counts, stats) | as written | `0.03–0.05em` |

Never use sentence-case labels for controls. Never use italic or underline for emphasis — use `ink-bright`, weight, or a bracketed marker.

---

## Layout & density

### Frame

```
max-width: 1500px
topbar:   min-height 58px, padding 10px 20px, sticky (border-bottom line-strong)
main:     padding 12px 20px 20px
footer:   padding 7px 20px 14px, border-top line
```

`html { scroll-padding-top: 76px }` so anchors clear the sticky topbar.

### Surfaces

Three levels, each with a fixed role:

- `screen` — page, inputs, calendar cells
- `screen-deep` — topbar, column heads, dialog head/foot, recessed wells
- `screen-soft` — board columns, calendar panel, hover fill

Panels are `1px solid line-strong` on `screen-soft`, with `screen-deep` header strips. No panel is ever raised with a shadow.

### Spacing

| Context | Value |
|---|---|
| Control gaps, button groups | `4–8px` |
| Panel padding | `6–13px` (never above 13px) |
| Card padding | `6px 4px 7px` |
| Section gaps | `8–12px` |
| Page gutters | `20px`, `14px` at ≤760px, `10px` at ≤360px |

Density is the point: if a layout feels airy, it is wrong.

### Grid

- 4-column board: `repeat(4, minmax(0, 1fr))`, gap `8px`, column height `clamp(420px, calc(100vh - 274px), 780px)`.
- Calendar: 7-column grid, `min-width: 680px` inside a horizontal scroller, cells `min-height: 108px`.
- Dialog: `min(560px, calc(100vw - 28px))`, day dialog `520px`, max height `min(88vh, 800px)`.

### Breakpoints

| Width | Behaviour |
|---|---|
| ≤1180px | Search field narrows to 190px |
| ≤980px | Topbar wraps; board becomes a horizontal snap rail (`width: min(84vw, 340px)`, `scroll-snap: x mandatory`); calendar min-width 660px |
| ≤760px | Topbar becomes static; calendar stops scrolling; dialogs and toast go full-width; filter bar stacks; subtitle hidden |
| ≤620px | Topbar becomes a 3-column grid (search / theme / new); view switch spans a full row; calendar tasks collapse to a `[n]` count; `field-row` goes single column; footer stacks |
| ≤430px | New-task button becomes icon-only; empty states tighten; modal actions stack |
| ≤360px | Minimum paddings and chip sizes |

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
| `glow` | `0 0 8px oklch(0.903 0.176 150.1 / 0.28)` | Primary button, focused field, dialog, toast, drop target |
| `glow` (light) | `none` | Light mode emits nothing |

No `shadow-xs/sm/md/lg`. Nothing is lifted; things either emit or they don't.

---

## Motion

| Name | Effect | Timing |
|---|---|---|
| `cursor-blink` | Opacity 1 ↔ 0 | `1.06s steps(1, end) infinite` |
| toast | Opacity + `translateY(12px → 0)` | `140ms linear` |

That is the entire motion budget. No page transitions, no hover transitions on colour, no `animate-in` sets, no scale or fade-up entrances.

`prefers-reduced-motion: reduce` → animation and transition durations to `0.01ms`, blink disabled with the cursor held visible, scanlines hidden.

---

## Interaction states

### Reverse video

The one interaction pattern. Rest state is outlined and transparent; hover/focus inverts to solid.

| State | Fill | Text | Border |
|---|---|---|---|
| Rest | `transparent` | `ink` | `line-strong` |
| Hover | `ink` | `reverse-ink` | `ink` |
| Focus-visible | `ink` | `reverse-ink` | `ink` + dashed `reverse-ink` outline |
| Pressed (`aria-pressed="true"`) | `ink` | `reverse-ink`, weight 700 | `ink` |
| Active | — | — | `translateY(1px)` |
| Disabled | `transparent` | `ink-faint` | `line` |

Children inside a reversed surface must switch to `reverse-ink` explicitly (title, notes, pills, badges, dots). Notes may drop to `0.82` opacity inside reverse video; nothing else may.

### Focus

```
outline: 1px dashed currentColor;
outline-offset: 2px;   /* 1px on inputs, -2px inside dense rows */
```

Never a filled ring, never a glow alone, never `outline: none`. On a solid (reversed) surface the outline switches to `reverse-ink`.

### Drag & drop

- Idle: `cursor: grab`; active: `cursor: grabbing`.
- Dragged item: `opacity: 0.35`.
- Drop target panel: `outline: 1–2px solid ink-bright; outline-offset: -2px`, optionally `glow`.
- Insertion point: a 2px `ink-bright` rule above or below the row.

---

## Ornaments & copy

ASCII is the icon set for chrome. Use it consistently:

| Pattern | Where |
|---|---|
| `[ label ]` | Text buttons, toast actions, counters, priority pills |
| `01`–`04` | Column ordinals before column titles |
| `===>` | Search field lead-in |
| `[!]` | Error messages, invalid fields |
| `[n]` | Calendar day task count (compact/mobile) |
| `▮` (block) | Blinking cursor after the wordmark |

Rules:
- Uppercase, terse, machine-like copy in chrome: `NEW TASK`, `NO MATCHES`, `[ 3 ]`.
- No emoji, no exclamation marks, no "Oops", no exclamation-styled error copy.
- Numbers always tabular; counts always bracketed.
- Lucide icons are allowed only for genuine iconography (close, next/prev, theme), sized 14–16px, monochrome.

---

## Screen treatment

A static CRT scanline overlay: `repeating-linear-gradient` of a 1px rule every 4px, `rgba(0,0,0,0.16)` dark / `0.08` light, fixed full-viewport, `pointer-events: none`. Scanlines are part of the AS/400 theme only — the optional themes render without them (the overlay element stays gated off for their `data-theme` values).

Z-order is fixed and must not be reused:

| Layer | z-index |
|---|---|
| Sticky topbar | 30 |
| Scanline overlay | 70 |
| Toast | 80 |
| Dialogs | top layer (native `<dialog>`) |

Dialogs render above the scanlines by design — modal surfaces stay clean. Overlay is hidden under reduced motion and in print.

---

## Components

### Button

Base: `inline-flex`, `min-height 30px`, padding `5px 11px`, gap `6px`, `1px solid line-strong`, square, transparent, `11px/600`, tracking `0.08em`, uppercase.

| Variant | Rest | Hover |
|---|---|---|
| `default` | transparent, `ink` text | solid `ink`, `reverse-ink` text |
| `primary` | solid `primary`, `primary-foreground` text, weight 700, `glow` when emitted (AS/400: `ink` / `reverse-ink`) | transparent, `ink-bright` text, `ring` border |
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
- Hover: border `ink-dim`. Focus: border `ink-bright`, `1px dashed ink-bright` outline at offset 1, plus `glow`.
- Invalid: dashed `ink-bright` outline + `[!]` message — no red.
- Select: custom 5px square chevron (two 1.5px borders, rotated 45°), not the native arrow.
- Labels: `10.5px/600`, uppercase, `0.10em`, `ink-dim`; required mark `ink-bright`; hints `9.5px` `ink-faint`.

### Panel / Card

`screen-soft` fill, `1px line-strong`, square, no shadow. Optional header strip on `screen-deep` with a bottom `line-strong` border. Interactive cards use the reverse-video contract, not a lift.

### List row (task record)

Transparent, no outer border, `1px dashed line` bottom divider (last row: none). Hover/focus = reverse video. Done = `ink-dim` + 1px line-through, notes `ink-faint`. Meta is `11px`; title `13px/600`; notes clamped to 2 lines at `11px`.

### Priority pill

Bracketed `[ HIGH ]`, `11px`, uppercase. Priority is expressed by weight and ink, never hue: high = `ink-bright/700`, medium = `ink/600`, low = `ink-dim/400`.

### Dialog

Native `<dialog>` in the top layer. Card: square, `screen-soft`, `1px line-strong`, `glow`, `min(560px, calc(100vw - 28px))`, max height `min(88vh, 800px)`.

- Head and foot on `screen-deep` with `line-strong` rules.
- Eyebrow: reverse-video tag — solid `ink`, `reverse-ink` text, `10.5px/700`, uppercase.
- Title `20px/700` `ink-bright`; subtitle `10.5px` `ink-dim`.
- Backdrop: `rgba(0,4,1,0.74)` dark, `rgba(0,36,13,0.45)` light.
- Fields separated by `1px dashed line`, no gap-only grouping.

### Toast

Reverse-video bar, fixed bottom centre, `11px`, square, `1px` solid `ink`, `glow`, optional `[ ACTION ]` and `×`. Slides up 12px in 140ms linear. On ≤760px it spans the viewport width.

### Empty state

`1px dashed line-strong`, `screen-deep`, `10–11px` `ink-dim`, uppercase. No illustrations, no icons larger than 16px.

### Status dot

6×6 square, brightness encodes status: `ink-faint` (backlog) → `ink-dim` (todo) → `ink` (doing) → `ink-bright` (done). Inside reverse video it becomes `reverse-ink`.

---

## Accessibility

- Body text ≥ `4.5:1`; `ink-faint` (4.6:1) is for meta only.
- Focus is always visible, always dashed, and always switches to `reverse-ink` on solid fills.
- Every state signal has a non-colour carrier: `[!]`, label text, weight, or position.
- Hit targets: 24px minimum, 30–32px default.
- Keep the skip link, `sr-only` utility, `[hidden] { display: none !important }`, and generous `scroll-padding`.
- Honest semantics: native `<button>`, `<dialog>`, `aria-pressed` for toggles, `aria-invalid` for fields.
- Reduced motion removes the blink and the scanlines.

---

## Branding

- **Wordmark:** `ink-bright`, `20px/700`, tracking `0.06em`, optionally followed by a blinking block cursor (`0.52em × 0.95em`, `ink-bright`).
- **Mark:** 34×34 square, solid `ink` fill, `reverse-ink` glyph, `glow`. No radius, no gradient, no tile.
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

- Dark + AS/400 are the defaults: a small inline script in `index.html` reads the `theme` / `theme-mode` cookies and sets `<html data-theme="…" class="dark?">` before first paint. Runtime theme changes update the same attributes and rewrite the cookie. No theme library.
- Scanlines are a single `body::after` pseudo-element; never attach them per-panel.
- `tabular-nums` belongs on `body`, not on individual numbers.
- If a shadcn component's default radius, shadow, or sans font leaks through, override it at the token level rather than patching one instance.
