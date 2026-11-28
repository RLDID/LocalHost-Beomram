import type { ScenePoint, SceneFeatureCollection } from './scene-data.js';
import type { OperatorPersonInspection, OperatorSurfaceKind } from './operator-inspection.js';
import type { DistrictDepthField } from './district-depth-field.js';
export type { ScenePoint, SceneFeatureCollection } from './scene-data.js';

export interface RoadDomain {
  minX: number; minZ: number; cell: number; width: number; height: number;
  inlet: readonly [number,number];
  sections: ReadonlyArray<{name:string;road:boolean}>;
  spans: ReadonlyArray<readonly [number,number,number]>;
}
type RoadLevel = {lower:number;upper:number;reach:number};
export interface RoadStep {
  scenarioId:string;runId:string;validAt:string;current:RoadLevel|null;
  compareAt:string|null;previous:RoadLevel|null;withholdPoint?:boolean;
}
export interface RoadReading {
  name:string;road:boolean;change:string;depths:[number,number]|null;
  previousDepths:[number,number]|null;compareAt:string|null;
}

export interface FloodSceneFrame {
  environmentMode?: 'current' | 'scenario';
  roadStep?: RoadStep;
  /** Local operator fixture surface prepared for this registered point and frame. */
  districtField?: DistrictDepthField | null;
  runId: string | null;
  point: ScenePoint;
  dataMode: 'fixture' | 'live';
  frame: {
    valid_at: string | null;
    quality: 'estimated' | 'range_only' | 'unavailable';
    depth_m: number | null;
    depth_range_m: readonly [number, number] | null;
    extent: SceneFeatureCollection | null;
    reason?: string | null;
    risk_types?: readonly string[];
  };
}

type Quality = 'high' | 'low';
type Background = 'map' | 'satellite';

export interface SceneStats {
  fps: number;
  p95FrameMs: number;
  cpuRenderMs: number;
  calls: number;
  triangles: number;
  lines: number;
  quality: Quality;
  gpu: string;
  insetRendered: boolean;
  buildingCount: number;
  heightKnownCount: number;
  estimatedHeightCount: number;
  unknownHeightCount: number;
}

type SurfaceKind = OperatorSurfaceKind;
type PointPick = { outcome: 'outside' } | { outcome: 'selected'; point: ScenePoint; kind: SurfaceKind; hit: string };

interface NavigationState {
  gesture: 'pan' | 'rotate';
  zoom: number;
  zoomMode: 'region' | 'block' | 'close';
}

export interface FloodSceneOptions {
  /** Horizontal viewing axis (0–1). Defaults to 0.4 beside the built-in person inset, otherwise 0.5. */
  viewCenterX?: number;
  view?: 'operator';
  onAreaPick?: (id:string | number | null) => void;
  roadDomain?: RoadDomain;
  terrain?: { bounds: readonly [number, number, number, number]; columns: number; rows: number; elevationsM: ReadonlyArray<number | null> | Float32Array };
  coast?: SceneFeatureCollection;
  greenspace?: SceneFeatureCollection;
  groundAreas?: SceneFeatureCollection;
  onNavigationChange?: (state: NavigationState) => void;
  origin?: ScenePoint;
  buildings?: SceneFeatureCollection;
  roads?: SceneFeatureCollection;
  satelliteUrl?: string;
  satelliteBounds?: readonly [number, number, number, number];
  insetElement?: HTMLElement;
  pickExclusionElement?: HTMLElement;
  onPointPick?: (result: PointPick) => void;
  personModelUrl?: string;
  quality?: Quality | 'auto';
  maxFrameDistanceM?: number;
  onPick?: (hit: { type: 'building'; point: ScenePoint; properties: Record<string, unknown> }) => void;
  onStats?: (stats: SceneStats) => void;
  onRenderTick?: (timestamp: number) => void;
  onError?: (issue: { type: string; message: string; error?: unknown }) => void;
}

export interface FloodScene {
  redraw():void;
  getInspection(): OperatorPersonInspection | null;
  selectArea(id:string | number | null):string | number | null;
  getAreas():{status:string;selected:string | number | null;areas:Array<{
    id:string | number; name:string; rangeM:[number,number]; color:string;
    rendered:boolean; groundElevationM:[number,number] | null;
  }>} | null;
  setFrame(input: FloodSceneFrame): void;
  clear(): void;
  dispose(): void;
  setWeather(mm: number, options?: { scenarioSky?: boolean }): void;
  setBackground(mode: Background): void;
  setQuality(quality: Quality | 'auto'): void;
  setCameraGesture(gesture: NavigationState['gesture']): void;
  /** Map magnification relative to the original orbit distance (1×). */
  setZoom(factor: number): void;
  setSceneTime(instant: string | number | Date | null): boolean;
  setReducedMotion(enabled: boolean | null): void;
  setPointPicking(enabled: boolean): boolean;
  setInspectionPoint(point: ScenePoint | null): boolean;
  setViewpoint(eye: readonly [number,number,number],aim: readonly [number,number,number]): boolean;
  setRoadHighlight(visible:boolean): void;
  focusStreet(): boolean;
  /** Restore the map to its opening direction and 4× magnification, or supply an explicit point or zoom. */
  resetCamera(options?: {point?: ScenePoint; zoom?: number}): void;
  getStats(): SceneStats;
  getSnapshot(): {
    runId: string | null;
    point: ScenePoint | null;
    validAt: string | null;
    dataMode: FloodSceneFrame['dataMode'] | null;
    depthState: FloodSceneFrame['frame']['quality'];
    depthM: number | null;
    depthRangeM: [number, number] | null;
    reason: string | null;
    extentFeatureCount: number;
    extentState: 'available' | 'unavailable' | 'empty';
    weatherMm: number;
    quality: Quality;
    background: Background;
    personHeightM: number;
    navigation: NavigationState;
    camera: { position: number[]; target: number[] };
    roadSeries?: boolean;
    scenarioId?: string | null;
    referencePoint: ScenePoint | null;
    picking: boolean;
    fieldRevision: number;
    markerWorld: number[] | null;
    /** Projected ground pin as CSS viewport fractions measured from the top left. */
    markerViewport: {x:number;y:number} | null;
    portraitTopM: number;
    pointInfo: { kind: SurfaceKind; groundY: number | null; markerY: number | null; elevationM: number | null; atSource: boolean; source: string; road?: RoadReading | null } | null;
    display: { cssWidth: number; cssHeight: number; width: number; height: number; pixelRatio: number; deviceDpr: number;
      scissor: { x: number; y: number; width: number; height: number } | null } | null;
    portraitCamera: { position: number[]; target: number[] };
    terrain: { referenceM: number; seaY: number; layers: string[]; satelliteDraped: boolean } | null;
    lighting: { nightMix: number; lamps: number; sky: string; scenarioSky: boolean } | null;
    cityAppearance: {
      windowPatterns: number; windowPatternNames: string[]; poolCount: number; roofEquipmentCount: number;
      treeCount: number; benchCount: number; nightMix: number; detailSource: string;
    } | null;
    personResponse: { depthState: string; label: string; reducedMotion: boolean; morphMeshes: number; weights: { wade: number; brace: number; concern: number } };
    inundation: { wetCells: number; highDryCells: number; offLandCells: number; cellSizeM: number | null; zones: number; newRoadCells:number; maskHash:string|null; compareAt:string|null; highlight:boolean };
  };
}

export function mountFloodScene(container: HTMLElement, options?: FloodSceneOptions): FloodScene;
