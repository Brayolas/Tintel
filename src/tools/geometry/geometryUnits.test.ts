import { describe, expect, it } from 'vitest';
import {
  formatUnitValue,
  getScaleBadgeLabel,
  GRID_STEP_PX,
  pxToUnit,
  unitToPx,
  type GeometryUnitConfig,
} from './geometryUnits';

describe('geometryUnits conversiones y escalas (mm, cm, m, u)', () => {
  const a4Dims = { width: 820, widthMm: 210 };

  it('convierte a cm y mm en escala 1:1 respetando dimensiones reales de la hoja', () => {
    const cmCfg: GeometryUnitConfig = {
      measurementUnit: 'cm',
      scaleMode: 'ratio',
      scaleDenominator: 1,
      unitsPerGridCell: 1,
    };
    expect(pxToUnit(820, cmCfg, a4Dims)).toBeCloseTo(21.0, 2);
    expect(unitToPx(10, cmCfg, a4Dims)).toBeCloseTo((100 / 210) * 820, 2);
    expect(formatUnitValue(820, cmCfg, a4Dims)).toBe('21 cm');

    const mmCfg: GeometryUnitConfig = { ...cmCfg, measurementUnit: 'mm' };
    expect(pxToUnit(820, mmCfg, a4Dims)).toBeCloseTo(210, 1);
    expect(formatUnitValue(820, mmCfg, a4Dims)).toBe('210 mm');
  });

  it('soporta metros con escala 1:100 y 1:50 con ida y vuelta exacta', () => {
    const m100: GeometryUnitConfig = {
      measurementUnit: 'm',
      scaleMode: 'ratio',
      scaleDenominator: 100,
      unitsPerGridCell: 1,
    };
    // En 1:100, todo el ancho A4 (21 cm) representa 21 metros
    expect(pxToUnit(820, m100, a4Dims)).toBeCloseTo(21, 2);
    const pxFor5m = unitToPx(5, m100, a4Dims);
    expect(pxToUnit(pxFor5m, m100, a4Dims)).toBeCloseTo(5, 4);
    expect(getScaleBadgeLabel(m100)).toBe('m · 1:100');

    const m50: GeometryUnitConfig = { ...m100, scaleDenominator: 50 };
    expect(pxToUnit(820, m50, a4Dims)).toBeCloseTo(10.5, 2);
  });

  it('mantiene precision de milimetros a metros (0.03 m y 0.035 m) en escala 1:1', () => {
    const m1: GeometryUnitConfig = {
      measurementUnit: 'm',
      scaleMode: 'ratio',
      scaleDenominator: 1,
      unitsPerGridCell: 1,
    };
    const px30mm = unitToPx(30, { ...m1, measurementUnit: 'mm' }, a4Dims);
    expect(formatUnitValue(px30mm, m1, a4Dims)).toBe('0.03 m');

    const px35mm = unitToPx(35, { ...m1, measurementUnit: 'mm' }, a4Dims);
    expect(formatUnitValue(px35mm, m1, a4Dims)).toBe('0.035 m');
  });

  it('soporta modo por cuadricula (1 cuadro = X unidades) y unidad abstracta u', () => {
    const gridMeters: GeometryUnitConfig = {
      measurementUnit: 'm',
      scaleMode: 'grid',
      scaleDenominator: 100,
      unitsPerGridCell: 0.5,
    };
    expect(pxToUnit(GRID_STEP_PX * 4, gridMeters, a4Dims)).toBeCloseTo(2, 4);
    expect(unitToPx(3, gridMeters, a4Dims)).toBeCloseTo(GRID_STEP_PX * 6, 4);
    expect(getScaleBadgeLabel(gridMeters)).toBe('m · 1□=0.5');

    const uCfg: GeometryUnitConfig = { ...gridMeters, measurementUnit: 'u' };
    expect(pxToUnit(GRID_STEP_PX * 3, uCfg, a4Dims)).toBeCloseTo(3, 4);
    expect(getScaleBadgeLabel(uCfg)).toBe('u');
  });
});
