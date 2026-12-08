import {
  degrees,
  LineCapStyle,
  PDFDocument,
  rgb,
  StandardFonts,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import type {
  InkStroke,
  NotebookPage,
  PageTextBox,
  PaperColor,
  PaperTemplate,
} from '../types/tintel';
import { dataUrlToBytes, encodeCanvasToBytes } from '../db/assetManager';
import { getStorageAdapter } from '../db/storageAdapter';
import { resolvePageDimensions } from '../utils/pageSizes';
import { renderPageCompositeToCanvas } from './pngExport';
import {
  ARROW_HEAD_HALF_ANGLE,
  buildChiselRibbonPolygons,
  buildFountainPenPath,
  buildShapeOutlinePoints,
  getArrowHeadLength,
  isBackgroundLayerStroke,
  isPaperColorDark,
  regularizeStrokePoints,
  type Path2DTarget,
} from '../tools/writing/writingEngine';
import { resolvePaperBackgroundHex } from './paperEngine';
import { computeShapeDimensionLabels } from '../tools/geometry/geometryLabels';
import { loadGeometryToolState } from '../tools/geometry/geometryToolState';
import { clipInfiniteLineToPage, clipRayToPage } from '../tools/geometry/geometryMath';
import { mmToPx } from '../tools/writing/writingTypes';

function parseHexToUnitRgb(hex: string, fallback: [number, number, number] = [0, 0, 0]) {
  if (!hex || !hex.startsWith('#')) {
    return rgb(fallback[0], fallback[1], fallback[2]);
  }
  const clean = hex.slice(1).trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (full.length < 6) return rgb(fallback[0], fallback[1], fallback[2]);
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return rgb(fallback[0], fallback[1], fallback[2]);
  }
  return rgb(r, g, b);
}

export class SvgPathRecorder implements Path2DTarget {
  private parts: string[] = [];
  private readonly mapX: (x: number) => number;
  private readonly mapY: (y: number) => number;

  constructor(mapX: (x: number) => number, mapY: (y: number) => number) {
    this.mapX = mapX;
    this.mapY = mapY;
  }

  private fx(x: number): string {
    return this.mapX(x).toFixed(2);
  }

  private fy(y: number): string {
    return this.mapY(y).toFixed(2);
  }

  moveTo(x: number, y: number): void {
    this.parts.push(`M ${this.fx(x)} ${this.fy(y)}`);
  }

  lineTo(x: number, y: number): void {
    this.parts.push(`L ${this.fx(x)} ${this.fy(y)}`);
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.parts.push(`Q ${this.fx(cpx)} ${this.fy(cpy)} ${this.fx(x)} ${this.fy(y)}`);
  }

  arc(x: number, y: number, r: number): void {
    const cx = this.mapX(x);
    const cy = this.mapY(y);
    const sr = Math.abs(this.mapX(x + r) - cx);
    if (sr <= 0.05) return;
    this.parts.push(
      `M ${(cx - sr).toFixed(2)} ${cy.toFixed(2)} A ${sr.toFixed(2)} ${sr.toFixed(2)} 0 1 1 ${(cx + sr).toFixed(2)} ${cy.toFixed(2)} A ${sr.toFixed(2)} ${sr.toFixed(2)} 0 1 1 ${(cx - sr).toFixed(2)} ${cy.toFixed(2)} Z`
    );
  }

  closePath(): void {
    this.parts.push('Z');
  }

  toSvgString(): string {
    return this.parts.join(' ');
  }
}

function drawPaperTemplatePdfLib(
  pdfPage: PDFPage,
  width: number,
  height: number,
  template: PaperTemplate,
  paperColor: PaperColor
) {
  const isDark =
    paperColor === 'dark' || paperColor === 'blueprint' || isPaperColorDark(paperColor, false);
  const bgHex =
    paperColor === 'cream'
      ? '#fbf8f1'
      : paperColor === 'dark'
        ? '#18181b'
        : paperColor === 'blueprint'
          ? '#0c2340'
          : paperColor?.startsWith('#')
            ? paperColor
            : '#ffffff';
  const lineHex =
    paperColor === 'cream'
      ? '#d6d3d1'
      : paperColor === 'dark'
        ? '#27272a'
        : paperColor === 'blueprint'
          ? '#1e3a5f'
          : isDark
            ? '#334155'
            : '#e2e8f0';
  const accentHex = isDark ? '#38bdf8' : '#f87171';

  pdfPage.drawRectangle({
    x: 0,
    y: 0,
    width,
    height,
    color: parseHexToUnitRgb(bgHex, [1, 1, 1]),
  });

  if (template === 'blank') return;

  const lineCol = parseHexToUnitRgb(lineHex, [0.88, 0.9, 0.94]);
  const accentCol = parseHexToUnitRgb(accentHex, [0.97, 0.44, 0.44]);
  const headerMargin = 92;

  if (template === 'grid') {
    for (let x = 28; x < width; x += 28) {
      pdfPage.drawLine({
        start: { x, y: 0 },
        end: { x, y: height },
        thickness: 0.75,
        color: lineCol,
      });
    }
    for (let y = 28; y < height; y += 28) {
      pdfPage.drawLine({
        start: { x: 0, y: height - y },
        end: { x: width, y: height - y },
        thickness: 0.75,
        color: lineCol,
      });
    }
  } else if (template === 'ruled') {
    for (let y = headerMargin; y < height - 40; y += 34) {
      pdfPage.drawLine({
        start: { x: 0, y: height - y },
        end: { x: width, y: height - y },
        thickness: 0.8,
        color: lineCol,
      });
    }
    pdfPage.drawLine({
      start: { x: 88.5, y: 0 },
      end: { x: 88.5, y: height },
      thickness: 1.25,
      color: accentCol,
    });
  } else if (template === 'cornell') {
    const cueX = 215;
    const summaryY = height - 165;
    for (let y = headerMargin + 34; y < summaryY; y += 34) {
      pdfPage.drawLine({
        start: { x: cueX, y: height - y },
        end: { x: width - 36, y: height - y },
        thickness: 0.8,
        color: lineCol,
      });
    }
    pdfPage.drawLine({
      start: { x: 36, y: height - headerMargin },
      end: { x: width - 36, y: height - headerMargin },
      thickness: 1.4,
      color: accentCol,
    });
    pdfPage.drawLine({
      start: { x: cueX, y: height - headerMargin },
      end: { x: cueX, y: height - summaryY },
      thickness: 1.4,
      color: accentCol,
    });
    pdfPage.drawLine({
      start: { x: 36, y: height - summaryY },
      end: { x: width - 36, y: height - summaryY },
      thickness: 1.4,
      color: accentCol,
    });
  } else if (template === 'dotted') {
    for (let y = 28; y < height - 16; y += 28) {
      for (let x = 28; x < width - 16; x += 28) {
        pdfPage.drawCircle({ x, y: height - y, size: 1.35, color: lineCol });
      }
    }
  }
}

/**
 * Convierte binarios `image/webp` (u otros formatos raster soportados por el navegador)
 * a PNG sin perdida de canal alfa para incrustacion en `pdf-lib`.
 */
async function transcodeToPngBytesIfNeeded(
  bytes: Uint8Array,
  mimeType: string
): Promise<{ bytes: Uint8Array; format: 'png' | 'jpg' } | null> {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('png')) {
    return { bytes, format: 'png' };
  }
  if (lower.includes('jpeg') || lower.includes('jpg')) {
    return { bytes, format: 'jpg' };
  }

  if (typeof document === 'undefined') {
    return null;
  }

  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType || 'image/webp' });
  const tempUrl = URL.createObjectURL(blob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = (err) => reject(err);
      el.src = tempUrl;
    });

    const w = Math.max(1, img.naturalWidth || img.width || 1);
    const h = Math.max(1, img.naturalHeight || img.height || 1);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }

    ctx.drawImage(img, 0, 0, w, h);
    const encoded = await encodeCanvasToBytes(canvas, 'image/png', 1.0);
    canvas.width = 0;
    canvas.height = 0;
    return { bytes: encoded.bytes, format: 'png' };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(tempUrl);
  }
}

function drawStrokeOnPdfLibPage(
  pdfPage: PDFPage,
  stroke: InkStroke,
  fitScale: number,
  offX: number,
  offY: number,
  pdfHeight: number,
  pageWidth: number,
  pageHeight: number,
  paperColor?: string
) {
  const pts = stroke.points;
  if (!pts || pts.length === 0) return;

  const mapX = (bx: number) => (bx - offX) / fitScale;
  const mapYDown = (by: number) => (by - offY) / fitScale;
  const mapYUp = (by: number) => pdfHeight - (by - offY) / fitScale;

  const lineStyle = stroke.lineStyle || 'solid';
  const color = parseHexToUnitRgb(stroke.color || '#000000', [0, 0, 0]);
  const isHighlighter = stroke.tool === 'highlighter';
  const isTape = Boolean(stroke.isStudyTape);
  const isGuide = Boolean(stroke.isConstructionGuide);
  const effStyle = isGuide && lineStyle === 'solid' ? 'dashed' : lineStyle;
  const rawOpacity = isTape ? 1.0 : isHighlighter ? 0.34 : (stroke.opacity ?? 1);
  const opacity = isGuide ? Math.max(0.25, rawOpacity * 0.48) : rawOpacity;
  const rawSizePx =
    stroke.sizeMm && stroke.sizeMm > 0
      ? mmToPx(stroke.sizeMm, isHighlighter ? 'highlighter' : 'pen')
      : Math.max(1, stroke.size || 2);
  const effRawSizePx = isGuide ? Math.max(1.25, rawSizePx * 0.85) : rawSizePx;
  const baseSize = Math.max(0.5, effRawSizePx / fitScale);

  const dashArray =
    effStyle === 'dashed'
      ? [Math.max(6 / fitScale, baseSize * 3.2), Math.max(4 / fitScale, baseSize * 2.2)]
      : effStyle === 'dotted'
        ? [Math.max(0.6, baseSize * 0.2), Math.max(4 / fitScale, baseSize * 2.4)]
        : undefined;

  // 1. Figuras geometricas modificables o encajadas via Draw & Hold (ANTES de pluma estilografica)
  if (
    stroke.shapeKind &&
    stroke.shapePoints &&
    stroke.shapePoints.length >= 1
  ) {
    const sp = stroke.shapePoints;
    const kind = stroke.shapeKind;
    if (kind === 'point') {
      const rPx = Math.max(2.0, Math.min(4.8, effRawSizePx * 0.95 + 1.05));
      const lwPx = Math.max(1.15, Math.min(2.6, effRawSizePx * 0.85));
      const centerFill = parseHexToUnitRgb(resolvePaperBackgroundHex(paperColor), [1, 1, 1]);
      pdfPage.drawCircle({
        x: mapX(sp[0].x),
        y: mapYUp(sp[0].y),
        size: rPx / fitScale,
        color: centerFill,
        borderColor: color,
        borderWidth: lwPx / fitScale,
        opacity,
        borderOpacity: opacity,
      });
      return;
    }
    if (sp.length < 2) return;
    if (kind === 'ray' || kind === 'infinite-line') {
      const clipped =
        kind === 'ray'
          ? clipRayToPage(sp[0], sp[1], pageWidth, pageHeight)
          : clipInfiniteLineToPage(sp[0], sp[1], pageWidth, pageHeight);
      if (clipped) {
        pdfPage.drawLine({
          start: { x: mapX(clipped[0].x), y: mapYUp(clipped[0].y) },
          end: { x: mapX(clipped[1].x), y: mapYUp(clipped[1].y) },
          thickness: baseSize,
          color,
          opacity,
          dashArray,
          lineCap: LineCapStyle.Round,
        });
      }
      return;
    }
    if (kind === 'line' || kind === 'arrow') {
      if (stroke.isStudyTape || (isHighlighter && stroke.highlighterTip === 'chisel')) {
        const polys = buildChiselRibbonPolygons([sp[0], sp[1]], rawSizePx);
        const toChiselSvg = (offsetY = 0) =>
          polys
            .filter((poly) => poly.length >= 3)
            .map(
              (poly) =>
                `M ${mapX(poly[0].x).toFixed(2)} ${mapYDown(poly[0].y + offsetY).toFixed(2)} ` +
                poly
                  .slice(1)
                  .map((p) => `L ${mapX(p.x).toFixed(2)} ${mapYDown(p.y + offsetY).toFixed(2)}`)
                  .join(' ') +
                ' Z'
            )
            .join(' ');
        if (stroke.isStudyTape) {
          const shadowY = Math.max(2.5, rawSizePx * 0.14);
          const shadowSvg = toChiselSvg(shadowY);
          if (shadowSvg) {
            pdfPage.drawSvgPath(shadowSvg, {
              x: 0,
              y: pdfHeight,
              color: rgb(0, 0, 0),
              opacity: opacity * 0.22,
            });
          }
        }
        const mainSvg = toChiselSvg(0);
        if (mainSvg) {
          pdfPage.drawSvgPath(mainSvg, {
            x: 0,
            y: pdfHeight,
            color,
            opacity,
          });
        }
      } else {
        pdfPage.drawLine({
          start: { x: mapX(sp[0].x), y: mapYUp(sp[0].y) },
          end: { x: mapX(sp[1].x), y: mapYUp(sp[1].y) },
          thickness: baseSize,
          color,
          opacity,
          dashArray,
          lineCap: LineCapStyle.Round,
        });
      }
      if (kind === 'arrow') {
        const angle = Math.atan2(sp[1].y - sp[0].y, sp[1].x - sp[0].x);
        const headLen = getArrowHeadLength(sp[0], sp[1], rawSizePx);
        for (const sign of [-1, 1]) {
          const hx = sp[1].x - headLen * Math.cos(angle + sign * ARROW_HEAD_HALF_ANGLE);
          const hy = sp[1].y - headLen * Math.sin(angle + sign * ARROW_HEAD_HALF_ANGLE);
          pdfPage.drawLine({
            start: { x: mapX(sp[1].x), y: mapYUp(sp[1].y) },
            end: { x: mapX(hx), y: mapYUp(hy) },
            thickness: baseSize,
            color,
            opacity,
            lineCap: LineCapStyle.Round,
          });
        }
      }
      return;
    }

    if (kind === 'arc' && sp.length >= 3) {
      const arcPts = pts.length >= 2 ? pts : buildShapeOutlinePoints('arc', sp, rawSizePx);
      if (arcPts.length >= 2) {
        const arcPath = [
          `M ${mapX(arcPts[0].x).toFixed(2)} ${mapYDown(arcPts[0].y).toFixed(2)}`,
          ...arcPts
            .slice(1)
            .map((v) => `L ${mapX(v.x).toFixed(2)} ${mapYDown(v.y).toFixed(2)}`),
        ].join(' ');
        pdfPage.drawSvgPath(arcPath, {
          x: 0,
          y: pdfHeight,
          borderColor: color,
          borderWidth: baseSize,
          borderOpacity: opacity,
          borderDashArray: dashArray,
          borderLineCap: LineCapStyle.Round,
        });
      }
      return;
    }

    if (kind === 'ellipse' && sp.length === 2) {
      const minX = Math.min(sp[0].x, sp[1].x);
      const maxX = Math.max(sp[0].x, sp[1].x);
      const minY = Math.min(sp[0].y, sp[1].y);
      const maxY = Math.max(sp[0].y, sp[1].y);
      pdfPage.drawEllipse({
        x: mapX((minX + maxX) / 2),
        y: mapYUp((minY + maxY) / 2),
        xScale: Math.max(1, (maxX - minX) / (2 * fitScale)),
        yScale: Math.max(1, (maxY - minY) / (2 * fitScale)),
        borderColor: color,
        borderWidth: baseSize,
        borderOpacity: opacity,
        borderDashArray: dashArray,
      });
      return;
    }

    let polyVerts: { x: number; y: number }[] = [];
    if (kind === 'polygon' && sp.length >= 3) {
      polyVerts = sp;
    } else if (kind === 'triangle') {
      const p0 = sp[0];
      const p1 = sp[1];
      const p2 = sp[2] || { x: (p0.x + p1.x) / 2, y: p0.y - 60 };
      polyVerts = [p0, p1, p2];
    } else if ((kind === 'rectangle' || kind === 'diamond') && sp.length === 4) {
      polyVerts = sp;
    } else if (kind === 'ellipse' && sp.length > 4) {
      polyVerts = sp;
    } else {
      const minX = Math.min(sp[0].x, sp[1].x);
      const maxX = Math.max(sp[0].x, sp[1].x);
      const minY = Math.min(sp[0].y, sp[1].y);
      const maxY = Math.max(sp[0].y, sp[1].y);
      if (kind === 'diamond') {
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        polyVerts = [
          { x: cx, y: minY },
          { x: maxX, y: cy },
          { x: cx, y: maxY },
          { x: minX, y: cy },
        ];
      } else {
        polyVerts = [
          { x: minX, y: minY },
          { x: maxX, y: minY },
          { x: maxX, y: maxY },
          { x: minX, y: maxY },
        ];
      }
    }

    if (polyVerts.length >= 2) {
      const shapePath = [
        `M ${mapX(polyVerts[0].x).toFixed(2)} ${mapYDown(polyVerts[0].y).toFixed(2)}`,
        ...polyVerts
          .slice(1)
          .map((v) => `L ${mapX(v.x).toFixed(2)} ${mapYDown(v.y).toFixed(2)}`),
        'Z',
      ].join(' ');
      pdfPage.drawSvgPath(shapePath, {
        x: 0,
        y: pdfHeight,
        borderColor: color,
        borderWidth: baseSize,
        borderOpacity: opacity,
        borderDashArray: dashArray,
        borderLineCap: LineCapStyle.Round,
      });
      return;
    }
  }

  // 2. Pluma estilografica solida: contorno vectorial SVG sin doble regularizacion de Taubin
  if (
    stroke.tool === 'pen' &&
    stroke.penVariant !== 'ballpoint' &&
    lineStyle === 'solid' &&
    pts.length >= 2
  ) {
    const recorder = new SvgPathRecorder(mapX, mapYDown);
    buildFountainPenPath(
      pts,
      rawSizePx,
      stroke.tipSharpness ?? 50,
      stroke.pressureSensitivity ?? 50,
      stroke.stabilization ?? 0,
      {
        initialArcLength: stroke.initialArcLength ?? 0,
        skipExitTaper: Boolean(stroke.skipExitTaper),
        preStabilized: Boolean(stroke.preStabilized),
        preRegularized: Boolean(stroke.preRegularized),
        useHardwarePressure: Boolean(stroke.useHardwarePressure),
        velocityResponse: stroke.velocityResponse,
        targetPath: recorder,
      }
    );
    const svgPath = recorder.toSvgString();
    if (svgPath) {
      pdfPage.drawSvgPath(svgPath, {
        x: 0,
        y: pdfHeight,
        color,
        opacity,
      });
      return;
    }
  }

  // 3. Punto unico
  if (pts.length === 1) {
    pdfPage.drawCircle({
      x: mapX(pts[0].x),
      y: mapYUp(pts[0].y),
      size: Math.max(0.5, baseSize / 2),
      color,
      opacity,
    });
    return;
  }

  // 4. Boligrafo, trazos discontinuos/punteados, marcador, cinta de estudio y poligonos
  const stab = stroke.preStabilized ? 0 : (stroke.stabilization ?? 0);
  const smoothPts =
    !stroke.preRegularized && stroke.tool !== 'shape' && pts.length >= 3
      ? regularizeStrokePoints(pts, stab)
      : pts;

  const buildSmoothSvgPath = (offsetY = 0) => {
    const parts: string[] = [
      `M ${mapX(smoothPts[0].x).toFixed(2)} ${mapYDown(smoothPts[0].y + offsetY).toFixed(2)}`,
    ];
    if (stroke.tool !== 'shape' && smoothPts.length >= 3) {
      for (let i = 1; i < smoothPts.length - 1; i++) {
        const midX = (smoothPts[i].x + smoothPts[i + 1].x) / 2;
        const midY = (smoothPts[i].y + smoothPts[i + 1].y) / 2 + offsetY;
        parts.push(
          `Q ${mapX(smoothPts[i].x).toFixed(2)} ${mapYDown(smoothPts[i].y + offsetY).toFixed(2)} ${mapX(midX).toFixed(2)} ${mapYDown(midY).toFixed(2)}`
        );
      }
      const last = smoothPts[smoothPts.length - 1];
      parts.push(`L ${mapX(last.x).toFixed(2)} ${mapYDown(last.y + offsetY).toFixed(2)}`);
    } else {
      for (let i = 1; i < smoothPts.length; i++) {
        parts.push(
          `L ${mapX(smoothPts[i].x).toFixed(2)} ${mapYDown(smoothPts[i].y + offsetY).toFixed(2)}`
        );
      }
      if (stroke.tool === 'shape') {
        parts.push('Z');
      }
    }
    return parts.join(' ');
  };

  if (stroke.isStudyTape || (isHighlighter && stroke.highlighterTip === 'chisel' && lineStyle === 'solid')) {
    const polys = buildChiselRibbonPolygons(smoothPts, rawSizePx);
    const toChiselSvg = (offsetY = 0) =>
      polys
        .filter((poly) => poly.length >= 3)
        .map(
          (poly) =>
            `M ${mapX(poly[0].x).toFixed(2)} ${mapYDown(poly[0].y + offsetY).toFixed(2)} ` +
            poly
              .slice(1)
              .map((p) => `L ${mapX(p.x).toFixed(2)} ${mapYDown(p.y + offsetY).toFixed(2)}`)
              .join(' ') +
            ' Z'
        )
        .join(' ');
    if (stroke.isStudyTape) {
      const shadowY = Math.max(2.5, rawSizePx * 0.14);
      const shadowSvg = toChiselSvg(shadowY);
      if (shadowSvg) {
        pdfPage.drawSvgPath(shadowSvg, {
          x: 0,
          y: pdfHeight,
          color: rgb(0, 0, 0),
          opacity: opacity * 0.22,
        });
      }
    }
    const mainSvg = toChiselSvg(0);
    if (mainSvg) {
      pdfPage.drawSvgPath(mainSvg, {
        x: 0,
        y: pdfHeight,
        color,
        opacity,
      });
    }
    return;
  }

  pdfPage.drawSvgPath(buildSmoothSvgPath(0), {
    x: 0,
    y: pdfHeight,
    borderColor: color,
    borderWidth: baseSize,
    borderOpacity: opacity,
    borderDashArray: dashArray,
    borderLineCap: LineCapStyle.Round,
  });
}

function sanitizeWinAnsiText(text: string): string {
  return text.replace(/\u2022/g, '*').replace(/[^\x20-\xFF]/g, '?');
}

function wrapPdfLibParagraph(
  font: PDFFont,
  paragraph: string,
  fontSize: number,
  maxWidth: number
): string[] {
  const safePara = sanitizeWinAnsiText(paragraph);
  if (!safePara) return [''];

  const measure = (str: string): number => {
    if (!str) return 0;
    try {
      return font.widthOfTextAtSize(str, fontSize);
    } catch {
      return str.length * fontSize * 0.55;
    }
  };

  if (measure(safePara) <= maxWidth) return [safePara];

  const tokens = safePara.split(/(\s+)/);
  const lines: string[] = [];
  let currentLine = '';

  for (const token of tokens) {
    if (!token) continue;
    const candidate = currentLine + token;
    if (measure(candidate) <= maxWidth) {
      currentLine = candidate;
    } else if (currentLine.length === 0) {
      let chunk = '';
      for (const ch of token) {
        if (chunk && measure(chunk + ch) > maxWidth) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      currentLine = chunk;
    } else {
      lines.push(currentLine.trimEnd());
      const trimmedToken = token.trimStart();
      if (trimmedToken && measure(trimmedToken) > maxWidth) {
        let chunk = '';
        for (const ch of trimmedToken) {
          if (chunk && measure(chunk + ch) > maxWidth) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        currentLine = chunk;
      } else {
        currentLine = trimmedToken;
      }
    }
  }

  if (currentLine.length > 0 || lines.length === 0) {
    lines.push(currentLine);
  }
  return lines;
}

function resolveStandardFontName(tb: PageTextBox): StandardFonts {
  const isSerif = /serif/i.test(tb.fontFamily || '');
  const isMono = /mono|courier/i.test(tb.fontFamily || '');
  const bold = Boolean(tb.bold);
  const italic = Boolean(tb.italic);

  if (isSerif) {
    if (bold && italic) return StandardFonts.TimesRomanBoldItalic;
    if (bold) return StandardFonts.TimesRomanBold;
    if (italic) return StandardFonts.TimesRomanItalic;
    return StandardFonts.TimesRoman;
  }
  if (isMono) {
    if (bold && italic) return StandardFonts.CourierBoldOblique;
    if (bold) return StandardFonts.CourierBold;
    if (italic) return StandardFonts.CourierOblique;
    return StandardFonts.Courier;
  }
  if (bold && italic) return StandardFonts.HelveticaBoldOblique;
  if (bold) return StandardFonts.HelveticaBold;
  if (italic) return StandardFonts.HelveticaOblique;
  return StandardFonts.Helvetica;
}

/**
 * Exporta un cuaderno importado desde PDF combinando las paginas vectoriales
 * originales (`sourcePdfBytes`) con `pdf-lib` y estampando encima trazos
 * vectoriales, imagenes (PNG/JPEG/WebP) y cuadros de texto con word-wrap.
 */
export async function buildNativeVectorPdfBytes(
  pages: NotebookPage[],
  pageWidth: number,
  pageHeight: number,
  sourcePdfBytes?: Uint8Array | null,
  onProgress?: (current: number, total: number) => void
): Promise<Uint8Array> {
  const srcPdf =
    sourcePdfBytes && sourcePdfBytes.byteLength > 0
      ? await PDFDocument.load(sourcePdfBytes, { ignoreEncryption: true })
      : null;
  const outPdf = await PDFDocument.create();
  const embeddedFonts = new Map<StandardFonts, PDFFont>();

  const getFont = async (tb: PageTextBox): Promise<PDFFont> => {
    const stdName = resolveStandardFontName(tb);
    const existing = embeddedFonts.get(stdName);
    if (existing) return existing;
    const loaded = await outPdf.embedFont(stdName);
    embeddedFonts.set(stdName, loaded);
    return loaded;
  };

  const adapter = getStorageAdapter();
  const geoLabelState =
    typeof localStorage !== 'undefined' ? loadGeometryToolState() : null;
  let labelFont: PDFFont | null = null;
  if (geoLabelState?.showShapeLabels) {
    labelFont = await outPdf.embedFont(StandardFonts.Helvetica);
  }

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const dims = resolvePageDimensions(page);
    const targetPageW = page.pageWidth ? dims.width : pageWidth;
    const targetPageH = page.pageHeight ? dims.height : pageHeight;
    let pdfPage: PDFPage;
    let fitScale = 1;
    let offX = 0;
    let offY = 0;

    if (
      srcPdf &&
      page.pdfPageNumber &&
      page.pdfPageNumber >= 1 &&
      page.pdfPageNumber <= srcPdf.getPageCount()
    ) {
      const [copied] = await outPdf.copyPages(srcPdf, [page.pdfPageNumber - 1]);
      outPdf.addPage(copied);
      pdfPage = copied;
      const { width: pw, height: ph } = pdfPage.getSize();
      fitScale = Math.min(targetPageW / pw, targetPageH / ph);
      offX = (targetPageW - pw * fitScale) / 2;
      offY = (targetPageH - ph * fitScale) / 2;
    } else {
      pdfPage = outPdf.addPage([targetPageW, targetPageH]);
      let drewRasterBg = false;
      try {
        let rawBg: { bytes: Uint8Array; mimeType: string } | null = null;
        if (page.pdfBackgroundAssetId) {
          rawBg = await adapter.getAsset(page.pdfBackgroundAssetId);
        }
        if (!rawBg && page.pdfBackground && page.pdfBackground.startsWith('data:')) {
          rawBg = dataUrlToBytes(page.pdfBackground);
        }
        if (rawBg) {
          const converted = await transcodeToPngBytesIfNeeded(rawBg.bytes, rawBg.mimeType);
          if (converted) {
            const embeddedBg =
              converted.format === 'png'
                ? await outPdf.embedPng(converted.bytes)
                : await outPdf.embedJpg(converted.bytes);
            pdfPage.drawImage(embeddedBg, {
              x: 0,
              y: 0,
              width: targetPageW,
              height: targetPageH,
            });
            drewRasterBg = true;
          }
        }
      } catch {}
      if (!drewRasterBg) {
        drawPaperTemplatePdfLib(pdfPage, targetPageW, targetPageH, page.template, page.paperColor);
      }
    }

    const { height: pdfHeight } = pdfPage.getSize();

    // 1. Imagenes insertadas (incluyendo soporte para image/webp)
    if (page.images && page.images.length > 0) {
      for (const item of page.images) {
        try {
          let rawAsset: { bytes: Uint8Array; mimeType: string } | null = null;
          if (item.assetId) {
            rawAsset = await adapter.getAsset(item.assetId);
          }
          if (!rawAsset && item.dataUrl && item.dataUrl.startsWith('data:')) {
            rawAsset = dataUrlToBytes(item.dataUrl);
          }
          if (!rawAsset) continue;

          const converted = await transcodeToPngBytesIfNeeded(rawAsset.bytes, rawAsset.mimeType);
          if (!converted) continue;

          const embedded =
            converted.format === 'png'
              ? await outPdf.embedPng(converted.bytes)
              : await outPdf.embedJpg(converted.bytes);

          const w = item.width / fitScale;
          const h = item.height / fitScale;
          const cx = (item.x + item.width / 2 - offX) / fitScale;
          const cy = pdfHeight - (item.y + item.height / 2 - offY) / fitScale;
          const angleDeg = -(item.rotation || 0);
          const rad = (angleDeg * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const drawX = cx - (w / 2) * cos + (h / 2) * sin;
          const drawY = cy - (w / 2) * sin - (h / 2) * cos;

          pdfPage.drawImage(embedded, {
            x: drawX,
            y: drawY,
            width: w,
            height: h,
            rotate: degrees(angleDeg),
          });
        } catch {}
      }
    }

    // 2. Trazos vectoriales (fondo/marcadores primero, frente despues; Cinta de Estudio encima del texto)
    const strokes = page.strokes || [];
    for (const st of strokes) {
      if (!st.isStudyTape && isBackgroundLayerStroke(st)) {
        drawStrokeOnPdfLibPage(
          pdfPage,
          st,
          fitScale,
          offX,
          offY,
          pdfHeight,
          targetPageW,
          targetPageH,
          page.paperColor
        );
      }
    }
    for (const st of strokes) {
      if (!st.isStudyTape && !isBackgroundLayerStroke(st)) {
        drawStrokeOnPdfLibPage(
          pdfPage,
          st,
          fitScale,
          offX,
          offY,
          pdfHeight,
          targetPageW,
          targetPageH,
          page.paperColor
        );
      }
    }

    // 2b. Etiquetas discretas de medidas sobre figuras geometricas (si la opcion esta activada)
    if (geoLabelState?.showShapeLabels && labelFont && strokes.length > 0) {
      const darkPaper = isPaperColorDark(
        page.paperColor,
        Boolean(page.pdfBackground || page.pdfBackgroundAssetId || srcPdf)
      );
      const labelColor = darkPaper ? rgb(0.89, 0.91, 0.94) : rgb(0.12, 0.16, 0.23);
      const labelFontSize = Math.max(6.5, 9.5 / fitScale);
      for (const st of strokes) {
        if (st.tool !== 'shape' || st.isStudyTape) continue;
        const labels = computeShapeDimensionLabels(st, geoLabelState, dims);
        for (const lbl of labels) {
          let tw = lbl.text.length * labelFontSize * 0.55;
          try {
            tw = labelFont.widthOfTextAtSize(lbl.text, labelFontSize);
          } catch {}
          const th = labelFontSize * 0.72;
          const pdfDeg = -(lbl.angleRad * 180) / Math.PI;
          const cosA = Math.cos(-lbl.angleRad);
          const sinA = Math.sin(-lbl.angleRad);
          const cx = (lbl.x - offX) / fitScale;
          const cy = pdfHeight - (lbl.y - offY) / fitScale;
          const drawX = cx - (tw / 2) * cosA + (th / 2) * sinA;
          const drawY = cy - (tw / 2) * sinA - (th / 2) * cosA;
          try {
            pdfPage.drawText(lbl.text, {
              x: drawX,
              y: drawY,
              size: labelFontSize,
              font: labelFont,
              color: labelColor,
              opacity: lbl.isGuide ? 0.48 : 0.66,
              ...(Math.abs(pdfDeg) > 0.1 ? { rotate: degrees(pdfDeg) } : {}),
            });
          } catch {}
        }
      }
    }

    // 3. Cuadros de texto seleccionable con word-wrap, alineacion, cursiva/negrita y subrayado
    if (page.textBoxes && page.textBoxes.length > 0) {
      for (const tb of page.textBoxes) {
        if (!tb.text || !tb.text.trim()) continue;
        const font = await getFont(tb);
        const rawFontSize = tb.fontSize || 24;
        const fontSize = rawFontSize / fitScale;
        const color = parseHexToUnitRgb(tb.color || '#000000', [0, 0, 0]);
        const boxW = Math.max(88, tb.width || 110);
        const boxH = Math.max(76, tb.height || 86);
        const pad = 8;
        const maxLineW = Math.max(24, boxW - pad * 2) / fitScale;
        const lineHeight = (rawFontSize * 1.32) / fitScale;
        const align = tb.alignment || 'left';
        const rotDeg = -(tb.rotation || 0);
        const rotRad = (rotDeg * Math.PI) / 180;
        const cosR = Math.cos(rotRad);
        const sinR = Math.sin(rotRad);
        const centerPdfX = (tb.x + boxW / 2 - offX) / fitScale;
        const centerPdfY = pdfHeight - (tb.y + boxH / 2 - offY) / fitScale;
        const mapRotatedPdfPt = (px: number, py: number) => {
          if (!rotDeg) return { x: px, y: py };
          const dx = px - centerPdfX;
          const dy = py - centerPdfY;
          return {
            x: centerPdfX + dx * cosR - dy * sinR,
            y: centerPdfY + dx * sinR + dy * cosR,
          };
        };

        const wrappedLines: string[] = [];
        for (const para of tb.text.split(/\r?\n/)) {
          wrappedLines.push(...wrapPdfLibParagraph(font, para, fontSize, maxLineW));
        }

        let cursorY = pdfHeight - (tb.y + pad + rawFontSize * 0.85 - offY) / fitScale;

        for (const line of wrappedLines) {
          let lineW = 0;
          try {
            lineW = line ? font.widthOfTextAtSize(line, fontSize) : 0;
          } catch {
            lineW = line.length * fontSize * 0.55;
          }

          let xPos = (tb.x + pad - offX) / fitScale;
          if (align === 'center') {
            xPos = (tb.x + boxW / 2 - offX) / fitScale - lineW / 2;
          } else if (align === 'right') {
            xPos = (tb.x + boxW - pad - offX) / fitScale - lineW;
          }

          if (line) {
            const mappedStart = mapRotatedPdfPt(xPos, cursorY);
            pdfPage.drawText(line, {
              x: mappedStart.x,
              y: mappedStart.y,
              size: fontSize,
              font,
              color,
              ...(rotDeg ? { rotate: degrees(rotDeg) } : {}),
            });
            if (tb.underline && line.trim().length > 0) {
              const underlineY = cursorY - fontSize * 0.14;
              const u1 = mapRotatedPdfPt(xPos, underlineY);
              const u2 = mapRotatedPdfPt(xPos + lineW, underlineY);
              pdfPage.drawLine({
                start: u1,
                end: u2,
                thickness: Math.max(0.6, fontSize * 0.06),
                color,
              });
            }
          }
          cursorY -= lineHeight;
        }
      }
    }

    // 4. Cintas de Estudio por encima de los cuadros de texto (paridad WYSIWYG con el editor)
    for (const st of strokes) {
      if (st.isStudyTape) {
        drawStrokeOnPdfLibPage(
          pdfPage,
          st,
          fitScale,
          offX,
          offY,
          pdfHeight,
          targetPageW,
          targetPageH,
          page.paperColor
        );
      }
    }

    if (onProgress) onProgress(i + 1, pages.length);
    await new Promise((r) => setTimeout(r, 0));
  }

  return outPdf.save();
}

/**
 * Exporta todas las paginas rasterizadas (composicion completa 3x) dentro de un documento PDF con pdf-lib.
 */
export async function buildRasterPdfBytes(
  pages: NotebookPage[],
  pageWidth: number,
  pageHeight: number,
  onProgress?: (current: number, total: number) => void
): Promise<Uint8Array> {
  const outPdf = await PDFDocument.create();

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const dims = resolvePageDimensions(page);
    const targetPageW = page.pageWidth ? dims.width : pageWidth;
    const targetPageH = page.pageHeight ? dims.height : pageHeight;
    const canvas = await renderPageCompositeToCanvas(page, targetPageW, targetPageH, 3.0);
    const hasRasterMedia = Boolean(
      page.pdfBackground || page.pdfBackgroundAssetId || (page.images && page.images.length > 0)
    );
    const encoded = await encodeCanvasToBytes(
      canvas,
      hasRasterMedia ? 'image/jpeg' : 'image/png',
      hasRasterMedia ? 0.95 : 1.0
    );
    canvas.width = 0;
    canvas.height = 0;

    const embedded =
      encoded.mimeType === 'image/jpeg'
        ? await outPdf.embedJpg(encoded.bytes)
        : await outPdf.embedPng(encoded.bytes);
    const pdfPage = outPdf.addPage([targetPageW, targetPageH]);
    pdfPage.drawImage(embedded, {
      x: 0,
      y: 0,
      width: targetPageW,
      height: targetPageH,
    });

    if (onProgress) {
      onProgress(i + 1, pages.length);
    }
    await new Promise((r) => setTimeout(r, 0));
  }

  return outPdf.save();
}
