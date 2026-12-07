import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { InkStroke } from '../../types/tintel';
import type { IndependentToolLayerProps } from '../types';
import { resolvePageDimensions } from '../../utils/pageSizes';
import { setNextStaticDirtyRect, type DirtyRect } from '../../utils/transientLayerBridge';
import { eraseStandardPartial, eraseWholeStrokes } from './eraserEngine';
import {
  loadEraserToolState,
  subscribeEraserToolState,
  type EraserToolState,
} from './eraserTypes';

export const EraserToolLayer: React.FC<IndependentToolLayerProps> = ({
  page,
  isActive,
  zoom,
  stylusOnlyMode = false,
  onCommitPageUpdate,
}) => {
  const [eraserState, setEraserState] = useState<EraserToolState>(() =>
    loadEraserToolState()
  );
  const [clientCursorPos, setClientCursorPos] = useState<{ x: number; y: number } | null>(null);
  const [isPressed, setIsPressed] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const cursorOverlayRef = useRef<HTMLDivElement | null>(null);
  const lastClientPosRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const isErasingRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const lastPenTimeRef = useRef(0);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const hasRecordedHistoryForSwipeRef = useRef(false);
  const hasDeferredErasePersistRef = useRef(false);
  const deferredErasePageIdRef = useRef<string | null>(null);
  const workingStrokesRef = useRef<InkStroke[]>(page.strokes || []);
  const pendingPointsRef = useRef<{ x: number; y: number }[]>([]);
  const eraseRafRef = useRef<number | null>(null);
  const pageIdRef = useRef(page.id);
  pageIdRef.current = page.id;
  const pageDims = resolvePageDimensions(page);
  const pageDimsRef = useRef({ width: pageDims.width, height: pageDims.height });
  pageDimsRef.current = { width: pageDims.width, height: pageDims.height };

  const eraserStateRef = useRef(eraserState);
  eraserStateRef.current = eraserState;

  const onCommitPageUpdateRef = useRef(onCommitPageUpdate);
  onCommitPageUpdateRef.current = onCommitPageUpdate;

  useEffect(() => {
    workingStrokesRef.current = page.strokes || [];
  }, [page.strokes]);

  useEffect(() => {
    return subscribeEraserToolState((next) => setEraserState(next));
  }, []);

  const cancelPendingEraseRaf = useCallback(() => {
    if (eraseRafRef.current !== null) {
      window.cancelAnimationFrame(eraseRafRef.current);
      eraseRafRef.current = null;
    }
    pendingPointsRef.current = [];
  }, []);

  const commitDeferredEraseIfNeeded = useCallback(() => {
    if (!hasDeferredErasePersistRef.current) return;
    hasDeferredErasePersistRef.current = false;
    const targetPageId = deferredErasePageIdRef.current || pageIdRef.current;
    deferredErasePageIdRef.current = null;
    const st = eraserStateRef.current;
    onCommitPageUpdateRef.current(
      { strokes: workingStrokesRef.current },
      st.mode === 'stroke' ? 'Borrar trazo' : 'Borrado estándar',
      true,
      targetPageId,
      { deferPersist: false }
    );
  }, []);

  useEffect(() => {
    commitDeferredEraseIfNeeded();
    cancelPendingEraseRaf();
    isErasingRef.current = false;
    activePointerIdRef.current = null;
    lastPtRef.current = null;
    setIsPressed(false);
    return () => {
      commitDeferredEraseIfNeeded();
      cancelPendingEraseRaf();
    };
  }, [page.id, cancelPendingEraseRaf, commitDeferredEraseIfNeeded]);

  useEffect(() => {
    if (!isActive) {
      commitDeferredEraseIfNeeded();
      cancelPendingEraseRaf();
      setClientCursorPos(null);
      lastClientPosRef.current = null;
      setIsPressed(false);
      isErasingRef.current = false;
      activePointerIdRef.current = null;
      lastPtRef.current = null;
    }
  }, [isActive, cancelPendingEraseRaf, commitDeferredEraseIfNeeded]);

  // Sincronización continua del cursor del borrador con el ratón físico en pantalla
  useEffect(() => {
    if (!isActive) {
      setClientCursorPos(null);
      return;
    }

    const checkAndSyncCursor = () => {
      const el = cursorOverlayRef.current;
      const last = lastClientPosRef.current;
      const container = containerRef.current;
      if (!el || !last || !container) return;

      const rect = container.getBoundingClientRect();
      const isInside =
        last.clientX >= rect.left &&
        last.clientX <= rect.right &&
        last.clientY >= rect.top &&
        last.clientY <= rect.bottom;

      if (isInside) {
        el.style.display = 'block';
        el.style.transform = `translate3d(${last.clientX}px, ${last.clientY}px, 0)`;
      } else {
        el.style.display = 'none';
      }
    };

    let syncRaf: number | null = null;
    const scheduleSync = () => {
      if (syncRaf !== null) window.cancelAnimationFrame(syncRaf);
      syncRaf = window.requestAnimationFrame(() => {
        syncRaf = null;
        checkAndSyncCursor();
      });
    };

    const handleWindowPointerMove = (e: PointerEvent) => {
      lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };
      const el = cursorOverlayRef.current;
      if (!el) return;
      if ((e.buttons & 4) !== 0) {
        el.style.display = 'none';
        return;
      }
      const container = containerRef.current;
      const target = e.target as HTMLElement | null;
      if (
        !container ||
        !target ||
        (!isErasingRef.current &&
          (!container.contains(target) ||
            Boolean(target.closest('button, [role="dialog"]'))))
      ) {
        el.style.display = 'none';
        return;
      }
      el.style.display = 'block';
      el.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
    };

    const handleWindowPointerDown = (e: PointerEvent) => {
      if (e.button === 1 && cursorOverlayRef.current) {
        cursorOverlayRef.current.style.display = 'none';
      }
    };

    const handleWindowPointerUp = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        lastClientPosRef.current = null;
        if (cursorOverlayRef.current) {
          cursorOverlayRef.current.style.display = 'none';
        }
        setClientCursorPos(null);
        return;
      }
      if (e.button === 1) {
        lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };
        scheduleSync();
      }
    };

    window.addEventListener('pointermove', handleWindowPointerMove, { passive: true });
    window.addEventListener('pointerdown', handleWindowPointerDown, { passive: true, capture: true });
    window.addEventListener('pointerup', handleWindowPointerUp, { passive: true, capture: true });
    window.addEventListener('wheel', scheduleSync, { passive: true });
    window.addEventListener('keydown', scheduleSync, { passive: true });

    return () => {
      if (syncRaf !== null) window.cancelAnimationFrame(syncRaf);
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerdown', handleWindowPointerDown, { capture: true });
      window.removeEventListener('pointerup', handleWindowPointerUp, { capture: true });
      window.removeEventListener('wheel', scheduleSync);
      window.removeEventListener('keydown', scheduleSync);
    };
  }, [isActive]);

  // Cancelar borrado incipiente si comienza un gesto multitactil
  useEffect(() => {
    const handleCancelActive = () => {
      if (!isErasingRef.current) return;
      cancelPendingEraseRaf();
      activePointerIdRef.current = null;
      isErasingRef.current = false;
      lastPtRef.current = null;
      setIsPressed(false);
    };
    window.addEventListener('tintel:cancel-active-stroke', handleCancelActive);
    return () => window.removeEventListener('tintel:cancel-active-stroke', handleCancelActive);
  }, [cancelPendingEraseRaf]);

  const currentRadius =
    eraserState.radiiPx[eraserState.activeSizeIndex] || eraserState.radiiPx[0];

  const getLocalCoords = (
    e: { clientX: number; clientY: number },
    cachedRect?: DOMRect
  ) => {
    const el = containerRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = cachedRect || el.getBoundingClientRect();
    const dims = pageDimsRef.current;
    const scaleX = dims.width / rect.width;
    const scaleY = dims.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const flushQueuedErasePoints = useCallback((deferPersist = true) => {
    if (eraseRafRef.current !== null) {
      window.cancelAnimationFrame(eraseRafRef.current);
      eraseRafRef.current = null;
    }

    const queued = pendingPointsRef.current;
    if (queued.length === 0) return;
    pendingPointsRef.current = [];

    const st = eraserStateRef.current;
    const radius = st.radiiPx[st.activeSizeIndex] || st.radiiPx[0];
    const opts = {
      targetFilter: st.targetFilter,
      highlighterOnly: st.targetFilter === 'highlighter',
    };

    let currentStrokes = workingStrokesRef.current;
    let prevPt = lastPtRef.current || queued[0];
    let anyChanged = false;
    let dirtyMinX = Infinity;
    let dirtyMinY = Infinity;
    let dirtyMaxX = -Infinity;
    let dirtyMaxY = -Infinity;

    for (const nextPt of queued) {
      if (currentStrokes && currentStrokes.length > 0) {
        const res =
          st.mode === 'stroke'
            ? eraseWholeStrokes(currentStrokes, prevPt, nextPt, radius, opts)
            : eraseStandardPartial(currentStrokes, prevPt, nextPt, radius, opts);

        if (res.changed) {
          anyChanged = true;
          currentStrokes = res.nextStrokes;
          if (res.affectedBBox) {
            if (res.affectedBBox.minX < dirtyMinX) dirtyMinX = res.affectedBBox.minX;
            if (res.affectedBBox.minY < dirtyMinY) dirtyMinY = res.affectedBBox.minY;
            if (res.affectedBBox.maxX > dirtyMaxX) dirtyMaxX = res.affectedBBox.maxX;
            if (res.affectedBBox.maxY > dirtyMaxY) dirtyMaxY = res.affectedBBox.maxY;
          } else {
            const pad = radius + 16;
            dirtyMinX = Math.min(dirtyMinX, prevPt.x - pad, nextPt.x - pad);
            dirtyMinY = Math.min(dirtyMinY, prevPt.y - pad, nextPt.y - pad);
            dirtyMaxX = Math.max(dirtyMaxX, prevPt.x + pad, nextPt.x + pad);
            dirtyMaxY = Math.max(dirtyMaxY, prevPt.y + pad, nextPt.y + pad);
          }
        }
      }
      prevPt = nextPt;
    }

    lastPtRef.current = prevPt;

    if (anyChanged) {
      workingStrokesRef.current = currentStrokes;
      if (Number.isFinite(dirtyMinX) && Number.isFinite(dirtyMaxX)) {
        const clampedX = Math.max(0, Math.floor(dirtyMinX));
        const clampedY = Math.max(0, Math.floor(dirtyMinY));
        const dims = pageDimsRef.current;
        const clampedR = Math.min(dims.width, Math.ceil(dirtyMaxX));
        const clampedB = Math.min(dims.height, Math.ceil(dirtyMaxY));
        const dirtyRect: DirtyRect = {
          x: clampedX,
          y: clampedY,
          w: Math.max(1, clampedR - clampedX),
          h: Math.max(1, clampedB - clampedY),
        };
        setNextStaticDirtyRect(pageIdRef.current, dirtyRect);
      }

      const skipHistory = hasRecordedHistoryForSwipeRef.current;
      hasRecordedHistoryForSwipeRef.current = true;
      hasDeferredErasePersistRef.current = deferPersist;
      deferredErasePageIdRef.current = deferPersist ? pageIdRef.current : null;
      onCommitPageUpdateRef.current(
        { strokes: currentStrokes },
        st.mode === 'stroke' ? 'Borrar trazo' : 'Borrado estándar',
        skipHistory,
        pageIdRef.current,
        { deferPersist }
      );
    }
  }, []);

  const scheduleEraseFlush = useCallback(() => {
    if (eraseRafRef.current === null) {
      eraseRafRef.current = window.requestAnimationFrame(() => {
        eraseRafRef.current = null;
        flushQueuedErasePoints(true);
      });
    }
  }, [flushQueuedErasePoints]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isActive || e.button !== 0) return;
    if (activePointerIdRef.current !== null) return;
    const now = performance.now();
    if (e.pointerType === 'pen') {
      lastPenTimeRef.current = now;
    } else if (e.pointerType === 'touch') {
      if (stylusOnlyMode || now - lastPenTimeRef.current < 1500 || e.width > 42 || e.height > 42) {
        return;
      }
    }
    activePointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);

    const pt = getLocalCoords(e);
    lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (!clientCursorPos) {
      setClientCursorPos({ x: e.clientX, y: e.clientY });
    }
    if (cursorOverlayRef.current) {
      cursorOverlayRef.current.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
      cursorOverlayRef.current.style.display = 'block';
    }
    commitDeferredEraseIfNeeded();
    setIsPressed(true);
    isErasingRef.current = true;
    lastPtRef.current = pt;
    hasRecordedHistoryForSwipeRef.current = false;
    hasDeferredErasePersistRef.current = false;
    deferredErasePageIdRef.current = null;
    workingStrokesRef.current = page.strokes || [];

    pendingPointsRef.current = [pt];
    flushQueuedErasePoints(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isActive) return;
    if (
      isErasingRef.current &&
      activePointerIdRef.current !== null &&
      e.pointerId !== activePointerIdRef.current
    ) {
      return;
    }
    if (!isErasingRef.current) {
      lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };
      if (!clientCursorPos) {
        setClientCursorPos({ x: e.clientX, y: e.clientY });
      }
      return;
    }

    const rect = containerRef.current?.getBoundingClientRect();
    lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (!clientCursorPos) {
      setClientCursorPos({ x: e.clientX, y: e.clientY });
    }
    if (cursorOverlayRef.current) {
      cursorOverlayRef.current.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
      cursorOverlayRef.current.style.display = 'block';
    }

    const nativeEvt = e.nativeEvent as PointerEvent;
    const coalesced =
      typeof nativeEvt.getCoalescedEvents === 'function'
        ? nativeEvt.getCoalescedEvents()
        : [];

    if (coalesced.length > 0) {
      for (const cev of coalesced) {
        pendingPointsRef.current.push(getLocalCoords(cev, rect));
      }
    } else {
      pendingPointsRef.current.push(getLocalCoords(e, rect));
    }

    scheduleEraseFlush();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.type === 'pointerup' && e.button !== 0) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    flushQueuedErasePoints(false);
    commitDeferredEraseIfNeeded();
    activePointerIdRef.current = null;
    isErasingRef.current = false;
    lastPtRef.current = null;
    setIsPressed(false);
    if (e.pointerType === 'touch') {
      lastClientPosRef.current = null;
      if (cursorOverlayRef.current) {
        cursorOverlayRef.current.style.display = 'none';
      }
      setClientCursorPos(null);
    }
  };

  const handlePointerLeave = () => {
    if (!isErasingRef.current) {
      setClientCursorPos(null);
      lastClientPosRef.current = null;
      if (cursorOverlayRef.current) {
        cursorOverlayRef.current.style.display = 'none';
      }
    }
  };

  const diameterScreenPx = Math.max(8, currentRadius * 2 * zoom);

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={(e) => {
        if (activePointerIdRef.current === e.pointerId) {
          handlePointerUp(e as unknown as React.PointerEvent<HTMLDivElement>);
        }
      }}
      onPointerLeave={handlePointerLeave}
      className={`absolute inset-0 rounded-sm overflow-hidden ${
        isActive ? 'pointer-events-auto cursor-none' : 'pointer-events-none'
      }`}
      style={{ touchAction: stylusOnlyMode ? 'pan-x pan-y' : 'none' }}
    >
      {/* Indicador Visual Circular del Borrador en Pantalla (sin backdropFilter para 120 Hz fluido en movil) */}
      {isActive && clientCursorPos && createPortal(
        <div
          ref={cursorOverlayRef}
          className={`pointer-events-none fixed left-0 top-0 z-[9999] -translate-x-1/2 -translate-y-1/2 rounded-full will-change-transform ${
            isPressed
              ? 'border-[2.5px] border-[#1d9bf0] shadow-[0_0_12px_rgba(29,155,240,0.45)]'
              : 'border-2 border-slate-500/80 shadow-md'
          }`}
          style={{
            transform: `translate3d(${clientCursorPos.x}px, ${clientCursorPos.y}px, 0)`,
            width: diameterScreenPx,
            height: diameterScreenPx,
            backgroundColor: isPressed
              ? 'rgba(255, 255, 255, 0.45)'
              : 'rgba(255, 255, 255, 0.28)',
          }}
        />,
        document.body
      )}
    </div>
  );
};
