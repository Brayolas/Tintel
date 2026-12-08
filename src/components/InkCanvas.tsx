import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  AppTheme,
  CanvasViewMode,
  CustomThemeConfig,
  NotebookPage,
} from '../types/tintel';
import { getThemeConfig } from '../utils/themeStyles';
import { notifyViewportClipChanged } from '../utils/canvasViewportClip';
import { resolvePageDimensions } from '../utils/pageSizes';
import { PageSheet } from './PageSheet';
import { StaticPagePreview } from './StaticPagePreview';

export const PAGE_WIDTH = 820;
export const PAGE_HEIGHT = 1120;
export const CONTINUOUS_PAD_X = 24;
export const CONTINUOUS_PAD_Y = 32;
export const CONTINUOUS_GAP_Y = 24;

/**
 * Calcula el desplazamiento izquierdo de una pagina dentro del contenido horizontal en modo Scroll continuo
 * (con `min-w-full w-max px-6 items-center`).
 */
export function getContinuousPageLeftInContent(displayW: number, clientW: number): number {
  return Math.max(CONTINUOUS_PAD_X, (clientW - displayW) / 2);
}

export interface ContinuousZoomProjectionInput {
  oldZoom: number;
  newZoom: number;
  scrollTop: number;
  scrollLeft: number;
  clientWidth: number;
  clientHeight: number;
  pageCount: number;
  anchorViewportX?: number;
  anchorViewportY?: number;
  pageWidth?: number;
  pageHeight?: number;
}

export interface ContinuousZoomProjectionResult {
  scrollTop: number;
  scrollLeft: number;
  pageIndex: number;
  logicalX: number;
  logicalY: number;
}

/**
 * Proyecta el punto de anclaje `(pageIdx, logicalY, logicalX)` al cambiar `zoom` en modo Scroll continuo,
 * preservando la posicion exacta bajo el puntero (o centro del visor) en ambos ejes.
 */
export function projectContinuousScrollOnZoom(
  input: ContinuousZoomProjectionInput
): ContinuousZoomProjectionResult {
  const {
    oldZoom,
    newZoom,
    scrollTop,
    scrollLeft,
    clientWidth,
    clientHeight,
    pageCount,
    anchorViewportX,
    anchorViewportY,
    pageWidth = PAGE_WIDTH,
    pageHeight = PAGE_HEIGHT,
  } = input;

  if (
    pageCount <= 0 ||
    !Number.isFinite(oldZoom) ||
    !Number.isFinite(newZoom) ||
    oldZoom <= 0 ||
    newZoom <= 0
  ) {
    return {
      scrollTop: Number.isFinite(scrollTop) ? Math.max(0, Math.round(scrollTop)) : 0,
      scrollLeft: Number.isFinite(scrollLeft) ? Math.max(0, Math.round(scrollLeft)) : 0,
      pageIndex: 0,
      logicalX: 0,
      logicalY: 0,
    };
  }

  const anchorX = anchorViewportX ?? clientWidth / 2;
  const anchorY = anchorViewportY ?? clientHeight / 2;

  const oldDisplayW = Math.round(pageWidth * oldZoom);
  const oldDisplayH = Math.round(pageHeight * oldZoom);
  const oldStride = oldDisplayH + CONTINUOUS_GAP_Y;
  const oldPageLeft = getContinuousPageLeftInContent(oldDisplayW, clientWidth);

  const contentY = scrollTop + anchorY;
  const contentX = scrollLeft + anchorX;

  const rawPageIdx = Math.floor((contentY - CONTINUOUS_PAD_Y) / Math.max(1, oldStride));
  const pageIndex = Math.max(0, Math.min(pageCount - 1, rawPageIdx));

  const oldPageTop = CONTINUOUS_PAD_Y + pageIndex * oldStride;
  const offsetInOldPageY = contentY - oldPageTop;
  const logicalY = (offsetInOldPageY / Math.max(1, oldDisplayH)) * pageHeight;

  const offsetInOldPageX = contentX - oldPageLeft;
  const logicalX = (offsetInOldPageX / Math.max(1, oldDisplayW)) * pageWidth;

  const newDisplayW = Math.round(pageWidth * newZoom);
  const newDisplayH = Math.round(pageHeight * newZoom);
  const newStride = newDisplayH + CONTINUOUS_GAP_Y;
  const newPageLeft = getContinuousPageLeftInContent(newDisplayW, clientWidth);
  const newPageTop = CONTINUOUS_PAD_Y + pageIndex * newStride;

  let newOffsetY: number;
  if (offsetInOldPageY < 0) {
    newOffsetY = offsetInOldPageY;
  } else if (offsetInOldPageY > oldDisplayH) {
    newOffsetY = newDisplayH + (offsetInOldPageY - oldDisplayH);
  } else {
    newOffsetY = (logicalY / pageHeight) * newDisplayH;
  }

  const newContentY = newPageTop + newOffsetY;
  const newContentX = newPageLeft + (logicalX / pageWidth) * newDisplayW;

  const newContentW = Math.max(clientWidth, newDisplayW + CONTINUOUS_PAD_X * 2);
  const newContentH =
    CONTINUOUS_PAD_Y * 2 +
    pageCount * newDisplayH +
    Math.max(0, pageCount - 1) * CONTINUOUS_GAP_Y;

  const maxScrollLeft = Math.max(0, newContentW - clientWidth);
  const maxScrollTop = Math.max(0, newContentH - clientHeight);

  return {
    scrollTop: Math.max(0, Math.min(maxScrollTop, Math.round(newContentY - anchorY))),
    scrollLeft: Math.max(0, Math.min(maxScrollLeft, Math.round(newContentX - anchorX))),
    pageIndex,
    logicalX,
    logicalY,
  };
}

/**
 * Calcula los indices de pliego fijo `(0,1), (2,3), (4,5)...` para el modo Doble Pagina.
 */
export function getDoublePageSpreadIndices(
  activePageIndex: number,
  totalPages: number
): { leftIndex: number; rightIndex: number | null } {
  if (totalPages <= 0) {
    return { leftIndex: 0, rightIndex: null };
  }
  const safeActive = Math.max(0, Math.min(totalPages - 1, activePageIndex));
  const leftIndex = safeActive - (safeActive % 2);
  const rightIndex = leftIndex + 1 < totalPages ? leftIndex + 1 : null;
  return { leftIndex, rightIndex };
}

/**
 * Calcula el desplazamiento vertical `pan.y` en modo pagina unica o doble para mostrar
 * el inicio (borde superior) de la hoja cuando su alto escalado excede al viewport.
 */
export function computeTopAlignedPanY(
  viewportHeight: number,
  zoom: number,
  topPadding = 28,
  pageHeight = PAGE_HEIGHT
): number {
  const sheetH = pageHeight * zoom;
  if (sheetH + topPadding * 2 <= viewportHeight) {
    return 0;
  }
  return Math.round((sheetH - viewportHeight) / 2 + topPadding);
}

export interface InkCanvasProps {
  pages: NotebookPage[];
  activePageIndex: number;
  onSelectPageIndex: (idx: number, fromScroll?: boolean) => void;
  zoom: number;
  viewMode?: CanvasViewMode;
  /** Incrementar este token para recentrar el encuadre (pan = {0, 0}) sin re-renderizar App durante el paneo */
  panResetToken?: number;
  /** Incrementar este token cuando el usuario navega programaticamente a una pagina (miniaturas, < / >, marcadores, indice PDF) */
  scrollTargetToken?: number;
  onZoomChange: (nextZoom: number) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  stylusOnlyMode?: boolean;
  activeToolId?: string | null;
  appTheme?: AppTheme;
  customConfig?: CustomThemeConfig;
  /** Capas modulares de herramientas independientes para la página activa */
  toolLayers?: React.ReactNode;
  onSheetContextMenu?: (e: React.MouseEvent<HTMLDivElement>) => void;
}

export const InkCanvas: React.FC<InkCanvasProps> = ({
  pages,
  activePageIndex,
  onSelectPageIndex,
  zoom,
  viewMode = 'single',
  panResetToken = 0,
  scrollTargetToken = 0,
  onZoomChange,
  onUndo,
  onRedo,
  stylusOnlyMode = false,
  activeToolId = null,
  appTheme = 'dark',
  customConfig,
  toolLayers,
  onSheetContextMenu,
}) => {
  const theme = getThemeConfig(appTheme, customConfig);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isMiddlePanning, setIsMiddlePanning] = useState(false);
  const [isSpaceHeld, setIsSpaceHeld] = useState(false);
  const isSpaceHeldRef = useRef(false);
  const viewModeRef = useRef<CanvasViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const pagesLengthRef = useRef<number>(pages.length);
  pagesLengthRef.current = pages.length;
  const programmaticScrollLockUntilRef = useRef<number>(0);
  const lastScrollRef = useRef<{ top: number; left: number }>({ top: 0, left: 0 });
  const pendingContinuousZoomAnchorRef = useRef<{ x: number; y: number } | null>(null);
  const prevZoomViewRef = useRef<{
    zoom: number;
    viewMode: CanvasViewMode;
    scrollTargetToken: number;
  }>({
    zoom,
    viewMode,
    scrollTargetToken,
  });
  const middlePanDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    initialPanX: number;
    initialPanY: number;
    initialScrollLeft: number;
    initialScrollTop: number;
    isContinuous: boolean;
  } | null>(null);

  const activePageDimsRef = useRef<{ width: number; height: number }>({
    width: PAGE_WIDTH,
    height: PAGE_HEIGHT,
  });
  const activeDimsNow = resolvePageDimensions(pages[activePageIndex] || pages[0]);
  activePageDimsRef.current = { width: activeDimsNow.width, height: activeDimsNow.height };
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const panRef = useRef(pan);
  panRef.current = pan;

  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;

  const onUndoRef = useRef(onUndo);
  onUndoRef.current = onUndo;

  const onRedoRef = useRef(onRedo);
  onRedoRef.current = onRedo;

  const stylusOnlyModeRef = useRef(stylusOnlyMode);
  stylusOnlyModeRef.current = stylusOnlyMode;

  const activeToolIdRef = useRef(activeToolId);
  activeToolIdRef.current = activeToolId;

  const updatePan = (nextPan: { x: number; y: number }) => {
    panRef.current = nextPan;
    setPan(nextPan);
    notifyViewportClipChanged();
  };

  const onPanChangeRef = useRef(updatePan);
  onPanChangeRef.current = updatePan;

  // Posicionar el encuadre en la parte superior de la pagina al cambiar de pagina, abrir cuaderno o resetear zoom
  useEffect(() => {
    if (viewModeRef.current === 'continuous') return;
    const viewH = containerRef.current?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 800);
    const targetY = computeTopAlignedPanY(viewH, zoomRef.current, 28, activePageDimsRef.current.height);
    const aligned = clampPan({ x: 0, y: targetY }, zoomRef.current);
    panRef.current = aligned;
    setPan(aligned);
    notifyViewportClipChanged();
  }, [panResetToken]);

  // Anclar scroll vertical y horizontal al cambiar zoom en modo Scroll continuo
  useLayoutEffect(() => {
    const prev = prevZoomViewRef.current;
    const tokenChanged = prev.scrollTargetToken !== scrollTargetToken;
    prevZoomViewRef.current = { zoom, viewMode, scrollTargetToken };

    const anchor = pendingContinuousZoomAnchorRef.current;
    pendingContinuousZoomAnchorRef.current = null;

    if (
      prev.viewMode !== 'continuous' ||
      viewMode !== 'continuous' ||
      prev.zoom === zoom ||
      tokenChanged
    ) {
      return;
    }

    const el = containerRef.current;
    if (!el) return;

    const projected = projectContinuousScrollOnZoom({
      oldZoom: prev.zoom,
      newZoom: zoom,
      scrollTop: lastScrollRef.current.top,
      scrollLeft: lastScrollRef.current.left,
      clientWidth: el.clientWidth,
      clientHeight: el.clientHeight,
      pageCount: pagesLengthRef.current,
      anchorViewportX: anchor?.x,
      anchorViewportY: anchor?.y,
      pageWidth: activePageDimsRef.current.width,
      pageHeight: activePageDimsRef.current.height,
    });

    programmaticScrollLockUntilRef.current = performance.now() + 260;
    el.scrollTop = projected.scrollTop;
    el.scrollLeft = projected.scrollLeft;
    lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
    notifyViewportClipChanged();
  }, [zoom, viewMode, scrollTargetToken]);

  // Desplazar scrollTop programaticamente en modo Scroll continuo al navegar desde miniaturas, < / >, marcadores o indice PDF
  useLayoutEffect(() => {
    if (viewMode !== 'continuous') return;
    const el = containerRef.current;
    if (!el) return;

    const displayH = Math.round(activePageDimsRef.current.height * zoomRef.current);
    const pageWrapper = el.querySelector(
      `[data-continuous-page-index="${activePageIndex}"]`
    ) as HTMLElement | null;
    const targetTop = pageWrapper
      ? Math.max(0, pageWrapper.offsetTop - 20)
      : Math.max(0, CONTINUOUS_PAD_Y + activePageIndex * (displayH + CONTINUOUS_GAP_Y) - 20);

    programmaticScrollLockUntilRef.current = performance.now() + 360;
    el.scrollTop = targetTop;
    lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
    notifyViewportClipChanged();
  }, [viewMode, scrollTargetToken]);

  // Centrar la hoja únicamente en el eje horizontal sin alterar el zoom ni la posición vertical
  useEffect(() => {
    const handleCenterHorizontal = () => {
      if (viewModeRef.current === 'continuous') {
        const el = containerRef.current;
        if (el) {
          const centerLeft = Math.max(0, Math.round((el.scrollWidth - el.clientWidth) / 2));
          el.scrollLeft = centerLeft;
          lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
          notifyViewportClipChanged();
        }
        return;
      }
      const nextPan = { x: 0, y: panRef.current.y };
      panRef.current = nextPan;
      setPan(nextPan);
    };
    window.addEventListener('tintel:center-sheet-x', handleCenterHorizontal);
    return () =>
      window.removeEventListener('tintel:center-sheet-x', handleCenterHorizontal);
  }, []);

  // Limita el desplazamiento (pan) para que la hoja nunca pueda perderse fuera de la vista
  const clampPan = (
    candidate: { x: number; y: number },
    targetZoom = zoomRef.current
  ): { x: number; y: number } => {
    const el = containerRef.current;
    const viewW = el ? el.clientWidth : window.innerWidth;
    const viewH = el ? el.clientHeight : window.innerHeight;

    const sheetW =
      viewModeRef.current === 'double'
        ? activePageDimsRef.current.width * targetZoom * 2 + 24
        : activePageDimsRef.current.width * targetZoom;
    const sheetH = activePageDimsRef.current.height * targetZoom;

    const marginX = 90;
    const marginY = 110;

    const maxPanX = Math.max(60, Math.round((sheetW - viewW) / 2 + marginX));
    const maxPanY = Math.max(80, Math.round((sheetH - viewH) / 2 + marginY));

    return {
      x: Math.max(-maxPanX, Math.min(maxPanX, candidate.x)),
      y: Math.max(-maxPanY, Math.min(maxPanY, candidate.y)),
    };
  };

  // Reajustar el encuadre dentro de los límites cuando cambia el nivel de zoom
  useEffect(() => {
    if (viewModeRef.current === 'continuous') return;
    const clamped = clampPan(panRef.current, zoom);
    if (clamped.x !== panRef.current.x || clamped.y !== panRef.current.y) {
      onPanChangeRef.current(clamped);
    }
  }, [zoom]);

  // Listener nativo no-pasivo ({ passive: false }) para interceptar Ctrl + Rueda del ratón
  // sin que el navegador ejecute su zoom nativo de pestaña.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleNativeWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        if (e.deltaY === 0) return;

        const currentZoom = zoomRef.current;
        let nextZoom: number;
        // Distinguir gesto suave de touchpad (Ctrl+Pinch con deltaY pequeño) frente a rueda discreta de ratón
        if (e.deltaMode === 0 && Math.abs(e.deltaY) < 40) {
          const factor = Math.exp(-e.deltaY * 0.008);
          nextZoom = Math.min(8.0, Math.max(0.45, Number((currentZoom * factor).toFixed(3))));
        } else {
          // Umbral simétrico en 250%: acercar desde 250% sube +25%, alejar desde 250% baja -10%
          const isHighRange =
            currentZoom > 2.5 || (currentZoom === 2.5 && e.deltaY < 0);
          const baseStep = isHighRange ? 0.25 : 0.1;
          const step = e.deltaY < 0 ? baseStep : -baseStep;
          nextZoom = Math.min(8.0, Math.max(0.45, Number((currentZoom + step).toFixed(2))));
        }
        if (nextZoom === currentZoom) return;

        // Anclar el zoom a la posición exacta del puntero del ratón en el visor
        const rect = el.getBoundingClientRect();

        if (viewModeRef.current === 'continuous') {
          lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
          pendingContinuousZoomAnchorRef.current = {
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
          };
          zoomRef.current = nextZoom;
          onZoomChangeRef.current(nextZoom);
          return;
        }

        const cursorOffsetX = e.clientX - (rect.left + rect.width / 2);
        const cursorOffsetY = e.clientY - (rect.top + rect.height / 2);
        const curPan = panRef.current;
        const ratio = nextZoom / currentZoom;

        const nextPan = clampPan(
          {
            x: cursorOffsetX - (cursorOffsetX - curPan.x) * ratio,
            y: cursorOffsetY - (cursorOffsetY - curPan.y) * ratio,
          },
          nextZoom
        );

        panRef.current = nextPan;
        zoomRef.current = nextZoom;
        onZoomChangeRef.current(nextZoom);
        onPanChangeRef.current(nextPan);
        return;
      }

      // En modo scroll continuo vertical, permitir el scroll nativo del contenedor (excepto Ctrl+Rueda zoom)
      if (viewModeRef.current === 'continuous') {
        return;
      }

      // Desplazamiento vertical (o horizontal con Shift) de la hoja con la rueda del ratón
      e.preventDefault();
      const curPan = panRef.current;
      const nextPan = e.shiftKey
        ? clampPan({
            x: curPan.x - (e.deltaY || e.deltaX) * 0.85,
            y: curPan.y,
          })
        : clampPan({
            x: curPan.x - e.deltaX * 0.85,
            y: curPan.y - e.deltaY * 0.85,
          });
      panRef.current = nextPan;
      onPanChangeRef.current(nextPan);
    };

    el.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleNativeWheel);
  }, []);

  // Desplazamiento exclusivo por la hoja con las flechas del teclado (Arriba, Abajo, Izquierda, Derecha)
  useEffect(() => {
    const handleArrowKeyPan = (e: KeyboardEvent) => {
      if (
        e.key !== 'ArrowUp' &&
        e.key !== 'ArrowDown' &&
        e.key !== 'ArrowLeft' &&
        e.key !== 'ArrowRight'
      ) {
        return;
      }

      if (e.altKey || e.ctrlKey || e.metaKey) return;

      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable ||
          Boolean(target.closest('[role="dialog"]'))
        ) {
          return;
        }
        // Si algún botón de la barra tenía el foco tras un clic previo, liberarlo para no mostrar recuadro de foco
        if (tag === 'BUTTON') {
          target.blur();
        }
      }

      // Bloquear cualquier otro comportamiento de las flechas (como mover sliders o foco)
      e.preventDefault();
      e.stopPropagation();

      const step = 55;
      if (viewModeRef.current === 'continuous') {
        const el = containerRef.current;
        if (!el) return;
        if (e.key === 'ArrowUp') {
          el.scrollTop = Math.max(0, el.scrollTop - step);
        } else if (e.key === 'ArrowDown') {
          el.scrollTop = el.scrollTop + step;
        } else if (e.key === 'ArrowLeft') {
          el.scrollLeft = Math.max(0, el.scrollLeft - step);
        } else if (e.key === 'ArrowRight') {
          el.scrollLeft = el.scrollLeft + step;
        }
        lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
        notifyViewportClipChanged();
        return;
      }

      const curPan = panRef.current;
      let nextPan = curPan;

      if (e.key === 'ArrowUp') {
        nextPan = clampPan({ x: curPan.x, y: curPan.y + step });
      } else if (e.key === 'ArrowDown') {
        nextPan = clampPan({ x: curPan.x, y: curPan.y - step });
      } else if (e.key === 'ArrowLeft') {
        nextPan = clampPan({ x: curPan.x + step, y: curPan.y });
      } else if (e.key === 'ArrowRight') {
        nextPan = clampPan({ x: curPan.x - step, y: curPan.y });
      }
      panRef.current = nextPan;
      onPanChangeRef.current(nextPan);
    };

    window.addEventListener('keydown', handleArrowKeyPan, { capture: true });
    return () => window.removeEventListener('keydown', handleArrowKeyPan, { capture: true });
  }, []);

  // Punto 13: Paneo fluido manteniendo la barra espaciadora (Espacio + Arrastrar)
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        el.isContentEditable ||
        Boolean(el.closest('[role="dialog"]'))
      );
    };

    const handleSpaceDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      isSpaceHeldRef.current = true;
      setIsSpaceHeld(true);
    };

    const handleSpaceUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      isSpaceHeldRef.current = false;
      setIsSpaceHeld(false);
    };

    const resetSpace = () => {
      isSpaceHeldRef.current = false;
      setIsSpaceHeld(false);
    };

    window.addEventListener('keydown', handleSpaceDown);
    window.addEventListener('keyup', handleSpaceUp);
    window.addEventListener('blur', resetSpace);
    return () => {
      window.removeEventListener('keydown', handleSpaceDown);
      window.removeEventListener('keyup', handleSpaceUp);
      window.removeEventListener('blur', resetSpace);
    };
  }, []);

  // Desplazamiento libre de la hoja manteniendo la rueda central (botón 1) o Espacio + clic izquierdo
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handlePointerDownCapture = (e: PointerEvent) => {
      const isMiddleBtn = e.button === 1 && (e.buttons & 1) === 0;
      const isSpaceDrag = e.button === 0 && isSpaceHeldRef.current;
      if (!isMiddleBtn && !isSpaceDrag) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        el.setPointerCapture(e.pointerId);
      } catch {}
      middlePanDragRef.current = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        initialPanX: panRef.current.x,
        initialPanY: panRef.current.y,
        initialScrollLeft: el.scrollLeft,
        initialScrollTop: el.scrollTop,
        isContinuous: viewModeRef.current === 'continuous',
      };
      setIsMiddlePanning(true);
    };

    const handlePointerMoveCapture = (e: PointerEvent) => {
      const drag = middlePanDragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      e.preventDefault();
      e.stopPropagation();
      const dx = e.clientX - drag.startClientX;
      const dy = e.clientY - drag.startClientY;
      if (drag.isContinuous) {
        el.scrollLeft = Math.max(0, drag.initialScrollLeft - dx);
        el.scrollTop = Math.max(0, drag.initialScrollTop - dy);
        lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
        notifyViewportClipChanged();
        return;
      }
      const nextPan = clampPan({
        x: drag.initialPanX + dx,
        y: drag.initialPanY + dy,
      });
      panRef.current = nextPan;
      onPanChangeRef.current(nextPan);
    };

    const clearMiddlePan = () => {
      const drag = middlePanDragRef.current;
      if (drag) {
        try {
          if (el.hasPointerCapture(drag.pointerId)) {
            el.releasePointerCapture(drag.pointerId);
          }
        } catch {}
      }
      middlePanDragRef.current = null;
      setIsMiddlePanning(false);
    };

    const handlePointerUpCapture = (e: PointerEvent) => {
      const drag = middlePanDragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      e.preventDefault();
      e.stopPropagation();
      clearMiddlePan();
    };

    // Evitar el icono nativo de autoscroll de Windows al presionar la rueda central
    const handleAuxClick = (e: MouseEvent) => {
      if (e.button === 1) {
        e.preventDefault();
      }
    };

    el.addEventListener('pointerdown', handlePointerDownCapture, { capture: true });
    window.addEventListener('pointermove', handlePointerMoveCapture, { capture: true });
    window.addEventListener('pointerup', handlePointerUpCapture, { capture: true });
    window.addEventListener('pointercancel', handlePointerUpCapture, { capture: true });
    window.addEventListener('blur', clearMiddlePan);
    el.addEventListener('auxclick', handleAuxClick, { capture: true });

    return () => {
      el.removeEventListener('pointerdown', handlePointerDownCapture, { capture: true });
      window.removeEventListener('pointermove', handlePointerMoveCapture, { capture: true });
      window.removeEventListener('pointerup', handlePointerUpCapture, { capture: true });
      window.removeEventListener('pointercancel', handlePointerUpCapture, { capture: true });
      window.removeEventListener('blur', clearMiddlePan);
      el.removeEventListener('auxclick', handleAuxClick, { capture: true });
    };
  }, []);

  // Gestos multitactiles: pinch-to-zoom + paneo simultaneo (2 dedos), toques 2/3 dedos (Undo/Redo) y paneo 1 dedo en modo Solo Stylus
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const activeTouches = new Map<number, { x: number; y: number; startX: number; startY: number }>();
    let gestureSession: {
      maxTouches: number;
      startTime: number;
      maxMove: number;
      pinchStartDist: number;
      pinchStartZoom: number;
      pinchStartMidX: number;
      pinchStartMidY: number;
      pinchStartPanX: number;
      pinchStartPanY: number;
      pinchStartScrollTop: number;
      pinchStartScrollLeft: number;
      singleStartX: number;
      singleStartY: number;
      singleStartPanX: number;
      singleStartPanY: number;
      isSinglePan: boolean;
    } | null = null;

    const startTwoFingerPinch = () => {
      const pts = Array.from(activeTouches.values());
      if (pts.length < 2 || !gestureSession) return;
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      gestureSession.pinchStartDist = Math.max(12, dist);
      gestureSession.pinchStartZoom = zoomRef.current;
      gestureSession.pinchStartMidX = (pts[0].x + pts[1].x) / 2;
      gestureSession.pinchStartMidY = (pts[0].y + pts[1].y) / 2;
      gestureSession.pinchStartPanX = panRef.current.x;
      gestureSession.pinchStartPanY = panRef.current.y;
      gestureSession.pinchStartScrollTop = el.scrollTop;
      gestureSession.pinchStartScrollLeft = el.scrollLeft;
      gestureSession.isSinglePan = false;
    };

    const onTouchPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      activeTouches.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        startX: e.clientX,
        startY: e.clientY,
      });

      if (!gestureSession || activeTouches.size === 1) {
        gestureSession = {
          maxTouches: activeTouches.size,
          startTime: performance.now(),
          maxMove: 0,
          pinchStartDist: 0,
          pinchStartZoom: zoomRef.current,
          pinchStartMidX: e.clientX,
          pinchStartMidY: e.clientY,
          pinchStartPanX: panRef.current.x,
          pinchStartPanY: panRef.current.y,
          pinchStartScrollTop: el.scrollTop,
          pinchStartScrollLeft: el.scrollLeft,
          singleStartX: e.clientX,
          singleStartY: e.clientY,
          singleStartPanX: panRef.current.x,
          singleStartPanY: panRef.current.y,
          isSinglePan:
            viewModeRef.current !== 'continuous' &&
            (stylusOnlyModeRef.current || !activeToolIdRef.current),
        };
        if (gestureSession.isSinglePan) {
          try {
            el.setPointerCapture(e.pointerId);
          } catch {}
        }
      } else {
        gestureSession.maxTouches = Math.max(gestureSession.maxTouches, activeTouches.size);
        if (activeTouches.size >= 2) {
          window.dispatchEvent(new CustomEvent('tintel:cancel-active-stroke'));
          if (activeTouches.size === 2) {
            startTwoFingerPinch();
          }
        }
      }
    };

    const onTouchPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      const entry = activeTouches.get(e.pointerId);
      if (!entry || !gestureSession) return;
      entry.x = e.clientX;
      entry.y = e.clientY;
      const moveDist = Math.hypot(e.clientX - entry.startX, e.clientY - entry.startY);
      if (moveDist > gestureSession.maxMove) {
        gestureSession.maxMove = moveDist;
      }

      if (activeTouches.size === 2 && gestureSession.pinchStartDist > 0) {
        const pts = Array.from(activeTouches.values());
        const curDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const curMidX = (pts[0].x + pts[1].x) / 2;
        const curMidY = (pts[0].y + pts[1].y) / 2;
        const ratioScale = curDist / gestureSession.pinchStartDist;
        const nextZoom = Math.min(
          8.0,
          Math.max(0.45, Number((gestureSession.pinchStartZoom * ratioScale).toFixed(3)))
        );
        const rect = el.getBoundingClientRect();

        if (viewModeRef.current === 'continuous') {
          lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
          pendingContinuousZoomAnchorRef.current = {
            x: curMidX - rect.left,
            y: curMidY - rect.top,
          };
          zoomRef.current = nextZoom;
          onZoomChangeRef.current(nextZoom);
          const dxMid = curMidX - gestureSession.pinchStartMidX;
          const dyMid = curMidY - gestureSession.pinchStartMidY;
          el.scrollLeft = Math.max(0, gestureSession.pinchStartScrollLeft - dxMid);
          el.scrollTop = Math.max(0, gestureSession.pinchStartScrollTop - dyMid);
          lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
          return;
        }

        const startOffsetX = gestureSession.pinchStartMidX - (rect.left + rect.width / 2);
        const startOffsetY = gestureSession.pinchStartMidY - (rect.top + rect.height / 2);
        const curOffsetX = curMidX - (rect.left + rect.width / 2);
        const curOffsetY = curMidY - (rect.top + rect.height / 2);
        const appliedRatio = nextZoom / Math.max(0.1, gestureSession.pinchStartZoom);

        const nextPan = clampPan(
          {
            x: curOffsetX - (startOffsetX - gestureSession.pinchStartPanX) * appliedRatio,
            y: curOffsetY - (startOffsetY - gestureSession.pinchStartPanY) * appliedRatio,
          },
          nextZoom
        );
        panRef.current = nextPan;
        zoomRef.current = nextZoom;
        onZoomChangeRef.current(nextZoom);
        onPanChangeRef.current(nextPan);
        return;
      }

      if (activeTouches.size === 1 && gestureSession.isSinglePan) {
        const dx = e.clientX - gestureSession.singleStartX;
        const dy = e.clientY - gestureSession.singleStartY;
        const nextPan = clampPan({
          x: gestureSession.singleStartPanX + dx,
          y: gestureSession.singleStartPanY + dy,
        });
        panRef.current = nextPan;
        onPanChangeRef.current(nextPan);
      }
    };

    const onTouchPointerEnd = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      try {
        if (el.hasPointerCapture(e.pointerId)) {
          el.releasePointerCapture(e.pointerId);
        }
      } catch {}
      activeTouches.delete(e.pointerId);

      if (activeTouches.size === 0 && gestureSession) {
        const elapsed = performance.now() - gestureSession.startTime;
        if (elapsed < 320 && gestureSession.maxMove < 14) {
          if (gestureSession.maxTouches === 2) {
            onUndoRef.current?.();
          } else if (gestureSession.maxTouches === 3) {
            onRedoRef.current?.();
          }
        }
        gestureSession = null;
      } else if (activeTouches.size === 2 && gestureSession) {
        startTwoFingerPinch();
      }
    };

    const preventNativeTouchInterference = (e: TouchEvent) => {
      if (viewModeRef.current !== 'continuous' || e.touches.length >= 2) {
        if (e.cancelable) e.preventDefault();
      }
    };

    el.addEventListener('pointerdown', onTouchPointerDown, { capture: true, passive: true });
    el.addEventListener('touchmove', preventNativeTouchInterference, { passive: false });
    window.addEventListener('pointermove', onTouchPointerMove, { capture: true, passive: true });
    window.addEventListener('pointerup', onTouchPointerEnd, { capture: true, passive: true });
    window.addEventListener('pointercancel', onTouchPointerEnd, { capture: true, passive: true });

    return () => {
      el.removeEventListener('pointerdown', onTouchPointerDown, { capture: true });
      el.removeEventListener('touchmove', preventNativeTouchInterference);
      window.removeEventListener('pointermove', onTouchPointerMove, { capture: true });
      window.removeEventListener('pointerup', onTouchPointerEnd, { capture: true });
      window.removeEventListener('pointercancel', onTouchPointerEnd, { capture: true });
    };
  }, []);

  const currentPage = pages[activePageIndex] || pages[0] || {
    id: 'empty_page',
    notebookId: 'nb',
    index: 0,
    template: 'grid',
    paperColor: 'white',
    strokes: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const { leftIndex: doubleLeftIdx, rightIndex: doubleRightIdx } =
    getDoublePageSpreadIndices(activePageIndex, pages.length);
  const doubleLeftPage =
    viewMode === 'double' && pages[doubleLeftIdx] ? pages[doubleLeftIdx] : null;
  const doubleRightPage =
    viewMode === 'double' && doubleRightIdx !== null && pages[doubleRightIdx]
      ? pages[doubleRightIdx]
      : null;

  const viewportBgStyle: React.CSSProperties = {
    backgroundImage: theme.isDark
      ? 'radial-gradient(circle at 1px 1px, rgba(148, 163, 184, 0.15) 1px, transparent 0)'
      : 'radial-gradient(circle at 1px 1px, rgba(71, 85, 105, 0.18) 1px, transparent 0)',
    backgroundSize: '24px 24px',
  };

  if (viewMode === 'continuous') {
    const activeDims = resolvePageDimensions(currentPage);
    const displayH = Math.round(activeDims.height * zoom);
    return (
      <div
        ref={containerRef}
        data-ink-viewport="true"
        onScroll={(e) => {
          const el = e.currentTarget;
          lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
          notifyViewportClipChanged();
          if (performance.now() < programmaticScrollLockUntilRef.current) {
            return;
          }
          const centerY = el.scrollTop + el.clientHeight / 2;
          const wrappers = el.querySelectorAll('[data-continuous-page-index]');
          let bestIdx = activePageIndex;
          let bestDist = Infinity;
          if (wrappers.length > 0) {
            wrappers.forEach((node) => {
              const wrapper = node as HTMLElement;
              const mid = wrapper.offsetTop + wrapper.offsetHeight / 2;
              const d = Math.abs(mid - centerY);
              if (d < bestDist) {
                bestDist = d;
                const rawIdx = Number(wrapper.getAttribute('data-continuous-page-index'));
                if (!Number.isNaN(rawIdx)) bestIdx = rawIdx;
              }
            });
          } else {
            const stride = displayH + CONTINUOUS_GAP_Y;
            bestIdx = Math.max(
              0,
              Math.min(
                pages.length - 1,
                Math.floor((centerY - CONTINUOUS_PAD_Y) / Math.max(1, stride))
              )
            );
          }
          if (bestIdx !== activePageIndex) {
            onSelectPageIndex(bestIdx, true);
          }
        }}
        className={`relative flex-1 h-full overflow-y-auto overflow-x-auto select-none overscroll-none transition-colors duration-200 ${
          !activeToolId || stylusOnlyMode ? 'touch-pan-x touch-pan-y' : 'touch-none'
        } ${theme.workspaceBg} ${isMiddlePanning ? 'cursor-grabbing' : isSpaceHeld ? 'cursor-grab' : ''}`}
        style={viewportBgStyle}
      >
        <div
          className={`min-w-full w-max flex flex-col items-center gap-6 py-8 px-6 ${
            isMiddlePanning ? 'pointer-events-none' : ''
          }`}
        >
          {pages.map((pg, idx) => {
            const isCurrent = idx === activePageIndex;
            const isAdjacent = Math.abs(idx - activePageIndex) <= 1;
            const pgDims = resolvePageDimensions(pg);
            const pgDisplayW = Math.round(pgDims.width * zoom);
            const pgDisplayH = Math.round(pgDims.height * zoom);
            return (
              <div
                key={pg.id}
                data-continuous-page-index={idx}
                className="relative shrink-0"
                onContextMenu={isCurrent ? onSheetContextMenu : undefined}
              >
                {isCurrent ? (
                  <PageSheet page={pg} isActive={true} zoom={zoom}>
                    {toolLayers}
                  </PageSheet>
                ) : isAdjacent ? (
                  <StaticPagePreview
                    page={pg}
                    zoom={zoom}
                    onActivate={() => onSelectPageIndex(idx, true)}
                  />
                ) : (
                  <div
                    onPointerDown={(e) => {
                      if (e.button === 1 || (e.button === 2 && e.pointerType !== 'pen')) return;
                      onSelectPageIndex(idx, true);
                    }}
                    style={{ width: pgDisplayW, height: pgDisplayH }}
                    className="rounded-sm shadow-lg border cursor-pointer flex flex-col items-center justify-center gap-2 transition hover:border-[var(--gf-accent-border)] bg-[var(--gf-surface-subtle)] border-[var(--gf-border)] text-[var(--gf-text-muted)]"
                  >
                    <span className="text-xs font-semibold">Pagina {idx + 1}</span>
                    <span className="text-[11px] opacity-70">Toca para activar</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-ink-viewport="true"
      className={`relative flex-1 h-full overflow-hidden flex items-center justify-center select-none touch-none overscroll-none transition-colors duration-200 ${
        theme.workspaceBg
      } ${isMiddlePanning ? 'cursor-grabbing' : isSpaceHeld ? 'cursor-grab' : ''}`}
      style={viewportBgStyle}
    >
      {/* Sin scale() CSS para evitar que el navegador escale un bitmap de baja resolución */}
      <div
        className={`relative flex items-start gap-6 ${isMiddlePanning ? 'pointer-events-none' : ''}`}
        style={{
          transform: `translate(${Math.round(pan.x)}px, ${Math.round(pan.y)}px)`,
        }}
      >
        {viewMode === 'double' && doubleLeftPage ? (
          <>
            {activePageIndex === doubleLeftIdx ? (
              <div onContextMenu={onSheetContextMenu}>
                <PageSheet page={doubleLeftPage} isActive={true} zoom={zoom}>
                  {toolLayers}
                </PageSheet>
              </div>
            ) : (
              <StaticPagePreview
                page={doubleLeftPage}
                zoom={zoom}
                onActivate={() => onSelectPageIndex(doubleLeftIdx, true)}
              />
            )}

            {doubleRightPage && doubleRightIdx !== null && (
              activePageIndex === doubleRightIdx ? (
                <div onContextMenu={onSheetContextMenu}>
                  <PageSheet page={doubleRightPage} isActive={true} zoom={zoom}>
                    {toolLayers}
                  </PageSheet>
                </div>
              ) : (
                <StaticPagePreview
                  page={doubleRightPage}
                  zoom={zoom}
                  onActivate={() => onSelectPageIndex(doubleRightIdx, true)}
                />
              )
            )}
          </>
        ) : (
          <div onContextMenu={onSheetContextMenu}>
            <PageSheet page={currentPage} isActive={true} zoom={zoom}>
              {toolLayers}
            </PageSheet>
          </div>
        )}
      </div>
    </div>
  );
};
