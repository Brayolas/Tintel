import { describe, expect, it } from 'vitest';
import {
  buildPageSizeSpec,
  DEFAULT_PAGE_HEIGHT,
  DEFAULT_PAGE_WIDTH,
  resolvePageDimensions,
} from './pageSizes';

describe('pageSizes', () => {
  it('mantiene A4 vertical como 820x1120 px por compatibilidad historica', () => {
    const spec = buildPageSizeSpec('a4', 'portrait');
    expect(spec.widthPx).toBe(DEFAULT_PAGE_WIDTH);
    expect(spec.heightPx).toBe(DEFAULT_PAGE_HEIGHT);
    expect(spec.widthMm).toBe(210);
    expect(spec.heightMm).toBe(297);
  });

  it('invierte ancho y alto al elegir orientacion horizontal', () => {
    const landscape = buildPageSizeSpec('a4', 'landscape');
    expect(landscape.widthPx).toBe(1120);
    expect(landscape.heightPx).toBe(820);
    expect(landscape.orientation).toBe('landscape');
  });

  it('limita dimensiones personalizadas dentro del rango seguro [80, 600] mm', () => {
    const small = buildPageSizeSpec('custom', 'portrait', 10, 20);
    expect(small.widthMm).toBe(80);
    expect(small.heightMm).toBe(80);

    const large = buildPageSizeSpec('custom', 'landscape', 999, 500);
    expect(large.widthMm).toBe(600);
    expect(large.heightMm).toBe(500);
    expect(large.orientation).toBe('landscape');
  });

  it('resuelve 820x1120 cuando una pagina heredada no tiene dimensiones explicitas', () => {
    const dims = resolvePageDimensions({ id: 'pg_legacy' } as any);
    expect(dims.width).toBe(820);
    expect(dims.height).toBe(1120);
    expect(dims.preset).toBe('a4');
    expect(dims.orientation).toBe('portrait');
  });
});
