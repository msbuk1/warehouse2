import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { t } from "@/lib/labels";
import { DocumentRenderer } from "./document-renderer";
import type { LayoutSection, ResolvedDocument } from "./schemas";

/**
 * Slice 1 WYSIWYG canvas. Renders the resolved draft document through the one
 * browser renderer (`DocumentRenderer`, preview mode) at true millimetre
 * proportions, scaled by the zoom, with mm rulers and a margin guide.
 * Slice 2 adds the optional interaction layer (block click -> path, selected
 * highlight, background click clears) without a second renderer.
 * Slice 3 adds canvas-only overlays (ghost, drop indicator, alignment guides,
 * resize handle) and pointer drag / resize / keyboard nudge support; the
 * renderer itself carries no slice-3 responsibilities.
 */

const MM_TO_PX = 96 / 25.4;
const RULER_PX = 26;
const MIN_TICK_SPACING_PX = 4;
const MIN_ZOOM = 0.1;
const VIEWPORT_PADDING_PX = 10;
const DRAG_THRESHOLD_PX = 4;
const SNAP_MM_TOLERANCE = 1;
const RESIZE_HANDLE_WIDTH_PX = 8;

const ZOOM_OPTIONS = [
  { value: "fit", label: t("documents.fit", "Fit") },
  { value: "50", label: "50%" },
  { value: "75", label: "75%" },
  { value: "100", label: "100%" },
  { value: "125", label: "125%" },
  { value: "150", label: "150%" },
  { value: "200", label: "200%" },
] as const;

const MemoDocumentRenderer = memo(DocumentRenderer);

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

/** Slice 3: drop target expressed in rendered block bids / section name. */
export type CanvasDropTarget =
  | { kind: "before"; targetBid: string }
  | { kind: "after"; targetBid: string }
  | { kind: "column"; targetBid: string }
  | { kind: "section"; section: LayoutSection };

interface CanvasRectPx {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface GuideLine {
  x: number;
  snapped: boolean;
}

interface DropIndicatorOverlay {
  orientation: "vertical" | "horizontal";
  left: number;
  top: number;
  width: number;
  height: number;
}

interface GestureOverlay {
  ghost: CanvasRectPx | null;
  ghostKind: "move" | "resize";
  indicator: DropIndicatorOverlay | null;
  guides: GuideLine[];
}

interface SelectedRect extends CanvasRectPx {
  containerWidthPx: number;
}

interface DropHit {
  kind: "before" | "after" | "column" | "section";
  path?: string;
  section?: LayoutSection;
  indicator: DropIndicatorOverlay;
}

interface DragSession {
  pointerId: number;
  sourcePath: string;
  sourceKind: string;
  startX: number;
  startY: number;
  active: boolean;
  sourceBid: string | null;
  blockWidth: number;
  blockHeight: number;
  grabOffsetX: number;
  grabOffsetY: number;
  target: DropHit | null;
}

interface ResizeSession {
  pointerId: number;
  path: string;
  pointerMoved: boolean;
  startRect: SelectedRect;
  lastWidthPct: number | null;
}

function rectToPagePx(rect: DOMRect, scalerRect: DOMRect, zoom: number): CanvasRectPx {
  return {
    left: (rect.left - scalerRect.left) / zoom,
    top: (rect.top - scalerRect.top) / zoom,
    width: rect.width / zoom,
    height: rect.height / zoom,
  };
}

function findWrapperByPath(scaler: HTMLElement, path: string): HTMLElement | null {
  const wrappers = scaler.querySelectorAll<HTMLElement>("[data-block-path]");
  for (const wrapper of wrappers) {
    if (wrapper.dataset.blockPath === path) {
      return wrapper;
    }
  }
  return null;
}

function snapPagePxToMm(px: number): number {
  return Math.round(px / MM_TO_PX) * MM_TO_PX;
}

function collectAlignmentTargets(
  scaler: HTMLElement,
  scalerRect: DOMRect,
  zoom: number,
  excludePath: string,
  pageWidthMm: number,
  marginMm: number,
): number[] {
  const targets = new Set<number>();
  targets.add(marginMm);
  targets.add(pageWidthMm / 2);
  targets.add(pageWidthMm - marginMm);
  const wrappers = scaler.querySelectorAll<HTMLElement>("[data-block-path]");
  for (const wrapper of wrappers) {
    const path = wrapper.dataset.blockPath ?? "";
    if (!path) continue;
    if (path === excludePath || path.startsWith(`${excludePath}:`)) continue;
    const rect = wrapper.getBoundingClientRect();
    if (rect.width <= 0) continue;
    targets.add((rect.left - scalerRect.left) / zoom / MM_TO_PX);
    targets.add((rect.right - scalerRect.left) / zoom / MM_TO_PX);
  }
  return [...targets]
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b)
    .filter((value, index, array) => index === 0 || Math.abs(value - array[index - 1]) > 0.001);
}

function hitTestDrop({
  scaler,
  scalerRect,
  clientX,
  clientY,
  zoom,
  sourcePath,
  sourceKind,
}: {
  scaler: HTMLElement;
  scalerRect: DOMRect;
  clientX: number;
  clientY: number;
  zoom: number;
  sourcePath: string;
  sourceKind: string;
}): DropHit | null {
  const elements = document.elementsFromPoint(clientX, clientY);
  let blockEl: HTMLElement | null = null;
  let blockPath: string | null = null;
  let sectionEl: HTMLElement | null = null;
  for (const element of elements) {
    if (!(element instanceof Element)) continue;
    if (!scaler.contains(element)) continue;
    const wrapper = element.closest<HTMLElement>("[data-block-path]");
    if (wrapper && scaler.contains(wrapper)) {
      const path = wrapper.dataset.blockPath ?? "";
      if (!path) continue;
      if (path === sourcePath || path.startsWith(`${sourcePath}:`)) {
        return null;
      }
      blockEl = wrapper;
      blockPath = path;
      break;
    }
    if (!sectionEl) {
      const section = element.closest<HTMLElement>("[data-doc-section]");
      if (section && scaler.contains(section)) {
        sectionEl = section;
      }
    }
  }
  if (blockEl && blockPath) {
    const blockKind = blockEl.dataset.blockKind ?? "";
    const rect = blockEl.getBoundingClientRect();
    const pageRect = rectToPagePx(rect, scalerRect, zoom);
    const fraction = rect.width > 0 ? (clientX - rect.left) / rect.width : 0.5;
    const parts = blockPath.split(":");
    const isColumn = blockKind === "column";
    const verticalIndicatorAt = (xPagePx: number): DropIndicatorOverlay => {
      const snappedX = snapPagePxToMm(xPagePx);
      return {
        orientation: "vertical",
        left: snappedX - 1,
        top: pageRect.top,
        width: 2,
        height: Math.max(1, pageRect.height),
      };
    };
    let kind: DropHit["kind"];
    let targetPath = blockPath;
    let indicator: DropIndicatorOverlay;
    if (isColumn) {
      if (fraction < 0.25) {
        kind = "before";
        indicator = verticalIndicatorAt(pageRect.left);
      } else if (fraction > 0.75) {
        kind = "after";
        indicator = verticalIndicatorAt(pageRect.left + pageRect.width);
      } else {
        kind = "column";
        indicator = {
          orientation: "horizontal",
          left: pageRect.left,
          top: snapPagePxToMm(pageRect.top + pageRect.height) - 1,
          width: Math.max(1, pageRect.width),
          height: 2,
        };
      }
    } else if (fraction < 0.25) {
      kind = "before";
      indicator = verticalIndicatorAt(pageRect.left);
    } else if (fraction > 0.75) {
      kind = "after";
      indicator = verticalIndicatorAt(pageRect.left + pageRect.width);
    } else if (parts.length === 3) {
      kind = "column";
      targetPath = `${parts[0]}:${parts[1]}`;
      const parentEl = findWrapperByPath(scaler, targetPath);
      const parentRect = parentEl
        ? rectToPagePx(parentEl.getBoundingClientRect(), scalerRect, zoom)
        : pageRect;
      indicator = {
        orientation: "horizontal",
        left: parentRect.left,
        top: snapPagePxToMm(parentRect.top + parentRect.height) - 1,
        width: Math.max(1, parentRect.width),
        height: 2,
      };
    } else {
      kind = fraction <= 0.5 ? "before" : "after";
      indicator = verticalIndicatorAt(
        kind === "before" ? pageRect.left : pageRect.left + pageRect.width,
      );
    }
    if (sourceKind === "column" || sourceKind === "page_break") {
      if (kind === "column") return null;
      if ((kind === "before" || kind === "after") && targetPath.split(":").length === 3) {
        return null;
      }
    }
    return { kind, path: targetPath, indicator };
  }
  if (sectionEl) {
    const section = sectionEl.dataset.docSection as LayoutSection | undefined;
    if (!section) return null;
    const pageRect = rectToPagePx(sectionEl.getBoundingClientRect(), scalerRect, zoom);
    return {
      kind: "section",
      section,
      indicator: {
        orientation: "horizontal",
        left: pageRect.left,
        top: snapPagePxToMm(pageRect.top + pageRect.height) - 1,
        width: Math.max(1, pageRect.width),
        height: 2,
      },
    };
  }
  return null;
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
  /** Slice 3: undo / redo toolbar state and handlers. */
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Slice 3: rendered path -> snapshot block bid (slice-2 stale-safe map). */
  resolveBlockBid?: (path: string) => string | null;
  /** Slice 3: commit a canvas drag drop (one draft patch, one history entry). */
  onBlockMove?: (sourceBid: string, target: CanvasDropTarget) => void;
  /** Slice 3: commit a canvas resize (rendered path + integer width_pct). */
  onBlockResize?: (path: string, widthPct: number) => void;
}

export function DesignerCanvas({
  data,
  showingLastValid = false,
  selectedPath = null,
  onBlockClick,
  onBackgroundClick,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  resolveBlockBid,
  onBlockMove,
  onBlockResize,
}: DesignerCanvasProps) {
  const [zoomChoice, setZoomChoice] = useState<string>("100");
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const scalerRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [overlayState, setOverlayState] = useState<GestureOverlay | null>(null);
  const [selectedRect, setSelectedRect] = useState<SelectedRect | null>(null);
  const gestureRef = useRef<DragSession | null>(null);
  const resizeGestureRef = useRef<ResizeSession | null>(null);
  const suppressClickRef = useRef(false);

  const interaction = useMemo(
    () => (onBlockClick ? { selectedPath, onBlockClick } : undefined),
    [onBlockClick, selectedPath],
  );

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

  const callbacksRef = useRef({
    resolveBlockBid,
    onBlockMove,
    onBlockResize,
    onBlockClick,
    zoom,
    pageWidthMm: widthMm,
    marginMm,
  });
  useEffect(() => {
    callbacksRef.current = {
      resolveBlockBid,
      onBlockMove,
      onBlockResize,
      onBlockClick,
      zoom,
      pageWidthMm: widthMm,
      marginMm,
    };
  }, [
    marginMm,
    onBlockClick,
    onBlockMove,
    onBlockResize,
    resolveBlockBid,
    widthMm,
    zoom,
  ]);

  // Slice 3: measure the selected block's rendered wrapper so the resize
  // handle sits on its right edge (page coordinates, inside the scaled
  // wrapper). Re-measures whenever the resolved render, zoom or viewport
  // changes.
  useLayoutEffect(() => {
    const scaler = scalerRef.current;
    if (!scaler || !selectedPath) {
      setSelectedRect(null);
      return;
    }
    const wrapper = findWrapperByPath(scaler, selectedPath);
    if (!wrapper || wrapper.dataset.blockKind === "page_break") {
      setSelectedRect(null);
      return;
    }
    const scalerRect = scaler.getBoundingClientRect();
    const rect = wrapper.getBoundingClientRect();
    if (scalerRect.width <= 0 || rect.width <= 0) {
      setSelectedRect(null);
      return;
    }
    const pageRect = rectToPagePx(rect, scalerRect, zoom);
    const parts = selectedPath.split(":");
    let containerWidthPx = Math.max(1, (widthMm - 2 * marginMm) * MM_TO_PX);
    if (parts.length === 3) {
      const parentEl = findWrapperByPath(scaler, `${parts[0]}:${parts[1]}`);
      if (parentEl) {
        containerWidthPx = Math.max(1, parentEl.getBoundingClientRect().width / zoom);
      }
    }
    setSelectedRect({ ...pageRect, containerWidthPx });
  }, [data, marginMm, selectedPath, viewport, widthMm, zoom]);

  const handleScalerPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (gestureRef.current) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const targetEl = event.target as Element;
    if (targetEl.closest(".designer-resize-handle")) return;
    const scaler = scalerRef.current;
    if (!scaler) return;
    const scalerEl = scaler;
    const wrapperEl = targetEl.closest<HTMLElement>("[data-block-path]");
    if (!wrapperEl || !scalerEl.contains(wrapperEl)) return;
    const path = wrapperEl.dataset.blockPath;
    if (!path) return;
    const wrapper = wrapperEl;
    if (!callbacksRef.current.onBlockMove || !callbacksRef.current.resolveBlockBid) {
      return;
    }
    const session: DragSession = {
      pointerId: event.pointerId,
      sourcePath: path,
      sourceKind: wrapperEl.dataset.blockKind ?? "",
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      sourceBid: null,
      blockWidth: 0,
      blockHeight: 0,
      grabOffsetX: 0,
      grabOffsetY: 0,
      target: null,
    };
    gestureRef.current = session;
    let captureSet = false;

    function cleanup() {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
      if (captureSet) {
        try {
          scalerEl.releasePointerCapture(session.pointerId);
        } catch {
          // Capture may already be gone (pointer cancelled).
        }
      }
      gestureRef.current = null;
      setOverlayState(null);
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }

    function handleMove(moveEvent: PointerEvent) {
      if (moveEvent.pointerId !== session.pointerId) return;
      const callbacks = callbacksRef.current;
      if (!session.active) {
        const dx = moveEvent.clientX - session.startX;
        const dy = moveEvent.clientY - session.startY;
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
        const sourceBid = callbacks.resolveBlockBid?.(session.sourcePath) ?? null;
        if (!sourceBid) {
          cleanup();
          return;
        }
        const scalerRect = scalerEl.getBoundingClientRect();
        if (scalerRect.width <= 0 || callbacks.zoom <= 0) {
          cleanup();
          return;
        }
        const rect = wrapper.getBoundingClientRect();
        const pageRect = rectToPagePx(rect, scalerRect, callbacks.zoom);
        if (pageRect.width <= 0 || pageRect.height <= 0) {
          cleanup();
          return;
        }
        session.active = true;
        session.sourceBid = sourceBid;
        session.blockWidth = pageRect.width;
        session.blockHeight = pageRect.height;
        const pointerPageX = (moveEvent.clientX - scalerRect.left) / callbacks.zoom;
        const pointerPageY = (moveEvent.clientY - scalerRect.top) / callbacks.zoom;
        session.grabOffsetX = pointerPageX - pageRect.left;
        session.grabOffsetY = pointerPageY - pageRect.top;
        captureSet = true;
        try {
          scalerEl.setPointerCapture(session.pointerId);
        } catch {
          captureSet = false;
        }
        suppressClickRef.current = true;
        callbacks.onBlockClick?.(session.sourcePath);
      }
      if (moveEvent.cancelable) moveEvent.preventDefault();
      const scalerRect = scalerEl.getBoundingClientRect();
      if (scalerRect.width <= 0 || callbacks.zoom <= 0) return;
      const zoomNow = callbacks.zoom;
      const pointerPageX = (moveEvent.clientX - scalerRect.left) / zoomNow;
      const pointerPageY = (moveEvent.clientY - scalerRect.top) / zoomNow;
      const rawLeft = pointerPageX - session.grabOffsetX;
      const rawTop = pointerPageY - session.grabOffsetY;
      const targets = collectAlignmentTargets(
        scalerEl,
        scalerRect,
        zoomNow,
        session.sourcePath,
        callbacks.pageWidthMm,
        callbacks.marginMm,
      );
      const widthMmBlock = session.blockWidth / MM_TO_PX;
      const leftMm = rawLeft / MM_TO_PX;
      const rightMm = leftMm + widthMmBlock;
      const matchedTargets = new Set<number>();
      let best: { target: number; edge: "left" | "right"; delta: number } | null = null;
      for (const target of targets) {
        const leftDelta = Math.abs(leftMm - target);
        if (leftDelta <= SNAP_MM_TOLERANCE) {
          matchedTargets.add(target);
          if (!best || leftDelta < best.delta) {
            best = { target, edge: "left", delta: leftDelta };
          }
        }
        const rightDelta = Math.abs(rightMm - target);
        if (rightDelta <= SNAP_MM_TOLERANCE) {
          matchedTargets.add(target);
          if (!best || rightDelta < best.delta) {
            best = { target, edge: "right", delta: rightDelta };
          }
        }
      }
      const ghostLeftMm = best
        ? best.edge === "left"
          ? best.target
          : best.target - widthMmBlock
        : Math.round(leftMm);
      const ghostTopMm = Math.round(rawTop / MM_TO_PX);
      const ghost: CanvasRectPx = {
        left: ghostLeftMm * MM_TO_PX,
        top: ghostTopMm * MM_TO_PX,
        width: session.blockWidth,
        height: session.blockHeight,
      };
      const guides: GuideLine[] = [...matchedTargets]
        .sort((a, b) => a - b)
        .map((target) => ({
          x: target * MM_TO_PX,
          snapped: best !== null && Math.abs(target - best.target) < 0.001,
        }));
      const hit = hitTestDrop({
        scaler: scalerEl,
        scalerRect,
        clientX: moveEvent.clientX,
        clientY: moveEvent.clientY,
        zoom: zoomNow,
        sourcePath: session.sourcePath,
        sourceKind: session.sourceKind,
      });
      session.target = hit;
      setOverlayState({
        ghost,
        ghostKind: "move",
        indicator: hit?.indicator ?? null,
        guides,
      });
    }

    function handleUp(upEvent: PointerEvent) {
      if (upEvent.pointerId !== session.pointerId) return;
      if (session.active && session.sourceBid) {
        const callbacks = callbacksRef.current;
        const scalerRect = scalerEl.getBoundingClientRect();
        let hit = session.target;
        if (callbacks.zoom > 0 && scalerRect.width > 0) {
          hit = hitTestDrop({
            scaler: scalerEl,
            scalerRect,
            clientX: upEvent.clientX,
            clientY: upEvent.clientY,
            zoom: callbacks.zoom,
            sourcePath: session.sourcePath,
            sourceKind: session.sourceKind,
          });
        }
        if (hit) {
          if (hit.kind === "section" && hit.section) {
            callbacks.onBlockMove?.(session.sourceBid, {
              kind: "section",
              section: hit.section,
            });
          } else if (hit.path) {
            const targetBid = callbacks.resolveBlockBid?.(hit.path) ?? null;
            if (targetBid) {
              callbacks.onBlockMove?.(session.sourceBid, {
                kind: hit.kind,
                targetBid,
              } as CanvasDropTarget);
            }
          }
        }
      }
      cleanup();
    }

    function handleCancel(cancelEvent: PointerEvent) {
      if (cancelEvent.pointerId !== session.pointerId) return;
      cleanup();
    }

    window.addEventListener("pointermove", handleMove, { passive: false });
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
  };

  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (resizeGestureRef.current) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (!selectedRect || !selectedPath) return;
    const scaler = scalerRef.current;
    if (!scaler) return;
    const scalerEl = scaler;
    event.preventDefault();
    event.stopPropagation();
    suppressClickRef.current = true;
    const handleEl = event.currentTarget;
    const session: ResizeSession = {
      pointerId: event.pointerId,
      path: selectedPath,
      pointerMoved: false,
      startRect: { ...selectedRect },
      lastWidthPct: null,
    };
    resizeGestureRef.current = session;
    let captureSet = false;
    try {
      handleEl.setPointerCapture(session.pointerId);
      captureSet = true;
    } catch {
      captureSet = false;
    }

    function cleanup() {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
      if (captureSet) {
        try {
          handleEl.releasePointerCapture(session.pointerId);
        } catch {
          // Capture may already be gone (pointer cancelled).
        }
      }
      resizeGestureRef.current = null;
      setOverlayState(null);
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }

    function handleMove(moveEvent: PointerEvent) {
      if (moveEvent.pointerId !== session.pointerId) return;
      const callbacks = callbacksRef.current;
      const scalerRect = scalerEl.getBoundingClientRect();
      if (scalerRect.width <= 0 || callbacks.zoom <= 0) return;
      if (moveEvent.cancelable) moveEvent.preventDefault();
      const zoomNow = callbacks.zoom;
      const pointerPageX = (moveEvent.clientX - scalerRect.left) / zoomNow;
      const rawRightMm = pointerPageX / MM_TO_PX;
      const targets = collectAlignmentTargets(
        scalerEl,
        scalerRect,
        zoomNow,
        session.path,
        callbacks.pageWidthMm,
        callbacks.marginMm,
      );
      const matchedTargets: number[] = [];
      let bestTarget: number | null = null;
      let bestDelta = Number.POSITIVE_INFINITY;
      for (const target of targets) {
        const delta = Math.abs(rawRightMm - target);
        if (delta <= SNAP_MM_TOLERANCE) {
          matchedTargets.push(target);
          if (delta < bestDelta) {
            bestDelta = delta;
            bestTarget = target;
          }
        }
      }
      const snappedRightMm = bestTarget !== null ? bestTarget : Math.round(rawRightMm);
      const startRect = session.startRect;
      const rawWidthPx = Math.max(0, snappedRightMm * MM_TO_PX - startRect.left);
      const widthPct = Math.min(
        100,
        Math.max(5, Math.round((rawWidthPx / startRect.containerWidthPx) * 100)),
      );
      session.lastWidthPct = widthPct;
      session.pointerMoved = true;
      const previewWidthPx = Math.min(
        startRect.containerWidthPx,
        Math.max(startRect.containerWidthPx * 0.05, rawWidthPx),
      );
      setOverlayState({
        ghost: {
          left: startRect.left,
          top: startRect.top,
          width: Math.max(1, previewWidthPx),
          height: startRect.height,
        },
        ghostKind: "resize",
        indicator: null,
        guides: matchedTargets
          .sort((a, b) => a - b)
          .map((target) => ({
            x: target * MM_TO_PX,
            snapped: bestTarget !== null && Math.abs(target - bestTarget) < 0.001,
          })),
      });
    }

    function handleUp(upEvent: PointerEvent) {
      if (upEvent.pointerId !== session.pointerId) return;
      if (session.pointerMoved && session.lastWidthPct !== null) {
        callbacksRef.current.onBlockResize?.(session.path, session.lastWidthPct);
      }
      cleanup();
    }

    function handleCancel(cancelEvent: PointerEvent) {
      if (cancelEvent.pointerId !== session.pointerId) return;
      cleanup();
    }

    window.addEventListener("pointermove", handleMove, { passive: false });
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
  };

  const resizingGhost =
    overlayState?.ghostKind === "resize" ? overlayState.ghost : null;
  const handleLeft = selectedRect
    ? resizingGhost
      ? resizingGhost.left + resizingGhost.width
      : selectedRect.left + selectedRect.width
    : 0;

  return (
    <div
      data-testid="designer-canvas"
      className={`designer-canvas${overlayState?.ghostKind === "move" ? " is-dragging" : ""}`}
    >
      <div className="designer-canvas-toolbar">
        {data.sample ? (
          <span
            className="designer-canvas-badge"
            data-testid="designer-sample-badge"
          >
            {t("documents.sample-data", "Sample data")}
          </span>
        ) : null}
        <span className="designer-canvas-meta">{t("documents.margin-margin-label-mm", "Margin {marginLabel} mm", { marginLabel })}</span>
        {showingLastValid ? (
          <span
            className="designer-canvas-badge is-stale"
            data-testid="designer-stale-badge"
            role="status"
          >
            {t("documents.showing-last-valid-layout", "Showing last valid layout")}
          </span>
        ) : null}
        <span className="designer-canvas-history">
          <Button
            size="sm"
            data-testid="designer-undo"
            aria-label={t("documents.undo", "Undo")}
            disabled={!canUndo}
            onClick={onUndo}
          >
            {t("documents.action-undo", "Undo")}
          </Button>
          <Button
            size="sm"
            data-testid="designer-redo"
            aria-label={t("documents.redo", "Redo")}
            disabled={!canRedo}
            onClick={onRedo}
          >
            {t("documents.action-redo", "Redo")}
          </Button>
        </span>
        <label
          className="designer-canvas-zoom"
          data-testid="designer-zoom"
          htmlFor="designer-zoom-select"
        >
          <span className="designer-canvas-meta">{t("documents.zoom", "Zoom")}</span>
          <Select
            id="designer-zoom-select"
            aria-label={t("documents.zoom", "Zoom")}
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
        onClickCapture={(event) => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            event.stopPropagation();
            event.preventDefault();
          }
        }}
        onClick={(event) => {
          // Spec (addendum sec. 1): only page background / viewport padding
          // clears selection — ruler and corner clicks keep it.
          const target = event.target as Element;
          if (
            target.closest(".designer-ruler") ||
            target.closest(".designer-ruler-corner") ||
            target.closest(".designer-resize-handle")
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
            {t("documents.mm", "mm")}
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
              ref={scalerRef}
              style={{
                width: `${widthPx}px`,
                height: `${heightPx}px`,
                transform: `scale(${zoom})`,
                transformOrigin: "top left",
              }}
              onPointerDown={handleScalerPointerDown}
            >
              <MemoDocumentRenderer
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
              <div className="designer-canvas-overlays" aria-hidden="true">
                {overlayState?.ghost ? (
                  <div
                    className="designer-canvas-ghost"
                    data-testid={
                      overlayState.ghostKind === "resize"
                        ? "designer-canvas-resize-preview"
                        : "designer-canvas-ghost"
                    }
                    style={{
                      left: `${overlayState.ghost.left}px`,
                      top: `${overlayState.ghost.top}px`,
                      width: `${overlayState.ghost.width}px`,
                      height: `${overlayState.ghost.height}px`,
                    }}
                  />
                ) : null}
                {overlayState?.indicator ? (
                  <div
                    className={`designer-canvas-drop-indicator is-${overlayState.indicator.orientation}`}
                    data-testid="designer-canvas-drop-indicator"
                    data-orientation={overlayState.indicator.orientation}
                    style={{
                      left: `${overlayState.indicator.left}px`,
                      top: `${overlayState.indicator.top}px`,
                      width: `${overlayState.indicator.width}px`,
                      height: `${overlayState.indicator.height}px`,
                    }}
                  />
                ) : null}
                {overlayState?.guides.map((guide, index) => (
                  <div
                    key={`${guide.x}-${index}`}
                    className={`designer-canvas-guide${guide.snapped ? " is-snapped" : ""}`}
                    data-testid="designer-canvas-guide"
                    data-snapped={guide.snapped ? "true" : "false"}
                    style={{
                      left: `${guide.x}px`,
                      top: `${marginPx}px`,
                      height: `${Math.max(1, heightPx - marginPx * 2)}px`,
                    }}
                  />
                ))}
              </div>
              {selectedRect &&
              interaction &&
              overlayState?.ghostKind !== "move" ? (
                <div
                  className="designer-resize-handle"
                  data-testid="designer-resize-handle"
                  role="presentation"
                  title={t("documents.drag-to-resize", "Drag to resize")}
                  style={{
                    left: `${handleLeft - RESIZE_HANDLE_WIDTH_PX / 2}px`,
                    top: `${selectedRect.top}px`,
                    width: `${RESIZE_HANDLE_WIDTH_PX}px`,
                    height: `${selectedRect.height}px`,
                  }}
                  onPointerDown={handleResizePointerDown}
                  onClick={(event) => {
                    event.stopPropagation();
                    event.preventDefault();
                  }}
                />
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}