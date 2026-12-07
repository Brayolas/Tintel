import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PdfOutlineItem } from '../types/tintel';
import {
  bytesToDataUrl,
  encodeCanvasToBytes,
  saveBinaryToAssets,
} from '../db/assetManager';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface ImportedPdfStreamPage {
  pageNumber: number;
  assetId?: string;
  dataUrl?: string;
}

export interface ImportedPdfDocumentResult {
  sourcePdfAssetId?: string;
  outline: PdfOutlineItem[];
  pages: ImportedPdfStreamPage[];
}

async function extractOutlineFromPdfDoc(pdfDoc: pdfjsLib.PDFDocumentProxy): Promise<PdfOutlineItem[]> {
  const items: PdfOutlineItem[] = [];
  try {
    const rawOutline = await pdfDoc.getOutline();
    if (!rawOutline || rawOutline.length === 0) return [];

    const walk = async (nodes: any[], level: number) => {
      if (level > 3 || items.length >= 250) return;
      for (const node of nodes) {
        if (items.length >= 250) break;
        const title = String(node?.title || '').trim();
        let pageNumber = 1;
        try {
          let dest = node.dest;
          if (typeof dest === 'string') {
            dest = await pdfDoc.getDestination(dest);
          }
          if (Array.isArray(dest) && dest[0]) {
            const pageIdx = await pdfDoc.getPageIndex(dest[0]);
            if (typeof pageIdx === 'number' && pageIdx >= 0) {
              pageNumber = pageIdx + 1;
            }
          }
        } catch {}
        if (title) {
          items.push({ title, pageNumber, level });
        }
        if (Array.isArray(node.items) && node.items.length > 0) {
          await walk(node.items, level + 1);
        }
      }
    };

    await walk(rawOutline, 0);
  } catch {
    return [];
  }
  return items;
}

/**
 * Abre el documento PDF una unica vez, conserva el binario original en assets,
 * extrae su indice de capitulos y exporta cada pagina por streaming WebP 0.88
 * directamente al adaptador de assets sin acumular cadenas Base64 en RAM.
 */
export async function importPdfDocumentStreaming(
  file: File,
  targetWidth: number,
  targetHeight: number,
  onProgress?: (current: number, total: number) => void
): Promise<ImportedPdfDocumentResult> {
  const pdfBytes = new Uint8Array(await file.arrayBuffer());

  let sourcePdfAssetId: string | undefined;
  try {
    sourcePdfAssetId = (await saveBinaryToAssets(pdfBytes, 'application/pdf')) || undefined;
  } catch {}

  const loadingTask = pdfjsLib.getDocument({ data: pdfBytes });
  const pdfDoc = await loadingTask.promise;
  const numPages = pdfDoc.numPages;
  const pages: ImportedPdfStreamPage[] = [];

  const offscreen = document.createElement('canvas');
  const dpr = 2.5;
  offscreen.width = Math.round(targetWidth * dpr);
  offscreen.height = Math.round(targetHeight * dpr);
  const ctx = offscreen.getContext('2d');
  if (!ctx) {
    offscreen.width = 0;
    offscreen.height = 0;
    await loadingTask.destroy();
    throw new Error('No se pudo inicializar el contexto 2D para PDF');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  let outline: PdfOutlineItem[] = [];

  try {
    outline = await extractOutlineFromPdfDoc(pdfDoc);

    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      try {
        const unscaledViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(
          (targetWidth * dpr) / unscaledViewport.width,
          (targetHeight * dpr) / unscaledViewport.height
        );
        const viewport = page.getViewport({ scale });

        ctx.save();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, offscreen.width, offscreen.height);

        const offsetX = (offscreen.width - viewport.width) / 2;
        const offsetY = (offscreen.height - viewport.height) / 2;
        ctx.translate(offsetX, offsetY);

        await page.render({
          canvasContext: ctx,
          viewport,
          canvas: offscreen,
        }).promise;

        ctx.restore();

        const encoded = await encodeCanvasToBytes(offscreen, 'image/webp', 0.88);
        const assetId = await saveBinaryToAssets(encoded.bytes, encoded.mimeType, {
          cacheObjectUrl: pageNum <= 4,
        });

        if (assetId) {
          pages.push({ pageNumber: pageNum, assetId });
        } else {
          pages.push({
            pageNumber: pageNum,
            dataUrl: bytesToDataUrl(encoded.bytes, encoded.mimeType),
          });
        }
      } finally {
        page.cleanup();
      }

      if (onProgress) {
        onProgress(pageNum, numPages);
      }
    }
  } finally {
    offscreen.width = 0;
    offscreen.height = 0;
    await loadingTask.destroy();
  }

  return { sourcePdfAssetId, outline, pages };
}
