import type { StrokeLineStyle } from '../../types/tintel';
import type { GeometryToolMode } from './geometryTypes';
import type { GeometryMeasurementUnit, GeometryScaleMode } from './geometryUnits';

export interface GeometrySlotConfig {
  sizeMm: number;
  lineStyle: StrokeLineStyle;
}

export interface GeometryToolState {
  mode: GeometryToolMode;
  guideMode: boolean;
  snapEnabled: boolean;
  showMeasurements: boolean;
  showShapeLabels: boolean;
  measurementUnit: GeometryMeasurementUnit;
  scaleMode: GeometryScaleMode;
  scaleDenominator: number;
  unitsPerGridCell: number;
  polygonSides: number;
  activeSlotIndex: number;
  slots: [GeometrySlotConfig, GeometrySlotConfig, GeometrySlotConfig];
  defaultSlots: [GeometrySlotConfig, GeometrySlotConfig, GeometrySlotConfig];
  minMm: number;
  maxMm: number;
  stepMm: number;
  activeColorIndex: number;
  colors: string[];
}

export const DEFAULT_GEOMETRY_TOOL_STATE: GeometryToolState = {
  mode: 'segment',
  guideMode: false,
  snapEnabled: true,
  showMeasurements: true,
  showShapeLabels: false,
  measurementUnit: 'cm',
  scaleMode: 'ratio',
  scaleDenominator: 1,
  unitsPerGridCell: 1,
  polygonSides: 5,
  activeSlotIndex: 0,
  slots: [
    { sizeMm: 0.25, lineStyle: 'solid' },
    { sizeMm: 0.45, lineStyle: 'solid' },
    { sizeMm: 0.8, lineStyle: 'solid' },
  ],
  defaultSlots: [
    { sizeMm: 0.25, lineStyle: 'solid' },
    { sizeMm: 0.45, lineStyle: 'solid' },
    { sizeMm: 0.8, lineStyle: 'solid' },
  ],
  minMm: 0.1,
  maxMm: 3.0,
  stepMm: 0.05,
  activeColorIndex: 0,
  colors: ['#000000', '#007aff', '#ef4444', '#16a34a'],
};

const STORAGE_KEY = 'tintel_geometry_tool_v1';
const LEGACY_WRITING_KEY = 'tintel_writing_tool_state_v1';
const EVENT_NAME = 'tintel:geometry-tool-updated';

export function loadGeometryToolState(): GeometryToolState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_GEOMETRY_TOOL_STATE,
        ...parsed,
        minMm: 0.1,
        maxMm: 3.0,
        stepMm: 0.05,
        mode: parsed.mode || 'segment',
        guideMode: Boolean(parsed.guideMode),
        snapEnabled: typeof parsed.snapEnabled === 'boolean' ? parsed.snapEnabled : true,
        showMeasurements:
          typeof parsed.showMeasurements === 'boolean' ? parsed.showMeasurements : true,
        showShapeLabels: Boolean(parsed.showShapeLabels),
        measurementUnit:
          parsed.measurementUnit === 'mm' ||
          parsed.measurementUnit === 'cm' ||
          parsed.measurementUnit === 'm' ||
          parsed.measurementUnit === 'u'
            ? parsed.measurementUnit
            : 'cm',
        scaleMode: parsed.scaleMode === 'grid' ? 'grid' : 'ratio',
        scaleDenominator:
          typeof parsed.scaleDenominator === 'number' &&
          Number.isFinite(parsed.scaleDenominator) &&
          parsed.scaleDenominator > 0
            ? Math.max(0.01, Math.min(100000, parsed.scaleDenominator))
            : 1,
        unitsPerGridCell:
          typeof parsed.unitsPerGridCell === 'number' &&
          Number.isFinite(parsed.unitsPerGridCell) &&
          parsed.unitsPerGridCell > 0
            ? Math.max(0.01, Math.min(10000, parsed.unitsPerGridCell))
            : 1,
        polygonSides: Math.max(3, Math.min(12, Number(parsed.polygonSides) || 5)),
        slots:
          Array.isArray(parsed.slots) && parsed.slots.length === 3
            ? parsed.slots
            : DEFAULT_GEOMETRY_TOOL_STATE.slots,
        colors:
          Array.isArray(parsed.colors) && parsed.colors.length >= 1
            ? parsed.colors
            : DEFAULT_GEOMETRY_TOOL_STATE.colors,
      };
    }

    // Migracion unica desde la configuracion heredada de subTools.shape en Escritura
    const legacyRaw = localStorage.getItem(LEGACY_WRITING_KEY);
    if (legacyRaw) {
      const legacyParsed = JSON.parse(legacyRaw);
      const legacyShape = legacyParsed?.subTools?.shape;
      if (legacyShape && typeof legacyShape === 'object') {
        const migrated: GeometryToolState = {
          ...DEFAULT_GEOMETRY_TOOL_STATE,
          mode: legacyShape.geometryMode || 'segment',
          guideMode: Boolean(legacyShape.geometryGuideMode),
          snapEnabled:
            typeof legacyShape.geometrySnapEnabled === 'boolean'
              ? legacyShape.geometrySnapEnabled
              : true,
          polygonSides: Math.max(
            3,
            Math.min(12, Number(legacyShape.geometryPolygonSides) || 5)
          ),
          slots:
            Array.isArray(legacyShape.slots) && legacyShape.slots.length === 3
              ? legacyShape.slots
              : DEFAULT_GEOMETRY_TOOL_STATE.slots,
          colors:
            Array.isArray(legacyShape.colors) && legacyShape.colors.length >= 1
              ? legacyShape.colors
              : DEFAULT_GEOMETRY_TOOL_STATE.colors,
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
        return migrated;
      }
    }
  } catch {}
  return DEFAULT_GEOMETRY_TOOL_STATE;
}

export function saveGeometryToolState(next: GeometryToolState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
  } catch {}
}

export function subscribeGeometryToolState(
  listener: (state: GeometryToolState) => void
): () => void {
  const handler = (e: Event) => {
    const ce = e as CustomEvent<GeometryToolState>;
    if (ce.detail) listener(ce.detail);
  };
  const syncHandler = () => {
    listener(loadGeometryToolState());
  };
  window.addEventListener(EVENT_NAME, handler);
  window.addEventListener('tintel:settings-synced', syncHandler);
  return () => {
    window.removeEventListener(EVENT_NAME, handler);
    window.removeEventListener('tintel:settings-synced', syncHandler);
  };
}
