import type { InkStroke } from '../../types/tintel';
import type { GeometryToolState } from './geometryToolState';
import {
  formatUnitValue,
  type GeometryUnitConfig,
  type PageUnitDimensions,
} from './geometryUnits';
import { arcSweepAngle, normalizeAngle } from './geometryMath';
import { resolvePaperBackgroundHex } from '../../engine/paperEngine';

export interface ShapeDimensionLabel {
  text: string;
  x: number;
  y: number;
  angleRad: number;
  isGuide?: boolean;
}

function readableAngle(dx: number, dy: number): number {
  let ang = Math.atan2(dy, dx);
  if (ang > Math.PI / 2) ang -= Math.PI;
  if (ang <= -Math.PI / 2) ang += Math.PI;
  return ang;
}

function makeEdgeLabel(
  a: { x: number; y: number },
  b: { x: number; y: number },
  outwardSignX: number,
  outwardSignY: number,
  offset: number,
  config: GeometryUnitConfig,
  pageDims: PageUnitDimensions | undefined,
  isGuide: boolean,
  prefix = ''
): ShapeDimensionLabel | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (!Number.isFinite(len) || len < 14) return null;

  let nx = -dy / len;
  let ny = dx / len;
  // Si tenemos referencia hacia afuera, orientar la normal hacia afuera; en segmentos aislados preferir hacia arriba
  if (outwardSignX !== 0 || outwardSignY !== 0) {
    if (nx * outwardSignX + ny * outwardSignY < 0) {
      nx = -nx;
      ny = -ny;
    }
  } else if (ny > 0 || (Math.abs(ny) < 1e-4 && nx > 0)) {
    nx = -nx;
    ny = -ny;
  }

  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  return {
    text: `${prefix}${formatUnitValue(len, config, pageDims)}`,
    x: mx + nx * offset,
    y: my + ny * offset,
    angleRad: readableAngle(dx, dy),
    isGuide,
  };
}

/**
 * Calcula las cotas geometricas legibles (ASCII seguro para Canvas y PDF) de una figura.
 */
export function computeShapeDimensionLabels(
  stroke: InkStroke,
  config: GeometryUnitConfig,
  pageDims?: PageUnitDimensions
): ShapeDimensionLabel[] {
  if (
    stroke.tool !== 'shape' ||
    stroke.isStudyTape ||
    !stroke.shapeKind ||
    !stroke.shapePoints ||
    stroke.shapePoints.length === 0
  ) {
    return [];
  }

  const kind = stroke.shapeKind;
  const pts = stroke.shapePoints;
  const isGuide = Boolean(stroke.isConstructionGuide);

  if (kind === 'point' || kind === 'infinite-line' || kind === 'ray') {
    return [];
  }

  if ((kind === 'line' || kind === 'arrow') && pts.length >= 2) {
    const lbl = makeEdgeLabel(pts[0], pts[1], 0, 0, 9, config, pageDims, isGuide);
    return lbl ? [lbl] : [];
  }

  if (kind === 'ellipse' && pts.length >= 2) {
    if (pts.length > 4) {
      let cx = 0;
      let cy = 0;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of pts) {
        cx += p.x;
        cy += p.y;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      cx /= pts.length;
      cy /= pts.length;
      let maxR = 0;
      let minR = Infinity;
      for (const p of pts) {
        const d = Math.hypot(p.x - cx, p.y - cy);
        if (d > maxR) maxR = d;
        if (d < minR) minR = d;
      }
      if (maxR < 10) return [];
      const yPos = minY - 9 < 8 ? maxY + 10 : minY - 9;
      return [
        {
          text: `Rx ${formatUnitValue(maxR, config, pageDims)} / Ry ${formatUnitValue(minR, config, pageDims)}`,
          x: cx,
          y: yPos,
          angleRad: 0,
          isGuide,
        },
      ];
    }

    const minX = Math.min(pts[0].x, pts[1].x);
    const maxX = Math.max(pts[0].x, pts[1].x);
    const minY = Math.min(pts[0].y, pts[1].y);
    const maxY = Math.max(pts[0].y, pts[1].y);
    const rx = (maxX - minX) / 2;
    const ry = (maxY - minY) / 2;
    const maxR = Math.max(rx, ry);
    if (maxR < 10) return [];
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const isCircle = Math.abs(rx - ry) <= Math.max(1.5, maxR * 0.04);
    const yPos = cy - ry - 9 < 8 ? cy + ry + 10 : cy - ry - 9;
    if (isCircle) {
      return [
        {
          text: `R ${formatUnitValue((rx + ry) / 2, config, pageDims)}`,
          x: cx,
          y: yPos,
          angleRad: 0,
          isGuide,
        },
      ];
    }
    return [
      {
        text: `Rx ${formatUnitValue(rx, config, pageDims)} / Ry ${formatUnitValue(ry, config, pageDims)}`,
        x: cx,
        y: yPos,
        angleRad: 0,
        isGuide,
      },
    ];
  }

  if (kind === 'arc' && pts.length >= 3) {
    const center = pts[0];
    const startPt = pts[1];
    const endPt = pts[2];
    const r = Math.hypot(startPt.x - center.x, startPt.y - center.y);
    if (r < 10) return [];
    const startA = normalizeAngle(Math.atan2(startPt.y - center.y, startPt.x - center.x));
    const endA = normalizeAngle(Math.atan2(endPt.y - center.y, endPt.x - center.x));
    const sweep = arcSweepAngle(startA, endA);
    const midA = startA + sweep / 2;
    return [
      {
        text: `R ${formatUnitValue(r, config, pageDims)}`,
        x: center.x + Math.cos(midA) * (r + 10),
        y: center.y + Math.sin(midA) * (r + 10),
        angleRad: 0,
        isGuide,
      },
    ];
  }

  if (kind === 'rectangle' && pts.length >= 2) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = maxX - minX;
    const h = maxY - minY;
    const labels: ShapeDimensionLabel[] = [];
    if (w >= 16) {
      labels.push({
        text: formatUnitValue(w, config, pageDims),
        x: (minX + maxX) / 2,
        y: minY - 8 < 8 ? maxY + 9 : minY - 8,
        angleRad: 0,
        isGuide,
      });
    }
    if (h >= 16) {
      labels.push({
        text: formatUnitValue(h, config, pageDims),
        x: maxX + 9,
        y: (minY + maxY) / 2,
        angleRad: -Math.PI / 2,
        isGuide,
      });
    }
    return labels;
  }

  if ((kind === 'triangle' || kind === 'diamond' || kind === 'polygon') && pts.length >= 3) {
    const verts =
      kind === 'diamond' && pts.length === 2
        ? [
            { x: (pts[0].x + pts[1].x) / 2, y: pts[0].y },
            { x: pts[1].x, y: (pts[0].y + pts[1].y) / 2 },
            { x: (pts[0].x + pts[1].x) / 2, y: pts[1].y },
            { x: pts[0].x, y: (pts[0].y + pts[1].y) / 2 },
          ]
        : pts;
    if (verts.length < 3) return [];

    let cx = 0;
    let cy = 0;
    for (const v of verts) {
      cx += v.x;
      cy += v.y;
    }
    cx /= verts.length;
    cy /= verts.length;

    const edgeLengths: number[] = [];
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      edgeLengths.push(Math.hypot(b.x - a.x, b.y - a.y));
    }

    if (kind === 'polygon' && verts.length >= 4) {
      const maxLen = Math.max(...edgeLengths);
      const minLen = Math.min(...edgeLengths);
      if (maxLen > 0 && (maxLen - minLen) / maxLen < 0.02) {
        // Poligono regular: mostrar una sola cota limpia en la arista superior
        let bestIdx = 0;
        let bestMidY = Infinity;
        for (let i = 0; i < verts.length; i++) {
          const a = verts[i];
          const b = verts[(i + 1) % verts.length];
          const midY = (a.y + b.y) / 2;
          if (midY < bestMidY) {
            bestMidY = midY;
            bestIdx = i;
          }
        }
        const a = verts[bestIdx];
        const b = verts[(bestIdx + 1) % verts.length];
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const lbl = makeEdgeLabel(
          a,
          b,
          mx - cx,
          my - cy,
          9,
          config,
          pageDims,
          isGuide,
          'L '
        );
        return lbl ? [lbl] : [];
      }
    }

    const labels: ShapeDimensionLabel[] = [];
    for (let i = 0; i < verts.length; i++) {
      if (edgeLengths[i] < 18) continue;
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const lbl = makeEdgeLabel(a, b, mx - cx, my - cy, 9, config, pageDims, isGuide);
      if (lbl) labels.push(lbl);
    }
    return labels;
  }

  return [];
}

/**
 * Dibuja discretamente las etiquetas de medidas sobre las figuras geometricas en un canvas 2D.
 */
export function renderGeometryDimensionLabelsCanvas(
  ctx: CanvasRenderingContext2D,
  strokes: InkStroke[],
  geoState: Pick<
    GeometryToolState,
    | 'showShapeLabels'
    | 'measurementUnit'
    | 'scaleMode'
    | 'scaleDenominator'
    | 'unitsPerGridCell'
  >,
  pageDims?: PageUnitDimensions,
  options?: { paperIsDark?: boolean; paperColor?: string }
): void {
  if (!geoState.showShapeLabels || !strokes || strokes.length === 0) return;

  const paperIsDark = Boolean(options?.paperIsDark);
  const haloColor = options?.paperColor
    ? resolvePaperBackgroundHex(options.paperColor)
    : paperIsDark
    ? '#18181b'
    : '#ffffff';
  const textColor = paperIsDark ? 'rgba(226, 232, 240, 0.72)' : 'rgba(30, 41, 59, 0.66)';
  const guideTextColor = paperIsDark ? 'rgba(226, 232, 240, 0.50)' : 'rgba(30, 41, 59, 0.46)';

  ctx.save();
  ctx.font = '500 9.5px "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  for (const st of strokes) {
    if (st.tool !== 'shape' || st.isStudyTape) continue;
    const labels = computeShapeDimensionLabels(st, geoState, pageDims);
    for (const lbl of labels) {
      ctx.save();
      ctx.translate(lbl.x, lbl.y);
      if (Math.abs(lbl.angleRad) > 1e-3) {
        ctx.rotate(lbl.angleRad);
      }
      ctx.strokeStyle = haloColor;
      ctx.lineWidth = 2.6;
      ctx.strokeText(lbl.text, 0, 0);
      ctx.fillStyle = lbl.isGuide ? guideTextColor : textColor;
      ctx.fillText(lbl.text, 0, 0);
      ctx.restore();
    }
  }

  ctx.restore();
}
