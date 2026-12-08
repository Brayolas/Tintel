import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { computeCenteredPdfImagePlacement } from './pdfExport';
import { buildNativeVectorPdfBytes, SvgPathRecorder } from './nativePdfLibExport';
import { buildFountainPenPath } from '../tools/writing/writingEngine';

/**
 * Replica exactamente la secuencia de matrices CTM emitida por jsPDF 4.x en `addImage`:
 *   T(x, H - (y + h)) * R(angle) * S(w, h)
 * evaluada sobre el centro (0.5, 0.5) del cuadrado unitario de la imagen XObject.
 */
function evalJsPdfImageCenterInPdfSpace(
  placedX: number,
  placedY: number,
  w: number,
  h: number,
  angleDeg: number,
  pageHeight: number
): { pdfX: number; pdfY: number } {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const sx = 0.5 * w;
  const sy = 0.5 * h;
  const rx = sx * cos - sy * sin;
  const ry = sx * sin + sy * cos;
  return {
    pdfX: placedX + rx,
    pdfY: pageHeight - (placedY + h) + ry,
  };
}

describe('computeCenteredPdfImagePlacement (I7)', () => {
  it('mantiene el centro exacto de la imagen para cualquier angulo de rotacion', () => {
    const pageH = 1120;
    const x = 100;
    const y = 200;
    const w = 300;
    const h = 150;
    const expectedPdfCenterX = x + w / 2;
    const expectedPdfCenterY = pageH - (y + h / 2);

    for (const rot of [0, 30, 45, 90, 135, 180, -45, -90, 270]) {
      const placed = computeCenteredPdfImagePlacement(x, y, w, h, rot);
      const actual = evalJsPdfImageCenterInPdfSpace(
        placed.x,
        placed.y,
        w,
        h,
        placed.angle,
        pageH
      );
      expect(actual.pdfX).toBeCloseTo(expectedPdfCenterX, 6);
      expect(actual.pdfY).toBeCloseTo(expectedPdfCenterY, 6);
    }
  });
});

describe('buildNativeVectorPdfBytes (Punto 9)', () => {
  it('combina paginas vectoriales nativas del PDF fuente con paginas insertadas y trazos', async () => {
    const srcPdf = await PDFDocument.create();
    srcPdf.addPage([612, 792]);
    const srcBytes = await srcPdf.save();

    const outBytes = await buildNativeVectorPdfBytes(
      [
        {
          id: 'p1',
          notebookId: 'nb_pdf',
          index: 0,
          template: 'blank',
          paperColor: 'white',
          pdfPageNumber: 1,
          updatedAt: 1000,
          strokes: [
            {
              id: 's1',
              tool: 'pen',
              penVariant: 'ballpoint',
              color: '#007aff',
              size: 3,
              opacity: 1,
              points: [
                { x: 100, y: 100, pressure: 0.5 },
                { x: 250, y: 200, pressure: 0.5 },
              ],
              bbox: { minX: 100, minY: 100, maxX: 250, maxY: 200 },
              createdAt: 1000,
            },
          ],
          textBoxes: [
            {
              id: 'tb1',
              x: 120,
              y: 120,
              width: 200,
              text: 'Nota vectorial',
              fontSize: 18,
              fontFamily: 'Inter',
              color: '#000000',
              createdAt: 1000,
            },
          ],
        },
        {
          id: 'p2',
          notebookId: 'nb_pdf',
          index: 1,
          template: 'ruled',
          paperColor: 'white',
          updatedAt: 1000,
          strokes: [],
        },
      ],
      820,
      1120,
      srcBytes
    );

    const parsed = await PDFDocument.load(outBytes);
    expect(parsed.getPageCount()).toBe(2);
    expect(parsed.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
    expect(parsed.getPage(1).getSize()).toEqual({ width: 820, height: 1120 });
  });

  it('exporta pluma estilografica solida y discontinua + word-wrap de PageTextBox sin errores', async () => {
    const srcPdf = await PDFDocument.create();
    srcPdf.addPage([612, 792]);
    const srcBytes = await srcPdf.save();

    const outBytes = await buildNativeVectorPdfBytes(
      [
        {
          id: 'p_fountain',
          notebookId: 'nb_pdf',
          index: 0,
          template: 'blank',
          paperColor: 'white',
          pdfPageNumber: 1,
          updatedAt: 2000,
          strokes: [
            {
              id: 's_solid_fp',
              tool: 'pen',
              penVariant: 'fountain',
              lineStyle: 'solid',
              color: '#111111',
              size: 4,
              opacity: 1,
              preStabilized: true,
              points: [
                { x: 50, y: 60, pressure: 0.4, v: 0.3 },
                { x: 90, y: 80, pressure: 0.6, v: 0.5 },
                { x: 140, y: 70, pressure: 0.5, v: 0.4 },
              ],
              bbox: { minX: 50, minY: 60, maxX: 140, maxY: 80 },
              createdAt: 2000,
            },
            {
              id: 's_dashed_fp',
              tool: 'pen',
              penVariant: 'fountain',
              lineStyle: 'dashed',
              color: '#e11d48',
              size: 3,
              opacity: 1,
              preStabilized: true,
              points: [
                { x: 50, y: 120, pressure: 0.5 },
                { x: 150, y: 120, pressure: 0.5 },
                { x: 240, y: 135, pressure: 0.5 },
              ],
              bbox: { minX: 50, minY: 120, maxX: 240, maxY: 135 },
              createdAt: 2001,
            },
          ],
          textBoxes: [
            {
              id: 'tb_wrap',
              x: 60,
              y: 200,
              width: 140,
              height: 120,
              text: 'Texto largo con ajuste automatico de linea y formato subrayado centrado • lista',
              fontSize: 16,
              fontFamily: 'Times New Roman, serif',
              color: '#1e293b',
              bold: true,
              italic: true,
              underline: true,
              alignment: 'center',
              createdAt: 2002,
            },
          ],
        },
      ],
      820,
      1120,
      srcBytes
    );

    const parsed = await PDFDocument.load(outBytes);
    expect(parsed.getPageCount()).toBe(1);
    expect(outBytes.byteLength).toBeGreaterThan(srcBytes.byteLength);
  });

  it('exporta figuras Draw & Hold (pluma estilografica), PageTextBox rotado y Study Tape encima del texto', async () => {
    const srcPdf = await PDFDocument.create();
    srcPdf.addPage([612, 792]);
    const srcBytes = await srcPdf.save();

    const outBytes = await buildNativeVectorPdfBytes(
      [
        {
          id: 'p_draw_hold',
          notebookId: 'nb_pdf',
          index: 0,
          template: 'blank',
          paperColor: 'white',
          pdfPageNumber: 1,
          updatedAt: 3000,
          strokes: [
            {
              id: 's_hold_arrow',
              tool: 'pen',
              penVariant: 'fountain',
              shapeKind: 'arrow',
              shapePoints: [
                { x: 80, y: 120 },
                { x: 260, y: 120 },
              ],
              lineStyle: 'solid',
              color: '#007aff',
              size: 3,
              opacity: 1,
              points: [
                { x: 80, y: 120, pressure: 0.5 },
                { x: 260, y: 120, pressure: 0.5 },
              ],
              bbox: { minX: 70, minY: 100, maxX: 270, maxY: 140 },
              createdAt: 3000,
            },
            {
              id: 's_hold_rect',
              tool: 'pen',
              penVariant: 'fountain',
              shapeKind: 'rectangle',
              shapePoints: [
                { x: 100, y: 200 },
                { x: 240, y: 290 },
              ],
              lineStyle: 'solid',
              color: '#111111',
              size: 3,
              opacity: 1,
              points: [
                { x: 100, y: 200, pressure: 0.5 },
                { x: 240, y: 200, pressure: 0.5 },
                { x: 240, y: 290, pressure: 0.5 },
                { x: 100, y: 290, pressure: 0.5 },
                { x: 100, y: 200, pressure: 0.5 },
              ],
              bbox: { minX: 95, minY: 195, maxX: 245, maxY: 295 },
              createdAt: 3001,
            },
            {
              id: 's_tape_over_text',
              tool: 'highlighter',
              isStudyTape: true,
              layerPlacement: 'front',
              color: '#eab308',
              size: 24,
              opacity: 1,
              points: [
                { x: 120, y: 360, pressure: 0.5 },
                { x: 280, y: 360, pressure: 0.5 },
              ],
              bbox: { minX: 100, minY: 340, maxX: 300, maxY: 380 },
              createdAt: 3002,
            },
          ],
          textBoxes: [
            {
              id: 'tb_rot',
              x: 120,
              y: 340,
              width: 160,
              height: 80,
              rotation: 30,
              text: 'Texto rotado bajo cinta',
              fontSize: 18,
              fontFamily: 'Inter',
              color: '#000000',
              underline: true,
              createdAt: 3003,
            },
          ],
        },
      ],
      820,
      1120,
      srcBytes
    );

    const parsed = await PDFDocument.load(outBytes);
    expect(parsed.getPageCount()).toBe(1);
    expect(outBytes.byteLength).toBeGreaterThan(srcBytes.byteLength);
  });

  it('exporta cuaderno nativo sin PDF fuente (plantilla, marcador biselado, rayo acotado a pageWidth/pageHeight y PageThumbnail sig)', async () => {
    const outBytes = await buildNativeVectorPdfBytes(
      [
        {
          id: 'p_no_src',
          notebookId: 'nb_plain',
          index: 0,
          template: 'grid',
          paperColor: '#eef6ff',
          updatedAt: 4000,
          strokes: [
            {
              id: 's_chisel_hl',
              tool: 'highlighter',
              highlighterTip: 'chisel',
              color: '#eab308',
              size: 16,
              opacity: 0.34,
              points: [
                { x: 60, y: 120, pressure: 0.5 },
                { x: 260, y: 120, pressure: 0.5 },
              ],
              bbox: { minX: 50, minY: 100, maxX: 270, maxY: 140 },
              createdAt: 4001,
            },
            {
              id: 's_ray_custom_dim',
              tool: 'pen',
              penVariant: 'ballpoint',
              shapeKind: 'ray',
              shapePoints: [
                { x: 100, y: 100 },
                { x: 200, y: 150 },
              ],
              isConstructionGuide: true,
              color: '#007aff',
              size: 2,
              opacity: 1,
              points: [
                { x: 100, y: 100, pressure: 0.5 },
                { x: 200, y: 150, pressure: 0.5 },
              ],
              bbox: { minX: 100, minY: 100, maxX: 600, maxY: 800 },
              createdAt: 4002,
            },
          ],
        },
      ],
      600,
      800,
      null
    );

    const parsed = await PDFDocument.load(outBytes);
    expect(parsed.getPageCount()).toBe(1);
    expect(parsed.getPage(0).getSize()).toEqual({ width: 600, height: 800 });
  });

  it('emite arcos SVG en sentido horario (sweep-flag 1) para articulaciones de pluma estilografica sin huecos nonzero', async () => {
    const recorder = new SvgPathRecorder(
      (x) => x,
      (y) => y
    );
    buildFountainPenPath(
      [
        { x: 40, y: 80, pressure: 0.5, v: 0.4 },
        { x: 65, y: 120, pressure: 0.5, v: 0.45 },
        { x: 95, y: 85, pressure: 0.5, v: 0.5 },
        { x: 130, y: 130, pressure: 0.5, v: 0.35 },
      ],
      4,
      50,
      50,
      0,
      { targetPath: recorder }
    );
    const svg = recorder.toSvgString();
    expect(svg).toContain('0 1 1');
    expect(svg).not.toContain('0 1 0');

    const outBytes = await buildNativeVectorPdfBytes(
      [
        {
          id: 'p_fountain_winding',
          notebookId: 'nb_winding',
          index: 0,
          template: 'blank',
          paperColor: 'white',
          updatedAt: 5000,
          strokes: [
            {
              id: 's_fp_curve',
              tool: 'pen',
              penVariant: 'fountain',
              lineStyle: 'solid',
              color: '#000000',
              size: 4,
              opacity: 1,
              points: [
                { x: 40, y: 80, pressure: 0.5, v: 0.4 },
                { x: 65, y: 120, pressure: 0.5, v: 0.45 },
                { x: 95, y: 85, pressure: 0.5, v: 0.5 },
                { x: 130, y: 130, pressure: 0.5, v: 0.35 },
              ],
              bbox: { minX: 36, minY: 76, maxX: 134, maxY: 134 },
              createdAt: 5000,
            },
          ],
        },
      ],
      820,
      1120,
      null
    );
    const parsed = await PDFDocument.load(outBytes);
    expect(parsed.getPageCount()).toBe(1);
  });
});
