import type { AppTheme, CustomThemeConfig } from '../types/tintel';

export interface ThemeColors {
  id: AppTheme;
  isDark: boolean;

  // Library View
  libraryBg: string;
  librarySidebar: string;
  librarySidebarBorder: string;
  librarySidebarItem: string;
  librarySidebarItemActive: string;
  libraryHeader: string;
  libraryHeaderBorder: string;
  librarySearchBg: string;
  librarySearchBorder: string;
  librarySearchText: string;
  librarySearchPlaceholder: string;
  libraryCardBg: string;
  libraryCardBorder: string;
  libraryCardHover: string;
  libraryTextPrimary: string;
  libraryTextSecondary: string;
  libraryTextMuted: string;

  // Modals
  modalBg: string;
  modalBorder: string;
  modalInputBg: string;
  modalInputBorder: string;
  modalInputText: string;

  // Notebook View
  workspaceBg: string;
  toolbarBg: string;
  toolbarBorder: string;
  toolbarText: string;
  toolbarButtonHover: string;
  toolbarActivePill: string;
  toolbarActivePillText: string;
  capsuleBg: string;
  capsuleBorder: string;
  capsuleText: string;
  popoverBg: string;
  popoverBorder: string;
  popoverText: string;

  // Sidebar & Drawers in Notebook
  notebookSidebarBg: string;
  notebookSidebarBorder: string;
  notebookSidebarText: string;

  // Contextual Floating Action Pill (Selection / Image)
  contextMenuBg: string;
  contextMenuBorder: string;
  contextMenuText: string;

  customAccentColor?: string;
}

export interface ThemeTokenPalette {
  isDark: boolean;
  bg: string;
  workspaceBg: string;
  titlebarBg: string;
  toolbarBg: string;
  sidebarBg: string;
  surface: string;
  surfaceSubtle: string;
  surfaceElevated: string;
  surfaceHover: string;
  capsuleBg: string;
  inputBg: string;
  border: string;
  borderStrong: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentHover: string;
  accentFg: string;
  accentSoft: string;
  accentBorder: string;
  shadow: string;
  symbolColor: string;
}

export const DEFAULT_CUSTOM_THEME: CustomThemeConfig = {
  workspaceBg: '#18181b',
  toolbarBg: '#202024',
  cardBg: '#242428',
  accentColor: '#00a6f4',
  isDark: true,
};

export interface ThemeStarterPreset {
  id: string;
  name: string;
  config: CustomThemeConfig;
}

export const CUSTOM_THEME_STARTERS: ThemeStarterPreset[] = [
  {
    id: 'graphite-pro',
    name: 'Grafito Neutro',
    config: {
      workspaceBg: '#1c1c1c',
      toolbarBg: '#202020',
      cardBg: '#242424',
      accentColor: '#00a6f4',
      isDark: true,
    },
  },
  {
    id: 'cyberpunk',
    name: 'Neón Ciberpunk',
    config: {
      workspaceBg: '#090414',
      toolbarBg: '#160829',
      cardBg: '#210c3d',
      accentColor: '#e879f9',
      isDark: true,
    },
  },
  {
    id: 'emerald',
    name: 'Bosque Esmeralda',
    config: {
      workspaceBg: '#03140c',
      toolbarBg: '#082819',
      cardBg: '#0e3a24',
      accentColor: '#10b981',
      isDark: true,
    },
  },
  {
    id: 'midnight-ocean',
    name: 'Océano Noche',
    config: {
      workspaceBg: '#030c1a',
      toolbarBg: '#081c38',
      cardBg: '#0e2b54',
      accentColor: '#38bdf8',
      isDark: true,
    },
  },
  {
    id: 'mocha',
    name: 'Café Moca & Ámbar',
    config: {
      workspaceBg: '#140d09',
      toolbarBg: '#24160f',
      cardBg: '#342017',
      accentColor: '#f59e0b',
      isDark: true,
    },
  },
  {
    id: 'pastel-lavender',
    name: 'Lavanda & Pastel (Luminoso)',
    config: {
      workspaceBg: '#f3effc',
      toolbarBg: '#eae3f8',
      cardBg: '#ffffff',
      accentColor: '#8b5cf6',
      isDark: false,
    },
  },
  {
    id: 'mint-sage',
    name: 'Menta & Salvia (Luminoso)',
    config: {
      workspaceBg: '#eef6f2',
      toolbarBg: '#dff1e7',
      cardBg: '#ffffff',
      accentColor: '#059669',
      isDark: false,
    },
  },
];

export function normalizeHexColor(hexColor: string | undefined, fallback: string): string {
  const clean = (hexColor || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) return clean.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(clean)) {
    return `#${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`.toLowerCase();
  }
  return fallback;
}

function hexToRgb(hexColor: string): [number, number, number] {
  const full = normalizeHexColor(hexColor, '#18181b').slice(1);
  return [
    parseInt(full.slice(0, 2), 16) || 0,
    parseInt(full.slice(2, 4), 16) || 0,
    parseInt(full.slice(4, 6), 16) || 0,
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g)
    .toString(16)
    .padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`;
}

export function mixHexColors(hexA: string, hexB: string, ratioB: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, ratioB));
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

export function hexToRgba(hexColor: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hexColor);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
}

export function isColorDark(hexColor: string): boolean {
  if (!hexColor) return true;
  const [r, g, b] = hexToRgb(hexColor);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum < 145;
}

export function normalizeAppTheme(raw: unknown): AppTheme {
  if (
    raw === 'dark' ||
    raw === 'light' ||
    raw === 'cobalt-blue' ||
    raw === 'sepia' ||
    raw === 'custom'
  ) {
    return raw;
  }
  return 'dark';
}

export function getThemeTokenPalette(
  theme: AppTheme = 'dark',
  customConfig?: CustomThemeConfig,
  inEditor = false
): ThemeTokenPalette {
  const normalized = normalizeAppTheme(theme);

  if (normalized === 'custom') {
    const cfg = customConfig || DEFAULT_CUSTOM_THEME;
    const workspaceBg = normalizeHexColor(cfg.workspaceBg, DEFAULT_CUSTOM_THEME.workspaceBg);
    const toolbarBg = normalizeHexColor(cfg.toolbarBg, DEFAULT_CUSTOM_THEME.toolbarBg);
    const cardBg = normalizeHexColor(cfg.cardBg, DEFAULT_CUSTOM_THEME.cardBg);
    const accent = normalizeHexColor(cfg.accentColor, DEFAULT_CUSTOM_THEME.accentColor);
    const isDark = cfg.isDark ?? isColorDark(toolbarBg);
    const isAccentDark = isColorDark(accent);

    const surfaceSubtle = isDark
      ? mixHexColors(cardBg, '#000000', 0.22)
      : mixHexColors(cardBg, '#000000', 0.05);
    const surfaceElevated = isDark
      ? mixHexColors(cardBg, '#ffffff', 0.07)
      : mixHexColors(cardBg, '#000000', 0.04);
    const surfaceHover = isDark
      ? mixHexColors(cardBg, '#ffffff', 0.13)
      : mixHexColors(cardBg, '#000000', 0.09);
    const capsuleBg = isDark
      ? mixHexColors(cardBg, '#ffffff', 0.04)
      : mixHexColors(cardBg, '#ffffff', 0.4);
    const inputBg = isDark
      ? mixHexColors(cardBg, '#000000', 0.28)
      : mixHexColors(cardBg, '#ffffff', 0.65);

    return {
      isDark,
      bg: workspaceBg,
      workspaceBg,
      titlebarBg: toolbarBg,
      toolbarBg,
      sidebarBg: cardBg,
      surface: cardBg,
      surfaceSubtle,
      surfaceElevated,
      surfaceHover,
      capsuleBg,
      inputBg,
      border: isDark ? 'rgba(255, 255, 255, 0.13)' : 'rgba(15, 23, 42, 0.14)',
      borderStrong: isDark ? 'rgba(255, 255, 255, 0.23)' : 'rgba(15, 23, 42, 0.24)',
      text: isDark ? '#f4f4f5' : '#0f172a',
      textSecondary: isDark ? '#d4d4d8' : '#334155',
      textMuted: isDark ? '#9ca3af' : '#64748b',
      accent,
      accentHover: isDark
        ? mixHexColors(accent, '#ffffff', 0.14)
        : mixHexColors(accent, '#000000', 0.12),
      accentFg: isAccentDark ? '#ffffff' : '#09090b',
      accentSoft: hexToRgba(accent, isDark ? 0.18 : 0.13),
      accentBorder: hexToRgba(accent, isDark ? 0.52 : 0.42),
      shadow: isDark
        ? '0 18px 44px rgba(0, 0, 0, 0.58)'
        : '0 14px 36px rgba(15, 23, 42, 0.14)',
      symbolColor: isDark ? '#f4f4f5' : '#0f172a',
    };
  }

  if (normalized === 'light') {
    const accent = '#0284c7';
    return {
      isDark: false,
      bg: '#f1f4f9',
      workspaceBg: '#e5eaf2',
      titlebarBg: '#ffffff',
      toolbarBg: '#ffffff',
      sidebarBg: '#f8fafc',
      surface: '#ffffff',
      surfaceSubtle: '#f1f5f9',
      surfaceElevated: '#e2e8f0',
      surfaceHover: '#dbe4ef',
      capsuleBg: '#ffffff',
      inputBg: '#f8fafc',
      border: 'rgba(15, 23, 42, 0.13)',
      borderStrong: 'rgba(15, 23, 42, 0.24)',
      text: '#0f172a',
      textSecondary: '#334155',
      textMuted: '#64748b',
      accent,
      accentHover: '#0369a1',
      accentFg: '#ffffff',
      accentSoft: 'rgba(2, 132, 199, 0.12)',
      accentBorder: 'rgba(2, 132, 199, 0.42)',
      shadow: '0 14px 34px rgba(15, 23, 42, 0.14)',
      symbolColor: '#0f172a',
    };
  }

  if (normalized === 'cobalt-blue') {
    const accent = '#38bdf8';
    return {
      isDark: true,
      bg: '#0b1728',
      workspaceBg: '#081220',
      titlebarBg: inEditor ? '#162d4d' : '#0f213a',
      toolbarBg: '#162d4d',
      sidebarBg: '#10223b',
      surface: '#12243e',
      surfaceSubtle: '#0c1a2e',
      surfaceElevated: '#1a3254',
      surfaceHover: '#223e66',
      capsuleBg: '#142742',
      inputBg: '#091527',
      border: 'rgba(147, 197, 253, 0.18)',
      borderStrong: 'rgba(147, 197, 253, 0.30)',
      text: '#f8fafc',
      textSecondary: '#dbeafe',
      textMuted: '#8eb2db',
      accent,
      accentHover: '#7dd3fc',
      accentFg: '#082032',
      accentSoft: 'rgba(56, 189, 248, 0.18)',
      accentBorder: 'rgba(56, 189, 248, 0.50)',
      shadow: '0 18px 44px rgba(2, 8, 20, 0.65)',
      symbolColor: '#e2e8f0',
    };
  }

  if (normalized === 'sepia') {
    const accent = '#b45309';
    return {
      isDark: false,
      bg: '#f4eee4',
      workspaceBg: '#dfd3c0',
      titlebarBg: inEditor ? '#dcd0bf' : '#ede4d5',
      toolbarBg: '#dcd0bf',
      sidebarBg: '#e8decb',
      surface: '#fbf7f0',
      surfaceSubtle: '#efe6d8',
      surfaceElevated: '#e4d7c3',
      surfaceHover: '#d8c8b0',
      capsuleBg: '#f6efe3',
      inputBg: '#f4ede2',
      border: 'rgba(92, 70, 48, 0.22)',
      borderStrong: 'rgba(92, 70, 48, 0.36)',
      text: '#2a1c11',
      textSecondary: '#473627',
      textMuted: '#7a6654',
      accent,
      accentHover: '#92400e',
      accentFg: '#fff8ee',
      accentSoft: 'rgba(180, 83, 9, 0.14)',
      accentBorder: 'rgba(180, 83, 9, 0.42)',
      shadow: '0 14px 34px rgba(58, 40, 22, 0.18)',
      symbolColor: '#2a1c11',
    };
  }

  // Default: Oscuro (Grafito neutro, diferenciado de Azul Cobalto)
  const accent = '#38bdf8';
  return {
    isDark: true,
    bg: '#121316',
    workspaceBg: '#0d0e11',
    titlebarBg: inEditor ? '#18191d' : '#16171b',
    toolbarBg: '#18191d',
    sidebarBg: '#16171b',
    surface: '#1b1d22',
    surfaceSubtle: '#141519',
    surfaceElevated: '#24262c',
    surfaceHover: '#2d3038',
    capsuleBg: '#1d1f24',
    inputBg: '#121317',
    border: 'rgba(255, 255, 255, 0.13)',
    borderStrong: 'rgba(255, 255, 255, 0.22)',
    text: '#f4f4f5',
    textSecondary: '#d4d4d8',
    textMuted: '#9ca3af',
    accent,
    accentHover: '#7dd3fc',
    accentFg: '#09090b',
    accentSoft: 'rgba(56, 189, 248, 0.18)',
    accentBorder: 'rgba(56, 189, 248, 0.48)',
    shadow: '0 18px 44px rgba(0, 0, 0, 0.62)',
    symbolColor: '#e4e4e7',
  };
}

export function applyThemeCssVariables(
  theme: AppTheme = 'dark',
  customConfig?: CustomThemeConfig,
  inEditor = false
): ThemeTokenPalette {
  const palette = getThemeTokenPalette(theme, customConfig, inEditor);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.style.setProperty('--gf-bg', palette.bg);
    root.style.setProperty('--gf-workspace-bg', palette.workspaceBg);
    root.style.setProperty('--gf-titlebar-bg', palette.titlebarBg);
    root.style.setProperty('--gf-toolbar-bg', palette.toolbarBg);
    root.style.setProperty('--gf-sidebar-bg', palette.sidebarBg);
    root.style.setProperty('--gf-surface', palette.surface);
    root.style.setProperty('--gf-surface-subtle', palette.surfaceSubtle);
    root.style.setProperty('--gf-surface-elevated', palette.surfaceElevated);
    root.style.setProperty('--gf-surface-hover', palette.surfaceHover);
    root.style.setProperty('--gf-capsule-bg', palette.capsuleBg);
    root.style.setProperty('--gf-input-bg', palette.inputBg);
    root.style.setProperty('--gf-border', palette.border);
    root.style.setProperty('--gf-border-strong', palette.borderStrong);
    root.style.setProperty('--gf-text', palette.text);
    root.style.setProperty('--gf-text-secondary', palette.textSecondary);
    root.style.setProperty('--gf-text-muted', palette.textMuted);
    root.style.setProperty('--gf-accent', palette.accent);
    root.style.setProperty('--gf-accent-hover', palette.accentHover);
    root.style.setProperty('--gf-accent-fg', palette.accentFg);
    root.style.setProperty('--gf-accent-soft', palette.accentSoft);
    root.style.setProperty('--gf-accent-border', palette.accentBorder);
    root.style.setProperty('--gf-shadow', palette.shadow);
    root.dataset.tintelTheme = normalizeAppTheme(theme);
    root.dataset.tintelMode = palette.isDark ? 'dark' : 'light';
  }
  return palette;
}

function buildThemeColors(id: AppTheme, p: ThemeTokenPalette): ThemeColors {
  return {
    id,
    isDark: p.isDark,

    libraryBg: 'bg-[var(--gf-bg)]',
    librarySidebar: 'bg-[var(--gf-sidebar-bg)]',
    librarySidebarBorder: 'border-[var(--gf-border)]',
    librarySidebarItem:
      'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]',
    librarySidebarItemActive:
      'bg-[var(--gf-accent-soft)] text-[var(--gf-text)] border border-[var(--gf-accent-border)] shadow-sm',
    libraryHeader: 'bg-[var(--gf-toolbar-bg)] border-b border-[var(--gf-border)]',
    libraryHeaderBorder: 'border-[var(--gf-border)]',
    librarySearchBg: 'bg-[var(--gf-input-bg)]',
    librarySearchBorder: 'border-[var(--gf-border-strong)]',
    librarySearchText: 'text-[var(--gf-text)]',
    librarySearchPlaceholder: 'placeholder-[var(--gf-text-muted)]',
    libraryCardBg: 'bg-[var(--gf-surface)]',
    libraryCardBorder: 'border-[var(--gf-border)]',
    libraryCardHover: 'hover:border-[var(--gf-accent-border)] hover:shadow-xl',
    libraryTextPrimary: 'text-[var(--gf-text)]',
    libraryTextSecondary: 'text-[var(--gf-text-secondary)]',
    libraryTextMuted: 'text-[var(--gf-text-muted)]',

    modalBg: 'bg-[var(--gf-surface)]',
    modalBorder: 'border-[var(--gf-border-strong)]',
    modalInputBg: 'bg-[var(--gf-input-bg)]',
    modalInputBorder: 'border-[var(--gf-border-strong)]',
    modalInputText: 'text-[var(--gf-text)]',

    workspaceBg: 'bg-[var(--gf-workspace-bg)]',
    toolbarBg: 'bg-[var(--gf-toolbar-bg)]',
    toolbarBorder: 'border-[var(--gf-border)]',
    toolbarText: 'text-[var(--gf-text)]',
    toolbarButtonHover: 'hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]',
    toolbarActivePill: 'bg-[var(--gf-accent)]',
    toolbarActivePillText: 'text-[var(--gf-accent-fg)]',
    capsuleBg: 'bg-[var(--gf-capsule-bg)]',
    capsuleBorder: 'border-[var(--gf-border-strong)] shadow-2xl',
    capsuleText: 'text-[var(--gf-text)]',
    popoverBg: 'bg-[var(--gf-surface)]',
    popoverBorder: 'border-[var(--gf-border-strong)] shadow-2xl',
    popoverText: 'text-[var(--gf-text)]',

    notebookSidebarBg: 'bg-[var(--gf-sidebar-bg)]',
    notebookSidebarBorder: 'border-[var(--gf-border)]',
    notebookSidebarText: 'text-[var(--gf-text-secondary)]',

    contextMenuBg: 'bg-[var(--gf-surface)]',
    contextMenuBorder: 'border-[var(--gf-border-strong)] shadow-2xl',
    contextMenuText: 'text-[var(--gf-text)]',
    customAccentColor: p.accent,
  };
}

export function buildCustomTheme(cfg: CustomThemeConfig): ThemeColors {
  return buildThemeColors('custom', getThemeTokenPalette('custom', cfg, false));
}

function buildPresetTheme(id: Exclude<AppTheme, 'custom'>): ThemeColors {
  return buildThemeColors(id, getThemeTokenPalette(id, undefined, false));
}

export const THEME_CONFIGS: Record<AppTheme, ThemeColors> = {
  dark: buildPresetTheme('dark'),
  light: buildPresetTheme('light'),
  'cobalt-blue': buildPresetTheme('cobalt-blue'),
  sepia: buildPresetTheme('sepia'),
  custom: buildCustomTheme(DEFAULT_CUSTOM_THEME),
};

export function getThemeConfig(
  theme: AppTheme = 'dark',
  customConfig?: CustomThemeConfig
): ThemeColors {
  const normalized = normalizeAppTheme(theme);
  if (normalized === 'custom') {
    return buildCustomTheme(customConfig || DEFAULT_CUSTOM_THEME);
  }
  return THEME_CONFIGS[normalized] || THEME_CONFIGS.dark;
}

export function getTitleBarOverlayColors(
  theme: AppTheme = 'dark',
  customConfig?: CustomThemeConfig,
  inEditor = false
): { color: string; symbolColor: string; bgColor: string } {
  const palette = getThemeTokenPalette(theme, customConfig, inEditor);
  return {
    color: palette.titlebarBg,
    symbolColor: palette.symbolColor,
    bgColor: palette.bg,
  };
}
