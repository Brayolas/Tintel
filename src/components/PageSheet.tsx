import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { NotebookPage, PageImage } from '../types/tintel';
import { renderPaperTemplate } from '../engine/paperEngine';
import { useResolvedAssetUrl } from '../hooks/useResolvedAssetUrl';
import {
  computeCanvasViewportClip,
  getViewportRectFromDom,
  isVisibleRectCoveredByClip,
  type CanvasViewportClip,
} from '../utils/canvasViewportClip';
import {
  getTransientHiddenElements,
  subscribeTransientHiddenElements,
} from '../utils/transientLayerBridge';
import { resolvePageDimensions } from '../utils/pageSizes';

export interface PageSheetProps {
  page: NotebookPage;
  isActive: boolean;
  zoom: number;
  /** Capas modulares de herramientas independientes que se montaran sobre la hoja */
  children?: React.ReactNode;
}

const LazyPageImageItem: React.FC<{
  img: PageImage;
  zoom: number;
  hidden?: boolean;
}> = React.memo(({ img, zoom, hidden }) => {
  const src = useResolvedAssetUrl(img.dataUrl, img.assetId);
  if (!src) return null;
  return (
    <img
      src={src}
      data-page-image-id={img.id}
      alt=""
      draggable={false}
      className="absolute select-none pointer-events-none"
      style={{
        left: img.x * zoom,
        top: img.y * zoom,
        width: img.width * zoom,
        height: img.height * zoom,
        transform: img.rotation ? `rotate(${img.rotation}deg)` : undefined,
        transformOrigin: 'center center',
        visibility: hidden ? 'hidden' : 'visible',
      }}
    />
  );
});

export const PageSheet: React.FC<PageSheetProps> = React.memo(({
  page,
  isActive,
  zoom,
  children,
}) => {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const paperCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hasRenderedPaperRef = useRef(false);
  const renderedClipRef = useRef<CanvasViewportClip | null>(null);
  const lastPaintedClipVersionRef = useRef(0);
  const [clipVersion, setClipVersion] = useState(0);
  const [hiddenVersion, setHiddenVersion] = useState(0);

  const hasPdfBackground = Boolean(page.pdfBackground || page.pdfBackgroundAssetId);
  const resolvedPdfBg = useResolvedAssetUrl(page.pdfBackground, page.pdfBackgroundAssetId);

  const { width: pageW, height: pageH } = resolvePageDimensions(page);
  const displayWidth = Math.round(pageW * zoom);
  const displayHeight = Math.round(pageH * zoom);

  // Suscribirse a imagenes ocultadas temporalmente durante transformacion GPU en SelectionToolLayer
  useEffect(() => {
    if (!isActive) return;
    return subscribeTransientHiddenElements((state) => {
      if (!state || state.pageId === page.id) {
        setHiddenVersion((v) => v + 1);
      }
    });
  }, [isActive, page.id]);

  // Escuchar cambios de viewport para re-recortar el lienzo de papel en zoom extremo (zoom * dpr > 2.5)
  useEffect(() => {
    if (!isActive || hasPdfBackground) return;
    let timer: number | null = null;
    const handleViewportChanged = () => {
      const effectiveDpr = Math.min(2.5, window.devicePixelRatio || 1);
      if (zoom * effectiveDpr <= 2.5) return;
      const sheet = sheetRef.current;
      const curClip = renderedClipRef.current;
      if (!sheet || !curClip) return;
      const pageRect = sheet.getBoundingClientRect();
      const vpRect = getViewportRectFromDom();
      if (
        curClip.isClipped &&
        isVisibleRectCoveredByClip(curClip, pageW, pageH, pageRect, vpRect, 20)
      ) {
        return;
      }
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        setClipVersion((v) => v + 1);
      }, 65);
    };

    window.addEventListener('tintel:viewport-changed', handleViewportChanged);
    window.addEventListener('resize', handleViewportChanged, { passive: true });
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('tintel:viewport-changed', handleViewportChanged);
      window.removeEventListener('resize', handleViewportChanged);
    };
  }, [isActive, hasPdfBackground, zoom, pageW, pageH]);

  const setupCanvasDpi = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      if (!canvas) return null;
      const isAndroid =
        typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
      const dpr = Math.min(2.5, Math.max(1, window.devicePixelRatio || 1));
      const pageRect = sheetRef.current ? sheetRef.current.getBoundingClientRect() : null;
      const viewportRect = getViewportRectFromDom();

      const clip = computeCanvasViewportClip({
        pageWidth: pageW,
        pageHeight: pageH,
        zoom,
        dpr,
        isAndroid,
        pageRect,
        viewportRect,
        maxScale: 8.0,
        maxBackingPixels: isAndroid ? 4_000_000 : 8_000_000,
      });
      renderedClipRef.current = clip;

      const targetW = Math.max(1, Math.round(clip.w * clip.scaleFactor));
      const targetH = Math.max(1, Math.round(clip.h * clip.scaleFactor));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      canvas.style.left = `${clip.x * zoom}px`;
      canvas.style.top = `${clip.y * zoom}px`;
      canvas.style.width = `${clip.w * zoom}px`;
      canvas.style.height = `${clip.h * zoom}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.setTransform(
        clip.scaleFactor,
        0,
        0,
        clip.scaleFactor,
        -clip.x * clip.scaleFactor,
        -clip.y * clip.scaleFactor
      );
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      return ctx;
    },
    [zoom, pageW, pageH]
  );

  // Si la pagina tiene fondo PDF completo, liberar el canvas de plantilla para ahorrar ~80 MB de VRAM
  useEffect(() => {
    const canvas = paperCanvasRef.current;
    if (hasPdfBackground) {
      if (canvas && (canvas.width !== 0 || canvas.height !== 0)) {
        canvas.width = 0;
        canvas.height = 0;
      }
      hasRenderedPaperRef.current = false;
      renderedClipRef.current = null;
      return;
    }

    const paintPaper = () => {
      const ctx = setupCanvasDpi(paperCanvasRef.current);
      if (!ctx) return;
      renderPaperTemplate(ctx, pageW, pageH, page.template, page.paperColor);
      hasRenderedPaperRef.current = true;
      lastPaintedClipVersionRef.current = clipVersion;
    };

    const isPanClipUpdate = clipVersion !== lastPaintedClipVersionRef.current;
    if (hasRenderedPaperRef.current && !isPanClipUpdate) {
      // Escalar suavemente la caja CSS con el recorte actual mientras corre el debounce de zoom
      const prevClip = renderedClipRef.current;
      if (canvas && prevClip && canvas.width > 0 && canvas.height > 0) {
        canvas.style.left = `${prevClip.x * zoom}px`;
        canvas.style.top = `${prevClip.y * zoom}px`;
        canvas.style.width = `${prevClip.w * zoom}px`;
        canvas.style.height = `${prevClip.h * zoom}px`;
      }
      const timer = window.setTimeout(paintPaper, 75);
      return () => window.clearTimeout(timer);
    }

    paintPaper();
  }, [hasPdfBackground, page.template, page.paperColor, pageW, pageH, setupCanvasDpi, clipVersion, zoom]);

  const transientHidden = isActive ? getTransientHiddenElements() : null;
  const hiddenImageSet =
    hiddenVersion >= 0 && transientHidden && transientHidden.pageId === page.id
      ? transientHidden.imageIds
      : null;

  return (
    <div
      ref={sheetRef}
      data-page-sheet="true"
      data-active-page-sheet={isActive ? 'true' : undefined}
      data-page-width={pageW}
      data-page-height={pageH}
      className="relative select-none transition-shadow rounded-sm overflow-hidden shadow-2xl"
      style={{
        width: displayWidth,
        height: displayHeight,
      }}
    >
      {/* 1. Capa Base: Plantilla y Color de Papel recortada al viewport en zoom extremo */}
      {!hasPdfBackground && (
        <canvas
          ref={paperCanvasRef}
          className="absolute rounded-sm pointer-events-none"
        />
      )}

      {/* 2. Capa de Fondo PDF resuelta perezosamente */}
      {hasPdfBackground && resolvedPdfBg && (
        <div
          className="absolute inset-0 bg-contain bg-no-repeat bg-center pointer-events-none rounded-sm"
          style={{ backgroundImage: `url(${resolvedPdfBg})` }}
        />
      )}

      {/* 3. Capa de Imagenes de la Pagina resueltas perezosamente */}
      {page.images && page.images.length > 0 && (
        <div className="absolute inset-0 pointer-events-none overflow-hidden rounded-sm">
          {page.images.map((img) => (
            <LazyPageImageItem
              key={img.id}
              img={img}
              zoom={zoom}
              hidden={Boolean(hiddenImageSet && hiddenImageSet.has(img.id))}
            />
          ))}
        </div>
      )}

      {/* 4. Contenedor para Capas Independientes de Herramientas */}
      {children}
    </div>
  );
});
