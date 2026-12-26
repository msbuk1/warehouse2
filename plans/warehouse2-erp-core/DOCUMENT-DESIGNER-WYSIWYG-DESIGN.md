# Document Designer WYSIWYG — design

**Status:** slice 1 merged to main (PR #3, merge commit e1b8ab7, 2026-12-26,
approved by Wizbit under Matt's authority). Slice 2 merged to main (PR #4, merge
commit 61c66df, 2026-12-26, approved by Wizbit under Matt's authority). Slice 3
merged to main (PR #5, merge commit 248f875, 2026-12-26, approved by Wizbit
under Matt's authority). Slice 4 addendum dated 2026-12-26 below (palette,
conditional visibility, colour); slices 5–6 designed at build-order level only;
each gets a dated addendum when its slice starts.
**Source brief:** `warehouse2-document-designer-wysiwyg.md` (2026-12-23, held by
Wizbit — not in repo; the agreed build order below is transcribed from the
slice-1 task brief of 2026-12-26). **Builds on:** feature 28 (block templates),
`plans/warehouse2-erp-core/features/28 - document designer.md`.

## Direction

True WYSIWYG: what you drag is what prints. The structured block model stays
as invisible scaffolding — pagination and row grouping depend on it — while
elements are placed freely within blocks. The PLD model is finished properly,
not replaced by a Crystal-style free-form canvas. One layout model, two
renderers (browser canvas/print, ReportLab PDF) must keep matching; embedded
open fonts only (Liberation Sans/Serif/Mono, metric-compatible with the
Helvetica/Times/Courier families ReportLab draws), no system fonts.

## Build order (one design-first PR per slice; Wizbit reviews, Matt merges)

1. **Slice 1 (this document):** canvas rendering of the existing block model
   at true page proportions (A4 for orders, label sizes for labels), zoom,
   rulers, margin guides. Read-only — the designer page becomes the document.
2. Selection + inspector wiring to the existing element settings
   (font/size/weight/colour/alignment/format/visibility).
3. Drag/resize/keyboard nudge (1 mm, Shift 0.1 mm) within blocks, snap-to-grid
   1 mm, alignment guides, undo/redo, duplicate.
4. Palette add-element (fields catalogue, text, image, table, totals, barcode,
   QR, rule) + conditional-visibility pick-list rules (declarative only, no
   expressions).
5. Live-data toggle on canvas: real record, pagination, page thumbnails,
   overflow warnings (truncation, narrow column, outside margin).
6. Template export/import single file, seeded gallery (invoice, delivery note,
   quote, statement, labels), golden-file fidelity tests (canvas vs browser
   print vs ReportLab PDF positions).

## Slice 1 — design

### Goals

- The CANVAS tab renders the template as an actual page at true mm
  proportions — not as structural block cards — with zoom, mm rulers and
  margin guides.
- The canvas shows the **draft layout being edited** (debounced resolve of
  unsaved changes), so it is live from the first slice; the existing PREVIEW
  tab keeps its saved-layout, sample/real-record role unchanged until slice 5
  moves live-data onto the canvas.
- Read-only: no selection, dragging or property editing on the canvas in this
  slice (slices 2–4). The existing structural editing stays available in a
  STRUCTURE view so nothing regresses.

### Non-goals (slice 1)

- No selection/inspector, no drag/resize, no palette, no pagination
  (single logical page; explicit page-break blocks render as markers, as the
  browser preview already does), no live-record selector on the canvas,
  no colour/font editing changes, no backend model or migration changes.

### 1. Structure view retained (no regression)

The CANVAS tab gains a view toggle, `DOCUMENT | STRUCTURE` (segmented
control, default **DOCUMENT** per "designer page becomes the document"):

- **DOCUMENT** — the new WYSIWYG canvas described below.
- **STRUCTURE** — the existing block-card zones, unchanged (add/move/columns,
  drag-to-reorder all keep working until slices 3–4 supersede them).

Test ids: `designer-view-document`, `designer-view-structure`. Existing e2e
helpers switch to STRUCTURE before structural assertions.

### 2. Draft-resolve endpoint (enables the live draft canvas)

There is no way to resolve an unsaved layout today (`GET
/templates/{id}/preview-data` resolves only the saved layout), and the single
formatter (`format_value`) lives in the backend, so the canvas must ask the
backend to resolve the draft rather than duplicating formatting in the
frontend.

```
POST /api/v1/documents/templates/{template_id}/resolve-preview
Permission: documents:design:edit        (read-only resolve; no write path,
                                          no audit, no ETag)
Body (strict):
  layout:  TemplateLayout                — the draft layout (required)
  page:    { width_mm, height_mm, margin_mm }   — draft page setup (optional;
                                          defaults to the template's saved page,
                                          same constraints as template create)
Response 200: ResolvedDocument           — same shape as preview-data
  page reflects the requested override; sample = true; template_version is
  the SAVED version (the canvas badges unsaved state itself).
```

Behaviour:

- Unknown template → 404 (shared `get_template`).
- Layout validated exactly like save: schema first (Pydantic strict model),
  then semantic `_validate_layout_or_raise` → 422 with the dotted layout path.
  The frontend already runs the mirrored client validation and stops calling
  the endpoint for invalid drafts, so the canvas shows its last valid render
  plus a "SHOWING LAST VALID LAYOUT" badge instead of flapping.
- Sample data only in this slice (`sample_data(document_type)`); `record_id`
  is deliberately deferred to slice 5, so party-scope and real-record paths
  (PO/putaway/package, SOA-deferred 422) are untouched here.
- The resolve runs against **this** template (the one being edited), applying
  the draft `layout` and `page` overrides; no activation/scope gating (same as
  today's preview-data for sample data).

### 3. Canvas geometry

- Unit conversion is the renderer's existing one: `MM_TO_PX = 96 / 25.4`,
  `PT_TO_PX = 96 / 72`. At zoom 100 % the page is true size on a 96 dpi
  display (A4 portrait = 794 × 1123 px; putaway label = 189 × 113 px).
- **Rendering:** the canvas reuses `DocumentRenderer` (`mode="preview"`) — the
  same component the print path and preview tab use — inside a scaled wrapper
  (`transform: scale(zoom)`, origin top-left), so there is still exactly one
  browser renderer. The wrapper div is sized `pageW × pageH × zoom` so
  scrollbars and rulers stay correct.
- **Zoom:** presets `FIT, 50, 75, 100, 125, 150, 200` (%), default **100**
  (true size). FIT measures the viewport and fits both axes
  (`min(viewportW/pageW, viewportH/pageH)`, capped at 1). Control test id
  `designer-zoom`. The canvas viewport scrolls when the page does not fit.
- **Rulers:** horizontal ruler above the page, vertical ruler left of it, in
  **millimetres** (unit label `MM`). Ticks: minor 1 mm, medium 5 mm, major
  10 mm with numeric label — minor/medium ticks are dropped when they would
  be closer than ~4 px apart (zoom-dependent). Ruler origin is the page
  origin; both rulers scale with zoom and stay aligned through the same
  layout grid (`[corner][hruler] / [vruler][page]`). Test ids
  `designer-ruler-h`, `designer-ruler-v`, `designer-ruler-corner`.
- **Margin guides:** a dashed rectangle inset by `margin_mm` inside the page
  (drawn inside the scaled wrapper, `pointer-events: none`), plus the margin
  value in the toolbar. Test id `designer-margin-guide`.
- Labels use their true page size (50 × 30 mm shelf, 102 × 152 mm shipping)
  because page dimensions come from the resolved document — no A4 assumption
  anywhere in the canvas code.

### 4. Data flow

- On draft change (`sections` / page setup state): debounce ~300 ms, then
  `POST …/resolve-preview` with the stripped draft layout
  (`stripDraftLayout`) and page override. TanStack Query mutation or a keyed
  query — implementation choice; result cached under
  `["documents", "canvas-resolve", templateId]`.
- Pending → keep showing the last render (no spinner flash). Error → keep the
  last render + badge; 422 detail joins the existing validation display.
- Sample-only badge ("SAMPLE DATA") stays visible on the canvas; the PREVIEW
  tab's sample/real control does not move yet (slice 5).

### 5. Embedded fonts (rule: no system fonts)

- Copy the four styles × three families from the distro's `fonts-liberation`
  package into `frontend/public/fonts/liberation/` together with its `OFL.txt`
  licence, and declare `@font-face` rules in `globals.css`.
- `FONT_STACKS` in `document-renderer.tsx` becomes
  `Liberation Sans / Liberation Serif / Liberation Mono` (no system fallback
  chain). This is the only renderer, so preview and print pages pick it up
  too — intentional: canvas, browser print and ReportLab must agree, and
  Liberation is metric-compatible with ReportLab's built-in
  Helvetica/Times/Courier.

### 6. Testing (affected-area policy)

- **Backend:** new tests in `app/tests/documents/test_documents.py` for the
  resolve-preview endpoint: draft layout is resolved unsaved (text/layout
  change visible), page override reflected in `page`, invalid layout → 422 with
  dotted path, unknown template → 404, missing permission → 403, `sample`
  true. No new rule IDs (presentation wiring, no business rule) — the PR
  checklist records Rule-ID tests as N/A with this reason. Local gates:
  `ruff check`, `ruff format --check`, `mypy app`, the documents test chunk.
- **Frontend:** `eslint`, `tsc --noEmit`, `vite build`; designer Playwright
  (`e2e/document-designer.spec.ts`): document view is default and shows the
  page at true size (±1 px at zoom 100), label template renders label size,
  zoom presets rescale, rulers and margin guide present and dimensionally
  correct, STRUCTURE toggle reaches the existing zones, a draft edit triggers
  `resolve-preview` and the canvas updates, Liberation font applied. Full
  suite runs in CI.
- **Screenshots** attached to the PR from a local Playwright run against the
  mocked API (committed under `docs/02-reviews/designer-wysiwyg-slice1/`).

### 7. Out of scope / flagged

- **Sales-acknowledgement real-data assembler gap (feature 28)** stays flagged;
  nothing in this slice wires it.
- `frontend/openapi.json` regeneration follows recent PR precedent (PR #1 did
  not regenerate); raised in the PR, not done silently.
- Backend model/migration changes: none (endpoint + service method only).

## Slice 2 — design (2026-12-26)

Selection + inspector wiring to the existing element settings. Frontend only:
no backend endpoint, schema, migration or model changes in this slice.

### Goals

- Click an element on the DOCUMENT canvas → that block becomes the selected
  block; the existing **BLOCK PROPERTIES** inspector (right-hand aside, already
  rendered outside the view/tab conditionals so it is visible in both views)
  shows its settings; editing there patches the draft and the canvas
  re-resolves live through the existing debounced `resolve-preview` flow.
- One selection state for the whole designer: the existing `selectedLocator`
  (`{ section, columnBid?, bid }`) drives STRUCTURE card highlight, DOCUMENT
  canvas highlight and the inspector — selecting anywhere selects everywhere.
- As-built settings wired (all exist in the model today): **font** family,
  **size** (pt), **weight** (bold/italic), **alignment** (align), **format**
  (field blocks + table columns via the existing table editor), and the
  field-label visibility toggle (`show_label`) — the model's only visibility
  control. Selection of a block with no settings (e.g. `page_break`) still
  works; the inspector shows whatever it shows today for that kind.

### Spec/code mismatch on the settings list (disclosed, decided 2026-12-26)

The build-order line lists `(font/size/weight/colour/alignment/format/visibility)`.
Two of those do not exist as element settings today:

- **colour** — nowhere in the documents feature (frontend schemas, backend
  `TemplateLayout`, browser renderer or ReportLab PDF all hardcode black).
  Adding it is a layout-model + both-renderers change and needs design
  approval; deliberately not assumed here.
- **block-level visibility** — no `visible` flag exists; conditional
  visibility pick-list rules are slice 4. The only visibility control in the
  model is `show_label`, which this slice wires.

Wiring covers the settings that exist; the gap is recorded here and in the
slice-2 PR disclosure rather than silently invented or silently dropped.

### Non-goals (slice 2)

- No drag/resize/nudge, snap, guides, undo/redo or duplicate (slice 3).
- No palette, no add/remove element from the canvas, no conditional-visibility
  rules (slice 4).
- No colour field, no `visible` flag, no backend changes of any kind.
- No pagination, live-record toggle or overflow warnings (slice 5).

### 1. Selection model

- State stays `selectedLocator` in `DesignerPage` — no second selection store.
- Canvas block click → `setSelectedLocator(locator)`; click on the page
  background (the sheet itself, i.e. anything that is not a block wrapper) or
  on the viewport padding → `setSelectedLocator(null)`. Block clicks
  `stopPropagation` so they never fall through to the background.
- Deselect-on-Esc is not added (the structure view does not do it today;
  parity over extras).

### 2. Path ↔ locator mapping (frontend-only, stale-safe)

- The backend `resolve()` maps each section's blocks 1:1 in order (no filter,
  no reorder; columns recurse the same way), so a resolved block's array
  position corresponds exactly to the draft array position — index paths are a
  sound identity without touching the API.
- The canvas renders the **last resolved** document, which can lag the draft
  by the ~300 ms debounce. To stay correct during that window,
  `DesignerPage` keeps the exact stripped layout snapshot it sent with the
  current resolve. Mapping on click:
  1. renderer reports `path = section : index` (and `: innerIndex` inside a
     column),
  2. snapshot → `bid` at that path (`_bid` was stripped from the wire copy but
     kept in the snapshot),
  3. `bid` → locator in the **live** draft (`findBlockLocator`);
  4. bid no longer present (block deleted since the snapshot) or path
     out of range → the click is ignored (selection unchanged).
- Column semantics: clicking the column wrapper selects the column block;
  clicking an inner wrapper sets `columnBid` + inner `bid`, mirroring the
  structure view's inner-card selection.

### 3. Renderer interaction layer (optional props — print untouched)

- `DocumentRenderer` gains one optional prop, e.g.
  `interaction?: { selectedPath?: string | null; onBlockClick(path: string): void }`.
  **Absent → byte-for-byte identical DOM to today** (no `data-block-path`, no
  handlers): the print page, PREVIEW tab and PO print path pass nothing, so
  every existing test that asserts on renderer markup keeps passing.
- Present (DOCUMENT canvas only): each block wrapper div carries
  `data-block-path` (`"pre_grid:2"`, `"document_header:1:0"`), a click
  handler, and `is-selected` when its path matches `selectedPath`.
- This keeps "exactly one browser renderer" (slice-1 rule): the interaction
  layer is props + wrapper attributes, not a second renderer.

### 4. Inspector wiring

- No new panel and no duplicated controls: canvas selection feeds the existing
  `renderProperties()` aside, which already patches the draft for
  `selectedLocator` (FontControls, FormatSelect, show_label, table editor,
  width/position — unchanged).
- Because edits flow through the existing patch → debounced resolve path, a
  size/weight/align/format change made from the inspector updates the canvas
  render live with no extra wiring.

### 5. Highlight and feedback

- Selected canvas block: visible outline (design-system accent, drawn with
  `box-shadow`/`outline` so layout never shifts), matching the structure
  card's `is-selected` treatment; hover shows a subtle 1 px hint that the
  element is clickable.
- Styling lives in the designer CSS (same file as `.designer-canvas-*`),
  tokens from `DESIGN.md` — no new dependencies.

### 6. Testing (affected-area policy)

- **Backend:** not touched — backend gates recorded as N/A with this reason in
  the PR checklist.
- **Frontend gates (local):** `eslint`, `tsc --noEmit`, `vite build`, then the
  designer Playwright spec (`e2e/document-designer.spec.ts`) plus the print
  spec coverage inside it (print page must still render with zero
  `data-block-path` attributes).
- **New Playwright cases (named for what they prove):**
  1. canvas click selects a block and the BLOCK PROPERTIES inspector shows
     that block's controls;
  2. inspector edit (size/weight/align) on a canvas-selected block triggers
     `resolve-preview` with the patched draft and the canvas re-renders;
  3. selection sync: structure selection is highlighted on the canvas after
     switching to DOCUMENT, and canvas selection is highlighted on the card;
  4. inner (column) block selects with `columnBid` and its edit leaves sibling
     blocks untouched;
  5. background click clears selection (inspector back to empty state);
  6. PREVIEW tab / print page emit no `data-block-path` (interaction layer
     absent outside the canvas);
  7. stale-snapshot guard: with `resolve-preview` delayed, a draft edit
     followed by a click on the old position does not select a wrong block;
  8. a second draft edit issued while the first resolve is still in flight
     is fetched after it settles and the canvas lands on the latest draft
     (regression guard for the stable-key `fetchQuery` in-flight reuse).
- **Screenshots** from a local Playwright run against the mocked API, under
  `docs/02-reviews/designer-wysiwyg-slice2/` (canvas with a selected element +
  inspector populated, structure↔document sync).

### 7. Out of scope / flagged (slice 2)

- Colour and block-level visibility as per the mismatch note above — need
  design approval before any slice picks them up.
- Sales-acknowledgement assembler gap stays flagged.
- No API change at all, so `frontend/openapi.json` is untouched by
  construction (not a precedent exception this time).


## Slice 3 — design (2026-12-26)

Drag / resize / keyboard nudge, snap-to-grid 1 mm, alignment guides,
undo/redo and duplicate on the DOCUMENT canvas. Frontend only: no backend
endpoint, schema, migration or model change in this slice — the wire layout
shape is untouched, so `resolve-preview` and save take exactly what they take
today.

### Goals

- **Move** a block on the canvas by dragging it, **resize** it by dragging an
  edge handle, **nudge** it with the arrow keys — all persisted through the
  existing draft → debounced `resolve-preview` flow, so the canvas re-renders
  live after each committed gesture.
- **Snap-to-grid 1 mm**: the drop indicator and the dragged resize edge snap
  to whole-millimetre page coordinates.
- **Alignment guides**: while moving/resizing, guides appear (and the gesture
  snaps) when an edge aligns with the page margins, the page centre, or a
  sibling block's edge, within 1 mm.
- **Undo/redo** over the whole draft (one history shared by canvas gestures
  and inspector edits), toolbar buttons plus keyboard.
- **Duplicate** the selected block in place (new `_bid`, selected copy).

### Spec/code mismatch on millimetre precision (disclosed, decided 2026-12-26)

The build-order line asks for "drag/resize/keyboard nudge (1 mm, Shift 0.1 mm)
within blocks, snap-to-grid 1 mm". The layout model cannot store that, and
slice 3 does not change it (no backend model change without design approval):

- A block carries `width_pct: int (5..100)` and `position: left|center|right`
  (`backend/app/domains/documents/schemas.py`); there is **no x/y offset**
  anywhere, and flow row-packing + columns do all placement.
- 1 mm of an A4 content width (190 mm) is ≈ 0.53 %, and 0.1 mm is ≈ 0.05 % —
  neither is representable as an integer percentage, and there is no vertical
  degree of freedom at all.

So, following the slice-2 precedent (wire what exists, disclose the rest —
never invent the missing model):

- **Move** = reorder / relocate the block *within its container* (row order,
  section, column), not a continuous millimetre translation. This is the only
  horizontal/vertical displacement the model can express.
- **Nudge** = one container position per arrow press (reusing the structure
  view's `moveBlock` / `moveInnerBlock` semantics). **Shift+Arrow performs the
  same step** — a 0.1 mm sub-step does not exist in the model.
- **Resize** = `width_pct` in whole percent. The dragged edge *snaps on screen*
  to the 1 mm page grid; the stored value is the nearest integer percent,
  clamped 5–100.
- The **1 mm snap and guides are therefore honest screen geometry** (mm
  coordinates on the page), while the persisted result is quantised to the
  model's precision.

A true millimetre placement model (optional `x_mm` / `y_mm` Decimal-string
fields per block, honoured by both renderers) is **proposed here for Wizbit's
ruling** and deliberately not built in this slice.

### Non-goals (slice 3)

- No palette / add / remove element from the canvas (slice 4), no
  conditional-visibility rules (slice 4).
- No colour field, no `visible` flag, no mm placement model, no backend
  changes of any kind.
- No pagination, live-record toggle or overflow warnings (slice 5).
- No export/import or golden-file fidelity tests (slice 6).

### 1. Move (pointer drag)

- Gestures are **pointer events** (`pointerdown` / `pointermove` / `pointerup`
  with `setPointerCapture`), not HTML5 drag-and-drop: the page sits inside a
  CSS `transform: scale(zoom)` wrapper, where native DnD coordinates and drag
  images are unreliable. The STRUCTURE view's native DnD is untouched.
- A drag starts after the pointer moves **> 4 px** from `pointerdown`; below
  that the gesture is a click and selection behaves exactly as in slice 2.
- Hit-testing uses `document.elementFromPoint` (client coordinates, immune to
  the zoom scale) against the rendered wrappers: `[data-block-path]` for the
  block under the pointer, `[data-doc-section]` for its section. The dragged
  block is identified through the slice-2 path → snapshot `bid` → live-draft
  locator mapping, so a stale render can never move the wrong block.
- **Drop semantics** (deliberately simpler than the structure view's
  beside-fitting): pointer over a sibling wrapper → insert **before** it (left
  quarter) or **after** it (right quarter); over a column's middle → append
  inside the column; over section background → append to that section. Block
  `width_pct` and `position` **travel with the block unchanged** (same rule as
  `moveBlockIntoFollowingColumn`); canvas drops never split or rescale widths —
  beside-fitting stays a STRUCTURE-view feature.
- During the gesture the canvas draws a **ghost outline** of the dragged
  block and a **drop indicator line** snapped to the 1 mm page grid; the draft
  is patched **once on `pointerup`**, so one gesture = one history entry and
  one debounced resolve.

### 2. Resize

- The selected block renders a **right-edge handle** (canvas-only overlay —
  `DocumentRenderer` markup outside the canvas is unchanged, so print and
  PREVIEW stay byte-for-byte as today).
- Dragging computes the new width in millimetres from the pointer position,
  snaps the right edge to the nearest 1 mm page grid line, converts to a
  percent of the block's **container** width (page content width, or the column
  width for inner blocks) and stores the nearest integer in 5–100.
- Committed on `pointerup` (one history entry, one resolve). Width also stays
  editable through the existing inspector `WidthControls`.

### 3. Keyboard nudge

- With a block selected on the canvas: **ArrowLeft / ArrowRight** move it one
  position earlier/later in its container list (section list, or column inner
  list — visual left/right within a row, next/previous row at the ends);
  **ArrowUp / ArrowDown** do the same. All four reuse `moveBlock` /
  `moveInnerBlock`, the same functions the structure view's move controls use.
- **Shift** adds no finer step (see mismatch note). Keys are ignored while
  focus is in an input/textarea/select or contenteditable, and when the canvas
  view is not the active one.

### 4. Snap-to-grid and alignment guides

- One millimetre on the page = `MM_TO_PX` × zoom screen px; snap points are
  integer page-millimetre coordinates.
- Alignment targets while moving/resizing: page left/right **margin** lines,
  page **centre**, and every other rendered block's left/right edge in the same
  document. Within 1 mm the gesture snaps to the target and draws a guide.
- Guides render inside the scaled wrapper with `pointer-events: none`, test id
  `designer-canvas-guide` (`.is-snapped` for the emphasised variant, matching
  the structure view's guide treatment).

### 5. Undo / redo

- One history for the designer draft: `past: DraftSections[]` /
  `future: DraftSections[]`, capped (100 entries). Every mutating path pushes
  the previous draft first — canvas gestures (move, resize, nudge, duplicate)
  **and** inspector edits — so Ctrl+Z works across both.
- **Coalescing:** consecutive pushes from the same source within 600 ms keep
  the oldest "before" state (typing in the inspector or holding an arrow key
  does not flood the stack).
- Controls: toolbar buttons in the canvas toolbar (`designer-undo`,
  `designer-redo`, disabled when the stack is empty) plus **Ctrl/Cmd+Z** and
  **Ctrl/Cmd+Shift+Z** (Ctrl+Y as an alias). Keys are ignored when focus is in
  a text field (the browser's own undo owns that context).
- After undo/redo the selection is kept if its `bid` still exists, otherwise
  cleared; the debounced resolve re-renders as for any other draft change.

### 6. Duplicate

- Duplicates the selected block: deep clone (columns included) with fresh
  `_bid`s, inserted **immediately after** the original in the same container,
  selection moves to the copy, one history entry.
- Controls: **DUPLICATE** button in the inspector's block actions area
  (`designer-duplicate-block`) and **Ctrl/Cmd+D** (ignored while typing).
- Guard: a required grid table (`isRequiredGridTable`) is **not** duplicable —
  the model allows exactly one lines/charges table per grid document, so the
  action is disabled/ignored for it, mirroring the delete guard.

### 7. Renderer and interaction layer

- `DocumentRenderer` gains **no new responsibilities**: slice 3's affordances
  (ghost, drop indicator, guides, resize handle, hover affordance) live in
  `DesignerCanvas` as overlays inside the scaled wrapper, positioned from the
  rendered wrappers' geometry. The slice-2 `interaction` prop is unchanged, so
  **absent-interaction DOM stays byte-for-byte identical** to today (print,
  PREVIEW, PO print path).
- `DesignerCanvas` gains the gesture callbacks it cannot compute itself (draft
  mutations live in `DesignerPage`); `DesignerPage` reuses its existing
  helpers (`patchLocatedBlock`, `moveBlock`, `moveInnerBlock`,
  `findBlockLocator`, `bidAtCanvasPath`).

### 8. Testing (affected-area policy)

- **Backend:** not touched — backend gates recorded as N/A with this reason in
  the PR checklist.
- **Frontend gates (local):** `eslint`, `tsc --noEmit`, `vite build`, then the
  designer Playwright spec (`e2e/document-designer.spec.ts`) plus the print
  coverage inside it (print page must still emit zero `data-block-path`
  attributes and no slice-3 overlays).
- **New Playwright cases (named for what they prove):**
  1. drag a block after its sibling on the canvas → draft reordered,
     `resolve-preview` fired, canvas re-renders;
  2. resize via the handle → `width_pct` snapped to the 1 mm grid and persisted
     in the saved layout;
  3. arrow-key nudge moves the block one position (and Shift does the same);
  4. alignment guide appears when a dragged edge lines up with the margin
     (test id `designer-canvas-guide`);
  5. undo restores the pre-drag draft and redo reapplies it (buttons + keys);
  6. duplicate inserts a fresh-bid copy after the original and selects it;
     the required lines table cannot be duplicated;
  7. inspector edits are covered by the same undo history;
  8. PREVIEW tab / print page emit no handles, guides or `data-block-path`
     (interaction layer absent outside the canvas).
- **Screenshots** from a local Playwright run against the mocked API, under
  `docs/02-reviews/designer-wysiwyg-slice3/` (canvas mid-drag with guides,
  selected block with resize handle, undo toolbar state).

### 9. Out of scope / flagged (slice 3)

- **Millimetre placement model** (`x_mm`/`y_mm` + both renderers) — proposed
  above, needs Wizbit's design approval before any slice builds it. Until then
  nudge/resize precision is bounded by `width_pct` as disclosed.
- Colour and block-level visibility gaps from slice 2 remain open (slice 4+ at
  the earliest, with design approval).
- Sales-acknowledgement assembler gap stays flagged.
- No API change, so `frontend/openapi.json` is untouched by construction.


## Slice 4 — design (2026-12-26)

Palette add-element, conditional-visibility pick-list rules, and Matt's
2026-12-26 colour amendment. This slice touches the layout model for the first
time since the column work (DOC-22..24): colour, two new block types and the
visibility rule are backend schema + both renderers changes. The layout is
stored as JSONB, so **no Alembic migration is needed** — optional fields with
defaults validate old layouts unchanged.

### Authorised model changes (and what is not)

- **Colour** — authorised by Matt's 2026-12-26 amendment: layout-model colour
  field + both renderers (browser print, ReportLab) + inspector colour picker +
  golden tests. Minimal and backwards-compatible: existing templates render
  unchanged, default black.
- **Palette element types** — the agreed build order (task brief, WYSIWYG spec)
  names `fields catalogue, text, image, table, totals, barcode, QR, rule` for
  slice 4. `field/text/table/totals/barcode` exist; **`image` maps to the
  existing single company-logo block** (feature 28 explicitly defers multiple
  images per template — no new image-upload machinery); **`qr` and `rule` are
  new block types** built here (see §1). Feature 28's "Deferred" list says
  "QR codes -> deferred (barcodes are Code128 only in v1)"; the later WYSIWYG
  build order schedules QR for slice 4, which lifts that deferral — recorded
  here and in the PR for Wizbit to confirm the supersession.
- **Conditional visibility** — the agreed build order lists it for slice 4;
  it is a new layout-model field plus a server-side business rule (DOC-25
  below). Declarative pick-list only, no expression language.
- **NOT authorised: `x_mm`/`y_mm`** — still escalated to Matt from slice 3;
  this slice does not design against it.

### Non-goals (slice 4)

- No `x_mm`/`y_mm` placement model (escalated), no pagination/live-data/
  overflow warnings (slice 5), no export/import, gallery or golden-file
  fidelity suite (slice 6), no SMTP.
- No expression-based conditions, no client-side rule engine, no rule editing
  on the STRUCTURE cards beyond what the inspector already shares.
- No image upload/asset library (palette IMAGE = the company logo block).
- No colour on QR modules or barcode bars (scan/print reliability — both stay
  black; colour applies to text and to rule lines).

### 1. New block types: `qr` and `rule`

```
QrBlock(_PositionedBlock):   type="qr", field (barcode-capable text, same
                             rule as barcode/DOC-03), no font fields.
RuleBlock(_PositionedBlock): type="rule", colour (see §4), no font fields;
                             fixed 0.5 mm line (no thickness field in this
                             slice — deliberate minimal scope).
```

- Both join the top-level `Block` union and the `InnerBlock` union (columns may
  hold them; page header/footer accept them — they are "simple blocks", so the
  existing table/totals/page_break bans are untouched). `grid` for order
  documents still offers only `table`.
- **QR is encoded once, at resolve time**, keeping "one layout model, two
  renderers": `resolve()` runs reportlab's bundled `qrencoder` (QRCode, EC
  level L) over the field value and emits the module matrix as a list of
  `"0"/"1"` strings (`"matrix"`) alongside the raw `value`. The browser draws
  the matrix as SVG rects (quiet zone 4 modules, `shape-rendering:
  crispEdges`); ReportLab draws the same matrix as filled rects on a square
  flowable sized to the block's `width_pct` share. No second encoder anywhere,
  so canvas and PDF cannot disagree. Empty value -> resolved matrix `[]`;
  preview shows `[ NO QR VALUE ]`, print draws nothing (barcode precedent).
- **Rule** resolves to `{kind: "rule", colour, width_pct, position}`; browser
  draws a `border-top: 0.5mm solid <colour>` divider, ReportLab a 0.5 mm
  stroked line of the same colour at the block's row width.

### 2. Palette (canvas add-element)

- A palette strip in the DOCUMENT view bar (test id `designer-palette`) with
  one button per build-order element: `FIELD, TEXT, IMAGE, TABLE, TOTALS,
  BARCODE, QR, RULE` (test ids `designer-palette-<type>`; IMAGE targets the
  `logo` block). `SPACER`, `PAGE BREAK` and `COLUMN` keep their existing
  STRUCTURE-view paths — the palette carries exactly the brief's list.
- Clicking a palette button opens the existing add-block `Dialog` in a
  single-type mode: a **SECTION select** (default = the selected block's
  section when the type is allowed there, else the first allowed section in
  SECTION_ORDER) plus `[ ADD ELEMENT ]` / `[ CANCEL ]`. Insert appends to the
  end of the chosen section through the existing `addBlock` path — one history
  entry, one debounced resolve, selection moves to the new block.
- The dialog keeps the existing guards: a second lines table in `grid` stays
  disabled with its reason; `allowedBlockTypesFor` gains `qr` and `rule` and
  stays the single source of section legality (mirrors the backend rules).
- STRUCTURE view is untouched: its zone add buttons keep today's type-list
  dialog, now listing `qr`/`rule` too.

### 3. Conditional-visibility pick-list rules (DOC-25)

Model (backend + mirrored zod, `extra=forbid` on both sides):

```
VisibleWhen:  field: str        — catalogue key, header/page scope only
              op: "is_set" | "is_not_set" | "equals" | "not_equals"
              value: str|null   — required for equals/not_equals, ignored
                                  (null) for the set ops
visible_when: VisibleWhen|null  — optional on every positioned block plus
                                  spacer (page_break excluded: it has no
                                  layout presence; table columns are not
                                  standalone blocks); hiding a column hides
                                  its subtree
```

- **Validation** (save-time, dotted path like every other semantic check):
  unknown field -> 422 `sections.<s>[i].visible_when.field`; a lines/charges
  field -> 422 (scope must be header/page, same rule as a field block);
  `equals`/`not_equals` without a non-empty `value` -> 422
  `sections.<s>[i].visible_when.value`. No expression strings exist anywhere in
  the model — the four operators are the whole language.
- **Evaluation is server-side, in `resolve()`** (single implementation, both
  renderers consume the result): against the assembled flat fields — raw,
  unformatted value stringified for `equals`/`not_equals`, `None`/`""` count as
  unset. A failing rule sets `"visible": false` on the **resolved** block; the
  key is omitted when visible, so legacy resolved documents are byte-identical.
  Evaluation runs for sample and real data alike, at every resolve entry point
  (preview-data, resolve-preview, PDF generation).
- **Renderers**: both renderers and the row-grouping helpers skip blocks with
  `visible === false` entirely — not rendered, not counted for row widths — so
  canvas, browser print and ReportLab agree exactly (WYSIWYG preserved for the
  visible layout).
- **Canvas affordance**: the STRUCTURE view already shows every draft block
  (it renders the draft, not the resolved document), so hidden blocks remain
  fully editable there. On the DOCUMENT canvas only (`interaction` prop
  present), each section renders its hidden blocks as compact dashed chips
  absolutely positioned at the section's top-right (zero flow impact), test id
  `designer-hidden-chip`, click-to-select through the existing path -> bid
  mapping (paths stay index-stable because resolve never filters the array).
  Absent the interaction prop no chip exists -> print/PREVIEW DOM unchanged.

### 4. Colour (Matt's amendment)

- Model: optional `colour: str = "#000000"` (`pattern ^#[0-9a-fA-F]{6}$`) on
  `_FontFields` (text, field, totals, barcode human-readable, table columns)
  and on `RuleBlock`. Key name `colour` (UK spelling, matches the amendment and
  UI copy). QR modules and barcode bars stay black (disclosed above).
- **Wire discipline**: `resolve()` emits `colour` only when it differs from
  `#000000`, and `visible` only when `false` — an unmodified template resolves
  to byte-for-byte the same JSON as today, which is what keeps every existing
  renderer assertion honest.
- **Browser renderer**: `fontStyle()` adds `color: block.colour` when present;
  the rule block draws its border in `block.colour`.
- **ReportLab**: `_style()` passes `textColor=HexColor(colour)` (default
  black when absent); the rule line strokes the same hex. One hex string in,
  two renderers out — the hex IS the cross-renderer contract.
- **Inspector**: a native colour input in `FontControls` (label `COLOUR`,
  id `<prefix>-colour`, default shown `#000000`) covering text/field/totals/
  barcode; a colour input per column row in the table editor; a colour input
  in the rule-block properties. Patches flow through the existing draft ->
  debounced resolve path, so the canvas recolours live and undo/redo covers it.
- **Golden tests for colour** (amendment wording, scoped honestly): a backend
  test renders a coloured layout and asserts the decompressed PDF content
  stream carries the exact RGB fill operators for the picked hex (and none for
  a default-black layout); a Playwright test asserts the canvas/print computed
  `color` equals the same hex end to end (picker -> resolve request -> render).
  The full canvas-vs-print-vs-PDF positional golden suite stays slice 6.

### 5. Renderer and interaction layer

- `DocumentRenderer` changes are additive and gated: hidden-block skipping and
  chips depend only on the `visible` key / `interaction` prop; QR and rule are
  new `kind` branches. Templates without the new keys produce unchanged DOM,
  so print, PREVIEW and the PO print path keep their byte-for-byte guarantee
  (existing tests assert this and must keep passing).
- `DocumentRenderer` still owns no designer state: palette, colour and
  visibility edits are draft patches in `DesignerPage` through the existing
  `patchBlock` / history / resolve flow.

### 6. Testing (affected-area policy)

- **Backend (local gates: `ruff check`, `ruff format --check`, `mypy app`,
  documents chunk via `scripts/test_affected.py`):**
  - **DOC-25 rule-ID tests** (new business rule, server-side evaluation):
    `test_DOC_25_visible_when_ops_evaluate_against_sample_data` (all four ops,
    unset handling), `test_DOC_25_visible_when_validation_rejects_field_scope_
    and_missing_value` (422 dotted paths: unknown field, out-of-scope field,
    missing `value`), `test_DOC_25_visible_when_
    hidden_block_omitted_from_resolved_and_pdf` (resolved `visible:false`,
    PDF content stream lacks the hidden text, visible sibling present),
    `test_DOC_25_visible_when_column_hides_subtree`.
  - Colour: schema default/pattern + legacy layout without the key, resolved
    colour emitted only when non-default, PDF content-stream RGB golden test,
    rule line colour in PDF.
  - QR/rule: schema acceptance + page-section/column placement, resolve emits
    matrix/colour shape, QR matrix round-trips to the PDF (rect ops present),
    rule draws a line, empty QR value behaves like empty barcode.
  - No permission/catalogue-version change (same `documents:design:edit`), no
    migration (JSONB) — recorded as N/A in the checklist.
- **Frontend gates (local):** `eslint`, `tsc --noEmit`, `vite build`, then the
  designer Playwright spec. New cases (named for what they prove):
  1. palette adds a field element into the chosen section (draft patched,
     resolve-preview fired, canvas re-renders, block selected);
  2. palette IMAGE inserts a logo block; QR and RULE palette entries insert and
     render on the canvas (QR from the resolved matrix, rule divider);
  3. colour picker on a selected text block patches `colour` into the
     resolve-preview request and the canvas recomputes the colour (golden
     colour test);
  4. visibility rule pick-lists (field/op/value) patch `visible_when`; with a
     failing sample-data rule the block leaves the canvas flow, the hidden chip
     appears (`designer-hidden-chip`) and clicking it reselects the block;
  5. a passing rule renders the block normally;
  6. PREVIEW/print emit no chips and no `data-block-path` (interaction layer
     absent outside the canvas) — regression guard for the byte-for-byte rule;
  7. structure view still lists and edits a block hidden on the canvas.
- **Screenshots** from a local Playwright run against the mocked API, under
  `docs/02-reviews/designer-wysiwyg-slice4/` (palette open with element list,
  coloured element on canvas, visibility rule in inspector + hidden chip).
- The e2e mock's `resolveBlock` mirror gains the same `colour`/`visible`/
  `matrix` shapes (deterministic stand-in matrix — the mock is not a QR
  encoder; QR correctness is proven by the backend tests).

### 7. Out of scope / flagged (slice 4)

- **`x_mm`/`y_mm` placement model** — still with Matt for a ruling; not built,
  not designed against.
- **Feature 28 "Deferred" vs build order on QR** — build order schedules QR in
  slice 4; the spec's deferral line is superseded in practice. Flagged for
  Wizbit's confirmation; the feature-28 spec acceptance criteria gain a slice-4
  line either way.
- **Colour is presentation only** — no rule ID (same call as slices 1-3);
  DOC-25 covers conditional visibility only. DOC-01's block-type list in the
  feature spec gains `qr`/`rule` via the acceptance-criteria line (precedent:
  DOC-18..24 lived in acceptance criteria + test sections, not in the
  canonical DOC-01..07 table).
- `frontend/openapi.json`: backend Pydantic schemas change (new block types,
  optional fields), so the generated client is stale after this PR — following
  PR-1 precedent it is **not** regenerated silently; raised in the PR body.
- Sales-acknowledgement assembler gap stays flagged.
- Slices 5-6 (live data, export/gallery, golden-file fidelity) untouched.
