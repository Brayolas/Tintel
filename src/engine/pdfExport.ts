import type { NotebookPage } from '../types/tintel';
import { getStorageAdapter } from '../db/storageAdapter';
import { saveOrShareFile } from '../utils/fileSave';

async function triggerPdfDownload(bytes: Uint8Array, filename: string): Promise<void> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: 'application/pdf' });
  await saveOrShareFile(blob, filename, 'application/pdf');
}

/**
 * Conservado por compatibilidad para suites y utilidades que verifican rotacion centrada.
 */
export function computeCenteredPdfImagePlacement(
  x: number,
  y: number,
  width: number,
  height: number,
  rotationDeg = 0
): { x: number; y: number; angle: number } {
  if (!rotationDeg) {
    return { x, y, angle: 0 };
  }
  const pdfAngle = -rotationDeg;
  const rad = (pdfAngle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = x + width / 2;
  const cy = y + height / 2;

  return {
    x: cx - (width / 2) * cos + (height / 2) * sin,
    y: cy - height + (width / 2) * sin + (height / 2) * cos,
    angle: pdfAngle,
  };
}

/**
 * Exporta el cuaderno completo a PDF vectorial o rasterizado unificando toda la generacion en `pdf-lib`.
 */
export async function exportNotebookToPdf(
  notebookTitle: string,
  pages: NotebookPage[],
  pageWidth: number,
  pageHeight: number,
  onProgress?: (current: number, total: number) => void,
  mode: 'vector' | 'raster' = 'vector',
  sourcePdfAssetId?: string
): Promise<void> {
  if (pages.length === 0) return;

  if (mode === 'raster') {
    await exportNotebookToPdfRaster(notebookTitle, pages, pageWidth, pageHeight, onProgress);
    return;
  }

  let sourceBytes: Uint8Array | null = null;
  if (sourcePdfAssetId) {
    try {
      const sourceAsset = await getStorageAdapter().getAsset(sourcePdfAssetId);
      if (sourceAsset && sourceAsset.bytes.byteLength > 0) {
        sourceBytes = sourceAsset.bytes;
      }
    } catch (err) {
      console.warn('[Tintel PDF] No se pudo leer el PDF fuente nativo:', err);
    }
  }

  const { buildNativeVectorPdfBytes } = await import('./nativePdfLibExport');
  let pdfBytes: Uint8Array;
  try {
    pdfBytes = await buildNativeVectorPdfBytes(
      pages,
      pageWidth,
      pageHeight,
      sourceBytes,
      onProgress
    );
  } catch (err) {
    if (!sourceBytes) throw err;
    console.warn('[Tintel PDF] Fallback a composicion vectorial sin PDF fuente nativo:', err);
    pdfBytes = await buildNativeVectorPdfBytes(pages, pageWidth, pageHeight, null, onProgress);
  }

  const cleanFilename = notebookTitle.replace(/[/\\?%*:|"<>]/g, '_') || 'Cuaderno';
  await triggerPdfDownload(pdfBytes, `${cleanFilename}.pdf`);
}

/**
 * Exporta el cuaderno completo en modo rasterizado aplanado utilizando `pdf-lib`.
 */
export async function exportNotebookToPdfRaster(
  notebookTitle: string,
  pages: NotebookPage[],
  pageWidth: number,
  pageHeight: number,
  onProgress?: (current: number, total: number) => void
): Promise<void> {
  if (pages.length === 0) return;
  const { buildRasterPdfBytes } = await import('./nativePdfLibExport');
  const pdfBytes = await buildRasterPdfBytes(pages, pageWidth, pageHeight, onProgress);
  const cleanFilename = notebookTitle.replace(/[/\\?%*:|"<>]/g, '_') || 'Cuaderno';
  await triggerPdfDownload(pdfBytes, `${cleanFilename}_aplanado.pdf`);
}
