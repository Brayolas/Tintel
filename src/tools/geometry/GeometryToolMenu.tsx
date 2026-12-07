import React, { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Magnet, RotateCcw, Ruler, Scissors } from 'lucide-react';
import type { IndependentToolMenuProps } from '../types';
import type { StrokeLineStyle } from '../../types/tintel';
import type { GeometryToolMode } from './geometryTypes';
import {
  getScaleBadgeLabel,
  SCALE_RATIO_PRESETS,
  type GeometryMeasurementUnit,
} from './geometryUnits';
import { EditorToolbarLayoutContext } from '../../components/EditorToolbar';
import {
  loadGeometryToolState,
  saveGeometryToolState,
  subscribeGeometryToolState,
  type GeometryToolState,
} from './geometryToolState';
import { GeoToolIcon } from './GeometryIcons';

type OpenGeometryPopover =
  | 'constructions'
  | 'polygon-sides'
  | 'units-scale'
  | 'slot-settings'
  | 'color-picker'
  | null;

const PRESET_SWATCH_COLORS = [
  '#000000',
  '#007aff',
  '#ef4444',
  '#16a34a',
  '#eab308',
  '#9333ea',
  '#ec4899',
  '#f97316',
  '#06b6d4',
  '#ffffff',
];

const PRIMARY_GEO_TOOLS: { id: GeometryToolMode; title: string }[] = [
  { id: 'select', title: 'Seleccionar y mover figura' },
  { id: 'point', title: 'Punto geometrico' },
  { id: 'segment', title: 'Segmento entre dos puntos' },
  { id: 'line', title: 'Recta infinita por dos puntos' },
  { id: 'ray', title: 'Semirrecta desde origen' },
  { id: 'arrow', title: 'Vector / Flecha' },
  { id: 'circle-center', title: 'Circulo desde centro y radio' },
  { id: 'triangle', title: 'Triangulo (3 vertices)' },
  { id: 'rectangle', title: 'Rectangulo' },
  { id: 'regular-polygon', title: 'Poligono regular' },
];

const CONSTRUCTION_TOOLS: { id: GeometryToolMode; label: string }[] = [
  { id: 'perpendicular-bisector', label: 'Mediatriz' },
  { id: 'perpendicular', label: 'Perpendicular' },
  { id: 'parallel', label: 'Paralela' },
  { id: 'angle-bisector', label: 'Bisectriz' },
  { id: 'tangent', label: 'Tangente' },
];

export const GeometryToolMenu: React.FC<IndependentToolMenuProps> = ({
  isActive,
  onToggle,
}) => {
  const [state, setState] = useState<GeometryToolState>(() => loadGeometryToolState());
  const [openPopover, setOpenPopover] = useState<OpenGeometryPopover>(null);
  const [colorPickerMode, setColorPickerMode] = useState<'edit' | 'add'>('edit');
  const [customHexInput, setCustomHexInput] = useState('#000000');
  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const { headerBottom, centerX } = useContext(EditorToolbarLayoutContext);

  useEffect(() => subscribeGeometryToolState((next) => setState(next)), []);

  useEffect(() => {
    if (!isActive) {
      setOpenPopover(null);
    }
  }, [isActive]);

  useEffect(() => {
    const handleCloseTool = () => setOpenPopover(null);
    window.addEventListener('tintel:close-tool-popovers', handleCloseTool);
    return () => window.removeEventListener('tintel:close-tool-popovers', handleCloseTool);
  }, []);

  useEffect(() => {
    if (!openPopover) return;
    window.dispatchEvent(new CustomEvent('tintel:close-toolbar-popovers'));
    const handleOutside = (e: PointerEvent) => {
      if (capsuleRef.current && !capsuleRef.current.contains(e.target as Node)) {
        setOpenPopover(null);
      }
    };
    window.addEventListener('pointerdown', handleOutside);
    return () => window.removeEventListener('pointerdown', handleOutside);
  }, [openPopover]);

  const stateRef = useRef(state);
  stateRef.current = state;

  const updateState = (updater: (prev: GeometryToolState) => GeometryToolState) => {
    const next = updater(stateRef.current);
    stateRef.current = next;
    setState(next);
    saveGeometryToolState(next);
  };

  const currentSlot = state.slots[state.activeSlotIndex] || state.slots[0];
  const activeColor = state.colors[state.activeColorIndex] || state.colors[0] || '#000000';
  const isConstructionActive = CONSTRUCTION_TOOLS.some((c) => c.id === state.mode);
  const activeConstruction = CONSTRUCTION_TOOLS.find((c) => c.id === state.mode);

  const handleSelectMode = (mode: GeometryToolMode) => {
    if (mode === 'regular-polygon') {
      if (state.mode === 'regular-polygon') {
        setOpenPopover((p) => (p === 'polygon-sides' ? null : 'polygon-sides'));
      } else {
        setOpenPopover('polygon-sides');
        updateState((prev) => ({ ...prev, mode }));
      }
      return;
    }
    setOpenPopover(null);
    updateState((prev) => ({ ...prev, mode }));
  };

  const handleSelectSlot = (idx: number) => {
    if (state.activeSlotIndex === idx) {
      setOpenPopover((p) => (p === 'slot-settings' ? null : 'slot-settings'));
      return;
    }
    setOpenPopover(null);
    updateState((prev) => ({ ...prev, activeSlotIndex: idx }));
  };

  const handleUpdateCurrentSlot = (patch: Partial<{ sizeMm: number; lineStyle: StrokeLineStyle }>) => {
    updateState((prev) => {
      const nextSlots = [...prev.slots] as typeof prev.slots;
      nextSlots[prev.activeSlotIndex] = { ...nextSlots[prev.activeSlotIndex], ...patch };
      return { ...prev, slots: nextSlots };
    });
  };

  const handleResetCurrentSlot = () => {
    updateState((prev) => {
      const nextSlots = [...prev.slots] as typeof prev.slots;
      nextSlots[prev.activeSlotIndex] = { ...prev.defaultSlots[prev.activeSlotIndex] };
      return { ...prev, slots: nextSlots };
    });
  };

  const handleSelectColorIndex = (idx: number) => {
    if (state.activeColorIndex === idx) {
      setColorPickerMode('edit');
      setCustomHexInput(state.colors[idx] || '#000000');
      setOpenPopover((p) => (p === 'color-picker' ? null : 'color-picker'));
      return;
    }
    setOpenPopover(null);
    updateState((prev) => ({ ...prev, activeColorIndex: idx }));
  };

  const handleApplyPickerColor = (hex: string) => {
    const normalized = hex.startsWith('#') ? hex : `#${hex}`;
    updateState((prev) => {
      const nextColors = [...prev.colors];
      let targetIdx = prev.activeColorIndex;
      if (colorPickerMode === 'add') {
        nextColors.push(normalized);
        targetIdx = nextColors.length - 1;
      } else {
        nextColors[targetIdx] = normalized;
      }
      return { ...prev, colors: nextColors, activeColorIndex: targetIdx };
    });
    setCustomHexInput(normalized);
  };

  return (
    <div className="relative flex items-center">
      {/* Boton Principal en la Barra Superior */}
      <button
        type="button"
        onClick={onToggle}
        className={`p-1.5 rounded-lg transition cursor-pointer flex items-center justify-center ${
          isActive
            ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] ring-1 ring-[var(--gf-accent-border)] shadow-sm'
            : 'opacity-85 hover:opacity-100 hover:bg-[var(--gf-surface-hover)]'
        }`}
        title="Formas Geometricas (G)"
      >
        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
          <rect
            x="9.5"
            y="4"
            width="7.5"
            height="7.5"
            rx="1"
            stroke="currentColor"
            strokeWidth="1.8"
          />
          <circle cx="8" cy="14.5" r="4.2" stroke="currentColor" strokeWidth="1.8" />
          <path
            d="M17 11.8l3.2 7.2-6.8-2.3 3.6-4.9Z"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {/* Barra Flotante Horizontal Dedicada de Formas Geometricas */}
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
              openPopover ? 'z-[55]' : 'z-40'
            } flex items-center select-none transition-[left] duration-200 max-w-[96vw]`}
            style={{ left: centerX, top: headerBottom + 10 }}
          >
          <div className="relative flex flex-wrap lg:flex-nowrap items-center justify-center gap-1 bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] min-h-[46px] px-2 py-1 rounded-2xl lg:rounded-full shadow-2xl border border-[var(--gf-border-strong)] bn-capsule-in">
            {/* Primitivas directas (iconos estilo Euclidea) */}
            <div className="relative flex items-center gap-0.5">
              {PRIMARY_GEO_TOOLS.map((tool) => {
                const isSel = state.mode === tool.id;
                const isPolygon = tool.id === 'regular-polygon';
                const tooltip = isPolygon
                  ? `${tool.title} (${state.polygonSides} lados)`
                  : tool.title;
                return (
                  <button
                    key={tool.id}
                    type="button"
                    onClick={() => handleSelectMode(tool.id)}
                    className={`relative h-8 ${
                      isPolygon ? 'px-2 gap-1' : 'w-8 justify-center'
                    } rounded-full transition cursor-pointer flex items-center ${
                      isSel
                        ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] shadow-inner'
                        : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                    }`}
                    title={tooltip}
                    aria-label={tooltip}
                  >
                    <GeoToolIcon mode={tool.id} className="w-[18px] h-[18px]" />
                    {isPolygon && (
                      <span className="text-[10px] font-bold leading-none tabular-nums">
                        {state.polygonSides}
                      </span>
                    )}
                    {isPolygon && isSel && (
                      <ChevronDown className="w-3 h-3 opacity-80" />
                    )}
                  </button>
                );
              })}

              {openPopover === 'polygon-sides' && (
                <div className="absolute right-0 top-[calc(100%+12px)] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-xl p-2.5 shadow-2xl border border-[var(--gf-border-strong)] z-50 flex items-center gap-1.5 bn-capsule-in">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--gf-text-muted)] mr-1">
                    Lados
                  </span>
                  {[3, 4, 5, 6, 8].map((sides) => (
                    <button
                      key={sides}
                      type="button"
                      onClick={() => {
                        updateState((prev) => ({
                          ...prev,
                          mode: 'regular-polygon',
                          polygonSides: sides,
                        }));
                        setOpenPopover(null);
                      }}
                      className={`w-7 h-7 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        state.polygonSides === sides
                          ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)]'
                          : 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)]'
                      }`}
                    >
                      {sides}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="w-[1px] h-5 bg-[var(--gf-border)] mx-0.5 hidden lg:block" />

            {/* Menu de Construcciones Euclideas */}
            <div className="relative">
              <button
                type="button"
                onClick={() =>
                  setOpenPopover((p) => (p === 'constructions' ? null : 'constructions'))
                }
                className={`h-8 px-2.5 rounded-full text-[11px] font-medium flex items-center gap-1 transition cursor-pointer whitespace-nowrap ${
                  isConstructionActive
                    ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] font-semibold'
                    : 'bg-[var(--gf-surface-subtle)] text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                }`}
                title="Construcciones euclidianas"
              >
                {activeConstruction && (
                  <GeoToolIcon mode={activeConstruction.id} className="w-4 h-4 shrink-0" />
                )}
                <span>{activeConstruction ? activeConstruction.label : 'Construir'}</span>
                <ChevronDown className="w-3 h-3 opacity-80" />
              </button>

              {openPopover === 'constructions' && (
                <div className="absolute left-0 top-[calc(100%+12px)] w-48 bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-xl p-1.5 shadow-2xl border border-[var(--gf-border-strong)] z-50 space-y-1 bn-capsule-in">
                  {CONSTRUCTION_TOOLS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectMode(item.id)}
                      className={`w-full px-2.5 py-1.5 rounded-lg text-xs text-left transition cursor-pointer flex items-center gap-2 ${
                        state.mode === item.id
                          ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] font-semibold'
                          : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                      }`}
                    >
                      <GeoToolIcon mode={item.id} className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Recortar (Trim) */}
            <button
              type="button"
              onClick={() => handleSelectMode('trim')}
              className={`h-8 px-2.5 rounded-full text-[11px] font-medium flex items-center gap-1 transition cursor-pointer whitespace-nowrap ${
                state.mode === 'trim'
                  ? 'bg-rose-500/80 text-white font-semibold'
                  : 'bg-[var(--gf-surface-subtle)] text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
              }`}
              title="Recortar en interseccion"
            >
              <Scissors className="w-3.5 h-3.5" />
              <span>Recortar</span>
            </button>

            {/* Modo Guia & Iman (Snap) */}
            <button
              type="button"
              onClick={() =>
                updateState((prev) => ({ ...prev, guideMode: !prev.guideMode }))
              }
              className={`h-8 px-2.5 rounded-full text-[11px] font-medium transition cursor-pointer border whitespace-nowrap ${
                state.guideMode
                  ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] border-[var(--gf-accent-border)]'
                  : 'bg-[var(--gf-surface-subtle)] text-[var(--gf-text-muted)] border-[var(--gf-border)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
              }`}
              title="Alternar Modo Guia"
            >
              Guia
            </button>

            <button
              type="button"
              onClick={() =>
                updateState((prev) => ({ ...prev, snapEnabled: !prev.snapEnabled }))
              }
              className={`h-8 px-2 rounded-full text-[11px] font-medium flex items-center gap-1 transition cursor-pointer border whitespace-nowrap ${
                state.snapEnabled
                  ? 'bg-amber-500/25 text-amber-400 border-amber-400/50'
                  : 'bg-[var(--gf-surface-subtle)] text-[var(--gf-text-muted)] border-[var(--gf-border)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
              }`}
              title="Activar o desactivar Iman (Snap)"
            >
              <Magnet className="w-3.5 h-3.5" />
              <span>Iman</span>
            </button>

            {/* Unidades, Escalas y Cotas en vivo */}
            <div className="relative">
              <button
                type="button"
                onClick={() =>
                  setOpenPopover((p) => (p === 'units-scale' ? null : 'units-scale'))
                }
                className={`h-8 px-2.5 rounded-full text-[11px] font-medium flex items-center gap-1 transition cursor-pointer border whitespace-nowrap ${
                  state.showMeasurements
                    ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] border-[var(--gf-accent-border)]'
                    : 'bg-[var(--gf-surface-subtle)] text-[var(--gf-text-muted)] border-[var(--gf-border)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                }`}
                title="Unidades, escala y medidas numericas"
              >
                <Ruler className="w-3.5 h-3.5" />
                <span className="tabular-nums">{getScaleBadgeLabel(state)}</span>
              </button>

              {openPopover === 'units-scale' && (
                <div className="absolute right-0 top-[calc(100%+12px)] w-[278px] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-3.5 shadow-2xl border border-[var(--gf-border-strong)] z-50 space-y-3 bn-capsule-in">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold">Unidades y Escala</span>
                    <button
                      type="button"
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          showMeasurements: !prev.showMeasurements,
                        }))
                      }
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold transition cursor-pointer border ${
                        state.showMeasurements
                          ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] border-[var(--gf-accent-border)]'
                          : 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text-muted)] border-[var(--gf-border)]'
                      }`}
                      title="Mostrar medidas en vivo mientras trazas"
                    >
                      {state.showMeasurements ? 'Al trazar: ON' : 'Al trazar: OFF'}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 bg-[var(--gf-surface-subtle)] border border-[var(--gf-border)] rounded-xl px-2.5 py-1.5">
                    <span className="text-[11px] font-medium text-[var(--gf-text-secondary)]">
                      Medidas en figuras
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          showShapeLabels: !prev.showShapeLabels,
                        }))
                      }
                      className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold transition cursor-pointer border ${
                        state.showShapeLabels
                          ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] border-transparent'
                          : 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text-muted)] border-[var(--gf-border)]'
                      }`}
                      title="Mostrar longitudes y radios sobre las figuras geometricas en lienzo y al exportar"
                    >
                      {state.showShapeLabels ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  <div>
                    <span className="text-[10px] uppercase tracking-wider text-[var(--gf-text-muted)] block mb-1.5 font-semibold">
                      Unidad
                    </span>
                    <div className="grid grid-cols-4 gap-1">
                      {(['mm', 'cm', 'm', 'u'] as GeometryMeasurementUnit[]).map((unit) => (
                        <button
                          key={unit}
                          type="button"
                          onClick={() =>
                            updateState((prev) => ({
                              ...prev,
                              measurementUnit: unit,
                            }))
                          }
                          className={`py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                            state.measurementUnit === unit
                              ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] font-semibold'
                              : 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)]'
                          }`}
                        >
                          {unit}
                        </button>
                      ))}
                    </div>
                  </div>

                  {state.measurementUnit !== 'u' && (
                    <div className="space-y-2 pt-2 border-t border-[var(--gf-border)]">
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            updateState((prev) => ({ ...prev, scaleMode: 'ratio' }))
                          }
                          className={`py-1 rounded-lg text-[11px] transition cursor-pointer ${
                            state.scaleMode === 'ratio'
                              ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] border border-[var(--gf-accent-border)] font-semibold'
                              : 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text-secondary)]'
                          }`}
                        >
                          Escala 1:N
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateState((prev) => ({ ...prev, scaleMode: 'grid' }))
                          }
                          className={`py-1 rounded-lg text-[11px] transition cursor-pointer ${
                            state.scaleMode === 'grid'
                              ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] border border-[var(--gf-accent-border)] font-semibold'
                              : 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text-secondary)]'
                          }`}
                        >
                          Por cuadricula
                        </button>
                      </div>

                      {state.scaleMode === 'ratio' ? (
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap gap-1">
                            {SCALE_RATIO_PRESETS.map((denom) => (
                              <button
                                key={denom}
                                type="button"
                                onClick={() =>
                                  updateState((prev) => ({
                                    ...prev,
                                    scaleDenominator: denom,
                                  }))
                                }
                                className={`px-2 py-1 rounded-md text-[11px] font-mono transition cursor-pointer ${
                                  state.scaleDenominator === denom
                                    ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] font-semibold'
                                    : 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)]'
                                }`}
                              >
                                1:{denom}
                              </button>
                            ))}
                          </div>
                          <label className="flex items-center justify-between gap-2 text-[11px] bg-[var(--gf-input-bg)] border border-[var(--gf-border-strong)] rounded-lg px-2.5 py-1">
                            <span className="opacity-70">Personalizada 1 :</span>
                            <input
                              type="number"
                              min={0.1}
                              max={100000}
                              step={1}
                              value={state.scaleDenominator}
                              onChange={(e) => {
                                const v = Number(e.target.value);
                                if (Number.isFinite(v) && v > 0) {
                                  updateState((prev) => ({ ...prev, scaleDenominator: v }));
                                }
                              }}
                              className="gf-no-spinner w-20 bg-transparent text-right outline-none font-mono"
                            />
                          </label>
                        </div>
                      ) : (
                        <label className="flex items-center justify-between gap-2 text-[11px] bg-[var(--gf-input-bg)] border border-[var(--gf-border-strong)] rounded-lg px-2.5 py-1.5">
                          <span className="opacity-75 whitespace-nowrap">1 cuadro =</span>
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              min={0.01}
                              max={10000}
                              step={0.5}
                              value={state.unitsPerGridCell}
                              onChange={(e) => {
                                const v = Number(e.target.value);
                                if (Number.isFinite(v) && v > 0) {
                                  updateState((prev) => ({
                                    ...prev,
                                    unitsPerGridCell: v,
                                  }));
                                }
                              }}
                              className="gf-no-spinner w-16 bg-transparent text-right outline-none font-mono"
                            />
                            <span className="opacity-75">{state.measurementUnit}</span>
                          </div>
                        </label>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="w-[1px] h-5 bg-[var(--gf-border)] mx-0.5 hidden lg:block" />

            {/* 3 Ranuras de Grosor / Estilo */}
            <div className="relative flex items-center gap-0.5">
              {state.slots.map((slot, idx) => {
                const isSelSlot = state.activeSlotIndex === idx;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleSelectSlot(idx)}
                    className={`w-8 h-8 rounded-lg flex items-center justify-center transition cursor-pointer ${
                      isSelSlot
                        ? 'bg-[var(--gf-surface-elevated)] border border-[var(--gf-border-strong)]'
                        : 'hover:bg-[var(--gf-surface-hover)] border border-transparent'
                    }`}
                    title={`Ranura ${idx + 1} (${idx + 1}) - ${slot.sizeMm.toFixed(2)} mm`}
                  >
                    <svg className="w-4 h-3" viewBox="0 0 24 12" fill="none">
                      <line
                        x1="2"
                        y1="6"
                        x2="22"
                        y2="6"
                        stroke="currentColor"
                        strokeWidth={idx === 0 ? 1.5 : idx === 1 ? 2.6 : 3.8}
                        strokeLinecap="round"
                        strokeDasharray={
                          slot.lineStyle === 'dashed'
                            ? '4 3'
                            : slot.lineStyle === 'dotted'
                            ? '1 3.5'
                            : undefined
                        }
                      />
                    </svg>
                  </button>
                );
              })}

              {openPopover === 'slot-settings' && (
                <div className="absolute right-0 top-[calc(100%+12px)] w-[280px] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-4 shadow-2xl border border-[var(--gf-border-strong)] z-50 bn-capsule-in">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-sm font-semibold tracking-tight">Ajustes Del Trazo</span>
                    <div className="flex items-center gap-1.5 text-xs text-[var(--gf-text-secondary)]">
                      <span className="tabular-nums font-medium">{currentSlot.sizeMm.toFixed(2)} mm</span>
                      <button
                        type="button"
                        onClick={handleResetCurrentSlot}
                        className="p-1 rounded-lg hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text-muted)] hover:text-[var(--gf-text)] transition cursor-pointer"
                        title="Restablecer valores por defecto"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 mb-4">
                    {(
                      [
                        { id: 'solid', label: 'Solido' },
                        { id: 'dashed', label: 'Discontinuo' },
                        { id: 'dotted', label: 'Punteado' },
                      ] as { id: StrokeLineStyle; label: string }[]
                    ).map((styleItem) => (
                      <button
                        key={styleItem.id}
                        type="button"
                        onClick={() => handleUpdateCurrentSlot({ lineStyle: styleItem.id })}
                        className={`py-2 px-1.5 rounded-xl flex items-center justify-center transition cursor-pointer text-[11px] font-medium ${
                          currentSlot.lineStyle === styleItem.id
                            ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] font-semibold'
                            : 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)]'
                        }`}
                      >
                        {styleItem.label}
                      </button>
                    ))}
                  </div>

                  <input
                    type="range"
                    min={state.minMm}
                    max={state.maxMm}
                    step={state.stepMm}
                    value={currentSlot.sizeMm}
                    onChange={(e) =>
                      handleUpdateCurrentSlot({ sizeMm: Number(e.target.value) })
                    }
                    className="w-full cursor-pointer"
                  />
                </div>
              )}
            </div>

            <div className="w-[1px] h-5 bg-[var(--gf-border)] mx-0.5 hidden lg:block" />

            {/* Colores */}
            <div className="relative flex items-center gap-1.5">
              {state.colors.map((hex, idx) => {
                const isSelColor = state.activeColorIndex === idx;
                return (
                  <button
                    key={`${hex}_${idx}`}
                    type="button"
                    onClick={() => handleSelectColorIndex(idx)}
                    className={`w-6 h-6 rounded-full flex items-center justify-center transition cursor-pointer ${
                      isSelColor
                        ? 'ring-2 ring-[var(--gf-accent)] scale-110'
                        : 'border border-[var(--gf-border-strong)] hover:scale-105'
                    }`}
                    style={{ backgroundColor: hex }}
                    title="Seleccionar color"
                  />
                );
              })}

              <button
                type="button"
                onClick={() => {
                  setColorPickerMode('add');
                  setCustomHexInput(activeColor);
                  setOpenPopover((p) => (p === 'color-picker' ? null : 'color-picker'));
                }}
                className="relative w-6 h-6 rounded-full border border-dashed border-[var(--gf-border-strong)] flex items-center justify-center hover:border-[var(--gf-accent)] transition cursor-pointer text-[11px] font-bold text-[var(--gf-text-secondary)]"
                title="Agregar color personalizado"
              >
                +
              </button>

              {openPopover === 'color-picker' && (
                <div className="absolute right-0 top-[calc(100%+12px)] w-[240px] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-3.5 shadow-2xl border border-[var(--gf-border-strong)] z-50 space-y-3 bn-capsule-in">
                  <div className="text-xs font-semibold">Color de forma</div>
                  <div className="grid grid-cols-5 gap-2">
                    {PRESET_SWATCH_COLORS.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => {
                          handleApplyPickerColor(hex);
                          setOpenPopover(null);
                        }}
                        className="w-7 h-7 rounded-full border border-[var(--gf-border-strong)] cursor-pointer hover:scale-110 transition"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                  <div className="flex items-center gap-2 pt-2 border-t border-[var(--gf-border)]">
                    <input
                      type="color"
                      value={/^#[0-9a-fA-F]{6}$/.test(customHexInput) ? customHexInput : '#000000'}
                      onChange={(e) => handleApplyPickerColor(e.target.value)}
                      className="w-8 h-8 rounded border-0 bg-transparent cursor-pointer shrink-0"
                    />
                    <input
                      type="text"
                      value={customHexInput}
                      onChange={(e) => setCustomHexInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && /^#[0-9a-fA-F]{6}$/.test(customHexInput.trim())) {
                          handleApplyPickerColor(customHexInput.trim());
                          setOpenPopover(null);
                        }
                      }}
                      className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-[var(--gf-input-bg)] border border-[var(--gf-border-strong)] text-[var(--gf-text)] text-xs font-mono outline-none focus:border-[var(--gf-accent)]"
                    />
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
