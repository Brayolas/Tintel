import React from 'react';
import {
  Sparkles,
  X,
  Check,
  Palette,
  Sun,
  Moon,
  RotateCcw,
  Sliders,
} from 'lucide-react';
import type { AppTheme, CustomThemeConfig } from '../types/tintel';
import {
  CUSTOM_THEME_STARTERS,
  DEFAULT_CUSTOM_THEME,
  getThemeConfig,
} from '../utils/themeStyles';

interface ThemeModalProps {
  isOpen: boolean;
  onClose: () => void;
  appTheme: AppTheme;
  onSelectTheme: (theme: AppTheme) => void;
  customConfig: CustomThemeConfig;
  onUpdateCustomConfig: (config: CustomThemeConfig) => void;
}

export const ThemeModal: React.FC<ThemeModalProps> = ({
  isOpen,
  onClose,
  appTheme,
  onSelectTheme,
  customConfig,
  onUpdateCustomConfig,
}) => {
  if (!isOpen) return null;

  const currentTheme = getThemeConfig(appTheme, customConfig);

  const themePresets: {
    id: AppTheme;
    label: string;
    desc: string;
    previewBg: string;
    previewCard: string;
    previewAccent?: string;
  }[] = [
    {
      id: 'dark',
      label: 'Oscuro (Grafito)',
      desc: 'Fondo negro grafito para descanso visual y sesiones prolongadas.',
      previewBg: '#121316',
      previewCard: '#1b1d22',
      previewAccent: '#38bdf8',
    },
    {
      id: 'light',
      label: 'Claro (Minimal)',
      desc: 'Diseño minimalista luminoso con alto contraste y claridad.',
      previewBg: '#f8fafc',
      previewCard: '#ffffff',
      previewAccent: '#0284c7',
    },
    {
      id: 'cobalt-blue',
      label: 'Azul Cobalto',
      desc: 'Tono azul cobalto profundo alineado con la identidad visual de Tintel.',
      previewBg: '#0d1b2e',
      previewCard: '#1b355a',
      previewAccent: '#38bdf8',
    },
    {
      id: 'sepia',
      label: 'Sepia / Crema Cálido',
      desc: 'Tono papel antiguo y pergamino cálido para lectura relajada.',
      previewBg: '#f4ede2',
      previewCard: '#fcf8f2',
      previewAccent: '#d97706',
    },
    {
      id: 'custom',
      label: 'Personalizado',
      desc: 'Crea tu propia combinación de colores con selectores libres.',
      previewBg: customConfig.workspaceBg,
      previewCard: customConfig.toolbarBg,
      previewAccent: customConfig.accentColor,
    },
  ];

  const handleColorChange = (key: keyof CustomThemeConfig, value: string) => {
    const updated: CustomThemeConfig = {
      ...customConfig,
      [key]: value,
    };
    onUpdateCustomConfig(updated);
  };

  const toPickerHex = (val: string, fallback: string): string => {
    const clean = (val || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(clean)) return clean;
    if (/^#[0-9a-fA-F]{3}$/.test(clean)) {
      return `#${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`;
    }
    return fallback;
  };

  const handleApplyStarter = (starterConfig: CustomThemeConfig) => {
    onUpdateCustomConfig(starterConfig);
    if (appTheme !== 'custom') {
      onSelectTheme('custom');
    }
  };

  const handleResetToDefault = () => {
    onUpdateCustomConfig(DEFAULT_CUSTOM_THEME);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-md gf-view-enter select-none">
      <div
        className={`w-full max-w-xl max-h-[90vh] flex flex-col rounded-3xl bg-[var(--gf-surface)] border border-[var(--gf-border-strong)] shadow-2xl overflow-hidden transition-colors bn-modal-in`}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-6 py-4 border-b border-[var(--gf-border)] shrink-0"
        >
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/15 text-amber-400 border border-amber-500/25">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h3 className={`text-base font-bold ${currentTheme.libraryTextPrimary}`}>
                Temas Visuales
              </h3>
              <p className={`text-xs ${currentTheme.libraryTextMuted}`}>
                Personaliza la apariencia completa de Tintel
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-[var(--gf-text-muted)] hover:text-[var(--gf-text)] hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
          {/* Theme Presets Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {themePresets.map((t) => {
              const isSelected = appTheme === t.id;
              return (
                <div
                  key={t.id}
                  onClick={() => onSelectTheme(t.id)}
                  className={`p-3 rounded-2xl border-2 transition-all cursor-pointer relative flex flex-col justify-between ${
                    isSelected
                      ? 'border-[var(--gf-accent)] bg-[var(--gf-accent-soft)] shadow-md scale-[1.01]'
                      : 'border-[var(--gf-border)] bg-[var(--gf-surface-subtle)] hover:bg-[var(--gf-surface-elevated)] hover:border-[var(--gf-border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <div
                      className="w-10 h-7 rounded-lg border border-black/30 shadow-inner flex items-center justify-center relative overflow-hidden"
                      style={{ backgroundColor: t.previewBg }}
                    >
                      <div
                        className="w-6 h-4 rounded border border-black/20"
                        style={{ backgroundColor: t.previewCard }}
                      />
                      {t.previewAccent && (
                        <div
                          className="w-1.5 h-1.5 rounded-full absolute bottom-1 right-1"
                          style={{ backgroundColor: t.previewAccent }}
                        />
                      )}
                    </div>
                    {isSelected ? (
                      <div className="w-5 h-5 rounded-full bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] flex items-center justify-center shadow-sm">
                        <Check className="w-3 h-3 stroke-[3]" />
                      </div>
                    ) : t.id === 'custom' ? (
                      <Palette className="w-3.5 h-3.5 text-[var(--gf-accent)] opacity-80" />
                    ) : null}
                  </div>
                  <div>
                    <h4 className={`text-xs font-bold ${currentTheme.libraryTextPrimary}`}>
                      {t.label}
                    </h4>
                    <p
                      className={`text-[10px] ${currentTheme.libraryTextMuted} mt-0.5 line-clamp-2 leading-tight`}
                    >
                      {t.desc}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Custom Theme Editor (Active whenever custom is selected) */}
          {appTheme === 'custom' && (
            <div className="p-4 rounded-2xl border border-[var(--gf-border)] bg-[var(--gf-surface-subtle)] space-y-4 bn-popover-in">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-[var(--gf-accent)]" />
                  <h4 className={`text-xs font-bold ${currentTheme.libraryTextPrimary}`}>
                    Paleta de Colores Personalizada
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={handleResetToDefault}
                  className="flex items-center gap-1 text-[11px] text-[var(--gf-text-muted)] hover:text-[var(--gf-accent)] transition cursor-pointer"
                  title="Restablecer a valores iniciales"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Restablecer</span>
                </button>
              </div>

              {/* Starter Presets Pills */}
              <div>
                <label className={`text-[11px] font-medium ${currentTheme.libraryTextMuted} block mb-2`}>
                  Plantillas Rápidas:
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {CUSTOM_THEME_STARTERS.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => handleApplyStarter(s.config)}
                      className="px-2.5 py-1 rounded-xl text-[11px] font-medium border bg-[var(--gf-surface-elevated)] border-[var(--gf-border)] hover:border-[var(--gf-accent-border)] text-[var(--gf-text)] flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <div
                        className="w-2.5 h-2.5 rounded-full border border-black/25"
                        style={{ backgroundColor: s.config.accentColor }}
                      />
                      <span>{s.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Interactive Color Pickers */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                {/* 1. Fondo de trabajo */}
                <div className="p-2.5 rounded-xl border border-[var(--gf-border)] bg-[var(--gf-surface)] flex items-center justify-between gap-3">
                  <div>
                    <span className={`text-xs font-semibold block ${currentTheme.libraryTextPrimary}`}>
                      Fondo General
                    </span>
                    <span className={`text-[10px] ${currentTheme.libraryTextMuted}`}>
                      Lienzo y biblioteca
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={customConfig.workspaceBg}
                      onChange={(e) => handleColorChange('workspaceBg', e.target.value)}
                      className="w-18 px-1.5 py-0.5 rounded-lg text-[11px] font-mono border border-[var(--gf-border-strong)] bg-[var(--gf-input-bg)] text-[var(--gf-text)] uppercase focus:outline-none focus:border-[var(--gf-accent)]"
                    />
                    <label
                      className="w-7 h-7 rounded-lg border border-black/25 shadow-inner cursor-pointer relative overflow-hidden shrink-0 block"
                      style={{ backgroundColor: toPickerHex(customConfig.workspaceBg, '#18181b') }}
                    >
                      <input
                        type="color"
                        value={toPickerHex(customConfig.workspaceBg, '#18181b')}
                        onChange={(e) => handleColorChange('workspaceBg', e.target.value)}
                        className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                      />
                    </label>
                  </div>
                </div>

                {/* 2. Barras y Cabecera */}
                <div className="p-2.5 rounded-xl border border-[var(--gf-border)] bg-[var(--gf-surface)] flex items-center justify-between gap-3">
                  <div>
                    <span className={`text-xs font-semibold block ${currentTheme.libraryTextPrimary}`}>
                      Barras y Cabecera
                    </span>
                    <span className={`text-[10px] ${currentTheme.libraryTextMuted}`}>
                      Barra superior del editor
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={customConfig.toolbarBg}
                      onChange={(e) => handleColorChange('toolbarBg', e.target.value)}
                      className="w-18 px-1.5 py-0.5 rounded-lg text-[11px] font-mono border border-[var(--gf-border-strong)] bg-[var(--gf-input-bg)] text-[var(--gf-text)] uppercase focus:outline-none focus:border-[var(--gf-accent)]"
                    />
                    <label
                      className="w-7 h-7 rounded-lg border border-black/25 shadow-inner cursor-pointer relative overflow-hidden shrink-0 block"
                      style={{ backgroundColor: toPickerHex(customConfig.toolbarBg, '#202024') }}
                    >
                      <input
                        type="color"
                        value={toPickerHex(customConfig.toolbarBg, '#202024')}
                        onChange={(e) => handleColorChange('toolbarBg', e.target.value)}
                        className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                      />
                    </label>
                  </div>
                </div>

                {/* 3. Paneles y Tarjetas */}
                <div className="p-2.5 rounded-xl border border-[var(--gf-border)] bg-[var(--gf-surface)] flex items-center justify-between gap-3">
                  <div>
                    <span className={`text-xs font-semibold block ${currentTheme.libraryTextPrimary}`}>
                      Paneles y Tarjetas
                    </span>
                    <span className={`text-[10px] ${currentTheme.libraryTextMuted}`}>
                      Lateral, cápsula y popovers
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={customConfig.cardBg}
                      onChange={(e) => handleColorChange('cardBg', e.target.value)}
                      className="w-18 px-1.5 py-0.5 rounded-lg text-[11px] font-mono border border-[var(--gf-border-strong)] bg-[var(--gf-input-bg)] text-[var(--gf-text)] uppercase focus:outline-none focus:border-[var(--gf-accent)]"
                    />
                    <label
                      className="w-7 h-7 rounded-lg border border-black/25 shadow-inner cursor-pointer relative overflow-hidden shrink-0 block"
                      style={{ backgroundColor: toPickerHex(customConfig.cardBg, '#242428') }}
                    >
                      <input
                        type="color"
                        value={toPickerHex(customConfig.cardBg, '#242428')}
                        onChange={(e) => handleColorChange('cardBg', e.target.value)}
                        className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                      />
                    </label>
                  </div>
                </div>

                {/* 4. Color de Acento */}
                <div className="p-2.5 rounded-xl border border-[var(--gf-border)] bg-[var(--gf-surface)] flex items-center justify-between gap-3">
                  <div>
                    <span className={`text-xs font-semibold block ${currentTheme.libraryTextPrimary}`}>
                      Color de Acento
                    </span>
                    <span className={`text-[10px] ${currentTheme.libraryTextMuted}`}>
                      Botones activos y foco
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={customConfig.accentColor}
                      onChange={(e) => handleColorChange('accentColor', e.target.value)}
                      className="w-18 px-1.5 py-0.5 rounded-lg text-[11px] font-mono border border-[var(--gf-border-strong)] bg-[var(--gf-input-bg)] text-[var(--gf-text)] uppercase focus:outline-none focus:border-[var(--gf-accent)]"
                    />
                    <label
                      className="w-7 h-7 rounded-lg border border-black/25 shadow-inner cursor-pointer relative overflow-hidden shrink-0 block"
                      style={{ backgroundColor: toPickerHex(customConfig.accentColor, '#00a6f4') }}
                    >
                      <input
                        type="color"
                        value={toPickerHex(customConfig.accentColor, '#00a6f4')}
                        onChange={(e) => handleColorChange('accentColor', e.target.value)}
                        className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                      />
                    </label>
                  </div>
                </div>
              </div>

              {/* Contraste de Texto / Modo */}
              <div className="p-2.5 rounded-xl border border-[var(--gf-border)] bg-[var(--gf-surface)] flex items-center justify-between">
                <div>
                  <span className={`text-xs font-semibold block ${currentTheme.libraryTextPrimary}`}>
                    Contraste de Textos e Iconos
                  </span>
                  <span className={`text-[10px] ${currentTheme.libraryTextMuted}`}>
                    {customConfig.isDark
                      ? 'Texto claro sobre fondos oscuros'
                      : 'Texto oscuro sobre fondos luminosos'}
                  </span>
                </div>
                <div className="flex items-center gap-1 p-0.5 rounded-xl bg-[var(--gf-surface-subtle)] border border-[var(--gf-border)]">
                  <button
                    type="button"
                    onClick={() => onUpdateCustomConfig({ ...customConfig, isDark: true })}
                    className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                      customConfig.isDark
                        ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] shadow-sm'
                        : 'text-[var(--gf-text-muted)] hover:text-[var(--gf-text)]'
                    }`}
                  >
                    <Moon className="w-3 h-3" />
                    <span>Oscuro</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateCustomConfig({ ...customConfig, isDark: false })}
                    className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                      !customConfig.isDark
                        ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)] shadow-sm'
                        : 'text-[var(--gf-text-muted)] hover:text-[var(--gf-text)]'
                    }`}
                  >
                    <Sun className="w-3 h-3" />
                    <span>Claro</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-3.5 border-t border-[var(--gf-border)] shrink-0">
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--gf-text-muted)]">
            <span>Tema activo:</span>
            <span className="font-semibold text-[var(--gf-accent)] uppercase tracking-wide">
              {appTheme}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] text-xs font-semibold shadow-lg transition cursor-pointer"
          >
            Listo
          </button>
        </div>
      </div>
    </div>
  );
};
