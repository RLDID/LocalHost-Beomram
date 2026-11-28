import type { ScenePoint, GuardianSceneInput, GuardianFrameKey, GuardianFeatureCollection } from './scene-data.js';
export type { GuardianState, GuardianCurrentState, GuardianSceneInput, GuardianFrameKey, GuardianFeatureCollection } from './scene-data.js';
export interface GuardianGeometry {
  site_id: string;
  terrain: {
    bounds: readonly [number, number, number, number];
    rows: number;
    columns: number;
    elevationsM: readonly (number | null)[];
  } | null;
  buildings?: GuardianFeatureCollection;
  roads?: GuardianFeatureCollection;
  groundAreas?: GuardianFeatureCollection;
}
export interface GuardianScene {
  beginUpdate(): number;
  selectLocation(siteId: string): void;
  setState(state: GuardianSceneInput, requestTicket?: number): boolean;
  setExtent(key: GuardianFrameKey, extent: GuardianFeatureCollection | null): boolean;
  setGeometry(geometry: GuardianGeometry): boolean;
  redrawMap(): void;
  selectArea(point: ScenePoint): {
    id: string | number; name: string; rangeM: [number, number]; groundM: number | null;
  } | null;
  dispose(): void;
}
type Options = { quality?: 'auto' | 'low' | 'high'; compact?: boolean };
type MapView = { map: HTMLElement; project: (point: ScenePoint) => { x: number; y: number } | null; person?: HTMLElement };
type PersonView = { person: HTMLElement; map?: undefined; project?: undefined };
export function mountGuardianScene(options: Options & (MapView | PersonView)): GuardianScene;
