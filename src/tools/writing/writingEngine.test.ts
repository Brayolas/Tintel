import { describe, expect, it, vi } from 'vitest';
import {
  buildChiselRibbonPolygons,
  buildFountainPenPath,
  buildShapeOutlinePoints,
  decimateStrokePointsRDP4D,
  finalizeFreehandStrokePoints,
  getArrowHeadLength,
  getWritingCacheLimits,
  InkStabilizer,
  isPaperColorDark,
  isVariableHardwarePressure,
  normalizeStylusPressure,
  recognizeDrawAndHoldShape,
  regularizeStrokePoints,
  renderOrderedPageStrokes,
  renderWritingStroke,
  selectSafePredictedPoint,
  shouldUseStrokePrediction,
  type Path2DTarget,
} from './writingEngine';
import { resolvePaperBackgroundHex } from '../../engine/paperEngine';
import type { InkPoint, InkStroke } from '../../types/tintel';

function createMockCtx() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    rect: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    setLineDash: vi.fn(),
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    strokeStyle: '#000000',
    fillStyle: '#000000',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
  } as unknown as CanvasRenderingContext2D;
}

describe('writingEngine uniform highlighter rendering', () => {
  const sampleHighlighter: InkStroke = {
    id: 'hl_1',
    tool: 'highlighter',
    color: '#facc15',
    size: 24,
    sizeMm: 5,
    opacity: 0.38,
    points: [
      { x: 10, y: 20, pressure: 0.5 },
      { x: 120, y: 20, pressure: 0.5 },
    ],
    bbox: { minX: 0, minY: 0, maxX: 140, maxY: 40 },
    createdAt: 1,
  };

  it('draws highlighter at full alpha (1.0) on isolated highlighter layer when forceFullAlpha is true', () => {
    const ctx = createMockCtx();
    let capturedAlpha = -1;
    ctx.stroke = vi.fn(() => {
      capturedAlpha = ctx.globalAlpha;
    });

    renderWritingStroke(ctx, sampleHighlighter, { forceFullAlpha: true });
    expect(capturedAlpha).toBe(1);
  });

  it('preserves stroke opacity when forceFullAlpha is omitted', () => {
    const ctx = createMockCtx();
    let capturedAlpha = -1;
    ctx.stroke = vi.fn(() => {
      capturedAlpha = ctx.globalAlpha;
    });

    renderWritingStroke(ctx, sampleHighlighter);
    expect(capturedAlpha).toBeCloseTo(0.38, 3);
  });

  it('renders Draw & Hold shapeKind on highlighter keeping highlighter alpha', () => {
    const ctx = createMockCtx();
    let capturedAlpha = -1;
    ctx.stroke = vi.fn(() => {
      capturedAlpha = ctx.globalAlpha;
    });

    const holdHighlighter: InkStroke = {
      ...sampleHighlighter,
      shapeKind: 'line',
      shapePoints: [
        { x: 10, y: 20 },
        { x: 200, y: 20 },
      ],
    };
    renderWritingStroke(ctx, holdHighlighter);
    expect(capturedAlpha).toBeCloseTo(0.38, 3);
    expect(ctx.moveTo).toHaveBeenCalledWith(10, 20);
    expect(ctx.lineTo).toHaveBeenCalledWith(200, 20);
  });
});

describe('writingEngine stylus pressure, RDP 4D decimation, caches and Draw & Hold', () => {
  it('mapea contactos suaves (<= 0.02) continuamente a 0.05 sin saltar a 0.5', () => {
    expect(normalizeStylusPressure(0)).toBe(0.05);
    expect(normalizeStylusPressure(0.01)).toBe(0.05);
    expect(normalizeStylusPressure(0.02)).toBe(0.05);
    expect(normalizeStylusPressure(0.04)).toBe(0.05);
    expect(normalizeStylusPressure(0.35)).toBeCloseTo(0.35, 3);

    const stab = new InkStabilizer(0, true, true);
    const p0 = stab.start({ x: 10, y: 10, pressure: 0.01 }, 0);
    expect(p0.pressure).toBe(0.05);

    const p1 = stab.push({ x: 14, y: 10, pressure: 0.008 }, 8);
    expect(p1.pressure).toBe(0.05);
    expect(p1.pressure).toBeLessThan(0.1);
  });

  it('detecta presion fisica variable real y excluye constantes 0, 0.5 y 1', () => {
    expect(isVariableHardwarePressure(0)).toBe(false);
    expect(isVariableHardwarePressure(0.5)).toBe(false);
    expect(isVariableHardwarePressure(1)).toBe(false);
    expect(isVariableHardwarePressure(0.22)).toBe(true);
    expect(isVariableHardwarePressure(0.82)).toBe(true);

    const stab = new InkStabilizer(0, true, false);
    const first = stab.start({ x: 0, y: 0, pressure: 0.5 }, 0);
    expect(first.pressure).toBe(0.5);
    stab.enablePressureTracking(0.18);
    const next = stab.push({ x: 10, y: 0, pressure: 0.18 }, 10);
    expect(next.pressure).toBeCloseTo(0.18, 2);
  });

  it('decimateStrokePointsRDP4D reduce > 60% puntos colineales y preserva inflexiones de presion/curvatura', () => {
    const denseLine: InkPoint[] = Array.from({ length: 200 }, (_, i) => ({
      x: i * 0.8,
      y: 50 + Math.sin(i * 0.01) * 0.04,
      pressure: 0.5,
      v: 0.25,
    }));
    const decimated = decimateStrokePointsRDP4D(denseLine, 0.18);
    expect(decimated.length).toBeLessThan(denseLine.length * 0.35);
    expect(decimated[0]).toEqual(denseLine[0]);
    expect(decimated[decimated.length - 1]).toEqual(denseLine[denseLine.length - 1]);

    // Con pico de presion marcado en el medio, el punto de pico debe preservarse
    const pressureSpike: InkPoint[] = Array.from({ length: 61 }, (_, i) => ({
      x: i * 1.0,
      y: 50,
      pressure: i === 30 ? 0.95 : 0.2,
      v: 0.2,
    }));
    const decSpike = decimateStrokePointsRDP4D(pressureSpike, 0.18);
    expect(decSpike.some((p) => p.pressure > 0.8)).toBe(true);
  });

  it('ajusta limites de cache Path2D y puntos regularizados en Android vs escritorio', () => {
    const androidLimits = getWritingCacheLimits(
      'Mozilla/5.0 (Linux; Android 14; SM-X910) AppleWebKit/537.36'
    );
    expect(androidLimits.maxFountainPathCache).toBe(400);
    expect(androidLimits.maxRegularizedPointsCache).toBe(200);

    const desktopLimits = getWritingCacheLimits(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    );
    expect(desktopLimits.maxFountainPathCache).toBe(1200);
    expect(desktopLimits.maxRegularizedPointsCache).toBe(600);
  });

  it('recognizeDrawAndHoldShape reconoce rectas, flechas, rectangulos, circulos y triangulos y rechaza trazos abiertos no geometricos', () => {
    // 1. Recta casi horizontal
    const linePts: InkPoint[] = Array.from({ length: 30 }, (_, i) => ({
      x: 50 + i * 6,
      y: 100 + i * 0.15,
      pressure: 0.5,
    }));
    const lineRes = recognizeDrawAndHoldShape(linePts);
    expect(lineRes?.shapeKind).toBe('line');
    expect(lineRes?.shapePoints[0].y).toBeCloseTo(lineRes?.shapePoints[1].y ?? 0, 1);

    // 2. Flecha: cuerpo recto + gancho hacia atras
    const arrowPts: InkPoint[] = [
      ...Array.from({ length: 25 }, (_, i) => ({ x: 50 + i * 8, y: 200, pressure: 0.5 })),
      { x: 235, y: 185, pressure: 0.5 },
      { x: 222, y: 175, pressure: 0.5 },
    ];
    const arrowRes = recognizeDrawAndHoldShape(arrowPts);
    expect(arrowRes?.shapeKind).toBe('arrow');

    // 2b. Flecha completa con doble aleta en V en un solo trazo continuo
    const fullVArrowPts: InkPoint[] = [
      ...Array.from({ length: 18 }, (_, i) => ({ x: 50 + i * 6, y: 200, pressure: 0.5 })),
      { x: 158, y: 200, pressure: 0.5 },
      { x: 140, y: 184, pressure: 0.5 },
      { x: 158, y: 200, pressure: 0.5 },
      { x: 140, y: 216, pressure: 0.5 },
    ];
    const fullVArrowRes = recognizeDrawAndHoldShape(fullVArrowPts);
    expect(fullVArrowRes?.shapeKind).toBe('arrow');

    // 3. Circulo cerrado
    const circlePts: InkPoint[] = Array.from({ length: 49 }, (_, i) => {
      const a = (i / 48) * Math.PI * 2;
      return { x: 300 + Math.cos(a) * 60, y: 300 + Math.sin(a) * 60, pressure: 0.5 };
    });
    const circleRes = recognizeDrawAndHoldShape(circlePts);
    expect(circleRes?.shapeKind).toBe('ellipse');

    // 4. Rectangulo cerrado
    const rectPts: InkPoint[] = [
      ...Array.from({ length: 15 }, (_, i) => ({ x: 100 + i * 10, y: 100, pressure: 0.5 })),
      ...Array.from({ length: 10 }, (_, i) => ({ x: 240, y: 100 + i * 10, pressure: 0.5 })),
      ...Array.from({ length: 15 }, (_, i) => ({ x: 240 - i * 10, y: 200, pressure: 0.5 })),
      ...Array.from({ length: 11 }, (_, i) => ({ x: 100, y: 200 - i * 10, pressure: 0.5 })),
    ];
    const rectRes = recognizeDrawAndHoldShape(rectPts);
    expect(rectRes?.shapeKind).toBe('rectangle');

    // 5. Triangulo cerrado
    const triPts: InkPoint[] = [
      ...Array.from({ length: 15 }, (_, i) => ({ x: 200 + i * 5, y: 100 + i * 8, pressure: 0.5 })),
      ...Array.from({ length: 15 }, (_, i) => ({ x: 270 - i * 10, y: 212, pressure: 0.5 })),
      ...Array.from({ length: 16 }, (_, i) => ({ x: 130 + i * 4.6, y: 212 - i * 7.4, pressure: 0.5 })),
    ];
    const triRes = recognizeDrawAndHoldShape(triPts);
    expect(triRes?.shapeKind).toBe('triangle');

    // 6. Trazo abierto en forma de L (no debe convertirse en triangulo)
    const openLPts: InkPoint[] = [
      ...Array.from({ length: 15 }, (_, i) => ({ x: 100, y: 100 + i * 8, pressure: 0.5 })),
      ...Array.from({ length: 15 }, (_, i) => ({ x: 100 + i * 8, y: 212, pressure: 0.5 })),
    ];
    expect(recognizeDrawAndHoldShape(openLPts)).toBeNull();
  });

  it('unifica la cabeza de flecha y dibuja flechas solidas de marcador en una sola pasada sin doble opacidad', () => {
    const ctx = createMockCtx();
    const p1 = { x: 100, y: 100 };
    const p2 = { x: 200, y: 100 };
    const headLen = getArrowHeadLength(p1, p2, 36);
    expect(headLen).toBeLessThanOrEqual(38);
    expect(headLen).toBeGreaterThanOrEqual(12);

    const outline = buildShapeOutlinePoints('arrow', [p1, p2], 36);
    const maxY = Math.max(...outline.map((p) => p.y));
    expect(maxY - 100).toBeLessThanOrEqual(headLen * 0.55);

    const hlArrow: InkStroke = {
      id: 'hl_arrow',
      tool: 'highlighter',
      shapeKind: 'arrow',
      shapePoints: [p1, p2],
      lineStyle: 'solid',
      color: '#eab308',
      size: 36,
      sizeMm: 8,
      opacity: 0.38,
      points: outline,
      bbox: { minX: 60, minY: 60, maxX: 240, maxY: 140 },
      createdAt: 1,
    };
    renderWritingStroke(ctx, hlArrow);
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
  });

  it('renderWritingStroke dibuja figuras shapeKind arc con ctx.arc y nunca cae al fallback ctx.rect', () => {
    const ctx = createMockCtx();
    const arcShapePoints = [
      { x: 200, y: 200 },
      { x: 280, y: 200 },
      { x: 200, y: 280 },
    ];
    const arcOutline = buildShapeOutlinePoints('arc', arcShapePoints, 2);
    const arcStroke: InkStroke = {
      id: 'arc_render_1',
      tool: 'shape',
      shapeKind: 'arc',
      shapePoints: arcShapePoints,
      color: '#000000',
      size: 2,
      opacity: 1,
      points: arcOutline,
      bbox: { minX: 196, minY: 196, maxX: 284, maxY: 284 },
      createdAt: 1,
    };

    renderWritingStroke(ctx, arcStroke);
    expect(ctx.arc).toHaveBeenCalledTimes(1);
    expect(ctx.rect).not.toHaveBeenCalled();
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
  });

  it('renderOrderedPageStrokes filtra Study Tape con studyTapeFilter (exclude / only) para capas sobre texto', () => {
    const penStroke: InkStroke = {
      id: 'p1',
      tool: 'pen',
      penVariant: 'ballpoint',
      color: '#000000',
      size: 2,
      opacity: 1,
      points: [
        { x: 10, y: 10, pressure: 0.5 },
        { x: 80, y: 10, pressure: 0.5 },
      ],
      bbox: { minX: 8, minY: 8, maxX: 82, maxY: 12 },
      createdAt: 1,
    };
    const tapeStroke: InkStroke = {
      id: 'tape1',
      tool: 'highlighter',
      isStudyTape: true,
      layerPlacement: 'front',
      color: '#eab308',
      size: 20,
      opacity: 1,
      points: [
        { x: 10, y: 40, pressure: 0.5 },
        { x: 120, y: 40, pressure: 0.5 },
      ],
      bbox: { minX: 0, minY: 20, maxX: 140, maxY: 60 },
      createdAt: 2,
    };

    const ctxExcl = createMockCtx();
    renderOrderedPageStrokes(ctxExcl, [penStroke, tapeStroke], null, {
      studyTapeFilter: 'exclude',
    });
    expect(ctxExcl.stroke).toHaveBeenCalledTimes(1);

    const ctxOnly = createMockCtx();
    renderOrderedPageStrokes(ctxOnly, [penStroke, tapeStroke], null, {
      studyTapeFilter: 'only',
    });
    // Cinta de estudio realiza 2 pasadas fill('nonzero'): sombra inferior unica + poligono continuo
    expect(ctxOnly.fill).toHaveBeenCalledTimes(2);
  });
});

describe('writingEngine live prediction gating and preRegularized pointerup coherence', () => {
  const desktopUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  const androidUa = 'Mozilla/5.0 (Linux; Android 14; SM-X910) AppleWebKit/537.36';

  it('desactiva getPredictedEvents en escritorio con estabilizacion > 0 o con raton, y la habilita sin estabilizacion o en Android tactil/stylus', () => {
    expect(
      shouldUseStrokePrediction({ pointerType: 'pen', stabilizationPct: 25, userAgent: desktopUa })
    ).toBe(false);
    expect(
      shouldUseStrokePrediction({ pointerType: 'mouse', stabilizationPct: 0, userAgent: desktopUa })
    ).toBe(false);
    expect(
      shouldUseStrokePrediction({ pointerType: 'mouse', stabilizationPct: 0, userAgent: androidUa })
    ).toBe(false);
    expect(
      shouldUseStrokePrediction({ pointerType: 'pen', stabilizationPct: 0, userAgent: desktopUa })
    ).toBe(true);
    expect(
      shouldUseStrokePrediction({ pointerType: 'pen', stabilizationPct: 60, userAgent: androidUa })
    ).toBe(true);
    expect(
      shouldUseStrokePrediction({ pointerType: 'touch', stabilizationPct: 40, userAgent: androidUa })
    ).toBe(true);
  });

  it('selectSafePredictedPoint limita a 1 muestra, hereda pressure/v del ultimo punto real, exige cos > 0.75 y acota distancia al zoom', () => {
    const realPts: InkPoint[] = [
      { x: 100, y: 100, pressure: 0.4, v: 0.35 },
      { x: 104, y: 100, pressure: 0.62, v: 0.48 },
    ];

    // Solo toma 1 muestra incluso si se pasan 2, y hereda pressure y v del ultimo punto real
    const valid = selectSafePredictedPoint(
      realPts,
      [
        { x: 105.2, y: 100.1, pressure: 0.99, v: 2.0 },
        { x: 108, y: 100.2, pressure: 0.1, v: 0.05 },
      ],
      8 // al 800%, maxDist = Math.min(10, 14 / 8) = 1.75 px logicos
    );
    expect(valid).toHaveLength(1);
    expect(valid[0].pressure).toBe(0.62);
    expect(valid[0].v).toBe(0.48);

    // Al 800% rechaza un salto de 3 px logicos (> 1.75 px logicos = 24 px pantalla)
    expect(
      selectSafePredictedPoint(realPts, [{ x: 107, y: 100, pressure: 0.5 }], 8)
    ).toEqual([]);

    // Al 100% maxDist = 10 px logicos -> acepta 6 px y rechaza 12 px
    expect(
      selectSafePredictedPoint(realPts, [{ x: 110, y: 100, pressure: 0.5 }], 1)
    ).toHaveLength(1);
    expect(
      selectSafePredictedPoint(realPts, [{ x: 116, y: 100, pressure: 0.5 }], 1)
    ).toEqual([]);

    // Rechaza ganchos / giros bruscos (cos <= 0.75, angulo >= 41.4 grados)
    expect(
      selectSafePredictedPoint(realPts, [{ x: 104, y: 103, pressure: 0.5 }], 1)
    ).toEqual([]);
    expect(
      selectSafePredictedPoint(realPts, [{ x: 101, y: 100, pressure: 0.5 }], 1)
    ).toEqual([]);

    // Rechaza si hay menos de 2 puntos reales o distancia < 0.4 px
    expect(selectSafePredictedPoint([realPts[0]], [{ x: 102, y: 100, pressure: 0.5 }], 1)).toEqual([]);
    expect(selectSafePredictedPoint(realPts, [{ x: 104.2, y: 100, pressure: 0.5 }], 1)).toEqual([]);

    // Rechaza coordenadas no finitas (NaN / Infinity) y maneja zoom invalido con fallback seguro a 1
    expect(selectSafePredictedPoint(realPts, [{ x: Number.NaN, y: 100, pressure: 0.5 }], 1)).toEqual([]);
    expect(selectSafePredictedPoint(realPts, [{ x: Number.POSITIVE_INFINITY, y: 100, pressure: 0.5 }], 1)).toEqual([]);
    expect(selectSafePredictedPoint(realPts, [{ x: 108, y: 100, pressure: 0.5 }], Number.NaN)).toHaveLength(1);
    expect(selectSafePredictedPoint(realPts, [{ x: 108, y: 100, pressure: 0.5 }], 0)).toHaveLength(1);
  });

  it('finalizeFreehandStrokePoints regulariza antes de decimar y preRegularized evita el aplanamiento en una segunda pasada', () => {
    // Onda suave densa de 60 puntos con amplitud 4 px
    const denseWave: InkPoint[] = Array.from({ length: 61 }, (_, i) => ({
      x: 50 + i * 0.8,
      y: 200 + Math.sin((i / 60) * Math.PI * 2) * 4.0,
      pressure: 0.5,
      v: 0.3,
    }));

    const livePreviewCurve = regularizeStrokePoints(denseWave, 0);
    const livePeakY = Math.max(...livePreviewCurve.map((p) => p.y));

    // Flujo nuevo: regularizar -> decimar con epsilon acotado al zoom (800%) y maxSegmentPx = 16
    const finalizedAt800 = finalizeFreehandStrokePoints(denseWave, 8);
    const finalizedPeakY = Math.max(...finalizedAt800.map((p) => p.y));
    expect(Math.abs(finalizedPeakY - livePeakY)).toBeLessThan(0.15);

    // Zoom invalido (NaN / <= 0) debe caer al epsilon base (zoom = 1) sin colapsar la onda
    const finalizedNaNZoom = finalizeFreehandStrokePoints(denseWave, Number.NaN);
    expect(finalizedNaNZoom.length).toBeGreaterThan(4);
    expect(Math.abs(Math.max(...finalizedNaNZoom.map((p) => p.y)) - livePeakY)).toBeLessThan(0.25);

    // Al renderizar con preRegularized: true, NO debe volver a ejecutar regularizeStrokePoints
    const recordedCurveY: number[] = [];
    const ctxPreReg = createMockCtx();
    ctxPreReg.quadraticCurveTo = vi.fn((_cpx: number, cpy: number) => {
      recordedCurveY.push(cpy);
    });
    const strokePreReg: InkStroke = {
      id: 'st_prereg',
      tool: 'pen',
      penVariant: 'ballpoint',
      color: '#111111',
      size: 2,
      opacity: 1,
      preStabilized: true,
      preRegularized: true,
      points: finalizedAt800,
      bbox: { minX: 40, minY: 190, maxX: 110, maxY: 210 },
      createdAt: 1,
    };
    renderWritingStroke(ctxPreReg, strokePreReg);
    const renderedPreRegPeakY = Math.max(...recordedCurveY);
    expect(Math.abs(renderedPreRegPeakY - livePeakY)).toBeLessThan(0.15);

    // Compatibilidad con trazos antiguos (sin preRegularized): sigue regularizando en renderizado estatico
    const legacySparseWave: InkPoint[] = [
      { x: 50, y: 200, pressure: 0.5 },
      { x: 62, y: 204, pressure: 0.5 },
      { x: 74, y: 200, pressure: 0.5 },
      { x: 86, y: 196, pressure: 0.5 },
      { x: 98, y: 200, pressure: 0.5 },
    ];
    const legacyY: number[] = [];
    const ctxLegacy = createMockCtx();
    ctxLegacy.quadraticCurveTo = vi.fn((_cpx: number, cpy: number) => {
      legacyY.push(cpy);
    });
    renderWritingStroke(ctxLegacy, {
      ...strokePreReg,
      id: 'st_legacy',
      preRegularized: undefined,
      points: legacySparseWave,
    });
    // Sin preRegularized, Taubin + pulido 0.32 suaviza el pico de 204 significativamente hacia abajo
    expect(Math.max(...legacyY)).toBeLessThan(203.2);

    // Verificar tambien buildFountainPenPath con preRegularized: true vs false
    const capturePeakY = (preRegularized: boolean) => {
      let maxY = -Infinity;
      const target: Path2DTarget = {
        moveTo: (_x, y) => {
          if (y > maxY) maxY = y;
        },
        lineTo: (_x, y) => {
          if (y > maxY) maxY = y;
        },
        quadraticCurveTo: (_cpx, cpy, _x, y) => {
          if (cpy > maxY) maxY = cpy;
          if (y > maxY) maxY = y;
        },
        arc: () => {},
        closePath: () => {},
      };
      buildFountainPenPath(legacySparseWave, 2, 50, 50, 0, {
        preStabilized: true,
        preRegularized,
        targetPath: target,
      });
      return maxY;
    };
    expect(capturePeakY(true)).toBeGreaterThan(capturePeakY(false) + 0.8);
  });

  it('recognizeDrawAndHoldShape distingue cuadrados con esquinas suaves de circulos y los ajusta a cuadrado exacto', () => {
    // Cuadrado a mano alzada (120x114) con esquinas ligeramente redondeadas y cierre con 5 vertices
    const roundedSquare: InkPoint[] = [];
    const addSeg = (x0: number, y0: number, x1: number, y1: number, n: number) => {
      for (let i = 0; i < n; i++) {
        const t = i / n;
        roundedSquare.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, pressure: 0.5 });
      }
    };
    addSeg(112, 100, 208, 102, 14);
    roundedSquare.push({ x: 218, y: 110, pressure: 0.5 });
    addSeg(220, 114, 218, 202, 14);
    roundedSquare.push({ x: 210, y: 212, pressure: 0.5 });
    addSeg(206, 214, 112, 212, 14);
    roundedSquare.push({ x: 102, y: 204, pressure: 0.5 });
    addSeg(100, 200, 102, 112, 14);
    roundedSquare.push({ x: 110, y: 101, pressure: 0.5 });

    const sqRes = recognizeDrawAndHoldShape(roundedSquare);
    expect(sqRes?.shapeKind).toBe('rectangle');
    expect(sqRes?.shapePoints.length).toBe(2);
    const sqW = Math.abs(sqRes!.shapePoints[1].x - sqRes!.shapePoints[0].x);
    const sqH = Math.abs(sqRes!.shapePoints[1].y - sqRes!.shapePoints[0].y);
    expect(sqW).toBeCloseTo(sqH, 1);

    // Circulo a mano alzada con leve irregularidad sigue siendo elipse/circulo
    const wobblyCircle: InkPoint[] = Array.from({ length: 49 }, (_, i) => {
      const a = (i / 48) * Math.PI * 2;
      const r = 60 + Math.sin(a * 3) * 2.5;
      return { x: 300 + Math.cos(a) * r, y: 300 + Math.sin(a) * r, pressure: 0.5 };
    });
    const circRes = recognizeDrawAndHoldShape(wobblyCircle);
    expect(circRes?.shapeKind).toBe('ellipse');
  });

  it('velocityResponse modula el grosor de la Pluma Estilografica: lento > medio > rapido, y 0% mantiene grosor uniforme', () => {
    const measureMaxHalfWidth = (v: number, velocityResponse: number, pressureSensitivity = 0) => {
      const pts: InkPoint[] = Array.from({ length: 30 }, (_, i) => ({
        x: 40 + i * 6,
        y: 100,
        pressure: 0.5,
        v,
      }));
      let maxOffsetY = 0;
      const target: Path2DTarget = {
        moveTo: (_x, y) => {
          maxOffsetY = Math.max(maxOffsetY, Math.abs(y - 100));
        },
        lineTo: (_x, y) => {
          maxOffsetY = Math.max(maxOffsetY, Math.abs(y - 100));
        },
        quadraticCurveTo: (_cpx, cpy, _x, y) => {
          maxOffsetY = Math.max(maxOffsetY, Math.abs(cpy - 100), Math.abs(y - 100));
        },
        arc: () => {},
        closePath: () => {},
      };
      buildFountainPenPath(pts, 10, 50, pressureSensitivity, 0, {
        preStabilized: true,
        preRegularized: true,
        velocityResponse,
        targetPath: target,
      });
      return maxOffsetY;
    };

    const slowHalfW = measureMaxHalfWidth(0.08, 100, 0);
    const medHalfW = measureMaxHalfWidth(0.45, 100, 0);
    const fastHalfW = measureMaxHalfWidth(1.2, 100, 0);
    expect(slowHalfW).toBeGreaterThan(medHalfW * 1.3);
    expect(medHalfW).toBeGreaterThan(fastHalfW * 1.8);

    const uniformSlow = measureMaxHalfWidth(0.08, 0, 0);
    const uniformFast = measureMaxHalfWidth(1.2, 0, 0);
    expect(uniformSlow).toBeCloseTo(uniformFast, 2);
  });

  it('renderWritingStroke dibuja Cinta de Estudio y Marcador biselado mediante poligono continuo (ctx.fill nonzero)', () => {
    const polys = buildChiselRibbonPolygons(
      [
        { x: 40, y: 120 },
        { x: 140, y: 120 },
        { x: 140, y: 200 },
        { x: 60, y: 140 },
      ],
      32
    );
    expect(polys.length).toBe(3);
    expect(polys.every((poly) => poly.length >= 4)).toBe(true);

    const singlePoly = buildChiselRibbonPolygons([{ x: 50, y: 50 }], 24);
    expect(singlePoly.length).toBe(1);
    expect(singlePoly[0].length).toBe(4);

    const ctx = createMockCtx();
    const tapeStroke: InkStroke = {
      id: 'tape_1',
      tool: 'highlighter',
      isStudyTape: true,
      color: '#60a5fa',
      size: 32,
      opacity: 1,
      preRegularized: true,
      points: [
        { x: 40, y: 120, pressure: 0.5 },
        { x: 240, y: 125, pressure: 0.5 },
      ],
      bbox: { minX: 30, minY: 100, maxX: 250, maxY: 145 },
      createdAt: 1,
    };

    const fillCalls: { style: string | CanvasGradient | CanvasPattern; rule?: CanvasFillRule }[] = [];
    ctx.fill = vi.fn((_path?: unknown, rule?: CanvasFillRule) => {
      fillCalls.push({ style: ctx.fillStyle, rule });
    }) as unknown as typeof ctx.fill;

    renderWritingStroke(ctx, tapeStroke, { forceFullAlpha: true });
    expect(fillCalls).toEqual([
      { style: 'rgba(0, 0, 0, 0.22)', rule: 'nonzero' },
      { style: '#60a5fa', rule: 'nonzero' },
    ]);

    const chiselHlCtx = createMockCtx();
    const hlFillCalls: { style: string | CanvasGradient | CanvasPattern; rule?: CanvasFillRule }[] = [];
    chiselHlCtx.fill = vi.fn((_path?: unknown, rule?: CanvasFillRule) => {
      hlFillCalls.push({ style: chiselHlCtx.fillStyle, rule });
    }) as unknown as typeof chiselHlCtx.fill;

    const chiselHighlighter: InkStroke = {
      id: 'hl_chisel_1',
      tool: 'highlighter',
      highlighterTip: 'chisel',
      color: '#eab308',
      size: 24,
      opacity: 0.38,
      preRegularized: true,
      points: [
        { x: 30, y: 80, pressure: 0.5 },
        { x: 180, y: 82, pressure: 0.5 },
      ],
      bbox: { minX: 20, minY: 60, maxX: 190, maxY: 100 },
      createdAt: 2,
    };
    renderWritingStroke(chiselHlCtx, chiselHighlighter, { forceFullAlpha: true });
    expect(hlFillCalls).toEqual([{ style: '#eab308', rule: 'nonzero' }]);
  });

  it('isPaperColorDark evalua automaticamente contraste por luminancia en colores personalizados hexadecimales', () => {
    expect(isPaperColorDark('#1e293b', false)).toBe(true);
    expect(isPaperColorDark('#0f172a', false)).toBe(true);
    expect(isPaperColorDark('#f0fdf4', false)).toBe(false);
    expect(isPaperColorDark('#f5f0e6', false)).toBe(false);
  });

  it('renderiza shapeKind point estilo Euclidea con centro del papel y contorno fino del color del trazo', () => {
    const ctx = createMockCtx();
    const arcCalls: { x: number; y: number; r: number }[] = [];
    ctx.arc = vi.fn((x: number, y: number, r: number) => {
      arcCalls.push({ x, y, r });
    }) as unknown as typeof ctx.arc;

    const ptStroke: InkStroke = {
      id: 'pt_1',
      tool: 'shape',
      shapeKind: 'point',
      shapePoints: [{ x: 120, y: 140 }],
      color: '#1d4ed8',
      size: 1.5,
      sizeMm: 0.1,
      opacity: 1,
      points: [{ x: 120, y: 140, pressure: 0.5 }],
      bbox: { minX: 115, minY: 135, maxX: 125, maxY: 145 },
      createdAt: 1,
    };

    renderWritingStroke(ctx, ptStroke, { paperColor: '#faf6eb', paperIsDark: false });
    expect(arcCalls).toHaveLength(1);
    expect(arcCalls[0].r).toBeLessThanOrEqual(4.8);
    expect(arcCalls[0].r).toBeGreaterThanOrEqual(2.0);
    expect(ctx.fillStyle).toBe('#faf6eb');
    expect(ctx.strokeStyle).toBe('#1d4ed8');

    // Con identificador simbolico 'cream' debe resolver al hex real '#fbf8f1' (nunca 'cream' ni '#000000')
    expect(resolvePaperBackgroundHex('cream')).toBe('#fbf8f1');
    expect(resolvePaperBackgroundHex('dark')).toBe('#18181b');
    expect(resolvePaperBackgroundHex('blueprint')).toBe('#0c2340');
    const creamCtx = createMockCtx();
    renderWritingStroke(creamCtx, ptStroke, { paperColor: 'cream', paperIsDark: false });
    expect(creamCtx.fillStyle).toBe('#fbf8f1');
  });

  it('mantiene punta de flecha proporcionada en trazos finos y reconoce elipses inclinadas conservando su angulo en Draw & Hold', () => {
    expect(getArrowHeadLength({ x: 0, y: 0 }, { x: 160, y: 0 }, 1)).toBeLessThanOrEqual(8);

    // Elipse inclinada 45 grados (bbox casi cuadrado -> no debe convertirse en cuadrado)
    const cx = 300;
    const cy = 300;
    const rx = 130;
    const ry = 46;
    const tilt = -Math.PI / 4;
    const cosT = Math.cos(tilt);
    const sinT = Math.sin(tilt);
    const tiltedPts: InkPoint[] = [];
    for (let i = 0; i <= 56; i++) {
      const a = (i / 56) * Math.PI * 2;
      const lx = Math.cos(a) * rx;
      const ly = Math.sin(a) * ry;
      tiltedPts.push({
        x: cx + lx * cosT - ly * sinT,
        y: cy + lx * sinT + ly * cosT,
        pressure: 0.5,
      });
    }
    const recognized = recognizeDrawAndHoldShape(tiltedPts);
    expect(recognized?.shapeKind).toBe('ellipse');
    expect(recognized!.shapePoints.length).toBeGreaterThan(4);

    // Un cuadrado real debe seguir reconociendose como rectangulo
    const sqPts: InkPoint[] = [];
    const corners = [
      { x: 100, y: 100 },
      { x: 240, y: 100 },
      { x: 240, y: 240 },
      { x: 100, y: 240 },
      { x: 100, y: 100 },
    ];
    for (let seg = 0; seg < 4; seg++) {
      for (let k = 0; k < 10; k++) {
        const t = k / 10;
        sqPts.push({
          x: corners[seg].x + (corners[seg + 1].x - corners[seg].x) * t,
          y: corners[seg].y + (corners[seg + 1].y - corners[seg].y) * t,
          pressure: 0.5,
        });
      }
    }
    expect(recognizeDrawAndHoldShape(sqPts)?.shapeKind).toBe('rectangle');
  });
});
