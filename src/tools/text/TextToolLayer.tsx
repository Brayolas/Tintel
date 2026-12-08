import React, { useEffect, useRef, useState } from 'react';
import { Check, CopyPlus, Pencil, Trash2 } from 'lucide-react';
import type { NotebookPage, PageTextBox } from '../../types/tintel';
import type { ActiveToolId } from '../types';
import { resolvePageDimensions } from '../../utils/pageSizes';
import { clampFloatingBarToVisibleZone } from '../../utils/viewportCoords';
import {
  getTransientHiddenElements,
  subscribeTransientHiddenElements,
} from '../../utils/transientLayerBridge';
import { setSelectionClipboard } from '../selection/selectionTypes';
import {
  loadTextToolStyle,
  notifyActiveTextBox,
  saveTextToolStyle,
  subscribeTextToolStyle,
  TEXT_APPLY_FORMAT_EVENT,
  TEXT_TOGGLE_BULLETS_EVENT,
  type TextApplyFormatDetail,
  type TextToolDefaultStyle,
} from './textTypes';

export interface TextToolLayerProps {
  page: NotebookPage;
  activeToolId: ActiveToolId;
  zoom: number;
  onCommitPageUpdate: (
    patch: Partial<NotebookPage>,
    actionLabel?: string,
    skipHistory?: boolean,
    targetPageId?: string
  ) => void;
}

type DragMode = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'w' | 'e';

export const TextToolLayer: React.FC<TextToolLayerProps> = ({
  page,
  activeToolId,
  zoom,
  onCommitPageUpdate,
}) => {
  const isTextToolActive = activeToolId === 'text';
  const canInteractWithObjects = activeToolId === 'text' || activeToolId === null;

  const [defaultStyle, setDefaultStyle] = useState<TextToolDefaultStyle>(() =>
    loadTextToolStyle()
  );
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [selectedTextId, setSelectedTextId] = useState<string | null>(null);
  const [keyboardInsetPx, setKeyboardInsetPx] = useState(0);
  const [hiddenVersion, setHiddenVersion] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const textUndoCapturedForIdRef = useRef<string | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const tapEditCandidateRef = useRef<{
    id: string;
    wasAlreadySelected: boolean;
    clientX: number;
    clientY: number;
    moved: boolean;
  } | null>(null);

  const pageRef = useRef(page);
  pageRef.current = page;
  const { width: pageW, height: pageH } = resolvePageDimensions(page);
  const latestBoxesByPageRef = useRef<Map<string, PageTextBox[]>>(new Map());
  latestBoxesByPageRef.current.set(page.id, page.textBoxes || []);
  const editingTextIdRef = useRef(editingTextId);
  editingTextIdRef.current = editingTextId;
  const onCommitPageUpdateRef = useRef(onCommitPageUpdate);
  onCommitPageUpdateRef.current = onCommitPageUpdate;

  useEffect(() => {
    textUndoCapturedForIdRef.current = null;
  }, [editingTextId]);

  // Ocultar temporalmente cuadros de texto transformados en el canvas GPU de Seleccion
  useEffect(() => {
    return subscribeTransientHiddenElements((state) => {
      if (!state || state.pageId === pageRef.current.id) {
        setHiddenVersion((v) => v + 1);
      }
    });
  }, []);

  // Compensar teclado virtual movil mediante window.visualViewport
  useEffect(() => {
    if (!editingTextId || typeof window === 'undefined' || !window.visualViewport) {
      setKeyboardInsetPx(0);
      return;
    }
    const vv = window.visualViewport;
    const syncViewport = () => {
      const inset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      setKeyboardInsetPx(inset);
      if (inset > 80 && textareaRef.current) {
        try {
          textareaRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
        } catch {}
      }
    };
    syncViewport();
    vv.addEventListener('resize', syncViewport);
    vv.addEventListener('scroll', syncViewport);
    return () => {
      vv.removeEventListener('resize', syncViewport);
      vv.removeEventListener('scroll', syncViewport);
      setKeyboardInsetPx(0);
    };
  }, [editingTextId]);
  const pendingDragPatchRef = useRef<{
    pageId: string;
    textBoxes: PageTextBox[];
    skipHistory: boolean;
  } | null>(null);

  const cancelPendingTextDragRaf = () => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    pendingDragPatchRef.current = null;
  };

  const flushPendingTextDrag = () => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    const pending = pendingDragPatchRef.current;
    if (pending) {
      pendingDragPatchRef.current = null;
      onCommitPageUpdate(
        { textBoxes: pending.textBoxes },
        'Modificar objeto de texto',
        pending.skipHistory,
        pending.pageId
      );
    }
  };

  const dragRef = useRef<{
    pageId: string;
    textId: string;
    mode: DragMode;
    startX: number;
    startY: number;
    initialBox: PageTextBox;
    hasRecordedHistory: boolean;
  } | null>(null);

  const textBoxes = page.textBoxes || [];

  useEffect(() => {
    return subscribeTextToolStyle((next) => setDefaultStyle(next));
  }, []);

  // Limpiar siempre selección/edición, eliminar cajas vacias en la pagina saliente y cancelar rAF al cambiar de página o desmontar
  useEffect(() => {
    const boundPageId = page.id;
    cancelPendingTextDragRaf();
    dragRef.current = null;
    tapEditCandidateRef.current = null;
    setEditingTextId(null);
    setSelectedTextId(null);
    return () => {
      cancelPendingTextDragRaf();
      const outgoingEditId = editingTextIdRef.current;
      const outgoingBoxes = latestBoxesByPageRef.current.get(boundPageId);
      latestBoxesByPageRef.current.delete(boundPageId);
      if (outgoingEditId && outgoingBoxes) {
        const target = outgoingBoxes.find((t) => t.id === outgoingEditId);
        if (target && (!target.text || target.text.trim().length === 0)) {
          onCommitPageUpdateRef.current(
            { textBoxes: outgoingBoxes.filter((t) => t.id !== outgoingEditId) },
            'Descartar cuadro de texto vacío',
            true,
            boundPageId
          );
        }
      }
    };
  }, [page.id]);

  // Limpiar selección/edición al activar otra herramienta distinta (ej. pluma o borrador)
  useEffect(() => {
    if (!canInteractWithObjects) {
      finishEditingIfNeeded();
      setSelectedTextId(null);
    }
  }, [canInteractWithObjects]);

  // Permitir deseleccionar o salir de edición al hacer clic fuera del cuadro incluso con activeToolId === null
  useEffect(() => {
    if ((!editingTextId && !selectedTextId) || isTextToolActive) return;
    const handleOutsidePointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[data-textbox-ui="true"]')) return;
      if (editingTextId) {
        finishEditingIfNeeded(false);
      }
      setSelectedTextId(null);
    };
    window.addEventListener('pointerdown', handleOutsidePointerDown);
    return () => window.removeEventListener('pointerdown', handleOutsidePointerDown);
  }, [editingTextId, selectedTextId, isTextToolActive]);

  // Enfocar automáticamente el textarea cuando se entra en modo edición
  useEffect(() => {
    if (editingTextId && textareaRef.current) {
      const el = textareaRef.current;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    }
  }, [editingTextId]);

  // Permitir copiar (Ctrl+C), cortar (Ctrl+X) y eliminar (Delete/Backspace) un cuadro de texto seleccionado como objeto
  useEffect(() => {
    if (!selectedTextId || editingTextId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const selectedBox = textBoxes.find((tb) => tb.id === selectedTextId);
      if (!selectedBox) return;

      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'c' || e.key.toLowerCase() === 'x')) {
        e.preventDefault();
        const isCut = e.key.toLowerCase() === 'x';
        const w = selectedBox.width || 160;
        const h = selectedBox.height || 64;
        setSelectionClipboard({
          strokes: [],
          images: [],
          textBoxes: [{ ...selectedBox }],
          centerX: selectedBox.x + w / 2,
          centerY: selectedBox.y + h / 2,
        });
        try {
          navigator.clipboard?.writeText('__TINTEL_INTERNAL_SELECTION__').catch(() => {});
        } catch {}

        if (isCut) {
          const nextBoxes = textBoxes.filter((tb) => tb.id !== selectedTextId);
          setSelectedTextId(null);
          onCommitPageUpdate({ textBoxes: nextBoxes }, 'Cortar cuadro de texto', false, page.id);
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const nextBoxes = textBoxes.filter((tb) => tb.id !== selectedTextId);
        setSelectedTextId(null);
        onCommitPageUpdate({ textBoxes: nextBoxes }, 'Eliminar cuadro de texto', false, page.id);
      } else if (e.key === 'Escape') {
        setSelectedTextId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedTextId, editingTextId, textBoxes, onCommitPageUpdate, page.id]);

  const getLocalCoords = (e: { clientX: number; clientY: number }) => {
    const el = containerRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (pageW / rect.width),
      y: (e.clientY - rect.top) * (pageH / rect.height),
    };
  };

  // Finalizar la edición actual: si el cuadro está vacío lo elimina; si tiene texto lo conserva
  const finishEditingIfNeeded = (transitionToSelected = false) => {
    if (!editingTextId) return;
    const currentBoxes = page.textBoxes || [];
    const target = currentBoxes.find((t) => t.id === editingTextId);
    const finishedId = editingTextId;
    setEditingTextId(null);

    if (!target) return;
    if (!target.text || target.text.trim().length === 0) {
      const filtered = currentBoxes.filter((t) => t.id !== finishedId);
      onCommitPageUpdate({ textBoxes: filtered }, 'Descartar cuadro de texto vacío', true, page.id);
      setSelectedTextId(null);
    } else if (transitionToSelected) {
      setSelectedTextId(finishedId);
    }
  };

  const updateTextBox = (
    id: string,
    patch: Partial<PageTextBox>,
    label = 'Editar texto',
    skipHistory = false
  ) => {
    const next = (page.textBoxes || []).map((tb) =>
      tb.id === id ? { ...tb, ...patch } : tb
    );
    onCommitPageUpdate({ textBoxes: next }, label, skipHistory, page.id);

    // Actualizar estilo por defecto únicamente cuando cambia alguna propiedad de formato (no en cada tecla)
    const hasStyleChange =
      patch.fontSize !== undefined ||
      patch.fontFamily !== undefined ||
      patch.color !== undefined ||
      patch.bold !== undefined ||
      patch.italic !== undefined ||
      patch.underline !== undefined ||
      patch.alignment !== undefined;

    if (hasStyleChange) {
      const updated = next.find((tb) => tb.id === id);
      if (updated) {
        saveTextToolStyle({
          fontSize: updated.fontSize,
          fontFamily: updated.fontFamily,
          color: updated.color,
          bold: Boolean(updated.bold),
          italic: Boolean(updated.italic),
          underline: Boolean(updated.underline),
          alignment: updated.alignment || 'left',
        });
      }
    }
  };

  // Al hacer clic en el lienzo con la herramienta Texto activa
  const handleContainerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;

    // Si estaba editando un cuadro de texto y hace clic fuera de él, finalizar edición y dejarlo seleccionable
    if (editingTextId) {
      finishEditingIfNeeded(true);
      return;
    }

    // Si había un cuadro seleccionado como objeto y hace clic en el fondo vacío, deseleccionarlo
    if (selectedTextId) {
      setSelectedTextId(null);
      return;
    }

    // Si la herramienta Texto está activa, crear un nuevo cuadro de escritura donde hizo clic (Imagen 2)
    if (!isTextToolActive) return;

    const pt = getLocalCoords(e);
    const defaultWidth = 110;
    const defaultHeight = 92;
    const clampedX = Math.max(20, Math.min(pageW - defaultWidth - 20, Math.round(pt.x - 16)));
    const clampedY = Math.max(20, Math.min(pageH - defaultHeight - 20, Math.round(pt.y - 24)));

    const newBox: PageTextBox = {
      id: `txt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      x: clampedX,
      y: clampedY,
      width: defaultWidth,
      height: defaultHeight,
      text: '',
      fontSize: defaultStyle.fontSize || 24,
      fontFamily: defaultStyle.fontFamily || 'Inter, system-ui, sans-serif',
      color: defaultStyle.color || '#000000',
      bold: defaultStyle.bold,
      italic: defaultStyle.italic,
      underline: defaultStyle.underline,
      alignment: defaultStyle.alignment || 'left',
      createdAt: Date.now(),
    };

    const nextBoxes = [...(page.textBoxes || []), newBox];
    onCommitPageUpdate({ textBoxes: nextBoxes }, 'Crear cuadro de texto', false, page.id);
    setEditingTextId(newBox.id);
    setSelectedTextId(null);
  };

  // Iniciar arrastre o redimensionado de un cuadro de texto (como objeto/imagen)
  const startObjectDrag = (
    e: React.PointerEvent,
    tb: PageTextBox,
    mode: DragMode
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    containerRef.current?.setPointerCapture(e.pointerId);
    const pt = getLocalCoords(e);
    setSelectedTextId(tb.id);
    dragRef.current = {
      pageId: page.id,
      textId: tb.id,
      mode,
      startX: pt.x,
      startY: pt.y,
      initialBox: { ...tb },
      hasRecordedHistory: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (tapEditCandidateRef.current && !tapEditCandidateRef.current.moved) {
      const dist = Math.hypot(
        e.clientX - tapEditCandidateRef.current.clientX,
        e.clientY - tapEditCandidateRef.current.clientY
      );
      if (dist > 6) {
        tapEditCandidateRef.current.moved = true;
      }
    }
    if (!dragRef.current) return;
    const drag = dragRef.current;
    const pt = getLocalCoords(e);
    const dx = pt.x - drag.startX;
    const dy = pt.y - drag.startY;
    const init = drag.initialBox;
    const initW = Math.max(60, init.width || 110);
    const initH = Math.max(48, init.height || 80);

    let nextX = init.x;
    let nextY = init.y;
    let nextW = initW;
    let nextH = initH;
    let nextFontSize = init.fontSize;
    let nextManualWidth = init.manualWidth;

    if (drag.mode === 'move') {
      nextX = Math.max(4, Math.min(pageW - initW - 4, Math.round(init.x + dx)));
      nextY = Math.max(4, Math.min(pageH - initH - 4, Math.round(init.y + dy)));
    } else if (drag.mode === 'e') {
      nextW = Math.max(64, Math.round(initW + dx));
      nextManualWidth = true;
    } else if (drag.mode === 'w') {
      const candidateW = Math.max(64, Math.round(initW - dx));
      nextX = Math.round(init.x + (initW - candidateW));
      nextW = candidateW;
      nextManualWidth = true;
    } else {
      // Redimensionado desde las 4 esquinas: escala proporcionalmente el objeto y su fuente
      if (drag.mode.includes('e')) {
        nextW = Math.max(64, Math.round(initW + dx));
      }
      if (drag.mode.includes('w')) {
        const candidateW = Math.max(64, Math.round(initW - dx));
        nextX = Math.round(init.x + (initW - candidateW));
        nextW = candidateW;
      }
      if (drag.mode.includes('s')) {
        nextH = Math.max(44, Math.round(initH + dy));
      }
      if (drag.mode.includes('n')) {
        const candidateH = Math.max(44, Math.round(initH - dy));
        nextY = Math.round(init.y + (initH - candidateH));
        nextH = candidateH;
      }
      nextManualWidth = true;
      const scaleRatio = ((nextW / initW) + (nextH / initH)) / 2;
      nextFontSize = Math.max(10, Math.min(96, Math.round(init.fontSize * scaleRatio)));
    }

    const skipHistory = drag.hasRecordedHistory;
    drag.hasRecordedHistory = true;

    const nextBoxes = (page.textBoxes || []).map((tb) =>
      tb.id === drag.textId
        ? {
            ...tb,
            x: nextX,
            y: nextY,
            width: nextW,
            height: nextH,
            manualWidth: nextManualWidth,
            fontSize: nextFontSize,
          }
        : tb
    );
    pendingDragPatchRef.current = { pageId: drag.pageId, textBoxes: nextBoxes, skipHistory };
    if (dragRafRef.current === null) {
      dragRafRef.current = window.requestAnimationFrame(() => {
        dragRafRef.current = null;
        const pending = pendingDragPatchRef.current;
        if (pending) {
          pendingDragPatchRef.current = null;
          onCommitPageUpdate(
            { textBoxes: pending.textBoxes },
            'Modificar objeto de texto',
            pending.skipHistory,
            pending.pageId
          );
        }
      });
    }
  };

  const handlePointerUp = () => {
    flushPendingTextDrag();
    const tap = tapEditCandidateRef.current;
    tapEditCandidateRef.current = null;
    const wasMoveMode = dragRef.current?.mode === 'move';
    dragRef.current = null;

    // Toque simple sobre una caja ya seleccionada abre edicion directamente (ideal en pantallas tactiles)
    if (tap && tap.wasAlreadySelected && !tap.moved && wasMoveMode && canInteractWithObjects) {
      setSelectedTextId(null);
      setEditingTextId(tap.id);
    }
  };

  const handleDuplicateTextBox = (tb: PageTextBox) => {
    const dup: PageTextBox = {
      ...tb,
      id: `txt_dup_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      x: Math.min(pageW - (tb.width || 110) - 16, tb.x + 24),
      y: Math.min(pageH - (tb.height || 80) - 16, tb.y + 24),
      createdAt: Date.now(),
    };
    const nextBoxes = [...(page.textBoxes || []), dup];
    onCommitPageUpdate({ textBoxes: nextBoxes }, 'Duplicar cuadro de texto', false, page.id);
    setSelectedTextId(dup.id);
  };

  const handleDeleteTextBox = (id: string) => {
    const nextBoxes = (page.textBoxes || []).filter((t) => t.id !== id);
    setSelectedTextId(null);
    setEditingTextId(null);
    onCommitPageUpdate({ textBoxes: nextBoxes }, 'Eliminar cuadro de texto', false, page.id);
  };

  // Alternar lista con viñetas (• ) en cada línea del cuadro activo
  const handleToggleBulletList = (tb: PageTextBox) => {
    const rawLines = (tb.text || '').split('\n');
    const allBulleted =
      rawLines.length > 0 && rawLines.every((l) => l.startsWith('• '));

    const nextLines = rawLines.map((l) => {
      if (allBulleted) {
        return l.replace(/^•\s?/, '');
      }
      return l.startsWith('• ') ? l : `• ${l}`;
    });

    updateTextBox(tb.id, { text: nextLines.join('\n') }, 'Lista con viñetas');
  };

  const activeFormatBox =
    (editingTextId ? textBoxes.find((t) => t.id === editingTextId) : null) ||
    (selectedTextId ? textBoxes.find((t) => t.id === selectedTextId) : null) ||
    null;

  const activeFormatBoxRef = useRef(activeFormatBox);
  activeFormatBoxRef.current = activeFormatBox;
  const updateTextBoxRef = useRef(updateTextBox);
  updateTextBoxRef.current = updateTextBox;
  const handleToggleBulletListRef = useRef(handleToggleBulletList);
  handleToggleBulletListRef.current = handleToggleBulletList;

  useEffect(() => {
    if (!activeFormatBox) {
      notifyActiveTextBox(null);
      return;
    }
    notifyActiveTextBox({
      id: activeFormatBox.id,
      style: {
        fontSize: activeFormatBox.fontSize,
        fontFamily: activeFormatBox.fontFamily,
        color: activeFormatBox.color,
        bold: Boolean(activeFormatBox.bold),
        italic: Boolean(activeFormatBox.italic),
        underline: Boolean(activeFormatBox.underline),
        alignment: activeFormatBox.alignment || 'left',
      },
    });
  }, [
    activeFormatBox?.id,
    activeFormatBox?.fontSize,
    activeFormatBox?.fontFamily,
    activeFormatBox?.color,
    activeFormatBox?.bold,
    activeFormatBox?.italic,
    activeFormatBox?.underline,
    activeFormatBox?.alignment,
  ]);

  useEffect(() => {
    return () => notifyActiveTextBox(null);
  }, []);

  useEffect(() => {
    const handleApplyFormat = (e: Event) => {
      const targetBox = activeFormatBoxRef.current;
      if (!targetBox) return;
      const detail = (e as CustomEvent<TextApplyFormatDetail>).detail;
      if (!detail?.patch) return;
      updateTextBoxRef.current(
        targetBox.id,
        detail.patch,
        detail.actionLabel || 'Formato de texto',
        Boolean(detail.skipHistory)
      );
    };
    const handleToggleBullets = () => {
      const targetBox = activeFormatBoxRef.current;
      if (!targetBox) return;
      handleToggleBulletListRef.current(targetBox);
    };
    window.addEventListener(TEXT_APPLY_FORMAT_EVENT, handleApplyFormat);
    window.addEventListener(TEXT_TOGGLE_BULLETS_EVENT, handleToggleBullets);
    return () => {
      window.removeEventListener(TEXT_APPLY_FORMAT_EVENT, handleApplyFormat);
      window.removeEventListener(TEXT_TOGGLE_BULLETS_EVENT, handleToggleBullets);
    };
  }, []);

  const transientHidden = getTransientHiddenElements();
  const hiddenTextSet =
    hiddenVersion >= 0 && transientHidden && transientHidden.pageId === page.id
      ? transientHidden.textIds
      : null;

  return (
    <div
      ref={containerRef}
      onPointerDown={handleContainerPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={handlePointerUp}
      className={`absolute inset-0 ${
        isTextToolActive
          ? 'pointer-events-auto cursor-text'
          : 'pointer-events-none'
      }`}
      style={{ zIndex: isTextToolActive || editingTextId || selectedTextId ? 24 : 12 }}
    >
      {/* Renderizado de todos los cuadros de texto de la página */}
      {textBoxes.map((tb) => {
        const isEditing = tb.id === editingTextId;
        const isSelected = tb.id === selectedTextId && !isEditing;
        const isHiddenByGpuTransform = Boolean(hiddenTextSet && hiddenTextSet.has(tb.id));
        const boxW = Math.max(88, tb.width || 110);
        const boxH = Math.max(76, tb.height || 86);

        return (
          <div
            key={tb.id}
            data-textbox-ui="true"
            onPointerDown={(e) => {
              if (!canInteractWithObjects || e.button !== 0) return;
              e.stopPropagation();
              if (isEditing) return;

              tapEditCandidateRef.current = {
                id: tb.id,
                wasAlreadySelected: isSelected,
                clientX: e.clientX,
                clientY: e.clientY,
                moved: false,
              };

              if (editingTextId && editingTextId !== tb.id) {
                finishEditingIfNeeded(false);
              }
              startObjectDrag(e, tb, 'move');
            }}
            onDoubleClick={(e) => {
              if (!canInteractWithObjects) return;
              e.stopPropagation();
              tapEditCandidateRef.current = null;
              setSelectedTextId(null);
              setEditingTextId(tb.id);
            }}
            className={`absolute select-none ${
              canInteractWithObjects ? 'pointer-events-auto' : 'pointer-events-none'
            }`}
            style={{
              left: tb.x * zoom,
              top: tb.y * zoom,
              width: boxW * zoom,
              minHeight: boxH * zoom,
              transform: tb.rotation ? `rotate(${tb.rotation}deg)` : undefined,
              transformOrigin: 'center center',
              visibility: isHiddenByGpuTransform ? 'hidden' : 'visible',
              cursor: isEditing ? 'text' : canInteractWithObjects ? 'move' : 'default',
            }}
          >
            {/* 1. Modo Escritura Activa */}
            {isEditing ? (
              <div
                className="w-full h-full border-2 border-[#007aff] bg-transparent flex flex-col"
                style={{ minHeight: boxH * zoom, padding: Math.round(8 * zoom) }}
              >
                <textarea
                  ref={textareaRef}
                  value={tb.text}
                  onChange={(e) => {
                    const val = e.target.value;
                    const lines = val.split('\n');
                    const longestLine = lines.reduce((m, l) => Math.max(m, l.length), 0);
                    // Respetar estrictamente el ancho manual fijado por el usuario al redimensionar la columna
                    const nextWidth = tb.manualWidth
                      ? Math.max(64, tb.width || 110)
                      : Math.max(
                          110,
                          Math.min(
                            pageW - tb.x - 16,
                            Math.max(
                              tb.width || 110,
                              Math.round(longestLine * (tb.fontSize * 0.62) + 28)
                            )
                          )
                        );
                    const charsPerLine = Math.max(
                      4,
                      Math.floor((nextWidth - 20) / Math.max(6, tb.fontSize * 0.6))
                    );
                    const estWrappedLines = lines.reduce(
                      (acc, l) => acc + Math.max(1, Math.ceil(l.length / charsPerLine)),
                      0
                    );
                    const scrollHLogical = Math.round(e.target.scrollHeight / Math.max(0.25, zoom) + 18);
                    const estHeight = Math.max(
                      86,
                      scrollHLogical,
                      Math.round(estWrappedLines * (tb.fontSize * 1.38) + 24)
                    );
                    const shouldSkipHistory = textUndoCapturedForIdRef.current === tb.id;
                    textUndoCapturedForIdRef.current = tb.id;
                    updateTextBox(
                      tb.id,
                      {
                        text: val,
                        width: nextWidth,
                        height: estHeight,
                      },
                      'Escribir texto',
                      shouldSkipHistory
                    );
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      finishEditingIfNeeded(true);
                    }
                  }}
                  className="w-full h-full bg-transparent outline-none resize-none overflow-hidden"
                  style={{
                    fontSize: tb.fontSize * zoom,
                    fontFamily: tb.fontFamily || 'Inter, system-ui, sans-serif',
                    color: tb.color || '#000000',
                    fontWeight: tb.bold ? 700 : 400,
                    fontStyle: tb.italic ? 'italic' : 'normal',
                    textDecoration: tb.underline ? 'underline' : 'none',
                    textAlign: tb.alignment || 'left',
                    lineHeight: 1.32,
                    minHeight: (boxH - 16) * zoom,
                  }}
                />
              </div>
            ) : (
              /* 2. Modo Objeto Renderizado en la Hoja (seleccionable, movible y redimensionable como una imagen) */
              <div
                className={`w-full h-full whitespace-pre-wrap break-words transition-shadow ${
                  isSelected
                    ? 'border-2 border-[#0095ff] shadow-[0_0_0_1px_rgba(0,149,255,0.2)]'
                    : canInteractWithObjects
                    ? 'border border-transparent hover:border-[var(--gf-accent-border)] rounded-xs'
                    : ''
                }`}
                style={{
                  padding: Math.round(8 * zoom),
                  fontSize: tb.fontSize * zoom,
                  fontFamily: tb.fontFamily || 'Inter, system-ui, sans-serif',
                  color: tb.color || '#000000',
                  fontWeight: tb.bold ? 700 : 400,
                  fontStyle: tb.italic ? 'italic' : 'normal',
                  textDecoration: tb.underline ? 'underline' : 'none',
                  textAlign: tb.alignment || 'left',
                  lineHeight: 1.32,
                  minHeight: boxH * zoom,
                }}
              >
                {tb.text}
              </div>
            )}

            {/* 3. Nodos de Redimensionado cuando el Texto está Seleccionado como Objeto / Imagen */}
            {isSelected && (
              <>
                {/* 4 Esquinas Cuadradas Blancas con Borde Azul (Escalan el objeto y el tamaño de letra) */}
                {(
                  [
                    { id: 'nw', cls: 'left-0 top-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize' },
                    { id: 'ne', cls: 'right-0 top-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize' },
                    { id: 'sw', cls: 'left-0 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize' },
                    { id: 'se', cls: 'right-0 bottom-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize' },
                  ] as { id: DragMode; cls: string }[]
                ).map((corner) => (
                  <div
                    key={corner.id}
                    onPointerDown={(e) => startObjectDrag(e, tb, corner.id)}
                    className={`absolute w-3.5 h-3.5 bg-white border-2 border-[#0095ff] rounded-[2px] shadow-sm hover:scale-125 transition-transform ${corner.cls}`}
                    title="Arrastra la esquina para escalar el texto como objeto"
                  />
                ))}

                {/* 2 Nodos Laterales para ajustar el ancho de columna del cuadro de texto */}
                <div
                  onPointerDown={(e) => startObjectDrag(e, tb, 'w')}
                  className="absolute left-0 top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-white border-2 border-[#0095ff] cursor-ew-resize shadow-sm hover:scale-125 transition-transform"
                  title="Ajustar ancho del cuadro"
                />
                <div
                  onPointerDown={(e) => startObjectDrag(e, tb, 'e')}
                  className="absolute right-0 top-1/2 translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-white border-2 border-[#0095ff] cursor-ew-resize shadow-sm hover:scale-125 transition-transform"
                  title="Ajustar ancho del cuadro"
                />
              </>
            )}
          </div>
        );
      })}

      {/* 4. Barra Contextual de Acciones sobre el Cuadro de Texto (estilo cápsula de Selección) */}
      {activeFormatBox && (() => {
        const preferredTop =
          keyboardInsetPx > 80
            ? Math.max(8, activeFormatBox.y * zoom - 52)
            : (activeFormatBox.y + Math.max(76, activeFormatBox.height || 86)) * zoom + 12;
        const formatPos = clampFloatingBarToVisibleZone(
          (activeFormatBox.x + Math.max(88, activeFormatBox.width || 110) / 2) * zoom,
          preferredTop,
          zoom,
          editingTextId ? 185 : 260,
          40
        );
        return (
          <div
            data-textbox-ui="true"
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute -translate-x-1/2 z-40 pointer-events-auto select-none"
            style={{
              left: formatPos.left,
              top: formatPos.top,
            }}
          >
            <div className="flex items-center gap-1 bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] px-2 py-1 rounded-full shadow-2xl border border-[var(--gf-border-strong)] text-xs font-medium whitespace-nowrap">
              {editingTextId ? (
                <>
                  <button
                    type="button"
                    onClick={() => finishEditingIfNeeded(true)}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] font-semibold transition cursor-pointer"
                    title="Finalizar escritura para mover o redimensionar"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Listo</span>
                  </button>
                  <div className="w-[1px] h-4 bg-[var(--gf-border)] mx-0.5" />
                  <button
                    type="button"
                    onClick={() => handleDeleteTextBox(activeFormatBox.id)}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-full hover:bg-rose-500/15 text-rose-400 transition cursor-pointer"
                    title="Eliminar objeto de texto"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Eliminar</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingTextId(activeFormatBox.id);
                      setSelectedTextId(null);
                    }}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                    title="Editar contenido de texto"
                  >
                    <Pencil className="w-3.5 h-3.5 text-sky-400" />
                    <span>Editar</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDuplicateTextBox(activeFormatBox)}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-full hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                    title="Duplicar objeto de texto"
                  >
                    <CopyPlus className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Duplicar</span>
                  </button>
                  <div className="w-[1px] h-4 bg-[var(--gf-border)] mx-0.5" />
                  <button
                    type="button"
                    onClick={() => handleDeleteTextBox(activeFormatBox.id)}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-full hover:bg-rose-500/15 text-rose-400 transition cursor-pointer"
                    title="Eliminar objeto de texto"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Eliminar</span>
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
};
