import type { ScenePoint } from './scene-data.js';

export type OperatorSurfaceKind = 'land' | 'beach' | 'coast' | 'ocean' | 'outside' | 'unknown';
export interface OperatorPersonInspection {
  point: ScenePoint;
  atRegistered: boolean;
  source: 'registered' | 'source-area' | 'district-model' | 'unavailable';
  kind: OperatorSurfaceKind;
  groundM: number | null;
  areaId: string | number | null;
  areaName: string | null;
  quality: 'estimated' | 'range_only' | 'unavailable';
  depthCm: number | null;
  rangeCm: [number, number] | null;
  reason: string | null;
}
