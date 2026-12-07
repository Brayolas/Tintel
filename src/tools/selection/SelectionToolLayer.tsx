import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  BookmarkPlus,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Crop,
  MoreHorizontal,
  Palette,
  Scissors,
  Trash2,
} from 'lucide-react';
import { db } from '../../db/database';
import { externalizeElementsForDisk } from '../../db/assetManager';
import type { InkStroke, PageImage, PageTextBox } from '../../types/tintel';
import type { IndependentToolLayerProps } from '../types';
import { resolvePageDimensions } from '../../utils/pageSizes';
import { renderTextBoxesToCanvas } from '../../engine/paperEngine';
import { isPaperColorDark, renderOrderedPageStrokes } from '../writing/writingEngine';
import { setTransientHiddenElements } from '../../utils/transientLayerBridge';
import {
  computeCombinedSelectionBBox,
  computePointsBBox,
  findItemsInLasso,
  findSingleItemAtPoint,
  restyleSelectedStrokes,
  rotateSelectedItems,
  scaleSelectedItems,
  translateSelectedItems,
  type BoundingBox,
} from './selectionEngine';
import {
  getSelectionClipboard,
  loadSelectionToolState,
  setSelectionClipboard,
  subscribeSelectionToolState,
  type SelectionToolState,
} from './selectionTypes';
import {
  clampFloatingBarToVisibleZone,
  clampPointToPage,
  getVisiblePageCenter,
} from '../../utils/viewportCoords';

type TransformMode =
  | 'move'
  | 'nw'
  | 'ne'
  | 'se'
  | 'sw'
  | 'w'
  | 'e'
  | 'rotate';

const STYLE_COLOR_SWATCHES = [
  '#000000',
  '#007aff',
  '#ef4444',
  '#15803d',
  '#eab308',
  '#9333ea',
  '#f97316',
  '#06b6d4',
  '#ec4899',
  '#ffffff',
];

const PEN_THICKNESS_PRESETS_MM = [0.2, 0.35, 0.55, 0.9, 1.4];
const HIGHLIGHTER_THICKNESS_PRESETS_MM = [2.0, 3.5, 5.0, 7.5, 10.0];

export const SelectionToolLayer: React.FC<IndependentToolLayerProps> = ({
  page,
  isActive,
  zoom,
  onCommitPageUpdate,
}) => {
  const [toolState, setToolState] = useState<SelectionToolState>(() =>
    loadSelectionToolState()
  );
  const [selectedStrokeIds, setSelectedStrokeIds] = useState<string[]>([]);
  const [selectedImageIds, setSelectedImageIds] = useState<string[]>([]);
  const [selectedTextIds, setSelectedTextIds] = useState<string[]>([]);
  const [lassoPoints, setLassoPoints] = useState<{ x: number; y: number }[]>([]);
  const [hasClipboard, setHasClipboard] = useState<boolean>(() =>
    Boolean(getSelectionClipboard())
  );
  const [showActionsMenu, setShowActionsMenu] = useState(false);
  const [showStylePopover, setShowStylePopover] = useState(false);
  const [isTransformingGpu, setIsTransformingGpu] = useState(false);
  const [rotationBadge, setRotationBadge] = useState<{
    x: number;
    y: number;
    angleDeg: number;
    isSnapped: boolean;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const { width: pageW, height: pageH } = resolvePageDimensions(page);
  const transformCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const selectionFrameRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const isDrawingLassoRef = useRef(false);
  const lassoPointsRef = useRef<{ x: number; y: number }[]>([]);
  const colorUndoCapturedRef = useRef(false);

  useEffect(() => {
    colorUndoCapturedRef.current = false;
  }, [showStylePopover, selectedStrokeIds]);

  // Estado de transformación interactiva sobre lienzo temporal GPU (commit atomico en pointerup)
  const transformDragRef = useRef<{
    pageId: string;
    pointerId: number;
    mode: TransformMode;
    startX: number;
    startY: number;
    initialBBox: BoundingBox;
    canvasBounds: BoundingBox;
    initialStrokes: InkStroke[];
    initialImages: PageImage[];
    initialTextBoxes: PageTextBox[];
    strokeSet: Set<string>;
    imageSet: Set<string>;
    textSet: Set<string>;
    hasMoved: boolean;
    latestDx: number;
    latestDy: number;
    latestDeltaRad: number;
    latestTargetBBox: BoundingBox | null;
  } | null>(null);

  const cleanupGpuTransform = () => {
    setTransientHiddenElements(null);
    setIsTransformingGpu(false);
    const canvas = transformCanvasRef.current;
    if (canvas) {
      canvas.style.display = 'none';
      canvas.style.transform = '';
      if (canvas.width !== 0 || canvas.height !== 0) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
    const frame = selectionFrameRef.current;
    if (frame) {
      frame.style.transform = '';
    }
  };

  useEffect(() => {
    return subscribeSelectionToolState((next) => setToolState(next));
  }, []);

  // Limpiar selección y estado GPU al cambiar de página o desmontar
  useEffect(() => {
    cleanupGpuTransform();
    activePointerIdRef.current = null;
    transformDragRef.current = null;
    isDrawingLassoRef.current = false;
    setSelectedStrokeIds([]);
    setSelectedImageIds([]);
    setSelectedTextIds([]);
    setLassoPoints([]);
    setRotationBadge(null);
    setShowActionsMenu(false);
    setShowStylePopover(false);
    return () => {
      cleanupGpuTransform();
    };
  }, [page.id]);

  useEffect(() => {
    if (!isActive) {
      cleanupGpuTransform();
      activePointerIdRef.current = null;
      transformDragRef.current = null;
      isDrawingLassoRef.current = false;
      setSelectedStrokeIds([]);
      setSelectedImageIds([]);
      setSelectedTextIds([]);
      setLassoPoints([]);
      setRotationBadge(null);
      setShowActionsMenu(false);
      setShowStylePopover(false);
    } else {
      setHasClipboard(Boolean(getSelectionClipboard()));
    }
  }, [isActive]);

  const strokes = page.strokes || [];
  const images = page.images || [];
  const textBoxes = page.textBoxes || [];

  const selectionBBox = computeCombinedSelectionBBox(
    strokes,
    images,
    textBoxes,
    selectedStrokeIds,
    selectedImageIds,
    selectedTextIds
  );

  const hasSelection =
    (selectedStrokeIds.length > 0 ||
      selectedImageIds.length > 0 ||
      selectedTextIds.length > 0) &&
    selectionBBox !== null;

  useEffect(() => {
    if (!hasSelection) {
      setShowActionsMenu(false);
      setShowStylePopover(false);
    } else if (selectedStrokeIds.length === 0) {
      setShowStylePopover(false);
    }
  }, [hasSelection, selectedStrokeIds.length]);

  const getLocalCoords = (e: { clientX: number; clientY: number }) => {
    const el = containerRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const scaleX = pageW / rect.width;
    const scaleY = pageH / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  // Acción: Cambiar color o grosor de los trazos seleccionados
  const handleRestyleSelectedStrokes = (
    patch: {
      color?: string;
      sizeMm?: number;
      sizeMultiplier?: number;
    },
    options?: { skipHistory?: boolean }
  ) => {
    if (selectedStrokeIds.length === 0) return;
    const strokeSet = new Set(selectedStrokeIds);
    const nextStrokes = restyleSelectedStrokes(strokes, strokeSet, patch);
    onCommitPageUpdate(
      { strokes: nextStrokes },
      patch.color ? 'Cambiar color de selección' : 'Cambiar grosor de selección',
      Boolean(options?.skipHistory),
      page.id
    );
  };

  // Acción: Copiar elementos seleccionados al portapapeles interno
  const handleCopySelection = () => {
    if (!hasSelection || !selectionBBox) return;
    const strokeSet = new Set(selectedStrokeIds);
    const imageSet = new Set(selectedImageIds);
    const textSet = new Set(selectedTextIds);

    const copiedStrokes = strokes
      .filter((s) => strokeSet.has(s.id))
      .map((s) => ({
        ...s,
        points: s.points.map((p) => ({ ...p })),
        shapePoints: s.shapePoints?.map((p) => ({ ...p })),
      }));

    const copiedImages = images
      .filter((img) => imageSet.has(img.id))
      .map((img) => ({ ...img }));

    const copiedTextBoxes = textBoxes
      .filter((tb) => textSet.has(tb.id))
      .map((tb) => ({ ...tb }));

    setSelectionClipboard({
      strokes: copiedStrokes,
      images: copiedImages,
      textBoxes: copiedTextBoxes,
      centerX: (selectionBBox.minX + selectionBBox.maxX) / 2,
      centerY: (selectionBBox.minY + selectionBBox.maxY) / 2,
    });
    setHasClipboard(true);
    try {
      navigator.clipboard?.writeText('__TINTEL_INTERNAL_SELECTION__').catch(() => {});
    } catch {}
  };

  // Acción: Pegar desde el portapapeles interno en la zona visible activa
  const handlePasteSelection = (
    targetCenter?: { x: number; y: number },
    useFixedOffset = false
  ) => {
    const clip = getSelectionClipboard();
    if (!clip) return;

    const clipBBox = computeCombinedSelectionBBox(
      clip.strokes,
      clip.images,
      clip.textBoxes || [],
      clip.strokes.map((s) => s.id),
      clip.images.map((i) => i.id),
      (clip.textBoxes || []).map((t) => t.id)
    );
    const clipW = clipBBox ? Math.max(20, clipBBox.maxX - clipBBox.minX) : 120;
    const clipH = clipBBox ? Math.max(20, clipBBox.maxY - clipBBox.minY) : 120;

    let dx = 24;
    let dy = 24;

    if (!useFixedOffset) {
      const destCenter = targetCenter
        ? clampPointToPage(targetCenter.x, targetCenter.y, clipW, clipH)
        : getVisiblePageCenter(clipW, clipH);
      dx = Math.round(destCenter.x - clip.centerX);
      dy = Math.round(destCenter.y - clip.centerY);
    }

    const newStrokeIds: string[] = [];
    const newImageIds: string[] = [];
    const newTextIds: string[] = [];

    const clonedStrokes: InkStroke[] = clip.strokes.map((st, idx) => {
      const id = `st_paste_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
      newStrokeIds.push(id);
      const pts = st.points.map((p) => ({
        ...p,
        x: p.x + dx,
        y: p.y + dy,
      }));
      const sPts = st.shapePoints?.map((p) => ({
        x: p.x + dx,
        y: p.y + dy,
      }));
      return {
        ...st,
        id,
        points: pts,
        shapePoints: sPts,
        bbox: computePointsBBox(pts, (st.size || 2) * 2),
        createdAt: Date.now(),
      };
    });

    const clonedImages: PageImage[] = clip.images.map((img, idx) => {
      const id = `img_paste_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
      newImageIds.push(id);
      return {
        ...img,
        id,
        x: img.x + dx,
        y: img.y + dy,
        createdAt: Date.now(),
      };
    });

    const clonedTextBoxes: PageTextBox[] = (clip.textBoxes || []).map((tb, idx) => {
      const id = `txt_paste_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
      newTextIds.push(id);
      return {
        ...tb,
        id,
        x: tb.x + dx,
        y: tb.y + dy,
        createdAt: Date.now(),
      };
    });

    onCommitPageUpdate(
      {
        strokes: [...strokes, ...clonedStrokes],
        images: [...images, ...clonedImages],
        textBoxes: [...textBoxes, ...clonedTextBoxes],
      },
      'Pegar selección',
      false,
      page.id
    );

    setSelectedStrokeIds(newStrokeIds);
    setSelectedImageIds(newImageIds);
    setSelectedTextIds(newTextIds);
  };

  // Acción: Duplicar selección directamente junto al elemento original
  const handleDuplicateSelection = () => {
    const strokeSet = new Set(selectedStrokeIds);
    const imageSet = new Set(selectedImageIds);
    const textSet = new Set(selectedTextIds);

    const selStrokes = strokes.filter((s) => strokeSet.has(s.id));
    const selImages = images.filter((img) => imageSet.has(img.id));
    const selTexts = textBoxes.filter((tb) => textSet.has(tb.id));
    if (selStrokes.length === 0 && selImages.length === 0 && selTexts.length === 0) return;

    const dx = 28;
    const dy = 28;
    const now = Date.now();
    const newStrokeIds: string[] = [];
    const newImageIds: string[] = [];
    const newTextIds: string[] = [];

    const clonedStrokes: InkStroke[] = selStrokes.map((st, idx) => {
      const id = `st_dup_${now}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
      newStrokeIds.push(id);
      const pts = st.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
      const sPts = st.shapePoints?.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      return {
        ...st,
        id,
        points: pts,
        shapePoints: sPts,
        bbox: computePointsBBox(pts, (st.size || 2) * 2),
        createdAt: now,
      };
    });

    const clonedImages: PageImage[] = selImages.map((img, idx) => {
      const id = `img_dup_${now}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
      newImageIds.push(id);
      return {
        ...img,
        id,
        x: img.x + dx,
        y: img.y + dy,
        createdAt: now,
      };
    });

    const clonedTextBoxes: PageTextBox[] = selTexts.map((tb, idx) => {
      const id = `txt_dup_${now}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
      newTextIds.push(id);
      return {
        ...tb,
        id,
        x: tb.x + dx,
        y: tb.y + dy,
        createdAt: now,
      };
    });

    onCommitPageUpdate(
      {
        strokes: [...strokes, ...clonedStrokes],
        images: [...images, ...clonedImages],
        textBoxes: [...textBoxes, ...clonedTextBoxes],
      },
      'Duplicar selección',
      false,
      page.id
    );

    setSelectedStrokeIds(newStrokeIds);
    setSelectedImageIds(newImageIds);
    setSelectedTextIds(newTextIds);
  };

  // Acción: Traer elementos seleccionados al frente o enviarlos al fondo
  const handleLayerOrderSelection = (
    direction: 'front' | 'back',
    overrideIds?: {
      strokeIds: string[];
      imageIds: string[];
      textIds: string[];
    }
  ) => {
    const sIds = overrideIds?.strokeIds ?? selectedStrokeIds;
    const iIds = overrideIds?.imageIds ?? selectedImageIds;
    const tIds = overrideIds?.textIds ?? selectedTextIds;

    if (sIds.length === 0 && iIds.length === 0 && tIds.length === 0) return;

    const strokeSet = new Set(sIds);
    const imageSet = new Set(iIds);
    const textSet = new Set(tIds);

    let nextStrokes = strokes;
    if (sIds.length > 0) {
      const selected = strokes
        .filter((s) => strokeSet.has(s.id))
        .map((s) => ({
          ...s,
          layerPlacement: direction,
        }));
      const remaining = strokes.filter((s) => !strokeSet.has(s.id));
      nextStrokes =
        direction === 'front'
          ? [...remaining, ...selected]
          : [...selected, ...remaining];
    }

    let nextImages = images;
    if (iIds.length > 0) {
      const selected = images.filter((img) => imageSet.has(img.id));
      const remaining = images.filter((img) => !imageSet.has(img.id));
      nextImages =
        direction === 'front'
          ? [...remaining, ...selected]
          : [...selected, ...remaining];
    }

    let nextTextBoxes = textBoxes;
    if (tIds.length > 0) {
      const selected = textBoxes.filter((tb) => textSet.has(tb.id));
      const remaining = textBoxes.filter((tb) => !textSet.has(tb.id));
      nextTextBoxes =
        direction === 'front'
          ? [...remaining, ...selected]
          : [...selected, ...remaining];
    }

    onCommitPageUpdate(
      {
        strokes: nextStrokes,
        images: nextImages,
        textBoxes: nextTextBoxes,
      },
      direction === 'front' ? 'Traer al frente' : 'Enviar al fondo',
      false,
      page.id
    );

    setSelectedStrokeIds(sIds);
    setSelectedImageIds(iIds);
    setSelectedTextIds(tIds);
  };

  // Acción: Cortar elementos seleccionados
  const handleCutSelection = () => {
    if (!hasSelection || !selectionBBox) return;
    handleCopySelection();
    const strokeSet = new Set(selectedStrokeIds);
    const imageSet = new Set(selectedImageIds);
    const textSet = new Set(selectedTextIds);

    const nextStrokes = strokes.filter((s) => !strokeSet.has(s.id));
    const nextImages = images.filter((img) => !imageSet.has(img.id));
    const nextTextBoxes = textBoxes.filter((tb) => !textSet.has(tb.id));

    setSelectedStrokeIds([]);
    setSelectedImageIds([]);
    setSelectedTextIds([]);
    setShowStylePopover(false);
    onCommitPageUpdate(
      { strokes: nextStrokes, images: nextImages, textBoxes: nextTextBoxes },
      'Cortar selección',
      false,
      page.id
    );
  };

  // Acción: Eliminar elementos seleccionados
  const handleDeleteSelection = () => {
    if (!hasSelection) return;
    const strokeSet = new Set(selectedStrokeIds);
    const imageSet = new Set(selectedImageIds);
    const textSet = new Set(selectedTextIds);

    const nextStrokes = strokes.filter((s) => !strokeSet.has(s.id));
    const nextImages = images.filter((img) => !imageSet.has(img.id));
    const nextTextBoxes = textBoxes.filter((tb) => !textSet.has(tb.id));

    setSelectedStrokeIds([]);
    setSelectedImageIds([]);
    setSelectedTextIds([]);
    setShowStylePopover(false);
    onCommitPageUpdate(
      { strokes: nextStrokes, images: nextImages, textBoxes: nextTextBoxes },
      'Eliminar selección',
      false,
      page.id
    );
  };

  const latestSelectionHandlersRef = useRef({
    pageId: page.id,
    hasSelection,
    handleCopySelection,
    handleCutSelection,
    handleDeleteSelection,
    handlePasteSelection,
    handleLayerOrderSelection,
    strokes,
    images,
    textBoxes,
    selectedStrokeIds,
    selectedImageIds,
    selectedTextIds,
    onCommitPageUpdate,
  });
  latestSelectionHandlersRef.current = {
    pageId: page.id,
    hasSelection,
    handleCopySelection,
    handleCutSelection,
    handleDeleteSelection,
    handlePasteSelection,
    handleLayerOrderSelection,
    strokes,
    images,
    textBoxes,
    selectedStrokeIds,
    selectedImageIds,
    selectedTextIds,
    onCommitPageUpdate,
  };

  // Atajos de teclado cuando la herramienta Selección está activa
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }

      const h = latestSelectionHandlersRef.current;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        if (h.hasSelection) {
          e.preventDefault();
          h.handleCopySelection();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x') {
        if (h.hasSelection) {
          e.preventDefault();
          h.handleCutSelection();
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (h.hasSelection) {
          e.preventDefault();
          h.handleDeleteSelection();
        }
      } else if (e.key === 'Escape') {
        setSelectedStrokeIds([]);
        setSelectedImageIds([]);
        setSelectedTextIds([]);
        setShowStylePopover(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive]);

  // Escuchar eventos disparados desde el menú contextual rápido
  useEffect(() => {
    const onContextPaste = (e: Event) => {
      const ce = e as CustomEvent<{ x?: number; y?: number }>;
      if (!getSelectionClipboard()) return;
      const targetPt =
        typeof ce.detail?.x === 'number' && typeof ce.detail?.y === 'number'
          ? { x: ce.detail.x, y: ce.detail.y }
          : undefined;
      latestSelectionHandlersRef.current.handlePasteSelection(targetPt, false);
    };

    const onContextAction = (e: Event) => {
      const ce = e as CustomEvent<{
        action:
          | 'select'
          | 'copy'
          | 'duplicate'
          | 'delete'
          | 'bring-to-front'
          | 'send-to-back';
        strokeIds?: string[];
        imageIds?: string[];
        textIds?: string[];
      }>;
      const d = ce.detail;
      if (!d) return;

      const h = latestSelectionHandlersRef.current;
      const sIds = d.strokeIds ?? h.selectedStrokeIds;
      const iIds = d.imageIds ?? h.selectedImageIds;
      const tIds = d.textIds ?? h.selectedTextIds;

      if (d.action === 'select') {
        setSelectedStrokeIds(sIds);
        setSelectedImageIds(iIds);
        setSelectedTextIds(tIds);
        return;
      }

      if (d.action === 'bring-to-front' || d.action === 'send-to-back') {
        h.handleLayerOrderSelection(
          d.action === 'bring-to-front' ? 'front' : 'back',
          { strokeIds: sIds, imageIds: iIds, textIds: tIds }
        );
        return;
      }

      const bbox = computeCombinedSelectionBBox(
        h.strokes,
        h.images,
        h.textBoxes,
        sIds,
        iIds,
        tIds
      );
      if (!bbox) return;

      const strokeSet = new Set(sIds);
      const imageSet = new Set(iIds);
      const textSet = new Set(tIds);

      if (d.action === 'copy' || d.action === 'duplicate') {
        if (d.action === 'copy') {
          setSelectionClipboard({
            strokes: h.strokes
              .filter((s) => strokeSet.has(s.id))
              .map((s) => ({
                ...s,
                points: s.points.map((p) => ({ ...p })),
                shapePoints: s.shapePoints?.map((p) => ({ ...p })),
              })),
            images: h.images.filter((img) => imageSet.has(img.id)).map((img) => ({ ...img })),
            textBoxes: h.textBoxes
              .filter((tb) => textSet.has(tb.id))
              .map((tb) => ({ ...tb })),
            centerX: (bbox.minX + bbox.maxX) / 2,
            centerY: (bbox.minY + bbox.maxY) / 2,
          });
          setHasClipboard(true);
          try {
            navigator.clipboard?.writeText('__TINTEL_INTERNAL_SELECTION__').catch(() => {});
          } catch {}
          setSelectedStrokeIds(sIds);
          setSelectedImageIds(iIds);
          setSelectedTextIds(tIds);
        } else {
          const now = Date.now();
          const dx = 28;
          const dy = 28;
          const newStrokeIds: string[] = [];
          const newImageIds: string[] = [];
          const newTextIds: string[] = [];
          const clonedStrokes: InkStroke[] = h.strokes
            .filter((s) => strokeSet.has(s.id))
            .map((st, idx) => {
              const id = `st_dup_${now}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
              newStrokeIds.push(id);
              const pts = st.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
              const sPts = st.shapePoints?.map((p) => ({ x: p.x + dx, y: p.y + dy }));
              return {
                ...st,
                id,
                points: pts,
                shapePoints: sPts,
                bbox: computePointsBBox(pts, (st.size || 2) * 2),
                createdAt: now,
              };
            });
          const clonedImages: PageImage[] = h.images
            .filter((img) => imageSet.has(img.id))
            .map((img, idx) => {
              const id = `img_dup_${now}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
              newImageIds.push(id);
              return { ...img, id, x: img.x + dx, y: img.y + dy, createdAt: now };
            });
          const clonedTextBoxes: PageTextBox[] = h.textBoxes
            .filter((tb) => textSet.has(tb.id))
            .map((tb, idx) => {
              const id = `txt_dup_${now}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
              newTextIds.push(id);
              return { ...tb, id, x: tb.x + dx, y: tb.y + dy, createdAt: now };
            });
          h.onCommitPageUpdate(
            {
              strokes: [...h.strokes, ...clonedStrokes],
              images: [...h.images, ...clonedImages],
              textBoxes: [...h.textBoxes, ...clonedTextBoxes],
            },
            'Duplicar selección',
            false,
            h.pageId
          );
          setSelectedStrokeIds(newStrokeIds);
          setSelectedImageIds(newImageIds);
          setSelectedTextIds(newTextIds);
        }
      } else if (d.action === 'delete') {
        setSelectedStrokeIds([]);
        setSelectedImageIds([]);
        setSelectedTextIds([]);
        h.onCommitPageUpdate(
          {
            strokes: h.strokes.filter((s) => !strokeSet.has(s.id)),
            images: h.images.filter((img) => !imageSet.has(img.id)),
            textBoxes: h.textBoxes.filter((tb) => !textSet.has(tb.id)),
          },
          'Eliminar selección',
          false,
          h.pageId
        );
      }
    };

    window.addEventListener('tintel:context-paste-at', onContextPaste);
    window.addEventListener('tintel:context-selection-action', onContextAction);
    return () => {
      window.removeEventListener('tintel:context-paste-at', onContextPaste);
      window.removeEventListener('tintel:context-selection-action', onContextAction);
    };
  }, []);

  // Pintar snapshot de elementos seleccionados en el <canvas> GPU temporal al iniciar arrastre/escala/rotacion
  const snapshotSelectionToGpuCanvas = (
    bbox: BoundingBox,
    strokeSet: Set<string>,
    imageSet: Set<string>,
    textSet: Set<string>
  ): BoundingBox => {
    const pad = 28;
    const bounds: BoundingBox = {
      minX: bbox.minX - pad,
      minY: bbox.minY - pad,
      maxX: bbox.maxX + pad,
      maxY: bbox.maxY + pad,
    };
    const logicalW = Math.max(16, bounds.maxX - bounds.minX);
    const logicalH = Math.max(16, bounds.maxY - bounds.minY);
    const canvas = transformCanvasRef.current;
    if (!canvas) return bounds;

    const isAndroid =
      typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
    const dpr = Math.min(2.0, window.devicePixelRatio || 1);
    const desiredScale = Math.min(isAndroid ? 2.5 : 3.5, Math.max(1.5, zoom * dpr));
    const maxPixels = isAndroid ? 2_500_000 : 5_000_000;
    const scale = Math.min(desiredScale, Math.sqrt(maxPixels / Math.max(1, logicalW * logicalH)));

    canvas.width = Math.max(1, Math.round(logicalW * scale));
    canvas.height = Math.max(1, Math.round(logicalH * scale));
    canvas.style.left = `${bounds.minX * zoom}px`;
    canvas.style.top = `${bounds.minY * zoom}px`;
    canvas.style.width = `${logicalW * zoom}px`;
    canvas.style.height = `${logicalH * zoom}px`;
    canvas.style.transformOrigin = 'center center';
    canvas.style.transform = 'translate3d(0px, 0px, 0px)';
    canvas.style.display = 'block';

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.setTransform(scale, 0, 0, scale, -bounds.minX * scale, -bounds.minY * scale);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.clearRect(bounds.minX, bounds.minY, logicalW, logicalH);

      // 1. Imagenes seleccionadas (tomadas del DOM ya decodificado en PageSheet)
      if (imageSet.size > 0) {
        const sheet = document.querySelector('[data-active-page-sheet="true"]');
        for (const img of images) {
          if (!imageSet.has(img.id)) continue;
          const imgEl = sheet?.querySelector(
            `img[data-page-image-id="${img.id}"]`
          ) as HTMLImageElement | null;
          if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
            ctx.save();
            if (img.rotation) {
              const cx = img.x + img.width / 2;
              const cy = img.y + img.height / 2;
              ctx.translate(cx, cy);
              ctx.rotate((img.rotation * Math.PI) / 180);
              ctx.drawImage(imgEl, -img.width / 2, -img.height / 2, img.width, img.height);
            } else {
              ctx.drawImage(imgEl, img.x, img.y, img.width, img.height);
            }
            ctx.restore();
          }
        }
      }

      // 2. Trazos seleccionados (excepto Cinta de Estudio)
      const selStrokes = strokeSet.size > 0 ? strokes.filter((s) => strokeSet.has(s.id)) : [];
      const paperIsDark = isPaperColorDark(
        page.paperColor,
        Boolean(page.pdfBackground || page.pdfBackgroundAssetId)
      );
      if (selStrokes.length > 0) {
        renderOrderedPageStrokes(ctx, selStrokes, null, {
          paperIsDark,
          studyTapeFilter: 'exclude',
        });
      }

      // 3. Cuadros de texto seleccionados
      if (textSet.size > 0) {
        const selTexts = textBoxes.filter((tb) => textSet.has(tb.id));
        renderTextBoxesToCanvas(ctx, selTexts);
      }

      // 4. Cintas de Estudio seleccionadas encima del texto
      if (selStrokes.some((s) => s.isStudyTape)) {
        renderOrderedPageStrokes(ctx, selStrokes, null, {
          paperIsDark,
          studyTapeFilter: 'only',
        });
      }
    }

    return bounds;
  };

  const startTransformDrag = (
    e: React.PointerEvent,
    mode: TransformMode
  ) => {
    if (e.button !== 0) return;
    if (activePointerIdRef.current !== null) return;
    e.stopPropagation();
    if (!selectionBBox) return;

    activePointerIdRef.current = e.pointerId;
    try {
      containerRef.current?.setPointerCapture(e.pointerId);
    } catch {}
    setShowActionsMenu(false);
    setShowStylePopover(false);

    const pt = getLocalCoords(e);
    const strokeSet = new Set(selectedStrokeIds);
    const imageSet = new Set(selectedImageIds);
    const textSet = new Set(selectedTextIds);

    const canvasBounds = snapshotSelectionToGpuCanvas(
      selectionBBox,
      strokeSet,
      imageSet,
      textSet
    );

    setTransientHiddenElements({
      pageId: page.id,
      strokeIds: strokeSet,
      imageIds: imageSet,
      textIds: textSet,
    });
    setIsTransformingGpu(true);

    transformDragRef.current = {
      pageId: page.id,
      pointerId: e.pointerId,
      mode,
      startX: pt.x,
      startY: pt.y,
      initialBBox: { ...selectionBBox },
      canvasBounds,
      initialStrokes: strokes.map((s) => ({
        ...s,
        points: s.points.map((p) => ({ ...p })),
        shapePoints: s.shapePoints?.map((p) => ({ ...p })),
      })),
      initialImages: images.map((img) => ({ ...img })),
      initialTextBoxes: textBoxes.map((tb) => ({ ...tb })),
      strokeSet,
      imageSet,
      textSet,
      hasMoved: false,
      latestDx: 0,
      latestDy: 0,
      latestDeltaRad: 0,
      latestTargetBBox: null,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isActive || e.button !== 0) return;
    if (activePointerIdRef.current !== null) return;
    setShowActionsMenu(false);
    setShowStylePopover(false);
    const pt = getLocalCoords(e);

    // Si el usuario hace clic dentro del cuadro de selección activo, inicia movimiento ('move')
    if (
      hasSelection &&
      selectionBBox &&
      pt.x >= selectionBBox.minX &&
      pt.x <= selectionBBox.maxX &&
      pt.y >= selectionBBox.minY &&
      pt.y <= selectionBBox.maxY
    ) {
      startTransformDrag(e, 'move');
      return;
    }

    // Iniciar nuevo trazo de lazo (Mano Alzada o Rectangular)
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    isDrawingLassoRef.current = true;
    lassoPointsRef.current = [pt];
    setLassoPoints([pt]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isActive) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }
    const pt = getLocalCoords(e);

    // 1. Transformacion en vivo en GPU (<canvas> temporal sin mutar estado de pagina hasta pointerup)
    if (transformDragRef.current) {
      const drag = transformDragRef.current;
      const canvas = transformCanvasRef.current;
      const frame = selectionFrameRef.current;

      if (drag.mode === 'move') {
        const dx = pt.x - drag.startX;
        const dy = pt.y - drag.startY;
        if (Math.hypot(dx, dy) > 0.5) drag.hasMoved = true;
        drag.latestDx = dx;
        drag.latestDy = dy;
        const cssTransform = `translate3d(${dx * zoom}px, ${dy * zoom}px, 0)`;
        if (canvas) canvas.style.transform = cssTransform;
        if (frame) frame.style.transform = cssTransform;
      } else if (drag.mode === 'rotate') {
        const cx = (drag.initialBBox.minX + drag.initialBBox.maxX) / 2;
        const cy = (drag.initialBBox.minY + drag.initialBBox.maxY) / 2;
        const startAngle = Math.atan2(drag.startY - cy, drag.startX - cx);
        const currentAngle = Math.atan2(pt.y - cy, pt.x - cx);
        let deltaRad = currentAngle - startAngle;
        let deltaDeg = (deltaRad * 180) / Math.PI;

        if (e.shiftKey) {
          deltaDeg = Math.round(deltaDeg / 15) * 15;
          deltaRad = (deltaDeg * Math.PI) / 180;
        }
        if (Math.abs(deltaRad) > 0.002) drag.hasMoved = true;
        drag.latestDeltaRad = deltaRad;

        const cssTransform = `rotate(${deltaDeg}deg)`;
        if (canvas) canvas.style.transform = cssTransform;
        if (frame) frame.style.transform = cssTransform;

        const normalizedDeg = ((Math.round(deltaDeg) % 360) + 360) % 360;
        setRotationBadge({
          x: cx,
          y: drag.initialBBox.maxY + 56,
          angleDeg: normalizedDeg,
          isSnapped: e.shiftKey,
        });
      } else {
        // Redimensionado por esquinas (nw, ne, se, sw) o laterales (w, e)
        const initMinX = drag.initialBBox.minX;
        const initMinY = drag.initialBBox.minY;
        const initMaxX = drag.initialBBox.maxX;
        const initMaxY = drag.initialBBox.maxY;
        const initW = Math.max(10, initMaxX - initMinX);
        const initH = Math.max(10, initMaxY - initMinY);

        let minX = initMinX;
        let minY = initMinY;
        let maxX = initMaxX;
        let maxY = initMaxY;
        const minSize = 20;

        if (drag.mode.includes('w')) {
          minX = Math.min(maxX - minSize, pt.x);
        }
        if (drag.mode.includes('e')) {
          maxX = Math.max(minX + minSize, pt.x);
        }
        if (drag.mode.includes('n')) {
          minY = Math.min(maxY - minSize, pt.y);
        }
        if (drag.mode.includes('s')) {
          maxY = Math.max(minY + minSize, pt.y);
        }

        if (e.shiftKey) {
          const aspect = initW / initH;
          const rawW = maxX - minX;
          const rawH = maxY - minY;
          const scale =
            drag.mode === 'w' || drag.mode === 'e'
              ? rawW / initW
              : Math.max(rawW / initW, rawH / initH);

          const targetW = Math.max(minSize, initW * scale);
          const targetH = Math.max(minSize, targetW / aspect);

          if (drag.mode.includes('w')) {
            minX = initMaxX - targetW;
          } else {
            maxX = initMinX + targetW;
          }

          if (drag.mode.includes('n')) {
            minY = initMaxY - targetH;
          } else if (drag.mode.includes('s')) {
            maxY = initMinY + targetH;
          } else {
            const cy = (initMinY + initMaxY) / 2;
            minY = cy - targetH / 2;
            maxY = cy + targetH / 2;
          }
        }

        const targetBBox: BoundingBox = { minX, minY, maxX, maxY };
        drag.hasMoved = true;
        drag.latestTargetBBox = targetBBox;

        const sx = (maxX - minX) / initW;
        const sy = (maxY - minY) / initH;
        const initCx = (initMinX + initMaxX) / 2;
        const initCy = (initMinY + initMaxY) / 2;
        const nextCx = (minX + maxX) / 2;
        const nextCy = (minY + maxY) / 2;
        const tx = (nextCx - initCx) * zoom;
        const ty = (nextCy - initCy) * zoom;

        if (canvas) {
          canvas.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${sx}, ${sy})`;
        }
        if (frame) {
          frame.style.left = `${minX * zoom}px`;
          frame.style.top = `${minY * zoom}px`;
          frame.style.width = `${Math.max(12, (maxX - minX) * zoom)}px`;
          frame.style.height = `${Math.max(12, (maxY - minY) * zoom)}px`;
        }
      }
      return;
    }

    // 2. Si estamos dibujando el lazo de selección (filtrando puntos < 3 px en modo libre)
    if (!isDrawingLassoRef.current) return;
    if (toolState.lassoMode === 'rectangle') {
      const origin = lassoPointsRef.current[0] || pt;
      lassoPointsRef.current = [origin, pt];
    } else {
      const last = lassoPointsRef.current[lassoPointsRef.current.length - 1];
      if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 3) {
        return;
      }
      lassoPointsRef.current.push(pt);
    }
    setLassoPoints([...lassoPointsRef.current]);
  };

  const handlePointerUp = (e?: React.PointerEvent<HTMLDivElement>) => {
    if (e && activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }
    activePointerIdRef.current = null;

    if (transformDragRef.current) {
      const drag = transformDragRef.current;
      transformDragRef.current = null;
      setRotationBadge(null);

      let transformed: {
        nextStrokes: InkStroke[];
        nextImages: PageImage[];
        nextTextBoxes: PageTextBox[];
      } | null = null;

      if (drag.hasMoved) {
        if (drag.mode === 'move') {
          transformed = translateSelectedItems(
            drag.initialStrokes,
            drag.initialImages,
            drag.initialTextBoxes,
            drag.strokeSet,
            drag.imageSet,
            drag.textSet,
            drag.latestDx,
            drag.latestDy
          );
        } else if (drag.mode === 'rotate') {
          const cx = (drag.initialBBox.minX + drag.initialBBox.maxX) / 2;
          const cy = (drag.initialBBox.minY + drag.initialBBox.maxY) / 2;
          transformed = rotateSelectedItems(
            drag.initialStrokes,
            drag.initialImages,
            drag.initialTextBoxes,
            drag.strokeSet,
            drag.imageSet,
            drag.textSet,
            cx,
            cy,
            drag.latestDeltaRad
          );
        } else if (drag.latestTargetBBox) {
          transformed = scaleSelectedItems(
            drag.initialStrokes,
            drag.initialImages,
            drag.initialTextBoxes,
            drag.strokeSet,
            drag.imageSet,
            drag.textSet,
            drag.initialBBox,
            drag.latestTargetBBox
          );
        }
      }

      cleanupGpuTransform();
      if (!transformed && selectionFrameRef.current) {
        selectionFrameRef.current.style.left = `${drag.initialBBox.minX * zoom}px`;
        selectionFrameRef.current.style.top = `${drag.initialBBox.minY * zoom}px`;
        selectionFrameRef.current.style.width = `${Math.max(12, (drag.initialBBox.maxX - drag.initialBBox.minX) * zoom)}px`;
        selectionFrameRef.current.style.height = `${Math.max(12, (drag.initialBBox.maxY - drag.initialBBox.minY) * zoom)}px`;
      }

      if (transformed) {
        onCommitPageUpdate(
          {
            strokes: transformed.nextStrokes,
            images: transformed.nextImages,
            textBoxes: transformed.nextTextBoxes,
          },
          'Modificar selección',
          false,
          drag.pageId
        );
      }
      return;
    }

    if (!isDrawingLassoRef.current) return;
    isDrawingLassoRef.current = false;

    const pts = lassoPointsRef.current;
    lassoPointsRef.current = [];
    setLassoPoints([]);

    if (pts.length === 0) return;

    const bbox = computePointsBBox(pts, 0);
    const span = Math.hypot(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY);

    if (span < 8) {
      const hit = findSingleItemAtPoint(strokes, images, textBoxes, pts[0]);
      setSelectedStrokeIds(hit.strokeIds);
      setSelectedImageIds(hit.imageIds);
      setSelectedTextIds(hit.textIds);
      setShowActionsMenu(false);
      setShowStylePopover(false);
      return;
    }

    const found = findItemsInLasso(strokes, images, textBoxes, pts, toolState.lassoMode);
    setSelectedStrokeIds(found.strokeIds);
    setSelectedImageIds(found.imageIds);
    setSelectedTextIds(found.textIds);
    setShowActionsMenu(false);
    setShowStylePopover(false);
  };

  const renderLassoPreview = () => {
    if (lassoPoints.length < 2) return null;

    if (toolState.lassoMode === 'rectangle') {
      const b = computePointsBBox(lassoPoints, 0);
      return (
        <rect
          x={b.minX * zoom}
          y={b.minY * zoom}
          width={Math.max(2, (b.maxX - b.minX) * zoom)}
          height={Math.max(2, (b.maxY - b.minY) * zoom)}
          fill="rgba(0, 136, 255, 0.08)"
          stroke="#0088ff"
          strokeWidth="2"
          strokeDasharray="6 5"
          rx="3"
        />
      );
    }

    const d =
      lassoPoints
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x * zoom} ${p.y * zoom}`)
        .join(' ') + ' Z';

    return (
      <path
        d={d}
        fill="rgba(0, 136, 255, 0.08)"
        stroke="#0088ff"
        strokeWidth="2"
        strokeDasharray="6 5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  };

  const selectedStrokeObjects =
    selectedStrokeIds.length > 0
      ? strokes.filter((s) => selectedStrokeIds.includes(s.id))
      : [];
  const firstSelectedStroke = selectedStrokeObjects[0] || null;
  const allSelectedAreHighlighters =
    selectedStrokeObjects.length > 0 &&
    selectedStrokeObjects.every((s) => s.tool === 'highlighter');
  const thicknessPresetsMm = allSelectedAreHighlighters
    ? HIGHLIGHTER_THICKNESS_PRESETS_MM
    : PEN_THICKNESS_PRESETS_MM;

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={(e) => {
        if (activePointerIdRef.current === e.pointerId) {
          handlePointerUp(e);
        }
      }}
      className={`absolute inset-0 rounded-sm ${
        isActive ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'
      }`}
      style={{ touchAction: 'none', zIndex: isActive ? 30 : 10 }}
    >
      {/* Lienzo GPU temporal para transformar trazos/imagenes/textos durante pointermove sin mutar estado */}
      <canvas
        ref={transformCanvasRef}
        className="absolute pointer-events-none will-change-transform z-10"
        style={{ display: isTransformingGpu ? 'block' : 'none' }}
      />

      {/* 1. Capa SVG para el Trazado del Lazo en Curso */}
      {isActive && lassoPoints.length >= 2 && (
        <svg className="absolute inset-0 w-full h-full pointer-events-none">
          {renderLassoPreview()}
        </svg>
      )}

      {/* Botón rápido para pegar cuando hay elementos en el portapapeles y no hay selección activa */}
      {isActive && !hasSelection && hasClipboard && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-3 right-3 z-20"
        >
          <button
            type="button"
            onClick={() => handlePasteSelection()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] text-xs font-medium shadow-xl border border-[var(--gf-border-strong)] hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
            title="Pegar elementos copiados en la zona visible"
          >
            <ClipboardPaste className="w-3.5 h-3.5 text-[var(--gf-accent)]" />
            <span>Pegar</span>
          </button>
        </div>
      )}

      {/* 2. Caja de Selección Interactiva */}
      {isActive && hasSelection && selectionBBox && (() => {
        const isNarrowViewport =
          typeof window !== 'undefined' && window.innerWidth < 540;
        const barPos = clampFloatingBarToVisibleZone(
          ((selectionBBox.minX + selectionBBox.maxX) / 2) * zoom,
          selectionBBox.minY * zoom - 54,
          zoom,
          isNarrowViewport ? 140 : 270,
          40
        );
        const cornerBtnLeft = Math.min(
          pageW * zoom - 36,
          Math.max(6, selectionBBox.maxX * zoom + 14)
        );
        const cornerBtnTop = Math.min(
          pageH * zoom - 36,
          Math.max(6, selectionBBox.minY * zoom - 14)
        );
        return (
        <>
          {/* Botón compacto de 3 puntos en la esquina de la selección para desplegar opciones */}
          {!isTransformingGpu && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() =>
                setShowActionsMenu((prev) => {
                  const next = !prev;
                  if (!next) setShowStylePopover(false);
                  return next;
                })
              }
              className={`absolute z-30 w-7 h-7 rounded-full flex items-center justify-center shadow-lg border transition cursor-pointer ${
                showActionsMenu
                  ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] border-[var(--gf-accent-border)]'
                  : 'bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] border-[var(--gf-border-strong)] hover:bg-[var(--gf-surface-hover)]'
              }`}
              style={{
                left: cornerBtnLeft,
                top: cornerBtnTop,
              }}
              title="Opciones de selección"
              aria-label="Opciones de selección"
              aria-expanded={showActionsMenu}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
          )}

          {/* Barra Contextual Flotante desplegable al tocar el botón de 3 puntos */}
          {!isTransformingGpu && showActionsMenu && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute -translate-x-1/2 flex flex-col items-center gap-1.5 z-30 bn-popover-in"
              style={{
                left: barPos.left,
                top: barPos.top,
              }}
            >
              <div className="flex items-center flex-wrap justify-center gap-0.5 sm:gap-1 max-w-[calc(100vw-24px)] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] px-2 py-1 rounded-full shadow-2xl border border-[var(--gf-border-strong)] text-xs whitespace-nowrap">
                {selectedImageIds.length === 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowActionsMenu(false);
                      setShowStylePopover(false);
                      window.dispatchEvent(
                        new CustomEvent('tintel:open-image-crop', {
                          detail: { imageId: selectedImageIds[0] },
                        })
                      );
                    }}
                    className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                    title="Recortar imagen"
                    aria-label="Recortar imagen"
                  >
                    <Crop className="w-3.5 h-3.5 text-amber-400" />
                    <span className="max-[540px]:hidden">Recortar</span>
                  </button>
                )}

                {selectedStrokeIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowStylePopover((v) => !v)}
                    className={`flex items-center gap-1 px-2 py-1 rounded-full transition cursor-pointer ${
                      showStylePopover ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)]' : 'hover:bg-[var(--gf-surface-hover)]'
                    }`}
                    title="Cambiar color y grosor de trazos seleccionados"
                    aria-label="Cambiar color y grosor"
                  >
                    <Palette className={`w-3.5 h-3.5 ${showStylePopover ? '' : 'text-pink-400'}`} />
                    <span className="max-[540px]:hidden">Color</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setShowActionsMenu(false);
                    setShowStylePopover(false);
                    handleCutSelection();
                  }}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Cortar (Ctrl+X)"
                  aria-label="Cortar selección"
                >
                  <Scissors className="w-3.5 h-3.5 text-orange-400" />
                  <span className="max-[540px]:hidden">Cortar</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowActionsMenu(false);
                    setShowStylePopover(false);
                    handleCopySelection();
                  }}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Copiar (Ctrl+C)"
                  aria-label="Copiar selección"
                >
                  <Copy className="w-3.5 h-3.5 text-[var(--gf-accent)]" />
                  <span className="max-[540px]:hidden">Copiar</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowActionsMenu(false);
                    setShowStylePopover(false);
                    handleDuplicateSelection();
                  }}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Duplicar selección"
                  aria-label="Duplicar selección"
                >
                  <CopyPlus className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="max-[540px]:hidden">Duplicar</span>
                </button>

                <button
                  type="button"
                  onClick={async () => {
                    if (!selectionBBox) return;
                    const strokeSet = new Set(selectedStrokeIds);
                    const imgSet = new Set(selectedImageIds);
                    const txtSet = new Set(selectedTextIds);
                    const ox = selectionBBox.minX;
                    const oy = selectionBBox.minY;
                    const normStrokes = (page.strokes || [])
                      .filter((s) => strokeSet.has(s.id))
                      .map((s) => ({
                        ...s,
                        points: s.points.map((p) => ({ ...p, x: p.x - ox, y: p.y - oy })),
                        shapePoints: s.shapePoints?.map((p) => ({ x: p.x - ox, y: p.y - oy })),
                        bbox: {
                          minX: s.bbox.minX - ox,
                          minY: s.bbox.minY - oy,
                          maxX: s.bbox.maxX - ox,
                          maxY: s.bbox.maxY - oy,
                        },
                      }));
                    const normImages = (page.images || [])
                      .filter((i) => imgSet.has(i.id))
                      .map((i) => ({ ...i, x: i.x - ox, y: i.y - oy }));
                    const normText = (page.textBoxes || [])
                      .filter((t) => txtSet.has(t.id))
                      .map((t) => ({ ...t, x: t.x - ox, y: t.y - oy }));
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
                        width: Math.max(24, selectionBBox.maxX - selectionBBox.minX),
                        height: Math.max(24, selectionBBox.maxY - selectionBBox.minY),
                        strokes: normStrokes,
                        images: normImages,
                        textBoxes: normText,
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
                    setSelectedStrokeIds([]);
                    setSelectedImageIds([]);
                    setSelectedTextIds([]);
                  }}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Guardar selección en colección de Elementos reutilizables"
                  aria-label="Guardar como elemento"
                >
                  <BookmarkPlus className="w-3.5 h-3.5 text-[var(--gf-accent)]" />
                  <span className="max-[540px]:hidden">Elemento</span>
                </button>

                <div className="w-[1px] h-3.5 bg-[var(--gf-border)] mx-0.5 max-[540px]:hidden" />

                <button
                  type="button"
                  onClick={() => handleLayerOrderSelection('front')}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Traer al frente"
                  aria-label="Traer al frente"
                >
                  <ArrowUpToLine className="w-3.5 h-3.5 text-violet-400" />
                  <span className="max-[540px]:hidden">Al frente</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleLayerOrderSelection('back')}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Enviar al fondo"
                  aria-label="Enviar al fondo"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5 text-amber-400" />
                  <span className="max-[540px]:hidden">Al fondo</span>
                </button>

                <div className="w-[1px] h-3.5 bg-[var(--gf-border)] mx-0.5 max-[540px]:hidden" />

                <button
                  type="button"
                  onClick={handleDeleteSelection}
                  className="flex items-center gap-1 px-2 py-1 rounded-full hover:bg-rose-500/20 text-rose-400 transition cursor-pointer"
                  title="Eliminar (Supr)"
                  aria-label="Eliminar selección"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span className="max-[540px]:hidden">Eliminar</span>
                </button>
              </div>

              {/* Popover de cambio de color y grosor de trazos seleccionados */}
              {showStylePopover && selectedStrokeIds.length > 0 && (
                <div className="bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-3 shadow-2xl border border-[var(--gf-border-strong)] w-[256px] space-y-2.5 bn-popover-in">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--gf-text-muted)]">
                      Color del trazo
                    </span>
                    <input
                      type="color"
                      value={firstSelectedStroke?.color || '#000000'}
                      onChange={(e) => {
                        const skipHistory = colorUndoCapturedRef.current;
                        if (!skipHistory) {
                          colorUndoCapturedRef.current = true;
                        }
                        handleRestyleSelectedStrokes({ color: e.target.value }, { skipHistory });
                      }}
                      onBlur={() => {
                        colorUndoCapturedRef.current = false;
                      }}
                      className="w-6 h-6 rounded cursor-pointer bg-transparent border-0"
                      title="Elegir color personalizado"
                    />
                  </div>
                  <div className="grid grid-cols-5 gap-2">
                    {STYLE_COLOR_SWATCHES.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => handleRestyleSelectedStrokes({ color: hex })}
                        className={`w-7 h-7 rounded-full border border-[var(--gf-border-strong)] transition hover:scale-110 cursor-pointer ${
                          firstSelectedStroke?.color?.toLowerCase() === hex.toLowerCase()
                            ? 'ring-2 ring-[var(--gf-accent)]'
                            : ''
                        }`}
                        style={{ backgroundColor: hex }}
                        title={`Cambiar a ${hex}`}
                      />
                    ))}
                  </div>

                  <div className="border-t border-[var(--gf-border)] pt-2 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--gf-text-muted)]">
                      <span>Grosor</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleRestyleSelectedStrokes({ sizeMultiplier: 0.8 })}
                          className="px-2 py-0.5 rounded-md bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] text-[var(--gf-text)] text-xs font-semibold cursor-pointer"
                          title="Reducir grosor un 20%"
                        >
                          -
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRestyleSelectedStrokes({ sizeMultiplier: 1.25 })}
                          className="px-2 py-0.5 rounded-md bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] text-[var(--gf-text)] text-xs font-semibold cursor-pointer"
                          title="Aumentar grosor un 25%"
                        >
                          +
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {thicknessPresetsMm.map((mm) => (
                        <button
                          key={mm}
                          type="button"
                          onClick={() => handleRestyleSelectedStrokes({ sizeMm: mm })}
                          className="py-1 rounded-lg bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text)] text-[10px] font-medium tabular-nums transition cursor-pointer"
                          title={`Fijar grosor a ${mm.toFixed(2)} mm`}
                        >
                          {allSelectedAreHighlighters ? mm.toFixed(1) : mm.toFixed(2)}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Marco Azul de Selección con Tiradores Tactiles de 40x40 px */}
          <div
            ref={selectionFrameRef}
            onPointerDown={(e) => startTransformDrag(e, 'move')}
            className="absolute border-[2px] border-[#0088ff] cursor-move z-20 will-change-transform"
            style={{
              left: selectionBBox.minX * zoom,
              top: selectionBBox.minY * zoom,
              width: Math.max(12, (selectionBBox.maxX - selectionBBox.minX) * zoom),
              height: Math.max(12, (selectionBBox.maxY - selectionBBox.minY) * zoom),
              transformOrigin: 'center center',
            }}
          >
            {/* 4 Esquinas con area tactil 40x40 px */}
            <div
              onPointerDown={(e) => startTransformDrag(e, 'nw')}
              className="absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center cursor-nwse-resize"
              title="Cambiar tamaño"
            >
              <span className="w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[2px] shadow-sm pointer-events-none" />
            </div>
            <div
              onPointerDown={(e) => startTransformDrag(e, 'ne')}
              className="absolute right-0 top-0 translate-x-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center cursor-nesw-resize"
              title="Cambiar tamaño"
            >
              <span className="w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[2px] shadow-sm pointer-events-none" />
            </div>
            <div
              onPointerDown={(e) => startTransformDrag(e, 'sw')}
              className="absolute left-0 bottom-0 -translate-x-1/2 translate-y-1/2 w-10 h-10 flex items-center justify-center cursor-nesw-resize"
              title="Cambiar tamaño"
            >
              <span className="w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[2px] shadow-sm pointer-events-none" />
            </div>
            <div
              onPointerDown={(e) => startTransformDrag(e, 'se')}
              className="absolute right-0 bottom-0 translate-x-1/2 translate-y-1/2 w-10 h-10 flex items-center justify-center cursor-nwse-resize"
              title="Cambiar tamaño"
            >
              <span className="w-3.5 h-3.5 bg-white border-[2px] border-[#0088ff] rounded-[2px] shadow-sm pointer-events-none" />
            </div>

            {/* 2 Píldoras Verticales Laterales Azules con area tactil 40x40 px */}
            <div
              onPointerDown={(e) => startTransformDrag(e, 'w')}
              className="absolute left-0 top-1/2 -translate-x-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center cursor-ew-resize"
              title="Ajustar ancho"
            >
              <span className="w-2.5 h-6 rounded-full bg-[#0088ff] shadow-sm pointer-events-none" />
            </div>
            <div
              onPointerDown={(e) => startTransformDrag(e, 'e')}
              className="absolute right-0 top-1/2 translate-x-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center cursor-ew-resize"
              title="Ajustar ancho"
            >
              <span className="w-2.5 h-6 rounded-full bg-[#0088ff] shadow-sm pointer-events-none" />
            </div>

            {/* Botón Circular Inferior de Rotación con area tactil 40x40 px */}
            <div
              onPointerDown={(e) => startTransformDrag(e, 'rotate')}
              className="absolute left-1/2 -translate-x-1/2 -bottom-12 w-10 h-10 flex items-center justify-center cursor-grab active:cursor-grabbing"
              title="Arrastra para rotar lo seleccionado (mantén Shift para múltiplos de 15°)"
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
  );
};
