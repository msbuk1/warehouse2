import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import JsBarcode from "jsbarcode";

import { companyLogoUrl } from "./api";
import type {
  FontFamily,
  LayoutSection,
  Position,
  ResolvedBlock,
  ResolvedDocument,
  ResolvedFontBlock,
  ResolvedQrBlock,
} from "./schemas";
import { SECTION_ORDER } from "./constants";
import { plainCase } from "@/lib/wording";

const MM_TO_PX = 96 / 25.4;
const PT_TO_PX = 96 / 72;

/** Light table styling, matched by render_pdf.py (_SHADE and _RULE). */
const SHADE = "#edeff2";
const RULE = "1px solid #c7ccd1";
/** Browsers drop backgrounds when printing unless a page asks for them. */
const SHADED: CSSProperties = {
  background: SHADE,
  printColorAdjust: "exact",
  WebkitPrintColorAdjust: "exact",
};

const FONT_STACKS: Record<FontFamily, string> = {
  sans: "'Liberation Sans'",
  serif: "'Liberation Serif'",
  mono: "'Liberation Mono'",
};

function fontStyle(block: ResolvedFontBlock): CSSProperties {
  return {
    fontFamily: FONT_STACKS[block.font_family],
    fontSize: `${block.size_pt * PT_TO_PX}px`,
    fontWeight: block.bold ? 700 : 400,
    fontStyle: block.italic ? "italic" : "normal",
    textAlign: block.align,
    // Slice 4 colour: only present when non-default, so default-black blocks
    // keep byte-identical styles. Barcode bars stay black; the human-readable
    // text follows currentColor (see globals.css).
    ...(block.colour ? { color: block.colour } : {}),
  };
}

function blockWidth(block: ResolvedBlock): number {
  if (block.kind === "page_break") {
    return 100;
  }
  return block.width_pct;
}

function blockPosition(block: ResolvedBlock): Position | undefined {
  return "position" in block ? block.position : undefined;
}

function isIsolatedPosition(block: ResolvedBlock): boolean {
  const position = blockPosition(block);
  return position === "center" || position === "right";
}

/** Margin-left for a solo-row block: centre/right placement (row semantics
 * mirror the PDF renderer: a non-left block is isolated in its own row). */
function soloMarginLeft(block: ResolvedBlock): string | undefined {
  const position = blockPosition(block);
  const width = blockWidth(block);
  if (position === "center") {
    return `calc((100% - ${width}%)/2)`;
  }
  if (position === "right") {
    return `calc(100% - ${width}%)`;
  }
  return undefined;
}

/** Printed documents leave out these tables when they have no rows, like the PDF. */
function isEmptyOptionalTable(block: ResolvedBlock): boolean {
  return (
    block.kind === "table" &&
    (block.source === "charges" || block.source === "vat_summary") &&
    block.rows.length === 0
  );
}

interface IndexedResolvedBlock {
  block: ResolvedBlock;
  /** Position in the section/column array (renderer identity path segment). */
  index: number;
}

/**
 * Group consecutive blocks while cumulative width stays at or under 100%.
 * A block with position center/right is isolated in its own row (break
 * before and after); position places the block in its row, while `align`
 * aligns content inside it. Each entry keeps its original array index so the
 * interaction layer can map a rendered block back to its layout path.
 */
function groupBlocks(
  blocks: ResolvedBlock[],
  mode: "print" | "preview",
): IndexedResolvedBlock[][] {
  const rows: IndexedResolvedBlock[][] = [];
  let current: IndexedResolvedBlock[] = [];
  let used = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    // DOC-25: a block whose rule failed never enters the flow — canvas,
    // preview and print reflow identically. The original index is kept so
    // path -> bid mapping stays stable.
    if (
      !block ||
      ("visible" in block && block.visible === false) ||
      (mode === "print" && isEmptyOptionalTable(block))
    ) {
      continue;
    }
    const entry = { block, index };
    if (block.kind === "page_break") {
      if (current.length > 0) {
        rows.push(current);
        current = [];
        used = 0;
      }
      rows.push([entry]);
      continue;
    }
    if (isIsolatedPosition(block)) {
      if (current.length > 0) {
        rows.push(current);
        current = [];
        used = 0;
      }
      rows.push([entry]);
      continue;
    }
    const width = blockWidth(block);
    if (current.length > 0 && used + width > 100) {
      rows.push(current);
      current = [];
      used = 0;
    }
    current.push(entry);
    used += width;
  }
  if (current.length > 0) {
    rows.push(current);
  }
  return rows;
}

/**
 * Slice 2 interaction layer (DOCUMENT canvas only). Absent -> wrapper divs
 * render byte-for-byte identical markup to slice 1 (no data-block-path, no
 * handlers, no extra class), so print and PREVIEW stay untouched.
 */
export interface DocumentInteraction {
  selectedPath?: string | null;
  onBlockClick: (path: string) => void;
}

interface InteractionAttributes {
  "data-block-path"?: string;
  className?: string;
  onClick?: (event: MouseEvent<HTMLDivElement>) => void;
}

function interactionAttributes(
  interaction: DocumentInteraction | undefined,
  path: string | undefined,
): InteractionAttributes {
  if (!interaction || !path) {
    return {};
  }
  return {
    "data-block-path": path,
    className: interaction.selectedPath === path ? "is-selected" : undefined,
    onClick: (event) => {
      event.stopPropagation();
      interaction.onBlockClick(path);
    },
  };
}

function BarcodeBlockView({ block }: { block: Extract<ResolvedBlock, { kind: "barcode" }> }) {
  const ref = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (!ref.current || !block.value) {
      return;
    }
    try {
      JsBarcode(ref.current, block.value, {
        format: "CODE128",
        displayValue: block.human_readable,
        margin: 0,
        width: 2,
        height: 36,
        fontSize: 12,
      });
    } catch {
      // Invalid barcode payloads render as an empty strip, never a crash.
    }
  }, [block.value, block.human_readable]);

  return (
    <div style={{ width: "100%", ...fontStyle(block) }}>
      {block.value ? (
        <svg
          ref={ref}
          aria-label={`Barcode ${block.value}`}
          style={{ width: "100%", height: "auto", display: "block" }}
        />
      ) : (
        <span>No barcode value</span>
      )}
    </div>
  );
}

function QrBlockView({ block }: { block: ResolvedQrBlock }) {
  const rows = block.matrix;
  const count = rows.length;
  if (!block.value || count === 0) {
    return (
      <div
        style={{
          width: "100%",
          textAlign: "center",
          fontFamily: FONT_STACKS.sans,
          fontSize: "10px",
        }}
      >
        No QR value
      </div>
    );
  }
  // Same matrix and quiet zone (4 modules) as the ReportLab renderer: the
  // backend encoded it once in resolve(), so both renderers draw identically.
  const border = 4;
  const total = count + border * 2;
  const modules: Array<{ x: number; y: number }> = [];
  for (let row = 0; row < count; row += 1) {
    const line = rows[row] ?? "";
    for (let col = 0; col < line.length; col += 1) {
      if (line[col] === "1") {
        modules.push({ x: col + border, y: row + border });
      }
    }
  }
  return (
    <svg
      aria-label={`QR ${block.value}`}
      viewBox={`0 0 ${total} ${total}`}
      shapeRendering="crispEdges"
      style={{ width: "100%", height: "auto", aspectRatio: "1 / 1", display: "block" }}
    >
      <rect x={0} y={0} width={total} height={total} fill="#ffffff" />
      {modules.map((module, index) => (
        <rect key={index} x={module.x} y={module.y} width={1} height={1} fill="#000000" />
      ))}
    </svg>
  );
}

function BlockView({
  block,
  mode,
  interaction,
  blockPath,
}: {
  block: ResolvedBlock;
  mode: "print" | "preview";
  interaction?: DocumentInteraction;
  blockPath?: string;
}) {
  switch (block.kind) {
    case "column":
      return (
        <div
          data-kind="column"
          data-position={block.position}
          style={{
            display: "flex",
            flexDirection: "column",
            width: "100%",
          }}
        >
          {groupBlocks(block.blocks, mode).map((row, rowIndex) => (
            <div
              key={rowIndex}
              style={{
                display: "flex",
                flexWrap: "nowrap",
                alignItems: "flex-start",
                width: "100%",
              }}
            >
              {row.map(({ block: inner, index: innerIndex }) => {
                const innerPath =
                  blockPath === undefined ? undefined : `${blockPath}:${innerIndex}`;
                return (
                  <div
                    key={innerIndex}
                    data-position={blockPosition(inner)}
                    data-block-kind={inner.kind}
                    style={{
                      width: `${blockWidth(inner)}%`,
                      flexShrink: 0,
                      marginLeft: row.length === 1 ? soloMarginLeft(inner) : undefined,
                    }}
                    {...interactionAttributes(interaction, innerPath)}
                  >
                    <BlockView block={inner} mode={mode} />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      );
    case "logo": {
      if (!block.has_logo) {
        if (mode === "print") {
          return <div style={{ width: "100%" }} aria-hidden="true" />;
        }
        return (
          <div
            style={{
              width: "100%",
              textAlign: block.align,
            }}
          >
            <div
              style={{
                border: "1px dashed #666666",
                padding: "10px 6px",
                textAlign: "center",
                fontFamily: FONT_STACKS.sans,
                fontSize: "10px",
                color: "#333333",
              }}
            >
              Company logo
            </div>
          </div>
        );
      }
      return (
        <div style={{ width: "100%", textAlign: block.align }}>
          <img
            src={companyLogoUrl(block.logo_sha256)}
            alt="Company logo"
            style={{ width: "100%", display: "block" }}
          />
        </div>
      );
    }
    case "text":
      return (
        <div style={{ width: "100%", whiteSpace: "pre-wrap", ...fontStyle(block) }}>
          {block.text}
        </div>
      );
    case "field":
      return (
        <div style={{ width: "100%", ...fontStyle(block) }}>
          {block.label ? (
            <div style={{ fontSize: "0.85em" }}>{block.label}</div>
          ) : null}
          <div style={{ whiteSpace: "pre-wrap" }}>{block.value}</div>
        </div>
      );
    case "table":
      return (
        <div style={{ width: "100%" }}>
          <table
            style={{
              width: "100%",
              borderCollapse: "collapse",
              tableLayout: "fixed",
              fontFamily: FONT_STACKS.sans,
              fontSize: `${10 * PT_TO_PX}px`,
              color: "#000000",
            }}
          >
            <colgroup>
              {block.columns.map((column) => (
                <col key={column.field} style={{ width: `${column.width_pct}%` }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {block.columns.map((column) => (
                  <th
                    key={column.field}
                    scope="col"
                    style={{
                      ...fontStyle(column),
                      ...SHADED,
                      borderBottom: RULE,
                      padding: "6px 5px",
                      fontWeight: 700,
                    }}
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => {
                    const column = block.columns[cellIndex];
                    return (
                      <td
                        key={cellIndex}
                        style={{
                          borderBottom: RULE,
                          padding: "6px 5px",
                          verticalAlign: "top",
                          whiteSpace: "pre-line",
                          ...(column ? fontStyle(column) : {}),
                        }}
                      >
                        {cell}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "totals":
      return (
        <div style={{ width: "100%", borderTop: RULE, ...fontStyle(block) }}>
          {block.rows.map((row) => (
            <div
              key={row.key}
              style={{
                display: "flex",
                justifyContent:
                  block.align === "right"
                    ? "space-between"
                    : block.align === "center"
                      ? "center"
                      : "flex-start",
                gap: "12px",
                padding: "4px 5px",
                ...(row.key === "grand_total"
                  ? { ...SHADED, borderTop: "1px solid #000000", fontWeight: 700 }
                  : {}),
              }}
            >
              <span>{row.label}</span>
              <span>{row.value}</span>
            </div>
          ))}
        </div>
      );
    case "barcode":
      return <BarcodeBlockView block={block} />;
    case "qr":
      return (
        <div style={{ width: "100%" }}>
          <QrBlockView block={block} />
        </div>
      );
    case "rule":
      // Fixed 0.5 mm line (matches the ReportLab _RuleFlowable height).
      return (
        <div
          aria-hidden="true"
          style={{
            width: "100%",
            borderTop: `0.5mm solid ${block.colour ?? "#000000"}`,
          }}
        />
      );
    case "spacer":
      return (
        <div
          aria-hidden="true"
          style={{
            width: "100%",
            height: `${Number(block.height_mm) * MM_TO_PX}px`,
          }}
        />
      );
    case "page_break":
      if (mode === "print") {
        return <div style={{ breakAfter: "page" }} aria-hidden="true" />;
      }
      return (
        <div
          style={{
            width: "100%",
            borderTop: "2px dashed #000000",
            padding: "4px 0",
            textAlign: "center",
            fontFamily: FONT_STACKS.sans,
            fontSize: "9px",
            color: "#000000",
          }}
        >
          Page break
        </div>
      );
  }
}

function SectionFlow({
  section,
  blocks,
  mode,
  interaction,
}: {
  section: LayoutSection;
  blocks: ResolvedBlock[];
  mode: "print" | "preview";
  interaction?: DocumentInteraction;
}) {
  if (blocks.length === 0) {
    return null;
  }
  // Canvas-only chips for DOC-25 hidden blocks: they never enter the flow
  // (groupBlocks skipped them), so this affordance must not affect layout.
  // Absent the interaction prop nothing here renders -> print DOM unchanged.
  const hiddenEntries = interaction
    ? blocks
        .map((block, index) => ({ block, index }))
        .filter(({ block }) => "visible" in block && block.visible === false)
    : [];
  return (
    <div
      data-doc-section={section}
      style={hiddenEntries.length > 0 ? { position: "relative" } : undefined}
    >
      {hiddenEntries.length > 0 ? (
        <div className="designer-hidden-chips">
          {hiddenEntries.map(({ block, index }) => {
            const path = `${section}:${index}`;
            const isHiddenSelected = interaction?.selectedPath === path;
            return (
              <button
                key={index}
                type="button"
                className={`designer-hidden-chip${isHiddenSelected ? " is-selected" : ""}`}
                data-block-path={path}
                data-testid="designer-hidden-chip"
                onClick={(event) => {
                  event.stopPropagation();
                  interaction?.onBlockClick(path);
                }}
              >
                Hidden: {plainCase(block.kind.replaceAll("_", " ").toUpperCase(), false)}
              </button>
            );
          })}
        </div>
      ) : null}
      {groupBlocks(blocks, mode).map((row, rowIndex) => (
        <div
          key={rowIndex}
          style={{
            display: "flex",
            flexWrap: "nowrap",
            alignItems: "flex-start",
            width: "100%",
          }}
        >
          {row.map(({ block, index }) => {
            const blockPath = `${section}:${index}`;
            return (
              <div
                key={index}
                data-position={blockPosition(block)}
                data-block-kind={block.kind}
                style={{
                  width: `${blockWidth(block)}%`,
                  flexShrink: 0,
                  marginLeft: row.length === 1 ? soloMarginLeft(block) : undefined,
                }}
                {...interactionAttributes(interaction, blockPath)}
              >
                <BlockView
                  block={block}
                  mode={mode}
                  interaction={interaction}
                  blockPath={blockPath}
                />
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export interface DocumentRendererProps {
  data: ResolvedDocument;
  mode: "print" | "preview";
  /** Scale the sheet down to the available width (designer preview). */
  scaleToFit?: boolean;
  /** Slice 2: canvas-only click/selection layer. Absent -> unchanged DOM. */
  interaction?: DocumentInteraction;
}

export function DocumentRenderer({
  data,
  mode,
  scaleToFit = false,
  interaction,
}: DocumentRendererProps) {
  const widthPx = Number(data.page.width_mm) * MM_TO_PX;
  const heightPx = Number(data.page.height_mm) * MM_TO_PX;
  const marginPx = Number(data.page.margin_mm) * MM_TO_PX;

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [availableWidth, setAvailableWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!scaleToFit || !wrapRef.current) {
      return;
    }
    const element = wrapRef.current;
    const measure = () => setAvailableWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [scaleToFit]);

  const scale =
    scaleToFit && availableWidth && widthPx > 0
      ? Math.min(1, availableWidth / widthPx)
      : 1;

  const flowSections = SECTION_ORDER.filter(
    (section) =>
      !(mode === "print" && (section === "page_header" || section === "page_footer")),
  );

  const sheet = (
    <div
      style={{
        width: `${widthPx}px`,
        minHeight: mode === "print" ? undefined : `${heightPx}px`,
        height: mode === "print" ? undefined : `${heightPx}px`,
        padding: `${marginPx}px`,
        boxSizing: "border-box",
        background: "#ffffff",
        color: "#000000",
        fontFamily: FONT_STACKS.sans,
      }}
    >
      {flowSections.map((section) => (
        <SectionFlow
          key={section}
          section={section}
          blocks={data.sections[section] ?? []}
          mode={mode}
          interaction={interaction}
        />
      ))}
    </div>
  );

  return (
    <div data-testid="document-renderer" data-mode={mode} ref={wrapRef} style={{ width: "100%" }}>
      {mode === "print" ? (
        <>
          <div className="doc-repeat-header">
            <SectionFlow
              section="page_header"
              blocks={data.sections.page_header ?? []}
              mode={mode}
              interaction={interaction}
            />
          </div>
          {sheet}
          <div className="doc-repeat-footer">
            <SectionFlow
              section="page_footer"
              blocks={data.sections.page_footer ?? []}
              mode={mode}
              interaction={interaction}
            />
          </div>
        </>
      ) : scaleToFit ? (
        <div
          style={{
            position: "relative",
            width: "100%",
            height: `${heightPx * scale}px`,
            overflow: "hidden",
          }}
        >
          <div
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              transform: `scale(${scale})`,
              transformOrigin: "top left",
            }}
          >
            {sheet}
          </div>
        </div>
      ) : (
        sheet
      )}
    </div>
  );
}
