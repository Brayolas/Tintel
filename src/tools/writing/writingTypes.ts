import type {
  HighlighterTipStyle,
  PenVariant,
  StrokeLineStyle,
} from '../../types/tintel';

export type WritingSubTool = 'pen' | 'highlighter';

export interface StrokeSlotConfig {
  sizeMm: number;
  lineStyle: StrokeLineStyle;
}

export interface SubToolSettings {
  activeSlotIndex: number; // 0, 1, 2
  slots: [StrokeSlotConfig, StrokeSlotConfig, StrokeSlotConfig];
  defaultSlots: [StrokeSlotConfig, StrokeSlotConfig, StrokeSlotConfig];
  minMm: number;
  maxMm: number;
  stepMm: number;
  activeColorIndex: number;
  colors: string[];
  stabilization: number; // 0 - 100
  penVariant?: PenVariant; // 'fountain' | 'ballpoint'
  tipSharpness?: number; // 0, 25, 50, 75, 100
  pressureSensitivity?: number; // 0, 25, 50, 75, 100
  /** Respuesta a la velocidad del trazado (0 - 100): trazo lento más grueso, rápido más fino */
  velocityResponse?: number;
  /** Draw & Hold: mantener quieto ~380 ms al final del trazo para encajar rectas, flechas y figuras */
  drawAndHoldEnabled?: boolean;
  studyTapeMode?: boolean; // true = marcador dibuja cinta opaca revelable al toque (Study Tape)
  highlighterTip?: HighlighterTipStyle; // 'round' | 'chisel' (punta redonda o biselada)
}

export interface WritingToolState {
  activeSubTool: WritingSubTool;
  subTools: Record<WritingSubTool, SubToolSettings>;
}

export const DEFAULT_WRITING_TOOL_STATE: WritingToolState = {
  activeSubTool: 'pen',
  subTools: {
    pen: {
      activeSlotIndex: 0,
      slots: [
        { sizeMm: 0.2, lineStyle: 'solid' },
        { sizeMm: 0.3, lineStyle: 'solid' },
        { sizeMm: 0.4, lineStyle: 'solid' },
      ],
      defaultSlots: [
        { sizeMm: 0.2, lineStyle: 'solid' },
        { sizeMm: 0.3, lineStyle: 'solid' },
        { sizeMm: 0.4, lineStyle: 'solid' },
      ],
      minMm: 0.1,
      maxMm: 2.0,
      stepMm: 0.01,
      activeColorIndex: 1, // Negro seleccionado por defecto como en Imagen 2
      colors: ['#007aff', '#000000', '#ff0000', '#ffffff'],
      stabilization: 0,
      penVariant: 'fountain',
      tipSharpness: 50,
      pressureSensitivity: 50,
      velocityResponse: 50,
      drawAndHoldEnabled: true,
    },
    highlighter: {
      activeSlotIndex: 0,
      slots: [
        { sizeMm: 2.0, lineStyle: 'solid' },
        { sizeMm: 4.5, lineStyle: 'solid' },
        { sizeMm: 8.0, lineStyle: 'solid' },
      ],
      defaultSlots: [
        { sizeMm: 2.0, lineStyle: 'solid' },
        { sizeMm: 4.5, lineStyle: 'solid' },
        { sizeMm: 8.0, lineStyle: 'solid' },
      ],
      minMm: 1.0,
      maxMm: 12.0,
      stepMm: 0.01,
      activeColorIndex: 0, // Amarillo seleccionado por defecto como en Imagen 5
      colors: ['#eab308', '#15803d', '#0f766e'],
      stabilization: 0,
      drawAndHoldEnabled: true,
      studyTapeMode: false,
      highlighterTip: 'round',
    },
  },
};

const STORAGE_KEY = 'tintel_writing_tool_state_v1';
const EVENT_NAME = 'tintel:writing-tool-updated';

export function loadWritingToolState(): WritingToolState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_WRITING_TOOL_STATE;
    const parsed = JSON.parse(raw);
    const rawPen = parsed.subTools?.pen || {};
    const parsedVelocityResponse =
      typeof rawPen.velocityResponse === 'number' && Number.isFinite(rawPen.velocityResponse)
        ? Math.max(0, Math.min(100, rawPen.velocityResponse))
        : DEFAULT_WRITING_TOOL_STATE.subTools.pen.velocityResponse ?? 50;

    return {
      activeSubTool: parsed.activeSubTool === 'highlighter' ? 'highlighter' : 'pen',
      subTools: {
        pen: {
          ...DEFAULT_WRITING_TOOL_STATE.subTools.pen,
          ...rawPen,
          stepMm: 0.01,
          stabilization: Math.max(
            0,
            Math.min(100, Number(rawPen.stabilization) || 0)
          ),
          velocityResponse: parsedVelocityResponse,
          drawAndHoldEnabled:
            typeof rawPen.drawAndHoldEnabled === 'boolean'
              ? rawPen.drawAndHoldEnabled
              : true,
        },
        highlighter: {
          ...DEFAULT_WRITING_TOOL_STATE.subTools.highlighter,
          ...(parsed.subTools?.highlighter || {}),
          stepMm: 0.01,
          stabilization: 0,
          studyTapeMode: Boolean(parsed.subTools?.highlighter?.studyTapeMode),
          highlighterTip:
            parsed.subTools?.highlighter?.highlighterTip === 'chisel' ? 'chisel' : 'round',
          drawAndHoldEnabled:
            typeof parsed.subTools?.highlighter?.drawAndHoldEnabled === 'boolean'
              ? parsed.subTools.highlighter.drawAndHoldEnabled
              : true,
        },
      },
    };
  } catch {
    return DEFAULT_WRITING_TOOL_STATE;
  }
}

export function saveWritingToolState(next: WritingToolState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
  } catch {}
}

export function subscribeWritingToolState(
  listener: (state: WritingToolState) => void
): () => void {
  const handler = (e: Event) => {
    const ce = e as CustomEvent<WritingToolState>;
    if (ce.detail) listener(ce.detail);
  };
  const syncHandler = () => {
    listener(loadWritingToolState());
  };
  window.addEventListener(EVENT_NAME, handler);
  window.addEventListener('tintel:settings-synced', syncHandler);
  return () => {
    window.removeEventListener(EVENT_NAME, handler);
    window.removeEventListener('tintel:settings-synced', syncHandler);
  };
}

/**
 * Convierte el grosor en milímetros (mm) a píxeles de lienzo (px)
 * Calibrado con la escala de cuadricula estandar (0.20, 0.30, 0.40 mm)
 */
export function mmToPx(mm: number, subTool: WritingSubTool | 'shape'): number {
  if (subTool === 'highlighter') {
    return Math.max(6, mm * 4.5);
  }
  return Math.max(0.85, mm * 8.6);
}

export type { HighlighterTipStyle, PenVariant, StrokeLineStyle };
