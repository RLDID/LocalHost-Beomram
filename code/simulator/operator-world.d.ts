import type { GuardianFeatureCollection, GuardianFrameKey, GuardianSceneInput, ScenePoint } from './scene-data.js';
import type { OperatorPersonInspection } from './operator-inspection.js';
export type { GuardianState, GuardianCurrentState, GuardianSceneInput, GuardianFrameKey } from './scene-data.js';
export type { OperatorPersonInspection } from './operator-inspection.js';

export interface OperatorDistrictCoverage {
  wetAreaM2: number;
  deepAreaM2: number;
  wetCellCount: number;
  wetTriangleCount: number;
  maxDepthCm: number;
}

export interface OperatorWorld {
  beginUpdate(): number;
  selectLocation(siteId: string): void;
  setState(state: GuardianSceneInput, requestTicket?: number): boolean;
  setExtent(key: GuardianFrameKey, extent: GuardianFeatureCollection | null): boolean;
  /** Inspect the current frame at a map point. Pass null to return to the registered point. */
  setPersonPoint(point: ScenePoint | null): boolean;
  getPersonInspection(): OperatorPersonInspection | null;
  getDistrictCoverage(): OperatorDistrictCoverage | null;
  redrawMap(): void;
  dispose(): void;
}

export function mountOperatorWorld(options: {
  map: HTMLElement; person?: HTMLElement; quality?: 'auto' | 'low' | 'high'; compact?: boolean;
  /** For 'page', the host displays the map attributions in its own footer. Defaults to 'inline'. */
  creditsPlacement?: 'inline' | 'page';
}): OperatorWorld;
