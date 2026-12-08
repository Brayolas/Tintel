import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CopyPlus, Trash2 } from 'lucide-react';
import type { InkStroke, ModifiableShapeKind } from '../../types/tintel';
import type { IndependentToolLayerProps } from '../types';
import { resolvePageDimensions } from '../../utils/pageSizes';
import { clampFloatingBarToVisibleZone } from '../../utils/viewportCoords';
import {
  computeCanvasViewportClip,
  getViewportRectFromDom,
  type CanvasViewportClip,
} from '../../utils/canvasViewportClip';
import { setTransientHiddenElements } from '../../utils/transientLayerBridge';
import {
  buildShapeOutlinePoints,
  computeStrokeBBox,
  getShapeControlHandles,
  hitTestModifiableShape,
  renderWritingStroke,
  snapPointToNotableAngle,
} from '../writing/writingEngine';
import { mmToPx } from '../writing/writingTypes';
import type {
  GeoCircleSpec,
  GeoLineSpec,
  GeoPoint,
  SnapResult,
  TrimPreviewResult,
} from './geometryTypes';
import {
  arcSweepAngle,
  buildAngleBisector,
  buildParallelThroughPoint,
  buildPerpendicularBisector,
  buildPerpendicularThroughPoint,
  buildRegularPolygonPoints,
  buildTangentsToCircleFromPoint,
  clipInfiniteLineToPage,
  clipRayToPage,
  computeBestSnap,
  computeTrimPreview,
  findClosestBaseCircle,
  findClosestBaseLine,
  normalizeAngle,
  pickTangentByCursor,
} from './geometryMath';
import {
  formatUnitNumber,
  formatUnitValue,
  pxToUnit,
  unitToPx,
} from './geometryUnits';
import {
  loadGeometryToolState,
  subscribeGeometryToolState,
  type GeometryToolState,
} from './geometryToolState';

const isAndroidRuntime = (): boolean =>
  typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

function clipsEqual(a: CanvasViewportClip, b: CanvasViewportClip): boolean {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.w === b.w &&
    a.h === b.h &&
    a.scaleFactor === b.scaleFactor &&
    a.isClipped === b.isClipped
  );
}

export const GeometryToolLayer: React.FC<IndependentToolLayerProps> = ({
  page,
  isActive,
  zoom,
  stylusOnlyMode = false,
  onCommitPageUpdate,
}) => {
  const [toolState, setToolState] = useState<GeometryToolState>(() => loadGeometryToolState());
  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);
  const [liveShapeStroke, setLiveShapeStroke] = useState<InkStroke | null>(null);
  const [pendingGeoStepsCount, setPendingGeoStepsCount] = useState(0);

  const layerContainerRef = useRef<HTMLDivElement | null>(null);
  const activeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeCanvasCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const activeCanvasClipRef = useRef<CanvasViewportClip | null>(null);
  const activeCanvasZoomRef = useRef(0);

  const activePointerIdRef = useRef<number | null>(null);
  const isDrawingRef = useRef(false);
  const isShiftHeldRef = useRef(false);
  const windowFallbackCleanupRef = useRef<(() => void) | null>(null);

  const pendingGeoAnchorsRef = useRef<GeoPoint[]>([]);
  const pendingBaseLineRef = useRef<GeoLineSpec | null>(null);
  const pendingBaseCircleRef = useRef<GeoCircleSpec | null>(null);
  const geoDragOriginRef = useRef<GeoPoint | null>(null);
  const snapResultRef = useRef<SnapResult | null>(null);
  const trimPreviewRef = useRef<TrimPreviewResult | null>(null);
  const trimDragStrokesRef = useRef<InkStroke[] | null>(null);
  const trimDragHasCommittedRef = useRef(false);
  const lastTrimCursorRef = useRef<GeoPoint | null>(null);

  const shapeEditDragRef = useRef<{
    strokeId: string;
    mode: 'move' | 'handle';
    handleId?: string;
    startX: number;
    startY: number;
    initialShapePoints: { x: number; y: number }[];
    hasMoved: boolean;
  } | null>(null);

  const lastAppliedShapeStyleRef = useRef<{
    shapeId: string | null;
    color: string;
    sizeMm: number;
    lineStyle: string;
  }>({ shapeId: null, color: '', sizeMm: 0, lineStyle: '' });

  const pageRef = useRef(page);
  pageRef.current = page;
  const pageDims = resolvePageDimensions(page);
  const pageW = pageDims.width;
  const pageH = pageDims.height;
  const unitDims = { width: pageW, widthMm: pageDims.widthMm };
  const unitCfg = {
    measurementUnit: toolState.measurementUnit,
    scaleMode: toolState.scaleMode,
    scaleDenominator: toolState.scaleDenominator,
    unitsPerGridCell: toolState.unitsPerGridCell,
  };

  const onCommitPageUpdateRef = useRef(onCommitPageUpdate);
  onCommitPageUpdateRef.current = onCommitPageUpdate;

  useEffect(() => subscribeGeometryToolState((next) => setToolState(next)), []);

  const currentSlot = toolState.slots[toolState.activeSlotIndex] || toolState.slots[0];
  const activeColor = toolState.colors[toolState.activeColorIndex] || toolState.colors[0] || '#000000';

  const getLocalCoords = useCallback(
    (e: { clientX: number; clientY: number }, cachedRect?: DOMRect): GeoPoint => {
      const rect = cachedRect || layerContainerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        return { x: 0, y: 0 };
      }
      return {
        x: Math.round(((e.clientX - rect.left) / rect.width) * pageW * 100) / 100,
        y: Math.round(((e.clientY - rect.top) / rect.height) * pageH * 100) / 100,
      };
    },
    [pageW, pageH]
  );

  const computeActiveClip = useCallback((): CanvasViewportClip => {
    const isAndroid = isAndroidRuntime();
    const dpr = Math.min(2.0, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const pageRect = layerContainerRef.current
      ? layerContainerRef.current.getBoundingClientRect()
      : null;
    const vpRect = getViewportRectFromDom();
    return computeCanvasViewportClip({
      pageWidth: pageW,
      pageHeight: pageH,
      zoom,
      dpr,
      isAndroid,
      pageRect,
      viewportRect: vpRect,
      maxScale: isAndroid ? 6.0 : 8.0,
      maxBackingPixels: isAndroid ? 2_800_000 : 5_500_000,
    });
  }, [zoom, pageW, pageH]);

  const getPreparedActiveCtx = useCallback((): CanvasRenderingContext2D | null => {
    const canvas = activeCanvasRef.current;
    if (!canvas) return null;
    const clip = computeActiveClip();
    const targetW = Math.max(1, Math.round(clip.w * clip.scaleFactor));
    const targetH = Math.max(1, Math.round(clip.h * clip.scaleFactor));

    if (
      canvas.width !== targetW ||
      canvas.height !== targetH ||
      !activeCanvasCtxRef.current ||
      !activeCanvasClipRef.current ||
      !clipsEqual(activeCanvasClipRef.current, clip)
    ) {
      canvas.width = targetW;
      canvas.height = targetH;
      canvas.style.left = `${clip.x * zoom}px`;
      canvas.style.top = `${clip.y * zoom}px`;
      canvas.style.width = `${clip.w * zoom}px`;
      canvas.style.height = `${clip.h * zoom}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.setTransform(
        clip.scaleFactor,
        0,
        0,
        clip.scaleFactor,
        -clip.x * clip.scaleFactor,
        -clip.y * clip.scaleFactor
      );
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      activeCanvasCtxRef.current = ctx;
      activeCanvasClipRef.current = clip;
      activeCanvasZoomRef.current = zoom;
    } else if (activeCanvasZoomRef.current !== zoom) {
      canvas.style.left = `${clip.x * zoom}px`;
      canvas.style.top = `${clip.y * zoom}px`;
      canvas.style.width = `${clip.w * zoom}px`;
      canvas.style.height = `${clip.h * zoom}px`;
      activeCanvasZoomRef.current = zoom;
    }

    const ctx = activeCanvasCtxRef.current;
    const activeClip = activeCanvasClipRef.current || clip;
    if (ctx) {
      ctx.clearRect(activeClip.x, activeClip.y, activeClip.w, activeClip.h);
    }
    return ctx;
  }, [computeActiveClip, zoom]);

  const clearPendingState = useCallback(() => {
    pendingGeoAnchorsRef.current = [];
    pendingBaseLineRef.current = null;
    pendingBaseCircleRef.current = null;
    geoDragOriginRef.current = null;
    snapResultRef.current = null;
    trimPreviewRef.current = null;
    trimDragStrokesRef.current = null;
    trimDragHasCommittedRef.current = false;
    lastTrimCursorRef.current = null;
    isDrawingRef.current = false;
    activePointerIdRef.current = null;
    shapeEditDragRef.current = null;
    if (windowFallbackCleanupRef.current) {
      windowFallbackCleanupRef.current();
      windowFallbackCleanupRef.current = null;
    }
    setPendingGeoStepsCount(0);
    setLiveShapeStroke(null);
    setTransientHiddenElements(null);
    getPreparedActiveCtx();
  }, [getPreparedActiveCtx]);

  // Al cambiar de pagina o desactivar herramienta
  useEffect(() => {
    setSelectedShapeId(null);
    clearPendingState();
  }, [page.id, clearPendingState]);

  useEffect(() => {
    if (!isActive) {
      setSelectedShapeId(null);
      clearPendingState();
      const canvas = activeCanvasRef.current;
      if (canvas && (canvas.width !== 0 || canvas.height !== 0)) {
        canvas.width = 0;
        canvas.height = 0;
        activeCanvasCtxRef.current = null;
        activeCanvasClipRef.current = null;
        activeCanvasZoomRef.current = 0;
      }
    }
  }, [isActive, clearPendingState]);

  useEffect(() => {
    pendingGeoAnchorsRef.current = [];
    pendingBaseLineRef.current = null;
    pendingBaseCircleRef.current = null;
    geoDragOriginRef.current = null;
    snapResultRef.current = null;
    setPendingGeoStepsCount(0);
    if (toolState.mode !== 'select') {
      setSelectedShapeId(null);
    }
    if (isActive) {
      getPreparedActiveCtx();
    }
  }, [toolState.mode, isActive, getPreparedActiveCtx]);

  // Cancelacion por evento global (gestos multitactiles / cambio de pagina)
  useEffect(() => {
    const handleCancelActive = () => {
      if (!isDrawingRef.current && !shapeEditDragRef.current) return;
      clearPendingState();
    };
    window.addEventListener('tintel:cancel-active-stroke', handleCancelActive);
    return () => window.removeEventListener('tintel:cancel-active-stroke', handleCancelActive);
  }, [clearPendingState]);

  // Atajos de teclado: Escape cancela paso o deselecciona; Supr/Backspace elimina forma seleccionada
  useEffect(() => {
    if (!isActive) return;
    const handleKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (ev.key === 'Escape') {
        if (
          pendingGeoAnchorsRef.current.length > 0 ||
          pendingBaseLineRef.current !== null ||
          pendingBaseCircleRef.current !== null ||
          geoDragOriginRef.current !== null
        ) {
          clearPendingState();
        } else if (selectedShapeId) {
          setSelectedShapeId(null);
        }
      } else if ((ev.key === 'Delete' || ev.key === 'Backspace') && selectedShapeId) {
        ev.preventDefault();
        const nextStrokes = (pageRef.current.strokes || []).filter(
          (s) => s.id !== selectedShapeId
        );
        setSelectedShapeId(null);
        onCommitPageUpdateRef.current(
          { strokes: nextStrokes },
          'Eliminar figura',
          false,
          pageRef.current.id
        );
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isActive, selectedShapeId, clearPendingState]);

  // Aplicar cambios en vivo de color / grosor / estilo a la forma seleccionada
  useEffect(() => {
    if (!isActive || !selectedShapeId) {
      lastAppliedShapeStyleRef.current = {
        shapeId: null,
        color: activeColor,
        sizeMm: currentSlot.sizeMm,
        lineStyle: currentSlot.lineStyle,
      };
      return;
    }

    const prevStyle = lastAppliedShapeStyleRef.current;
    if (prevStyle.shapeId !== selectedShapeId) {
      lastAppliedShapeStyleRef.current = {
        shapeId: selectedShapeId,
        color: activeColor,
        sizeMm: currentSlot.sizeMm,
        lineStyle: currentSlot.lineStyle,
      };
      return;
    }

    if (
      prevStyle.color === activeColor &&
      Math.abs(prevStyle.sizeMm - currentSlot.sizeMm) < 0.001 &&
      prevStyle.lineStyle === currentSlot.lineStyle
    ) {
      return;
    }

    lastAppliedShapeStyleRef.current = {
      shapeId: selectedShapeId,
      color: activeColor,
      sizeMm: currentSlot.sizeMm,
      lineStyle: currentSlot.lineStyle,
    };

    const nextSizePx = mmToPx(currentSlot.sizeMm, 'shape');
    const updatedStrokes = (pageRef.current.strokes || []).map((s) =>
      s.id === selectedShapeId
        ? {
            ...s,
            color: activeColor,
            size: nextSizePx,
            sizeMm: currentSlot.sizeMm,
            lineStyle: currentSlot.lineStyle,
          }
        : s
    );
    onCommitPageUpdateRef.current(
      { strokes: updatedStrokes },
      'Modificar estilo de forma',
      false,
      pageRef.current.id
    );
  }, [isActive, selectedShapeId, activeColor, currentSlot.sizeMm, currentSlot.lineStyle]);

  const applyGeoSnap = useCallback(
    (pt: GeoPoint, strokes: InkStroke[], excludeStrokeId?: string): GeoPoint => {
      if (!toolState.snapEnabled) {
        snapResultRef.current = null;
        return pt;
      }
      const isCoarsePointer =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(pointer: coarse)').matches;
      const filtered = excludeStrokeId
        ? strokes.filter((s) => s.id !== excludeStrokeId)
        : strokes;
      const snap = computeBestSnap(
        pt,
        filtered,
        zoom,
        isCoarsePointer,
        pendingGeoAnchorsRef.current
      );
      snapResultRef.current = snap;
      return snap ? { x: snap.x, y: snap.y } : pt;
    },
    [toolState.snapEnabled, zoom]
  );

  const buildPreviewShapeSpec = useCallback(
    (
      p1: GeoPoint,
      p2: GeoPoint
    ): { shapeKind: ModifiableShapeKind; shapePoints: GeoPoint[] } | null => {
      if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 3) return null;
      const mode = toolState.mode;
      if (mode === 'segment') return { shapeKind: 'line', shapePoints: [p1, p2] };
      if (mode === 'line') return { shapeKind: 'infinite-line', shapePoints: [p1, p2] };
      if (mode === 'ray') return { shapeKind: 'ray', shapePoints: [p1, p2] };
      if (mode === 'arrow') return { shapeKind: 'arrow', shapePoints: [p1, p2] };
      if (mode === 'circle-center') {
        const r = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        return {
          shapeKind: 'ellipse',
          shapePoints: [
            { x: p1.x - r, y: p1.y - r },
            { x: p1.x + r, y: p1.y + r },
          ],
        };
      }
      if (mode === 'rectangle') {
        return {
          shapeKind: 'rectangle',
          shapePoints: [
            { x: Math.min(p1.x, p2.x), y: Math.min(p1.y, p2.y) },
            { x: Math.max(p1.x, p2.x), y: Math.max(p1.y, p2.y) },
          ],
        };
      }
      if (mode === 'regular-polygon') {
        const verts = buildRegularPolygonPoints(p1, p2, toolState.polygonSides);
        if (verts.length < 3) return null;
        return { shapeKind: 'polygon', shapePoints: verts };
      }
      if (mode === 'perpendicular-bisector') {
        const bis = buildPerpendicularBisector(p1, p2, pageW, pageH);
        return bis ? { shapeKind: 'infinite-line', shapePoints: [bis[0], bis[1]] } : null;
      }
      return null;
    },
    [toolState.mode, toolState.polygonSides, pageW, pageH]
  );

  const renderGeometryOverlay = useCallback(
    (cursorPt: GeoPoint | null, dragEndPt: GeoPoint | null, editedStroke?: InkStroke | null) => {
      const ctx = getPreparedActiveCtx();
      if (!ctx) return;

      if (editedStroke) {
        renderWritingStroke(ctx, editedStroke);
      }

      const sizePx = mmToPx(currentSlot.sizeMm, 'shape');

      // Resaltar recta base pendiente (Perpendicular / Paralela)
      const baseLine = pendingBaseLineRef.current;
      if (baseLine) {
        let seg: [GeoPoint, GeoPoint] | null = [baseLine.p1, baseLine.p2];
        if (baseLine.kind === 'infinite') {
          seg = clipInfiniteLineToPage(baseLine.p1, baseLine.p2, pageW, pageH);
        } else if (baseLine.kind === 'ray') {
          seg = clipRayToPage(baseLine.p1, baseLine.p2, pageW, pageH);
        }
        if (seg) {
          ctx.save();
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
          ctx.lineWidth = Math.max(4, sizePx + 3);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(seg[0].x, seg[0].y);
          ctx.lineTo(seg[1].x, seg[1].y);
          ctx.stroke();
          ctx.restore();
        }
      }

      // Resaltar circunferencia o arco base pendiente (Tangente)
      const baseCircle = pendingBaseCircleRef.current;
      if (baseCircle && baseCircle.r >= 2) {
        ctx.save();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
        ctx.lineWidth = Math.max(4, sizePx + 3);
        ctx.lineCap = 'round';
        ctx.beginPath();
        if (
          baseCircle.isArc &&
          typeof baseCircle.startAngle === 'number' &&
          typeof baseCircle.endAngle === 'number'
        ) {
          const sweep = arcSweepAngle(baseCircle.startAngle, baseCircle.endAngle);
          ctx.arc(
            baseCircle.cx,
            baseCircle.cy,
            baseCircle.r,
            baseCircle.startAngle,
            baseCircle.startAngle + sweep,
            false
          );
        } else {
          ctx.arc(baseCircle.cx, baseCircle.cy, baseCircle.r, 0, Math.PI * 2);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Dibujar puntos ancla pendientes
      for (const a of pendingGeoAnchorsRef.current) {
        ctx.save();
        ctx.fillStyle = '#0ea5e9';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(a.x, a.y, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // Vista previa elastica
      const endTarget = dragEndPt || cursorPt;
      let previewSpec: { shapeKind: ModifiableShapeKind; shapePoints: GeoPoint[] } | null = null;
      let tangentMarker: GeoPoint | null = null;
      const mode = toolState.mode;
      const anchors = pendingGeoAnchorsRef.current;

      if (!editedStroke && endTarget) {
        if (baseCircle && mode === 'tangent') {
          const onCircleTol = 8 / Math.max(0.5, zoom);
          if (anchors.length >= 1) {
            const cands = buildTangentsToCircleFromPoint(
              baseCircle,
              anchors[0],
              pageW,
              pageH,
              0.5
            );
            const chosen = pickTangentByCursor(cands, endTarget);
            if (chosen) {
              previewSpec = { shapeKind: 'infinite-line', shapePoints: chosen.line };
              tangentMarker = chosen.tangentPoint;
            }
          } else if (geoDragOriginRef.current && dragEndPt) {
            const cands = buildTangentsToCircleFromPoint(
              baseCircle,
              geoDragOriginRef.current,
              pageW,
              pageH,
              onCircleTol
            );
            const chosen = pickTangentByCursor(cands, dragEndPt);
            if (chosen) {
              previewSpec = { shapeKind: 'infinite-line', shapePoints: chosen.line };
              tangentMarker = chosen.tangentPoint;
            }
          } else {
            const cands = buildTangentsToCircleFromPoint(
              baseCircle,
              endTarget,
              pageW,
              pageH,
              onCircleTol
            );
            if (cands.length === 1) {
              previewSpec = { shapeKind: 'infinite-line', shapePoints: cands[0].line };
              tangentMarker = cands[0].tangentPoint;
            } else if (cands.length === 2) {
              // Mostrar ambas opciones tenues antes de fijar el punto exterior
              ctx.save();
              ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
              ctx.lineWidth = Math.max(1.25, sizePx);
              ctx.setLineDash([5 / Math.max(0.5, zoom), 4 / Math.max(0.5, zoom)]);
              for (const c of cands) {
                ctx.beginPath();
                ctx.moveTo(c.line[0].x, c.line[0].y);
                ctx.lineTo(c.line[1].x, c.line[1].y);
                ctx.stroke();
              }
              ctx.restore();
            }
          }
        } else if (baseLine && (mode === 'perpendicular' || mode === 'parallel')) {
          const seg =
            mode === 'perpendicular'
              ? buildPerpendicularThroughPoint(baseLine, endTarget, pageW, pageH)
              : buildParallelThroughPoint(baseLine, endTarget, pageW, pageH);
          if (seg) {
            previewSpec = { shapeKind: 'infinite-line', shapePoints: [seg[0], seg[1]] };
          }
        } else if (anchors.length === 2 && (mode === 'triangle' || mode === 'angle-bisector')) {
          if (mode === 'triangle') {
            previewSpec = { shapeKind: 'triangle', shapePoints: [anchors[0], anchors[1], endTarget] };
          } else {
            const bisRay = buildAngleBisector(anchors[0], anchors[1], endTarget, pageW, pageH);
            if (bisRay) {
              previewSpec = { shapeKind: 'ray', shapePoints: [bisRay[0], bisRay[1]] };
            }
          }
        } else if (anchors.length >= 1) {
          const p2 =
            isShiftHeldRef.current &&
            (mode === 'segment' || mode === 'line' || mode === 'ray' || mode === 'arrow')
              ? snapPointToNotableAngle(anchors[0], endTarget)
              : endTarget;
          previewSpec = buildPreviewShapeSpec(anchors[0], p2);
        } else if (geoDragOriginRef.current && dragEndPt) {
          const orig = geoDragOriginRef.current;
          const p2 =
            isShiftHeldRef.current &&
            (mode === 'segment' || mode === 'line' || mode === 'ray' || mode === 'arrow')
              ? snapPointToNotableAngle(orig, dragEndPt)
              : dragEndPt;
          previewSpec = buildPreviewShapeSpec(orig, p2);
        }
      }

      if (previewSpec) {
        const previewOutline = buildShapeOutlinePoints(
          previewSpec.shapeKind,
          previewSpec.shapePoints,
          sizePx
        );
        const previewStroke: InkStroke = {
          id: '__geo_preview__',
          tool: 'shape',
          shapeKind: previewSpec.shapeKind,
          shapePoints: previewSpec.shapePoints,
          isConstructionGuide: toolState.guideMode || undefined,
          lineStyle: currentSlot.lineStyle,
          color: activeColor,
          size: sizePx,
          sizeMm: currentSlot.sizeMm,
          opacity: 0.72,
          points: previewOutline,
          bbox: computeStrokeBBox(previewOutline, sizePx * 2),
          createdAt: 0,
        };
        renderWritingStroke(ctx, previewStroke);
        if (tangentMarker) {
          ctx.save();
          ctx.fillStyle = '#0ea5e9';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.arc(tangentMarker.x, tangentMarker.y, 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      // Etiqueta flotante en vivo con cotas y angulo al trazar figuras
      if (toolState.showMeasurements && mode !== 'trim' && mode !== 'select') {
        let hudText = '';
        let hudAnchor: GeoPoint | null = endTarget || null;

        if (previewSpec) {
          const sp = previewSpec.shapePoints;
          if (
            (previewSpec.shapeKind === 'line' ||
              previewSpec.shapeKind === 'arrow' ||
              previewSpec.shapeKind === 'ray' ||
              previewSpec.shapeKind === 'infinite-line') &&
            sp.length >= 2
          ) {
            const p1 = sp[0];
            const p2 = sp[1];
            const lenPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
            const angDeg =
              Math.round(
                (((Math.atan2(-(p2.y - p1.y), p2.x - p1.x) * 180) / Math.PI + 360) % 360) * 10
              ) / 10;
            hudText = `L: ${formatUnitValue(lenPx, unitCfg, unitDims)} · ${angDeg}°`;
            hudAnchor = p2;
          } else if (previewSpec.shapeKind === 'ellipse' && sp.length >= 2) {
            const rx = Math.abs(sp[1].x - sp[0].x) / 2;
            const ry = Math.abs(sp[1].y - sp[0].y) / 2;
            const rPx = (rx + ry) / 2;
            hudText = `R: ${formatUnitValue(rPx, unitCfg, unitDims)} · Ø: ${formatUnitValue(rPx * 2, unitCfg, unitDims)}`;
            hudAnchor = dragEndPt || sp[1];
          } else if (previewSpec.shapeKind === 'rectangle' && sp.length >= 2) {
            const wPx = Math.abs(sp[1].x - sp[0].x);
            const hPx = Math.abs(sp[1].y - sp[0].y);
            hudText = `${formatUnitValue(wPx, unitCfg, unitDims)} × ${formatUnitValue(hPx, unitCfg, unitDims)}`;
            hudAnchor = dragEndPt || sp[1];
          } else if (previewSpec.shapeKind === 'polygon' && sp.length >= 3) {
            const orig = geoDragOriginRef.current || anchors[0];
            if (orig && endTarget) {
              const rPx = Math.hypot(endTarget.x - orig.x, endTarget.y - orig.y);
              const sidePx = 2 * rPx * Math.sin(Math.PI / Math.max(3, sp.length));
              hudText = `R: ${formatUnitValue(rPx, unitCfg, unitDims)} · Lado: ${formatUnitValue(sidePx, unitCfg, unitDims)}`;
              hudAnchor = endTarget;
            }
          }
        } else if (
          (mode === 'triangle' || mode === 'angle-bisector') &&
          anchors.length >= 1 &&
          endTarget
        ) {
          const prevAnchor = anchors[anchors.length - 1];
          const dPx = Math.hypot(endTarget.x - prevAnchor.x, endTarget.y - prevAnchor.y);
          if (dPx >= 3) {
            const angDeg =
              Math.round(
                (((Math.atan2(-(endTarget.y - prevAnchor.y), endTarget.x - prevAnchor.x) * 180) /
                  Math.PI +
                  360) %
                  360) *
                  10
              ) / 10;
            hudText = `L: ${formatUnitValue(dPx, unitCfg, unitDims)} · ${angDeg}°`;
            hudAnchor = endTarget;
          }
        }

        if (hudText && hudAnchor) {
          const uiScale = 1 / Math.sqrt(Math.max(0.45, zoom));
          const fontSize = Math.round(11 * uiScale * 10) / 10;
          const padX = 8 * uiScale;
          const pillH = 22 * uiScale;
          ctx.save();
          ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
          const textW = ctx.measureText(hudText).width;
          const pillW = textW + padX * 2;
          let bx = hudAnchor.x + 12 * uiScale;
          let by = hudAnchor.y - pillH - 10 * uiScale;
          if (bx + pillW > pageW - 6) bx = Math.max(6, hudAnchor.x - pillW - 12 * uiScale);
          if (by < 6) by = Math.min(pageH - pillH - 6, hudAnchor.y + 14 * uiScale);

          ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
          ctx.lineWidth = 1 * uiScale;
          ctx.beginPath();
          ctx.roundRect(bx, by, pillW, pillH, pillH / 2);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#f8fafc';
          ctx.textBaseline = 'middle';
          ctx.fillText(hudText, bx + padX, by + pillH / 2 + 0.5 * uiScale);
          ctx.restore();
        }
      }

      // Previsualizacion interactiva del modo Recortar (Trim)
      const trimPrev = trimPreviewRef.current;
      if (mode === 'trim' && trimPrev) {
        const targetStroke = (pageRef.current.strokes || []).find(
          (s) => s.id === trimPrev.targetStrokeId
        );
        const baseW = targetStroke ? targetStroke.size || sizePx : sizePx;
        const rm = trimPrev.removedPoints;
        if (rm.length >= 2) {
          ctx.save();
          ctx.lineCap = 'butt';
          ctx.lineJoin = 'round';
          // Halo sutil para contraste sobre fondos claros y oscuros sin engrosar en exceso
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.22)';
          ctx.lineWidth = Math.max(4, baseW + 2.4);
          ctx.beginPath();
          ctx.moveTo(rm[0].x, rm[0].y);
          for (let i = 1; i < rm.length; i++) ctx.lineTo(rm[i].x, rm[i].y);
          ctx.stroke();

          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = Math.max(1.8, baseW + 0.6);
          const dashLen = 5.5 / Math.max(0.5, zoom);
          ctx.setLineDash([dashLen, dashLen * 0.75]);
          ctx.beginPath();
          ctx.moveTo(rm[0].x, rm[0].y);
          for (let i = 1; i < rm.length; i++) ctx.lineTo(rm[i].x, rm[i].y);
          ctx.stroke();
          ctx.restore();
        }
        const dotR = Math.max(2.4, 3.2 / Math.sqrt(Math.max(0.5, zoom)));
        for (const cp of trimPrev.cutPoints) {
          ctx.save();
          ctx.fillStyle = '#ef4444';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.15;
          ctx.beginPath();
          ctx.arc(cp.x, cp.y, dotR, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      // Indicador visual del Iman (Snap)
      const snap = snapResultRef.current;
      if (snap && toolState.snapEnabled && mode !== 'trim') {
        const r = Math.max(4.5, 5.5 / Math.sqrt(Math.max(0.5, zoom)));
        ctx.save();
        ctx.lineWidth = 1.75;
        if (snap.kind === 'intersection') {
          ctx.strokeStyle = '#d97706';
          ctx.fillStyle = 'rgba(254, 243, 199, 0.9)';
          ctx.beginPath();
          ctx.moveTo(snap.x, snap.y - r * 1.25);
          ctx.lineTo(snap.x + r * 1.25, snap.y);
          ctx.lineTo(snap.x, snap.y + r * 1.25);
          ctx.lineTo(snap.x - r * 1.25, snap.y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else if (snap.kind === 'vertex') {
          ctx.strokeStyle = '#0284c7';
          ctx.fillStyle = 'rgba(224, 242, 254, 0.9)';
          ctx.beginPath();
          ctx.arc(snap.x, snap.y, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else if (snap.kind === 'midpoint') {
          ctx.strokeStyle = '#059669';
          ctx.fillStyle = 'rgba(209, 250, 229, 0.9)';
          ctx.beginPath();
          ctx.moveTo(snap.x, snap.y - r * 1.15);
          ctx.lineTo(snap.x + r, snap.y + r * 0.9);
          ctx.lineTo(snap.x - r, snap.y + r * 0.9);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.strokeStyle = '#0284c7';
          ctx.fillStyle = '#38bdf8';
          ctx.beginPath();
          ctx.arc(snap.x, snap.y, r * 0.72, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }
    },
    [
      getPreparedActiveCtx,
      currentSlot.sizeMm,
      currentSlot.lineStyle,
      toolState.mode,
      toolState.guideMode,
      toolState.snapEnabled,
      toolState.showMeasurements,
      toolState.measurementUnit,
      toolState.scaleMode,
      toolState.scaleDenominator,
      toolState.unitsPerGridCell,
      activeColor,
      zoom,
      pageW,
      pageH,
      pageDims.widthMm,
      buildPreviewShapeSpec,
    ]
  );

  const commitGeometryStroke = (
    shapeKind: ModifiableShapeKind,
    shapePoints: GeoPoint[],
    historyLabel: string
  ) => {
    const sizePx = mmToPx(currentSlot.sizeMm, 'shape');
    const outlinePoints = buildShapeOutlinePoints(shapeKind, shapePoints, sizePx);
    const newStroke: InkStroke = {
      id: `shape_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      tool: 'shape',
      shapeKind,
      shapePoints,
      isConstructionGuide: toolState.guideMode || undefined,
      lineStyle: currentSlot.lineStyle,
      color: activeColor,
      size: sizePx,
      sizeMm: currentSlot.sizeMm,
      opacity: 1,
      points: outlinePoints,
      bbox: computeStrokeBBox(outlinePoints, sizePx * 2),
      createdAt: Date.now(),
    };
    getPreparedActiveCtx();
    const nextStrokes = [...(pageRef.current.strokes || []), newStroke];
    onCommitPageUpdateRef.current({ strokes: nextStrokes }, historyLabel, false, pageRef.current.id);
  };

  const tryCapturePointer = (pointerId: number): boolean => {
    try {
      layerContainerRef.current?.setPointerCapture(pointerId);
      return true;
    } catch {
      return false;
    }
  };

  const installWindowPointerFallback = (pointerId: number) => {
    if (windowFallbackCleanupRef.current) {
      windowFallbackCleanupRef.current();
    }
    const onWinMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      handlePointerMove(ev as unknown as React.PointerEvent<HTMLDivElement>);
    };
    const onWinUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      handlePointerUp(ev as unknown as React.PointerEvent<HTMLDivElement>);
    };
    window.addEventListener('pointermove', onWinMove);
    window.addEventListener('pointerup', onWinUp);
    window.addEventListener('pointercancel', onWinUp);
    windowFallbackCleanupRef.current = () => {
      window.removeEventListener('pointermove', onWinMove);
      window.removeEventListener('pointerup', onWinUp);
      window.removeEventListener('pointercancel', onWinUp);
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isActive) return;
    if (e.button !== 0) return;
    if (stylusOnlyMode && e.pointerType === 'touch') return;
    if (e.pointerType === 'touch' && ((e.width && e.width > 42) || (e.height && e.height > 42))) {
      return;
    }

    const pt = getLocalCoords(e);
    isShiftHeldRef.current = e.shiftKey;

    if (toolState.mode === 'select') {
      const strokes = pageRef.current.strokes || [];
      if (selectedShapeId) {
        const sel = strokes.find((s) => s.id === selectedShapeId);
        if (sel && hitTestModifiableShape(sel, pt.x, pt.y, 16 / Math.max(0.4, zoom))) {
          activePointerIdRef.current = e.pointerId;
          if (!tryCapturePointer(e.pointerId)) installWindowPointerFallback(e.pointerId);
          shapeEditDragRef.current = {
            strokeId: sel.id,
            mode: 'move',
            startX: pt.x,
            startY: pt.y,
            initialShapePoints: (sel.shapePoints || []).map((p) => ({ ...p })),
            hasMoved: false,
          };
          renderGeometryOverlay(pt, null, sel);
          return;
        }
      }

      let hitStroke: InkStroke | null = null;
      for (let i = strokes.length - 1; i >= 0; i--) {
        if (hitTestModifiableShape(strokes[i], pt.x, pt.y, 14 / Math.max(0.4, zoom))) {
          hitStroke = strokes[i];
          break;
        }
      }
      if (hitStroke) {
        setSelectedShapeId(hitStroke.id);
        renderGeometryOverlay(pt, null, hitStroke);
      } else {
        setSelectedShapeId(null);
      }
      return;
    }

    if (selectedShapeId) {
      setSelectedShapeId(null);
    }

    activePointerIdRef.current = e.pointerId;
    if (!tryCapturePointer(e.pointerId)) installWindowPointerFallback(e.pointerId);
    isDrawingRef.current = true;
    const strokes = pageRef.current.strokes || [];
    if (toolState.mode === 'trim') {
      trimDragStrokesRef.current = [...strokes];
      trimDragHasCommittedRef.current = false;
      lastTrimCursorRef.current = pt;
      applyTrimAtPointDuringDrag(pt, 15);
      trimPreviewRef.current = null;
      getPreparedActiveCtx();
      return;
    }
    const snappedPt = applyGeoSnap(pt, strokes);
    geoDragOriginRef.current = { x: snappedPt.x, y: snappedPt.y };
    renderGeometryOverlay(snappedPt, snappedPt);
  };

  const applyTrimAtPointDuringDrag = (pt: GeoPoint, tolPx: number): boolean => {
    const currentStrokes = trimDragStrokesRef.current ?? (pageRef.current.strokes || []);
    const preview = computeTrimPreview(
      pt,
      currentStrokes,
      tolPx / Math.max(0.4, zoom),
      pageW,
      pageH
    );
    if (!preview) return false;
    const nextStrokes = currentStrokes.flatMap((s) =>
      s.id === preview.targetStrokeId ? preview.replacements : [s]
    );
    trimDragStrokesRef.current = nextStrokes;
    const skipHistory = trimDragHasCommittedRef.current;
    trimDragHasCommittedRef.current = true;
    onCommitPageUpdateRef.current(
      { strokes: nextStrokes },
      'Recortar trazo geometrico',
      skipHistory,
      pageRef.current.id
    );
    return true;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isActive) return;
    if (
      (isDrawingRef.current || shapeEditDragRef.current) &&
      activePointerIdRef.current !== null &&
      e.pointerId !== activePointerIdRef.current
    ) {
      return;
    }

    const pt = getLocalCoords(e);
    isShiftHeldRef.current = e.shiftKey;

    if (shapeEditDragRef.current) {
      const drag = shapeEditDragRef.current;
      const dx = pt.x - drag.startX;
      const dy = pt.y - drag.startY;
      const baseStroke = (pageRef.current.strokes || []).find((s) => s.id === drag.strokeId);
      if (!baseStroke || !baseStroke.shapeKind) return;

      if (drag.mode === 'move' && !drag.hasMoved) {
        const moveDist = Math.hypot(dx, dy);
        if (moveDist < 4 / Math.max(0.4, zoom)) {
          return;
        }
        drag.hasMoved = true;
        setLiveShapeStroke(baseStroke);
        setTransientHiddenElements({
          pageId: pageRef.current.id,
          strokeIds: new Set([baseStroke.id]),
          imageIds: new Set(),
          textIds: new Set(),
        });
      }

      let nextShapePoints = drag.initialShapePoints.map((p) => ({ ...p }));
      if (drag.mode === 'move') {
        nextShapePoints = drag.initialShapePoints.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      } else if (drag.mode === 'handle' && drag.handleId) {
        const hId = drag.handleId;
        if (baseStroke.shapeKind === 'arc' && nextShapePoints.length >= 3) {
          if (hId === 'pt_0') {
            nextShapePoints = drag.initialShapePoints.map((p) => ({ x: p.x + dx, y: p.y + dy }));
          } else if (hId === 'pt_1' || hId === 'pt_2') {
            const center = nextShapePoints[0];
            const targetPt = toolState.snapEnabled
              ? applyGeoSnap(pt, pageRef.current.strokes || [], baseStroke.id)
              : pt;
            const r = Math.max(6, Math.hypot(targetPt.x - center.x, targetPt.y - center.y));
            const dragIdx = hId === 'pt_1' ? 1 : 2;
            const otherIdx = hId === 'pt_1' ? 2 : 1;
            nextShapePoints[dragIdx] = { x: targetPt.x, y: targetPt.y };
            const otherPt = nextShapePoints[otherIdx];
            const otherAng = Math.atan2(otherPt.y - center.y, otherPt.x - center.x);
            nextShapePoints[otherIdx] = {
              x: Math.round((center.x + Math.cos(otherAng) * r) * 100) / 100,
              y: Math.round((center.y + Math.sin(otherAng) * r) * 100) / 100,
            };
          }
        } else if (hId.startsWith('pt_')) {
          const idx = Number(hId.replace('pt_', ''));
          if (nextShapePoints[idx]) {
            const targetPt = toolState.snapEnabled
              ? applyGeoSnap(pt, pageRef.current.strokes || [], baseStroke.id)
              : pt;
            if (
              e.shiftKey &&
              (baseStroke.shapeKind === 'line' ||
                baseStroke.shapeKind === 'arrow' ||
                baseStroke.shapeKind === 'ray' ||
                baseStroke.shapeKind === 'infinite-line') &&
              nextShapePoints.length === 2
            ) {
              const otherIdx = idx === 0 ? 1 : 0;
              const snapped = snapPointToNotableAngle(nextShapePoints[otherIdx], targetPt);
              nextShapePoints[idx] = { x: snapped.x, y: snapped.y };
            } else {
              nextShapePoints[idx] = { x: targetPt.x, y: targetPt.y };
            }
          }
        } else {
          let initMinX = Infinity;
          let initMaxX = -Infinity;
          let initMinY = Infinity;
          let initMaxY = -Infinity;
          for (const sp of drag.initialShapePoints) {
            if (sp.x < initMinX) initMinX = sp.x;
            if (sp.x > initMaxX) initMaxX = sp.x;
            if (sp.y < initMinY) initMinY = sp.y;
            if (sp.y > initMaxY) initMaxY = sp.y;
          }
          const initW = Math.max(16, initMaxX - initMinX);
          const initH = Math.max(16, initMaxY - initMinY);
          const aspect = initW / initH;

          let minX = initMinX;
          let maxX = initMaxX;
          let minY = initMinY;
          let maxY = initMaxY;
          if (hId.includes('w')) minX = Math.min(maxX - 16, pt.x);
          if (hId.includes('e')) maxX = Math.max(minX + 16, pt.x);
          if (hId.includes('n')) minY = Math.min(maxY - 16, pt.y);
          if (hId.includes('s')) maxY = Math.max(minY + 16, pt.y);

          if (e.shiftKey) {
            const scale = Math.max((maxX - minX) / initW, (maxY - minY) / initH);
            const targetW = Math.max(16, Math.round(initW * scale));
            const targetH = Math.max(16, Math.round(targetW / aspect));
            if (hId.includes('w')) minX = initMaxX - targetW;
            else maxX = initMinX + targetW;
            if (hId.includes('n')) minY = initMaxY - targetH;
            else maxY = initMinY + targetH;
          }
          nextShapePoints = [
            { x: minX, y: minY },
            { x: maxX, y: maxY },
          ];
        }
      }

      const nextOutline = buildShapeOutlinePoints(
        baseStroke.shapeKind,
        nextShapePoints,
        baseStroke.size
      );
      const updatedLive: InkStroke = {
        ...baseStroke,
        shapePoints: nextShapePoints,
        points: nextOutline,
        bbox: computeStrokeBBox(nextOutline, baseStroke.size * 2),
      };
      setLiveShapeStroke(updatedLive);
      renderGeometryOverlay(pt, null, updatedLive);
      return;
    }

    if (!isDrawingRef.current) {
      if (toolState.mode === 'trim') {
        const tol = 16 / Math.max(0.4, zoom);
        trimPreviewRef.current = computeTrimPreview(
          pt,
          pageRef.current.strokes || [],
          tol,
          pageW,
          pageH
        );
        renderGeometryOverlay(pt, null);
      } else if (toolState.mode !== 'select') {
        trimPreviewRef.current = null;
        const snapped = applyGeoSnap(pt, pageRef.current.strokes || []);
        renderGeometryOverlay(snapped, null);
      }
      return;
    }

    if (toolState.mode === 'trim') {
      const prevPt = lastTrimCursorRef.current || pt;
      const dist = Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y);
      const stepPx = Math.max(4, 8 / Math.max(0.4, zoom));
      const steps = Math.min(16, Math.max(1, Math.ceil(dist / stepPx)));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const samplePt: GeoPoint = {
          x: prevPt.x + (pt.x - prevPt.x) * t,
          y: prevPt.y + (pt.y - prevPt.y) * t,
        };
        applyTrimAtPointDuringDrag(samplePt, 12);
      }
      lastTrimCursorRef.current = pt;
      trimPreviewRef.current = null;
      getPreparedActiveCtx();
      return;
    }

    const snappedEnd = applyGeoSnap(pt, pageRef.current.strokes || []);
    renderGeometryOverlay(snappedEnd, snappedEnd);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (
      activePointerIdRef.current !== null &&
      e.pointerId !== activePointerIdRef.current
    ) {
      return;
    }
    activePointerIdRef.current = null;
    if (windowFallbackCleanupRef.current) {
      windowFallbackCleanupRef.current();
      windowFallbackCleanupRef.current = null;
    }

    if (shapeEditDragRef.current) {
      const drag = shapeEditDragRef.current;
      const didMove = drag.hasMoved || drag.mode === 'handle';
      shapeEditDragRef.current = null;
      setTransientHiddenElements(null);
      getPreparedActiveCtx();
      if (didMove && liveShapeStroke) {
        const nextStrokes = (pageRef.current.strokes || []).map((s) =>
          s.id === liveShapeStroke.id ? liveShapeStroke : s
        );
        setLiveShapeStroke(null);
        onCommitPageUpdateRef.current(
          { strokes: nextStrokes },
          'Modificar figura',
          false,
          pageRef.current.id
        );
      } else {
        setLiveShapeStroke(null);
      }
      return;
    }

    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;

    const releasePt = getLocalCoords(e);
    const originPt = geoDragOriginRef.current || releasePt;
    geoDragOriginRef.current = null;
    const strokes = pageRef.current.strokes || [];
    const dragDist = Math.hypot(releasePt.x - originPt.x, releasePt.y - originPt.y);
    const mode = toolState.mode;
    const endPt = mode === 'trim' ? releasePt : applyGeoSnap(releasePt, strokes);

    if (mode === 'point') {
      commitGeometryStroke('point', [dragDist < 10 ? originPt : endPt], 'Punto geometrico');
      return;
    }

    if (mode === 'trim') {
      if (!trimDragHasCommittedRef.current) {
        applyTrimAtPointDuringDrag(releasePt, 15);
      }
      trimDragStrokesRef.current = null;
      trimDragHasCommittedRef.current = false;
      lastTrimCursorRef.current = null;
      trimPreviewRef.current = null;
      getPreparedActiveCtx();
      return;
    }

    if (mode === 'tangent') {
      const baseCircle = pendingBaseCircleRef.current;
      if (!baseCircle) {
        const found = findClosestBaseCircle(releasePt, strokes, 16 / Math.max(0.4, zoom));
        if (found) {
          pendingBaseCircleRef.current = found;
          setPendingGeoStepsCount(1);
          renderGeometryOverlay(endPt, null);
        } else {
          getPreparedActiveCtx();
        }
        return;
      }

      const onCircleTol = 8 / Math.max(0.5, zoom);
      const anchors = pendingGeoAnchorsRef.current;

      if (anchors.length === 0) {
        if (dragDist >= 10) {
          const candsOrigin = buildTangentsToCircleFromPoint(
            baseCircle,
            originPt,
            pageW,
            pageH,
            onCircleTol
          );
          const chosen = pickTangentByCursor(candsOrigin, endPt);
          pendingBaseCircleRef.current = null;
          pendingGeoAnchorsRef.current = [];
          setPendingGeoStepsCount(0);
          if (chosen) {
            commitGeometryStroke('infinite-line', chosen.line, 'Recta tangente');
          } else {
            getPreparedActiveCtx();
          }
          return;
        }

        const cands = buildTangentsToCircleFromPoint(
          baseCircle,
          endPt,
          pageW,
          pageH,
          onCircleTol
        );
        if (cands.length === 1) {
          pendingBaseCircleRef.current = null;
          pendingGeoAnchorsRef.current = [];
          setPendingGeoStepsCount(0);
          commitGeometryStroke('infinite-line', cands[0].line, 'Recta tangente');
        } else if (cands.length === 2) {
          pendingGeoAnchorsRef.current = [endPt];
          setPendingGeoStepsCount(2);
          renderGeometryOverlay(endPt, null);
        } else {
          getPreparedActiveCtx();
        }
        return;
      }

      const cands = buildTangentsToCircleFromPoint(
        baseCircle,
        anchors[0],
        pageW,
        pageH,
        0.5
      );
      const chosen = pickTangentByCursor(cands, endPt);
      pendingBaseCircleRef.current = null;
      pendingGeoAnchorsRef.current = [];
      setPendingGeoStepsCount(0);
      if (chosen) {
        commitGeometryStroke('infinite-line', chosen.line, 'Recta tangente');
      } else {
        getPreparedActiveCtx();
      }
      return;
    }

    if (mode === 'perpendicular' || mode === 'parallel') {
      const base = pendingBaseLineRef.current;
      if (!base) {
        const found = findClosestBaseLine(releasePt, strokes, 16 / Math.max(0.4, zoom));
        if (found) {
          pendingBaseLineRef.current = found;
          setPendingGeoStepsCount(1);
          renderGeometryOverlay(endPt, null);
        } else {
          getPreparedActiveCtx();
        }
        return;
      }
      const seg =
        mode === 'perpendicular'
          ? buildPerpendicularThroughPoint(base, endPt, pageW, pageH)
          : buildParallelThroughPoint(base, endPt, pageW, pageH);
      pendingBaseLineRef.current = null;
      setPendingGeoStepsCount(0);
      if (seg) {
        commitGeometryStroke(
          'infinite-line',
          [seg[0], seg[1]],
          mode === 'perpendicular' ? 'Recta perpendicular' : 'Recta paralela'
        );
      } else {
        getPreparedActiveCtx();
      }
      return;
    }

    if (mode === 'triangle' || mode === 'angle-bisector') {
      const anchors = [...pendingGeoAnchorsRef.current];
      if (anchors.length === 0 && dragDist >= 10) {
        anchors.push(originPt, endPt);
      } else {
        anchors.push(dragDist < 10 && anchors.length === 0 ? originPt : endPt);
      }
      if (anchors.length >= 3) {
        const [a, b, c] = anchors;
        pendingGeoAnchorsRef.current = [];
        setPendingGeoStepsCount(0);
        if (mode === 'triangle') {
          commitGeometryStroke('triangle', [a, b, c], 'Triangulo geometrico');
        } else {
          const bisRay = buildAngleBisector(a, b, c, pageW, pageH);
          if (bisRay) {
            commitGeometryStroke('ray', [bisRay[0], bisRay[1]], 'Bisectriz');
          } else {
            getPreparedActiveCtx();
          }
        }
        return;
      }
      pendingGeoAnchorsRef.current = anchors;
      setPendingGeoStepsCount(anchors.length);
      renderGeometryOverlay(endPt, null);
      return;
    }

    const commitTwoPoint = (p1: GeoPoint, p2: GeoPoint) => {
      if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 4) {
        getPreparedActiveCtx();
        return;
      }
      const adjustedP2 =
        e.shiftKey &&
        (mode === 'segment' || mode === 'line' || mode === 'ray' || mode === 'arrow')
          ? snapPointToNotableAngle(p1, p2)
          : p2;
      const spec = buildPreviewShapeSpec(p1, adjustedP2);
      if (!spec) {
        getPreparedActiveCtx();
        return;
      }
      commitGeometryStroke(spec.shapeKind, spec.shapePoints, 'Figura geometrica');
    };

    if (pendingGeoAnchorsRef.current.length === 0) {
      if (dragDist >= 10) {
        commitTwoPoint(originPt, endPt);
      } else {
        pendingGeoAnchorsRef.current = [originPt];
        setPendingGeoStepsCount(1);
        renderGeometryOverlay(endPt, null);
      }
    } else {
      const p1 = pendingGeoAnchorsRef.current[0];
      pendingGeoAnchorsRef.current = [];
      setPendingGeoStepsCount(0);
      commitTwoPoint(p1, endPt);
    }
  };

  const handleToggleSelectedShapeGuide = () => {
    if (!selectedShapeId) return;
    const nextStrokes = (pageRef.current.strokes || []).map((s) =>
      s.id === selectedShapeId
        ? { ...s, isConstructionGuide: !s.isConstructionGuide || undefined }
        : s
    );
    onCommitPageUpdateRef.current(
      { strokes: nextStrokes },
      'Alternar guia de construccion',
      false,
      pageRef.current.id
    );
  };

  const handleDuplicateSelectedShape = () => {
    if (!selectedShapeId) return;
    const target = (pageRef.current.strokes || []).find((s) => s.id === selectedShapeId);
    if (!target || !target.shapePoints) return;
    const dupId = `shape_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const nextShapePts = target.shapePoints.map((p) => ({ x: p.x + 18, y: p.y + 18 }));
    const nextPts = target.points.map((p) => ({ ...p, x: p.x + 18, y: p.y + 18 }));
    const dupStroke: InkStroke = {
      ...target,
      id: dupId,
      shapePoints: nextShapePts,
      points: nextPts,
      bbox: computeStrokeBBox(nextPts, target.size * 2),
      createdAt: Date.now(),
    };
    const nextStrokes = [...(pageRef.current.strokes || []), dupStroke];
    setSelectedShapeId(dupId);
    onCommitPageUpdateRef.current(
      { strokes: nextStrokes },
      'Duplicar figura',
      false,
      pageRef.current.id
    );
  };

  const handleDeleteSelectedShape = () => {
    if (!selectedShapeId) return;
    const nextStrokes = (pageRef.current.strokes || []).filter(
      (s) => s.id !== selectedShapeId
    );
    setSelectedShapeId(null);
    onCommitPageUpdateRef.current(
      { strokes: nextStrokes },
      'Eliminar figura',
      false,
      pageRef.current.id
    );
  };

  const activeShapeStroke =
    liveShapeStroke ||
    (selectedShapeId ? (page.strokes || []).find((s) => s.id === selectedShapeId) || null : null);

  const shapeHandles = activeShapeStroke ? getShapeControlHandles(activeShapeStroke) : [];
  const activeShapeBBox = activeShapeStroke
    ? computeStrokeBBox(activeShapeStroke.points, 6)
    : null;

  type NumericSpec =
    | {
        labelA: string;
        valA: string;
        unitA: string;
        labelB?: string;
        valB?: string;
        unitB?: string;
      }
    | null;

  const computeNumericSpecForStroke = (st: InkStroke | null): NumericSpec => {
    if (!st || !st.shapeKind || !st.shapePoints) return null;
    const sp = st.shapePoints;
    const k = st.shapeKind;
    if ((k === 'line' || k === 'arrow' || k === 'ray') && sp.length >= 2) {
      const lenPx = Math.hypot(sp[1].x - sp[0].x, sp[1].y - sp[0].y);
      const angDeg =
        Math.round(
          (((Math.atan2(-(sp[1].y - sp[0].y), sp[1].x - sp[0].x) * 180) / Math.PI + 360) % 360) *
            10
        ) / 10;
      return {
        labelA: 'L',
        valA: formatUnitNumber(pxToUnit(lenPx, unitCfg, unitDims), toolState.measurementUnit),
        unitA: toolState.measurementUnit,
        labelB: 'θ',
        valB: String(angDeg),
        unitB: '°',
      };
    }
    if (k === 'ellipse' && sp.length === 2) {
      const wPx = Math.abs(sp[1].x - sp[0].x);
      const hPx = Math.abs(sp[1].y - sp[0].y);
      const isCircle = Math.abs(wPx - hPx) / Math.max(wPx, hPx, 1) < 0.05;
      if (isCircle) {
        const rPx = (wPx + hPx) / 4;
        return {
          labelA: 'R',
          valA: formatUnitNumber(pxToUnit(rPx, unitCfg, unitDims), toolState.measurementUnit),
          unitA: toolState.measurementUnit,
          labelB: 'Ø',
          valB: formatUnitNumber(pxToUnit(rPx * 2, unitCfg, unitDims), toolState.measurementUnit),
          unitB: toolState.measurementUnit,
        };
      }
      return {
        labelA: 'An',
        valA: formatUnitNumber(pxToUnit(wPx, unitCfg, unitDims), toolState.measurementUnit),
        unitA: toolState.measurementUnit,
        labelB: 'Al',
        valB: formatUnitNumber(pxToUnit(hPx, unitCfg, unitDims), toolState.measurementUnit),
        unitB: toolState.measurementUnit,
      };
    }
    if (k === 'arc' && sp.length >= 3) {
      const rPx = Math.hypot(sp[1].x - sp[0].x, sp[1].y - sp[0].y);
      const sAng = normalizeAngle(Math.atan2(sp[1].y - sp[0].y, sp[1].x - sp[0].x));
      const eAng = normalizeAngle(Math.atan2(sp[2].y - sp[0].y, sp[2].x - sp[0].x));
      const sweepDeg = Math.round(((arcSweepAngle(sAng, eAng) * 180) / Math.PI) * 10) / 10;
      return {
        labelA: 'R',
        valA: formatUnitNumber(pxToUnit(rPx, unitCfg, unitDims), toolState.measurementUnit),
        unitA: toolState.measurementUnit,
        labelB: 'Δθ',
        valB: String(sweepDeg),
        unitB: '°',
      };
    }
    if (k === 'rectangle' && sp.length >= 2) {
      let wPx = 0;
      let hPx = 0;
      if (sp.length === 4) {
        wPx = Math.hypot(sp[1].x - sp[0].x, sp[1].y - sp[0].y);
        hPx = Math.hypot(sp[3].x - sp[0].x, sp[3].y - sp[0].y);
      } else {
        wPx = Math.abs(sp[1].x - sp[0].x);
        hPx = Math.abs(sp[1].y - sp[0].y);
      }
      return {
        labelA: 'An',
        valA: formatUnitNumber(pxToUnit(wPx, unitCfg, unitDims), toolState.measurementUnit),
        unitA: toolState.measurementUnit,
        labelB: 'Al',
        valB: formatUnitNumber(pxToUnit(hPx, unitCfg, unitDims), toolState.measurementUnit),
        unitB: toolState.measurementUnit,
      };
    }
    if (k === 'polygon' && sp.length >= 3) {
      const cx = sp.reduce((acc, p) => acc + p.x, 0) / sp.length;
      const cy = sp.reduce((acc, p) => acc + p.y, 0) / sp.length;
      const rPx = sp.reduce((acc, p) => acc + Math.hypot(p.x - cx, p.y - cy), 0) / sp.length;
      return {
        labelA: 'R',
        valA: formatUnitNumber(pxToUnit(rPx, unitCfg, unitDims), toolState.measurementUnit),
        unitA: toolState.measurementUnit,
      };
    }
    return null;
  };

  const numericSpec = computeNumericSpecForStroke(activeShapeStroke);
  const [draftValA, setDraftValA] = useState('');
  const [draftValB, setDraftValB] = useState('');
  const focusedFieldRef = useRef<'A' | 'B' | null>(null);

  useEffect(() => {
    if (!numericSpec) {
      setDraftValA('');
      setDraftValB('');
      return;
    }
    if (focusedFieldRef.current !== 'A') setDraftValA(numericSpec.valA);
    if (focusedFieldRef.current !== 'B') setDraftValB(numericSpec.valB ?? '');
  }, [
    numericSpec?.valA,
    numericSpec?.valB,
    activeShapeStroke?.id,
    toolState.measurementUnit,
    toolState.scaleMode,
    toolState.scaleDenominator,
    toolState.unitsPerGridCell,
  ]);

  const applyNumericEdit = (field: 'A' | 'B', rawStr: string) => {
    if (!activeShapeStroke || !activeShapeStroke.shapeKind || !activeShapeStroke.shapePoints) {
      return;
    }
    const parsed = Number(rawStr.replace(',', '.'));
    if (!Number.isFinite(parsed)) return;

    const k = activeShapeStroke.shapeKind;
    const sp = activeShapeStroke.shapePoints;
    const maxPx = Math.max(pageW, pageH) * 2;
    const clampPx = (px: number) => Math.max(4, Math.min(maxPx, px));
    let nextShapePoints = sp.map((p) => ({ ...p }));
    const round2Pt = (x: number, y: number) => ({
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
    });

    if ((k === 'line' || k === 'arrow' || k === 'ray') && sp.length >= 2) {
      const curLen = Math.hypot(sp[1].x - sp[0].x, sp[1].y - sp[0].y);
      const curAngMath = Math.atan2(-(sp[1].y - sp[0].y), sp[1].x - sp[0].x);
      const nextLen = field === 'A' ? clampPx(unitToPx(parsed, unitCfg, unitDims)) : curLen;
      const nextAngMath = field === 'B' ? (parsed * Math.PI) / 180 : curAngMath;
      nextShapePoints = [
        { ...sp[0] },
        round2Pt(
          sp[0].x + Math.cos(nextAngMath) * nextLen,
          sp[0].y - Math.sin(nextAngMath) * nextLen
        ),
      ];
    } else if (k === 'ellipse' && sp.length === 2) {
      const cx = (sp[0].x + sp[1].x) / 2;
      const cy = (sp[0].y + sp[1].y) / 2;
      const curW = Math.abs(sp[1].x - sp[0].x);
      const curH = Math.abs(sp[1].y - sp[0].y);
      const isCircle = Math.abs(curW - curH) / Math.max(curW, curH, 1) < 0.05;
      if (isCircle) {
        const targetPx = clampPx(unitToPx(parsed, unitCfg, unitDims) * (field === 'A' ? 1 : 0.5));
        nextShapePoints = [
          round2Pt(cx - targetPx, cy - targetPx),
          round2Pt(cx + targetPx, cy + targetPx),
        ];
      } else {
        const nextW = field === 'A' ? clampPx(unitToPx(parsed, unitCfg, unitDims)) : curW;
        const nextH = field === 'B' ? clampPx(unitToPx(parsed, unitCfg, unitDims)) : curH;
        nextShapePoints = [
          round2Pt(cx - nextW / 2, cy - nextH / 2),
          round2Pt(cx + nextW / 2, cy + nextH / 2),
        ];
      }
    } else if (k === 'arc' && sp.length >= 3) {
      const center = sp[0];
      const curR = Math.max(4, Math.hypot(sp[1].x - center.x, sp[1].y - center.y));
      const sAng = normalizeAngle(Math.atan2(sp[1].y - center.y, sp[1].x - center.x));
      const eAng = normalizeAngle(Math.atan2(sp[2].y - center.y, sp[2].x - center.x));
      const curSweepRad = arcSweepAngle(sAng, eAng);
      const nextR = field === 'A' ? clampPx(unitToPx(parsed, unitCfg, unitDims)) : curR;
      const clampedSweepDeg = Math.max(1, Math.min(359, parsed));
      const nextSweepRad = field === 'B' ? (clampedSweepDeg * Math.PI) / 180 : curSweepRad;
      nextShapePoints = [
        { ...center },
        round2Pt(center.x + Math.cos(sAng) * nextR, center.y + Math.sin(sAng) * nextR),
        round2Pt(
          center.x + Math.cos(sAng + nextSweepRad) * nextR,
          center.y + Math.sin(sAng + nextSweepRad) * nextR
        ),
      ];
    } else if (k === 'rectangle' && sp.length >= 2) {
      if (sp.length === 4) {
        const v0 = sp[0];
        const ux = sp[1].x - v0.x;
        const uy = sp[1].y - v0.y;
        const curW = Math.max(4, Math.hypot(ux, uy));
        const vx = sp[3].x - v0.x;
        const vy = sp[3].y - v0.y;
        const curH = Math.max(4, Math.hypot(vx, vy));
        const nextW = field === 'A' ? clampPx(unitToPx(parsed, unitCfg, unitDims)) : curW;
        const nextH = field === 'B' ? clampPx(unitToPx(parsed, unitCfg, unitDims)) : curH;
        const ex = (ux / curW) * nextW;
        const ey = (uy / curW) * nextW;
        const fx = (vx / curH) * nextH;
        const fy = (vy / curH) * nextH;
        nextShapePoints = [
          { ...v0 },
          round2Pt(v0.x + ex, v0.y + ey),
          round2Pt(v0.x + ex + fx, v0.y + ey + fy),
          round2Pt(v0.x + fx, v0.y + fy),
        ];
      } else {
        const minX = Math.min(sp[0].x, sp[1].x);
        const minY = Math.min(sp[0].y, sp[1].y);
        const curW = Math.abs(sp[1].x - sp[0].x);
        const curH = Math.abs(sp[1].y - sp[0].y);
        const nextW = field === 'A' ? clampPx(unitToPx(parsed, unitCfg, unitDims)) : curW;
        const nextH = field === 'B' ? clampPx(unitToPx(parsed, unitCfg, unitDims)) : curH;
        nextShapePoints = [
          round2Pt(minX, minY),
          round2Pt(minX + nextW, minY + nextH),
        ];
      }
    } else if (k === 'polygon' && sp.length >= 3 && field === 'A') {
      const cx = sp.reduce((acc, p) => acc + p.x, 0) / sp.length;
      const cy = sp.reduce((acc, p) => acc + p.y, 0) / sp.length;
      const curR = Math.max(
        4,
        sp.reduce((acc, p) => acc + Math.hypot(p.x - cx, p.y - cy), 0) / sp.length
      );
      const nextR = clampPx(unitToPx(parsed, unitCfg, unitDims));
      const scale = nextR / curR;
      nextShapePoints = sp.map((p) =>
        round2Pt(cx + (p.x - cx) * scale, cy + (p.y - cy) * scale)
      );
    } else {
      return;
    }

    const nextOutline = buildShapeOutlinePoints(k, nextShapePoints, activeShapeStroke.size);
    const updated: InkStroke = {
      ...activeShapeStroke,
      shapePoints: nextShapePoints,
      points: nextOutline,
      bbox: computeStrokeBBox(nextOutline, activeShapeStroke.size * 2),
    };
    const nextStrokes = (pageRef.current.strokes || []).map((s) =>
      s.id === updated.id ? updated : s
    );
    onCommitPageUpdateRef.current(
      { strokes: nextStrokes },
      'Ajustar dimensiones de figura',
      false,
      pageRef.current.id
    );
  };

  return (
    <div
      ref={layerContainerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerLeave={() => {
        if (toolState.mode === 'trim' && trimPreviewRef.current && !isDrawingRef.current) {
          trimPreviewRef.current = null;
          getPreparedActiveCtx();
        }
      }}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={(e) => {
        if (activePointerIdRef.current === e.pointerId) {
          handlePointerUp(e as unknown as React.PointerEvent<HTMLDivElement>);
        }
      }}
      className={`absolute inset-0 rounded-sm overflow-hidden ${
        isActive
          ? toolState.mode === 'select'
            ? 'pointer-events-auto cursor-default'
            : 'pointer-events-auto cursor-crosshair'
          : 'pointer-events-none'
      }`}
      style={{
        zIndex: isActive ? 18 : 6,
        touchAction: stylusOnlyMode ? 'pan-x pan-y' : 'none',
      }}
    >
      {/* Lienzo HiDPI para snap, guias base, vistas elasticas y edicion en vivo */}
      <canvas
        ref={activeCanvasRef}
        className="absolute pointer-events-none"
        style={{ zIndex: 1 }}
      />

      {/* Indicador de paso pendiente */}
      {isActive && pendingGeoStepsCount > 0 && (
        <div
          data-shape-ui="true"
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-2 bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] px-3 py-1.5 rounded-full shadow-xl border border-[var(--gf-border-strong)] text-[11px] z-30"
        >
          <span className="text-[var(--gf-accent)] font-medium">
            {pendingBaseCircleRef.current
              ? pendingGeoStepsCount >= 2
                ? 'Mueve el cursor al lado deseado y haz clic para fijar la tangente'
                : 'Circunferencia seleccionada: marca un punto en el borde o exterior'
              : pendingBaseLineRef.current
              ? 'Selecciona el punto de paso'
              : `Paso ${pendingGeoStepsCount + 1} pendiente`}
          </span>
          <button
            type="button"
            onClick={clearPendingState}
            className="px-2 py-0.5 rounded-full bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text-secondary)] transition cursor-pointer"
          >
            Cancelar
          </button>
        </div>
      )}

      {/* Nodos de edicion y acciones minimas (Guia / Definitiva, Duplicar, Eliminar) */}
      {isActive && activeShapeStroke && activeShapeBBox && (
        <>
          {shapeHandles.map((h) => (
            <div
              key={h.id}
              data-shape-ui="true"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                activePointerIdRef.current = e.pointerId;
                if (!tryCapturePointer(e.pointerId)) {
                  installWindowPointerFallback(e.pointerId);
                }
                const pt = getLocalCoords(e);
                shapeEditDragRef.current = {
                  strokeId: activeShapeStroke.id,
                  mode: 'handle',
                  handleId: h.id,
                  startX: pt.x,
                  startY: pt.y,
                  initialShapePoints: (activeShapeStroke.shapePoints || []).map((p) => ({
                    ...p,
                  })),
                  hasMoved: true,
                };
                setLiveShapeStroke(activeShapeStroke);
                setTransientHiddenElements({
                  pageId: pageRef.current.id,
                  strokeIds: new Set([activeShapeStroke.id]),
                  imageIds: new Set(),
                  textIds: new Set(),
                });
                renderGeometryOverlay(pt, null, activeShapeStroke);
              }}
              className="absolute w-3.5 h-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white border-2 border-[var(--gf-accent)] shadow-md hover:scale-125 transition-transform z-20"
              style={{
                left: h.x * zoom,
                top: h.y * zoom,
                cursor: h.cursor,
              }}
              title="Arrastra para ajustar"
            />
          ))}

          {(() => {
            const shapeBarPos = clampFloatingBarToVisibleZone(
              ((activeShapeBBox.minX + activeShapeBBox.maxX) / 2) * zoom,
              activeShapeBBox.minY * zoom - 44,
              zoom,
              numericSpec ? 270 : 190,
              38
            );
            return (
              <div
                data-shape-ui="true"
                onPointerDown={(e) => e.stopPropagation()}
                className="absolute -translate-x-1/2 flex items-center gap-1.5 bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] px-2.5 py-1 rounded-full shadow-xl border border-[var(--gf-border-strong)] text-[11px] z-20 whitespace-nowrap"
                style={{
                  left: shapeBarPos.left,
                  top: shapeBarPos.top,
                }}
              >
                {numericSpec && (
                  <>
                    <label className="flex items-center gap-1 bg-[var(--gf-input-bg)] border border-[var(--gf-border)] rounded-full px-2 py-0.5">
                      <span className="text-[10px] font-semibold text-[var(--gf-text-muted)]">
                        {numericSpec.labelA}
                      </span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={draftValA}
                        onFocus={(e) => {
                          focusedFieldRef.current = 'A';
                          e.currentTarget.select();
                        }}
                        onChange={(e) => setDraftValA(e.target.value)}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === 'Enter') {
                            applyNumericEdit('A', draftValA);
                            e.currentTarget.blur();
                          } else if (e.key === 'Escape') {
                            focusedFieldRef.current = null;
                            setDraftValA(numericSpec.valA);
                            e.currentTarget.blur();
                          }
                        }}
                        onBlur={() => {
                          focusedFieldRef.current = null;
                          if (draftValA !== numericSpec.valA) {
                            applyNumericEdit('A', draftValA);
                          }
                        }}
                        className="w-12 bg-transparent text-right outline-none font-mono text-[11px] text-[var(--gf-text)]"
                      />
                      <span className="text-[10px] text-[var(--gf-text-muted)]">
                        {numericSpec.unitA}
                      </span>
                    </label>
                    {numericSpec.labelB && (
                      <label className="flex items-center gap-1 bg-[var(--gf-input-bg)] border border-[var(--gf-border)] rounded-full px-2 py-0.5">
                        <span className="text-[10px] font-semibold text-[var(--gf-text-muted)]">
                          {numericSpec.labelB}
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={draftValB}
                          onFocus={(e) => {
                            focusedFieldRef.current = 'B';
                            e.currentTarget.select();
                          }}
                          onChange={(e) => setDraftValB(e.target.value)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                              applyNumericEdit('B', draftValB);
                              e.currentTarget.blur();
                            } else if (e.key === 'Escape') {
                              focusedFieldRef.current = null;
                              setDraftValB(numericSpec.valB || '');
                              e.currentTarget.blur();
                            }
                          }}
                          onBlur={() => {
                            focusedFieldRef.current = null;
                            if (draftValB !== (numericSpec.valB || '')) {
                              applyNumericEdit('B', draftValB);
                            }
                          }}
                          className="w-11 bg-transparent text-right outline-none font-mono text-[11px] text-[var(--gf-text)]"
                        />
                        <span className="text-[10px] text-[var(--gf-text-muted)]">
                          {numericSpec.unitB}
                        </span>
                      </label>
                    )}
                    <div className="w-[1px] h-3.5 bg-[var(--gf-border)]" />
                  </>
                )}
                <button
                  type="button"
                  onClick={handleToggleSelectedShapeGuide}
                  className={`px-2 py-0.5 rounded-full transition cursor-pointer ${
                    activeShapeStroke.isConstructionGuide
                      ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] font-semibold'
                      : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)]'
                  }`}
                  title="Alternar entre linea guia y definitiva"
                >
                  {activeShapeStroke.isConstructionGuide ? 'Guia' : 'Definitiva'}
                </button>
                <div className="w-[1px] h-3.5 bg-[var(--gf-border)]" />
                <button
                  type="button"
                  onClick={handleDuplicateSelectedShape}
                  className="flex items-center gap-1 px-2 py-0.5 rounded-full text-emerald-400 hover:bg-emerald-500/15 transition cursor-pointer"
                  title="Duplicar figura"
                >
                  <CopyPlus className="w-3.5 h-3.5" />
                  <span>Duplicar</span>
                </button>
                <div className="w-[1px] h-3.5 bg-[var(--gf-border)]" />
                <button
                  type="button"
                  onClick={handleDeleteSelectedShape}
                  className="p-1 rounded-full hover:bg-rose-500/20 text-rose-400 transition cursor-pointer"
                  title="Eliminar figura"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })()}
        </>
      )}
    </div>
  );
};
