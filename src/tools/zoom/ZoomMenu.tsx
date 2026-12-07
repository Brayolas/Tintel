import React, { useEffect, useRef, useState } from 'react';
import { Minus, MoveHorizontal, Plus, RotateCcw, Search } from 'lucide-react';

export interface ZoomMenuProps {
  zoom: number;
  minZoom?: number;
  maxZoom?: number;
  onZoomChange: (nextZoom: number) => void;
  onResetZoom: () => void;
}

export const ZoomMenu: React.FC<ZoomMenuProps> = ({
  zoom,
  minZoom = 0.45,
  maxZoom = 8.0,
  onZoomChange,
  onResetZoom,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    window.addEventListener('pointerdown', handleOutside);
    return () => window.removeEventListener('pointerdown', handleOutside);
  }, [isOpen]);

  const handleStepZoom = (direction: 1 | -1) => {
    const step = zoom >= 2.5 ? 0.5 : 0.15;
    const next = Math.min(
      maxZoom,
      Math.max(minZoom, Number((zoom + direction * step).toFixed(2)))
    );
    onZoomChange(next);
  };

  const pct = Math.max(
    0,
    Math.min(100, ((zoom - minZoom) / (maxZoom - minZoom)) * 100)
  );

  return (
    <div ref={menuRef} className="relative flex items-center select-none">
      {/* Botón de Lupa en la Barra Superior */}
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        className={`p-1.5 rounded-lg transition cursor-pointer flex items-center gap-1 ${
          isOpen
            ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] ring-1 ring-[var(--gf-accent-border)] shadow-sm'
            : 'opacity-85 hover:opacity-100 hover:bg-[var(--gf-surface-hover)]'
        }`}
        title={`Zoom (${Math.round(zoom * 100)}%) — Ctrl + Rueda del ratón`}
      >
        <Search className="w-4 h-4" />
        <span className="text-[11px] font-semibold tabular-nums">
          {Math.round(zoom * 100)}%
        </span>
      </button>

      {/* Menú Desplegable de Zoom */}
      {isOpen && (
        <div className="absolute right-0 top-[calc(100%+10px)] w-[290px] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-4 shadow-2xl border border-[var(--gf-border-strong)] z-50 bn-popover-in">
          {/* Puntero triangular superior */}
          <div className="absolute -top-2 right-6 w-4 h-4 bg-[var(--gf-capsule-bg)] border-l border-t border-[var(--gf-border-strong)] rotate-45" />

          {/* Cabecera: Zoom + Porcentaje + Restablecer */}
          <div className="flex items-center justify-between mb-3.5">
            <span className="text-xs font-semibold tracking-wider uppercase text-[var(--gf-text-muted)]">
              Nivel de Zoom
            </span>
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold tabular-nums text-[var(--gf-text)]">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={onResetZoom}
                className="p-1 rounded-lg hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text-muted)] hover:text-[var(--gf-text)] transition cursor-pointer"
                title="Restablecer zoom al 100%"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Fila Principal: Botón Menos (-) + Barra Deslizable + Botón Más (+) */}
          <div className="flex items-center gap-3">
            {/* Botón Menos (-) */}
            <button
              type="button"
              disabled={zoom <= minZoom}
              onClick={() => handleStepZoom(-1)}
              className="w-7 h-7 rounded-lg bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] disabled:opacity-30 flex items-center justify-center text-[var(--gf-text)] transition cursor-pointer disabled:cursor-not-allowed shrink-0"
              title="Alejar (Ctrl + Rueda abajo)"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>

            {/* Barra Deslizable */}
            <div className="relative flex-1 h-6 flex items-center">
              <div className="relative w-full h-1.5 bg-[var(--gf-border-strong)] rounded-full overflow-hidden">
                <div
                  className="absolute left-0 top-0 h-full bg-[var(--gf-accent)] rounded-full"
                  style={{ width: `${pct}%` }}
                />
              </div>

              <input
                type="range"
                min={minZoom}
                max={maxZoom}
                step={0.05}
                value={zoom}
                onChange={(e) => onZoomChange(Number(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
              />

              <div
                className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[18px] h-[18px] rounded-full bg-white border-[3.5px] border-[var(--gf-accent)] shadow-[0_2px_6px_rgba(0,0,0,0.45)]"
                style={{ left: `${pct}%` }}
              />
            </div>

            {/* Botón Más (+) */}
            <button
              type="button"
              disabled={zoom >= maxZoom}
              onClick={() => handleStepZoom(1)}
              className="w-7 h-7 rounded-lg bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] disabled:opacity-30 flex items-center justify-center text-[var(--gf-text)] transition cursor-pointer disabled:cursor-not-allowed shrink-0"
              title="Acercar (Ctrl + Rueda arriba)"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Botón Centrar hoja (solo eje horizontal, conserva zoom y posición vertical) */}
          <div className="mt-3 pt-3 border-t border-[var(--gf-border)]">
            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(new CustomEvent('tintel:center-sheet-x'));
              }}
              className="w-full py-1.5 px-3 rounded-lg bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] text-[var(--gf-text-secondary)] hover:text-[var(--gf-text)] text-xs font-medium flex items-center justify-center gap-2 transition cursor-pointer"
              title="Centrar la hoja horizontalmente sin cambiar el zoom ni la altura"
            >
              <MoveHorizontal className="w-3.5 h-3.5 text-[var(--gf-accent)]" />
              <span>Centrar hoja</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
