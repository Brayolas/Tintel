import type {
  InkPoint,
  InkStroke,
  ModifiableShapeKind,
  StrokeLineStyle,
} from '../../types/tintel';
import { clipInfiniteLineToPage, clipRayToPage } from '../geometry/geometryMath';
import { resolvePaperBackgroundHex } from '../../engine/paperEngine';
import { mmToPx } from './writingTypes';

export const NOTABLE_ANGLES_DEG = [
  0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165, 180, 195, 210, 225, 240,
  255, 270, 285, 300, 315, 330, 345,
] as const;

/**
 * Proyecta un punto final `target` desde `origin` ajustándolo al ángulo notable más cercano
 * (múltiplos de 15°: 0°, 15°, 30°, 45°, 60°, 75°, 90°, ..., 345°)
 */
export function snapPointToNotableAngle(
  origin: { x: number; y: number },
  target: { x: number; y: number }
): { x: number; y: number; angleDeg: number } {
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.5) {
    return { x: target.x, y: target.y, angleDeg: 0 };
  }

  // En coordenadas de pantalla (Y hacia abajo), calculamos el ángulo matemático y también el estándar
  const rawRad = Math.atan2(dy, dx);
  const rawDeg = ((rawRad * 180) / Math.PI + 360) % 360;

  let bestDeg = 0;
  let minDiff = Infinity;

  for (const candidate of NOTABLE_ANGLES_DEG) {
    const diff = Math.abs(rawDeg - candidate);
    const circularDiff = Math.min(diff, 360 - diff);
    if (circularDiff < minDiff) {
      minDiff = circularDiff;
      bestDeg = candidate;
    }
  }

  const snappedRad = (bestDeg * Math.PI) / 180;
  // Ángulo visual intuitivo (0° derecha, 90° arriba, 180° izquierda, 270° abajo)
  const visualAngleDeg = (360 - bestDeg) % 360;

  return {
    x: origin.x + dist * Math.cos(snappedRad),
    y: origin.y + dist * Math.sin(snappedRad),
    angleDeg: visualAngleDeg,
  };
}

/**
 * Construye una lista densa de puntos InkPoint en línea recta entre `origin` y `end`
 * para mantener compatibilidad perfecta con Pluma Estilográfica, Borrador Estándar y Lazo.
 */
const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Determina si el color de papel es oscuro para elegir la composición óptica adecuada del Marcador.
 */
export function isPaperColorDark(paperColor?: string, hasPdfBackground = false): boolean {
  if (hasPdfBackground) return false;
  if (!paperColor || paperColor === 'cream' || paperColor === 'white') return false;
  if (paperColor === 'dark' || paperColor === 'blueprint') return true;
  if (paperColor.startsWith('#')) {
    const clean = paperColor.replace('#', '').trim();
    const hex = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
    const r = parseInt(hex.slice(0, 2), 16) || 0;
    const g = parseInt(hex.slice(2, 4), 16) || 0;
    const b = parseInt(hex.slice(4, 6), 16) || 0;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 140;
  }
  return false;
}

/**
 * Mapea continuamente la presion fisica del stylus evitando saltos a 0.5 en contactos suaves (0..0.05 -> 0.05).
 */
export function normalizeStylusPressure(pressure: number | undefined): number {
  if (typeof pressure !== 'number' || !Number.isFinite(pressure) || pressure < 0) {
    return 0.5;
  }
  return Math.max(0.05, Math.min(1.0, pressure));
}

/**
 * Detecta si un valor de presion proviene de un sensor fisico variable real
 * (excluye 0, 1 y 0.5 constante de ratones o lapices capacitivos basicos).
 */
export function isVariableHardwarePressure(pressure: number | undefined): boolean {
  return (
    typeof pressure === 'number' &&
    Number.isFinite(pressure) &&
    pressure > 0 &&
    pressure < 1 &&
    Math.abs(pressure - 0.5) > 0.015
  );
}

/**
 * Estabilizador causal en tiempo real en espacio de distancia física (px de página) y velocidad.
 * Funciona de manera 100% consistente tanto al 100% como al 800% de zoom (independiente de la
 * densidad de muestreo), sin saltos discretos de 0% a 100%, sin baile retroactivo de la cola
 * y en coste O(1) por muestra. Calcula además la velocidad suavizada `v` (px/ms) para la pluma.
 */
export class InkStabilizer {
  private readonly stabilizationFactor: number;
  private readonly trackVelocity: boolean;
  private trackPressure: boolean;
  private stage1X = 0;
  private stage1Y = 0;
  private filtX = 0;
  private filtY = 0;
  private lastRawX = 0;
  private lastRawY = 0;
  private velAnchorTimeMs = 0;
  private velAccumDist = 0;
  private smoothedSpeed = 0.18;
  private smoothedPressure = 0.5;
  private hist: { x: number; y: number; ds: number }[] = [];
  private histArc = 0;
  private initialized = false;

  constructor(stabilizationPercent = 0, trackVelocity = false, trackPressure = false) {
    this.stabilizationFactor = Math.max(0, Math.min(1, stabilizationPercent / 100));
    this.trackVelocity = trackVelocity;
    this.trackPressure = trackPressure;
  }

  public enablePressureTracking(initialPressure?: number): void {
    this.trackPressure = true;
    if (typeof initialPressure === 'number' && Number.isFinite(initialPressure) && initialPressure >= 0) {
      this.smoothedPressure = normalizeStylusPressure(initialPressure);
    }
  }

  public start(rawPt: InkPoint, nowMs = performance.now()): InkPoint {
    this.stage1X = rawPt.x;
    this.stage1Y = rawPt.y;
    this.filtX = rawPt.x;
    this.filtY = rawPt.y;
    this.lastRawX = rawPt.x;
    this.lastRawY = rawPt.y;
    this.velAnchorTimeMs = nowMs;
    this.velAccumDist = 0;
    this.smoothedSpeed = 0.18;
    // Mapear continuamente contactos suaves (0..0.05 -> 0.05) sin saltar a 0.5
    const initP = this.trackPressure ? normalizeStylusPressure(rawPt.pressure) : 0.5;
    this.smoothedPressure = initP;
    this.hist = [{ x: rawPt.x, y: rawPt.y, ds: 0 }];
    this.histArc = 0;
    this.initialized = true;

    const pt: InkPoint = {
      x: round2(rawPt.x),
      y: round2(rawPt.y),
      pressure: this.trackPressure ? round3(this.smoothedPressure) : 0.5,
    };
    if (this.trackVelocity) {
      pt.v = 0.18;
    }
    return pt;
  }

  public push(rawPt: InkPoint, nowMs = performance.now()): InkPoint {
    if (!this.initialized) {
      return this.start(rawPt, nowMs);
    }

    const prevRawX = this.lastRawX;
    const prevRawY = this.lastRawY;
    const dx = rawPt.x - prevRawX;
    const dy = rawPt.y - prevRawY;
    const rawDist = Math.hypot(dx, dy);
    this.lastRawX = rawPt.x;
    this.lastRawY = rawPt.y;

    // Acumular distancia hasta tener una ventana temporal válida (>= 4ms) para eliminar
    // picos falsos por timestamps duplicados o coalescidos al soltar el lápiz Wacom.
    this.velAccumDist += rawDist;
    const elapsedMs = nowMs - this.velAnchorTimeMs;
    if (elapsedMs >= 4) {
      if (elapsedMs > 80 && this.velAccumDist < 0.5) {
        this.smoothedSpeed = Math.max(0.06, this.smoothedSpeed * 0.65);
      } else {
        const clampedDt = Math.min(64, elapsedMs);
        const instSpeed = Math.min(2.5, this.velAccumDist / clampedDt);
        this.smoothedSpeed = this.smoothedSpeed * 0.72 + instSpeed * 0.28;
      }
      this.velAccumDist = 0;
      this.velAnchorTimeMs = nowMs;
    }

    if (rawDist > 1e-4) {
      // Ventana deslizante corta (~5.0px de arco) para detectar bucles pequeños (%, e, o, ²)
      // mediante la relación cuerda/arco (straightness) y evitar que se encojan o cierren.
      this.hist.push({ x: rawPt.x, y: rawPt.y, ds: rawDist });
      this.histArc += rawDist;
      while (this.hist.length > 2 && this.histArc - this.hist[1].ds > 5.0) {
        this.histArc -= this.hist[1].ds;
        this.hist.shift();
      }
      const firstH = this.hist[0];
      const chord = Math.hypot(rawPt.x - firstH.x, rawPt.y - firstH.y);
      const straightness = this.histArc > 1.2 ? Math.min(1, chord / this.histArc) : 1;
      const loopScale =
        straightness < 0.88
          ? Math.max(0.18, Math.pow(Math.max(0, (straightness - 0.35) / 0.53), 1.6))
          : 1.0;

      // Filtro base activo desde 0% (0.9px de-jitter subpíxel) hasta 100% (6.2px)
      // con integración First-Order Hold por sub-pasos (<= 0.6px) invariante a la tasa de muestreo.
      const baseLambda = 0.9 + Math.pow(this.stabilizationFactor, 0.8) * 5.3;
      const lambdaStage = Math.max(0.12, baseLambda * 0.5 * loopScale);
      const steps = Math.max(1, Math.min(16, Math.ceil(rawDist / 0.6)));
      const subDist = rawDist / steps;
      const alpha = 1 - Math.exp(-subDist / lambdaStage);

      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const tx = prevRawX + dx * t;
        const ty = prevRawY + dy * t;
        this.stage1X += (tx - this.stage1X) * alpha;
        this.stage1Y += (ty - this.stage1Y) * alpha;
        this.filtX += (this.stage1X - this.filtX) * alpha;
        this.filtY += (this.stage1Y - this.filtY) * alpha;
      }
    }

    if (
      this.trackPressure &&
      typeof rawPt.pressure === 'number' &&
      Number.isFinite(rawPt.pressure) &&
      rawPt.pressure >= 0
    ) {
      const clampedP = normalizeStylusPressure(rawPt.pressure);
      // Suavizado exponencial corto para eliminar escalones y picos bruscos del sensor Wacom/stylus
      this.smoothedPressure = this.smoothedPressure * 0.62 + clampedP * 0.38;
    }

    const pt: InkPoint = {
      x: round2(this.filtX),
      y: round2(this.filtY),
      pressure: this.trackPressure ? round3(this.smoothedPressure) : 0.5,
    };
    if (this.trackVelocity) {
      pt.v = round2(this.smoothedSpeed);
    }
    return pt;
  }

  /**
   * Genera una cola curva subdividida (1-6 micropasos tangencialmente continuos vía Bézier cuadrática
   * definida por filt -> stage1 -> targetEnd) con supresión de micro-ganchos al levantar el lápiz Wacom.
   */
  public finish(rawEndPt: InkPoint, nowMs = performance.now()): InkPoint[] {
    if (!this.initialized) return [];

    // Medir velocidad real solo desde la última muestra cruda (nunca desde el rezago del filtro)
    const rawDelta = Math.hypot(rawEndPt.x - this.lastRawX, rawEndPt.y - this.lastRawY);
    this.velAccumDist += rawDelta;
    const elapsedMs = nowMs - this.velAnchorTimeMs;
    if (elapsedMs >= 4 && this.velAccumDist > 0.1) {
      const clampedDt = Math.min(64, elapsedMs);
      const instSpeed = Math.min(2.5, this.velAccumDist / clampedDt);
      this.smoothedSpeed = this.smoothedSpeed * 0.72 + instSpeed * 0.28;
    }
    this.lastRawX = rawEndPt.x;
    this.lastRawY = rawEndPt.y;

    // P0 = posición filtrada actual, P1 = etapa intermedia (tangente del ODE), P2 = punto final (con antigancho)
    const p0x = this.filtX;
    const p0y = this.filtY;
    const p1x = this.stage1X;
    const p1y = this.stage1Y;
    let p2x = rawEndPt.x;
    let p2y = rawEndPt.y;

    const dirX = p1x - p0x;
    const dirY = p1y - p0y;
    const dirLen = Math.hypot(dirX, dirY);
    const endDx = p2x - p1x;
    const endDy = p2y - p1y;
    const endLen = Math.hypot(endDx, endDy);
    if (dirLen > 0.15 && endLen > 0.05 && endLen < 2.2) {
      const cos = (dirX * endDx + dirY * endDy) / (dirLen * endLen);
      if (cos < -0.15) {
        p2x = p1x;
        p2y = p1y;
      }
    }

    const lagDist = Math.hypot(p2x - p0x, p2y - p0y);
    if (lagDist < 0.35) return [];

    const tailLen =
      Math.hypot(p1x - p0x, p1y - p0y) + Math.hypot(p2x - p1x, p2y - p1y);
    const steps = Math.max(1, Math.min(6, Math.ceil(tailLen / 1.0)));
    const targetT = 0.88;
    const out: InkPoint[] = [];

    for (let k = 1; k <= steps; k++) {
      const t = (k / steps) * targetT;
      const mt = 1 - t;
      const qx = mt * mt * p0x + 2 * mt * t * p1x + t * t * p2x;
      const qy = mt * mt * p0y + 2 * mt * t * p1y + t * t * p2y;

      const pt: InkPoint = {
        x: round2(qx),
        y: round2(qy),
        pressure: this.trackPressure ? round3(this.smoothedPressure) : 0.5,
      };
      if (this.trackVelocity) {
        pt.v = round2(this.smoothedSpeed);
      }
      out.push(pt);
    }

    if (out.length > 0) {
      const last = out[out.length - 1];
      this.stage1X = last.x;
      this.stage1Y = last.y;
      this.filtX = last.x;
      this.filtY = last.y;
    }

    return out;
  }
}

/**
 * Regularizador simétrico de fase cero sin encogimiento (Taubin λ-μ ponderado por longitud de cuerda
 * + pasada final monótona antioscilación + poda de micro-ganchos al soltar el lápiz).
 * Elimina escaleras de cuantización Wacom y temblor de alta frecuencia desde el 0% sin achicar bucles.
 */
export function regularizeStrokePoints(
  points: InkPoint[],
  stabilizationPercent = 0
): InkPoint[] {
  if (points.length < 3) return points;

  let pts = points.map((p) => ({ ...p }));

  // 1. Poda de micro-ganchos de levantamiento del lápiz Wacom en las últimas 1-2 muestras
  for (let trimPass = 0; trimPass < 2 && pts.length >= 6; trimPass++) {
    const nTrim = pts.length;
    const pLast = pts[nTrim - 1];
    const pPrev = pts[nTrim - 2];
    const pAnchor = pts[Math.max(0, nTrim - 5)];
    const tailDx = pLast.x - pPrev.x;
    const tailDy = pLast.y - pPrev.y;
    const tailLen = Math.hypot(tailDx, tailDy);
    const bodyDx = pPrev.x - pAnchor.x;
    const bodyDy = pPrev.y - pAnchor.y;
    const bodyLen = Math.hypot(bodyDx, bodyDy);

    if (tailLen > 0.05 && tailLen < 1.8 && bodyLen > 1.5) {
      const cos = (tailDx * bodyDx + tailDy * bodyDy) / (tailLen * bodyLen);
      if (cos < -0.35) {
        pts.pop();
        continue;
      }
    }
    break;
  }

  const n = pts.length;
  if (n < 3) return pts;

  const s = Math.max(0, Math.min(1, stabilizationPercent / 100));
  const taubinPasses = 4 + Math.round(s * 2); // 4 al 0%, 5 al 50%, 6 al 100%
  const lambda = 0.48 + 0.08 * s;
  const mu = -1.04 * lambda;

  // 2. Pesos de protección de cúspides y vértices agudos intencionales (ventana de 2 pasos)
  const wArr = new Float64Array(n).fill(1.0);
  for (let i = 1; i < n - 1; i++) {
    const pPrev2 = pts[Math.max(0, i - 2)];
    const curr = pts[i];
    const pNext2 = pts[Math.min(n - 1, i + 2)];
    const v1x = curr.x - pPrev2.x;
    const v1y = curr.y - pPrev2.y;
    const v2x = pNext2.x - curr.x;
    const v2y = pNext2.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 > 0.2 && l2 > 0.2) {
      const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (cos < 0.45) {
        wArr[i] = Math.max(0.05, (cos + 0.35) / 0.8);
      }
    }
  }

  const applyPass = (src: InkPoint[], factor: number): InkPoint[] => {
    const out = src.map((p) => ({ ...p }));
    for (let i = 1; i < n - 1; i++) {
      const prev = src[i - 1];
      const curr = src[i];
      const next = src[i + 1];
      const d1 = Math.max(1e-3, Math.hypot(curr.x - prev.x, curr.y - prev.y));
      const d2 = Math.max(1e-3, Math.hypot(next.x - curr.x, next.y - curr.y));
      const tx = (d2 * prev.x + d1 * next.x) / (d1 + d2);
      const ty = (d2 * prev.y + d1 * next.y) / (d1 + d2);
      const eff = factor * wArr[i];
      out[i].x = curr.x + eff * (tx - curr.x);
      out[i].y = curr.y + eff * (ty - curr.y);
    }
    return out;
  };

  // 3. Ciclos de Taubin (λ / μ) libres de encogimiento
  for (let p = 0; p < taubinPasses; p++) {
    pts = applyPass(pts, lambda);
    pts = applyPass(pts, mu);
  }

  // 4. Pasada final positiva monótona para eliminar cualquier Gibbs ringing en escalones rectos
  pts = applyPass(pts, 0.32);
  return pts;
}

/**
 * Decimacion Ramer-Douglas-Peucker 4D (x, y, pressure, v) iterativa para reducir
 * 55%-70% los nodos en RAM/IndexedDB/Drive sin perdida visual ni de dinamica caligrafica.
 * Limita la longitud maxima de segmento (`maxSegmentPx`) para mantener deteccion exacta en Lazo/Borrador.
 */
export function decimateStrokePointsRDP4D(
  points: InkPoint[],
  epsilon = 0.18,
  maxSegmentPx = 24
): InkPoint[] {
  const n = points.length;
  if (n <= 2) return points;

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  // Escalas de equivalencia a pixeles para preservar inflexiones de presion y velocidad
  const pressureWeight = 3.0;
  const velocityWeight = 0.9;

  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length > 0) {
    const pair = stack.pop()!;
    const startIdx = pair[0];
    const endIdx = pair[1];
    if (endIdx - startIdx <= 1) continue;

    const a = points[startIdx];
    const b = points[endIdx];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const segLen = Math.sqrt(l2);
    const pA = a.pressure ?? 0.5;
    const pB = b.pressure ?? 0.5;
    const vA = a.v ?? 0.18;
    const vB = b.v ?? 0.18;

    let maxErr = -1;
    let maxIdx = -1;

    for (let i = startIdx + 1; i < endIdx; i++) {
      const pt = points[i];
      let t = 0.5;
      let spatialDist: number;
      if (l2 < 1e-8) {
        spatialDist = Math.hypot(pt.x - a.x, pt.y - a.y);
      } else {
        t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / l2));
        spatialDist = Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
      }

      const pInterp = pA + t * (pB - pA);
      const dp = Math.abs((pt.pressure ?? 0.5) - pInterp) * pressureWeight;
      const vInterp = vA + t * (vB - vA);
      const dv = pt.v !== undefined ? Math.abs(pt.v - vInterp) * velocityWeight : 0;

      const err = Math.hypot(spatialDist, dp, dv);
      if (err > maxErr) {
        maxErr = err;
        maxIdx = i;
      }
    }

    if (maxIdx !== -1 && (maxErr > epsilon || (maxSegmentPx > 0 && segLen > maxSegmentPx))) {
      // Si la division es solo por maxSegmentPx y el error es casi nulo, dividir cerca del punto medio
      const splitIdx =
        maxErr > epsilon ? maxIdx : Math.floor((startIdx + endIdx) / 2);
      keep[splitIdx] = 1;
      stack.push([startIdx, splitIdx]);
      stack.push([splitIdx, endIdx]);
    }
  }

  const out: InkPoint[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

/**
 * Determina si debe habilitarse la prediccion de eventos (`getPredictedEvents`) en la vista previa en vivo.
 * En escritorio se desactiva cuando hay estabilizacion activa (> 0%) o con raton, evitando parpadeos
 * elasticos entre la cola rezagada del filtro y la extrapolacion cruda del navegador.
 */
export function shouldUseStrokePrediction(params: {
  pointerType: string;
  stabilizationPct: number;
  userAgent?: string;
}): boolean {
  if (params.pointerType === 'mouse') return false;
  const ua =
    params.userAgent ??
    (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
      ? navigator.userAgent
      : '');
  const isAndroid = /Android/i.test(ua);
  if (isAndroid) {
    return params.pointerType === 'touch' || params.pointerType === 'pen';
  }
  return params.stabilizationPct <= 0;
}

/**
 * Filtra y acota la prediccion de `getPredictedEvents` a como maximo 1 muestra segura:
 * - Hereda siempre `pressure` y `v` del ultimo punto real (evita saltos de grosor).
 * - Exige continuidad angular (`cos > 0.75`) respecto a la tangente real reciente.
 * - Limita el avance logico en funcion del zoom (`d <= Math.min(10, 14 / Math.max(1, zoom))`).
 */
export function selectSafePredictedPoint(
  realPoints: InkPoint[],
  rawPredicted: InkPoint[],
  zoom = 1
): InkPoint[] {
  if (rawPredicted.length === 0 || realPoints.length < 2) return [];
  const last = realPoints[realPoints.length - 1];
  const prev = realPoints[realPoints.length - 2];
  const candidate = rawPredicted[0];

  if (
    !Number.isFinite(candidate.x) ||
    !Number.isFinite(candidate.y) ||
    !Number.isFinite(last.x) ||
    !Number.isFinite(last.y)
  ) {
    return [];
  }

  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const dx = candidate.x - last.x;
  const dy = candidate.y - last.y;
  const d = Math.hypot(dx, dy);
  const maxDist = Math.min(10, 14 / Math.max(1, safeZoom));
  if (!Number.isFinite(d) || d < 0.4 || d > maxDist) return [];

  const dirX = last.x - prev.x;
  const dirY = last.y - prev.y;
  const dirLen = Math.hypot(dirX, dirY);
  if (!Number.isFinite(dirLen) || dirLen < 0.2) return [];

  const cos = (dirX * dx + dirY * dy) / (dirLen * d);
  if (!Number.isFinite(cos) || cos <= 0.75) return [];

  const safePt: InkPoint = {
    x: round2(candidate.x),
    y: round2(candidate.y),
    pressure: last.pressure,
  };
  if (last.v !== undefined) {
    safePt.v = last.v;
  }
  return [safePt];
}

/**
 * Finaliza los puntos de un trazo a mano alzada en `pointerup`:
 * 1. Aplica `regularizeStrokePoints(rawPts, 0)` sobre los puntos densos (igual que en vista previa).
 * 2. Decima con `decimateStrokePointsRDP4D` usando epsilon acotado al zoom y `maxSegmentPx = 16`.
 * 3. Redondea a 2 decimales para compactar almacenamiento sin perdida visual incluso al 800%.
 */
export function finalizeFreehandStrokePoints(
  rawPts: InkPoint[],
  zoom = 1
): InkPoint[] {
  if (rawPts.length < 3) return rawPts;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const regularized = regularizeStrokePoints(rawPts, 0);
  const epsilon = Math.min(0.18, 0.7 / Math.max(1, safeZoom));
  const decimated = decimateStrokePointsRDP4D(regularized, epsilon, 16);
  return decimated.map((pt) => {
    const out: InkPoint = {
      x: round2(pt.x),
      y: round2(pt.y),
      pressure: pt.pressure,
    };
    if (pt.v !== undefined) out.v = pt.v;
    if (pt.tiltX !== undefined) out.tiltX = pt.tiltX;
    if (pt.tiltY !== undefined) out.tiltY = pt.tiltY;
    if (pt.timestamp !== undefined) out.timestamp = pt.timestamp;
    return out;
  });
}

export function buildStraightLineInkPoints(
  origin: InkPoint,
  end: { x: number; y: number; pressure?: number },
  stepPx = 4
): InkPoint[] {
  const dist = Math.hypot(end.x - origin.x, end.y - origin.y);
  if (dist < 1) {
    return [{ x: round2(origin.x), y: round2(origin.y), pressure: 0.5 }];
  }
  const steps = Math.max(2, Math.ceil(dist / stepPx));
  const pts: InkPoint[] = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push({
      x: round2(origin.x + (end.x - origin.x) * t),
      y: round2(origin.y + (end.y - origin.y) * t),
      pressure: 0.5,
    });
  }
  return pts;
}

/**
 * Calcula el cuadro delimitador (Bounding Box) de una lista de puntos
 */
export function computeStrokeBBox(
  points: { x: number; y: number }[],
  padding = 10
) {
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
 * Configura el patrón de línea (Sólido, Discontinuo, Punteado) en el contexto 2D
 */
function applyLineDash(
  ctx: CanvasRenderingContext2D,
  lineStyle: StrokeLineStyle = 'solid',
  size: number,
  isSinglePoint = false
) {
  if (isSinglePoint) {
    ctx.setLineDash([]);
    ctx.lineCap = 'round';
    return;
  }
  if (lineStyle === 'dashed') {
    ctx.setLineDash([Math.max(6, size * 3.2), Math.max(4, size * 2.2)]);
    ctx.lineCap = 'round';
  } else if (lineStyle === 'dotted') {
    ctx.setLineDash([0.1, Math.max(4, size * 2.4)]);
    ctx.lineCap = 'round';
  } else {
    ctx.setLineDash([]);
    ctx.lineCap = 'round';
  }
}

export interface Path2DTarget {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean
  ): void;
  closePath(): void;
}

export interface FountainPenBuildOptions {
  initialArcLength?: number;
  skipExitTaper?: boolean;
  preStabilized?: boolean;
  preRegularized?: boolean;
  useHardwarePressure?: boolean;
  /** Respuesta a la velocidad del trazado (0 - 100): lento más grueso, rápido más fino */
  velocityResponse?: number;
  /** Destino alternativo (p. ej. grabador vectorial para exportación PDF) */
  targetPath?: Path2DTarget;
}

/**
 * Genera el Path2D caligráfico de la Pluma Estilográfica con:
 * - Subdivisión Catmull-Rom centrípeta (α = 0.5) libre de sobreimpulsos y bucles espurios
 * - Rampa inicial proporcional al grosor, modulación dinámica por velocidad/curvatura y estrechamiento suave al soltar
 * - Segmentación libre de cruces en X (sin bug off-by-one) y cápsulas convexas en giros cerrados (cero huecos nonzero)
 * - Sin uso de presión de hardware (trazado limpio y uniforme con tableta Wacom y ratón)
 */
export function buildFountainPenPath(
  rawPoints: InkPoint[],
  size: number,
  tipSharpnessPercent = 50,
  pressureSensitivityPercent = 50,
  stabilizationPercent = 0,
  optionsOrArcLen: number | FountainPenBuildOptions = 0
): Path2D {
  const opts: FountainPenBuildOptions =
    typeof optionsOrArcLen === 'number'
      ? { initialArcLength: optionsOrArcLen }
      : optionsOrArcLen;

  const path = (opts.targetPath ?? new Path2D()) as Path2D;
  if (rawPoints.length === 0) return path;

  const initialArcLength = opts.initialArcLength ?? 0;
  const skipExitTaper = Boolean(opts.skipExitTaper);
  const preStabilized = Boolean(opts.preStabilized);
  const preRegularized = Boolean(opts.preRegularized);
  const useHardwarePressure = Boolean(opts.useHardwarePressure);
  const hasExplicitVelResp =
    typeof opts.velocityResponse === 'number' && Number.isFinite(opts.velocityResponse);
  const velFactor = hasExplicitVelResp
    ? Math.max(0, Math.min(1, opts.velocityResponse! / 100))
    : 0;

  const tipFactor = Math.max(0, Math.min(1, tipSharpnessPercent / 100));
  const pressFactor = Math.max(0, Math.min(1, pressureSensitivityPercent / 100));

  const baseRadius = Math.max(0.42, size / 2);
  const startRatio =
    pressFactor <= 0.001
      ? 1
      : Math.max(0.36, Math.min(0.95, 1 - pressFactor * (0.68 - tipFactor * 0.34)));
  const exitRatio =
    pressFactor <= 0.001
      ? 1
      : Math.max(0.28, Math.min(0.92, startRatio * (0.78 + tipFactor * 0.16)));
  const maxRatio = 1 + pressFactor * 0.16;

  // 1. Filtrar puntos duplicados escalando el umbral al grosor activo (soporta puntas finas 0.10-0.12 mm)
  const minFilterDist = Math.max(0.25, Math.min(0.75, size * 0.35));
  const filtered: InkPoint[] = [rawPoints[0]];
  for (let i = 1; i < rawPoints.length; i++) {
    const prev = filtered[filtered.length - 1];
    const curr = rawPoints[i];
    const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    if (dist >= minFilterDist) {
      filtered.push(curr);
    } else if (i === rawPoints.length - 1) {
      if (dist < minFilterDist * 0.5 && filtered.length > 1) {
        filtered[filtered.length - 1] = curr;
      } else {
        filtered.push(curr);
      }
    }
  }

  if (filtered.length === 1) {
    const p = filtered[0];
    const r = baseRadius * 0.92;
    path.moveTo(p.x + r, p.y);
    path.arc(p.x, p.y, r, 0, Math.PI * 2, false);
    return path;
  }

  // 2. Regularización simétrica sin encogimiento (Taubin λ-μ + pulido monótono).
  // Si el trazo ya fue regularizado antes de la decimación (preRegularized), omitir una segunda pasada
  // sobre vértices espaciados para evitar aplanamiento en pointerup. Si solo tiene preStabilized (legado),
  // usar pasada base (0%) para compatibilidad total con trazos antiguos.
  const smoothed =
    !preRegularized && filtered.length >= 3
      ? regularizeStrokePoints(filtered, preStabilized ? 0 : stabilizationPercent)
      : filtered;

  // 3. Subdivisión Catmull-Rom centrípeta (α = 0.5) libre de sobreimpulsos y proporcional al grosor
  interface SamplePt {
    x: number;
    y: number;
    v: number;
    p: number;
    s: number;
    curvature: number;
  }

  const samples: SamplePt[] = [];
  const stepPx = Math.max(0.45, Math.min(1.4, size * 0.32));

  const pushSample = (x: number, y: number, v: number, p: number) => {
    if (samples.length === 0) {
      samples.push({ x, y, v, p, s: initialArcLength, curvature: 0 });
      return;
    }
    const prev = samples[samples.length - 1];
    const ds = Math.hypot(x - prev.x, y - prev.y);
    if (ds < 0.08) return;
    samples.push({ x, y, v, p, s: prev.s + ds, curvature: 0 });
  };

  const lerpVal = (a: number, b: number, ta: number, tb: number, t: number) =>
    tb - ta < 1e-6 ? a : ((tb - t) / (tb - ta)) * a + ((t - ta) / (tb - ta)) * b;

  pushSample(
    smoothed[0].x,
    smoothed[0].y,
    smoothed[0].v ?? 0.55,
    smoothed[0].pressure ?? 0.5
  );

  for (let i = 0; i < smoothed.length - 1; i++) {
    const p0 = smoothed[Math.max(0, i - 1)];
    const p1 = smoothed[i];
    const p2 = smoothed[i + 1];
    const p3 = smoothed[Math.min(smoothed.length - 1, i + 2)];

    const d01 = Math.max(1e-4, Math.hypot(p1.x - p0.x, p1.y - p0.y));
    const d12 = Math.max(1e-4, Math.hypot(p2.x - p1.x, p2.y - p1.y));
    const d23 = Math.max(1e-4, Math.hypot(p3.x - p2.x, p3.y - p2.y));

    const t0 = 0;
    const t1 = t0 + Math.sqrt(d01);
    const t2 = t1 + Math.sqrt(d12);
    const t3 = t2 + Math.sqrt(d23);

    const subdivisions = Math.min(36, Math.max(1, Math.ceil(d12 / stepPx)));
    const v1 = p1.v ?? 0.55;
    const v2 = p2.v ?? 0.55;
    const pr1 = p1.pressure ?? 0.5;
    const pr2 = p2.pressure ?? 0.5;

    for (let step = 1; step <= subdivisions; step++) {
      const u = step / subdivisions;
      const t = t1 + (t2 - t1) * u;

      const a1x = lerpVal(p0.x, p1.x, t0, t1, t);
      const a1y = lerpVal(p0.y, p1.y, t0, t1, t);
      const a2x = lerpVal(p1.x, p2.x, t1, t2, t);
      const a2y = lerpVal(p1.y, p2.y, t1, t2, t);
      const a3x = lerpVal(p2.x, p3.x, t2, t3, t);
      const a3y = lerpVal(p2.y, p3.y, t2, t3, t);

      const b1x = lerpVal(a1x, a2x, t0, t2, t);
      const b1y = lerpVal(a1y, a2y, t0, t2, t);
      const b2x = lerpVal(a2x, a3x, t1, t3, t);
      const b2y = lerpVal(a2y, a3y, t1, t3, t);

      const cx = lerpVal(b1x, b2x, t1, t2, t);
      const cy = lerpVal(b1y, b2y, t1, t2, t);
      const cv = v1 + (v2 - v1) * u;
      const cp = pr1 + (pr2 - pr1) * u;
      pushSample(cx, cy, cv, cp);
    }
  }

  if (samples.length < 2) {
    const p = samples[0] || { x: rawPoints[0].x, y: rawPoints[0].y };
    const r = baseRadius * 0.92;
    path.moveTo(p.x + r, p.y);
    path.arc(p.x, p.y, r, 0, Math.PI * 2, false);
    return path;
  }

  const totalEndArc = samples[samples.length - 1].s;
  const strokeSpanArc = totalEndArc - initialArcLength;

  // 4. Estimar curvatura local con ventana proporcional al grosor (incluye trazos finos 0.10-0.12 mm)
  const curvWindowPx = Math.max(2.0, Math.min(8, size * 2.2));
  const stride = Math.max(1, Math.round(curvWindowPx / stepPx));
  for (let i = stride; i < samples.length - stride; i++) {
    const prev = samples[i - stride];
    const curr = samples[i];
    const next = samples[i + stride];
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 > 0.001 && l2 > 0.001) {
      const cosAngle = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
      curr.curvature = (1 - cosAngle) * 0.5;
    }
  }

  // 5. Perfil de radio dinámico: rampa inicial proporcional + respuesta a velocidad + curvatura + estrechamiento suave al soltar
  // Calibrado para que tanto puntas finas (0.11 mm) como gruesas alcancen el grosor nominal 1.0x en letras cortas.
  const rampDist = Math.max(3.8, Math.min(24, size * 4.5 + 1.2));
  const exitDist = Math.max(3.2, Math.min(20, size * 3.8 + 1.0));
  const radii = new Float64Array(samples.length);

  for (let i = 0; i < samples.length; i++) {
    const sp = samples[i];
    if (pressFactor <= 0.001 && (!hasExplicitVelResp || velFactor <= 0.001)) {
      radii[i] = baseRadius;
      continue;
    }

    const flowProgress = 1 - Math.exp(-2.6 * (sp.s / Math.max(1, rampDist)));
    const entryRatio =
      pressFactor <= 0.001 ? 1 : startRatio + (maxRatio - startRatio) * flowProgress;

    let dynamicMod: number;
    if (hasExplicitVelResp) {
      if (velFactor <= 0.001) {
        dynamicMod = 1;
      } else {
        // Respuesta calibrada a la velocidad del trazado:
        // trazo lento (~0.08 px/ms) mas grueso, medio (~0.45 px/ms) intermedio, rapido (~1.0+ px/ms) mas fino
        const speedNorm = Math.max(0, Math.min(1, (sp.v - 0.08) / 0.95));
        const speedCurve = Math.pow(speedNorm, 0.72);
        const slowBoost = 1 + 0.28 * velFactor;
        const fastThin = 1 - 0.68 * velFactor;
        dynamicMod = slowBoost + (fastThin - slowBoost) * speedCurve;
      }
    } else if (useHardwarePressure) {
      // Compatibilidad heredada para trazos antiguos guardados con presion fisica de lapiz
      const pNorm = Math.max(0.05, Math.min(1.0, sp.p));
      const pCurve = Math.pow(pNorm, 0.85);
      const pressureTarget = 0.42 + pCurve * 0.96;
      dynamicMod = 1 + (pressureTarget - 1) * pressFactor;
    } else {
      // Compatibilidad heredada para trazos antiguos sin campo velocityResponse
      const speedNorm = Math.max(0, Math.min(1, (sp.v - 0.06) / 0.78));
      const speedContrast = (0.55 + 0.45 * tipFactor) * pressFactor;
      dynamicMod = 1 + (0.16 - 0.36 * speedNorm) * speedContrast;
    }

    // Ligera modulación orgánica en giros pronunciados
    const turnModulation = 1 - Math.min(0.2, sp.curvature * 0.42) * pressFactor;

    let ratio = entryRatio * dynamicMod * turnModulation;

    // Estrechamiento suave al soltar en el remate final del trazo
    if (!skipExitTaper && pressFactor > 0.001 && strokeSpanArc > 3.5) {
      const distFromEnd = Math.max(0, totalEndArc - sp.s);
      const effExitDist = Math.min(exitDist, strokeSpanArc * 0.36);
      if (distFromEnd < effExitDist * 2.2) {
        const exitProgress = 1 - Math.exp(-2.6 * (distFromEnd / Math.max(1, effExitDist)));
        const exitFactor = exitRatio + (1 - exitRatio) * exitProgress;
        ratio *= exitFactor;
      }
    }

    radii[i] = Math.max(baseRadius * 0.22, Math.min(baseRadius * 1.42, baseRadius * ratio));
  }

  // 6. Filtrado Gaussiano suave sobre los radios
  for (let pass = 0; pass < 3; pass++) {
    let prevR = radii[0];
    for (let i = 1; i < radii.length - 1; i++) {
      const currR = radii[i];
      const nextR = radii[i + 1];
      radii[i] = prevR * 0.25 + currR * 0.5 + nextR * 0.25;
      prevR = currR;
    }
  }

  // 7. Calcular tangentes, normales unitarias y bordes laterales izquierdo/derecho
  const n = samples.length;
  const nxArr = new Float64Array(n);
  const nyArr = new Float64Array(n);
  const txArr = new Float64Array(n);
  const tyArr = new Float64Array(n);
  const lxArr = new Float64Array(n);
  const lyArr = new Float64Array(n);
  const rxArr = new Float64Array(n);
  const ryArr = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const pPrev = samples[Math.max(0, i - 1)];
    const pNext = samples[Math.min(n - 1, i + 1)];
    const dx = pNext.x - pPrev.x;
    const dy = pNext.y - pPrev.y;
    const len = Math.hypot(dx, dy);
    if (len > 0.0001) {
      const tx = dx / len;
      const ty = dy / len;
      txArr[i] = tx;
      tyArr[i] = ty;
      nxArr[i] = ty;
      nyArr[i] = -tx;
    } else if (i > 0) {
      txArr[i] = txArr[i - 1];
      tyArr[i] = tyArr[i - 1];
      nxArr[i] = nxArr[i - 1];
      nyArr[i] = nyArr[i - 1];
    } else {
      txArr[i] = 1;
      tyArr[i] = 0;
      nxArr[i] = 0;
      nyArr[i] = -1;
    }
    lxArr[i] = samples[i].x + nxArr[i] * radii[i];
    lyArr[i] = samples[i].y + nyArr[i] * radii[i];
    rxArr[i] = samples[i].x - nxArr[i] * radii[i];
    ryArr[i] = samples[i].y - nyArr[i] * radii[i];
  }

  // 8. Construir cintas continuas horarias (+1) libres de cruces en X y huecos nonzero
  const p0 = samples[0];
  const r0 = radii[0];
  path.moveTo(p0.x + r0, p0.y);
  path.arc(p0.x, p0.y, r0, 0, Math.PI * 2, false);

  let segStart = 0;
  while (segStart < n - 1) {
    const firstNext = segStart + 1;
    const firstDot = txArr[firstNext] * txArr[segStart] + tyArr[firstNext] * tyArr[segStart];
    const firstLDot =
      (lxArr[firstNext] - lxArr[segStart]) * txArr[segStart] +
      (lyArr[firstNext] - lyArr[segStart]) * tyArr[segStart];
    const firstRDot =
      (rxArr[firstNext] - rxArr[segStart]) * txArr[segStart] +
      (ryArr[firstNext] - ryArr[segStart]) * tyArr[segStart];

    // Si este único paso tiene un giro extremo o pliegue del borde interno (r > R),
    // emitir una cápsula convexa alineada a la cuerda (estrictamente horaria +1, imposible de cruzarse)
    if (firstDot < 0.84 || firstLDot <= 0.05 || firstRDot <= 0.05) {
      const pa = samples[segStart];
      const pb = samples[firstNext];
      const ra = radii[segStart];
      const rb = radii[firstNext];
      const cdx = pb.x - pa.x;
      const cdy = pb.y - pa.y;
      const clen = Math.hypot(cdx, cdy);
      if (clen > 0.001) {
        const cnx = cdy / clen;
        const cny = -cdx / clen;
        path.moveTo(pa.x + cnx * ra, pa.y + cny * ra);
        path.lineTo(pb.x + cnx * rb, pb.y + cny * rb);
        path.lineTo(pb.x - cnx * rb, pb.y - cny * rb);
        path.lineTo(pa.x - cnx * ra, pa.y - cny * ra);
        path.closePath();
      }
      path.moveTo(pb.x + rb, pb.y);
      path.arc(pb.x, pb.y, rb, 0, Math.PI * 2, false);
      segStart = firstNext;
      continue;
    }

    // Extender cinta evaluando nextIdx ANTES de avanzar segEnd (corrige bug off-by-one)
    let segEnd = firstNext;
    const startTx = txArr[segStart];
    const startTy = tyArr[segStart];

    while (segEnd < n - 1 && segEnd - segStart < 32) {
      const nextIdx = segEnd + 1;
      const prevDot = txArr[nextIdx] * txArr[segEnd] + tyArr[nextIdx] * tyArr[segEnd];
      const totalDot = txArr[nextIdx] * startTx + tyArr[nextIdx] * startTy;
      if (prevDot < 0.92 || totalDot < 0.78) {
        break;
      }
      const lDot =
        (lxArr[nextIdx] - lxArr[segEnd]) * txArr[segEnd] +
        (lyArr[nextIdx] - lyArr[segEnd]) * tyArr[segEnd];
      const rDot =
        (rxArr[nextIdx] - rxArr[segEnd]) * txArr[segEnd] +
        (ryArr[nextIdx] - ryArr[segEnd]) * tyArr[segEnd];
      if (lDot <= 0.05 || rDot <= 0.05) {
        break;
      }
      segEnd = nextIdx;
    }

    // Borde izquierdo (de segStart a segEnd) con curvas cuadráticas suaves
    path.moveTo(lxArr[segStart], lyArr[segStart]);
    if (segEnd - segStart === 1) {
      path.lineTo(lxArr[segEnd], lyArr[segEnd]);
    } else {
      for (let i = segStart + 1; i < segEnd; i++) {
        const cx = lxArr[i];
        const cy = lyArr[i];
        path.quadraticCurveTo(cx, cy, (cx + lxArr[i + 1]) * 0.5, (cy + lyArr[i + 1]) * 0.5);
      }
      path.lineTo(lxArr[segEnd], lyArr[segEnd]);
    }

    // Conexión hacia el borde derecho en segEnd y curva cuadrática de regreso a segStart
    path.lineTo(rxArr[segEnd], ryArr[segEnd]);

    if (segEnd - segStart === 1) {
      path.lineTo(rxArr[segStart], ryArr[segStart]);
    } else {
      for (let i = segEnd - 1; i > segStart; i--) {
        const cx = rxArr[i];
        const cy = ryArr[i];
        path.quadraticCurveTo(cx, cy, (cx + rxArr[i - 1]) * 0.5, (cy + ryArr[i - 1]) * 0.5);
      }
      path.lineTo(rxArr[segStart], ryArr[segStart]);
    }
    path.closePath();

    // Tapa circular en la articulación / final del tramo
    const pe = samples[segEnd];
    const re = radii[segEnd];
    path.moveTo(pe.x + re, pe.y);
    path.arc(pe.x, pe.y, re, 0, Math.PI * 2, false);

    segStart = segEnd;
  }

  return path;
}

/**
 * Dibuja una curva suavizada por puntos usando curvas cuadráticas en el contexto 2D
 */
function traceSmoothCurve(ctx: CanvasRenderingContext2D, points: { x: number; y: number }[]) {
  if (points.length === 0) return;
  ctx.beginPath();
  if (points.length === 1) {
    ctx.moveTo(points[0].x, points[0].y);
    ctx.lineTo(points[0].x + 0.1, points[0].y + 0.1);
    return;
  }

  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x, last.y);
}

/**
 * Ajusta suavemente un segmento casi horizontal, vertical o a 45 grados (tolerancia +-5 deg)
 */
function snapEndpointNearCardinals(
  origin: { x: number; y: number },
  end: { x: number; y: number },
  toleranceDeg = 5
): { x: number; y: number } {
  const dx = end.x - origin.x;
  const dy = end.y - origin.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return { x: round2(end.x), y: round2(end.y) };
  const rawDeg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
  const cardinals = [0, 45, 90, 135, 180, 225, 270, 315];
  for (const angle of cardinals) {
    const diff = Math.abs(rawDeg - angle);
    const circ = Math.min(diff, 360 - diff);
    if (circ <= toleranceDeg) {
      const rad = (angle * Math.PI) / 180;
      return {
        x: round2(origin.x + dist * Math.cos(rad)),
        y: round2(origin.y + dist * Math.sin(rad)),
      };
    }
  }
  return { x: round2(end.x), y: round2(end.y) };
}

/**
 * Reconocedor conservador para la funcion Draw & Hold en Pluma y Marcador.
 * Reconoce rectas, flechas, triangulos, rectangulos y circulos/elipses;
 * devuelve null si el trazo corresponde a escritura libre o garabatos no geometricos.
 */
export function recognizeDrawAndHoldShape(rawPoints: InkPoint[]): {
  shapeKind: 'line' | 'arrow' | 'rectangle' | 'ellipse' | 'triangle';
  shapePoints: { x: number; y: number }[];
} | null {
  if (rawPoints.length < 3) return null;

  const first = rawPoints[0];
  const last = rawPoints[rawPoints.length - 1];
  const directDist = Math.hypot(last.x - first.x, last.y - first.y);

  let pathLength = 0;
  for (let i = 1; i < rawPoints.length; i++) {
    pathLength += Math.hypot(
      rawPoints[i].x - rawPoints[i - 1].x,
      rawPoints[i].y - rawPoints[i - 1].y
    );
  }
  if (pathLength < 22) return null;

  const bbox = computeStrokeBBox(rawPoints, 0);
  const width = bbox.maxX - bbox.minX;
  const height = bbox.maxY - bbox.minY;
  const diag = Math.hypot(width, height);
  if (diag < 18) return null;

  // 1. Detectar linea recta limpia
  if (directDist >= 18 && directDist / pathLength > 0.88) {
    const p1 = { x: round2(first.x), y: round2(first.y) };
    const p2 = snapEndpointNearCardinals(p1, last, 5);
    return {
      shapeKind: 'line',
      shapePoints: [p1, p2],
    };
  }

  // 2. Detectar flecha: cuerpo recto hasta un vertice lejano + punta/gancho que revierte hacia atras
  const minTipIdx = Math.max(2, Math.floor(rawPoints.length * 0.45));
  let tipIdx = -1;
  let maxTipDist = 0;
  for (let i = minTipIdx; i < rawPoints.length - 2; i++) {
    const d = Math.hypot(rawPoints[i].x - first.x, rawPoints[i].y - first.y);
    if (d > maxTipDist) {
      maxTipDist = d;
      tipIdx = i;
    }
  }
  if (tipIdx >= 2 && maxTipDist >= 28) {
    let shaftLen = 0;
    for (let i = 1; i <= tipIdx; i++) {
      shaftLen += Math.hypot(
        rawPoints[i].x - rawPoints[i - 1].x,
        rawPoints[i].y - rawPoints[i - 1].y
      );
    }
    const tailLen = pathLength - shaftLen;
    if (
      shaftLen > 0 &&
      maxTipDist / shaftLen > 0.86 &&
      tailLen >= Math.max(10, maxTipDist * 0.08) &&
      tailLen <= maxTipDist * 1.25
    ) {
      const tip = rawPoints[tipIdx];
      const ux = (tip.x - first.x) / maxTipDist;
      const uy = (tip.y - first.y) / maxTipDist;
      let hasBackwardBarb = false;
      let maxTailDistFromTip = 0;
      for (let i = tipIdx + 1; i < rawPoints.length; i++) {
        const vx = rawPoints[i].x - tip.x;
        const vy = rawPoints[i].y - tip.y;
        const distFromTip = Math.hypot(vx, vy);
        if (distFromTip > maxTailDistFromTip) maxTailDistFromTip = distFromTip;
        if (distFromTip >= 8) {
          const cosBack = (vx * ux + vy * uy) / distFromTip;
          if (cosBack < -0.35) {
            hasBackwardBarb = true;
          }
        }
      }
      if (hasBackwardBarb && maxTailDistFromTip <= maxTipDist * 0.55) {
        const p1 = { x: round2(first.x), y: round2(first.y) };
        const p2 = snapEndpointNearCardinals(p1, tip, 5);
        return {
          shapeKind: 'arrow',
          shapePoints: [p1, p2],
        };
      }
    }
  }

  // 3. Para figuras cerradas exigir cierre real entre inicio y fin (evita falsos positivos en letras abiertas)
  const isClosed = directDist < Math.max(40, diag * 0.36);
  if (!isClosed || width < 14 || height < 14) {
    return null;
  }

  // Verificar que el perimetro recorrido sea coherente con una figura simple (no un garabato multiple)
  const rectPerimeter = 2 * (width + height);
  if (pathLength < rectPerimeter * 0.55 || pathLength > rectPerimeter * 1.75) {
    return null;
  }

  const corners = detectDominantCorners(rawPoints, diag);

  // Metricas normalizadas de ajuste contra elipse y rectangulo + ocupacion de las 4 esquinas del bbox
  const cx = (bbox.minX + bbox.maxX) / 2;
  const cy = (bbox.minY + bbox.maxY) / 2;
  const rx = Math.max(1, width / 2);
  const ry = Math.max(1, height / 2);
  let radialErrorSum = 0;
  let rectErrorSum = 0;
  let cornerMask = 0;

  for (const pt of rawPoints) {
    const nx = (pt.x - cx) / rx;
    const ny = (pt.y - cy) / ry;
    radialErrorSum += Math.abs(Math.hypot(nx, ny) - 1);

    const dRectNorm = Math.min(
      Math.abs(pt.x - bbox.minX) / rx,
      Math.abs(pt.x - bbox.maxX) / rx,
      Math.abs(pt.y - bbox.minY) / ry,
      Math.abs(pt.y - bbox.maxY) / ry
    );
    rectErrorSum += dRectNorm;

    // En una elipse max(min(|nx|,|ny|)) = 0.7071; un cuadrado/rectangulo visita >= 0.72 en sus esquinas
    if (Math.abs(nx) >= 0.72 && Math.abs(ny) >= 0.72) {
      const bit = (nx >= 0 ? 1 : 0) | (ny >= 0 ? 2 : 0);
      cornerMask |= 1 << bit;
    }
  }
  const avgRadialError = radialErrorSum / rawPoints.length;
  const avgRectError = rectErrorSum / rawPoints.length;
  const rectCornersHit =
    ((cornerMask & 1) !== 0 ? 1 : 0) +
    ((cornerMask & 2) !== 0 ? 1 : 0) +
    ((cornerMask & 4) !== 0 ? 1 : 0) +
    ((cornerMask & 8) !== 0 ? 1 : 0);

  // 3a. Triangulo (3 vertices dominantes en figura cerrada que no cubre las 4 esquinas de un cuadrado)
  if (corners.length === 3 && (rectCornersHit < 4 || avgRectError >= 0.11)) {
    const a = corners[0];
    const b = corners[1];
    const c = corners[2];
    const area = Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) * 0.5;
    if (area > width * height * 0.14) {
      return {
        shapeKind: 'triangle',
        shapePoints: [
          { x: round2(a.x), y: round2(a.y) },
          { x: round2(b.x), y: round2(b.y) },
          { x: round2(c.x), y: round2(c.y) },
        ],
      };
    }
  }

  // Analisis PCA 2D ponderado por longitud de arco para distinguir elipses inclinadas vs rectangulos
  let totalSegLen = 0;
  let meanX = 0;
  let meanY = 0;
  for (let i = 1; i < rawPoints.length; i++) {
    const segLen = Math.hypot(rawPoints[i].x - rawPoints[i - 1].x, rawPoints[i].y - rawPoints[i - 1].y);
    if (segLen <= 0) continue;
    totalSegLen += segLen;
    meanX += ((rawPoints[i].x + rawPoints[i - 1].x) / 2) * segLen;
    meanY += ((rawPoints[i].y + rawPoints[i - 1].y) / 2) * segLen;
  }
  if (totalSegLen > 0) {
    meanX /= totalSegLen;
    meanY /= totalSegLen;
  } else {
    meanX = cx;
    meanY = cy;
  }

  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (let i = 1; i < rawPoints.length; i++) {
    const segLen = Math.hypot(rawPoints[i].x - rawPoints[i - 1].x, rawPoints[i].y - rawPoints[i - 1].y);
    if (segLen <= 0) continue;
    const mx = (rawPoints[i].x + rawPoints[i - 1].x) / 2 - meanX;
    const my = (rawPoints[i].y + rawPoints[i - 1].y) / 2 - meanY;
    cxx += mx * mx * segLen;
    cyy += my * my * segLen;
    cxy += mx * my * segLen;
  }

  const pcaTheta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const cosT = Math.cos(pcaTheta);
  const sinT = Math.sin(pcaTheta);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const pt of rawPoints) {
    const dx = pt.x - meanX;
    const dy = pt.y - meanY;
    const u = dx * cosT + dy * sinT;
    const v = -dx * sinT + dy * cosT;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const cu = (minU + maxU) / 2;
  const cv = (minV + maxV) / 2;
  const ru = Math.max(1, (maxU - minU) / 2);
  const rv = Math.max(1, (maxV - minV) / 2);
  const pcx = meanX + cu * cosT - cv * sinT;
  const pcy = meanY + cu * sinT + cv * cosT;

  let pcaRadialSum = 0;
  let pcaRectSum = 0;
  let pcaCornerMask = 0;
  for (const pt of rawPoints) {
    const dx = pt.x - meanX;
    const dy = pt.y - meanY;
    const u = dx * cosT + dy * sinT;
    const v = -dx * sinT + dy * cosT;
    const nu = (u - cu) / ru;
    const nv = (v - cv) / rv;
    pcaRadialSum += Math.abs(Math.hypot(nu, nv) - 1);
    pcaRectSum += Math.min(Math.abs(1 - Math.abs(nu)), Math.abs(1 - Math.abs(nv)));
    if (Math.abs(nu) >= 0.72 && Math.abs(nv) >= 0.72) {
      const bit = (nu >= 0 ? 1 : 0) | (nv >= 0 ? 2 : 0);
      pcaCornerMask |= 1 << bit;
    }
  }
  const pcaRadialError = pcaRadialSum / rawPoints.length;
  const pcaRectError = pcaRectSum / rawPoints.length;
  const pcaRectCornersHit =
    ((pcaCornerMask & 1) !== 0 ? 1 : 0) +
    ((pcaCornerMask & 2) !== 0 ? 1 : 0) +
    ((pcaCornerMask & 4) !== 0 ? 1 : 0) +
    ((pcaCornerMask & 8) !== 0 ? 1 : 0);
  const pcaAspect = Math.max(ru, rv) / Math.max(1, Math.min(ru, rv));

  const aspect = Math.max(width, height) / Math.max(1, Math.min(width, height));

  // 3b. Elipse o Circulo invariante a rotacion: si ajusta claramente mejor en PCA a una elipse y no marca 3+ esquinas reales
  if (
    pcaRadialError < 0.16 &&
    pcaRectCornersHit <= 2 &&
    pcaRadialError < pcaRectError * 0.95 &&
    pcaRadialError < avgRectError * 0.95
  ) {
    if (pcaAspect <= 1.18) {
      const radius = Math.max(12, Math.round((ru + rv) / 2));
      return {
        shapeKind: 'ellipse',
        shapePoints: [
          { x: Math.round(pcx - radius), y: Math.round(pcy - radius) },
          { x: Math.round(pcx + radius), y: Math.round(pcy + radius) },
        ],
      };
    }

    const normAngle = Math.abs(pcaTheta) % Math.PI;
    const distFromCardinal = Math.min(
      normAngle,
      Math.abs(Math.PI / 2 - normAngle),
      Math.abs(Math.PI - normAngle)
    );
    if (distFromCardinal <= (12 * Math.PI) / 180) {
      return {
        shapeKind: 'ellipse',
        shapePoints: [
          { x: round2(bbox.minX), y: round2(bbox.minY) },
          { x: round2(bbox.maxX), y: round2(bbox.maxY) },
        ],
      };
    }

    // Elipse inclinada: conservar su inclinacion real como polilinea cerrada de perimetro rotado
    const rotatedPts: { x: number; y: number }[] = [];
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const lx = Math.cos(a) * ru;
      const ly = Math.sin(a) * rv;
      rotatedPts.push({
        x: round2(pcx + lx * cosT - ly * sinT),
        y: round2(pcy + lx * sinT + ly * cosT),
      });
    }
    return {
      shapeKind: 'ellipse',
      shapePoints: rotatedPts,
    };
  }

  // 3c. Cuadrado o Rectangulo: priorizar cuando el contorno visita 3-4 esquinas o ajusta mejor al marco que a la elipse
  const isRectByCorners = rectCornersHit >= 3 && avgRectError < 0.19 && pcaRadialError >= 0.095;
  const isRectByFit =
    avgRectError < avgRadialError * 0.92 &&
    avgRectError < pcaRadialError * 0.95 &&
    avgRectError < 0.2;
  const isRectByVertices =
    corners.length >= 4 &&
    corners.length <= 6 &&
    avgRectError < 0.16 &&
    avgRadialError >= 0.085 &&
    pcaRadialError >= 0.085;

  if (isRectByCorners || isRectByFit || isRectByVertices) {
    if (aspect <= 1.16) {
      const side = Math.max(24, Math.round((width + height) / 2));
      const half = side / 2;
      return {
        shapeKind: 'rectangle',
        shapePoints: [
          { x: round2(cx - half), y: round2(cy - half) },
          { x: round2(cx + half), y: round2(cy + half) },
        ],
      };
    }
    return {
      shapeKind: 'rectangle',
      shapePoints: [
        { x: round2(bbox.minX), y: round2(bbox.minY) },
        { x: round2(bbox.maxX), y: round2(bbox.maxY) },
      ],
    };
  }

  // 3d. Respaldo Circulo o Elipse alineada
  if (avgRadialError < 0.18 && rectCornersHit <= 2) {
    if (aspect <= 1.22) {
      const radius = Math.max(12, Math.round((width + height) / 4));
      return {
        shapeKind: 'ellipse',
        shapePoints: [
          { x: Math.round(cx - radius), y: Math.round(cy - radius) },
          { x: Math.round(cx + radius), y: Math.round(cy + radius) },
        ],
      };
    }
    return {
      shapeKind: 'ellipse',
      shapePoints: [
        { x: round2(bbox.minX), y: round2(bbox.minY) },
        { x: round2(bbox.maxX), y: round2(bbox.maxY) },
      ],
    };
  }

  // 3e. Respaldo para rectangulos muy irregulares con buen ajuste perimetral
  if (avgRectError < 0.20 && avgRectError < pcaRadialError && corners.length >= 3) {
    return {
      shapeKind: 'rectangle',
      shapePoints: [
        { x: round2(bbox.minX), y: round2(bbox.minY) },
        { x: round2(bbox.maxX), y: round2(bbox.maxY) },
      ],
    };
  }

  return null;
}

/**
 * Encuentra vértices dominantes mediante simplificación Ramer-Douglas-Peucker
 */
function detectDominantCorners(
  points: InkPoint[],
  diag: number
): { x: number; y: number }[] {
  if (points.length < 6) return [];
  const epsilon = Math.max(14, diag * 0.11);

  const rdp = (pts: { x: number; y: number }[]): { x: number; y: number }[] => {
    if (pts.length <= 2) return pts;
    let maxDist = 0;
    let index = 0;
    const start = pts[0];
    const end = pts[pts.length - 1];

    for (let i = 1; i < pts.length - 1; i++) {
      const d = pointToSegmentDistance(pts[i], start, end);
      if (d > maxDist) {
        index = i;
        maxDist = d;
      }
    }

    if (maxDist > epsilon) {
      const left = rdp(pts.slice(0, index + 1));
      const right = rdp(pts.slice(index));
      return [...left.slice(0, -1), ...right];
    }
    return [start, end];
  };

  const simplified = rdp(points);
  // Si el último punto está cerca del primero, fusionarlos
  if (
    simplified.length > 2 &&
    Math.hypot(
      simplified[simplified.length - 1].x - simplified[0].x,
      simplified[simplified.length - 1].y - simplified[0].y
    ) <
      diag * 0.35
  ) {
    simplified.pop();
  }

  return simplified;
}

export function pointToSegmentDistance(
  p: { x: number; y: number },
  v: { x: number; y: number },
  w: { x: number; y: number }
): number {
  const l2 = (w.x - v.x) ** 2 + (w.y - v.y) ** 2;
  if (l2 === 0) return Math.hypot(p.x - v.x, p.y - v.y);
  let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (v.x + t * (w.x - v.x)), p.y - (v.y + t * (w.y - v.y)));
}

/**
 * Subdivide las aristas de una polilínea o polígono cerrado para que el lazo y el borrador
 * detecten colisiones en cualquier tramo de cada segmento recto.
 */
function subdivideLinearSegments(
  vertices: { x: number; y: number }[],
  stepPx = 10
): InkPoint[] {
  if (vertices.length === 0) return [];
  if (vertices.length === 1) {
    return [{ x: vertices[0].x, y: vertices[0].y, pressure: 0.5 }];
  }
  const result: InkPoint[] = [];
  for (let i = 0; i < vertices.length - 1; i++) {
    const a = vertices[i];
    const b = vertices[i + 1];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(dist / stepPx));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      result.push({
        x: round2(a.x + (b.x - a.x) * t),
        y: round2(a.y + (b.y - a.y) * t),
        pressure: 0.5,
      });
    }
  }
  const last = vertices[vertices.length - 1];
  result.push({ x: round2(last.x), y: round2(last.y), pressure: 0.5 });
  return result;
}

/**
 * Calcula una longitud de cabeza de flecha coherente entre renderizado, contorno/bbox y exportacion PDF
 * (evitando puntas gigantes en marcadores gruesos o mayores que el propio cuerpo).
 */
export const ARROW_HEAD_HALF_ANGLE = Math.PI / 7.5;

export function getArrowHeadLength(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  strokeSize = 3
): number {
  const shaftLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const bySize = Math.max(6.5, Math.min(22, strokeSize * 2.5 + 4.0));
  if (shaftLen <= 1) return bySize;
  return Math.min(bySize, Math.max(5.5, shaftLen * 0.22));
}

/**
 * Genera los puntos de contorno de una figura geométrica modificable a partir de su tipo y puntos de control
 */
export function buildShapeOutlinePoints(
  shapeKind: ModifiableShapeKind,
  shapePoints: { x: number; y: number }[],
  strokeSize = 3
): InkPoint[] {
  if (shapeKind === 'point' && shapePoints.length >= 1) {
    return [{ x: round2(shapePoints[0].x), y: round2(shapePoints[0].y), pressure: 0.5 }];
  }

  if (shapePoints.length < 2) return [];

  if (shapeKind === 'line') {
    const [p1, p2] = shapePoints;
    return subdivideLinearSegments([p1, p2], 10);
  }

  if (shapeKind === 'ray') {
    const clipped = clipRayToPage(shapePoints[0], shapePoints[1], 820, 1120);
    if (!clipped) return subdivideLinearSegments([shapePoints[0], shapePoints[1]], 10);
    return subdivideLinearSegments([clipped[0], clipped[1]], 10);
  }

  if (shapeKind === 'infinite-line') {
    const clipped = clipInfiniteLineToPage(shapePoints[0], shapePoints[1], 820, 1120);
    if (!clipped) return subdivideLinearSegments([shapePoints[0], shapePoints[1]], 10);
    return subdivideLinearSegments([clipped[0], clipped[1]], 10);
  }

  if (shapeKind === 'polygon' && shapePoints.length >= 3) {
    return subdivideLinearSegments([...shapePoints, shapePoints[0]], 10);
  }

  if (shapeKind === 'arrow') {
    const [p1, p2] = shapePoints;
    const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
    const headLen = getArrowHeadLength(p1, p2, strokeSize);
    const wing1 = {
      x: round2(p2.x - headLen * Math.cos(angle - ARROW_HEAD_HALF_ANGLE)),
      y: round2(p2.y - headLen * Math.sin(angle - ARROW_HEAD_HALF_ANGLE)),
    };
    const wing2 = {
      x: round2(p2.x - headLen * Math.cos(angle + ARROW_HEAD_HALF_ANGLE)),
      y: round2(p2.y - headLen * Math.sin(angle + ARROW_HEAD_HALF_ANGLE)),
    };
    return subdivideLinearSegments([p1, p2, wing1, p2, wing2], 10);
  }

  if (shapeKind === 'triangle') {
    const p1 = shapePoints[0];
    const p2 = shapePoints[1];
    const p3 = shapePoints[2] || {
      x: (p1.x + p2.x) / 2,
      y: Math.min(p1.y, p2.y) - 80,
    };
    return subdivideLinearSegments([p1, p2, p3, p1], 10);
  }

  // Si un rectángulo o rombo ya fue rotado y almacena sus 4 vértices explícitos
  if ((shapeKind === 'rectangle' || shapeKind === 'diamond') && shapePoints.length === 4) {
    const [v0, v1, v2, v3] = shapePoints;
    return subdivideLinearSegments([v0, v1, v2, v3, v0], 10);
  }

  // Si una elipse ya fue rotada y almacena sus puntos de perímetro explícitos
  if (shapeKind === 'ellipse' && shapePoints.length > 4) {
    return shapePoints.map((p) => ({ x: p.x, y: p.y, pressure: 0.5 }));
  }

  const minX = Math.min(shapePoints[0].x, shapePoints[1].x);
  const maxX = Math.max(shapePoints[0].x, shapePoints[1].x);
  const minY = Math.min(shapePoints[0].y, shapePoints[1].y);
  const maxY = Math.max(shapePoints[0].y, shapePoints[1].y);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  if (shapeKind === 'diamond') {
    return subdivideLinearSegments(
      [
        { x: cx, y: minY },
        { x: maxX, y: cy },
        { x: cx, y: maxY },
        { x: minX, y: cy },
        { x: cx, y: minY },
      ],
      10
    );
  }

  if (shapeKind === 'ellipse') {
    const rx = (maxX - minX) / 2;
    const ry = (maxY - minY) / 2;
    const pts: InkPoint[] = [];
    for (let i = 0; i <= 48; i++) {
      const angle = (i / 48) * Math.PI * 2;
      pts.push({
        x: round2(cx + Math.cos(angle) * rx),
        y: round2(cy + Math.sin(angle) * ry),
        pressure: 0.5,
      });
    }
    return pts;
  }

  if (shapeKind === 'arc' && shapePoints.length >= 3) {
    const center = shapePoints[0];
    const startPt = shapePoints[1];
    const endPt = shapePoints[2];
    const r = Math.hypot(startPt.x - center.x, startPt.y - center.y);
    if (r < 1) return [];
    const startAngle = Math.atan2(startPt.y - center.y, startPt.x - center.x);
    const endAngle = Math.atan2(endPt.y - center.y, endPt.x - center.x);
    let sweep =
      (((endAngle - startAngle) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    if (sweep < 1e-4) sweep = Math.PI * 2;
    const steps = Math.max(12, Math.ceil((sweep * r) / 6));
    const pts: InkPoint[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = startAngle + (i / steps) * sweep;
      pts.push({
        x: round2(center.x + Math.cos(a) * r),
        y: round2(center.y + Math.sin(a) * r),
        pressure: 0.5,
      });
    }
    return pts;
  }

  // rectangle
  return subdivideLinearSegments(
    [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
      { x: minX, y: minY },
    ],
    10
  );
}

const DESKTOP_FOUNTAIN_PATH_CACHE = 1200;
const DESKTOP_REGULARIZED_POINTS_CACHE = 600;
const ANDROID_FOUNTAIN_PATH_CACHE = 400;
const ANDROID_REGULARIZED_POINTS_CACHE = 200;

export function getWritingCacheLimits(userAgent?: string): {
  maxFountainPathCache: number;
  maxRegularizedPointsCache: number;
} {
  const ua =
    userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const isAndroid = /Android/i.test(ua);
  return {
    maxFountainPathCache: isAndroid
      ? ANDROID_FOUNTAIN_PATH_CACHE
      : DESKTOP_FOUNTAIN_PATH_CACHE,
    maxRegularizedPointsCache: isAndroid
      ? ANDROID_REGULARIZED_POINTS_CACHE
      : DESKTOP_REGULARIZED_POINTS_CACHE,
  };
}

const fountainPathCache = new Map<
  InkStroke,
  { key: string; path: Path2D }
>();

const chiselRibbonPathCache = new Map<
  InkStroke,
  { key: string; path: Path2D }
>();

const CHISEL_TILT_RAD = (14 * Math.PI) / 180;

function getChiselNibCorners(pt: { x: number; y: number }, size: number): { x: number; y: number }[] {
  const halfH = Math.max(2, size * 0.5);
  const dxU = Math.sin(CHISEL_TILT_RAD) * halfH;
  const dyU = -Math.cos(CHISEL_TILT_RAD) * halfH;
  const vx = Math.max(2.2, size * 0.14);
  return [
    { x: round2(pt.x + dxU + vx), y: round2(pt.y + dyU) },
    { x: round2(pt.x + dxU - vx), y: round2(pt.y + dyU) },
    { x: round2(pt.x - dxU - vx), y: round2(pt.y - dyU) },
    { x: round2(pt.x - dxU + vx), y: round2(pt.y - dyU) },
  ];
}

function convexHull2D(pts: { x: number; y: number }[]): { x: number; y: number }[] {
  const sorted = [...pts].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const unique: { x: number; y: number }[] = [];
  for (const p of sorted) {
    const prev = unique[unique.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-3) {
      unique.push(p);
    }
  }
  if (unique.length < 3) return unique;

  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: { x: number; y: number }[] = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: { x: number; y: number }[] = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const p = unique[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/**
 * Construye una lista de poligonos convexos consistentes (misma orientacion de devanado)
 * que barren un paralelogramo biselado a lo largo de la polilinea.
 * Rellenados en conjunto con regla 'nonzero' producen una banda continua sin cortes ni costuras en cruces.
 */
export function buildChiselRibbonPolygons(
  points: { x: number; y: number }[],
  size: number
): { x: number; y: number }[][] {
  if (!points || points.length === 0) return [];
  if (points.length === 1) {
    return [convexHull2D(getChiselNibCorners(points[0], size))];
  }

  const polys: { x: number; y: number }[][] = [];
  let prevCorners = getChiselNibCorners(points[0], size);
  for (let i = 1; i < points.length; i++) {
    const nextCorners = getChiselNibCorners(points[i], size);
    const hull = convexHull2D([...prevCorners, ...nextCorners]);
    if (hull.length >= 3) {
      polys.push(hull);
    }
    prevCorners = nextCorners;
  }
  if (polys.length === 0) {
    return [convexHull2D(getChiselNibCorners(points[0], size))];
  }
  return polys;
}

/**
 * Construye un unico Path2D con la envolvente continua de punta biselada (paralelogramo).
 */
export function buildChiselRibbonPath(
  points: { x: number; y: number }[],
  size: number,
  targetPath?: Path2DTarget
): Path2D {
  const path = (targetPath || new Path2D()) as Path2D;
  const polys = buildChiselRibbonPolygons(points, size);
  for (const poly of polys) {
    if (poly.length < 3) continue;
    path.moveTo(poly[0].x, poly[0].y);
    for (let i = 1; i < poly.length; i++) {
      path.lineTo(poly[i].x, poly[i].y);
    }
    path.closePath();
  }
  return path;
}

const regularizedPointsCache = new Map<
  InkStroke,
  { key: string; points: InkPoint[] }
>();

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * Libera caches de geometria (Path2D y puntos regularizados) al cerrar o cambiar de cuaderno.
 */
export function clearWritingRenderCaches(): void {
  fountainPathCache.clear();
  chiselRibbonPathCache.clear();
  regularizedPointsCache.clear();
}

/**
 * Renderiza un trazo individual (Pluma, Bolígrafo, Marcador o Forma Modificable) en un contexto 2D
 */
export function renderWritingStroke(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
  options?: {
    paperIsDark?: boolean;
    paperColor?: string;
    useCompositeMultiply?: boolean;
    forceFullAlpha?: boolean;
  }
) {
  if (!stroke.points || stroke.points.length === 0) return;

  ctx.save();
  const lineStyle: StrokeLineStyle = stroke.lineStyle || 'solid';
  const size =
    stroke.sizeMm && stroke.sizeMm > 0
      ? mmToPx(stroke.sizeMm, stroke.tool === 'highlighter' ? 'highlighter' : 'pen')
      : Math.max(1, stroke.size || 2);

  if (options?.forceFullAlpha) {
    ctx.globalAlpha = 1;
  } else if (stroke.tool === 'highlighter') {
    const paperIsDark = Boolean(options?.paperIsDark);
    if (options?.useCompositeMultiply && !paperIsDark) {
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = stroke.opacity ?? 0.42;
    } else {
      ctx.globalAlpha = stroke.opacity ?? 0.38;
    }
  } else {
    ctx.globalAlpha = stroke.opacity ?? 1;
  }

  // 1. Renderizado de Figuras Geométricas Modificables ('shape') o encajadas via Draw & Hold
  if (stroke.shapeKind && stroke.shapePoints && stroke.shapePoints.length >= 1) {
    const kind = stroke.shapeKind;
    const pts = stroke.shapePoints;
    const isGuide = Boolean(stroke.isConstructionGuide);
    const effStyle: StrokeLineStyle =
      isGuide && lineStyle === 'solid' ? 'dashed' : lineStyle;

    if (isGuide) {
      ctx.globalAlpha = Math.max(0.25, (ctx.globalAlpha || 1) * 0.48);
    }

    if (kind === 'point') {
      const p = pts[0];
      const r = Math.max(2.0, Math.min(4.8, size * 0.95 + 1.05));
      const lw = Math.max(1.15, Math.min(2.6, size * 0.85));
      ctx.fillStyle = options?.paperColor
        ? resolvePaperBackgroundHex(options.paperColor)
        : options?.paperIsDark
        ? '#18181b'
        : '#ffffff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = lw;
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (pts.length < 2) {
      ctx.restore();
      return;
    }

    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = isGuide ? Math.max(1.25, size * 0.85) : size;
    ctx.lineJoin = stroke.isStudyTape ? 'bevel' : 'round';
    applyLineDash(ctx, effStyle, size);
    if (stroke.isStudyTape) {
      ctx.lineCap = 'butt';
    }

    if (stroke.isStudyTape || (stroke.tool === 'highlighter' && stroke.highlighterTip === 'chisel')) {
      if (kind === 'line' || kind === 'arrow') {
        const [p1, p2] = pts;
        const ribbonPath = buildChiselRibbonPath([p1, p2], size);
        if (stroke.isStudyTape) {
          const shadowOffsetY = Math.max(2.5, size * 0.14);
          ctx.save();
          ctx.translate(0, shadowOffsetY);
          ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
          ctx.fill(ribbonPath, 'nonzero');
          ctx.restore();
        }
        ctx.fillStyle = stroke.color;
        ctx.fill(ribbonPath, 'nonzero');

        if (kind === 'arrow') {
          const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
          const headLen = getArrowHeadLength(p1, p2, size);
          const w1x = p2.x - headLen * Math.cos(angle - ARROW_HEAD_HALF_ANGLE);
          const w1y = p2.y - headLen * Math.sin(angle - ARROW_HEAD_HALF_ANGLE);
          const w2x = p2.x - headLen * Math.cos(angle + ARROW_HEAD_HALF_ANGLE);
          const w2y = p2.y - headLen * Math.sin(angle + ARROW_HEAD_HALF_ANGLE);
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(w1x, w1y);
          ctx.lineTo(p2.x, p2.y);
          ctx.lineTo(w2x, w2y);
          ctx.stroke();
        }
        ctx.restore();
        return;
      }
    }

    ctx.beginPath();
    if (kind === 'ray' || kind === 'infinite-line') {
      const clipped =
        kind === 'ray'
          ? clipRayToPage(pts[0], pts[1], 820, 1120)
          : clipInfiniteLineToPage(pts[0], pts[1], 820, 1120);
      if (clipped) {
        ctx.moveTo(clipped[0].x, clipped[0].y);
        ctx.lineTo(clipped[1].x, clipped[1].y);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }
    if (kind === 'arc' && pts.length >= 3) {
      const center = pts[0];
      const startPt = pts[1];
      const endPt = pts[2];
      const r = Math.hypot(startPt.x - center.x, startPt.y - center.y);
      if (r >= 1) {
        const startAngle = Math.atan2(startPt.y - center.y, startPt.x - center.x);
        const endAngle = Math.atan2(endPt.y - center.y, endPt.x - center.x);
        let sweep =
          (((endAngle - startAngle) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        if (sweep < 1e-4) sweep = Math.PI * 2;
        ctx.arc(center.x, center.y, r, startAngle, startAngle + sweep, false);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }
    if (kind === 'polygon' && pts.length >= 3) {
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (kind === 'line' || kind === 'arrow') {
      const [p1, p2] = pts;
      if (kind === 'arrow') {
        const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        const headLen = getArrowHeadLength(p1, p2, size);
        const w1x = p2.x - headLen * Math.cos(angle - ARROW_HEAD_HALF_ANGLE);
        const w1y = p2.y - headLen * Math.sin(angle - ARROW_HEAD_HALF_ANGLE);
        const w2x = p2.x - headLen * Math.cos(angle + ARROW_HEAD_HALF_ANGLE);
        const w2y = p2.y - headLen * Math.sin(angle + ARROW_HEAD_HALF_ANGLE);

        if (lineStyle === 'solid') {
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.moveTo(w1x, w1y);
          ctx.lineTo(p2.x, p2.y);
          ctx.lineTo(w2x, w2y);
          ctx.stroke();
        } else {
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();

          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(w1x, w1y);
          ctx.lineTo(p2.x, p2.y);
          ctx.lineTo(w2x, w2y);
          ctx.stroke();
        }
      } else {
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }
    } else if (kind === 'triangle') {
      const p1 = pts[0];
      const p2 = pts[1];
      const p3 = pts[2] || { x: (p1.x + p2.x) / 2, y: p1.y - 60 };
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.stroke();
    } else if ((kind === 'rectangle' || kind === 'diamond') && pts.length === 4) {
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.lineTo(pts[2].x, pts[2].y);
      ctx.lineTo(pts[3].x, pts[3].y);
      ctx.closePath();
      ctx.stroke();
    } else if (kind === 'ellipse' && pts.length > 4) {
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.closePath();
      ctx.stroke();
    } else {
      const minX = Math.min(pts[0].x, pts[1].x);
      const maxX = Math.max(pts[0].x, pts[1].x);
      const minY = Math.min(pts[0].y, pts[1].y);
      const maxY = Math.max(pts[0].y, pts[1].y);
      const w = maxX - minX;
      const h = maxY - minY;
      const cx = minX + w / 2;
      const cy = minY + h / 2;

      if (kind === 'ellipse') {
        ctx.ellipse(cx, cy, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
      } else if (kind === 'diamond') {
        ctx.moveTo(cx, minY);
        ctx.lineTo(maxX, cy);
        ctx.lineTo(cx, maxY);
        ctx.lineTo(minX, cy);
        ctx.closePath();
      } else {
        ctx.rect(minX, minY, w, h);
      }
      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  // 2. Pluma Estilográfica con línea sólida -> Caligrafía dinámica por velocidad, curvatura y grosor de punta
  if (
    stroke.tool === 'pen' &&
    stroke.penVariant === 'fountain' &&
    lineStyle === 'solid'
  ) {
    const tipSharp = stroke.tipSharpness ?? 50;
    const pressSens = stroke.pressureSensitivity ?? 50;
    const stab = stroke.stabilization ?? 0;
    const initArcLen = stroke.initialArcLength ?? 0;
    const skipExit = Boolean(stroke.skipExitTaper);
    const preStab = Boolean(stroke.preStabilized);
    const preReg = Boolean(stroke.preRegularized);
    const useHwPress = Boolean(stroke.useHardwarePressure);
    const velResp = stroke.velocityResponse;

    let path: Path2D;
    if (stroke.id !== 'preview') {
      const firstPt = stroke.points[0];
      const lastPt = stroke.points[stroke.points.length - 1];
      const velKey = typeof velResp === 'number' ? velResp : 'leg';
      const cacheKey = `${stroke.points.length}_${size.toFixed(2)}_${tipSharp}_${pressSens}_${stab}_${initArcLen}_${skipExit ? 1 : 0}_${preStab ? 1 : 0}_${preReg ? 1 : 0}_${useHwPress ? 1 : 0}_${velKey}_${firstPt.x.toFixed(1)}_${firstPt.y.toFixed(1)}_${lastPt.x.toFixed(1)}_${lastPt.y.toFixed(1)}`;
      const cached = fountainPathCache.get(stroke);
      if (cached && cached.key === cacheKey) {
        fountainPathCache.delete(stroke);
        fountainPathCache.set(stroke, cached);
        path = cached.path;
      } else {
        path = buildFountainPenPath(stroke.points, size, tipSharp, pressSens, stab, {
          initialArcLength: initArcLen,
          skipExitTaper: skipExit,
          preStabilized: preStab,
          preRegularized: preReg,
          useHardwarePressure: useHwPress,
          velocityResponse: velResp,
        });
        setBoundedMap(
          fountainPathCache,
          stroke,
          { key: cacheKey, path },
          getWritingCacheLimits().maxFountainPathCache
        );
      }
    } else {
      path = buildFountainPenPath(stroke.points, size, tipSharp, pressSens, stab, {
        initialArcLength: initArcLen,
        skipExitTaper: skipExit,
        preStabilized: preStab,
        preRegularized: preReg,
        useHardwarePressure: useHwPress,
        velocityResponse: velResp,
      });
    }

    ctx.fillStyle = stroke.color;
    ctx.fill(path, 'nonzero');
    ctx.restore();
    return;
  }

  // 3. Bolígrafo, Marcador, Cinta de Estudio o trazos discontinuos/punteados (con regularización simétrica cacheada)
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = size;
  ctx.lineJoin = stroke.isStudyTape ? 'bevel' : 'round';
  applyLineDash(ctx, lineStyle, size, stroke.points.length <= 1);
  if (stroke.isStudyTape) {
    ctx.lineCap = 'butt';
  }

  let pointsToDraw = stroke.points;
  if (
    !stroke.preRegularized &&
    (stroke.tool !== 'shape' || stroke.id === 'preview') &&
    stroke.points.length >= 3
  ) {
    const stab = stroke.preStabilized ? 0 : stroke.stabilization ?? 0;
    if (stroke.id !== 'preview') {
      const firstPt = stroke.points[0];
      const lastPt = stroke.points[stroke.points.length - 1];
      const cacheKey = `${stroke.points.length}_${stab}_${firstPt.x.toFixed(1)}_${firstPt.y.toFixed(1)}_${lastPt.x.toFixed(1)}_${lastPt.y.toFixed(1)}`;
      const cached = regularizedPointsCache.get(stroke);
      if (cached && cached.key === cacheKey) {
        regularizedPointsCache.delete(stroke);
        regularizedPointsCache.set(stroke, cached);
        pointsToDraw = cached.points;
      } else {
        pointsToDraw = regularizeStrokePoints(stroke.points, stab);
        setBoundedMap(
          regularizedPointsCache,
          stroke,
          { key: cacheKey, points: pointsToDraw },
          getWritingCacheLimits().maxRegularizedPointsCache
        );
      }
    } else {
      pointsToDraw = regularizeStrokePoints(stroke.points, stab);
    }
  }

  if (
    stroke.isStudyTape ||
    (stroke.tool === 'highlighter' && stroke.highlighterTip === 'chisel' && lineStyle === 'solid')
  ) {
    let ribbonPath: Path2D;
    if (stroke.id !== 'preview' && pointsToDraw.length > 0) {
      const firstPt = pointsToDraw[0];
      const lastPt = pointsToDraw[pointsToDraw.length - 1];
      const cacheKey = `${pointsToDraw.length}_${size.toFixed(2)}_${firstPt.x.toFixed(1)}_${firstPt.y.toFixed(1)}_${lastPt.x.toFixed(1)}_${lastPt.y.toFixed(1)}`;
      const cached = chiselRibbonPathCache.get(stroke);
      if (cached && cached.key === cacheKey) {
        chiselRibbonPathCache.delete(stroke);
        chiselRibbonPathCache.set(stroke, cached);
        ribbonPath = cached.path;
      } else {
        ribbonPath = buildChiselRibbonPath(pointsToDraw, size);
        setBoundedMap(
          chiselRibbonPathCache,
          stroke,
          { key: cacheKey, path: ribbonPath },
          getWritingCacheLimits().maxFountainPathCache
        );
      }
    } else {
      ribbonPath = buildChiselRibbonPath(pointsToDraw, size);
    }

    if (stroke.isStudyTape) {
      const shadowOffsetY = Math.max(2.5, size * 0.14);
      ctx.save();
      ctx.translate(0, shadowOffsetY);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
      ctx.fill(ribbonPath, 'nonzero');
      ctx.restore();
    }

    ctx.fillStyle = stroke.color;
    ctx.fill(ribbonPath, 'nonzero');
    ctx.restore();
    return;
  }

  traceSmoothCurve(ctx, pointsToDraw);
  ctx.stroke();

  ctx.restore();
}

/**
 * Determina si un trazo pertenece a la capa inferior (Marcador por defecto, o cualquier trazo
 * enviado explícitamente al fondo mediante la herramienta de Selección).
 */
export function isBackgroundLayerStroke(stroke: InkStroke): boolean {
  if (stroke.layerPlacement === 'back') return true;
  if (stroke.layerPlacement === 'front') return false;
  return stroke.tool === 'highlighter';
}

let sharedHighlighterLayerCanvas: HTMLCanvasElement | null = null;

function renderUniformHighlighterGroup(
  ctx: CanvasRenderingContext2D,
  hlStrokes: InkStroke[],
  paperIsDark: boolean
) {
  if (hlStrokes.length === 0) return;

  if (
    typeof document !== 'undefined' &&
    ctx.canvas &&
    ctx.canvas.width > 0 &&
    ctx.canvas.height > 0 &&
    typeof ctx.getTransform === 'function'
  ) {
    if (!sharedHighlighterLayerCanvas) {
      sharedHighlighterLayerCanvas = document.createElement('canvas');
    }
    const offscreen = sharedHighlighterLayerCanvas;
    if (offscreen.width !== ctx.canvas.width || offscreen.height !== ctx.canvas.height) {
      offscreen.width = ctx.canvas.width;
      offscreen.height = ctx.canvas.height;
    }
    const hlCtx = offscreen.getContext('2d');
    if (hlCtx) {
      hlCtx.setTransform(1, 0, 0, 1, 0, 0);
      hlCtx.clearRect(0, 0, offscreen.width, offscreen.height);
      hlCtx.setTransform(ctx.getTransform());
      hlCtx.imageSmoothingEnabled = true;
      hlCtx.imageSmoothingQuality = 'high';

      for (const st of hlStrokes) {
        renderWritingStroke(hlCtx, st, { forceFullAlpha: true });
      }

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 0.38;
      if (!paperIsDark) {
        ctx.globalCompositeOperation = 'multiply';
      }
      ctx.drawImage(offscreen, 0, 0);
      ctx.restore();
      return;
    }
  }

  for (const st of hlStrokes) {
    renderWritingStroke(ctx, st, {
      paperIsDark,
      useCompositeMultiply: true,
    });
  }
}

/**
 * Renderiza todos los trazos de una página respetando la jerarquía de capas nativa:
 * 1. Primero la capa inferior (tinta enviada al fondo + marcadores con opacidad uniforme sin solapamiento oscuro)
 * 2. Encima la capa frontal (tinta de pluma, bolígrafo, figuras y elementos traídos al frente)
 */
export function renderOrderedPageStrokes(
  ctx: CanvasRenderingContext2D,
  strokes: InkStroke[],
  liveShapeOverride?: InkStroke | null,
  options?: { paperIsDark?: boolean; paperColor?: string; studyTapeFilter?: 'all' | 'exclude' | 'only' }
) {
  const paperIsDark = Boolean(options?.paperIsDark);
  const paperColor = options?.paperColor;
  const studyTapeFilter = options?.studyTapeFilter ?? 'all';
  const backHighlighters: InkStroke[] = [];

  const matchesFilter = (st: InkStroke) => {
    if (studyTapeFilter === 'exclude') return !st.isStudyTape;
    if (studyTapeFilter === 'only') return Boolean(st.isStudyTape);
    return true;
  };

  for (const st of strokes) {
    const effective =
      liveShapeOverride && st.id === liveShapeOverride.id ? liveShapeOverride : st;
    if (!matchesFilter(effective)) continue;
    if (isBackgroundLayerStroke(effective)) {
      if (effective.tool === 'highlighter' && !effective.isStudyTape) {
        backHighlighters.push(effective);
      } else {
        renderWritingStroke(ctx, effective, {
          paperIsDark,
          paperColor,
          useCompositeMultiply: false,
        });
      }
    }
  }

  renderUniformHighlighterGroup(ctx, backHighlighters, paperIsDark);

  let pendingFrontHighlighters: InkStroke[] = [];
  for (const st of strokes) {
    const effective =
      liveShapeOverride && st.id === liveShapeOverride.id ? liveShapeOverride : st;
    if (!matchesFilter(effective)) continue;
    if (!isBackgroundLayerStroke(effective)) {
      if (effective.tool === 'highlighter' && !effective.isStudyTape) {
        pendingFrontHighlighters.push(effective);
      } else {
        if (pendingFrontHighlighters.length > 0) {
          renderUniformHighlighterGroup(ctx, pendingFrontHighlighters, paperIsDark);
          pendingFrontHighlighters = [];
        }
        renderWritingStroke(ctx, effective, {
          paperIsDark,
          paperColor,
        });
      }
    }
  }
  if (pendingFrontHighlighters.length > 0) {
    renderUniformHighlighterGroup(ctx, pendingFrontHighlighters, paperIsDark);
  }
}

export interface ShapeControlHandle {
  id: string;
  x: number;
  y: number;
  cursor: string;
}

/**
 * Devuelve los nodos interactivos para modificar una figura geométrica seleccionada
 */
export function getShapeControlHandles(stroke: InkStroke): ShapeControlHandle[] {
  if (!stroke.shapeKind || !stroke.shapePoints || stroke.shapePoints.length === 0) {
    return [];
  }

  const kind = stroke.shapeKind;
  const pts = stroke.shapePoints;

  if (kind === 'point') {
    return [{ id: 'pt_0', x: pts[0].x, y: pts[0].y, cursor: 'move' }];
  }

  if (pts.length < 2) {
    return [];
  }

  if (kind === 'arc' && pts.length >= 3) {
    return [
      { id: 'pt_0', x: pts[0].x, y: pts[0].y, cursor: 'move' },
      { id: 'pt_1', x: pts[1].x, y: pts[1].y, cursor: 'pointer' },
      { id: 'pt_2', x: pts[2].x, y: pts[2].y, cursor: 'pointer' },
    ];
  }

  if (kind === 'line' || kind === 'arrow' || kind === 'ray' || kind === 'infinite-line') {
    return [
      { id: 'pt_0', x: pts[0].x, y: pts[0].y, cursor: 'nwse-resize' },
      { id: 'pt_1', x: pts[1].x, y: pts[1].y, cursor: 'nwse-resize' },
    ];
  }

  if (kind === 'polygon' && pts.length >= 3) {
    return pts.map((p, idx) => ({
      id: `pt_${idx}`,
      x: p.x,
      y: p.y,
      cursor: 'pointer',
    }));
  }

  if (kind === 'triangle') {
    const p0 = pts[0];
    const p1 = pts[1];
    const p2 = pts[2] || { x: (p0.x + p1.x) / 2, y: p0.y - 60 };
    return [
      { id: 'pt_0', x: p0.x, y: p0.y, cursor: 'pointer' },
      { id: 'pt_1', x: p1.x, y: p1.y, cursor: 'pointer' },
      { id: 'pt_2', x: p2.x, y: p2.y, cursor: 'pointer' },
    ];
  }

  if ((kind === 'rectangle' || kind === 'diamond') && pts.length === 4) {
    return pts.map((p, idx) => ({
      id: `pt_${idx}`,
      x: p.x,
      y: p.y,
      cursor: 'pointer',
    }));
  }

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
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  return [
    { id: 'nw', x: minX, y: minY, cursor: 'nwse-resize' },
    { id: 'n', x: cx, y: minY, cursor: 'ns-resize' },
    { id: 'ne', x: maxX, y: minY, cursor: 'nesw-resize' },
    { id: 'e', x: maxX, y: cy, cursor: 'ew-resize' },
    { id: 'se', x: maxX, y: maxY, cursor: 'nwse-resize' },
    { id: 's', x: cx, y: maxY, cursor: 'ns-resize' },
    { id: 'sw', x: minX, y: maxY, cursor: 'nesw-resize' },
    { id: 'w', x: minX, y: cy, cursor: 'ew-resize' },
  ];
}

/**
 * Comprueba si un clic en (x, y) selecciona una figura geométrica modificable
 */
export function hitTestModifiableShape(
  stroke: InkStroke,
  x: number,
  y: number,
  tolerance = 14
): boolean {
  if (stroke.tool !== 'shape' || !stroke.shapeKind || !stroke.shapePoints) {
    return false;
  }

  const tol = tolerance + (stroke.size || 2) / 2;
  if (stroke.shapeKind === 'point' && stroke.shapePoints.length >= 1) {
    return Math.hypot(x - stroke.shapePoints[0].x, y - stroke.shapePoints[0].y) <= tol + 6;
  }

  if (stroke.bbox) {
    if (
      x < stroke.bbox.minX - tol ||
      x > stroke.bbox.maxX + tol ||
      y < stroke.bbox.minY - tol ||
      y > stroke.bbox.maxY + tol
    ) {
      return false;
    }
  }

  const outline =
    stroke.points && stroke.points.length >= 1
      ? stroke.points
      : buildShapeOutlinePoints(stroke.shapeKind, stroke.shapePoints);
  if (stroke.shapeKind === 'point' && outline.length >= 1) {
    return Math.hypot(x - outline[0].x, y - outline[0].y) <= tol + 4;
  }
  for (let i = 0; i < outline.length - 1; i++) {
    const d = pointToSegmentDistance({ x, y }, outline[i], outline[i + 1]);
    if (d <= tol) {
      return true;
    }
  }

  // También permitir clic dentro del área de la figura si no es una línea / semirrecta / punto
  if (
    stroke.shapeKind !== 'line' &&
    stroke.shapeKind !== 'arrow' &&
    stroke.shapeKind !== 'ray' &&
    stroke.shapeKind !== 'infinite-line' &&
    stroke.shapeKind !== 'arc' &&
    stroke.shapeKind !== 'point'
  ) {
    const bbox = computeStrokeBBox(outline, 0);
    if (x >= bbox.minX && x <= bbox.maxX && y >= bbox.minY && y <= bbox.maxY) {
      return true;
    }
  }

  return false;
}
