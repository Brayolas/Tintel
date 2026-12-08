import type { InkPoint, InkStroke } from '../../types/tintel';
import type {
  GeoCircleSpec,
  GeoLineSpec,
  GeoPoint,
  SnapResult,
  TangentCandidate,
  TrimPreviewResult,
} from './geometryTypes';

const EPS = 1e-6;
const TWO_PI = Math.PI * 2;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function normalizeAngle(rad: number): number {
  const m = rad % TWO_PI;
  return m < 0 ? m + TWO_PI : m;
}

export function arcSweepAngle(startAngle: number, endAngle: number): number {
  const s = normalizeAngle(endAngle - startAngle);
  return s < 1e-4 ? TWO_PI : s;
}

export function isAngleOnArc(
  angle: number,
  startAngle: number,
  endAngle: number,
  eps = 3e-3
): boolean {
  const sweep = arcSweepAngle(startAngle, endAngle);
  if (sweep >= TWO_PI - 1e-3) return true;
  const rel = normalizeAngle(angle - startAngle);
  return rel <= sweep + eps || rel >= TWO_PI - eps;
}

/**
 * Recorta una recta infinita definida por p1 y p2 contra el rectangulo [0, pageW] x [0, pageH].
 */
export function clipInfiniteLineToPage(
  p1: GeoPoint,
  p2: GeoPoint,
  pageW: number,
  pageH: number
): [GeoPoint, GeoPoint] | null {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  if (Math.hypot(dx, dy) < EPS) return null;

  const ts: number[] = [];
  if (Math.abs(dx) > EPS) {
    for (const bx of [0, pageW]) {
      const t = (bx - p1.x) / dx;
      const y = p1.y + t * dy;
      if (y >= -EPS && y <= pageH + EPS) ts.push(t);
    }
  }
  if (Math.abs(dy) > EPS) {
    for (const by of [0, pageH]) {
      const t = (by - p1.y) / dy;
      const x = p1.x + t * dx;
      if (x >= -EPS && x <= pageW + EPS) ts.push(t);
    }
  }
  if (ts.length < 2) return null;
  ts.sort((a, b) => a - b);
  const tMin = ts[0];
  const tMax = ts[ts.length - 1];
  if (tMax - tMin < EPS) return null;
  return [
    { x: round2(p1.x + tMin * dx), y: round2(p1.y + tMin * dy) },
    { x: round2(p1.x + tMax * dx), y: round2(p1.y + tMax * dy) },
  ];
}

/**
 * Recorta una semirrecta que nace en origin y pasa por through contra [0, pageW] x [0, pageH].
 */
export function clipRayToPage(
  origin: GeoPoint,
  through: GeoPoint,
  pageW: number,
  pageH: number
): [GeoPoint, GeoPoint] | null {
  const dx = through.x - origin.x;
  const dy = through.y - origin.y;
  if (Math.hypot(dx, dy) < EPS) return null;

  let tMax = Infinity;
  if (Math.abs(dx) > EPS) {
    const tx0 = (0 - origin.x) / dx;
    const txW = (pageW - origin.x) / dx;
    if (tx0 > EPS) tMax = Math.min(tMax, tx0);
    if (txW > EPS) tMax = Math.min(tMax, txW);
  }
  if (Math.abs(dy) > EPS) {
    const ty0 = (0 - origin.y) / dy;
    const tyH = (pageH - origin.y) / dy;
    if (ty0 > EPS) tMax = Math.min(tMax, ty0);
    if (tyH > EPS) tMax = Math.min(tMax, tyH);
  }
  if (!Number.isFinite(tMax) || tMax <= EPS) {
    return clipInfiniteLineToPage(origin, through, pageW, pageH);
  }
  return [
    { x: round2(origin.x), y: round2(origin.y) },
    { x: round2(origin.x + tMax * dx), y: round2(origin.y + tMax * dy) },
  ];
}

function isParamInLineRange(
  t: number,
  kind: GeoLineSpec['kind'],
  segLength = 100
): boolean {
  if (kind === 'infinite') return true;
  const eps = Math.max(1e-4, Math.min(0.02, 0.35 / Math.max(1, segLength)));
  if (kind === 'ray') return t >= -eps;
  return t >= -eps && t <= 1 + eps;
}

/**
 * Interseccion analitica exacta entre dos primitivas lineales (segmento, semirrecta o recta infinita).
 */
export function intersectLineLine(l1: GeoLineSpec, l2: GeoLineSpec): GeoPoint | null {
  const x1 = l1.p1.x;
  const y1 = l1.p1.y;
  const dx1 = l1.p2.x - x1;
  const dy1 = l1.p2.y - y1;

  const x2 = l2.p1.x;
  const y2 = l2.p1.y;
  const dx2 = l2.p2.x - x2;
  const dy2 = l2.p2.y - y2;

  const denom = dx1 * dy2 - dy1 * dx2;
  if (Math.abs(denom) < EPS) return null;

  const rx = x2 - x1;
  const ry = y2 - y1;
  const t = (rx * dy2 - ry * dx2) / denom;
  const u = (rx * dy1 - ry * dx1) / denom;
  const len1 = Math.hypot(dx1, dy1);
  const len2 = Math.hypot(dx2, dy2);

  if (!isParamInLineRange(t, l1.kind, len1) || !isParamInLineRange(u, l2.kind, len2)) {
    return null;
  }
  return {
    x: round2(x1 + t * dx1),
    y: round2(y1 + t * dy1),
  };
}

/**
 * Interseccion analitica exacta entre una primitiva lineal y una circunferencia (0, 1 o 2 puntos).
 */
export function intersectLineCircle(line: GeoLineSpec, circle: GeoCircleSpec): GeoPoint[] {
  const dx = line.p2.x - line.p1.x;
  const dy = line.p2.y - line.p1.y;
  const lineLen = Math.hypot(dx, dy);
  const fx = line.p1.x - circle.cx;
  const fy = line.p1.y - circle.cy;

  const a = dx * dx + dy * dy;
  if (a < EPS) return [];
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - circle.r * circle.r;

  const disc = b * b - 4 * a * c;
  if (disc < -1e-3) return [];

  const results: GeoPoint[] = [];
  const pushIfOnArc = (pt: GeoPoint) => {
    if (circle.isArc && circle.startAngle !== undefined && circle.endAngle !== undefined) {
      const ang = normalizeAngle(Math.atan2(pt.y - circle.cy, pt.x - circle.cx));
      if (!isAngleOnArc(ang, circle.startAngle, circle.endAngle)) {
        return;
      }
    }
    results.push(pt);
  };

  if (Math.abs(disc) <= 1e-3) {
    const t = -b / (2 * a);
    if (isParamInLineRange(t, line.kind, lineLen)) {
      pushIfOnArc({ x: round2(line.p1.x + t * dx), y: round2(line.p1.y + t * dy) });
    }
    return results;
  }

  const sqrtD = Math.sqrt(Math.max(0, disc));
  for (const t of [(-b - sqrtD) / (2 * a), (-b + sqrtD) / (2 * a)]) {
    if (isParamInLineRange(t, line.kind, lineLen)) {
      pushIfOnArc({ x: round2(line.p1.x + t * dx), y: round2(line.p1.y + t * dy) });
    }
  }
  return results;
}

/**
 * Interseccion analitica exacta entre dos circunferencias/arcos (0, 1 tangente o 2 puntos).
 */
export function intersectCircleCircle(c1: GeoCircleSpec, c2: GeoCircleSpec): GeoPoint[] {
  const dx = c2.cx - c1.cx;
  const dy = c2.cy - c1.cy;
  const d = Math.hypot(dx, dy);
  if (d < EPS) return [];
  if (d > c1.r + c2.r + 1e-3) return [];
  if (d < Math.abs(c1.r - c2.r) - 1e-3) return [];

  const a = (c1.r * c1.r - c2.r * c2.r + d * d) / (2 * d);
  const hSq = c1.r * c1.r - a * a;
  const px = c1.cx + (a * dx) / d;
  const py = c1.cy + (a * dy) / d;

  const filterPts = (rawPts: GeoPoint[]) =>
    rawPts.filter((pt) => {
      if (c1.isArc && c1.startAngle !== undefined && c1.endAngle !== undefined) {
        const ang1 = normalizeAngle(Math.atan2(pt.y - c1.cy, pt.x - c1.cx));
        if (!isAngleOnArc(ang1, c1.startAngle, c1.endAngle)) return false;
      }
      if (c2.isArc && c2.startAngle !== undefined && c2.endAngle !== undefined) {
        const ang2 = normalizeAngle(Math.atan2(pt.y - c2.cy, pt.x - c2.cx));
        if (!isAngleOnArc(ang2, c2.startAngle, c2.endAngle)) return false;
      }
      return true;
    });

  if (hSq <= 1e-3) {
    return filterPts([{ x: round2(px), y: round2(py) }]);
  }
  const h = Math.sqrt(hSq);
  const rx = (-dy * h) / d;
  const ry = (dx * h) / d;
  return filterPts([
    { x: round2(px + rx), y: round2(py + ry) },
    { x: round2(px - rx), y: round2(py - ry) },
  ]);
}

/**
 * Proyeccion ortogonal de un punto sobre una primitiva lineal (respetando extremos si es segmento/semirrecta).
 */
export function projectPointOnLine(
  p: GeoPoint,
  line: GeoLineSpec
): { point: GeoPoint; t: number; dist: number } {
  const dx = line.p2.x - line.p1.x;
  const dy = line.p2.y - line.p1.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < EPS) {
    return {
      point: { x: line.p1.x, y: line.p1.y },
      t: 0,
      dist: Math.hypot(p.x - line.p1.x, p.y - line.p1.y),
    };
  }
  let t = ((p.x - line.p1.x) * dx + (p.y - line.p1.y) * dy) / lenSq;
  if (line.kind === 'segment') {
    t = Math.max(0, Math.min(1, t));
  } else if (line.kind === 'ray') {
    t = Math.max(0, t);
  }
  const px = line.p1.x + t * dx;
  const py = line.p1.y + t * dy;
  return {
    point: { x: round2(px), y: round2(py) },
    t,
    dist: Math.hypot(p.x - px, p.y - py),
  };
}

/**
 * Proyeccion radial de un punto sobre una circunferencia o arco.
 */
export function projectPointOnCircle(
  p: GeoPoint,
  circle: GeoCircleSpec
): { point: GeoPoint; angle: number; dist: number } {
  const dx = p.x - circle.cx;
  const dy = p.y - circle.cy;
  const d = Math.hypot(dx, dy);
  const rawAngle = d < EPS ? 0 : normalizeAngle(Math.atan2(dy, dx));
  if (circle.isArc && circle.startAngle !== undefined && circle.endAngle !== undefined) {
    if (!isAngleOnArc(rawAngle, circle.startAngle, circle.endAngle, 0)) {
      const sx = circle.cx + Math.cos(circle.startAngle) * circle.r;
      const sy = circle.cy + Math.sin(circle.startAngle) * circle.r;
      const ex = circle.cx + Math.cos(circle.endAngle) * circle.r;
      const ey = circle.cy + Math.sin(circle.endAngle) * circle.r;
      const ds = Math.hypot(p.x - sx, p.y - sy);
      const de = Math.hypot(p.x - ex, p.y - ey);
      if (ds <= de) {
        return {
          point: { x: round2(sx), y: round2(sy) },
          angle: circle.startAngle,
          dist: ds,
        };
      }
      return {
        point: { x: round2(ex), y: round2(ey) },
        angle: circle.endAngle,
        dist: de,
      };
    }
  }
  const px = circle.cx + Math.cos(rawAngle) * circle.r;
  const py = circle.cy + Math.sin(rawAngle) * circle.r;
  return {
    point: { x: round2(px), y: round2(py) },
    angle: rawAngle,
    dist: Math.abs(d - circle.r),
  };
}

export interface ExtractedGeometryScene {
  lines: GeoLineSpec[];
  circles: GeoCircleSpec[];
  vertices: GeoPoint[];
  midpoints: GeoPoint[];
}

/**
 * Extrae todas las primitivas geometricas, vertices, centros y puntos medios de los trazos de la pagina.
 */
export function extractGeometryPrimitives(strokes: InkStroke[]): ExtractedGeometryScene {
  const lines: GeoLineSpec[] = [];
  const circles: GeoCircleSpec[] = [];
  const vertices: GeoPoint[] = [];
  const midpoints: GeoPoint[] = [];

  for (const st of strokes) {
    if (!st.shapeKind || !st.shapePoints || st.shapePoints.length === 0) continue;
    const pts = st.shapePoints;
    const kind = st.shapeKind;

    if (kind === 'point') {
      vertices.push({ x: pts[0].x, y: pts[0].y });
      continue;
    }

    if (pts.length < 2) continue;

    if (kind === 'line' || kind === 'arrow' || kind === 'ray' || kind === 'infinite-line') {
      const p1 = pts[0];
      const p2 = pts[1];
      const lineKind: GeoLineSpec['kind'] =
        kind === 'infinite-line' ? 'infinite' : kind === 'ray' ? 'ray' : 'segment';
      lines.push({ p1, p2, kind: lineKind, sourceStrokeId: st.id });
      if (kind === 'line' || kind === 'arrow') {
        vertices.push(p1, p2);
        midpoints.push({ x: round2((p1.x + p2.x) / 2), y: round2((p1.y + p2.y) / 2) });
      } else if (kind === 'ray') {
        vertices.push(p1);
      }
      continue;
    }

    if (kind === 'triangle') {
      const v0 = pts[0];
      const v1 = pts[1];
      const v2 = pts[2] || { x: (v0.x + v1.x) / 2, y: v0.y - 60 };
      const verts = [v0, v1, v2];
      vertices.push(...verts);
      for (let i = 0; i < 3; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % 3];
        lines.push({ p1: a, p2: b, kind: 'segment', sourceStrokeId: st.id });
        midpoints.push({ x: round2((a.x + b.x) / 2), y: round2((a.y + b.y) / 2) });
      }
      continue;
    }

    if (kind === 'polygon' && pts.length >= 3) {
      vertices.push(...pts);
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        lines.push({ p1: a, p2: b, kind: 'segment', sourceStrokeId: st.id });
        midpoints.push({ x: round2((a.x + b.x) / 2), y: round2((a.y + b.y) / 2) });
      }
      continue;
    }

    if (kind === 'rectangle' || kind === 'diamond') {
      let verts: GeoPoint[];
      if (pts.length === 4) {
        verts = pts;
      } else {
        const minX = Math.min(pts[0].x, pts[1].x);
        const maxX = Math.max(pts[0].x, pts[1].x);
        const minY = Math.min(pts[0].y, pts[1].y);
        const maxY = Math.max(pts[0].y, pts[1].y);
        if (kind === 'diamond') {
          const cx = (minX + maxX) / 2;
          const cy = (minY + maxY) / 2;
          verts = [
            { x: cx, y: minY },
            { x: maxX, y: cy },
            { x: cx, y: maxY },
            { x: minX, y: cy },
          ];
        } else {
          verts = [
            { x: minX, y: minY },
            { x: maxX, y: minY },
            { x: maxX, y: maxY },
            { x: minX, y: maxY },
          ];
        }
      }
      vertices.push(...verts);
      for (let i = 0; i < verts.length; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % verts.length];
        lines.push({ p1: a, p2: b, kind: 'segment', sourceStrokeId: st.id });
        midpoints.push({ x: round2((a.x + b.x) / 2), y: round2((a.y + b.y) / 2) });
      }
      continue;
    }

    if (kind === 'ellipse' && pts.length === 2) {
      const minX = Math.min(pts[0].x, pts[1].x);
      const maxX = Math.max(pts[0].x, pts[1].x);
      const minY = Math.min(pts[0].y, pts[1].y);
      const maxY = Math.max(pts[0].y, pts[1].y);
      const rx = (maxX - minX) / 2;
      const ry = (maxY - minY) / 2;
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      vertices.push({ x: round2(cx), y: round2(cy) });
      if (rx > 2 && ry > 2 && Math.abs(rx - ry) / Math.max(rx, ry) < 0.08) {
        circles.push({ cx, cy, r: (rx + ry) / 2, sourceStrokeId: st.id });
      }
      continue;
    }

    if (kind === 'arc' && pts.length >= 3) {
      const center = pts[0];
      const startPt = pts[1];
      const endPt = pts[2];
      const r = Math.hypot(startPt.x - center.x, startPt.y - center.y);
      if (r > 2) {
        const startAngle = normalizeAngle(Math.atan2(startPt.y - center.y, startPt.x - center.x));
        const endAngle = normalizeAngle(Math.atan2(endPt.y - center.y, endPt.x - center.x));
        circles.push({
          cx: center.x,
          cy: center.y,
          r,
          isArc: true,
          startAngle,
          endAngle,
          sourceStrokeId: st.id,
        });
        vertices.push(
          { x: round2(center.x), y: round2(center.y) },
          { x: round2(startPt.x), y: round2(startPt.y) },
          { x: round2(endPt.x), y: round2(endPt.y) }
        );
      }
    }
  }

  return { lines, circles, vertices, midpoints };
}

/**
 * Calcula el mejor punto de imantacion (Snap) respetando prioridad:
 * 1. Interseccion exacta  2. Vertice / Punto / Centro  3. Punto medio  4. Sobre borde (on-curve)
 */
export function computeBestSnap(
  cursor: GeoPoint,
  strokes: InkStroke[],
  zoom = 1,
  isCoarse = false,
  extraAnchors: GeoPoint[] = []
): SnapResult | null {
  const snapRadius = (isCoarse ? 22 : 12) / Math.max(0.45, zoom);
  const scene = extractGeometryPrimitives(strokes);

  // 1. Intersecciones exactas
  let bestInter: SnapResult | null = null;
  const checkInter = (pt: GeoPoint) => {
    const d = Math.hypot(pt.x - cursor.x, pt.y - cursor.y);
    if (d <= snapRadius && (!bestInter || d < bestInter.dist)) {
      bestInter = { x: pt.x, y: pt.y, kind: 'intersection', dist: d };
    }
  };

  for (let i = 0; i < scene.lines.length; i++) {
    for (let j = i + 1; j < scene.lines.length; j++) {
      if (
        scene.lines[i].sourceStrokeId &&
        scene.lines[i].sourceStrokeId === scene.lines[j].sourceStrokeId
      ) {
        continue;
      }
      const pt = intersectLineLine(scene.lines[i], scene.lines[j]);
      if (pt) checkInter(pt);
    }
    for (const c of scene.circles) {
      const pts = intersectLineCircle(scene.lines[i], c);
      for (const pt of pts) checkInter(pt);
    }
  }
  for (let i = 0; i < scene.circles.length; i++) {
    for (let j = i + 1; j < scene.circles.length; j++) {
      const pts = intersectCircleCircle(scene.circles[i], scene.circles[j]);
      for (const pt of pts) checkInter(pt);
    }
  }
  if (bestInter) return bestInter;

  // 2. Vertices, puntos existentes, centros y anclas pendientes
  let bestVertex: SnapResult | null = null;
  const allVertices = [...scene.vertices, ...extraAnchors];
  for (const v of allVertices) {
    const d = Math.hypot(v.x - cursor.x, v.y - cursor.y);
    if (d <= snapRadius && (!bestVertex || d < bestVertex.dist)) {
      bestVertex = { x: round2(v.x), y: round2(v.y), kind: 'vertex', dist: d };
    }
  }
  if (bestVertex) return bestVertex;

  // 3. Puntos medios
  let bestMid: SnapResult | null = null;
  for (const m of scene.midpoints) {
    const d = Math.hypot(m.x - cursor.x, m.y - cursor.y);
    if (d <= snapRadius && (!bestMid || d < bestMid.dist)) {
      bestMid = { x: round2(m.x), y: round2(m.y), kind: 'midpoint', dist: d };
    }
  }
  if (bestMid) return bestMid;

  // 4. Proyeccion sobre borde (on-curve)
  let bestCurve: SnapResult | null = null;
  for (const line of scene.lines) {
    const proj = projectPointOnLine(cursor, line);
    if (proj.dist <= snapRadius && (!bestCurve || proj.dist < bestCurve.dist)) {
      bestCurve = { x: proj.point.x, y: proj.point.y, kind: 'on-curve', dist: proj.dist };
    }
  }
  for (const c of scene.circles) {
    const proj = projectPointOnCircle(cursor, c);
    if (proj.dist <= snapRadius && (!bestCurve || proj.dist < bestCurve.dist)) {
      bestCurve = { x: proj.point.x, y: proj.point.y, kind: 'on-curve', dist: proj.dist };
    }
  }
  return bestCurve;
}

/**
 * Encuentra la primitiva lineal mas cercana al puntero para selecciones base (Paralela / Perpendicular / Mediatriz).
 */
export function findClosestBaseLine(
  cursor: GeoPoint,
  strokes: InkStroke[],
  tolerance = 16
): GeoLineSpec | null {
  const scene = extractGeometryPrimitives(strokes);
  let bestLine: GeoLineSpec | null = null;
  let bestDist = tolerance;
  for (const line of scene.lines) {
    const proj = projectPointOnLine(cursor, line);
    if (proj.dist <= bestDist) {
      bestDist = proj.dist;
      bestLine = line;
    }
  }
  return bestLine;
}

/**
 * Construccion euclidiana: Mediatriz de dos puntos A y B recortada a la hoja.
 */
export function buildPerpendicularBisector(
  a: GeoPoint,
  b: GeoPoint,
  pageW: number,
  pageH: number
): [GeoPoint, GeoPoint] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.hypot(dx, dy) < EPS) return null;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const p2 = { x: mid.x - dy, y: mid.y + dx };
  return clipInfiniteLineToPage(mid, p2, pageW, pageH);
}

/**
 * Construccion euclidiana: Recta perpendicular a `line` que pasa por `p`.
 */
export function buildPerpendicularThroughPoint(
  line: GeoLineSpec,
  p: GeoPoint,
  pageW: number,
  pageH: number
): [GeoPoint, GeoPoint] | null {
  const dx = line.p2.x - line.p1.x;
  const dy = line.p2.y - line.p1.y;
  if (Math.hypot(dx, dy) < EPS) return null;
  return clipInfiniteLineToPage(p, { x: p.x - dy, y: p.y + dx }, pageW, pageH);
}

/**
 * Construccion euclidiana: Recta paralela a `line` que pasa por `p`.
 */
export function buildParallelThroughPoint(
  line: GeoLineSpec,
  p: GeoPoint,
  pageW: number,
  pageH: number
): [GeoPoint, GeoPoint] | null {
  const dx = line.p2.x - line.p1.x;
  const dy = line.p2.y - line.p1.y;
  if (Math.hypot(dx, dy) < EPS) return null;
  return clipInfiniteLineToPage(p, { x: p.x + dx, y: p.y + dy }, pageW, pageH);
}

/**
 * Construccion euclidiana: Bisectriz del angulo AVB (con vertice en `vertex`).
 */
export function buildAngleBisector(
  a: GeoPoint,
  vertex: GeoPoint,
  b: GeoPoint,
  pageW: number,
  pageH: number
): [GeoPoint, GeoPoint] | null {
  const vax = a.x - vertex.x;
  const vay = a.y - vertex.y;
  const vbx = b.x - vertex.x;
  const vby = b.y - vertex.y;
  const la = Math.hypot(vax, vay);
  const lb = Math.hypot(vbx, vby);
  if (la < EPS || lb < EPS) return null;

  let bx = vax / la + vbx / lb;
  let by = vay / la + vby / lb;
  if (Math.hypot(bx, by) < 1e-4) {
    bx = -vay / la;
    by = vax / la;
  }
  return clipRayToPage(vertex, { x: vertex.x + bx, y: vertex.y + by }, pageW, pageH);
}

/**
 * Construye los vertices exactos de un poligono regular de `sides` lados desde centro + punto en radio.
 */
export function buildRegularPolygonPoints(
  center: GeoPoint,
  rimPt: GeoPoint,
  sides: number
): GeoPoint[] {
  const n = Math.max(3, Math.min(24, Math.round(sides)));
  const r = Math.hypot(rimPt.x - center.x, rimPt.y - center.y);
  if (r < 2) return [];
  const startAngle = Math.atan2(rimPt.y - center.y, rimPt.x - center.x);
  const verts: GeoPoint[] = [];
  for (let i = 0; i < n; i++) {
    const a = startAngle + (i / n) * Math.PI * 2;
    verts.push({
      x: round2(center.x + Math.cos(a) * r),
      y: round2(center.y + Math.sin(a) * r),
    });
  }
  return verts;
}

function makeLinearSubStroke(
  baseStroke: InkStroke,
  p1: GeoPoint,
  p2: GeoPoint,
  suffix: string
): InkStroke {
  const pts: InkPoint[] = [];
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const steps = Math.max(1, Math.ceil(dist / 10));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push({
      x: round2(p1.x + (p2.x - p1.x) * t),
      y: round2(p1.y + (p2.y - p1.y) * t),
      pressure: 0.5,
    });
  }
  const pad = Math.max(6, (baseStroke.size || 2) * 2);
  return {
    ...baseStroke,
    id: `${baseStroke.id.split('_trim_')[0]}_trim_${Date.now()}_${suffix}`,
    shapeKind: 'line',
    shapePoints: [
      { x: round2(p1.x), y: round2(p1.y) },
      { x: round2(p2.x), y: round2(p2.y) },
    ],
    points: pts,
    bbox: {
      minX: Math.min(p1.x, p2.x) - pad,
      minY: Math.min(p1.y, p2.y) - pad,
      maxX: Math.max(p1.x, p2.x) + pad,
      maxY: Math.max(p1.y, p2.y) + pad,
    },
  };
}

function buildArcSampleGeoPoints(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  sweep: number
): GeoPoint[] {
  const steps = Math.max(12, Math.ceil((sweep * r) / 6));
  const pts: GeoPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = startAngle + (i / steps) * sweep;
    pts.push({
      x: round2(cx + Math.cos(a) * r),
      y: round2(cy + Math.sin(a) * r),
    });
  }
  return pts;
}

function makeArcSubStroke(
  baseStroke: InkStroke,
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number,
  suffix: string
): InkStroke {
  const sAng = normalizeAngle(startAngle);
  const eAng = normalizeAngle(endAngle);
  const sweep = arcSweepAngle(sAng, eAng);
  const startPt = {
    x: round2(cx + Math.cos(sAng) * r),
    y: round2(cy + Math.sin(sAng) * r),
  };
  const endPt = {
    x: round2(cx + Math.cos(eAng) * r),
    y: round2(cy + Math.sin(eAng) * r),
  };
  const samplePts = buildArcSampleGeoPoints(cx, cy, r, sAng, sweep);
  const arcPts: InkPoint[] = samplePts.map((p) => ({ x: p.x, y: p.y, pressure: 0.5 }));
  const pad = Math.max(6, (baseStroke.size || 2) * 2);
  let bMinX = Infinity;
  let bMinY = Infinity;
  let bMaxX = -Infinity;
  let bMaxY = -Infinity;
  for (const p of arcPts) {
    if (p.x < bMinX) bMinX = p.x;
    if (p.y < bMinY) bMinY = p.y;
    if (p.x > bMaxX) bMaxX = p.x;
    if (p.y > bMaxY) bMaxY = p.y;
  }
  return {
    ...baseStroke,
    id: `${baseStroke.id.split('_trim_')[0]}_trim_${Date.now()}_${suffix}`,
    tool: 'shape',
    shapeKind: 'arc',
    shapePoints: [{ x: round2(cx), y: round2(cy) }, startPt, endPt],
    points: arcPts,
    bbox: {
      minX: bMinX - pad,
      minY: bMinY - pad,
      maxX: bMaxX + pad,
      maxY: bMaxY + pad,
    },
  };
}

function distToPointSegment(p: GeoPoint, a: GeoPoint, b: GeoPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < EPS) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function getLinearTrimEndpoints(
  stroke: InkStroke,
  pageW: number,
  pageH: number
): [GeoPoint, GeoPoint] | null {
  if (!stroke.shapePoints || stroke.shapePoints.length < 2) return null;
  const p1 = stroke.shapePoints[0];
  const p2 = stroke.shapePoints[1];
  if (stroke.shapeKind === 'infinite-line') {
    return clipInfiniteLineToPage(p1, p2, pageW, pageH) || [p1, p2];
  }
  if (stroke.shapeKind === 'ray') {
    return clipRayToPage(p1, p2, pageW, pageH) || [p1, p2];
  }
  return [p1, p2];
}

function computeStrokeContourDistance(
  pt: GeoPoint,
  stroke: InkStroke,
  pageW: number,
  pageH: number
): number {
  if (stroke.tool !== 'shape' || !stroke.shapeKind || !stroke.shapePoints) {
    return Infinity;
  }
  const kind = stroke.shapeKind;
  if (kind === 'point') return Infinity;

  if (kind === 'line' || kind === 'arrow' || kind === 'ray' || kind === 'infinite-line') {
    const ends = getLinearTrimEndpoints(stroke, pageW, pageH);
    if (!ends) return Infinity;
    return distToPointSegment(pt, ends[0], ends[1]);
  }

  if (kind === 'ellipse' && stroke.shapePoints.length === 2) {
    const minX = Math.min(stroke.shapePoints[0].x, stroke.shapePoints[1].x);
    const maxX = Math.max(stroke.shapePoints[0].x, stroke.shapePoints[1].x);
    const minY = Math.min(stroke.shapePoints[0].y, stroke.shapePoints[1].y);
    const maxY = Math.max(stroke.shapePoints[0].y, stroke.shapePoints[1].y);
    const rx = (maxX - minX) / 2;
    const ry = (maxY - minY) / 2;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    if (rx > 2 && ry > 2 && Math.abs(rx - ry) / Math.max(rx, ry) < 0.08) {
      return Math.abs(Math.hypot(pt.x - cx, pt.y - cy) - (rx + ry) / 2);
    }
  }

  if (kind === 'arc' && stroke.shapePoints.length >= 3) {
    const center = stroke.shapePoints[0];
    const startPt = stroke.shapePoints[1];
    const endPt = stroke.shapePoints[2];
    const r = Math.hypot(startPt.x - center.x, startPt.y - center.y);
    if (r < 2) return Infinity;
    const circle: GeoCircleSpec = {
      cx: center.x,
      cy: center.y,
      r,
      isArc: true,
      startAngle: normalizeAngle(Math.atan2(startPt.y - center.y, startPt.x - center.x)),
      endAngle: normalizeAngle(Math.atan2(endPt.y - center.y, endPt.x - center.x)),
    };
    return projectPointOnCircle(pt, circle).dist;
  }

  const pts = stroke.points || [];
  if (pts.length < 2) return Infinity;
  let minD = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = distToPointSegment(pt, pts[i], pts[i + 1]);
    if (d < minD) minD = d;
  }
  return minD;
}

function buildSingleStrokeTrimResult(
  targetStroke: InkStroke,
  clickPt: GeoPoint,
  allStrokes: InkStroke[],
  pageW = 820,
  pageH = 1120
): { removedPoints: GeoPoint[]; cutPoints: GeoPoint[]; replacements: InkStroke[] } | null {
  if (!targetStroke.shapeKind || !targetStroke.shapePoints || targetStroke.shapePoints.length < 2) {
    return null;
  }

  const others = allStrokes.filter((s) => s.id !== targetStroke.id);
  const otherScene = extractGeometryPrimitives(others);
  const kind = targetStroke.shapeKind;

  if (kind === 'line' || kind === 'arrow' || kind === 'ray' || kind === 'infinite-line') {
    const ends = getLinearTrimEndpoints(targetStroke, pageW, pageH);
    if (!ends) return null;
    const [p1, p2] = ends;
    const segLine: GeoLineSpec = { p1, p2, kind: 'segment', sourceStrokeId: targetStroke.id };
    const clickProj = projectPointOnLine(clickPt, segLine);
    const ts: number[] = [0, 1];

    const segLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const edgeEps = Math.max(1e-3, Math.min(0.05, 0.5 / Math.max(1, segLen)));

    const addInter = (pt: GeoPoint) => {
      const proj = projectPointOnLine(pt, segLine);
      if (proj.t > edgeEps && proj.t < 1 - edgeEps) {
        ts.push(proj.t);
      }
    };
    for (const ol of otherScene.lines) {
      const pt = intersectLineLine(segLine, ol);
      if (pt) addInter(pt);
      if (ol.kind === 'segment' || ol.kind === 'ray') {
        const p1Proj = projectPointOnLine(ol.p1, segLine);
        if (p1Proj.dist <= 0.45) addInter(p1Proj.point);
        if (ol.kind === 'segment') {
          const p2Proj = projectPointOnLine(ol.p2, segLine);
          if (p2Proj.dist <= 0.45) addInter(p2Proj.point);
        }
      }
    }
    for (const oc of otherScene.circles) {
      for (const pt of intersectLineCircle(segLine, oc)) {
        addInter(pt);
      }
    }

    ts.sort((a, b) => a - b);
    const uniqueTs: number[] = [ts[0]];
    for (let i = 1; i < ts.length; i++) {
      if (ts[i] - uniqueTs[uniqueTs.length - 1] > 1e-3) {
        uniqueTs.push(ts[i]);
      }
    }

    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const ptAt = (t: number): GeoPoint => ({ x: round2(p1.x + t * dx), y: round2(p1.y + t * dy) });

    if (uniqueTs.length <= 2) {
      return {
        removedPoints: [ptAt(0), ptAt(1)],
        cutPoints: [],
        replacements: [],
      };
    }

    let segIdx = uniqueTs.length - 2;
    for (let i = 0; i < uniqueTs.length - 1; i++) {
      if (clickProj.t >= uniqueTs[i] - 1e-3 && clickProj.t <= uniqueTs[i + 1] + 1e-3) {
        segIdx = i;
        break;
      }
    }

    const tStart = uniqueTs[segIdx];
    const tEnd = uniqueTs[segIdx + 1];
    const cutPoints: GeoPoint[] = [];
    if (segIdx > 0) cutPoints.push(ptAt(tStart));
    if (segIdx < uniqueTs.length - 2) cutPoints.push(ptAt(tEnd));

    const replacements: InkStroke[] = [];
    if (segIdx > 0) {
      replacements.push(makeLinearSubStroke(targetStroke, ptAt(0), ptAt(tStart), 'a'));
    }
    if (segIdx < uniqueTs.length - 2) {
      replacements.push(makeLinearSubStroke(targetStroke, ptAt(tEnd), ptAt(1), 'b'));
    }
    return {
      removedPoints: [ptAt(tStart), ptAt(tEnd)],
      cutPoints,
      replacements,
    };
  }

  if (kind === 'ellipse' && targetStroke.shapePoints.length === 2) {
    const minX = Math.min(targetStroke.shapePoints[0].x, targetStroke.shapePoints[1].x);
    const maxX = Math.max(targetStroke.shapePoints[0].x, targetStroke.shapePoints[1].x);
    const minY = Math.min(targetStroke.shapePoints[0].y, targetStroke.shapePoints[1].y);
    const maxY = Math.max(targetStroke.shapePoints[0].y, targetStroke.shapePoints[1].y);
    const rx = (maxX - minX) / 2;
    const ry = (maxY - minY) / 2;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const r = (rx + ry) / 2;
    if (rx < 2 || ry < 2 || Math.abs(rx - ry) / Math.max(rx, ry) >= 0.08) {
      return {
        removedPoints: (targetStroke.points || []).map((p) => ({ x: p.x, y: p.y })),
        cutPoints: [],
        replacements: [],
      };
    }
    const circle: GeoCircleSpec = {
      cx,
      cy,
      r,
      sourceStrokeId: targetStroke.id,
    };
    const angles: number[] = [];
    const pushAngle = (pt: GeoPoint) => {
      angles.push(normalizeAngle(Math.atan2(pt.y - circle.cy, pt.x - circle.cx)));
    };
    for (const ol of otherScene.lines) {
      for (const pt of intersectLineCircle(ol, circle)) pushAngle(pt);
    }
    for (const oc of otherScene.circles) {
      for (const pt of intersectCircleCircle(circle, oc)) pushAngle(pt);
    }
    angles.sort((a, b) => a - b);
    const uniqAngles: number[] = [];
    for (const a of angles) {
      if (uniqAngles.length === 0 || a - uniqAngles[uniqAngles.length - 1] > 1e-3) {
        if (
          uniqAngles.length === 0 ||
          TWO_PI - (a - uniqAngles[0]) > 1e-3
        ) {
          uniqAngles.push(a);
        }
      }
    }
    if (uniqAngles.length < 2) {
      return {
        removedPoints: buildArcSampleGeoPoints(cx, cy, r, 0, TWO_PI),
        cutPoints: [],
        replacements: [],
      };
    }

    const clickAngle = normalizeAngle(Math.atan2(clickPt.y - circle.cy, clickPt.x - circle.cx));

    let cutIdx = uniqAngles.length - 1;
    for (let i = 0; i < uniqAngles.length - 1; i++) {
      if (clickAngle >= uniqAngles[i] && clickAngle <= uniqAngles[i + 1]) {
        cutIdx = i;
        break;
      }
    }
    const rmStart = uniqAngles[cutIdx];
    const rmEnd = uniqAngles[(cutIdx + 1) % uniqAngles.length];
    const rmSweep = arcSweepAngle(rmStart, rmEnd);

    return {
      removedPoints: buildArcSampleGeoPoints(cx, cy, r, rmStart, rmSweep),
      cutPoints: [
        { x: round2(cx + Math.cos(rmStart) * r), y: round2(cy + Math.sin(rmStart) * r) },
        { x: round2(cx + Math.cos(rmEnd) * r), y: round2(cy + Math.sin(rmEnd) * r) },
      ],
      replacements: [makeArcSubStroke(targetStroke, cx, cy, r, rmEnd, rmStart, 'arc')],
    };
  }

  if (kind === 'arc' && targetStroke.shapePoints.length >= 3) {
    const center = targetStroke.shapePoints[0];
    const startPt = targetStroke.shapePoints[1];
    const endPt = targetStroke.shapePoints[2];
    const r = Math.hypot(startPt.x - center.x, startPt.y - center.y);
    if (r < 2) return null;
    const startAngle = normalizeAngle(Math.atan2(startPt.y - center.y, startPt.x - center.x));
    const endAngle = normalizeAngle(Math.atan2(endPt.y - center.y, endPt.x - center.x));
    const totalSweep = arcSweepAngle(startAngle, endAngle);

    const circle: GeoCircleSpec = {
      cx: center.x,
      cy: center.y,
      r,
      isArc: true,
      startAngle,
      endAngle,
      sourceStrokeId: targetStroke.id,
    };

    const relUs: number[] = [0, totalSweep];
    const pushInter = (pt: GeoPoint) => {
      const ang = normalizeAngle(Math.atan2(pt.y - center.y, pt.x - center.x));
      const u = normalizeAngle(ang - startAngle);
      if (u > 2e-3 && u < totalSweep - 2e-3) {
        relUs.push(u);
      }
    };
    for (const ol of otherScene.lines) {
      for (const pt of intersectLineCircle(ol, circle)) pushInter(pt);
    }
    for (const oc of otherScene.circles) {
      for (const pt of intersectCircleCircle(circle, oc)) pushInter(pt);
    }

    relUs.sort((a, b) => a - b);
    const uniqUs: number[] = [relUs[0]];
    for (let i = 1; i < relUs.length; i++) {
      if (relUs[i] - uniqUs[uniqUs.length - 1] > 2e-3) {
        uniqUs.push(relUs[i]);
      }
    }

    if (uniqUs.length <= 2) {
      return {
        removedPoints: buildArcSampleGeoPoints(center.x, center.y, r, startAngle, totalSweep),
        cutPoints: [],
        replacements: [],
      };
    }

    const rawClickAng = normalizeAngle(Math.atan2(clickPt.y - center.y, clickPt.x - center.x));
    let clickU = normalizeAngle(rawClickAng - startAngle);
    if (clickU > totalSweep) {
      const distToEnd = clickU - totalSweep;
      const distToStart = TWO_PI - clickU;
      clickU = distToEnd <= distToStart ? totalSweep : 0;
    }

    let segIdx = uniqUs.length - 2;
    for (let i = 0; i < uniqUs.length - 1; i++) {
      if (clickU >= uniqUs[i] - 1e-3 && clickU <= uniqUs[i + 1] + 1e-3) {
        segIdx = i;
        break;
      }
    }

    const uStart = uniqUs[segIdx];
    const uEnd = uniqUs[segIdx + 1];
    const cutPoints: GeoPoint[] = [];
    if (segIdx > 0) {
      const a = startAngle + uStart;
      cutPoints.push({ x: round2(center.x + Math.cos(a) * r), y: round2(center.y + Math.sin(a) * r) });
    }
    if (segIdx < uniqUs.length - 2) {
      const a = startAngle + uEnd;
      cutPoints.push({ x: round2(center.x + Math.cos(a) * r), y: round2(center.y + Math.sin(a) * r) });
    }

    const replacements: InkStroke[] = [];
    if (segIdx > 0 && uStart > 2e-3) {
      replacements.push(
        makeArcSubStroke(targetStroke, center.x, center.y, r, startAngle, startAngle + uStart, 'a')
      );
    }
    if (segIdx < uniqUs.length - 2 && totalSweep - uEnd > 2e-3) {
      replacements.push(
        makeArcSubStroke(
          targetStroke,
          center.x,
          center.y,
          r,
          startAngle + uEnd,
          startAngle + totalSweep,
          'b'
        )
      );
    }

    return {
      removedPoints: buildArcSampleGeoPoints(center.x, center.y, r, startAngle + uStart, uEnd - uStart),
      cutPoints,
      replacements,
    };
  }

  const targetScene = extractGeometryPrimitives([targetStroke]);
  if (targetScene.lines.length === 0) {
    return { removedPoints: [], cutPoints: [], replacements: [] };
  }
  let closestIdx = 0;
  let closestDist = Infinity;
  for (let i = 0; i < targetScene.lines.length; i++) {
    const d = projectPointOnLine(clickPt, targetScene.lines[i]).dist;
    if (d < closestDist) {
      closestDist = d;
      closestIdx = i;
    }
  }
  const replacements: InkStroke[] = [];
  let removedPoints: GeoPoint[] = [];
  let cutPoints: GeoPoint[] = [];
  targetScene.lines.forEach((edge, idx) => {
    const edgeStroke = makeLinearSubStroke(targetStroke, edge.p1, edge.p2, `e${idx}`);
    if (idx !== closestIdx) {
      replacements.push(edgeStroke);
    } else {
      const trimmedEdge = buildSingleStrokeTrimResult(edgeStroke, clickPt, others, pageW, pageH);
      if (trimmedEdge) {
        removedPoints = trimmedEdge.removedPoints;
        cutPoints = trimmedEdge.cutPoints;
        replacements.push(...trimmedEdge.replacements);
      }
    }
  });
  return { removedPoints, cutPoints, replacements };
}

/**
 * Encuentra el trazo geometrico mas cercano al cursor (sin colision por caja envolvente interior)
 * y calcula la previsualizacion exacta del tramo/arco a recortar, puntos de corte y reemplazos.
 */
export function computeTrimPreview(
  cursorPt: GeoPoint,
  allStrokes: InkStroke[],
  tolerance = 16,
  pageW = 820,
  pageH = 1120
): TrimPreviewResult | null {
  let bestTarget: InkStroke | null = null;
  let bestDist = Infinity;

  for (let i = allStrokes.length - 1; i >= 0; i--) {
    const st = allStrokes[i];
    const tol = tolerance + (st.size || 2) / 2;
    const d = computeStrokeContourDistance(cursorPt, st, pageW, pageH);
    if (d <= tol && d < bestDist - 1e-3) {
      bestDist = d;
      bestTarget = st;
    }
  }

  if (!bestTarget) return null;
  const res = buildSingleStrokeTrimResult(bestTarget, cursorPt, allStrokes, pageW, pageH);
  if (!res) return null;
  return {
    targetStrokeId: bestTarget.id,
    removedPoints: res.removedPoints,
    cutPoints: res.cutPoints,
    replacements: res.replacements,
  };
}

/**
 * Recorta (Trim) el tramo de una figura geometrica delimitado por sus intersecciones mas cercanas al clic.
 */
export function trimGeometryStrokeAtPoint(
  targetStroke: InkStroke,
  clickPt: GeoPoint,
  allStrokes: InkStroke[],
  pageW = 820,
  pageH = 1120
): InkStroke[] | null {
  const res = buildSingleStrokeTrimResult(targetStroke, clickPt, allStrokes, pageW, pageH);
  return res ? res.replacements : null;
}

/**
 * Encuentra la circunferencia o arco mas cercano al punto dentro de `maxTol`.
 */
export function findClosestBaseCircle(
  pt: GeoPoint,
  strokes: InkStroke[],
  maxTol = 16
): GeoCircleSpec | null {
  const scene = extractGeometryPrimitives(strokes);
  let best: GeoCircleSpec | null = null;
  let bestDist = Infinity;
  for (const circle of scene.circles) {
    const res = projectPointOnCircle(pt, circle);
    if (res && res.dist <= maxTol && res.dist < bestDist) {
      bestDist = res.dist;
      best = circle;
    }
  }
  return best;
}

/**
 * Calcula las rectas tangentes infinitas (recortadas a los limites de la pagina)
 * desde un punto `point` hacia la circunferencia `circle`:
 * - Si `point` esta sobre el borde (<= onCircleTol): 1 tangente perpendicular al radio.
 * - Si `point` es exterior: hasta 2 rectas tangentes exactas.
 * - Si `point` es interior: 0 candidatos.
 */
export function buildTangentsToCircleFromPoint(
  circle: GeoCircleSpec,
  point: GeoPoint,
  pageWidth = 820,
  pageHeight = 1120,
  onCircleTol = 8
): TangentCandidate[] {
  if (!Number.isFinite(circle.r) || circle.r < 1) return [];
  const dx = point.x - circle.cx;
  const dy = point.y - circle.cy;
  const d = Math.hypot(dx, dy);
  if (d < 1e-4) return [];

  if (Math.abs(d - circle.r) <= onCircleTol) {
    const ux = dx / d;
    const uy = dy / d;
    const tp = {
      x: round2(circle.cx + ux * circle.r),
      y: round2(circle.cy + uy * circle.r),
    };
    const p2 = { x: tp.x - uy * 60, y: tp.y + ux * 60 };
    const clipped = clipInfiniteLineToPage(tp, p2, pageWidth, pageHeight);
    return clipped ? [{ line: clipped, tangentPoint: tp }] : [];
  }

  if (d < circle.r - onCircleTol) {
    return [];
  }

  const baseAngle = Math.atan2(dy, dx);
  const offset = Math.acos(Math.min(1, circle.r / d));
  const out: TangentCandidate[] = [];
  for (const sign of [1, -1]) {
    const a = baseAngle + sign * offset;
    const tp = {
      x: round2(circle.cx + Math.cos(a) * circle.r),
      y: round2(circle.cy + Math.sin(a) * circle.r),
    };
    const clipped = clipInfiniteLineToPage(point, tp, pageWidth, pageHeight);
    if (clipped) {
      out.push({ line: clipped, tangentPoint: tp });
    }
  }
  return out;
}

/**
 * Selecciona la recta tangente mas cercana al lado indicado por `cursorPt`.
 */
export function pickTangentByCursor(
  candidates: TangentCandidate[],
  cursorPt: GeoPoint
): TangentCandidate | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  let best = candidates[0];
  let bestScore = Infinity;
  for (const cand of candidates) {
    const [a, b] = cand.line;
    const ldx = b.x - a.x;
    const ldy = b.y - a.y;
    const len = Math.hypot(ldx, ldy);
    const lineDist =
      len > 1e-6
        ? Math.abs((cursorPt.x - a.x) * ldy - (cursorPt.y - a.y) * ldx) / len
        : Infinity;
    const tpDist = Math.hypot(cursorPt.x - cand.tangentPoint.x, cursorPt.y - cand.tangentPoint.y);
    const score = lineDist + tpDist * 0.001;
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}
