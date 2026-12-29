import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/client";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { locationsQueryOptions } from "@/features/master-data/queries";
import { purchaseOrdersQueryOptions } from "@/features/purchasing/queries";
import {
  activateTemplate,
  apiErrorMessage,
  deactivateTemplate,
  getTemplate,
  resolveDraftPreview,
  setDefaultTemplate,
  updateTemplate,
} from "./api";
import {
  ALIGNS,
  allowedBlockTypesFor,
  BLOCK_TYPE_LABELS,
  CUSTOM_PAGE_PRESET,
  DOCUMENT_TYPE_LABELS,
  FONT_FAMILIES,
  FONT_FAMILY_LABELS,
  FORMAT_LABELS,
  isLabelDocumentType,
  isOrderDocumentType,
  MARGIN_PRESETS,
  PAGE_PRESETS,
  PALETTE_LABELS,
  PALETTE_TYPES,
  POSITIONS,
  SECTION_LABELS,
  SECTION_ORDER,
  sectionName,
  WIDTH_PRESETS,
} from "./constants";
import { DesignerCanvas, type CanvasDropTarget } from "./designer-canvas";
import { DocumentRenderer } from "./document-renderer";
import {
  canvasResolveQueryOptions,
  fieldCatalogueQueryOptions,
  invalidateDocumentQueries,
  previewDataQueryOptions,
  templateQueryOptions,
  documentKeys,
  type CanvasResolvePayload,
} from "./queries";
import {
  blockSummary,
  defaultBlockFor,
  decimalString,
  newColumnBlock,
  normaliseLayout,
  stripDraftLayout,
  templateLayoutSchema,
  validateLayout,
  type Block,
  type BlockType,
  type ColumnBlock,
  type DocumentType,
  type DraftBlock,
  type DraftInnerBlock,
  type FieldCatalogueEntry,
  type FontFields,
  type InnerBlock,
  type LayoutSection,
  type ResolvedDocument,
  type TableBlock,
  type TableColumn,
  type VisibleWhen,
} from "./schemas";
import { t } from "@/lib/labels";
import { codeLabel } from "@/lib/wording";

function nextBid(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === "function") {
    return `block-${cryptoObject.randomUUID()}`;
  }
  return `block-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

type DraftSections = Record<LayoutSection, DraftBlock[]>;

function withBids(sections: Record<LayoutSection, Block[]>): DraftSections {
  const out = {} as DraftSections;
  for (const section of SECTION_ORDER) {
    out[section] = (sections[section] ?? []).map((block) => {
      if (block.type === "column") {
        return {
          ...block,
          blocks: block.blocks.map((inner) => ({ ...inner, _bid: nextBid() })),
          _bid: nextBid(),
        } as DraftBlock;
      }
      return { ...block, _bid: nextBid() } as DraftBlock;
    });
  }
  return out;
}

/**
 * Where a dragged block will land. `index` is the flat insertion index in
 * the destination container. On a beside drop, `beside`/`targetBid` record
 * the block it lands beside (index = that block's index for "before",
 * index+1 for "after"); beside is the ONLY drop mode allowed to fit the
 * dragged block's width_pct / reset isolated positions (see dropBlockAt).
 */
type InsertTarget =
  | {
      kind: "section";
      section: LayoutSection;
      index: number;
      beside?: "before" | "after";
      targetBid?: string;
    }
  | {
      kind: "column";
      columnBid: string;
      index: number;
      beside?: "before" | "after";
      targetBid?: string;
    };

/**
 * Exact location of a block: its section, its parent column (when nested
 * inside a column), and its bid. Selection, property patching/removal and
 * the selected highlight all match on the whole locator — never on a
 * global bid scan — so two blocks can never be edited/highlighted together.
 * Bids are UUIDs (see nextBid), so drag-source searches by bid are safe.
 */
interface BlockLocator {
  section: LayoutSection;
  columnBid?: string;
  bid: string;
}

function locatorsEqual(
  a: BlockLocator | null | undefined,
  b: BlockLocator,
): boolean {
  return (
    a !== null &&
    a !== undefined &&
    a.section === b.section &&
    a.columnBid === b.columnBid &&
    a.bid === b.bid
  );
}

function findBlockLocator(
  sections: DraftSections,
  bid: string,
): BlockLocator | null {
  for (const section of SECTION_ORDER) {
    for (const block of sections[section]) {
      if (block._bid === bid) {
        return { section, bid };
      }
      if (block.type === "column" && block._bid) {
        const inner = innerBlocksOf(block).find((candidate) => candidate._bid === bid);
        if (inner) {
          return { section, columnBid: block._bid, bid };
        }
      }
    }
  }
  return null;
}

function blockAtLocator(
  sections: DraftSections,
  locator: BlockLocator,
): DraftBlock | null {
  if (locator.columnBid) {
    const column = sections[locator.section].find(
      (block) => block.type === "column" && block._bid === locator.columnBid,
    );
    if (!column) {
      return null;
    }
    return (
      (innerBlocksOf(column).find((inner) => inner._bid === locator.bid) as
        | DraftBlock
        | undefined) ?? null
    );
  }
  return (
    (sections[locator.section].find((block) => block._bid === locator.bid) as
      | DraftBlock
      | undefined) ?? null
  );
}

function indexOfLocator(sections: DraftSections, locator: BlockLocator): number {
  if (locator.columnBid) {
    const column = sections[locator.section].find(
      (block) => block.type === "column" && block._bid === locator.columnBid,
    );
    if (!column) {
      return -1;
    }
    return innerBlocksOf(column).findIndex((inner) => inner._bid === locator.bid);
  }
  return sections[locator.section].findIndex((block) => block._bid === locator.bid);
}

function cloneSections(sections: DraftSections): DraftSections {
  return JSON.parse(JSON.stringify(sections)) as DraftSections;
}

function nowMs(): number {
  return Date.now();
}

/**
 * Slice 2 canvas path <-> locator mapping. The renderer identity path is
 * `section:index` or `section:index:innerIndex` for a block inside a column.
 * The backend resolve keeps block order 1:1, so the path indexes into the
 * snapshot of the draft that produced the currently rendered document.
 */
function bidAtCanvasPath(snapshot: DraftSections, path: string): string | null {
  const parts = path.split(":");
  if (parts.length !== 2 && parts.length !== 3) {
    return null;
  }
  const [sectionPart, indexPart, innerPart] = parts;
  if (!sectionPart || !indexPart) {
    return null;
  }
  const section = SECTION_ORDER.find((candidate) => candidate === sectionPart);
  if (!section || !/^\d+$/.test(indexPart)) {
    return null;
  }
  const blocks = snapshot[section];
  const index = Number(indexPart);
  const block = blocks[index];
  if (!block) {
    return null;
  }
  if (parts.length === 2) {
    return block._bid ?? null;
  }
  if (!innerPart || !/^\d+$/.test(innerPart) || block.type !== "column") {
    return null;
  }
  const inner = innerBlocksOf(block)[Number(innerPart)];
  return inner?._bid ?? null;
}

function canvasPathForLocator(
  snapshot: DraftSections,
  locator: BlockLocator,
): string | null {
  const blocks = snapshot[locator.section];
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (!block) {
      continue;
    }
    if (locator.columnBid) {
      if (block.type === "column" && block._bid === locator.columnBid) {
        const innerIndex = innerBlocksOf(block).findIndex(
          (inner) => inner._bid === locator.bid,
        );
        return innerIndex >= 0 ? `${locator.section}:${index}:${innerIndex}` : null;
      }
      continue;
    }
    if (block._bid === locator.bid) {
      return `${locator.section}:${index}`;
    }
  }
  return null;
}

function innerBlocksOf(block: DraftBlock): DraftInnerBlock[] {
  return block.type === "column" ? (block.blocks as DraftInnerBlock[]) : [];
}

function isRequiredGridTable(section: LayoutSection, block: Block, documentType: DocumentType) {
  return (
    isOrderDocumentType(documentType) &&
    section === "grid" &&
    block.type === "table" &&
    block.source === "lines"
  );
}

function draftBlockWidth(block: DraftBlock): number {
  return "width_pct" in block ? block.width_pct : 100;
}

function draftBlockPosition(block: DraftBlock): string {
  return "position" in block ? block.position : "left";
}

/**
 * Canvas grouping mirrors both document renderers: blocks group by
 * cumulative width_pct <= 100, except a center/right block is isolated in
 * its own row. Position places the block in its row; Align positions content
 * inside it.
 */
function groupDraftBlocks(blocks: DraftBlock[]): DraftBlock[][] {
  const rows: DraftBlock[][] = [];
  let current: DraftBlock[] = [];
  let used = 0;
  for (const block of blocks) {
    if (block.type === "page_break") {
      if (current.length > 0) {
        rows.push(current);
        current = [];
        used = 0;
      }
      rows.push([block]);
      continue;
    }
    const position = draftBlockPosition(block);
    if (position === "center" || position === "right") {
      if (current.length > 0) {
        rows.push(current);
        current = [];
        used = 0;
      }
      rows.push([block]);
      continue;
    }
    const width = draftBlockWidth(block);
    if (current.length > 0 && used + width > 100) {
      rows.push(current);
      current = [];
      used = 0;
    }
    current.push(block);
    used += width;
  }
  if (current.length > 0) {
    rows.push(current);
  }
  return rows;
}

function draftSoloMarginLeft(block: DraftBlock, row: DraftBlock[]): string | undefined {
  if (row.length !== 1) {
    return undefined;
  }
  const width = draftBlockWidth(block);
  const position = draftBlockPosition(block);
  if (position === "center") {
    return `calc((100% - ${width}%)/2)`;
  }
  if (position === "right") {
    return `calc(100% - ${width}%)`;
  }
  return undefined;
}

/** Gap between canvas row items (matches the inline `gap: 6px` row style). */
const ROW_GAP_PX = 6;

/**
 * Wrapper style for one canvas row item. groupDraftBlocks packs a row so
 * widths sum to <= 100%, but the row's 6px gaps come on top of those
 * percentages: with `width: X%` + `flexShrink: 0` a 40/20/40 row totals
 * 100% + 12px and the last item clips off the sheet. Deducting each item's
 * share of the gaps — (n-1)/n * 6px — makes bases + gaps exactly the
 * summed percentages, so a <=100% row always fits on one line.
 * (Document renderer rows have no gap and stay unchanged.)
 */
function draftRowWrapperStyle(block: DraftBlock, row: DraftBlock[]): CSSProperties {
  const width = draftBlockWidth(block);
  const count = row.length;
  const gapShare = count > 1 ? ((count - 1) / count) * ROW_GAP_PX : 0;
  return {
    flexBasis: `calc(${width}% - ${gapShare}px)`,
    flexGrow: 0,
    flexShrink: 1,
    minWidth: 0,
    marginLeft: draftSoloMarginLeft(block, row),
  };
}

/** Pointer distance (px) from a card edge at which drag insertion snaps. */
const SNAP_THRESHOLD_PX = 10;

interface SnapResolution {
  /** Snapped insert target, or the untouched fallback target when no snap. */
  target: InsertTarget;
  snapped: boolean;
  /** Snapped boundary x relative to the zone padding box, when snapped. */
  snappedX: number | null;
  /** Every guide x (section top-level + inner edges, plus zone edges). */
  guideXs: number[];
}

interface SnapCandidate {
  x: number;
  index: number;
  /** Viewport y-band of the measured wrapper, or null for zone edges. */
  top: number | null;
  bottom: number | null;
  /** Boundary side: left edges insert before their block, right edges after. */
  side: "before" | "after";
  /** Block this boundary belongs to; null for zone/column container edges. */
  bid: string | null;
}

/** The card a dragover is directly over, for edge-zone (beside) detection. */
interface HoveredCard {
  bid: string;
  index: number;
  scope: "section" | "column";
  columnBid?: string;
}

/**
 * Resolve snap-to-boundary insertion for a dragover/drop inside a zone.
 *
 * Candidates are the left/right edges of the measured block wrappers in the
 * active scope (top-level wrappers for a section target; the hovered
 * column's inner wrappers for a column target), plus the scope's own left
 * (index 0) and right (index = count) edges. A left edge maps to insert
 * BEFORE that block, a right edge to insert AFTER it, using the flat
 * section/inner index carried in `data-guide-index` — rows are consecutive
 * slices of that flat order, so in-row boundaries land between the right
 * neighbours. When several rows share an edge x, candidates whose band
 * contains the pointer y win, then the nearest x.
 *
 * Beside drops: a snapped CARD boundary resolves to a beside target
 * (left edge = beside-before, right edge = beside-after that block).
 * Failing a card-boundary snap, the hovered card's edge thirds classify
 * as beside-before/beside-after (centre third = the fallback target).
 * Container-edge snaps (zone/column edges) stay plain index inserts.
 * This resolver only chooses the target; width fitting for beside drops
 * happens in dropBlockAt.
 */
function resolveSnapInsertion(
  zoneEl: HTMLElement,
  clientX: number,
  clientY: number,
  fallback: InsertTarget,
  count: number,
  section: LayoutSection,
  hovered?: HoveredCard,
): SnapResolution {
  const zoneRect = zoneEl.getBoundingClientRect();
  const styles = getComputedStyle(zoneEl);
  const borderLeft = parseFloat(styles.borderLeftWidth) || 0;
  const borderRight = parseFloat(styles.borderRightWidth) || 0;
  const paddingRight = parseFloat(styles.paddingRight) || 0;
  // Absolutely positioned guides are relative to the zone padding box.
  const originX = zoneRect.left + borderLeft;
  const relX = clientX - originX;
  const contentRight = zoneRect.right - borderRight - paddingRight - originX;

  const wrappers = [
    ...zoneEl.querySelectorAll<HTMLElement>("[data-guide-bid]"),
  ].filter((el) =>
    fallback.kind === "section"
      ? el.dataset.guideScope === "section"
      : el.dataset.guideScope === "column" &&
        el.dataset.guideColumnBid === fallback.columnBid,
  );

  const candidates: SnapCandidate[] = [];
  if (fallback.kind === "column") {
    const columnEl = zoneEl.querySelector<HTMLElement>(
      `[data-guide-scope="section"][data-guide-bid="${fallback.columnBid}"]`,
    );
    if (columnEl) {
      const rect = columnEl.getBoundingClientRect();
      candidates.push(
        { x: rect.left - originX, index: 0, top: rect.top, bottom: rect.bottom, side: "before", bid: null },
        { x: rect.right - originX, index: count, top: rect.top, bottom: rect.bottom, side: "after", bid: null },
      );
    }
  } else {
    candidates.push(
      { x: 0, index: 0, top: null, bottom: null, side: "before", bid: null },
      { x: contentRight, index: count, top: null, bottom: null, side: "after", bid: null },
    );
  }
  for (const wrapperEl of wrappers) {
    const index = Number(wrapperEl.dataset.guideIndex ?? NaN);
    if (!Number.isFinite(index)) continue;
    const bid = wrapperEl.dataset.guideBid ?? null;
    const rect = wrapperEl.getBoundingClientRect();
    candidates.push(
      { x: rect.left - originX, index, top: rect.top, bottom: rect.bottom, side: "before", bid },
      { x: rect.right - originX, index: index + 1, top: rect.top, bottom: rect.bottom, side: "after", bid },
    );
  }

  // Guide overlay shows every top-level and inner edge in the zone.
  const guideSet = new Set<number>();
  guideSet.add(0);
  guideSet.add(contentRight);
  for (const el of zoneEl.querySelectorAll<HTMLElement>("[data-guide-bid]")) {
    const rect = el.getBoundingClientRect();
    guideSet.add(rect.left - originX);
    guideSet.add(rect.right - originX);
  }
  const guideXs = [...guideSet].sort((a, b) => a - b).filter(
    (x, i, arr) => i === 0 || x - arr[i - 1] > 1,
  );

  const matches = candidates.filter(
    (candidate) => Math.abs(relX - candidate.x) <= SNAP_THRESHOLD_PX,
  );
  const pickNearest = (pool: SnapCandidate[]): SnapCandidate | undefined => {
    const inBand = pool.filter(
      (candidate) =>
        candidate.top !== null &&
        candidate.bottom !== null &&
        clientY >= candidate.top - 2 &&
        clientY <= candidate.bottom + 2,
    );
    const effective = inBand.length > 0 ? inBand : pool;
    effective.sort(
      (a, b) =>
        Math.abs(relX - a.x) - Math.abs(relX - b.x) || a.index - b.index,
    );
    return effective[0];
  };
  const snappedTarget = (chosen: SnapCandidate): InsertTarget => {
    const index = Math.max(0, Math.min(chosen.index, count));
    const base =
      fallback.kind === "section"
        ? { kind: "section" as const, section: fallback.section, index }
        : { kind: "column" as const, columnBid: fallback.columnBid, index };
    return chosen.bid
      ? { ...base, beside: chosen.side, targetBid: chosen.bid }
      : base;
  };

  // 1) A snapped card boundary wins: beside-before/after that card. The
  // emphasised guide (snappedX) and the vertical insertion line coincide.
  const cardChosen = pickNearest(matches.filter((c) => c.bid !== null));
  if (cardChosen) {
    return {
      target: snappedTarget(cardChosen),
      snapped: true,
      snappedX: cardChosen.x,
      guideXs,
    };
  }

  // 2) Edge zones on the hovered card: left third = beside-before,
  // right third = beside-after; centre third falls through to fallback.
  if (hovered) {
    const hoveredEl = [
      ...zoneEl.querySelectorAll<HTMLElement>(
        `[data-guide-bid="${hovered.bid}"]`,
      ),
    ].find(
      (el) =>
        el.dataset.guideScope === hovered.scope &&
        (hovered.scope === "section" ||
          el.dataset.guideColumnBid === hovered.columnBid),
    );
    if (hoveredEl) {
      const rect = hoveredEl.getBoundingClientRect();
      if (rect.width > 0) {
        const fraction = (clientX - rect.left) / rect.width;
        const side: "before" | "after" | null =
          fraction <= 1 / 3 ? "before" : fraction >= 2 / 3 ? "after" : null;
        if (side) {
          const index = side === "before" ? hovered.index : hovered.index + 1;
          return {
            target:
              hovered.scope === "section"
                ? {
                    kind: "section",
                    section,
                    index,
                    beside: side,
                    targetBid: hovered.bid,
                  }
                : {
                    kind: "column",
                    columnBid: hovered.columnBid as string,
                    index,
                    beside: side,
                    targetBid: hovered.bid,
                  },
            snapped: false,
            snappedX: null,
            guideXs,
          };
        }
      }
    }
  }

  // 3) Container-edge snap (zone/column edges): plain snapped index.
  const chosen = pickNearest(matches);
  if (chosen) {
    return {
      target: snappedTarget(chosen),
      snapped: true,
      snappedX: chosen.x,
      guideXs,
    };
  }

  // 4) No snap, no beside zone: today's hovered-card fallback, unchanged.
  return { target: fallback, snapped: false, snappedX: null, guideXs };
}

interface FontControlsProps {
  value: FontFields;
  onPatch: (patch: Partial<FontFields>) => void;
  idPrefix: string;
}

function FontControls({ value, onPatch, idPrefix }: FontControlsProps) {
  return (
    <>
      <Field label={t("documents.font-family", "Font family")} htmlFor={`${idPrefix}-font-family`}>
        <Select
          id={`${idPrefix}-font-family`}
          aria-label={t("documents.font-family", "Font family")}
          value={value.font_family}
          onChange={(event) =>
            onPatch({ font_family: event.target.value as FontFields["font_family"] })
          }
        >
          {FONT_FAMILIES.map((family) => (
            <option key={family} value={family}>
              {FONT_FAMILY_LABELS[family]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("documents.size-pt", "Size, pt")} htmlFor={`${idPrefix}-size`}>
        <Input
          id={`${idPrefix}-size`}
          aria-label={t("documents.size-pt", "Size, pt")}
          type="number"
          min={6}
          max={36}
          step={1}
          value={value.size_pt}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next)) {
              onPatch({ size_pt: next });
            }
          }}
        />
      </Field>
      <Field label={t("documents.align", "Align")} htmlFor={`${idPrefix}-align`}>
        <Select
          id={`${idPrefix}-align`}
          aria-label={t("documents.align", "Align")}
          value={value.align}
          onChange={(event) =>
            onPatch({ align: event.target.value as FontFields["align"] })
          }
        >
          {ALIGNS.map((align) => (
            <option key={align} value={align}>
              {codeLabel(align)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("documents.colour", "Colour")} htmlFor={`${idPrefix}-colour`} hint={t("documents.text-colour-default-black", "Text colour; default black.")}>
        <span style={{ display: "flex", gap: "6px", alignItems: "center" }}>
          <input
            id={`${idPrefix}-colour`}
            aria-label={t("documents.colour", "Colour")}
            type="color"
            value={value.colour ?? "#000000"}
            onChange={(event) => onPatch({ colour: event.target.value })}
          />
          <span className="cell-sub">{(value.colour ?? "#000000").toUpperCase()}</span>
        </span>
      </Field>
      <div className="form-actions">
        <Button
          aria-pressed={value.bold}
          variant={value.bold ? "primary" : "default"}
          size="sm"
          onClick={() => onPatch({ bold: !value.bold })}
        >
          {t("documents.action-bold", "Bold")}
        </Button>
        <Button
          aria-pressed={value.italic}
          variant={value.italic ? "primary" : "default"}
          size="sm"
          onClick={() => onPatch({ italic: !value.italic })}
        >
          {t("documents.action-italic", "Italic")}
        </Button>
      </div>
    </>
  );
}

interface WidthControlsProps {
  value: number;
  onChange: (next: number) => void;
  idPrefix: string;
  hint?: string;
}

function WidthControls({ value, onChange, idPrefix, hint }: WidthControlsProps) {
  return (
    <Field label={t("documents.width", "Width, %")} htmlFor={`${idPrefix}-width-number`} hint={hint}>
      <span style={{ display: "flex", gap: "6px" }}>
        <Select
          id={`${idPrefix}-width-preset`}
          aria-label={t("documents.block-width-preset", "Block width preset")}
          value={WIDTH_PRESETS.includes(value) ? String(value) : ""}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next)) {
              onChange(next);
            }
          }}
        >
          <option value="" disabled>
            {t("documents.custom", "Custom")}
          </option>
          {WIDTH_PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {preset}%
            </option>
          ))}
        </Select>
        <Input
          id={`${idPrefix}-width-number`}
          aria-label={t("documents.block-width-percent", "Block width percent")}
          type="number"
          min={5}
          max={100}
          step={1}
          value={value}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next)) {
              onChange(next);
            }
          }}
        />
      </span>
    </Field>
  );
}

function FormatSelect({
  entry,
  value,
  onChange,
  ariaLabel,
  id,
}: {
  entry?: FieldCatalogueEntry;
  value: string | null;
  onChange: (next: string | null) => void;
  ariaLabel: string;
  id: string;
}) {
  if (!entry) {
    return null;
  }
  return (
    <Select
      id={id}
      aria-label={ariaLabel}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}
    >
      <option value="">{t(
        "documents.default-format-labels",
        "Default · {formatLabels}",
        { formatLabels: FORMAT_LABELS[entry.default_format] ?? entry.default_format },
      )}</option>
      {entry.formats.map((format) => (
        <option key={format} value={format}>
          {FORMAT_LABELS[format] ?? format}
        </option>
      ))}
    </Select>
  );
}

export interface DesignerPageProps {
  templateId: string;
}

/**
 * Canvas editor for one template (DOC-03/04). Blocks move by native HTML5
 * drag-and-drop between sections, and every card also carries keyboard
 * move buttons. The preview pane honestly renders the SAVED layout via the
 * preview-data endpoint; unsaved edits are flagged until Save lands.
 */
export function DesignerPage({ templateId }: DesignerPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const templateQuery = useQuery(templateQueryOptions(templateId));
  const template = templateQuery.data?.data;
  const documentType: DocumentType | undefined = template?.document_type;

  const catalogueQuery = useQuery({
    ...fieldCatalogueQueryOptions(documentType ?? "purchase_order"),
    enabled: Boolean(documentType),
  });
  const catalogue = useMemo(
    () =>
      catalogueQuery.data?.document_types.find(
        (entry) => entry.document_type === documentType,
      ),
    [catalogueQuery.data, documentType],
  );

  const [sections, setSections] = useState<DraftSections | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [pageWidth, setPageWidth] = useState("210");
  const [pageHeight, setPageHeight] = useState("297");
  const [margin, setMargin] = useState("10");
  const [savedJson, setSavedJson] = useState<string | null>(null);
  const [selectedLocator, setSelectedLocator] = useState<BlockLocator | null>(null);
  const [pickerSection, setPickerSection] = useState<LayoutSection | null>(null);
  const [palettePick, setPalettePick] = useState<{
    type: BlockType;
    section: LayoutSection;
  } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<"sample" | "real">("sample");
  const [recordId, setRecordId] = useState("");
  const [dragBid, setDragBid] = useState<string | null>(null);
  const [insertTarget, setInsertTarget] = useState<InsertTarget | null>(null);
  // Alignment guides for the section currently hovered during a drag:
  // guideXs are edge positions relative to that zone's padding box.
  const [guideSection, setGuideSection] = useState<LayoutSection | null>(null);
  const [guideXs, setGuideXs] = useState<number[]>([]);
  const [snappedGuideX, setSnappedGuideX] = useState<number | null>(null);
  const [pageSetupOpen, setPageSetupOpen] = useState(false);
  const [canvasTab, setCanvasTab] = useState<"canvas" | "preview">("canvas");
  const [viewMode, setViewMode] = useState<"document" | "structure">("document");
  const canvasTabRef = useRef<HTMLButtonElement | null>(null);
  const previewTabRef = useRef<HTMLButtonElement | null>(null);
  // Slice 3: one undo/redo history over the whole draft (canvas gestures and
  // inspector edits). Refs mirror the state stacks so event handlers always
  // see the latest stack synchronously; state drives the toolbar buttons.
  const [undoStack, setUndoStack] = useState<DraftSections[]>([]);
  const [redoStack, setRedoStack] = useState<DraftSections[]>([]);
  const sectionsRef = useRef<DraftSections | null>(null);
  const undosRef = useRef<DraftSections[]>([]);
  const redosRef = useRef<DraftSections[]>([]);
  const lastHistoryPushRef = useRef<{ source: string; time: number } | null>(
    null,
  );
  const historySourceSeqRef = useRef(0);

  const assignSections = (next: DraftSections | null) => {
    sectionsRef.current = next;
    setSections(next);
  };

  const uniqueHistorySource = (kind: string) => {
    historySourceSeqRef.current += 1;
    return `${kind}:${historySourceSeqRef.current}`;
  };

  const pushHistory = (previous: DraftSections, source: string) => {
    const now = nowMs();
    const last = lastHistoryPushRef.current;
    if (last && last.source === source && now - last.time < 600) {
      // Same source within the coalescing window: keep the oldest "before"
      // state already on the stack so typing / held arrows do not flood it.
      last.time = now;
    } else {
      const past = [...undosRef.current, previous];
      if (past.length > 100) {
        past.splice(0, past.length - 100);
      }
      undosRef.current = past;
      lastHistoryPushRef.current = { source, time: now };
      setUndoStack(past);
    }
    if (redosRef.current.length > 0) {
      redosRef.current = [];
      setRedoStack([]);
    }
  };

  const commitSections = (next: DraftSections, source: string) => {
    const current = sectionsRef.current;
    if (!current || next === current) {
      return;
    }
    pushHistory(current, source);
    assignSections(next);
  };

  const applyHistoryStep = (direction: "undo" | "redo") => {
    const current = sectionsRef.current;
    if (!current) {
      return;
    }
    if (direction === "undo") {
      const past = undosRef.current;
      if (past.length === 0) {
        return;
      }
      const previous = past[past.length - 1] as DraftSections;
      const nextPast = past.slice(0, -1);
      const nextFuture = [...redosRef.current, current];
      if (nextFuture.length > 100) {
        nextFuture.splice(0, nextFuture.length - 100);
      }
      undosRef.current = nextPast;
      redosRef.current = nextFuture;
      lastHistoryPushRef.current = null;
      assignSections(previous);
      setUndoStack(nextPast);
      setRedoStack(nextFuture);
      setSelectedLocator((locator) =>
        locator ? findBlockLocator(previous, locator.bid) : null,
      );
      return;
    }
    const future = redosRef.current;
    if (future.length === 0) {
      return;
    }
    const next = future[future.length - 1] as DraftSections;
    const nextFuture = future.slice(0, -1);
    const nextPast = [...undosRef.current, current];
    if (nextPast.length > 100) {
      nextPast.splice(0, nextPast.length - 100);
    }
    redosRef.current = nextFuture;
    undosRef.current = nextPast;
    lastHistoryPushRef.current = null;
    assignSections(next);
    setUndoStack(nextPast);
    setRedoStack(nextFuture);
    setSelectedLocator((locator) =>
      locator ? findBlockLocator(next, locator.bid) : null,
    );
  };

  const initializedRef = useRef<string | null>(null);
  // Slice 2: pairs each resolved document with the exact draft snapshot
  // (bids included) that produced it, so canvas path clicks map through the
  // displayed render rather than a possibly newer draft.
  const [canvasResolvedSnapshot, setCanvasResolvedSnapshot] = useState<{
    resolved: ResolvedDocument;
    snapshot: DraftSections;
  } | null>(null);

  useEffect(() => {
    if (!templateQuery.data || initializedRef.current === templateId) {
      return;
    }
    initializedRef.current = templateId;
    const loaded = templateQuery.data.data;
    const draft = withBids(normaliseLayout(loaded.layout));
    sectionsRef.current = draft;
    setSections(draft);
    undosRef.current = [];
    redosRef.current = [];
    lastHistoryPushRef.current = null;
    setUndoStack([]);
    setRedoStack([]);
    setEtag(templateQuery.data.etag ?? `"${loaded.version}"`);
    setName(loaded.name);
    setPageWidth(decimalString(loaded.page_width_mm));
    setPageHeight(decimalString(loaded.page_height_mm));
    setMargin(decimalString(loaded.margin_mm));
    setSavedJson(JSON.stringify(stripDraftLayout(draft)));
  }, [templateId, templateQuery.data]);

  const strippedLayout = useMemo(
    () => (sections ? stripDraftLayout(sections) : null),
    [sections],
  );

  const validationErrors = useMemo(() => {
    if (!strippedLayout || !documentType) {
      return [t("documents.template-is-not-loaded-yet", "Template is not loaded yet.")];
    }
    const errors = validateLayout(strippedLayout, catalogue, documentType);
    const parsed = templateLayoutSchema.safeParse(strippedLayout);
    if (!parsed.success) {
      errors.push(t(
        "documents.layout-is-structurally-invalid-check-block-types",
        "Layout is structurally invalid. Check block types, widths and font sizes.",
      ));
    }
    const width = Number(pageWidth);
    const height = Number(pageHeight);
    const marginNum = Number(margin);
    if (!Number.isFinite(width) || width <= 0 || width > 1000) {
      errors.push(t("documents.page-width-must-be-between-1-and", "Page width must be between 1 and 1000 mm."));
    }
    if (!Number.isFinite(height) || height <= 0 || height > 1000) {
      errors.push(t("documents.page-height-must-be-between-1-and", "Page height must be between 1 and 1000 mm."));
    }
    if (!Number.isFinite(marginNum) || marginNum < 0 || marginNum > 200) {
      errors.push(t("documents.margin-must-be-between-0-and-200", "Margin must be between 0 and 200 mm."));
    } else if (
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      (marginNum * 2 >= width || marginNum * 2 >= height)
    ) {
      errors.push(t(
        "documents.margin-must-leave-room-for-content-on",
        "Margin must leave room for content on the page.",
      ));
    }
    return errors;
  }, [catalogue, documentType, margin, pageHeight, pageWidth, strippedLayout]);

  const isDirty =
    strippedLayout !== null &&
    savedJson !== null &&
    JSON.stringify(strippedLayout) !== savedJson;

  // Draft canvas resolve (slice 1): debounce draft changes, only call the
  // endpoint when the client-side validation is clean, and keep the last
  // successful render while pending, invalid or on error (a stable query key
  // retains the previous ResolvedDocument in the TanStack cache).
  const canvasPageOverride = useMemo(() => {
    const width = Number(pageWidth);
    const height = Number(pageHeight);
    const marginNum = Number(margin);
    if (
      pageWidth.trim() === "" ||
      pageHeight.trim() === "" ||
      margin.trim() === "" ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      !Number.isFinite(marginNum)
    ) {
      return undefined;
    }
    return { width_mm: pageWidth, height_mm: pageHeight, margin_mm: margin };
  }, [margin, pageHeight, pageWidth]);

  const canvasResolveInput = useMemo(() => {
    if (!sections || !strippedLayout || validationErrors.length > 0) {
      return null;
    }
    const request: CanvasResolvePayload = canvasPageOverride
      ? { layout: strippedLayout, page: canvasPageOverride }
      : { layout: strippedLayout };
    return { request, snapshot: sections };
  }, [canvasPageOverride, sections, strippedLayout, validationErrors.length]);

  const canvasResolvedOnceRef = useRef<string | null>(null);
  const lastCanvasResolveInputRef = useRef<{
    request: CanvasResolvePayload;
    snapshot: DraftSections;
  } | null>(null);
  // Serialises the imperative resolves. TanStack's fetchQuery reuses an
  // already in-flight fetch for the stable key and skips the new queryFn, so
  // without this a second draft edit during a slow resolve would never reach
  // the server (canvas stuck on the older render, no stale badge), and a
  // remount racing the previous instance's fetch would leave this instance
  // without a snapshot pair (dead canvas clicks). Inputs queue on this chain
  // (each runs only if no newer input superseded it), and after awaiting a
  // reused foreign fetch the run fetches once more if its own queryFn did not
  // execute — so every accepted input's queryFn runs before the next starts.
  const canvasResolveChainRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!canvasResolveInput) {
      return;
    }
    // Skip the StrictMode double-effect rerun for the same draft input.
    if (lastCanvasResolveInputRef.current === canvasResolveInput) {
      return;
    }
    const { request, snapshot } = canvasResolveInput;
    const run = () => {
      lastCanvasResolveInputRef.current = canvasResolveInput;
      const baseOptions = canvasResolveQueryOptions(templateId, request);
      canvasResolveChainRef.current = canvasResolveChainRef.current
        .then(async () => {
          // Superseded while queued: a newer input owns the canvas now.
          if (lastCanvasResolveInputRef.current !== canvasResolveInput) {
            return;
          }
          // TanStack v5 Query.fetch reuses an in-flight fetch for the stable
          // key and ignores the new queryFn, so a quick remount can inherit
          // the previous instance's fetch (leaving this instance without a
          // snapshot pair). Track whether OUR queryFn ran; if it did not,
          // fetch once more now that the key has settled.
          let ran = false;
          const fetchOwn = () =>
            queryClient.fetchQuery({
              ...baseOptions,
              // The queryFn override binds this request's draft snapshot to
              // the resolved document it returns.
              queryFn: async ({ signal }) => {
                ran = true;
                const resolved = await resolveDraftPreview(
                  templateId,
                  request.layout,
                  request.page,
                  signal,
                );
                setCanvasResolvedSnapshot({ resolved, snapshot });
                return resolved;
              },
            });
          for (let attempt = 0; attempt < 2 && !ran; attempt += 1) {
            try {
              await fetchOwn();
            } catch (error) {
              // Our own failure (e.g. 422): the cache holds the error state
              // and the canvas keeps its last render.
              if (ran || attempt === 1) {
                throw error;
              }
              // A reused foreign fetch rejected before our queryFn ran —
              // retry now that the key has settled.
            }
          }
        })
        .catch(() => {
          // Errors are recorded on the query by fetchQuery; keep the chain
          // resolving so later inputs still run.
        });
    };
    if (canvasResolvedOnceRef.current !== templateId) {
      canvasResolvedOnceRef.current = templateId;
      run();
      return;
    }
    const timer = window.setTimeout(run, 300);
    return () => window.clearTimeout(timer);
  }, [canvasResolveInput, queryClient, templateId]);

  const selected = (() => {
    if (!sections || !selectedLocator) {
      return null;
    }
    const { section, columnBid, bid } = selectedLocator;
    if (columnBid) {
      const columnIndex = sections[section].findIndex(
        (b) => b._bid === columnBid && b.type === "column",
      );
      if (columnIndex < 0) {
        return null;
      }
      const columnBlock = sections[section][columnIndex] as DraftBlock;
      const innerIndex = innerBlocksOf(columnBlock).findIndex((b) => b._bid === bid);
      if (innerIndex < 0) {
        return null;
      }
      return {
        section,
        index: innerIndex,
        block: innerBlocksOf(columnBlock)[innerIndex] as DraftBlock,
        columnBid,
        columnIndex,
        locator: selectedLocator,
      };
    }
    const index = sections[section].findIndex((b) => b._bid === bid);
    if (index < 0) {
      return null;
    }
    return {
      section,
      index,
      block: sections[section][index] as DraftBlock,
      columnBid: undefined as string | undefined,
      columnIndex: undefined as number | undefined,
      locator: selectedLocator,
    };
  })();

  // Preview records -----------------------------------------------------------
  const poRecordsQuery = useQuery({
    ...purchaseOrdersQueryOptions({ page: 1, pageSize: 20 }),
    enabled: previewMode === "real" && documentType === "purchase_order",
  });
  const locationRecordsQuery = useQuery({
    ...locationsQueryOptions({ pageSize: 100 }),
    enabled: previewMode === "real" && documentType === "putaway_label",
  });
  const previewQuery = useQuery(
    previewDataQueryOptions(
      templateId,
      previewMode === "real" && recordId ? recordId : undefined,
    ),
  );

  const canvasResolveQuery = useQuery(
    canvasResolveQueryOptions(templateId, null),
  );
  const lastResolved = canvasResolveQuery.data ?? null;
  // Only trust the snapshot paired with this exact rendered document object;
  // while the first resolve is pending (or on a cache hit after remount)
  // there is no snapshot yet, so clicks are safely ignored.
  const canvasSnapshot =
    lastResolved && canvasResolvedSnapshot?.resolved === lastResolved
      ? canvasResolvedSnapshot.snapshot
      : null;
  const selectedCanvasPath = useMemo(
    () =>
      selectedLocator && canvasSnapshot
        ? canvasPathForLocator(canvasSnapshot, selectedLocator)
        : null,
    [canvasSnapshot, selectedLocator],
  );

  const canvasStale =
    validationErrors.length > 0 || canvasResolveQuery.isError;
  const canvasResolveError =
    canvasResolveQuery.error instanceof ApiError &&
    canvasResolveQuery.error.status === 422
      ? canvasResolveQuery.error.message
      : null;

  // Canvas/preview tabs: automatic activation, arrow-key navigation wraps.
  const handleTabKeyDown = (event: {
    key: string;
    preventDefault: () => void;
  }) => {
    const tabs = [
      { value: "canvas" as const, ref: canvasTabRef },
      { value: "preview" as const, ref: previewTabRef },
    ];
    const currentIndex = tabs.findIndex((tab) => tab.value === canvasTab);
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % tabs.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    }
    if (nextIndex === null) {
      return;
    }
    event.preventDefault();
    const next = tabs[nextIndex];
    if (!next) {
      return;
    }
    setCanvasTab(next.value);
    next.ref.current?.focus();
  };

  // Block mutation helpers ------------------------------------------------------
  /**
   * Patch exactly the located block: the named section only, and for an
   * inner block only inside the named parent column. Never a global bid
   * scan, so a block can never be edited together with a lookalike elsewhere.
   */
  const patchLocatedBlock = (
    current: DraftSections,
    locator: BlockLocator,
    patch: Partial<DraftBlock>,
  ): DraftSections => {
    const next = { ...current };
    if (locator.columnBid) {
      next[locator.section] = current[locator.section].map((block) =>
        block.type === "column" && block._bid === locator.columnBid
          ? ({
              ...block,
              blocks: innerBlocksOf(block).map((inner) =>
                inner._bid === locator.bid
                  ? ({ ...inner, ...patch } as DraftInnerBlock)
                  : inner,
              ),
            } as DraftBlock)
          : block,
      );
    } else {
      next[locator.section] = current[locator.section].map((block) =>
        block._bid === locator.bid ? ({ ...block, ...patch } as DraftBlock) : block,
      );
    }
    return next;
  };

  const patchBlock = (locator: BlockLocator, patch: Partial<DraftBlock>) => {
    const current = sectionsRef.current;
    if (!current) {
      return;
    }
    const key = Object.keys(patch).sort().join(",") || "block";
    const next = patchLocatedBlock(current, locator, patch);
    commitSections(
      next,
      `inspector:${locator.section}:${locator.columnBid ?? "root"}:${locator.bid}:${key}`,
    );
  };

  const patchBlockFont = (locator: BlockLocator, patch: Partial<FontFields>) => {
    const current = sectionsRef.current;
    if (!current) {
      return;
    }
    const key = Object.keys(patch).sort().join(",") || "font";
    const next = patchLocatedBlock(current, locator, patch as Partial<DraftBlock>);
    commitSections(
      next,
      `inspector:${locator.section}:${locator.columnBid ?? "root"}:${locator.bid}:${key}`,
    );
  };

  const removeBlock = (locator: BlockLocator) => {
    if (!documentType) return;
    const current = sectionsRef.current;
    if (!current) return;
    const locatedBlock = blockAtLocator(current, locator);
    if (
      !locatedBlock ||
      (!locator.columnBid &&
        isRequiredGridTable(locator.section, locatedBlock, documentType))
    ) {
      return;
    }
    const next = { ...current };
    if (locator.columnBid) {
      next[locator.section] = current[locator.section].map((block) =>
        block.type === "column" && block._bid === locator.columnBid
          ? ({
              ...block,
              blocks: innerBlocksOf(block).filter((inner) => inner._bid !== locator.bid),
            } as DraftBlock)
          : block,
      );
    } else {
      next[locator.section] = current[locator.section].filter(
        (b) => b._bid !== locator.bid,
      );
    }
    commitSections(next, uniqueHistorySource("remove"));
    if (locatorsEqual(selectedLocator, locator)) {
      setSelectedLocator(null);
    }
  };

  const moveBlock = (
    section: LayoutSection,
    index: number,
    direction: -1 | 1,
    source = "move",
  ) => {
    const current = sectionsRef.current;
    if (!current) return;
    const list = [...current[section]];
    const target = index + direction;
    if (target < 0 || target >= list.length) {
      return;
    }
    const [moved] = list.splice(index, 1);
    list.splice(target, 0, moved as DraftBlock);
    commitSections({ ...current, [section]: list }, source);
  };

  const moveInnerBlock = (
    columnBid: string,
    innerIndex: number,
    direction: -1 | 1,
    source = "move",
  ) => {
    const current = sectionsRef.current;
    if (!current) return;
    const next = cloneSections(current);
    for (const section of SECTION_ORDER) {
      const columnBlock = next[section].find((b) => b._bid === columnBid);
      if (columnBlock?.type !== "column") continue;
      const blocks = [...innerBlocksOf(columnBlock)];
      const target = innerIndex + direction;
      if (target < 0 || target >= blocks.length) return;
      const [moved] = blocks.splice(innerIndex, 1);
      blocks.splice(target, 0, moved as DraftInnerBlock);
      columnBlock.blocks = blocks as InnerBlock[];
      commitSections(next, source);
      return;
    }
  };

  /** Move a top-level block into the first column after it in its section. */
  const moveBlockIntoFollowingColumn = (section: LayoutSection, index: number) => {
    const current = sectionsRef.current;
    if (!current) return;
    const blocks = current[section];
    const columnIndex = blocks.findIndex(
      (b, i) => i > index && b.type === "column",
    );
    if (columnIndex < 0) return;
    const columnBlock = blocks[columnIndex] as DraftBlock;
    if (columnBlock.type !== "column" || !columnBlock._bid) return;
    const next = cloneSections(current);
    const [moved] = next[section].splice(index, 1);
    if (!moved) return;
    // width_pct travels with the block unchanged (it is relative to its
    // new container); moves never reset/rescale it.
    const targetColumn = next[section].find((b) => b._bid === columnBlock._bid);
    if (targetColumn?.type !== "column") return;
    targetColumn.blocks = [moved as unknown as InnerBlock, ...(targetColumn.blocks ?? [])];
    commitSections(next, uniqueHistorySource("move-column"));
    if (moved._bid) {
      setSelectedLocator({ section, columnBid: columnBlock._bid, bid: moved._bid });
    }
  };

  /** Move an inner block back to its section, immediately after its column. */
  const moveInnerBlockOut = (columnBid: string, innerIndex: number) => {
    const current = sectionsRef.current;
    if (!current) return;
    const next = cloneSections(current);
    for (const section of SECTION_ORDER) {
      const columnIndex = next[section].findIndex((b) => b._bid === columnBid);
      if (columnIndex < 0) continue;
      const columnBlock = next[section][columnIndex] as DraftBlock;
      if (columnBlock.type !== "column") continue;
      const blocks = [...innerBlocksOf(columnBlock)];
      const [moved] = blocks.splice(innerIndex, 1);
      if (!moved) return;
      columnBlock.blocks = blocks as InnerBlock[];
      next[section].splice(columnIndex + 1, 0, moved as DraftBlock);
      commitSections(next, uniqueHistorySource("move-column-out"));
      if (moved._bid) {
        setSelectedLocator({ section, bid: moved._bid });
      }
      return;
    }
  };

  const addColumnToSection = (section: LayoutSection) => {
    const current = sectionsRef.current;
    if (!current) return;
    const column = { ...newColumnBlock(), _bid: nextBid() } as DraftBlock;
    const next = { ...current, [section]: [...current[section], column] };
    commitSections(next, uniqueHistorySource("add-column"));
    if (column._bid) {
      setSelectedLocator({ section, bid: column._bid });
    }
  };

  const moveColumn = (locator: BlockLocator, columnIndex: number, direction: -1 | 1) => {
    const current = sectionsRef.current;
    if (!current) return;
    const block = blockAtLocator(current, locator);
    if (!block || block.type !== "table") return;
    const table = block as TableBlock;
    const columns = [...table.columns];
    const target = columnIndex + direction;
    if (target < 0 || target >= columns.length) return;
    const [moved] = columns.splice(columnIndex, 1);
    columns.splice(target, 0, moved as TableColumn);
    const next = patchLocatedBlock(current, locator, {
      columns,
    } as Partial<DraftBlock>);
    commitSections(
      next,
      `inspector:${locator.section}:${locator.columnBid ?? "root"}:${locator.bid}:columns`,
    );
  };

  const clearDragGuides = () => {
    setGuideSection(null);
    setGuideXs([]);
    setSnappedGuideX(null);
  };

  type GuideDragEvent = {
    clientX: number;
    clientY: number;
    currentTarget: EventTarget & Element;
    preventDefault: () => void;
    stopPropagation: () => void;
  };

  const resolveSnapForEvent = (
    event: GuideDragEvent,
    fallback: InsertTarget,
    count: number,
    section: LayoutSection,
    hovered?: HoveredCard,
  ): SnapResolution | null => {
    const zoneEl = event.currentTarget.closest<HTMLElement>(".designer-zone");
    if (!zoneEl) return null;
    return resolveSnapInsertion(
      zoneEl,
      event.clientX,
      event.clientY,
      fallback,
      count,
      section,
      hovered,
    );
  };

  /**
   * Dragover during a drag: show the hovered section's guides and, when the
   * pointer is within SNAP_THRESHOLD_PX of a boundary, snap the insert
   * target (and emphasise that guide). Otherwise the fallback target is
   * today's hovered-card target, unchanged.
   */
  const handleGuideDragOver = (
    event: GuideDragEvent,
    fallback: InsertTarget,
    section: LayoutSection,
    count: number,
    stopPropagation = false,
    hovered?: HoveredCard,
  ) => {
    event.preventDefault();
    if (stopPropagation) {
      event.stopPropagation();
    }
    const resolution = resolveSnapForEvent(event, fallback, count, section, hovered);
    if (!resolution) {
      setInsertTarget(fallback);
      return;
    }
    setInsertTarget(resolution.target);
    if (dragBid) {
      setGuideSection(section);
      setGuideXs(resolution.guideXs);
      setSnappedGuideX(resolution.snappedX);
    }
  };

  /** Drop-time counterpart: recompute the snap so the drop lands exactly where the emphasised guide was. */
  const resolveDropTarget = (
    event: GuideDragEvent,
    fallback: InsertTarget,
    count: number,
    section: LayoutSection,
    hovered?: HoveredCard,
  ): InsertTarget => {
    const resolution = resolveSnapForEvent(event, fallback, count, section, hovered);
    return resolution ? resolution.target : fallback;
  };

  const dropBlockAt = (target: InsertTarget) => {
    const current = sectionsRef.current;
    if (!dragBid || !current) return;
    const cleanup = () => {
      setDragBid(null);
      setInsertTarget(null);
      clearDragGuides();
    };
    let source: InsertTarget | null = null;
    let movedType: BlockType | null = null;
    for (const section of SECTION_ORDER) {
      const index = current[section].findIndex((b) => b._bid === dragBid);
      if (index >= 0) {
        source = { kind: "section", section, index };
        movedType = (current[section][index] as DraftBlock).type;
      }
      for (const block of current[section]) {
        if (block.type !== "column") continue;
        const innerIndex = innerBlocksOf(block).findIndex((b) => b._bid === dragBid);
        if (innerIndex >= 0 && block._bid) {
          source = { kind: "column", columnBid: block._bid, index: innerIndex };
          movedType = innerBlocksOf(block)[innerIndex]?.type ?? null;
        }
      }
    }
    if (!source || !movedType) {
      cleanup();
      return;
    }
    if (
      target.kind === "column" &&
      (movedType === "column" || movedType === "page_break")
    ) {
      cleanup();
      return;
    }
    const next = cloneSections(current);
    let moved: DraftBlock | DraftInnerBlock | undefined;
    if (source.kind === "section") {
      [moved] = next[source.section].splice(source.index, 1);
    } else {
      for (const section of SECTION_ORDER) {
        const columnBlock = next[section].find((b) => b._bid === source.columnBid);
        if (columnBlock?.type === "column") {
          const blocks = [...innerBlocksOf(columnBlock)];
          [moved] = blocks.splice(source.index, 1);
          columnBlock.blocks = blocks as InnerBlock[];
          break;
        }
      }
    }
    if (!moved) {
      cleanup();
      return;
    }
    /**
     * Beside drops ONLY: fit the dragged block into the destination row's
     * remaining width and un-isolate centre/right positions so the pair
     * shares a row. `container` is the destination list AFTER the dragged
     * block was removed from its source. Every other drop/move preserves
     * width_pct and position exactly.
     */
    const applyBesideFit = (container: DraftBlock[]) => {
      if (!target.beside || !target.targetBid || target.targetBid === dragBid) {
        return;
      }
      const targetBlock = container.find((b) => b._bid === target.targetBid);
      if (!targetBlock) return;
      const row = groupDraftBlocks(container).find((candidateRow) =>
        candidateRow.some((b) => b._bid === target.targetBid),
      );
      if (!row) return;
      const remaining =
        100 - row.reduce((sum, b) => sum + draftBlockWidth(b), 0);
      const movedRecord = moved as unknown as {
        width_pct?: number;
        position?: string;
      };
      if (
        typeof movedRecord.width_pct === "number" &&
        movedRecord.width_pct > remaining &&
        remaining >= 5
      ) {
        movedRecord.width_pct = Math.floor(remaining);
      }
      if ("position" in movedRecord) {
        movedRecord.position = "left";
      }
      const targetRecord = targetBlock as unknown as { position?: string };
      if (targetRecord.position === "center" || targetRecord.position === "right") {
        targetRecord.position = "left";
      }
    };

    if (target.kind === "section") {
      let insertAt = target.index;
      if (source.kind === "section" && source.section === target.section && source.index < target.index) {
        insertAt -= 1;
      }
      insertAt = Math.max(0, Math.min(insertAt, next[target.section].length));
      applyBesideFit(next[target.section] as DraftBlock[]);
      next[target.section].splice(insertAt, 0, moved as DraftBlock);
    } else {
      let insertAt = target.index;
      if (source.kind === "column" && source.columnBid === target.columnBid && source.index < target.index) {
        insertAt -= 1;
      }
      for (const section of SECTION_ORDER) {
        const columnBlock = next[section].find((b) => b._bid === target.columnBid);
        if (columnBlock?.type === "column") {
          const blocks = [...innerBlocksOf(columnBlock)];
          // Non-beside drops preserve width_pct exactly (relative to the
          // column, never reset to 100 or rescaled); beside drops fit via
          // applyBesideFit above.
          insertAt = Math.max(0, Math.min(insertAt, blocks.length));
          applyBesideFit(blocks as unknown as DraftBlock[]);
          blocks.splice(insertAt, 0, moved as DraftInnerBlock);
          columnBlock.blocks = blocks as InnerBlock[];
          break;
        }
      }
    }
    commitSections(next, uniqueHistorySource("structure-drop"));
    // Drag source was found by bid above — safe with UUID bids — but the
    // resulting selection stores the exact post-drop locator.
    const droppedLocator = findBlockLocator(next, dragBid);
    if (droppedLocator) {
      setSelectedLocator(droppedLocator);
    }
    cleanup();
  };

  // Slice 3 canvas gestures --------------------------------------------------
  const resolveCanvasBlockBid = (path: string) =>
    canvasSnapshot ? bidAtCanvasPath(canvasSnapshot, path) : null;

  const duplicateBlock = (locator: BlockLocator) => {
    if (!documentType) return;
    const current = sectionsRef.current;
    if (!current) return;
    const block = blockAtLocator(current, locator);
    if (!block) return;
    if (
      !locator.columnBid &&
      isRequiredGridTable(locator.section, block, documentType)
    ) {
      return;
    }
    const copy = JSON.parse(JSON.stringify(block)) as DraftBlock;
    const newBid = nextBid();
    copy._bid = newBid;
    if (copy.type === "column") {
      copy.blocks = (copy.blocks ?? []).map((inner) => ({
        ...inner,
        _bid: nextBid(),
      })) as InnerBlock[];
    }
    const next = cloneSections(current);
    if (locator.columnBid) {
      const columnBlock = next[locator.section].find(
        (candidate) =>
          candidate.type === "column" && candidate._bid === locator.columnBid,
      );
      if (!columnBlock || columnBlock.type !== "column") return;
      const blocks = [...innerBlocksOf(columnBlock)];
      const index = blocks.findIndex((inner) => inner._bid === locator.bid);
      if (index < 0) return;
      blocks.splice(index + 1, 0, copy as unknown as DraftInnerBlock);
      columnBlock.blocks = blocks as InnerBlock[];
    } else {
      const index = next[locator.section].findIndex(
        (candidate) => candidate._bid === locator.bid,
      );
      if (index < 0) return;
      next[locator.section].splice(index + 1, 0, copy);
    }
    commitSections(next, uniqueHistorySource("duplicate"));
    setSelectedLocator({
      section: locator.section,
      columnBid: locator.columnBid,
      bid: newBid,
    });
  };

  const duplicateSelectedBlock = () => {
    if (selectedLocator) {
      duplicateBlock(selectedLocator);
    }
  };

  const handleCanvasBlockMove = (
    sourceBid: string,
    target: CanvasDropTarget,
  ) => {
    const current = sectionsRef.current;
    if (!current) return;
    const source = findBlockLocator(current, sourceBid);
    if (!source) return;
    const sourceBlock = blockAtLocator(current, source);
    if (!sourceBlock) return;
    const sourceIndex = indexOfLocator(current, source);
    if (sourceIndex < 0) return;
    const sourceType = sourceBlock.type;
    let destSection: LayoutSection;
    let destColumnBid: string | undefined;
    let rawInsertIndex: number;
    if (target.kind === "section") {
      destSection = target.section;
      destColumnBid = undefined;
      rawInsertIndex = current[destSection].length;
    } else {
      const targetLocator = findBlockLocator(current, target.targetBid);
      if (!targetLocator) return;
      const targetBlock = blockAtLocator(current, targetLocator);
      if (!targetBlock) return;
      if (target.kind === "column") {
        if (targetLocator.columnBid) return;
        if (targetBlock.type !== "column") return;
        if (target.targetBid === sourceBid) return;
        if (sourceType === "column" || sourceType === "page_break") return;
        destSection = targetLocator.section;
        destColumnBid = targetLocator.bid;
        rawInsertIndex = innerBlocksOf(targetBlock).length;
      } else {
        if (target.targetBid === sourceBid) return;
        if (targetLocator.columnBid) {
          if (sourceType === "column" || sourceType === "page_break") return;
          if (targetLocator.columnBid === sourceBid) return;
          destSection = targetLocator.section;
          destColumnBid = targetLocator.columnBid;
        } else {
          destSection = targetLocator.section;
          destColumnBid = undefined;
        }
        const targetIndex = indexOfLocator(current, targetLocator);
        if (targetIndex < 0) return;
        rawInsertIndex = target.kind === "before" ? targetIndex : targetIndex + 1;
      }
    }
    const sameContainer =
      source.section === destSection && source.columnBid === destColumnBid;
    let insertAt = rawInsertIndex;
    if (sameContainer && sourceIndex < insertAt) {
      insertAt -= 1;
    }
    if (sameContainer && insertAt === sourceIndex) {
      return;
    }
    const next = cloneSections(current);
    let moved: DraftBlock | DraftInnerBlock | undefined;
    if (source.columnBid) {
      const columnBlock = next[source.section].find(
        (block) => block.type === "column" && block._bid === source.columnBid,
      );
      if (!columnBlock || columnBlock.type !== "column") return;
      const blocks = [...innerBlocksOf(columnBlock)];
      [moved] = blocks.splice(sourceIndex, 1);
      columnBlock.blocks = blocks as InnerBlock[];
    } else {
      [moved] = next[source.section].splice(sourceIndex, 1);
    }
    if (!moved) return;
    if (destColumnBid) {
      const destColumn = next[destSection].find(
        (block) => block.type === "column" && block._bid === destColumnBid,
      );
      if (!destColumn || destColumn.type !== "column") return;
      const blocks = [...innerBlocksOf(destColumn)];
      insertAt = Math.max(0, Math.min(insertAt, blocks.length));
      blocks.splice(insertAt, 0, moved as DraftInnerBlock);
      destColumn.blocks = blocks as InnerBlock[];
    } else {
      insertAt = Math.max(0, Math.min(insertAt, next[destSection].length));
      next[destSection].splice(insertAt, 0, moved as DraftBlock);
    }
    commitSections(next, uniqueHistorySource("canvas-move"));
    const movedLocator = findBlockLocator(next, sourceBid);
    if (movedLocator) {
      setSelectedLocator(movedLocator);
    }
  };

  const handleCanvasBlockResize = (path: string, widthPct: number) => {
    const current = sectionsRef.current;
    if (!current || !canvasSnapshot) return;
    const bid = bidAtCanvasPath(canvasSnapshot, path);
    if (!bid) return;
    const locator = findBlockLocator(current, bid);
    if (!locator) return;
    const block = blockAtLocator(current, locator);
    if (!block || !("width_pct" in block)) return;
    if (block.width_pct === widthPct) return;
    const next = patchLocatedBlock(current, locator, {
      width_pct: widthPct,
    } as Partial<DraftBlock>);
    commitSections(next, uniqueHistorySource("canvas-resize"));
  };

  // Slice 3 keyboard shortcuts: nudge, undo/redo and duplicate. Re-bound on
  // every render so the handler always sees the latest draft and selection.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (pickerSection !== null) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const isEditable = (includeSelect: boolean) => {
        if (!target || !(target instanceof HTMLElement)) {
          return false;
        }
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") {
          return true;
        }
        if (includeSelect && tag === "SELECT") {
          return true;
        }
        if (target.isContentEditable) {
          return true;
        }
        return Boolean(
          target.closest('[contenteditable="true"], [contenteditable=""]'),
        );
      };
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === "z") {
          if (isEditable(false)) return;
          event.preventDefault();
          applyHistoryStep(event.shiftKey ? "redo" : "undo");
          return;
        }
        if (key === "y") {
          if (isEditable(false)) return;
          event.preventDefault();
          applyHistoryStep("redo");
          return;
        }
        if (key === "d") {
          if (isEditable(true)) return;
          event.preventDefault();
          duplicateSelectedBlock();
          return;
        }
        return;
      }
      if (
        !modifier &&
        !event.altKey &&
        (event.key === "ArrowLeft" ||
          event.key === "ArrowRight" ||
          event.key === "ArrowUp" ||
          event.key === "ArrowDown")
      ) {
        if (canvasTab !== "canvas" || viewMode !== "document") return;
        if (isEditable(true)) return;
        if (!selectedLocator) return;
        const current = sectionsRef.current;
        if (!current) return;
        const locator = selectedLocator;
        let index: number;
        if (locator.columnBid) {
          const columnBlock = current[locator.section].find(
            (block) =>
              block.type === "column" && block._bid === locator.columnBid,
          );
          if (!columnBlock || columnBlock.type !== "column") return;
          index = innerBlocksOf(columnBlock).findIndex(
            (inner) => inner._bid === locator.bid,
          );
        } else {
          index = current[locator.section].findIndex(
            (block) => block._bid === locator.bid,
          );
        }
        if (index < 0) return;
        event.preventDefault();
        const direction: -1 | 1 =
          event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
        if (locator.columnBid) {
          moveInnerBlock(locator.columnBid, index, direction, `nudge:${locator.bid}`);
        } else {
          moveBlock(locator.section, index, direction, `nudge:${locator.bid}`);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  // Commands ----------------------------------------------------------------------
  const save = useMutation({
    mutationFn: () => {
      if (!strippedLayout || !etag) {
        throw new Error(t(
          "documents.the-template-etag-is-not-available-reload",
          "The template ETag is not available. Reload and try again.",
        ));
      }
      return updateTemplate(
        templateId,
        {
          name: name.trim(),
          page_width_mm: pageWidth,
          page_height_mm: pageHeight,
          margin_mm: margin,
          layout: strippedLayout,
        },
        etag,
      );
    },
    onSuccess: (result) => {
      const nextEtag = result.etag ?? `"${result.data.version}"`;
      setEtag(nextEtag);
      queryClient.setQueryData(documentKeys.template(templateId), result);
      if (strippedLayout) {
        setSavedJson(JSON.stringify(strippedLayout));
      }
      invalidateDocumentQueries(queryClient, templateId);
      setSaveError(null);
      showToast(t("documents.template-saved", "Template saved."));
    },
    onError: async (error) => {
      // A version mismatch means the template changed after this page
      // loaded it (another save, or the sandbox data being reset), so the
      // ETag held here is stale and every retry would fail the same way.
      // Refetch the current version and adopt its ETag, keeping the draft
      // untouched: pressing Save again is then a deliberate decision to
      // save these edits over the current version.
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        error.message.includes("If-Match")
      ) {
        try {
          const current = await getTemplate(templateId);
          queryClient.setQueryData(documentKeys.template(templateId), current);
          setEtag(current.etag ?? `"${current.data.version}"`);
          setSaveError(
            t(
              "documents.this-template-changed-since-you-opened-it",
              "This template changed since you opened it and is now at version {version}. Your edits are still here. Press Save again to save them over the current version, or reload the page to discard them.",
              { version: current.data.version },
            ),
          );
          return;
        } catch {
          // Fall through to the original error if the refetch fails.
        }
      }
      setSaveError(apiErrorMessage(error, t("common.the-template-could-not-be-saved", "The template could not be saved.")));
    },
  });

  const commandMutation = useMutation({
    mutationFn: (command: "activate" | "deactivate" | "set-default") => {
      if (command === "activate") return activateTemplate(templateId);
      if (command === "deactivate") return deactivateTemplate(templateId);
      return setDefaultTemplate(templateId);
    },
    onSuccess: (result) => {
      queryClient.setQueryData(documentKeys.template(templateId), result);
      setEtag(result.etag ?? `"${result.data.version}"`);
      invalidateDocumentQueries(queryClient, templateId);
      showToast(t("documents.template-updated", "Template updated."));
    },
    onError: (error) =>
      showToast(apiErrorMessage(error, t("documents.the-template-command-failed", "The template command failed."))),
  });

  const headerFields = useMemo(
    () =>
      (catalogue?.fields ?? []).filter(
        (entry) => entry.scope === "header" || entry.scope === "page",
      ),
    [catalogue],
  );
  const barcodeFields = useMemo(
    () =>
      (catalogue?.fields ?? []).filter(
        (entry) => entry.barcode_capable && entry.kind === "text",
      ),
    [catalogue],
  );
  const groupedHeaderFields = useMemo(() => {
    const groups = new Map<string, FieldCatalogueEntry[]>();
    for (const entry of headerFields) {
      const list = groups.get(entry.group) ?? [];
      list.push(entry);
      groups.set(entry.group, list);
    }
    return [...groups.entries()];
  }, [headerFields]);

  // Loading / error states ----------------------------------------------------------
  if (templateQuery.isPending || !sections) {
    return (
      <>
        <PageHeader
          title={t("documents.document-designer", "Document designer")}
          subtitle={t("documents.loading-template", "Loading template")}
          breadcrumbs={[{ label: t("common.system", "System") }, { label: t("documents.document-designer", "Document designer"), to: "/system/document-designer" }, { label: t("documents.designer", "Designer") }]}
        />
        <div className="empty-state">
          <strong>{t("documents.loading-template", "Loading template")}</strong>
          {t(
            "documents.reading-the-template-and-field-catalogue",
            "Reading the template and field catalogue.",
          )}
        </div>
      </>
    );
  }

  if (templateQuery.isError || !template || !documentType) {
    return (
      <>
        <PageHeader
          title={t("documents.document-designer", "Document designer")}
          subtitle={t("documents.the-template-could-not-be-loaded", "The template could not be loaded")}
          breadcrumbs={[{ label: t("common.system", "System") }, { label: t("documents.document-designer", "Document designer"), to: "/system/document-designer" }, { label: t("documents.designer", "Designer") }]}
        />
        <div className="error-state" role="alert">
          {apiErrorMessage(templateQuery.error, t("documents.the-template-could-not-be-loaded-2", "The template could not be loaded."))}
        </div>
        <div className="form-actions">
          <Button onClick={() => void templateQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
          <Link className="btn" to="/system/document-designer">
            {t("common.back", "Back")}
          </Link>
        </div>
      </>
    );
  }

  const scopeText = template.supplier_id
    ? t("documents.supplier-scoped-template", "Supplier-scoped template")
    : template.customer_id
      ? t("documents.customer-scoped-template", "Customer-scoped template")
      : t("documents.global-template", "Global template");
  const setDefaultLabel = template.supplier_id
    ? t("documents.set-supplier-default", "Set supplier default")
    : template.customer_id
      ? t("documents.set-customer-default", "Set customer default")
      : t("documents.set-global-default", "Set global default");

  const currentPreset =
    PAGE_PRESETS.find(
      (preset) => preset.widthMm === pageWidth && preset.heightMm === pageHeight,
    )?.value ?? CUSTOM_PAGE_PRESET;

  const marginOptions = MARGIN_PRESETS.includes(margin)
    ? MARGIN_PRESETS
    : [...MARGIN_PRESETS, margin].sort((a, b) => Number(a) - Number(b));

  const realPreviewUnsupported =
    documentType === "sales_order_acknowledgement" ||
    documentType === "sales_invoice" ||
    documentType === "package_label";

  /** Append a new block of ``type`` to the end of ``section`` (one history
   * entry, one debounced resolve, selection moves to the new block). */
  const addBlockTo = (section: LayoutSection, type: BlockType) => {
    const current = sectionsRef.current;
    if (!current) return;
    const block = defaultBlockFor(type, catalogue, documentType, section);
    const withId = { ...block, _bid: nextBid() } as DraftBlock;
    const next = {
      ...current,
      [section]: [...current[section], withId],
    };
    commitSections(next, uniqueHistorySource("add-block"));
    if (withId._bid) {
      setSelectedLocator({ section, bid: withId._bid });
    }
  };

  const addBlock = (type: BlockType) => {
    if (!pickerSection) return;
    addBlockTo(pickerSection, type);
    setPickerSection(null);
  };

  /** Sections the palette may target for one element type (backend rules). */
  const allowedSectionsFor = (type: BlockType): LayoutSection[] =>
    documentType
      ? SECTION_ORDER.filter((section) =>
          allowedBlockTypesFor(section, documentType).includes(type),
        )
      : [];

  const openPalette = (type: BlockType) => {
    const allowed = allowedSectionsFor(type);
    if (allowed.length === 0) return;
    const preferred =
      selected && allowed.includes(selected.section) ? selected.section : allowed[0];
    setPalettePick({ type, section: preferred });
  };

  const gridHasLinesTable = sections.grid.some(
    (block) => block.type === "table" && block.source === "lines",
  );

  /**
   * Canvas click -> locator. Path resolves against the snapshot of the
   * rendered document (never the live draft's indices), then the bid is
   * looked up in the live draft. A block deleted since the snapshot, or an
   * out-of-range path, leaves the selection unchanged.
   */
  const handleCanvasBlockClick = (path: string) => {
    const current = sectionsRef.current;
    if (!current || !canvasSnapshot) {
      return;
    }
    const bid = bidAtCanvasPath(canvasSnapshot, path);
    if (!bid) {
      return;
    }
    const locator = findBlockLocator(current, bid);
    if (!locator) {
      return;
    }
    setSelectedLocator(locator);
  };

  const handleCanvasBackgroundClick = () => {
    setSelectedLocator(null);
  };

  const renderProperties = () => {
    if (!selected) {
      return (
        <div className="empty-state">
          <strong>{t("documents.no-block-selected", "No block selected")}</strong>
          {t(
            "documents.select-a-block-on-the-canvas-to",
            "Select a block on the canvas to edit its properties.",
          )}
        </div>
      );
    }
    const { block, section, index, locator } = selected;
    const required =
      !selected.columnBid && isRequiredGridTable(section, block, documentType);
    const patch = (next: Partial<DraftBlock>) => patchBlock(locator, next);
    const fontValue = block as FontFields;
    const summary = blockSummary(block);

    // MOVE controls: cards carry no buttons (drag is the primary reorder
    // path); these panel buttons are the touch/keyboard equivalent. The
    // locator is keyed by section/columnBid/bid — never by index — so the
    // selection (and these controls) stay attached to the same block after
    // a move reorders it within its container.
    const containerLength = selected.columnBid
      ? innerBlocksOf(sections[section][selected.columnIndex ?? -1] as DraftBlock).length
      : sections[section].length;
    const hasFollowingColumn =
      !selected.columnBid &&
      block.type !== "column" &&
      sections[section].some(
        (candidate, candidateIndex) =>
          candidateIndex > index && candidate.type === "column",
      );
    const moveControls = (
      <div className="form-actions">
        <Button
          size="sm"
          aria-label={t("documents.move-summary-up", "Move {summary} up", { summary })}
          disabled={index === 0}
          onClick={() => {
            if (selected.columnBid) {
              moveInnerBlock(selected.columnBid, index, -1, `move:${locator.bid}`);
            } else {
              moveBlock(section, index, -1, `move:${locator.bid}`);
            }
          }}
        >
          ↑
        </Button>
        <Button
          size="sm"
          aria-label={t("documents.move-summary-down", "Move {summary} down", { summary })}
          disabled={index === containerLength - 1}
          onClick={() => {
            if (selected.columnBid) {
              moveInnerBlock(selected.columnBid, index, 1, `move:${locator.bid}`);
            } else {
              moveBlock(section, index, 1, `move:${locator.bid}`);
            }
          }}
        >
          ↓
        </Button>
        {selected.columnBid ? (
          <Button
            size="sm"
            aria-label={t("documents.move-summary-out-of-column", "Move {summary} out of column", { summary })}
            onClick={() => moveInnerBlockOut(selected.columnBid as string, index)}
          >
            {t("documents.out", "← out")}
          </Button>
        ) : null}
        {hasFollowingColumn && block.type !== "page_break" ? (
          <Button
            size="sm"
            aria-label={t(
              "documents.move-summary-into-following-column",
              "Move {summary} into following column",
              { summary },
            )}
            onClick={() => moveBlockIntoFollowingColumn(section, index)}
          >
            {t("documents.col", "→ col")}
          </Button>
        ) : null}
      </div>
    );

    // DOC-25 pick-list rule editor (every block except page_break — the only
    // type without the key in the model). Stored layouts predate the key, so
    // this must key off the block type, never off key presence.
    const visibilitySupportsRule = block.type !== "page_break";
    const visibilityRule = visibilitySupportsRule ? (block.visible_when ?? null) : null;
    const visibilityControls = visibilitySupportsRule ? (
      <div data-testid="designer-visibility">
        <p className="cell-sub">{t("documents.visibility-show-this-block-only-when", "Visibility — show this block only when")}</p>
        <Field label={t("documents.field", "Field")} htmlFor="block-visible-when-field">
          <Select
            id="block-visible-when-field"
            aria-label={t("documents.visibility-field", "Visibility field")}
            value={visibilityRule?.field ?? ""}
            onChange={(event) => {
              const field = event.target.value;
              if (field === "") {
                patch({ visible_when: null } as Partial<DraftBlock>);
              } else {
                patch({
                  visible_when: {
                    field,
                    op: visibilityRule?.op ?? "is_set",
                    value: visibilityRule?.value ?? null,
                  },
                } as Partial<DraftBlock>);
              }
            }}
          >
            <option value="">{t("documents.always-show", "Always show")}</option>
            {groupedHeaderFields.map(([group, entries]) => (
              <optgroup key={group} label={codeLabel(group)}>
                {entries.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.label} ({entry.key})
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </Field>
        {visibilityRule ? (
          <>
            <Field label={t("documents.condition", "Condition")} htmlFor="block-visible-when-op">
              <Select
                id="block-visible-when-op"
                aria-label={t("documents.visibility-condition", "Visibility condition")}
                value={visibilityRule.op}
                onChange={(event) =>
                  patch({
                    visible_when: {
                      ...visibilityRule,
                      op: event.target.value as VisibleWhen["op"],
                    },
                  } as Partial<DraftBlock>)
                }
              >
                <option value="is_set">{t("documents.is-set", "Is set")}</option>
                <option value="is_not_set">{t("documents.is-not-set", "Is not set")}</option>
                <option value="equals">{t("documents.equals", "Equals")}</option>
                <option value="not_equals">{t("documents.does-not-equal", "Does not equal")}</option>
              </Select>
            </Field>
            {visibilityRule.op === "equals" || visibilityRule.op === "not_equals" ? (
              <Field label={t("common.value", "Value")} htmlFor="block-visible-when-value">
                <Input
                  id="block-visible-when-value"
                  aria-label={t("documents.visibility-value", "Visibility value")}
                  autoComplete="off"
                  maxLength={200}
                  value={visibilityRule.value ?? ""}
                  onChange={(event) =>
                    patch({
                      visible_when: { ...visibilityRule, value: event.target.value },
                    } as Partial<DraftBlock>)
                  }
                />
              </Field>
            ) : null}
            <div className="form-actions">
              <Button
                size="sm"
                data-testid="designer-visibility-clear"
                onClick={() => patch({ visible_when: null } as Partial<DraftBlock>)}
              >
                {t("documents.always-show", "Always show")}
              </Button>
            </div>
          </>
        ) : null}
      </div>
    ) : null;

    if (block.type === "column") {
      const columnBlock = block as ColumnBlock;
      return (
        <div className="designer-props">
          <p className="cell-sub">
            {BLOCK_TYPE_LABELS[block.type]} · {sectionName(section)} {index + 1}
          </p>
          <p className="cell-sub">{t("documents.columns-stack-their-blocks-vertically", "Columns stack their blocks vertically.")}</p>
          {moveControls}
          {visibilityControls}
          <Field
            label={t("common.position", "Position")}
            htmlFor="block-position"
            hint={t(
              "documents.places-the-column-in-its-row-align",
              "Places the column in its row; Align positions text inside blocks.",
            )}
          >
            <Select
              id="block-position"
              aria-label={t("documents.block-position", "Block position")}
              value={columnBlock.position}
              onChange={(event) =>
                patch({ position: event.target.value } as Partial<DraftBlock>)
              }
            >
              {POSITIONS.map((position) => (
                <option key={position} value={position}>
                  {codeLabel(position)}
                </option>
              ))}
            </Select>
          </Field>
          <WidthControls
            idPrefix="block"
            value={columnBlock.width_pct}
            onChange={(next) => patch({ width_pct: next } as Partial<DraftBlock>)}
          />
          <div className="form-actions">
            <Button
              size="sm"
              data-testid="designer-duplicate-block"
              onClick={() => duplicateBlock(locator)}
            >
              {t("documents.action-duplicate", "Duplicate")}
            </Button>
            <Button variant="danger" size="sm" onClick={() => removeBlock(locator)}>
              {t("documents.remove-block", "Remove block")}
            </Button>
          </div>
        </div>
      );
    }

    return (
      <div className="designer-props">
        <p className="cell-sub">
          {BLOCK_TYPE_LABELS[block.type]} · {sectionName(section)} {index + 1}
        </p>
        {required ? (
          <p className="cell-sub">{t(
            "documents.grid-lines-table-required-cannot-be-removed",
            "Grid lines table — required, cannot be removed.",
          )}</p>
        ) : null}
        {moveControls}

        {block.type === "text" ? (
          <Field label={t("documents.text", "Text")} htmlFor="block-text">
            <Textarea
              id="block-text"
              aria-label={t("documents.block-text", "Block text")}
              value={block.text}
              maxLength={2000}
              onChange={(event) => patch({ text: event.target.value } as Partial<DraftBlock>)}
            />
          </Field>
        ) : null}

        {block.type === "field" ? (
          <>
            <Field label={t("documents.field", "Field")} htmlFor="block-field">
              <Select
                id="block-field"
                aria-label={t("documents.field", "Field")}
                value={block.field}
                onChange={(event) =>
                  patch({ field: event.target.value, format: null } as Partial<DraftBlock>)
                }
              >
                {groupedHeaderFields.map(([group, entries]) => (
                  <optgroup key={group} label={codeLabel(group)}>
                    {entries.map((entry) => (
                      <option key={entry.key} value={entry.key}>
                        {entry.label} ({entry.key})
                      </option>
                    ))}
                  </optgroup>
                ))}
              </Select>
            </Field>
            <Field label={t("documents.format", "Format")} htmlFor="block-format">
              <FormatSelect
                id="block-format"
                ariaLabel={t("documents.field-format", "Field format")}
                entry={headerFields.find((e) => e.key === block.field)}
                value={block.format}
                onChange={(format) => patch({ format } as Partial<DraftBlock>)}
              />
            </Field>
            <Field label={t("documents.label", "Label")} htmlFor="block-label">
              <Input
                id="block-label"
                aria-label={t("documents.field-label", "Field label")}
                autoComplete="off"
                maxLength={100}
                value={block.label ?? ""}
                placeholder={headerFields.find((e) => e.key === block.field)?.label ?? ""}
                onChange={(event) =>
                  patch({
                    label: event.target.value === "" ? null : event.target.value,
                  } as Partial<DraftBlock>)
                }
              />
            </Field>
            <label className="check-control" htmlFor="block-show-label">
              <input
                id="block-show-label"
                type="checkbox"
                checked={block.show_label}
                onChange={(event) =>
                  patch({ show_label: event.target.checked } as Partial<DraftBlock>)
                }
              />
              <span>{t("documents.show-label", "Show label")}</span>
            </label>
          </>
        ) : null}

        {block.type === "barcode" ? (
          <>
            <Field label={t("documents.field", "Field")} htmlFor="block-barcode-field">
              <Select
                id="block-barcode-field"
                aria-label={t("documents.barcode-field", "Barcode field")}
                value={block.field}
                onChange={(event) =>
                  patch({ field: event.target.value } as Partial<DraftBlock>)
                }
              >
                {barcodeFields.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.label} ({entry.key})
                  </option>
                ))}
              </Select>
            </Field>
            <label className="check-control" htmlFor="block-human-readable">
              <input
                id="block-human-readable"
                type="checkbox"
                checked={block.human_readable}
                onChange={(event) =>
                  patch({ human_readable: event.target.checked } as Partial<DraftBlock>)
                }
              />
              <span>{t("documents.human-readable", "Human readable")}</span>
            </label>
          </>
        ) : null}

        {block.type === "qr" ? (
          <Field label={t("documents.field", "Field")} htmlFor="block-qr-field" hint={t("documents.text-barcode-capable", "Text, barcode-capable.")}>
            <Select
              id="block-qr-field"
              aria-label={t("documents.qr-field-2", "QR field")}
              value={block.field}
              onChange={(event) => patch({ field: event.target.value } as Partial<DraftBlock>)}
            >
              {barcodeFields.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.label} ({entry.key})
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        {block.type === "rule" ? (
          <Field label={t("documents.colour", "Colour")} htmlFor="block-rule-colour" hint={t("documents.line-colour-default-black", "Line colour; default black.")}>
            <span style={{ display: "flex", gap: "6px", alignItems: "center" }}>
              <input
                id="block-rule-colour"
                aria-label={t("documents.rule-colour", "Rule colour")}
                type="color"
                value={block.colour ?? "#000000"}
                onChange={(event) => patch({ colour: event.target.value } as Partial<DraftBlock>)}
              />
              <span className="cell-sub">{(block.colour ?? "#000000").toUpperCase()}</span>
            </span>
          </Field>
        ) : null}

        {block.type === "table" ? (
          <TableEditor
            block={block}
            catalogueFields={catalogue?.fields ?? []}
            allowedSources={catalogue?.allowed_table_sources ?? []}
            sourceLocked={section === "grid" && isOrderDocumentType(documentType)}
            onPatch={patch}
            onMoveColumn={(columnIndex, direction) => moveColumn(locator, columnIndex, direction)}
          />
        ) : null}

        {block.type === "totals" ? (
          <Field label={t("documents.totals-rows", "Totals rows")} htmlFor="block-totals-rows">
            <div id="block-totals-rows" style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              {(catalogue?.totals ?? []).map((entry) => (
                <label key={entry.key} className="check-control">
                  <input
                    type="checkbox"
                    aria-label={t("documents.totals-row-key", "Totals row {key}", { key: entry.key })}
                    checked={block.rows.includes(entry.key)}
                    onChange={(event) => {
                      const rows = event.target.checked
                        ? [...block.rows, entry.key]
                        : block.rows.filter((key) => key !== entry.key);
                      patch({ rows } as Partial<DraftBlock>);
                    }}
                  />
                  <span>
                    {entry.label} ({entry.key})
                  </span>
                </label>
              ))}
            </div>
          </Field>
        ) : null}

        {block.type === "spacer" ? (
          <Field label={t("documents.height-mm", "Height, mm")} htmlFor="block-spacer-height">
            <Input
              id="block-spacer-height"
              aria-label={t("documents.spacer-height-mm", "Spacer height, mm")}
              type="number"
              min={0}
              step="0.5"
              value={decimalString(block.height_mm)}
              onChange={(event) =>
                patch({ height_mm: event.target.value } as Partial<DraftBlock>)
              }
            />
          </Field>
        ) : null}

        {block.type === "page_break" ? (
          <p className="cell-sub">{t(
            "documents.page-break-forces-a-new-page-after",
            "Page break — forces a new page after this block.",
          )}</p>
        ) : null}

        {block.type !== "page_break" &&
        block.type !== "spacer" &&
        block.type !== "logo" &&
        // qr/rule carry no font fields in the model (extra=forbid): their only
        // style inputs are the QR field select and the rule colour above.
        block.type !== "qr" &&
        block.type !== "rule" ? (
          <FontControls value={fontValue} onPatch={(p) => patchBlockFont(locator, p)} idPrefix="block" />
        ) : null}

        {block.type === "logo" ? (
          <Field label={t("documents.align", "Align")} htmlFor="block-logo-align">
            <Select
              id="block-logo-align"
              aria-label={t("documents.logo-align", "Logo align")}
              value={block.align}
              onChange={(event) =>
                patch({ align: event.target.value } as Partial<DraftBlock>)
              }
            >
              {ALIGNS.map((align) => (
                <option key={align} value={align}>
                  {codeLabel(align)}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        {"position" in block ? (
          <Field
            label={t("common.position", "Position")}
            htmlFor="block-position"
            hint={t(
              "documents.places-the-block-in-its-row-align",
              "Places the block in its row; Align positions text inside it.",
            )}
          >
            <Select
              id="block-position"
              aria-label={t("documents.block-position", "Block position")}
              value={block.position}
              onChange={(event) =>
                patch({ position: event.target.value } as Partial<DraftBlock>)
              }
            >
              {POSITIONS.map((position) => (
                <option key={position} value={position}>
                  {codeLabel(position)}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        {block.type !== "page_break" && "width_pct" in block ? (
          <WidthControls
            idPrefix="block"
            hint={selected.columnBid ? t("documents.width-of-column", "Width % of column") : undefined}
            value={block.width_pct}
            onChange={(next) => patch({ width_pct: next } as Partial<DraftBlock>)}
          />
        ) : null}

        {visibilityControls}

        <div className="form-actions">
          <Button
            size="sm"
            data-testid="designer-duplicate-block"
            disabled={required}
            title={required ? t("documents.the-grid-lines-table-is-required", "The grid lines table is required") : undefined}
            onClick={() => duplicateBlock(locator)}
          >
            {t("documents.action-duplicate", "Duplicate")}
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={required}
            title={required ? t("documents.the-grid-lines-table-is-required", "The grid lines table is required") : undefined}
            onClick={() => removeBlock(locator)}
          >
            {t("documents.remove-block", "Remove block")}
          </Button>
          {required ? (
            <span className="cell-sub">
              {t(
                "documents.required-grid-table-removal-and-duplication-disabled",
                "Required grid table — removal and duplication disabled.",
              )}
            </span>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="designer-sticky-bar">
        <PageHeader
          title={t("documents.document-designer", "Document designer")}
          subtitle={`${DOCUMENT_TYPE_LABELS[documentType]} · ${scopeText}`}
          breadcrumbs={[
            { label: t("common.system", "System") },
            { label: t("documents.document-designer", "Document designer"), to: "/system/document-designer" },
            { label: t("documents.designer", "Designer") },
          ]}
          unsaved={isDirty}
          actions={
            <>
              <Link className="btn" to="/system/document-designer">
                {t("common.back", "Back")}
              </Link>
              <Button
                id="designer-page-setup-toggle"
                aria-expanded={pageSetupOpen}
                aria-controls="designer-page-setup-panel"
                onClick={() => setPageSetupOpen((open) => !open)}
              >
                {t("documents.page-setup", "Page setup")}
              </Button>
              <Button
                variant="primary"
                disabled={validationErrors.length > 0 || save.isPending}
                onClick={() => save.mutate()}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            {template.is_active ? (
              <Button
                disabled={commandMutation.isPending}
                onClick={() => commandMutation.mutate("deactivate")}
              >
                {t("common.action-deactivate", "Deactivate")}
              </Button>
            ) : (
              <Button
                disabled={commandMutation.isPending}
                onClick={() => commandMutation.mutate("activate")}
              >
                {t("common.action-activate", "Activate")}
              </Button>
            )}
            <Button
              disabled={template.is_default || commandMutation.isPending}
              onClick={() => commandMutation.mutate("set-default")}
            >
              {setDefaultLabel}
            </Button>
          </>
        }
      />

      {validationErrors.length > 0 ? (
        <div className="error-state" role="alert" data-testid="designer-errors">
          {t(
            "documents.the-layout-needs-attention-before-it-can",
            "The layout needs attention before it can be saved:",
          )}
          <ul>
            {validationErrors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {saveError ? (
        <div className="error-state" role="alert">
          {saveError}
        </div>
      ) : null}
      {canvasResolveError ? (
        <div className="error-state" role="alert" data-testid="designer-resolve-error">
          {canvasResolveError}
        </div>
      ) : null}
      {catalogueQuery.isError ? (
        <div className="error-state" role="alert">
          {apiErrorMessage(catalogueQuery.error, t(
            "documents.the-field-catalogue-could-not-be-loaded",
            "The field catalogue could not be loaded.",
          ))}
        </div>
      ) : null}

        <div className="designer-identity-row">
          <div className="designer-identity-field">
            <Field label={t("documents.template-name", "Template name")} htmlFor="designer-template-name" required>
              <Input
                id="designer-template-name"
                aria-label={t("documents.template-name", "Template name")}
                autoComplete="off"
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          </div>
          <div className="designer-identity-meta">
            <p className="cell-sub">
              {DOCUMENT_TYPE_LABELS[documentType]} · {scopeText} · {t("documents.version-version", "Version {version}", { version: template.version })}
            </p>
            <p>
              {template.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}{" · "}
              {template.is_default ? t("documents.default", "default") : t("documents.not-default", "not default")}
            </p>
            <p className="cell-sub">{t(
              "documents.assignment-is-fixed-at-creation-party-scope",
              "Assignment is fixed at creation — party scope cannot change.",
            )}</p>
          </div>
        </div>

            <div className="designer-tab-bar">
              <div
                className="designer-tab-list"
                role="tablist"
                aria-label={t("documents.designer-view", "Designer view")}
                onKeyDown={handleTabKeyDown}
              >
                <button
                  type="button"
                  role="tab"
                  id="designer-tab-canvas"
                  className="designer-tab"
                  aria-selected={canvasTab === "canvas"}
                  aria-controls="designer-panel-canvas"
                  tabIndex={canvasTab === "canvas" ? 0 : -1}
                  ref={canvasTabRef}
                  onClick={() => setCanvasTab("canvas")}
                >
                  {t("documents.action-canvas", "Canvas")}
                </button>
                <button
                  type="button"
                  role="tab"
                  id="designer-tab-preview"
                  className="designer-tab"
                  aria-selected={canvasTab === "preview"}
                  aria-controls="designer-panel-preview"
                  tabIndex={canvasTab === "preview" ? 0 : -1}
                  ref={previewTabRef}
                  onClick={() => setCanvasTab("preview")}
                >
                  {t("documents.action-preview", "Preview")}
                </button>
              </div>
              <span className="designer-tab-meta" aria-hidden="true">
                {canvasTab === "canvas"
                  ? isLabelDocumentType(documentType)
                    ? t("documents.label", "Label")
                    : t("documents.order-document", "Order document")
                  : (previewQuery.data?.template_name ?? t("documents.preview-saved-layout", "Preview — saved layout"))}
              </span>
            </div>
        {canvasTab === "preview" ? (
          <>
              <div className="designer-preview-toolbar">
                <Field label={t("documents.preview-data", "Preview data")} htmlFor="designer-preview-mode">
                  <SegmentedControl
                    label={t("documents.preview-data", "Preview data")}
                    options={[
                      { value: "sample", label: t("documents.sample-data", "Sample data") },
                      { value: "real", label: t("documents.real-record", "Real record") },
                    ]}
                    value={previewMode}
                    onChange={(value) => setPreviewMode(value === "real" ? "real" : "sample")}
                  />
                </Field>
                {documentType === "purchase_order" ? (
                  <Field label={t("common.purchase-order", "Purchase order")} htmlFor="designer-preview-record">
                    <Select
                      id="designer-preview-record"
                      aria-label={t("documents.preview-purchase-order", "Preview purchase order")}
                      value={recordId}
                      disabled={previewMode !== "real" || poRecordsQuery.isPending}
                      onChange={(event) => setRecordId(event.target.value)}
                    >
                      <option value="">{t("documents.select-purchase-order", "Select purchase order")}</option>
                      {(poRecordsQuery.data?.data ?? []).map((order) => (
                        <option key={order.id} value={order.id}>
                          {order.document_number} · {order.supplier_name ?? ""}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ) : documentType === "putaway_label" ? (
                  <Field label={t("common.location", "Location")} htmlFor="designer-preview-record">
                    <Select
                      id="designer-preview-record"
                      aria-label={t("documents.preview-location", "Preview location")}
                      value={recordId}
                      disabled={previewMode !== "real" || locationRecordsQuery.isPending}
                      onChange={(event) => setRecordId(event.target.value)}
                    >
                      <option value="">{t("common.select-location", "Select location")}</option>
                      {(locationRecordsQuery.data?.data ?? []).map((location) => (
                        <option key={location.id} value={location.id}>
                          {location.code}
                          {location.name ? ` · ${location.name}` : ""}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ) : (
                  <Field label={t("documents.real-record", "Real record")} htmlFor="designer-preview-record">
                    <Select
                      id="designer-preview-record"
                      aria-label={t("documents.preview-record", "Preview record")}
                      value=""
                      disabled
                    >
                      <option value="">{t("documents.sample-only", "Sample only")}</option>
                    </Select>
                  </Field>
                )}
              </div>
              {realPreviewUnsupported || isDirty ? (
                <div className="designer-preview-notes">
                  {realPreviewUnsupported ? (
                    <p className="cell-sub">{t("documents.sample-only-until-feature-15-16", "Sample only until feature 15/16.")}</p>
                  ) : null}
                  {isDirty ? (
                    <p className="cell-sub" role="note">
                      {t(
                        "documents.preview-shows-saved-layout-save-to-update",
                        "Preview shows saved layout — save to update.",
                      )}
                    </p>
                  ) : null}
                </div>
              ) : null}
          </>
        ) : null}

        {pageSetupOpen ? (
          <div
            id="designer-page-setup-panel"
            className="designer-setup-panel"
            role="region"
            aria-labelledby="designer-page-setup-toggle"
          >
            <div className="designer-setup-grid">
            <Field label={t("documents.page-preset", "Page preset")} htmlFor="designer-page-preset">
              <Select
                id="designer-page-preset"
                aria-label={t("documents.page-preset", "Page preset")}
                value={currentPreset}
                onChange={(event) => {
                  const preset = PAGE_PRESETS.find((p) => p.value === event.target.value);
                  if (preset) {
                    setPageWidth(preset.widthMm);
                    setPageHeight(preset.heightMm);
                  }
                }}
              >
                {PAGE_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.label}
                  </option>
                ))}
                <option value={CUSTOM_PAGE_PRESET}>{t("documents.custom", "Custom")}</option>
              </Select>
            </Field>
            <Field label={t("documents.width-mm", "Width, mm")} htmlFor="designer-width-mm" required>
              <Input
                id="designer-width-mm"
                aria-label={t("documents.page-width-mm", "Page width, mm")}
                type="number"
                min={1}
                max={1000}
                step="0.5"
                value={pageWidth}
                onChange={(event) => setPageWidth(event.target.value)}
              />
            </Field>
            <Field label={t("documents.height-mm", "Height, mm")} htmlFor="designer-height-mm" required>
              <Input
                id="designer-height-mm"
                aria-label={t("documents.page-height-mm", "Page height, mm")}
                type="number"
                min={1}
                max={1000}
                step="0.5"
                value={pageHeight}
                onChange={(event) => setPageHeight(event.target.value)}
              />
            </Field>
            <Field label={t("documents.margin-mm", "Margin, mm")} htmlFor="designer-margin-mm">
              <span style={{ display: "flex", gap: "6px" }}>
                <Select
                  id="designer-margin-preset"
                  aria-label={t("documents.margin-preset", "Margin preset")}
                  value={margin}
                  onChange={(event) => setMargin(event.target.value)}
                >
                  {marginOptions.map((option) => (
                    <option key={option} value={option}>
                      {t("documents.option-mm", "{option} mm", { option })}
                    </option>
                  ))}
                </Select>
                <Input
                  id="designer-margin-mm"
                  aria-label={t("documents.margin-mm", "Margin, mm")}
                  type="number"
                  min={0}
                  max={200}
                  step="0.5"
                  value={margin}
                  onChange={(event) => setMargin(event.target.value)}
                />
              </span>
            </Field>
            </div>
          </div>
        ) : null}
      </div>

      <div className="designer-layout">
        <div className="stack">
          <Panel aria-labelledby="designer-canvas-title">
            <PanelHead title={t("documents.canvas", "Canvas")} id="designer-canvas-title" meta={isLabelDocumentType(documentType) ? t("documents.label", "Label") : t("documents.order-document", "Order document")} />
            <div
              role="tabpanel"
              id="designer-panel-canvas"
              aria-labelledby="designer-tab-canvas"
              tabIndex={0}
              hidden={canvasTab !== "canvas"}
            >
            <PanelBody>
              {canvasTab === "canvas" ? (
                <>
              <div className="designer-view-bar">
                <SegmentedControl
                  label={t("documents.canvas-view", "Canvas view")}
                  options={[
                    { value: "document", label: t("common.document", "Document"), testId: "designer-view-document" },
                    { value: "structure", label: t("documents.structure", "Structure"), testId: "designer-view-structure" },
                  ]}
                  value={viewMode}
                  onChange={(value) =>
                    setViewMode(value === "structure" ? "structure" : "document")
                  }
                />
              </div>
              {viewMode === "document" ? (
                lastResolved ? (
                  <>
                  <div
                    className="designer-palette"
                    data-testid="designer-palette"
                    role="toolbar"
                    aria-label={t("documents.add-element", "Add element")}
                  >
                    <span className="designer-canvas-meta">{t("documents.add-element", "Add element")}</span>
                    {PALETTE_TYPES.map((type) => {
                      const allowed = allowedSectionsFor(type);
                      const disabled =
                        allowed.length === 0 ||
                        (type === "table" &&
                          documentType !== undefined &&
                          isOrderDocumentType(documentType) &&
                          gridHasLinesTable);
                      return (
                        <Button
                          key={type}
                          size="sm"
                          data-testid={`designer-palette-${type}`}
                          disabled={disabled}
                          title={
                            disabled
                              ? t(
                                "documents.not-available-here-because-of-the-section",
                                "Not available here because of the section or grid rules",
                              )
                              : undefined
                          }
                          onClick={() => openPalette(type)}
                        >
                          + {PALETTE_LABELS[type] ?? BLOCK_TYPE_LABELS[type]}
                        </Button>
                      );
                    })}
                  </div>
                  <DesignerCanvas
                    data={lastResolved}
                    showingLastValid={canvasStale}
                    selectedPath={selectedCanvasPath}
                    onBlockClick={handleCanvasBlockClick}
                    onBackgroundClick={handleCanvasBackgroundClick}
                    canUndo={undoStack.length > 0}
                    canRedo={redoStack.length > 0}
                    onUndo={() => applyHistoryStep("undo")}
                    onRedo={() => applyHistoryStep("redo")}
                    resolveBlockBid={resolveCanvasBlockBid}
                    onBlockMove={handleCanvasBlockMove}
                    onBlockResize={handleCanvasBlockResize}
                  />
                  </>
                ) : canvasStale ? (
                  <div className="designer-canvas">
                    <span className="designer-canvas-badge is-stale" role="status">
                      {t("documents.showing-last-valid-layout", "Showing last valid layout")}
                    </span>
                    <p className="cell-sub">{t("documents.no-valid-draft-layout-to-render-yet", "No valid draft layout to render yet.")}</p>
                  </div>
                ) : (
                  <p className="cell-sub">{t("documents.loading-document-2", "Loading document…")}</p>
                )
              ) : (
              <div
                className="designer-sheet"
                style={{
                  aspectRatio: `${Number(pageWidth) || 210} / ${Number(pageHeight) || 297}`,
                }}
              >
                {SECTION_ORDER.map((section) => {
                  const blocks = sections[section];
                  return (
                    <div
                      key={section}
                      className="designer-zone"
                      data-testid={`designer-zone-${section}`}
                      onDragOver={(event) =>
                        handleGuideDragOver(
                          event,
                          { kind: "section", section, index: blocks.length },
                          section,
                          blocks.length,
                        )
                      }
                      onDragLeave={() => {
                        setInsertTarget(null);
                        clearDragGuides();
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        dropBlockAt(
                          resolveDropTarget(
                            event,
                            { kind: "section", section, index: blocks.length },
                            blocks.length,
                            section,
                          ),
                        );
                      }}
                    >
                      {dragBid && guideSection === section ? (
                        <div className="designer-guides" aria-hidden="true">
                          {guideXs.map((x) => (
                            <span
                              key={x}
                              className="designer-guide-line"
                              style={{ left: `${x}px` }}
                            />
                          ))}
                          {snappedGuideX !== null ? (
                            <span
                              className="designer-guide-line is-snapped"
                              style={{ left: `${snappedGuideX}px` }}
                            />
                          ) : null}
                        </div>
                      ) : null}
                      <div className="designer-zone-head">
                        <span>{SECTION_LABELS[section]}</span>
                        <span style={{ display: "flex", gap: "6px" }}>
                          <Button
                            size="sm"
                            data-testid={`add-block-${section}`}
                            aria-label={t(
                              "documents.add-block-to-section",
                              "Add block to {section}",
                              { section: SECTION_LABELS[section] },
                            )}
                            onClick={() => setPickerSection(section)}
                          >
                            {t("documents.block", "+ block")}
                          </Button>
                          <Button
                            size="sm"
                            data-testid={`add-column-${section}`}
                            aria-label={t(
                              "documents.add-column-to-section",
                              "Add column to {section}",
                              { section: SECTION_LABELS[section] },
                            )}
                            onClick={() => addColumnToSection(section)}
                          >
                            {t("documents.column-2", "+ column")}
                          </Button>
                        </span>
                      </div>
                      {blocks.length === 0 ? (
                        <p className="cell-sub">{t("documents.empty-no-blocks", "Empty — no blocks.")}</p>
                      ) : null}
                      {groupDraftBlocks(blocks).map((row, rowIndex) => (
                        <div
                          key={rowIndex}
                          style={{
                            display: "flex",
                            flexWrap: "nowrap",
                            alignItems: "flex-start",
                            gap: "6px",
                            width: "100%",
                          }}
                        >
                          {row.map((block) => {
                            const bid = block._bid ?? "";
                            const blockLocator: BlockLocator = { section, bid };
                            const index = blocks.findIndex(
                              (candidate) => candidate._bid === bid,
                            );
                            const required = isRequiredGridTable(section, block, documentType);
                            const summary = blockSummary(block);
                            if (block.type === "column") {
                              const columnBlock = block as ColumnBlock;
                              const innerBlocks = innerBlocksOf(block);
                              const besideColumn =
                                insertTarget?.kind === "section" &&
                                insertTarget.targetBid === bid &&
                                Boolean(insertTarget.beside);
                              return (
                                <div
                                  key={bid}
                                  style={{
                                    ...draftRowWrapperStyle(block, row),
                                    ...(besideColumn ? { position: "relative" as const } : {}),
                                  }}
                                  data-guide-bid={bid}
                                  data-guide-scope="section"
                                  data-guide-index={index}
                                >
                                  {besideColumn ? (
                                    <div
                                      className={`insertion-line-vertical${insertTarget?.beside === "before" ? " is-before" : " is-after"}`}
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  <div
                                    className={`designer-block-card${locatorsEqual(selectedLocator, blockLocator) ? " is-selected" : ""}`}
                                    data-testid="designer-column"
                                    data-bid={bid}
                                    data-column-bid={bid}
                                    style={{ flexDirection: "column", alignItems: "stretch" }}
                                    onClick={() => setSelectedLocator(blockLocator)}
                                    onDragOver={(event) =>
                                      handleGuideDragOver(
                                        event,
                                        { kind: "column", columnBid: bid, index: innerBlocks.length },
                                        section,
                                        innerBlocks.length,
                                        true,
                                        { bid, index, scope: "section" },
                                      )
                                    }
                                    onDrop={(event) => {
                                      event.preventDefault();
                                      event.stopPropagation();
                                      dropBlockAt(
                                        resolveDropTarget(
                                          event,
                                          { kind: "column", columnBid: bid, index: innerBlocks.length },
                                          innerBlocks.length,
                                          section,
                                          { bid, index, scope: "section" },
                                        ),
                                      );
                                    }}
                                  >
                                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
                                      <span
                                        className="designer-grip"
                                        draggable
                                        title={t("documents.drag-to-move-this-column", "Drag to move this column")}
                                        aria-label={t("documents.drag-summary", "Drag {summary}", { summary })}
                                        onDragStart={(event) => {
                                          setDragBid(bid);
                                          setSelectedLocator(blockLocator);
                                          event.dataTransfer.effectAllowed = "move";
                                          event.dataTransfer.setData("text/plain", bid);
                                        }}
                                        onDragEnd={() => {
                                          setDragBid(null);
                                          setInsertTarget(null);
                                          clearDragGuides();
                                        }}
                                      >
                                        {t("documents.drag", "Drag")}
                                      </span>
                                      <span className="designer-block-main">
                                        <strong>{t("documents.column", "Column")}</strong> <span>{`${columnBlock.width_pct}%`}</span>
                                      </span>
                                    </div>
                                    {innerBlocks.length === 0 ? (
                                      <p className="cell-sub">{t("documents.empty-column-drop-blocks-here", "Empty column — drop blocks here.")}</p>
                                    ) : null}
                                    {groupDraftBlocks(innerBlocks as unknown as DraftBlock[]).map((innerRow, innerRowIndex) => (
                                      <div key={innerRowIndex} style={{ display: "flex", flexWrap: "nowrap", alignItems: "flex-start", gap: "6px", width: "100%" }}>
                                        {innerRow.map((inner) => {
                                          const innerBid = inner._bid ?? "";
                                          const innerLocator: BlockLocator = { section, columnBid: bid, bid: innerBid };
                                          const innerIndex = innerBlocks.findIndex((candidate) => candidate._bid === innerBid);
                                          const innerSummary = blockSummary(inner);
                                          const besideInner =
                                            insertTarget?.kind === "column" &&
                                            insertTarget.columnBid === bid &&
                                            insertTarget.targetBid === innerBid &&
                                            Boolean(insertTarget.beside);
                                          return (
                                            <div key={innerBid} style={{ ...draftRowWrapperStyle(inner, innerRow), ...(besideInner ? { position: "relative" as const } : {}) }} data-guide-bid={innerBid} data-guide-scope="column" data-guide-column-bid={bid} data-guide-index={innerIndex}>
                                              {besideInner ? (
                                                <div className={`insertion-line-vertical${insertTarget?.beside === "before" ? " is-before" : " is-after"}`} aria-hidden="true" />
                                              ) : insertTarget?.kind === "column" && insertTarget.columnBid === bid && insertTarget.index === innerIndex && !insertTarget.beside ? (
                                                <div className="insertion-line" aria-hidden="true" />
                                              ) : null}
                                              <div
                                                className={`designer-block-card${locatorsEqual(selectedLocator, innerLocator) ? " is-selected" : ""}`}
                                                data-testid="designer-block"
                                                data-bid={innerBid}
                                                onClick={(event) => { event.stopPropagation(); setSelectedLocator(innerLocator); }}
                                                onDragOver={(event) => handleGuideDragOver(event, { kind: "column", columnBid: bid, index: innerIndex }, section, innerBlocks.length, true, { bid: innerBid, index: innerIndex, scope: "column", columnBid: bid })}
                                                onDrop={(event) => { event.preventDefault(); event.stopPropagation(); dropBlockAt(resolveDropTarget(event, { kind: "column", columnBid: bid, index: innerIndex }, innerBlocks.length, section, { bid: innerBid, index: innerIndex, scope: "column", columnBid: bid })); }}
                                              >
                                                <span
                                                  className="designer-grip"
                                                  draggable
                                                  title={t("documents.drag-to-move-this-block", "Drag to move this block")}
                                                  aria-label={t("documents.drag-inner-summary", "Drag {innerSummary}", { innerSummary })}
                                                  onDragStart={(event) => { setDragBid(innerBid); setSelectedLocator(innerLocator); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", innerBid); }}
                                                  onDragEnd={() => { setDragBid(null); setInsertTarget(null); clearDragGuides(); }}
                                                >{t("documents.drag", "Drag")}</span>
                                                <span className="designer-block-main">
                                                  <strong>{BLOCK_TYPE_LABELS[inner.type]}</strong> <span>{innerSummary}</span>
                                                </span>
                                              </div>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    ))}
                                    {insertTarget?.kind === "column" && insertTarget.columnBid === bid && insertTarget.index === innerBlocks.length && innerBlocks.length > 0 && !insertTarget.beside ? (
                                      <div className="insertion-line" aria-hidden="true" />
                                    ) : null}
                                  </div>
                                </div>
                              );
                            }
                            const besideTop =
                              insertTarget?.kind === "section" &&
                              insertTarget.targetBid === bid &&
                              Boolean(insertTarget.beside);
                            return (
                              <div
                                key={bid}
                                style={{
                                  ...draftRowWrapperStyle(block, row),
                                  ...(besideTop ? { position: "relative" as const } : {}),
                                }}
                                data-guide-bid={bid}
                                data-guide-scope="section"
                                data-guide-index={index}
                              >
                            {besideTop ? (
                              <div
                                className={`insertion-line-vertical${insertTarget?.beside === "before" ? " is-before" : " is-after"}`}
                                aria-hidden="true"
                              />
                            ) : insertTarget?.kind === "section" &&
                            insertTarget.section === section &&
                            insertTarget.index === index &&
                            !insertTarget.beside ? (
                              <div className="insertion-line" aria-hidden="true" />
                            ) : null}
                            <div
                              className={`designer-block-card${locatorsEqual(selectedLocator, blockLocator) ? " is-selected" : ""}`}
                              data-testid="designer-block"
                              data-bid={bid}
                              onClick={() => setSelectedLocator(blockLocator)}
                              onDragOver={(event) =>
                                handleGuideDragOver(
                                  event,
                                  { kind: "section", section, index },
                                  section,
                                  blocks.length,
                                  true,
                                  { bid, index, scope: "section" },
                                )
                              }
                              onDrop={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                dropBlockAt(
                                  resolveDropTarget(
                                    event,
                                    { kind: "section", section, index },
                                    blocks.length,
                                    section,
                                    { bid, index, scope: "section" },
                                  ),
                                );
                              }}
                            >
                              <span
                                className="designer-grip"
                                draggable
                                title={t("documents.drag-to-move-this-block", "Drag to move this block")}
                                aria-label={t("documents.drag-summary", "Drag {summary}", { summary })}
                                onDragStart={(event) => {
                                  setDragBid(bid);
                                  setSelectedLocator(blockLocator);
                                  event.dataTransfer.effectAllowed = "move";
                                  event.dataTransfer.setData("text/plain", bid);
                                }}
                                onDragEnd={() => {
                                  setDragBid(null);
                                  setInsertTarget(null);
                                  clearDragGuides();
                                }}
                              >
                                {t("documents.drag", "Drag")}
                              </span>
                              <span className="designer-block-main">
                                <strong>{BLOCK_TYPE_LABELS[block.type]}</strong>{" "}
                                <span>{summary}</span>
                                {required ? (
                                  <span className="cell-sub">
                                    {" · "}
                                    {t("documents.grid-lines-table-required", "grid lines table — required.")}
                                  </span>
                                ) : null}
                              </span>
                            </div>
                              </div>
                            );
                          })}
                        </div>
                      ))}
                      {insertTarget?.kind === "section" &&
                      insertTarget.section === section &&
                      insertTarget.index === blocks.length &&
                      blocks.length > 0 &&
                      !insertTarget.beside ? (
                        <div className="insertion-line" aria-hidden="true" />
                      ) : null}
                    </div>
                  );
                })}
              </div>
              )}
                </>
              ) : null}
            </PanelBody>
            </div>

            <div
              role="tabpanel"
              id="designer-panel-preview"
              aria-labelledby="designer-tab-preview"
              tabIndex={0}
              hidden={canvasTab !== "preview"}
              data-testid="designer-preview-pane"
            >
            <PanelBody>
              {canvasTab === "preview" ? (
                previewQuery.isPending ? (
                  <p className="cell-sub">{t("documents.loading-preview", "Loading preview…")}</p>
                ) : previewQuery.isError ? (
                  <div className="error-state" role="alert">
                    {apiErrorMessage(previewQuery.error, t("documents.the-preview-could-not-be-loaded", "The preview could not be loaded."))}
                  </div>
                ) : previewQuery.data ? (
                  <DocumentRenderer data={previewQuery.data} mode="preview" scaleToFit />
                ) : null
              ) : null}
            </PanelBody>
            </div>
          </Panel>
        </div>

        <aside aria-label={t("documents.block-properties", "Block properties")}>
          <Panel aria-labelledby="designer-properties-title">
            <PanelHead title={t("documents.block-properties", "Block properties")} id="designer-properties-title" meta={t("documents.selected-block", "Selected block")} />
            <PanelBody>{renderProperties()}</PanelBody>
          </Panel>
        </aside>
      </div>

      <Dialog
        open={pickerSection !== null}
        onClose={() => setPickerSection(null)}
        aria-label={t("documents.add-block", "Add block")}
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("documents.add-block", "Add block")}</span>
            <h2 className="dialog-title">
              {pickerSection ? SECTION_LABELS[pickerSection] : t("documents.block-2", "Block")}
            </h2>
            <p className="dialog-sub">{t(
              "documents.choose-a-block-type-to-insert-at",
              "Choose a block type to insert at the end of this section.",
            )}</p>
          </div>
        </div>
        <div className="dialog-body">
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            {pickerSection
              ? allowedBlockTypesFor(pickerSection, documentType).map((type) => {
                  const blockedByGridRule =
                    type === "table" &&
                    pickerSection === "grid" &&
                    isOrderDocumentType(documentType) &&
                    gridHasLinesTable;
                  return (
                    <Button
                      key={type}
                      disabled={blockedByGridRule}
                      onClick={() => addBlock(type)}
                    >
                      {blockedByGridRule
                        ? t(
                          "documents.block-type-grid-lines-table-already-present-required",
                          "{blockType} — grid lines table already present (required)",
                          { blockType: BLOCK_TYPE_LABELS[type] },
                        )
                        : `+ ${BLOCK_TYPE_LABELS[type]}`}
                    </Button>
                  );
                })
              : null}
          </div>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setPickerSection(null)}>{t("common.action-cancel", "Cancel")}</Button>
        </div>
      </Dialog>

      <Dialog
        open={palettePick !== null}
        onClose={() => setPalettePick(null)}
        aria-label={t("documents.add-element", "Add element")}
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("documents.add-element", "Add element")}</span>
            <h2 className="dialog-title">
              {palettePick
                ? PALETTE_LABELS[palettePick.type] ?? BLOCK_TYPE_LABELS[palettePick.type]
                : t("documents.element", "Element")}
            </h2>
            <p className="dialog-sub">
              {t(
                "documents.choose-the-section-the-element-is-added",
                "Choose the section — the element is added at the end of it.",
              )}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {palettePick ? (
            <Field label={t("common.section", "Section")} htmlFor="add-element-section">
              <Select
                id="add-element-section"
                aria-label={t("documents.target-section", "Target section")}
                data-testid="add-element-section"
                value={palettePick.section}
                onChange={(event) =>
                  setPalettePick({
                    ...palettePick,
                    section: event.target.value as LayoutSection,
                  })
                }
              >
                {allowedSectionsFor(palettePick.type).map((section) => (
                  <option key={section} value={section}>
                    {SECTION_LABELS[section]}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
        </div>
        <div className="dialog-foot">
          <Button
            data-testid="add-element-confirm"
            onClick={() => {
              if (palettePick) {
                addBlockTo(palettePick.section, palettePick.type);
              }
              setPalettePick(null);
            }}
          >
            {t("documents.add-element", "Add element")}
          </Button>
          <Button onClick={() => setPalettePick(null)}>{t("common.action-cancel", "Cancel")}</Button>
        </div>
      </Dialog>
    </>
  );
}

interface TableEditorProps {
  block: TableBlock;
  catalogueFields: FieldCatalogueEntry[];
  allowedSources: string[];
  sourceLocked: boolean;
  onPatch: (patch: Partial<DraftBlock>) => void;
  onMoveColumn: (columnIndex: number, direction: -1 | 1) => void;
}

function TableEditor({
  block,
  catalogueFields,
  allowedSources,
  sourceLocked,
  onPatch,
  onMoveColumn,
}: TableEditorProps) {
  const sourceFields = catalogueFields.filter((entry) => entry.scope === block.source);

  const patchColumn = (columnIndex: number, patch: Partial<TableColumn>) => {
    const columns = block.columns.map((column, index) =>
      index === columnIndex ? { ...column, ...patch } : column,
    );
    onPatch({ columns } as Partial<DraftBlock>);
  };

  const removeColumn = (columnIndex: number) => {
    onPatch({
      columns: block.columns.filter((_, index) => index !== columnIndex),
    } as Partial<DraftBlock>);
  };

  const addColumn = () => {
    const used = new Set(block.columns.map((column) => column.field));
    const next =
      sourceFields.find((entry) => !used.has(entry.key)) ?? sourceFields[0];
    if (!next) {
      return;
    }
    onPatch({
      columns: [
        ...block.columns,
        {
          field: next.key,
          label: null,
          format: null,
          width_pct: 10,
          font_family: "sans",
          size_pt: 10,
          bold: false,
          italic: false,
          align: "left",
        },
      ],
    } as Partial<DraftBlock>);
  };

  return (
    <>
      <Field label={t("common.source", "Source")} htmlFor="block-table-source">
        <Select
          id="block-table-source"
          aria-label={t("documents.table-source", "Table source")}
          value={block.source}
          disabled={sourceLocked}
          onChange={(event) =>
            onPatch({ source: event.target.value } as Partial<DraftBlock>)
          }
        >
          {(allowedSources.length > 0 ? allowedSources : ["lines", "charges", "vat_summary"]).map(
            (source) => (
              <option key={source} value={source}>
                {codeLabel(source)}
              </option>
            ),
          )}
        </Select>
      </Field>
      {sourceLocked ? (
        <p className="cell-sub">{t("documents.the-grid-table-source-is-fixed-to", "The grid table source is fixed to lines.")}</p>
      ) : null}
      <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        {block.columns.map((column, columnIndex) => {
          const entry = sourceFields.find((candidate) => candidate.key === column.field);
          return (
            <div key={columnIndex} className="designer-column-row">
              <p className="cell-sub">
                {t(
                  "documents.column-column-index-field",
                  "Column {columnIndex}: {field}",
                  { columnIndex: columnIndex + 1, field: column.field },
                )}
              </p>
              <Field label={t("documents.field", "Field")} htmlFor={`column-${columnIndex}-field`}>
                <Select
                  id={`column-${columnIndex}-field`}
                  aria-label={t("documents.field-for-column-field", "Field for column {field}", { field: column.field })}
                  value={column.field}
                  onChange={(event) => {
                    const nextEntry = sourceFields.find(
                      (candidate) => candidate.key === event.target.value,
                    );
                    patchColumn(columnIndex, {
                      field: event.target.value,
                      format: null,
                      align:
                        nextEntry?.kind === "money" || nextEntry?.kind === "quantity"
                          ? "right"
                          : column.align,
                    });
                  }}
                >
                  {sourceFields.map((candidate) => (
                    <option key={candidate.key} value={candidate.key}>
                      {candidate.label} ({candidate.key})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t("documents.format", "Format")} htmlFor={`column-${columnIndex}-format`}>
                <FormatSelect
                  id={`column-${columnIndex}-format`}
                  ariaLabel={t("documents.format-for-column-field", "Format for column {field}", { field: column.field })}
                  entry={entry}
                  value={column.format}
                  onChange={(format) => patchColumn(columnIndex, { format })}
                />
              </Field>
              <Field label={t("documents.label", "Label")} htmlFor={`column-${columnIndex}-label`}>
                <Input
                  id={`column-${columnIndex}-label`}
                  aria-label={t("documents.label-for-column-field", "Label for column {field}", { field: column.field })}
                  autoComplete="off"
                  maxLength={100}
                  value={column.label ?? ""}
                  placeholder={entry?.label ?? ""}
                  onChange={(event) =>
                    patchColumn(columnIndex, {
                      label: event.target.value === "" ? null : event.target.value,
                    })
                  }
                />
              </Field>
              <Field label={t("documents.colour", "Colour")} htmlFor={`column-${columnIndex}-colour`}>
                <input
                  id={`column-${columnIndex}-colour`}
                  aria-label={t("documents.colour-for-column-field", "Colour for column {field}", { field: column.field })}
                  type="color"
                  value={column.colour ?? "#000000"}
                  onChange={(event) => patchColumn(columnIndex, { colour: event.target.value })}
                />
              </Field>
              <span style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                <Select
                  aria-label={t("documents.font-for-column-field", "Font for column {field}", { field: column.field })}
                  value={column.font_family}
                  onChange={(event) =>
                    patchColumn(columnIndex, {
                      font_family: event.target.value as TableColumn["font_family"],
                    })
                  }
                >
                  {FONT_FAMILIES.map((family) => (
                    <option key={family} value={family}>
                      {FONT_FAMILY_LABELS[family]}
                    </option>
                  ))}
                </Select>
                <Select
                  aria-label={t("documents.align-for-column-field", "Align for column {field}", { field: column.field })}
                  value={column.align}
                  onChange={(event) =>
                    patchColumn(columnIndex, {
                      align: event.target.value as TableColumn["align"],
                    })
                  }
                >
                  {ALIGNS.map((align) => (
                    <option key={align} value={align}>
                      {codeLabel(align)}
                    </option>
                  ))}
                </Select>
                <Input
                  aria-label={t(
                    "documents.width-percent-for-column-field",
                    "Width percent for column {field}",
                    { field: column.field },
                  )}
                  type="number"
                  min={5}
                  max={100}
                  step={1}
                  value={column.width_pct}
                  style={{ width: "72px" }}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    if (Number.isFinite(next)) {
                      patchColumn(columnIndex, { width_pct: next });
                    }
                  }}
                />
                <Button
                  size="sm"
                  aria-pressed={column.bold}
                  variant={column.bold ? "primary" : "default"}
                  onClick={() => patchColumn(columnIndex, { bold: !column.bold })}
                >
                  B
                </Button>
                <Button
                  size="sm"
                  aria-label={t("documents.move-column-field-up", "Move column {field} up", { field: column.field })}
                  disabled={columnIndex === 0}
                  onClick={() => onMoveColumn(columnIndex, -1)}
                >
                  ↑
                </Button>
                <Button
                  size="sm"
                  aria-label={t("documents.move-column-field-down", "Move column {field} down", { field: column.field })}
                  disabled={columnIndex === block.columns.length - 1}
                  onClick={() => onMoveColumn(columnIndex, 1)}
                >
                  ↓
                </Button>
                <Button
                  size="sm"
                  aria-label={t("documents.remove-column-field", "Remove column {field}", { field: column.field })}
                  onClick={() => removeColumn(columnIndex)}
                >
                  ×
                </Button>
              </span>
            </div>
          );
        })}
      </div>
      <div className="form-actions">
        <Button size="sm" onClick={addColumn}>
          {t("documents.add-column", "Add column")}
        </Button>
      </div>
    </>
  );
}
