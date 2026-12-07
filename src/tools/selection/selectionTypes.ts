import type { InkStroke, PageImage, PageTextBox } from '../../types/tintel';

export type LassoModeType = 'freehand' | 'rectangle';

export interface SelectionToolState {
  lassoMode: LassoModeType;
}

export interface SelectionClipboardPayload {
  strokes: InkStroke[];
  images: PageImage[];
  textBoxes: PageTextBox[];
  centerX: number;
  centerY: number;
}

export const DEFAULT_SELECTION_TOOL_STATE: SelectionToolState = {
  lassoMode: 'freehand',
};

const STORAGE_KEY = 'tintel_selection_tool_state_v1';
const EVENT_NAME = 'tintel:selection-tool-updated';

let internalClipboard: SelectionClipboardPayload | null = null;

export function getSelectionClipboard(): SelectionClipboardPayload | null {
  return internalClipboard;
}

export function setSelectionClipboard(payload: SelectionClipboardPayload | null): void {
  internalClipboard = payload;
}

export function loadSelectionToolState(): SelectionToolState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SELECTION_TOOL_STATE;
    const parsed = JSON.parse(raw);
    return {
      lassoMode: parsed.lassoMode === 'rectangle' ? 'rectangle' : 'freehand',
    };
  } catch {
    return DEFAULT_SELECTION_TOOL_STATE;
  }
}

export function saveSelectionToolState(next: SelectionToolState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
  } catch {}
}

export function subscribeSelectionToolState(
  listener: (state: SelectionToolState) => void
): () => void {
  const handler = (e: Event) => {
    const ce = e as CustomEvent<SelectionToolState>;
    if (ce.detail) listener(ce.detail);
  };
  const syncHandler = () => {
    listener(loadSelectionToolState());
  };
  window.addEventListener(EVENT_NAME, handler);
  window.addEventListener('tintel:settings-synced', syncHandler);
  return () => {
    window.removeEventListener(EVENT_NAME, handler);
    window.removeEventListener('tintel:settings-synced', syncHandler);
  };
}
