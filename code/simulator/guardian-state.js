import { readWardDepthCm } from './guardian-depth-feed.mjs';

const keyFields = ['demo_id', 'site_id', 'scenario_id', 'run_id', 'valid_at', 'frame_revision'];
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const nonnegative = value => Number.isFinite(value) && value >= 0;
const revision = value => Number.isSafeInteger(value) && value >= 0;
const timestamp = value => nonempty(value) && Number.isFinite(Date.parse(value));
export const sameKey = (a, b) => Boolean(a && b && keyFields.every(field => a[field] === b[field]));

// Keep source reasons intact in the frame and use the demo wording only in the view.
export const displayDepthReason = reason => typeof reason === 'string' ? reason.replaceAll('합성', '시연') : '';

export function validKey(key) {
  return key && nonempty(key.demo_id) && nonempty(key.site_id) && nonempty(key.scenario_id) &&
    revision(key.frame_revision) && (key.run_id === null && key.valid_at === null ||
      nonempty(key.run_id) && timestamp(key.valid_at));
}

function validPoint(point) {
  return point && Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
    Number.isFinite(point.lon) && Math.abs(point.lon) <= 180;
}

export function samePoint(a, b) {
  return validPoint(a) && validPoint(b) && Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lon - b.lon) < 1e-7;
}

function collection(value) {
  return value?.type === 'FeatureCollection' && Array.isArray(value.features) ? value : null;
}

function currentFrame(state) {
  const location = state?.ward_location;
  if (!nonempty(state?.demo_id) || !nonempty(location?.site_id) ||
      !validPoint(location.point) || !nonempty(location.label)) return null;

  const weather = state.environment_mode === undefined || state.environment_mode === 'current'
    ? state.current_weather : null;
  // The relay decides freshness. Only an unambiguous observed instant can drive KST lighting.
  const observedAt = timestamp(weather?.observed_at) &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(weather.observed_at)
    ? weather.observed_at : null;
  const fresh = weather?.status === 'fresh' && observedAt !== null && nonnegative(weather.rain_1h_mm);
  const source = {
    key: { demo_id: state.demo_id, site_id: location.site_id, scenario_id: 'current-weather',
      run_id: null, valid_at: null, frame_revision: state.revision ?? 0 },
    location: { site_id: location.site_id, label: location.label, point: { ...location.point } },
    environmentMode: 'current', mode: 'live',
    weatherStatus: fresh ? 'fresh' : weather?.status === 'stale' ? 'stale' : 'unavailable',
    time: fresh ? observedAt : null, simulatedAt: fresh ? observedAt : null,
    rainMm: fresh ? weather.rain_1h_mm : null,
    quality: 'unavailable', depthCm: null, rangeCm: null, extent: null,
    reason: '현재 날씨에서는 침수 수심을 제공하지 않습니다.'
  };
  const sample = state.ward_sample;
  const frame = validPoint(sample?.point) && nonempty(sample.label)
    ? { ...source, location: { ...source.location, label: sample.label, point: { ...sample.point } }, mapFrame: source }
    : source;
  return { frame, observedAt };
}

function sameCurrentReading(a, b) {
  if (a?.environmentMode !== 'current' || !sameKey(a.key, b.key) || a.weatherStatus !== b.weatherStatus ||
      a.time !== b.time || a.rainMm !== b.rainMm || Boolean(a.mapFrame) !== Boolean(b.mapFrame)) return false;
  const sameLocation = (left, right) => left.label === right.label && samePoint(left.point, right.point);
  return sameLocation(a.location, b.location) && (!a.mapFrame || sameLocation(a.mapFrame.location, b.mapFrame.location));
}

function frameFromState(state) {
  const location = state?.ward_location;
  const env = state?.environment;
  const risk = state?.risk;
  const key = risk?.frame_key;
  if (!validKey(key) || key.demo_id !== state.demo_id || key.site_id !== location?.site_id ||
      !validPoint(location.point) || !nonempty(location.label)) return null;
  if (env?.site_id != null && env.site_id !== key.site_id ||
      env?.scenario_id != null && env.scenario_id !== key.scenario_id ||
      risk.point != null && !samePoint(risk.point, location.point) ||
      risk.data_mode != null && env?.data_mode != null && risk.data_mode !== env.data_mode) return null;

  const mode = risk.data_mode ?? env?.data_mode;
  if (mode !== 'fixture' && mode !== 'live') return null;
  const noRun = key.run_id === null;
  if (noRun && risk.quality !== 'unavailable') return null;

  let depthCm = null;
  let rangeCm = null;
  let quality = 'unavailable';
  let reason = nonempty(risk.reason) ? risk.reason : '해당 프레임의 수심 자료가 없습니다.';
  const alreadyCm = Object.hasOwn(risk, 'depth_cm') || Object.hasOwn(risk, 'depth_range_cm');
  const inputDepth = alreadyCm ? risk.depth_cm : risk.depth_m;
  const inputRange = alreadyCm ? risk.depth_range_cm : risk.depth_range_m;
  const single = readWardDepthCm(risk);
  if (risk.quality === 'estimated' && single !== null && inputRange == null) {
    quality = 'estimated';
    depthCm = single;
    reason = null;
  } else if (risk.quality === 'range_only' && inputDepth == null && Array.isArray(inputRange) && inputRange.length === 2) {
    const range = alreadyCm ? inputRange : inputRange.map(depth_m => readWardDepthCm({ quality: 'estimated', depth_m }));
    if (range.every(nonnegative) && range[0] <= range[1]) {
      quality = 'range_only';
      rangeCm = [...range];
      reason = null;
    }
  }
  return {
    key: { ...key }, location: { site_id: location.site_id, label: location.label, point: { ...location.point } },
    time: key.valid_at ?? (timestamp(env?.simulated_at) ? env.simulated_at : null),
    simulatedAt: timestamp(env?.simulated_at) ? env.simulated_at : key.valid_at,
    rainMm: nonnegative(env?.rain_mm) ? env.rain_mm : null,
    environmentMode: 'scenario', mode, quality, depthCm, rangeCm, reason, extent: noRun ? null : collection(risk.extent)
  };
}

export function createGuardianFrames(publish = () => {}) {
  let active = null;
  let demoId = null;
  let selectedSite = null;
  let latestRevision = -1;
  let latestMode = null;
  let latestObservationMs = -Infinity;
  let ticket = 0;
  let disposed = false;
  const latestBySite = new Map();

  function matchesLocation(key) {
    return (demoId === null || key.demo_id === demoId) && (selectedSite === null || key.site_id === selectedSite);
  }

  function matchesHistory(key) {
    const prior = latestBySite.get(key.site_id);
    return !prior || key.frame_revision > prior.frame_revision || sameKey(key, prior);
  }

  function setState(state, requestTicket) {
    if (disposed || requestTicket !== undefined && requestTicket !== ticket) return false;
    const scenario = state?.environment_mode === 'scenario';
    const observation = scenario ? null : currentFrame(state);
    const source = scenario ? frameFromState(state) : observation?.frame;
    if (!source || !matchesLocation(source.key) || scenario && !matchesHistory(source.key)) return false;
    let frame = source;
    if (scenario && state.ward_sample != null) {
      const sample = state.ward_sample;
      if (sample.depth_cm !== null && !nonnegative(sample.depth_cm)) return false;
      const reading = frameFromState({
        ...state,
        ward_location: { ...source.location, point:sample.point, label:sample.label },
        risk: {
          frame_key:source.key, data_mode:source.mode,
          quality:sample.quality ?? (sample.depth_cm === null ? 'unavailable' : 'estimated'),
          depth_cm:sample.depth_cm, depth_range_cm:sample.depth_range_cm,
          reason:sample.reason ?? '이 시각의 등록 지점 수심이 없습니다.'
        }
      });
      if (!reading) return false;
      frame = { ...reading, mapFrame:source };
      if (reading.quality === 'range_only' && nonempty(sample.reason)) frame.reason = sample.reason;
    }
    const site = frame.location.site_id;
    // Global state revisions order remote registration changes, even when frame_revision
    // restarts at 1 at the other site. Unversioned excerpts need an explicit site switch.
    const version = state.revision;
    if (version != null && (!revision(version) || version < latestRevision)) return false;
    if (active && active.key.site_id !== site && (version == null || version <= latestRevision)) return false;
    if (active && version != null && version === latestRevision && !sameKey(active.key, frame.key)) return false;
    if (latestMode !== frame.environmentMode && latestRevision >= 0 && (version == null || version <= latestRevision)) return false;
    const newerState = version != null && version > latestRevision;
    const observedMs = observation?.observedAt ? Date.parse(observation.observedAt) : null;
    if (active?.environmentMode === 'current' && observedMs !== null) {
      // A new state can downgrade to an older cached observation during an outage.
      // Remember the last observed instant even when the renderer has to turn rain off.
      if (observedMs < latestObservationMs && (frame.weatherStatus === 'fresh' || !newerState)) return false;
      if (observedMs === latestObservationMs && active.weatherStatus === 'stale' &&
          frame.weatherStatus === 'fresh' && !newerState) return false;
    }

    demoId = frame.key.demo_id;
    selectedSite = null;
    if (version != null) latestRevision = version;
    latestMode = frame.environmentMode;
    if (!scenario) {
      if (observedMs !== null) latestObservationMs = Math.max(latestObservationMs, observedMs);
      if (sameCurrentReading(active, frame)) return true;
    } else if (active?.environmentMode === 'scenario' && sameKey(active.key, frame.key)) {
      // The relay's clock advances between edits without changing the state revision.
      // A backward seek or a weather edit comes with a new revision.
      const clockAdvanced = version != null && Date.parse(frame.simulatedAt) > Date.parse(active.simulatedAt);
      const rainMm = newerState ? frame.rainMm : active.rainMm;
      if ((newerState || clockAdvanced) &&
          (frame.time !== active.time || frame.simulatedAt !== active.simulatedAt || rainMm !== active.rainMm)) {
        active = { ...active, time: frame.time, simulatedAt: frame.simulatedAt, rainMm };
        if (active.mapFrame) active.mapFrame = { ...active.mapFrame, time:frame.time, simulatedAt:frame.simulatedAt, rainMm };
        if (requestTicket === undefined) ++ticket;
        publish(active);
      }
      return true;
    }
    if (scenario) {
      latestObservationMs = -Infinity;
      latestBySite.set(site, frame.key);
    }
    active = frame;
    if (requestTicket === undefined) ++ticket;
    publish(frame);
    return true;
  }

  return {
    acceptsKey(key) { return !disposed && validKey(key) && matchesLocation(key) && matchesHistory(key); },
    beginUpdate() { return ++ticket; },
    selectLocation(siteId) {
      if (disposed) return;
      if (!nonempty(siteId)) throw new TypeError('siteId is required');
      ++ticket;
      selectedSite = siteId;
      active = null;
      publish(null);
    },
    setState,
    setExtent(key, extent) {
      if (disposed || !sameKey(active?.key, key) || active.key.run_id === null) return false;
      const polygons = collection(extent);
      if (active.mapFrame) active = { ...active, mapFrame: { ...active.mapFrame, extent:polygons } };
      else active = { ...active, extent:polygons };
      publish(active);
      return true;
    },
    get siteId() { return selectedSite ?? active?.location.site_id ?? null; },
    get key() { return active?.key ?? null; },
    get depthCm() { return active?.quality === 'estimated' ? active.depthCm : null; },
    dispose() {
      disposed = true;
      ++ticket;
      active = null;
      latestBySite.clear();
    }
  };
}
