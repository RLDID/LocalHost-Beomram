export interface ScenePoint {
  lat: number;
  lon: number;
}

export interface SceneFeatureCollection {
  type: 'FeatureCollection';
  features: ReadonlyArray<{
    type: 'Feature';
    properties?: Record<string, unknown> | null;
    geometry: { type: string; coordinates?: unknown } | null;
  }>;
}

export interface GuardianFeatureCollection extends SceneFeatureCollection {
  features: ReadonlyArray<SceneFeatureCollection['features'][number] & { id?: string | number }>;
}
export interface GuardianFrameKey {
  demo_id: string;
  site_id: string;
  scenario_id: string;
  run_id: string | null;
  valid_at: string | null;
  frame_revision: number;
}
export interface GuardianState {
  demo_id: string;
  revision?: number;
  /** Defaults to current. Only an explicit scenario enables simulated rain and flood depths. */
  environment_mode?: 'current' | 'scenario';
  /** Haeundae observation. An unavailable measurement is null; 0 is a measured dry hour. */
  current_weather?: {
    rain_1h_mm: number | null;
    observed_at: string | null;
    status: 'fresh' | 'stale' | 'unavailable';
  };
  ward_location: { site_id: string; label: string; point: ScenePoint };
  /** Person's fixed map coordinate and point reading in the source weather frame. */
  ward_sample?: {
    point: ScenePoint;
    label: string;
    source: string;
    quality?: 'estimated' | 'range_only' | 'unavailable';
    depth_cm: number | null;
    depth_range_cm?: readonly [number, number] | null;
    reason?: string | null;
  };
  environment: {
    site_id: string;
    data_mode: 'fixture' | 'live';
    scenario_id?: string;
    simulated_at: string;
    rain_mm?: number;
  };
  risk: {
    frame_key: GuardianFrameKey;
    point?: ScenePoint;
    data_mode?: 'fixture' | 'live';
    quality: 'estimated' | 'range_only' | 'unavailable';
    reason?: string | null;
    extent?: GuardianFeatureCollection | null;
  } & ({ depth_cm: number | null; depth_range_cm: readonly [number, number] | null } |
       { depth_m: number | null; depth_range_m: readonly [number, number] | null });
}

/** The current-weather endpoints may omit scenario-only fields or return null for them. */
export interface GuardianCurrentState extends Pick<GuardianState, 'demo_id' | 'revision' | 'ward_location' | 'current_weather'> {
  environment_mode?: 'current';
  environment?: Omit<GuardianState['environment'], 'simulated_at' | 'rain_mm'> & {
    simulated_at: string | null;
    rain_mm?: number | null;
  } | null;
  risk?: GuardianState['risk'] | null;
  ward_sample?: { point: ScenePoint; label: string } & Partial<NonNullable<GuardianState['ward_sample']>> | null;
}
export type GuardianSceneInput = GuardianState | GuardianCurrentState;
