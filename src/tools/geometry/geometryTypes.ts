import type { InkStroke } from '../../types/tintel';

export type GeometryToolMode =
  | 'select'
  | 'point'
  | 'segment'
  | 'line'
  | 'ray'
  | 'arrow'
  | 'circle-center'
  | 'triangle'
  | 'rectangle'
  | 'regular-polygon'
  | 'perpendicular-bisector'
  | 'perpendicular'
  | 'parallel'
  | 'angle-bisector'
  | 'tangent'
  | 'trim';

export interface GeoPoint {
  x: number;
  y: number;
}

export interface GeoLineSpec {
  p1: GeoPoint;
  p2: GeoPoint;
  kind: 'segment' | 'ray' | 'infinite';
  sourceStrokeId?: string;
}

export interface GeoCircleSpec {
  cx: number;
  cy: number;
  r: number;
  isArc?: boolean;
  startAngle?: number;
  endAngle?: number;
  sourceStrokeId?: string;
}

export type SnapKind = 'intersection' | 'vertex' | 'midpoint' | 'on-curve';

export interface SnapResult {
  x: number;
  y: number;
  kind: SnapKind;
  dist: number;
}

export interface TrimPreviewResult {
  targetStrokeId: string;
  removedPoints: GeoPoint[];
  cutPoints: GeoPoint[];
  replacements: InkStroke[];
}

export interface TangentCandidate {
  line: [GeoPoint, GeoPoint];
  tangentPoint: GeoPoint;
}
