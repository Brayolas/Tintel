import React, { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, Trash2 } from 'lucide-react';
import type { IndependentToolMenuProps } from '../types';
import { EditorToolbarLayoutContext } from '../../components/EditorToolbar';
import {
  DEFAULT_ERASER_RADII_PX,
  ERASER_MAX_RADIUS_PX,
  ERASER_MIN_RADIUS_PX,
  loadEraserToolState,
  saveEraserToolState,
  subscribeEraserToolState,
  type EraserModeType,
  type EraserTargetFilter,
  type EraserToolState,
} from './eraserTypes';

export const EraserToolMenu: React.FC<IndependentToolMenuProps> = ({
  isActive,
  onToggle,
}) => {
  const [state, setState] = useState<EraserToolState>(() => loadEraserToolState());
  const [showModePopover, setShowModePopover] = useState(false);
  const [showSizePopover, setShowSizePopover] = useState(false);
  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const { headerBottom, centerX } = useContext(EditorToolbarLayoutContext);

  useEffect(() => {
    return subscribeEraserToolState((next) => setState(next));
  }, []);

  useEffect(() => {
    if (!isActive) {
      setShowModePopover(false);
      setShowSizePopover(false);
    }
  }, [isActive]);

  useEffect(() => {
    const handleCloseTool = () => {
      setShowModePopover(false);
      setShowSizePopover(false);
    };
    window.addEventListener('tintel:close-tool-popovers', handleCloseTool);
    return () => window.removeEventListener('tintel:close-tool-popovers', handleCloseTool);
  }, []);

  useEffect(() => {
    if (!showModePopover && !showSizePopover) return;
    window.dispatchEvent(new CustomEvent('tintel:close-toolbar-popovers'));
    const handleOutside = (e: PointerEvent) => {
      if (capsuleRef.current && !capsuleRef.current.contains(e.target as Node)) {
        setShowModePopover(false);
        setShowSizePopover(false);
      }
    };
    window.addEventListener('pointerdown', handleOutside);
    return () => window.removeEventListener('pointerdown', handleOutside);
  }, [showModePopover, showSizePopover]);

  const stateRef = useRef(state);
  stateRef.current = state;

  const updateState = (updater: (prev: EraserToolState) => EraserToolState) => {
    const next = updater(stateRef.current);
    stateRef.current = next;
    setState(next);
    saveEraserToolState(next);
  };

  const handleSelectMode = (mode: EraserModeType) => {
    updateState((prev) => ({
      ...prev,
      mode,
    }));
  };

  const handleSelectSize = (idx: 0 | 1 | 2) => {
    setShowModePopover(false);
    if (state.activeSizeIndex === idx) {
      setShowSizePopover((v) => !v);
      return;
    }
    setShowSizePopover(false);
    updateState((prev) => ({
      ...prev,
      activeSizeIndex: idx,
    }));
  };

  const handleUpdateCurrentRadius = (nextRadius: number) => {
    const clamped = Math.max(
      ERASER_MIN_RADIUS_PX,
      Math.min(ERASER_MAX_RADIUS_PX, Math.round(nextRadius))
    );
    updateState((prev) => {
      const nextRadii: [number, number, number] = [...prev.radiiPx] as [number, number, number];
      nextRadii[prev.activeSizeIndex] = clamped;
      return {
        ...prev,
        radiiPx: nextRadii,
      };
    });
  };

  const handleResetCurrentRadius = () => {
    updateState((prev) => {
      const nextRadii: [number, number, number] = [...prev.radiiPx] as [number, number, number];
      nextRadii[prev.activeSizeIndex] = DEFAULT_ERASER_RADII_PX[prev.activeSizeIndex];
      return {
        ...prev,
        radiiPx: nextRadii,
      };
    });
  };

  const currentRadius =
    state.radiiPx[state.activeSizeIndex] ?? DEFAULT_ERASER_RADII_PX[state.activeSizeIndex];

  const checkerboardStyle: React.CSSProperties = {
    backgroundImage:
      'repeating-conic-gradient(#e2e8f0 0% 25%, #ffffff 0% 50%)',
    backgroundSize: '8px 8px',
    backgroundPosition: 'center',
  };

  return (
    <div className="relative flex items-center">
      {/* Imagen 1: Botón del Borrador en la Barra Superior */}
      <button
        type="button"
        onClick={onToggle}
        className={`p-1.5 rounded-lg transition cursor-pointer flex items-center justify-center ${
          isActive
            ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] ring-1 ring-[var(--gf-accent-border)] shadow-sm'
            : 'opacity-85 hover:opacity-100 hover:bg-[var(--gf-surface-hover)]'
        }`}
        title="Herramienta de Borrador (E)"
      >
        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
          <path
            d="M14.2 4.6a2.4 2.4 0 0 1 3.4 0l2.8 2.8a2.4 2.4 0 0 1 0 3.4l-8.6 8.6H7.2l-3.6-3.6a2.4 2.4 0 0 1 0-3.4l10.6-7.8Z"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M11.5 7.5l6 6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M9 19.4h7.5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>

      {/* Submenú Flotante del Borrador */}
      {isActive &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={capsuleRef}
            onMouseDown={(e) => {
              const t = e.target as HTMLElement | null;
              if (t && t.tagName !== 'INPUT' && t.tagName !== 'TEXTAREA' && t.tagName !== 'SELECT') {
                e.preventDefault();
              }
            }}
            className={`fixed -translate-x-1/2 ${
              showModePopover || showSizePopover ? 'z-[55]' : 'z-40'
            } flex items-center select-none transition-[left] duration-200`}
            style={{ left: centerX, top: headerBottom + 10 }}
          >
          <div className="relative flex items-center bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] h-[48px] pl-1.5 rounded-full shadow-2xl border border-[var(--gf-border-strong)] bn-capsule-in">
            {/* Botón Izquierdo: Selector de Tipo de Borrador ("Estándar" / "De Trazos") */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowSizePopover(false);
                  setShowModePopover((v) => !v);
                }}
                className="h-[36px] px-3.5 rounded-full bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] text-[var(--gf-text)] flex items-center gap-2 transition cursor-pointer"
                title="Seleccionar tipo de borrador"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M14.2 4.6a2.4 2.4 0 0 1 3.4 0l2.8 2.8a2.4 2.4 0 0 1 0 3.4l-8.6 8.6H7.2l-3.6-3.6a2.4 2.4 0 0 1 0-3.4l10.6-7.8Z"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M11.5 7.5l6 6"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                  <path
                    d="M7 19.4h8"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
                <span className="text-xs font-semibold tracking-tight">
                  {state.mode === 'standard' ? 'Estándar' : 'De Trazos'}
                  {state.targetFilter === 'highlighter'
                    ? ' · Marc.'
                    : state.targetFilter === 'pen'
                    ? ' · Pluma'
                    : state.targetFilter === 'tape'
                    ? ' · Cinta'
                    : ''}
                </span>
                <svg className="w-2.5 h-2.5 opacity-75 ml-0.5" viewBox="0 0 10 6" fill="currentColor">
                  <path d="M0 0.5L5 5.5L10 0.5H0Z" />
                </svg>
              </button>

              {/* Popover de Selección de Tipo de Borrador */}
              {showModePopover && (
                <div className="absolute left-0 top-[calc(100%+14px)] w-[310px] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-4 shadow-2xl border border-[var(--gf-border-strong)] z-50 bn-capsule-in">
                  {/* Puntero triangular superior */}
                  <div className="absolute -top-2 left-12 w-4 h-4 bg-[var(--gf-capsule-bg)] border-l border-t border-[var(--gf-border-strong)] rotate-45" />

                  <div className="text-sm font-semibold tracking-tight mb-4">
                    {state.mode === 'standard' ? 'Borrador Estándar' : 'Borrador De Trazos'}
                  </div>

                  {/* Tarjetas de Modo: Borrador Estándar vs Borrador De Trazos */}
                  <div className="flex items-center justify-center gap-3 mb-4">
                    {/* Tarjeta 1: Borrador Estándar */}
                    <button
                      type="button"
                      onClick={() => handleSelectMode('standard')}
                      className={`w-[116px] py-3 px-2 rounded-2xl flex flex-col items-center gap-2 transition cursor-pointer ${
                        state.mode === 'standard'
                          ? 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text)] border border-[var(--gf-accent-border)] shadow-sm'
                          : 'text-[var(--gf-text-muted)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)] border border-transparent'
                      }`}
                    >
                      {state.mode === 'standard' ? (
                        <svg className="w-7 h-7" viewBox="0 0 28 28" fill="none">
                          <path
                            d="M16.5 6.2a2.2 2.2 0 0 1 3.1 0l2.2 2.2a2.2 2.2 0 0 1 0 3.1l-2.6 2.6-5.3-5.3 2.6-2.6Z"
                            fill="var(--gf-accent)"
                          />
                          <path
                            d="M13.9 8.8l5.3 5.3-6.2 6.2a2.2 2.2 0 0 1-3.1 0l-2.2-2.2a2.2 2.2 0 0 1 0-3.1l6.2-6.2Z"
                            fill="currentColor"
                          />
                        </svg>
                      ) : (
                        <svg className="w-7 h-7" viewBox="0 0 28 28" fill="none">
                          <path
                            d="M16.5 6.2a2.2 2.2 0 0 1 3.1 0l2.2 2.2a2.2 2.2 0 0 1 0 3.1l-8.8 8.8a2.2 2.2 0 0 1-3.1 0l-2.2-2.2a2.2 2.2 0 0 1 0-3.1l8.8-8.8Z"
                            stroke="currentColor"
                            strokeWidth="1.8"
                          />
                          <path
                            d="M13.9 8.8l5.3 5.3"
                            stroke="currentColor"
                            strokeWidth="1.8"
                          />
                        </svg>
                      )}
                      <div className="text-xs font-medium leading-tight text-center">
                        <div>Borrador</div>
                        <div>Estándar</div>
                      </div>
                    </button>

                    {/* Tarjeta 2: Borrador De Trazos */}
                    <button
                      type="button"
                      onClick={() => handleSelectMode('stroke')}
                      className={`w-[116px] py-3 px-2 rounded-2xl flex flex-col items-center gap-2 transition cursor-pointer ${
                        state.mode === 'stroke'
                          ? 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text)] border border-[var(--gf-accent-border)] shadow-sm'
                          : 'text-[var(--gf-text-muted)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)] border border-transparent'
                      }`}
                    >
                      <svg className="w-7 h-7" viewBox="0 0 28 28" fill="none">
                        <path
                          d="M16.2 6a2.2 2.2 0 0 1 3.1 0l2.5 2.5a2.2 2.2 0 0 1 0 3.1l-7.8 7.8H9.5l-3.1-3.1a2.2 2.2 0 0 1 0-3.1L16.2 6Z"
                          fill={state.mode === 'stroke' ? 'currentColor' : 'none'}
                          stroke={state.mode === 'stroke' ? 'var(--gf-accent)' : 'currentColor'}
                          strokeWidth="1.8"
                          strokeLinejoin="round"
                        />
                        <path
                          d="M13.2 9l5.5 5.5"
                          stroke={state.mode === 'stroke' ? 'var(--gf-capsule-bg)' : 'currentColor'}
                          strokeWidth="1.8"
                        />
                        <path
                          d="M7.5 21.5h12"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                      </svg>
                      <div className="text-xs font-medium leading-tight text-center">
                        <div>Borrador</div>
                        <div>De Trazos</div>
                      </div>
                    </button>
                  </div>

                  {/* Filtro selectivo de borrado */}
                  <div className="space-y-2 pt-3 border-t border-[var(--gf-border)]">
                    <span className="block text-[11px] font-semibold tracking-wider text-[var(--gf-text-secondary)] uppercase">
                      Borrar
                    </span>
                    <div className="grid grid-cols-4 gap-1 bg-[var(--gf-surface-subtle)] border border-[var(--gf-border)] p-1 rounded-xl text-[11px]">
                      {(
                        [
                          { id: 'all', label: 'Todo' },
                          { id: 'pen', label: 'Pluma' },
                          { id: 'highlighter', label: 'Marc.' },
                          { id: 'tape', label: 'Cinta' },
                        ] as { id: EraserTargetFilter; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            updateState((prev) => ({
                              ...prev,
                              targetFilter: opt.id,
                              eraseHighlighterOnly: opt.id === 'highlighter',
                            }))
                          }
                          className={`py-1 px-1.5 rounded-lg font-medium transition cursor-pointer ${
                            state.targetFilter === opt.id
                              ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] font-semibold shadow-sm'
                              : 'text-[var(--gf-text-muted)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Acción: Limpiar página */}
                  <div className="pt-3 mt-3 border-t border-[var(--gf-border)]">
                    <button
                      type="button"
                      onClick={() => {
                        setShowModePopover(false);
                        window.dispatchEvent(new CustomEvent('tintel:clear-active-page'));
                      }}
                      className="w-full py-2 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 border border-rose-500/30 flex items-center justify-center gap-2 text-xs font-semibold transition cursor-pointer"
                      title="Eliminar todos los trazos y elementos de la página actual"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Limpiar página</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Sección Derecha: 3 Tamaños de Borrador con Patrón Damero */}
            <div className="relative h-full flex items-center">
              <div className="h-full overflow-hidden rounded-r-full flex items-center gap-4 pl-6 pr-3.5">
                {/* Tamaño 1: Pequeño */}
                <button
                  type="button"
                  onClick={() => handleSelectSize(0)}
                  className={`w-[20px] h-[20px] rounded-full border-[3px] transition cursor-pointer shrink-0 ${
                    state.activeSizeIndex === 0
                      ? 'border-[var(--gf-accent)] shadow-md'
                      : 'border-[var(--gf-border-strong)] hover:border-[var(--gf-text)]'
                  }`}
                  style={checkerboardStyle}
                  title={`Borrador pequeño (${state.radiiPx[0]} px) — Clic para personalizar`}
                />

                {/* Tamaño 2: Mediano */}
                <button
                  type="button"
                  onClick={() => handleSelectSize(1)}
                  className={`w-[32px] h-[32px] rounded-full border-[3px] transition cursor-pointer shrink-0 ${
                    state.activeSizeIndex === 1
                      ? 'border-[var(--gf-accent)] shadow-md'
                      : 'border-[var(--gf-border-strong)] hover:border-[var(--gf-text)]'
                  }`}
                  style={checkerboardStyle}
                  title={`Borrador mediano (${state.radiiPx[1]} px) — Clic para personalizar`}
                />

                {/* Tamaño 3: Grande */}
                <button
                  type="button"
                  onClick={() => handleSelectSize(2)}
                  className={`w-[74px] h-[74px] rounded-full border-[4px] transition cursor-pointer shrink-0 ${
                    state.activeSizeIndex === 2
                      ? 'border-[var(--gf-accent)] shadow-md'
                      : 'border-[var(--gf-border-strong)] hover:border-[var(--gf-text)]'
                  }`}
                  style={checkerboardStyle}
                  title={`Borrador grande (${state.radiiPx[2]} px) — Clic para personalizar`}
                />
              </div>

              {/* Popover "Ajustes Del Borrador" */}
              {showSizePopover && (
                <div className="absolute right-0 top-[calc(100%+14px)] w-[300px] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-4 shadow-2xl border border-[var(--gf-border-strong)] z-50 bn-capsule-in">
                  {/* Puntero triangular superior alineado a la ranura de tamaño activa */}
                  <div
                    className="absolute -top-2 w-4 h-4 bg-[var(--gf-capsule-bg)] border-l border-t border-[var(--gf-border-strong)] rotate-45 transition-all"
                    style={{
                      left:
                        state.activeSizeIndex === 0
                          ? '42%'
                          : state.activeSizeIndex === 1
                          ? '57%'
                          : '78%',
                    }}
                  />

                  {/* Cabecera: Ajustes Del Borrador + px + Reset */}
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-sm font-semibold tracking-tight">
                      Ajustes Del Borrador
                    </span>
                    <div className="flex items-center gap-2 text-xs text-[var(--gf-text-secondary)]">
                      <span className="tabular-nums font-medium">{currentRadius} px</span>
                      <button
                        type="button"
                        onClick={handleResetCurrentRadius}
                        className="p-1 rounded-lg hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text-muted)] hover:text-[var(--gf-text)] transition cursor-pointer"
                        title="Restablecer valores por defecto"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Etiqueta de Tamaño */}
                  <div className="text-xs text-[var(--gf-text-muted)] font-medium mb-2.5">
                    Tamaño Del Borrador
                  </div>

                  {/* Control Deslizante con Cuña Progresiva */}
                  <div className="relative h-6 flex items-center px-1">
                    <svg
                      className="w-full h-3.5 text-[var(--gf-text-muted)] opacity-60"
                      viewBox="0 0 260 14"
                      preserveAspectRatio="none"
                    >
                      <path
                        d="M 4 6.2 L 252 1.5 A 5.5 5.5 0 0 1 252 12.5 L 4 7.8 A 0.8 0.8 0 0 1 4 6.2 Z"
                        fill="currentColor"
                      />
                    </svg>
                    <input
                      type="range"
                      min={ERASER_MIN_RADIUS_PX}
                      max={ERASER_MAX_RADIUS_PX}
                      step={1}
                      value={currentRadius}
                      onChange={(e) => handleUpdateCurrentRadius(Number(e.target.value))}
                      className="absolute inset-0 w-full opacity-0 cursor-pointer"
                    />
                    {(() => {
                      const pct =
                        ((currentRadius - ERASER_MIN_RADIUS_PX) /
                          (ERASER_MAX_RADIUS_PX - ERASER_MIN_RADIUS_PX)) *
                        100;
                      return (
                        <div
                          className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border-[3.5px] border-[var(--gf-accent)] shadow-md"
                          style={{
                            left: `calc(6px + ${Math.max(0, Math.min(100, pct)) * 0.95}%)`,
                          }}
                        />
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>,
          document.body
        )}
    </div>
  );
};
