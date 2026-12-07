export interface TextToolDefaultStyle {
  fontSize: number;
  fontFamily: string;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  alignment: 'left' | 'center' | 'right';
}

export const DEFAULT_TEXT_TOOL_STYLE: TextToolDefaultStyle = {
  fontSize: 24,
  fontFamily: 'Inter, system-ui, sans-serif',
  color: '#000000',
  bold: false,
  italic: false,
  underline: false,
  alignment: 'left',
};

export const AVAILABLE_TEXT_FONTS: { label: string; value: string }[] = [
  { label: 'Sans Serif (Inter)', value: 'Inter, system-ui, sans-serif' },
  { label: 'Serif Clásica (Georgia)', value: 'Georgia, serif' },
  { label: 'Monoespaciada (JetBrains / Consolas)', value: 'Consolas, monospace' },
  { label: 'Manuscrita (Segoe Print)', value: '"Segoe Print", "Bradley Hand", cursive' },
];

export const TEXT_COLOR_SWATCHES = [
  '#000000',
  '#007aff',
  '#ff0000',
  '#15803d',
  '#eab308',
  '#9333ea',
  '#f97316',
  '#ffffff',
];

const STORAGE_KEY = 'tintel_text_tool_style_v1';
const EVENT_NAME = 'tintel:text-tool-updated';

export function loadTextToolStyle(): TextToolDefaultStyle {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_TEXT_TOOL_STYLE;
    return {
      ...DEFAULT_TEXT_TOOL_STYLE,
      ...JSON.parse(raw),
    };
  } catch {
    return DEFAULT_TEXT_TOOL_STYLE;
  }
}

export function saveTextToolStyle(next: TextToolDefaultStyle): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
  } catch {}
}

export function subscribeTextToolStyle(
  listener: (style: TextToolDefaultStyle) => void
): () => void {
  const handler = (e: Event) => {
    const ce = e as CustomEvent<TextToolDefaultStyle>;
    if (ce.detail) listener(ce.detail);
  };
  const syncHandler = () => {
    listener(loadTextToolStyle());
  };
  window.addEventListener(EVENT_NAME, handler);
  window.addEventListener('tintel:settings-synced', syncHandler);
  return () => {
    window.removeEventListener(EVENT_NAME, handler);
    window.removeEventListener('tintel:settings-synced', syncHandler);
  };
}
