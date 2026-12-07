import { DEFAULT_PAGE_HEIGHT, DEFAULT_PAGE_WIDTH } from './pageSizes';

function getActiveSheetLogicalDims(
  overrideW?: number,
  overrideH?: number
): { pageW: number; pageH: number } {
  if (
    typeof overrideW === 'number' &&
    overrideW > 0 &&
    typeof overrideH === 'number' &&
    overrideH > 0
  ) {
    return { pageW: overrideW, pageH: overrideH };
  }
  if (typeof document !== 'undefined') {
    const sheetEl =
      document.querySelector('[data-active-page-sheet="true"]') ||
      document.querySelector('[data-page-sheet="true"]');
    if (sheetEl) {
      const w = Number(sheetEl.getAttribute('data-page-width'));
      const h = Number(sheetEl.getAttribute('data-page-height'));
      if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
        return { pageW: w, pageH: h };
      }
    }
  }
  return { pageW: DEFAULT_PAGE_WIDTH, pageH: DEFAULT_PAGE_HEIGHT };
}

/**
 * Calcula las coordenadas en el espacio de la hoja (0..pageW, 0..pageH)
 * que corresponden al centro exacto de la zona visible actual del visor (considerando zoom y pan).
 */
export function getVisiblePageCenter(
  itemWidth = 0,
  itemHeight = 0,
  overridePageW?: number,
  overridePageH?: number
): { x: number; y: number } {
  const { pageW, pageH } = getActiveSheetLogicalDims(overridePageW, overridePageH);
  if (typeof document === 'undefined') {
    return { x: pageW / 2, y: pageH / 2 };
  }

  const viewportEl = document.querySelector('[data-ink-viewport="true"]');
  const sheetEl =
    document.querySelector('[data-active-page-sheet="true"]') ||
    document.querySelector('[data-page-sheet="true"]');

  if (!viewportEl || !sheetEl) {
    return { x: pageW / 2, y: pageH / 2 };
  }

  const vRect = viewportEl.getBoundingClientRect();
  const sRect = sheetEl.getBoundingClientRect();

  if (sRect.width <= 0 || sRect.height <= 0) {
    return { x: pageW / 2, y: pageH / 2 };
  }

  const viewCenterX = vRect.left + vRect.width / 2;
  const viewCenterY = vRect.top + vRect.height / 2;

  const rawPageX = ((viewCenterX - sRect.left) / sRect.width) * pageW;
  const rawPageY = ((viewCenterY - sRect.top) / sRect.height) * pageH;

  return clampPointToPage(rawPageX, rawPageY, itemWidth, itemHeight, pageW, pageH);
}

/**
 * Limita un punto central (x, y) para que un elemento de dimensiones (itemWidth, itemHeight)
 * quede siempre dentro de los márgenes visibles de la hoja.
 */
export function clampPointToPage(
  x: number,
  y: number,
  itemWidth = 0,
  itemHeight = 0,
  overridePageW?: number,
  overridePageH?: number
): { x: number; y: number } {
  const { pageW, pageH } = getActiveSheetLogicalDims(overridePageW, overridePageH);
  const halfW = Math.min(pageW / 2 - 8, Math.max(0, itemWidth / 2));
  const halfH = Math.min(pageH / 2 - 8, Math.max(0, itemHeight / 2));
  const margin = 12;

  const minX = Math.min(pageW / 2, halfW + margin);
  const maxX = Math.max(pageW / 2, pageW - halfW - margin);
  const minY = Math.min(pageH / 2, halfH + margin);
  const maxY = Math.max(pageH / 2, pageH - halfH - margin);

  return {
    x: Math.round(Math.max(minX, Math.min(maxX, x))),
    y: Math.round(Math.max(minY, Math.min(maxY, y))),
  };
}

/**
 * Ajusta las coordenadas (en píxeles escalados de la hoja: pageCoord * zoom) de una barra
 * contextual flotante para que nunca quede fuera de la zona observada del visor.
 */
export function clampFloatingBarToVisibleZone(
  idealSheetX: number,
  idealSheetY: number,
  zoom: number,
  halfBarWidth = 130,
  barHeight = 36,
  overridePageW?: number,
  overridePageH?: number
): { left: number; top: number } {
  const { pageW, pageH } = getActiveSheetLogicalDims(overridePageW, overridePageH);
  const sheetW = pageW * zoom;
  const sheetH = pageH * zoom;

  if (typeof document === 'undefined') {
    return {
      left: Math.max(halfBarWidth, Math.min(sheetW - halfBarWidth, idealSheetX)),
      top: Math.max(10, Math.min(sheetH - barHeight, idealSheetY)),
    };
  }

  const viewportEl = document.querySelector('[data-ink-viewport="true"]');
  const sheetEl =
    document.querySelector('[data-active-page-sheet="true"]') ||
    document.querySelector('[data-page-sheet="true"]');

  if (!viewportEl || !sheetEl) {
    return {
      left: Math.max(halfBarWidth, Math.min(sheetW - halfBarWidth, idealSheetX)),
      top: Math.max(10, Math.min(sheetH - barHeight, idealSheetY)),
    };
  }

  const vRect = viewportEl.getBoundingClientRect();
  const sRect = sheetEl.getBoundingClientRect();

  // Rango visible dentro del sistema de coordenadas en píxeles de PageSheet
  const visMinX = Math.max(halfBarWidth + 8, vRect.left - sRect.left + halfBarWidth + 12);
  const visMaxX = Math.min(sheetW - halfBarWidth - 8, vRect.right - sRect.left - halfBarWidth - 12);
  const visMinY = Math.max(8, vRect.top - sRect.top + 12);
  const visMaxY = Math.min(sheetH - barHeight - 8, vRect.bottom - sRect.top - barHeight - 12);

  const clampedX =
    visMinX <= visMaxX
      ? Math.max(visMinX, Math.min(visMaxX, idealSheetX))
      : Math.max(halfBarWidth, Math.min(sheetW - halfBarWidth, idealSheetX));

  const clampedY =
    visMinY <= visMaxY
      ? Math.max(visMinY, Math.min(visMaxY, idealSheetY))
      : Math.max(10, Math.min(sheetH - barHeight, idealSheetY));

  return {
    left: Math.round(clampedX),
    top: Math.round(clampedY),
  };
}

/**
 * Obtiene el centro en coordenadas de ventana (clientX, clientY) del área visible del lienzo.
 */
export function getObservedViewportScreenCenter(): { x: number; y: number } {
  if (typeof window === 'undefined') {
    return { x: 500, y: 400 };
  }
  const viewportEl = document.querySelector('[data-ink-viewport="true"]');
  if (!viewportEl) {
    return { x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) };
  }
  const vRect = viewportEl.getBoundingClientRect();
  return {
    x: Math.round(vRect.left + vRect.width / 2),
    y: Math.round(vRect.top + vRect.height / 2),
  };
}
