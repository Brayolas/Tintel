export interface LaserToolState {
  color: string;
  size: number; // Grosor base en px de página (ej. 3 a 12)
  activeSizeSlot: number; // 0 (Pequeño), 1 (Mediano), 2 (Grande)
  sizeSlots: [number, number, number];
}

export const LASER_PRESET_COLORS = [
  '#ff2a2a', // Rojo láser clásico (como en el video)
  '#007aff', // Azul láser
  '#22c55e', // Verde láser
  '#f59e0b', // Ámbar / Naranja
  '#a855f7', // Violeta
  '#ec4899', // Magenta
];

export const DEFAULT_LASER_TOOL_STATE: LaserToolState = {
  color: '#ff2a2a',
  size: 5.5,
  activeSizeSlot: 1,
  sizeSlots: [3.5, 5.5, 8.5],
};

const STORAGE_KEY = 'tintel_laser_tool_state_v1';
const EVENT_NAME = 'tintel:laser-tool-updated';

export function loadLaserToolState(): LaserToolState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_LASER_TOOL_STATE;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_LASER_TOOL_STATE,
      ...parsed,
    };
  } catch {
    return DEFAULT_LASER_TOOL_STATE;
  }
}

export function saveLaserToolState(next: LaserToolState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
  } catch {}
}

export function subscribeLaserToolState(
  listener: (state: LaserToolState) => void
): () => void {
  const handler = (e: Event) => {
    const ce = e as CustomEvent<LaserToolState>;
    if (ce.detail) listener(ce.detail);
  };
  const syncHandler = () => {
    listener(loadLaserToolState());
  };
  window.addEventListener(EVENT_NAME, handler);
  window.addEventListener('tintel:settings-synced', syncHandler);
  return () => {
    window.removeEventListener(EVENT_NAME, handler);
    window.removeEventListener('tintel:settings-synced', syncHandler);
  };
}
