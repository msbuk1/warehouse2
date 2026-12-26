import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Select } from "@/components/ui/select";
import { DocumentRenderer } from "./document-renderer";
import type { ResolvedDocument } from "./schemas";

/**
 * Slice 1 WYSIWYG canvas. Renders the resolved draft document through the one
 * browser renderer (`DocumentRenderer`, preview mode) at true millimetre
 * proportions, scaled by the zoom, with mm rulers and a margin guide.
 * Slice 2 adds the optional interaction layer (block click -> path, selected
 * highlight, background click clears) without a second renderer.
 */

const MM_TO_PX = 96 / 25.4;
const RULER_PX = 26;
const MIN_TICK_SPACING_PX = 4;
const MIN_ZOOM = 0.1;
const VIEWPORT_PADDING_PX = 10;

const ZOOM_OPTIONS = [
  { value: "fit", label: "FIT" },
  { value: "50", label: "50%" },
  { value: "75", label: "75%" },
  { value: "100", label: "100%" },
  { value: "125", label: "125%" },
  { value: "150", label: "150%" },
  { value: "200", label: "200%" },
] as const;

function Ruler({
  orientation,
  lengthMm,
  zoom,
}: {
  orientation: "h" | "v";
  lengthMm: number;
  zoom: number;
}) {
  const lengthPx = lengthMm * MM_TO_PX * zoom;
  const mmPx = MM_TO_PX * zoom;
  // Drop ticks that would be closer than ~4 px apart at the current zoom.
  const showMinor = mmPx >= MIN_TICK_SPACING_PX;
  const showMedium = mmPx * 5 >= MIN_TICK_SPACING_PX;
  const totalMm = Math.max(0, Math.floor(lengthMm));

  const ticks: ReactNode[] = [];
  const labels: ReactNode[] = [];
  let lastLabelRight = Number.NEGATIVE_INFINITY;
  let lastLabelBottom = Number.NEGATIVE_INFINITY;
  for (let mm = 0; mm <= totalMm; mm += 1) {
    const major = mm % 10 === 0;
    const medium = !major && mm % 5 === 0;
    if (!major && medium && !showMedium) continue;
    if (!major && !medium && !showMinor) continue;
    const pos = mm * mmPx;
    const tickLength = major ? 12 : medium ? 8 : 4;
    const kind = major ? "major" : medium ? "medium" : "minor";
    if (orientation === "h") {
      ticks.push(
        <line
          key={`tick-${mm}`}
          className="designer-ruler-tick"
          data-tick-kind={kind}
          data-mm={mm}
          x1={pos}
          x2={pos}
          y1={RULER_PX}
          y2={RULER_PX - tickLength}
        />,
      );
    } else {
      ticks.push(
        <line
          key={`tick-${mm}`}
          className="designer-ruler-tick"
          data-tick-kind={kind}
          data-mm={mm}
          x1={RULER_PX}
          x2={RULER_PX - tickLength}
          y1={pos}
          y2={pos}
        />,
      );
    }
    if (!major) continue;
    if (orientation === "h") {
      // Place the label left-to-right, flipping the final ticks to an
      // end-anchored box, and skip any label that would collide with the
      // previous one (tight zooms crowd the 10 mm majors at the page end).
      const labelWidth = `${mm}`.length * 6 + 6;
      let x1 = pos + 2;
      if (x1 + labelWidth > lengthPx) {
        x1 = pos - 2 - labelWidth;
      }
      if (x1 < 0 || x1 < lastLabelRight + 4) {
        continue;
      }
      lastLabelRight = x1 + labelWidth;
      labels.push(
        <text
          key={`label-${mm}`}
          className="designer-ruler-label"
          x={x1}
          y={9}
        >
          {mm}
        </text>,
      );
    } else {
      const labelBottom = pos + 8;
      if (pos !== 0 && pos < lastLabelBottom + 4) {
        continue;
      }
      lastLabelBottom = labelBottom;
      labels.push(
        <text key={`label-${mm}`} className="designer-ruler-label" x={2} y={labelBottom}>
          {mm}
        </text>,
      );
    }
  }

  return (
    <div
      data-testid={orientation === "h" ? "designer-ruler-h" : "designer-ruler-v"}
      className={`designer-ruler designer-ruler-${orientation}`}
      style={
        orientation === "h"
          ? { width: `${lengthPx}px`, height: `${RULER_PX}px` }
          : { width: `${RULER_PX}px`, height: `${lengthPx}px` }
      }
    >
      <svg
        width={orientation === "h" ? lengthPx : RULER_PX}
        height={orientation === "h" ? RULER_PX : lengthPx}
        aria-hidden="true"
      >
        {ticks}
        {labels}
      </svg>
    </div>
  );
}

export interface DesignerCanvasProps {
  data: ResolvedDocument;
  /** Draft invalid or resolve failed: the canvas keeps its last good render. */
  showingLastValid?: boolean;
  /** Slice 2: path of the selected block in the rendered snapshot. */
  selectedPath?: string | null;
  /** Slice 2: block wrapper click (renderer path identity). */
  onBlockClick?: (path: string) => void;
  /** Slice 2: page background / viewport padding click clears selection. */
  onBackgroundClick?: () => void;
}

export function DesignerCanvas({
  data,
  showingLastValid = false,
  selectedPath = null,
  onBlockClick,
  onBackgroundClick,
}: DesignerCanvasProps) {
  const [zoomChoice, setZoomChoice] = useState<string>("100");
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const interaction = onBlockClick
    ? { selectedPath, onBlockClick }
    : undefined;

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) {
      return;
    }
    const measure = () =>
      setViewport({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const widthMm = Number(data.page.width_mm);
  const heightMm = Number(data.page.height_mm);
  const marginMm = Number(data.page.margin_mm);
  const widthPx = widthMm * MM_TO_PX;
  const heightPx = heightMm * MM_TO_PX;
  const marginPx = marginMm * MM_TO_PX;

  // FIT fits both axes inside the viewport (rulers and padding excluded),
  // capped at 1 (never enlarge past true size).
  const fitZoom = useMemo(() => {
    if (!viewport || widthPx <= 0 || heightPx <= 0) {
      return 1;
    }
    const availableWidth =
      viewport.width - RULER_PX - VIEWPORT_PADDING_PX * 2;
    const availableHeight =
      viewport.height - RULER_PX - VIEWPORT_PADDING_PX * 2;
    if (availableWidth <= 0 || availableHeight <= 0) {
      return MIN_ZOOM;
    }
    return Math.min(availableWidth / widthPx, availableHeight / heightPx, 1);
  }, [heightPx, viewport, widthPx]);

  const zoom =
    zoomChoice === "fit"
      ? Math.min(1, Math.max(MIN_ZOOM, fitZoom))
      : Number(zoomChoice) / 100;

  const marginLabel = Number.isFinite(marginMm)
    ? String(Number(marginMm.toFixed(2)))
    : data.page.margin_mm;

  return (
    <div data-testid="designer-canvas" className="designer-canvas">
      <div className="designer-canvas-toolbar">
        {data.sample ? (
          <span
            className="designer-canvas-badge"
            data-testid="designer-sample-badge"
          >
            SAMPLE DATA
          </span>
        ) : null}
        <span className="designer-canvas-meta">MARGIN {marginLabel} MM</span>
        {showingLastValid ? (
          <span
            className="designer-canvas-badge is-stale"
            data-testid="designer-stale-badge"
            role="status"
          >
            SHOWING LAST VALID LAYOUT
          </span>
        ) : null}
        <label
          className="designer-canvas-zoom"
          data-testid="designer-zoom"
          htmlFor="designer-zoom-select"
        >
          <span className="designer-canvas-meta">ZOOM</span>
          <Select
            id="designer-zoom-select"
            aria-label="Zoom"
            value={zoomChoice}
            onChange={(event) => setZoomChoice(event.target.value)}
          >
            {ZOOM_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </label>
      </div>

      <div
        className="designer-canvas-viewport"
        ref={viewportRef}
        onClick={(event) => {
          // Spec (addendum sec. 1): only page background / viewport padding
          // clears selection — ruler and corner clicks keep it.
          const target = event.target as Element;
          if (
            target.closest(".designer-ruler") ||
            target.closest(".designer-ruler-corner")
          ) {
            return;
          }
          onBackgroundClick?.();
        }}
      >
        <div className="designer-canvas-grid">
          <div
            className="designer-ruler-corner"
            data-testid="designer-ruler-corner"
            style={{ width: `${RULER_PX}px`, height: `${RULER_PX}px` }}
          >
            MM
          </div>
          <Ruler orientation="h" lengthMm={widthMm} zoom={zoom} />
          <Ruler orientation="v" lengthMm={heightMm} zoom={zoom} />
          <div
            data-testid="designer-page"
            className="designer-canvas-page"
            style={{
              width: `${widthPx * zoom}px`,
              height: `${heightPx * zoom}px`,
            }}
          >
            <div
              className="designer-canvas-page-scaler"
              style={{
                width: `${widthPx}px`,
                height: `${heightPx}px`,
                transform: `scale(${zoom})`,
                transformOrigin: "top left",
              }}
            >
              <DocumentRenderer
                data={data}
                mode="preview"
                interaction={interaction}
              />
              <div
                data-testid="designer-margin-guide"
                className="designer-margin-guide"
                style={{
                  top: `${marginPx}px`,
                  left: `${marginPx}px`,
                  right: `${marginPx}px`,
                  bottom: `${marginPx}px`,
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
