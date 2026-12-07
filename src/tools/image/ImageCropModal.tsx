import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PageImage } from '../../types/tintel';
import {
  bytesToDataUrl,
  encodeCanvasToBytes,
  saveBinaryToAssets,
} from '../../db/assetManager';
import { useResolvedAssetUrl } from '../../hooks/useResolvedAssetUrl';
import { getObservedViewportScreenCenter } from '../../utils/viewportCoords';

export interface ImageCropModalProps {
  image: PageImage | null;
  onClose: () => void;
  onApplyCrop: (
    croppedDataUrl: string,
    newWidth: number,
    newHeight: number,
    croppedAssetId?: string
  ) => void;
  onRestoreOriginal?: () => void;
}

type CropHandleId = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export const ImageCropModal: React.FC<ImageCropModalProps> = ({
  image,
  onClose,
  onApplyCrop,
  onRestoreOriginal,
}) => {
  const [cropMode, setCropMode] = useState<'rectangle' | 'freehand'>('rectangle');
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({
    w: 400,
    h: 400,
  });
  const [displaySize, setDisplaySize] = useState<{ w: number; h: number }>({
    w: 380,
    h: 380,
  });

  // Rectángulo de recorte en coordenadas de visualización (0 .. displaySize.w / h)
  const [cropRect, setCropRect] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  }>({ x: 0, y: 0, w: 380, h: 380 });

  // Puntos para el modo de recorte "A mano"
  const [freehandPoints, setFreehandPoints] = useState<{ x: number; y: number }[]>([]);
  const isDrawingFreehandRef = useRef(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const loadedImgRef = useRef<HTMLImageElement | null>(null);

  const dragRef = useRef<{
    handle: CropHandleId;
    startX: number;
    startY: number;
    initialRect: { x: number; y: number; w: number; h: number };
  } | null>(null);

  // Usar la imagen actual resuelta perezosamente (inline o assetId) para que recortes sucesivos mantengan proporcion
  const resolvedSource = useResolvedAssetUrl(image?.dataUrl, image?.assetId);
  const sourceUrl = image ? resolvedSource || '' : '';
  const imageId = image?.id ?? null;

  useEffect(() => {
    if (!imageId || !sourceUrl) return;
    const img = new Image();
    img.onload = () => {
      loadedImgRef.current = img;
      const nw = img.naturalWidth || 400;
      const nh = img.naturalHeight || 400;
      setNaturalSize({ w: nw, h: nh });

      const vpW = typeof window !== 'undefined' ? window.innerWidth : 1024;
      const vpH = typeof window !== 'undefined' ? window.innerHeight : 768;
      const maxBox = Math.max(180, Math.min(410, vpW - 72, vpH - 270));
      let dw = nw;
      let dh = nh;
      if (dw > maxBox || dh > maxBox) {
        if (dw > dh) {
          dh = Math.round((dh / dw) * maxBox);
          dw = maxBox;
        } else {
          dw = Math.round((dw / dh) * maxBox);
          dh = maxBox;
        }
      } else if (dw < 240 && dh < 240) {
        const scale = 280 / Math.max(dw, dh);
        dw = Math.round(dw * scale);
        dh = Math.round(dh * scale);
      }

      setDisplaySize({ w: dw, h: dh });
      setCropRect({ x: 0, y: 0, w: dw, h: dh });
      setFreehandPoints([]);
      setCropMode('rectangle');
    };
    img.src = sourceUrl;
  }, [imageId, sourceUrl]);

  // Permitir cerrar el modal de recorte con Escape
  useEffect(() => {
    if (!imageId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [imageId, onClose]);

  if (!image) return null;

  const getStageCoords = (e: { clientX: number; clientY: number }) => {
    const el = stageRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(displaySize.w, e.clientX - rect.left)),
      y: Math.max(0, Math.min(displaySize.h, e.clientY - rect.top)),
    };
  };

  const startRectDrag = (e: React.PointerEvent, handle: CropHandleId) => {
    e.stopPropagation();
    stageRef.current?.setPointerCapture(e.pointerId);
    const pt = getStageCoords(e);
    dragRef.current = {
      handle,
      startX: pt.x,
      startY: pt.y,
      initialRect: { ...cropRect },
    };
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (cropMode === 'freehand') {
      e.currentTarget.setPointerCapture(e.pointerId);
      isDrawingFreehandRef.current = true;
      const pt = getStageCoords(e);
      setFreehandPoints([pt]);
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (cropMode === 'freehand') {
      if (!isDrawingFreehandRef.current) return;
      const pt = getStageCoords(e);
      setFreehandPoints((prev) => [...prev, pt]);
      return;
    }

    if (!dragRef.current) return;
    const drag = dragRef.current;
    const pt = getStageCoords(e);
    const dx = pt.x - drag.startX;
    const dy = pt.y - drag.startY;
    const init = drag.initialRect;
    const minDim = 28;

    if (drag.handle === 'move') {
      const nx = Math.max(0, Math.min(displaySize.w - init.w, init.x + dx));
      const ny = Math.max(0, Math.min(displaySize.h - init.h, init.y + dy));
      setCropRect({ x: nx, y: ny, w: init.w, h: init.h });
      return;
    }

    let left = init.x;
    let top = init.y;
    let right = init.x + init.w;
    let bottom = init.y + init.h;

    if (drag.handle.includes('w')) {
      left = Math.max(0, Math.min(right - minDim, pt.x));
    }
    if (drag.handle.includes('e')) {
      right = Math.min(displaySize.w, Math.max(left + minDim, pt.x));
    }
    if (drag.handle.includes('n')) {
      top = Math.max(0, Math.min(bottom - minDim, pt.y));
    }
    if (drag.handle.includes('s')) {
      bottom = Math.min(displaySize.h, Math.max(top + minDim, pt.y));
    }

    setCropRect({
      x: left,
      y: top,
      w: right - left,
      h: bottom - top,
    });
  };

  const handleStagePointerUp = () => {
    dragRef.current = null;
    isDrawingFreehandRef.current = false;
  };

  const handleConfirmCrop = async () => {
    const img = loadedImgRef.current;
    if (!img) {
      onClose();
      return;
    }

    const scaleX = naturalSize.w / displaySize.w;
    const scaleY = naturalSize.h / displaySize.h;
    const maxPixelDim = 2048;

    if (cropMode === 'freehand') {
      if (freehandPoints.length < 3) {
        onClose();
        return;
      }
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of freehandPoints) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }

      const cropW = Math.max(16, maxX - minX);
      const cropH = Math.max(16, maxY - minY);
      const rawPxW = Math.max(1, Math.round(cropW * scaleX));
      const rawPxH = Math.max(1, Math.round(cropH * scaleY));
      const capScale = Math.min(1, maxPixelDim / Math.max(rawPxW, rawPxH));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(rawPxW * capScale));
      canvas.height = Math.max(1, Math.round(rawPxH * capScale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.beginPath();
      freehandPoints.forEach((p, idx) => {
        const cx = (p.x - minX) * scaleX * capScale;
        const cy = (p.y - minY) * scaleY * capScale;
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.closePath();
      ctx.clip();

      ctx.drawImage(
        img,
        minX * scaleX,
        minY * scaleY,
        cropW * scaleX,
        cropH * scaleY,
        0,
        0,
        canvas.width,
        canvas.height
      );
      ctx.restore();

      const encoded = await encodeCanvasToBytes(canvas, 'image/webp', 0.9);
      canvas.width = 0;
      canvas.height = 0;

      const assetId = await saveBinaryToAssets(encoded.bytes, encoded.mimeType, {
        cacheObjectUrl: true,
      });
      const ratioW = cropW / displaySize.w;
      const ratioH = cropH / displaySize.h;
      onApplyCrop(
        assetId ? '' : bytesToDataUrl(encoded.bytes, encoded.mimeType),
        Math.max(40, Math.round(image.width * ratioW)),
        Math.max(40, Math.round(image.height * ratioH)),
        assetId || undefined
      );
      return;
    }

    // Recorte Rectangular en WebP 0.88 directo a saveBinaryToAssets (sin Base64 en RAM)
    const sx = Math.round(cropRect.x * scaleX);
    const sy = Math.round(cropRect.y * scaleY);
    const sw = Math.max(10, Math.round(cropRect.w * scaleX));
    const sh = Math.max(10, Math.round(cropRect.h * scaleY));
    const capScale = Math.min(1, maxPixelDim / Math.max(sw, sh));
    const outPxW = Math.max(1, Math.round(sw * capScale));
    const outPxH = Math.max(1, Math.round(sh * capScale));

    const canvas = document.createElement('canvas');
    canvas.width = outPxW;
    canvas.height = outPxH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outPxW, outPxH);

    const encoded = await encodeCanvasToBytes(canvas, 'image/webp', 0.88);
    canvas.width = 0;
    canvas.height = 0;

    const assetId = await saveBinaryToAssets(encoded.bytes, encoded.mimeType, {
      cacheObjectUrl: true,
    });
    const ratioW = cropRect.w / displaySize.w;
    const ratioH = cropRect.h / displaySize.h;
    onApplyCrop(
      assetId ? '' : bytesToDataUrl(encoded.bytes, encoded.mimeType),
      Math.max(40, Math.round(image.width * ratioW)),
      Math.max(40, Math.round(image.height * ratioH)),
      assetId || undefined
    );
  };

  const screenCenter = getObservedViewportScreenCenter();

  const modalContent = (
    <div
      onPointerDown={onClose}
      className="fixed inset-0 z-[100] bg-black/55 backdrop-blur-[2px] select-none"
    >
      {/* Tarjeta Modal centrada exactamente en la zona observada del visor */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          left: screenCenter.x,
          top: screenCenter.y,
        }}
        className="fixed -translate-x-1/2 -translate-y-1/2 w-[540px] max-w-[92vw] max-h-[92vh] overflow-y-auto bg-[var(--gf-surface)] text-[var(--gf-text)] rounded-2xl px-4 py-5 sm:px-9 sm:py-7 shadow-2xl border border-[var(--gf-border-strong)] flex flex-col items-center bn-modal-in"
      >
        {/* Título Superior Izquierdo */}
        <div className="w-full text-left mb-5">
          <h2 className="text-[19px] font-bold tracking-tight text-[var(--gf-text)]">
            {cropMode === 'rectangle'
              ? 'Herramienta de recorte rectangular'
              : 'Herramienta de recorte a mano alzada'}
          </h2>
        </div>

        {/* Escenario de Imagen y Controles de Recorte */}
        <div
          ref={stageRef}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerUp}
          className="relative bg-white select-none"
          style={{
            width: displaySize.w,
            height: displaySize.h,
            touchAction: 'none',
          }}
        >
          <img
            src={sourceUrl}
            alt="Recortar"
            draggable={false}
            className="w-full h-full object-contain pointer-events-none select-none"
          />

          {cropMode === 'rectangle' ? (
            <>
              {/* Máscara semitransparente exterior al área de recorte */}
              <div
                className="absolute inset-0 pointer-events-none"
                style={{
                  backgroundColor: 'rgba(0, 0, 0, 0.45)',
                  clipPath: `polygon(
                    0% 0%, 0% 100%,
                    ${cropRect.x}px 100%,
                    ${cropRect.x}px ${cropRect.y}px,
                    ${cropRect.x + cropRect.w}px ${cropRect.y}px,
                    ${cropRect.x + cropRect.w}px ${cropRect.y + cropRect.h}px,
                    ${cropRect.x}px ${cropRect.y + cropRect.h}px,
                    ${cropRect.x}px 100%,
                    100% 100%, 100% 0%
                  )`,
                }}
              />

              {/* Marco de Recorte con los 8 Tiradores Exactos de la Imagen 2 */}
              <div
                onPointerDown={(e) => startRectDrag(e, 'move')}
                className="absolute border-[1.5px] border-[#0088ff] cursor-move"
                style={{
                  left: cropRect.x,
                  top: cropRect.y,
                  width: cropRect.w,
                  height: cropRect.h,
                }}
              >
                {/* 4 Esquinas Cuadradas Blancas con Borde Azul */}
                <div
                  onPointerDown={(e) => startRectDrag(e, 'nw')}
                  className="absolute -left-[7px] -top-[7px] w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[3px] cursor-nwse-resize shadow"
                />
                <div
                  onPointerDown={(e) => startRectDrag(e, 'ne')}
                  className="absolute -right-[7px] -top-[7px] w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[3px] cursor-nesw-resize shadow"
                />
                <div
                  onPointerDown={(e) => startRectDrag(e, 'sw')}
                  className="absolute -left-[7px] -bottom-[7px] w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[3px] cursor-nesw-resize shadow"
                />
                <div
                  onPointerDown={(e) => startRectDrag(e, 'se')}
                  className="absolute -right-[7px] -bottom-[7px] w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[3px] cursor-nwse-resize shadow"
                />

                {/* 2 Píldoras Horizontales Blancas con Borde Azul (Arriba y Abajo) */}
                <div
                  onPointerDown={(e) => startRectDrag(e, 'n')}
                  className="absolute left-1/2 -translate-x-1/2 -top-[6px] w-7 h-2.5 rounded-full bg-white border-[2px] border-[#0088ff] cursor-ns-resize shadow"
                />
                <div
                  onPointerDown={(e) => startRectDrag(e, 's')}
                  className="absolute left-1/2 -translate-x-1/2 -bottom-[6px] w-7 h-2.5 rounded-full bg-white border-[2px] border-[#0088ff] cursor-ns-resize shadow"
                />

                {/* 2 Píldoras Verticales Blancas con Borde Azul (Izquierda y Derecha) */}
                <div
                  onPointerDown={(e) => startRectDrag(e, 'w')}
                  className="absolute -left-[6px] top-1/2 -translate-y-1/2 w-2.5 h-7 rounded-full bg-white border-[2px] border-[#0088ff] cursor-ew-resize shadow"
                />
                <div
                  onPointerDown={(e) => startRectDrag(e, 'e')}
                  className="absolute -right-[6px] top-1/2 -translate-y-1/2 w-2.5 h-7 rounded-full bg-white border-[2px] border-[#0088ff] cursor-ew-resize shadow"
                />
              </div>
            </>
          ) : (
            /* Modo Recorte "A mano" */
            <svg className="absolute inset-0 w-full h-full pointer-events-none">
              {freehandPoints.length >= 2 && (
                <path
                  d={
                    freehandPoints
                      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`)
                      .join(' ') + ' Z'
                  }
                  fill="rgba(0, 136, 255, 0.14)"
                  stroke="#0088ff"
                  strokeWidth="2"
                  strokeDasharray="5 4"
                />
              )}
            </svg>
          )}
        </div>

        {/* Selector Segmentado Inferior: Rectángulo | A mano */}
        <div className="w-full max-w-[420px] h-9 mt-6 rounded-full border border-[var(--gf-border-strong)] bg-[var(--gf-surface-subtle)] grid grid-cols-2 overflow-hidden text-xs">
          <button
            type="button"
            onClick={() => setCropMode('rectangle')}
            className={`h-full flex items-center justify-center font-medium transition cursor-pointer ${
              cropMode === 'rectangle'
                ? 'bg-[var(--gf-surface-elevated)] text-[var(--gf-accent)] font-semibold'
                : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)]'
            }`}
          >
            Rectángulo
          </button>
          <button
            type="button"
            onClick={() => setCropMode('freehand')}
            className={`h-full flex items-center justify-center font-medium transition cursor-pointer ${
              cropMode === 'freehand'
                ? 'bg-[var(--gf-surface-elevated)] text-[var(--gf-accent)] font-semibold'
                : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)]'
            }`}
          >
            A mano
          </button>
        </div>

        {/* Botones Inferiores: Restablecer original (si existe), Cancelar y OK */}
        <div className="w-full flex items-center justify-between gap-3 mt-6">
          <div>
            {onRestoreOriginal && Boolean(image.originalDataUrl || image.originalAssetId) && (
              <button
                type="button"
                onClick={onRestoreOriginal}
                className="px-3.5 py-1.5 rounded-full bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-400 text-xs font-medium transition cursor-pointer"
                title="Recuperar la imagen original sin recortes"
              >
                Restablecer original
              </button>
            )}
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 rounded-full bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] text-[var(--gf-text-secondary)] text-xs font-medium transition cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmCrop()}
              className="px-4 py-1.5 rounded-full bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] text-xs font-semibold transition cursor-pointer shadow-md"
            >
              OK
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(modalContent, document.body)
    : modalContent;
};
