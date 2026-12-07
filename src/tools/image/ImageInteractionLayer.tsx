import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  BookmarkPlus,
  Copy,
  CopyPlus,
  Crop,
  MoreHorizontal,
  Scissors,
  Trash2,
} from 'lucide-react';
import type { NotebookPage, PageImage } from '../../types/tintel';
import type { ActiveToolId } from '../types';
import { db } from '../../db/database';
import {
  bytesToDataUrl,
  encodeCanvasToBytes,
  externalizeElementsForDisk,
  saveBinaryToAssets,
} from '../../db/assetManager';
import { resolvePageDimensions } from '../../utils/pageSizes';
import {
  clampFloatingBarToVisibleZone,
  clampPointToPage,
  getVisiblePageCenter,
} from '../../utils/viewportCoords';
import { getSelectionClipboard, setSelectionClipboard } from '../selection/selectionTypes';
import { ImageCropModal } from './ImageCropModal';

export interface ImageInteractionLayerProps {
  page: NotebookPage;
  activeToolId: ActiveToolId;
  zoom: number;
  onDeactivateTool: () => void;
  onCommitPageUpdate: (
    patch: Partial<NotebookPage>,
    actionLabel?: string,
    skipHistory?: boolean,
    targetPageId?: string
  ) => void;
  onShowToast?: (msg: string) => void;
}

type ResizeCorner = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'rotate';

export const ImageInteractionLayer: React.FC<ImageInteractionLayerProps> = ({
  page,
  activeToolId,
  zoom,
  onDeactivateTool,
  onCommitPageUpdate,
  onShowToast,
}) => {
  const [selectedImageId, setSelectedImageId] = useState<string | null>(null);
  const [showActionsMenu, setShowActionsMenu] = useState(false);
  const [croppingImageId, setCroppingImageId] = useState<string | null>(null);
  const [rotationBadge, setRotationBadge] = useState<{
    x: number;
    y: number;
    angleDeg: number;
    isSnapped: boolean;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const { width: pageW, height: pageH } = resolvePageDimensions(page);
  const dragRafRef = useRef<number | null>(null);
  const pendingDragPatchRef = useRef<{
    pageId: string;
    images: PageImage[];
    skipHistory: boolean;
  } | null>(null);

  const cancelPendingImageDragRaf = () => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    pendingDragPatchRef.current = null;
  };

  const flushPendingImageDrag = () => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    const pending = pendingDragPatchRef.current;
    if (pending) {
      pendingDragPatchRef.current = null;
      onCommitPageUpdate(
        { images: pending.images },
        'Modificar imagen',
        pending.skipHistory,
        pending.pageId
      );
    }
  };
  const dragRef = useRef<{
    pageId: string;
    imageId: string;
    mode: ResizeCorner;
    startX: number;
    startY: number;
    initialImage: PageImage;
    hasRecordedHistory: boolean;
  } | null>(null);

  const images = page.images || [];
  const pageRef = useRef(page);
  pageRef.current = page;

  // Limpiar selección, modal de recorte y cualquier rAF pendiente al cambiar de página o desmontar
  useEffect(() => {
    cancelPendingImageDragRaf();
    dragRef.current = null;
    setRotationBadge(null);
    setSelectedImageId(null);
    setShowActionsMenu(false);
    setCroppingImageId(null);
    return () => {
      cancelPendingImageDragRaf();
    };
  }, [page.id]);

  useEffect(() => {
    if (activeToolId !== null) {
      setSelectedImageId(null);
      setShowActionsMenu(false);
    }
  }, [activeToolId]);

  // Deseleccionar imagen al pulsar fuera sin bloquear el scroll tactil de 1 dedo sobre el resto de la hoja
  useEffect(() => {
    if (!selectedImageId || activeToolId !== null) return;
    const handleOutsidePointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[data-image-ui="true"]')) return;
      setSelectedImageId(null);
      setShowActionsMenu(false);
    };
    window.addEventListener('pointerdown', handleOutsidePointerDown);
    return () => window.removeEventListener('pointerdown', handleOutsidePointerDown);
  }, [selectedImageId, activeToolId]);

  // Escuchar evento global para abrir el modal de recorte desde cualquier herramienta (ej. Lazo de Selección)
  useEffect(() => {
    const handleOpenCropEvent = (e: Event) => {
      const ce = e as CustomEvent<{ imageId: string }>;
      if (ce.detail?.imageId) {
        setCroppingImageId(ce.detail.imageId);
      }
    };
    window.addEventListener('tintel:open-image-crop', handleOpenCropEvent);
    return () =>
      window.removeEventListener('tintel:open-image-crop', handleOpenCropEvent);
  }, []);

  const insertImageFileAt = (file: Blob, targetPt?: { x: number; y: number }) => {
    const originPageId = pageRef.current.id;
    const tempObjectUrl = URL.createObjectURL(file);

    const img = new Image();
    img.onload = async () => {
      try {
        if (pageRef.current.id !== originPageId) return;

        const rawW = img.naturalWidth || 300;
        const rawH = img.naturalHeight || 300;

        // Redimensionar resolucion fisica a un maximo de 2048 px en WebP 0.88 directo a assets
        const maxPixelDim = 2048;
        const pixelScale = Math.min(1, maxPixelDim / Math.max(rawW, rawH));
        const targetPxW = Math.max(1, Math.round(rawW * pixelScale));
        const targetPxH = Math.max(1, Math.round(rawH * pixelScale));

        const canvas = document.createElement('canvas');
        canvas.width = targetPxW;
        canvas.height = targetPxH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          canvas.width = 0;
          canvas.height = 0;
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, targetPxW, targetPxH);

        const encoded = await encodeCanvasToBytes(canvas, 'image/webp', 0.88);
        canvas.width = 0;
        canvas.height = 0;

        const assetId = await saveBinaryToAssets(encoded.bytes, encoded.mimeType, {
          cacheObjectUrl: true,
        });

        if (pageRef.current.id !== originPageId) return;

        const maxDim = 380;
        let w = rawW;
        let h = rawH;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h / w) * maxDim);
            w = maxDim;
          } else {
            w = Math.round((w / h) * maxDim);
            h = maxDim;
          }
        }

        const center = targetPt
          ? clampPointToPage(targetPt.x, targetPt.y, w, h)
          : getVisiblePageCenter(w, h);

        const newImage: PageImage = {
          id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          dataUrl: assetId ? '' : bytesToDataUrl(encoded.bytes, encoded.mimeType),
          assetId: assetId || undefined,
          x: Math.round(center.x - w / 2),
          y: Math.round(center.y - h / 2),
          width: w,
          height: h,
          rotation: 0,
          createdAt: Date.now(),
        };

        const latestImages = pageRef.current.images || [];
        const nextImages = [...latestImages, newImage];
        onCommitPageUpdate({ images: nextImages }, 'Pegar imagen', false, originPageId);
        onDeactivateTool();
        setSelectedImageId(newImage.id);
        onShowToast?.('Imagen pegada en la zona visible');
      } finally {
        URL.revokeObjectURL(tempObjectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(tempObjectUrl);
    };
    img.src = tempObjectUrl;
  };

  // Escuchar Ctrl+V (evento paste del navegador) para pegar cualquier imagen copiada en el centro visible
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }

      const items = e.clipboardData?.items;
      if (items) {
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.type.startsWith('image/')) {
            e.preventDefault();
            const file = item.getAsFile();
            if (!file) continue;
            // Si el usuario copió una imagen nueva en el portapapeles del sistema, priorizarla sobre el portapapeles interno
            setSelectionClipboard(null);
            insertImageFileAt(file);
            return;
          }
        }
      }

      // Si el portapapeles del sistema no trae imagen, pero hay elementos internos copiados en Tintel
      if (getSelectionClipboard()) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('tintel:context-paste-at', { detail: {} }));
      }
    };

    const handleContextExternalImage = (e: Event) => {
      const ce = e as CustomEvent<{ blob: Blob; x?: number; y?: number }>;
      if (ce.detail?.blob) {
        const pt =
          typeof ce.detail.x === 'number' && typeof ce.detail.y === 'number'
            ? { x: ce.detail.x, y: ce.detail.y }
            : undefined;
        insertImageFileAt(ce.detail.blob, pt);
      }
    };

    window.addEventListener('paste', handlePaste);
    window.addEventListener('tintel:paste-external-image', handleContextExternalImage);
    return () => {
      window.removeEventListener('paste', handlePaste);
      window.removeEventListener('tintel:paste-external-image', handleContextExternalImage);
    };
  }, [page.images, onCommitPageUpdate, onDeactivateTool, onShowToast]);

  // Permitir copiar (Ctrl+C), cortar (Ctrl+X), eliminar (Delete/Backspace) o deseleccionar (Escape) la imagen activa
  useEffect(() => {
    if (!selectedImageId || croppingImageId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const selectedImg = images.find((img) => img.id === selectedImageId);
      if (!selectedImg) return;

      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'c' || e.key.toLowerCase() === 'x')) {
        e.preventDefault();
        const isCut = e.key.toLowerCase() === 'x';
        setSelectionClipboard({
          strokes: [],
          images: [{ ...selectedImg }],
          textBoxes: [],
          centerX: selectedImg.x + selectedImg.width / 2,
          centerY: selectedImg.y + selectedImg.height / 2,
        });
        try {
          navigator.clipboard?.writeText('__TINTEL_INTERNAL_SELECTION__').catch(() => {});
        } catch {}

        if (isCut) {
          const nextImages = images.filter((img) => img.id !== selectedImageId);
          setSelectedImageId(null);
          onCommitPageUpdate({ images: nextImages }, 'Cortar imagen', false, page.id);
          onShowToast?.('Imagen cortada');
        } else {
          onShowToast?.('Imagen copiada');
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const nextImages = images.filter((img) => img.id !== selectedImageId);
        setSelectedImageId(null);
        onCommitPageUpdate({ images: nextImages }, 'Eliminar imagen', false, page.id);
      } else if (e.key === 'Escape') {
        setSelectedImageId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedImageId, croppingImageId, images, onCommitPageUpdate, onShowToast, page.id]);

  const getLocalCoords = (e: { clientX: number; clientY: number }) => {
    const el = containerRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (pageW / rect.width),
      y: (e.clientY - rect.top) * (pageH / rect.height),
    };
  };

  const selectedImage = selectedImageId
    ? images.find((img) => img.id === selectedImageId) || null
    : null;

  const croppingImage = croppingImageId
    ? images.find((img) => img.id === croppingImageId) || null
    : null;

  const startImageDrag = (
    e: React.PointerEvent,
    img: PageImage,
    mode: ResizeCorner
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {}
    const pt = getLocalCoords(e);
    if (selectedImageId !== img.id) {
      setShowActionsMenu(false);
    }
    setSelectedImageId(img.id);
    if (mode !== 'move') {
      setShowActionsMenu(false);
    }
    dragRef.current = {
      pageId: page.id,
      imageId: img.id,
      mode,
      startX: pt.x,
      startY: pt.y,
      initialImage: { ...img },
      hasRecordedHistory: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const drag = dragRef.current;
    const pt = getLocalCoords(e);
    const dx = pt.x - drag.startX;
    const dy = pt.y - drag.startY;
    const init = drag.initialImage;
    const minSize = 32;

    let nx = init.x;
    let ny = init.y;
    let nw = init.width;
    let nh = init.height;
    let nrot = init.rotation || 0;

    if (drag.mode === 'move') {
      nx = init.x + dx;
      ny = init.y + dy;
    } else if (drag.mode === 'rotate') {
      const cx = init.x + init.width / 2;
      const cy = init.y + init.height / 2;
      const startAngle = Math.atan2(drag.startY - cy, drag.startX - cx);
      const currentAngle = Math.atan2(pt.y - cy, pt.x - cx);
      const deltaDeg = ((currentAngle - startAngle) * 180) / Math.PI;
      let rawRot = (((init.rotation || 0) + deltaDeg) % 360 + 360) % 360;

      if (e.shiftKey) {
        rawRot = (Math.round(rawRot / 15) * 15) % 360;
      }

      nrot = Number(rawRot.toFixed(2));
      setRotationBadge({
        x: cx,
        y: init.y + init.height + 56,
        angleDeg: Math.round(nrot) % 360,
        isSnapped: e.shiftKey,
      });
    } else {
      // Proyectar el desplazamiento del puntero a los ejes locales de la imagen (soporta rotación arbitraria)
      const rad = ((init.rotation || 0) * Math.PI) / 180;
      const cosR = Math.cos(rad);
      const sinR = Math.sin(rad);
      const localDx = dx * cosR + dy * sinR;
      const localDy = -dx * sinR + dy * cosR;

      let dw = 0;
      let dh = 0;
      let signX = 0;
      let signY = 0;

      if (drag.mode.includes('e')) {
        dw = localDx;
        signX = 1;
      } else if (drag.mode.includes('w')) {
        dw = -localDx;
        signX = -1;
      }
      if (drag.mode.includes('s')) {
        dh = localDy;
        signY = 1;
      } else if (drag.mode.includes('n')) {
        dh = -localDy;
        signY = -1;
      }

      nw = Math.max(minSize, Math.round(init.width + dw));
      nh = Math.max(minSize, Math.round(init.height + dh));

      if (e.shiftKey) {
        const aspect = Math.max(0.1, init.width / Math.max(1, init.height));
        const scale = Math.max(nw / Math.max(1, init.width), nh / Math.max(1, init.height));
        nw = Math.max(minSize, Math.round(init.width * scale));
        nh = Math.max(minSize, Math.round(nw / aspect));
      }

      const appliedDw = nw - init.width;
      const appliedDh = nh - init.height;
      const localCenterShiftX = (signX * appliedDw) / 2;
      const localCenterShiftY = (signY * appliedDh) / 2;

      const worldCenterShiftX = localCenterShiftX * cosR - localCenterShiftY * sinR;
      const worldCenterShiftY = localCenterShiftX * sinR + localCenterShiftY * cosR;

      const initCx = init.x + init.width / 2;
      const initCy = init.y + init.height / 2;
      nx = Math.round(initCx + worldCenterShiftX - nw / 2);
      ny = Math.round(initCy + worldCenterShiftY - nh / 2);
    }

    const skipHistory = drag.hasRecordedHistory;
    drag.hasRecordedHistory = true;

    const nextImages = images.map((item) =>
      item.id === drag.imageId
        ? { ...item, x: nx, y: ny, width: nw, height: nh, rotation: nrot }
        : item
    );

    pendingDragPatchRef.current = { pageId: drag.pageId, images: nextImages, skipHistory };
    if (dragRafRef.current === null) {
      dragRafRef.current = window.requestAnimationFrame(() => {
        dragRafRef.current = null;
        const pending = pendingDragPatchRef.current;
        if (pending) {
          pendingDragPatchRef.current = null;
          onCommitPageUpdate(
            { images: pending.images },
            'Modificar imagen',
            pending.skipHistory,
            pending.pageId
          );
        }
      });
    }
  };

  const handlePointerUp = () => {
    flushPendingImageDrag();
    dragRef.current = null;
    setRotationBadge(null);
  };

  const handleCopySelectedImage = (cut = false) => {
    if (!selectedImage) return;
    setSelectionClipboard({
      strokes: [],
      images: [{ ...selectedImage }],
      textBoxes: [],
      centerX: selectedImage.x + selectedImage.width / 2,
      centerY: selectedImage.y + selectedImage.height / 2,
    });
    try {
      navigator.clipboard?.writeText('__TINTEL_INTERNAL_SELECTION__').catch(() => {});
    } catch {}
    if (cut) {
      const nextImages = images.filter((img) => img.id !== selectedImage.id);
      setSelectedImageId(null);
      setShowActionsMenu(false);
      onCommitPageUpdate({ images: nextImages }, 'Cortar imagen', false, page.id);
      onShowToast?.('Imagen cortada');
    } else {
      setShowActionsMenu(false);
      onShowToast?.('Imagen copiada');
    }
  };

  const handleLayerOrderSelectedImage = (order: 'front' | 'back') => {
    if (!selectedImage) return;
    const rest = images.filter((img) => img.id !== selectedImage.id);
    const nextImages = order === 'front' ? [...rest, selectedImage] : [selectedImage, ...rest];
    setShowActionsMenu(false);
    onCommitPageUpdate(
      { images: nextImages },
      order === 'front' ? 'Traer al frente' : 'Enviar al fondo',
      false,
      page.id
    );
  };

  const handleSaveSelectedImageAsElement = async () => {
    if (!selectedImage) return;
    const count = await db.elements.count();
    const sourceNb = page.notebookId
      ? await db.notebooks.get(page.notebookId)
      : undefined;
    const nowTs = Date.now();
    const newId = `el_${nowTs}_${Math.random().toString(36).slice(2, 6)}`;
    const newName = `Elemento ${count + 1}`;
    const [externalizedElement] = await externalizeElementsForDisk([
      {
        id: newId,
        name: newName,
        notebookId: page.notebookId || undefined,
        groupName: sourceNb?.title || 'General',
        width: Math.max(24, selectedImage.width),
        height: Math.max(24, selectedImage.height),
        strokes: [],
        images: [{ ...selectedImage, x: 0, y: 0 }],
        textBoxes: [],
        createdAt: nowTs,
        updatedAt: nowTs,
      },
    ]);
    await db.elements.add(externalizedElement);
    window.dispatchEvent(
      new CustomEvent('tintel:elements-updated', {
        detail: { editId: newId, editName: newName },
      })
    );
    setSelectedImageId(null);
    setShowActionsMenu(false);
  };

  const handleDuplicateSelectedImage = () => {
    if (!selectedImage) return;
    const dup: PageImage = {
      ...selectedImage,
      id: `img_dup_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      x: selectedImage.x + 24,
      y: selectedImage.y + 24,
      createdAt: Date.now(),
    };
    setShowActionsMenu(false);
    onCommitPageUpdate({ images: [...images, dup] }, 'Duplicar imagen', false, page.id);
    setSelectedImageId(dup.id);
  };

  const handleDeleteSelectedImage = () => {
    if (!selectedImage) return;
    const nextImages = images.filter((img) => img.id !== selectedImage.id);
    setSelectedImageId(null);
    setShowActionsMenu(false);
    onCommitPageUpdate({ images: nextImages }, 'Eliminar imagen', false, page.id);
  };

  const handleApplyCrop = (
    croppedDataUrl: string,
    newWidth: number,
    newHeight: number,
    croppedAssetId?: string
  ) => {
    if (!croppingImage) return;
    const nextImages = images.map((img) =>
      img.id === croppingImage.id
        ? {
            ...img,
            dataUrl: croppedAssetId ? '' : croppedDataUrl,
            assetId: croppedAssetId,
            originalDataUrl: img.originalDataUrl || (!img.assetId ? img.dataUrl : undefined),
            originalAssetId: img.originalAssetId || img.assetId,
            width: newWidth,
            height: newHeight,
          }
        : img
    );
    setCroppingImageId(null);
    onCommitPageUpdate({ images: nextImages }, 'Recortar imagen', false, page.id);
    onShowToast?.('Imagen recortada con éxito');
  };

  const handleRestoreOriginal = () => {
    if (!croppingImage || (!croppingImage.originalDataUrl && !croppingImage.originalAssetId)) {
      return;
    }
    const nextImages = images.map((img) =>
      img.id === croppingImage.id
        ? {
            ...img,
            dataUrl: img.originalDataUrl || '',
            assetId: img.originalAssetId,
            originalDataUrl: undefined,
            originalAssetId: undefined,
          }
        : img
    );
    setCroppingImageId(null);
    onCommitPageUpdate({ images: nextImages }, 'Restablecer imagen original', false, page.id);
    onShowToast?.('Imagen original restaurada');
  };

  const canInteractDirectly = activeToolId === null;

  return (
    <>
      <div
        ref={containerRef}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onLostPointerCapture={handlePointerUp}
        className="absolute inset-0 rounded-sm pointer-events-none"
      >
        {/* Áreas clicables sobre cada imagen únicamente (pointer-events-auto), liberando el scroll táctil en el resto de la página */}
        {canInteractDirectly &&
          images.map((img) => (
            <div
              key={img.id}
              data-image-ui="true"
              onPointerDown={(e) => startImageDrag(e, img, 'move')}
              className="absolute cursor-move pointer-events-auto"
              style={{
                left: img.x * zoom,
                top: img.y * zoom,
                width: img.width * zoom,
                height: img.height * zoom,
                transform: img.rotation ? `rotate(${img.rotation}deg)` : undefined,
                transformOrigin: 'center center',
                touchAction: 'none',
              }}
              title="Haz clic para seleccionar o arrastra para mover la imagen"
            />
          ))}

        {/* Imagen 1: Marco Azul con 4 Esquinas Cuadradas Blancas y Menu colapsable de 3 puntos */}
        {canInteractDirectly && selectedImage && (() => {
          const isNarrowViewport =
            typeof window !== 'undefined' && window.innerWidth < 540;
          const barPos = clampFloatingBarToVisibleZone(
            (selectedImage.x + selectedImage.width / 2) * zoom,
            selectedImage.y * zoom - 54,
            zoom,
            isNarrowViewport ? 140 : 270,
            40
          );
          const cornerBtnLeft = Math.min(
            pageW * zoom - 36,
            Math.max(6, (selectedImage.x + selectedImage.width) * zoom + 14)
          );
          const cornerBtnTop = Math.min(
            pageH * zoom - 36,
            Math.max(6, selectedImage.y * zoom - 14)
          );
          return (
          <>
            {/* Boton compacto de 3 puntos en la esquina de la imagen */}
            <button
              type="button"
              data-image-ui="true"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setShowActionsMenu((prev) => !prev)}
              className={`absolute z-30 w-7 h-7 rounded-full flex items-center justify-center shadow-lg border transition cursor-pointer pointer-events-auto ${
                showActionsMenu
                  ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] border-[var(--gf-accent-border)]'
                  : 'bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] border-[var(--gf-border-strong)] hover:bg-[var(--gf-surface-hover)]'
              }`}
              style={{
                left: cornerBtnLeft,
                top: cornerBtnTop,
              }}
              title="Opciones de imagen"
              aria-label="Opciones de imagen"
              aria-expanded={showActionsMenu}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {/* Barra Contextual Completa desplegable al tocar el boton de 3 puntos */}
            {showActionsMenu && (
              <div
                data-image-ui="true"
                onPointerDown={(e) => e.stopPropagation()}
                className="absolute -translate-x-1/2 flex items-center flex-wrap justify-center gap-0.5 sm:gap-1 max-w-[calc(100vw-24px)] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] px-2 py-1 rounded-full shadow-2xl border border-[var(--gf-border-strong)] text-xs whitespace-nowrap z-30 pointer-events-auto bn-popover-in"
                style={{
                  left: barPos.left,
                  top: barPos.top,
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setShowActionsMenu(false);
                    setCroppingImageId(selectedImage.id);
                  }}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Recortar imagen"
                >
                  <Crop className="w-3.5 h-3.5 text-amber-400" />
                  <span className="max-[540px]:hidden">Recortar</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleCopySelectedImage(true)}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Cortar (Ctrl+X)"
                >
                  <Scissors className="w-3.5 h-3.5 text-orange-400" />
                  <span className="max-[540px]:hidden">Cortar</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleCopySelectedImage(false)}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Copiar (Ctrl+C)"
                >
                  <Copy className="w-3.5 h-3.5 text-[var(--gf-accent)]" />
                  <span className="max-[540px]:hidden">Copiar</span>
                </button>

                <button
                  type="button"
                  onClick={handleDuplicateSelectedImage}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Duplicar imagen"
                >
                  <CopyPlus className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="max-[540px]:hidden">Duplicar</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleSaveSelectedImageAsElement()}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Guardar en colección de Elementos reutilizables"
                >
                  <BookmarkPlus className="w-3.5 h-3.5 text-[var(--gf-accent)]" />
                  <span className="max-[540px]:hidden">Elemento</span>
                </button>

                <div className="w-[1px] h-3.5 bg-[var(--gf-border)] mx-0.5 max-[540px]:hidden" />

                <button
                  type="button"
                  onClick={() => handleLayerOrderSelectedImage('front')}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Traer al frente"
                >
                  <ArrowUpToLine className="w-3.5 h-3.5 text-violet-400" />
                  <span className="max-[540px]:hidden">Al frente</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleLayerOrderSelectedImage('back')}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Enviar al fondo"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5 text-amber-400" />
                  <span className="max-[540px]:hidden">Al fondo</span>
                </button>

                <div className="w-[1px] h-3.5 bg-[var(--gf-border)] mx-0.5 max-[540px]:hidden" />

                <button
                  type="button"
                  onClick={handleDeleteSelectedImage}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-rose-500/20 text-rose-400 transition cursor-pointer"
                  title="Eliminar imagen (Supr)"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span className="max-[540px]:hidden">Eliminar</span>
                </button>
              </div>
            )}

            {/* Marco Azul con las 4 Esquinas de 40x40 px y Botón Circular Inferior de Rotación */}
            <div
              data-image-ui="true"
              onPointerDown={(e) => startImageDrag(e, selectedImage, 'move')}
              className="absolute border-[2px] border-[#0088ff] cursor-move z-20 pointer-events-auto"
              style={{
                left: selectedImage.x * zoom,
                top: selectedImage.y * zoom,
                width: selectedImage.width * zoom,
                height: selectedImage.height * zoom,
                transform: selectedImage.rotation
                  ? `rotate(${selectedImage.rotation}deg)`
                  : undefined,
                transformOrigin: 'center center',
                touchAction: 'none',
              }}
            >
              <div
                onPointerDown={(e) => startImageDrag(e, selectedImage, 'nw')}
                className="absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center cursor-nwse-resize"
                title="Cambiar tamaño (Shift mantiene proporción)"
              >
                <span className="w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[2px] shadow-sm pointer-events-none" />
              </div>
              <div
                onPointerDown={(e) => startImageDrag(e, selectedImage, 'ne')}
                className="absolute right-0 top-0 translate-x-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center cursor-nesw-resize"
                title="Cambiar tamaño (Shift mantiene proporción)"
              >
                <span className="w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[2px] shadow-sm pointer-events-none" />
              </div>
              <div
                onPointerDown={(e) => startImageDrag(e, selectedImage, 'sw')}
                className="absolute left-0 bottom-0 -translate-x-1/2 translate-y-1/2 w-10 h-10 flex items-center justify-center cursor-nesw-resize"
                title="Cambiar tamaño (Shift mantiene proporción)"
              >
                <span className="w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[2px] shadow-sm pointer-events-none" />
              </div>
              <div
                onPointerDown={(e) => startImageDrag(e, selectedImage, 'se')}
                className="absolute right-0 bottom-0 translate-x-1/2 translate-y-1/2 w-10 h-10 flex items-center justify-center cursor-nwse-resize"
                title="Cambiar tamaño (Shift mantiene proporción)"
              >
                <span className="w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[2px] shadow-sm pointer-events-none" />
              </div>

              {/* Botón Circular Inferior de Rotación con area tactil 40x40 px */}
              <div
                onPointerDown={(e) => startImageDrag(e, selectedImage, 'rotate')}
                className="absolute left-1/2 -translate-x-1/2 -bottom-12 w-10 h-10 flex items-center justify-center cursor-grab active:cursor-grabbing"
                title="Arrastra para rotar la imagen (mantén Shift para múltiplos de 15°)"
              >
                <span className="w-8 h-8 rounded-full bg-white border-[1.8px] border-[#0088ff] shadow-md flex items-center justify-center hover:scale-105 transition-transform pointer-events-none">
                  <svg className="w-4 h-4 text-[#0088ff]" viewBox="0 0 24 24" fill="none">
                    <path
                      d="M20 11a8.1 8.1 0 0 0-15.5-2m-.5-4v4h4"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
              </div>
            </div>

            {/* Etiqueta Flotante de Ángulo de Rotación en Tiempo Real */}
            {rotationBadge && (
              <div
                className="absolute -translate-x-1/2 pointer-events-none z-40 px-2.5 py-1 rounded-full bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] text-[11px] font-semibold shadow-xl border border-[var(--gf-accent-border)] flex items-center gap-1.5"
                style={{
                  left: rotationBadge.x * zoom,
                  top: Math.min(pageH * zoom - 28, rotationBadge.y * zoom),
                }}
              >
                <span className="text-[var(--gf-accent)]">{rotationBadge.angleDeg}°</span>
                {rotationBadge.isSnapped && (
                  <span className="text-[9px] uppercase tracking-wider px-1 py-0.2 rounded bg-[var(--gf-accent-soft)] text-[var(--gf-accent)]">
                    Shift 15°
                  </span>
                )}
              </div>
            )}
          </>
          );
        })()}
      </div>

      {/* Imagen 2: Modal de Herramienta de Recorte Rectangular / A Mano */}
      <ImageCropModal
        image={croppingImage}
        onClose={() => setCroppingImageId(null)}
        onApplyCrop={handleApplyCrop}
        onRestoreOriginal={handleRestoreOriginal}
      />
    </>
  );
};
