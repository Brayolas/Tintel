import { describe, expect, it } from 'vitest';
import {
  computeTopAlignedPanY,
  CONTINUOUS_GAP_Y,
  CONTINUOUS_PAD_X,
  CONTINUOUS_PAD_Y,
  getContinuousPageLeftInContent,
  getDoublePageSpreadIndices,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  projectContinuousScrollOnZoom,
} from './InkCanvas';

describe('InkCanvas modo continuous: proyeccion de zoom anclado vertical y horizontal', () => {
  it('getContinuousPageLeftInContent centra cuando cabe en el visor y fija 24 px cuando excede', () => {
    // Hoja mas angosta que el visor (820 px en visor de 1200 px) -> (1200 - 820) / 2 = 190
    expect(getContinuousPageLeftInContent(820, 1200)).toBe(190);
    // Hoja mas ancha que el visor (1640 px en visor de 1200 px) -> padding izquierdo 24 px (w-max sin recorte)
    expect(getContinuousPageLeftInContent(1640, 1200)).toBe(CONTINUOUS_PAD_X);
    // Caso limite exacto: clientW - displayW = 48 -> 24 px
    expect(getContinuousPageLeftInContent(1152, 1200)).toBe(CONTINUOUS_PAD_X);
  });

  it('mantiene anclada la pagina actual (pagina 4) y su punto logico al acercar desde ZoomMenu (centro del visor)', () => {
    const clientWidth = 1200;
    const clientHeight = 800;
    const pageCount = 10;
    const oldZoom = 1.0;
    const newZoom = 2.0;

    // Ubicar el centro del visor exactamente en (logicalX = 410, logicalY = 560) de la pagina indice 3 (Pagina 4)
    const oldDisplayH = Math.round(PAGE_HEIGHT * oldZoom);
    const oldPage3Top = CONTINUOUS_PAD_Y + 3 * (oldDisplayH + CONTINUOUS_GAP_Y);
    const initialScrollTop = oldPage3Top + Math.round(oldDisplayH * 0.5) - clientHeight / 2;
    const initialScrollLeft = 0;

    const projected = projectContinuousScrollOnZoom({
      oldZoom,
      newZoom,
      scrollTop: initialScrollTop,
      scrollLeft: initialScrollLeft,
      clientWidth,
      clientHeight,
      pageCount,
    });

    expect(projected.pageIndex).toBe(3);
    expect(projected.logicalX).toBeCloseTo(PAGE_WIDTH / 2, 1);
    expect(projected.logicalY).toBeCloseTo(PAGE_HEIGHT / 2, 1);

    // Verificar que tras el nuevo scroll el punto logico (410, 560) de la pagina 3 sigue en el centro del visor
    const newDisplayW = Math.round(PAGE_WIDTH * newZoom);
    const newDisplayH = Math.round(PAGE_HEIGHT * newZoom);
    const newPage3Top = CONTINUOUS_PAD_Y + 3 * (newDisplayH + CONTINUOUS_GAP_Y);
    const newPageLeft = getContinuousPageLeftInContent(newDisplayW, clientWidth);

    const visualY = newPage3Top + (projected.logicalY / PAGE_HEIGHT) * newDisplayH - projected.scrollTop;
    const visualX = newPageLeft + (projected.logicalX / PAGE_WIDTH) * newDisplayW - projected.scrollLeft;

    expect(Math.abs(visualY - clientHeight / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(visualX - clientWidth / 2)).toBeLessThanOrEqual(1);
  });

  it('ancla vertical y horizontalmente exactamente bajo el puntero del raton (Ctrl+Rueda)', () => {
    const clientWidth = 1200;
    const clientHeight = 800;
    const pageCount = 8;
    const oldZoom = 1.0;
    const newZoom = 3.0;
    const anchorX = 780; // Derecha del centro
    const anchorY = 260; // Tercio superior del visor

    const oldDisplayW = Math.round(PAGE_WIDTH * oldZoom);
    const oldDisplayH = Math.round(PAGE_HEIGHT * oldZoom);
    const oldPageLeft = getContinuousPageLeftInContent(oldDisplayW, clientWidth);
    const oldPage4Top = CONTINUOUS_PAD_Y + 4 * (oldDisplayH + CONTINUOUS_GAP_Y);
    const initialScrollTop = oldPage4Top + 140;
    const initialScrollLeft = 0;

    const projected = projectContinuousScrollOnZoom({
      oldZoom,
      newZoom,
      scrollTop: initialScrollTop,
      scrollLeft: initialScrollLeft,
      clientWidth,
      clientHeight,
      pageCount,
      anchorViewportX: anchorX,
      anchorViewportY: anchorY,
    });

    expect(projected.pageIndex).toBe(4);
    const expectedLogicalX = ((initialScrollLeft + anchorX - oldPageLeft) / oldDisplayW) * PAGE_WIDTH;
    const expectedLogicalY = ((initialScrollTop + anchorY - oldPage4Top) / oldDisplayH) * PAGE_HEIGHT;
    expect(projected.logicalX).toBeCloseTo(expectedLogicalX, 2);
    expect(projected.logicalY).toBeCloseTo(expectedLogicalY, 2);

    const newDisplayW = Math.round(PAGE_WIDTH * newZoom);
    const newDisplayH = Math.round(PAGE_HEIGHT * newZoom);
    const newPageLeft = getContinuousPageLeftInContent(newDisplayW, clientWidth);
    const newPage4Top = CONTINUOUS_PAD_Y + 4 * (newDisplayH + CONTINUOUS_GAP_Y);

    const screenXAfter = newPageLeft + (expectedLogicalX / PAGE_WIDTH) * newDisplayW - projected.scrollLeft;
    const screenYAfter = newPage4Top + (expectedLogicalY / PAGE_HEIGHT) * newDisplayH - projected.scrollTop;
    expect(Math.abs(screenXAfter - anchorX)).toBeLessThanOrEqual(1);
    expect(Math.abs(screenYAfter - anchorY)).toBeLessThanOrEqual(1);

    // Ida y vuelta (3.0 -> 1.0) sobre el mismo punto del cursor vuelve al encuadre original
    const back = projectContinuousScrollOnZoom({
      oldZoom: newZoom,
      newZoom: oldZoom,
      scrollTop: projected.scrollTop,
      scrollLeft: projected.scrollLeft,
      clientWidth,
      clientHeight,
      pageCount,
      anchorViewportX: anchorX,
      anchorViewportY: anchorY,
    });
    expect(back.pageIndex).toBe(4);
    expect(Math.abs(back.scrollTop - initialScrollTop)).toBeLessThanOrEqual(2);
    expect(back.scrollLeft).toBe(0);
  });

  it('al hacer zoom-out desde la ultima pagina mantiene la posicion en la ultima pagina y acota al maxScrollTop', () => {
    const clientWidth = 1000;
    const clientHeight = 700;
    const pageCount = 10;
    const oldZoom = 2.5;
    const newZoom = 0.85;

    const oldDisplayH = Math.round(PAGE_HEIGHT * oldZoom);
    const oldContentH =
      CONTINUOUS_PAD_Y * 2 + pageCount * oldDisplayH + (pageCount - 1) * CONTINUOUS_GAP_Y;
    const preZoomLastPageScrollTop = oldContentH - clientHeight;

    const projected = projectContinuousScrollOnZoom({
      oldZoom,
      newZoom,
      scrollTop: preZoomLastPageScrollTop,
      scrollLeft: 500,
      clientWidth,
      clientHeight,
      pageCount,
    });

    const newDisplayH = Math.round(PAGE_HEIGHT * newZoom);
    const newContentH =
      CONTINUOUS_PAD_Y * 2 + pageCount * newDisplayH + (pageCount - 1) * CONTINUOUS_GAP_Y;
    const expectedMaxTop = Math.max(0, newContentH - clientHeight);

    expect(projected.pageIndex).toBe(9);
    // Debe quedarse cerca del final de la ultima pagina y nunca saltar a la pagina 0
    expect(projected.scrollTop).toBeGreaterThan(expectedMaxTop - newDisplayH);
    expect(projected.scrollTop).toBeLessThanOrEqual(expectedMaxTop);
    // Con zoom 0.85 (697 px < 1000 px), maxScrollLeft es 0
    expect(projected.scrollLeft).toBe(0);
  });

  it('proyecta con continuidad cuando el punto de anclaje cae dentro del espacio entre paginas o con parametros de borde', () => {
    const clientWidth = 1200;
    const clientHeight = 800;
    const pageCount = 4;
    const oldZoom = 1.0;
    const newZoom = 2.0;
    const oldDisplayH = Math.round(PAGE_HEIGHT * oldZoom);

    // Anclaje justo en medio del gap de 24 px entre pagina 0 y pagina 1
    const gapMidY = CONTINUOUS_PAD_Y + oldDisplayH + 12;
    const projected = projectContinuousScrollOnZoom({
      oldZoom,
      newZoom,
      scrollTop: gapMidY - clientHeight / 2,
      scrollLeft: 0,
      clientWidth,
      clientHeight,
      pageCount,
    });

    const newDisplayH = Math.round(PAGE_HEIGHT * newZoom);
    const expectedNewGapMidY = CONTINUOUS_PAD_Y + newDisplayH + 12;
    expect(Math.abs(projected.scrollTop + clientHeight / 2 - expectedNewGapMidY)).toBeLessThanOrEqual(1);

    // Casos de borde seguros (pageCount = 0 y zoom/scroll no finitos)
    expect(
      projectContinuousScrollOnZoom({
        oldZoom: 1,
        newZoom: 2,
        scrollTop: 100,
        scrollLeft: 20,
        clientWidth: 1000,
        clientHeight: 700,
        pageCount: 0,
      })
    ).toEqual({
      scrollTop: 100,
      scrollLeft: 20,
      pageIndex: 0,
      logicalX: 0,
      logicalY: 0,
    });
    expect(
      projectContinuousScrollOnZoom({
        oldZoom: Number.NaN,
        newZoom: 2,
        scrollTop: Number.NaN,
        scrollLeft: -50,
        clientWidth: 1000,
        clientHeight: 700,
        pageCount: 4,
      })
    ).toEqual({
      scrollTop: 0,
      scrollLeft: 0,
      pageIndex: 0,
      logicalX: 0,
      logicalY: 0,
    });

    // Pliego doble basico
    expect(getDoublePageSpreadIndices(3, 5)).toEqual({ leftIndex: 2, rightIndex: 3 });
    expect(getDoublePageSpreadIndices(4, 5)).toEqual({ leftIndex: 4, rightIndex: null });
  });

  it('computeTopAlignedPanY centra cuando la hoja cabe y alinea al borde superior cuando excede el viewport', () => {
    // zoom = 0.6 -> sheetH = 672, con padding*2=56 -> 728 <= 800 -> centra (0)
    expect(computeTopAlignedPanY(800, 0.6, 28)).toBe(0);
    // zoom = 1.5 -> sheetH = 1680 > 800 -> alinea el borde superior a 28 px del tope
    const yTop = computeTopAlignedPanY(800, 1.5, 28);
    expect(yTop).toBe(Math.round((PAGE_HEIGHT * 1.5 - 800) / 2 + 28));
    const visualTopY = 800 / 2 - (PAGE_HEIGHT * 1.5) / 2 + yTop;
    expect(visualTopY).toBe(28);
  });
});
