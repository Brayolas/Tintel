import { describe, expect, it } from 'vitest';
import type { InkStroke } from '../../types/tintel';
import {
  buildAngleBisector,
  buildParallelThroughPoint,
  buildPerpendicularBisector,
  buildPerpendicularThroughPoint,
  buildRegularPolygonPoints,
  buildTangentsToCircleFromPoint,
  clipInfiniteLineToPage,
  clipRayToPage,
  computeBestSnap,
  computeTrimPreview,
  intersectCircleCircle,
  intersectLineCircle,
  intersectLineLine,
  pickTangentByCursor,
  projectPointOnCircle,
  projectPointOnLine,
  trimGeometryStrokeAtPoint,
} from './geometryMath';

const makeLineStroke = (
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): InkStroke => ({
  id,
  tool: 'shape',
  shapeKind: 'line',
  shapePoints: [
    { x: x1, y: y1 },
    { x: x2, y: y2 },
  ],
  color: '#000000',
  size: 2,
  opacity: 1,
  points: [
    { x: x1, y: y1, pressure: 0.5 },
    { x: x2, y: y2, pressure: 0.5 },
  ],
  bbox: {
    minX: Math.min(x1, x2) - 4,
    minY: Math.min(y1, y2) - 4,
    maxX: Math.max(x1, x2) + 4,
    maxY: Math.max(y1, y2) + 4,
  },
  createdAt: 1,
});

describe('geometryMath motor euclidiano e intersecciones', () => {
  it('calcula intersecciones exactas recta-recta, recta-circulo y circulo-circulo', () => {
    const interLL = intersectLineLine(
      { p1: { x: 0, y: 0 }, p2: { x: 100, y: 100 }, kind: 'segment' },
      { p1: { x: 0, y: 100 }, p2: { x: 100, y: 0 }, kind: 'segment' }
    );
    expect(interLL).toEqual({ x: 50, y: 50 });

    expect(
      intersectLineLine(
        { p1: { x: 0, y: 0 }, p2: { x: 10, y: 10 }, kind: 'segment' },
        { p1: { x: 0, y: 100 }, p2: { x: 100, y: 0 }, kind: 'segment' }
      )
    ).toBeNull();
    expect(
      intersectLineLine(
        { p1: { x: 0, y: 0 }, p2: { x: 10, y: 10 }, kind: 'infinite' },
        { p1: { x: 0, y: 100 }, p2: { x: 100, y: 0 }, kind: 'segment' }
      )
    ).toEqual({ x: 50, y: 50 });

    const interLC = intersectLineCircle(
      { p1: { x: 0, y: 100 }, p2: { x: 300, y: 100 }, kind: 'segment' },
      { cx: 100, cy: 100, r: 50 }
    );
    expect(interLC).toHaveLength(2);
    expect(interLC[0]).toEqual({ x: 50, y: 100 });
    expect(interLC[1]).toEqual({ x: 150, y: 100 });

    const interCC = intersectCircleCircle(
      { cx: 100, cy: 100, r: 50 },
      { cx: 160, cy: 100, r: 50 }
    );
    expect(interCC).toHaveLength(2);
    expect(interCC[0].x).toBeCloseTo(130, 1);
    expect(Math.abs(interCC[0].y - 100)).toBeCloseTo(40, 1);
  });

  it('proyecta puntos sobre rectas y circulos y recorta rectas/semirrectas a la pagina', () => {
    const pLine = projectPointOnLine(
      { x: 50, y: 80 },
      { p1: { x: 0, y: 100 }, p2: { x: 100, y: 100 }, kind: 'segment' }
    );
    expect(pLine.point).toEqual({ x: 50, y: 100 });
    expect(pLine.dist).toBeCloseTo(20, 2);

    const pCircle = projectPointOnCircle({ x: 200, y: 100 }, { cx: 100, cy: 100, r: 50 });
    expect(pCircle.point).toEqual({ x: 150, y: 100 });
    expect(pCircle.dist).toBeCloseTo(50, 2);

    const clippedLine = clipInfiniteLineToPage({ x: 100, y: 200 }, { x: 200, y: 200 }, 820, 1120);
    expect(clippedLine).toEqual([
      { x: 0, y: 200 },
      { x: 820, y: 200 },
    ]);

    const clippedRay = clipRayToPage({ x: 100, y: 200 }, { x: 200, y: 200 }, 820, 1120);
    expect(clippedRay).toEqual([
      { x: 100, y: 200 },
      { x: 820, y: 200 },
    ]);
  });

  it('computeBestSnap prioriza interseccion sobre vertice, punto medio y borde', () => {
    const l1 = makeLineStroke('l1', 100, 100, 300, 300);
    const l2 = makeLineStroke('l2', 100, 300, 300, 100);
    const snapInter = computeBestSnap({ x: 204, y: 198 }, [l1, l2], 1, false);
    expect(snapInter?.kind).toBe('intersection');
    expect(snapInter?.x).toBeCloseTo(200, 1);
    expect(snapInter?.y).toBeCloseTo(200, 1);

    const snapVertex = computeBestSnap({ x: 105, y: 102 }, [l1], 1, false);
    expect(snapVertex?.kind).toBe('vertex');
    expect(snapVertex?.x).toBe(100);

    const snapMid = computeBestSnap({ x: 203, y: 198 }, [l1], 1, false);
    expect(snapMid?.kind).toBe('midpoint');
    expect(snapMid?.x).toBe(200);
  });

  it('construye mediatriz, perpendicular, paralela, bisectriz y poligono regular con exactitud', () => {
    const med = buildPerpendicularBisector({ x: 100, y: 200 }, { x: 300, y: 200 }, 820, 1120);
    expect(med).not.toBeNull();
    expect(med![0].x).toBeCloseTo(200, 1);
    expect(med![1].x).toBeCloseTo(200, 1);

    const baseLine = { p1: { x: 100, y: 300 }, p2: { x: 500, y: 300 }, kind: 'segment' as const };
    const perp = buildPerpendicularThroughPoint(baseLine, { x: 250, y: 400 }, 820, 1120);
    expect(perp![0].x).toBeCloseTo(250, 1);
    expect(perp![1].x).toBeCloseTo(250, 1);

    const par = buildParallelThroughPoint(baseLine, { x: 250, y: 400 }, 820, 1120);
    expect(par![0].y).toBeCloseTo(400, 1);
    expect(par![1].y).toBeCloseTo(400, 1);

    const bis = buildAngleBisector(
      { x: 200, y: 100 },
      { x: 100, y: 100 },
      { x: 100, y: 200 },
      820,
      1120
    );
    expect(bis).not.toBeNull();
    expect(bis![0]).toEqual({ x: 100, y: 100 });
    expect(bis![1].x - 100).toBeCloseTo(bis![1].y - 100, 1);

    const hex = buildRegularPolygonPoints({ x: 200, y: 200 }, { x: 260, y: 200 }, 6);
    expect(hex).toHaveLength(6);
    for (const v of hex) {
      expect(Math.hypot(v.x - 200, v.y - 200)).toBeCloseTo(60, 1);
    }
  });

  it('trimGeometryStrokeAtPoint recorta el tramo medio delimitado por dos intersecciones', () => {
    const main = makeLineStroke('main', 100, 200, 400, 200);
    const cut1 = makeLineStroke('c1', 200, 100, 200, 300);
    const cut2 = makeLineStroke('c2', 300, 100, 300, 300);

    const trimmed = trimGeometryStrokeAtPoint(main, { x: 250, y: 200 }, [main, cut1, cut2]);
    expect(trimmed).not.toBeNull();
    expect(trimmed).toHaveLength(2);
    expect(trimmed![0].shapePoints).toEqual([
      { x: 100, y: 200 },
      { x: 200, y: 200 },
    ]);
    expect(trimmed![1].shapePoints).toEqual([
      { x: 300, y: 200 },
      { x: 400, y: 200 },
    ]);
  });

  it('computeTrimPreview en dos circulos secantes selecciona el trazo mas cercano sin colision por bbox interior y produce arcos geometricos', () => {
    const makeCircle = (id: string, cx: number, cy: number, r: number): InkStroke => ({
      id,
      tool: 'shape',
      shapeKind: 'ellipse',
      shapePoints: [
        { x: cx - r, y: cy - r },
        { x: cx + r, y: cy + r },
      ],
      color: '#000000',
      size: 2,
      opacity: 1,
      points: [],
      bbox: { minX: cx - r - 4, minY: cy - r - 4, maxX: cx + r + 4, maxY: cy + r + 4 },
      createdAt: 1,
    });

    // Dos circulos secantes estilo diagrama de Venn: C1 izquierda (200, 200, r=80), C2 derecha (280, 200, r=80)
    // El borde derecho interno de C1 esta en (280, 200), DENTRO de la caja envolvente de C2!
    const c1 = makeCircle('c1', 200, 200, 80);
    const c2 = makeCircle('c2', 280, 200, 80);

    // 1. Pasar el cursor justo sobre el arco interno de C1 en (280, 200) -> debe seleccionar c1, NO c2
    const prev1 = computeTrimPreview({ x: 279, y: 200 }, [c1, c2], 14);
    expect(prev1).not.toBeNull();
    expect(prev1!.targetStrokeId).toBe('c1');
    expect(prev1!.cutPoints).toHaveLength(2);
    expect(prev1!.removedPoints.length).toBeGreaterThan(2);
    expect(prev1!.replacements).toHaveLength(1);
    expect(prev1!.replacements[0].tool).toBe('shape');
    expect(prev1!.replacements[0].shapeKind).toBe('arc');

    // 2. Reemplazar c1 por el arco resultante y recortar ahora el arco interno de C2 en (200, 200)
    const afterC1 = [prev1!.replacements[0], c2];
    const prev2 = computeTrimPreview({ x: 201, y: 200 }, afterC1, 14);
    expect(prev2).not.toBeNull();
    expect(prev2!.targetStrokeId).toBe('c2');
    expect(prev2!.cutPoints).toHaveLength(2);
    expect(prev2!.replacements).toHaveLength(1);
    expect(prev2!.replacements[0].shapeKind).toBe('arc');
  });

  it('recorta un arco existente interceptado por una recta devolviendo dos arcos', () => {
    const arc: InkStroke = {
      id: 'arc_1',
      tool: 'shape',
      shapeKind: 'arc',
      // Semicirculo superior de centro (200, 200) y radio 80: desde angle 0 (280,200) a PI (120,200) en canvas Y-down?
      // Espera: en Y-down, angle 0 -> (280,200), angle PI/2 -> (200,280), angle PI -> (120,200).
      // Por tanto CCW desde 0 hasta PI pasa por la mitad inferior (200, 280).
      shapePoints: [
        { x: 200, y: 200 },
        { x: 280, y: 200 },
        { x: 120, y: 200 },
      ],
      color: '#000000',
      size: 2,
      opacity: 1,
      points: [],
      bbox: { minX: 116, minY: 196, maxX: 284, maxY: 284 },
      createdAt: 1,
    };
    const l1 = makeLineStroke('l1', 175, 180, 175, 320);
    const l2 = makeLineStroke('l2', 225, 180, 225, 320);

    const prev = computeTrimPreview({ x: 200, y: 280 }, [arc, l1, l2], 14);
    expect(prev).not.toBeNull();
    expect(prev!.targetStrokeId).toBe('arc_1');
    expect(prev!.cutPoints).toHaveLength(2);
    expect(prev!.replacements).toHaveLength(2);
    expect(prev!.replacements[0].shapeKind).toBe('arc');
    expect(prev!.replacements[1].shapeKind).toBe('arc');
  });

  it('construye rectas tangentes exactas desde el borde (1), exterior (2 con seleccion por cursor) e interior (0)', () => {
    const circle = { cx: 300, cy: 300, r: 60 };

    // Punto sobre el borde derecho (360, 300) -> 1 recta tangente vertical x = 360
    const onBorder = buildTangentsToCircleFromPoint(circle, { x: 360, y: 300 }, 820, 1120, 8);
    expect(onBorder).toHaveLength(1);
    expect(onBorder[0].tangentPoint.x).toBeCloseTo(360, 1);
    expect(onBorder[0].line[0].x).toBeCloseTo(360, 1);
    expect(onBorder[0].line[1].x).toBeCloseTo(360, 1);

    // Punto exterior (500, 300) -> 2 tangentes simetricas arriba y abajo
    const exterior = buildTangentsToCircleFromPoint(circle, { x: 500, y: 300 }, 820, 1120, 8);
    expect(exterior).toHaveLength(2);
    const topChoice = pickTangentByCursor(exterior, { x: 320, y: 210 });
    const bottomChoice = pickTangentByCursor(exterior, { x: 320, y: 390 });
    expect(topChoice).not.toBeNull();
    expect(bottomChoice).not.toBeNull();
    expect(topChoice!.tangentPoint.y).toBeLessThan(300);
    expect(bottomChoice!.tangentPoint.y).toBeGreaterThan(300);

    // Punto interior (310, 305) -> 0 tangentes
    expect(buildTangentsToCircleFromPoint(circle, { x: 310, y: 305 }, 820, 1120, 8)).toEqual([]);
  });

  it('recorta de forma deterministica una union en T formada tras recortar un lado intersecante (dos triangulos superpuestos)', () => {
    const makeTriangle = (
      id: string,
      v0: { x: number; y: number },
      v1: { x: number; y: number },
      v2: { x: number; y: number }
    ): InkStroke => ({
      id,
      tool: 'shape',
      shapeKind: 'triangle',
      shapePoints: [v0, v1, v2],
      color: '#000000',
      size: 2,
      opacity: 1,
      points: [v0, v1, v2, v0].map((p) => ({ x: p.x, y: p.y, pressure: 0.5 })),
      bbox: {
        minX: Math.min(v0.x, v1.x, v2.x),
        minY: Math.min(v0.y, v1.y, v2.y),
        maxX: Math.max(v0.x, v1.x, v2.x),
        maxY: Math.max(v0.y, v1.y, v2.y),
      },
      createdAt: 1,
    });

    // Triangulo izquierdo con base inclinada ligeramente (como en capturas 6 y 7)
    // y triangulo derecho cuyo lado izquierdo cruza la base del triangulo izquierdo formando T tras el primer corte
    const tLeft = makeTriangle(
      'tri_left',
      { x: 100, y: 310 },
      { x: 325, y: 298 },
      { x: 180, y: 165 }
    );
    const tRight = makeTriangle(
      'tri_right',
      { x: 230, y: 375 },
      { x: 520, y: 375 },
      { x: 310, y: 170 }
    );

    // 1. Recortar el tramo medio del lado izquierdo de tri_right (entre la hipotenusa de tri_left y su base)
    const cutRightPreview = computeTrimPreview({ x: 269, y: 275 }, [tLeft, tRight], 14);
    expect(cutRightPreview).not.toBeNull();
    expect(cutRightPreview!.targetStrokeId).toBe('tri_right');
    expect(cutRightPreview!.cutPoints).toHaveLength(2);

    const afterFirstTrim = [tLeft, ...cutRightPreview!.replacements];

    // 2. Ahora recortar la punta sobresaliente de la base de tri_left en (295, 300):
    // Debe detectar la interseccion en T contra el segmento inferior recortado de tri_right y conservar el tramo izquierdo
    const cutLeftBasePreview = computeTrimPreview({ x: 295, y: 300 }, afterFirstTrim, 14);
    expect(cutLeftBasePreview).not.toBeNull();
    expect(cutLeftBasePreview!.targetStrokeId).toBe('tri_left');
    expect(cutLeftBasePreview!.cutPoints).toHaveLength(1);
    // Los reemplazos deben incluir los otros 2 lados del triangulo izquierdo + el tramo restante izquierdo de la base (total 3)
    expect(cutLeftBasePreview!.replacements).toHaveLength(3);
  });
});
