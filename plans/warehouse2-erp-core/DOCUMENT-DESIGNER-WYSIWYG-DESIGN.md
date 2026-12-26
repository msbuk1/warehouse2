# Document Designer WYSIWYG — design

**Status:** slice 1 merged to main (PR #3, merge commit e1b8ab7, 2026-12-26,
approved by Wizbit under Matt's authority). Slice 2 addendum dated 2026-12-26
below; slices 3–6 designed at build-order level only; each gets a dated
addendum when its slice starts.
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
