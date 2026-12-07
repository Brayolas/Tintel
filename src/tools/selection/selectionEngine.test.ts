import { describe, expect, it } from 'vitest';
import type { InkStroke, PageImage, PageTextBox } from '../../types/tintel';
import {
  computeCombinedSelectionBBox,
  findItemsInLasso,
  findSingleItemAtPoint,
  restyleSelectedStrokes,
  rotateSelectedItems,
  scaleSelectedItems,
  translateSelectedItems,
} from './selectionEngine';

const sampleStroke: InkStroke = {
  id: 'st_1',
  tool: 'pen',
  color: '#000000',
  size: 2,
  opacity: 1,
  points: [
    { x: 100, y: 100, pressure: 0.5 },
    { x: 150, y: 100, pressure: 0.5 },
  ],
  bbox: { minX: 96, minY: 96, maxX: 154, maxY: 104 },
  createdAt: 0,
};

const sampleImage: PageImage = {
  id: 'img_1',
  dataUrl: 'data:image/png;base64,',
  x: 20,
  y: 20,
  width: 300,
  height: 300,
  createdAt: 0,
};

const sampleText: PageTextBox = {
  id: 'txt_1',
  x: 400,
  y: 400,
  width: 120,
  height: 60,
  text: 'Hola',
  fontSize: 20,
  fontFamily: 'Inter',
  color: '#000000',
  createdAt: 0,
};

describe('selectionEngine', () => {
  it('findItemsInLasso selecciona trazos dentro del rectángulo sin arrastrar una imagen de fondo mayor', () => {
    const found = findItemsInLasso(
      [sampleStroke],
      [sampleImage],
      [sampleText],
      [
        { x: 80, y: 80 },
        { x: 180, y: 130 },
      ],
      'rectangle'
    );
    expect(found.strokeIds).toEqual(['st_1']);
    expect(found.imageIds).toEqual([]);
    expect(found.textIds).toEqual([]);
  });

  it('findSingleItemAtPoint prioriza texto, luego trazo frontal y finalmente imagen', () => {
    expect(findSingleItemAtPoint([sampleStroke], [sampleImage], [sampleText], { x: 420, y: 420 }).textIds).toEqual([
      'txt_1',
    ]);
    expect(findSingleItemAtPoint([sampleStroke], [sampleImage], [sampleText], { x: 125, y: 100 }).strokeIds).toEqual([
      'st_1',
    ]);
    expect(findSingleItemAtPoint([sampleStroke], [sampleImage], [sampleText], { x: 40, y: 40 }).imageIds).toEqual([
      'img_1',
    ]);
  });

  it('translateSelectedItems, scaleSelectedItems y rotateSelectedItems actualizan coordenadas y bbox', () => {
    const strokeSet = new Set(['st_1']);
    const emptySet = new Set<string>();

    const moved = translateSelectedItems([sampleStroke], [], [], strokeSet, emptySet, emptySet, 20, -10);
    expect(moved.nextStrokes[0].points[0]).toMatchObject({ x: 120, y: 90 });

    const initialBBox = computeCombinedSelectionBBox([sampleStroke], [], [], ['st_1'], [], [])!;
    const scaled = scaleSelectedItems(
      [sampleStroke],
      [],
      [],
      strokeSet,
      emptySet,
      emptySet,
      initialBBox,
      {
        minX: initialBBox.minX,
        minY: initialBBox.minY,
        maxX: initialBBox.minX + (initialBBox.maxX - initialBBox.minX) * 2,
        maxY: initialBBox.minY + (initialBBox.maxY - initialBBox.minY) * 2,
      }
    );
    expect(scaled.nextStrokes[0].points[1].x).toBeGreaterThan(sampleStroke.points[1].x);

    const rotated = rotateSelectedItems(
      [sampleStroke],
      [],
      [],
      strokeSet,
      emptySet,
      emptySet,
      125,
      100,
      Math.PI / 2
    );
    expect(rotated.nextStrokes[0].points[0].x).toBeCloseTo(125, 1);
    expect(rotated.nextStrokes[0].points[0].y).toBeCloseTo(75, 1);
  });

  it('scaleSelectedItems escala correctamente imagenes rotadas 90 grados proyectando sobre sus ejes locales', () => {
    const rotImg: PageImage = {
      id: 'img_rot',
      dataUrl: '',
      x: 100,
      y: 100,
      width: 200,
      height: 100,
      rotation: 90,
      createdAt: 0,
    };
    const bbox = computeCombinedSelectionBBox([], [rotImg], [], [], ['img_rot'], [])!;
    // Estirar 2x solo en el eje X del mundo -> en una imagen rotada 90 deg, el eje X del mundo coincide con su alto local
    const scaled = scaleSelectedItems(
      [],
      [rotImg],
      [],
      new Set(),
      new Set(['img_rot']),
      new Set(),
      bbox,
      {
        minX: bbox.minX,
        minY: bbox.minY,
        maxX: bbox.minX + (bbox.maxX - bbox.minX) * 2,
        maxY: bbox.maxY,
      }
    );
    expect(scaled.nextImages[0].width).toBeCloseTo(200, 1);
    expect(scaled.nextImages[0].height).toBeCloseTo(200, 1);
  });

  it('soporta rotacion real en PageTextBox y deteccion de clic/lazo sobre cuadros rotados', () => {
    const tb: PageTextBox = {
      ...sampleText,
      x: 200,
      y: 200,
      width: 200,
      height: 60,
    };
    const rotated = rotateSelectedItems(
      [],
      [],
      [tb],
      new Set(),
      new Set(),
      new Set(['txt_1']),
      300,
      230,
      Math.PI / 2
    );
    const rotTb = rotated.nextTextBoxes[0];
    expect(rotTb.rotation).toBeCloseTo(90, 1);

    // Punto en (300, 310) esta dentro del texto rotado 90 deg (vertical), pero fuera del rectangulo horizontal original
    const hit = findSingleItemAtPoint([], [], [rotTb], { x: 300, y: 310 });
    expect(hit.textIds).toEqual(['txt_1']);
  });

  it('restyleSelectedStrokes modifica color y grosor solo de los trazos seleccionados', () => {
    const otherStroke: InkStroke = { ...sampleStroke, id: 'st_2', color: '#111111' };
    const updated = restyleSelectedStrokes(
      [sampleStroke, otherStroke],
      new Set(['st_1']),
      { color: '#ef4444', sizeMm: 0.6 }
    );
    expect(updated[0].color).toBe('#ef4444');
    expect(updated[0].sizeMm).toBe(0.6);
    expect(updated[0].size).toBeGreaterThan(sampleStroke.size);
    expect(updated[1].color).toBe('#111111');
  });

  it('rotateSelectedItems rota tambien shapePoints en figuras Draw & Hold (tool pen/highlighter)', () => {
    const holdRect: InkStroke = {
      id: 'st_hold_rect',
      tool: 'pen',
      penVariant: 'fountain',
      shapeKind: 'rectangle',
      shapePoints: [
        { x: 100, y: 100 },
        { x: 200, y: 150 },
      ],
      color: '#000000',
      size: 2.5,
      opacity: 1,
      points: [
        { x: 100, y: 100, pressure: 0.5 },
        { x: 200, y: 100, pressure: 0.5 },
        { x: 200, y: 150, pressure: 0.5 },
        { x: 100, y: 150, pressure: 0.5 },
        { x: 100, y: 100, pressure: 0.5 },
      ],
      bbox: { minX: 95, minY: 95, maxX: 205, maxY: 155 },
      createdAt: 0,
    };

    const rotated = rotateSelectedItems(
      [holdRect],
      [],
      [],
      new Set(['st_hold_rect']),
      new Set(),
      new Set(),
      150,
      125,
      Math.PI / 2
    );
    const out = rotated.nextStrokes[0];
    // Al rotar 90 grados un rectangulo Draw & Hold, debe expandir y rotar sus 4 vertices en shapePoints
    expect(out.shapePoints?.length).toBe(4);
    expect(out.shapePoints![0].x).toBeCloseTo(175, 1);
    expect(out.shapePoints![0].y).toBeCloseTo(75, 1);
  });

  it('restyleSelectedStrokes respeta el rango valido de grosor en marcadores (min 1.0 mm)', () => {
    const hlStroke: InkStroke = {
      ...sampleStroke,
      id: 'hl_style',
      tool: 'highlighter',
      size: 18,
      sizeMm: 4.0,
      opacity: 0.38,
    };
    const updated = restyleSelectedStrokes([hlStroke], new Set(['hl_style']), { sizeMm: 0.2 });
    expect(updated[0].sizeMm).toBe(1.0);
    expect(updated[0].size).toBeGreaterThanOrEqual(6);
  });
});
