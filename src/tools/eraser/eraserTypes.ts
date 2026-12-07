export type EraserModeType = 'standard' | 'stroke';

export type EraserTargetFilter = 'all' | 'pen' | 'highlighter' | 'tape';

export interface EraserToolState {
  mode: EraserModeType;
  activeSizeIndex: 0 | 1 | 2;
  /** Radios de borrado en píxeles lógicos de la hoja para los 3 tamaños (Pequeño, Mediano, Grande) */
  radiiPx: [number, number, number];
  /** Filtro selectivo de trazo a borrar */
  targetFilter: EraserTargetFilter;
  /** Compatibilidad heredada; sincronizado con targetFilter === 'highlighter' */
  eraseHighlighterOnly: boolean;
}

export const ERASER_MIN_RADIUS_PX = 4;
export const ERASER_MAX_RADIUS_PX = 80;
export const DEFAULT_ERASER_RADII_PX: [number, number, number] = [10, 22, 46];

export const DEFAULT_ERASER_TOOL_STATE: EraserToolState = {
  mode: 'standard',
  activeSizeIndex: 0,
  radiiPx: [...DEFAULT_ERASER_RADII_PX],
  targetFilter: 'all',
  eraseHighlighterOnly: false,
};

const STORAGE_KEY = 'tintel_eraser_tool_state_v1';
const EVENT_NAME = 'tintel:eraser-tool-updated';

function clampRadius(val: unknown, fallback: number): number {
  const num = Number(val);
  if (Number.isNaN(num) || num <= 0) return fallback;
  return Math.max(ERASER_MIN_RADIUS_PX, Math.min(ERASER_MAX_RADIUS_PX, Math.round(num)));
}

export function loadEraserToolState(): EraserToolState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_ERASER_TOOL_STATE;
    const parsed = JSON.parse(raw);
    const savedRadii = Array.isArray(parsed.radiiPx) ? parsed.radiiPx : [];
    const radiiPx: [number, number, number] = [
      clampRadius(savedRadii[0], DEFAULT_ERASER_RADII_PX[0]),
      clampRadius(savedRadii[1], DEFAULT_ERASER_RADII_PX[1]),
      clampRadius(savedRadii[2], DEFAULT_ERASER_RADII_PX[2]),
    ];
    const targetFilter: EraserTargetFilter =
      parsed.targetFilter === 'pen' ||
      parsed.targetFilter === 'highlighter' ||
      parsed.targetFilter === 'tape' ||
      parsed.targetFilter === 'all'
        ? parsed.targetFilter
        : parsed.eraseHighlighterOnly
        ? 'highlighter'
        : 'all';
    return {
      mode: parsed.mode === 'stroke' ? 'stroke' : 'standard',
      activeSizeIndex:
        parsed.activeSizeIndex === 1 || parsed.activeSizeIndex === 2
          ? parsed.activeSizeIndex
          : 0,
      radiiPx,
      targetFilter,
      eraseHighlighterOnly: targetFilter === 'highlighter',
    };
  } catch {
    return DEFAULT_ERASER_TOOL_STATE;
  }
}

export function saveEraserToolState(next: EraserToolState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
  } catch {}
}

export function subscribeEraserToolState(
  listener: (state: EraserToolState) => void
): () => void {
  const handler = (e: Event) => {
    const ce = e as CustomEvent<EraserToolState>;
    if (ce.detail) listener(ce.detail);
  };
  const syncHandler = () => {
    listener(loadEraserToolState());
  };
  window.addEventListener(EVENT_NAME, handler);
  window.addEventListener('tintel:settings-synced', syncHandler);
  return () => {
    window.removeEventListener(EVENT_NAME, handler);
    window.removeEventListener('tintel:settings-synced', syncHandler);
  };
}
