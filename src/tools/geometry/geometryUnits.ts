export type GeometryMeasurementUnit = 'mm' | 'cm' | 'm' | 'u';
export type GeometryScaleMode = 'ratio' | 'grid';

export interface GeometryUnitConfig {
  measurementUnit: GeometryMeasurementUnit;
  scaleMode: GeometryScaleMode;
  scaleDenominator: number;
  unitsPerGridCell: number;
}

export interface PageUnitDimensions {
  width: number;
  widthMm: number;
}

export const GRID_STEP_PX = 28;
export const SCALE_RATIO_PRESETS = [1, 10, 20, 50, 100, 200, 500] as const;

export function getSafePxPerMm(pageDims?: PageUnitDimensions): number {
  if (
    pageDims &&
    Number.isFinite(pageDims.width) &&
    pageDims.width > 0 &&
    Number.isFinite(pageDims.widthMm) &&
    pageDims.widthMm > 0
  ) {
    return pageDims.width / pageDims.widthMm;
  }
  return 820 / 210;
}

export function pxToUnit(
  px: number,
  config: GeometryUnitConfig,
  pageDims?: PageUnitDimensions
): number {
  if (!Number.isFinite(px)) return 0;
  if (config.measurementUnit === 'u') {
    return px / GRID_STEP_PX;
  }
  if (config.scaleMode === 'grid') {
    const perCell =
      Number.isFinite(config.unitsPerGridCell) && config.unitsPerGridCell > 0
        ? config.unitsPerGridCell
        : 1;
    return (px / GRID_STEP_PX) * perCell;
  }

  const pxPerMm = getSafePxPerMm(pageDims);
  const ratio =
    Number.isFinite(config.scaleDenominator) && config.scaleDenominator > 0
      ? config.scaleDenominator
      : 1;
  const realMm = (px / pxPerMm) * ratio;

  if (config.measurementUnit === 'mm') return realMm;
  if (config.measurementUnit === 'cm') return realMm / 10;
  return realMm / 1000; // 'm'
}

export function unitToPx(
  value: number,
  config: GeometryUnitConfig,
  pageDims?: PageUnitDimensions
): number {
  if (!Number.isFinite(value)) return 0;
  if (config.measurementUnit === 'u') {
    return value * GRID_STEP_PX;
  }
  if (config.scaleMode === 'grid') {
    const perCell =
      Number.isFinite(config.unitsPerGridCell) && config.unitsPerGridCell > 0
        ? config.unitsPerGridCell
        : 1;
    return (value / perCell) * GRID_STEP_PX;
  }

  const pxPerMm = getSafePxPerMm(pageDims);
  const ratio =
    Number.isFinite(config.scaleDenominator) && config.scaleDenominator > 0
      ? config.scaleDenominator
      : 1;
  const realMm =
    config.measurementUnit === 'mm'
      ? value
      : config.measurementUnit === 'cm'
      ? value * 10
      : value * 1000;
  const paperMm = realMm / ratio;
  return paperMm * pxPerMm;
}

export function formatUnitNumber(
  value: number,
  unit: GeometryMeasurementUnit
): string {
  if (!Number.isFinite(value)) return '0';
  const decimals =
    unit === 'mm' || unit === 'u'
      ? 1
      : unit === 'm'
      ? Math.abs(value) < 1
        ? 3
        : 2
      : 2;
  const rounded = Number(value.toFixed(decimals));
  return String(rounded);
}

export function formatUnitValue(
  px: number,
  config: GeometryUnitConfig,
  pageDims?: PageUnitDimensions
): string {
  const val = pxToUnit(px, config, pageDims);
  return `${formatUnitNumber(val, config.measurementUnit)} ${config.measurementUnit}`;
}

export function getScaleBadgeLabel(config: GeometryUnitConfig): string {
  if (config.measurementUnit === 'u') return 'u';
  if (config.scaleMode === 'grid') {
    const perCell =
      Number.isFinite(config.unitsPerGridCell) && config.unitsPerGridCell > 0
        ? config.unitsPerGridCell
        : 1;
    return `${config.measurementUnit} · 1□=${perCell}`;
  }
  const ratio =
    Number.isFinite(config.scaleDenominator) && config.scaleDenominator > 0
      ? config.scaleDenominator
      : 1;
  return `${config.measurementUnit} · 1:${ratio}`;
}
