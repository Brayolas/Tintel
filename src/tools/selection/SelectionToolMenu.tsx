import React, { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IndependentToolMenuProps } from '../types';
import { EditorToolbarLayoutContext } from '../../components/EditorToolbar';
import {
  loadSelectionToolState,
  saveSelectionToolState,
  subscribeSelectionToolState,
  type LassoModeType,
  type SelectionToolState,
} from './selectionTypes';

export const SelectionToolMenu: React.FC<IndependentToolMenuProps> = ({
  isActive,
  onToggle,
}) => {
  const [state, setState] = useState<SelectionToolState>(() =>
    loadSelectionToolState()
  );
  const [showPopover, setShowPopover] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const { headerBottom, centerX } = useContext(EditorToolbarLayoutContext);

  useEffect(() => {
    return subscribeSelectionToolState((next) => setState(next));
  }, []);

  useEffect(() => {
    if (!isActive) {
      setShowPopover(false);
    }
  }, [isActive]);

  useEffect(() => {
    const handleCloseTool = () => setShowPopover(false);
    window.addEventListener('tintel:close-tool-popovers', handleCloseTool);
    return () => window.removeEventListener('tintel:close-tool-popovers', handleCloseTool);
  }, []);

  useEffect(() => {
    if (!showPopover) return;
    window.dispatchEvent(new CustomEvent('tintel:close-toolbar-popovers'));
    const handleOutside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setShowPopover(false);
      }
    };
    window.addEventListener('pointerdown', handleOutside);
    return () => window.removeEventListener('pointerdown', handleOutside);
  }, [showPopover]);

  const handleButtonClick = () => {
    if (!isActive) {
      onToggle();
      setShowPopover(false);
    } else {
      // Al seleccionar de vuelta la herramienta activa, despliega/oculta el submenú (Imagen 2)
      setShowPopover((prev) => !prev);
    }
  };

  const handleSelectLassoMode = (mode: LassoModeType) => {
    const next: SelectionToolState = { ...state, lassoMode: mode };
    setState(next);
    saveSelectionToolState(next);
  };

  return (
    <div ref={menuRef} className="relative flex items-center select-none">
      {/* Imagen 1: Botón Principal de Selección en la Barra Superior */}
      <button
        type="button"
        onClick={handleButtonClick}
        className={`p-1.5 rounded-lg transition cursor-pointer flex items-center justify-center ${
          isActive
            ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] ring-1 ring-[var(--gf-accent-border)] shadow-sm'
            : 'opacity-85 hover:opacity-100 hover:bg-[var(--gf-surface-hover)]'
        }`}
        title={
          isActive
            ? 'Herramienta de Selección (S) — Haz clic de nuevo para elegir tipo de lazo'
            : 'Herramienta de Selección (S)'
        }
      >
        {/* Icono exacto de Imagen 1: Marco punteado redondeado con flecha de selección */}
        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
          <path
            d="M4 9V7a3 3 0 0 1 3-3h2M4 15v2a3 3 0 0 0 3 3h2M15 4h2a3 3 0 0 1 3 3v2M9.5 4h3M4 11.5v2"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M12.5 12.5l7.5 2.6-3.3 1.4-1.4 3.3-2.8-7.3Z"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {/* Submenú Desplegable "Selección Con Lazo" */}
      {isActive &&
        showPopover &&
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
            className="fixed -translate-x-1/2 z-[55] w-[290px] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-4 shadow-2xl border border-[var(--gf-border-strong)] transition-[left] duration-200 bn-capsule-in select-none"
            style={{ left: centerX, top: headerBottom + 12 }}
          >
          {/* Puntero triangular superior */}
          <div className="absolute -top-2 left-1/2 -translate-x-1/2 w-4 h-4 bg-[var(--gf-capsule-bg)] border-l border-t border-[var(--gf-border-strong)] rotate-45" />

          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-semibold tracking-tight">
              Selección Con Lazo
            </span>
            <button
              type="button"
              onClick={() => {
                setShowPopover(false);
                onToggle();
              }}
              className="text-[11px] text-[var(--gf-text-muted)] hover:text-rose-400 transition cursor-pointer"
            >
              Desactivar
            </button>
          </div>

          <div className="text-[11px] font-semibold tracking-wider text-[var(--gf-text-muted)] uppercase mb-2.5">
            Tipo de lazo
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {/* Opción 1: Mano Alzada */}
            <button
              type="button"
              onClick={() => handleSelectLassoMode('freehand')}
              className={`py-3 px-3 rounded-xl flex flex-col items-center gap-2 transition cursor-pointer ${
                state.lassoMode === 'freehand'
                  ? 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text)] border border-[var(--gf-accent-border)] shadow-sm'
                  : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] border border-transparent'
              }`}
            >
              <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none">
                <path
                  d="M7.5 5.5c2.2-.8 3.6 1.2 5.8.8 2.2-.4 4.2.8 4.2 3.2 0 2.1-1.5 3.2-1.2 5.2.3 1.8-1.4 3.8-3.8 3.8-2.2 0-3.2-1.2-5.2-.8-2 .4-3.3-1.4-2.3-3.4.8-1.6 1.2-2.6.2-4.4-.9-1.8.3-3.6 2.3-4.4Z"
                  fill={state.lassoMode === 'freehand' ? 'var(--gf-accent-soft)' : 'none'}
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeDasharray="2.5 2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="text-xs font-medium">Mano Alzada</span>
            </button>

            {/* Opción 2: Rectangular */}
            <button
              type="button"
              onClick={() => handleSelectLassoMode('rectangle')}
              className={`py-3 px-3 rounded-xl flex flex-col items-center gap-2 transition cursor-pointer ${
                state.lassoMode === 'rectangle'
                  ? 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text)] border border-[var(--gf-accent-border)] shadow-sm'
                  : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] border border-transparent'
              }`}
            >
              <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none">
                <rect
                  x="4.5"
                  y="4.5"
                  width="15"
                  height="15"
                  rx="3"
                  fill={state.lassoMode === 'rectangle' ? 'var(--gf-accent-soft)' : 'none'}
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeDasharray="3.2 2.4"
                />
              </svg>
              <span className="text-xs font-medium">Rectangular</span>
            </button>
          </div>
        </div>,
          document.body
        )}
    </div>
  );
};
