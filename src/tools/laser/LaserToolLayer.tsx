import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NotebookPage } from '../../types/tintel';
import { resolvePageDimensions } from '../../utils/pageSizes';
import {
  loadLaserToolState,
  subscribeLaserToolState,
  type LaserToolState,
} from './laserTypes';

export interface LaserToolLayerProps {
  page: NotebookPage;
  isActive: boolean;
  zoom: number;
}

interface LaserTrail {
  id: string;
  points: { x: number; y: number }[];
  color: string;
  size: number;
  releasedAt: number | null; // null mientras se mantiene presionado
}

const HOLD_BEFORE_FADE_MS = 220;
const FADE_DURATION_MS = 580;

export const LaserToolLayer: React.FC<LaserToolLayerProps> = ({
  page,
  isActive,
  zoom,
}) => {
  const [toolState, setToolState] = useState<LaserToolState>(() =>
    loadLaserToolState()
  );
  const [clientCursorPos, setClientCursorPos] = useState<{ x: number; y: number } | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const cursorOverlayRef = useRef<HTMLDivElement | null>(null);
  const lastClientPosRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const trailsRef = useRef<LaserTrail[]>([]);
  const activeTrailRef = useRef<LaserTrail | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);

  useEffect(() => {
    return subscribeLaserToolState((next) => setToolState(next));
  }, []);

  const { width: pageW, height: pageH } = resolvePageDimensions(page);
  const displayWidth = Math.round(pageW * zoom);
  const displayHeight = Math.round(pageH * zoom);

  const setupHiDpiCanvas = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      if (!canvas) return null;
      const isAndroid =
        typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
      const dpr = Math.min(isAndroid ? 2.0 : 2.5, Math.max(1, window.devicePixelRatio || 1));
      const scaleFactor = Math.min(
        isAndroid ? 2.0 : 3.0,
        Math.max(1.25, zoom * dpr)
      );
      const targetW = Math.round(pageW * scaleFactor);
      const targetH = Math.round(pageH * scaleFactor);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.scale(scaleFactor, scaleFactor);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.clearRect(0, 0, pageW, pageH);
      return ctx;
    },
    [zoom, pageW, pageH]
  );

  const traceSmoothLaserPath = (
    ctx: CanvasRenderingContext2D,
    pts: { x: number; y: number }[]
  ) => {
    if (pts.length === 0) return;
    ctx.beginPath();
    if (pts.length === 1) {
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[0].x + 0.05, pts[0].y + 0.05);
      return;
    }
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const midX = (pts[i].x + pts[i + 1].x) / 2;
      const midY = (pts[i].y + pts[i + 1].y) / 2;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
  };

  const renderSingleLaserTrail = (
    ctx: CanvasRenderingContext2D,
    trail: LaserTrail,
    alpha: number
  ) => {
    if (trail.points.length === 0 || alpha <= 0.01) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowBlur = 0;

    // 3 pasadas concentricas sin shadowBlur (alto rendimiento GPU en 120 Hz y Android)
    // 1. Halo luminoso exterior difuso
    ctx.globalAlpha = alpha * 0.22;
    ctx.strokeStyle = trail.color;
    ctx.lineWidth = trail.size * 3.1;
    traceSmoothLaserPath(ctx, trail.points);
    ctx.stroke();

    // 2. Halo intermedio
    ctx.globalAlpha = alpha * 0.48;
    ctx.strokeStyle = trail.color;
    ctx.lineWidth = trail.size * 2.0;
    traceSmoothLaserPath(ctx, trail.points);
    ctx.stroke();

    // 3. Cuerpo saturado del color del laser
    ctx.globalAlpha = alpha * 0.94;
    ctx.strokeStyle = trail.color;
    ctx.lineWidth = trail.size * 1.28;
    traceSmoothLaserPath(ctx, trail.points);
    ctx.stroke();

    // 4. Nucleo blanco brillante central
    ctx.globalAlpha = alpha * 0.98;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.2, trail.size * 0.48);
    traceSmoothLaserPath(ctx, trail.points);
    ctx.stroke();

    ctx.restore();
  };

  const renderFrame = useCallback(() => {
    const ctx = setupHiDpiCanvas(canvasRef.current);
    if (!ctx) return;

    const now = performance.now();
    const isCurrentlyHolding = activeTrailRef.current !== null;
    const remaining: LaserTrail[] = [];

    for (const trail of trailsRef.current) {
      if (trail.releasedAt === null || isCurrentlyHolding) {
        // Mientras se mantiene presionado el puntero, el trazo permanece al 100%
        if (isCurrentlyHolding && trail.releasedAt !== null) {
          // Reiniciar el tiempo de espera para que todo el grupo se desvanezca junto al soltar
          trail.releasedAt = now;
        }
        renderSingleLaserTrail(ctx, trail, 1);
        remaining.push(trail);
      } else {
        const elapsed = now - trail.releasedAt;
        if (elapsed <= HOLD_BEFORE_FADE_MS) {
          renderSingleLaserTrail(ctx, trail, 1);
          remaining.push(trail);
        } else {
          const fadeElapsed = elapsed - HOLD_BEFORE_FADE_MS;
          if (fadeElapsed < FADE_DURATION_MS) {
            const progress = fadeElapsed / FADE_DURATION_MS;
            // Curva de desvanecimiento suave (ease-out)
            const alpha = Math.pow(1 - progress, 1.45);
            renderSingleLaserTrail(ctx, trail, alpha);
            remaining.push(trail);
          }
        }
      }
    }

    trailsRef.current = remaining;

    if (remaining.length > 0) {
      rafIdRef.current = requestAnimationFrame(renderFrame);
    } else {
      rafIdRef.current = null;
    }
  }, [setupHiDpiCanvas]);

  const ensureAnimationLoop = useCallback(() => {
    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(renderFrame);
    }
  }, [renderFrame]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  // Limpiar y liberar VRAM del canvas al desactivar la herramienta o cambiar de página
  useEffect(() => {
    activeTrailRef.current = null;
    activePointerIdRef.current = null;
    trailsRef.current = [];
    if (!isActive) {
      setClientCursorPos(null);
      lastClientPosRef.current = null;
      const canvas = canvasRef.current;
      if (canvas && (canvas.width !== 0 || canvas.height !== 0)) {
        canvas.width = 0;
        canvas.height = 0;
      }
    } else {
      setupHiDpiCanvas(canvasRef.current);
    }
  }, [isActive, page.id, setupHiDpiCanvas]);

  // Sincronización continua del punto guía láser con el ratón físico en pantalla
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
        (!activeTrailRef.current &&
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

  const getLocalCoords = (e: { clientX: number; clientY: number }) => {
    const el = containerRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (pageW / rect.width),
      y: (e.clientY - rect.top) * (pageH / rect.height),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isActive || e.button !== 0) return;
    if (activePointerIdRef.current !== null) return;
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    const pt = getLocalCoords(e);
    lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (!clientCursorPos) {
      setClientCursorPos({ x: e.clientX, y: e.clientY });
    }
    if (cursorOverlayRef.current) {
      cursorOverlayRef.current.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
      cursorOverlayRef.current.style.display = 'block';
    }

    const newTrail: LaserTrail = {
      id: `laser_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      points: [pt],
      color: toolState.color,
      size: toolState.size,
      releasedAt: null,
    };

    activeTrailRef.current = newTrail;
    trailsRef.current.push(newTrail);
    ensureAnimationLoop();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isActive) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }
    const pt = getLocalCoords(e);
    lastClientPosRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (!clientCursorPos) {
      setClientCursorPos({ x: e.clientX, y: e.clientY });
    }
    if (cursorOverlayRef.current) {
      cursorOverlayRef.current.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
      cursorOverlayRef.current.style.display = 'block';
    }

    const current = activeTrailRef.current;
    if (!current) return;

    const last = current.points[current.points.length - 1];
    if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.6) return;

    current.points.push(pt);
    ensureAnimationLoop();
  };

  const handlePointerUp = (e?: React.PointerEvent<HTMLDivElement>) => {
    if (e && activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }
    activePointerIdRef.current = null;
    if (e && e.pointerType === 'touch') {
      lastClientPosRef.current = null;
      if (cursorOverlayRef.current) {
        cursorOverlayRef.current.style.display = 'none';
      }
      setClientCursorPos(null);
    }
    if (!activeTrailRef.current) return;
    const now = performance.now();
    activeTrailRef.current.releasedAt = now;
    activeTrailRef.current = null;

    // Sincronizar el desvanecimiento de todos los trazos activos al soltar el clic
    for (const t of trailsRef.current) {
      if (t.releasedAt === null) {
        t.releasedAt = now;
      }
    }
    ensureAnimationLoop();
  };

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={handlePointerUp}
      onPointerLeave={() => {
        if (!activeTrailRef.current) {
          setClientCursorPos(null);
          lastClientPosRef.current = null;
          if (cursorOverlayRef.current) {
            cursorOverlayRef.current.style.display = 'none';
          }
        }
      }}
      className={`absolute inset-0 rounded-sm ${
        isActive ? 'pointer-events-auto cursor-none' : 'pointer-events-none'
      }`}
      style={{ touchAction: 'none', zIndex: isActive ? 35 : 5 }}
    >
      {/* Lienzo HiDPI para el Haz del Puntero Láser */}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 pointer-events-none"
        style={{ width: displayWidth, height: displayHeight }}
      />

      {/* Punto Guía del Puntero Láser en Pantalla (Portal) */}
      {isActive && clientCursorPos && createPortal(
        <div
          ref={cursorOverlayRef}
          className="pointer-events-none fixed left-0 top-0 z-[9999] -translate-x-1/2 -translate-y-1/2 rounded-full will-change-transform"
          style={{
            transform: `translate3d(${clientCursorPos.x}px, ${clientCursorPos.y}px, 0)`,
            width: Math.max(7, toolState.size * 1.3 * zoom),
            height: Math.max(7, toolState.size * 1.3 * zoom),
            backgroundColor: '#ffffff',
            border: `2px solid ${toolState.color}`,
            boxShadow: `0 0 8px 2px ${toolState.color}`,
          }}
        />,
        document.body
      )}
    </div>
  );
};
