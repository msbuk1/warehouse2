import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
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
} from "./schemas";
import { SECTION_ORDER } from "./constants";

const MM_TO_PX = 96 / 25.4;
const PT_TO_PX = 96 / 72;

const FONT_STACKS: Record<FontFamily, string> = {
  sans: "Arial, Helvetica, sans-serif",
  serif: "'Times New Roman', Times, serif",
  mono: "'Courier New', monospace",
};

function fontStyle(block: ResolvedFontBlock): CSSProperties {
  return {
    fontFamily: FONT_STACKS[block.font_family],
    fontSize: `${block.size_pt * PT_TO_PX}px`,
    fontWeight: block.bold ? 700 : 400,
    fontStyle: block.italic ? "italic" : "normal",
    textAlign: block.align,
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

/**
 * Group consecutive blocks while cumulative width stays at or under 100%.
 * A block with position center/right is isolated in its own row (break
 * before and after); position places the block in its row, while `align`
 * aligns content inside it.
 */
function groupBlocks(blocks: ResolvedBlock[]): ResolvedBlock[][] {
  const rows: ResolvedBlock[][] = [];
  let current: ResolvedBlock[] = [];
  let used = 0;
  for (const block of blocks) {
    if (block.kind === "page_break") {
      if (current.length > 0) {
        rows.push(current);
        current = [];
        used = 0;
      }
      rows.push([block]);
      continue;
    }
    if (isIsolatedPosition(block)) {
      if (current.length > 0) {
        rows.push(current);
        current = [];
        used = 0;
      }
      rows.push([block]);
      continue;
    }
    const width = blockWidth(block);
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
        <span>[ NO BARCODE VALUE ]</span>
      )}
    </div>
  );
}

function BlockView({
  block,
  mode,
}: {
  block: ResolvedBlock;
  mode: "print" | "preview";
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
          {groupBlocks(block.blocks).map((row, rowIndex) => (
            <div
              key={rowIndex}
              style={{
                display: "flex",
                flexWrap: "nowrap",
                alignItems: "flex-start",
                width: "100%",
              }}
            >
              {row.map((inner, innerIndex) => (
                <div
                  key={innerIndex}
                  data-position={blockPosition(inner)}
                  data-block-kind={inner.kind}
                  style={{
                    width: `${blockWidth(inner)}%`,
                    flexShrink: 0,
                    marginLeft: row.length === 1 ? soloMarginLeft(inner) : undefined,
                  }}
                >
                  <BlockView block={inner} mode={mode} />
                </div>
              ))}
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
              [ COMPANY LOGO ]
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
                      border: "1px solid #999999",
                      padding: "3px 5px",
                      fontWeight: column.bold ? 700 : 600,
                      ...fontStyle(column),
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
                          border: "1px solid #999999",
                          padding: "3px 5px",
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
        <div style={{ width: "100%", ...fontStyle(block) }}>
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
          [ PAGE BREAK ]
        </div>
      );
  }
}

function SectionFlow({
  section,
  blocks,
  mode,
}: {
  section: LayoutSection;
  blocks: ResolvedBlock[];
  mode: "print" | "preview";
}) {
  if (blocks.length === 0) {
    return null;
  }
  return (
    <div data-doc-section={section}>
      {groupBlocks(blocks).map((row, rowIndex) => (
        <div
          key={rowIndex}
          style={{
            display: "flex",
            flexWrap: "nowrap",
            alignItems: "flex-start",
            width: "100%",
          }}
        >
          {row.map((block, blockIndex) => (
            <div
              key={blockIndex}
              data-position={blockPosition(block)}
              data-block-kind={block.kind}
              style={{
                width: `${blockWidth(block)}%`,
                flexShrink: 0,
                marginLeft: row.length === 1 ? soloMarginLeft(block) : undefined,
              }}
            >
              <BlockView block={block} mode={mode} />
            </div>
          ))}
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
}

export function DocumentRenderer({ data, mode, scaleToFit = false }: DocumentRendererProps) {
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
        />
      ))}
    </div>
  );

  return (
    <div data-testid="document-renderer" data-mode={mode} ref={wrapRef} style={{ width: "100%" }}>
      {mode === "print" ? (
        <>
          <div className="doc-repeat-header">
            <SectionFlow section="page_header" blocks={data.sections.page_header ?? []} mode={mode} />
          </div>
          {sheet}
          <div className="doc-repeat-footer">
            <SectionFlow section="page_footer" blocks={data.sections.page_footer ?? []} mode={mode} />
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
