import React, { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, RotateCcw, Trash2 } from 'lucide-react';
import type { IndependentToolMenuProps } from '../types';
import type { StrokeLineStyle } from '../../types/tintel';
import { EditorToolbarLayoutContext } from '../../components/EditorToolbar';
import {
  loadWritingToolState,
  saveWritingToolState,
  subscribeWritingToolState,
  type WritingSubTool,
  type WritingToolState,
} from './writingTypes';

type OpenPopoverType =
  | 'pen-settings'
  | 'highlighter-settings'
  | 'slot-settings'
  | 'color-picker'
  | null;

const PRESET_SWATCH_COLORS = [
  '#007aff',
  '#000000',
  '#ff0000',
  '#ffffff',
  '#eab308',
  '#15803d',
  '#0f766e',
  '#9333ea',
  '#ec4899',
  '#f97316',
  '#06b6d4',
  '#64748b',
];

export const WritingToolMenu: React.FC<IndependentToolMenuProps> = ({
  isActive,
  onToggle,
}) => {
  const [state, setState] = useState<WritingToolState>(() => loadWritingToolState());
  const [openPopover, setOpenPopover] = useState<OpenPopoverType>(null);
  const [colorPickerMode, setColorPickerMode] = useState<'edit' | 'add'>('edit');
  const [customHexInput, setCustomHexInput] = useState('#007aff');

  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const { headerBottom, centerX } = useContext(EditorToolbarLayoutContext);

  useEffect(() => {
    return subscribeWritingToolState((next) => setState(next));
  }, []);

  // Cerrar sub-popovers cuando se desactiva la herramienta
  useEffect(() => {
    if (!isActive) {
      setOpenPopover(null);
    }
  }, [isActive]);

  // Cerrar sub-popovers al recibir evento de barra superior o clic fuera de la cápsula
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

  const updateState = (updater: (prev: WritingToolState) => WritingToolState) => {
    const next = updater(stateRef.current);
    stateRef.current = next;
    setState(next);
    saveWritingToolState(next);
  };

  const activeSub = state.activeSubTool;
  const currentConfig = state.subTools[activeSub];
  const currentSlot = currentConfig.slots[currentConfig.activeSlotIndex] || currentConfig.slots[0];
  const activeColor =
    currentConfig.colors[currentConfig.activeColorIndex] || currentConfig.colors[0] || '#000000';

  const handleSelectSubTool = (sub: WritingSubTool) => {
    if (activeSub === sub) {
      if (sub === 'pen') {
        setOpenPopover((p) => (p === 'pen-settings' ? null : 'pen-settings'));
      } else if (sub === 'highlighter') {
        setOpenPopover((p) =>
          p === 'highlighter-settings' ? null : 'highlighter-settings'
        );
      } else {
        setOpenPopover(null);
      }
      return;
    }
    setOpenPopover(null);
    updateState((prev) => ({
      ...prev,
      activeSubTool: sub,
    }));
  };

  const handleSelectSlot = (slotIdx: number) => {
    if (currentConfig.activeSlotIndex === slotIdx) {
      setOpenPopover((p) => (p === 'slot-settings' ? null : 'slot-settings'));
      return;
    }
    setOpenPopover(null);
    updateState((prev) => ({
      ...prev,
      subTools: {
        ...prev.subTools,
        [activeSub]: {
          ...prev.subTools[activeSub],
          activeSlotIndex: slotIdx,
        },
      },
    }));
  };

  const handleUpdateCurrentSlot = (patch: Partial<{ sizeMm: number; lineStyle: StrokeLineStyle }>) => {
    updateState((prev) => {
      const subCfg = prev.subTools[activeSub];
      const nextSlots = [...subCfg.slots] as typeof subCfg.slots;
      nextSlots[subCfg.activeSlotIndex] = {
        ...nextSlots[subCfg.activeSlotIndex],
        ...patch,
      };
      return {
        ...prev,
        subTools: {
          ...prev.subTools,
          [activeSub]: {
            ...subCfg,
            slots: nextSlots,
          },
        },
      };
    });
  };

  const handleResetCurrentSlot = () => {
    updateState((prev) => {
      const subCfg = prev.subTools[activeSub];
      const defSlot = subCfg.defaultSlots[subCfg.activeSlotIndex];
      const nextSlots = [...subCfg.slots] as typeof subCfg.slots;
      nextSlots[subCfg.activeSlotIndex] = { ...defSlot };
      return {
        ...prev,
        subTools: {
          ...prev.subTools,
          [activeSub]: {
            ...subCfg,
            slots: nextSlots,
          },
        },
      };
    });
  };

  const handleSelectColorIndex = (idx: number) => {
    if (currentConfig.activeColorIndex === idx) {
      setColorPickerMode('edit');
      setCustomHexInput(currentConfig.colors[idx] || '#007aff');
      setOpenPopover((p) => (p === 'color-picker' ? null : 'color-picker'));
      return;
    }
    setOpenPopover(null);
    updateState((prev) => ({
      ...prev,
      subTools: {
        ...prev.subTools,
        [activeSub]: {
          ...prev.subTools[activeSub],
          activeColorIndex: idx,
        },
      },
    }));
  };

  const handleOpenAddColor = () => {
    setColorPickerMode('add');
    setCustomHexInput('#007aff');
    setOpenPopover((p) => (p === 'color-picker' ? null : 'color-picker'));
  };

  const handleApplyColor = (hex: string) => {
    setCustomHexInput(hex);
    updateState((prev) => {
      const subCfg = prev.subTools[activeSub];
      if (colorPickerMode === 'add') {
        const nextColors = [...subCfg.colors, hex];
        return {
          ...prev,
          subTools: {
            ...prev.subTools,
            [activeSub]: {
              ...subCfg,
              colors: nextColors,
              activeColorIndex: nextColors.length - 1,
            },
          },
        };
      } else {
        const nextColors = [...subCfg.colors];
        nextColors[subCfg.activeColorIndex] = hex;
        return {
          ...prev,
          subTools: {
            ...prev.subTools,
            [activeSub]: {
              ...subCfg,
              colors: nextColors,
            },
          },
        };
      }
    });
    if (colorPickerMode === 'add') {
      setColorPickerMode('edit');
    }
  };

  const handleDeleteCurrentColor = () => {
    if (currentConfig.colors.length <= 1) return;
    updateState((prev) => {
      const subCfg = prev.subTools[activeSub];
      const nextColors = subCfg.colors.filter((_, i) => i !== subCfg.activeColorIndex);
      return {
        ...prev,
        subTools: {
          ...prev.subTools,
          [activeSub]: {
            ...subCfg,
            colors: nextColors,
            activeColorIndex: Math.max(0, subCfg.activeColorIndex - 1),
          },
        },
      };
    });
    setOpenPopover(null);
  };

  const isLightHex = (hex: string) => {
    const clean = hex.replace('#', '');
    const r = parseInt(clean.slice(0, 2), 16) || 0;
    const g = parseInt(clean.slice(2, 4), 16) || 0;
    const b = parseInt(clean.slice(4, 6), 16) || 0;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 165;
  };

  const penVariant = state.subTools.pen.penVariant || 'fountain';
  const tipSharpness = state.subTools.pen.tipSharpness ?? 50;
  const pressureSensitivity = state.subTools.pen.pressureSensitivity ?? 50;
  const velocityResponse = state.subTools.pen.velocityResponse ?? 50;
  const penStabilization = state.subTools.pen.stabilization ?? 0;
  const penDrawAndHoldEnabled = state.subTools.pen.drawAndHoldEnabled ?? true;
  const highlighterDrawAndHoldEnabled =
    state.subTools.highlighter.drawAndHoldEnabled ?? true;

  return (
    <div className="relative flex items-center">
      {/* Imagen 1: Botón Principal "Herramienta de Escritura" en la Barra Superior */}
      <button
        type="button"
        onClick={onToggle}
        className={`p-1.5 rounded-lg transition cursor-pointer flex items-center justify-center ${
          isActive
            ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] ring-1 ring-[var(--gf-accent-border)] shadow-sm'
            : 'opacity-85 hover:opacity-100 hover:bg-[var(--gf-surface-hover)]'
        }`}
        title="Herramienta de Escritura (P)"
      >
        {/* Icono exacto de Imagen 1: Lápiz inclinado con trazo en bucle (loop squiggle) */}
        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
          <path
            d="M14.5 4.5a2.12 2.12 0 0 1 3 3L8 17l-4 1 1-4 9.5-9.5Z"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M12.5 6.5l3 3"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <path
            d="M12 18.5c2.2 0 4.5-1 4.5-2.8 0-1.3-1-2.2-2-2.2-1.1 0-1.8.9-1.8 2.1 0 1.8 2 3 4.8 2.6"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {/* Cápsula Flotante Desplegable de la Herramienta de Escritura */}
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
            } flex items-center select-none transition-[left] duration-200`}
            style={{ left: centerX, top: headerBottom + 10 }}
          >
          <div className="flex items-center gap-1.5 bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] px-2.5 py-1.5 rounded-full shadow-2xl border border-[var(--gf-border-strong)] bn-capsule-in">
            {/* 1. Primera Herramienta: Pluma Estilográfica / Bolígrafo */}
            <div className="relative">
              <button
                type="button"
                onClick={() => handleSelectSubTool('pen')}
                className={`h-9 px-2.5 rounded-full flex items-center gap-1 transition cursor-pointer ${
                  activeSub === 'pen'
                    ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] shadow-inner'
                    : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                }`}
                title={
                  penVariant === 'fountain' ? 'Pluma Estilográfica (P)' : 'Bolígrafo (P)'
                }
              >
                {penVariant === 'fountain' ? (
                  /* Icono Pluma Estilográfica */
                  <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
                    <path
                      d="M15.5 4.5l4 4L12 16l-6 1.5L7.5 12l8-7.5Z"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinejoin="round"
                    />
                    <circle cx="11.5" cy="12.5" r="1.2" fill="currentColor" />
                    <path
                      d="M6 17.5l3.5-3.5"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                    {activeSub === 'pen' && (
                      <line
                        x1="6"
                        y1="20.5"
                        x2="15"
                        y2="20.5"
                        stroke={activeColor}
                        strokeWidth="2.4"
                        strokeLinecap="round"
                      />
                    )}
                  </svg>
                ) : (
                  /* Icono Bolígrafo (Imagen 2 y 3) */
                  <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
                    <path
                      d="M14.5 4.5l5 5-7.5 7.5-4.5 1 1-4.5 6-9Z"
                      fill={activeSub === 'pen' ? '#e2e8f0' : 'none'}
                      stroke={activeSub === 'pen' ? '#0f172a' : 'currentColor'}
                      strokeWidth="1.75"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M7.5 18l2-0.5-1.5-1.5L7.5 18Z"
                      fill={activeSub === 'pen' ? activeColor : 'currentColor'}
                    />
                    {activeSub === 'pen' && (
                      <line
                        x1="7"
                        y1="20.5"
                        x2="16"
                        y2="20.5"
                        stroke={activeColor}
                        strokeWidth="2.4"
                        strokeLinecap="round"
                      />
                    )}
                  </svg>
                )}
                {activeSub === 'pen' && (
                  <ChevronDown className="w-3.5 h-3.5 opacity-80" />
                )}
              </button>

              {/* Popover de Pluma Estilográfica / Bolígrafo */}
              {openPopover === 'pen-settings' && (
                <div className="absolute left-0 top-[calc(100%+14px)] w-[340px] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-4 shadow-2xl border border-[var(--gf-border-strong)] z-50 bn-capsule-in">
                  {/* Puntero triangular superior */}
                  <div className="absolute -top-2 left-6 w-4 h-4 bg-[var(--gf-capsule-bg)] border-l border-t border-[var(--gf-border-strong)] rotate-45" />

                  <div className="text-sm font-semibold tracking-tight mb-3">
                    {penVariant === 'fountain' ? 'Pluma Estilográfica' : 'Bolígrafo'}
                  </div>

                  {/* Vista previa de onda S en vivo (refleja grosor, agudeza de punta y dinamismo) */}
                  <div className="h-24 w-full flex items-center justify-center my-1">
                    <svg className="w-56 h-20" viewBox="0 0 220 75" fill="none">
                      {penVariant === 'fountain' ? (
                        <path
                          d={`M 22 38 C 46 ${64 + (tipSharpness / 100) * 6}, 72 ${64 + (tipSharpness / 100) * 6}, 108 36 C 142 ${10 - (tipSharpness / 100) * 4}, 174 ${12 - (tipSharpness / 100) * 4}, 198 34 C 174 ${16 + (pressureSensitivity / 100) * 6}, 144 ${16 + (pressureSensitivity / 100) * 6}, 110 44 C 72 ${70 + (pressureSensitivity / 100) * 5}, 45 ${68 + (pressureSensitivity / 100) * 5}, 22 38 Z`}
                          fill="currentColor"
                          stroke="currentColor"
                          strokeWidth={Math.max(1.2, Math.min(6, currentSlot.sizeMm * 3.8 + (pressureSensitivity / 100) * 1.8))}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ) : (
                        <path
                          d="M 22 38 Q 58 72, 108 36 T 198 36"
                          stroke="currentColor"
                          strokeWidth={Math.max(2.2, currentSlot.sizeMm * 5.2)}
                          strokeLinecap="round"
                          fill="none"
                        />
                      )}
                    </svg>
                  </div>

                  {/* Selector de variante: Pluma Estilográfica vs Bolígrafo */}
                  <div className="grid grid-cols-2 gap-2.5 my-3">
                    <button
                      type="button"
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          subTools: {
                            ...prev.subTools,
                            pen: {
                              ...prev.subTools.pen,
                              penVariant: 'fountain',
                            },
                          },
                        }))
                      }
                      className={`py-2.5 px-3 rounded-xl flex flex-col items-center gap-1.5 transition cursor-pointer ${
                        penVariant === 'fountain'
                          ? 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text)] border border-[var(--gf-accent-border)] shadow-sm'
                          : 'text-[var(--gf-text-muted)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)] border border-transparent'
                      }`}
                    >
                      <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
                        <path
                          d="M15.5 4.5l4 4L12 16l-6 1.5L7.5 12l8-7.5Z"
                          stroke="currentColor"
                          strokeWidth="1.75"
                          strokeLinejoin="round"
                        />
                        <circle cx="11.5" cy="12.5" r="1.2" fill="currentColor" />
                      </svg>
                      <span className="text-xs font-medium">Pluma Estilográfica</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          subTools: {
                            ...prev.subTools,
                            pen: {
                              ...prev.subTools.pen,
                              penVariant: 'ballpoint',
                            },
                          },
                        }))
                      }
                      className={`py-2.5 px-3 rounded-xl flex flex-col items-center gap-1.5 transition cursor-pointer ${
                        penVariant === 'ballpoint'
                          ? 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text)] border border-[var(--gf-accent-border)] shadow-sm'
                          : 'text-[var(--gf-text-muted)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)] border border-transparent'
                      }`}
                    >
                      <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
                        <path
                          d="M14.5 4.5l5 5-7.5 7.5-4.5 1 1-4.5 6-9Z"
                          stroke="currentColor"
                          strokeWidth="1.75"
                          strokeLinejoin="round"
                        />
                      </svg>
                      <span className="text-xs font-medium">Bolígrafo</span>
                    </button>
                  </div>

                  <div className="border-t border-[var(--gf-border)] pt-3 space-y-4">
                    {/* Controles exclusivos de Pluma Estilográfica */}
                    {penVariant === 'fountain' && (
                      <>
                        {/* GROSOR DE LA PUNTA */}
                        <div>
                          <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-[var(--gf-text-muted)] uppercase mb-2.5">
                            <span>Grosor de la punta</span>
                            <span className="tabular-nums">{tipSharpness}%</span>
                          </div>
                          <div className="relative flex items-center px-2">
                            <div className="relative w-full h-1 bg-[var(--gf-border-strong)] rounded-full">
                              <div
                                className="absolute left-0 top-0 h-full bg-[var(--gf-accent)] rounded-full"
                                style={{ width: `${tipSharpness}%` }}
                              />
                              {[0, 25, 50, 75, 100].map((tick) => (
                                <div
                                  key={tick}
                                  className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-0.5 h-2.5 rounded-full ${
                                    tick <= tipSharpness ? 'bg-[var(--gf-accent)]' : 'bg-[var(--gf-border-strong)]'
                                  }`}
                                  style={{ left: `${tick}%` }}
                                />
                              ))}
                              <div
                                className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border-[3px] border-[var(--gf-accent)] shadow"
                                style={{ left: `${tipSharpness}%` }}
                              />
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={25}
                              value={tipSharpness}
                              onChange={(e) =>
                                updateState((prev) => ({
                                  ...prev,
                                  subTools: {
                                    ...prev.subTools,
                                    pen: {
                                      ...prev.subTools.pen,
                                      tipSharpness: Number(e.target.value),
                                    },
                                  },
                                }))
                              }
                              className="absolute inset-0 w-full opacity-0 cursor-pointer"
                            />
                          </div>
                        </div>

                        {/* SENSIBILIDAD A LA PRESIÓN */}
                        <div>
                          <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-[var(--gf-text-muted)] uppercase mb-2.5">
                            <span>Sensibilidad a la presión</span>
                            <span className="tabular-nums">{pressureSensitivity}%</span>
                          </div>
                          <div className="relative flex items-center px-2">
                            <div className="relative w-full h-1 bg-[var(--gf-border-strong)] rounded-full">
                              <div
                                className="absolute left-0 top-0 h-full bg-[var(--gf-accent)] rounded-full"
                                style={{ width: `${pressureSensitivity}%` }}
                              />
                              {[0, 25, 50, 75, 100].map((tick) => (
                                <div
                                  key={tick}
                                  className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-0.5 h-2.5 rounded-full ${
                                    tick <= pressureSensitivity ? 'bg-[var(--gf-accent)]' : 'bg-[var(--gf-border-strong)]'
                                  }`}
                                  style={{ left: `${tick}%` }}
                                />
                              ))}
                              <div
                                className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border-[3px] border-[var(--gf-accent)] shadow"
                                style={{ left: `${pressureSensitivity}%` }}
                              />
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={25}
                              value={pressureSensitivity}
                              onChange={(e) =>
                                updateState((prev) => ({
                                  ...prev,
                                  subTools: {
                                    ...prev.subTools,
                                    pen: {
                                      ...prev.subTools.pen,
                                      pressureSensitivity: Number(e.target.value),
                                    },
                                  },
                                }))
                              }
                              className="absolute inset-0 w-full opacity-0 cursor-pointer"
                            />
                          </div>
                        </div>

                        {/* RESPUESTA A LA VELOCIDAD DEL TRAZADO */}
                        <div>
                          <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-[var(--gf-text-muted)] uppercase mb-2.5">
                            <span>Respuesta a la velocidad</span>
                            <span className="tabular-nums">{velocityResponse}%</span>
                          </div>
                          <div className="relative flex items-center px-2">
                            <div className="relative w-full h-1 bg-[var(--gf-border-strong)] rounded-full">
                              <div
                                className="absolute left-0 top-0 h-full bg-[var(--gf-accent)] rounded-full"
                                style={{ width: `${velocityResponse}%` }}
                              />
                              {[0, 25, 50, 75, 100].map((tick) => (
                                <div
                                  key={tick}
                                  className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-0.5 h-2.5 rounded-full ${
                                    tick <= velocityResponse ? 'bg-[var(--gf-accent)]' : 'bg-[var(--gf-border-strong)]'
                                  }`}
                                  style={{ left: `${tick}%` }}
                                />
                              ))}
                              <div
                                className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border-[3px] border-[var(--gf-accent)] shadow"
                                style={{ left: `${velocityResponse}%` }}
                              />
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={5}
                              value={velocityResponse}
                              onChange={(e) =>
                                updateState((prev) => ({
                                  ...prev,
                                  subTools: {
                                    ...prev.subTools,
                                    pen: {
                                      ...prev.subTools.pen,
                                      velocityResponse: Number(e.target.value),
                                    },
                                  },
                                }))
                              }
                              className="absolute inset-0 w-full opacity-0 cursor-pointer"
                            />
                          </div>
                        </div>
                      </>
                    )}

                    {/* ESTABILIZACIÓN DEL TRAZO */}
                    <div>
                      <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-[var(--gf-text-muted)] uppercase mb-2.5">
                        <span>Estabilización</span>
                        <span className="tabular-nums">{penStabilization}%</span>
                      </div>
                      <div className="relative flex items-center px-2">
                        <div className="relative w-full h-1 bg-[var(--gf-border-strong)] rounded-full">
                          <div
                            className="absolute left-0 top-0 h-full bg-[var(--gf-accent)] rounded-full"
                            style={{ width: `${penStabilization}%` }}
                          />
                          <div
                            className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border-[3px] border-[var(--gf-accent)] shadow"
                            style={{ left: `${penStabilization}%` }}
                          />
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={penStabilization}
                          onChange={(e) =>
                            updateState((prev) => ({
                              ...prev,
                              subTools: {
                                ...prev.subTools,
                                pen: {
                                  ...prev.subTools.pen,
                                  stabilization: Number(e.target.value),
                                },
                              },
                            }))
                          }
                          className="absolute inset-0 w-full opacity-0 cursor-pointer"
                        />
                      </div>
                    </div>

                    {/* DRAW & HOLD INDEPENDIENTE PARA PLUMA */}
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--gf-border)]">
                      <span className="text-[11px] font-semibold tracking-wider text-[var(--gf-text-secondary)] uppercase">
                        Dibujar y mantener
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={penDrawAndHoldEnabled}
                        onClick={() =>
                          updateState((prev) => ({
                            ...prev,
                            subTools: {
                              ...prev.subTools,
                              pen: {
                                ...prev.subTools.pen,
                                drawAndHoldEnabled: !(prev.subTools.pen.drawAndHoldEnabled ?? true),
                              },
                            },
                          }))
                        }
                        className={`relative w-10 h-5.5 rounded-full transition-colors cursor-pointer shrink-0 ${
                          penDrawAndHoldEnabled ? 'bg-[var(--gf-accent)]' : 'bg-[var(--gf-border-strong)]'
                        }`}
                        title="Activar o desactivar Draw & Hold para Pluma"
                      >
                        <span
                          className={`block w-4 h-4 rounded-full bg-white shadow transition-transform ${
                            penDrawAndHoldEnabled ? 'translate-x-5' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 2. Segunda Herramienta: Marcador + Cinta de Estudio (Study Tape) + Draw & Hold */}
            <div className="relative flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleSelectSubTool('highlighter')}
                className={`h-9 px-2.5 rounded-full flex items-center gap-1 justify-center transition cursor-pointer ${
                  activeSub === 'highlighter'
                    ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] shadow-inner'
                    : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                }`}
                title="Marcador (H) — Clic de nuevo para ajustes"
              >
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M14 4l6 6-6.5 6.5-5-5L14 4Z"
                    fill={activeSub === 'highlighter' ? '#84cc16' : 'none'}
                    stroke={activeSub === 'highlighter' ? '#0f172a' : 'currentColor'}
                    strokeWidth="1.75"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M8.5 11.5L6 15.5l2.5 2.5 4-2.5"
                    fill={activeSub === 'highlighter' ? '#a3e635' : 'none'}
                    stroke={activeSub === 'highlighter' ? '#0f172a' : 'currentColor'}
                    strokeWidth="1.75"
                    strokeLinejoin="round"
                  />
                  {activeSub === 'highlighter' && (
                    <path
                      d="M7 20c2 0 3-1 5 0s3 0 5-0.5"
                      stroke={activeColor}
                      strokeWidth="2.2"
                      strokeLinecap="round"
                    />
                  )}
                </svg>
                {activeSub === 'highlighter' && (
                  <ChevronDown className="w-3.5 h-3.5 opacity-80" />
                )}
              </button>

              {openPopover === 'highlighter-settings' && (
                <div className="absolute left-0 top-[calc(100%+14px)] w-[300px] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-4 shadow-2xl border border-[var(--gf-border-strong)] z-50 bn-capsule-in space-y-3.5">
                  <div className="absolute -top-2 left-6 w-4 h-4 bg-[var(--gf-capsule-bg)] border-l border-t border-[var(--gf-border-strong)] rotate-45" />
                  <div className="text-sm font-semibold tracking-tight">
                    Ajustes del Marcador
                  </div>

                  {/* PUNTA DEL MARCADOR */}
                  <div className="pt-1 border-t border-[var(--gf-border)] space-y-2">
                    <span className="text-[11px] font-semibold tracking-wider text-[var(--gf-text-muted)] uppercase block">
                      Punta
                    </span>
                    <div className="grid grid-cols-2 gap-1.5 bg-[var(--gf-surface-subtle)] border border-[var(--gf-border)] p-1 rounded-xl">
                      {(
                        [
                          { id: 'round', label: 'Redonda' },
                          { id: 'chisel', label: 'Biselada' },
                        ] as const
                      ).map((opt) => {
                        const isSel =
                          (state.subTools.highlighter.highlighterTip ?? 'round') === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              updateState((prev) => ({
                                ...prev,
                                subTools: {
                                  ...prev.subTools,
                                  highlighter: {
                                    ...prev.subTools.highlighter,
                                    highlighterTip: opt.id,
                                  },
                                },
                              }))
                            }
                            className={`py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                              isSel
                                ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] font-semibold shadow-sm'
                                : 'text-[var(--gf-text-muted)] hover:text-[var(--gf-text)]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* DRAW & HOLD INDEPENDIENTE PARA MARCADOR */}
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--gf-border)]">
                    <span className="text-[11px] font-semibold tracking-wider text-[var(--gf-text-secondary)] uppercase">
                      Dibujar y mantener
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={highlighterDrawAndHoldEnabled}
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          subTools: {
                            ...prev.subTools,
                            highlighter: {
                              ...prev.subTools.highlighter,
                              drawAndHoldEnabled: !(
                                prev.subTools.highlighter.drawAndHoldEnabled ?? true
                              ),
                            },
                          },
                        }))
                      }
                      className={`relative w-10 h-5.5 rounded-full transition-colors cursor-pointer shrink-0 ${
                        highlighterDrawAndHoldEnabled ? 'bg-[var(--gf-accent)]' : 'bg-[var(--gf-border-strong)]'
                      }`}
                      title="Activar o desactivar Draw & Hold para Marcador"
                    >
                      <span
                        className={`block w-4 h-4 rounded-full bg-white shadow transition-transform ${
                          highlighterDrawAndHoldEnabled ? 'translate-x-5' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>

                  {/* CINTA DE ESTUDIO */}
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--gf-border)]">
                    <span className="text-[11px] font-semibold tracking-wider text-[var(--gf-text-secondary)] uppercase">
                      Cinta de estudio
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(state.subTools.highlighter.studyTapeMode)}
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          subTools: {
                            ...prev.subTools,
                            highlighter: {
                              ...prev.subTools.highlighter,
                              studyTapeMode: !prev.subTools.highlighter.studyTapeMode,
                            },
                          },
                        }))
                      }
                      className={`relative w-10 h-5.5 rounded-full transition-colors cursor-pointer shrink-0 ${
                        state.subTools.highlighter.studyTapeMode ? 'bg-amber-400' : 'bg-[var(--gf-border-strong)]'
                      }`}
                      title="Activar o desactivar Cinta de estudio"
                    >
                      <span
                        className={`block w-4 h-4 rounded-full bg-white shadow transition-transform ${
                          state.subTools.highlighter.studyTapeMode
                            ? 'translate-x-5'
                            : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              )}

              {activeSub === 'highlighter' && (
                <button
                  type="button"
                  onClick={() =>
                    updateState((prev) => ({
                      ...prev,
                      subTools: {
                        ...prev.subTools,
                        highlighter: {
                          ...prev.subTools.highlighter,
                          studyTapeMode: !prev.subTools.highlighter.studyTapeMode,
                        },
                      },
                    }))
                  }
                  className={`h-8 px-2.5 rounded-full text-[11px] font-medium transition cursor-pointer border ${
                    state.subTools.highlighter.studyTapeMode
                      ? 'bg-amber-500/25 text-amber-400 border-amber-400/50'
                      : 'bg-[var(--gf-surface-subtle)] text-[var(--gf-text-secondary)] border-[var(--gf-border)] hover:bg-[var(--gf-surface-hover)]'
                  }`}
                  title="Cinta de Estudio (Study Tape): oculta respuestas y se revela con un toque en modo lectura"
                >
                  Cinta
                </button>
              )}
            </div>

            {/* Separador Vertical */}
            <div className="w-[1px] h-5 bg-[var(--gf-border)] mx-1" />

            {/* 4. Tres Ranuras de Grosor / Estilo de Línea */}
            <div className="relative flex items-center gap-1">
              {currentConfig.slots.map((slot, idx) => {
                const isSelectedSlot = currentConfig.activeSlotIndex === idx;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleSelectSlot(idx)}
                    className={`w-9 h-9 rounded-xl flex items-center justify-center transition cursor-pointer ${
                      isSelectedSlot
                        ? 'bg-[var(--gf-surface-elevated)] border border-[var(--gf-border-strong)]'
                        : 'hover:bg-[var(--gf-surface-hover)] border border-transparent'
                    }`}
                    title={`Ranura de trazo ${idx + 1} (${idx + 1}) — ${slot.sizeMm.toFixed(2)} mm`}
                  >
                    {activeSub === 'highlighter' ? (
                      <span
                        className="rounded-full bg-[var(--gf-text)] block"
                        style={{
                          width: idx === 0 ? 7 : idx === 1 ? 13 : 19,
                          height: idx === 0 ? 7 : idx === 1 ? 13 : 19,
                        }}
                      />
                    ) : (
                      <svg className="w-5 h-4" viewBox="0 0 24 12" fill="none">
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
                    )}
                  </button>
                );
              })}

              {/* Popover "Ajustes Del Trazo" */}
              {openPopover === 'slot-settings' && (
                <div className="absolute left-1/2 -translate-x-1/2 top-[calc(100%+14px)] w-[300px] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-4 shadow-2xl border border-[var(--gf-border-strong)] z-50 bn-capsule-in">
                  {/* Puntero triangular superior alineado a la ranura activa */}
                  <div
                    className="absolute -top-2 w-4 h-4 bg-[var(--gf-capsule-bg)] border-l border-t border-[var(--gf-border-strong)] rotate-45 transition-all"
                    style={{
                      left:
                        currentConfig.activeSlotIndex === 0
                          ? '34%'
                          : currentConfig.activeSlotIndex === 1
                          ? '50%'
                          : '66%',
                    }}
                  />

                  {/* Cabecera: Ajustes Del Trazo + selector preciso 0.01 mm + Reset */}
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-sm font-semibold tracking-tight">
                      Ajustes Del Trazo
                    </span>
                    <div className="flex items-center gap-1.5 text-xs text-[var(--gf-text-secondary)]">
                      <button
                        type="button"
                        onClick={() => {
                          const nextVal = Math.max(
                            currentConfig.minMm,
                            Number((currentSlot.sizeMm - currentConfig.stepMm).toFixed(2))
                          );
                          handleUpdateCurrentSlot({ sizeMm: nextVal });
                        }}
                        className="w-5 h-5 rounded-md bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] text-[var(--gf-text)] font-semibold flex items-center justify-center transition cursor-pointer"
                        title={`Reducir ${currentConfig.stepMm.toFixed(2)} mm`}
                      >
                        -
                      </button>
                      <span className="tabular-nums font-medium min-w-[56px] text-center">
                        {currentSlot.sizeMm.toFixed(2)} mm
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const nextVal = Math.min(
                            currentConfig.maxMm,
                            Number((currentSlot.sizeMm + currentConfig.stepMm).toFixed(2))
                          );
                          handleUpdateCurrentSlot({ sizeMm: nextVal });
                        }}
                        className="w-5 h-5 rounded-md bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] text-[var(--gf-text)] font-semibold flex items-center justify-center transition cursor-pointer"
                        title={`Aumentar ${currentConfig.stepMm.toFixed(2)} mm`}
                      >
                        +
                      </button>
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

                  {/* Selector de Tipo de Línea: Sólido, Discontinuo, Punteado */}
                  <div className="grid grid-cols-3 gap-2 mb-4">
                    {(
                      [
                        { id: 'solid', label: 'Sólido' },
                        { id: 'dashed', label: 'Discontinuo' },
                        { id: 'dotted', label: 'Punteado' },
                      ] as { id: StrokeLineStyle; label: string }[]
                    ).map((styleItem) => {
                      const isSelectedStyle = currentSlot.lineStyle === styleItem.id;
                      return (
                        <button
                          key={styleItem.id}
                          type="button"
                          onClick={() => handleUpdateCurrentSlot({ lineStyle: styleItem.id })}
                          className={`py-3 px-2 rounded-xl flex flex-col items-center gap-2 transition cursor-pointer ${
                            isSelectedStyle
                              ? 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text)] border border-[var(--gf-accent-border)] shadow-sm'
                              : 'text-[var(--gf-text-muted)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)] border border-transparent'
                          }`}
                        >
                          <svg className="w-8 h-3" viewBox="0 0 32 10" fill="none">
                            <line
                              x1="3"
                              y1="5"
                              x2="29"
                              y2="5"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeDasharray={
                                styleItem.id === 'dashed'
                                  ? '5 4'
                                  : styleItem.id === 'dotted'
                                  ? '1 4'
                                  : undefined
                              }
                            />
                          </svg>
                          <span className="text-xs font-medium">{styleItem.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Etiqueta de Grosor */}
                  <div className="text-xs text-[var(--gf-text-muted)] font-medium mb-2.5">
                    {activeSub === 'pen'
                      ? penVariant === 'fountain'
                        ? 'Grosor De La Pluma'
                        : 'Grosor Del Bolígrafo'
                      : activeSub === 'highlighter'
                      ? 'Grosor Del Marcador'
                      : 'Grosor De La Forma'}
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
                      min={currentConfig.minMm}
                      max={currentConfig.maxMm}
                      step={currentConfig.stepMm}
                      value={currentSlot.sizeMm}
                      onChange={(e) =>
                        handleUpdateCurrentSlot({ sizeMm: Number(e.target.value) })
                      }
                      className="absolute inset-0 w-full opacity-0 cursor-pointer"
                    />
                    {(() => {
                      const pct =
                        ((currentSlot.sizeMm - currentConfig.minMm) /
                          (currentConfig.maxMm - currentConfig.minMm)) *
                        100;
                      return (
                        <div
                          className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border-[3.5px] border-[var(--gf-accent)] shadow-md"
                          style={{ left: `calc(6px + ${Math.max(0, Math.min(100, pct)) * 0.95}%)` }}
                        />
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>

            {/* 5. Muestras de Color + Botón Agregar Color (+) */}
            <div className="relative flex items-center gap-1.5 ml-1">
              {currentConfig.colors.map((hex, idx) => {
                const isSelectedColor = currentConfig.activeColorIndex === idx;
                const light = isLightHex(hex);
                return (
                  <button
                    key={`${hex}_${idx}`}
                    type="button"
                    onClick={() => handleSelectColorIndex(idx)}
                    className={`relative rounded-full flex items-center justify-center transition cursor-pointer ${
                      isSelectedColor ? 'w-8 h-8 bg-[var(--gf-surface-elevated)] ring-1 ring-[var(--gf-border-strong)]' : 'w-6 h-6 hover:scale-105'
                    }`}
                    title={`Color ${hex}`}
                  >
                    <span
                      className="w-5 h-5 rounded-full flex items-center justify-center border border-[var(--gf-border-strong)] shadow-sm"
                      style={{ backgroundColor: hex }}
                    >
                      {isSelectedColor && (
                        <ChevronDown
                          className={`w-3 h-3 stroke-[2.5] ${
                            light ? 'text-slate-900' : 'text-white'
                          }`}
                        />
                      )}
                    </span>
                  </button>
                );
              })}

              {/* Botón de Círculo Punteado con '+' para Agregar Color */}
              <button
                type="button"
                onClick={handleOpenAddColor}
                className="relative w-6 h-6 rounded-full border-[1.5px] border-dashed border-[var(--gf-border-strong)] flex items-center justify-center hover:border-[var(--gf-accent)] hover:bg-[var(--gf-surface-hover)] transition cursor-pointer ml-0.5"
                title="Personalizar o agregar color"
              >
                <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-[var(--gf-text)] text-[var(--gf-capsule-bg)] flex items-center justify-center text-[10px] font-bold leading-none">
                  +
                </span>
              </button>

              {/* Popover de Selección / Adición de Color */}
              {openPopover === 'color-picker' && (
                <div className="absolute right-0 top-[calc(100%+14px)] w-60 bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-3.5 shadow-2xl border border-[var(--gf-border-strong)] z-50 space-y-3 bn-capsule-in">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">
                      {colorPickerMode === 'add' ? 'Agregar Nuevo Color' : 'Editar Color Activo'}
                    </span>
                    {colorPickerMode === 'edit' && currentConfig.colors.length > 1 && (
                      <button
                        type="button"
                        onClick={handleDeleteCurrentColor}
                        className="p-1 rounded-lg hover:bg-rose-500/20 text-rose-400 transition cursor-pointer"
                        title="Eliminar este color"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-6 gap-2">
                    {PRESET_SWATCH_COLORS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => handleApplyColor(preset)}
                        className={`w-7 h-7 rounded-full border border-[var(--gf-border-strong)] transition cursor-pointer hover:scale-110 ${
                          customHexInput.toLowerCase() === preset.toLowerCase()
                            ? 'ring-2 ring-[var(--gf-accent)]'
                            : ''
                        }`}
                        style={{ backgroundColor: preset }}
                      />
                    ))}
                  </div>

                  <div className="flex items-center gap-2 pt-1 border-t border-[var(--gf-border)]">
                    <input
                      type="color"
                      value={customHexInput}
                      onChange={(e) => handleApplyColor(e.target.value)}
                      className="w-8 h-8 rounded cursor-pointer bg-transparent border-0"
                    />
                    <span className="text-xs font-mono text-[var(--gf-text-secondary)] uppercase">
                      {customHexInput}
                    </span>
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
