import type { GuardianFeatureCollection, GuardianFrameKey, ScenePoint } from './scene-data.js';
import type { GuardianGeometry } from './guardian-scene.js';

export interface DistrictDepthField {
  /** Wet land clipped to 0.5 cm, excluding published depth polygons. A triangle is three [lon, lat, ground m, depth cm] tuples. */
  readonly triangles: Float64Array;
  readonly wetCellCount: number;
  readonly wetTriangleCount: number;
  readonly wetAreaM2: number;
  /** Area of the modeled surface with at least 40 cm of water, in square metres. */
  readonly deepAreaM2: number;
  readonly maxDepthCm: number;
  /** Registered depth is exact. Modeled land returns centimetres to one decimal, including 0. Source polygons, sea and missing terrain return null. */
  sample(point: ScenePoint): number | null;
}

export function createDistrictDepthField(
  geometry: (GuardianGeometry & { coast?: GuardianFeatureCollection }) | null,
  origin: ScenePoint
): { forFrame(frame: {
  mode: 'fixture' | 'live';
  location: { site_id: string; point: ScenePoint };
  key: Pick<GuardianFrameKey, 'site_id' | 'run_id' | 'valid_at'>;
  quality: 'estimated' | 'range_only' | 'unavailable';
  depthCm: number | null;
  rangeCm?: readonly [number, number] | null;
  extent?: GuardianFeatureCollection | null;
}): DistrictDepthField | null } | null;
