export interface CanvasViewportClip {
  /** Origen X del recorte en coordenadas logicas de pagina (0..pageWidth) */
  x: number;
  /** Origen Y del recorte en coordenadas logicas de pagina (0..pageHeight) */
  y: number;
  /** Ancho del recorte en coordenadas logicas de pagina */
  w: number;
  /** Alto del recorte en coordenadas logicas de pagina */
  h: number;
  /** Escala efectiva de respaldo (px fisicos por px logico) */
  scaleFactor: number;
  /** Indica si el lienzo esta recortado al viewport visible (zoom * dpr > 2.5) */
  isClipped: boolean;
}

export interface ComputeViewportClipInput {
  pageWidth: number;
  pageHeight: number;
  zoom: number;
  dpr: number;
  isAndroid: boolean;
  /** Rectangulo de pantalla de la hoja actual */
  pageRect?: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null;
  /** Rectangulo de pantalla del visor con scroll/paneo */
  viewportRect?: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null;
  /** Escala maxima para lienzo activo en vivo o lienzo estatico */
  maxScale?: number;
  /** Limite maximo de pixeles fisicos en VRAM (width * height) */
  maxBackingPixels?: number;
}

/**
 * Calcula la region logica y el factor HiDPI optimo para un lienzo de pagina.
 * Cuando `zoom * dpr > 2.5`, recorta el lienzo al viewport visible + margen
 * para preservar nitidez vectorial hasta 800% manteniendo el consumo VRAM acotado (< 40 MB).
 */
export function computeCanvasViewportClip(input: ComputeViewportClipInput): CanvasViewportClip {
  const {
    pageWidth,
    pageHeight,
    zoom,
    dpr,
    isAndroid,
    pageRect,
    viewportRect,
    maxScale = 8.0,
    maxBackingPixels = isAndroid ? 4_000_000 : 8_000_000,
  } = input;

  const safeZoom = Math.max(0.25, zoom || 1);
  const effectiveDpr = Math.min(2.5, Math.max(1, dpr || 1));
  const desiredScale = safeZoom * effectiveDpr;

  // Sin zoom extremo (zoom * dpr <= 2.5): cubrir pagina completa con escala moderada
  if (desiredScale <= 2.5 || !pageRect || !viewportRect || pageRect.width <= 0 || pageRect.height <= 0) {
    const baseScale = isAndroid
      ? Math.min(2.5, Math.max(1.75, desiredScale))
      : Math.min(2.5, Math.max(2.0, desiredScale));
    const cappedScale = clampScaleToPixelBudget(pageWidth, pageHeight, baseScale, maxBackingPixels);
    return {
      x: 0,
      y: 0,
      w: pageWidth,
      h: pageHeight,
      scaleFactor: roundScale(cappedScale),
      isClipped: false,
    };
  }

  // Interseccion en coordenadas de pantalla
  const visLeft = Math.max(pageRect.left, viewportRect.left);
  const visTop = Math.max(pageRect.top, viewportRect.top);
  const visRight = Math.min(pageRect.right, viewportRect.right);
  const visBottom = Math.min(pageRect.bottom, viewportRect.bottom);

  // Margen adicional en px logicos para absorber pequenos desplazamientos sin redibujar
  const marginLogical = Math.max(64, Math.min(180, Math.round(180 / safeZoom)));

  let clipX: number;
  let clipY: number;
  let clipRight: number;
  let clipBottom: number;

  if (visRight <= visLeft || visBottom <= visTop) {
    // Hoja temporalmente fuera del viewport: asignar recorte minimo seguro
    clipX = 0;
    clipY = 0;
    clipRight = Math.min(pageWidth, Math.max(64, marginLogical));
    clipBottom = Math.min(pageHeight, Math.max(64, marginLogical));
  } else {
    const scaleX = pageWidth / pageRect.width;
    const scaleY = pageHeight / pageRect.height;
    clipX = Math.max(0, Math.floor((visLeft - pageRect.left) * scaleX - marginLogical));
    clipY = Math.max(0, Math.floor((visTop - pageRect.top) * scaleY - marginLogical));
    clipRight = Math.min(pageWidth, Math.ceil((visRight - pageRect.left) * scaleX + marginLogical));
    clipBottom = Math.min(pageHeight, Math.ceil((visBottom - pageRect.top) * scaleY + marginLogical));
  }

  const clipW = Math.max(16, clipRight - clipX);
  const clipH = Math.max(16, clipBottom - clipY);
  const targetScale = Math.min(maxScale, Math.max(2.5, desiredScale));
  const boundedScale = clampScaleToPixelBudget(clipW, clipH, targetScale, maxBackingPixels);

  return {
    x: clipX,
    y: clipY,
    w: clipW,
    h: clipH,
    scaleFactor: roundScale(boundedScale),
    isClipped: clipX > 0 || clipY > 0 || clipW < pageWidth || clipH < pageHeight,
  };
}

/**
 * Comprueba si la zona visible actual sigue contenida dentro del recorte ya renderizado
 * con un margen de seguridad, evitando redibujos innecesarios en paneos cortos.
 */
export function isVisibleRectCoveredByClip(
  clip: CanvasViewportClip,
  pageWidth: number,
  pageHeight: number,
  pageRect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null,
  viewportRect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null,
  bufferLogicalPx = 16
): boolean {
  if (!clip.isClipped) return true;
  if (!pageRect || !viewportRect || pageRect.width <= 0 || pageRect.height <= 0) return true;

  const visLeft = Math.max(pageRect.left, viewportRect.left);
  const visTop = Math.max(pageRect.top, viewportRect.top);
  const visRight = Math.min(pageRect.right, viewportRect.right);
  const visBottom = Math.min(pageRect.bottom, viewportRect.bottom);
  if (visRight <= visLeft || visBottom <= visTop) return true;

  const scaleX = pageWidth / pageRect.width;
  const scaleY = pageHeight / pageRect.height;

  const reqLeft = Math.max(0, (visLeft - pageRect.left) * scaleX - bufferLogicalPx);
  const reqTop = Math.max(0, (visTop - pageRect.top) * scaleY - bufferLogicalPx);
  const reqRight = Math.min(pageWidth, (visRight - pageRect.left) * scaleX + bufferLogicalPx);
  const reqBottom = Math.min(pageHeight, (visBottom - pageRect.top) * scaleY + bufferLogicalPx);

  return (
    reqLeft >= clip.x &&
    reqTop >= clip.y &&
    reqRight <= clip.x + clip.w &&
    reqBottom <= clip.y + clip.h
  );
}

function clampScaleToPixelBudget(
  logicalW: number,
  logicalH: number,
  scale: number,
  maxPixels: number
): number {
  const area = Math.max(1, logicalW * logicalH);
  const needed = area * scale * scale;
  if (needed <= maxPixels) return scale;
  return Math.max(1.0, Math.sqrt(maxPixels / area));
}

function roundScale(s: number): number {
  return Math.round(s * 100) / 100;
}

export function getViewportRectFromDom(): DOMRect | null {
  if (typeof document === 'undefined') return null;
  const vp = document.querySelector('[data-ink-viewport="true"]');
  return vp ? vp.getBoundingClientRect() : null;
}

export function notifyViewportClipChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('tintel:viewport-changed'));
}
