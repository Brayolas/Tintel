import type { NotebookPage } from '../types/tintel';
import { loadAssetAsObjectUrl } from '../db/assetManager';
import { resolvePageDimensions } from '../utils/pageSizes';
import { renderPaperTemplate, renderTextBoxesToCanvas } from './paperEngine';
import { isPaperColorDark, renderOrderedPageStrokes } from '../tools/writing/writingEngine';
import { renderGeometryDimensionLabelsCanvas } from '../tools/geometry/geometryLabels';
import { loadGeometryToolState } from '../tools/geometry/geometryToolState';
import { saveOrShareFile } from '../utils/fileSave';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Renderiza una pagina individual en un canvas compuesto a escala sin requerir librerias PDF.
 */
export async function renderPageCompositeToCanvas(
  page: NotebookPage,
  width: number,
  height: number,
  dpr = 3.0
): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo crear el contexto 2D para la composicion');

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const resolvedBgUrl =
    page.pdfBackground ||
    (page.pdfBackgroundAssetId
      ? (await loadAssetAsObjectUrl(page.pdfBackgroundAssetId)) || undefined
      : undefined);

  if (resolvedBgUrl) {
    try {
      const img = await loadImage(resolvedBgUrl);
      ctx.drawImage(img, 0, 0, width, height);
    } catch {
      renderPaperTemplate(ctx, width, height, page.template, page.paperColor);
    }
  } else {
    renderPaperTemplate(ctx, width, height, page.template, page.paperColor);
  }

  if (page.images && page.images.length > 0) {
    for (const item of page.images) {
      try {
        const imgSrc =
          item.dataUrl || (item.assetId ? await loadAssetAsObjectUrl(item.assetId) : null);
        if (!imgSrc) continue;
        const img = await loadImage(imgSrc);
        ctx.save();
        if (item.rotation) {
          const cx = item.x + item.width / 2;
          const cy = item.y + item.height / 2;
          ctx.translate(cx, cy);
          ctx.rotate((item.rotation * Math.PI) / 180);
          ctx.drawImage(img, -item.width / 2, -item.height / 2, item.width, item.height);
        } else {
          ctx.drawImage(img, item.x, item.y, item.width, item.height);
        }
        ctx.restore();
      } catch {}
    }
  }

  const paperIsDark = isPaperColorDark(
    page.paperColor,
    Boolean(page.pdfBackground || page.pdfBackgroundAssetId)
  );
  if (page.strokes && page.strokes.length > 0) {
    renderOrderedPageStrokes(ctx, page.strokes, null, {
      paperIsDark,
      paperColor: page.paperColor,
      studyTapeFilter: 'exclude',
    });
    const geoState = loadGeometryToolState();
    if (geoState.showShapeLabels) {
      renderGeometryDimensionLabelsCanvas(
        ctx,
        page.strokes,
        geoState,
        resolvePageDimensions(page),
        { paperIsDark, paperColor: page.paperColor }
      );
    }
  }

  renderTextBoxesToCanvas(ctx, page.textBoxes);

  if (page.strokes && page.strokes.some((s) => s.isStudyTape)) {
    renderOrderedPageStrokes(ctx, page.strokes, null, {
      paperIsDark,
      paperColor: page.paperColor,
      studyTapeFilter: 'only',
    });
  }

  return canvas;
}

/**
 * Exporta una pagina individual como archivo de imagen PNG descargable usando Blob/ObjectURL.
 */
export async function exportPageToPng(
  page: NotebookPage,
  pageWidth?: number,
  pageHeight?: number,
  filename?: string
): Promise<void> {
  const dims = resolvePageDimensions(page);
  const w = page.pageWidth ? dims.width : pageWidth || dims.width;
  const h = page.pageHeight ? dims.height : pageHeight || dims.height;
  const canvas = await renderPageCompositeToCanvas(page, w, h, 3.0);
  const rawName = (filename || page.title || 'pagina').replace(/[/\\?%*:|"<>]/g, '_');

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png')
  );
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) {
    throw new Error('No se pudo generar la imagen PNG.');
  }

  await saveOrShareFile(blob, `${rawName}.png`, 'image/png');
}
