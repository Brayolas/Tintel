import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { InkPoint, InkStroke } from '../../types/tintel';
import type { IndependentToolLayerProps } from '../types';
import { resolvePageDimensions } from '../../utils/pageSizes';
import {
  computeCanvasViewportClip,
  getViewportRectFromDom,
  isVisibleRectCoveredByClip,
  type CanvasViewportClip,
} from '../../utils/canvasViewportClip';
import {
  consumeAdjacentPointerHandoff,
  consumeStaticDirtyRect,
  getTransientHiddenElements,
  setNextStaticDirtyRect,
  subscribeTransientHiddenElements,
  type DirtyRect,
} from '../../utils/transientLayerBridge';
import { eraseStandardPartial, eraseWholeStrokes } from '../eraser/eraserEngine';
import { loadEraserToolState } from '../eraser/eraserTypes';
import {
  buildChiselRibbonPath,
  buildFountainPenPath,
  buildShapeOutlinePoints,
  buildStraightLineInkPoints,
  computeStrokeBBox,
  finalizeFreehandStrokePoints,
  InkStabilizer,
  isBackgroundLayerStroke,
  isPaperColorDark,
  pointToSegmentDistance,
  recognizeDrawAndHoldShape,
  renderWritingStroke,
  selectSafePredictedPoint,
  shouldUseStrokePrediction,
  snapPointToNotableAngle,
} from './writingEngine';
import {
  loadWritingToolState,
  mmToPx,
  subscribeWritingToolState,
  type WritingToolState,
} from './writingTypes';
import { renderGeometryDimensionLabelsCanvas } from '../geometry/geometryLabels';
import {
  loadGeometryToolState,
  subscribeGeometryToolState,
  type GeometryToolState,
} from '../geometry/geometryToolState';

export interface WritingToolLayerProps extends IndependentToolLayerProps {
  /** Indica si la app esta en Modo Lectura puro (activeToolId === null) para revelar Study Tape */
  isReadMode?: boolean;
}

const DRAW_HOLD_DELAY_MS = 380;
const DRAW_HOLD_STILL_RADIUS_PX = 5.5;

const isAndroidRuntime = (): boolean =>
  typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

function rectsIntersectBBox(
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | undefined,
  rect: DirtyRect,
  extraPad = 4
): boolean {
  if (!bbox) return true;
  return !(
    bbox.maxX + extraPad < rect.x ||
    bbox.minX - extraPad > rect.x + rect.w ||
    bbox.maxY + extraPad < rect.y ||
    bbox.minY - extraPad > rect.y + rect.h
  );
}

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

export const WritingToolLayer: React.FC<WritingToolLayerProps> = ({
  page,
  isActive,
  isReadMode = false,
  zoom,
  stylusOnlyMode = false,
  onCommitPageUpdate,
}) => {
  const [toolState, setToolState] = useState<WritingToolState>(() => loadWritingToolState());
  const [revealedTapeIds, setRevealedTapeIds] = useState<Set<string>>(() => new Set());
  const [cursorScreenPos, setCursorScreenPos] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [isPointerPressed, setIsPointerPressed] = useState(false);
  const [viewportClipVersion, setViewportClipVersion] = useState(0);
  const [hiddenStrokeVersion, setHiddenStrokeVersion] = useState(0);
  const lastClientPosRef = useRef<{ clientX: number; clientY: number } | null>(null);

  const layerContainerRef = useRef<HTMLDivElement | null>(null);
  const backInkStaticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const highlighterStaticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inkStaticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frontHighlighterStaticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const studyTapeStaticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cursorOverlayRef = useRef<HTMLDivElement | null>(null);
  const shiftBadgeRef = useRef<HTMLDivElement | null>(null);

  const isDrawingRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const currentPointsRef = useRef<InkPoint[]>([]);
  const predictedPointsRef = useRef<InkPoint[]>([]);
  const stabilizerRef = useRef<InkStabilizer | null>(null);
  const isShiftHeldRef = useRef(false);
  const lastPointerPtRef = useRef<InkPoint | null>(null);
  const { width: pageW, height: pageH, widthMm: pageWidthMm } = resolvePageDimensions(page);
  const pageDimsRef = useRef({ width: pageW, height: pageH, widthMm: pageWidthMm });
  pageDimsRef.current = { width: pageW, height: pageH, widthMm: pageWidthMm };
  const [geoLabelState, setGeoLabelState] = useState<GeometryToolState>(() =>
    loadGeometryToolState()
  );
  const geoLabelStateRef = useRef(geoLabelState);
  geoLabelStateRef.current = geoLabelState;

  const activeCanvasCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const activeCanvasClipRef = useRef<CanvasViewportClip | null>(null);
  const activeCanvasZoomRef = useRef<number>(0);
  const staticClipRef = useRef<CanvasViewportClip>({
    x: 0,
    y: 0,
    w: pageW,
    h: pageH,
    scaleFactor: 2,
    isClipped: false,
  });
  const pendingClearActiveCanvasRef = useRef(false);
  const activeDirtyRectRef = useRef<DirtyRect | null>(null);
  const lastPenTimeRef = useRef(0);
  const liveRenderRafRef = useRef<number | null>(null);
  const handoffFallbackCleanupRef = useRef<(() => void) | null>(null);

  // Estado Draw & Hold (~380 ms quieto al final del trazo)
  const holdTimerRef = useRef<number | null>(null);
  const holdAnchorRef = useRef<{ x: number; y: number } | null>(null);
  const drawHoldSnappedRef = useRef<{
    shapeKind: 'line' | 'arrow' | 'rectangle' | 'ellipse' | 'triangle';
    shapePoints: { x: number; y: number }[];
    outlinePoints: InkPoint[];
    initialCenter: { x: number; y: number };
    initialDragDist: number;
    baseShapePoints: { x: number; y: number }[];
  } | null>(null);

  // Estado de borrado rapido con goma trasera (e.button === 5 / buttons & 32) o boton lateral del stylus (e.button === 2)
  const stylusQuickEraseRef = useRef<{
    pointerId: number;
    pageId: string;
    triggerButton: number;
    lastPt: { x: number; y: number };
    workingStrokes: InkStroke[];
    hasRecordedHistory: boolean;
    hasDeferredPersist: boolean;
    pendingPts: { x: number; y: number }[];
    rafId: number | null;
  } | null>(null);

  const cancelHoldTimer = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  const cancelLiveRender = () => {
    if (liveRenderRafRef.current !== null) {
      window.cancelAnimationFrame(liveRenderRafRef.current);
      liveRenderRafRef.current = null;
    }
  };

  const zoomRedrawTimerRef = useRef<number | null>(null);
  const renderedStaticStateRef = useRef<{
    pageId: string;
    zoom: number;
    clip: CanvasViewportClip;
    strokes: InkStroke[];
    hiddenSig: string;
    revealedSig: string;
    geoLabelsSig: string;
    paperColor?: string;
  }>({
    pageId: '',
    zoom: 0,
    clip: staticClipRef.current,
    strokes: [],
    hiddenSig: '',
    revealedSig: '',
    geoLabelsSig: '',
    paperColor: undefined,
  });
  const liveFountainBakeRef = useRef<{
    bakedIndex: number;
    bakedArcLen: number;
    path: Path2D;
  }>({
    bakedIndex: 0,
    bakedArcLen: 0,
    path: new Path2D(),
  });
  const liveHighlighterStampRef = useRef<{
    initialized: boolean;
    stampedCount: number;
    tip: 'round' | 'chisel';
    color: string;
    sizePx: number;
  }>({
    initialized: false,
    stampedCount: 0,
    tip: 'round',
    color: '',
    sizePx: 0,
  });
  const liveStudyTapeBakeRef = useRef<{
    bakedCount: number;
    path: Path2D;
  }>({
    bakedCount: 0,
    path: new Path2D(),
  });

  const pageRef = useRef(page);
  pageRef.current = page;

  const onCommitPageUpdateRef = useRef(onCommitPageUpdate);
  onCommitPageUpdateRef.current = onCommitPageUpdate;

  const hideShiftBadge = useCallback(() => {
    const el = shiftBadgeRef.current;
    if (el) {
      el.style.display = 'none';
    }
  }, []);

  const updateShiftBadge = useCallback(
    (x: number, y: number, label: string) => {
      const el = shiftBadgeRef.current;
      if (!el) return;
      const px = x * zoom;
      const py = Math.max(24, y * zoom - 14);
      el.style.transform = `translate3d(${px}px, ${py}px, 0) translate(-50%, -100%)`;
      el.textContent = label;
      el.style.display = 'block';
    },
    [zoom]
  );

  const computeStaticClip = useCallback((): CanvasViewportClip => {
    const isAndroid = isAndroidRuntime();
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const container = layerContainerRef.current;
    const pageRect = container ? container.getBoundingClientRect() : null;
    const viewportRect = getViewportRectFromDom();
    const dims = pageDimsRef.current;
    return computeCanvasViewportClip({
      pageWidth: dims.width,
      pageHeight: dims.height,
      zoom,
      dpr,
      isAndroid,
      pageRect,
      viewportRect,
      maxScale: 8.0,
      maxBackingPixels: isAndroid ? 4_000_000 : 8_000_000,
    });
  }, [zoom, pageW, pageH]);

  const computeActiveClip = useCallback((): CanvasViewportClip => {
    const isAndroid = isAndroidRuntime();
    const dpr = Math.min(2.0, window.devicePixelRatio || 1);
    const container = layerContainerRef.current;
    const pageRect = container ? container.getBoundingClientRect() : null;
    const viewportRect = getViewportRectFromDom();
    const dims = pageDimsRef.current;
    return computeCanvasViewportClip({
      pageWidth: dims.width,
      pageHeight: dims.height,
      zoom,
      dpr,
      isAndroid,
      pageRect,
      viewportRect,
      maxScale: isAndroid ? 6.0 : 8.0,
      maxBackingPixels: isAndroid ? 2_800_000 : 5_500_000,
    });
  }, [zoom, pageW, pageH]);

  const clearCanvasClip = (canvas: HTMLCanvasElement | null, ctx: CanvasRenderingContext2D | null, clip: CanvasViewportClip) => {
    if (!canvas || !ctx) return;
    ctx.clearRect(clip.x, clip.y, clip.w, clip.h);
  };

  const cancelStylusQuickErase = useCallback(() => {
    const qe = stylusQuickEraseRef.current;
    if (qe) {
      if (qe.rafId !== null) {
        window.cancelAnimationFrame(qe.rafId);
        qe.rafId = null;
      }
      if (qe.hasDeferredPersist) {
        qe.hasDeferredPersist = false;
        onCommitPageUpdateRef.current(
          { strokes: qe.workingStrokes },
          'Borrado rápido con stylus',
          true,
          qe.pageId,
          { deferPersist: false }
        );
      }
    }
    stylusQuickEraseRef.current = null;
  }, []);

  const clearHandoffFallbackListeners = useCallback(() => {
    if (handoffFallbackCleanupRef.current) {
      handoffFallbackCleanupRef.current();
      handoffFallbackCleanupRef.current = null;
    }
  }, []);

  const resetActiveDrawingState = useCallback(() => {
    cancelHoldTimer();
    cancelStylusQuickErase();
    clearHandoffFallbackListeners();
    if (liveRenderRafRef.current !== null) {
      window.cancelAnimationFrame(liveRenderRafRef.current);
      liveRenderRafRef.current = null;
    }
    isDrawingRef.current = false;
    activePointerIdRef.current = null;
    currentPointsRef.current = [];
    predictedPointsRef.current = [];
    stabilizerRef.current = null;
    lastPointerPtRef.current = null;
    isShiftHeldRef.current = false;
    holdAnchorRef.current = null;
    drawHoldSnappedRef.current = null;
    liveFountainBakeRef.current = {
      bakedIndex: 0,
      bakedArcLen: 0,
      path: new Path2D(),
    };
    hideShiftBadge();
    setIsPointerPressed(false);
    activeDirtyRectRef.current = null;
    if (highlighterStaticCanvasRef.current) {
      highlighterStaticCanvasRef.current.style.visibility = '';
    }
    if (activeCanvasCtxRef.current && activeCanvasClipRef.current) {
      clearCanvasClip(
        activeCanvasRef.current,
        activeCanvasCtxRef.current,
        activeCanvasClipRef.current
      );
    }
  }, [cancelHoldTimer, cancelStylusQuickErase, clearHandoffFallbackListeners, hideShiftBadge]);

  // Suscribirse a los cambios del menú de la herramienta de escritura
  useEffect(() => {
    return subscribeWritingToolState((next) => {
      setToolState(next);
    });
  }, []);

  // Suscribirse a etiquetas/unidades de Formas Geometricas para pintar cotas en figuras siempre que este activo
  useEffect(() => {
    return subscribeGeometryToolState((next) => {
      setGeoLabelState(next);
    });
  }, []);

  // Suscribirse a elementos ocultados temporalmente por SelectionToolLayer durante transformacion GPU
  useEffect(() => {
    return subscribeTransientHiddenElements((state) => {
      if (!state || state.pageId === pageRef.current.id) {
        setHiddenStrokeVersion((v) => v + 1);
      }
    });
  }, []);

  // Recalcular recorte HiDPI cuando el usuario desplaza/hace paneo con zoom extremo (zoom * dpr > 2.5)
  useEffect(() => {
    let timer: number | null = null;
    const handleViewportChanged = () => {
      const effectiveDpr = Math.min(2.5, window.devicePixelRatio || 1);
      if (zoom * effectiveDpr <= 2.5) return;
      const container = layerContainerRef.current;
      if (!container) return;
      const curClip = staticClipRef.current;
      const pageRect = container.getBoundingClientRect();
      const vpRect = getViewportRectFromDom();
      const dims = pageDimsRef.current;
      if (
        curClip.isClipped &&
        isVisibleRectCoveredByClip(curClip, dims.width, dims.height, pageRect, vpRect, 20)
      ) {
        return;
      }
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        setViewportClipVersion((v) => v + 1);
      }, 65);
    };

    window.addEventListener('tintel:viewport-changed', handleViewportChanged);
    window.addEventListener('resize', handleViewportChanged, { passive: true });
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('tintel:viewport-changed', handleViewportChanged);
      window.removeEventListener('resize', handleViewportChanged);
    };
  }, [zoom]);

  // Al cambiar de página o desmontar, limpiar trazo en curso y confirmar borrado diferido
  useEffect(() => {
    resetActiveDrawingState();
    return () => {
      cancelStylusQuickErase();
    };
  }, [page.id, resetActiveDrawingState, cancelStylusQuickErase]);

  // Si se sale de la herramienta, limpiar trazos activos y liberar VRAM
  useEffect(() => {
    if (!isActive) {
      resetActiveDrawingState();
      setCursorScreenPos(null);
      lastClientPosRef.current = null;
      // Liberar VRAM del lienzo activo cuando la herramienta de escritura no está en uso
      const activeCanvas = activeCanvasRef.current;
      if (activeCanvas && (activeCanvas.width !== 0 || activeCanvas.height !== 0)) {
        activeCanvas.width = 0;
        activeCanvas.height = 0;
        activeCanvasCtxRef.current = null;
        activeCanvasClipRef.current = null;
        activeCanvasZoomRef.current = 0;
      }
    }
  }, [isActive, resetActiveDrawingState]);

  const activeSub = toolState.activeSubTool;
  const subCfg = toolState.subTools[activeSub];
  const activeSlot = subCfg.slots[subCfg.activeSlotIndex] || subCfg.slots[0];
  const stabilizationPct = toolState.subTools.pen.stabilization ?? 0;
  const velocityResponsePct = toolState.subTools.pen.velocityResponse ?? 50;
  const drawAndHoldEnabled =
    activeSub === 'pen'
      ? (toolState.subTools.pen.drawAndHoldEnabled ?? true)
      : (toolState.subTools.highlighter.drawAndHoldEnabled ?? true);
  const activeColor = subCfg.colors[subCfg.activeColorIndex] || subCfg.colors[0] || '#000000';

  const applyCanvasClipLayout = (
    canvas: HTMLCanvasElement,
    clip: CanvasViewportClip,
    currentZoom: number
  ): CanvasRenderingContext2D | null => {
    const targetW = Math.max(1, Math.round(clip.w * clip.scaleFactor));
    const targetH = Math.max(1, Math.round(clip.h * clip.scaleFactor));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    canvas.style.left = `${clip.x * currentZoom}px`;
    canvas.style.top = `${clip.y * currentZoom}px`;
    canvas.style.width = `${clip.w * currentZoom}px`;
    canvas.style.height = `${clip.h * currentZoom}px`;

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
    return ctx;
  };

  const setupHiDpiCanvas = useCallback(
    (canvas: HTMLCanvasElement | null, clip: CanvasViewportClip, clear = true) => {
      if (!canvas) return null;
      const ctx = applyCanvasClipLayout(canvas, clip, zoom);
      if (!ctx) return null;
      if (clear) {
        ctx.clearRect(clip.x, clip.y, clip.w, clip.h);
      }
      return ctx;
    },
    [zoom]
  );

  // Limpieza ultrarrápida del canvas activo durante el dibujo sin recrear contexto ni matriz en cada frame
  const getPreparedActiveCtx = (useStaticClipMatch = false, skipClear = false) => {
    const canvas = activeCanvasRef.current;
    if (!canvas) return null;
    const clip = useStaticClipMatch ? staticClipRef.current : computeActiveClip();
    const targetW = Math.max(1, Math.round(clip.w * clip.scaleFactor));
    const targetH = Math.max(1, Math.round(clip.h * clip.scaleFactor));

    let recreated = false;
    if (
      canvas.width !== targetW ||
      canvas.height !== targetH ||
      !activeCanvasCtxRef.current ||
      !activeCanvasClipRef.current ||
      !clipsEqual(activeCanvasClipRef.current, clip)
    ) {
      const ctx = applyCanvasClipLayout(canvas, clip, zoom);
      if (!ctx) return null;
      activeCanvasCtxRef.current = ctx;
      activeCanvasClipRef.current = clip;
      activeCanvasZoomRef.current = zoom;
      activeDirtyRectRef.current = null;
      liveHighlighterStampRef.current.initialized = false;
      liveHighlighterStampRef.current.stampedCount = 0;
      recreated = true;
    } else if (activeCanvasZoomRef.current !== zoom) {
      // Sincronizar tamaño CSS del lienzo activo cuando cambia el zoom sin variar el clip ni el backing store (p. ej. zoom < 200%)
      canvas.style.left = `${clip.x * zoom}px`;
      canvas.style.top = `${clip.y * zoom}px`;
      canvas.style.width = `${clip.w * zoom}px`;
      canvas.style.height = `${clip.h * zoom}px`;
      activeCanvasZoomRef.current = zoom;
    }

    const ctx = activeCanvasCtxRef.current;
    if (skipClear && !recreated) {
      return ctx;
    }
    const d = activeDirtyRectRef.current;
    if (d) {
      ctx.clearRect(d.x, d.y, d.w, d.h);
    } else {
      ctx.clearRect(clip.x, clip.y, clip.w, clip.h);
    }
    activeDirtyRectRef.current = null;
    return ctx;
  };

  const updateCursorOverlayPosition = (clientX: number, clientY: number) => {
    const el = cursorOverlayRef.current;
    if (el) {
      el.style.transform = `translate3d(${clientX}px, ${clientY}px, 0)`;
      el.style.display = 'block';
    }
  };

  // Sincronización continua del cursor de escritura
  useEffect(() => {
    if (!isActive) {
      setCursorScreenPos(null);
      return;
    }

    const checkAndSyncCursor = () => {
      const el = cursorOverlayRef.current;
      const last = lastClientPosRef.current;
      const container = layerContainerRef.current;
      if (!el || !last || !container) return;

      const rect = container.getBoundingClientRect();
      const isInside =
        last.clientX >= rect.left &&
        last.clientX <= rect.right &&
        last.clientY >= rect.top &&
        last.clientY <= rect.bottom;

      if (!isInside) {
        el.style.display = 'none';
        return;
      }

      const hoveredEl = document.elementFromPoint(last.clientX, last.clientY);
      if (hoveredEl && hoveredEl.closest('button, [role="dialog"], [data-shape-ui="true"]')) {
        el.style.display = 'none';
        return;
      }

      el.style.display = 'block';
      el.style.transform = `translate3d(${last.clientX}px, ${last.clientY}px, 0)`;
    };

    let syncRaf: number | null = null;
    const scheduleSync = () => {
      if (syncRaf !== null) window.cancelAnimationFrame(syncRaf);
      syncRaf = window.requestAnimationFrame(() => {
        syncRaf = null;
        checkAndSyncCursor();
      });
    };

    const handleWindowPointerMove = (e: PointerEvent) => {
      lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };
      const el = cursorOverlayRef.current;
      if (!el) return;

      if ((e.buttons & 4) !== 0) {
        el.style.display = 'none';
        return;
      }

      const container = layerContainerRef.current;
      const target = e.target as HTMLElement | null;
      if (
        !container ||
        !target ||
        (!isDrawingRef.current &&
          (!container.contains(target) ||
            Boolean(target.closest('button, [role="dialog"], [data-shape-ui="true"]'))))
      ) {
        el.style.display = 'none';
        return;
      }

      el.style.display = 'block';
      el.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
    };

    const handleWindowPointerDown = (e: PointerEvent) => {
      if (e.button === 1 && cursorOverlayRef.current) {
        cursorOverlayRef.current.style.display = 'none';
      }
    };

    const handleWindowPointerUp = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        lastClientPosRef.current = null;
        if (cursorOverlayRef.current) {
          cursorOverlayRef.current.style.display = 'none';
        }
        setCursorScreenPos(null);
        return;
      }
      if (e.button === 1) {
        lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };
        scheduleSync();
      }
    };

    window.addEventListener('pointermove', handleWindowPointerMove, { passive: true });
    window.addEventListener('pointerdown', handleWindowPointerDown, { passive: true, capture: true });
    window.addEventListener('pointerup', handleWindowPointerUp, { passive: true, capture: true });
    window.addEventListener('wheel', scheduleSync, { passive: true });
    window.addEventListener('keydown', scheduleSync, { passive: true });

    return () => {
      if (syncRaf !== null) window.cancelAnimationFrame(syncRaf);
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerdown', handleWindowPointerDown, { capture: true });
      window.removeEventListener('pointerup', handleWindowPointerUp, { capture: true });
      window.removeEventListener('wheel', scheduleSync);
      window.removeEventListener('keydown', scheduleSync);
    };
  }, [isActive]);

  // Renderizar trazos estaticos en capas separadas con:
  // - Viewport clipping HiDPI cuando zoom * dpr > 2.5
  // - Paridad WYSIWYG para resaltadores traidos al frente (`frontHighlighterStaticCanvasRef`)
  // - Capa dedicada para Cinta de Estudio (`studyTapeStaticCanvasRef`, zIndex 15 sobre TextToolLayer)
  // - Dirty-Rect Clipping para borrado a 120 Hz
  // - Estampado incremental O(1) para cero parpadeo al soltar el trazo
  useLayoutEffect(() => {
    const strokes = page.strokes || [];
    const prev = renderedStaticStateRef.current;
    const clip = computeStaticClip();
    const transientHidden = getTransientHiddenElements();
    const hiddenSet =
      transientHidden && transientHidden.pageId === page.id
        ? transientHidden.strokeIds
        : null;
    const hiddenSig = hiddenSet ? Array.from(hiddenSet).join(',') : '';
    const revealedSig = revealedTapeIds.size > 0 ? Array.from(revealedTapeIds).join(',') : '';
    const gState = geoLabelStateRef.current;
    const geoLabelsSig = gState.showShapeLabels
      ? `1|${gState.measurementUnit}|${gState.scaleMode}|${gState.scaleDenominator}|${gState.unitsPerGridCell}`
      : '0';
    const paperIsDark = isPaperColorDark(
      page.paperColor,
      Boolean(page.pdfBackground || page.pdfBackgroundAssetId)
    );
    const dirtyHint = consumeStaticDirtyRect(page.id);

    const releaseCanvas = (canvas: HTMLCanvasElement | null) => {
      if (canvas && (canvas.width !== 0 || canvas.height !== 0)) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };

    const paintLayerGroup = (
      canvas: HTMLCanvasElement | null,
      items: InkStroke[],
      options?: { forceFullAlpha?: boolean; isStudyTapeLayer?: boolean },
      dirtyRect?: DirtyRect | null
    ) => {
      if (items.length === 0) {
        releaseCanvas(canvas);
        return;
      }
      if (!canvas) return;

      const useDirty = Boolean(
        dirtyRect && canvas.width > 0 && canvas.height > 0
      );
      const ctx = setupHiDpiCanvas(canvas, clip, !useDirty);
      if (!ctx) return;

      if (useDirty && dirtyRect) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(dirtyRect.x, dirtyRect.y, dirtyRect.w, dirtyRect.h);
        ctx.clip();
        ctx.clearRect(dirtyRect.x, dirtyRect.y, dirtyRect.w, dirtyRect.h);
        for (const st of items) {
          if (!rectsIntersectBBox(st.bbox, dirtyRect, (st.size || 4) + 6)) continue;
          const toDraw =
            options?.isStudyTapeLayer && revealedTapeIds.has(st.id)
              ? { ...st, opacity: 0.14 }
              : st;
          renderWritingStroke(ctx, toDraw, {
            paperIsDark,
            paperColor: page.paperColor,
            ...(options?.forceFullAlpha ? { forceFullAlpha: true } : {}),
          });
        }
        ctx.restore();
        return;
      }

      const clipRect: DirtyRect = { x: clip.x, y: clip.y, w: clip.w, h: clip.h };
      for (const st of items) {
        if (clip.isClipped && !rectsIntersectBBox(st.bbox, clipRect, (st.size || 4) + 8)) {
          continue;
        }
        const toDraw =
          options?.isStudyTapeLayer && revealedTapeIds.has(st.id)
            ? { ...st, opacity: 0.14 }
            : st;
        renderWritingStroke(ctx, toDraw, {
          paperIsDark,
          paperColor: page.paperColor,
          ...(options?.forceFullAlpha ? { forceFullAlpha: true } : {}),
        });
      }
    };

    const redrawStatic = (dirtyRect?: DirtyRect | null) => {
      staticClipRef.current = clip;
      const backInkStrokes: InkStroke[] = [];
      const backHighlighters: InkStroke[] = [];
      const fgInkStrokes: InkStroke[] = [];
      const frontHighlighters: InkStroke[] = [];
      const studyTapes: InkStroke[] = [];

      for (const st of strokes) {
        if (hiddenSet && hiddenSet.has(st.id)) continue;
        if (st.isStudyTape) {
          studyTapes.push(st);
        } else if (st.tool === 'highlighter') {
          if (isBackgroundLayerStroke(st)) {
            backHighlighters.push(st);
          } else {
            frontHighlighters.push(st);
          }
        } else if (isBackgroundLayerStroke(st)) {
          backInkStrokes.push(st);
        } else {
          fgInkStrokes.push(st);
        }
      }

      paintLayerGroup(backInkStaticCanvasRef.current, backInkStrokes, undefined, dirtyRect);
      paintLayerGroup(
        highlighterStaticCanvasRef.current,
        backHighlighters,
        { forceFullAlpha: true },
        dirtyRect
      );
      if (fgInkStrokes.length === 0) {
        const fgCtx = setupHiDpiCanvas(inkStaticCanvasRef.current, clip, true);
        if (fgCtx) fgCtx.clearRect(clip.x, clip.y, clip.w, clip.h);
      } else {
        paintLayerGroup(inkStaticCanvasRef.current, fgInkStrokes, undefined, dirtyRect);
      }
      if (gState.showShapeLabels && !dirtyRect) {
        const hasVisibleShape = strokes.some(
          (st) => st.tool === 'shape' && !st.isStudyTape && (!hiddenSet || !hiddenSet.has(st.id))
        );
        if (hasVisibleShape) {
          const needsFreshFg =
            !inkStaticCanvasRef.current ||
            inkStaticCanvasRef.current.width === 0 ||
            inkStaticCanvasRef.current.height === 0;
          const labelCtx = setupHiDpiCanvas(inkStaticCanvasRef.current, clip, needsFreshFg);
          if (labelCtx) {
            const visibleShapes = strokes.filter(
              (st) => st.tool === 'shape' && !st.isStudyTape && (!hiddenSet || !hiddenSet.has(st.id))
            );
            renderGeometryDimensionLabelsCanvas(labelCtx, visibleShapes, gState, pageDimsRef.current, {
              paperIsDark,
              paperColor: page.paperColor,
            });
          }
        }
      }
      paintLayerGroup(
        frontHighlighterStaticCanvasRef.current,
        frontHighlighters,
        { forceFullAlpha: true },
        dirtyRect
      );
      paintLayerGroup(
        studyTapeStaticCanvasRef.current,
        studyTapes,
        { isStudyTapeLayer: true },
        dirtyRect
      );

      renderedStaticStateRef.current = {
        pageId: page.id,
        zoom,
        clip,
        strokes,
        hiddenSig,
        revealedSig,
        geoLabelsSig,
        paperColor: page.paperColor,
      };
      if (pendingClearActiveCanvasRef.current) {
        pendingClearActiveCanvasRef.current = false;
        if (highlighterStaticCanvasRef.current) {
          highlighterStaticCanvasRef.current.style.visibility = '';
        }
        activeDirtyRectRef.current = null;
        getPreparedActiveCtx();
      }
    };

    if (zoomRedrawTimerRef.current !== null) {
      window.clearTimeout(zoomRedrawTimerRef.current);
      zoomRedrawTimerRef.current = null;
    }

    const isZoomOnlyChange =
      prev.pageId === page.id &&
      prev.strokes === strokes &&
      prev.hiddenSig === hiddenSig &&
      prev.revealedSig === revealedSig &&
      prev.geoLabelsSig === geoLabelsSig &&
      prev.paperColor === page.paperColor &&
      prev.zoom !== zoom;

    if (isZoomOnlyChange) {
      // Escalar proporcionalmente la caja CSS usando el recorte YA dibujado (prev.clip)
      // para evitar cualquier estiramiento o salto mientras corre el debounce de 75 ms
      for (const c of [
        backInkStaticCanvasRef.current,
        highlighterStaticCanvasRef.current,
        inkStaticCanvasRef.current,
        frontHighlighterStaticCanvasRef.current,
        studyTapeStaticCanvasRef.current,
      ]) {
        if (c && c.width > 0 && c.height > 0) {
          c.style.left = `${prev.clip.x * zoom}px`;
          c.style.top = `${prev.clip.y * zoom}px`;
          c.style.width = `${prev.clip.w * zoom}px`;
          c.style.height = `${prev.clip.h * zoom}px`;
        }
      }
      const activeCanvas = activeCanvasRef.current;
      const activeClip = activeCanvasClipRef.current;
      if (activeCanvas && activeClip && activeCanvas.width > 0 && activeCanvas.height > 0) {
        activeCanvas.style.left = `${activeClip.x * zoom}px`;
        activeCanvas.style.top = `${activeClip.y * zoom}px`;
        activeCanvas.style.width = `${activeClip.w * zoom}px`;
        activeCanvas.style.height = `${activeClip.h * zoom}px`;
        activeCanvasZoomRef.current = zoom;
      }
      if (clipsEqual(prev.clip, clip)) {
        renderedStaticStateRef.current = { ...prev, zoom };
        return;
      }
      zoomRedrawTimerRef.current = window.setTimeout(() => {
        zoomRedrawTimerRef.current = null;
        redrawStatic(null);
      }, 75);
      return () => {
        if (zoomRedrawTimerRef.current !== null) {
          window.clearTimeout(zoomRedrawTimerRef.current);
          zoomRedrawTimerRef.current = null;
        }
      };
    }

    // Dirty-Rect Clipping cuando proviene de una operacion del borrador sobre la misma pagina/escala
    if (
      dirtyHint &&
      !gState.showShapeLabels &&
      prev.pageId === page.id &&
      prev.zoom === zoom &&
      clipsEqual(prev.clip, clip) &&
      prev.hiddenSig === hiddenSig &&
      prev.revealedSig === revealedSig &&
      prev.geoLabelsSig === geoLabelsSig &&
      prev.paperColor === page.paperColor
    ) {
      redrawStatic(dirtyHint);
      return;
    }

    const isIncrementalAppend =
      prev.pageId === page.id &&
      prev.zoom === zoom &&
      clipsEqual(prev.clip, clip) &&
      prev.hiddenSig === hiddenSig &&
      prev.revealedSig === revealedSig &&
      prev.geoLabelsSig === geoLabelsSig &&
      prev.paperColor === page.paperColor &&
      strokes.length === prev.strokes.length + 1 &&
      prev.strokes.every((st, idx) => st === strokes[idx]);

    if (isIncrementalAppend) {
      const addedStroke = strokes[strokes.length - 1];
      if (!hiddenSet || !hiddenSet.has(addedStroke.id)) {
        const isStudyTapeStroke = Boolean(addedStroke.isStudyTape);
        const isRegularHighlighter =
          addedStroke.tool === 'highlighter' && !isStudyTapeStroke;
        const isBackLayer = isBackgroundLayerStroke(addedStroke);
        const targetCanvas = isStudyTapeStroke
          ? studyTapeStaticCanvasRef.current
          : isRegularHighlighter
          ? isBackLayer
            ? highlighterStaticCanvasRef.current
            : frontHighlighterStaticCanvasRef.current
          : isBackLayer
          ? backInkStaticCanvasRef.current
          : inkStaticCanvasRef.current;

        const needsFresh = !targetCanvas || targetCanvas.width === 0 || targetCanvas.height === 0;
        const ctx = setupHiDpiCanvas(targetCanvas, clip, needsFresh);
        if (ctx) {
          renderWritingStroke(ctx, addedStroke, {
            paperIsDark,
            paperColor: page.paperColor,
            ...(isRegularHighlighter ? { forceFullAlpha: true } : {}),
          });
        }
        if (gState.showShapeLabels && addedStroke.tool === 'shape' && !isStudyTapeStroke) {
          const fgNeedsFresh =
            !inkStaticCanvasRef.current ||
            inkStaticCanvasRef.current.width === 0 ||
            inkStaticCanvasRef.current.height === 0;
          const labelCtx = setupHiDpiCanvas(inkStaticCanvasRef.current, clip, fgNeedsFresh);
          if (labelCtx) {
            renderGeometryDimensionLabelsCanvas(
              labelCtx,
              [addedStroke],
              gState,
              pageDimsRef.current,
              { paperIsDark, paperColor: page.paperColor }
            );
          }
        }
      }

      renderedStaticStateRef.current = {
        pageId: page.id,
        zoom,
        clip,
        strokes,
        hiddenSig,
        revealedSig,
        geoLabelsSig,
        paperColor: page.paperColor,
      };
      if (pendingClearActiveCanvasRef.current) {
        pendingClearActiveCanvasRef.current = false;
        if (highlighterStaticCanvasRef.current) {
          highlighterStaticCanvasRef.current.style.visibility = '';
        }
        activeDirtyRectRef.current = null;
        getPreparedActiveCtx();
      }
      return;
    }

    redrawStatic(null);
  }, [
    page.id,
    page.strokes,
    page.paperColor,
    page.pdfBackground,
    page.pdfBackgroundAssetId,
    revealedTapeIds,
    geoLabelState,
    zoom,
    viewportClipVersion,
    hiddenStrokeVersion,
    computeStaticClip,
    setupHiDpiCanvas,
  ]);

  // Limpiar estado de cintas reveladas al cambiar de pagina
  useEffect(() => {
    setRevealedTapeIds(new Set());
  }, [page.id]);

  // Tocar una Cinta de Estudio (Study Tape) UNICAMENTE en Modo Lectura (activeToolId === null)
  // usando distancia punto-segmento e interceptando en capture-phase para revelar incluso sobre Texto o Imagenes
  // sin impedir el scroll tactil con 1 dedo (sin preventDefault).
  useEffect(() => {
    if (!isReadMode || isActive) return;
    const tapeStrokes = (page.strokes || []).filter((s) => s.isStudyTape);
    if (tapeStrokes.length === 0) return;

    const findHitTapeId = (clientX: number, clientY: number): string | null => {
      const container = layerContainerRef.current;
      if (!container) return null;
      const rect = container.getBoundingClientRect();
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null;
      }
      const dims = pageDimsRef.current;
      const lx = ((clientX - rect.left) / rect.width) * dims.width;
      const ly = ((clientY - rect.top) / rect.height) * dims.height;
      const clickPt = { x: lx, y: ly };

      for (let i = tapeStrokes.length - 1; i >= 0; i--) {
        const st = tapeStrokes[i];
        const pad = Math.max(12, (st.size || 20) * 0.65);
        if (
          lx < st.bbox.minX - pad ||
          lx > st.bbox.maxX + pad ||
          ly < st.bbox.minY - pad ||
          ly > st.bbox.maxY + pad
        ) {
          continue;
        }
        const pts = st.points || [];
        let hit = false;
        if (pts.length === 1) {
          hit = Math.hypot(pts[0].x - lx, pts[0].y - ly) <= pad;
        } else {
          for (let j = 0; j < pts.length - 1; j++) {
            if (pointToSegmentDistance(clickPt, pts[j], pts[j + 1]) <= pad) {
              hit = true;
              break;
            }
          }
        }
        if (hit) return st.id;
      }
      return null;
    };

    const isUiControlTarget = (target: HTMLElement | null): boolean => {
      if (!target) return false;
      return (
        target.tagName === 'BUTTON' ||
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        Boolean(target.closest('button, header, aside, [role="dialog"]'))
      );
    };

    let pendingTap: {
      pointerId: number;
      tapeId: string;
      startX: number;
      startY: number;
    } | null = null;

    const handleTapePointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (isUiControlTarget(target)) return;
      const hitId = findHitTapeId(e.clientX, e.clientY);
      if (!hitId) return;

      // Impedir que TextToolLayer o ImageInteractionLayer debajo de la cinta capturen el toque,
      // sin llamar preventDefault() para que el scroll tactil nativo siga funcionando.
      e.stopPropagation();
      pendingTap = {
        pointerId: e.pointerId,
        tapeId: hitId,
        startX: e.clientX,
        startY: e.clientY,
      };
    };

    const handleTapePointerUp = (e: PointerEvent) => {
      if (!pendingTap || e.pointerId !== pendingTap.pointerId) return;
      const tap = pendingTap;
      pendingTap = null;
      if (Math.hypot(e.clientX - tap.startX, e.clientY - tap.startY) > 10) {
        return;
      }
      setRevealedTapeIds((prev) => {
        const next = new Set(prev);
        if (next.has(tap.tapeId)) next.delete(tap.tapeId);
        else next.add(tap.tapeId);
        return next;
      });
    };

    const handleTapePointerCancel = (e: PointerEvent) => {
      if (pendingTap && e.pointerId === pendingTap.pointerId) {
        pendingTap = null;
      }
    };

    window.addEventListener('pointerdown', handleTapePointerDown, { capture: true });
    window.addEventListener('pointerup', handleTapePointerUp, { capture: true });
    window.addEventListener('pointercancel', handleTapePointerCancel, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', handleTapePointerDown, { capture: true });
      window.removeEventListener('pointerup', handleTapePointerUp, { capture: true });
      window.removeEventListener('pointercancel', handleTapePointerCancel, { capture: true });
    };
  }, [isReadMode, isActive, page.strokes, zoom]);

  const getLocalCoords = (
    e: { clientX: number; clientY: number; pointerType?: string; pressure?: number },
    cachedRect?: DOMRect
  ): InkPoint => {
    const container = layerContainerRef.current;
    if (!container) {
      return { x: 0, y: 0, pressure: 0.5 };
    }
    const rect = cachedRect || container.getBoundingClientRect();
    const dims = pageDimsRef.current;
    const scaleX = dims.width / rect.width;
    const scaleY = dims.height / rect.height;

    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
      pressure: 0.5,
    };
  };

  const resetLiveFountainBake = () => {
    liveFountainBakeRef.current = {
      bakedIndex: 0,
      bakedArcLen: 0,
      path: new Path2D(),
    };
    liveHighlighterStampRef.current = {
      initialized: false,
      stampedCount: 0,
      tip: 'round',
      color: '',
      sizePx: 0,
    };
    liveStudyTapeBakeRef.current = {
      bakedCount: 0,
      path: new Path2D(),
    };
  };

  const renderLiveStrokePreview = (points: InkPoint[], predicted: InkPoint[] = []) => {
    const isStudyTape =
      activeSub === 'highlighter' && Boolean(toolState.subTools.highlighter.studyTapeMode);
    const isRegularHighlighter = activeSub === 'highlighter' && !isStudyTape;
    const snappedHold = drawHoldSnappedRef.current;
    const penVariant = activeSub === 'pen' ? toolState.subTools.pen.penVariant : undefined;
    const sizePx = mmToPx(activeSlot.sizeMm, activeSub);
    const tipSharp = toolState.subTools.pen.tipSharpness ?? 50;
    const pressSens = toolState.subTools.pen.pressureSensitivity ?? 50;
    const stab = stabilizationPct;

    // Estampado incremental O(1) para Marcador regular solido (evita copiar hlStatic y repintar 0..N en cada frame)
    if (
      !snappedHold &&
      isRegularHighlighter &&
      activeSlot.lineStyle === 'solid' &&
      !isShiftHeldRef.current
    ) {
      if (points.length === 0) return;
      const hlTip: 'round' | 'chisel' =
        toolState.subTools.highlighter.highlighterTip === 'chisel' ? 'chisel' : 'round';
      const stamp = liveHighlighterStampRef.current;
      const isValidStamp =
        stamp.initialized &&
        stamp.tip === hlTip &&
        stamp.color === activeColor &&
        Math.abs(stamp.sizePx - sizePx) < 0.01 &&
        points.length >= stamp.stampedCount &&
        activeCanvasClipRef.current !== null &&
        clipsEqual(activeCanvasClipRef.current, staticClipRef.current);

      activeDirtyRectRef.current = null;
      const hlCtx = getPreparedActiveCtx(true, isValidStamp);
      if (!hlCtx) return;

      if (!isValidStamp || !liveHighlighterStampRef.current.initialized) {
        const hlStatic = highlighterStaticCanvasRef.current;
        const activeCanvas = activeCanvasRef.current;
        if (
          hlStatic &&
          activeCanvas &&
          hlStatic.width > 0 &&
          hlStatic.height > 0 &&
          activeCanvas.width > 0 &&
          activeCanvas.height > 0
        ) {
          hlCtx.save();
          hlCtx.setTransform(1, 0, 0, 1, 0, 0);
          hlCtx.drawImage(
            hlStatic,
            0,
            0,
            hlStatic.width,
            hlStatic.height,
            0,
            0,
            activeCanvas.width,
            activeCanvas.height
          );
          hlCtx.restore();
          if (hlStatic.style.visibility !== 'hidden') {
            hlStatic.style.visibility = 'hidden';
          }
        }
        liveHighlighterStampRef.current = {
          initialized: true,
          stampedCount: 0,
          tip: hlTip,
          color: activeColor,
          sizePx,
        };
      }

      const from = liveHighlighterStampRef.current.stampedCount;
      if (points.length <= from) return;

      hlCtx.save();
      hlCtx.globalAlpha = 1;
      hlCtx.fillStyle = activeColor;
      hlCtx.strokeStyle = activeColor;

      if (hlTip === 'chisel') {
        const segSlice = points.slice(Math.max(0, from - 1));
        const segPath = buildChiselRibbonPath(segSlice, sizePx);
        hlCtx.fill(segPath, 'nonzero');
      } else {
        hlCtx.lineWidth = sizePx;
        hlCtx.lineCap = 'round';
        hlCtx.lineJoin = 'round';
        hlCtx.setLineDash([]);

        if (points.length === 1) {
          hlCtx.beginPath();
          hlCtx.arc(points[0].x, points[0].y, sizePx / 2, 0, Math.PI * 2);
          hlCtx.fill();
        } else if (points.length === 2) {
          hlCtx.beginPath();
          hlCtx.moveTo(points[0].x, points[0].y);
          hlCtx.lineTo(points[1].x, points[1].y);
          hlCtx.stroke();
        } else {
          // Trazar solo curvas cuadraticas nuevas entre puntos medios
          const startIdx = Math.max(1, from - 1);
          hlCtx.beginPath();
          if (startIdx === 1) {
            hlCtx.moveTo(points[0].x, points[0].y);
          } else {
            const pPrev = points[startIdx - 1];
            const pCur = points[startIdx];
            hlCtx.moveTo((pPrev.x + pCur.x) / 2, (pPrev.y + pCur.y) / 2);
          }
          for (let i = startIdx; i < points.length - 1; i++) {
            const xc = (points[i].x + points[i + 1].x) / 2;
            const yc = (points[i].y + points[i + 1].y) / 2;
            hlCtx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
          }
          const last = points[points.length - 1];
          hlCtx.lineTo(last.x, last.y);
          hlCtx.stroke();
        }
      }

      hlCtx.restore();
      liveHighlighterStampRef.current.stampedCount = points.length;
      return;
    }

    if (isRegularHighlighter) {
      liveHighlighterStampRef.current.initialized = false;
      liveHighlighterStampRef.current.stampedCount = 0;
      activeDirtyRectRef.current = null;
    }
    const ctx = getPreparedActiveCtx(isRegularHighlighter);
    if (!ctx) return;

    // Si Draw & Hold encajo una figura, renderizar la vista previa vectorial exacta
    if (snappedHold && (activeSub === 'pen' || activeSub === 'highlighter')) {
      if (isRegularHighlighter) {
        const hlStatic = highlighterStaticCanvasRef.current;
        const activeCanvas = activeCanvasRef.current;
        if (
          hlStatic &&
          activeCanvas &&
          hlStatic.width > 0 &&
          hlStatic.height > 0 &&
          activeCanvas.width > 0 &&
          activeCanvas.height > 0
        ) {
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(
            hlStatic,
            0,
            0,
            hlStatic.width,
            hlStatic.height,
            0,
            0,
            activeCanvas.width,
            activeCanvas.height
          );
          ctx.restore();
          if (hlStatic.style.visibility !== 'hidden') {
            hlStatic.style.visibility = 'hidden';
          }
        }
      } else {
        const bbox = computeStrokeBBox(snappedHold.outlinePoints, sizePx * 2 + 12);
        activeDirtyRectRef.current = {
          x: Math.max(0, bbox.minX),
          y: Math.max(0, bbox.minY),
          w: bbox.maxX - bbox.minX,
          h: bbox.maxY - bbox.minY,
        };
      }

      const holdPreviewStroke: InkStroke = {
        id: 'preview',
        tool: activeSub,
        penVariant,
        highlighterTip:
          activeSub === 'highlighter' && !isStudyTape
            ? (toolState.subTools.highlighter.highlighterTip ?? 'round')
            : undefined,
        shapeKind: snappedHold.shapeKind,
        shapePoints: snappedHold.shapePoints,
        lineStyle: activeSlot.lineStyle,
        color: activeColor,
        size: sizePx,
        sizeMm: activeSlot.sizeMm,
        opacity: isStudyTape ? 1 : isRegularHighlighter ? 0.38 : 1,
        points: snappedHold.outlinePoints,
        bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
        createdAt: Date.now(),
      };
      renderWritingStroke(
        ctx,
        holdPreviewStroke,
        isRegularHighlighter ? { forceFullAlpha: true } : undefined
      );
      return;
    }

    if (points.length === 0) return;

    const renderPts = predicted.length > 0 ? [...points, ...predicted] : points;

    // Registrar el área sucia (incluyendo puntos predichos) para limpiar solo ese rectángulo
    if (!isRegularHighlighter) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of renderPts) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      const pad = sizePx * 2 + 8;
      activeDirtyRectRef.current = {
        x: Math.max(0, minX - pad),
        y: Math.max(0, minY - pad),
        w: maxX - minX + pad * 2,
        h: maxY - minY + pad * 2,
      };
    }

    if (
      activeSub === 'pen' &&
      penVariant === 'fountain' &&
      activeSlot.lineStyle === 'solid' &&
      !isShiftHeldRef.current
    ) {
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.fillStyle = activeColor;

      if (renderPts.length < 90 && liveFountainBakeRef.current.bakedIndex === 0) {
        const unifiedPath = buildFountainPenPath(
          renderPts,
          sizePx,
          tipSharp,
          pressSens,
          stab,
          {
            initialArcLength: 0,
            skipExitTaper: false,
            preStabilized: true,
            velocityResponse: velocityResponsePct,
          }
        );
        ctx.fill(unifiedPath, 'nonzero');
        ctx.restore();
        return;
      }

      const bake = liveFountainBakeRef.current;
      if (points.length < bake.bakedIndex) {
        resetLiveFountainBake();
      }

      while (points.length - liveFountainBakeRef.current.bakedIndex >= 90) {
        const curBake = liveFountainBakeRef.current;
        const nextBakeIdx = points.length - 18;

        let segLen = 0;
        for (let i = curBake.bakedIndex + 1; i <= nextBakeIdx; i++) {
          segLen += Math.hypot(
            points[i].x - points[i - 1].x,
            points[i].y - points[i - 1].y
          );
        }

        if (curBake.bakedIndex === 0 && segLen < 40) {
          break;
        }

        const chunkSlice = points.slice(curBake.bakedIndex, nextBakeIdx + 1);
        const chunkPath = buildFountainPenPath(
          chunkSlice,
          sizePx,
          tipSharp,
          pressSens,
          stab,
          {
            initialArcLength: curBake.bakedArcLen,
            skipExitTaper: true,
            preStabilized: true,
            velocityResponse: velocityResponsePct,
          }
        );
        curBake.path.addPath(chunkPath);
        curBake.bakedIndex = nextBakeIdx;
        curBake.bakedArcLen += segLen;
      }

      const finalBake = liveFountainBakeRef.current;
      const tailSlice =
        predicted.length > 0
          ? [...points.slice(finalBake.bakedIndex), ...predicted]
          : points.slice(finalBake.bakedIndex);
      const tailPath = buildFountainPenPath(
        tailSlice,
        sizePx,
        tipSharp,
        pressSens,
        stab,
        {
          initialArcLength: finalBake.bakedArcLen,
          skipExitTaper: false,
          preStabilized: true,
          velocityResponse: velocityResponsePct,
        }
      );

      if (finalBake.bakedIndex > 0) {
        ctx.fill(finalBake.path, 'nonzero');
      }
      ctx.fill(tailPath, 'nonzero');
      ctx.restore();
      return;
    }

    // Horneado incremental O(1) para Cinta de Estudio solida (evita recalcular convexHull2D 0..N en trazos largos)
    if (isStudyTape && activeSlot.lineStyle === 'solid' && !isShiftHeldRef.current) {
      const tapeBake = liveStudyTapeBakeRef.current;
      if (points.length < tapeBake.bakedCount) {
        tapeBake.bakedCount = 0;
        tapeBake.path = new Path2D();
      }
      if (points.length > tapeBake.bakedCount) {
        const segSlice = points.slice(Math.max(0, tapeBake.bakedCount - 1));
        buildChiselRibbonPath(segSlice, sizePx, tapeBake.path);
        tapeBake.bakedCount = points.length;
      }
      ctx.save();
      ctx.globalAlpha = 1;
      const shadowOffsetY = Math.max(2.5, sizePx * 0.14);
      ctx.save();
      ctx.translate(0, shadowOffsetY);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
      ctx.fill(tapeBake.path, 'nonzero');
      ctx.restore();
      ctx.fillStyle = activeColor;
      ctx.fill(tapeBake.path, 'nonzero');
      ctx.restore();
      return;
    }

    if (isRegularHighlighter) {
      const hlStatic = highlighterStaticCanvasRef.current;
      const activeCanvas = activeCanvasRef.current;
      if (
        hlStatic &&
        activeCanvas &&
        hlStatic.width > 0 &&
        hlStatic.height > 0 &&
        activeCanvas.width > 0 &&
        activeCanvas.height > 0
      ) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(
          hlStatic,
          0,
          0,
          hlStatic.width,
          hlStatic.height,
          0,
          0,
          activeCanvas.width,
          activeCanvas.height
        );
        ctx.restore();
        if (hlStatic.style.visibility !== 'hidden') {
          hlStatic.style.visibility = 'hidden';
        }
      }
    }

    const previewStroke: InkStroke = {
      id: 'preview',
      tool: activeSub,
      penVariant,
      highlighterTip:
        activeSub === 'highlighter' && !isStudyTape
          ? (toolState.subTools.highlighter.highlighterTip ?? 'round')
          : undefined,
      isStudyTape: isStudyTape || undefined,
      lineStyle: activeSlot.lineStyle,
      color: activeColor,
      size: sizePx,
      sizeMm: activeSlot.sizeMm,
      opacity: isRegularHighlighter ? 0.38 : 1,
      tipSharpness: tipSharp,
      pressureSensitivity: pressSens,
      stabilization: stab,
      preStabilized: true,
      points: renderPts,
      bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      createdAt: Date.now(),
    };

    renderWritingStroke(
      ctx,
      previewStroke,
      isRegularHighlighter ? { forceFullAlpha: true } : undefined
    );
  };

  const getEffectiveDrawingPoints = (): InkPoint[] => {
    const rawPts = currentPointsRef.current;
    if (rawPts.length === 0) return [];
    if (isShiftHeldRef.current && rawPts.length >= 1 && lastPointerPtRef.current) {
      const origin = rawPts[0];
      const snapped = snapPointToNotableAngle(origin, lastPointerPtRef.current);
      return buildStraightLineInkPoints(origin, {
        x: snapped.x,
        y: snapped.y,
        pressure: 0.5,
      });
    }
    return rawPts;
  };

  const renderLiveStrokePreviewRef = useRef(renderLiveStrokePreview);
  renderLiveStrokePreviewRef.current = renderLiveStrokePreview;

  const getEffectiveDrawingPointsRef = useRef(getEffectiveDrawingPoints);
  getEffectiveDrawingPointsRef.current = getEffectiveDrawingPoints;

  const triggerDrawAndHoldRecognition = useCallback(() => {
    holdTimerRef.current = null;
    if (!isDrawingRef.current || isShiftHeldRef.current || drawHoldSnappedRef.current) {
      return;
    }
    const pts = currentPointsRef.current;
    if (pts.length < 3) return;
    const recognized = recognizeDrawAndHoldShape(pts);
    if (!recognized) return;

    const sizePx = mmToPx(activeSlot.sizeMm, activeSub);
    const outlinePoints = buildShapeOutlinePoints(
      recognized.shapeKind,
      recognized.shapePoints,
      sizePx
    );
    const bbox = computeStrokeBBox(outlinePoints, 0);
    const cx = (bbox.minX + bbox.maxX) / 2;
    const cy = (bbox.minY + bbox.maxY) / 2;
    const lastPt = lastPointerPtRef.current || pts[pts.length - 1];
    const initDist = Math.max(8, Math.hypot(lastPt.x - cx, lastPt.y - cy));

    drawHoldSnappedRef.current = {
      shapeKind: recognized.shapeKind,
      shapePoints: recognized.shapePoints.map((p) => ({ ...p })),
      outlinePoints,
      initialCenter: { x: cx, y: cy },
      initialDragDist: initDist,
      baseShapePoints: recognized.shapePoints.map((p) => ({ ...p })),
    };
    predictedPointsRef.current = [];
    renderLiveStrokePreviewRef.current(pts, []);
  }, []);

  const scheduleDrawAndHoldTimer = useCallback(
    (anchorPt: { x: number; y: number }) => {
      cancelHoldTimer();
      holdAnchorRef.current = { x: anchorPt.x, y: anchorPt.y };
      holdTimerRef.current = window.setTimeout(() => {
        triggerDrawAndHoldRecognition();
      }, DRAW_HOLD_DELAY_MS);
    },
    [cancelHoldTimer, triggerDrawAndHoldRecognition]
  );

  // Flush de puntos de borrado rapido con botones del stylus (goma trasera / boton lateral)
  const flushStylusQuickErase = useCallback((deferPersist = true) => {
    const qe = stylusQuickEraseRef.current;
    if (!qe) return;
    if (qe.rafId !== null) {
      window.cancelAnimationFrame(qe.rafId);
      qe.rafId = null;
    }
    const queued = qe.pendingPts;
    if (queued.length === 0) return;
    qe.pendingPts = [];

    const erState = loadEraserToolState();
    const radius = erState.radiiPx[erState.activeSizeIndex] || erState.radiiPx[0];
    const opts = {
      targetFilter: erState.targetFilter,
      highlighterOnly: erState.targetFilter === 'highlighter',
    };

    let curStrokes = qe.workingStrokes;
    let prevPt = qe.lastPt;
    let anyChanged = false;
    let dMinX = Infinity;
    let dMinY = Infinity;
    let dMaxX = -Infinity;
    let dMaxY = -Infinity;

    for (const nextPt of queued) {
      if (curStrokes.length > 0) {
        const res =
          erState.mode === 'stroke'
            ? eraseWholeStrokes(curStrokes, prevPt, nextPt, radius, opts)
            : eraseStandardPartial(curStrokes, prevPt, nextPt, radius, opts);
        if (res.changed) {
          anyChanged = true;
          curStrokes = res.nextStrokes;
          if (res.affectedBBox) {
            dMinX = Math.min(dMinX, res.affectedBBox.minX);
            dMinY = Math.min(dMinY, res.affectedBBox.minY);
            dMaxX = Math.max(dMaxX, res.affectedBBox.maxX);
            dMaxY = Math.max(dMaxY, res.affectedBBox.maxY);
          }
        }
      }
      prevPt = nextPt;
    }
    qe.lastPt = prevPt;

    // Indicador visual del radio del borrador rapido en activeCanvasRef
    const actCtx = getPreparedActiveCtx(false);
    if (actCtx) {
      actCtx.save();
      actCtx.strokeStyle = '#38bdf8';
      actCtx.fillStyle = 'rgba(255, 255, 255, 0.35)';
      actCtx.lineWidth = Math.max(1.2, 1.8 / Math.max(0.5, zoom));
      actCtx.beginPath();
      actCtx.arc(prevPt.x, prevPt.y, radius, 0, Math.PI * 2);
      actCtx.fill();
      actCtx.stroke();
      actCtx.restore();
      activeDirtyRectRef.current = {
        x: Math.max(0, prevPt.x - radius - 6),
        y: Math.max(0, prevPt.y - radius - 6),
        w: (radius + 6) * 2,
        h: (radius + 6) * 2,
      };
    }

    if (anyChanged) {
      qe.workingStrokes = curStrokes;
      if (Number.isFinite(dMinX) && Number.isFinite(dMaxX)) {
        const cx = Math.max(0, Math.floor(dMinX));
        const cy = Math.max(0, Math.floor(dMinY));
        const dims = pageDimsRef.current;
        setNextStaticDirtyRect(qe.pageId, {
          x: cx,
          y: cy,
          w: Math.max(1, Math.min(dims.width, Math.ceil(dMaxX)) - cx),
          h: Math.max(1, Math.min(dims.height, Math.ceil(dMaxY)) - cy),
        });
      }
      const skipHistory = qe.hasRecordedHistory;
      qe.hasRecordedHistory = true;
      qe.hasDeferredPersist = deferPersist;
      onCommitPageUpdateRef.current(
        { strokes: curStrokes },
        'Borrado rápido con stylus',
        skipHistory,
        qe.pageId,
        { deferPersist }
      );
    }
  }, [zoom]);

  // Reaccionar instantáneamente al presionar o soltar Shift mientras se está trazando
  useEffect(() => {
    if (!isActive) return;
    const handleKeyChange = (e: KeyboardEvent) => {
      if (e.key !== 'Shift') return;
      const nextShift = e.type === 'keydown';
      if (isShiftHeldRef.current === nextShift) return;
      isShiftHeldRef.current = nextShift;

      if (isDrawingRef.current && currentPointsRef.current.length > 0 && lastPointerPtRef.current) {
        if (nextShift) {
          cancelHoldTimer();
          drawHoldSnappedRef.current = null;
          predictedPointsRef.current = [];
          const snapped = snapPointToNotableAngle(
            currentPointsRef.current[0],
            lastPointerPtRef.current
          );
          updateShiftBadge(snapped.x, snapped.y, `${snapped.angleDeg}°`);
        } else {
          hideShiftBadge();
          const resumePt = lastPointerPtRef.current;
          const trackVel =
            activeSub === 'pen' && toolState.subTools.pen.penVariant === 'fountain';
          const st = new InkStabilizer(
            stabilizationPct,
            trackVel,
            false
          );
          stabilizerRef.current = st;
          const startPt = st.start(resumePt, performance.now());
          currentPointsRef.current = [currentPointsRef.current[0], startPt];
          resetLiveFountainBake();
        }
        renderLiveStrokePreviewRef.current(getEffectiveDrawingPointsRef.current(), []);
      }
    };

    window.addEventListener('keydown', handleKeyChange);
    window.addEventListener('keyup', handleKeyChange);
    return () => {
      window.removeEventListener('keydown', handleKeyChange);
      window.removeEventListener('keyup', handleKeyChange);
    };
  }, [
    isActive,
    updateShiftBadge,
    hideShiftBadge,
    activeSub,
    toolState.subTools.pen.penVariant,
    stabilizationPct,
    cancelHoldTimer,
  ]);

  // Cancelar cualquier trazo en curso sin guardarlo cuando entra un gesto multitactil
  useEffect(() => {
    const handleCancelActive = () => {
      if (!isDrawingRef.current) return;
      resetActiveDrawingState();
      activeDirtyRectRef.current = null;
      getPreparedActiveCtx();
    };
    window.addEventListener('tintel:cancel-active-stroke', handleCancelActive);
    return () => window.removeEventListener('tintel:cancel-active-stroke', handleCancelActive);
  }, [resetActiveDrawingState]);

  const beginStrokeFromPointerData = (data: {
    pointerId: number;
    pointerType: string;
    clientX: number;
    clientY: number;
    pressure: number;
    button: number;
    buttons: number;
    shiftKey: boolean;
    timeStamp: number;
    width?: number;
    height?: number;
  }) => {
    if (!isActive) return;
    if (activePointerIdRef.current !== null) return;

    const isStylusRearEraser =
      data.pointerType === 'pen' &&
      (data.button === 5 || (data.buttons & 32) !== 0);
    const isStylusSideButton =
      data.pointerType === 'pen' &&
      (data.button === 2 || (data.buttons & 2) !== 0);

    if (!isStylusRearEraser && !isStylusSideButton && data.button !== 0) {
      return;
    }

    const tryCapturePointer = (pointerId: number): boolean => {
      try {
        layerContainerRef.current?.setPointerCapture(pointerId);
        return true;
      } catch {
        return false;
      }
    };

    const installWindowPointerFallback = (pointerId: number) => {
      clearHandoffFallbackListeners();
      const onWinMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const container = layerContainerRef.current;
        if (container && ev.target instanceof Node && container.contains(ev.target)) {
          return;
        }
        handlePointerMoveRef.current({
          pointerId: ev.pointerId,
          pointerType: ev.pointerType,
          clientX: ev.clientX,
          clientY: ev.clientY,
          pressure: ev.pressure,
          button: ev.button,
          buttons: ev.buttons,
          shiftKey: ev.shiftKey,
          timeStamp: ev.timeStamp,
          nativeEvent: ev,
        } as unknown as React.PointerEvent<HTMLDivElement>);
      };
      const onWinEnd = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        clearHandoffFallbackListeners();
        handlePointerUpRef.current({
          type: ev.type,
          pointerId: ev.pointerId,
          pointerType: ev.pointerType,
          clientX: ev.clientX,
          clientY: ev.clientY,
          pressure: ev.pressure,
          button: ev.button,
          buttons: ev.buttons,
          shiftKey: ev.shiftKey,
          timeStamp: ev.timeStamp,
          nativeEvent: ev,
        } as unknown as React.PointerEvent<HTMLDivElement>);
      };
      window.addEventListener('pointermove', onWinMove, { passive: true });
      window.addEventListener('pointerup', onWinEnd, { passive: true });
      window.addEventListener('pointercancel', onWinEnd, { passive: true });
      handoffFallbackCleanupRef.current = () => {
        window.removeEventListener('pointermove', onWinMove);
        window.removeEventListener('pointerup', onWinEnd);
        window.removeEventListener('pointercancel', onWinEnd);
      };
    };

    const now = performance.now();
    if (data.pointerType === 'pen') {
      lastPenTimeRef.current = now;
    } else if (data.pointerType === 'touch') {
      if (
        stylusOnlyMode ||
        now - lastPenTimeRef.current < 1500 ||
        (data.width ?? 0) > 42 ||
        (data.height ?? 0) > 42
      ) {
        return;
      }
    }

    const pt = getLocalCoords(data);
    lastPointerPtRef.current = pt;
    lastClientPosRef.current = { clientX: data.clientX, clientY: data.clientY };

    if (!cursorScreenPos) {
      setCursorScreenPos({ x: data.clientX, y: data.clientY });
    }
    updateCursorOverlayPosition(data.clientX, data.clientY);
    setIsPointerPressed(true);

    // Goma trasera o boton lateral del stylus -> borrado rapido inmediato mientras se mantiene presionado
    if (isStylusRearEraser || isStylusSideButton) {
      activePointerIdRef.current = data.pointerId;
      if (!tryCapturePointer(data.pointerId)) {
        installWindowPointerFallback(data.pointerId);
      }
      stylusQuickEraseRef.current = {
        pointerId: data.pointerId,
        pageId: pageRef.current.id,
        triggerButton: data.button,
        lastPt: { x: pt.x, y: pt.y },
        workingStrokes: pageRef.current.strokes || [],
        hasRecordedHistory: false,
        hasDeferredPersist: false,
        pendingPts: [{ x: pt.x, y: pt.y }],
        rafId: null,
      };
      flushStylusQuickErase(true);
      return;
    }

    isShiftHeldRef.current = data.shiftKey;

    activePointerIdRef.current = data.pointerId;
    if (!tryCapturePointer(data.pointerId)) {
      installWindowPointerFallback(data.pointerId);
    }
    isDrawingRef.current = true;
    drawHoldSnappedRef.current = null;
    predictedPointsRef.current = [];
    cancelHoldTimer();

    const trackVelocity =
      activeSub === 'pen' && toolState.subTools.pen.penVariant === 'fountain';
    const stabilizer = new InkStabilizer(stabilizationPct, trackVelocity, false);
    stabilizerRef.current = stabilizer;
    const startPt = stabilizer.start(pt, data.timeStamp || performance.now());

    currentPointsRef.current = [startPt];
    resetLiveFountainBake();
    hideShiftBadge();
    renderLiveStrokePreview(currentPointsRef.current, []);

    if (drawAndHoldEnabled && !data.shiftKey) {
      scheduleDrawAndHoldTimer(pt);
    }
  };

  // Consumir pointerdown transferido desde una pagina adyacente (Scroll continuo / Doble pagina)
  // para iniciar el primer trazo sin perder ningun segmento
  const beginStrokeFromPointerDataRef = useRef(beginStrokeFromPointerData);
  beginStrokeFromPointerDataRef.current = beginStrokeFromPointerData;

  useLayoutEffect(() => {
    if (!isActive) return;
    const handoff = consumeAdjacentPointerHandoff(page.id);
    if (!handoff) return;
    beginStrokeFromPointerDataRef.current(handoff);
  }, [page.id, isActive]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    beginStrokeFromPointerData({
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      clientX: e.clientX,
      clientY: e.clientY,
      pressure: e.pressure,
      button: e.button,
      buttons: e.buttons,
      shiftKey: e.shiftKey,
      timeStamp: e.timeStamp || performance.now(),
      width: e.width,
      height: e.height,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isActive) return;

    if (
      (isDrawingRef.current || stylusQuickEraseRef.current) &&
      activePointerIdRef.current !== null &&
      e.pointerId !== activePointerIdRef.current
    ) {
      return;
    }

    // Borrado rapido activo con goma trasera o boton lateral del stylus
    if (stylusQuickEraseRef.current) {
      const qe = stylusQuickEraseRef.current;
      const rect = layerContainerRef.current?.getBoundingClientRect();
      lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };
      updateCursorOverlayPosition(e.clientX, e.clientY);

      const nativeEvt = e.nativeEvent as PointerEvent;
      const coalesced =
        typeof nativeEvt.getCoalescedEvents === 'function'
          ? nativeEvt.getCoalescedEvents()
          : [];
      if (coalesced.length > 0) {
        for (const cev of coalesced) {
          const cpt = getLocalCoords(cev, rect);
          qe.pendingPts.push({ x: cpt.x, y: cpt.y });
        }
      } else {
        const pt = getLocalCoords(e, rect);
        qe.pendingPts.push({ x: pt.x, y: pt.y });
      }
      if (qe.rafId === null) {
        qe.rafId = window.requestAnimationFrame(() => {
          if (stylusQuickEraseRef.current) {
            stylusQuickEraseRef.current.rafId = null;
          }
          flushStylusQuickErase(true);
        });
      }
      return;
    }

    if (!isDrawingRef.current) {
      lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };
      if (!cursorScreenPos) {
        setCursorScreenPos({ x: e.clientX, y: e.clientY });
      }
      updateCursorOverlayPosition(e.clientX, e.clientY);
      return;
    }

    const container = layerContainerRef.current;
    const rect = container ? container.getBoundingClientRect() : undefined;
    const pt = getLocalCoords(e, rect);
    isShiftHeldRef.current = e.shiftKey;
    lastPointerPtRef.current = pt;
    lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };

    if (!cursorScreenPos) {
      setCursorScreenPos({ x: e.clientX, y: e.clientY });
    }
    updateCursorOverlayPosition(e.clientX, e.clientY);

    // 2a. Si Draw & Hold ya encajo la figura, permitir ajustar en vivo el extremo/tamaño mientras sigue presionado
    if (drawHoldSnappedRef.current) {
      const snapped = drawHoldSnappedRef.current;
      if (snapped.shapeKind === 'line' || snapped.shapeKind === 'arrow') {
        const origin = snapped.baseShapePoints[0];
        const target = e.shiftKey
          ? snapPointToNotableAngle(origin, pt)
          : { x: Math.round(pt.x * 100) / 100, y: Math.round(pt.y * 100) / 100 };
        snapped.shapePoints = [origin, { x: target.x, y: target.y }];
      } else {
        const curDist = Math.max(8, Math.hypot(pt.x - snapped.initialCenter.x, pt.y - snapped.initialCenter.y));
        const scale = Math.max(0.25, Math.min(4.0, curDist / snapped.initialDragDist));
        snapped.shapePoints = snapped.baseShapePoints.map((bp) => ({
          x: Math.round((snapped.initialCenter.x + (bp.x - snapped.initialCenter.x) * scale) * 100) / 100,
          y: Math.round((snapped.initialCenter.y + (bp.y - snapped.initialCenter.y) * scale) * 100) / 100,
        }));
      }
      snapped.outlinePoints = buildShapeOutlinePoints(
        snapped.shapeKind,
        snapped.shapePoints,
        mmToPx(activeSlot.sizeMm, activeSub)
      );
      if (liveRenderRafRef.current === null) {
        liveRenderRafRef.current = window.requestAnimationFrame(() => {
          liveRenderRafRef.current = null;
          if (isDrawingRef.current) {
            renderLiveStrokePreviewRef.current(currentPointsRef.current, []);
          }
        });
      }
      return;
    }

    // 2b. Modo linea recta con Shift
    if (e.shiftKey && currentPointsRef.current.length > 0) {
      cancelHoldTimer();
      predictedPointsRef.current = [];
      const origin = currentPointsRef.current[0];
      if (currentPointsRef.current.length > 1) {
        currentPointsRef.current = [origin];
        resetLiveFountainBake();
      }
      const snapped = snapPointToNotableAngle(origin, pt);
      updateShiftBadge(snapped.x, snapped.y, `${snapped.angleDeg}°`);
      if (rect && rect.width > 0 && rect.height > 0) {
        const dims = pageDimsRef.current;
        const screenX = rect.left + (snapped.x / dims.width) * rect.width;
        const screenY = rect.top + (snapped.y / dims.height) * rect.height;
        updateCursorOverlayPosition(screenX, screenY);
      }
      renderLiveStrokePreview(getEffectiveDrawingPoints(), []);
      return;
    }

    hideShiftBadge();

    const nativeEvt = e.nativeEvent as PointerEvent;
    const coalesced =
      typeof nativeEvt.getCoalescedEvents === 'function'
        ? nativeEvt.getCoalescedEvents()
        : [];

    const baseMinSampleDist = Math.max(0.32, Math.min(1.05, 0.9 / Math.max(1, zoom)));
    const minSampleDist =
      activeSub === 'highlighter'
        ? Math.max(
            baseMinSampleDist,
            Math.min(2.6, mmToPx(activeSlot.sizeMm, 'highlighter') * 0.12)
          )
        : baseMinSampleDist;
    const stabilizer = stabilizerRef.current;

    const processSample = (
      sampleEvt: { clientX: number; clientY: number; pointerType?: string; pressure?: number; timeStamp?: number }
    ) => {
      const cpt = getLocalCoords(sampleEvt, rect);
      const filtered = stabilizer
        ? stabilizer.push(cpt, sampleEvt.timeStamp || performance.now())
        : cpt;
      const last = currentPointsRef.current[currentPointsRef.current.length - 1];
      if (!last || Math.hypot(filtered.x - last.x, filtered.y - last.y) >= minSampleDist) {
        currentPointsRef.current.push(filtered);
      }
    };

    if (coalesced.length > 0) {
      for (const cev of coalesced) {
        processSample(cev);
      }
    } else {
      processSample(e);
    }

    // Extraer como maximo 1 muestra predicha segura SOLO cuando corresponde (omitido en Marcador para estampado incremental O(1))
    const predictedPts: InkPoint[] = [];
    if (
      activeSub !== 'highlighter' &&
      typeof nativeEvt.getPredictedEvents === 'function' &&
      shouldUseStrokePrediction({
        pointerType: e.pointerType,
        stabilizationPct,
      })
    ) {
      const predictedEvts = nativeEvt.getPredictedEvents();
      if (predictedEvts.length > 0) {
        const firstPred = getLocalCoords(predictedEvts[0], rect);
        const safePred = selectSafePredictedPoint(
          currentPointsRef.current,
          [firstPred],
          zoom
        );
        if (safePred.length > 0) {
          predictedPts.push(safePred[0]);
        }
      }
    }
    predictedPointsRef.current = predictedPts;

    // Reiniciar temporizador Draw & Hold si el puntero se desplazo fuera del radio quieto (compensado por zoom)
    if (drawAndHoldEnabled) {
      const anchor = holdAnchorRef.current;
      const stillRadiusPagePx = Math.max(
        DRAW_HOLD_STILL_RADIUS_PX,
        8.5 / Math.max(0.5, zoom)
      );
      if (
        !anchor ||
        Math.hypot(pt.x - anchor.x, pt.y - anchor.y) > stillRadiusPagePx
      ) {
        scheduleDrawAndHoldTimer(pt);
      }
    }

    if (liveRenderRafRef.current === null) {
      liveRenderRafRef.current = window.requestAnimationFrame(() => {
        liveRenderRafRef.current = null;
        if (isDrawingRef.current) {
          renderLiveStrokePreviewRef.current(
            getEffectiveDrawingPointsRef.current(),
            predictedPointsRef.current
          );
        }
      });
    }
  };

  const handlePointerMoveRef = useRef(handlePointerMove);
  handlePointerMoveRef.current = handlePointerMove;

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const qe = stylusQuickEraseRef.current;
    if (qe) {
      if (e.pointerId !== qe.pointerId) return;
      clearHandoffFallbackListeners();
      flushStylusQuickErase(false);
      cancelStylusQuickErase();
      activePointerIdRef.current = null;
      setIsPointerPressed(false);
      // Limpiar anillo del borrador rapido en activeCanvasRef
      activeDirtyRectRef.current = null;
      getPreparedActiveCtx(false);
      return;
    }

    if (e.type === 'pointerup' && e.button !== 0) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;

    clearHandoffFallbackListeners();
    activePointerIdRef.current = null;
    cancelHoldTimer();
    cancelLiveRender();
    resetLiveFountainBake();
    predictedPointsRef.current = [];
    setIsPointerPressed(false);
    hideShiftBadge();

    if (e.pointerType === 'touch') {
      lastClientPosRef.current = null;
      if (cursorOverlayRef.current) {
        cursorOverlayRef.current.style.display = 'none';
      }
      setCursorScreenPos(null);
    }

    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;

    const snappedHold = drawHoldSnappedRef.current;
    drawHoldSnappedRef.current = null;
    holdAnchorRef.current = null;

    const sizePx = mmToPx(activeSlot.sizeMm, activeSub);
    const isStudyTape =
      activeSub === 'highlighter' && Boolean(toolState.subTools.highlighter.studyTapeMode);

    // 1.5. Si Draw & Hold encajo una figura, confirmar el trazo geometrico limpio
    if (snappedHold && (activeSub === 'pen' || activeSub === 'highlighter')) {
      currentPointsRef.current = [];
      stabilizerRef.current = null;
      lastPointerPtRef.current = null;

      const newHoldStroke: InkStroke = {
        id: `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        tool: activeSub,
        penVariant: activeSub === 'pen' ? toolState.subTools.pen.penVariant : undefined,
        highlighterTip:
          activeSub === 'highlighter' && !isStudyTape
            ? (toolState.subTools.highlighter.highlighterTip ?? 'round')
            : undefined,
        shapeKind: snappedHold.shapeKind,
        shapePoints: snappedHold.shapePoints,
        lineStyle: activeSlot.lineStyle,
        color: activeColor,
        size: sizePx,
        sizeMm: activeSlot.sizeMm,
        opacity: isStudyTape ? 1 : activeSub === 'highlighter' ? 0.38 : 1,
        layerPlacement: isStudyTape ? 'front' : undefined,
        isStudyTape: isStudyTape || undefined,
        points: snappedHold.outlinePoints,
        bbox: computeStrokeBBox(snappedHold.outlinePoints, sizePx * 2),
        createdAt: Date.now(),
      };

      pendingClearActiveCanvasRef.current = true;
      const nextStrokes = [...(page.strokes || []), newHoldStroke];
      onCommitPageUpdate({ strokes: nextStrokes }, 'Trazo Draw & Hold', false, page.id);
      return;
    }

    // Cerrar suavemente el rezago del estabilizador
    if (!isShiftHeldRef.current && stabilizerRef.current && currentPointsRef.current.length > 0) {
      const releaseRawPt = getLocalCoords(e);
      const tailPts = stabilizerRef.current.finish(releaseRawPt, e.timeStamp || performance.now());
      for (const tailPt of tailPts) {
        const last = currentPointsRef.current[currentPointsRef.current.length - 1];
        if (!last || Math.hypot(tailPt.x - last.x, tailPt.y - last.y) >= 0.25) {
          currentPointsRef.current.push(tailPt);
        }
      }
    }
    stabilizerRef.current = null;

    const rawPts = getEffectiveDrawingPoints();
    currentPointsRef.current = [];
    lastPointerPtRef.current = null;

    if (rawPts.length === 0) {
      getPreparedActiveCtx();
      return;
    }

    // 3. Modo Pluma / Bolígrafo / Marcador: regularizar ANTES de decimar RDP 4D para coherencia exacta en pointerup
    const persistedPts = isShiftHeldRef.current
      ? rawPts
      : finalizeFreehandStrokePoints(rawPts, zoom);

    const newStroke: InkStroke = {
      id: `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      tool: activeSub,
      penVariant: activeSub === 'pen' ? toolState.subTools.pen.penVariant : undefined,
      highlighterTip:
        activeSub === 'highlighter' && !isStudyTape
          ? (toolState.subTools.highlighter.highlighterTip ?? 'round')
          : undefined,
      lineStyle: activeSlot.lineStyle,
      color: activeColor,
      size: sizePx,
      sizeMm: activeSlot.sizeMm,
      opacity: isStudyTape ? 1 : activeSub === 'highlighter' ? 0.38 : 1,
      layerPlacement: isStudyTape ? 'front' : undefined,
      isStudyTape: isStudyTape || undefined,
      tipSharpness: activeSub === 'pen' ? toolState.subTools.pen.tipSharpness : undefined,
      pressureSensitivity:
        activeSub === 'pen' ? toolState.subTools.pen.pressureSensitivity : undefined,
      velocityResponse:
        activeSub === 'pen' ? velocityResponsePct : undefined,
      stabilization: stabilizationPct,
      preStabilized: true,
      preRegularized: true,
      points: persistedPts,
      bbox: computeStrokeBBox(persistedPts, sizePx * 2),
      createdAt: Date.now(),
    };

    pendingClearActiveCanvasRef.current = true;
    const nextStrokes = [...(page.strokes || []), newStroke];
    onCommitPageUpdate({ strokes: nextStrokes }, 'Trazo de escritura', false, page.id);
  };

  const handlePointerUpRef = useRef(handlePointerUp);
  handlePointerUpRef.current = handlePointerUp;

  const highlighterDiameterScreenPx = Math.max(
    8,
    mmToPx(activeSlot.sizeMm, 'highlighter') * zoom
  );
  const writingDotDiameterScreenPx = Math.max(
    2.2,
    mmToPx(activeSlot.sizeMm, 'pen') * zoom
  );
  const writingCrosshairOffsetPx = Math.max(3.2, writingDotDiameterScreenPx / 2 + 2.5);
  const writingTickLengthPx = 5.5;
  const writingTickThicknessPx = 2;

  const paperIsDark = isPaperColorDark(
    page.paperColor,
    Boolean(page.pdfBackground || page.pdfBackgroundAssetId)
  );
  const isStudyTapeActive =
    activeSub === 'highlighter' && Boolean(toolState.subTools.highlighter.studyTapeMode);
  const isRegularHighlighterActive = activeSub === 'highlighter' && !isStudyTapeActive;
  const highlighterCanvasBlendMode: React.CSSProperties['mixBlendMode'] =
    !paperIsDark ? 'multiply' : 'normal';
  const activeCanvasBlendMode: React.CSSProperties['mixBlendMode'] =
    isRegularHighlighterActive && !paperIsDark ? 'multiply' : 'normal';

  return (
    <div
      ref={layerContainerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={(e) => {
        if (activePointerIdRef.current === e.pointerId) {
          handlePointerUp(e as unknown as React.PointerEvent<HTMLDivElement>);
        }
      }}
      onPointerLeave={() => {
        if (!isDrawingRef.current && !stylusQuickEraseRef.current) {
          setCursorScreenPos(null);
          lastClientPosRef.current = null;
          if (cursorOverlayRef.current) {
            cursorOverlayRef.current.style.display = 'none';
          }
        }
      }}
      className={`absolute inset-0 rounded-sm overflow-hidden ${
        isActive ? 'pointer-events-auto cursor-none' : 'pointer-events-none'
      }`}
      style={{ touchAction: stylusOnlyMode ? 'pan-x pan-y' : 'none' }}
    >
      {/* 1a. Lienzo HiDPI para trazos de pluma/figuras enviados al fondo (geometria controlada por applyCanvasClipLayout) */}
      <canvas
        ref={backInkStaticCanvasRef}
        className="absolute pointer-events-none"
        style={{ zIndex: 1 }}
      />

      {/* 1b. Lienzo HiDPI dedicado a Marcadores de fondo (opacidad uniforme + multiply sobre papel claro) */}
      <canvas
        ref={highlighterStaticCanvasRef}
        className="absolute pointer-events-none"
        style={{
          zIndex: 1,
          opacity: 0.38,
          mixBlendMode: highlighterCanvasBlendMode,
        }}
      />

      {/* 2. Lienzo HiDPI de Capa Superior (Tinta de pluma, boligrafo y figuras) */}
      <canvas
        ref={inkStaticCanvasRef}
        className="absolute pointer-events-none"
        style={{ zIndex: 3 }}
      />

      {/* 2b. Lienzo HiDPI para Marcadores traidos explicitamente Al frente (paridad WYSIWYG con PDF) */}
      <canvas
        ref={frontHighlighterStaticCanvasRef}
        className="absolute pointer-events-none"
        style={{
          zIndex: 4,
          opacity: 0.38,
          mixBlendMode: highlighterCanvasBlendMode,
        }}
      />

      {/* 2c. Lienzo HiDPI para Cinta de Estudio (zIndex 15: sobre TextToolLayer zIndex 12) */}
      <canvas
        ref={studyTapeStaticCanvasRef}
        className="absolute pointer-events-none"
        style={{ zIndex: 15 }}
      />

      {/* 3. Lienzo HiDPI de Trazo en Curso (capa GPU independiente) */}
      <canvas
        ref={activeCanvasRef}
        className="absolute pointer-events-none"
        style={{
          zIndex: isStudyTapeActive ? 16 : isRegularHighlighterActive ? 2 : 5,
          opacity: isRegularHighlighterActive ? 0.38 : 1,
          mixBlendMode: activeCanvasBlendMode,
          transform: 'translateZ(0)',
          willChange: 'transform',
        }}
      />

      {/* Puntero de Escritura renderizado en el visor (Portal) */}
      {isActive && cursorScreenPos && createPortal(
        activeSub === 'highlighter' ? (
          <div
            ref={cursorOverlayRef}
            className="pointer-events-none fixed left-0 top-0 z-[9999] will-change-transform"
            style={{
              transform: `translate3d(${cursorScreenPos.x}px, ${cursorScreenPos.y}px, 0)`,
            }}
          >
            {isStudyTapeActive || toolState.subTools.highlighter.highlighterTip === 'chisel' ? (
              <div
                className="absolute"
                style={{
                  width: Math.max(4, Math.round(highlighterDiameterScreenPx * 0.28)),
                  height: highlighterDiameterScreenPx,
                  backgroundColor: activeColor,
                  opacity: isPointerPressed ? 0.72 : 0.55,
                  border: `1.5px solid ${activeColor}`,
                  borderRadius: '2px',
                  transform: 'translate(-50%, -50%) skewX(-14deg)',
                  boxShadow: '0 0 4px rgba(0, 0, 0, 0.25)',
                }}
              />
            ) : (
              <div
                className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full"
                style={{
                  width: highlighterDiameterScreenPx,
                  height: highlighterDiameterScreenPx,
                  backgroundColor: activeColor,
                  opacity: isPointerPressed ? 0.55 : 0.42,
                  border: `2px solid ${activeColor}`,
                  boxShadow: '0 0 4px rgba(0, 0, 0, 0.25)',
                }}
              />
            )}
          </div>
        ) : (
          <div
            ref={cursorOverlayRef}
            className="pointer-events-none fixed left-0 top-0 z-[9999] will-change-transform"
            style={{
              transform: `translate3d(${cursorScreenPos.x}px, ${cursorScreenPos.y}px, 0)`,
            }}
          >
            <div
              className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{
                width: writingDotDiameterScreenPx,
                height: writingDotDiameterScreenPx,
                backgroundColor: activeColor,
                boxShadow:
                  '0 0 0 0.8px rgba(255, 255, 255, 0.88), 0 0 1.8px rgba(0, 0, 0, 0.55)',
              }}
            />
            <div
              className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{
                left: 0,
                top: -(writingCrosshairOffsetPx + writingTickLengthPx / 2),
                width: writingTickThicknessPx,
                height: writingTickLengthPx,
                backgroundColor: '#27272a',
                boxShadow: '0 0 0 0.75px rgba(255, 255, 255, 0.85)',
              }}
            />
            <div
              className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{
                left: 0,
                top: writingCrosshairOffsetPx + writingTickLengthPx / 2,
                width: writingTickThicknessPx,
                height: writingTickLengthPx,
                backgroundColor: '#27272a',
                boxShadow: '0 0 0 0.75px rgba(255, 255, 255, 0.85)',
              }}
            />
            <div
              className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{
                left: -(writingCrosshairOffsetPx + writingTickLengthPx / 2),
                top: 0,
                width: writingTickLengthPx,
                height: writingTickThicknessPx,
                backgroundColor: '#27272a',
                boxShadow: '0 0 0 0.75px rgba(255, 255, 255, 0.85)',
              }}
            />
            <div
              className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{
                left: writingCrosshairOffsetPx + writingTickLengthPx / 2,
                top: 0,
                width: writingTickLengthPx,
                height: writingTickThicknessPx,
                backgroundColor: '#27272a',
                boxShadow: '0 0 0 0.75px rgba(255, 255, 255, 0.85)',
              }}
            />
          </div>
        ),
        document.body
      )}

      {/* Indicador de Angulo Notable (Shift) o figura encajada (Draw & Hold) */}
      <div
        ref={shiftBadgeRef}
        className="pointer-events-none absolute left-0 top-0 px-2 py-0.5 rounded-md bg-[var(--gf-capsule-bg)] text-[var(--gf-accent)] border border-[var(--gf-border-strong)] shadow-lg text-[11px] font-semibold tabular-nums z-30 will-change-transform"
        style={{ display: 'none' }}
      />
    </div>
  );
};
