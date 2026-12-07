import { describe, expect, it } from 'vitest';
import type { InkStroke } from '../../types/tintel';
import { eraseStandardPartial, eraseWholeStrokes } from './eraserEngine';

const makeHorizontalStroke = (id: string, y: number): InkStroke => {
  const points = Array.from({ length: 21 }, (_, i) => ({
    x: i * 10,
    y,
    pressure: 0.5,
    v: 0.25,
  }));
  return {
    id,
    tool: 'pen',
    penVariant: 'fountain',
    color: '#000000',
    size: 2.5,
    opacity: 1,
    points,
    bbox: { minX: -5, minY: y - 5, maxX: 205, maxY: y + 5 },
    createdAt: 0,
  };
};

describe('eraserEngine', () => {
  it('eraseWholeStrokes elimina únicamente el trazo intersectado', () => {
    const s1 = makeHorizontalStroke('s1', 50);
    const s2 = makeHorizontalStroke('s2', 150);

    const res = eraseWholeStrokes([s1, s2], { x: 100, y: 40 }, { x: 100, y: 60 }, 8);
    expect(res.changed).toBe(true);
    expect(res.nextStrokes.map((s) => s.id)).toEqual(['s2']);
  });

  it('eraseStandardPartial divide el trazo en dos segmentos preservando initialArcLength y skipExitTaper', () => {
    const s1 = makeHorizontalStroke('s1', 50);

    const res = eraseStandardPartial([s1], { x: 100, y: 40 }, { x: 100, y: 60 }, 10);
    expect(res.changed).toBe(true);
    expect(res.nextStrokes.length).toBe(2);

    const [leftPart, rightPart] = res.nextStrokes;
    expect(leftPart.initialArcLength).toBe(0);
    expect(leftPart.skipExitTaper).toBe(true);
    expect(rightPart.initialArcLength).toBeGreaterThan(100);
    expect(rightPart.skipExitTaper).toBe(false);
  });

  it('no modifica trazos fuera del rango del borrador', () => {
    const s1 = makeHorizontalStroke('s1', 50);
    const res = eraseStandardPartial([s1], { x: 100, y: 300 }, { x: 120, y: 300 }, 10);
    expect(res.changed).toBe(false);
    expect(res.nextStrokes).toEqual([s1]);
  });

  it('eraseStandardPartial interpola la presión real del trazo al subdividir segmentos', () => {
    const gradStroke: InkStroke = {
      id: 's_press',
      tool: 'pen',
      penVariant: 'fountain',
      useHardwarePressure: true,
      color: '#000000',
      size: 3,
      opacity: 1,
      points: [
        { x: 0, y: 50, pressure: 0.2 },
        { x: 100, y: 50, pressure: 0.9 },
        { x: 200, y: 50, pressure: 0.9 },
      ],
      bbox: { minX: -5, minY: 45, maxX: 205, maxY: 55 },
      createdAt: 0,
    };

    const res = eraseStandardPartial([gradStroke], { x: 50, y: 40 }, { x: 50, y: 60 }, 8);
    expect(res.changed).toBe(true);
    expect(res.nextStrokes.length).toBe(2);
    const leftEndPressure = res.nextStrokes[0].points[res.nextStrokes[0].points.length - 1].pressure;
    const rightStartPressure = res.nextStrokes[1].points[0].pressure;
    // La presión debe conservar el gradiente creciente en lugar de caer a 0.5 fijo
    expect(leftEndPressure).toBeGreaterThan(0.35);
    expect(leftEndPressure).toBeLessThan(0.6);
    expect(rightStartPressure).toBeGreaterThan(0.55);
  });

  it('evita el crecimiento acumulado de stroke.id en borrados parciales sucesivos', () => {
    let strokes = [makeHorizontalStroke('st_base_123', 50)];
    for (let cut = 0; cut < 5; cut++) {
      const x = 30 + cut * 30;
      const res = eraseStandardPartial(strokes, { x, y: 40 }, { x, y: 60 }, 6);
      expect(res.changed).toBe(true);
      strokes = res.nextStrokes;
    }
    for (const s of strokes) {
      const occurrences = s.id.split('_part_').length - 1;
      expect(occurrences).toBeLessThanOrEqual(1);
      expect(s.id.startsWith('st_base_123_part_')).toBe(true);
    }
  });

  it('options.highlighterOnly borra unicamente marcadores y conserva trazos de pluma', () => {
    const penStroke = makeHorizontalStroke('pen_1', 50);
    const hlStroke: InkStroke = {
      ...makeHorizontalStroke('hl_1', 50),
      tool: 'highlighter',
      penVariant: undefined,
      color: '#eab308',
      opacity: 0.38,
    };

    const wholeRes = eraseWholeStrokes(
      [penStroke, hlStroke],
      { x: 100, y: 40 },
      { x: 100, y: 60 },
      10,
      { highlighterOnly: true }
    );
    expect(wholeRes.changed).toBe(true);
    expect(wholeRes.nextStrokes.map((s) => s.id)).toEqual(['pen_1']);

    const partialRes = eraseStandardPartial(
      [penStroke, hlStroke],
      { x: 100, y: 40 },
      { x: 100, y: 60 },
      10,
      { highlighterOnly: true }
    );
    expect(partialRes.changed).toBe(true);
    expect(partialRes.nextStrokes.some((s) => s.id === 'pen_1')).toBe(true);
    expect(partialRes.nextStrokes.filter((s) => s.tool === 'highlighter').length).toBe(2);
    expect(partialRes.affectedBBox).not.toBeNull();
  });

  it('options.targetFilter permite borrar selectivamente solo pluma, solo marcador o solo cinta', () => {
    const penStroke = makeHorizontalStroke('pen_1', 50);
    const hlStroke: InkStroke = {
      ...makeHorizontalStroke('hl_1', 50),
      tool: 'highlighter',
      penVariant: undefined,
      color: '#eab308',
      opacity: 0.38,
    };
    const tapeStroke: InkStroke = {
      ...makeHorizontalStroke('tape_1', 50),
      tool: 'highlighter',
      penVariant: undefined,
      isStudyTape: true,
      color: '#38bdf8',
      opacity: 1,
    };
    const all = [penStroke, hlStroke, tapeStroke];

    const penOnlyRes = eraseWholeStrokes(
      all,
      { x: 100, y: 40 },
      { x: 100, y: 60 },
      10,
      { targetFilter: 'pen' }
    );
    expect(penOnlyRes.nextStrokes.map((s) => s.id)).toEqual(['hl_1', 'tape_1']);

    const hlOnlyRes = eraseWholeStrokes(
      all,
      { x: 100, y: 40 },
      { x: 100, y: 60 },
      10,
      { targetFilter: 'highlighter' }
    );
    expect(hlOnlyRes.nextStrokes.map((s) => s.id)).toEqual(['pen_1', 'tape_1']);

    const tapeOnlyRes = eraseWholeStrokes(
      all,
      { x: 100, y: 40 },
      { x: 100, y: 60 },
      10,
      { targetFilter: 'tape' }
    );
    expect(tapeOnlyRes.nextStrokes.map((s) => s.id)).toEqual(['pen_1', 'hl_1']);
  });
});
