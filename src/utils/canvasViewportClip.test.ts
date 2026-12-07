import { describe, expect, it } from 'vitest';
import {
  computeCanvasViewportClip,
  isVisibleRectCoveredByClip,
} from './canvasViewportClip';
import { getDoublePageSpreadIndices } from '../components/InkCanvas';
import { buildVisualThumbSignature } from '../components/PageThumbnail';
import type { NotebookPage } from '../types/tintel';

describe('canvasViewportClip (zoom extremo HiDPI < 40 MB VRAM)', () => {
  it('mantiene pagina completa cuando zoom * dpr <= 2.5', () => {
    const clip = computeCanvasViewportClip({
      pageWidth: 820,
      pageHeight: 1120,
      zoom: 1.0,
      dpr: 2.0,
      isAndroid: true,
    });
    expect(clip.isClipped).toBe(false);
    expect(clip.x).toBe(0);
    expect(clip.y).toBe(0);
    expect(clip.w).toBe(820);
    expect(clip.h).toBe(1120);
    expect(clip.scaleFactor).toBe(2.0);
  });

  it('recorta al viewport visible cuando zoom * dpr > 2.5 manteniendo nitidez vectorial hasta 800% con VRAM acotada', () => {
    const zoom = 6.0;
    const clip = computeCanvasViewportClip({
      pageWidth: 820,
      pageHeight: 1120,
      zoom,
      dpr: 2.0,
      isAndroid: true,
      pageRect: {
        left: -1500,
        top: -2000,
        right: -1500 + 820 * zoom,
        bottom: -2000 + 1120 * zoom,
        width: 820 * zoom,
        height: 1120 * zoom,
      },
      viewportRect: {
        left: 0,
        top: 0,
        right: 400,
        bottom: 700,
        width: 400,
        height: 700,
      },
    });

    expect(clip.isClipped).toBe(true);
    expect(clip.w).toBeLessThan(820);
    expect(clip.h).toBeLessThan(1120);
    expect(clip.scaleFactor).toBeGreaterThan(2.5);
    const backingPixels = Math.round(clip.w * clip.scaleFactor) * Math.round(clip.h * clip.scaleFactor);
    // <= 4.0M pixeles RGBA = <= 16 MB por canvas (< 40 MB totales)
    expect(backingPixels).toBeLessThanOrEqual(4_150_000);
  });

  it('isVisibleRectCoveredByClip detecta cuando un paneo sale del margen recortado', () => {
    const clip = {
      x: 150,
      y: 200,
      w: 250,
      h: 300,
      scaleFactor: 5,
      isClipped: true,
    };
    const vp = { left: 0, top: 0, right: 400, bottom: 500, width: 400, height: 500 };

    // Visible dentro de [200..300, 250..375] -> cubierto por [150..400, 200..500]
    expect(
      isVisibleRectCoveredByClip(
        clip,
        820,
        1120,
        { left: -800, top: -1000, right: 2480, bottom: 3480, width: 3280, height: 4480 },
        vp,
        16
      )
    ).toBe(true);

    // Paneo fuerte hacia la izquierda (visible cerca de x = 0..100) -> fuera del clip
    expect(
      isVisibleRectCoveredByClip(
        clip,
        820,
        1120,
        { left: 0, top: -1000, right: 3280, bottom: 3480, width: 3280, height: 4480 },
        vp,
        16
      )
    ).toBe(false);
  });
});

describe('getDoublePageSpreadIndices (pliegos fijos 0-1, 2-3)', () => {
  it('mantiene pliegos fijos al alternar entre pagina izquierda y derecha', () => {
    expect(getDoublePageSpreadIndices(0, 5)).toEqual({ leftIndex: 0, rightIndex: 1 });
    expect(getDoublePageSpreadIndices(1, 5)).toEqual({ leftIndex: 0, rightIndex: 1 });
    expect(getDoublePageSpreadIndices(2, 5)).toEqual({ leftIndex: 2, rightIndex: 3 });
    expect(getDoublePageSpreadIndices(3, 5)).toEqual({ leftIndex: 2, rightIndex: 3 });
    expect(getDoublePageSpreadIndices(4, 5)).toEqual({ leftIndex: 4, rightIndex: null });
  });
});

describe('buildVisualThumbSignature (firma integral de miniaturas)', () => {
  const basePage: NotebookPage = {
    id: 'pg_thumb_1',
    notebookId: 'nb_1',
    index: 0,
    template: 'blank',
    paperColor: 'white',
    strokes: [
      {
        id: 's1',
        tool: 'pen',
        color: '#000000',
        size: 2,
        opacity: 1,
        points: [{ x: 10, y: 10, pressure: 0.5 }],
        bbox: { minX: 8, minY: 8, maxX: 12, maxY: 12 },
        createdAt: 1,
      },
      {
        id: 's2',
        tool: 'pen',
        color: '#000000',
        size: 2,
        opacity: 1,
        points: [{ x: 50, y: 50, pressure: 0.5 }],
        bbox: { minX: 48, minY: 48, maxX: 52, maxY: 52 },
        createdAt: 2,
      },
      {
        id: 's3',
        tool: 'pen',
        color: '#000000',
        size: 2,
        opacity: 1,
        points: [{ x: 90, y: 90, pressure: 0.5 }],
        bbox: { minX: 88, minY: 88, maxX: 92, maxY: 92 },
        createdAt: 3,
      },
    ],
    textBoxes: [
      {
        id: 't1',
        x: 100,
        y: 100,
        width: 120,
        height: 60,
        text: 'ABC',
        fontSize: 20,
        fontFamily: 'Inter',
        color: '#000000',
        createdAt: 1,
      },
    ],
    updatedAt: 100,
  };

  it('detecta cambios en trazos intermedios, contenido de texto del mismo largo y rotacion de texto', () => {
    const sigBase = buildVisualThumbSignature(basePage);

    const editedMiddleStroke: NotebookPage = {
      ...basePage,
      strokes: [
        basePage.strokes[0],
        { ...basePage.strokes[1], color: '#ef4444' },
        basePage.strokes[2],
      ],
    };
    expect(buildVisualThumbSignature(editedMiddleStroke)).not.toBe(sigBase);

    const editedSameLenText: NotebookPage = {
      ...basePage,
      textBoxes: [{ ...basePage.textBoxes![0], text: 'XYZ' }],
    };
    expect(buildVisualThumbSignature(editedSameLenText)).not.toBe(sigBase);

    const rotatedText: NotebookPage = {
      ...basePage,
      textBoxes: [{ ...basePage.textBoxes![0], rotation: 45 }],
    };
    expect(buildVisualThumbSignature(rotatedText)).not.toBe(sigBase);
  });
});
