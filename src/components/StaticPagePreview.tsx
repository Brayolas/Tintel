import React, { useEffect, useRef } from 'react';
import type { NotebookPage } from '../types/tintel';
import { renderTextBoxesToCanvas } from '../engine/paperEngine';
import { isPaperColorDark, renderOrderedPageStrokes } from '../tools/writing/writingEngine';
import { renderGeometryDimensionLabelsCanvas } from '../tools/geometry/geometryLabels';
import {
  loadGeometryToolState,
  subscribeGeometryToolState,
  type GeometryToolState,
} from '../tools/geometry/geometryToolState';
import { setAdjacentPointerHandoff } from '../utils/transientLayerBridge';
import { resolvePageDimensions } from '../utils/pageSizes';
import { PageSheet } from './PageSheet';

export interface StaticPagePreviewProps {
  page: NotebookPage;
  zoom: number;
  onActivate: () => void;
}

/**
 * Vista ligera de solo lectura para paginas adyacentes en modo Doble Pagina o Scroll Continuo.
 * Se activa en `onPointerDown` transfiriendo el puntero al nuevo WritingToolLayer sin perder el primer trazo.
 */
export const StaticPagePreview: React.FC<StaticPagePreviewProps> = React.memo(
  ({ page, zoom, onActivate }) => {
    const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const [geoLabelState, setGeoLabelState] = React.useState<GeometryToolState>(() =>
      loadGeometryToolState()
    );
    useEffect(() => subscribeGeometryToolState((next) => setGeoLabelState(next)), []);
    const dims = resolvePageDimensions(page);
    const { width: pageW, height: pageH } = dims;
    const displayWidth = Math.round(pageW * zoom);
    const displayHeight = Math.round(pageH * zoom);

    useEffect(() => {
      const canvas = overlayCanvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(2.0, Math.max(1.25, (window.devicePixelRatio || 1) * zoom));
      const targetW = Math.round(pageW * dpr);
      const targetH = Math.round(pageH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, pageW, pageH);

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
        if (geoLabelState.showShapeLabels) {
          renderGeometryDimensionLabelsCanvas(ctx, page.strokes, geoLabelState, dims, {
            paperIsDark,
            paperColor: page.paperColor,
          });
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
    }, [
      page.strokes,
      page.textBoxes,
      page.paperColor,
      page.pdfBackground,
      page.pdfBackgroundAssetId,
      geoLabelState,
      pageW,
      pageH,
      zoom,
    ]);

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      // Ignorar clic central (paneo) y clic derecho de raton
      if (e.button === 1 || (e.button === 2 && e.pointerType !== 'pen')) return;
      setAdjacentPointerHandoff({
        pageId: page.id,
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        clientX: e.clientX,
        clientY: e.clientY,
        pressure: e.pressure,
        button: e.button,
        buttons: e.buttons,
        shiftKey: e.shiftKey,
        timeStamp: e.timeStamp || performance.now(),
        createdAt: performance.now(),
      });
      onActivate();
    };

    return (
      <div
        onPointerDown={handlePointerDown}
        className="relative cursor-pointer opacity-95 hover:opacity-100 transition-opacity"
        title={`Activar pagina ${(page.index ?? 0) + 1}`}
      >
        <PageSheet page={page} isActive={false} zoom={zoom}>
          <canvas
            ref={overlayCanvasRef}
            className="absolute inset-0 pointer-events-none rounded-sm"
            style={{ width: displayWidth, height: displayHeight, zIndex: 2 }}
          />
        </PageSheet>
      </div>
    );
  }
);
