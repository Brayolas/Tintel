import { describe, expect, it } from 'vitest';
import type { InkStroke } from '../../types/tintel';
import { computeShapeDimensionLabels } from './geometryLabels';
import type { GeometryUnitConfig } from './geometryUnits';

const a4Dims = { width: 820, widthMm: 210 };
const cmCfg: GeometryUnitConfig = {
  measurementUnit: 'cm',
  scaleMode: 'ratio',
  scaleDenominator: 1,
  unitsPerGridCell: 1,
};

function makeShape(
  shapeKind: InkStroke['shapeKind'],
  shapePoints: { x: number; y: number }[],
  extra?: Partial<InkStroke>
): InkStroke {
  return {
    id: 'test-shape',
    tool: 'shape',
    shapeKind,
    shapePoints,
    color: '#000000',
    size: 1.5,
    opacity: 1,
    points: shapePoints.map((p) => ({ ...p, pressure: 0.5 })),
    bbox: { minX: 0, minY: 0, maxX: 500, maxY: 500 },
    createdAt: 1,
    ...extra,
  };
}

describe('geometryLabels calculo de cotas sobre figuras geometricas', () => {
  it('calcula etiqueta de longitud para segmento y flecha en unidades reales', () => {
    const pxPerCm = (820 / 210) * 10;
    const seg = makeShape('line', [
      { x: 100, y: 100 },
      { x: 100 + pxPerCm * 3, y: 100 },
    ]);
    const labels = computeShapeDimensionLabels(seg, cmCfg, a4Dims);
    expect(labels).toHaveLength(1);
    expect(labels[0].text).toBe('3 cm');
    expect(labels[0].x).toBeCloseTo(100 + pxPerCm * 1.5, 1);

    const arrow = makeShape('arrow', [
      { x: 50, y: 80 },
      { x: 50, y: 80 + pxPerCm * 2 },
    ]);
    expect(computeShapeDimensionLabels(arrow, cmCfg, a4Dims)[0].text).toBe('2 cm');
  });

  it('calcula radio para circulo y arco recortado', () => {
    const pxPerCm = (820 / 210) * 10;
    const r = pxPerCm * 2.5;
    const circle = makeShape('ellipse', [
      { x: 200 - r, y: 200 - r },
      { x: 200 + r, y: 200 + r },
    ]);
    const cLabels = computeShapeDimensionLabels(circle, cmCfg, a4Dims);
    expect(cLabels).toHaveLength(1);
    expect(cLabels[0].text).toBe('R 2.5 cm');

    const arc = makeShape('arc', [
      { x: 200, y: 200 },
      { x: 200 + r, y: 200 },
      { x: 200, y: 200 + r },
    ]);
    const aLabels = computeShapeDimensionLabels(arc, cmCfg, a4Dims);
    expect(aLabels).toHaveLength(1);
    expect(aLabels[0].text).toBe('R 2.5 cm');
  });

  it('calcula ancho y alto en rectangulo, lados en triangulo y lado unico en poligono regular', () => {
    const pxPerCm = (820 / 210) * 10;
    const rect = makeShape('rectangle', [
      { x: 100, y: 100 },
      { x: 100 + pxPerCm * 4, y: 100 + pxPerCm * 2 },
    ]);
    const rLabels = computeShapeDimensionLabels(rect, cmCfg, a4Dims);
    expect(rLabels.map((l) => l.text)).toEqual(['4 cm', '2 cm']);

    const tri = makeShape('triangle', [
      { x: 100, y: 100 },
      { x: 100 + pxPerCm * 3, y: 100 },
      { x: 100, y: 100 + pxPerCm * 4 },
    ]);
    const tLabels = computeShapeDimensionLabels(tri, cmCfg, a4Dims);
    expect(tLabels).toHaveLength(3);
    expect(tLabels.map((l) => l.text)).toContain('5 cm');

    const side = pxPerCm * 2;
    const pentagon = makeShape(
      'polygon',
      Array.from({ length: 5 }, (_, k) => {
        const ang = -Math.PI / 2 + (k * Math.PI * 2) / 5;
        const rad = side / (2 * Math.sin(Math.PI / 5));
        return { x: 250 + Math.cos(ang) * rad, y: 250 + Math.sin(ang) * rad };
      })
    );
    const pLabels = computeShapeDimensionLabels(pentagon, cmCfg, a4Dims);
    expect(pLabels).toHaveLength(1);
    expect(pLabels[0].text).toBe('L 2 cm');
  });

  it('omite puntos geometricos, rectas infinitas, semirrectas y cintas de estudio', () => {
    expect(computeShapeDimensionLabels(makeShape('point', [{ x: 10, y: 10 }]), cmCfg, a4Dims)).toEqual([]);
    expect(
      computeShapeDimensionLabels(
        makeShape('infinite-line', [
          { x: 10, y: 10 },
          { x: 100, y: 10 },
        ]),
        cmCfg,
        a4Dims
      )
    ).toEqual([]);
    expect(
      computeShapeDimensionLabels(
        makeShape('ray', [
          { x: 10, y: 10 },
          { x: 100, y: 10 },
        ]),
        cmCfg,
        a4Dims
      )
    ).toEqual([]);
    expect(
      computeShapeDimensionLabels(
        makeShape(
          'line',
          [
            { x: 10, y: 10 },
            { x: 120, y: 10 },
          ],
          { isStudyTape: true }
        ),
        cmCfg,
        a4Dims
      )
    ).toEqual([]);
  });
});
