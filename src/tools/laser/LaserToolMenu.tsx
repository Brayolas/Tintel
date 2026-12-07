import React, { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IndependentToolMenuProps } from '../types';
import { EditorToolbarLayoutContext } from '../../components/EditorToolbar';
import {
  LASER_PRESET_COLORS,
  loadLaserToolState,
  saveLaserToolState,
  subscribeLaserToolState,
  type LaserToolState,
} from './laserTypes';

export const LaserToolMenu: React.FC<IndependentToolMenuProps> = ({
  isActive,
  onToggle,
}) => {
  const [state, setState] = useState<LaserToolState>(() => loadLaserToolState());
  const [showMenu, setShowMenu] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const { headerBottom, centerX } = useContext(EditorToolbarLayoutContext);

  useEffect(() => {
    return subscribeLaserToolState((next) => setState(next));
  }, []);

  // Cerrar el submenú al desactivar la herramienta
  useEffect(() => {
    if (!isActive) {
      setShowMenu(false);
    }
  }, [isActive]);

  // Cerrar el submenú cuando se abre un desplegable de la barra superior o al hacer clic fuera
  useEffect(() => {
    const handleCloseTool = () => setShowMenu(false);
    window.addEventListener('tintel:close-tool-popovers', handleCloseTool);
    return () => window.removeEventListener('tintel:close-tool-popovers', handleCloseTool);
  }, []);

  useEffect(() => {
    if (!showMenu) return;
    window.dispatchEvent(new CustomEvent('tintel:close-toolbar-popovers'));
    const handleOutside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setShowMenu(false);
      }
    };
    window.addEventListener('pointerdown', handleOutside);
    return () => window.removeEventListener('pointerdown', handleOutside);
  }, [showMenu]);

  const stateRef = useRef(state);
  stateRef.current = state;

  const updateState = (updater: (prev: LaserToolState) => LaserToolState) => {
    const next = updater(stateRef.current);
    stateRef.current = next;
    setState(next);
    saveLaserToolState(next);
  };

  const handleButtonClick = () => {
    if (!isActive) {
      onToggle();
      setShowMenu(true);
    } else {
      setShowMenu((prev) => !prev);
    }
  };

  return (
    <div ref={containerRef} className="relative flex items-center">
      {/* Imagen 1: Botón Principal de "Puntero Láser" en la Barra Superior */}
      <button
        type="button"
        onClick={handleButtonClick}
        className={`p-1.5 rounded-lg transition cursor-pointer flex items-center justify-center ${
          isActive
            ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] ring-1 ring-[var(--gf-accent-border)] shadow-sm'
            : 'opacity-85 hover:opacity-100 hover:bg-[var(--gf-surface-hover)]'
        }`}
        title="Puntero Láser (L)"
      >
        {/* Icono exacto de Imagen 1: Varita inclinada con botón circular interno y destello láser en la punta superior derecha */}
        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
          {/* Cuerpo cápsula inclinado del puntero láser */}
          <rect
            x="4.2"
            y="13.2"
            width="10.5"
            height="6.2"
            rx="2.6"
            transform="rotate(-45 4.2 13.2)"
            stroke="currentColor"
            strokeWidth="1.95"
          />
          {/* Botón circular dentro del mango */}
          <circle
            cx="8.6"
            cy="15.4"
            r="1.45"
            stroke="currentColor"
            strokeWidth="1.6"
          />
          {/* Destello / sol láser en la esquina superior derecha */}
          <circle cx="17.2" cy="6.8" r="1.35" fill="currentColor" />
          <path
            d="M17.2 3.1v1.3M17.2 9.2v1.3M13.5 6.8h1.3M19.6 6.8h1.3M14.6 4.2l.95.95M18.85 8.45l.95.95M19.8 4.2l-.95.95M15.55 8.45l-.95.95"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
          />
        </svg>
      </button>

      {/* Submenú Desplegable de Puntero Láser (Color y Tamaño) */}
      {isActive &&
        showMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            onMouseDown={(e) => {
              const t = e.target as HTMLElement | null;
              if (t && t.tagName !== 'INPUT' && t.tagName !== 'TEXTAREA' && t.tagName !== 'SELECT') {
                e.preventDefault();
              }
            }}
            className="fixed -translate-x-1/2 z-[55] w-[290px] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-4 shadow-2xl border border-[var(--gf-border-strong)] select-none transition-[left] duration-200 bn-capsule-in"
            style={{ left: centerX, top: headerBottom + 12 }}
          >
          {/* Flecha superior */}
          <div className="absolute -top-2 left-1/2 -translate-x-1/2 w-4 h-4 bg-[var(--gf-capsule-bg)] border-l border-t border-[var(--gf-border-strong)] rotate-45" />

          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-semibold tracking-tight">Puntero Láser</span>
            <button
              type="button"
              onClick={() => {
                setShowMenu(false);
                onToggle();
              }}
              className="text-[11px] text-[var(--gf-text-muted)] hover:text-rose-400 transition cursor-pointer"
            >
              Desactivar
            </button>
          </div>

          {/* Vista previa en vivo del haz láser con núcleo blanco y halo luminoso */}
          <div className="h-14 w-full rounded-xl bg-[#121214] border border-[var(--gf-border)] flex items-center justify-center mb-4 overflow-hidden">
            <svg className="w-52 h-12" viewBox="0 0 210 48" fill="none">
              {/* Halo exterior difuso */}
              <path
                d="M 18 28 Q 62 10, 105 25 T 192 20"
                stroke={state.color}
                strokeWidth={state.size * 2.3}
                strokeLinecap="round"
                strokeOpacity={0.35}
              />
              {/* Cuerpo saturado del láser */}
              <path
                d="M 18 28 Q 62 10, 105 25 T 192 20"
                stroke={state.color}
                strokeWidth={state.size * 1.45}
                strokeLinecap="round"
              />
              {/* Núcleo blanco incandescente */}
              <path
                d="M 18 28 Q 62 10, 105 25 T 192 20"
                stroke="#ffffff"
                strokeWidth={Math.max(1.2, state.size * 0.52)}
                strokeLinecap="round"
              />
            </svg>
          </div>

          {/* Selector de Tamaño del Láser */}
          <div className="mb-4">
            <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-[var(--gf-text-muted)] uppercase mb-2">
              <span>Tamaño del láser</span>
              <span className="tabular-nums text-[var(--gf-accent)]">{state.size.toFixed(1)} px</span>
            </div>

            {/* 3 Botones de Tamaño Rápido + Slider */}
            <div className="grid grid-cols-3 gap-2 mb-3">
              {(['Pequeño', 'Mediano', 'Grande'] as const).map((label, idx) => {
                const slotSize = state.sizeSlots[idx];
                const isSelectedSlot = Math.abs(state.size - slotSize) < 0.3;
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() =>
                      updateState((prev) => ({
                        ...prev,
                        activeSizeSlot: idx,
                        size: prev.sizeSlots[idx],
                      }))
                    }
                    className={`py-2 px-2 rounded-xl flex flex-col items-center gap-1.5 transition cursor-pointer ${
                      isSelectedSlot
                        ? 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text)] ring-1 ring-[var(--gf-accent-border)]'
                        : 'bg-[var(--gf-surface-subtle)] text-[var(--gf-text-muted)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                    }`}
                  >
                    <div className="h-4 flex items-center justify-center">
                      <span
                        className="rounded-full block"
                        style={{
                          width: idx === 0 ? 6 : idx === 1 ? 10 : 14,
                          height: idx === 0 ? 6 : idx === 1 ? 10 : 14,
                          backgroundColor: '#ffffff',
                          boxShadow: `0 0 6px 2px ${state.color}`,
                          border: `2px solid ${state.color}`,
                        }}
                      />
                    </div>
                    <span className="text-[11px] font-medium">{label}</span>
                  </button>
                );
              })}
            </div>

            <input
              type="range"
              min={2}
              max={12}
              step={0.5}
              value={state.size}
              onChange={(e) =>
                updateState((prev) => ({
                  ...prev,
                  size: Number(e.target.value),
                }))
              }
              className="w-full cursor-pointer"
            />
          </div>

          {/* Selector de Color del Láser */}
          <div>
            <div className="text-[11px] font-semibold tracking-wider text-[var(--gf-text-muted)] uppercase mb-2.5">
              Color del láser
            </div>
            <div className="flex items-center justify-between gap-2">
              {LASER_PRESET_COLORS.map((hex) => {
                const isSelected = state.color.toLowerCase() === hex.toLowerCase();
                return (
                  <button
                    key={hex}
                    type="button"
                    onClick={() =>
                      updateState((prev) => ({
                        ...prev,
                        color: hex,
                      }))
                    }
                    className={`w-7 h-7 rounded-full flex items-center justify-center transition cursor-pointer ${
                      isSelected
                        ? 'scale-115 ring-2 ring-[var(--gf-accent)] shadow-lg'
                        : 'opacity-85 hover:opacity-100 hover:scale-110'
                    }`}
                    style={{
                      backgroundColor: hex,
                      boxShadow: isSelected ? `0 0 12px ${hex}` : undefined,
                    }}
                    title={`Color láser ${hex}`}
                  >
                    <span className="w-2.5 h-2.5 rounded-full bg-white/90" />
                  </button>
                );
              })}

              {/* Selector de color personalizado */}
              <label
                className="w-7 h-7 rounded-full border border-dashed border-[var(--gf-border-strong)] flex items-center justify-center cursor-pointer hover:border-[var(--gf-accent)] transition text-xs text-[var(--gf-text-secondary)]"
                title="Color personalizado"
              >
                +
                <input
                  type="color"
                  value={state.color}
                  onChange={(e) =>
                    updateState((prev) => ({
                      ...prev,
                      color: e.target.value,
                    }))
                  }
                  className="sr-only"
                />
              </label>
            </div>
          </div>
        </div>,
          document.body
        )}
    </div>
  );
};
