import type { GuardianSceneInput, ScenePoint } from './scene-data.js';
import type { OperatorSurfaceKind } from './operator-inspection.js';

export type FamilyAvatar = 'adult-male' | 'elderly-female';
export type FamilyViewpoint = 'overview' | 'near' | 'top';
export interface FamilyProfile {
  avatar?: FamilyAvatar;
  /** Physical display height, 80–220 cm inclusive. Defaults to 170. */
  heightCm?: number;
}
export interface FamilySelection extends FamilyProfile {
  /** Omit for the registration, null for unavailable GPS, or pass a WGS84 point to sample. */
  samplePoint?: ScenePoint | null;
  locationLabel?: string;
}
export interface FamilyPointInput extends FamilyProfile {
  location: { label: string; point: ScenePoint | null; siteId?: string };
  depthCm: number | null;
  depthRangeCm?: readonly [number, number] | null;
  dataMode?: 'fixture' | 'live';
  reason?: string | null;
}
export interface FamilyReading {
  point: ScenePoint | null;
  kind: OperatorSurfaceKind;
  source: 'registered' | 'provided' | 'source-area' | 'district-model' | 'unavailable';
  quality: 'estimated' | 'range_only' | 'unavailable';
  depthCm: number | null;
  rangeCm: [number, number] | null;
  reason: string | null;
  groundM: number | null;
  runId: string | null;
  validAt: string | null;
}
export interface FamilyScene {
  beginUpdate(): number;
  setState(state: GuardianSceneInput, selection?: FamilySelection, requestTicket?: number): boolean;
  setPoint(input: FamilyPointInput, requestTicket?: number): boolean;
  getReading(): FamilyReading | null;
  setViewpoint(view: FamilyViewpoint): boolean;
  setActive(active: boolean): void;
  dispose(): void;
}
export function mountFamilyScene(host: HTMLElement, options?: {
  active?: boolean;
  /** For 'page', the host displays the map attributions in its own footer. Defaults to 'inline'. */
  creditsPlacement?: 'inline' | 'page';
  quality?: 'auto' | 'low' | 'high';
  onReading?: (value: FamilyReading) => void;
}): FamilyScene;
