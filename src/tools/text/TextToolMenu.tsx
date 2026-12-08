import React, { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlignCenter, AlignLeft, AlignRight, ChevronDown, List } from 'lucide-react';
import type { IndependentToolMenuProps } from '../types';
import { EditorToolbarLayoutContext } from '../../components/EditorToolbar';
import {
  AVAILABLE_TEXT_FONTS,
  dispatchTextApplyFormat,
  dispatchTextToggleBullets,
  getActiveTextBoxSnapshot,
  loadTextToolStyle,
  saveTextToolStyle,
  subscribeActiveTextBox,
  subscribeTextToolStyle,
  TEXT_COLOR_SWATCHES,
  type ActiveTextBoxSnapshot,
  type TextToolDefaultStyle,
} from './textTypes';

type OpenTextSubMenu = 'font' | 'size' | 'bi' | 'color' | null;

export const TextToolMenu: React.FC<IndependentToolMenuProps> = ({
  isActive,
  onToggle,
}) => {
  const [defaultStyle, setDefaultStyle] = useState<TextToolDefaultStyle>(() =>
    loadTextToolStyle()
  );
  const [activeBox, setActiveBox] = useState<ActiveTextBoxSnapshot | null>(() =>
    getActiveTextBoxSnapshot()
  );
  const [openSubMenu, setOpenSubMenu] = useState<OpenTextSubMenu>(null);
  const [showCustomColorInput, setShowCustomColorInput] = useState(false);
  const [customHexInput, setCustomHexInput] = useState('#000000');
  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const fontSizeUndoCapturedRef = useRef(false);
  const { headerBottom, centerX } = useContext(EditorToolbarLayoutContext);

  useEffect(() => {
    return subscribeTextToolStyle((next) => setDefaultStyle(next));
  }, []);

  useEffect(() => {
    return subscribeActiveTextBox((snap) => setActiveBox(snap));
  }, []);

  const showCapsule = isActive || activeBox !== null;

  useEffect(() => {
    if (!showCapsule) {
      setOpenSubMenu(null);
    }
  }, [showCapsule]);

  useEffect(() => {
    if (openSubMenu !== 'color') {
      setShowCustomColorInput(false);
    }
  }, [openSubMenu]);

  useEffect(() => {
    const handleCloseTool = () => setOpenSubMenu(null);
    window.addEventListener('tintel:close-tool-popovers', handleCloseTool);
    return () => window.removeEventListener('tintel:close-tool-popovers', handleCloseTool);
  }, []);

  useEffect(() => {
    if (!openSubMenu) return;
    window.dispatchEvent(new CustomEvent('tintel:close-toolbar-popovers'));
    const handleOutside = (e: PointerEvent) => {
      if (capsuleRef.current && !capsuleRef.current.contains(e.target as Node)) {
        setOpenSubMenu(null);
      }
    };
    window.addEventListener('pointerdown', handleOutside);
    return () => window.removeEventListener('pointerdown', handleOutside);
  }, [openSubMenu]);

  const effectiveStyle = activeBox?.style || defaultStyle;

  const applyFormatPatch = (
    patch: Partial<TextToolDefaultStyle>,
    actionLabel: string,
    skipHistory = false
  ) => {
    const merged: TextToolDefaultStyle = {
      ...effectiveStyle,
      ...patch,
    };
    saveTextToolStyle(merged);
    if (activeBox) {
      dispatchTextApplyFormat({ patch, actionLabel, skipHistory });
    }
  };

  const handleCycleAlignment = () => {
    const order: ('left' | 'center' | 'right')[] = ['left', 'center', 'right'];
    const curIdx = order.indexOf(effectiveStyle.alignment || 'left');
    const nextAlign = order[(curIdx + 1) % order.length];
    applyFormatPatch({ alignment: nextAlign }, 'Alineación de texto');
  };

  const currentFontShort =
    AVAILABLE_TEXT_FONTS.find((f) => f.value === effectiveStyle.fontFamily)?.label.split(' ')[0] ||
    'Fuente';

  return (
    <div className="relative flex items-center">
      {/* Botón Principal de la Herramienta Texto en la Barra Superior */}
      <button
        type="button"
        onClick={onToggle}
        className={`p-1.5 rounded-lg transition cursor-pointer flex items-center justify-center ${
          isActive
            ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] ring-1 ring-[var(--gf-accent-border)] shadow-sm'
            : 'opacity-85 hover:opacity-100 hover:bg-[var(--gf-surface-hover)]'
        }`}
        title="Herramienta de Texto (T)"
      >
        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
          <rect
            x="4.5"
            y="4.5"
            width="15"
            height="15"
            rx="2.5"
            stroke="currentColor"
            strokeWidth="1.9"
          />
          <circle cx="4.5" cy="12" r="1.9" fill="currentColor" />
          <circle cx="19.5" cy="12" r="1.9" fill="currentColor" />
          <path
            d="M8.5 8.5h7v1.8M8.5 8.5v1.8M12 8.5v7.2M10.2 15.7h3.6"
            stroke="currentColor"
            strokeWidth="1.95"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {/* Cápsula Flotante Superior Unificada (estilo Escritura / Borrador / Geometría) */}
      {showCapsule &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={capsuleRef}
            data-textbox-ui="true"
            onMouseDown={(e) => {
              const t = e.target as HTMLElement | null;
              if (
                t &&
                t.tagName !== 'INPUT' &&
                t.tagName !== 'TEXTAREA' &&
                t.tagName !== 'SELECT'
              ) {
                e.preventDefault();
              }
            }}
            className={`fixed -translate-x-1/2 ${
              openSubMenu ? 'z-[55]' : 'z-40'
            } flex items-center select-none transition-[left] duration-200 max-w-[calc(100vw-16px)]`}
            style={{ left: centerX, top: headerBottom + 10 }}
          >
            <div className="relative flex items-center gap-1 bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] h-[48px] px-2 rounded-full shadow-2xl border border-[var(--gf-border-strong)] bn-capsule-in">
              {/* 1. Selector de Tipografía */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setOpenSubMenu((p) => (p === 'font' ? null : 'font'))}
                  className={`h-[34px] px-2.5 rounded-full flex items-center gap-1.5 text-xs font-medium transition cursor-pointer ${
                    openSubMenu === 'font'
                      ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)]'
                      : 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)]'
                  }`}
                  title="Seleccionar tipografía"
                >
                  <span className="max-w-[74px] truncate">{currentFontShort}</span>
                  <ChevronDown className="w-3.5 h-3.5 opacity-80 shrink-0" />
                </button>

                {openSubMenu === 'font' && (
                  <div className="absolute left-0 top-[calc(100%+10px)] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-2 shadow-2xl border border-[var(--gf-border-strong)] w-60 flex flex-col gap-1 bn-popover-in">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--gf-text-muted)] px-2 py-1">
                      Tipografía
                    </div>
                    {AVAILABLE_TEXT_FONTS.map((f) => (
                      <button
                        key={f.value}
                        type="button"
                        onClick={() => {
                          applyFormatPatch({ fontFamily: f.value }, 'Cambiar fuente');
                          setOpenSubMenu(null);
                        }}
                        className={`px-3 py-1.5 rounded-xl text-left text-xs transition cursor-pointer ${
                          effectiveStyle.fontFamily === f.value
                            ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] font-semibold'
                            : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                        }`}
                        style={{ fontFamily: f.value }}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* 2. Selector de Tamaño de Fuente */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setOpenSubMenu((p) => (p === 'size' ? null : 'size'))}
                  className={`h-[34px] px-2.5 rounded-full font-semibold text-xs tabular-nums transition cursor-pointer ${
                    openSubMenu === 'size'
                      ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)]'
                      : 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)]'
                  }`}
                  title="Tamaño de letra"
                >
                  {effectiveStyle.fontSize} pt
                </button>

                {openSubMenu === 'size' && (
                  <div className="absolute left-1/2 -translate-x-1/2 top-[calc(100%+10px)] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-3 shadow-2xl border border-[var(--gf-border-strong)] w-64 flex flex-col gap-2.5 bn-popover-in">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--gf-text-muted)]">
                      <span>TAMAÑO DE TEXTO</span>
                      <span className="tabular-nums text-[var(--gf-accent)]">
                        {effectiveStyle.fontSize} pt
                      </span>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={72}
                      step={1}
                      value={effectiveStyle.fontSize}
                      onPointerDown={() => {
                        fontSizeUndoCapturedRef.current = false;
                      }}
                      onPointerUp={() => {
                        fontSizeUndoCapturedRef.current = false;
                      }}
                      onChange={(e) => {
                        const shouldSkip = fontSizeUndoCapturedRef.current;
                        fontSizeUndoCapturedRef.current = true;
                        applyFormatPatch(
                          { fontSize: Number(e.target.value) },
                          'Tamaño de fuente',
                          shouldSkip
                        );
                      }}
                      className="w-full cursor-pointer"
                    />
                    <div className="flex items-center justify-between gap-1">
                      {[14, 18, 24, 32, 42, 56].map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() =>
                            applyFormatPatch({ fontSize: sz }, 'Tamaño de fuente')
                          }
                          className={`px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                            effectiveStyle.fontSize === sz
                              ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)]'
                              : 'bg-[var(--gf-surface-elevated)] text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)]'
                          }`}
                        >
                          {sz}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* 3. Estilo BIU */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setOpenSubMenu((p) => (p === 'bi' ? null : 'bi'))}
                  className={`h-[34px] px-2.5 rounded-full flex items-center gap-0.5 transition cursor-pointer ${
                    openSubMenu === 'bi' ||
                    effectiveStyle.bold ||
                    effectiveStyle.italic ||
                    effectiveStyle.underline
                      ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] border border-[var(--gf-accent-border)]'
                      : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                  }`}
                  title="Estilo de texto (Negrita, Cursiva, Subrayado)"
                >
                  <span className="font-extrabold text-sm tracking-tighter">B</span>
                  <span className="italic font-serif text-sm">I</span>
                </button>

                {openSubMenu === 'bi' && (
                  <div className="absolute left-1/2 -translate-x-1/2 top-[calc(100%+10px)] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-xl p-1.5 shadow-2xl border border-[var(--gf-border-strong)] flex items-center gap-1 bn-popover-in">
                    <button
                      type="button"
                      onClick={() =>
                        applyFormatPatch({ bold: !effectiveStyle.bold }, 'Negrita')
                      }
                      className={`w-8 h-8 rounded-lg font-bold text-sm transition cursor-pointer ${
                        effectiveStyle.bold
                          ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)]'
                          : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                      }`}
                      title="Negrita"
                    >
                      B
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        applyFormatPatch({ italic: !effectiveStyle.italic }, 'Cursiva')
                      }
                      className={`w-8 h-8 rounded-lg italic font-serif text-sm transition cursor-pointer ${
                        effectiveStyle.italic
                          ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)]'
                          : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                      }`}
                      title="Cursiva"
                    >
                      I
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        applyFormatPatch({ underline: !effectiveStyle.underline }, 'Subrayado')
                      }
                      className={`w-8 h-8 rounded-lg underline text-sm font-medium transition cursor-pointer ${
                        effectiveStyle.underline
                          ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)]'
                          : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                      }`}
                      title="Subrayado"
                    >
                      U
                    </button>
                  </div>
                )}
              </div>

              {/* 4. Alineación de Párrafo */}
              <button
                type="button"
                onClick={handleCycleAlignment}
                className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)] transition cursor-pointer"
                title="Cambiar alineación (Izquierda / Centro / Derecha)"
              >
                {effectiveStyle.alignment === 'center' ? (
                  <AlignCenter className="w-4 h-4" />
                ) : effectiveStyle.alignment === 'right' ? (
                  <AlignRight className="w-4 h-4" />
                ) : (
                  <AlignLeft className="w-4 h-4" />
                )}
              </button>

              {/* 5. Lista con Viñetas */}
              <button
                type="button"
                disabled={!activeBox}
                onClick={() => dispatchTextToggleBullets()}
                className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)] disabled:opacity-35 disabled:cursor-default transition cursor-pointer"
                title={
                  activeBox
                    ? 'Lista con viñetas'
                    : 'Selecciona o edita un cuadro de texto para aplicar viñetas'
                }
              >
                <List className="w-4 h-4" />
              </button>

              <div className="w-[1px] h-5 bg-[var(--gf-border)] mx-0.5" />

              {/* 6. Color de Texto */}
              <div className="relative pr-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setCustomHexInput(effectiveStyle.color || '#000000');
                    setOpenSubMenu((p) => (p === 'color' ? null : 'color'));
                  }}
                  className="w-6 h-6 rounded-full border-2 border-[var(--gf-border-strong)] shadow-sm transition hover:scale-110 cursor-pointer flex items-center justify-center"
                  style={{ backgroundColor: effectiveStyle.color || '#000000' }}
                  title="Color del texto"
                />

                {openSubMenu === 'color' && (
                  <div className="absolute right-0 top-[calc(100%+12px)] bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] rounded-2xl p-2.5 shadow-2xl border border-[var(--gf-border-strong)] flex flex-col gap-2.5 bn-popover-in">
                    <div className="flex items-center gap-2">
                      {TEXT_COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => {
                            applyFormatPatch({ color: hex }, 'Color de texto');
                            setShowCustomColorInput(false);
                            setOpenSubMenu(null);
                          }}
                          className={`w-6 h-6 rounded-full border transition cursor-pointer shrink-0 ${
                            (effectiveStyle.color || '').toLowerCase() === hex.toLowerCase()
                              ? 'scale-115 ring-2 ring-[var(--gf-accent)] border-[var(--gf-border-strong)]'
                              : 'border-[var(--gf-border-strong)] hover:scale-110'
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}

                      {(() => {
                        const isCustomActive = !TEXT_COLOR_SWATCHES.some(
                          (h) => h.toLowerCase() === (effectiveStyle.color || '').toLowerCase()
                        );
                        return (
                          <button
                            type="button"
                            onClick={() => {
                              setCustomHexInput(effectiveStyle.color || '#000000');
                              setShowCustomColorInput((v) => !v);
                            }}
                            className={`relative w-6 h-6 rounded-full flex items-center justify-center transition cursor-pointer ml-0.5 shrink-0 ${
                              isCustomActive
                                ? 'ring-2 ring-[var(--gf-accent)] border border-[var(--gf-border-strong)] scale-110'
                                : 'border-[1.5px] border-dashed border-[var(--gf-border-strong)] hover:border-[var(--gf-accent)] hover:bg-[var(--gf-surface-hover)]'
                            }`}
                            style={
                              isCustomActive
                                ? { backgroundColor: effectiveStyle.color }
                                : undefined
                            }
                            title="Color personalizado de texto"
                          >
                            <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-[var(--gf-text)] text-[var(--gf-capsule-bg)] flex items-center justify-center text-[10px] font-bold leading-none">
                              +
                            </span>
                          </button>
                        );
                      })()}
                    </div>

                    {showCustomColorInput && (
                      <div className="pt-2 border-t border-[var(--gf-border)] flex items-center gap-2">
                        <input
                          type="color"
                          value={
                            /^#[0-9a-fA-F]{6}$/.test(customHexInput)
                              ? customHexInput
                              : /^#[0-9a-fA-F]{6}$/.test(effectiveStyle.color || '')
                                ? effectiveStyle.color
                                : '#000000'
                          }
                          onChange={(e) => {
                            const hex = e.target.value;
                            setCustomHexInput(hex);
                            applyFormatPatch({ color: hex }, 'Color personalizado de texto', true);
                          }}
                          className="w-7 h-7 rounded-lg border border-[var(--gf-border)] bg-transparent cursor-pointer p-0 shrink-0"
                          title="Selector de color"
                        />
                        <input
                          type="text"
                          value={customHexInput}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCustomHexInput(val);
                            if (/^#[0-9a-fA-F]{6}$/.test(val)) {
                              applyFormatPatch({ color: val }, 'Color personalizado de texto');
                            }
                          }}
                          placeholder="#000000"
                          maxLength={7}
                          className="w-24 px-2 py-1 rounded-lg bg-[var(--gf-input-bg)] border border-[var(--gf-border-strong)] text-xs font-mono text-[var(--gf-text)] outline-none focus:border-[var(--gf-accent)]"
                        />
                      </div>
                    )}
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
