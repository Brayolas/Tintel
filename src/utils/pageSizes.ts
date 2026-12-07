import type {
  Notebook,
  NotebookPage,
  PageOrientation,
  PageSizePreset,
  PageSizeSpec,
} from '../types/tintel';

export const DEFAULT_PAGE_WIDTH = 820;
export const DEFAULT_PAGE_HEIGHT = 1120;
export const DEFAULT_PAGE_WIDTH_MM = 210;
export const DEFAULT_PAGE_HEIGHT_MM = 297;
export const PX_PER_MM = DEFAULT_PAGE_WIDTH / DEFAULT_PAGE_WIDTH_MM;

export const MIN_CUSTOM_PAGE_MM = 80;
export const MAX_CUSTOM_PAGE_MM = 600;
export const MIN_PAGE_PX = 300;
export const MAX_PAGE_PX = 2400;

interface PresetBaseDef {
  label: string;
  shortLabel: string;
  widthMm: number;
  heightMm: number;
  widthPx: number;
  heightPx: number;
}

export const PAGE_SIZE_PRESETS: Record<Exclude<PageSizePreset, 'custom'>, PresetBaseDef> = {
  a4: {
    label: 'A4 (21 × 29.7 cm)',
    shortLabel: 'A4',
    widthMm: 210,
    heightMm: 297,
    widthPx: 820,
    heightPx: 1120,
  },
  a5: {
    label: 'A5 (14.8 × 21 cm)',
    shortLabel: 'A5',
    widthMm: 148,
    heightMm: 210,
    widthPx: 578,
    heightPx: 820,
  },
  a3: {
    label: 'A3 (29.7 × 42 cm)',
    shortLabel: 'A3',
    widthMm: 297,
    heightMm: 420,
    widthPx: 1160,
    heightPx: 1640,
  },
  letter: {
    label: 'Carta / Letter (21.6 × 27.9 cm)',
    shortLabel: 'Carta',
    widthMm: 215.9,
    heightMm: 279.4,
    widthPx: 843,
    heightPx: 1091,
  },
  legal: {
    label: 'Oficio / Legal (21.6 × 35.6 cm)',
    shortLabel: 'Oficio',
    widthMm: 215.9,
    heightMm: 355.6,
    widthPx: 843,
    heightPx: 1389,
  },
  widescreen: {
    label: 'Panoramica 16:9',
    shortLabel: '16:9',
    widthMm: 167,
    heightMm: 297,
    widthPx: 630,
    heightPx: 1120,
  },
};

export function clampCustomMm(value: number, fallback = DEFAULT_PAGE_WIDTH_MM): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.round(Math.max(MIN_CUSTOM_PAGE_MM, Math.min(MAX_CUSTOM_PAGE_MM, value)) * 10) / 10;
}

export function mmToPagePx(mm: number): number {
  const px = Math.round(mm * PX_PER_MM);
  return Math.max(MIN_PAGE_PX, Math.min(MAX_PAGE_PX, px));
}

export function buildPageSizeSpec(
  preset: PageSizePreset,
  orientation: PageOrientation = 'portrait',
  customWidthMm?: number,
  customHeightMm?: number
): PageSizeSpec {
  if (preset === 'custom') {
    const rawW = clampCustomMm(customWidthMm ?? DEFAULT_PAGE_WIDTH_MM, DEFAULT_PAGE_WIDTH_MM);
    const rawH = clampCustomMm(customHeightMm ?? DEFAULT_PAGE_HEIGHT_MM, DEFAULT_PAGE_HEIGHT_MM);
    const shortMm = Math.min(rawW, rawH);
    const longMm = Math.max(rawW, rawH);
    const useExplicit = customWidthMm !== undefined && customHeightMm !== undefined;
    const widthMm = useExplicit ? rawW : orientation === 'landscape' ? longMm : shortMm;
    const heightMm = useExplicit ? rawH : orientation === 'landscape' ? shortMm : longMm;
    const resolvedOrientation: PageOrientation = widthMm > heightMm ? 'landscape' : 'portrait';
    return {
      preset: 'custom',
      orientation: resolvedOrientation,
      widthMm,
      heightMm,
      widthPx: mmToPagePx(widthMm),
      heightPx: mmToPagePx(heightMm),
    };
  }

  const def = PAGE_SIZE_PRESETS[preset] || PAGE_SIZE_PRESETS.a4;
  if (orientation === 'landscape') {
    return {
      preset,
      orientation: 'landscape',
      widthMm: def.heightMm,
      heightMm: def.widthMm,
      widthPx: def.heightPx,
      heightPx: def.widthPx,
    };
  }
  return {
    preset,
    orientation: 'portrait',
    widthMm: def.widthMm,
    heightMm: def.heightMm,
    widthPx: def.widthPx,
    heightPx: def.heightPx,
  };
}

export interface ResolvedPageDimensions {
  width: number;
  height: number;
  widthMm: number;
  heightMm: number;
  preset: PageSizePreset;
  orientation: PageOrientation;
}

export function resolvePageDimensions(
  page?: Partial<NotebookPage> | null,
  notebook?: Partial<Notebook> | null
): ResolvedPageDimensions {
  const rawW = page?.pageWidth ?? notebook?.defaultPageSize?.widthPx;
  const rawH = page?.pageHeight ?? notebook?.defaultPageSize?.heightPx;
  const width =
    typeof rawW === 'number' && Number.isFinite(rawW) && rawW >= MIN_PAGE_PX && rawW <= MAX_PAGE_PX
      ? Math.round(rawW)
      : DEFAULT_PAGE_WIDTH;
  const height =
    typeof rawH === 'number' && Number.isFinite(rawH) && rawH >= MIN_PAGE_PX && rawH <= MAX_PAGE_PX
      ? Math.round(rawH)
      : DEFAULT_PAGE_HEIGHT;

  const rawWMm = page?.pageWidthMm ?? notebook?.defaultPageSize?.widthMm;
  const rawHMm = page?.pageHeightMm ?? notebook?.defaultPageSize?.heightMm;
  const widthMm =
    typeof rawWMm === 'number' && Number.isFinite(rawWMm) && rawWMm > 0
      ? rawWMm
      : Math.round((width / PX_PER_MM) * 10) / 10;
  const heightMm =
    typeof rawHMm === 'number' && Number.isFinite(rawHMm) && rawHMm > 0
      ? rawHMm
      : Math.round((height / PX_PER_MM) * 10) / 10;

  const preset: PageSizePreset =
    page?.pageSizePreset || notebook?.defaultPageSize?.preset || 'a4';
  const orientation: PageOrientation =
    page?.pageOrientation ||
    notebook?.defaultPageSize?.orientation ||
    (width > height ? 'landscape' : 'portrait');

  return {
    width,
    height,
    widthMm,
    heightMm,
    preset,
    orientation,
  };
}

export function pageToSizeSpec(
  page?: Partial<NotebookPage> | null,
  notebook?: Partial<Notebook> | null
): PageSizeSpec {
  const dims = resolvePageDimensions(page, notebook);
  return {
    preset: dims.preset,
    orientation: dims.orientation,
    widthMm: dims.widthMm,
    heightMm: dims.heightMm,
    widthPx: dims.width,
    heightPx: dims.height,
  };
}

export function formatPageSizeSummary(spec: PageSizeSpec): string {
  if (spec.preset === 'custom') {
    const wCm = Math.round((spec.widthMm / 10) * 10) / 10;
    const hCm = Math.round((spec.heightMm / 10) * 10) / 10;
    return `${wCm}×${hCm} cm`;
  }
  const short = PAGE_SIZE_PRESETS[spec.preset]?.shortLabel || spec.preset.toUpperCase();
  return `${short} ${spec.orientation === 'landscape' ? 'Horiz.' : 'Vert.'}`;
}
