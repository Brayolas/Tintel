import type { InkPoint, InkStroke } from '../../types/tintel';
import type { EraserTargetFilter } from './eraserTypes';

function computeBBox(points: { x: number; y: number }[], padding = 8) {
  if (points.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return {
    minX: minX - padding,
    minY: minY - padding,
    maxX: maxX + padding,
    maxY: maxY + padding,
  };
}

/**
 * Distancia mínima desde un punto P a un segmento AB
 */
function pointToSegmentDist(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  if (l2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * (b.x - a.x)), p.y - (a.y + t * (b.y - a.y)));
}

/**
 * Determina si dos segmentos (A-B y C-D) se cruzan geométricamente (intersección propia en X)
 */
function segmentsProperlyIntersect(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
  d: { x: number; y: number }
): boolean {
  const cross = (
    o: { x: number; y: number },
    p: { x: number; y: number },
    q: { x: number; y: number }
  ) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);

  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);

  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * Comprueba si dos segmentos (A-B y C-D) se intersecan o se acercan a menos de `threshold`
 */
function segmentsWithinDistance(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
  d: { x: number; y: number },
  threshold: number
): boolean {
  if (segmentsProperlyIntersect(a, b, c, d)) return true;
  if (pointToSegmentDist(a, c, d) <= threshold) return true;
  if (pointToSegmentDist(b, c, d) <= threshold) return true;
  if (pointToSegmentDist(c, a, b) <= threshold) return true;
  if (pointToSegmentDist(d, a, b) <= threshold) return true;
  return false;
}

export interface EraseOptions {
  /** Si es true, solo borra trazos con tool === 'highlighter' (legado) */
  highlighterOnly?: boolean;
  /** Filtro selectivo: 'all' | 'pen' | 'highlighter' | 'tape' */
  targetFilter?: EraserTargetFilter;
}

function shouldEraseStroke(st: InkStroke, filter: EraserTargetFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'highlighter') return st.tool === 'highlighter' && !st.isStudyTape;
  if (filter === 'pen') return st.tool === 'pen' || st.tool === 'shape';
  if (filter === 'tape') return Boolean(st.isStudyTape);
  return true;
}

export interface EraseBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function mergeBBox(acc: EraseBBox | null, next: EraseBBox): EraseBBox {
  if (!acc) return { ...next };
  return {
    minX: Math.min(acc.minX, next.minX),
    minY: Math.min(acc.minY, next.minY),
    maxX: Math.max(acc.maxX, next.maxX),
    maxY: Math.max(acc.maxY, next.maxY),
  };
}

/**
 * Modo 1: Borrador De Trazos (Elimina el trazo completo al tocarlo)
 */
export function eraseWholeStrokes(
  strokes: InkStroke[],
  fromPt: { x: number; y: number },
  toPt: { x: number; y: number },
  eraserRadius: number,
  options?: EraseOptions
): { nextStrokes: InkStroke[]; changed: boolean; affectedBBox: EraseBBox | null } {
  let changed = false;
  let affectedBBox: EraseBBox | null = null;
  const filter: EraserTargetFilter =
    options?.targetFilter ?? (options?.highlighterOnly ? 'highlighter' : 'all');
  const sweepMinX = Math.min(fromPt.x, toPt.x) - eraserRadius;
  const sweepMaxX = Math.max(fromPt.x, toPt.x) + eraserRadius;
  const sweepMinY = Math.min(fromPt.y, toPt.y) - eraserRadius;
  const sweepMaxY = Math.max(fromPt.y, toPt.y) + eraserRadius;

  const nextStrokes = strokes.filter((st) => {
    if (!shouldEraseStroke(st, filter)) {
      return true;
    }
    const pts = st.points || [];
    if (pts.length === 0) return false;

    const bbox = st.bbox || computeBBox(pts, st.size || 4);
    const pad = (st.size || 4) / 2;
    if (
      bbox.maxX + pad < sweepMinX ||
      bbox.minX - pad > sweepMaxX ||
      bbox.maxY + pad < sweepMinY ||
      bbox.minY - pad > sweepMaxY
    ) {
      return true;
    }

    const hitRadius = eraserRadius + (st.size || 2) * 0.45;
    if (pts.length === 1) {
      if (pointToSegmentDist(pts[0], fromPt, toPt) <= hitRadius) {
        changed = true;
        affectedBBox = mergeBBox(affectedBBox, {
          minX: bbox.minX - pad - 4,
          minY: bbox.minY - pad - 4,
          maxX: bbox.maxX + pad + 4,
          maxY: bbox.maxY + pad + 4,
        });
        return false;
      }
      return true;
    }

    for (let i = 0; i < pts.length - 1; i++) {
      if (segmentsWithinDistance(fromPt, toPt, pts[i], pts[i + 1], hitRadius)) {
        changed = true;
        affectedBBox = mergeBBox(affectedBBox, {
          minX: bbox.minX - pad - 4,
          minY: bbox.minY - pad - 4,
          maxX: bbox.maxX + pad + 4,
          maxY: bbox.maxY + pad + 4,
        });
        return false;
      }
    }

    return true;
  });

  return { nextStrokes, changed, affectedBBox };
}

/**
 * Modo 2: Borrador Estándar (Borrado parcial/preciso que divide los trazos exactamente por donde pasa la goma)
 */
export function eraseStandardPartial(
  strokes: InkStroke[],
  fromPt: { x: number; y: number },
  toPt: { x: number; y: number },
  eraserRadius: number,
  options?: EraseOptions
): { nextStrokes: InkStroke[]; changed: boolean; affectedBBox: EraseBBox | null } {
  let changed = false;
  let affectedBBox: EraseBBox | null = null;
  const filter: EraserTargetFilter =
    options?.targetFilter ?? (options?.highlighterOnly ? 'highlighter' : 'all');
  const result: InkStroke[] = [];

  const sweepMinX = Math.min(fromPt.x, toPt.x) - eraserRadius;
  const sweepMaxX = Math.max(fromPt.x, toPt.x) + eraserRadius;
  const sweepMinY = Math.min(fromPt.y, toPt.y) - eraserRadius;
  const sweepMaxY = Math.max(fromPt.y, toPt.y) + eraserRadius;

  for (const st of strokes) {
    if (!shouldEraseStroke(st, filter)) {
      result.push(st);
      continue;
    }
    const pts = st.points || [];
    if (pts.length === 0) continue;

    const bbox = st.bbox || computeBBox(pts, st.size || 4);
    const pad = (st.size || 4) / 2;

    if (
      bbox.maxX + pad < sweepMinX ||
      bbox.minX - pad > sweepMaxX ||
      bbox.maxY + pad < sweepMinY ||
      bbox.minY - pad > sweepMaxY
    ) {
      result.push(st);
      continue;
    }

    const hitRadius = eraserRadius + (st.size || 2) * 0.35;

    // Pre-filtrado rápido sobre los segmentos originales antes de densificar puntos
    let mayTouchStroke = false;
    if (pts.length === 1) {
      mayTouchStroke = pointToSegmentDist(pts[0], fromPt, toPt) <= hitRadius;
    } else {
      for (let i = 0; i < pts.length - 1; i++) {
        if (segmentsWithinDistance(fromPt, toPt, pts[i], pts[i + 1], hitRadius)) {
          mayTouchStroke = true;
          break;
        }
      }
    }
    if (!mayTouchStroke) {
      result.push(st);
      continue;
    }

    // Densificar únicamente los segmentos cercanos al borrador (conservando intactos todos los
    // puntos no tocados para no alterar el suavizado ni el redondeo del resto del trazo)
    const round2 = (v: number) => Math.round(v * 100) / 100;
    const round3 = (v: number) => Math.round(v * 1000) / 1000;
    const finePts: InkPoint[] = [];
    if (pts.length === 1) {
      finePts.push(pts[0]);
    } else {
      finePts.push(pts[0]);
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const nearEraser = segmentsWithinDistance(fromPt, toPt, a, b, hitRadius + 3);
        if (!nearEraser) {
          finePts.push(b);
          continue;
        }
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.max(1, Math.ceil(dist / 2.2));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          const pa = a.pressure ?? 0.5;
          const pb = b.pressure ?? 0.5;
          const interp: InkPoint = {
            x: round2(a.x + (b.x - a.x) * t),
            y: round2(a.y + (b.y - a.y) * t),
            pressure: round3(pa + (pb - pa) * t),
          };
          if (a.v !== undefined || b.v !== undefined) {
            interp.v = round2((a.v ?? 0.55) + ((b.v ?? 0.55) - (a.v ?? 0.55)) * t);
          }
          finePts.push(interp);
        }
        finePts.push(b);
      }
    }

    let strokeWasCut = false;
    const segments: { points: InkPoint[]; startArcLen: number; endWasCut: boolean }[] = [];
    let currentSegment: InkPoint[] = [];
    let currentSegStartArc = st.initialArcLength ?? 0;
    let cumulativeArc = st.initialArcLength ?? 0;

    for (let i = 0; i < finePts.length; i++) {
      const pt = finePts[i];
      if (i > 0) {
        cumulativeArc += Math.hypot(pt.x - finePts[i - 1].x, pt.y - finePts[i - 1].y);
      }
      const dist = pointToSegmentDist(pt, fromPt, toPt);
      if (dist <= hitRadius) {
        strokeWasCut = true;
        if (currentSegment.length >= 2) {
          segments.push({
            points: currentSegment,
            startArcLen: round2(currentSegStartArc),
            endWasCut: true,
          });
        }
        currentSegment = [];
      } else {
        if (currentSegment.length === 0) {
          currentSegStartArc = cumulativeArc;
        }
        currentSegment.push(pt);
      }
    }

    if (currentSegment.length >= 2) {
      segments.push({
        points: currentSegment,
        startArcLen: round2(currentSegStartArc),
        endWasCut: Boolean(st.skipExitTaper),
      });
    }

    if (!strokeWasCut) {
      result.push(st);
    } else {
      changed = true;
      affectedBBox = mergeBBox(affectedBBox, {
        minX: Math.min(bbox.minX, sweepMinX) - pad - 6,
        minY: Math.min(bbox.minY, sweepMinY) - pad - 6,
        maxX: Math.max(bbox.maxX, sweepMaxX) + pad + 6,
        maxY: Math.max(bbox.maxY, sweepMaxY) + pad + 6,
      });
      const baseId = st.id.split('_part_')[0];
      segments.forEach((seg, idx) => {
        result.push({
          ...st,
          id: `${baseId}_part_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
          // Si era una figura geométrica (o Draw & Hold) y se borra parcialmente, pasa a ser trazo libre editable
          tool: st.tool === 'shape' ? 'pen' : st.tool,
          penVariant:
            st.tool === 'shape' || (st.tool === 'pen' && st.shapeKind)
              ? 'ballpoint'
              : st.penVariant,
          shapeKind: undefined,
          shapePoints: undefined,
          // Preservar longitud de arco exacta y evitar estrechamiento artificial en extremos cortados
          initialArcLength:
            st.tool === 'pen' && st.penVariant === 'fountain' && !st.shapeKind
              ? seg.startArcLen
              : st.initialArcLength,
          skipExitTaper:
            st.tool === 'pen' && st.penVariant === 'fountain' && !st.shapeKind
              ? seg.endWasCut
              : st.skipExitTaper,
          points: seg.points,
          bbox: computeBBox(seg.points, (st.size || 4) * 2),
        });
      });
    }
  }

  return { nextStrokes: result, changed, affectedBBox };
}
